import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { optimize, variants } from '../src';

/** A 1200x800 photo-like image: gradients plus noise, so quality changes matter. */
async function photo(width = 1200, height = 800): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const n = (Math.sin(x * 0.05) + Math.cos(y * 0.07)) * 40 + ((x * 7919 + y * 104729) % 37);
      raw[i] = (x / width) * 200 + n;
      raw[i + 1] = (y / height) * 200 + n / 2;
      raw[i + 2] = 120 + n;
    }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
}

test('smaller than the input, at least minSsim, quality within the range', async () => {
  const input = await photo();
  const r = await optimize(input);
  assert.equal(r.format, 'webp');
  assert.ok(r.buffer.length < input.length, `${r.buffer.length} >= ${input.length}`);
  assert.ok(r.ssim >= 0.98, `ssim ${r.ssim}`);
  assert.ok(r.quality >= 70 && r.quality <= 90);
  assert.equal((await sharp(r.buffer).metadata()).format, 'webp');
});

test('a stricter minSsim never picks a lower quality', async () => {
  const input = await photo();
  const loose = await optimize(input, { minSsim: 0.9 });
  const strict = await optimize(input, { minSsim: 0.999 });
  assert.ok(strict.quality >= loose.quality);
});

test('never enlarges, keeps the aspect ratio', async () => {
  const input = await photo(600, 400);
  const r = await optimize(input, { width: 2048 });
  assert.deepEqual([r.width, r.height], [600, 400]);
  const s = await optimize(input, { width: 300 });
  assert.deepEqual([s.width, s.height], [300, 200]);
});

test('applies EXIF orientation (phone photo stays upright)', async () => {
  const input = await sharp(await photo(400, 200)).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const r = await optimize(input);
  assert.deepEqual([r.width, r.height], [200, 400]);
});

test('variants: one per width in order; lossless keeps transparency', async () => {
  const input = await photo();
  const v = await variants(input, [200, 800]);
  assert.deepEqual(v.map((x) => [x.requestedWidth, x.width]), [[200, 200], [800, 800]]);
  const logo = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const l = await optimize(logo, { lossless: true });
  assert.equal((await sharp(l.buffer).metadata()).hasAlpha, true);
});

test('rejects empty input and a bad range', async () => {
  await assert.rejects(optimize(Buffer.alloc(0)), /empty input/);
  await assert.rejects(optimize(Buffer.from('x'), { minQuality: 90, maxQuality: 80 }), /minQuality/);
});
