import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const integrationDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(integrationDir, '..', '..', '..');
const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const npmCommand = process.platform === 'win32' && fs.existsSync(npmCli) ? process.execPath : 'npm';
const npmArgsPrefix = npmCommand === process.execPath ? [npmCli] : [];
const maxInputBytes = 16 * 1024 * 1024;
const pinnedVersions = {
  '@sveltejs/adapter-node': '6.0.8',
  '@sveltejs/kit': '3.7.0',
  'image-optimizer-ssim': '0.5.0',
  sharp: '0.35.6',
  svelte: '5.63.0',
  vite: '8.4.6',
};

function run(command, args, cwd, label) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) throw new Error(`${label} could not start: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(
      `${label} failed with exit code ${result.status}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not allocate a loopback port')));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

async function waitForServer(child, url, output) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`SvelteKit server exited before readiness\n${output()}`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.status === 405 || response.status === 404) return;
      await response.body?.cancel();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`Timed out waiting for the SvelteKit server\n${output()}`);
}

function stopServer(child, output) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`SvelteKit server did not shut down after SIGTERM\n${output()}`));
    }, 8000);
    timer.unref();
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (signal !== null || code !== 0) {
        reject(new Error(`SvelteKit server shutdown was not clean (code=${code}, signal=${signal})\n${output()}`));
      } else {
        resolve();
      }
    });
    child.send('SIGTERM');
  });
}

async function postImage(url, input) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: input,
    signal: AbortSignal.timeout(20000),
  });
}

async function assertOptimizedResponse(response, sharp, label) {
  assert.equal(response.status, 200, `${label}: expected HTTP 200`);
  assert.match(response.headers.get('content-type') ?? '', /^image\/webp/);
  const score = Number(response.headers.get('x-optimized-ssim'));
  assert.ok(Number.isFinite(score) && score >= 0.98, `${label}: expected SSIM >= 0.98`);
  const output = Buffer.from(await response.arrayBuffer());
  const metadata = await sharp(output).metadata();
  assert.equal(metadata.format, 'webp', `${label}: output must decode as WebP`);
  assert.equal(metadata.width, 64);
  assert.equal(metadata.height, 48);
}

async function testChunkedOverflow(url) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const request = http.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
    }, (response) => {
      response.resume();
      response.once('end', () => finish({ status: response.statusCode }));
    });
    request.once('error', (error) => {
      if (error.code === 'ECONNRESET' || error.code === 'EPIPE') {
        finish({ reset: error.code });
      } else if (!settled) {
        reject(error);
      }
    });
    request.setTimeout(20000, () => request.destroy(new Error('Chunked overflow timed out')));

    const chunk = Buffer.alloc(1024 * 1024, 0x41);
    for (let sent = 0; sent <= maxInputBytes; sent += chunk.length) {
      if (request.destroyed) break;
      request.write(chunk);
    }
    request.end();
  });
}

async function verifyConsumer() {
  const projectDir = process.env.SVELTEKIT_CONSUMER_DIR ?? process.cwd();
  const packageJsonPath = path.join(projectDir, 'package.json');
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  const consumerRequire = createRequire(packageJsonPath);
  const sharp = consumerRequire('sharp');
  for (const [name, expected] of Object.entries(pinnedVersions)) {
    const packagePath = path.join(projectDir, 'node_modules', name, 'package.json');
    const actual = JSON.parse(fs.readFileSync(packagePath, 'utf8')).version;
    assert.equal(actual, expected, `${name} runtime version`);
  }

  let child;
  let stdout = '';
  let stderr = '';
  let failure;
  try {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}/optimize`;
    child = spawn(process.execPath, [
      '--require',
      path.join(projectDir, 'shutdown-signal-hook.cjs'),
      'start.mjs',
    ], {
      cwd: projectDir,
      env: {
        ...process.env,
        BODY_SIZE_LIMIT: 'Infinity',
        HOST: '127.0.0.1',
        PORT: String(port),
        SHUTDOWN_TIMEOUT: '5',
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const output = () => `--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`;
    await waitForServer(child, baseUrl, output);

    const source = sharp({
      create: { width: 64, height: 48, channels: 3, background: { r: 64, g: 128, b: 192 } },
    });
    const webp = await source.clone().webp().toBuffer();
    const avif = await source.clone().avif().toBuffer();
    await assertOptimizedResponse(await postImage(baseUrl, webp), sharp, 'WebP source');
    await assertOptimizedResponse(await postImage(baseUrl, avif), sharp, 'AVIF source');

    const invalid = await postImage(baseUrl, Buffer.from('not-an-image'));
    assert.equal(invalid.status, 400, 'Invalid image must return HTTP 400');
    assert.equal((await invalid.json()).code, 'INVALID_INPUT');

    const oversized = await postImage(baseUrl, Buffer.alloc(maxInputBytes + 1, 0x41));
    assert.equal(oversized.status, 413, 'Declared oversized body must return HTTP 413');

    const chunked = await testChunkedOverflow(baseUrl);
    assert.equal(chunked.status, 413, `Chunked overflow must return HTTP 413: ${JSON.stringify(chunked)}`);

    await stopServer(child, output);
    child = undefined;

    const npmVersion = run(npmCommand, [...npmArgsPrefix, '--version'], repoRoot, 'npm version');
    const sharpPackage = JSON.parse(
      fs.readFileSync(path.join(projectDir, 'node_modules', 'sharp', 'package.json'), 'utf8'),
    );
    console.log([
      'SvelteKit Node adapter integration: PASS',
      `Node ${process.version}; npm ${npmVersion}; platform ${process.platform}-${process.arch}`,
      `SvelteKit ${packageJson.devDependencies['@sveltejs/kit']}; adapter-node ${packageJson.devDependencies['@sveltejs/adapter-node']}; Svelte ${packageJson.devDependencies.svelte}; Vite ${packageJson.devDependencies.vite}`,
      `image-optimizer-ssim ${pinnedVersions['image-optimizer-ssim']}; Sharp ${sharpPackage.version}; libvips ${sharp.versions.vips}`,
      'Production build and loopback WebP/AVIF, invalid input, declared/chunked overflow, and SIGTERM shutdown checks passed.',
    ].join('\n'));
  } catch (error) {
    failure = error;
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        await stopServer(child, () => `--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`);
      } catch (shutdownError) {
        if (failure) console.error(`Server cleanup failed: ${shutdownError.message}`);
        else failure = shutdownError;
      }
    }
  }
  if (failure) throw failure;
}

async function main() {
  const tempBase = process.platform === 'win32'
    ? path.join(repoRoot, 'node_modules', '.cache')
    : os.tmpdir();
  fs.mkdirSync(tempBase, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(tempBase, 'image-optimizer-sveltekit-'));
  const packDir = path.join(tempRoot, 'pack');
  const projectDir = path.join(tempRoot, 'consumer');
  fs.mkdirSync(packDir);
  fs.mkdirSync(projectDir);
  let failure;

  try {
    run(npmCommand, [...npmArgsPrefix, 'run', 'build'], repoRoot, 'Root package build');
    run(npmCommand, [...npmArgsPrefix, 'pack', '--pack-destination', packDir], repoRoot, 'Local package pack');
    const tarballName = fs.readdirSync(packDir).find((name) => name.endsWith('.tgz'));
    assert.ok(tarballName, 'npm pack did not create a package tarball');
    const tarballPath = path.join(packDir, tarballName);
    fs.cpSync(integrationDir, projectDir, {
      recursive: true,
      filter: (source) => {
        const relative = path.relative(integrationDir, source);
        return relative === '' || relative !== 'smoke.mjs';
      },
    });
    fs.copyFileSync(tarballPath, path.join(projectDir, tarballName));

    const packageJsonPath = path.join(projectDir, 'package.json');
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    packageJson.dependencies['image-optimizer-ssim'] = `file:./${tarballName}`;
    fs.writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
    run(npmCommand, [...npmArgsPrefix, 'install', '--no-audit', '--no-fund'], projectDir, 'Isolated consumer install');
    run(npmCommand, [...npmArgsPrefix, 'run', 'build'], projectDir, 'SvelteKit production build');

    const verification = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--verify-consumer'], {
      cwd: projectDir,
      encoding: 'utf8',
      env: { ...process.env, SVELTEKIT_CONSUMER_DIR: projectDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (verification.error) {
      throw new Error(`Consumer integration test could not start: ${verification.error.message}`);
    }
    if (verification.status !== 0) {
      throw new Error(
        `Consumer integration test failed with exit code ${verification.status}\n--- stdout ---\n${verification.stdout}\n--- stderr ---\n${verification.stderr}`,
      );
    }
    console.log(verification.stdout.trim());
  } catch (error) {
    failure = error;
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (cleanupError) {
      if (failure) console.error(`Temporary-file cleanup failed: ${cleanupError.message}`);
      else failure = cleanupError;
    }
  }
  if (failure) throw failure;
}

const task = process.argv[2] === '--verify-consumer' ? verifyConsumer() : main();
task.catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
