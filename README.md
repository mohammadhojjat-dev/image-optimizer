# @mhm-2024/image-optimizer

SSIM-guided WebP image optimization for Node.js and TypeScript, built on Sharp.
Convert a Buffer to WebP or generate responsive widths. Each result reports the
measured similarity and whether it met your target.

## Install

Install [the package from npm](https://www.npmjs.com/package/@mhm-2024/image-optimizer)
with its Sharp peer. The package uses CommonJS and includes TypeScript declarations.

```sh
npm install @mhm-2024/image-optimizer@^0.2.0 sharp@0.33.5
```

Use this library for static image uploads or responsive thumbnails when you
want to compare WebP byte sizes against a measured SSIM target. For a single
fixed quality, direct Sharp avoids the extra encodes. See the
[tool selection guide](https://github.com/mohammadhojjat-dev/image-optimizer/blob/main/skills/ssim-webp/SKILL.md) for trade-offs and
[benchmarks](https://github.com/mohammadhojjat-dev/image-optimizer/blob/main/VERIFICATION.md#bounded-measurement-resource-check).

## When does automatic WebP quality selection help?

On a synthetic 480×320 gradient, fixed Sharp Q80 encoded 22,044 bytes at
0.972350 SSIM. The five-quality search produced 26,644 bytes at 0.981575,
meeting the 0.98 target. Both methods missed that target on the texture and
transparent fixtures. Check `thresholdMet` for each output. Fixed Q80 was
faster and smaller on all three inputs.

## Use

This Node example creates its own input. Replace it with your uploaded Buffer.
Storage is up to the caller.

```js
const sharp = require('sharp');
const { optimize } = require('@mhm-2024/image-optimizer');

async function main() {
  const input = await sharp({
    create: { width: 960, height: 480, channels: 3, background: 'teal' }
  }).png().toBuffer();
  const result = await optimize(input, { width: 800 });
  if (!result.thresholdMet) console.warn('Below target', result.actualSsim, result.targetSsim);
  console.log(result.format, result.width, result.height, result.buffer.length);
  return result;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
```

Expect `webp 800 400` followed by the encoded byte count. A TypeScript background
job can reject misses and return one result per width in request order.

```ts
import { variants } from '@mhm-2024/image-optimizer';

export async function makeSizes(input: Buffer) {
  return variants(input, [200, 800], { minSsim: 0.98, onThresholdFailure: 'throw' });
}
```

## How selection works

`optimize(input, options?)` returns a Promise of an `OptimizedImage`.
It tries the inclusive quality grid from high to low. For example, a minimum
of 71 with the other defaults gives 90, 85, 80, 75, 71. Sizes and scores can
reverse direction. The search selects the **fewest encoded bytes among evaluated
candidates meeting the target**. Equal sizes favor higher quality. Unevaluated
qualities might be smaller. Outputs can exceed the input size.

`variants(input, widths, options?)` takes a nonempty array of width caps instead
of the single `width` option. Each result adds `requestedWidth`. Duplicates are
preserved. Widths run sequentially and any rejection rejects the whole call.

| Option | Default | Meaning |
|---|---|---|
| `width` | original | Integer 1–16383, applied after EXIF orientation. Keeps aspect ratio, never enlarges. |
| `minSsim` | 0.98 | Finite target from 0 through 1 at the measurement dimensions. |
| `maxSsimDimension` | 512 | Longest edge used for measurement, integer 1–1024. Output dimensions are independent of this cap. |
| `minQuality`, `maxQuality` | 70, 90 | Integers from 1 through 100, minimum ≤ maximum. |
| `step` | 5 | Positive safe integer. Both endpoints are always tried. |
| `onThresholdFailure` | `'best-effort'` | If no candidate qualifies, return the maximum quality with `thresholdMet: false`. Use `'throw'` for strict rejection or `'lossless'` to encode and measure one lossless fallback. That fallback may also miss. |
| `lossless` | false | Direct lossless WebP. Omit quality bounds, step and the redundant lossless fallback. A target and `'throw'` still work. |
| `maxInputBytes` | 16,777,216 | Encoded input bytes. |
| `maxInputPixels` | 4,194,304 | Source width × height before resizing, enforced by Sharp. |
| `maxVariants` | 8 | Number of requested widths including duplicates. |
| `maxEvaluations` | 50 | Worst-case encodes across the entire call. Five per width by default, six with lossless fallback, one for direct lossless. Over-budget calls reject before decoding. |

All four limits are positive safe integers. The result contains `buffer`,
`format` (always `'webp'`), actual `width` and `height`, `quality` (100 for
lossless), and `lossless` to distinguish lossy quality 100. `ssim` and
`actualSsim` are the same score at `measurementWidth` × `measurementHeight`.
`thresholdMet` means
`actualSsim >= targetSsim`. `originalSize` and `optimizedSize` are bytes.
`bytesSaved` is their difference and `compressionPercentage` is
`100 * bytesSaved / originalSize`. Both can be negative and include the
effects of resizing, conversion and metadata removal.

### Reference and limits of SSIM

Sharp applies EXIF orientation, resizes, normalizes to 8-bit sRGB RGBA and
strips metadata. For measurement, Sharp takes the reference and decoded WebP
in sRGB RGBA and fits both inside a square of `maxSsimDimension` pixels
using Lanczos3, preserving aspect ratio without enlargement. Images already
inside that square are measured at output size. SSIM.js uses its default
luminance calculation with internal downsampling disabled and the 11-pixel
window reduced to fit smaller images. Roundoff above 1 is capped at 1.

The score can miss fine detail smoothed by resizing, color changes and
alpha differences. Sharp's resizing can reflect alpha in the measured RGB,
but SSIM itself scores luminance. WebP can discard RGB hidden under zero
alpha even in lossless mode. Scores and threshold decisions can differ across
measurement sizes and from older versions.

Use static JPEG, PNG, WebP, GIF, TIFF or HEIF inputs supported by your Sharp
build. AVIF was tested as a static input. Output is WebP only. The library
rejects detected animation, multiple pages and vector formats. It checks Sharp
page metadata, PNG animation control chunks and HEIF sequence brands. Output
dimensions must each fit WebP's 16383-pixel limit.

### Errors and upgrade considerations

Catch `OptimizerError` and branch on `error.code`. The exported union is
`OptimizerErrorCode`.

| Code | Condition |
|---|---|
| `INVALID_INPUT` | Empty or non-Buffer input, unreadable or corrupt image. |
| `INVALID_OPTIONS` | Invalid values, unknown option, conflicting modes or invalid widths. |
| `UNSUPPORTED_FORMAT` | Recognized but unsupported image type or sequence. |
| `LIMIT_EXCEEDED` | Resource budget or output dimension exceeded. |
| `THRESHOLD_NOT_MET` | Strict policy and measured miss. |
| `PROCESSING_FAILED` | WebP encoding or measurement failed. |

Existing `const { buffer } = await optimize(input, { width })` callers still get a
Buffer on a default miss. Selected qualities and bytes can change. Lossless scores
are now measured. New limits and stricter validation can reject earlier workloads,
including large phone images even with a small requested width. Set trusted limits
in the application. Never take resource overrides directly from uploads.

Run in a background worker with bounded concurrency. SSIM still runs
synchronously. With defaults, fresh processes peaked at 349–370 MiB RSS
on two synthetic 2048×2048 PNGs in local testing. A larger measurement cap
can increase memory and CPU use. Full-size decode and WebP encoding still
consume memory. Benchmark your workload before raising limits or adding
concurrency. Choose direct Sharp for fixed quality, lower CPU cost or other
outputs.

## Verification and discovery

From the repository, run `npm test`, `npm run test:pack` and `npm run benchmark`.
The pack check uses a temporary app with local dependencies. See
[verification notes](https://github.com/mohammadhojjat-dev/image-optimizer/blob/main/VERIFICATION.md) for measurements and the blinded
discovery protocol. The repository includes an optional
[Agent Skill](https://github.com/mohammadhojjat-dev/image-optimizer/blob/main/skills/ssim-webp/SKILL.md) for tool selection. It is excluded
from npm and has no install or execution hook. No search rank is guaranteed.

## License

MIT
