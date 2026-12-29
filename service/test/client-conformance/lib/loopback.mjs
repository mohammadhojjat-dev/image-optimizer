import http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { MAX_RESPONSE_BYTES } from './fixtures.mjs';

const HOST = '127.0.0.1';
const MAX_REQUEST_BYTES = 1024 * 1024;
// Far enough past the limit that kernel socket buffers cannot hide a client that keeps reading.
const ENDLESS_STOP_BYTES = 2 * MAX_RESPONSE_BYTES;
const PADDING = Buffer.alloc(64 * 1024, ' ');

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, HOST, resolve);
  });
  return `http://${HOST}:${server.address().port}`;
}

function close(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

function* endlessBody(body) {
  yield body;
  for (let sent = body.length; sent < ENDLESS_STOP_BYTES; sent += PADDING.length) yield PADDING;
}

function deliver(res, { status, body, delivery }, location) {
  const headers = { 'content-type': 'application/json; charset=utf-8', connection: 'close' };
  if (location) headers.location = location;
  if (delivery === 'oversized-length') headers['content-length'] = MAX_RESPONSE_BYTES + 1;
  else if (delivery !== 'chunked' && delivery !== 'endless') headers['content-length'] = body.length;
  res.writeHead(status, headers);

  const half = body.subarray(0, Math.floor(body.length / 2));
  switch (delivery) {
    case 'endless':
      // Rejects when the client hangs up, which is the behavior under test.
      pipeline(Readable.from(endlessBody(body)), res).catch(() => {});
      break;
    case 'oversized-length':
      res.write(body);
      break;
    case 'truncated':
      res.write(half, () => res.destroy());
      break;
    case 'stalled':
      res.write(half);
      break;
    default:
      res.end(body);
  }
}

// Serves one rendered fixture response and records every request it receives.
export async function startService(rendered, redirectOrigin) {
  const requests = [];
  const exchanges = [];
  const state = { sentEverything: false };
  const server = http.createServer(async (req, res) => {
    exchanges.push(new Promise((resolve) => {
      res.once('close', () => {
        if (res.writableFinished) state.sentEverything = true;
        resolve();
      });
    }));
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_REQUEST_BYTES) throw new Error('request too large');
        chunks.push(chunk);
      }
    } catch {
      res.destroy();
      return;
    }
    requests.push({ method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
    deliver(res, rendered, rendered.redirect ? `${redirectOrigin}${rendered.path}` : null);
  });
  const origin = await listen(server);
  return {
    origin,
    requests,
    state,
    settled: (timeoutMs) => Promise.race([Promise.all(exchanges), sleep(timeoutMs, undefined, { ref: false })]),
    close: () => close(server),
  };
}

// Redirect target and proxy for the client under test. It answers like a healthy service, so a
// client that wrongly follows a redirect or honors a proxy is caught by both outcome and hit count.
export async function startTrap(rendered) {
  const state = { connections: 0 };
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
    res.end(rendered.body);
  });
  server.on('connection', () => { state.connections += 1; });
  server.on('connect', (_req, socket) => socket.destroy());
  return { origin: await listen(server), state, close: () => close(server) };
}
