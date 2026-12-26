# CLI Wrapper Examples (`image-optimizer-ssim@0.3.1`)

Minimal, zero-dependency Linux examples that invoke `image-optimizer-ssim` using argument arrays (no shell interpolation):

    [<binary>, <input_path>, "--output", <output_path>, "--width", "800", "--json"]

Note: `image-optimizer-ssim` requires a `.webp` output path (`.jpg` is invalid).

## Binary Resolution

- If `IMAGE_OPTIMIZER_CLI` is set and non-empty, that executable path is used.
- Otherwise, `image-optimizer-ssim` is resolved from `PATH`.

## Behavior

- **Arguments:** `<input_path>` as argument 1, `<output_path>` as argument 2 (must end in `.webp`).
- **Stdout & Stderr:** Subprocess `stderr` is forwarded to `stderr`, and JSON `stdout` is preserved on `stdout`. Nonzero exits from the subprocess are propagated.
- **Python / Go / PHP:** Parse JSON `stdout` and verify `schemaVersion === 1` and `ok === true`. If `thresholdMet` is `false` (an honest best-effort miss), JSON `stdout` is preserved and a notice is written to `stderr`.
- **Rust / Java:** Use standard library only (no external JSON dependencies) and forward raw JSON `stdout` and exit status for the caller's parser.

## Prerequisites & Sample Input (Linux)

> **Linux caveat:** These commands and examples target Linux shells and toolchains (including `/tmp` output binaries and POSIX `PATH` resolution) and have not been executed here.

Install `image-optimizer-ssim@0.3.1` with a safe `sharp` peer dependency (requires Node.js >=20.9), and ensure `image-optimizer-ssim` is on `PATH` (or set `IMAGE_OPTIMIZER_CLI`):

    npm install image-optimizer-ssim@0.3.1 sharp@0.35.6
    export PATH="$PWD/node_modules/.bin:$PATH"

Generate a sample `input.jpg` using the installed `sharp` package:

    node -e "require('sharp')({create:{width:1600,height:1000,channels:3,background:{r:120,g:160,b:200}}}).jpeg().toFile('input.jpg')"

## Running on Linux

Run the examples with your installed Linux toolchains:

### Python

    python3 examples/optimize.py input.jpg output.webp

### Go

    go run examples/optimize.go input.jpg output.webp

### Rust

    rustc examples/optimize.rs -o /tmp/optimize-rs
    /tmp/optimize-rs input.jpg output.webp

### PHP

    php examples/optimize.php input.jpg output.webp

### Java

    javac examples/Optimize.java
    java -cp examples Optimize input.jpg output.webp

## Explicit Binary Override

To run with an explicit binary path:

    IMAGE_OPTIMIZER_CLI=/usr/local/bin/image-optimizer-ssim python3 examples/optimize.py input.jpg output.webp
