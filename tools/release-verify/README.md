# Offline release tarball verifier

Checks a locally packed `image-optimizer-ssim` tarball before anyone publishes it.
It is a dry run: it reads files, prints a report and exits. It does not extract,
install, execute, sign, publish or contact the network, and it has no dependencies.

It complements [`test/packed.sh`](../../test/packed.sh), which installs the package and
proves that it *works*. This tool proves that the tarball contains *what was reviewed*.
For example, `"files": ["dist"]` ships everything in `dist/`, and `tsc` never removes old
output, so a leftover file from another branch is packed without any warning.

## Usage

From the repository root, with Node.js `>=20.9.0`:

```sh
npm ci
npm run build
npm pack
node tools/release-verify/cli.mjs image-optimizer-ssim-0.5.0.tgz > report.json
```

The JSON report goes to stdout. Each failure is also printed to stderr as `CODE: message`.

| Exit | Meaning |
| --- | --- |
| `0` | Every check passed. |
| `1` | A check failed, or an input could not be read. |
| `2` | Wrong command-line arguments. |

To check a tarball against an earlier passing report:

```sh
node tools/release-verify/cli.mjs image-optimizer-ssim-0.5.0.tgz --baseline report.json
```

## What is checked

| Area | Fails when | Codes |
| --- | --- | --- |
| Archive safety | a path is absolute, contains `..`, `\` or `:`, or is outside `package/`; a member is a link, directory, device or pax header; two members share a path, ignoring case; mode bits beyond `0777` are set | `UNSAFE_PATH` `UNEXPECTED_MEMBER_TYPE` `DUPLICATE_MEMBER` `UNSAFE_MODE` |
| Archive format | gzip or ustar data is damaged, truncated, followed by extra bytes, or unpacks to more than 16 MiB | `ARCHIVE_MALFORMED` `ARCHIVE_TOO_LARGE` |
| Inventory | a file is missing from, or not listed in, [`expected-inventory.json`](expected-inventory.json) | `MISSING_FILE` `UNEXPECTED_FILE` |
| Version | the packed `package.json`, `package-lock.json` or tarball file name disagrees with the checked-out `package.json` | `VERSION_MISMATCH` |
| Metadata | the packed name differs from the allowlist, or any other `package.json` field differs from the checkout | `NAME_MISMATCH` `METADATA_MISMATCH` `METADATA_INVALID` |
| README, license | either file is missing, empty or different from the checkout, ignoring CRLF/LF | `MISSING_FILE` `DOCUMENT_EMPTY` `DOCUMENT_MISMATCH` |
| Baseline (optional) | any file or the tarball differs from the earlier report, or that report did not pass | `BASELINE_MISMATCH` `BASELINE_INVALID` |

An archive that fails a safety or format check is rejected as a whole, so its report
lists no files.

### Changing the inventory

`expected-inventory.json` is maintained by hand on purpose. Do not generate it from
`npm pack` output, because it would then agree with whatever was packed. When a release
adds or removes a file, edit the list in the same pull request so that a reviewer sees it.

## Limitations

- **Integrity, not authenticity.** Matching checksums mean the bytes are the same. They say
  nothing about who built or published the tarball, and this is not a provenance claim.
- `dist/` is checked by file name and checksum only. The tool does not rebuild it, so run
  `npm run build` first; it cannot tell that compiled output is older than `src/`.
- Reports are identical for identical input. Packing on another machine can still change the
  checksums: Git may check out `README.md` with CRLF on Windows, and a different zlib may
  compress differently. Create the baseline and compare it in the same environment. If only
  the compression differs, the message says that every member still matches.
- The reader accepts only what `npm pack` writes for this package. A path that needs a pax
  header (longer than ustar allows, or not ASCII) is rejected.

## Tests

```sh
npm run build
node --test tools/release-verify/test/tar.test.mjs tools/release-verify/test/verify.test.mjs
```

The tests run `npm pack` in a temporary directory, then alter that tarball in memory. No
archive is committed.
