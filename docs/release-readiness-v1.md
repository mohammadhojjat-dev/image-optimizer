# v1.0 release readiness

**Status:** not ready for `v1.0.0`. `0.5.0` is published and verified. The v1
requirements below are still open.

**Last reviewed:** 2026-12-29, against `image-optimizer-ssim@0.5.0` and `main` at
[`f4c7183`](https://github.com/mohammadhojjat-dev/image-optimizer/commit/f4c71838280ccc0664d0195016de97499f5586ca).

This page separates what is done from what v1 still needs. Each status has one
meaning:

- **Done:** checked for `0.5.0`, with a CI run or a command below that repeats it.
- **Partial:** some evidence exists, but it is incomplete or covers an older version.
- **Pending:** no usable evidence yet.

## `0.5.0` release evidence

| Claim | Status | Evidence |
| --- | --- | --- |
| Published on npm as `latest` on 2026-12-27 | Done | `npm view image-optimizer-ssim dist-tags time` |
| Published files match the source at `f4c7183` | Done | Same tarball SHA-1, `1086f12c96398dcb87e337e8816aca7cf65b68ee`, from npm and from a local pack. [Reproduce](#compare-the-published-tarball) |
| Library, CLI and packed-package tests pass on Node 20.9.0, 22 and 24 (Linux x64) | Done | [`ci` run](https://github.com/mohammadhojjat-dev/image-optimizer/actions/runs/52116377379) |
| Installs from npm and works: four formats, `variants` and the CLI | Done | Run on Windows 11 x64, Node 24.21.0, Sharp 0.35.6. [Reproduce](#smoke-test-the-published-package) |
| No known advisories in the installed dependencies on 2026-12-29 | Done | `npm audit` in a new consumer app. [Reproduce](#smoke-test-the-published-package) |

## v1 evidence

| Area | Status | Evidence so far | Still missing |
| --- | --- | --- | --- |
| API stability | Pending | Tests cover current API behavior. `test:pack` compiles the README TypeScript example against the packed types. | A decision to freeze the API, and an automated check that catches changes to exported types. `reuseDecoded` is still experimental. |
| CLI schema stability | Partial | `test:pack` and `test/advanced-cli.test.cjs` check exit codes and `schemaVersion: 1`. | A decision to freeze the schema, and a written rule for when `schemaVersion` changes. |
| Platforms | Partial | See [Platforms](#platforms). | `0.5.0` results for Linux and Windows ARM64, Intel macOS, WebAssembly and musl. All four formats on macOS and Windows in CI. |
| Representative benchmarks | Pending | Synthetic images only: [`VERIFICATION.md`](../VERIFICATION.md) (Sharp 0.33.5, WebP) and the [shared decode experiment](shared-decode-experiment.md) (Sharp 0.35.6). | Quality, speed and memory results for `0.5.0` on licensed real photos and screenshots, in all four formats. |
| Dependency posture | Partial | `npm audit` finds nothing in the root, `service/` and `portable/` lockfiles. Sharp 0.35.6 is tested and was the latest release on 2026-12-29. | A decision on `ssim.js`: the package uses `^3.5.0`, and the latest is 5.0.1. A recurring audit; CI does not run one. |
| Resource limits | Partial | Tests cover the byte, pixel, variant and evaluation limits. | Memory measurements for `0.5.0`. The recorded peak-memory probes are for WebP on Sharp 0.33.5. |
| Release traceability | Partial | The tarball matches `f4c7183`. | A Git tag, a GitHub release and npm provenance. `0.5.0` has none of them. |
| Documentation accuracy | Partial | This page is current. | See [Documentation to correct](#documentation-to-correct). |

`npm audit` reports known advisories only. A clean result is not a security
guarantee.

## Platforms

| Platform | `0.5.0` | Evidence |
| --- | --- | --- |
| Linux x64, Node 20.9.0, 22, 24 | Done | Full tests in the [`ci` run](https://github.com/mohammadhojjat-dev/image-optimizer/actions/runs/52116377379) |
| Windows and macOS (GitHub `latest` runners), Node 22 | Partial | [`Compat` run](https://github.com/mohammadhojjat-dev/image-optimizer/actions/runs/52116377530): install, CommonJS, ES module import and CLI, WebP only |
| Linux ARM64, Windows ARM64, macOS x64 | Pending | [Passed for `0.4.0`](https://github.com/mohammadhojjat-dev/image-optimizer/actions/runs/52088752829). The workflow still installs `0.4.0`. |
| Sharp WebAssembly build on Node 24 | Pending | Passed for `0.4.0` in the same run |
| Alpine Linux (musl), Bun, Deno | Pending | Passed by hand for `0.4.0`, but no logs were kept |
| Electron, full Next.js runtime | Pending | Never tested. The Next.js route handler is tested on its own. |
| Browsers | Not supported | The package needs Sharp. The [portable experiment](../portable/README.md) is separate and accepts baseline JPEG only. |

The [framework examples](https://github.com/mohammadhojjat-dev/image-optimizer/actions/runs/52116377304)
(Node HTTP, Express, Fastify, NestJS) and the
[local service and its clients](https://github.com/mohammadhojjat-dev/image-optimizer/actions/runs/52116377479)
also passed on Linux at `f4c7183`. They are source-only and are not part of the
npm package or its v1 contract.

## What v1 still needs

- [ ] Freeze the public API and CLI schema, and decide whether `reuseDecoded`
      stays, changes or goes.
- [ ] Add an automated check for changes to exported types.
- [ ] Update the runtime matrix from `0.4.0` to the current release and rerun it.
- [ ] Test AVIF, JPEG and PNG output on macOS and Windows in CI.
- [ ] Test musl, or state that it is unverified for v1. Do the same for Bun, Deno
      and Electron.
- [ ] Publish benchmarks on licensed real images, with quality, speed and memory
      for each format.
- [ ] Decide whether to move to a newer `ssim.js`. Scores could change, so compare
      them first.
- [ ] Correct the outdated documentation listed below.
- [ ] Get the maintainer's explicit approval to release.
- [ ] Tag the release commit, then repeat both published-package checks below for
      the new version.

### Documentation to correct

These files are outdated relative to the published `0.5.0`:

- [`README.md`](../README.md), [advanced optimization](advanced-optimization.md) and
  [Sharp migration](secure-sharp-migration.md) describe `0.5.0` as not yet
  published or not yet verified on npm.
- [CLI wrapper examples](../examples/README.md) describe `0.4.0` as an unpublished
  candidate.
- [Ecosystem compatibility](ecosystem-compatibility.md) covers `0.4.0`, and lists
  ARM64 as unverified although the `0.4.0` matrix passed on it.

## Reproduce the evidence

Use Linux with Node 20.9.0 or later. `npm run test:pack` does not work on native
Windows, and a checkout with CRLF line endings changes the tarball checksum.

### Test the source

```sh
git clone https://github.com/mohammadhojjat-dev/image-optimizer.git
cd image-optimizer
git checkout f4c71838280ccc0664d0195016de97499f5586ca
npm ci
npm run build
npm test
node --test test/advanced-cli.test.cjs
npm run test:pack
npm audit
npm --prefix service audit
npm --prefix portable audit
```

### Compare the published tarball

Run this in the same checkout, after `npm run build`. Both commands should report
`1086f12c96398dcb87e337e8816aca7cf65b68ee`:

```sh
npm pack --dry-run --json
npm view image-optimizer-ssim@0.5.0 dist.shasum
```

If only the checksum differs, compare the extracted files. A different npm version
can compress the same files differently.

### Smoke-test the published package

In a new, empty directory:

```sh
npm init -y
npm install image-optimizer-ssim@0.5.0 sharp@0.35.6
npm audit
```

Save this as `smoke.cjs` and run `node smoke.cjs`:

```js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const sharp = require('sharp');
const { optimize, variants } = require('image-optimizer-ssim');

(async () => {
  await sharp({
    create: { width: 128, height: 128, channels: 3, background: { r: 180, g: 70, b: 20 } },
  }).png().toFile('input.png');
  const input = fs.readFileSync('input.png');

  for (const format of ['webp', 'avif', 'jpeg', 'png']) {
    const result = await optimize(input, { format, width: 64, minSsim: 0.98, onThresholdFailure: 'throw' });
    assert.equal(result.format, format);
    assert.equal(result.width, 64);
    assert.ok(result.thresholdMet);
  }

  const sizes = await variants(input, [32, 64]);
  assert.deepEqual(sizes.map((size) => size.width), [32, 64]);
  console.log('API passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
```

Then check the CLI. It should print one line of JSON with `"schemaVersion":1` and
`"ok":true`:

```sh
npx image-optimizer-ssim input.png --output output.webp --width 64 --json
```

### Benchmarks

`npm run benchmark -- --expanded` runs the synthetic suite. It can include your own
licensed images through `BENCHMARK_PHOTO` and `BENCHMARK_SCREENSHOT`;
[`VERIFICATION.md`](../VERIFICATION.md) explains the method. This benchmark measures
WebP only, so results for the other formats need new benchmark code.

## Updating this page

Change a status only in a pull request that links the CI run or gives the command
and environment behind it. Record the package version tested. When a new version is
released, results from the previous one no longer count as Done.
