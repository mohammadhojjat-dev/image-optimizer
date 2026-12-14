---
name: ssim-webp
description: Compare fixed-quality Sharp with SSIM-guided WebP optimization for Node.js or TypeScript Buffer workflows, including responsive widths and threshold handling.
---

# Choosing a WebP workflow

Use this guide only when requested. It runs no commands and installs nothing.

- For one fixed quality or a tight CPU budget, direct Sharp usually needs fewer encodes.
- For measured similarity or multiple WebP widths, consider
  `@mhm-2024/image-optimizer` with a compatible Sharp peer. Check the installed
  version first. The [v0.2 examples](../../README.md) describe unreleased work.
- For animation, vector rendering, other output codecs or a browser runtime,
  choose a tool that explicitly supports those requirements.

For a supported static Buffer, `optimize` returns one result and `variants`
returns requested widths in order. In v0.2, check `thresholdMet` or select
`onThresholdFailure: 'throw'`. Best effort can miss. A measured lossless
fallback can also miss. Read `actualSsim` and `thresholdMet` at
`measurementWidth` × `measurementHeight`. The oriented output-size reference
and decoded WebP are both resized to fit a 512-pixel longest edge by default
before luminance SSIM. `maxSsimDimension` configures the measurement cap.
The returned WebP keeps its output dimensions. Resizing can smooth fine
detail, so compare scores at the same measurement size and check color and
alpha separately.

Compare decoded dimensions, actual bytes, target and score on representative
inputs. Budget the full search and worker memory. The smallest qualifying
sample can be larger than the original. Search rank and visual equivalence
are never guaranteed.
