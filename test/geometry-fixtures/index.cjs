'use strict';

const sharp = require('sharp');

// High/low RGB pattern per quadrant, in the order top-left, top-right, bottom-left, bottom-right.
const QUADRANTS = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0]];

/**
 * An opaque RGB image with a different colour in each quadrant. The low bits hold the position,
 * so up to 64x64 no two pixels are equal and an off-by-one in a flip or transpose is visible.
 */
function createImage(width, height) {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = QUADRANTS[(y * 2 < height ? 0 : 2) + (x * 2 < width ? 0 : 1)];
      data.set([r * 192 + x % 64, g * 192 + y % 64, b * 192], (y * width + x) * 3);
    }
  }
  return { data, width, height };
}

// Stored pixel shown at upright position (x, y), for a stored image of w x h (EXIF tag 0x0112).
const STORED_POSITION = {
  1: (x, y) => [x, y],
  2: (x, y, w) => [w - 1 - x, y],
  3: (x, y, w, h) => [w - 1 - x, h - 1 - y],
  4: (x, y, w, h) => [x, h - 1 - y],
  5: (x, y) => [y, x],
  6: (x, y, w, h) => [y, h - 1 - x],
  7: (x, y, w, h) => [w - 1 - y, h - 1 - x],
  8: (x, y, w) => [w - 1 - y, x],
};
const ORIENTATIONS = Object.keys(STORED_POSITION).map(Number);

/** The upright image, computed without Sharp so it can check Sharp's auto-orientation. */
function toUpright(stored, orientation) {
  const swapped = orientation >= 5;
  const width = swapped ? stored.height : stored.width;
  const height = swapped ? stored.width : stored.height;
  const data = Buffer.alloc(stored.data.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [sx, sy] = STORED_POSITION[orientation](x, y, stored.width, stored.height);
      const from = (sy * stored.width + sx) * 3;
      stored.data.copy(data, (y * width + x) * 3, from, from + 3);
    }
  }
  return { data, width, height };
}

/** Encodes the stored pixels unchanged and tags them with an EXIF orientation. */
function encode({ data, width, height }, format, orientation = 1) {
  // Sharp quantises PNG to a palette when quality is set, which would change the pixels.
  const options = format === 'png' ? {} : { quality: 95 };
  return sharp(data, { raw: { width, height, channels: 3 } })
    .withMetadata({ orientation })[format](options).toBuffer();
}

/** Decodes to RGB without applying an EXIF orientation. AVIF is already rotated by its decoder. */
async function decode(buffer) {
  const { data, info } = await sharp(buffer).toColourspace('srgb').removeAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** The colour pattern at each quadrant centre. Different for all eight orientations. */
function quadrants({ data, width, height }) {
  return [[1, 1], [3, 1], [1, 3], [3, 3]].map(([x, y]) => {
    const i = (Math.floor(height * y / 4) * width + Math.floor(width * x / 4)) * 3;
    return [...data.subarray(i, i + 3)].map((value) => (value >= 128 ? 1 : 0)).join('');
  }).join(' ');
}

module.exports = { ORIENTATIONS, createImage, toUpright, encode, decode, quadrants };
