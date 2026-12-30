# Bundled Node.js consumer (esbuild)

A server-side TypeScript program that uses `image-optimizer-ssim`, bundled into one file
with [esbuild](https://esbuild.github.io/). It optimizes a synthetic image to WebP, JPEG
and AVIF, then decodes each result with Sharp.

> **The output is for Node.js servers only.** It does not run in browsers or edge runtimes.
> See [Unsupported runtimes](#unsupported-runtimes).

| Package | In the bundle? | Why |
| --- | --- | --- |
| `image-optimizer-ssim`, `ssim.js` | Yes | Plain JavaScript. |
| `sharp` | No, external | It loads a native `.node` addon for the current OS and CPU, which cannot be inlined. |

## Quick check

With Node.js `>=20.9.0`, on a platform that Sharp supports, from the repository root:

```sh
npm ci
npm run build
node examples/bundled-node-consumer/smoke.mjs
```

[`smoke.mjs`](smoke.mjs) works in a temporary directory outside the checkout and removes it
afterwards. It needs the npm registry, or a warm npm cache. It:

1. packs the checkout, installs that tarball, type-checks and builds the bundle twice, and
   compares the two results;
2. runs the bundle in a clean install where Sharp is the only direct dependency;
3. checks that the native addon was loaded from that install, and that the WebP, JPEG and
   AVIF results decode at the right size;
4. checks that the bundle fails with a clear error when Sharp is not installed.

## Build and run by hand

From the repository root, after `npm ci` and `npm run build`:

```sh
pack_dir=$(mktemp -d)
npm pack --pack-destination "$pack_dir"
cd examples/bundled-node-consumer
npm ci
npm install --no-save --no-package-lock "$pack_dir"/image-optimizer-ssim-0.5.0.tgz
npm run typecheck
npm run build
npm start
```

`--no-save --no-package-lock` keeps the local tarball path out of the committed files. The
lockfile pins every registry dependency, including esbuild and Sharp.

## Deploying

Copy `package.json`, `package-lock.json` and `dist/server.cjs` to the server, then:

```sh
npm ci --omit=dev
node dist/server.cjs
```

- Run `npm ci` on the target OS and CPU, for example inside the Docker image. A
  `node_modules` copied from another platform contains the wrong native addon.
- Do not use `--omit=optional`. Sharp's native packages are optional dependencies.
- The bundle includes MIT-licensed code. Keep the license notices if you redistribute it.

## Why CommonJS output

`image-optimizer-ssim` is a CommonJS package that calls `require('sharp')`. With
`format: 'esm'`, esbuild still builds successfully, but the program stops at startup with
`Dynamic require of "sharp" is not supported`. The TypeScript source can use `import` as
usual; only the output format matters.

[`build.mjs`](build.mjs) also inspects esbuild's metafile and fails if Sharp gets bundled or
if any other package is left external.

## Unsupported runtimes

- **Browsers:** Sharp's native addon and Node built-ins are not available. Changing
  esbuild's `platform` to `browser` does not help. The separate, experimental
  [`portable/`](../../portable/README.md) project covers baseline JPEG in the browser.
- **Edge runtimes** (such as Cloudflare Workers or Vercel Edge Functions): these cannot load
  native Node addons. Run this code in a Node.js function or service instead.

Only esbuild is tested here, not other bundlers.
