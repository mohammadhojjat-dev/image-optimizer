# Client Conformance Fixtures

Shared test cases for the HTTP clients in [`service/clients/`](../../clients/README.md). Each case is one scripted
service response plus the result every client must reach. The runner serves it on loopback, runs each client through a
small adapter, and compares the outcomes.

This checks how clients interpret responses. It does not start `service/server.cjs` or check the server itself.

## Run

Needs Node.js >= 20.9 and Python >= 3.9. No `npm ci` or build is required. From the repository root:

```bash
node service/test/client-conformance/run.mjs                 # all fixtures, all adapters
node --test service/test/client-conformance/harness.test.mjs # tests of the harness itself
```

Use `--adapter NAME`, `--case ID` or `--fixtures FILE` to narrow a run; each can be repeated.

| Exit code | Meaning |
| --- | --- |
| `0` | Every selected client conforms, apart from listed known deviations |
| `1` | At least one client failed a case |
| `2` | Bad arguments, a malformed fixture, or an adapter whose runtime is missing |

## Client status

| Client | Status |
| --- | --- |
| JS | Tested, conforms |
| Python | Tested, two known deviations (below) |
| Go, PHP, Dart | **Untested**, no adapter yet |

The runner lists every directory in `service/clients/` that produced no result as `UNTESTED`.

Known deviations of the Python client, which accepts both of these while the JS client rejects them:

- `base64-noncanonical`: base64 with non-zero trailing bits, such as `UklGRh==`.
- `json-nan-literal`: a bare `NaN` in the response, which is not valid JSON.

## What every case checks

- The client accepts or rejects as expected, and rejects for the expected reason.
- Accepted items keep their order, metadata and decoded bytes.
- The service saw exactly one `POST` with the expected path, image, widths and options, without the client-only `strict`.
- Nothing connected to the trap server, which is both the target of every redirect and the configured HTTP proxy.

All servers bind to `127.0.0.1` on ephemeral ports. Fixtures cannot contain a redirect URL, and `BEARER_TOKEN` is removed
from the adapter's environment.

## Fixture format

Files in `fixtures/` are JSON arrays of cases. Unknown keys and contradictory cases are errors.

```json
{
  "id": "strict-size-miss",
  "title": "Rejects sizeTargetMet: false",
  "needs": ["strict"],
  "request": { "operation": "optimize", "options": { "minSsim": 0.9, "maxOutputBytes": 100, "strict": true } },
  "response": { "status": 200, "item": { "base": "w32", "set": { "sizeTargetMet": false } } },
  "expect": { "outcome": "rejected", "reason": "strict-miss" }
}
```

| Key | Meaning |
| --- | --- |
| `needs` | Optional client capabilities. Clients without them skip the case, and the skip is reported. |
| `request` | `operation` (`optimize` or `variants`), `widths` for variants, and optional `options` and `timeoutMs`. |
| `response.status` | HTTP status. 3xx also needs `"redirect": true`. |
| `response` body | Exactly one of `item`, `variants` (a list of items), `json` (sent as is) or `text` (raw, for invalid JSON). |
| `response.delivery` | `complete` (default), `chunked`, `oversized-length`, `endless`, `truncated` or `stalled`. |
| `response.padTo` | Pads the body with trailing spaces to this many bytes. |
| `expect` | `accepted`, or `rejected` with a `reason` (a list means any of them). |

An item starts from a `base` in `baseline.json`, then applies `set` and `unset`. The baselines are responses captured from
`service/server.cjs` 0.5.0 for a synthetic 64x40 gradient. A harness test compares their fields with `service/openapi.json`.

## Add a client

1. Write `adapters/<name>`: a program that handles one case per process. It reads a JSON request from stdin, calls the
   client, prints one JSON result to stdout and exits with `0`.

   ```json
   { "origin": "http://127.0.0.1:49152", "operation": "variants", "imageBase64": "...", "widths": [32], "options": {}, "timeoutMs": 10000 }
   ```

   ```json
   { "outcome": "accepted", "items": [{ "requestedWidth": 32, "width": 32, "height": 20, "format": "webp", "actualSsim": 0.99, "targetSsim": 0.9, "thresholdMet": true, "sizeTargetMet": true, "dataHex": "52494646" }] }
   ```

   ```json
   { "outcome": "rejected", "message": "the client's own error text" }
   ```

   `items` always is a list, also for `optimize`. `dataHex` is the image as decoded by the client. Report `rejected` only
   for errors raised by the client; let bugs in the adapter crash it.
2. Register it in `adapters.mjs` with its command, capabilities and the wording of its errors.
3. Run the suite. If the client has a defect you cannot fix in the same change, add it to `knownDeviations`. The entry
   covers only that outcome, and the run fails once the client is fixed, so it cannot go stale.

## Not covered

Clients differ here, and their documented contract does not say who is right:

- Integral numbers written as `32.0`: JS cannot tell them from `32`, Python rejects them.
- A body that trickles in: the JS timeout covers the whole request, the Python timeout only each read.
- A `variants` list whose length or `requestedWidth` values differ from the request: neither client compares them.
