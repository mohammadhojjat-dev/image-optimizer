'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function resolveNpmCli() {
  const envNpm = process.env.npm_execpath;
  if (envNpm && /\.(c?js)$/i.test(envNpm) && fs.existsSync(envNpm)) {
    return envNpm;
  }
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('Unable to locate npm-cli.js relative to ' + process.execPath);
}

function runNode(args, cwd, env) {
  return execFileSync(process.execPath, args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function createTestPng(sharp, filePath, width, height) {
  await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 128, g: 128, b: 128 },
    },
  })
    .png()
    .toFile(filePath);
}

async function main() {
  const repoRoot = path.resolve(__dirname, '..');
  const npmCli = resolveNpmCli();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-optimizer-compat-'));

  try {
    const packDir = path.join(tmpDir, 'pack');
    const installDir = path.join(tmpDir, 'install');
    fs.mkdirSync(packDir, { recursive: true });
    fs.mkdirSync(installDir, { recursive: true });

    runNode([npmCli, 'pack', repoRoot, '--pack-destination', packDir], tmpDir);
    const tarballs = fs.readdirSync(packDir).filter((f) => f.endsWith('.tgz'));
    assert.equal(tarballs.length, 1, 'Expected exactly one packed tarball');
    const tarballPath = path.join(packDir, tarballs[0]);

    fs.writeFileSync(
      path.join(installDir, 'package.json'),
      JSON.stringify({ name: 'compat-smoke', private: true, version: '1.0.0' }, null, 2)
    );
    runNode(
      [npmCli, 'install', '--no-audit', '--no-fund', tarballPath, 'sharp@0.33.5'],
      installDir
    );

    const sharp = require(path.join(installDir, 'node_modules', 'sharp'));
    const pkgDir = path.join(installDir, 'node_modules', 'image-optimizer-ssim');
    const cliPath = path.join(pkgDir, 'dist', 'cli.js');
    assert.ok(fs.existsSync(cliPath), 'Expected installed CLI at ' + cliPath);

    const inputPath = path.join(tmpDir, 'input.png');
    await createTestPng(sharp, inputPath, 1000, 600);
    const inputBefore = fs.readFileSync(inputPath);

    // 1. Real CJS API: optimize + variants output dims
    runNode(
      [
        '-e',
        `
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        const sharp = require('sharp');
        const pkg = require('image-optimizer-ssim');
        const api = typeof pkg.optimize === 'function' ? pkg : pkg.default;
        assert.equal(typeof api.optimize, 'function');
        assert.equal(typeof api.variants, 'function');
        (async () => {
          const input = fs.readFileSync(process.env.COMPAT_INPUT);
          const opt = await api.optimize(input, { width: 400 });
          assert.equal(opt.format, 'webp');
          assert.equal(opt.width, 400);
          assert.equal(opt.height, 240);
          assert.ok(Buffer.isBuffer(opt.buffer));
          const optMeta = await sharp(opt.buffer).metadata();
          assert.equal(optMeta.format, 'webp');
          assert.equal(optMeta.width, 400);
          assert.equal(optMeta.height, 240);

          const vars = await api.variants(input, [300, 600]);
          assert.ok(Array.isArray(vars));
          assert.equal(vars.length, 2);
          for (const [v, [w, h]] of [[vars[0], [300, 180]], [vars[1], [600, 360]]]) {
            assert.equal(v.format, 'webp');
            assert.equal(v.width, w);
            assert.equal(v.height, h);
            assert.ok(Buffer.isBuffer(v.buffer));
            const meta = await sharp(v.buffer).metadata();
            assert.equal(meta.format, 'webp');
            assert.equal(meta.width, w);
            assert.equal(meta.height, h);
          }
        })().catch((err) => { console.error(err); process.exit(1); });
        `,
      ],
      installDir,
      { COMPAT_INPUT: inputPath }
    );

    // 2. Real ESM default import API: optimize + variants output dims
    runNode(
      [
        '--input-type=module',
        '-e',
        `
        import assert from 'node:assert/strict';
        import { readFileSync } from 'node:fs';
        import sharp from 'sharp';
        import pkg from 'image-optimizer-ssim';
        const api = typeof pkg?.optimize === 'function' ? pkg : pkg?.default;
        assert.equal(typeof api?.optimize, 'function');
        assert.equal(typeof api?.variants, 'function');
        const input = readFileSync(process.env.COMPAT_INPUT);
        const opt = await api.optimize(input, { width: 500 });
        assert.equal(opt.format, 'webp');
        assert.equal(opt.width, 500);
        assert.equal(opt.height, 300);
        assert.ok(Buffer.isBuffer(opt.buffer));
        const optMeta = await sharp(opt.buffer).metadata();
        assert.equal(optMeta.format, 'webp');
        assert.equal(optMeta.width, 500);
        assert.equal(optMeta.height, 300);

        const vars = await api.variants(input, [250, 500]);
        assert.ok(Array.isArray(vars));
        assert.equal(vars.length, 2);
        for (const [v, [w, h]] of [[vars[0], [250, 150]], [vars[1], [500, 300]]]) {
          assert.equal(v.format, 'webp');
          assert.equal(v.width, w);
          assert.equal(v.height, h);
          assert.ok(Buffer.isBuffer(v.buffer));
          const meta = await sharp(v.buffer).metadata();
          assert.equal(meta.format, 'webp');
          assert.equal(meta.width, w);
          assert.equal(meta.height, h);
        }
        `,
      ],
      installDir,
      { COMPAT_INPUT: inputPath }
    );

    // 3. CLI via installed dist/cli.js using node
    const outputPath = path.join(tmpDir, 'output.webp');
    const cliStdout = runNode(
      [cliPath, inputPath, '--output', outputPath, '--width', '800', '--json'],
      installDir
    );
    const cliResult = JSON.parse(cliStdout.trim());
    assert.ok(cliResult && typeof cliResult === 'object', 'CLI --json must output an object');
    assert.equal(cliResult.schemaVersion, 1);
    assert.equal(cliResult.ok, true);
    assert.equal(cliResult.width, 800);
    assert.equal(typeof cliResult.thresholdMet, 'boolean');
    assert.equal('buffer' in cliResult, false, 'CLI JSON must not include buffer');
    assert.ok(fs.existsSync(outputPath), 'CLI must create output file');
    const outputBytes = fs.readFileSync(outputPath);
    assert.ok(outputBytes.length > 0, 'CLI output file must be non-empty');
    const cliMeta = await sharp(outputBytes).metadata();
    assert.equal(cliMeta.format, 'webp');
    assert.equal(cliMeta.width, 800);
    assert.equal(cliMeta.height, 480);

    // 4. Second CLI run to the same output path must reject with exit code 1 and preserve bytes
    let secondFailed = false;
    try {
      runNode(
        [cliPath, inputPath, '--output', outputPath, '--width', '800', '--json'],
        installDir
      );
    } catch (err) {
      secondFailed = true;
      assert.equal(err.status, 1, 'Second CLI run to same output path must exit with code 1');
    }
    assert.ok(secondFailed, 'Second CLI run to same output path must reject');
    const outputAfter = fs.readFileSync(outputPath);
    assert.equal(Buffer.compare(outputAfter, outputBytes), 0, 'Existing output bytes must be preserved');

    // 5. Input file must remain unchanged
    const inputAfter = fs.readFileSync(inputPath);
    assert.equal(Buffer.compare(inputAfter, inputBefore), 0, 'Input file must not be overwritten');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
