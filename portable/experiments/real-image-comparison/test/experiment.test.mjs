import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ssimPackage from 'ssim.js';
import { LIMITS } from '../../../src/contract.js';
import { loadCorpus, sha256, validateManifest } from '../lib/corpus.mjs';
import { median, psnrRgb, ssimFullResolution } from '../lib/metrics.mjs';
import { summarize } from '../lib/report.mjs';

const referenceSsim = ssimPackage.ssim ?? ssimPackage;

function image(width, height, pixel) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) data.set([...pixel(x, y), 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

const pattern = (x, y) => [(x * 5 + y * 3) % 256, (x * y) % 256, 128 + 100 * Math.sin(x / 4)];
const noisy = (x, y) => pattern(x, y).map((v) => v + (((x * 7919 + y * 104729) % 41) - 20));

test('independent SSIM agrees with a reference implementation without sharing its code', () => {
  const a = image(64, 48, pattern);
  const b = image(64, 48, noisy);
  const expected = referenceSsim(a, b, { ssim: 'original', downsample: false }).mssim;
  const actual = ssimFullResolution(a, b);
  assert.ok(actual < 0.99, `test images should differ, got ${actual}`);
  assert.ok(Math.abs(actual - expected) < 1e-3, `${actual} vs ${expected}`);
});

test('metrics handle identical, uniformly shifted and mismatched images', () => {
  const a = image(16, 16, () => [100, 100, 100]);
  const shifted = image(16, 16, () => [110, 110, 110]);
  assert.ok(Math.abs(ssimFullResolution(a, a) - 1) < 1e-12);
  assert.equal(psnrRgb(a, a), Infinity);
  assert.ok(Math.abs(psnrRgb(a, shifted) - 20 * Math.log10(255 / 10)) < 1e-9);
  assert.throws(() => psnrRgb(a, image(16, 17, () => [0, 0, 0])), /Cannot compare/);
  assert.throws(() => ssimFullResolution(image(10, 16, () => [0, 0, 0]), image(10, 16, () => [0, 0, 0])), /at least 11px/);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
});

test('bundled manifest is valid and covers every rejection category it can', async () => {
  const manifest = validateManifest(JSON.parse(await fs.readFile(path.join(import.meta.dirname, '../corpus.json'), 'utf8')));
  const expectations = new Set(manifest.images.map((entry) => entry.expect));
  for (const code of ['supported', 'UNSUPPORTED_JPEG_METADATA', 'UNSUPPORTED_JPEG_ENCODING', 'UNSUPPORTED_JPEG_COLOR',
    'OVERSIZED_JPEG', 'MALFORMED_JPEG']) {
    assert.ok(expectations.has(code), `no image expects ${code}`);
  }
});

test('manifest entries need a hash, a licence, one location and an expectation', () => {
  const valid = { id: 'a', file: 'a.jpg', sha256: '0'.repeat(64), source: 's', license: 'l', expect: 'supported' };
  validateManifest({ images: [valid] });
  for (const change of [{ sha256: 'x' }, { license: '' }, { url: 'https://example.com/a.jpg' }, { expect: 'maybe' },
    { file: undefined, url: 'http://example.com/a.jpg' }]) {
    assert.throws(() => validateManifest({ images: [{ ...valid, ...change }] }));
  }
  assert.throws(() => validateManifest({ images: [valid, valid] }), /duplicate/);
});

test('a file that does not match its pinned hash fails the run instead of being skipped', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'real-image-comparison-'));
  t.after(() => fs.rm(dir, { recursive: true }));
  const bytes = Buffer.from('not really a jpeg');
  await fs.writeFile(path.join(dir, 'a.jpg'), bytes);
  const entry = { id: 'a', file: 'a.jpg', sha256: sha256(bytes), source: 's', license: 'l', expect: 'MALFORMED_JPEG' };
  const manifest = path.join(dir, 'corpus.json');
  await fs.writeFile(manifest, JSON.stringify({ images: [entry] }));
  assert.deepEqual((await loadCorpus(manifest, dir))[0].bytes, bytes);
  await fs.writeFile(path.join(dir, 'a.jpg'), 'changed');
  await assert.rejects(loadCorpus(manifest, dir), /does not match its pinned sha256/);
});

test('strict misses are counted but never enter the bytes ratio', () => {
  const ok = (bytes) => ({ ok: true, bytes, width: 1, height: 1, quality: 50 });
  const miss = { ok: false, code: 'THRESHOLD_MISS' };
  const summary = summarize([
    { portable: ok(110), sharp: ok(100) },
    { portable: miss, sharp: ok(100) },
    { portable: ok(1), sharp: miss },
  ]);
  assert.deepEqual([summary.bothMet, summary.portableMissed, summary.sharpMissed], [1, 1, 1]);
  assert.equal(summary.byteRatio, 1.1);
  assert.equal(summarize([{ portable: miss, sharp: miss }]).byteRatio, null);
});

test('portable limits this experiment relies on are unchanged', () => {
  assert.deepEqual([LIMITS.maxSourceBytes, LIMITS.maxPixels, LIMITS.maxDimension, LIMITS.measureMaxEdge, LIMITS.maxQualities],
    [4 * 1024 * 1024, 1_000_000, 4096, 256, 5]);
});
