import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { variants } from '../../dist/index.js';

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const VALID_LOADING = new Set(['lazy', 'eager']);
const VALID_DECODING = new Set(['async', 'sync', 'auto']);
const VALID_FETCH_PRIORITY = new Set(['high', 'low', 'auto']);
const SAFE_BASENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

function assertSafeFileName(name, label) {
  if (typeof name !== 'string' || !SAFE_BASENAME_RE.test(name) || name.includes('..')) {
    throw new Error(`Invalid ${label}: expected a simple filename matching ${SAFE_BASENAME_RE}`);
  }
}

function joinUrl(prefix, fileName) {
  if (!prefix) return fileName;
  const trimmed = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
  return `${trimmed}/${fileName}`;
}

/**
 * Deduplicate variant results by their actual rendered width (not requestedWidth),
 * preferring the smaller output when widths collide, and sort ascending.
 */
export function dedupeByEffectiveWidth(items) {
  const byWidth = new Map();
  for (const item of items) {
    const existing = byWidth.get(item.width);
    if (!existing || item.optimizedSize < existing.optimizedSize) {
      byWidth.set(item.width, item);
    }
  }
  return [...byWidth.values()].sort((a, b) => a.width - b.width);
}

export function formatSrcset(entries) {
  return entries.map((entry) => `${entry.url} ${entry.width}w`).join(', ');
}

function assertValidEnum(value, allowed, label) {
  if (!allowed.has(value)) {
    throw new Error(`Invalid ${label}: expected one of ${[...allowed].join(', ')}`);
  }
}

export function buildPictureMarkup({
  webpEntries,
  jpegEntries,
  alt,
  sizes,
  loading = 'lazy',
  decoding = 'async',
  fetchPriority,
  className,
}) {
  if (!Array.isArray(webpEntries) || webpEntries.length === 0) {
    throw new Error('Expected at least one WebP variant entry');
  }
  if (!Array.isArray(jpegEntries) || jpegEntries.length === 0) {
    throw new Error('Expected at least one JPEG variant entry');
  }
  if (typeof alt !== 'string') {
    throw new Error('alt must be a string (use "" explicitly for decorative images)');
  }
  assertValidEnum(loading, VALID_LOADING, 'loading');
  assertValidEnum(decoding, VALID_DECODING, 'decoding');
  if (fetchPriority !== undefined) {
    assertValidEnum(fetchPriority, VALID_FETCH_PRIORITY, 'fetchPriority');
  }

  const fallback = jpegEntries[jpegEntries.length - 1];
  const sizesAttr = sizes ? ` sizes="${escapeHtml(sizes)}"` : '';
  const classAttr = className ? ` class="${escapeHtml(className)}"` : '';
  const priorityAttr = fetchPriority ? ` fetchpriority="${escapeHtml(fetchPriority)}"` : '';

  const webpSrcset = escapeHtml(formatSrcset(webpEntries));
  const jpegSrcset = escapeHtml(formatSrcset(jpegEntries));
  const fallbackSrc = escapeHtml(fallback.url);
  const altAttr = escapeHtml(alt);

  return [
    '<picture>',
    `  <source type="image/webp" srcset="${webpSrcset}"${sizesAttr}>`,
    `  <img src="${fallbackSrc}" srcset="${jpegSrcset}"${sizesAttr} alt="${altAttr}" width="${fallback.width}" height="${fallback.height}" loading="${escapeHtml(loading)}" decoding="${escapeHtml(decoding)}"${priorityAttr}${classAttr}>`,
    '</picture>',
  ].join('\n');
}

export function buildAccessibleDocument({ pictureHtml, title = 'Responsive image example', caption }) {
  const escapedTitle = escapeHtml(title);
  const indentedPicture = pictureHtml
    .split('\n')
    .map((line) => `        ${line}`)
    .join('\n');
  const captionBlock =
    typeof caption === 'string' && caption.length > 0
      ? `\n        <figcaption>${escapeHtml(caption)}</figcaption>`
      : '';

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${escapedTitle}</title>`,
    '</head>',
    '<body>',
    '  <main>',
    '    <figure>',
    indentedPicture + captionBlock,
    '    </figure>',
    '  </main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

async function assertNoneExist(paths) {
  for (const target of paths) {
    try {
      await fs.access(target);
    } catch (error) {
      if (error && error.code === 'ENOENT') continue;
      throw error;
    }
    const existsError = new Error(`Refusing to overwrite existing file: ${target}`);
    existsError.code = 'EEXIST';
    throw existsError;
  }
}

export async function generateResponsiveImages({
  input,
  outDir,
  baseName = 'image',
  widths = [320, 640, 960],
  urlPrefix = '',
  alt,
  sizes = '100vw',
  loading = 'lazy',
  decoding = 'async',
  fetchPriority,
  className,
  caption,
  title,
  htmlFile = `${baseName}.html`,
  minSsim = 0.98,
  onThresholdFailure = 'best-effort',
  reuseDecoded = false,
}) {
  assertSafeFileName(baseName, 'baseName');
  if (htmlFile !== null && htmlFile !== false) {
    assertSafeFileName(htmlFile, 'htmlFile');
  }
  if (typeof alt !== 'string') {
    throw new Error('alt must be a string (use "" explicitly for decorative images)');
  }
  if (typeof outDir !== 'string' || outDir.length === 0) {
    throw new Error('outDir must be a non-empty directory path');
  }

  const sharedOptions = {
    minSsim,
    onThresholdFailure,
    ...(reuseDecoded ? { reuseDecoded } : {}),
  };

  const [rawWebp, rawJpeg] = await Promise.all([
    variants(input, widths, { ...sharedOptions, format: 'webp' }),
    variants(input, widths, { ...sharedOptions, format: 'jpeg' }),
  ]);

  const webp = dedupeByEffectiveWidth(rawWebp).map((item) => {
    const fileName = `${baseName}-${item.width}w.webp`;
    return {
      ...item,
      fileName,
      url: joinUrl(urlPrefix, fileName),
      filePath: path.join(outDir, fileName),
    };
  });

  const jpeg = dedupeByEffectiveWidth(rawJpeg).map((item) => {
    const fileName = `${baseName}-${item.width}w.jpg`;
    return {
      ...item,
      fileName,
      url: joinUrl(urlPrefix, fileName),
      filePath: path.join(outDir, fileName),
    };
  });

  const pictureHtml = buildPictureMarkup({
    webpEntries: webp,
    jpegEntries: jpeg,
    alt,
    sizes,
    loading,
    decoding,
    fetchPriority,
    className,
  });

  const documentHtml = buildAccessibleDocument({
    pictureHtml,
    title: title ?? (alt || 'Responsive image example'),
    caption,
  });

  const plannedWrites = [
    ...webp.map((entry) => ({ filePath: entry.filePath, data: entry.buffer })),
    ...jpeg.map((entry) => ({ filePath: entry.filePath, data: entry.buffer })),
  ];
  const htmlPath = htmlFile === null || htmlFile === false ? null : path.join(outDir, htmlFile);
  if (htmlPath !== null) {
    plannedWrites.push({ filePath: htmlPath, data: documentHtml });
  }

  await fs.mkdir(outDir, { recursive: true });
  await assertNoneExist(plannedWrites.map((entry) => entry.filePath));

  // Exclusive flag 'wx' guarantees no existing file is overwritten even under races.
  for (const entry of plannedWrites) {
    await fs.writeFile(entry.filePath, entry.data, { flag: 'wx' });
  }

  return {
    pictureHtml,
    documentHtml,
    htmlPath,
    webp,
    jpeg,
    fallback: jpeg[jpeg.length - 1],
    files: plannedWrites.map((entry) => entry.filePath),
  };
}

function parseCliArgs(argv) {
  const args = {
    input: null,
    outDir: null,
    baseName: 'image',
    widths: [320, 640, 960],
    urlPrefix: '',
    alt: '',
    sizes: '(max-width: 960px) 100vw, 960px',
    caption: undefined,
  };
  let hasAlt = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      return { help: true };
    }
    if (!token.startsWith('--')) {
      if (args.input !== null) throw new Error(`Unexpected positional argument: ${token}`);
      args.input = token;
      continue;
    }
    const value = argv[++i];
    if (value === undefined) throw new Error(`Missing value for ${token}`);
    switch (token) {
      case '--out-dir':
        args.outDir = value;
        break;
      case '--base-name':
        args.baseName = value;
        break;
      case '--widths':
        args.widths = value.split(',').map((part) => {
          const n = Number(part.trim());
          if (!Number.isSafeInteger(n) || n < 1) {
            throw new Error(`Invalid width value: ${part}`);
          }
          return n;
        });
        break;
      case '--url-prefix':
        args.urlPrefix = value;
        break;
      case '--alt':
        args.alt = value;
        hasAlt = true;
        break;
      case '--sizes':
        args.sizes = value;
        break;
      case '--caption':
        args.caption = value;
        break;
      default:
        throw new Error(`Unknown option: ${token}`);
    }
  }

  if (!args.input || !args.outDir) {
    throw new Error('Usage: node examples/responsive-images/generate.mjs <input> --out-dir <dir> --alt <text> [options]');
  }
  if (!hasAlt) {
    throw new Error('Missing required --alt option (pass --alt "" explicitly for decorative images)');
  }
  return args;
}

async function runCli(argv) {
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    console.log(
      [
        'Usage: node examples/responsive-images/generate.mjs <input> --out-dir <dir> --alt <text> [options]',
        '',
        'Options:',
        '  --out-dir <dir>       Output directory (created if missing; existing files are never overwritten)',
        '  --alt <text>          Required accessible alt text (use "" for decorative images)',
        '  --base-name <name>    Filename prefix (default: image)',
        '  --widths <list>       Comma-separated width caps (default: 320,640,960)',
        '  --url-prefix <prefix> URL prefix for src/srcset attributes',
        '  --sizes <expr>        HTML sizes attribute (default: (max-width: 960px) 100vw, 960px)',
        '  --caption <text>      Optional <figcaption> text in the generated HTML document',
      ].join('\n'),
    );
    return;
  }

  const input = await fs.readFile(parsed.input);
  const result = await generateResponsiveImages({
    input,
    outDir: parsed.outDir,
    baseName: parsed.baseName,
    widths: parsed.widths,
    urlPrefix: parsed.urlPrefix,
    alt: parsed.alt,
    sizes: parsed.sizes,
    caption: parsed.caption,
  });

  console.log(result.pictureHtml);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
