import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 10_000;
export const CAPABILITIES = ['strict'];
export const REASONS = [
  'api-error',
  'http-error',
  'redirect',
  'invalid-json',
  'invalid-shape',
  'invalid-base64',
  'invalid-metadata',
  'format-mismatch',
  'strict-miss',
  'body-limit',
  'truncated-body',
  'timeout',
];

const BODY_KINDS = ['item', 'variants', 'json', 'text'];
const COMPLETE_DELIVERIES = ['complete', 'chunked'];
const DELIVERIES = [...COMPLETE_DELIVERIES, 'oversized-length', 'endless', 'truncated', 'stalled'];
const FIXTURE_DIR = new URL('../fixtures/', import.meta.url);

// Real responses of service/server.cjs for a synthetic gradient; see README.md.
export const baseline = JSON.parse(readFileSync(new URL('../baseline.json', import.meta.url), 'utf8'));
// Clients never decode the input, so any small image will do as the request payload.
export const REQUEST_IMAGE_BASE64 = baseline.png16.dataBase64;

export class FixtureError extends Error {
  name = 'FixtureError';
}

function check(condition, where, message) {
  if (!condition) throw new FixtureError(`${where}: ${message}`);
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

function checkObject(value, where, required, optional = []) {
  check(isObject(value), where, 'must be an object');
  for (const key of required) check(Object.hasOwn(value, key), where, `missing "${key}"`);
  for (const key of Object.keys(value)) {
    check(required.includes(key) || optional.includes(key), where, `unknown key "${key}"`);
  }
}

function checkRequest(request, needs, where) {
  checkObject(request, where, ['operation'], ['widths', 'options', 'timeoutMs']);
  check(['optimize', 'variants'].includes(request.operation), where, `unknown operation "${request.operation}"`);
  if (request.operation === 'variants') {
    check(Array.isArray(request.widths) && request.widths.length > 0 && request.widths.every(isPositiveInteger), where, 'variants needs "widths" with positive integers');
  } else {
    check(request.widths === undefined, where, '"widths" only applies to variants');
  }
  if (request.options !== undefined) {
    check(isObject(request.options), where, '"options" must be an object');
    check(!Object.hasOwn(request.options, 'strict') || needs.includes('strict'), where, 'option "strict" requires needs: ["strict"]');
  }
  check(request.timeoutMs === undefined || isPositiveInteger(request.timeoutMs), where, '"timeoutMs" must be a positive integer');
}

function checkPatch(patch, where) {
  checkObject(patch, where, ['base'], ['set', 'unset']);
  check(Object.hasOwn(baseline, patch.base), where, `unknown base "${patch.base}"`);
  check(patch.set === undefined || isObject(patch.set), where, '"set" must be an object');
  check(patch.unset === undefined || (Array.isArray(patch.unset) && patch.unset.every((key) => Object.hasOwn(baseline[patch.base], key))), where, '"unset" must list baseline fields');
}

function checkResponse(response, where) {
  checkObject(response, where, ['status'], [...BODY_KINDS, 'redirect', 'delivery', 'padTo']);
  check(Number.isInteger(response.status) && response.status >= 200 && response.status <= 599, where, '"status" must be 200..599');
  const kinds = BODY_KINDS.filter((kind) => Object.hasOwn(response, kind));
  check(kinds.length === 1, where, `needs exactly one of ${BODY_KINDS.join(', ')}`);
  if (kinds[0] === 'item') checkPatch(response.item, `${where}.item`);
  if (kinds[0] === 'variants') {
    check(Array.isArray(response.variants), where, '"variants" must be an array');
    response.variants.forEach((patch, i) => checkPatch(patch, `${where}.variants[${i}]`));
  }
  if (kinds[0] === 'text') check(typeof response.text === 'string', where, '"text" must be a string');

  // Fixtures cannot name a redirect target: the harness always points it at its own loopback trap.
  const isRedirect = response.status >= 300 && response.status <= 399;
  check(isRedirect ? response.redirect === true : response.redirect === undefined, where, '"redirect": true is required for 3xx and invalid otherwise');

  const delivery = response.delivery ?? 'complete';
  check(DELIVERIES.includes(delivery), where, `unknown delivery "${delivery}"`);
  if (response.padTo !== undefined) {
    check(COMPLETE_DELIVERIES.includes(delivery), where, `"padTo" does not apply to delivery "${delivery}"`);
    check(isPositiveInteger(response.padTo) && response.padTo <= MAX_RESPONSE_BYTES + 1024, where, '"padTo" is out of range');
  }
}

function checkExpect({ request, response, expect }, where) {
  checkObject(expect, where, ['outcome'], ['reason']);
  check(['accepted', 'rejected'].includes(expect.outcome), where, `unknown outcome "${expect.outcome}"`);
  if (expect.outcome === 'accepted') {
    check(expect.reason === undefined, where, '"reason" only applies to rejected');
    const kind = request.operation === 'variants' ? 'variants' : 'item';
    check(response.status === 200 && Object.hasOwn(response, kind), where, `accepted ${request.operation} needs status 200 with "${kind}"`);
    check(COMPLETE_DELIVERIES.includes(response.delivery ?? 'complete'), where, 'accepted needs a complete delivery');
    return;
  }
  const reasons = [expect.reason].flat();
  check(reasons.length > 0 && reasons.every((reason) => REASONS.includes(reason)), where, `rejected needs "reason" from: ${REASONS.join(', ')}`);
  if (reasons.includes('api-error')) {
    const error = response.json?.error;
    check(typeof error?.code === 'string' && typeof error?.message === 'string', where, 'api-error needs a json body with error.code and error.message');
  }
}

export function validateCase(testCase, where = 'case') {
  checkObject(testCase, where, ['id', 'title', 'request', 'response', 'expect'], ['needs']);
  check(typeof testCase.id === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(testCase.id), where, '"id" must be kebab-case');
  const at = `${where} "${testCase.id}"`;
  check(typeof testCase.title === 'string' && testCase.title.length > 0, at, '"title" must be a non-empty string');
  const needs = testCase.needs ?? [];
  check(Array.isArray(needs) && needs.every((need) => CAPABILITIES.includes(need)), at, `"needs" must be from: ${CAPABILITIES.join(', ')}`);
  checkRequest(testCase.request, needs, `${at} request`);
  checkResponse(testCase.response, `${at} response`);
  checkExpect(testCase, `${at} expect`);
}

export function loadFixtures(files) {
  const paths = files ?? readdirSync(FIXTURE_DIR).filter((name) => name.endsWith('.json')).sort()
    .map((name) => fileURLToPath(new URL(name, FIXTURE_DIR)));
  const cases = [];
  const seen = new Set();
  for (const file of paths) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      throw new FixtureError(`${file}: ${error.message}`);
    }
    check(Array.isArray(parsed) && parsed.length > 0, file, 'must be a non-empty array of cases');
    parsed.forEach((testCase, i) => {
      validateCase(testCase, `${file}[${i}]`);
      check(!seen.has(testCase.id), file, `duplicate id "${testCase.id}"`);
      seen.add(testCase.id);
      cases.push(testCase);
    });
  }
  return cases;
}

function applyPatch({ base, set = {}, unset = [] }) {
  const item = { ...baseline[base], ...set };
  for (const key of unset) delete item[key];
  return item;
}

// Expands a case into the exact bytes to serve, plus the items an accepting client must report.
export function renderResponse({ request, response }) {
  let items = null;
  let text;
  if (response.item) {
    items = [applyPatch(response.item)];
    text = JSON.stringify(items[0]);
  } else if (response.variants) {
    items = response.variants.map(applyPatch);
    text = JSON.stringify({ variants: items });
  } else {
    text = response.text ?? JSON.stringify(response.json);
  }
  let body = Buffer.from(text, 'utf8');
  if (response.padTo !== undefined) {
    // Trailing whitespace keeps the JSON valid, so only the body size decides the outcome.
    body = Buffer.concat([body, Buffer.alloc(response.padTo - body.length, ' ')]);
  }
  return {
    status: response.status,
    redirect: response.redirect === true,
    delivery: response.delivery ?? 'complete',
    body,
    items,
    path: `/v1/${request.operation}`,
  };
}
