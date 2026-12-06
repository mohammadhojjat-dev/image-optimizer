# @mohammadhojjat/image-optimizer

The smallest WebP that still looks the same as the input, at every width you need.
For each width it tries WebP qualities from high to low and keeps the lowest one whose
SSIM (a standard "how alike do two images look" score, 1 = identical) stays above a threshold.

```sh
npm i @mohammadhojjat/image-optimizer sharp
```

```ts
import { optimize, variants } from '@mohammadhojjat/image-optimizer';

// one image, capped at 2048 px wide
const { buffer, width, height, quality, ssim } = await optimize(input, { width: 2048 });

// several widths for the app (in the order given)
const sizes = await variants(input, [200, 800, 2048]);
// -> [{ requestedWidth: 200, buffer, width, height, quality, ssim }, ...]

// logos and flat graphics with transparency
const logo = await optimize(png, { lossless: true });
```

Options (all optional):

| Option | Default | Meaning |
|---|---|---|
| `width` | keep | Resize to this width. Never enlarges a smaller image. |
| `minSsim` | `0.98` | Lowest allowed SSIM against the (resized) input. |
| `maxQuality` / `minQuality` | `90` / `70` | Quality search range. `minQuality` is a hard floor. |
| `step` | `5` | Distance between tried qualities. |
| `lossless` | `false` | Lossless WebP, no search. |

Always applied: EXIF orientation (phone photos stay upright), metadata stripped, aspect ratio kept.

The output is a `Buffer`; storing it (S3, MinIO, disk) is up to you. `sharp` is a peer dependency, so your
project's own `sharp` is used.

Each width costs a few encodes, so run it in a background job, not inside an HTTP request.

## License

MIT
