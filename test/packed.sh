#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export npm_config_cache="$tmp/cache" npm_config_offline=true
npm pack --pack-destination "$tmp"
mkdir "$tmp/app"
# Isolate native dependencies and TypeScript from the checkout, including hardlinks.
cp -R node_modules "$tmp/node_modules"
awk '/^```js$/ {copy=1; next} /^```$/ {copy=0} copy' README.md > "$tmp/app/example.cjs"
awk '/^```ts$/ {copy=1; next} /^```$/ {copy=0} copy' README.md > "$tmp/app/sizes.ts"
cd "$tmp/app"
echo '{"name":"packed-fixture","private":true}' > package.json
npm install --ignore-scripts --no-audit --no-fund ../*.tgz ../node_modules/sharp ../node_modules/ssim.js
npm ls --depth=0
node example.cjs > output
cat output
grep -Eq '^webp 800 400 [1-9][0-9]*$' output
../node_modules/.bin/tsc --strict --module commonjs --target es2022 sizes.ts
node <<'JS'
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { optimize, OptimizerError } = require('image-optimizer-ssim');
const { makeSizes } = require('./sizes');

(async () => {
  const input = await sharp({ create: { width: 960, height: 480, channels: 3, background: 'teal' } }).png().toBuffer();
  const { buffer } = await optimize(input, { width: 800 });
  assert.ok(Buffer.isBuffer(buffer));
  assert.equal((await sharp(buffer).metadata()).width, 800);
  const sizes = await makeSizes(input);
  assert.deepEqual(sizes.map(r => r.requestedWidth), [200, 800]);
  for (const r of sizes) {
    const meta = await sharp(r.buffer).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['webp', r.requestedWidth, r.requestedWidth / 2]);
    assert.ok(r.thresholdMet && r.actualSsim >= r.targetSsim);
  }
  await assert.rejects(optimize(Buffer.alloc(0)), OptimizerError);
  console.log('Packed API passed: optimize 800, variants 200/800, typed error');
})();

(async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { spawn, spawnSync } = require('node:child_process');
  const bin = path.resolve('node_modules/.bin/image-optimizer-ssim');
  const work = fs.mkdtempSync('cli-test-');
  const runCli = (args, cwd = work) => spawnSync(bin, args, { cwd, encoding: 'utf8' });

  const inputBuf = await sharp({ create: { width: 320, height: 160, channels: 3, background: 'teal' } }).png().toBuffer();
  const inputPath = path.join(work, 'in.png');
  fs.writeFileSync(inputPath, inputBuf);

  const isolated = fs.mkdtempSync(path.join(os.tmpdir(), 'image-optimizer-no-peer-'));
  try {
    const dist = path.dirname(fs.realpathSync(bin));
    for (const file of ['cli.js', 'index.js']) {
      fs.copyFileSync(path.join(dist, file), path.join(isolated, file));
    }
    fs.writeFileSync(path.join(isolated, 'in.png'), inputBuf);
    const runIsolated = (...args) => spawnSync(process.execPath,
      ['--no-global-search-paths', 'cli.js', ...args], { cwd: isolated, encoding: 'utf8' });

    const unknown = runIsolated('--unknown');
    assert.equal(unknown.status, 2);
    assert.equal(unknown.stdout, '');
    const invalid = JSON.parse(unknown.stderr);
    assert.equal(invalid.schemaVersion, 1);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error.code, 'INVALID_OPTIONS');

    const missingPeer = runIsolated('in.png', '--output', 'out.webp');
    assert.equal(missingPeer.status, 1);
    assert.equal(missingPeer.stdout, '');
    assert.deepEqual(JSON.parse(missingPeer.stderr), {
      schemaVersion: 1,
      ok: false,
      error: {
        code: 'PROCESSING_FAILED',
        message: 'Missing Sharp peer dependency. Install sharp alongside image-optimizer-ssim.',
      },
    });
    assert.equal(fs.existsSync(path.join(isolated, 'out.webp')), false);
  } finally {
    fs.rmSync(isolated, { recursive: true, force: true });
  }

  // Help: plain text by default, JSON envelope with --json --help
  const helpRes = runCli(['--help']);
  assert.equal(helpRes.status, 0);
  assert.equal(helpRes.stderr, '');
  assert.equal(helpRes.stdout.trim().startsWith('{'), false);
  assert.match(helpRes.stdout, /image-optimizer-ssim/);

  const jsonHelpRes = runCli(['--json', '--help']);
  assert.equal(jsonHelpRes.status, 0);
  assert.equal(jsonHelpRes.stderr, '');
  const jsonHelp = JSON.parse(jsonHelpRes.stdout.trim());
  assert.equal(jsonHelp.schemaVersion, 1);
  assert.equal(jsonHelp.ok, true);
  assert.equal(typeof jsonHelp.help, 'string');
  assert.match(jsonHelp.help, /image-optimizer-ssim/);

  // Resolve a path via an alias to its physical parent
  const realBase = path.join(work, 'real-base');
  const realSub = path.join(realBase, 'sub');
  fs.mkdirSync(realSub, { recursive: true });
  fs.symlinkSync(path.resolve(realSub), path.join(work, 'dir-link'));

  const symOutArg = 'dir-link/../via-link.webp';
  const symRes = runCli(['in.png', '--output', symOutArg, '--json']);
  assert.equal(symRes.status, 0);
  assert.equal(symRes.stderr, '');
  const symJson = JSON.parse(symRes.stdout.trim());
  assert.equal(symJson.schemaVersion, 1);
  assert.equal(symJson.ok, true);
  assert.equal(symJson.output, symOutArg);
  assert.equal(fs.existsSync(path.join(realBase, 'via-link.webp')), true);
  assert.equal(fs.existsSync(path.join(work, 'via-link.webp')), false);
  assert.equal(fs.readdirSync(realBase).some((n) => n.startsWith('.image-optimizer-')), false);

  const symDup = runCli(['in.png', '--output', symOutArg]);
  assert.equal(symDup.status, 1);
  assert.equal(symDup.stdout, '');
  assert.equal(JSON.parse(symDup.stderr).error.code, 'INVALID_INPUT');

  // Parity, metadata, no buffer, no leftover temp
  const okRes = runCli(['in.png', '--output', 'out.webp', '--width', '200', '--json']);
  assert.equal(okRes.status, 0);
  assert.equal(okRes.stderr, '');
  const okJson = JSON.parse(okRes.stdout.trim());
  assert.equal(okJson.schemaVersion, 1);
  assert.equal(okJson.ok, true);
  assert.equal(okJson.output, 'out.webp');
  assert.equal('buffer' in okJson, false);
  const expected = await optimize(inputBuf, { width: 200 });
  assert.deepEqual(fs.readFileSync(path.join(work, 'out.webp')), expected.buffer);
  const { buffer: _b, ...expectedMeta } = expected;
  for (const [k, v] of Object.entries(expectedMeta)) assert.equal(okJson[k], v);
  assert.equal(fs.readdirSync(work).some(n => n.startsWith('.image-optimizer-')), false);

  // Existing output preserved & identical source/dest rejected
  const existingPath = path.join(work, 'existing.webp');
  fs.writeFileSync(existingPath, 'keep-me');
  const existRes = runCli(['in.png', '--output', 'existing.webp']);
  assert.equal(existRes.status, 1);
  assert.equal(existRes.stdout, '');
  assert.equal(JSON.parse(existRes.stderr).error.code, 'INVALID_INPUT');
  assert.equal(fs.readFileSync(existingPath, 'utf8'), 'keep-me');

  const sameRes = runCli(['existing.webp', '--output', 'existing.webp']);
  assert.equal(sameRes.status, 1);
  assert.equal(sameRes.stdout, '');

  // Malformed, duplicate, unknown args -> exit 2
  for (const badArgs of [
    ['in.png'],
    ['in.png', '--output', 'out.png'],
    ['in.png', '--output', 'x.webp', '--width', '100', '--width', '200'],
    ['in.png', '--output', 'x.webp', '--unknown'],
    ['in.png', '--output', 'x.webp', '--min-ssim', '2'],
  ]) {
    const r = runCli(badArgs);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.equal(JSON.parse(r.stderr).error.code, 'INVALID_OPTIONS');
  }

  // Invalid input -> exit 1
  const missingRes = runCli(['missing.png', '--output', 'm.webp']);
  assert.equal(missingRes.status, 1);
  assert.equal(missingRes.stdout, '');

  // Strict threshold miss -> no output, no temp
  const raw = Buffer.alloc(128 * 128 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 73 + 19) % 256;
  const noisyBuf = await sharp(raw, { raw: { width: 128, height: 128, channels: 3 } }).png().toBuffer();
  fs.writeFileSync(path.join(work, 'noisy.png'), noisyBuf);
  const missRes = runCli(['noisy.png', '--output', 'miss.webp', '--min-ssim', '1', '--on-threshold-failure', 'throw']);
  assert.equal(missRes.status, 1);
  assert.equal(missRes.stdout, '');
  assert.equal(JSON.parse(missRes.stderr).error.code, 'THRESHOLD_NOT_MET');
  assert.equal(fs.existsSync(path.join(work, 'miss.webp')), false);

  // Best-effort threshold miss (default & explicit) -> exit 0, WebP written, metadata parity
  const expectedBest = await optimize(noisyBuf, { minSsim: 1, onThresholdFailure: 'best-effort' });
  const { buffer: _bBest, ...expectedBestMeta } = expectedBest;
  for (const [outName, extraArgs] of [
    ['best-default.webp', []],
    ['best-explicit.webp', ['--on-threshold-failure', 'best-effort']],
  ]) {
    const bestRes = runCli(['noisy.png', '--output', outName, '--min-ssim', '1', ...extraArgs, '--json']);
    assert.equal(bestRes.status, 0);
    assert.equal(bestRes.stderr, '');
    const lines = bestRes.stdout.replace(/\r?\n$/, '').split('\n');
    assert.equal(lines.length, 1);
    const bestJson = JSON.parse(lines[0]);
    assert.equal(bestJson.schemaVersion, 1);
    assert.equal(bestJson.ok, true);
    assert.equal(bestJson.output, outName);
    assert.equal('buffer' in bestJson, false);
    assert.equal(Number.isFinite(bestJson.actualSsim), true);
    assert.equal(bestJson.targetSsim, 1);
    assert.ok(bestJson.actualSsim < bestJson.targetSsim);
    assert.equal(bestJson.thresholdMet, false);
    const written = fs.readFileSync(path.join(work, outName));
    assert.deepEqual(written, expectedBest.buffer);
    const meta = await sharp(written).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 128, 128]);
    for (const [k, v] of Object.entries(expectedBestMeta)) assert.equal(bestJson[k], v);
    assert.equal(fs.readdirSync(work).some(n => n.startsWith('.image-optimizer-')), false);
  }

  // Concurrent writers to same destination
  const spawnAsync = args => new Promise(resolve => {
    const p = spawn(bin, args, { cwd: work, encoding: 'utf8' });
    p.on('close', code => resolve(code));
  });
  const codes = await Promise.all([
    spawnAsync(['in.png', '--output', 'race.webp']),
    spawnAsync(['in.png', '--output', 'race.webp']),
  ]);
  assert.deepEqual(codes.slice().sort(), [0, 1]);
  assert.equal(fs.readdirSync(work).some(n => n.startsWith('.image-optimizer-')), false);
  console.log('Packed CLI passed: missing peer, parity, safety, strict miss, concurrency');
})();
JS
