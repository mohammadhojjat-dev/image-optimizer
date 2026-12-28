import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const DOWNLOAD_ATTEMPTS = 4;
const DOWNLOAD_CONCURRENCY = 4;
const MAX_FILE_BYTES = 16 * 1024 * 1024;

export function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function validateManifest(manifest) {
  if (!Array.isArray(manifest?.images) || manifest.images.length === 0) {
    throw new Error('Corpus manifest needs a non-empty "images" array');
  }
  const ids = new Set();
  for (const image of manifest.images) {
    const where = `Corpus image ${JSON.stringify(image.id)}`;
    if (typeof image.id !== 'string' || !/^[a-z0-9-]+$/.test(image.id)) throw new Error(`${where}: id must match [a-z0-9-]+`);
    if (ids.has(image.id)) throw new Error(`${where}: duplicate id`);
    ids.add(image.id);
    if (!/^[0-9a-f]{64}$/.test(image.sha256 ?? '')) throw new Error(`${where}: sha256 is required`);
    if ((typeof image.url === 'string') === (typeof image.file === 'string')) throw new Error(`${where}: set exactly one of url or file`);
    if (image.url && !image.url.startsWith('https://')) throw new Error(`${where}: url must use https`);
    if (!image.license || !image.source) throw new Error(`${where}: license and source are required`);
    if (image.expect !== 'supported' && !/^[A-Z][A-Z_]+$/.test(image.expect ?? '')) {
      throw new Error(`${where}: expect must be "supported" or a rejection code`);
    }
  }
  return manifest;
}

async function download(url) {
  let lastError;
  for (let attempt = 0; attempt < DOWNLOAD_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    let response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (response.ok) {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > MAX_FILE_BYTES) throw new Error(`exceeds ${MAX_FILE_BYTES} bytes`);
        return bytes;
      }
    } catch (error) {
      lastError = error;
      continue;
    }
    lastError = new Error(`HTTP ${response.status}`);
    if (response.status < 500) break;
  }
  throw new Error(`Cannot download ${url}: ${lastError.message}`);
}

async function loadImage(image, manifestDir, cacheDir) {
  if (image.file) {
    const bytes = await fs.readFile(path.resolve(manifestDir, image.file));
    if (sha256(bytes) !== image.sha256) throw new Error(`${image.id}: ${image.file} does not match its pinned sha256`);
    return bytes;
  }
  const cached = path.join(cacheDir, `${image.sha256}.jpg`);
  const existing = await fs.readFile(cached).catch(() => null);
  if (existing && sha256(existing) === image.sha256) return existing;

  const bytes = await download(image.url);
  if (sha256(bytes) !== image.sha256) throw new Error(`${image.id}: download does not match its pinned sha256`);
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(cached, bytes);
  return bytes;
}

/** Loads every image unmodified. Anything that does not match its pinned hash is an error, never a skip. */
export async function loadCorpus(manifestPath, cacheDir) {
  const manifest = validateManifest(JSON.parse(await fs.readFile(manifestPath, 'utf8')));
  const loaded = new Array(manifest.images.length);
  let next = 0;
  await Promise.all(Array.from({ length: DOWNLOAD_CONCURRENCY }, async () => {
    while (next < manifest.images.length) {
      const index = next;
      next += 1;
      const image = manifest.images[index];
      loaded[index] = { ...image, bytes: await loadImage(image, path.dirname(manifestPath), cacheDir) };
    }
  }));
  return loaded;
}
