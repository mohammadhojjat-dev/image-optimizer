import sharp from 'sharp';
import { ssim } from 'ssim.js';

export interface OptimizeOptions {
  /** Width cap after EXIF orientation. Never enlarges. */
  width?: number;
  /** Target at the SSIM measurement dimensions. Default 0.98. */
  minSsim?: number;
  /** Longest edge for SSIM measurement only. Integer 1..1024, default 512. */
  maxSsimDimension?: number;
  /** Inclusive WebP quality range, searched high to low. Defaults 90 and 70. */
  maxQuality?: number;
  minQuality?: number;
  /** Positive integer step. Default 5. */
  step?: number;
  /** Encode lossless WebP directly and measure it. */
  lossless?: boolean;
  onThresholdFailure?: 'best-effort' | 'lossless' | 'throw';
  maxInputBytes?: number;
  maxInputPixels?: number;
  maxVariants?: number;
  /** Worst-case encodes for the whole call, including any fallback. */
  maxEvaluations?: number;
}

export interface OptimizedImage {
  buffer: Buffer;
  format: 'webp';
  width: number;
  height: number;
  /** Chosen WebP quality, or 100 for lossless. */
  quality: number;
  lossless: boolean;
  /** Measured luminance SSIM, also available as actualSsim. */
  ssim: number;
  actualSsim: number;
  measurementWidth: number;
  measurementHeight: number;
  targetSsim: number;
  thresholdMet: boolean;
  originalSize: number;
  optimizedSize: number;
  bytesSaved: number;
  compressionPercentage: number;
}

export type OptimizerErrorCode = 'INVALID_INPUT' | 'INVALID_OPTIONS' | 'UNSUPPORTED_FORMAT'
  | 'LIMIT_EXCEEDED' | 'THRESHOLD_NOT_MET' | 'PROCESSING_FAILED';

export class OptimizerError extends Error {
  constructor(public readonly code: OptimizerErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OptimizerError';
  }
}

function integer(name: string, value: number, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max)
    throw new OptimizerError('INVALID_OPTIONS', `${name} must be an integer in 1..${max}`);
}

function validate(input: Buffer, options: OptimizeOptions, count: number) {
  if (!Buffer.isBuffer(input) || !input.length)
    throw new OptimizerError('INVALID_INPUT', 'Expected a non-empty input Buffer');
  if (!options || Object.prototype.toString.call(options) !== '[object Object]')
    throw new OptimizerError('INVALID_OPTIONS', 'Expected an options object');
  const keys: (keyof OptimizeOptions)[] = ['width', 'minSsim', 'maxSsimDimension', 'minQuality', 'maxQuality', 'step',
    'lossless', 'onThresholdFailure', 'maxInputBytes', 'maxInputPixels', 'maxVariants', 'maxEvaluations'];
  for (const key of Object.keys(options)) {
    if (!keys.includes(key as keyof OptimizeOptions))
      throw new OptimizerError('INVALID_OPTIONS', `Unknown option: ${key}`);
  }

  const { minSsim = 0.98, maxSsimDimension = 512, maxQuality = 90, minQuality = 70, step = 5, lossless = false,
    onThresholdFailure = 'best-effort', maxInputBytes = 16 * 1024 * 1024,
    maxInputPixels = 4_194_304, maxVariants = 8, maxEvaluations = 50 } = options;
  if (!Number.isFinite(minSsim) || minSsim < 0 || minSsim > 1)
    throw new OptimizerError('INVALID_OPTIONS', 'minSsim must be in 0..1');
  integer('maxSsimDimension', maxSsimDimension, 1024);
  integer('minQuality', minQuality, 100);
  integer('maxQuality', maxQuality, 100);
  integer('step', step);
  if (minQuality > maxQuality)
    throw new OptimizerError('INVALID_OPTIONS', 'minQuality must not exceed maxQuality');
  if (typeof lossless !== 'boolean' || !['best-effort', 'lossless', 'throw'].includes(onThresholdFailure))
    throw new OptimizerError('INVALID_OPTIONS', 'Invalid lossless or onThresholdFailure value');
  if (lossless && (options.minQuality !== undefined || options.maxQuality !== undefined ||
      options.step !== undefined || onThresholdFailure === 'lossless'))
    throw new OptimizerError('INVALID_OPTIONS', 'Direct lossless mode cannot use a quality search or lossless fallback');

  integer('maxInputBytes', maxInputBytes);
  integer('maxInputPixels', maxInputPixels);
  integer('maxVariants', maxVariants);
  integer('maxEvaluations', maxEvaluations);
  if (input.length > maxInputBytes) throw new OptimizerError('LIMIT_EXCEEDED', 'Input exceeds maxInputBytes');
  if (count > maxVariants) throw new OptimizerError('LIMIT_EXCEEDED', 'Too many variants');

  const qualities: number[] = [];
  if (!lossless) {
    for (let q = maxQuality; q > minQuality; q -= step) qualities.push(q);
    qualities.push(minQuality);
  }
  const attempts = qualities.length + Number(lossless || onThresholdFailure === 'lossless');
  if (attempts * count > maxEvaluations)
    throw new OptimizerError('LIMIT_EXCEEDED', 'Search exceeds maxEvaluations');
  return { qualities, minSsim, maxSsimDimension, onThresholdFailure, maxInputPixels };
}

// Sharp can report an animated PNG as a single frame. acTL must precede IDAT.
function isAnimatedPng(input: Buffer): boolean {
  for (let offset = 8; offset + 12 <= input.length; offset += 12 + input.readUInt32BE(offset)) {
    const type = input.toString('latin1', offset + 4, offset + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT') break;
  }
  return false;
}

async function decode(input: Buffer, maxInputPixels: number, width?: number) {
  try {
    const base = sharp(input, { limitInputPixels: maxInputPixels });
    const meta = await base.metadata();
    // HEIF sequence brands can identify animation even when only the primary still is decoded.
    const sequence = meta.format === 'heif' && /avis|msf1/.test(input.toString('latin1', 8, input.readUInt32BE(0)));
    if (!['jpeg', 'png', 'webp', 'gif', 'tiff', 'heif'].includes(meta.format ?? '') ||
        (meta.pages ?? 1) > 1 || sequence || (meta.format === 'png' && isAnimatedPng(input)))
      throw new OptimizerError('UNSUPPORTED_FORMAT', 'Expected a supported single-frame raster image');
    base.rotate();
    if (width !== undefined) base.resize({ width, withoutEnlargement: true });
    return await base.toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch (cause) {
    if (cause instanceof OptimizerError) throw cause;
    if (cause instanceof Error && cause.message.includes('exceeds pixel limit'))
      throw new OptimizerError('LIMIT_EXCEEDED', 'Input exceeds maxInputPixels', { cause });
    throw new OptimizerError('INVALID_INPUT', 'Cannot decode input image', { cause });
  }
}

async function encodeWidth(input: Buffer, config: ReturnType<typeof validate>, requestedWidth?: number) {
  const { qualities, minSsim, maxSsimDimension, onThresholdFailure, maxInputPixels } = config;
  const { data, info } = await decode(input, maxInputPixels, requestedWidth);
  const { width, height } = info;
  if (width > 16383 || height > 16383)
    throw new OptimizerError('LIMIT_EXCEEDED', 'WebP dimensions exceed 16383 pixels');
  if (info.channels !== 4 || data.length !== width * height * 4)
    throw new OptimizerError('PROCESSING_FAILED', 'Expected an RGBA reference');

  const raw = { width, height, channels: 4 as const };
  const resizeForSsim = Math.max(width, height) > maxSsimDimension;
  async function prepareSsim(pixels: Buffer) {
    // SSIM.js allocates full-size grayscale arrays before its internal downsampling.
    const prepared = resizeForSsim
      ? await sharp(pixels, { raw }).resize({
          width: maxSsimDimension, height: maxSsimDimension, fit: 'inside', kernel: 'lanczos3',
          withoutEnlargement: true,
        }).raw().toBuffer({ resolveWithObject: true })
      : { data: pixels, info: raw };
    const { buffer, byteOffset, length } = prepared.data;
    return { width: prepared.info.width, height: prepared.info.height,
      data: new Uint8ClampedArray(buffer, byteOffset, length) };
  }
  let reference: Awaited<ReturnType<typeof prepareSsim>> | undefined;

  async function candidate(quality?: number): Promise<OptimizedImage> {
    try {
      const webp = quality === undefined ? { lossless: true } : { quality, effort: 5 };
      const buffer = await sharp(data, { raw }).webp(webp).toBuffer();
      const decoded = await sharp(buffer).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      if (decoded.info.width !== width || decoded.info.height !== height || decoded.info.channels !== 4)
        throw new Error('Unexpected WebP dimensions or channels');
      reference ??= await prepareSsim(data);
      const { width: measurementWidth, height: measurementHeight } = reference;
      const score = ssim(reference, await prepareSsim(decoded.data), {
        downsample: false, windowSize: Math.min(11, measurementWidth, measurementHeight),
      }).mssim;
      if (!Number.isFinite(score)) throw new Error('Non-finite SSIM');
      // Floating point roundoff can put an identical comparison just above 1.
      const actualSsim = Math.min(1, score);
      const bytesSaved = input.length - buffer.length;
      return { buffer, format: 'webp', width, height, quality: quality ?? 100, lossless: quality === undefined,
        originalSize: input.length, optimizedSize: buffer.length, bytesSaved,
        compressionPercentage: 100 * bytesSaved / input.length,
        ssim: actualSsim, actualSsim, measurementWidth, measurementHeight,
        targetSsim: minSsim, thresholdMet: actualSsim >= minSsim };
    } catch (cause) {
      throw new OptimizerError('PROCESSING_FAILED', 'Cannot encode or measure WebP', { cause });
    }
  }

  let best: OptimizedImage | undefined;
  let first: OptimizedImage | undefined;
  for (const quality of qualities) {
    const result = await candidate(quality);
    first ??= result;
    if (result.thresholdMet && (!best || result.buffer.length < best.buffer.length)) best = result;
  }
  if (best) return best;
  const fallback = !first || onThresholdFailure === 'lossless' ? await candidate() : first;
  if (!fallback.thresholdMet && onThresholdFailure === 'throw')
    throw new OptimizerError('THRESHOLD_NOT_MET', `Measured SSIM ${fallback.ssim} below target ${minSsim}`);
  return fallback;
}

/** Select the smallest qualifying WebP on the evaluated grid. Ties prefer higher quality. */
export async function optimize(input: Buffer, options: OptimizeOptions = {}): Promise<OptimizedImage> {
  const config = validate(input, options, 1);
  const { width } = options;
  if (width !== undefined) integer('width', width, 16383);
  return encodeWidth(input, config, width);
}

/** One optimized WebP per width, sequentially and in input order. */
export async function variants(
  input: Buffer,
  widths: number[],
  options: Omit<OptimizeOptions, 'width'> = {},
): Promise<(OptimizedImage & { requestedWidth: number })[]> {
  if (!Array.isArray(widths) || !widths.length)
    throw new OptimizerError('INVALID_OPTIONS', 'Expected a non-empty array of widths');
  const config = validate(input, options, widths.length);
  if ('width' in options) throw new OptimizerError('INVALID_OPTIONS', 'Pass widths separately');
  const requested = [...widths];
  for (const width of requested) integer('width', width, 16383);
  const out = [];
  for (const requestedWidth of requested)
    out.push({ requestedWidth, ...(await encodeWidth(input, config, requestedWidth)) });
  return out;
}
