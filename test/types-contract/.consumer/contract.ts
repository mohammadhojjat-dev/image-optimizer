// Compile-only consumer of the published declarations; never executed.
// The dot-directory keeps this file out of tsconfig.test.json, which compiles test/**
// before the package is built and could not resolve 'image-optimizer-ssim'.
//
// Each negative assertion is one directive naming its expected error code, followed by
// one single-line statement. packed.test.cjs removes the directives and checks the codes.
import { optimize, OptimizerError, variants } from 'image-optimizer-ssim';
import type {
  OptimizedImage,
  OptimizeOptions,
  OptimizerErrorCode,
  OutputFormat,
  VariantOptions,
} from 'image-optimizer-ssim';

/** Exact type identity: unlike assignability, this also rejects `any` and widened unions. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
declare function expectEqual<Actual, Expected>(same: Equal<Actual, Expected>): void;

declare const input: Buffer;
declare const runtimeFormat: OutputFormat;

export async function optimizeInference() {
  const byDefault = await optimize(input);
  expectEqual<typeof byDefault, OptimizedImage<'webp'>>(true);
  expectEqual<typeof byDefault, OptimizedImage>(true);
  expectEqual<typeof byDefault.format, 'webp'>(true);

  const withoutFormat = await optimize(input, { width: 800, minSsim: 0.98 });
  expectEqual<typeof withoutFormat.format, 'webp'>(true);

  const defaultOptions: OptimizeOptions = { minQuality: 80 };
  const fromDefaultOptions = await optimize(input, defaultOptions);
  expectEqual<typeof fromDefaultOptions.format, 'webp'>(true);

  const webp = await optimize(input, { format: 'webp' });
  expectEqual<typeof webp, OptimizedImage<'webp'>>(true);
  expectEqual<typeof webp.format, 'webp'>(true);

  const avif = await optimize(input, { format: 'avif' });
  expectEqual<typeof avif, OptimizedImage<'avif'>>(true);
  expectEqual<typeof avif.format, 'avif'>(true);

  const jpeg = await optimize(input, { format: 'jpeg' });
  expectEqual<typeof jpeg, OptimizedImage<'jpeg'>>(true);
  expectEqual<typeof jpeg.format, 'jpeg'>(true);

  const png = await optimize(input, { format: 'png' });
  expectEqual<typeof png, OptimizedImage<'png'>>(true);
  expectEqual<typeof png.format, 'png'>(true);

  // A format known only at runtime must stay the full union, not collapse to the default.
  const dynamic = await optimize(input, { format: runtimeFormat });
  expectEqual<typeof dynamic.format, OutputFormat>(true);

  // `format` is optional here, so the declarations must not promise an AVIF result.
  const optionalAvif: OptimizeOptions<'avif'> = { width: 800 };
  const fromOptionalAvif = await optimize(input, optionalAvif);
  expectEqual<typeof fromOptionalAvif.format, OutputFormat>(true);

  // @ts-expect-error TS2322: an AVIF result is not a WebP result
  const wrongImage: OptimizedImage<'webp'> = avif;
  // @ts-expect-error TS2322: a runtime-selected format is not narrowed to one literal
  const wrongLiteral: 'png' = dynamic.format;
  // @ts-expect-error TS2339: requestedWidth exists only on variants() results
  byDefault.requestedWidth;
}

export function resultFields() {
  type Numeric =
    | 'width' | 'height' | 'quality' | 'ssim' | 'actualSsim' | 'measurementWidth'
    | 'measurementHeight' | 'targetSsim' | 'originalSize' | 'optimizedSize' | 'bytesSaved'
    | 'compressionPercentage' | 'compressionRatio' | 'durationMs' | 'evaluations';
  expectEqual<Pick<OptimizedImage, Numeric>, Record<Numeric, number>>(true);
  type Flag = 'lossless' | 'thresholdMet' | 'sizeTargetMet';
  expectEqual<Pick<OptimizedImage, Flag>, Record<Flag, boolean>>(true);
  expectEqual<OptimizedImage['buffer'], Buffer>(true);
  expectEqual<OptimizedImage['inputFormat'], string>(true);
}

export async function variantsInference() {
  const [byDefault] = await variants(input, [200, 800]);
  expectEqual<typeof byDefault.format, 'webp'>(true);
  expectEqual<typeof byDefault.requestedWidth, number>(true);
  const asImage: OptimizedImage<'webp'> = byDefault;

  const [withoutFormat] = await variants(input, [200], { minSsim: 0.9, reuseDecoded: true });
  expectEqual<typeof withoutFormat.format, 'webp'>(true);

  const [webp] = await variants(input, [200], { format: 'webp' });
  expectEqual<typeof webp.format, 'webp'>(true);

  const [avif] = await variants(input, [200], { format: 'avif' });
  expectEqual<typeof avif.format, 'avif'>(true);
  expectEqual<typeof avif.requestedWidth, number>(true);

  const [jpeg] = await variants(input, [200], { format: 'jpeg' });
  expectEqual<typeof jpeg.format, 'jpeg'>(true);

  const [png] = await variants(input, [200], { format: 'png' });
  expectEqual<typeof png.format, 'png'>(true);

  const [dynamic] = await variants(input, [200], { format: runtimeFormat });
  expectEqual<typeof dynamic.format, OutputFormat>(true);
  expectEqual<typeof dynamic.requestedWidth, number>(true);

  const optionalAvif: VariantOptions<'avif'> = { reuseDecoded: true };
  const [fromOptionalAvif] = await variants(input, [200], optionalAvif);
  expectEqual<typeof fromOptionalAvif.format, OutputFormat>(true);

  // @ts-expect-error TS2322: PNG variants are not JPEG images
  const wrongImage: OptimizedImage<'jpeg'> = png;
  // @ts-expect-error TS2345: widths is a list, not a single number
  await variants(input, 200);
  // @ts-expect-error TS2769: variants() accepts no unsupported format through any overload
  await variants(input, [200], { format: 'gif' });
  // @ts-expect-error TS2345: input is a Buffer, not a file path
  await variants('input.png', [200]);
}

export async function optionTypes() {
  expectEqual<OutputFormat, 'webp' | 'avif' | 'jpeg' | 'png'>(true);
  type OnFailure = OptimizeOptions['onThresholdFailure'];
  expectEqual<OnFailure, 'best-effort' | 'lossless' | 'throw' | undefined>(true);

  type NumericOption =
    | 'width' | 'minSsim' | 'maxSsimDimension' | 'maxQuality' | 'minQuality' | 'step'
    | 'maxOutputBytes' | 'maxInputBytes' | 'maxInputPixels' | 'maxVariants' | 'maxEvaluations';
  expectEqual<Pick<OptimizeOptions, NumericOption>, Partial<Record<NumericOption, number>>>(true);
  expectEqual<Pick<OptimizeOptions, 'lossless'>, { lossless?: boolean }>(true);
  expectEqual<Pick<VariantOptions, 'reuseDecoded'>, { reuseDecoded?: boolean }>(true);

  // @ts-expect-error TS2322: gif is not a declared output format
  const unsupportedFormat: OutputFormat = 'gif';
  // @ts-expect-error TS2322: options default to WebP; other formats need OptimizeOptions<F>
  const defaultIsWebp: OptimizeOptions = { format: 'avif' };
  // @ts-expect-error TS2322: width is numeric
  const textWidth: OptimizeOptions = { width: '800' };
  // @ts-expect-error TS2322: unknown failure policy
  const unknownPolicy: OptimizeOptions = { onThresholdFailure: 'ignore' };
  // @ts-expect-error TS2353: variants() takes widths separately
  const variantWidth: VariantOptions = { width: 800 };
  // @ts-expect-error TS2353: reuseDecoded applies to variants() only
  const reuseInOptimize: OptimizeOptions = { reuseDecoded: true };
  // @ts-expect-error TS2769: optimize() accepts no unsupported format through any overload
  await optimize(input, { format: 'gif' });
  // @ts-expect-error TS2345: input is a Buffer, not a file path
  await optimize('input.png');
}

export async function errorNarrowing() {
  expectEqual<
    OptimizerErrorCode,
    | 'INVALID_INPUT' | 'INVALID_OPTIONS' | 'UNSUPPORTED_FORMAT'
    | 'LIMIT_EXCEEDED' | 'THRESHOLD_NOT_MET' | 'PROCESSING_FAILED'
  >(true);

  try {
    await optimize(input);
  } catch (error: unknown) {
    // @ts-expect-error TS18046: a caught value has no code until it is narrowed
    error.code;
    if (!(error instanceof OptimizerError)) throw error;
    expectEqual<typeof error, OptimizerError>(true);
    expectEqual<typeof error.code, OptimizerErrorCode>(true);
    const asError: Error = error;

    if (error.code === 'THRESHOLD_NOT_MET') expectEqual<typeof error.code, 'THRESHOLD_NOT_MET'>(true);
    // @ts-expect-error TS2367: comparing with an undeclared code is a mistake
    if (error.code === 'TIMEOUT') return;
    // @ts-expect-error TS2540: code is readonly
    error.code = 'INVALID_INPUT';
  }

  type ErrorArguments = ConstructorParameters<typeof OptimizerError>;
  expectEqual<ErrorArguments, [OptimizerErrorCode, string, ErrorOptions?]>(true);
  new OptimizerError('PROCESSING_FAILED', 'message', { cause: new Error('source') });
  // @ts-expect-error TS2345: only declared codes can be constructed
  new OptimizerError('TIMEOUT', 'message');
}
