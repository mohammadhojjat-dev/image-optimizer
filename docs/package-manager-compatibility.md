# Package Manager Compatibility

Verified prerelease compatibility for `image-optimizer-ssim` `0.3.1` (built from commit `37f0863904e40c04712285ecbad14a32ba8db363`, final PR5). `v0.3.1` is not yet published to npm.

## Tested Environment

- **OS:** Linux
- **Node.js:** `24.11.0`
- **Peer dependency:** `sharp@0.35.6`
- **Package managers:**
  - `pnpm@10.26.0`
  - `yarn@4.12.0` (default PnP mode; `.pnp.cjs` presence confirmed)

## Results

Both `pnpm@10.26.0` and `yarn@4.12.0` passed real CLI and programmatic API checks against a synthetic solid `800x400` PNG generated with `sharp`:

- Output format/dimensions: `400x200` WebP
- Output payload: `schemaVersion: 1`, `ok: true`, `thresholdMet: true`

> **Scope:** These results apply only to the environment and packed prerelease tarball above. Hosted CI does not currently test `pnpm` or `yarn`, and no broader OS or version compatibility is claimed.
