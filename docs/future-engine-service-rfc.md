# RFC: Engine Extensions & Local-Only HTTP/Docker Layer

- **Status:** Design-Only RFC (No shipped implementation; later engine/service PRs remain design-only until owner contract decisions are finalized)
- **Versioning:** No future release version guarantees (security floor PR6 may occupy the next minor release)
- **Scope:** Public package interface (`src/index.ts`) extensions and a local-only HTTP/Docker wrapper

---

## 1. Current `src/index.ts` Baseline & Coupling

- **Public API:**
  - `optimize(input: Buffer, options?: OptimizeOptions): Promise<OptimizedImage>`
  - `variants(input: Buffer, widths: number[], options?: Omit<OptimizeOptions, 'width'>): Promise<(OptimizedImage & { requestedWidth: number })[]>`
  - `OptimizedImage.format` is hardcoded to the literal `'webp'`.
  - `OptimizerErrorCode`: `'INVALID_INPUT' | 'INVALID_OPTIONS' | 'UNSUPPORTED_FORMAT' | 'LIMIT_EXCEEDED' | 'THRESHOLD_NOT_MET' | 'PROCESSING_FAILED'`.
- **Validation & Limits:** Strict 12-key option allowlist (`INVALID_OPTIONS` on unknown keys); `minSsim` (`0..1`, default `0.98`); `maxSsimDimension` (`1..1024`, default `512`); `minQuality`/`maxQuality` (`1..100`, defaults `70`/`90`); `step` (`>= 1`, default `5`); `lossless` cannot combine with quality range/step or `onThresholdFailure: 'lossless'`; `maxInputBytes` (`16 MiB`), `maxInputPixels` (`4_194_304`), `maxVariants` (`8`), `maxEvaluations` (`50`).
- **Coupling:** `16383` max dimension is hardcoded in `optimize()`, `variants()`, and `encodeWidth()`. `decode()` allows `['jpeg', 'png', 'webp', 'gif', 'tiff', 'heif']`, rejects multi-page/animated inputs (`acTL` before `IDAT`, `avis|msf1`), and normalizes to 4-channel sRGB RGBA. `variants()` re-decodes `input` for every width.

---

## 2. Phase 1: Engine Extensions

### 2.1 TypeScript-Safe API & `OutputFormat`
Widening `OptimizedImage.format` from `'webp'` to `OutputFormat` (`'webp' | 'avif' | 'jpeg' | 'png'`) is a breaking TypeScript change for callers narrowing on `'webp'`.
- **Recommended contract:** Use TypeScript function overloads (or an opt-in API) so `optimize(input)` and calls omitting `format` (or passing `format: 'webp'`) still return `format: 'webp'` at the type level, while `format: 'avif' | 'jpeg' | 'png'` returns the narrowed `OutputFormat`.

### 2.2 Static Codecs (`avif`, `jpeg`, `png`)
Drive per-codec behavior from a small capability table (`src/codecs.ts`) rather than scattered branches, and **verify actual Sharp/libvips capabilities via real capability tests in CI** rather than hardcoding unverified dimension or encoder guarantees:

| Codec | Max Dimension | Quality Grid (`1..100`) | `lossless: true` | Alpha Policy |
| :--- | :--- | :--- | :--- | :--- |
| `webp` | `16383` | Yes | Supported | Preserved (4ch RGBA) |
| `avif` | Sharp-verified cap (bounded by `maxInputPixels`) | Yes | Supported | Preserved (4ch RGBA) |
| `jpeg` | Sharp-verified cap (bounded by `maxInputPixels`) | Yes | Rejected (`INVALID_OPTIONS`) | **No silent flatten:** reject alpha by default (`UNSUPPORTED_FORMAT` / `INVALID_INPUT`) or require explicit flatten opt-in |
| `png` | Bounded by `maxInputPixels` | **No** (lossless-only initially) | Default / supported | Preserved (4ch RGBA) |

- **SSIM & Color:** Keep `.toColourspace('srgb')` normalization. Document that `ssim.js` (`mssim`) measures RGB luminance only and does not detect alpha-channel degradation. If JPEG opt-in flatten is chosen, apply the identical background flatten to the SSIM reference before scoring.

### 2.3 Size Target (`maxOutputBytes`) & Semantics
- Add `maxOutputBytes?: number` (positive integer) to `OptimizeOptions`.
- **Preserve WebP/SSIM semantics:** `thresholdMet` **always** refers strictly to SSIM (`actualSsim >= minSsim`). Never overload `thresholdMet` with byte-budget status.
- Add `sizeTargetMet?: boolean` (present when `maxOutputBytes` is set) so callers can inspect SSIM and byte-size outcomes independently.
- A candidate qualifies only when `actualSsim >= minSsim` **and** (if set) `buffer.length <= maxOutputBytes`. Under `onThresholdFailure: 'throw'`, throw `THRESHOLD_NOT_MET` with both measured SSIM and byte size if either target fails.

### 2.4 Additive Statistics
Add non-breaking fields to `OptimizedImage`:
- `evaluations: number` — actual encodes executed.
- `durationMs: number` — wall-clock duration for the call/variant.
- `inputFormat: string` — detected `sharp.metadata().format`.

### 2.5 Performance & Benchmark Gates
- **Default exact grid:** Keep linear quality grid as the default (`searchStrategy: 'grid'`). Do not assume monotonic quality-vs-SSIM or quality-vs-size curves. Any non-grid search (e.g., binary) must be strictly opt-in.
- **Decode once in `variants()`:** Decode and EXIF-rotate `input` once into an in-memory buffer (bounded by `maxInputPixels`) before resizing per width.
- **Comparative benchmark gates:** Any performance change (decode-once, AVIF `effort` defaults, optional search modes) must pass actual comparative benchmarks (wall-clock, RSS, SSIM parity) before merge—no speculative speed claims.

---

## 3. Phase 2: Local-Only HTTP & Docker Layer

Thin transport wrapper around the Phase 1 engine; **no public deployment** and **no engine rewrite**.

### 3.1 Endpoints & Error Mapping
- `POST /v1/optimize` — accepts `multipart/form-data` or raw binary + options; returns binary image + metadata headers or JSON `{ ...OptimizedImage, dataBase64 }` via `Accept` negotiation.
- `POST /v1/variants` — accepts image + `widths` + options; returns JSON variant metadata + base64 payloads.
- `GET /healthz` — verifies Sharp/libvips initialization.
- Reuse `validate()` directly so HTTP and library validation never drift:
  - `INVALID_INPUT`, `INVALID_OPTIONS` -> `400`
  - `LIMIT_EXCEEDED` -> `413` (`maxInputBytes`/`maxInputPixels`) or `400`/`422` (`maxVariants`/`maxEvaluations`)
  - `UNSUPPORTED_FORMAT` -> `415`
  - `THRESHOLD_NOT_MET` -> `422`
  - `PROCESSING_FAILED` -> `500`

### 3.2 Security, Caps & Worker Isolation
- **Local-only peer:** Bind `127.0.0.1` by default (`HOST=127.0.0.1`, `PORT=8080`); no default public exposure.
- **No remote URLs:** Reject any `url` field; accept uploaded bytes only (avoids server-side URL fetching; other parser and network risks still require review).
- **Bounded body/decode/concurrency:** Enforce `maxInputBytes` at the HTTP parser before buffering; enforce `maxInputPixels` in `decode()`; bound in-flight jobs with a semaphore returning `503` + `Retry-After` when saturated.
- **Hard worker isolation for real timeouts:** Run Sharp/libvips jobs in isolated workers (`worker_threads` or child processes) that can be terminated on timeout. Do **not** rely on `Promise.race` / promise cancellation, which leaves native libvips work running.
- **No user/auth persistence:** No user accounts, sessions, or persistent quota stores. Leave auth/rate-limiting to a local reverse proxy (or at most a single stateless env `API_KEY` bearer check).

### 3.3 Docker & OpenAPI
- Multi-stage `Dockerfile` on `node:<lts>-slim`, production deps only, non-root `node` user, `HEALTHCHECK` on `/healthz`.
- Publish `openapi.yaml` once endpoints freeze; generate/write thin clients against HTTP rather than FFI.

---

## 4. Follow-On Research & Compatibility (Separate Future Work)

Explicitly out of scope for Phase 1 & Phase 2; tracked as separate future tests/research with **no top-ten AI rank guarantee**:
- Native SDKs / Flutter / Dart bindings or HTTP clients
- Alternative JS runtimes: Bun, Deno, Electron
- Target/distribution research: ARM64, musl/Alpine (`sharp` prebuilds), browser/WASM, MCP server wrapper

---

## 5. Acceptance Tests

1. **TypeScript & backward compatibility:** `optimize(buf)` with no `format` compiles with `format: 'webp'` and produces identical WebP output.
2. **Real Sharp capability verification:** Test actual Sharp/libvips encode/decode support and dimension limits for `webp`, `avif`, `jpeg`, `png` in CI.
3. **Alpha & color:** Transparent PNG -> `webp`/`avif`/`png` preserves alpha; transparent PNG -> `jpeg` enforces the chosen alpha policy (reject by default or opt-in flatten with matching SSIM reference); EXIF/wide-gamut inputs normalize to sRGB.
4. **Target misses & semantics:** Impossible `minSsim` sets `thresholdMet: false` (`'best-effort'`) or throws `THRESHOLD_NOT_MET` (`'throw'`). Impossible `maxOutputBytes` with passing SSIM sets `thresholdMet: true` and `sizeTargetMet: false` (`'best-effort'`) or throws `THRESHOLD_NOT_MET` (`'throw'`).
5. **Validation & resource caps:** Unknown keys (`INVALID_OPTIONS`), animated/multi-page inputs (`UNSUPPORTED_FORMAT`), and byte/pixel/variant/evaluation caps (`LIMIT_EXCEEDED`) enforced across all codecs.
6. **Comparative benchmarks:** Decode-once `variants()` and any codec `effort` defaults verified by comparative runtime/RSS benchmarks.
7. **HTTP security & worker isolation:** Localhost default binding; remote URLs rejected (`400`); oversized bodies rejected at parser (`413`); concurrency saturation returns `503`; hung jobs terminated via hard worker isolation within timeout.

---

## 6. Owner Decisions Required

1. **TypeScript API shape:** Overloads on `optimize()`/`variants()` preserving `'webp'` literal default vs. a separate opt-in function?
2. **JPEG alpha policy:** Reject transparent inputs by default (`UNSUPPORTED_FORMAT`/`INVALID_INPUT`) vs. require an explicit `flatten` / `background` option?
3. **HTTP `/v1/optimize` default response:** Raw binary image with `X-Optimizer-*` headers vs. JSON envelope (`{ ...OptimizedImage, dataBase64 }`)?
4. **HTTP auth scope:** Reverse-proxy-only (no auth in server) vs. optional single stateless `API_KEY` bearer check?
