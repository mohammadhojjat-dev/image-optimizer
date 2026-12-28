# SvelteKit Node adapter integration

This isolated example uses SvelteKit's Node adapter and the packed local
`image-optimizer-ssim` package. It is a Node server example, not an Edge or
browser deployment. It accepts a bounded binary image body at
`POST /optimize`, returns WebP bytes, and reports safe JSON errors.

## Requirements

- Node.js `>=20.9.0`
- `image-optimizer-ssim` `0.5.0` (tested from a local npm pack)
- `sharp` `0.35.6`
- SvelteKit `3.7.0`, `@sveltejs/adapter-node` `6.0.8`, Svelte `5.63.0`,
  and Vite `8.4.6`

Framework dependencies are isolated to this directory. From the repository
root, install the root development dependencies and run the packed integration
smoke test:

```sh
npm ci
npm run build
node examples/frameworks/sveltekit-integration/smoke.mjs
```

The smoke test packs the current repository, installs that tarball and the
pinned framework dependencies in a temporary consumer, runs the production
build, and starts the generated Node server on loopback. It exercises
synthetic WebP and AVIF inputs, invalid input, declared and chunked oversized
bodies, and `SIGTERM` shutdown. It prints the exact Node, npm, SvelteKit,
adapter, Svelte, Vite, and Sharp versions used. Temporary consumer files are
removed after the test.

The start script binds to `127.0.0.1` by default and delegates the 16 MiB
streaming limit to the route so oversized chunked requests receive a JSON
`413` response. It uses strict SSIM failure handling. This minimal example is
not production-hardened: add authentication, rate limiting, timeouts, and
worker/queue isolation before accepting untrusted uploads publicly.
