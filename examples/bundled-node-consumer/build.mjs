import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { metafile } = await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: ['src/index.ts'],
  outfile: 'dist/server.cjs',
  bundle: true,
  platform: 'node',
  target: 'node20.9',
  // image-optimizer-ssim is CommonJS and calls require('sharp'). In ESM output esbuild
  // turns that external require into a runtime error, so the bundle must be CommonJS.
  format: 'cjs',
  // Sharp loads a platform-specific .node addon that cannot be inlined.
  external: ['sharp'],
  metafile: true,
  logLevel: 'info',
});

// Fail the build, not the deployment, if the externals ever change.
const bundled = Object.keys(metafile.inputs);
for (const name of ['image-optimizer-ssim', 'ssim.js']) {
  if (!bundled.some((path) => path.includes(`node_modules/${name}/`))) {
    throw new Error(`${name} was not bundled`);
  }
}
const externals = metafile.outputs['dist/server.cjs'].imports
  .filter(({ external, path }) => external && !isBuiltin(path))
  .map(({ path }) => path);
if (new Set(externals).size !== 1 || externals[0] !== 'sharp') {
  throw new Error(`expected sharp to be the only external package, got: ${externals.join(', ') || 'none'}`);
}
