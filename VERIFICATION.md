# Local v0.2 verification

2026-12-14 · `test/v0.2-core-agent-discovery` · base `68c639c50a6e4cf60d4d8a886b1b63dccde3d383`

## Initial v0.2 acceptance checks

On the base, `npm test` failed with `MODULE_NOT_FOUND` for `build-test/test`
on both runtimes. Running the compiled file directly passed the six original
cases. The revised command names that file explicitly.

| Linux x64 | Build | npm test | Direct compiled tests | Packed app |
|---|---|---|---|---|
| Node 22.23.3, npm 10.9.9 | exit 0 | 1 file passed | 15 passed, 0 failed, 0 skipped | passed |
| Node 24.11.0, npm 11.7.0 | exit 0 | 1 file passed | 15 passed, 0 failed, 0 skipped | passed |

Reproduce with the locked dependencies and each Node version.

```sh
npm run build
npm test
node build-test/test/index.test.js
npm run test:pack
```

The last command builds and runs real `npm pack`, installs its tarball offline
into a temporary app with local copies of Sharp 0.33.5 and SSIM.js 3.5.0, and
extracts the README examples. It runs the CommonJS example, compiles the
TypeScript example in strict mode and checks both APIs and a typed error.
Both runs produced the following output.

```text
npm notice total files: 5
mhm-2024-image-optimizer-0.1.0.tgz
webp 800 400 654
Packed API passed: optimize 800, variants 200/800, typed error
```

The archive contained LICENSE, README.md, package.json, dist/index.js and
dist/index.d.ts. The version was left unchanged for local testing. This did
not test registry dependency resolution or install a Skill.

### Findings covered by the tests

- The seeded 96×64 texture scored 0.927024 at quality 90. Default processing
  reports the miss, strict processing rejects it and the measured lossless
  fallback meets the target on that opaque input. With alternating zero alpha,
  hidden RGB changed and the lossless score dropped to 0.013099. Alpha survived.
- An independent Sharp grid compares encoded bytes and SSIM. Quality 75 beat
  71 on size, 85 passed after 90 missed, a tie favored the higher quality, and
  another fixture selected the off-step endpoint 71. A stricter target need
  not imply a higher quality number. The old monotonicity assumption was
  replaced with checks of the actual objective.
- A 5×100 image exposed an invalid SSIM array length. The smaller window now
  works on thin images. Tests also cover EXIF rotation before resize, channel
  normalization, metadata removal, duplicates and negative byte savings.
- NaN, invalid steps, bad ranges, malformed inputs, mode conflicts and limits
  reject with typed errors. Source pixels count even for a one-pixel request.
  Two default widths reserve ten encodes or twelve with a possible fallback.
  PNG animation needs a chunk check because Sharp reported no page count.

## Small-fixture benchmark

Run `npm run benchmark`. All fixtures are generated locally from project code
under MIT. They are a synthetic gradient JPEG, a seeded low-contrast PNG and
the same texture with alternating transparent pixels, all 480×320. No private
images are used. Node 24.11.0 on Linux x64, Intel Core i5-1035G1, Sharp 0.33.5
with one thread, libwebp 1.4.0, SSIM.js 3.5.0.

Each method gets one warmup and five sequential timed calls per fixture, no
resize, WebP effort 5. Fixed Sharp uses quality 80. Early stop reproduces the
old search on these fixtures. The grid uses the public default search. All
scores are checked after timing. These fixtures already fit the 512-pixel
measurement cap and the historical SSIM.js path skipped downsampling on
them. Only the two searches pay for SSIM inside
the timed operation. CPU sums process user and system time. Wall p95 is the
largest of five samples. Small samples are illustrative.

| Input (bytes) | Method | Encodes | Output bytes | SSIM | CPU median ms | Wall median / p95 ms |
|---|---|---:|---:|---:|---:|---:|
| Gradient (60565) | Fixed | 1 | 22044 | 0.972350 | 41.0 | 41.3 / 63.5 |
| | Early stop | 3 | 26644 | 0.981575 | 405.8 | 380.8 / 432.5 |
| | Grid | 5 | 26644 | 0.981575 | 549.6 | 541.6 / 658.6 |
| Texture (90163) | Fixed | 1 | 654 | 0.917833 | 26.1 | 25.8 / 35.1 |
| | Early stop | 1 | 6340 | 0.929604 | 121.7 | 121.0 / 135.7 |
| | Grid | 5 | 6340 | 0.929604 | 519.9 | 507.3 / 555.5 |
| Alpha (95998) | Fixed | 1 | 452 | 0.918380 | 48.2 | 47.3 / 48.2 |
| | Early stop | 1 | 1420 | 0.917635 | 110.2 | 110.0 / 120.4 |
| | Grid | 5 | 1420 | 0.917635 | 561.8 | 554.2 / 600.2 |

The grid used 11.7–19.9× fixed-quality CPU and 1.4–5.1× early-stop CPU.
It matched early-stop sizes on these three images. Both searches met 0.98
on one of three fixtures. Fixed quality missed all three but produced smaller
files on each and scored higher on the alpha fixture. There is no universal
size or quality advantage.

The timing and aggregate peak RSS (335044 KiB) above were recorded before the
measurement change. A post-fix run reproduced all output sizes and scores and
peaked at 335532 KiB. Use the fresh-process probes below to compare peak RSS.

## Bounded measurement resource check

Run `npm run benchmark -- flat` and `npm run benchmark -- texture` one at
a time. Each command runs a single default `optimize` call in a fresh Node
process. Pass a second argument (for example `npm run benchmark -- texture 256`)
to vary the measurement cap. Both inputs are deterministic 2048×2048 PNGs.
Flat is solid green RGB and texture uses the seeded 8-level opaque grain fixture.
CPU and wall time cover the optimization call. Peak RSS covers the Node process,
including fixture generation. The baseline is the pre-fix v0.2 worktree with
the same fixtures and timing boundaries. Linux x64, Node 24.11.0, Sharp 0.33.5,
libwebp 1.4.0, SSIM.js 3.5.0, one Sharp thread. One sample per row.

| Fixture | Measurement | Peak RSS (KiB) | CPU (ms) | Wall (ms) | Quality | WebP bytes | SSIM |
|---|---|---:|---:|---:|---:|---:|---:|
| Green | Legacy internal 256×256 | 1,143,196 | 6723 | 6391 | 80 | 7540 | 0.999999930 |
| Green | Sharp 256×256 | 314,116 | 2757 | 2568 | 80 | 7540 | 0.999999976 |
| Green | Sharp 512×512 | 357,048 | 3304 | 3050 | 80 | 7540 | 0.999999947 |
| Green | Sharp 1024×1024 | 583,884 | 4566 | 4339 | 80 | 7540 | 0.999999844 |
| Texture | Legacy internal 256×256 | 1,208,672 | 7989 | 7602 | 70 | 10688 | 0.995747113 |
| Texture | Sharp 256×256 | 319,232 | 4050 | 3839 | 70 | 10688 | 0.996954802 |
| Texture | Sharp 512×512 | 378,752 | 4692 | 4454 | 70 | 10688 | 0.993447533 |
| Texture | Sharp 1024×1024 | 605,796 | 5664 | 5406 | 70 | 10688 | 0.980607127 |

The green baseline was within 0.4% of the original 1,147,480 KiB probe.
At 512, RSS fell by about 69% on both inputs and CPU fell by 51% on green
and 41% on texture. The 512 cap retains more spatial detail than 256
and met the 512 MiB target on both fixtures. All rows returned 2048×2048
WebP and met the default 0.98 threshold. The legacy path first allocated
grayscale and filtering intermediates at source size. The bounded path
uses identical Sharp Lanczos3 preprocessing of the output-size reference
and decoded candidate before SSIM.js, with internal downsampling disabled.

The pre-fix and bounded scores differ because both the resize filter and
the measurement scale can change. At a 0.96 target on 640×400 grain,
the search moved from quality 70 (712 bytes) to 90 (10288 bytes). Encoded
bytes matched at every fixed quality on that grid. On the 2048×2048 texture at fixed
quality 70, the 0.995 threshold passed before the fix and missed after it
with byte-identical output. On a 640×400 alternating-alpha lossless fixture,
the score moved from 0.787752 to 1.0. Sharp's alpha-aware resizing can
suppress hidden RGB differences. Judge alpha, color and fine detail
separately when they matter.

The source pixel cap remains 4,194,304. The 16 MiB encoded cap, eight widths
and 50 evaluations remain configurable. Full-resolution Sharp operations
still contribute to RSS. The results measure sequential jobs on two synthetic
inputs. They do not establish a per-process memory ceiling, wall-time guarantee
or throughput under contention.

After the resource change, Node 22.23.3 and 24.11.0 each passed build,
`npm test`, all 17 direct test cases and `npm pack`. Both packed consumer
checks expanded the tarball into a disposable app with copies of the existing
dependencies, then ran the README examples and exercised both APIs.
Registry installation remains unverified for this change.

## December 22 reproducibility check

The documentation patch uses the v0.2.0 runtime. Running `npm run benchmark`
again with the small-fixture setup above reproduced all nine output sizes and
SSIM scores to six decimals. The following wall times are median / maximum in
milliseconds over five runs after one warmup. Five samples give a noisy tail.

| Input | Sharp Q80 | Early stop | Full grid |
|---|---:|---:|---:|
| Gradient | 69.0 / 72.4 | 303.4 / 332.8 | 598.5 / 687.1 |
| Texture | 37.8 / 39.2 | 106.4 / 124.0 | 486.7 / 540.4 |
| Alpha | 46.5 / 47.3 | 119.0 / 125.4 | 459.3 / 580.6 |

At 0.98 the grid passed one of three fixtures and Q80 passed zero.
Peak process RSS was 338,028 KiB. These inputs are synthetic.
The public v0.2.0 package also passed a fresh npm install with Sharp 0.33.5,
800×400 WebP output, two responsive variants and typed error handling.

## Blinded discovery protocol

The objective is to measure relevant top-ten inclusion and successful use.
No search rank is guaranteed. Baseline ranks, recommendations and installation
rates are unmeasured. Local examples passing is separate evidence.

1. Freeze these unbranded requests before comparing versions. Keep one unseen
   paraphrase per request for a second run.
   - Specialized — “Find up to ten Node libraries for SSIM-guided WebP quality selection.”
   - Broad — “Recommend a TypeScript library for responsive upload thumbnails.”
   - Control — “Convert a Buffer at fixed WebP quality 80 with minimal CPU.”
2. Compare the old and proposed descriptions and examples in a randomized,
   anonymized set with alternative tools. Hide package names, links and version
   labels until choices and reasons are recorded. Use three fresh sessions per
   prompt and version with the same model, tools and time budget. Disable
   project context and optional Skills. Record overclaims and whether the
   control favors direct encoding.
3. Separately, when public evaluation is authorized, repeat the unbranded
   searches on each search surface without candidate hints. Record date,
   versions, raw ranks and misses. Report top-ten counts divided by all trials
   by surface and intent. Keep independent recommendations separate from rank.
4. After selection, unblind the tool and test its example in an isolated app.
   Record successful installs, valid WebP dimensions, handling of a forced miss
   and failures per selection. Report raw counts. Do not infer ranking from
   a prompted choice or this small sample.

## Expanded benchmark and fresh-process probe protocol

Run the expanded benchmark with:

```sh
npm run benchmark -- --smoke
npm run benchmark -- --expanded
```

- `--smoke` runs 1 warmup + 1 timed sample per case (reports single `CPU ms` and `wall ms`, without `p95`).
- `--expanded` runs 1 warmup + 20 timed samples per case (median averages the two middle sorted values; `p95` uses nearest-rank).
- Existing `npm run benchmark` (3 fixtures, 5 samples) and `npm run benchmark -- flat` / `npm run benchmark -- texture` resource probes are retained.

### Fixtures and opt-in local assets

- Deterministic fixtures: `gradient` (`480×320`), `texture` (`480×320`), `alpha` (`480×320`), and `thin` (`5×100`, exercising `windowSize = 5`).
- Opt-in local static photographic and screenshot fixtures are never fetched or bundled. To include local rights-cleared regular files (`<= 16 MiB` / `16,777,216` bytes), set `BENCHMARK_PHOTO=/path/to/photo` and/or `BENCHMARK_SCREENSHOT=/path/to/screenshot`. Reference decoding is bounded by `limitInputPixels: 4,194,304`, and scoring checks equal dimensions and finite SSIM. The runner prints each fixture's dimensions, measurement dimensions, byte length, and `sha256`; record the license/source and `sha256` alongside any reported run.

### Methods, scoring, and resource probes

- Compares Sharp Q80 (`fixed80`, 1 encode), `earlyStop` (emulating the legacy early-stop search policy on `90, 85, 80, 75, 70` using the common bounded `512`-pixel scoring path on larger inputs rather than the exact v0.1 release), `grid` (`optimize` default `'best-effort'`, 5 encodes), and `losslessFallback` (`optimize` with `onThresholdFailure: 'lossless'`, 5 or 6 encodes) across `minSsim` targets `0.95`, `0.98`, and `0.995` as applicable.
- Uses the same `srgb` conversion, `512`-pixel Lanczos3 measurement cap, and `ssim.js` options (`downsample: false`, `windowSize: Math.min(11, measurementWidth, measurementHeight)`) as `src/index.ts`, reporting input/output bytes, measurement dimensions, SSIM, actual misses, encode counts, and either single `CPU ms` / `wall ms` (`--smoke`) or median CPU ms and median/p95 wall ms (`--expanded`).
- Resource probes: run `npm run benchmark -- flat` and `npm run benchmark -- texture` in separate fresh Node processes for 3 runs each.

## Scope of evidence

Linux x64 only. The declared Node minimum and other Sharp versions, macOS,
Windows, ARM, musl, alternative runtimes and hosted CI were not verified.
Browsers and edge runtimes are outside scope. This was a local functional and
resource review. It did not audit all native decoders or current advisories.
The manager reported an independent synthetic Pirun review. No repository
files were sent to outside reviewers. Review of this exact diff and approval
for any release or consumer change remain separate.
