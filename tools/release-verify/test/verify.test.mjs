import assert from 'node:assert/strict';
import { execSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readTarball } from '../tar.mjs';
import { MAX_TARBALL_BYTES, verifyTarball } from '../verify.mjs';
import { archive, member } from './helpers.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const inventory = JSON.parse(readFileSync(new URL('../expected-inventory.json', import.meta.url), 'utf8'));
const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const fileName = `${name}-${version}.tgz`;

let tmp;
let good;
let goodFiles;
let count = 0;

function pack() {
  const dir = join(tmp, `pack-${count++}`);
  mkdirSync(dir);
  // A command string, because npm is a .cmd shim on Windows and needs a shell there.
  execSync(`npm pack --ignore-scripts --offline --pack-destination "${dir}"`, { cwd: root, stdio: 'pipe' });
  return join(dir, fileName);
}

/** Rebuild the real tarball after `edit` changes its { path: data } map or adds raw members. */
function altered(edit = () => {}, { file = fileName } = {}) {
  const files = { ...goodFiles };
  const extra = edit(files) ?? [];
  const dir = join(tmp, `altered-${count++}`);
  mkdirSync(dir);
  const members = Object.entries(files).map(([path, data]) => member({ path: `package/${path}`, data }));
  writeFileSync(join(dir, file), archive([...members, ...extra]));
  return join(dir, file);
}

const verify = (path, options) => verifyTarball(path, { root, inventory, ...options });
const codes = (report) => report.failures.map((failure) => failure.code);
const editManifest = (change) => (files) => {
  const manifest = JSON.parse(files['package.json']);
  change(manifest);
  files['package.json'] = JSON.stringify(manifest);
};

function assertFails(report, expected, message) {
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), expected);
  if (message) assert.match(report.failures[0].message, message);
}

before(() => {
  assert.ok(existsSync(join(root, 'dist/index.js')), 'run `npm run build` first');
  tmp = mkdtempSync(join(tmpdir(), 'release-verify-'));
  good = pack();
  goodFiles = Object.fromEntries(readTarball(readFileSync(good)).map(({ path, data }) => [path, data]));
});
after(() => tmp && rmSync(tmp, { recursive: true, force: true }));

test('accepts the tarball npm pack produces', () => {
  const report = verify(good);
  assert.deepEqual(report.failures, []);
  assert.equal(report.ok, true);
  assert.deepEqual(report.package, { name, version });
  assert.deepEqual(report.files.map((file) => file.path), [...inventory.files].sort());
  assert.match(report.scope, /do not establish who built or published/);
});

test('checksums agree with npm itself', () => {
  const [npm] = JSON.parse(execSync('npm pack --dry-run --ignore-scripts --offline --json', { cwd: root, stdio: 'pipe' }));
  const { tarball } = verify(good);
  assert.deepEqual([tarball.shasum, tarball.integrity, tarball.size], [npm.shasum, npm.integrity, npm.size]);
});

test('reports are deterministic across separate packs', () => {
  const first = JSON.stringify(verify(good));
  assert.equal(JSON.stringify(verify(pack())), first);
  assert.equal(first.includes(tmp), false);
});

test('control: rebuilding the fixture without an edit still passes', () => {
  assert.deepEqual(verify(altered()).failures, []);
});

test('rejects a wrong version wherever it appears', () => {
  assertFails(verify(altered(editManifest((m) => { m.version = '9.9.9'; }))), ['VERSION_MISMATCH'], /"9\.9\.9"/);
  assertFails(verify(altered(editManifest((m) => { delete m.version; }))), ['VERSION_MISMATCH']);
  assertFails(verify(altered(undefined, { file: `${name}-9.9.9.tgz` })), ['VERSION_MISMATCH'], /is named/);
});

test('rejects a checkout whose lockfile disagrees with its manifest', () => {
  const checkout = join(tmp, 'stale-lock');
  mkdirSync(checkout);
  for (const file of ['package.json', 'README.md', 'LICENSE']) {
    writeFileSync(join(checkout, file), readFileSync(join(root, file)));
  }
  writeFileSync(join(checkout, 'package-lock.json'), JSON.stringify({ version: '0.0.1', packages: { '': { version } } }));
  assertFails(verify(good, { root: checkout }), ['VERSION_MISMATCH'], /package-lock\.json has version "0\.0\.1"/);
});

test('rejects a missing, empty or changed license and README', () => {
  for (const path of ['LICENSE', 'README.md']) {
    assertFails(verify(altered((files) => { delete files[path]; })), ['MISSING_FILE'], new RegExp(path));
    assertFails(verify(altered((files) => { files[path] = ' \n'; })), ['DOCUMENT_EMPTY']);
    assertFails(verify(altered((files) => { files[path] = 'something else'; })), ['DOCUMENT_MISMATCH']);
  }
});

test('an edited allowlist cannot waive the license, README or package.json', () => {
  for (const path of ['LICENSE', 'README.md', 'package.json']) {
    const weakened = { ...inventory, files: inventory.files.filter((file) => file !== path) };
    assertFails(verify(altered((files) => { delete files[path]; }), { inventory: weakened }), ['MISSING_FILE']);
  }
});

test('line endings alone do not make a document differ', () => {
  const toCrlf = (data) => data.toString().replaceAll('\r\n', '\n').replaceAll('\n', '\r\n');
  assert.equal(verify(altered((files) => { files.LICENSE = toCrlf(files.LICENSE); })).ok, true);
});

test('rejects unexpected files and missing build output', () => {
  assertFails(verify(altered((files) => { files['dist/leftover.js'] = '1'; })), ['UNEXPECTED_FILE'], /leftover/);
  assertFails(verify(altered((files) => { files['.env'] = 'A=1'; })), ['UNEXPECTED_FILE']);
  assertFails(verify(altered((files) => { delete files['dist/index.d.ts']; })), ['MISSING_FILE']);
});

test('rejects changed or unreadable metadata', () => {
  assertFails(verify(altered(editManifest((m) => { m.scripts.postinstall = 'node x'; }))), ['METADATA_MISMATCH'], /"scripts"/);
  assertFails(verify(altered(editManifest((m) => { m.extra = true; }))), ['METADATA_MISMATCH'], /"extra"/);
  assertFails(verify(altered(editManifest((m) => { delete m.peerDependencies; }))), ['METADATA_MISMATCH']);
  assertFails(verify(altered(editManifest((m) => { m.name = 'other'; }))), ['NAME_MISMATCH', 'METADATA_MISMATCH']);
  for (const text of ['{', 'null', '[]']) {
    assertFails(verify(altered((files) => { files['package.json'] = text; })), ['METADATA_INVALID']);
  }
});

test('an unsafe archive fails without reporting on its contents', () => {
  const cases = {
    UNSAFE_PATH: { path: 'package/../../evil' },
    UNEXPECTED_MEMBER_TYPE: { path: 'package/link', type: '2', link: '/etc/passwd' },
    DUPLICATE_MEMBER: { path: 'package/dist/index.js', data: 'evil' },
  };
  for (const [code, extra] of Object.entries(cases)) {
    const report = verify(altered(() => [member(extra)]));
    assertFails(report, [code]);
    assert.deepEqual(report.files, []);
  }
});

test('compares checksums with a baseline report', () => {
  const baseline = verify(good);
  assert.equal(verify(good, { baseline }).ok, true);

  const edited = verify(altered((files) => { files['dist/index.js'] = 'evil'; }), { baseline });
  assertFails(edited, ['BASELINE_MISMATCH', 'BASELINE_MISMATCH'], /dist\/index\.js/);
  assertFails(verify(altered(), { baseline }), ['BASELINE_MISMATCH'], /although every member does/);
  for (const unusable of [null, {}, { ...baseline, ok: false }, { ...baseline, schemaVersion: 2 }, { ...baseline, files: [null] }]) {
    assertFails(verify(good, { baseline: unusable }), ['BASELINE_INVALID']);
  }
});

test('refuses a damaged allowlist and an oversized tarball', () => {
  for (const bad of [null, {}, { name, files: [] }, { name, files: ['a', 'a'] }, { files: ['a'] }]) {
    assert.throws(() => verify(good, { inventory: bad }), /expected-inventory/);
  }
  const big = join(tmp, 'big.tgz');
  writeFileSync(big, Buffer.alloc(MAX_TARBALL_BYTES + 1));
  assert.throws(() => verify(big), /larger than/);
});

test('CLI: 0 on success, 1 on failure, 2 on misuse', () => {
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: tmp, encoding: 'utf8' });

  const pass = run(good);
  assert.deepEqual([pass.status, pass.stderr], [0, '']);
  assert.deepEqual(JSON.parse(pass.stdout), verify(good));
  const saved = join(tmp, 'report.json');
  writeFileSync(saved, pass.stdout);
  assert.equal(run(good, '--baseline', saved).status, 0);

  const failed = run(altered((files) => { delete files.LICENSE; }));
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).ok, false);
  assert.match(failed.stderr, /^MISSING_FILE: LICENSE/);

  for (const args of [[join(tmp, 'absent.tgz')], [tmp], [good, '--baseline', join(tmp, 'absent.json')]]) {
    const unreadable = run(...args);
    assert.deepEqual([unreadable.status, unreadable.stdout], [1, '']);
    assert.match(unreadable.stderr, /^VERIFY_FAILED/);
  }
  for (const args of [[], [good, good], [good, '--publish']]) {
    const misuse = run(...args);
    assert.deepEqual([misuse.status, misuse.stdout], [2, '']);
    assert.match(misuse.stderr, /Usage/);
  }
});
