#!/usr/bin/env node
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { LIMITS } from '../../src/contract.js';
import { loadCorpus, sha256 } from './lib/corpus.mjs';
import { median, psnrRgb, ssimFullResolution } from './lib/metrics.mjs';
import { renderReport } from './lib/report.mjs';

const here = import.meta.dirname;
const repoRoot = path.resolve(here, '../../..');
const cacheDir = path.join(here, '.cache');

// One search configuration that both public APIs can express exactly.
const QUALITIES = [50, 60, 70, 80, 90];
const TARGETS = [0.95, 0.98];
const WIDTHS = [null, 320];
const PORTABLE_OPTIONS = { mode: 'strict', qualities: QUALITIES };
const SHARP_OPTIONS = {
  format: 'webp',
  onThresholdFailure: 'throw',
  minQuality: 50,
  maxQuality: 90,
  step: 10,
  maxSsimDimension: LIMITS.measureMaxEdge,
  maxInputBytes: LIMITS.maxSourceBytes,
  maxInputPixels: LIMITS.maxPixels,
};

const CHROME_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

async function firstExisting(paths) {
  for (const candidate of paths) {
    if (await fs.access(candidate).then(() => true, () => false)) return candidate;
  }
  return null;
}

async function loadDependencies() {
  try {
    const fromRoot = createRequire(path.join(repoRoot, 'package.json'));
    const [{ chromium }, vite] = await Promise.all([import('playwright-core'), import('vite')]);
    return { sharp: fromRoot('sharp'), optimize: fromRoot('./dist/index.js').optimize, chromium, vite };
  } catch (cause) {
    throw new Error('Missing dependencies. Run "npm ci && npm run build" in the repository root and "npm ci" in portable/.', { cause });
  }
}

async function startPage({ chromium, vite }, chromePath) {
  const root = path.join(here, 'page');
  const outDir = path.join(cacheDir, 'dist');
  await vite.build({ root, configFile: false, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  const server = await vite.preview({
    root,
    configFile: false,
    logLevel: 'warn',
    build: { outDir },
    preview: { host: '127.0.0.1', port: 4318, strictPort: false },
  });
  const close = [() => server.close()];
  const stop = async () => {
    for (const fn of close.reverse()) await fn();
  };
  try {
    const { origin } = new URL(server.resolvedUrls.local[0]);
    const browser = await chromium.launch({ executablePath: chromePath, headless: true, chromiumSandbox: true });
    close.push(() => browser.close());
    const context = await browser.newContext();
    const problems = [];
    await context.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(`${origin}/`) || url.startsWith('blob:') || url.startsWith('data:')) return route.continue();
      problems.push(`blocked request to ${url}`);
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
    await page.goto(`${origin}/`);
    await page.waitForFunction(() => globalThis.comparison !== undefined);
    return { page, problems, browserVersion: browser.version(), stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

// The first run of a series warms caches and JIT and is discarded.
function summarizeTimes([, ...times]) {
  return { medianMs: median(times), minMs: Math.min(...times), maxMs: Math.max(...times), runs: times.length };
}

async function decodeRgba(sharp, bytes) {
  const { data, info } = await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

// Mirrors decode() in src/index.ts, which does not expose the pixels it compresses.
async function sharpReference(sharp, bytes, width) {
  const image = sharp(bytes, { limitInputPixels: LIMITS.maxPixels }).rotate();
  if (width !== null) image.resize({ width, withoutEnlargement: true });
  const { data, info } = await image.toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function compare(a, b) {
  return a.width === b.width && a.height === b.height ? { ssim: ssimFullResolution(a, b), psnrDb: psnrRgb(a, b) } : null;
}

async function runSharp(optimize, bytes, options, iterations) {
  const runs = [];
  for (let i = 0; i < iterations; i += 1) {
    const startedAt = performance.now();
    const outcome = await optimize(bytes, options).then(
      (r) => ({ output: r.buffer, quality: r.quality, reportedSsim: r.actualSsim, width: r.width, height: r.height }),
      (error) => ({ error: { code: error.code ?? 'UNEXPECTED', message: error.message } }),
    );
    runs.push({ ...outcome, ms: performance.now() - startedAt });
  }
  return runs;
}

async function runPortable(page, base64, options, iterations, check, label) {
  const { runs, workersCreated, workersTerminated } = await page.evaluate(
    ([b, o, n]) => globalThis.comparison.optimize(b, o, n), [base64, options, iterations]);
  check(workersCreated === iterations && workersTerminated === iterations, `${label}: one terminated worker per call`);
  return runs.map(({ output, actualSsim, ...rest }) => {
    if (rest.error) return rest;
    check(rest.selectionMode === 'strict' && rest.thresholdMet, `${label}: strict result meets its target`);
    return { ...rest, output: Buffer.from(output, 'base64'), reportedSsim: actualSsim };
  });
}

// Checks a series and scores its output. Equal outputs, common across targets, are scored once.
async function assess(name, runs, missCode, { sharp, references, scores, check, label }) {
  const { error, output, quality, reportedSsim, width, height } = runs[0];
  if (error) {
    check(error.code === missCode, `${label}: ${name} failed with ${error.code}: ${error.message}`);
    check(runs.every((run) => run.error?.code === error.code), `${label}: ${name} outcome is identical across runs`);
    return { ok: false, ...error };
  }
  const hash = sha256(output);
  check(runs.every((run) => run.output && sha256(run.output) === hash), `${label}: ${name} output is identical across runs`);
  if (!scores.has(hash)) {
    const decoded = await decodeRgba(sharp, output);
    check(decoded.width === width && decoded.height === height, `${label}: ${name} output decodes to its reported dimensions`);
    scores.set(hash, {
      againstPortableReference: compare(references.portable, decoded),
      againstSharpReference: compare(references.sharp, decoded),
    });
  }
  return { ok: true, quality, reportedSsim, width, height, bytes: output.length, sha256: hash, ...scores.get(hash) };
}

async function main() {
  const { values } = parseArgs({
    options: {
      corpus: { type: 'string', default: path.join(here, 'corpus.json') },
      iterations: { type: 'string', default: '3' },
      out: { type: 'string' },
    },
  });
  const measured = Number(values.iterations);
  if (!Number.isInteger(measured) || measured < 1 || measured > 50) throw new Error('--iterations must be an integer in 1..50');
  const iterations = measured + 1; // Plus the discarded warm-up.

  const chromePath = process.env.CHROME_PATH || (await firstExisting(CHROME_CANDIDATES));
  if (!chromePath) throw new Error('No Chrome or Chromium found; set CHROME_PATH');

  const [dependencies, corpus] = await Promise.all([
    loadDependencies(),
    loadCorpus(path.resolve(values.corpus), path.join(cacheDir, 'corpus')),
  ]);
  const { sharp, optimize } = dependencies;
  sharp.cache(false); // Repeated runs must not reuse libvips results.

  const failures = [];
  let checks = 0;
  const check = (condition, message) => {
    checks += 1;
    if (!condition) failures.push(message);
  };

  const { page, problems, browserVersion, stop } = await startPage(dependencies, chromePath);
  const rejected = [];
  const comparisons = [];
  const timings = [];
  try {
    for (const { id, bytes, expect, content } of corpus) {
      const base64 = bytes.toString('base64');

      console.error(`[${(performance.now() / 1000).toFixed(0)}s] ${id}`);
      const probe = (options, count) => page.evaluate(
        ([b, o, n]) => globalThis.comparison.optimizeWarm(b, o, n), [base64, options, count]);

      if (expect !== 'supported') {
        const { runs: [{ error }], workersCreated } = await page.evaluate(
          ([b, o]) => globalThis.comparison.optimize(b, o, 1), [base64, PORTABLE_OPTIONS]);
        const [inWorker] = await probe(PORTABLE_OPTIONS, 1);
        check(error?.code === expect, `${id}: expected ${expect}, got ${error?.code ?? 'success'}`);
        check(inWorker.code === expect, `${id}: engine in worker expected ${expect}, got ${inWorker.code ?? 'success'}`);
        check(workersCreated === 0, `${id}: rejected before a worker starts`);
        const sharpDecodes = await decodeRgba(sharp, bytes).then(() => true, () => false);
        rejected.push({ id, content, inputBytes: bytes.length, code: error?.code ?? null, message: error?.message ?? null, sharpDecodes });
        continue;
      }

      const source = await sharp(bytes).metadata();
      for (const maxWidth of WIDTHS) {
        if (maxWidth !== null && source.width <= maxWidth) continue; // Same pixels as the native case.
        const raw = await page.evaluate(([b, w]) => globalThis.comparison.reference(b, w), [base64, maxWidth]);
        const references = {
          portable: { width: raw.width, height: raw.height, data: Buffer.from(raw.rgba, 'base64') },
          sharp: await sharpReference(sharp, bytes, maxWidth),
        };
        const referenceAgreement = compare(references.portable, references.sharp);
        const scores = new Map();
        for (const [index, target] of TARGETS.entries()) {
          const label = `${id} width=${maxWidth ?? 'native'} target=${target}`;
          const portableOptions = { ...PORTABLE_OPTIONS, targetSsim: target, ...(maxWidth === null ? {} : { maxWidth }) };
          const sharpOptions = { ...SHARP_OPTIONS, minSsim: target, ...(maxWidth === null ? {} : { width: maxWidth }) };
          // Both engines encode the full grid whatever the target is, so one timed series per image and width is enough.
          const count = index === 0 ? iterations : 1;
          const portableTask = () => runPortable(page, base64, portableOptions, count, check, label);
          const sharpTask = () => runSharp(optimize, bytes, sharpOptions, count);
          // Timed series run one after the other. Untimed runs may overlap.
          const [portableRuns, sharpRuns] = index === 0
            ? [await portableTask(), await sharpTask()]
            : await Promise.all([portableTask(), sharpTask()]);
          if (index === 0) {
            const reused = await probe(portableOptions, count);
            const expected = portableRuns[0].error?.code ?? null;
            check(reused.every((run) => run.code === expected), `${label}: reused worker has the same outcome`);
            const [newWorker, reusedWorker, sharpTimes] = [portableRuns, reused, sharpRuns].map((runs) => summarizeTimes(runs.map((run) => run.ms)));
            timings.push({ id, maxWidth, newWorker, reusedWorker, sharp: sharpTimes });
          }
          const context = { sharp, references, scores, check, label };
          comparisons.push({
            id,
            maxWidth,
            target,
            inputBytes: bytes.length,
            sourceWidth: source.width,
            sourceHeight: source.height,
            referenceAgreement,
            portable: await assess('portable', portableRuns, 'THRESHOLD_MISS', context),
            sharp: await assess('Sharp', sharpRuns, 'THRESHOLD_NOT_MET', context),
          });
        }
      }
    }
    for (const problem of problems) failures.push(problem);
  } finally {
    await stop();
  }

  const report = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${os.platform()} ${os.arch()}`,
      cpu: os.cpus()[0]?.model ?? 'unknown',
      logicalCpus: os.cpus().length,
      browser: browserVersion,
      sharp: sharp.versions.sharp,
      libvips: sharp.versions.vips,
      libwebp: sharp.versions.webp,
      sharpConcurrency: sharp.concurrency(),
    },
    settings: { portable: PORTABLE_OPTIONS, sharp: SHARP_OPTIONS, targets: TARGETS, widths: WIDTHS, measuredRuns: measured, portableLimits: LIMITS },
    checks: { total: checks, failures },
    comparisons,
    timings,
    rejected,
  };
  const markdown = renderReport(report);
  console.log(markdown);
  if (values.out) {
    await fs.mkdir(values.out, { recursive: true });
    await fs.writeFile(path.join(values.out, 'results.json'), `${JSON.stringify(report, null, 2)}\n`);
    await fs.writeFile(path.join(values.out, 'results.md'), markdown);
  }
  if (failures.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
