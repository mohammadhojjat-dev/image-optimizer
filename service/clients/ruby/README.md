# Ruby client

A client for the [local HTTP service](../../README.md) that uses only libraries shipped with Ruby. It follows the [shared client rules](../README.md#shared-contract--invariants).

## Command line

Start the service from the repository root:

```bash
npm ci && npm run build
node service/server.cjs
```

Then, in another terminal:

```bash
ruby service/clients/ruby/client.rb optimize ./input.png ./out.webp '{"format":"webp","minSsim":0.98}'
ruby service/clients/ruby/client.rb variants ./input.png '[320,640]' ./out-dir '{"format":"webp"}'
```

Each command prints a JSON summary. Variants are saved as `<requestedWidth>.<format>`. The exit status is 0 on success, 1 on failure and 2 for incorrect usage.

| Variable | Meaning |
| --- | --- |
| `SERVICE_ORIGIN` | Service address. Default `http://127.0.0.1:8080`. |
| `BEARER_TOKEN` | Token, if the service requires one. There is no command-line flag for it. |

## Ruby

```ruby
require_relative 'service/clients/ruby/client'

bytes = ImageOptimizerClient.read_local_image_bytes('input.png')

image = ImageOptimizerClient.optimize(bytes, { format: 'webp', width: 640, strict: true })
ImageOptimizerClient.write_exclusive([['out.webp', image['data']]])
puts image['actualSsim']

ImageOptimizerClient.variants(bytes, [320, 640], { format: 'webp' }, timeout: 60).each do |item|
  puts "#{item['requestedWidth']}: #{item['data'].bytesize} bytes"
end
```

Options are the fields in [openapi.json](../../openapi.json), as symbols or strings. Results are hashes with string keys. The decoded image is under `data`, which replaces `dataBase64`. The API also reads `BEARER_TOKEN` from the environment and takes `origin:` and `timeout:` (seconds, default 30).

### Missed targets

By default the service returns its best effort, so check `thresholdMet` and `sizeTargetMet`. There are two ways to make a miss an error:

- `onThresholdFailure: 'throw'` makes the service refuse with HTTP 422, raised as `ServiceError`.
- `strict: true` is checked by the client and never sent. It raises `TargetMissed`, including when the response does not confirm both targets.

### Errors

| Class | Raised when |
| --- | --- |
| `ArgumentError` | Input, options, origin, timeout or token is invalid. Nothing is sent. |
| `ImageOptimizerClient::ServiceError` | The service returned an HTTP error. Has `status` and `code`. |
| `ImageOptimizerClient::TargetMissed` | `strict: true` and a target was missed. |
| `ImageOptimizerClient::RequestTimeout` | The whole request exceeded `timeout`. |
| `ImageOptimizerClient::Error` | Connection failure, redirect, oversized or invalid response. Parent of the three classes above. |

File errors such as `Errno::EEXIST` and `Errno::ENOENT` are raised unchanged.

## Safety behaviour

- Only `127.0.0.1`, `localhost` and `[::1]` are accepted, with an optional port. Redirects are refused and environment proxies are ignored. HTTPS certificates are verified.
- The token is sent only in the `Authorization` header. If an error response echoes it, the client removes it from the message.
- Input is limited to 16 MiB and must be a regular file. Responses are limited to 32 MiB and are never decompressed.
- Output files are created exclusively, so existing files and symlinks are never replaced. If one variant cannot be saved, the files already written by that call are removed.

## Tests

```bash
npm ci && npm run build
ruby service/clients/ruby/test_client.rb
```

The tests start the real service on a free loopback port, plus scripted loopback servers for failure cases. They need `node` on `PATH` and Minitest, which is bundled with standard Ruby installs.

Passed on Ruby 3.3, 3.4 and 4.0 on Linux x64. Windows and macOS are untested.
