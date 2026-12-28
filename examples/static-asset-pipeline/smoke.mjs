import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exampleDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(exampleDir, '..', '..');
const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const npmCommand = process.platform === 'win32' && fs.existsSync(npmCli) ? process.execPath : 'npm';
const npmArgsPrefix = npmCommand === process.execPath ? [npmCli] : [];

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

async function main() {
  const tempBase = process.platform === 'win32'
    ? path.join(repoRoot, 'node_modules', '.cache')
    : os.tmpdir();
  fs.mkdirSync(tempBase, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(tempBase, 'image-optimizer-static-assets-'));
  const packDir = path.join(tempRoot, 'pack');
  const consumerDir = path.join(tempRoot, 'consumer');
  fs.mkdirSync(packDir);
  fs.mkdirSync(consumerDir);
  let failure;

  try {
    run(npmCommand, [...npmArgsPrefix, 'run', 'build'], repoRoot, 'Root package build');
    run(npmCommand, [...npmArgsPrefix, 'pack', '--pack-destination', packDir], repoRoot, 'Local package pack');
    const tarball = fs.readdirSync(packDir).find((name) => name.endsWith('.tgz'));
    assert.ok(tarball, 'npm pack did not create a package tarball');
    fs.cpSync(exampleDir, consumerDir, {
      recursive: true,
      filter: (source) => {
        const relative = path.relative(exampleDir, source);
        return relative === '' || (relative !== 'smoke.mjs' && relative !== 'README.md');
      },
    });
    fs.copyFileSync(path.join(packDir, tarball), path.join(consumerDir, tarball));

    const packagePath = path.join(consumerDir, 'package.json');
    const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    packageJson.dependencies['image-optimizer-ssim'] = `file:./${tarball}`;
    fs.writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
    run(npmCommand, [...npmArgsPrefix, 'install', '--no-audit', '--no-fund'], consumerDir, 'Isolated consumer install');

    const tests = run(
      process.execPath,
      ['--test', 'test/pipeline.test.mjs'],
      consumerDir,
      'Static asset pipeline node:test suite',
    );
    const consumerRequire = createRequire(packagePath);
    const sharpPackage = JSON.parse(fs.readFileSync(
      path.join(consumerDir, 'node_modules', 'sharp', 'package.json'),
      'utf8',
    ));
    assert.equal(consumerRequire('image-optimizer-ssim/package.json').version, '0.5.0');
    assert.equal(sharpPackage.version, '0.35.6');
    const npmVersion = run(npmCommand, [...npmArgsPrefix, '--version'], repoRoot, 'npm version');
    console.log([
      'Incremental static asset pipeline: PASS',
      `Node ${process.version}; npm ${npmVersion}; image-optimizer-ssim 0.5.0; Sharp ${sharpPackage.version}`,
      tests,
    ].join('\n'));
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

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
