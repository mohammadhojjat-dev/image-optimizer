import sharp from 'sharp';
import { ssim } from 'ssim.js';

export interface OptimizeOptions {
  /** Resize to this width (never enlarged). Omit to keep the size. */
  width?: number;
  /** Lowest SSIM (0..1) the output may have against the resized input. Default 0.98. */
  minSsim?: number;
  /** Search range for WebP quality, high to low. Defaults 90 and 70. */
  maxQuality?: number;
  minQuality?: number;
  /** Step between tried qualities. Default 5. */
  step?: number;
  /** Lossless WebP instead of the quality search (logos, flat graphics). Default false. */
  lossless?: boolean;
}

export interface OptimizedImage {
  buffer: Buffer;
  format: 'webp';
  width: number;
  height: number;
  /** Chosen WebP quality; 100 for lossless. */
  quality: number;
  /** SSIM of the chosen output against the resized input; 1 for lossless. */
  ssim: number;
}

/**
 * The smallest WebP that still scores `minSsim` against the input (after an optional resize).
 * Tries qualities from `maxQuality` down to `minQuality` and stops at the first that falls below
 * the threshold. `minQuality` is a hard floor: SSIM on luminance does not see colour damage, so
 * very low qualities can pass it and still look worse.
 */
export async function optimize(input: Buffer, options: OptimizeOptions = {}): Promise<OptimizedImage> {
  const { width, minSsim = 0.98, maxQuality = 90, minQuality = 70, step = 5, lossless = false } = options;
  if (!input?.length) throw new Error('optimize: empty input');
  if (minQuality > maxQuality || step <= 0) throw new Error('optimize: need minQuality <= maxQuality and step > 0');

  // rotate() applies the EXIF orientation before metadata is dropped, so phone photos stay upright.
  const base = sharp(input).rotate();
  if (width) base.resize({ width, withoutEnlargement: true });
  const reference = await base.raw().ensureAlpha().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = reference.info;
  const fromRaw = () => sharp(reference.data, { raw: { width: w, height: h, channels: 4 } });

  if (lossless) {
    const buffer = await fromRaw().webp({ lossless: true }).toBuffer();
    return { buffer, format: 'webp', width: w, height: h, quality: 100, ssim: 1 };
  }

  let best: OptimizedImage | undefined;
  for (let quality = maxQuality; quality >= minQuality; quality -= step) {
    const buffer = await fromRaw().webp({ quality, effort: 5 }).toBuffer();
    const score = await similarity(reference.data, buffer, w, h);
    if (score < minSsim && best) break;
    best = { buffer, format: 'webp', width: w, height: h, quality, ssim: score };
    if (score < minSsim) break; // even maxQuality misses the bar: keep it, it is the best we have
  }
  return best!;
}

/** One optimized WebP per width, in the order of `widths`. */
export async function variants(
  input: Buffer,
  widths: number[],
  options: Omit<OptimizeOptions, 'width'> = {},
): Promise<(OptimizedImage & { requestedWidth: number })[]> {
  const out = [];
  // One at a time: each search encodes several times and sharp already uses every core.
  for (const requestedWidth of widths) out.push({ requestedWidth, ...(await optimize(input, { ...options, width: requestedWidth })) });
  return out;
}

async function similarity(referenceRgba: Buffer, webp: Buffer, width: number, height: number): Promise<number> {
  const decoded = await sharp(webp).ensureAlpha().raw().toBuffer();
  const img = (data: Buffer) => ({ data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width, height });
  return ssim(img(referenceRgba), img(decoded)).mssim;
}
