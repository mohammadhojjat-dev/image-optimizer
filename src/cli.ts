#!/usr/bin/env node
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import type { OptimizeOptions, OptimizerErrorCode } from './index';

const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;
const FAILURE_MODES = new Set(['best-effort', 'lossless', 'throw']);

const USAGE = [
  'Usage: image-optimizer-ssim <input> --output <path.webp> [options]',
  '',
  'Options:',
  '  --output <path>                  Required .webp destination (no overwrite)',
  '  --width <1..16383>               Optional max width after orientation',
  '  --min-ssim <0..1>                Optional SSIM target (default 0.98)',
  '  --on-threshold-failure <mode>    best-effort | lossless | throw',
  '  --json                           Emit JSON output (default)',
  '  --help                           Show this help message',
].join('\n');

class CliError extends Error {
  constructor(
    public readonly code: OptimizerErrorCode,
    message: string,
    public readonly exitCode: 1 | 2,
  ) {
    super(message);
  }
}

interface ParsedCli {
  help: boolean;
  json?: boolean;
  input: string;
  output: string;
  options: OptimizeOptions;
}

function parseCliArgs(argv: string[]): ParsedCli {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        output: { type: 'string' },
        width: { type: 'string' },
        'min-ssim': { type: 'string' },
        'on-threshold-failure': { type: 'string' },
        json: { type: 'boolean' },
        help: { type: 'boolean' },
      },
      allowPositionals: true,
      strict: true,
      tokens: true,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Invalid CLI arguments';
    throw new CliError('INVALID_OPTIONS', msg, 2);
  }

  const seen = new Set<string>();
  for (const token of parsed.tokens ?? []) {
    if (token.kind === 'option') {
      if (seen.has(token.name)) {
        throw new CliError('INVALID_OPTIONS', `Duplicate option: --${token.name}`, 2);
      }
      seen.add(token.name);
    }
  }

  if (parsed.values.help === true) {
    return { help: true, json: parsed.values.json === true, input: '', output: '', options: {} };
  }

  if (parsed.positionals.length !== 1 || parsed.positionals[0].length === 0) {
    throw new CliError('INVALID_OPTIONS', 'Exactly one input file path is required', 2);
  }
  const input = parsed.positionals[0];

  const rawOutput = parsed.values.output;
  if (typeof rawOutput !== 'string' || rawOutput.length === 0) {
    throw new CliError('INVALID_OPTIONS', '--output <path.webp> is required', 2);
  }
  if (path.extname(rawOutput).toLowerCase() !== '.webp' || path.basename(rawOutput).toLowerCase() === '.webp') {
    throw new CliError('INVALID_OPTIONS', '--output must name a .webp file', 2);
  }

  const options: OptimizeOptions = {};
  if (typeof parsed.values.width === 'string') {
    const raw = parsed.values.width;
    if (!/^\d+$/.test(raw)) {
      throw new CliError('INVALID_OPTIONS', '--width must be an integer between 1 and 16383', 2);
    }
    const width = Number(raw);
    if (!Number.isSafeInteger(width) || width < 1 || width > 16383) {
      throw new CliError('INVALID_OPTIONS', '--width must be an integer between 1 and 16383', 2);
    }
    options.width = width;
  }

  if (typeof parsed.values['min-ssim'] === 'string') {
    const raw = parsed.values['min-ssim'];
    const minSsim = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(minSsim) || minSsim < 0 || minSsim > 1) {
      throw new CliError('INVALID_OPTIONS', '--min-ssim must be a finite number between 0 and 1', 2);
    }
    options.minSsim = minSsim;
  }

  if (typeof parsed.values['on-threshold-failure'] === 'string') {
    const mode = parsed.values['on-threshold-failure'];
    if (!FAILURE_MODES.has(mode)) {
      throw new CliError('INVALID_OPTIONS', '--on-threshold-failure must be best-effort, lossless, or throw', 2);
    }
    options.onThresholdFailure = mode as OptimizeOptions['onThresholdFailure'];
  }

  return { help: false, input, output: rawOutput, options };
}

function errnoCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined;
}

async function readRegularInputBounded(inputPath: string): Promise<Buffer> {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);
  let fh: fsp.FileHandle;
  try {
    fh = await fsp.open(inputPath, flags);
  } catch (err: unknown) {
    throw new CliError('INVALID_INPUT', `Cannot open input file (${errnoCode(err) ?? 'error'})`, 1);
  }

  try {
    const stat = await fh.stat();
    if (!stat.isFile()) {
      throw new CliError('INVALID_INPUT', 'Input path must be a regular file', 1);
    }
    if (stat.size > MAX_INPUT_BYTES) {
      throw new CliError('LIMIT_EXCEEDED', 'Input file exceeds 16 MiB limit', 1);
    }

    const maxRead = MAX_INPUT_BYTES + 1;
    const chunks: Buffer[] = [];
    let total = 0;
    while (total < maxRead) {
      const toRead = Math.min(READ_CHUNK_BYTES, maxRead - total);
      const chunk = Buffer.allocUnsafe(toRead);
      const { bytesRead } = await fh.read(chunk, 0, toRead, null);
      if (bytesRead === 0) break;
      chunks.push(bytesRead === toRead ? chunk : chunk.subarray(0, bytesRead));
      total += bytesRead;
    }
    if (total > MAX_INPUT_BYTES) {
      throw new CliError('LIMIT_EXCEEDED', 'Input file exceeds 16 MiB limit', 1);
    }
    return total === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, total);
  } finally {
    await fh.close().catch(() => {});
  }
}

async function ensureDestinationAvailable(inputPath: string, outputPath: string): Promise<void> {
  if (path.resolve(inputPath) === path.resolve(outputPath)) {
    throw new CliError('INVALID_INPUT', 'Input and output paths must differ', 1);
  }
  try {
    await fsp.lstat(outputPath);
    throw new CliError('INVALID_INPUT', 'Output path already exists', 1);
  } catch (err: unknown) {
    if (err instanceof CliError) throw err;
    if (errnoCode(err) !== 'ENOENT') {
      throw new CliError('INVALID_INPUT', 'Output path is not accessible', 1);
    }
  }
}

async function writeOutputExclusive(outputPath: string, data: Buffer): Promise<void> {
  const tempDir = await fsp.mkdtemp(path.join(path.dirname(outputPath), '.image-optimizer-'));
  const tempFile = path.join(tempDir, 'out.webp');
  try {
    const outHandle = await fsp.open(tempFile, 'wx', 0o600);
    try {
      await outHandle.writeFile(data);
    } finally {
      await outHandle.close();
    }
    try {
      await fsp.link(tempFile, outputPath);
    } catch (err: unknown) {
      if (errnoCode(err) === 'EEXIST') {
        throw new CliError('INVALID_INPUT', 'Output path already exists', 1);
      }
      throw new CliError('PROCESSING_FAILED', 'Failed to publish output file via hard-link', 1);
    }
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

let OptimizerError: typeof import('./index').OptimizerError | undefined;

async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(
      parsed.json
        ? `${JSON.stringify({ schemaVersion: 1, ok: true, help: USAGE })}\n`
        : `${USAGE}\n`,
    );
    return;
  }

  let canonicalParent: string;
  try {
    canonicalParent = await fsp.realpath(path.dirname(parsed.output));
  } catch {
    throw new CliError('INVALID_INPUT', 'Output directory is not accessible', 1);
  }
  const outputPath = path.join(canonicalParent, path.basename(parsed.output));

  await ensureDestinationAvailable(parsed.input, outputPath);
  const inputBuffer = await readRegularInputBounded(parsed.input);
  let optimizer: typeof import('./index');
  try {
    optimizer = require('./index') as typeof import('./index');
  } catch (err: unknown) {
    if (errnoCode(err) === 'MODULE_NOT_FOUND' && err instanceof Error &&
        err.message.split('\n', 1)[0] === "Cannot find module 'sharp'") {
      throw new CliError('PROCESSING_FAILED', 'Missing Sharp peer dependency. Install sharp alongside image-optimizer-ssim.', 1);
    }
    throw err;
  }
  OptimizerError = optimizer.OptimizerError;
  const { optimize } = optimizer;
  const result = await optimize(inputBuffer, parsed.options);
  await writeOutputExclusive(outputPath, result.buffer);

  const { buffer: _buffer, ...metadata } = result;
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ok: true, output: parsed.output, ...metadata })}\n`);
}

main().catch((err: unknown) => {
  let code: OptimizerErrorCode = 'PROCESSING_FAILED';
  let message = 'Unexpected error';
  let exitCode: 1 | 2 = 1;

  if (err instanceof CliError) {
    code = err.code;
    message = err.message;
    exitCode = err.exitCode;
  } else if (OptimizerError && err instanceof OptimizerError) {
    code = err.code;
    message = err.message;
  }

  process.stderr.write(`${JSON.stringify({ schemaVersion: 1, ok: false, error: { code, message } })}\n`);
  process.exitCode = exitCode;
});
