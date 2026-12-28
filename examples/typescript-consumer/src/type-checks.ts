import type { OptimizedImage } from 'image-optimizer-ssim';
import { optimize, variants } from 'image-optimizer-ssim';

/**
 * Compile-time type checks verified by `npx tsc --noEmit`.
 * Not called at runtime.
 */
export async function checkCompileTimeTypes(input: Buffer): Promise<void> {
  // Omitted format defaults to OptimizedImage<'webp'>.
  const defaultResult: OptimizedImage<'webp'> = await optimize(input, { width: 320 });
  const explicitWebp: OptimizedImage<'webp'> = await optimize(input, { format: 'webp', width: 320 });
  const explicitAvif: OptimizedImage<'avif'> = await optimize(input, { format: 'avif', width: 320 });

  // Format-specific literal types cannot be interchanged.
  // @ts-expect-error AVIF result must not be assignable to OptimizedImage<'webp'>
  const _wrongFormatAssign: OptimizedImage<'webp'> = explicitAvif;
  void [_wrongFormatAssign, defaultResult, explicitWebp];

  // Negative assertions: invalid output formats must be rejected at compile time.
  // @ts-expect-error 'gif' is not a supported OutputFormat
  await optimize(input, { format: 'gif' });

  // @ts-expect-error 'bmp' is not a supported OutputFormat for variants
  await variants(input, [200], { format: 'bmp' });
}
