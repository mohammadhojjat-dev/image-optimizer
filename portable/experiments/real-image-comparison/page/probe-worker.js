import { inspectJpegHeader } from '../../../src/contract.js';
import { createWasmBackend, optimizeImage } from '../../../src/engine.js';

const backend = createWasmBackend();

const operations = {
  async optimize({ base64, options, iterations }) {
    const bytes = Uint8Array.fromBase64(base64);
    const runs = [];
    for (let i = 0; i < iterations; i += 1) {
      const startedAt = performance.now();
      const code = await optimizeImage(bytes, options, backend).then(() => null, (error) => error?.code ?? 'UNEXPECTED');
      runs.push({ ms: performance.now() - startedAt, code });
    }
    return runs;
  },

  // Mirrors the decode and resize steps of optimizeImage, which does not expose its working image.
  async reference({ base64, maxWidth }) {
    const bytes = Uint8Array.fromBase64(base64);
    inspectJpegHeader(bytes);
    let image = await backend.decodeJpeg(bytes);
    if (maxWidth !== null && image.width > maxWidth) {
      const height = Math.max(1, Math.round((image.height * maxWidth) / image.width));
      image = await backend.resizeImage(image, { width: maxWidth, height });
    }
    const { data } = image;
    return {
      width: image.width,
      height: image.height,
      rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength).toBase64(),
    };
  },
};

self.addEventListener('message', async ({ data: { id, op, ...input } }) => {
  self.postMessage({ id, reply: await operations[op](input) });
});
