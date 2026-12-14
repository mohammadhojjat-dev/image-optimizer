import sharp from 'sharp';

/** A 1200x800 photo-like image: gradients plus noise, so quality changes matter. */
export async function photo(width = 1200, height = 800): Promise<Buffer> {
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

// A seeded, low-contrast texture that WebP can smooth away at high quality.
export async function grain(levels = 8, transparent = false, width = 96, height = 64) {
  const pixels = Buffer.alloc(width * height * 4);
  let seed = 42;
  for (let i = 0; i < pixels.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[i] = pixels[i + 1] = pixels[i + 2] = 120 + (seed >>> 24) % levels;
    pixels[i + 3] = transparent && i % 8 ? 0 : 255;
  }
  return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
}
