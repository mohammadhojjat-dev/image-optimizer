import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import {
  buildPictureMarkup,
  dedupeByEffectiveWidth,
  escapeHtml,
  generateResponsiveImages,
} from './generate.mjs';

const execFileAsync = promisify(execFile);
const SCRIPT_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'generate.mjs');

async function createGradientPng(width, height) {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[i] = Math.round((x / Math.max(1, width - 1)) * 220);
      raw[i + 1] = Math.round((y / Math.max(1, height - 1)) * 200);
      raw[i + 2] = 160;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'responsive-images-test-'));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('generates WebP and JPEG variants with verified Sharp dimensions and accessible <picture> markup', async () => {
  await withTempDir(async (dir) => {
    const input = await createGradientPng(480, 320);
    const result = await generateResponsiveImages({
      input,
      outDir: dir,
      baseName: 'hero',
      widths: [240, 480],
      urlPrefix: '/assets/img',
      alt: 'Coastal gradient banner',
      sizes: '(max-width: 480px) 100vw, 480px',
      caption: 'Synthetic gradient generated for testing',
      minSsim: 0.95,
    });

    assert.deepEqual(result.webp.map((e) => e.width), [240, 480]);
    assert.deepEqual(result.jpeg.map((e) => e.width), [240, 480]);

    for (const [entries, expectedFormat] of [
      [result.webp, 'webp'],
      [result.jpeg, 'jpeg'],
    ]) {
      for (const entry of entries) {
        const bytes = await fs.readFile(entry.filePath);
        const meta = await sharp(bytes).metadata();
        assert.equal(meta.format, expectedFormat);
        assert.equal(meta.width, entry.width);
        assert.equal(meta.height, entry.height);
        const decoded = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
        assert.equal(decoded.info.width, entry.width);
        assert.equal(decoded.info.height, entry.height);
      }
    }

    assert.match(result.pictureHtml, /^<picture>\n/);
    assert.match(
      result.pictureHtml,
      /<source type="image\/webp" srcset="\/assets\/img\/hero-240w\.webp 240w, \/assets\/img\/hero-480w\.webp 480w" sizes="\(max-width: 480px\) 100vw, 480px">/,
    );
    assert.match(
      result.pictureHtml,
      /<img src="\/assets\/img\/hero-480w\.jpg" srcset="\/assets\/img\/hero-240w\.jpg 240w, \/assets\/img\/hero-480w\.jpg 480w" sizes="\(max-width: 480px\) 100vw, 480px" alt="Coastal gradient banner" width="480" height="320" loading="lazy" decoding="async">/,
    );
    assert.match(result.pictureHtml, /<\/picture>$/);

    const savedDoc = await fs.readFile(result.htmlPath, 'utf8');
    assert.match(savedDoc, /^<!doctype html>\n<html lang="en">/);
    assert.match(savedDoc, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
    assert.match(savedDoc, /<main>/);
    assert.match(savedDoc, /<figure>/);
    assert.match(savedDoc, /<figcaption>Synthetic gradient generated for testing<\/figcaption>/);
  });
});

test('deduplicates widths exceeding source dimensions and explicit duplicates without duplicate srcset descriptors', async () => {
  await withTempDir(async (dir) => {
    const input = await createGradientPng(300, 200);
    const result = await generateResponsiveImages({
      input,
      outDir: dir,
      baseName: 'card',
      widths: [150, 300, 300, 600, 1200],
      minSsim: 0.95,
      alt: 'Card artwork',
    });

    assert.deepEqual(result.webp.map((e) => e.width), [150, 300]);
    assert.deepEqual(result.jpeg.map((e) => e.width), [150, 300]);
    assert.equal(result.files.length, 5); // 2 webp + 2 jpeg + 1 html

    const srcsetMatches = [...result.pictureHtml.matchAll(/srcset="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(srcsetMatches.length, 2);
    for (const srcset of srcsetMatches) {
      const descriptors = srcset.split(', ').map((part) => part.split(' ').at(-1));
      assert.deepEqual(descriptors, ['150w', '300w']);
    }

    for (const entry of [...result.webp, ...result.jpeg]) {
      const bytes = await fs.readFile(entry.filePath);
      const meta = await sharp(bytes).metadata();
      assert.equal(meta.width, entry.width);
      assert.equal(meta.height, entry.height);
    }

    // Direct unit check on dedupeByEffectiveWidth preferring smaller byte size.
    const deduped = dedupeByEffectiveWidth([
      { width: 300, optimizedSize: 900, id: 'large' },
      { width: 150, optimizedSize: 400, id: 'small' },
      { width: 300, optimizedSize: 750, id: 'smaller' },
    ]);
    assert.deepEqual(
      deduped.map((d) => [d.width, d.id]),
      [
        [150, 'small'],
        [300, 'smaller'],
      ],
    );
  });
});

test('escapes special HTML characters across attributes, URLs, title, and caption', async () => {
  await withTempDir(async (dir) => {
    const input = await createGradientPng(160, 100);
    const nastyAlt = 'A "quoted" <script>alert(1)</script> & \'single\' alt';
    const nastySizes = '" onclick="evil()"';
    const nastyClass = 'hero" onmouseover="x';
    const nastyPrefix = '/cdn?a=1&b="2"';
    const nastyCaption = '<img src=x onerror=alert(1)> & caption';

    const result = await generateResponsiveImages({
      input,
      outDir: dir,
      baseName: 'safe',
      widths: [160],
      urlPrefix: nastyPrefix,
      alt: nastyAlt,
      sizes: nastySizes,
      className: nastyClass,
      caption: nastyCaption,
      minSsim: 0.9,
    });

    assert.equal(escapeHtml('&<>"\''), '&amp;&lt;&gt;&quot;&#39;');
    assert.equal(result.pictureHtml.includes('<script>'), false);
    assert.equal(result.pictureHtml.includes(escapeHtml(nastyAlt)), true);
    assert.equal(result.pictureHtml.includes(escapeHtml(nastySizes)), true);
    assert.equal(result.pictureHtml.includes(escapeHtml(nastyClass)), true);
    assert.equal(result.pictureHtml.includes('/cdn?a=1&amp;b=&quot;2&quot;/safe-160w.webp 160w'), true);

    const savedDoc = await fs.readFile(result.htmlPath, 'utf8');
    assert.equal(savedDoc.includes('<script>'), false);
    assert.equal(savedDoc.includes('<img src=x'), false);
    assert.equal(savedDoc.includes(`<figcaption>${escapeHtml(nastyCaption)}</figcaption>`), true);
  });
});

test('refuses to overwrite existing image or HTML files and rejects path traversal names', async () => {
  await withTempDir(async (dir) => {
    const input = await createGradientPng(160, 100);

    // Pre-existing image file blocks the entire write batch.
    const existingWebp = path.join(dir, 'dup-160w.webp');
    await fs.writeFile(existingWebp, 'original-webp-bytes');

    await assert.rejects(
      generateResponsiveImages({
        input,
        outDir: dir,
        baseName: 'dup',
        widths: [160],
        alt: 'Duplicate test',
        minSsim: 0.9,
      }),
      (error) => error && error.code === 'EEXIST',
    );
    assert.equal(await fs.readFile(existingWebp, 'utf8'), 'original-webp-bytes');
    await assert.rejects(fs.access(path.join(dir, 'dup-160w.jpg')), { code: 'ENOENT' });
    await assert.rejects(fs.access(path.join(dir, 'dup.html')), { code: 'ENOENT' });

    // Pre-existing HTML file also blocks writing sibling images.
    const existingHtml = path.join(dir, 'page.html');
    await fs.writeFile(existingHtml, 'keep-existing-html');

    await assert.rejects(
      generateResponsiveImages({
        input,
        outDir: dir,
        baseName: 'page',
        widths: [160],
        alt: 'HTML collision test',
        minSsim: 0.9,
      }),
      (error) => error && error.code === 'EEXIST',
    );
    assert.equal(await fs.readFile(existingHtml, 'utf8'), 'keep-existing-html');
    await assert.rejects(fs.access(path.join(dir, 'page-160w.webp')), { code: 'ENOENT' });

    // Path traversal filenames are rejected.
    await assert.rejects(
      generateResponsiveImages({
        input,
        outDir: dir,
        baseName: '../escape',
        widths: [160],
        alt: 'Traversal test',
      }),
      /Invalid baseName/,
    );
    await assert.rejects(
      generateResponsiveImages({
        input,
        outDir: dir,
        baseName: 'ok',
        htmlFile: '../escape.html',
        widths: [160],
        alt: 'Traversal test',
      }),
      /Invalid htmlFile/,
    );
  });
});

test('enforces explicit alt accessibility contract and allows empty alt for decorative images', () => {
  const sampleWebp = [{ url: '/a-100w.webp', width: 100, height: 50 }];
  const sampleJpeg = [{ url: '/a-100w.jpg', width: 100, height: 50 }];

  assert.throws(
    () => buildPictureMarkup({ webpEntries: sampleWebp, jpegEntries: sampleJpeg }),
    /alt must be a string/,
  );

  const decorative = buildPictureMarkup({
    webpEntries: sampleWebp,
    jpegEntries: sampleJpeg,
    alt: '',
  });
  assert.match(decorative, / alt="" /);
  assert.match(decorative, / width="100" height="50" /);
});

test('CLI generates accessible markup and image files from synthetic input', async () => {
  await withTempDir(async (dir) => {
    const inputPath = path.join(dir, 'input.png');
    const outDir = path.join(dir, 'out');
    await fs.writeFile(inputPath, await createGradientPng(320, 160));

    const { stdout } = await execFileAsync(process.execPath, [
      SCRIPT_PATH,
      inputPath,
      '--out-dir',
      outDir,
      '--base-name',
      'banner',
      '--widths',
      '160,320,640',
      '--alt',
      'Sample banner',
      '--url-prefix',
      '/media',
    ]);

    assert.match(stdout, /<picture>/);
    assert.match(stdout, /\/media\/banner-160w\.webp 160w, \/media\/banner-320w\.webp 320w/);
    assert.equal(stdout.includes('640w'), false);

    const files = (await fs.readdir(outDir)).sort();
    assert.deepEqual(files, [
      'banner-160w.jpg',
      'banner-160w.webp',
      'banner-320w.jpg',
      'banner-320w.webp',
      'banner.html',
    ]);
  });
});
