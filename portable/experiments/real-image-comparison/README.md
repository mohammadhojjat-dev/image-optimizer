# Portable WASM and Sharp on real JPEGs

Runs the existing portable engine and the existing Sharp engine (`optimize()` in `src/index.ts`) on the same unmodified photos and compares decoding, dimensions, bytes, latency and independently measured quality. Neither engine is changed.

This is evidence from 8 photos on one machine and one browser. It is not a claim of Sharp equivalence or of production readiness.

## Run it

Requires Node 24 and Chrome or Chromium 140 or later.

```bash
npm ci && npm run build        # repository root: Sharp engine
(cd portable && npm ci)        # portable engine, Vite, Playwright
node portable/experiments/real-image-comparison/run.mjs
node --test portable/experiments/real-image-comparison/test/experiment.test.mjs
```

The first run downloads about 1.6 MB of images into `.cache/`, which git ignores. A full run takes about 80 seconds, mostly repeated timing. The exit code is 1 if any check fails.

| Option | Meaning |
| --- | --- |
| `--iterations N` | Timed runs per series, after one discarded run. Default 3. |
| `--out DIR` | Also write `results.json` and `results.md`. |
| `--corpus FILE` | Use another manifest with the same fields. Entries may use a local `file` instead of `url`. |
| `CHROME_PATH` | Browser to use. Otherwise common install locations are tried. |

## Results

Full tables: [results/results.md](results/results.md). Raw data: [results/results.json](results/results.json), where a `null` PSNR means identical pixels.

Recorded on 2026-12-28 with an Intel i5-8365U, Linux x64, Node 24.11.1, Chromium 159, Sharp 0.35.6 and libwebp 1.6.0.

| | Native size (8 photos) | Resized to 320 px wide (6 photos) |
| --- | --- | --- |
| Decoded and met the target, both engines | 8/8 at 0.95 and 0.98 | 6/6 at 0.95 and 0.98 |
| Same output dimensions | 8/8 | 6/6 |
| Same quality chosen | 8/8 at both targets | 6/6 at 0.95, 4/6 at 0.98 |
| Portable bytes relative to Sharp, same quality | -0.6% to +5.1% | +1.3% to +17.0% |
| Portable latency, new worker per call | 1.5x to 1.9x Sharp | 1.9x to 2.2x Sharp |
| Portable latency, reused worker | 0.8x to 1.4x Sharp | 1.4x to 1.5x Sharp |

All 7 unsupported JPEGs were rejected with the expected code, before any worker started. Sharp can decode 6 of them. They are listed separately and never enter a ratio.

## Why the outputs differ

**Encoding.** At native size both engines decode every photo to identical pixels, so the difference comes from the WebP encoder. The Sharp engine uses `effort: 5` and the portable engine uses the codec default, `method: 4`. In a separate check on 6 photos at quality 50, Sharp with `effort: 4` produced exactly the portable byte counts. The larger portable files also score slightly higher, by 0.0005 to 0.0091 SSIM.

**Resizing.** Both use a Lanczos3 filter, but `@jsquash/resize` defaults to linear light while Sharp resizes gamma-encoded sRGB. The two resized images therefore differ before encoding, with SSIM between them of 0.981 to 0.998. Turning off linear light in a separate check brought the resizers much closer, to between 43 and 51 dB PSNR. Sharp also shrinks large JPEGs while decoding, which accounted for most of what remained on `dogs-lawn`.

**Quality scores.** Each engine reports SSIM against its own resized source, at a longest edge of 256 px or less. Two consequences follow:

- Scores from the two engines are not interchangeable once an image is resized. The report scores every output against both resized sources. By PSNR, each output always matches its own engine's source at least as well as the other's.
- Reported scores are higher than full-resolution quality. The `grace-hopper` output at target 0.95 reports 0.97 from both engines, but measures 0.87 at full resolution.

## Method

- **Settings.** Both use qualities 50, 60, 70, 80 and 90, the same SSIM targets (0.95 and 0.98), a 256 px measurement edge and a strict failure mode. This grid is one both public APIs can express. It is not either engine's default.
- **Independent quality.** [lib/metrics.mjs](lib/metrics.mjs) computes full-resolution luminance SSIM and RGB PSNR without using `ssim.js` or engine code. A unit test checks it against `ssim.js`. Both outputs are decoded by Sharp's libwebp.
- **Reference pixels.** Neither engine exposes the pixels it compresses, so the harness repeats each engine's decode and resize steps. If those steps change, update `page/probe-worker.js` and `sharpReference()` in `run.mjs`.
- **Latency.** Each time covers a complete five-quality search. "New worker" is the public `optimizeInWorker` path and includes worker start, loopback loading and WASM compilation. "Reused worker" calls the same engine in one long-lived worker. Sharp runs in Node with its cache disabled and `sharp.concurrency()` at 1, its default on this machine. Browser and Node are different runtimes, so treat the ratios as indicative.
- **Safeguards.** Strict mode is always on, no portable limit is overridden, and a missed target is reported as a miss with no fallback. Checks confirm that every public call creates and terminates its own worker. Requests outside the loopback server are blocked, and the Chrome sandbox stays on.

## Corpus

[corpus.json](corpus.json) pins each image to a commit and a SHA-256, with its source and licence. Files are used exactly as published: none is re-encoded or stripped of metadata to make it pass. A download or hash failure stops the run.

The shared corpus from task 13 was not in the repository when this was written, so this manifest is a stand-in. Use `--corpus` to switch.

## Limits

- Eight supported photos cannot represent camera or device output. Most candidate photos found while building the corpus were rejected for EXIF, ICC or progressive encoding, so the supported subset is not typical of JPEGs in general.
- No real file covers `OVERSIZED_SOURCE` (over 4 MiB). The CMYK sample is rejected for its EXIF segment, which precedes its colour information.
- Only Chromium was tested. Memory use was not measured.
