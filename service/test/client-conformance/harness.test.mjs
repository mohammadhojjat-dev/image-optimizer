import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ADAPTERS } from './adapters.mjs';
import { baseline, FixtureError, loadFixtures, validateCase } from './lib/fixtures.mjs';
import { runCase } from './lib/harness.mjs';

const local = (path) => fileURLToPath(new URL(path, import.meta.url));
const cases = new Map(loadFixtures().map((testCase) => [testCase.id, testCase]));
const js = { ...ADAPTERS.find(({ name }) => name === 'js'), command: [process.execPath, local('adapters/js.mjs')] };
const broken = (mode) => ({
  name: mode,
  command: [process.execPath, local('testdata/broken-adapter.mjs'), mode],
  env: { NODE_USE_ENV_PROXY: '0' },
  capabilities: ['strict'],
  rejections: {},
});

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [local('run.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

async function assertFails(adapter, id, pattern, options) {
  const { status, details } = await runCase(adapter, cases.get(id), options);
  assert.equal(status, 'fail', `${adapter.name} ${id}`);
  assert.match(details.join('\n'), pattern);
}

test('baseline items and request options match service/openapi.json', () => {
  const { schemas } = JSON.parse(readFileSync(local('../../openapi.json'), 'utf8')).components;
  const { required, properties } = schemas.OptimizeResponse;
  for (const [name, item] of Object.entries(baseline)) {
    assert.deepEqual(Object.keys(item).sort(), [...required].sort(), name);
    for (const [field, value] of Object.entries(item)) {
      const { type } = properties[field];
      assert.ok(type === 'integer' ? Number.isInteger(value) : typeof value === type, `${name}.${field} should be ${type}`);
    }
    assert.equal(Buffer.from(item.dataBase64, 'base64').length, item.optimizedSize, name);
  }
  for (const { id, request } of cases.values()) {
    const schema = request.operation === 'variants' ? schemas.VariantsOptions : schemas.OptimizeOptions;
    for (const option of Object.keys(request.options ?? {})) {
      assert.ok(option === 'strict' || Object.hasOwn(schema.properties, option), `${id} uses unknown option ${option}`);
    }
  }
});

test('known deviations refer to existing cases', () => {
  for (const { name, knownDeviations = {} } of ADAPTERS) {
    for (const id of Object.keys(knownDeviations)) assert.ok(cases.has(id), `${name}: ${id}`);
  }
});

test('rejects malformed fixtures', () => {
  const valid = {
    id: 'sample',
    title: 'Sample',
    request: { operation: 'optimize' },
    response: { status: 200, item: { base: 'w32' } },
    expect: { outcome: 'accepted' },
  };
  assert.doesNotThrow(() => validateCase(valid));

  const rejected = { outcome: 'rejected', reason: 'redirect' };
  for (const [change, message] of [
    [{ id: 'Not Kebab' }, /kebab-case/],
    [{ extra: 1 }, /unknown key "extra"/],
    [{ expect: undefined }, /must be an object/],
    [{ needs: ['telepathy'] }, /"needs"/],
    [{ request: { operation: 'delete' } }, /unknown operation/],
    [{ request: { operation: 'variants' } }, /needs "widths"/],
    [{ request: { operation: 'optimize', options: { strict: true } } }, /requires needs/],
    [{ response: { status: 200 } }, /exactly one of/],
    [{ response: { status: 200, json: {}, text: '' } }, /exactly one of/],
    [{ response: { status: 200, item: { base: 'w999' } } }, /unknown base/],
    [{ response: { status: 200, item: { base: 'w32', unset: ['nope'] } } }, /"unset"/],
    [{ response: { status: 200, item: { base: 'w32' }, delivery: 'pigeon' } }, /unknown delivery/],
    [{ response: { status: 200, item: { base: 'w32' }, delivery: 'stalled' } }, /complete delivery/],
    [{ response: { status: 200, item: { base: 'w32' }, padTo: 2 ** 40 } }, /out of range/],
    [{ response: { status: 302, item: { base: 'w32' } }, expect: rejected }, /"redirect": true/],
    [{ response: { status: 302, redirect: 'http://127.0.0.1/', item: { base: 'w32' } }, expect: rejected }, /"redirect": true/],
    [{ response: { status: 422, json: {} } }, /accepted optimize needs status 200/],
    [{ expect: { outcome: 'maybe' } }, /unknown outcome/],
    [{ expect: { outcome: 'accepted', reason: 'timeout' } }, /only applies to rejected/],
    [{ expect: { outcome: 'rejected' } }, /rejected needs "reason"/],
    [{ expect: { outcome: 'rejected', reason: 'bad-vibes' } }, /rejected needs "reason"/],
    [{ expect: { outcome: 'rejected', reason: 'api-error' } }, /error\.code/],
  ]) {
    assert.throws(() => validateCase({ ...valid, ...change }), (error) => error instanceof FixtureError && message.test(error.message), JSON.stringify(change));
  }
});

test('CLI refuses a malformed fixture file and fails a wrong expectation', () => {
  const malformed = runCli(['--adapter', 'js', '--fixtures', local('testdata/malformed-fixture.json')]);
  assert.equal(malformed.status, 2);
  assert.match(malformed.stderr, /external-redirect.*"redirect": true/);
  assert.equal(malformed.stdout, '', 'no client may run');

  const wrong = runCli(['--adapter', 'js', '--fixtures', local('testdata/wrong-expectation.json')]);
  assert.equal(wrong.status, 1);
  assert.match(wrong.stdout, /FAIL js line-breaks-accepted\n {2}expected accepted, client rejected/);
  assert.match(wrong.stdout, /FAIL js width-wrong-reason\n {2}rejected, but not as invalid-base64/);
});

test('CLI fails instead of skipping when an adapter cannot run', () => {
  const env = Object.fromEntries(Object.keys(process.env).filter((name) => /^path$/i.test(name)).map((name) => [name, local('testdata')]));
  const missing = runCli(['--adapter', 'python'], { ...env, PYTHON: '' });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Adapter "python" cannot run/);
  assert.equal(runCli(['--adapter', 'cobol']).status, 2);
  assert.equal(runCli(['--case', 'no-such-case']).status, 2);
});

test('CLI lists every client without a result as untested', () => {
  const { status, stdout } = runCli(['--adapter', 'js', '--case', 'optimize-full-metadata']);
  assert.equal(status, 0);
  assert.match(stdout, /^python: UNTESTED \(not selected\)/m);
  for (const name of ['dart', 'go', 'php']) assert.match(stdout, new RegExp(`^${name}: UNTESTED \\(no adapter\\)`, 'm'));
});

test('catches a client that validates nothing', async () => {
  const naive = broken('naive');
  assert.equal((await runCase(naive, cases.get('variants-in-order'))).status, 'pass');
  await assertFails(naive, 'width-string', /expected rejected, client accepted/);
  await assertFails(naive, 'base64-line-breaks', /expected rejected, client accepted/);
  await assertFails(naive, 'service-422-optimize', /rejected, but not as api-error/);
  await assertFails(naive, 'strict-threshold-miss', /request "options" differs/);
  await assertFails(naive, 'redirect-307', /followed a redirect or proxy/);
  await assertFails(naive, 'body-endless', /read an endless body/);
  await assertFails(broken('proxy'), 'optimize-full-metadata', /service saw 0[^]*followed a redirect or proxy/);
});

test('never counts a broken adapter as a client rejection', async () => {
  await assertFails(broken('crash'), 'width-zero', /adapter exited with 1: [^]*adapter bug/);
  await assertFails(broken('silent'), 'width-zero', /printed no valid result/);
  await assertFails({ ...js, command: ['no-such-conformance-runtime'] }, 'width-zero', /failed to start/);
  const hanging = { ...cases.get('width-zero'), request: { operation: 'optimize', timeoutMs: 200 } };
  const { status, details } = await runCase(broken('hang'), hanging, { graceMs: 800 });
  assert.equal(status, 'fail');
  assert.match(details[0], /did not exit within 1000 ms/);
});

test('known deviations are narrow and expire', async () => {
  const deviation = (id) => ({ knownDeviations: { [id]: { outcome: 'accepted', note: 'Tracked.' } } });
  const naive = broken('naive');
  assert.equal((await runCase({ ...naive, ...deviation('width-string') }, cases.get('width-string'))).status, 'deviates');
  await assertFails({ ...naive, ...deviation('redirect-307') }, 'redirect-307', /followed a redirect or proxy/);
  await assertFails({ ...js, ...deviation('width-zero') }, 'width-zero', /client now conforms/);
});

test('skips only cases whose capability the client lacks', async () => {
  const noStrict = { ...js, capabilities: [] };
  assert.equal((await runCase(noStrict, cases.get('strict-size-miss'))).status, 'skipped');
  assert.equal((await runCase(noStrict, cases.get('width-zero'))).status, 'pass');
});
