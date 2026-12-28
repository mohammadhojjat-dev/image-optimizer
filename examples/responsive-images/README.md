# Responsive Image HTML Generation Example

Minimal example showing how to turn `variants()` results into WebP and JPEG responsive assets plus accessible `<picture>` markup with accurate `srcset` descriptors and JPEG fallback.

It reuses `variants()` unchanged from `../../dist/index.js` after `npm run build` (when copying this helper into a standalone consumer project, replace `'../../dist/index.js'` with `'image-optimizer-ssim'`).

## What it demonstrates

- Generates both **WebP** (`<source type="image/webp">`) and **JPEG** (`<img srcset="..." src="...">`) variants via `variants()`
- Deduplicates by actual effective `item.width` (so widths larger than the source or repeated widths never produce duplicate `srcset` descriptors or duplicate files)
- Sorts `srcset` descriptors ascending by width
- Emits accessible markup: required `alt` (pass `""` explicitly for decorative images), intrinsic `width`/`height` matching the fallback JPEG (to prevent layout shift), `loading="lazy"`, `decoding="async"`, and a full HTML5 document (`lang="en"`, viewport meta, `<main>`, `<figure>`, optional `<figcaption>`)
- Escapes HTML special characters (`&`, `<`, `>`, `"`, `'`) in all rendered attribute values, titles, and captions
- Protects existing files by pre-checking targets and writing with `{ flag: 'wx' }` (exclusive create, no overwrite)
- Rejects path-traversal `baseName` / `htmlFile` values

## Run the tests

From the repository root:

```sh
npm run build
node --test examples/responsive-images/*.test.mjs
```

## Run the CLI on a synthetic image

Generate a synthetic PNG with Sharp and invoke `generate.mjs`:

```sh
node -e "require('sharp')({ create: { width: 960, height: 640, channels: 3, background: 'teal' } }).png().toFile('sample.png')"
node examples/responsive-images/generate.mjs sample.png \
  --out-dir out-responsive \
  --base-name hero \
  --widths 320,640,960,1440 \
  --url-prefix /images \
  --alt "Sample teal banner" \
  --caption "Generated locally with image-optimizer-ssim"
```

Example `<picture>` snippet printed to `stdout` (and written as a full HTML document to `out-responsive/hero.html`):

```html
<picture>
  <source type="image/webp" srcset="/images/hero-320w.webp 320w, /images/hero-640w.webp 640w, /images/hero-960w.webp 960w" sizes="(max-width: 960px) 100vw, 960px">
  <img src="/images/hero-960w.jpg" srcset="/images/hero-320w.jpg 320w, /images/hero-640w.jpg 640w, /images/hero-960w.jpg 960w" sizes="(max-width: 960px) 100vw, 960px" alt="Sample teal banner" width="960" height="640" loading="lazy" decoding="async">
</picture>
```

Notice `1440` does not produce a duplicate `960w` descriptor because `variants()` never enlarges and `dedupeByEffectiveWidth()` collapses matching output widths.

## Notes and limitations

- Uses synthetic in-memory fixtures in tests—no committed binary images or remote downloads.
- JPEG output rejects images with non-opaque alpha (`UNSUPPORTED_FORMAT`); use WebP/AVIF/PNG instead for transparent inputs.
- Existing output files are never overwritten (`EEXIST`); remove or choose a fresh `--out-dir` to re-run.
- `variants()` default limits (`maxInputBytes`, `maxInputPixels`, `maxVariants`, `maxEvaluations`) apply unchanged.
