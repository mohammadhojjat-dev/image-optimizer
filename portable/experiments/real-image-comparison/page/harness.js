import { optimizeInWorker } from '../../../src/client.js';

// Created before Worker is instrumented below, so it is never counted as an engine worker.
const probe = new Worker(new URL('./probe-worker.js', import.meta.url), { type: 'module' });

const workers = { created: 0, terminated: 0 };
const NativeWorker = globalThis.Worker;
globalThis.Worker = class extends NativeWorker {
  constructor(...args) {
    super(...args);
    workers.created += 1;
  }

  terminate() {
    workers.terminated += 1;
    super.terminate();
  }
};

let nextId = 1;
function askProbe(message) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const settle = (fn, value) => {
      probe.removeEventListener('message', onMessage);
      probe.removeEventListener('error', onError);
      fn(value);
    };
    const onMessage = ({ data }) => data.id === id && settle(resolve, data.reply);
    const onError = (event) => settle(reject, new Error(event.message || 'Probe worker failed'));
    probe.addEventListener('message', onMessage);
    probe.addEventListener('error', onError);
    probe.postMessage({ id, ...message });
  });
}

globalThis.comparison = {
  /** Public path: a fresh, terminated-after-use worker for every call. A strict miss is timed like a success. */
  async optimize(base64, options, iterations) {
    const bytes = Uint8Array.fromBase64(base64);
    const before = { ...workers };
    const runs = [];
    for (let i = 0; i < iterations; i += 1) {
      const startedAt = performance.now();
      // The preflight check throws synchronously, so start from a promise.
      const outcome = await Promise.resolve().then(() => optimizeInWorker(bytes, options)).then(
        ({ bytes: output, ...rest }) => ({ ...rest, output }),
        (error) => ({ error: { code: error?.code ?? 'UNEXPECTED', message: String(error?.message ?? error) } }),
      );
      const ms = performance.now() - startedAt;
      runs.push({ ...outcome, ms, output: outcome.output?.toBase64() });
    }
    return {
      runs,
      workersCreated: workers.created - before.created,
      workersTerminated: workers.terminated - before.terminated,
    };
  },

  /** Same engine inside one long-lived worker, which removes worker start and WASM compile time. */
  optimizeWarm: (base64, options, iterations) => askProbe({ op: 'optimize', base64, options, iterations }),

  /** The pixels the WASM engine compresses, before WebP encoding. */
  reference: (base64, maxWidth) => askProbe({ op: 'reference', base64, maxWidth }),
};
