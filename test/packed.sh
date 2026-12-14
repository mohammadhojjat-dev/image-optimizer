#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export npm_config_cache="$tmp/cache" npm_config_offline=true
npm pack --pack-destination "$tmp"
mkdir "$tmp/app"
# Isolate native dependencies and TypeScript from the checkout, including hardlinks.
cp -R node_modules "$tmp/node_modules"
awk '/^```js$/ {copy=1; next} /^```$/ {copy=0} copy' README.md > "$tmp/app/example.cjs"
awk '/^```ts$/ {copy=1; next} /^```$/ {copy=0} copy' README.md > "$tmp/app/sizes.ts"
cd "$tmp/app"
echo '{"name":"packed-fixture","private":true}' > package.json
npm install --ignore-scripts --no-audit --no-fund ../*.tgz ../node_modules/sharp ../node_modules/ssim.js
npm ls --depth=0
node example.cjs > output
cat output
grep -Eq '^webp 800 400 [1-9][0-9]*$' output
../node_modules/.bin/tsc --strict --module commonjs --target es2022 sizes.ts
node <<'JS'
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { optimize, OptimizerError } = require('@mhm-2024/image-optimizer');
const { makeSizes } = require('./sizes');

(async () => {
  const input = await sharp({ create: { width: 960, height: 480, channels: 3, background: 'teal' } }).png().toBuffer();
  const { buffer } = await optimize(input, { width: 800 });
  assert.ok(Buffer.isBuffer(buffer));
  assert.equal((await sharp(buffer).metadata()).width, 800);
  const sizes = await makeSizes(input);
  assert.deepEqual(sizes.map(r => r.requestedWidth), [200, 800]);
  for (const r of sizes) {
    const meta = await sharp(r.buffer).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['webp', r.requestedWidth, r.requestedWidth / 2]);
    assert.ok(r.thresholdMet && r.actualSsim >= r.targetSsim);
  }
  await assert.rejects(optimize(Buffer.alloc(0)), OptimizerError);
  console.log('Packed API passed: optimize 800, variants 200/800, typed error');
})();
JS
