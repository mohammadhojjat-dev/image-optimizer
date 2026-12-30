import assert from 'node:assert/strict';
import { optimize, type OptimizedImage, type OutputFormat } from 'image-optimizer-ssim';
import sharp from 'sharp';

/** A synthetic gradient, so the example needs no image files. */
async function createInput(width: number, height: number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[i] = Math.round((x / (width - 1)) * 220);
      raw[i + 1] = Math.round((y / (height - 1)) * 200);
      raw[i + 2] = 160;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

/** Decode every pixel. Reading only the header would not exercise the native codec. */
async function decode<F extends OutputFormat>(result: OptimizedImage<F>) {
  const { format } = await sharp(result.buffer).metadata();
  const { data, info } = await sharp(result.buffer).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [result.width, result.height]);
  assert.equal(data.length, info.width * info.height * info.channels);
  return {
    requested: result.format,
    decodedAs: format,
    width: info.width,
    height: info.height,
    bytes: result.optimizedSize,
    ssim: result.actualSsim,
  };
}

async function main(): Promise<void> {
  const input = await createInput(480, 320);
  const options = { width: 240, minSsim: 0.95, onThresholdFailure: 'throw' } as const;
  const images = [
    await decode(await optimize(input, options)),
    await decode(await optimize(input, { ...options, format: 'jpeg' })),
    await decode(await optimize(input, { ...options, format: 'avif' })),
  ];
  // The native addon that Node really loaded, to show where the external resolved.
  const addons = Object.keys(require.cache).filter((path) => path.endsWith('.node'));
  console.log(JSON.stringify({ sharp: sharp.versions.sharp, addons, images }));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
