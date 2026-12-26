# Contributing

Thanks for contributing to [`image-optimizer-ssim`](https://www.npmjs.com/package/image-optimizer-ssim)
([GitHub](https://github.com/mohammadhojjat-dev/image-optimizer)). Keep changes
focused, tested, and grounded in the existing CommonJS and TypeScript codebase.
The previous scoped package [`@mhm-2024/image-optimizer@0.2.1`](https://www.npmjs.com/package/@mhm-2024/image-optimizer)
remains supported as the previous stable release without the CLI.

## Environment and setup

[`package.json`](package.json) targets Node.js `^18.17.0 || ^20.3.0 || >=21.0.0`, and [CI](.github/workflows/ci.yml) runs on `ubuntu-latest` with Node `18.17.0`, `20.3.0`, `22`, and `24`. `sharp` `>=0.33` is a peer dependency (`^0.33.5` in `devDependencies` for local development and tests), while `ssim.js` `^3.5.0` is a normal runtime dependency rather than a peer dependency.

Install dependencies cleanly from the repository root with `npm ci`.

## Scripts and checks

Run these commands from the repository root.

- `npm run build` compiles [`src/index.ts`](src/index.ts) (and the CLI entrypoint) via [`tsconfig.json`](tsconfig.json) to CommonJS and `.d.ts` declarations in `dist/`.
- `npm test` compiles `src` and `test` via [`tsconfig.test.json`](tsconfig.test.json) to `build-test/` and runs `node --test build-test/test/index.test.js`.
- `npm run test:pack` builds `dist/` and runs [`test/packed.sh`](test/packed.sh).
- `npm run benchmark` compiles test sources and runs [`test/benchmark.ts`](test/benchmark.ts).

CI runs `npm ci` followed by `npm test && npm run test:pack`. Check formatting with `git diff --check` before submitting.

## How `test:pack` exercises `README.md` and local packing

[`test/packed.sh`](test/packed.sh) verifies the packed package in an isolated temporary directory without network access (`npm_config_offline=true`). It runs `npm pack`, copies `node_modules` for offline resolution, and installs the packed `.tgz` alongside `sharp` and `ssim.js` with `--ignore-scripts --no-audit --no-fund`. It then extracts all JavaScript blocks marked `js` from [`README.md`](README.md) into `example.cjs` and verifies stdout matches `^webp 800 400 [1-9][0-9]*$`, and extracts all TypeScript blocks marked `ts` into `sizes.ts`, compiles them with `tsc --strict --module commonjs --target es2022`, and checks `optimize`, `variants`, and `OptimizerError` in Node.

Before publishing, also verify the `image-optimizer-ssim` CLI from a locally packed tarball in a fresh consumer directory (see the local pack quickstart in [`README.md`](README.md)). If you edit [`README.md`](README.md) code examples or public exports, run `npm run test:pack` to confirm both checks still pass.

## Fixtures and benchmarks

[`test/fixtures.ts`](test/fixtures.ts) generates deterministic buffers in memory with `sharp` (`photo()` for gradient-plus-noise JPEGs and `grain()` for seeded low-contrast or transparent PNGs). Avoid committing binary image assets when a synthetic fixture can reproduce the case.

Running `npm run benchmark` performs one warmup and five sequential calls per method (`fixed80`, `earlyStop`, `grid`) on three 480×320 synthetic fixtures (`gradient`, `texture`, `alpha`), reporting bytes, SSIM, encode count, median CPU ms, median and p95 wall ms, and process peak RSS. For fresh-process resource probes on a 2048×2048 PNG, run `npm run benchmark -- flat [maxSsimDimension]` or `npm run benchmark -- texture [maxSsimDimension]` to print JSON with `cpuMs`, `wallMs`, and `peakRssKiB` including fixture generation.

Benchmarks measure sequential runs on synthetic inputs and depend on hardware, Node, Sharp and libwebp versions, and `sharp.concurrency()`. They do not establish a per-process memory ceiling, wall-time guarantee, or throughput under contention. See [`VERIFICATION.md`](VERIFICATION.md) for recorded baselines.

## Errors, CLI contract, and regression expectations

Public validation and runtime failures throw `OptimizerError` with a `code` from `OptimizerErrorCode` (`INVALID_INPUT`, `INVALID_OPTIONS`, `UNSUPPORTED_FORMAT`, `LIMIT_EXCEEDED`, `THRESHOLD_NOT_MET`, `PROCESSING_FAILED`). Reject invalid inputs, options, and resource budgets before decoding when possible.

For the `image-optimizer-ssim` CLI:

- Exit `0` emits single-line JSON on `stdout` (`schemaVersion: 1`, `ok: true`), including `best-effort` threshold misses (`thresholdMet: false`).
- Exit `1` (runtime, input, limit, filesystem, or strict threshold error) and exit `2` (CLI syntax/argument error) emit single-line JSON on `stderr` (`schemaVersion: 1`, `ok: false`, `error: { code, message }`) with empty `stdout`.
- Preserve non-blocking regular-file input checks, no-overwrite behavior, and exclusive `fs.link` publishing without an overwrite-capable `rename` fallback on Linux or filesystems lacking hard-link support.

Add regression tests in [`test/index.test.ts`](test/index.test.ts) using `node:test` and `node:assert/strict` for any bug fix or behavior change, covering happy paths, exact `OptimizerError.code` failures, CLI exit/JSON/filesystem contracts, boundary values, and SSIM or metadata invariants.

## Bug report checklist

When opening a bug report, include the following details.

- Node.js version, OS and architecture, `sharp.versions` (Sharp and `libwebp` versions), and `sharp.concurrency()`.
- Repository commit or package version.
- A minimal reproducible snippet using a synthetic `sharp({ create: ... })` or [`test/fixtures.ts`](test/fixtures.ts) buffer with the exact options passed (or the exact `image-optimizer-ssim` CLI flags and synthetic input).
- Expected versus actual behavior, including `error.code`, `error.message`, and a stack trace if `OptimizerError` was thrown (stack traces must be redacted to remove local paths and private details).

## Pull requests

- Keep each PR focused on a single fix or improvement.
- Update [`README.md`](README.md) when changing public options, defaults, return fields, CLI flags, or error codes.
- Run `npm test`, `npm run test:pack`, and `git diff --check` locally before opening a PR.

## Privacy and safety

Never commit or attach private images, credentials, or `.env` files in issues, tests, or benchmarks, and redact stack traces before sharing them publicly. Use synthetic fixtures instead.

Preserve input and resource validation (`maxInputBytes`, `maxInputPixels`, `maxVariants`, `maxEvaluations`) and never pass untrusted upload values directly as resource limit overrides. Because `sharp` decodes untrusted image formats through native libraries, keep it up to date and report security concerns privately rather than posting exploit payloads in public issues.
