import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { ssim } from 'ssim.js';
import { optimize, variants, OptimizerError, OptimizerErrorCode, OptimizeOptions } from '../src';
import { grain, photo } from './fixtures';

test('smaller than the input, at least minSsim, quality within the range', async () => {
  const input = await photo();
  const r = await optimize(input);
  assert.equal(r.format, 'webp');
  assert.ok(r.buffer.length < input.length, `${r.buffer.length} >= ${input.length}`);
  assert.ok(r.ssim >= 0.98, `ssim ${r.ssim}`);
  assert.ok(r.quality >= 70 && r.quality <= 90);
  assert.equal((await sharp(r.buffer).metadata()).format, 'webp');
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
  assert.equal((await sharp(r.buffer).metadata()).orientation, undefined);
  const resized = await optimize(input, { width: 100 });
  const reference = await sharp(input).rotate().resize(100).png().toBuffer();
  assert.deepEqual([resized.width, resized.height], [100, 200]);
  assert.equal(resized.ssim, ssim(await rgba(reference), await rgba(resized.buffer)).mssim);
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

function rejects(promise: Promise<unknown>, code: OptimizerErrorCode) {
  return assert.rejects(promise, (error) => error instanceof OptimizerError && error.code === code);
}

async function rgba(input: Buffer) {
  const { data, info: { width, height } } = await sharp(input).toColourspace('srgb')
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width, height, data: new Uint8ClampedArray(data) };
}

test('default miss returns max quality with measured metadata, strict mode rejects', async () => {
  const input = await grain();
  const result = await optimize(input);
  assert.equal(result.quality, 90);
  assert.equal(result.thresholdMet, false);
  assert.equal(result.targetSsim, 0.98);
  assert.ok(result.actualSsim < result.targetSsim);
  assert.equal(result.ssim, result.actualSsim);
  assert.equal(result.ssim, ssim(await rgba(input), await rgba(result.buffer)).mssim);
  assert.deepEqual(result, await optimize(input, { onThresholdFailure: 'best-effort' }));
  await rejects(optimize(input, { onThresholdFailure: 'throw' }), 'THRESHOLD_NOT_MET');
  await rejects(variants(input, [96], { onThresholdFailure: 'throw' }), 'THRESHOLD_NOT_MET');
  const fallback = await optimize(input, { onThresholdFailure: 'lossless' });
  assert.ok(fallback.lossless && fallback.thresholdMet);
  assert.deepEqual(await rgba(fallback.buffer), await rgba(input));
});

test('both lossless paths measure hidden RGB changes and preserve alpha, even on a miss', async () => {
  const input = await grain(8, true);
  const before = await rgba(input);
  const direct = await optimize(input, { lossless: true });
  assert.deepEqual(await optimize(input, { onThresholdFailure: 'lossless' }), direct);
  assert.equal(direct.quality, 100);
  assert.ok(direct.lossless && !direct.thresholdMet);
  assert.equal(direct.actualSsim, ssim(before, await rgba(direct.buffer)).mssim);
  await rejects(optimize(input, { lossless: true, onThresholdFailure: 'throw' }), 'THRESHOLD_NOT_MET');
  const alpha = (data: Uint8ClampedArray) => data.filter((_, i) => i % 4 === 3);
  for (const result of [direct, await optimize(input)]) {
    assert.deepEqual(alpha((await rgba(result.buffer)).data), alpha(before.data));
  }
});

test('independent Sharp grid checks non-monotonic bytes, score recovery, ties and endpoints', async () => {
  for (const [levels, minSsim, expected] of [[8, 0, 75], [4, 0.979, 85], [2, 0, 75], [64, 0, 71]]) {
    const input = await grain(levels);
    const reference = await rgba(input);
    const candidates = [];
    for (const quality of [90, 85, 80, 75, 71]) {
      const buffer = await sharp(input).webp({ quality, effort: 5 }).toBuffer();
      const score = ssim(reference, await rgba(buffer)).mssim;
      if (score >= minSsim) candidates.push({ quality, buffer });
    }
    candidates.sort((a, b) => a.buffer.length - b.buffer.length || b.quality - a.quality);
    assert.equal(candidates[0].quality, expected);
    const actual = await optimize(input, { minQuality: 71, minSsim });
    assert.ok(actual.thresholdMet);
    assert.equal(actual.quality, candidates[0].quality);
    assert.deepEqual(actual.buffer, candidates[0].buffer);
  }
  const input = await grain(64);
  const single = await optimize(input, { minQuality: 100, maxQuality: 100, maxEvaluations: 1 });
  assert.equal(single.quality, 100);
  assert.equal(single.lossless, false);
  const boundary = await optimize(input, { minSsim: single.ssim, minQuality: 100, maxQuality: 100 });
  assert.equal(boundary.thresholdMet, true);
});

test('rejects invalid JS options before decoding, including NaN and conflicting modes', async () => {
  const input = Buffer.from('invalid image');
  const invalid: unknown[] = [null, false, [], new Date(), { onThresholdFail: 'throw' }, { minSsim: -0.1 }, { minSsim: 1.01 },
    { maxQuality: 101 }, { lossless: 1 }, { onThresholdFailure: 'ignore' },
    { lossless: true, onThresholdFailure: 'lossless' }, { minQuality: 91 }, { width: 16384 }];
  invalid.push({ maxSsimDimension: 1025 });
  for (const key of ['width', 'minQuality', 'maxQuality', 'step', 'maxInputBytes', 'maxInputPixels', 'maxSsimDimension',
    'maxVariants', 'maxEvaluations', 'minSsim']) {
    for (const value of [NaN, Infinity, -Infinity, '2', null, ...(key === 'minSsim' ? [] : [0, -1, 1.5, 2 ** 53])])
      invalid.push({ [key]: value });
  }
  for (const key of ['minQuality', 'maxQuality', 'step']) invalid.push({ lossless: true, [key]: 80 });
  for (const options of invalid) await rejects(optimize(input, options as OptimizeOptions), 'INVALID_OPTIONS');
  for (const widths of [[], [10, 0], [1.5], [Infinity], [NaN], Array(2), '10', null])
    await rejects(variants(input, widths as number[]), 'INVALID_OPTIONS');
  await rejects(variants(input, [1], { width: 1 } as OptimizeOptions), 'INVALID_OPTIONS');
});

test('bad buffers and corrupt or truncated input have stable errors', async () => {
  const png = await grain();
  for (const input of [null, 'path.jpg', new Uint8Array(5), Buffer.alloc(0), Buffer.from('bad'), png.subarray(0, 80)])
    await rejects(optimize(input as Buffer), 'INVALID_INPUT');
});

test('byte, source pixel, variant and total work limits include boundaries and possible fallback', async () => {
  const input = await grain();
  const limits = { maxInputBytes: input.length, maxInputPixels: 96 * 64, maxVariants: 2, maxEvaluations: 12 };
  const options = { ...limits, onThresholdFailure: 'lossless' } as const;
  assert.equal((await variants(input, [96, 32], options)).length, 2);
  for (const key of Object.keys(limits) as (keyof typeof limits)[])
    await rejects(variants(input, [8, 32], { ...options, [key]: limits[key] - 1 }), 'LIMIT_EXCEEDED');
  await rejects(optimize(input, { minQuality: 71, maxEvaluations: 4 }), 'LIMIT_EXCEEDED');
  await rejects(optimize(input, { minQuality: 1, maxQuality: 100, step: 1 }), 'LIMIT_EXCEEDED');
  await rejects(variants(input, Array(9).fill(10)), 'LIMIT_EXCEEDED');
  await rejects(optimize(Buffer.alloc(16 * 1024 * 1024 + 1)), 'LIMIT_EXCEEDED');
  const large = await sharp({ create: { width: 2049, height: 2048, channels: 3, background: 'red' } }).png().toBuffer();
  await rejects(optimize(large, { width: 1 }), 'LIMIT_EXCEEDED');
  assert.equal((await optimize(large, { width: 1, maxInputPixels: 2049 * 2048 })).width, 1);
  const tall = await grain(8, false, 1, 16384);
  await rejects(optimize(tall), 'LIMIT_EXCEEDED');
});

test('duplicates, tiny and narrow images keep order and use a valid SSIM window', async () => {
  const widths = [5, 1, 10, 5];
  const pending = variants(await grain(8, false, 5, 100), widths, { lossless: true, maxEvaluations: 4 });
  widths.reverse();
  const results = await pending;
  assert.deepEqual(results.map(r => [r.requestedWidth, r.width, r.height]),
    [[5, 5, 100], [1, 1, 20], [10, 5, 100], [5, 5, 100]]);
  for (const r of results) assert.ok(r.ssim > 0.99 && r.ssim <= 1);
  const tiny = await optimize(await grain(8, false, 1, 1));
  assert.deepEqual([tiny.measurementWidth, tiny.measurementHeight], [1, 1]);
  assert.ok(Number.isFinite(tiny.ssim));
});

test('bounded SSIM measures identical resized RGBA pipelines and preserves fixed-quality bytes', async () => {
  const input = await grain(8, true, 640, 400);
  const options = { minQuality: 80, maxQuality: 80 };
  const result = await optimize(input, options);
  assert.deepEqual([result.width, result.height], [640, 400]);
  assert.deepEqual([result.measurementWidth, result.measurementHeight], [512, 320]);
  const encoded = await sharp(input).webp({ quality: 80, effort: 5 }).toBuffer();
  assert.deepEqual(result.buffer, encoded);

  async function prepare(source: Buffer) {
    const { data, width, height } = await rgba(source);
    const resized = await sharp(Buffer.from(data), { raw: { width, height, channels: 4 } })
      .resize(512, 512, { fit: 'inside', kernel: 'lanczos3', withoutEnlargement: true })
      .raw().toBuffer({ resolveWithObject: true });
    return { width: resized.info.width, height: resized.info.height, data: new Uint8ClampedArray(resized.data) };
  }
  const expected = Math.min(1, ssim(await prepare(input), await prepare(encoded), { downsample: false }).mssim);
  assert.equal(result.actualSsim, expected);
  assert.ok(expected < 1);
  const strict = { ...options, onThresholdFailure: 'throw' } as const;
  assert.equal((await optimize(input, { ...strict, minSsim: expected })).thresholdMet, true);
  await rejects(optimize(input, { ...strict, minSsim: expected + Number.EPSILON }), 'THRESHOLD_NOT_MET');
  const [variant] = await variants(input, [640], { ...options, maxSsimDimension: 128 });
  assert.deepEqual([variant.measurementWidth, variant.measurementHeight], [128, 80]);
  assert.deepEqual(variant.buffer, encoded);
});

test('longest edge bounds measurement in both directions for one-pixel strips', async () => {
  for (const [width, height] of [[12000, 1], [1, 12000]]) {
    const input = await grain(8, false, width, height);
    const result = await optimize(input, { lossless: true });
    assert.deepEqual([result.width, result.height], [width, height]);
    assert.deepEqual([result.measurementWidth, result.measurementHeight], [Math.min(512, width), Math.min(512, height)]);
    assert.equal(result.actualSsim, 1);
    const minimal = await optimize(input, { lossless: true, maxSsimDimension: 1 });
    assert.deepEqual([minimal.measurementWidth, minimal.measurementHeight], [1, 1]);
    assert.equal(minimal.actualSsim, 1);
  }
});

test('reports finite below-1 SSIM and threshold miss on tiny and strip RGBA inputs at q1', async () => {
  const cases: Array<[number, number, number, number]> = [
    [1, 1, 1, 1],
    [2, 2, 2, 2],
    [16383, 1, 512, 1],
    [16000, 2, 512, 1],
  ];
  for (const [width, height, measurementWidth, measurementHeight] of cases) {
    const raw = Buffer.alloc(width * height * 4);
    for (let j = 0; j < width * height; j++) {
      raw[j * 4] = (31 * j + 17) % 256;
      raw[j * 4 + 1] = (7 * j + 19) % 256;
      raw[j * 4 + 2] = (17 * j + 71) % 256;
      raw[j * 4 + 3] = j % 5 ? 255 : 131;
    }
    const input = await sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer();
    const result = await optimize(input, { minQuality: 1, maxQuality: 1, minSsim: 1 });
    assert.deepEqual([result.width, result.height], [width, height]);
    assert.deepEqual([result.measurementWidth, result.measurementHeight], [measurementWidth, measurementHeight]);
    assert.equal(Number.isFinite(result.actualSsim), true);
    assert.ok(result.actualSsim >= 0 && result.actualSsim < 1);
    assert.equal(result.thresholdMet, false);
    const meta = await sharp(result.buffer).metadata();
    assert.equal(meta.format, 'webp');
  }
});

test('normalizes grayscale, CMYK and ICC-tagged inputs and strips metadata', async () => {
  const input = await photo(80, 48);
  for (const source of [
    await sharp(input).toColourspace('b-w').png().toBuffer(),
    await sharp(input).toColourspace('cmyk').jpeg().toBuffer(),
    await sharp(input).withIccProfile('p3').png().toBuffer(),
    await sharp(input).webp().toBuffer(),
    await sharp(input).gif().toBuffer(),
    await sharp(input).tiff().toBuffer(),
    await sharp(input).avif().toBuffer(),
  ]) {
    const output = await optimize(source, { lossless: true });
    assert.deepEqual(await rgba(output.buffer), await rgba(source));
    const meta = await sharp(output.buffer).metadata();
    assert.equal(meta.hasProfile, false);
    assert.equal(meta.exif, undefined);
  }
});

test('rejects vector, animated WebP/GIF/PNG and multipage TIFF', async () => {
  // Two synthetic 1x1 frames in each format. Sharp 0.33 does not expose APNG pages.
  const gif = Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401002c00000000010001000002024c01003b', 'hex');
  const apng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAABAAAAAQAAAAAAAAAAAAEACgAAWn8w0AAAAA1JREFUeJxj+M/A8B8ABQAB/4mZPR0AAAAaZmNUTAAAAAEAAAABAAAAAQAAAAAAAAAAAAEACgAAwQzaBAAAABFmZEFUAAAAAnicY2D4z/AfAAQBAf9i5+mcAAAAAElFTkSuQmCC', 'base64');
  const sequence = await sharp(await grain()).avif().toBuffer();
  sequence.write('avis', 24); // Mark the file as AVIF sequence compatible.
  for (const source of [gif, apng, sequence, await sharp(gif, { animated: true }).webp().toBuffer(),
    await sharp(gif, { animated: true }).tiff().toBuffer(),
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="20"/>')])
    await rejects(optimize(source), 'UNSUPPORTED_FORMAT');
});

test('size statistics include negative savings when re-encoding a small input', async () => {
  const input = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'red' } })
    .webp({ lossless: true }).toBuffer();
  const result = await optimize(input);
  assert.equal(result.originalSize, input.length);
  assert.equal(result.optimizedSize, result.buffer.length);
  assert.equal(result.bytesSaved, input.length - result.buffer.length);
  assert.ok(result.bytesSaved < 0);
  assert.equal(result.compressionPercentage, 100 * result.bytesSaved / input.length);
});
