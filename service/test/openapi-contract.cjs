'use strict';

// Compares live service responses with service/openapi.json.
// Run the whole file: the coverage test relies on the tests before it.
// Known gaps in the spec are `todo` tests: they are reported but do not fail the run.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const sharp = require('sharp');

const { startServer } = require('../server.cjs');
const spec = require('../openapi.json');
const baseline = require('./openapi-fixtures/optimize-200.json');
const incorrectResponses = require('./openapi-fixtures/incorrect-responses.json');

const fixture = (name) => path.join(__dirname, 'openapi-fixtures', name);
const POST_PATHS = ['/v1/optimize', '/v1/variants'];
const JSON_TYPE = 'application/json; charset=utf-8';

// --- Contract checker ---------------------------------------------------

const ANNOTATIONS = ['description', 'title', 'example', 'default', 'deprecated'];
const SUPPORTED = new Set([
  ...ANNOTATIONS, '$ref', 'allOf', 'type', 'format', 'required', 'properties', 'additionalProperties',
  'enum', 'items', 'minimum', 'maximum', 'minItems', 'maxItems',
]);
const TYPES = {
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  boolean: (v) => typeof v === 'boolean',
  number: Number.isFinite,
  integer: Number.isInteger,
};

function isCanonicalBase64(value) {
  return typeof value === 'string' && Buffer.from(value, 'base64').toString('base64') === value;
}

function resolve(doc, schema) {
  if (!schema.$ref) return schema;
  assert.ok(schema.$ref.startsWith('#/'), `Unsupported $ref: ${schema.$ref}`);
  const target = schema.$ref.slice(2).split('/').reduce((node, key) => node?.[key], doc);
  assert.ok(target, `Unresolved $ref: ${schema.$ref}`);
  return resolve(doc, target);
}

function documentedFields(doc, rawSchema) {
  const schema = resolve(doc, rawSchema);
  return [
    ...Object.keys(schema.properties ?? {}),
    ...(schema.allOf ?? []).flatMap((part) => documentedFields(doc, part)),
  ];
}

/**
 * Validates the OpenAPI 3.0 subset this spec uses. Unknown keywords throw, so a
 * constraint added to the spec cannot be skipped silently. Fields that the spec
 * does not list are violations, which is stricter than OpenAPI's default.
 */
function validateSchema(doc, rawSchema, value, at = '$', reportUndocumented = true) {
  const schema = resolve(doc, rawSchema);
  for (const keyword of Object.keys(schema)) {
    if (!SUPPORTED.has(keyword)) throw new Error(`Unsupported schema keyword at ${at}: ${keyword}`);
  }
  if (schema.type) {
    if (!TYPES[schema.type]) throw new Error(`Unsupported schema type at ${at}: ${schema.type}`);
    if (!TYPES[schema.type](value)) return [`${at}: expected ${schema.type}`];
  }

  const errors = [];
  if (schema.format) {
    if (schema.format !== 'byte') throw new Error(`Unsupported schema format at ${at}: ${schema.format}`);
    if (!isCanonicalBase64(value)) errors.push(`${at}: not canonical Base64`);
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: not in enum`);
  if (value < schema.minimum) errors.push(`${at}: below minimum`);
  if (value > schema.maximum) errors.push(`${at}: above maximum`);

  for (const part of schema.allOf ?? []) errors.push(...validateSchema(doc, part, value, at, false));

  if (TYPES.object(value)) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`${at}.${key}: missing required field`);
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, key)) errors.push(...validateSchema(doc, child, value[key], `${at}.${key}`));
    }
    const { additionalProperties = false } = schema;
    if (typeof additionalProperties !== 'boolean') {
      throw new Error(`Unsupported additionalProperties schema at ${at}`);
    }
    if (reportUndocumented && !additionalProperties) {
      const known = new Set(documentedFields(doc, schema));
      for (const key of Object.keys(value)) {
        if (!known.has(key)) errors.push(`${at}.${key}: undocumented field`);
      }
    }
  }
  if (Array.isArray(value)) {
    if (value.length < schema.minItems) errors.push(`${at}: too few items`);
    if (value.length > schema.maxItems) errors.push(`${at}: too many items`);
    if (schema.items) {
      value.forEach((item, i) => errors.push(...validateSchema(doc, schema.items, item, `${at}[${i}]`)));
    }
  }
  return errors;
}

function documentedResponse(doc, { method, path: route, status }) {
  return doc.paths[route]?.[method.toLowerCase()]?.responses[status];
}

/** Returns contract violations for a response with a JSON body. */
function checkResponse(doc, res) {
  const documented = documentedResponse(doc, res);
  if (!documented) return [`undocumented status ${res.status}`];
  const mediaType = String(res.contentType).split(';', 1)[0].trim().toLowerCase();
  const content = documented.content?.[mediaType];
  if (!content) return [`undocumented content type ${mediaType}`];
  return validateSchema(doc, content.schema, res.json);
}

/**
 * ErrorResponse has no required fields because tiny MAX_RESPONSE_BYTES values
 * shrink it. At the default cap, clients can rely on both code and message.
 */
function checkErrorEnvelope(body) {
  const errors = [];
  if (typeof body?.error?.code !== 'string' || !body.error.code) errors.push('$.error.code: expected a non-empty string');
  if (typeof body?.error?.message !== 'string') errors.push('$.error.message: expected a string');
  return errors;
}

function qualityGrid({ minQuality = 70, maxQuality = 90, step = 5 }) {
  const grid = [];
  for (let q = maxQuality; q > minQuality; q -= step) grid.push(q);
  return [...grid, minQuality];
}

/** Checks one result against its decoded payload, its input and the request options. */
async function checkMetadata(item, input, options = {}) {
  if (!isCanonicalBase64(item.dataBase64)) return ['dataBase64: not canonical Base64'];
  const output = Buffer.from(item.dataBase64, 'base64');
  let meta;
  try {
    meta = await sharp(output).metadata();
    await sharp(output).raw().toBuffer(); // Metadata alone would accept truncated pixels.
  } catch {
    return ['dataBase64: cannot decode image'];
  }

  const errors = [];
  const same = (name, actual, expected) => {
    if (actual !== expected) errors.push(`${name}: got ${actual}, expected ${expected}`);
  };
  const source = await sharp(input).metadata();
  const {
    format = 'webp', width = source.width, minSsim = 0.98, maxSsimDimension = 512, maxOutputBytes = Infinity,
    lossless = format === 'png',
  } = options;

  const encoded = meta.format === 'heif' && meta.compression === 'av1' ? 'avif' : meta.format;
  same('encoded format', encoded, item.format);
  same('format', item.format, format);
  same('inputFormat', item.inputFormat, source.format);
  same('width', item.width, meta.width);
  same('height', item.height, meta.height);
  same('width for request', item.width, Math.min(width, source.width));
  if (Math.abs(item.height - (item.width * source.height) / source.width) > 1) errors.push('height: aspect ratio changed');

  same('originalSize', item.originalSize, input.length);
  same('optimizedSize', item.optimizedSize, output.length);
  same('bytesSaved', item.bytesSaved, input.length - output.length);
  same('compressionRatio', item.compressionRatio, output.length / input.length);
  same('compressionPercentage', item.compressionPercentage, (100 * (input.length - output.length)) / input.length);

  same('actualSsim', item.actualSsim, item.ssim);
  if (!(item.ssim >= -1 && item.ssim <= 1)) errors.push('ssim: out of range');
  same('targetSsim', item.targetSsim, minSsim);
  same('thresholdMet', item.thresholdMet, item.ssim >= minSsim);
  same('sizeTargetMet', item.sizeTargetMet, output.length <= maxOutputBytes);
  same('measurement size', Math.max(item.measurementWidth, item.measurementHeight),
    Math.min(maxSsimDimension, Math.max(item.width, item.height)));

  // No request here uses onThresholdFailure=lossless, so the mode is always the requested one.
  const grid = lossless ? [100] : qualityGrid(options);
  same('lossless', item.lossless, lossless);
  same('evaluations', item.evaluations, grid.length);
  if (!grid.includes(item.quality)) errors.push(`quality: ${item.quality} was not requested`);
  if (!(item.durationMs >= 0)) errors.push('durationMs: negative');
  return errors;
}

// --- Live requests ------------------------------------------------------

const exercised = new Set();

/** With `stall`, declares a longer body than it sends, so the server has to time out. */
function send(srv, route, { method = 'GET', body = '', headers = {}, stall = false } = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = http.request(`${srv.url}${route}`, {
      method,
      agent: false,
      headers: {
        ...(method === 'POST' && {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body) + (stall ? 100 : 0),
        }),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        exercised.add(`${method} ${route} ${res.statusCode}`);
        resolvePromise({
          method,
          path: route,
          status: res.statusCode,
          contentType: res.headers['content-type'],
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    if (stall) req.write(body);
    else req.end(body);
  });
}

const post = (srv, route, payload, extra) => send(srv, route, { method: 'POST', body: JSON.stringify(payload), ...extra });

function assertOk(res) {
  assert.equal(res.status, 200, res.text);
  res.json = JSON.parse(res.text);
  assert.deepEqual(checkResponse(spec, res), []);
  return res.json;
}

function assertError(res, status, code) {
  assert.equal(res.status, status, res.text);
  res.json = JSON.parse(res.text);
  assert.deepEqual(checkResponse(spec, res), []);
  assert.deepEqual(checkErrorEnvelope(res.json), []);
  assert.equal(res.json.error.code, code);
}

async function start(t, options = {}) {
  // Explicit token: an exported BEARER_TOKEN must not change the results.
  const srv = await startServer({ host: '127.0.0.1', port: 0, bearerToken: '', ...options });
  t.after(() => srv.close());
  return srv;
}

function makePng(width, height, { noisy = false, alpha = 255 } = {}) {
  const raw = Buffer.alloc(width * height * 4);
  let state = 0x12345678;
  for (let i = 0; i < width * height; i++) {
    const x = i % width;
    const y = Math.floor(i / width);
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const rgb = noisy ? [state >>> 8, state >>> 16, state >>> 24] : [x * 4, y * 4, (x + y) * 2];
    raw.set([...rgb.map((c) => c & 0xff), alpha], i * 4);
  }
  return sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** The same image and options as a request body for either endpoint. */
function payloadFor(route, input, options = {}) {
  const imageBase64 = input.toString('base64');
  return route === '/v1/variants' ? { imageBase64, widths: [32, 16], options } : { imageBase64, options };
}

// --- Tests --------------------------------------------------------------

test('metadata endpoints match the contract', async (t) => {
  const srv = await start(t);
  assertOk(await send(srv, '/healthz'));
  assertOk(await send(srv, '/version'));
});

test('optimize responses match the contract and their decoded images', async (t) => {
  const srv = await start(t);
  const input = await makePng(64, 48);
  const cases = [
    {},
    { format: 'webp', lossless: true },
    { format: 'jpeg', width: 40, minQuality: 60, maxQuality: 80, step: 10 },
    { format: 'png' },
    { format: 'avif', width: 32, maxSsimDimension: 16 },
  ];
  for (const options of cases) {
    await t.test(JSON.stringify(options), async () => {
      const result = assertOk(await post(srv, '/v1/optimize', payloadFor('/v1/optimize', input, options)));
      assert.deepEqual(await checkMetadata(result, input, options), []);
      if (options.format === 'png') {
        const pixels = (buf) => sharp(buf).ensureAlpha().raw().toBuffer();
        assert.ok((await pixels(Buffer.from(result.dataBase64, 'base64'))).equals(await pixels(input)));
      }
    });
  }
});

test('variants responses match the contract, keep request order and never enlarge', async (t) => {
  const srv = await start(t);
  const input = await makePng(64, 48);
  const widths = [16, 200, 32];
  const options = { format: 'jpeg', maxOutputBytes: 1024 * 1024 };
  const { variants } = assertOk(await post(srv, '/v1/variants', { imageBase64: input.toString('base64'), widths, options }));
  assert.deepEqual(variants.map((v) => v.requestedWidth), widths);
  assert.deepEqual(variants.map((v) => v.width), [16, 64, 32]);
  for (const item of variants) {
    assert.deepEqual(await checkMetadata(item, input, { ...options, width: item.requestedWidth }), []);
  }
});

test('strict misses return 422 and best-effort reports the same miss in metadata', async (t) => {
  const srv = await start(t);
  const input = await makePng(64, 64, { noisy: true });
  const misses = [
    { flag: 'thresholdMet', options: { minSsim: 0.999999, minQuality: 10, maxQuality: 10 } },
    { flag: 'sizeTargetMet', options: { minSsim: 0, maxOutputBytes: 10 } },
  ];
  for (const route of POST_PATHS) {
    for (const { flag, options } of misses) {
      await t.test(`${route} ${flag}`, async () => {
        const strict = { ...options, onThresholdFailure: 'throw' };
        assertError(await post(srv, route, payloadFor(route, input, strict)), 422, 'THRESHOLD_NOT_MET');

        const body = assertOk(await post(srv, route, payloadFor(route, input, options)));
        for (const item of body.variants ?? [body]) {
          assert.equal(item[flag], false);
          assert.deepEqual(await checkMetadata(item, input, { ...options, width: item.requestedWidth }), []);
        }
      });
    }
  }
});

for (const route of POST_PATHS) {
  test(`${route} error responses match the contract`, async (t) => {
    const input = await makePng(32, 32);
    const valid = payloadFor(route, input);

    await t.test('400 invalid requests', async (t) => {
      const srv = await start(t);
      assertError(await send(srv, route, { method: 'POST', body: '{"imageBase64":' }), 400, 'INVALID_INPUT');
      assertError(await post(srv, route, { ...valid, imageBase64: undefined }), 400, 'INVALID_INPUT');
      assertError(await post(srv, route, { ...valid, options: { bogus: 1 } }), 400, 'INVALID_OPTIONS');
      // Rejected by the engine in the worker rather than by the server.
      assertError(await post(srv, route, { ...valid, options: { minSsim: 2 } }), 400, 'INVALID_OPTIONS');
    });

    await t.test('401 missing token', async (t) => {
      const srv = await start(t, { bearerToken: 'contract-test-token' });
      assertError(await post(srv, route, valid), 401, 'UNAUTHORIZED');
    });

    await t.test('408 stalled body', async (t) => {
      const srv = await start(t, { bodyTimeoutMs: 100 });
      assertError(await send(srv, route, { method: 'POST', body: '{', stall: true }), 408, 'REQUEST_TIMEOUT');
    });

    await t.test('413 limits', async (t) => {
      const srv = await start(t);
      const tooManyEncodes = { minQuality: 1, maxQuality: 100, step: 1 };
      assertError(await post(srv, route, { ...valid, options: tooManyEncodes }), 413, 'LIMIT_EXCEEDED');
      const capped = await start(t, { maxResponseBytes: 128 });
      assertError(await post(capped, route, valid), 413, 'LIMIT_EXCEEDED');
    });

    await t.test('415 content type and image format', async (t) => {
      const srv = await start(t);
      assertError(await post(srv, route, valid, { headers: { 'Content-Type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
      const transparent = await makePng(32, 32, { alpha: 128 });
      assertError(await post(srv, route, payloadFor(route, transparent, { format: 'jpeg' })), 415, 'UNSUPPORTED_FORMAT');
    });

    await t.test('500 worker crash', async (t) => {
      const srv = await start(t, { workerPath: fixture('crash-worker.cjs') });
      assertError(await post(srv, route, valid), 500, 'PROCESSING_FAILED');
    });

    await t.test('503 while saturated, then 504 at the job deadline', async (t) => {
      const srv = await start(t, { workerPath: fixture('hang-worker.cjs'), maxConcurrentJobs: 1, jobTimeoutMs: 1500 });
      const first = post(srv, route, valid);
      const deadline = Date.now() + 1000;
      while (srv.getActiveJobCount() === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
      const [timedOut, saturated] = await Promise.all([first, post(srv, route, valid)]);
      assertError(saturated, 503, 'SERVICE_UNAVAILABLE');
      assertError(timedOut, 504, 'TIMEOUT');
    });
  });
}

test('capped error bodies shrink in the documented order', async (t) => {
  const steps = [
    [1024, '{"error":{"code":"INVALID_INPUT","message":"Unknown field: x"}}'],
    [40, '{"error":{"code":"INVALID_INPUT"}}'],
    [12, '{"error":{}}'],
    [2, '{}'],
    [1, ''],
  ];
  for (const [maxResponseBytes, expected] of steps) {
    const srv = await start(t, { maxResponseBytes });
    const res = await post(srv, '/v1/optimize', { x: 1 });
    assert.equal(res.status, 400);
    assert.equal(res.text, expected);
    if (expected) assert.deepEqual(checkResponse(spec, { ...res, json: JSON.parse(expected) }), []);
  }
});

test('incorrect fixtures are detected', async (t) => {
  const input = Buffer.from(baseline.request.imageBase64, 'base64');
  const { options } = baseline.request;
  const targets = {
    optimize: { path: '/v1/optimize', status: 200, body: baseline.response },
    variants: { path: '/v1/variants', status: 200, body: { requestedWidth: 16, ...baseline.response } },
    error: { path: '/v1/optimize', status: 400, body: { error: { code: 'INVALID_INPUT', message: 'bad request' } } },
  };

  async function violations({ target, set = {}, remove = [], status, contentType = JSON_TYPE }) {
    const base = targets[target];
    const body = { ...base.body, ...set };
    for (const key of remove) delete body[key];
    const errors = checkResponse(spec, {
      method: 'POST',
      path: base.path,
      status: status ?? base.status,
      contentType,
      json: target === 'variants' ? { variants: [body] } : body,
    });
    if (target === 'error') return [...errors, ...checkErrorEnvelope(body)];
    // Metadata is only meaningful once the shape is right.
    return errors.length ? errors : checkMetadata(body, input, options);
  }

  for (const target of Object.keys(targets)) {
    await t.test(`unmodified ${target} is accepted`, async () => {
      assert.deepEqual(await violations({ target }), []);
    });
  }
  for (const entry of incorrectResponses) {
    await t.test(entry.name, async () => {
      const found = await violations(entry);
      assert.ok(found.some((error) => error.startsWith(entry.expect)), `Expected "${entry.expect}", got ${JSON.stringify(found)}`);
    });
  }

  await t.test('incorrect result served by the live server', async (t) => {
    const srv = await start(t, { workerPath: fixture('incorrect-worker.cjs') });
    const res = await post(srv, '/v1/optimize', baseline.request);
    assert.equal(res.status, 200);
    assert.deepEqual(checkResponse(spec, { ...res, json: JSON.parse(res.text) }).sort(), [
      '$.evaluations: missing required field',
      '$.optimizedSize: expected integer',
    ]);
  });
});

test('changes to the spec are detected', () => {
  const res = { method: 'POST', path: '/v1/optimize', status: 200, contentType: JSON_TYPE, json: baseline.response };
  const checkWith = (edit) => {
    const changed = structuredClone(spec);
    edit(changed, changed.components.schemas.OptimizeResponse);
    return checkResponse(changed, res);
  };
  assert.deepEqual(checkWith((doc) => { delete doc.paths['/v1/optimize'].post.responses[200]; }), ['undocumented status 200']);
  assert.deepEqual(checkWith((_, schema) => { schema.properties.quality.type = 'string'; }), ['$.quality: expected string']);
  assert.deepEqual(checkWith((_, schema) => { delete schema.properties.ssim; }), ['$.ssim: undocumented field']);
  assert.throws(() => checkWith((_, schema) => { schema.properties.ssim.multipleOf = 0.1; }), /Unsupported schema keyword/);
});

// --- Known gaps in openapi.json -----------------------------------------
// The live behaviour is asserted normally; only its documentation is `todo`.
// Drop the `todo` option once the spec documents the response.

test('known spec discrepancies', async (t) => {
  const srv = await start(t);
  const tiny = await start(t, { maxResponseBytes: 14 });
  const gaps = [
    ...['/healthz', '/version'].map((route) => ({ srv, route, method: 'POST', documentAs: 'get', status: 405 })),
    ...POST_PATHS.map((route) => ({ srv, route, method: 'GET', documentAs: 'post', status: 405 })),
    ...['/healthz', '/version'].map((route) => ({ srv: tiny, route, method: 'GET', documentAs: 'get', status: 413 })),
  ];
  for (const { srv: target, route, method, documentAs, status } of gaps) {
    const res = await send(target, route, { method });
    assert.equal(res.status, status);
    // A 405 answers a method that has no operation, so the spec can only list it under the real one.
    exercised.add(`${documentAs.toUpperCase()} ${route} ${status}`);
    await t.test(`${method} ${route} ${status} is documented`, { todo: 'openapi.json does not describe this response' }, () => {
      assert.ok(documentedResponse(spec, { method: documentAs, path: route, status }), `undocumented status ${status}`);
    });
  }
});

// Last, so that it sees the responses from every test above.
test('every documented response was exercised', () => {
  const documented = Object.entries(spec.paths).flatMap(([route, operations]) =>
    Object.entries(operations).flatMap(([method, { responses }]) =>
      Object.keys(responses).map((status) => `${method.toUpperCase()} ${route} ${status}`)));
  assert.deepEqual(documented.filter((entry) => !exercised.has(entry)), []);
});
