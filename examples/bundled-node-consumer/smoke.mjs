// Clean-install check: pack the checkout, build the bundle from that tarball, then run the
// bundle in a separate directory where Sharp is the only installed package.
import assert from 'node:assert/strict';
import { exec, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const example = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const node = promisify(execFile);
// npm is a .cmd shim on Windows, so it needs a shell and therefore a command string.
const npm = (command, cwd) => promisify(exec)(`npm ${command} --no-audit --no-fund`, { cwd });

assert.ok(existsSync(join(root, 'dist/index.js')), 'run `npm ci && npm run build` in the repository root first');

// Outside the checkout, so nothing can resolve from the repository's node_modules.
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'bundled-node-consumer-')));
try {
  const [builder, deploy, bare] = ['builder', 'deploy', 'bare'].map((name) => join(tmp, name));
  for (const dir of [builder, deploy, bare]) mkdirSync(dir);
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'build.mjs', 'src']) {
    cpSync(join(example, file), join(builder, file), { recursive: true });
  }
  for (const file of ['package.json', 'package-lock.json']) cpSync(join(example, file), join(deploy, file));

  const [{ stdout: packed }] = await Promise.all([
    npm(`pack --json --ignore-scripts --pack-destination "${tmp}"`, root),
    npm('ci', builder),
    npm('ci --omit=dev', deploy),
  ]);
  await npm(`install --no-save --no-package-lock "${join(tmp, JSON.parse(packed)[0].filename)}"`, builder);

  await npm('run typecheck', builder);
  const bundle = join(builder, 'dist/server.cjs');
  const buildOnce = async () => {
    await npm('run build', builder);
    return createHash('sha256').update(readFileSync(bundle)).digest('hex');
  };
  const sha256 = await buildOnce();
  assert.equal(await buildOnce(), sha256, 'two builds of the same input must be identical');
  console.log(`build: reproducible, sha256 ${sha256}`);

  for (const dir of [deploy, bare]) cpSync(bundle, join(dir, 'dist/server.cjs'));
  for (const name of ['image-optimizer-ssim', 'ssim.js', 'esbuild']) {
    assert.equal(existsSync(join(deploy, 'node_modules', name)), false, `${name} must not be deployed`);
  }

  const { stdout } = await node(process.execPath, ['dist/server.cjs'], { cwd: deploy });
  const result = JSON.parse(stdout);
  assert.equal(result.sharp, '0.35.6');
  assert.equal(result.addons.length, 1, 'exactly one native addon must be loaded');
  const imgDir = join(deploy, 'node_modules', '@img') + sep;
  assert.ok(result.addons[0].startsWith(imgDir), `native addon resolved outside the clean install: ${result.addons[0]}`);
  console.log(`native: @img/${result.addons[0].slice(imgDir.length).replaceAll(sep, '/')}`);

  // Sharp reports AVIF as its HEIF container.
  assert.deepEqual(
    result.images.map(({ requested, decodedAs, width, height }) => [requested, decodedAs, width, height]),
    [['webp', 'webp', 240, 160], ['jpeg', 'jpeg', 240, 160], ['avif', 'heif', 240, 160]],
  );
  for (const { requested, bytes, ssim } of result.images) {
    assert.ok(bytes > 0 && ssim >= 0.95);
    console.log(`decoded: ${requested} 240x160, ${bytes} bytes, ssim ${ssim.toFixed(4)}`);
  }

  await assert.rejects(
    node(process.execPath, ['dist/server.cjs'], { cwd: bare }),
    (error) => error.code === 1 && /Cannot find module 'sharp'/.test(error.stderr),
  );
  console.log("without Sharp: fails with Cannot find module 'sharp', as expected");
  console.log('Bundled Node consumer checks passed.');
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
