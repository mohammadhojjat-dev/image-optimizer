import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  optimize,
  variants,
  OptimizerError,
  type OptimizedImage,
  type OptimizerErrorCode,
  type OutputFormat,
} from 'image-optimizer-ssim';

async function createGradientPng(width: number, height: number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[i] = Math.round((x / Math.max(1, width - 1)) * 220);
      raw[i + 1] = Math.round((y / Math.max(1, height - 1)) * 200);
      raw[i + 2] = 160;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function createNoisyPng(width: number, height: number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = (i * 73 + 19) % 256;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

function describeOptimizerError(error: unknown): { code: OptimizerErrorCode; summary: string } {
  if (!(error instanceof OptimizerError)) {
    throw error;
  }
  // Exhaustive switch narrows every exported OptimizerErrorCode.
  const code: OptimizerErrorCode = error.code;
  switch (code) {
    case 'INVALID_INPUT':
      return { code, summary: `invalid input: ${error.message}` };
    case 'INVALID_OPTIONS':
      return { code, summary: `invalid options: ${error.message}` };
    case 'UNSUPPORTED_FORMAT':
      return { code, summary: `unsupported format: ${error.message}` };
    case 'LIMIT_EXCEEDED':
      return { code, summary: `limit exceeded: ${error.message}` };
    case 'THRESHOLD_NOT_MET':
      return { code, summary: `threshold not met: ${error.message}` };
    case 'PROCESSING_FAILED':
      return { code, summary: `processing failed: ${error.message}` };
    default: {
      const _exhaustive: never = code;
      throw new Error(`Unhandled error code: ${String(_exhaustive)}`);
    }
  }
}

async function assertEncodedMetadata<F extends OutputFormat>(
  result: OptimizedImage<F>,
  expectedFormat: F,
  expectedWidth: number,
  expectedHeight: number,
): Promise<void> {
  assert.equal(result.format, expectedFormat);
  assert.ok(Buffer.isBuffer(result.buffer) && result.buffer.length > 0);
  assert.equal(result.width, expectedWidth);
  assert.equal(result.height, expectedHeight);
  assert.equal(result.actualSsim, result.ssim);
  assert.equal(result.thresholdMet, result.actualSsim >= result.targetSsim);
  assert.equal(result.sizeTargetMet, true);
  assert.equal(result.optimizedSize, result.buffer.length);
  assert.equal(result.bytesSaved, result.originalSize - result.optimizedSize);
  assert.equal(typeof result.compressionRatio, 'number');
  assert.equal(typeof result.inputFormat, 'string');
  assert.equal(Number.isFinite(result.durationMs) && result.durationMs >= 0, true);
  assert.equal(Number.isSafeInteger(result.evaluations) && result.evaluations >= 1, true);

  const meta = await sharp(result.buffer).metadata();
  const sharpFormatMatches =
    expectedFormat === 'avif'
      ? ['avif', 'heif'].includes(meta.format ?? '')
      : meta.format === expectedFormat;
  assert.equal(sharpFormatMatches, true, `Expected Sharp format ${expectedFormat}, got ${meta.format}`);
  assert.equal(meta.width, expectedWidth);
  assert.equal(meta.height, expectedHeight);

  const decoded = await sharp(result.buffer).raw().toBuffer({ resolveWithObject: true });
  assert.equal(decoded.info.width, result.width);
  assert.equal(decoded.info.height, result.height);
}

async function main(): Promise<void> {
  const gradient = await createGradientPng(480, 320);
  const noisy = await createNoisyPng(128, 128);

  // 1. Default format is typed as OptimizedImage<'webp'>.
  const webpDefault: OptimizedImage<'webp'> = await optimize(gradient, {
    width: 320,
    minSsim: 0.98,
    onThresholdFailure: 'throw',
  });
  await assertEncodedMetadata(webpDefault, 'webp', 320, 213);
  assert.equal(webpDefault.thresholdMet, true);
  console.log(
    `webp: ${webpDefault.width}x${webpDefault.height}, q=${webpDefault.quality}, ` +
      `${webpDefault.optimizedSize}B, ssim=${webpDefault.actualSsim.toFixed(6)}, evals=${webpDefault.evaluations}`,
  );

  // 2. Explicit AVIF format is typed as OptimizedImage<'avif'>.
  const avifResult: OptimizedImage<'avif'> = await optimize(gradient, {
    format: 'avif',
    width: 320,
    minSsim: 0.95,
    onThresholdFailure: 'throw',
  });
  await assertEncodedMetadata(avifResult, 'avif', 320, 213);
  assert.equal(avifResult.thresholdMet, true);
  console.log(
    `avif: ${avifResult.width}x${avifResult.height}, q=${avifResult.quality}, ` +
      `${avifResult.optimizedSize}B, ssim=${avifResult.actualSsim.toFixed(6)}, evals=${avifResult.evaluations}`,
  );

  // 3. Responsive variants preserve request order and carry requestedWidth.
  const requestedWidths = [240, 120];
  const responsive = await variants(gradient, requestedWidths, {
    format: 'webp',
    minSsim: 0.95,
    onThresholdFailure: 'throw',
  });
  assert.deepEqual(
    responsive.map((item) => item.requestedWidth),
    requestedWidths,
  );
  for (const item of responsive) {
    const expectedHeight = Math.round((320 * item.requestedWidth) / 480);
    await assertEncodedMetadata(item, 'webp', item.requestedWidth, expectedHeight);
    assert.equal(item.thresholdMet, true);
  }
  console.log(
    `variants(webp): ${responsive.map((r) => `${r.requestedWidth}->${r.width}x${r.height} (${r.optimizedSize}B)`).join(', ')}`,
  );

  // 4. Strict SSIM threshold miss narrows to OptimizerError with THRESHOLD_NOT_MET.
  try {
    await optimize(noisy, {
      format: 'webp',
      minSsim: 1,
      onThresholdFailure: 'throw',
    });
    assert.fail('Expected strict SSIM threshold failure to reject');
  } catch (error) {
    const narrowed = describeOptimizerError(error);
    assert.equal(narrowed.code, 'THRESHOLD_NOT_MET');
    console.log(`strict ssim error: [${narrowed.code}] ${narrowed.summary}`);
  }

  // 5. Strict byte-budget miss also narrows to THRESHOLD_NOT_MET.
  try {
    await optimize(gradient, {
      format: 'webp',
      width: 240,
      maxOutputBytes: 1,
      onThresholdFailure: 'throw',
    });
    assert.fail('Expected strict byte-budget failure to reject');
  } catch (error) {
    const narrowed = describeOptimizerError(error);
    assert.equal(narrowed.code, 'THRESHOLD_NOT_MET');
    console.log(`strict budget error: [${narrowed.code}] ${narrowed.summary}`);
  }

  // 6. Empty Buffer input narrows to INVALID_INPUT.
  try {
    await optimize(Buffer.alloc(0));
    assert.fail('Expected empty Buffer input to reject');
  } catch (error) {
    const narrowed = describeOptimizerError(error);
    assert.equal(narrowed.code, 'INVALID_INPUT');
    console.log(`empty input error: [${narrowed.code}] ${narrowed.summary}`);
  }

  console.log('TypeScript consumer starter checks passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
