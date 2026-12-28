'use strict';

// Type-checks .consumer/contract.ts against the declarations inside a packed tarball.
// Requires `npm ci`; installs offline, so it needs no registry access.
// shortcut: spawns `npm` directly, which Windows cannot; use compat.cjs's npm-cli.js lookup if needed there.

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const ts = require('typescript');

const repoRoot = path.resolve(__dirname, '../..');
const tsc = require.resolve('typescript/bin/tsc');
const contract = fs.readFileSync(path.join(__dirname, '.consumer/contract.ts'), 'utf8');
const DIRECTIVE = /^\s*\/\/ @ts-expect-error\b(?: (TS\d+): \S)?/;

let tmpDir;
let consumer;

function typeCheck(source, ...args) {
  fs.writeFileSync(path.join(consumer, 'contract.ts'), source);
  const result = spawnSync(process.execPath, [tsc, '-p', '.', '--pretty', 'false', ...args], {
    cwd: consumer,
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  return result;
}

before(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'image-optimizer-types-')));
  consumer = path.join(tmpDir, 'consumer');
  fs.mkdirSync(consumer);

  // `npm pack` does not build, so a stale dist/ would otherwise be tested.
  execFileSync(process.execPath, [tsc, '-p', repoRoot], { stdio: 'inherit' });
  execFileSync('npm', ['pack', repoRoot, '--pack-destination', tmpDir], { cwd: tmpDir, encoding: 'utf8', stdio: 'pipe' });
  const tarballs = fs.readdirSync(tmpDir).filter((name) => name.endsWith('.tgz'));
  assert.equal(tarballs.length, 1, 'expected exactly one packed tarball');

  fs.writeFileSync(path.join(consumer, 'package.json'), '{"name":"types-contract","private":true}');
  // The declarations do not reference sharp, so its peer install is skipped.
  execFileSync('npm', [
    'install', '--offline', '--legacy-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund',
    path.join(tmpDir, tarballs[0]),
    path.join(repoRoot, 'node_modules/ssim.js'),
    path.join(repoRoot, 'node_modules/@types/node'),
  ], { cwd: consumer, encoding: 'utf8', stdio: 'pipe' });

  const { paths: _paths, ...compilerOptions } = ts.readConfigFile(
    path.join(__dirname, 'tsconfig.json'), ts.sys.readFile,
  ).config.compilerOptions;
  fs.writeFileSync(
    path.join(consumer, 'tsconfig.json'),
    JSON.stringify({ compilerOptions, files: ['contract.ts'] }),
  );
});

after(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('packed declarations satisfy the consumer contract', () => {
  const { status, stdout } = typeCheck(contract, '--listFiles');
  assert.equal(status, 0, stdout);

  const declarations = stdout.split(/\r?\n/).filter((file) => file.endsWith('/dist/index.d.ts'));
  const installed = path.join(consumer, 'node_modules/image-optimizer-ssim/dist/index.d.ts');
  assert.deepEqual(declarations.map((file) => path.normalize(file)), [installed]);
});

test('removing each negative assertion exposes exactly its documented error', () => {
  const lines = contract.split(/\r?\n/);
  const expected = lines.flatMap((line, index) => {
    const directive = DIRECTIVE.exec(line);
    if (!directive) return [];
    assert.ok(directive[1], `contract.ts:${index + 1} must name its expected error code`);
    return [`${index + 2} ${directive[1]}`]; // The error is on the line after the directive.
  });
  assert.ok(expected.length > 0, 'contract has no negative assertions');
  const unchecked = lines.filter((line) => !DIRECTIVE.test(line)).join('\n');
  assert.doesNotMatch(unchecked, /@ts-(?:ignore|nocheck|expect-error)/, 'use only the documented directive form');

  // Blank the directives instead of deleting them, so line numbers stay the same.
  const { status, stdout } = typeCheck(lines.map((line) => (DIRECTIVE.test(line) ? '' : line)).join('\n'));
  assert.notEqual(status, 0, 'compilation must fail without the negative assertions');
  const actual = [...stdout.matchAll(/^contract\.ts\((\d+),\d+\): error (TS\d+):/gm)]
    .map(([, line, code]) => `${line} ${code}`);
  assert.deepEqual(actual, expected, stdout);
});
