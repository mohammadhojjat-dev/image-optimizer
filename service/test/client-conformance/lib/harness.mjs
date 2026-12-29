import { spawn } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_TIMEOUT_MS, REQUEST_IMAGE_BASE64, renderResponse } from './fixtures.mjs';
import { startService, startTrap } from './loopback.mjs';

const ITEM_FIELDS = ['requestedWidth', 'width', 'height', 'format', 'actualSsim', 'targetSsim', 'thresholdMet', 'sizeTargetMet'];
const MAX_ADAPTER_OUTPUT_BYTES = 1024 * 1024;
const PROXY_VARIABLES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'];
const REMOVED_VARIABLES = new Set([...PROXY_VARIABLES, 'NO_PROXY', 'BEARER_TOKEN', 'SERVICE_ORIGIN']);

// No real token reaches a client, and any proxied connection lands on the loopback trap.
function adapterEnv(extra, trapOrigin) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!REMOVED_VARIABLES.has(name.toUpperCase())) env[name] = value;
  }
  for (const name of PROXY_VARIABLES) {
    env[name] = trapOrigin;
    env[name.toLowerCase()] = trapOrigin;
  }
  return { ...env, NODE_USE_ENV_PROXY: '1', ...extra };
}

function parseResult(stdout) {
  let result;
  try {
    result = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (result?.outcome === 'accepted' && Array.isArray(result.items)) return result;
  if (result?.outcome === 'rejected' && typeof result.message === 'string') return result;
  return null;
}

// Resolves to the adapter's result, or to { error } when the adapter itself misbehaved. Keeping
// these apart stops a crashing adapter from passing as a client that rejected a bad response.
function runAdapter(command, env, input, deadlineMs) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    const finish = (result) => {
      clearTimeout(timer);
      resolve(result);
    };
    const abort = (error) => {
      child.kill('SIGKILL');
      finish({ error });
    };
    const timer = setTimeout(() => abort(`adapter did not exit within ${deadlineMs} ms`), deadlineMs);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > MAX_ADAPTER_OUTPUT_BYTES) abort('adapter wrote too much output');
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.stdin.on('error', () => {}); // An adapter that exits early is reported through its exit code.
    child.once('error', (error) => finish({ error: `adapter failed to start: ${error.message}` }));
    child.once('close', (code, signal) => {
      if (code !== 0) return finish({ error: `adapter exited with ${signal ?? code}: ${stderr.trim()}` });
      return finish(parseResult(stdout) ?? { error: `adapter printed no valid result: ${JSON.stringify(stdout.slice(0, 200))}` });
    });
    child.stdin.end(JSON.stringify(input));
  });
}

function requestProblems(requests, { path }, { widths, options = {} }) {
  if (requests.length !== 1) return [`expected exactly 1 request, service saw ${requests.length}`];
  const [{ method, path: actualPath, headers, body }] = requests;
  const problems = [];
  if (method !== 'POST' || actualPath !== path) problems.push(`expected POST ${path}, got ${method} ${actualPath}`);
  if (!/^application\/json\b/i.test(headers['content-type'] ?? '')) problems.push(`content-type was "${headers['content-type']}"`);
  if (headers.authorization !== undefined) problems.push('sent an Authorization header although no token was configured');

  const { strict: _clientOnly, ...wireOptions } = options;
  const expected = { imageBase64: REQUEST_IMAGE_BASE64, options: wireOptions, ...(widths && { widths }) };
  let actual;
  try {
    actual = { options: {}, ...JSON.parse(body) };
  } catch {
    return [...problems, 'request body was not JSON'];
  }
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    if (!isDeepStrictEqual(actual[key], expected[key])) problems.push(`request "${key}" differs from the fixture`);
  }
  return problems;
}

function itemProblems(actual, expected) {
  if (actual.length !== expected.length) return [`expected ${expected.length} item(s), client returned ${actual.length}`];
  return expected.flatMap((item, i) => {
    const problems = ITEM_FIELDS
      .filter((field) => (actual[i]?.[field] ?? null) !== (item[field] ?? null))
      .map((field) => `item ${i} "${field}": expected ${JSON.stringify(item[field])}, got ${JSON.stringify(actual[i]?.[field])}`);
    if (actual[i]?.dataHex !== Buffer.from(item.dataBase64, 'base64').toString('hex')) problems.push(`item ${i}: decoded bytes differ`);
    return problems;
  });
}

function reasonProblems(message, { response, expect }, patterns) {
  const reasons = [expect.reason].flat();
  const matches = (reason) => {
    // The service's own code and message must reach the caller; no per-client wording is involved.
    if (reason === 'api-error') return message.includes(response.json.error.code) && message.includes(response.json.error.message);
    return (patterns[reason]?.test(message) ?? false) && (reason !== 'http-error' || message.includes(String(response.status)));
  };
  return reasons.some(matches) ? [] : [`rejected, but not as ${reasons.join(' or ')}: ${message}`];
}

function describe({ outcome, message }) {
  return outcome === 'rejected' ? `rejected (${message})` : outcome;
}

export async function runCase(adapter, testCase, { graceMs = 15_000 } = {}) {
  const missing = (testCase.needs ?? []).filter((need) => !adapter.capabilities.includes(need));
  if (missing.length > 0) return { status: 'skipped', details: [`client has no ${missing.join(', ')} support`] };

  const { request, expect } = testCase;
  const rendered = renderResponse(testCase);
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const trap = await startTrap(rendered);
  const service = await startService(rendered, trap.origin);
  let result;
  try {
    result = await runAdapter(adapter.command, adapterEnv(adapter.env, trap.origin), {
      origin: service.origin,
      operation: request.operation,
      imageBase64: REQUEST_IMAGE_BASE64,
      ...(request.widths && { widths: request.widths }),
      options: request.options ?? {},
      timeoutMs,
    }, timeoutMs + graceMs);
    // The adapter process is gone, so its sockets close and every exchange ends by itself.
    if (!result.error) await service.settled(graceMs);
  } finally {
    await Promise.all([service.close(), trap.close()]);
  }
  if (result.error) return { status: 'fail', details: [result.error] };

  const problems = requestProblems(service.requests, rendered, request);
  if (trap.state.connections > 0) problems.push(`followed a redirect or proxy (${trap.state.connections} trap connection(s))`);
  if (rendered.delivery === 'endless' && service.state.sentEverything) problems.push('read an endless body instead of hanging up at the limit');

  const known = adapter.knownDeviations?.[testCase.id];
  if (result.outcome !== expect.outcome) {
    const observed = `expected ${expect.outcome}, client ${describe(result)}`;
    if (known?.outcome === result.outcome && problems.length === 0) return { status: 'deviates', details: [`${observed}. ${known.note}`] };
    return { status: 'fail', details: [observed, ...problems] };
  }
  problems.push(...(result.outcome === 'accepted'
    ? itemProblems(result.items, rendered.items)
    : reasonProblems(result.message, testCase, adapter.rejections)));
  if (known) problems.push('client now conforms: remove this entry from knownDeviations');
  return problems.length > 0 ? { status: 'fail', details: problems } : { status: 'pass', details: [] };
}

// Every case owns its servers and process, so cases can safely overlap.
export async function runSuite(adapters, cases, { jobs = 4, ...options } = {}) {
  const queue = cases.flatMap((testCase) => adapters.map((adapter) => ({ adapter: adapter.name, id: testCase.id, run: () => runCase(adapter, testCase, options) })));
  const results = new Array(queue.length);
  let next = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (next < queue.length) {
      const index = next;
      next += 1;
      const { adapter, id, run } = queue[index];
      results[index] = { adapter, id, ...(await run()) };
    }
  }));
  return results;
}
