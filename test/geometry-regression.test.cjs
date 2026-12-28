'use strict';

// Run: npm run build && node --test test/geometry-regression.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { optimize, variants } = require('../dist');
const { ORIENTATIONS, createImage, toUpright, encode, decode, quadrants } = require('./geometry-fixtures/index.cjs');

const OUTPUT_FORMATS = ['webp', 'avif', 'jpeg', 'png'];

// One fixed quality: these tests check geometry, not the quality search.
const outputOptions = (format) => (format === 'png' ? { format } : { format, minQuality: 90, maxQuality: 90 });

/**
 * Expected size of an upright image under a width cap. Checked with PNG input only: JPEG input can
 * miss this height, as the last test records.
 */
function capped({ width, height }, cap = Infinity) {
  if (cap >= width) return [width, height];
  return [cap, Math.max(1, Math.round(height * cap / width))];
}

/** Checks the reported size against a separate decode of the output, and returns that decode. */
async function assertSize(result, expected, label) {
  const decoded = await decode(result.buffer);
  assert.deepEqual([decoded.width, decoded.height], expected, `${label}: decoded size`);
  assert.deepEqual([result.width, result.height], expected, `${label}: reported size`);
  return decoded;
}

/** Runs one width cap through every public path that resizes. */
async function resizeAll(input, width, options) {
  const [direct] = await variants(input, [width], options);
  const [reused] = await variants(input, [width], { ...options, reuseDecoded: true });
  return { optimize: await optimize(input, { ...options, width }), variants: direct, reuseDecoded: reused };
}

test('fixtures: the eight orientations are distinguishable and really stored as tags', async () => {
  const stored = createImage(61, 37);
  const patterns = ORIENTATIONS.map((orientation) => quadrants(toUpright(stored, orientation)));
  assert.equal(new Set(patterns).size, 8);
  for (const format of ['jpeg', 'png', 'webp', 'tiff']) {
    for (const orientation of ORIENTATIONS) {
      const input = await encode(stored, format, orientation);
      const meta = await sharp(input).metadata();
      assert.deepEqual([meta.width, meta.height, meta.orientation], [61, 37, orientation], format);
      assert.equal(quadrants(await decode(input)), patterns[0], `${format}: stored pixels must stay unrotated`);
    }
  }
});

test('every EXIF orientation gives exactly the upright pixels in lossless output', async () => {
  for (const stored of [createImage(61, 37), createImage(37, 61)]) {
    for (const orientation of ORIENTATIONS) {
      const input = await encode(stored, 'png', orientation);
      const upright = toUpright(stored, orientation);
      for (const options of [{ format: 'png' }, { format: 'webp', lossless: true }]) {
        const label = `${stored.width}x${stored.height} orientation ${orientation} to ${options.format}`;
        const decoded = await assertSize(await optimize(input, options), [upright.width, upright.height], label);
        assert.ok(decoded.data.equals(upright.data), `${label}: pixels`);
      }
    }
  }
});

test('every EXIF orientation is upright in every output format, resize path and width cap', async () => {
  const stored = createImage(61, 37);
  for (const orientation of ORIENTATIONS) {
    const input = await encode(stored, 'png', orientation);
    const upright = toUpright(stored, orientation);
    await Promise.all(OUTPUT_FORMATS.map(async (format) => {
      for (const cap of [20, upright.width, 500]) {
        const results = await resizeAll(input, cap, outputOptions(format));
        for (const [path, result] of Object.entries(results)) {
          const label = `orientation ${orientation} to ${format}, width ${cap}, ${path}`;
          const decoded = await assertSize(result, capped(upright, cap), label);
          assert.equal(quadrants(decoded), quadrants(upright), `${label}: direction`);
          // A leftover tag would make viewers rotate the upright pixels a second time.
          const meta = await sharp(result.buffer).metadata();
          assert.deepEqual([meta.orientation, meta.exif], [undefined, undefined], `${label}: metadata`);
        }
      }
    }));
  }
});

test('every input format comes out upright, at full size and resized', async () => {
  const stored = createImage(61, 37);
  // AVIF stores orientation as irot/imir, applied by the decoder, so only its end result is checked.
  for (const inputFormat of ['jpeg', 'png', 'webp', 'tiff', 'avif']) {
    for (const orientation of ORIENTATIONS) {
      const input = await encode(stored, inputFormat, orientation);
      const upright = toUpright(stored, orientation);
      const label = `${inputFormat} orientation ${orientation}`;
      const decoded = await assertSize(await optimize(input, { format: 'png' }), [upright.width, upright.height], label);
      assert.equal(quadrants(decoded), quadrants(upright), `${label}: direction`);
      const resized = await decode((await optimize(input, { format: 'png', width: 20 })).buffer);
      assert.equal(resized.width, 20, `${label}: resized width`);
      assert.equal(quadrants(resized), quadrants(upright), `${label}: resized direction`);
    }
  }
});

test('the width cap applies to the upright width, not the stored width', async () => {
  for (const orientation of [5, 6, 7, 8]) {
    // Cap 50 is below the stored width 61 but above the upright width 37: no resize.
    const becomesPortrait = await encode(createImage(61, 37), 'png', orientation);
    // Cap 50 is above the stored width 37 but below the upright width 61: resize.
    const becomesLandscape = await encode(createImage(37, 61), 'png', orientation);
    for (const format of OUTPUT_FORMATS) {
      for (const [input, expected] of [[becomesPortrait, [37, 61]], [becomesLandscape, [50, 30]]]) {
        const results = await resizeAll(input, 50, outputOptions(format));
        for (const [path, result] of Object.entries(results))
          await assertSize(result, expected, `orientation ${orientation} to ${format}, ${path}`);
      }
    }
  }
});

test('width caps keep the aspect ratio and never enlarge, in every output format', async () => {
  // Caps avoid heights that fall exactly on .5, so rounding of ties is not fixed here.
  const cases = [
    { name: 'landscape', size: [96, 40], caps: [1, 31, 48, 95] },
    { name: 'portrait', size: [40, 96], caps: [1, 13, 20, 39] },
    { name: 'square', size: [48, 48], caps: [1, 17, 47] },
    { name: 'odd landscape', size: [61, 37], caps: [1, 20, 33, 60] },
    { name: 'odd portrait', size: [37, 61], caps: [2, 19, 36] },
    { name: 'narrow', size: [7, 301], caps: [1, 2, 6] },
    { name: 'flat', size: [301, 7], caps: [1, 50, 299] },
    { name: 'narrow only when upright', size: [301, 7], orientation: 6, caps: [1, 2, 6] },
    { name: 'one pixel wide', size: [1, 99], caps: [] },
  ];
  for (const { name, size, orientation = 1, caps } of cases) {
    const stored = createImage(...size);
    const input = await encode(stored, 'png', orientation);
    const upright = toUpright(stored, orientation);
    await Promise.all(OUTPUT_FORMATS.map(async (format) => {
      for (const cap of [...caps, upright.width, upright.width + 1, 4000]) {
        const results = await resizeAll(input, cap, outputOptions(format));
        for (const [path, result] of Object.entries(results))
          await assertSize(result, capped(upright, cap), `${name} to ${format}, width ${cap}, ${path}`);
      }
    }));
  }
});

test('one variants call keeps each requested width independent for an oriented image', async () => {
  const stored = createImage(61, 37);
  const input = await encode(stored, 'png', 7);
  const upright = toUpright(stored, 7);
  const widths = [500, 20, 37, 9, 20];
  for (const format of OUTPUT_FORMATS) {
    for (const reuseDecoded of [false, true]) {
      const results = await variants(input, widths, { ...outputOptions(format), reuseDecoded });
      assert.deepEqual(results.map((result) => result.requestedWidth), widths);
      for (const result of results) {
        const label = `${format}, width ${result.requestedWidth}, reuseDecoded ${reuseDecoded}`;
        const decoded = await assertSize(result, capped(upright, result.requestedWidth), label);
        assert.equal(quadrants(decoded), quadrants(upright), `${label}: direction`);
      }
    }
  }
});

// Known discrepancy, reported for a maintainer decision. "todo" runs it without failing the suite.
test('JPEG input keeps the aspect ratio at small width caps', {
  todo: 'JPEG downscaling can miss the proportional height unless reuseDecoded is set',
}, async () => {
  const misses = [];
  for (const [width, height, cap] of [[7, 301, 1], [7, 301, 2], [33, 101, 5], [750, 3999, 64]]) {
    const image = createImage(width, height);
    const results = await resizeAll(await encode(image, 'jpeg'), cap, { format: 'png' });
    for (const [path, result] of Object.entries(results)) {
      const [, expected] = capped(image, cap);
      const { height: actual } = await decode(result.buffer);
      if (actual !== expected)
        misses.push(`${width}x${height} at width ${cap}, ${path}: height ${actual}, expected ${expected}`);
    }
  }
  assert.deepEqual(misses, []);
});
