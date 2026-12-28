import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import test from 'node:test';
import { buildAssets } from '../pipeline.mjs';

const optimizerOptions = { maxQuality: 80, minQuality: 80, minSsim: 0.9 };

async function workspace(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'image-optimizer-assets-'));
  const sourceDir = path.join(root, 'images');
  const outputDir = path.join(root, 'generated');
  await mkdir(sourceDir);
  await mkdir(outputDir);
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return { root, sourceDir, outputDir };
}

async function createImage(filename, color) {
  const buffer = await sharp({
    create: {
      width: 64,
      height: 48,
      channels: 3,
      background: color,
    },
  }).png().toBuffer();
  await writeFile(filename, buffer);
  return buffer;
}

test('incrementally rebuilds only changed content, options, or missing outputs', async (t) => {
  const { sourceDir, outputDir } = await workspace(t);
  const firstSource = path.join(sourceDir, 'first.png');
  const secondSource = path.join(sourceDir, 'second.png');
  const originalFirst = await createImage(firstSource, { r: 20, g: 90, b: 180 });
  const originalSecond = await createImage(secondSource, { r: 180, g: 90, b: 20 });

  const first = await buildAssets({ sourceDir, outputDir, options: optimizerOptions, concurrency: 2 });
  assert.deepEqual(first.rebuilt, ['first.png', 'second.png']);
  assert.deepEqual(first.skipped, []);
  const originalFingerprints = new Map(first.entries.map((entry) => [entry.source, entry.fingerprint]));

  const unchanged = await buildAssets({ sourceDir, outputDir, options: optimizerOptions, concurrency: 2 });
  assert.deepEqual(unchanged.rebuilt, []);
  assert.deepEqual(unchanged.skipped, ['first.png', 'second.png']);

  const changedFirst = await createImage(firstSource, { r: 10, g: 200, b: 90 });
  const changedContent = await buildAssets({ sourceDir, outputDir, options: optimizerOptions });
  assert.deepEqual(changedContent.rebuilt, ['first.png']);
  assert.deepEqual(changedContent.skipped, ['second.png']);
  assert.notEqual(changedContent.entries[0].fingerprint, originalFingerprints.get('first.png'));
  assert.equal(changedContent.entries[1].fingerprint, originalFingerprints.get('second.png'));

  const changedOptions = await buildAssets({
    sourceDir,
    outputDir,
    options: optimizerOptions,
    optionsBySource: { 'second.png': { width: 32 } },
  });
  assert.deepEqual(changedOptions.rebuilt, ['second.png']);
  assert.deepEqual(changedOptions.skipped, ['first.png']);
  const secondFingerprint = changedOptions.entries.find((entry) => entry.source === 'second.png').fingerprint;
  assert.notEqual(secondFingerprint, originalFingerprints.get('second.png'));

  await unlink(path.join(outputDir, 'first.webp'));
  const missingOutput = await buildAssets({
    sourceDir,
    outputDir,
    options: optimizerOptions,
    optionsBySource: { 'second.png': { width: 32 } },
  });
  assert.deepEqual(missingOutput.rebuilt, ['first.png']);
  assert.deepEqual(missingOutput.skipped, ['second.png']);

  const firstOutput = await sharp(await readFile(path.join(outputDir, 'first.webp'))).metadata();
  const secondOutput = await sharp(await readFile(path.join(outputDir, 'second.webp'))).metadata();
  assert.deepEqual([firstOutput.width, firstOutput.height], [64, 48]);
  assert.deepEqual([secondOutput.width, secondOutput.height], [32, 24]);
  assert.deepEqual(await readFile(secondSource), originalSecond);
  assert.deepEqual(await readFile(firstSource), changedFirst);
  assert.notDeepEqual(changedFirst, originalFirst);
});

test('deletes only stale manifest-tracked outputs and preserves unrelated files', async (t) => {
  const { sourceDir, outputDir } = await workspace(t);
  await createImage(path.join(sourceDir, 'keep.png'), { r: 10, g: 20, b: 30 });
  await createImage(path.join(sourceDir, 'remove.png'), { r: 30, g: 20, b: 10 });
  await buildAssets({ sourceDir, outputDir, options: optimizerOptions });
  const unrelatedPath = path.join(outputDir, 'unrelated.txt');
  const unrelatedWebpPath = path.join(outputDir, 'untracked.webp');
  await writeFile(unrelatedPath, 'do not delete');
  await writeFile(unrelatedWebpPath, 'also do not delete');

  await unlink(path.join(sourceDir, 'remove.png'));
  const result = await buildAssets({ sourceDir, outputDir, options: optimizerOptions });
  assert.deepEqual(result.deleted, ['remove.webp']);
  assert.deepEqual(result.skipped, ['keep.png']);
  assert.equal(await readFile(unrelatedPath, 'utf8'), 'do not delete');
  assert.equal(await readFile(unrelatedWebpPath, 'utf8'), 'also do not delete');
  await assert.rejects(readFile(path.join(outputDir, 'remove.webp')), { code: 'ENOENT' });
  await sharp(await readFile(path.join(outputDir, 'keep.webp'))).metadata();
});

test('rebuilds around an orphaned temporary file without reusing or deleting it', async (t) => {
  const { sourceDir, outputDir } = await workspace(t);
  await createImage(path.join(sourceDir, 'recover.png'), { r: 55, g: 110, b: 165 });
  const orphan = path.join(outputDir, '.recover.webp.interrupted.tmp');
  const partialWrite = Buffer.from('partial output from interrupted build');
  await writeFile(orphan, partialWrite);

  const result = await buildAssets({ sourceDir, outputDir, options: optimizerOptions });
  assert.deepEqual(result.rebuilt, ['recover.png']);
  assert.deepEqual(await readFile(orphan), partialWrite);
  const metadata = await sharp(await readFile(path.join(outputDir, 'recover.webp'))).metadata();
  assert.deepEqual([metadata.width, metadata.height], [64, 48]);
});

test('does not traverse a symlinked source directory', async (t) => {
  const { root, sourceDir, outputDir } = await workspace(t);
  const outside = path.join(root, 'outside');
  await mkdir(outside);
  await createImage(path.join(sourceDir, 'local.png'), { r: 15, g: 30, b: 45 });
  await createImage(path.join(outside, 'secret.png'), { r: 45, g: 30, b: 15 });
  await symlink(outside, path.join(sourceDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');

  const result = await buildAssets({ sourceDir, outputDir, options: optimizerOptions });
  assert.deepEqual(result.entries.map((entry) => entry.source), ['local.png']);
  await assert.rejects(readFile(path.join(outputDir, 'secret.webp')), { code: 'ENOENT' });
});

test('rejects output filename collisions before writing any outputs', async (t) => {
  const { sourceDir, outputDir } = await workspace(t);
  await createImage(path.join(sourceDir, 'same.png'), { r: 100, g: 30, b: 20 });
  await createImage(path.join(sourceDir, 'same.jpg'), { r: 20, g: 30, b: 100 });

  await assert.rejects(
    buildAssets({ sourceDir, outputDir, options: optimizerOptions }),
    /output filename collision/i,
  );
  assert.deepEqual(await readdir(outputDir), []);
});

test('rejects nested output directories before creating them', async (t) => {
  const { sourceDir } = await workspace(t);
  const nestedOutput = path.join(sourceDir, 'generated');

  await assert.rejects(
    buildAssets({ sourceDir, outputDir: nestedOutput, options: optimizerOptions }),
    /directories must be separate/i,
  );
  await assert.rejects(readdir(nestedOutput), { code: 'ENOENT' });
});

test('refuses to replace untracked outputs and preserves modified tracked outputs', async (t) => {
  const { sourceDir, outputDir } = await workspace(t);
  await createImage(path.join(sourceDir, 'image.png'), { r: 75, g: 125, b: 175 });
  const untracked = path.join(outputDir, 'image.webp');
  await writeFile(untracked, 'unrelated');
  await assert.rejects(
    buildAssets({ sourceDir, outputDir, options: optimizerOptions }),
    /untracked output/i,
  );
  assert.equal(await readFile(untracked, 'utf8'), 'unrelated');

  await unlink(untracked);
  await buildAssets({ sourceDir, outputDir, options: optimizerOptions });
  await writeFile(untracked, 'changed outside the pipeline');
  await assert.rejects(
    buildAssets({ sourceDir, outputDir, options: optimizerOptions }),
    /modified outside this pipeline/i,
  );
  assert.equal(await readFile(untracked, 'utf8'), 'changed outside the pipeline');
});
