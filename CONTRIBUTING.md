# Contributing

Thanks for contributing to [`image-optimizer-ssim`](https://www.npmjs.com/package/image-optimizer-ssim).
This guide takes you from a clean checkout to a reviewable pull request.

The published npm package is the TypeScript library and CLI in [`src/`](src/).
Everything else in the repository (the HTTP service, language clients, examples
and browser experiment) is source-only and has its own checks.

## Quick start

You need Git, Node.js `>=20.9.0` with npm, and a platform with a
[prebuilt Sharp binary](https://sharp.pixelplumbing.com/install). CI tests the
package on Node 20.9.0, 22 and 24.

Fork the repository, then from your clone:

```sh
git switch -c my-focused-change
npm ci
npm run build
npm test
npm run test:pack
```

`npm run test:pack` needs a POSIX system. **On native Windows it fails** even
when your change is fine; run `node test/compat.cjs` instead and say so in your
PR. See [Windows](#windows).

If all of these pass, your setup works. `npm ci` needs network access; the
other three commands do not.

### Sharp

Sharp is a peer dependency (`>=0.35.6`), so applications install it themselves.
This repository pins `0.35.6` as a dev dependency, and `npm ci` installs it.

- Keep optional dependencies enabled. Sharp's native binary is one, so
  `npm ci --omit=optional` leaves you with a Sharp that cannot load.
- Do not copy `node_modules` between operating systems, CPU architectures, or
  glibc and musl Linux. Run `npm ci` again on each one.
- To see what is loaded:
  `node -e "const s = require('sharp'); console.log(s.versions, s.concurrency())"`

Older Sharp versions have known vulnerabilities. See the
[Sharp migration notes](docs/secure-sharp-migration.md).

## Repository layout

| Path | Contents | In the npm package |
| --- | --- | --- |
| [`src/index.ts`](src/index.ts) | `optimize`, `variants`, `OptimizerError` and public types | Yes, as `dist/` |
| [`src/cli.ts`](src/cli.ts) | `image-optimizer-ssim` command | Yes, as `dist/` |
| [`test/`](test/) | Library, CLI, packed-package and compatibility tests; benchmarks | No |
| [`service/`](service/) | Local HTTP service, Docker image and HTTP clients | No |
| [`examples/`](examples/) | CLI wrappers in other languages; server framework examples | No |
| [`portable/`](portable/) | Browser WebAssembly experiment, isolated from the package | No |
| [`skills/`](skills/) | Optional Agent Skill | No |
| [`docs/`](docs/), [`VERIFICATION.md`](VERIFICATION.md) | Design notes, compatibility and recorded measurements | No |

`dist/` and `build-test/` are generated and ignored by Git. The root, `service/`
and `portable/` each have their own `package.json` and lockfile.

## Package checks

Run these from the repository root for any change to `src/`, `test/`, the
README or the root manifest.

| Command | What it checks |
| --- | --- |
| `npm run build` | Compiles `src/` to CommonJS and type declarations in `dist/`. |
| `npm test` | Compiles to `build-test/`, then runs the library tests. |
| `node --test test/advanced-cli.test.cjs` | CLI formats, limits and errors. Uses `dist/`, so build first. |
| `npm run test:pack` | Builds, packs and installs the tarball offline in a temporary app, then tests the API, CLI and README examples. |

`npm test` does not run the CLI test file. CI runs it separately.

### README examples are tests

[`test/packed.sh`](test/packed.sh) extracts every fenced `js` and `ts` block from
[`README.md`](README.md). The combined `js` blocks must print
`webp 800 400 <bytes>`, and the combined `ts` blocks must compile in strict mode
and export `makeSizes`. A new block with either tag joins those programs, so
run `npm run test:pack` after editing README code.

## Checks for other areas

Run the row that matches your change. You do not need these toolchains for a
library-only change. Unless noted, run from the repository root after `npm ci`
and `npm run build`.

| Area | Command | Also needs |
| --- | --- | --- |
| Install and CLI on your OS | `node test/compat.cjs` | npm registry access |
| HTTP service | `npm --prefix service ci`, then `node --test service/test.cjs` | Linux recommended; see [Windows](#windows) |
| JavaScript client | `node service/clients/smoke.mjs` | |
| Python client | `python3 service/clients/smoke.py` | Python 3.9+ |
| Go and PHP clients | `bash service/clients/smoke-go-php.sh` | Bash, Go 1.21+, PHP 8.1+ with `curl` |
| Dart client | `bash service/clients/smoke-dart.sh` | Bash, Dart (CI uses 3.11.4) |
| Service container | `node service/test-container.cjs` | Docker |
| Framework examples | `node examples/frameworks/smoke.mjs` | npm registry access; not native Windows |
| Browser experiment | See [below](#portable-experiment) | Node 24+, Chrome |

The service runs the root `dist/` build. Rebuild after changing `src/`, or you
will test old code. The [service](service/README.md),
[clients](service/clients/README.md), [CLI wrappers](examples/README.md) and
[framework examples](examples/frameworks/README.md) have their own guides.

### Portable experiment

[`portable/`](portable/README.md) is a browser proof of concept. It accepts
baseline JPEG only and does not use Sharp or the published package. Keep its
dependencies out of the root manifest, and do not describe it as browser
support for the package.

```sh
cd portable
npm ci
npm run build
CHROME_PATH=/usr/bin/google-chrome npm test
```

Set `CHROME_PATH` to your Chrome executable. `/usr/bin/google-chrome` is the
default. In PowerShell, set it first:
`$env:CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'`.

### Windows

The package supports Windows, and CI runs `test/compat.cjs` there. Some
development checks assume POSIX and fail on native Windows without any change
from you:

| Check | Why it fails |
| --- | --- |
| `npm run test:pack` | Expects npm's `.bin` entry to be a symlink. npm creates command shims on Windows. |
| `node examples/frameworks/smoke.mjs` | Starts `npm.cmd` directly, which current Node versions reject with `EINVAL`. |
| `node --test service/test.cjs` | Three tests fail: child timeout, `SIGTERM` shutdown and slow reader. |

Run the remaining checks locally, list these as not run or failing in your PR,
and let the Linux CI jobs cover them.

## Making a change

### Scope

- Check open pull requests for overlapping work, and ask first if the scope is
  unclear.
- Keep each PR to one fix or improvement.
- Discuss these with the maintainer before writing code: changes to public API
  defaults, resource limits, runtime dependencies, or the Node and Sharp version
  floors.
- Leave version bumps, publishing and deployment to the maintainer.
- Check the licence of any code or asset you copy, and credit it.
- Understand and be able to explain everything you submit, including any
  AI-assisted work.

### Tests and fixtures

Add a regression test for each bug fix or behavior change, using `node:test` and
`node:assert/strict`. Library tests belong in
[`test/index.test.ts`](test/index.test.ts) or
[`test/advanced.test.ts`](test/advanced.test.ts). `npm test` lists its files
explicitly, so a new test file does not run until you add it to the script in
[`package.json`](package.json).

Cover boundary values and assert the exact `OptimizerError.code` for failures.
Generate images in memory with [`test/fixtures.ts`](test/fixtures.ts) or
`sharp({ create: ... })` rather than committing binary files.

### Behavior to preserve

- Expected failures throw `OptimizerError` with a documented code. Reject invalid
  input, options and budgets before decoding where possible.
- CLI exit `0` writes one line of JSON to stdout, including best-effort misses.
  Exits `1` (runtime) and `2` (usage) write one line of JSON to stderr and
  nothing to stdout. JSON output carries `schemaVersion: 1`.
- The CLI never overwrites a file. It publishes with an exclusive hard link and
  must not fall back to `rename`.
- Input byte, pixel, variant and evaluation limits stay enforced. Never take
  limit overrides from untrusted uploads.

The [README](README.md#cli-image-optimizer-ssim) has the full contract. Update it
when you change an option, default, result field, CLI flag or error code.

### Benchmarks

Benchmarks are only needed for performance claims.

- `npm run benchmark` compares three small synthetic images.
- `npm run benchmark -- --smoke` is a quick run with one sample per case.
- `npm run benchmark -- --expanded` takes 20 samples per case.
- `npm run benchmark -- flat` and `npm run benchmark -- texture` measure one
  2048×2048 image each. Run them separately.

Report before and after results from the same idle machine, with your CPU, OS,
Node and `sharp.versions`. Results on synthetic images do not predict other
workloads. [`VERIFICATION.md`](VERIFICATION.md) describes the method and past
results.

## Pull request checklist

Before opening the PR, commit your work and repeat the checks in a new clone.
This catches files you forgot to commit:

```sh
git clone --branch my-focused-change . ../image-optimizer-check
cd ../image-optimizer-check
npm ci
npm run build
npm test
node --test test/advanced-cli.test.cjs
npm run test:pack
```

In your working checkout, `git diff --check origin/main...HEAD` must print
nothing. Run `git fetch origin` first if `origin/main` is out of date.

Copy this into the PR description:

```markdown
## What changed and why

## Verification
Commit, OS and architecture, Node version, Sharp version:

- [ ] `npm ci` and `npm run build`
- [ ] `npm test`
- [ ] `node --test test/advanced-cli.test.cjs`
- [ ] `npm run test:pack` (or `node test/compat.cjs` on Windows)
- [ ] `git diff --check origin/main...HEAD`
- [ ] Checks for other areas I changed:

## Not tested, and known limitations

## New dependencies or copied code, with licences
```

List each command you ran and its result. Leave a box unchecked if you did not
run it, and say why. The maintainer reviews and merges.

## Reporting bugs

Include:

- Package version or commit, Node version, OS and architecture.
- `sharp.versions` and `sharp.concurrency()`.
- A minimal example with a synthetic image, and the exact options or CLI flags.
- Expected and actual behavior, with `error.code` and `error.message`.

Remove local paths and private details from stack traces.

## Privacy and security

Never commit or attach private images, credentials or `.env` files. Report
security concerns privately to the maintainer, and do not post exploit files in
public issues.
