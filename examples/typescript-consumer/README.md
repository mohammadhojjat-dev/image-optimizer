# TypeScript Consumer Starter (`image-optimizer-ssim@0.5.0`)

Minimal, standalone TypeScript consumer demonstrating:

- Default typed WebP optimization (`OptimizedImage<'webp'>`)
- Explicit typed AVIF optimization (`OptimizedImage<'avif'>`)
- Responsive width generation with `variants()` and `requestedWidth`
- Strict threshold handling (`onThresholdFailure: 'throw'`) for both `minSsim` and `maxOutputBytes`
- Exhaustive `OptimizerError` narrowing over `OptimizerErrorCode`
- Output metadata and decoded dimension verification against `sharp`
- Compile-time negative format assertions using `@ts-expect-error` in [`src/type-checks.ts`](src/type-checks.ts)

All sample inputs are synthetic PNG buffers generated in memory with `sharp`—no private images or committed binary fixtures are used.

## Prerequisites

- Node.js `>=20.9.0`
- A Sharp-supported native platform (`sharp` is pinned to `0.35.6`)

## Build, pack, and run locally

From the repository root, build `dist/` and pack a local tarball into a temporary directory:

```sh
npm ci
npm run build
pack_dir=$(mktemp -d)
npm pack --pack-destination "$pack_dir"
```

Install the example's dependencies and the locally packed tarball (using `--no-save` keeps `package.json` free of local tarball paths):

```sh
cd examples/typescript-consumer
npm install
npm install --no-save "$pack_dir"/image-optimizer-ssim-*.tgz
```

Run typechecking (including the `@ts-expect-error` negative format assertions), compile, and execute:

```sh
npx tsc --noEmit
npx tsc
node dist/index.js
```

On Windows PowerShell (where `npm.ps1` may be blocked by execution policy), use `npm.cmd` and `npx.cmd` with a temporary directory:

```powershell
# From the repository root
npm.cmd ci
npm.cmd run build
$packDir = Join-Path $env:TEMP "image-optimizer-pack-$(Get-Random)"
New-Item -ItemType Directory -Path $packDir | Out-Null
npm.cmd pack --pack-destination $packDir

# Inside examples/typescript-consumer
$tgz = (Get-ChildItem "$packDir\image-optimizer-ssim-*.tgz").FullName
npm.cmd install
npm.cmd install --no-save $tgz
npx.cmd tsc --noEmit
npx.cmd tsc
node dist/index.js
```

To verify in a fully isolated directory outside the checkout, copy `examples/typescript-consumer/` (excluding `node_modules` and `dist`) into a temp directory before running `npm install`.

## Notes and limitations

- Uses CommonJS (`"module": "commonjs"`) matching the published `image-optimizer-ssim` package format.
- Targets Node.js server/CLI runtimes only (`sharp` requires native binaries and does not run in browsers or Edge runtimes).
- Remove temporary pack directories (`$pack_dir` / `$packDir`) when finished.
- `node_modules/`, `dist/`, and `*.tgz` are gitignored inside this directory.
