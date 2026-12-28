# Incremental static-site asset pipeline

This local Node.js example optimizes image files directly inside one source
directory and writes WebP assets plus `.image-optimizer-manifest.json` to a
separate output directory. It skips unchanged files, bounds concurrent
optimizations to `1..8` (default `2`), and never recurses into subdirectories
or symlinks.

The fingerprint covers source bytes, effective optimizer options, and the
installed `image-optimizer-ssim` version. Per-image options can be supplied
through `optionsBySource` when calling `buildAssets` from another local script.
Outputs are written via same-directory temporary files and atomically
published. Only outputs recorded in the manifest are eligible for deletion;
modified or untracked files are left untouched and reported as errors. A
temporary file left by an interrupted write is ignored rather than reused or
deleted.

For example, a site build can apply a narrower width to one source while
leaving the rest at their original dimensions:

```js
import { buildAssets } from './pipeline.mjs';

await buildAssets({
  sourceDir: './images',
  outputDir: './generated',
  options: { minSsim: 0.98 },
  optionsBySource: { 'hero.png': { width: 1600 } },
  concurrency: 3,
});
```

## Run

Use Node.js `>=20.9.0`, `image-optimizer-ssim@0.5.0`, and `sharp@0.35.6`.
Install the isolated example dependencies in this directory:

```sh
npm install
```

Put supported still images in `images/`, then run:

```sh
npm run build
```

The default source and output directories are `./images` and `./generated`.
They must be separate, non-nested directories. Review the generated manifest
and outputs before publishing them from a static-site build.

## Verify locally with the packed package

From the repository root, install the root dependencies and run the task's
node:test suite against a locally packed package:

```sh
npm ci
npm run build
node examples/static-asset-pipeline/smoke.mjs
```

The smoke test installs the local package tarball and the pinned Sharp peer in
a temporary consumer. Its synthetic fixtures verify an unchanged second run,
content and per-image option invalidation, missing-output recovery, output
dimensions, source preservation, symlink exclusion, filename collisions,
tracked deletion, and recovery from an orphaned temporary write. No image
fixtures are committed.
