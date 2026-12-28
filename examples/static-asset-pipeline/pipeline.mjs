import { createHash, randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { optimize } from 'image-optimizer-ssim';

const require = createRequire(import.meta.url);
const optimizerVersion = require('image-optimizer-ssim/package.json').version;
const manifestName = '.image-optimizer-manifest.json';
const defaultConcurrency = 2;
const maxConcurrency = 8;
const supportedExtensions = new Set([
  '.avif', '.gif', '.heic', '.heif', '.jpeg', '.jpg', '.png', '.tif', '.tiff', '.webp',
]);

function isPlainObject(value) {
  if (!value || Object.prototype.toString.call(value) !== '[object Object]') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalize(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((item) => canonicalize(item) ?? null);
  if (isPlainObject(value)) {
    const result = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      const item = canonicalize(value[key]);
      if (item !== undefined) result[key] = item;
    }
    return result;
  }
  throw new TypeError('Optimizer options must contain only JSON-compatible values');
}

function safeFileName(name) {
  return typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..' &&
    name === path.basename(name) && !name.includes('/') && !name.includes('\\');
}

function outputNameFor(sourceName) {
  const stem = path.parse(sourceName).name;
  if (!safeFileName(stem)) throw new Error(`Invalid source filename: ${sourceName}`);
  return `${stem}.webp`;
}

function compareNames(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isWithin(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function assertSeparateDirectories(sourcePath, outputPath) {
  if (isWithin(sourcePath, outputPath) || isWithin(outputPath, sourcePath)) {
    throw new Error('Source and output directories must be separate and cannot contain one another');
  }
}

async function realPathOrFuture(candidate) {
  let current = path.resolve(candidate);
  const missingSegments = [];
  while (true) {
    try {
      const existingPath = await realpath(current);
      return path.resolve(existingPath, ...missingSegments.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

function fingerprint(content, options) {
  const stableOptions = JSON.stringify(canonicalize(options));
  return createHash('sha256')
    .update(optimizerVersion)
    .update('\0')
    .update(stableOptions)
    .update('\0')
    .update(content)
    .digest('hex');
}

function outputHash(content) {
  return createHash('sha256').update(content).digest('hex');
}

function isHash(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function validateManifest(manifest) {
  if (!isPlainObject(manifest) || manifest.schemaVersion !== 1 || !Array.isArray(manifest.entries)) {
    throw new Error(`Invalid ${manifestName}; refusing to reuse or delete generated files`);
  }

  const sources = new Set();
  const outputs = new Set();
  for (const entry of manifest.entries) {
    if (!isPlainObject(entry) || !safeFileName(entry.source) ||
        !supportedExtensions.has(path.extname(entry.source).toLowerCase()) ||
        entry.output !== outputNameFor(entry.source) ||
        !isHash(entry.fingerprint) || !isHash(entry.outputHash) ||
        !Number.isSafeInteger(entry.width) || entry.width < 1 ||
        !Number.isSafeInteger(entry.height) || entry.height < 1 ||
        !Number.isSafeInteger(entry.optimizedSize) || entry.optimizedSize < 1 ||
        !Number.isFinite(entry.actualSsim) || entry.actualSsim < 0 || entry.actualSsim > 1 ||
        !isPlainObject(entry.options)) {
      throw new Error(`Invalid entry in ${manifestName}; refusing to reuse or delete generated files`);
    }
    const sourceKey = entry.source.toLowerCase();
    const outputKey = entry.output.toLowerCase();
    if (sources.has(sourceKey) || outputs.has(outputKey)) {
      throw new Error(`Duplicate entry in ${manifestName}; refusing to reuse or delete generated files`);
    }
    sources.add(sourceKey);
    outputs.add(outputKey);
  }
  return manifest.entries;
}

async function readManifest(outputDir) {
  const manifestPath = path.join(outputDir, manifestName);
  let info;
  try {
    info = await lstat(manifestPath);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`Refusing to read non-regular manifest path: ${manifestPath}`);
  }
  return validateManifest(JSON.parse(await readFile(manifestPath, 'utf8')));
}

async function regularFileExists(filePath) {
  let info;
  try {
    info = await lstat(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`Refusing to replace non-regular output: ${filePath}`);
  }
  return true;
}

async function assertTrackedFileIntact(filePath, entry) {
  if (!(await regularFileExists(filePath))) return false;
  const digest = outputHash(await readFile(filePath));
  if (digest !== entry.outputHash) {
    throw new Error(`Tracked output was modified outside this pipeline: ${filePath}`);
  }
  return true;
}

async function writeAtomically(filePath, content, directory) {
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporaryPath, content, { flag: 'wx' });
    await rename(temporaryPath, filePath);
  } catch (error) {
    try {
      await rm(temporaryPath, { force: true });
    } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') {
        throw new AggregateError([error, cleanupError], `Could not clean temporary output ${temporaryPath}`);
      }
    }
    throw error;
  }
}

function normalizeOptions(options, name) {
  if (!isPlainObject(options)) throw new TypeError(`${name} must be an options object`);
  if (options.format !== undefined && options.format !== 'webp') {
    throw new Error('This pipeline writes WebP assets only');
  }
  return canonicalize({ ...options, format: 'webp' });
}

function optimizerOptionsFor(common, perSource) {
  return canonicalize({ ...common, ...perSource, format: 'webp' });
}

/**
 * Incrementally optimize direct image files into a separate output directory.
 * `optionsBySource` can override options for individual input filenames.
 */
export async function buildAssets({
  sourceDir,
  outputDir,
  options = {},
  optionsBySource = {},
  concurrency = defaultConcurrency,
} = {}) {
  if (typeof sourceDir !== 'string' || !sourceDir || typeof outputDir !== 'string' || !outputDir) {
    throw new TypeError('sourceDir and outputDir are required directory paths');
  }
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > maxConcurrency) {
    throw new RangeError(`concurrency must be an integer in 1..${maxConcurrency}`);
  }
  if (!isPlainObject(optionsBySource)) throw new TypeError('optionsBySource must be an object');

  const commonOptions = normalizeOptions(options, 'options');
  const perSourceOptions = new Map();
  for (const [sourceName, sourceOptions] of Object.entries(optionsBySource)) {
    if (!safeFileName(sourceName)) throw new Error(`Invalid optionsBySource filename: ${sourceName}`);
    perSourceOptions.set(sourceName, normalizeOptions(sourceOptions, `optionsBySource.${sourceName}`));
  }

  const sourcePath = await realpath(path.resolve(sourceDir));
  if (!(await stat(sourcePath)).isDirectory()) throw new Error('sourceDir must be a directory');
  const resolvedOutput = await realPathOrFuture(outputDir);
  assertSeparateDirectories(sourcePath, resolvedOutput);

  const sourceEntries = await readdir(sourcePath, { withFileTypes: true });
  const sourceNames = sourceEntries
    .filter((entry) => entry.isFile() && supportedExtensions.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => entry.name)
    .sort(compareNames);
  const sourceNameSet = new Set(sourceNames);
  for (const sourceName of perSourceOptions.keys()) {
    if (!sourceNameSet.has(sourceName)) {
      throw new Error(`optionsBySource references a missing image: ${sourceName}`);
    }
  }

  const plans = [];
  const targets = new Map();
  for (const source of sourceNames) {
    const output = outputNameFor(source);
    const targetKey = output.toLowerCase();
    const existingSource = targets.get(targetKey);
    if (existingSource) {
      throw new Error(`Output filename collision: ${existingSource} and ${source} both map to ${output}`);
    }
    targets.set(targetKey, source);
    plans.push({
      source,
      output,
      options: optimizerOptionsFor(commonOptions, perSourceOptions.get(source) ?? {}),
    });
  }

  await mkdir(resolvedOutput, { recursive: true });
  const outputPath = await realpath(resolvedOutput);
  assertSeparateDirectories(sourcePath, outputPath);
  const previousEntries = await readManifest(outputPath);
  const previousBySource = new Map(previousEntries.map((entry) => [entry.source, entry]));
  const previousByOutput = new Map(previousEntries.map((entry) => [entry.output.toLowerCase(), entry]));

  for (const plan of plans) {
    const targetPath = path.join(outputPath, plan.output);
    const exists = await regularFileExists(targetPath);
    const tracked = previousByOutput.get(plan.output.toLowerCase());
    if (exists && !tracked) {
      throw new Error(`Refusing to overwrite untracked output: ${targetPath}`);
    }
    if (exists) await assertTrackedFileIntact(targetPath, tracked);
  }

  const results = new Array(plans.length);
  const rebuilt = [];
  const skipped = [];
  let nextIndex = 0;
  let firstFailure;

  async function worker() {
    while (!firstFailure) {
      const index = nextIndex++;
      if (index >= plans.length) return;
      const plan = plans[index];
      try {
        const sourcePathname = path.join(sourcePath, plan.source);
        const before = await lstat(sourcePathname);
        if (before.isSymbolicLink() || !before.isFile()) {
          throw new Error(`Source changed to a non-regular file: ${sourcePathname}`);
        }
        const content = await readFile(sourcePathname);
        const after = await lstat(sourcePathname);
        if (after.isSymbolicLink() || !after.isFile() ||
            before.dev !== after.dev || before.ino !== after.ino ||
            before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
          throw new Error(`Source changed while being read: ${sourcePathname}`);
        }

        const digest = fingerprint(content, plan.options);
        const previous = previousBySource.get(plan.source);
        const targetPath = path.join(outputPath, plan.output);
        const exists = await regularFileExists(targetPath);
        if (previous?.output === plan.output && previous.fingerprint === digest && exists) {
          results[index] = previous;
          skipped.push(plan.source);
          continue;
        }

        const result = await optimize(content, plan.options);
        const outputDigest = outputHash(result.buffer);
        await writeAtomically(targetPath, result.buffer, outputPath);
        results[index] = {
          source: plan.source,
          output: plan.output,
          fingerprint: digest,
          outputHash: outputDigest,
          width: result.width,
          height: result.height,
          optimizedSize: result.optimizedSize,
          actualSsim: result.actualSsim,
          options: plan.options,
        };
        rebuilt.push(plan.source);
      } catch (error) {
        firstFailure = error;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, plans.length) }, () => worker()));
  if (firstFailure) throw firstFailure;

  const currentOutputs = new Set(plans.map((plan) => plan.output.toLowerCase()));
  const deleted = [];
  for (const entry of previousEntries) {
    if (currentOutputs.has(entry.output.toLowerCase())) continue;
    const stalePath = path.join(outputPath, entry.output);
    if (await assertTrackedFileIntact(stalePath, entry)) {
      await unlink(stalePath);
      deleted.push(entry.output);
    }
  }

  const manifest = {
    schemaVersion: 1,
    optimizerVersion,
    entries: results,
  };
  await writeAtomically(
    path.join(outputPath, manifestName),
    `${JSON.stringify(manifest, null, 2)}\n`,
    outputPath,
  );

  return {
    manifestPath: path.join(outputPath, manifestName),
    rebuilt: rebuilt.sort(compareNames),
    skipped: skipped.sort(compareNames),
    deleted: deleted.sort(compareNames),
    entries: results,
  };
}

async function main() {
  const [sourceDir, outputDir, ...extra] = process.argv.slice(2);
  if (!sourceDir || !outputDir || extra.length) {
    throw new Error('Usage: node pipeline.mjs <source-image-directory> <output-directory>');
  }
  console.log(JSON.stringify(await buildAssets({ sourceDir, outputDir }), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
