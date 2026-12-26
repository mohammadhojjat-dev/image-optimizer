# Secure Sharp Floor Migration (Breaking Proposal)

> **Breaking Change Proposal:** This document describes a **breaking** dependency and runtime floor bump—not `v0.3.1` (PR5 retains the existing floors). The `version` field (`0.3.1`) currently in `package.json` is a **placeholder pending owner choice**. **Do not publish under an existing version.** Because this drops Node.js `<20.9.0` and `sharp <0.35.6`, publish as a **distinct next minor** while `0.x` (e.g., `0.4.0`) or another **owner-selected breaking release**.

## Status

- **Existing floor (`0.3.0` / PR5):** Allows `engines.node` `^18.17.0 || ^20.3.0 || >=21.0.0`, `peerDependencies.sharp` `>=0.33`, and `devDependencies.sharp` `^0.33.5`, which permits `sharp@0.33.5` and its high-severity advisories:
  - <https://github.com/advisories/GHSA-f88m-g3jw-g9cj>
  - <https://github.com/advisories/GHSA-rgj7-g3m4-5g8c>
  - <https://github.com/advisories/GHSA-wq5f-xc86-pv6w>
- **Proposed target:** Unreleased breaking proposal (`0.3.1` manifest placeholder pending owner version selection).

## Proposed Changes

| Field | Existing Floor (`0.3.0` / PR5) | Proposed Breaking Floor |
| --- | --- | --- |
| `version` | `0.3.0` | `0.3.1` placeholder (pending owner choice; do not publish under an existing version) |
| `engines.node` | `^18.17.0 \|\| ^20.3.0 \|\| >=21.0.0` | `>=20.9.0` |
| `peerDependencies.sharp` | `>=0.33` | `>=0.35.6` |
| `devDependencies.sharp` | `^0.33.5` | `0.35.6` |

## Consumer Upgrade Steps

Once the owner-selected breaking release (`<version>`) is published:

1. Ensure Node.js is `>=20.9.0`.
2. Upgrade `sharp` to `>=0.35.6` and `image-optimizer-ssim` to `<version>`:
   ```bash
   npm install sharp@^0.35.6 image-optimizer-ssim@<version>
   ```
3. Verify your lockfile resolves `sharp` to `0.35.6` or newer.

## Verification

### Actual Tested Evidence (Local)

Verified locally on **Node.js 24.11** with **`sharp@0.35.6`**:

- `npm ci` — passed
- `npm test` — `18/18` passed
- `npm run test:pack` — passed (API and CLI)
- `npm audit` — `0` vulnerabilities

### Pending / Not Verified

- **CI modern matrix is pending.**
- Local verification on Node.js 24.11 does **not** verify all supported Node.js versions (`>=20.9.0`) or all operating systems. Run the modern CI matrix before publishing the owner-selected breaking release.
