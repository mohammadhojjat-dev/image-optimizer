import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import sharp from 'sharp';
import { ssim } from 'ssim.js';
import { optimize } from '../src';
import { grain, photo } from './fixtures';

const MAX_SSIM_DIMENSION = 512;
const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_INPUT_PIXELS = 4_194_304;
const TARGETS = [0.95, 0.98, 0.995] as const;

async function prepareSsim(pixels: Buffer, width: number, height: number, maxSsimDimension = MAX_SSIM_DIMENSION) {
  const raw = { width, height, channels: 4 as const };
  const prepared = Math.max(width, height) > maxSsimDimension
    ? await sharp(pixels, { raw }).resize({
        width: maxSsimDimension, height: maxSsimDimension, fit: 'inside', kernel: 'lanczos3',
        withoutEnlargement: true,
      }).raw().toBuffer({ resolveWithObject: true })
    : { data: pixels, info: raw };
  const { buffer, byteOffset, length } = prepared.data;
  return {
    width: prepared.info.width,
    height: prepared.info.height,
    data: new Uint8ClampedArray(buffer, byteOffset, length),
  };
}

async function reference(input: Buffer, maxSsimDimension = MAX_SSIM_DIMENSION) {
  const { data, info: { width, height } } = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width, height, meas: await prepareSsim(data, width, height, maxSsimDimension) };
}

async function score(ref: Awaited<ReturnType<typeof reference>>, buffer: Buffer, maxSsimDimension = MAX_SSIM_DIMENSION) {
  const decoded = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([decoded.info.width, decoded.info.height], [ref.width, ref.height]);
  const cand = await prepareSsim(decoded.data, decoded.info.width, decoded.info.height, maxSsimDimension);
  assert.deepEqual([cand.width, cand.height], [ref.meas.width, ref.meas.height]);
  const mssim = ssim(ref.meas, cand, {
    downsample: false,
    windowSize: Math.min(11, ref.meas.width, ref.meas.height),
  }).mssim;
  assert.ok(Number.isFinite(mssim), 'Non-finite SSIM');
  return Math.min(1, mssim);
}

async function earlyStop(input: Buffer, minSsim = 0.98) {
  const ref = await reference(input);
  const raw = { width: ref.width, height: ref.height, channels: 4 as const };
  let buffer = Buffer.alloc(0) as Buffer;
  let encodes = 0;
  for (const quality of [90, 85, 80, 75, 70]) {
    const candidate = await sharp(ref.data, { raw }).webp({ quality, effort: 5 }).toBuffer();
    encodes++;
    if (await score(ref, candidate) < minSsim) {
      if (quality === 90) buffer = candidate;
      break;
    }
    buffer = candidate;
  }
  return { buffer, encodes };
}

const fixed80 = async (input: Buffer) => ({
  buffer: await sharp(input).rotate().webp({ quality: 80, effort: 5 }).toBuffer(), encodes: 1,
});

const legacyMethods = {
  fixed80,
  earlyStop: (input: Buffer) => earlyStop(input, 0.98),
  grid: async (input: Buffer) => ({ ...await optimize(input), encodes: 5 }),
};

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.ceil(p * sorted.length) - 1];
}

async function measureCase(
  input: Buffer,
  ref: Awaited<ReturnType<typeof reference>>,
  encode: (buf: Buffer) => Promise<{ buffer: Buffer; encodes: number; actualSsim?: number; measurementWidth?: number; measurementHeight?: number; thresholdMet?: boolean }>,
  samples: number,
) {
  const warm = await encode(input);
  const cpu: number[] = [];
  const wall: number[] = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    const usage = process.cpuUsage();
    const result = await encode(input);
    const { user, system } = process.cpuUsage(usage);
    wall.push(performance.now() - start);
    cpu.push((user + system) / 1000);
    assert.deepEqual(result.buffer, warm.buffer);
  }
  cpu.sort((a, b) => a - b);
  wall.sort((a, b) => a - b);
  const measured = await score(ref, warm.buffer);
  if ('actualSsim' in warm && warm.actualSsim !== undefined) {
    assert.ok(warm.measurementWidth !== undefined && warm.measurementHeight !== undefined);
    assert.deepEqual([warm.measurementWidth, warm.measurementHeight], [ref.meas.width, ref.meas.height]);
    assert.equal(warm.actualSsim, measured);
  }
  return { warm, measured, cpuMedian: median(cpu), wallMedian: median(wall), wallP95: percentile(wall, 0.95) };
}

async function runExpanded(samples: number) {
  const fixtures: Record<string, Buffer> = {
    gradient: await photo(480, 320),
    texture: await grain(8, false, 480, 320),
    alpha: await grain(8, true, 480, 320),
    thin: await photo(5, 100),
  };
  for (const [key, envName] of [['photo', 'BENCHMARK_PHOTO'], ['screenshot', 'BENCHMARK_SCREENSHOT']] as const) {
    const filePath = process.env[envName];
    if (filePath) {
      const stat = fs.statSync(filePath);
      assert.ok(stat.isFile(), `${envName} must be a regular file`);
      assert.ok(stat.size <= MAX_INPUT_BYTES, `${envName} exceeds ${MAX_INPUT_BYTES} bytes`);
      fixtures[key] = fs.readFileSync(filePath);
    }
  }

  const timing = (res: Awaited<ReturnType<typeof measureCase>>) => samples === 1
    ? ['CPU ms', res.cpuMedian.toFixed(1), 'wall ms', res.wallMedian.toFixed(1)]
    : ['median CPU ms', res.cpuMedian.toFixed(1), 'median/p95 wall ms', res.wallMedian.toFixed(1), res.wallP95.toFixed(1)];

  const misses: Record<string, number> = {};
  for (const [name, input] of Object.entries(fixtures)) {
    const ref = await reference(input);
    const sha256 = crypto.createHash('sha256').update(input).digest('hex');
    console.log('fixture', name, 'bytes', input.length, 'dims', `${ref.width}x${ref.height}`,
      'meas', `${ref.meas.width}x${ref.meas.height}`, 'sha256', sha256);

    const f80 = await measureCase(input, ref, fixed80, samples);
    for (const target of TARGETS) {
      const missed = f80.measured < target;
      misses[`fixed80@${target}`] = (misses[`fixed80@${target}`] ?? 0) + Number(missed);
    }
    console.log(name, 'fixed80', 'target -', 'bytes', input.length, '->', f80.warm.buffer.length,
      'meas', `${ref.meas.width}x${ref.meas.height}`, 'SSIM', f80.measured.toFixed(6),
      'miss', TARGETS.filter((t) => f80.measured < t).join(',') || 'none',
      'encodes', f80.warm.encodes, ...timing(f80));

    for (const target of TARGETS) {
      const targetMethods = {
        earlyStop: (buf: Buffer) => earlyStop(buf, target),
        grid: async (buf: Buffer) => ({ ...await optimize(buf, { minSsim: target }), encodes: 5 }),
        losslessFallback: async (buf: Buffer) => {
          const r = await optimize(buf, { minSsim: target, onThresholdFailure: 'lossless' });
          return { ...r, encodes: r.lossless ? 6 : 5 };
        },
      };
      for (const [method, encode] of Object.entries(targetMethods)) {
        const res = await measureCase(input, ref, encode, samples);
        const missed = res.measured < target;
        if ('thresholdMet' in res.warm && res.warm.thresholdMet !== undefined) {
          assert.equal(res.warm.thresholdMet, !missed);
        }
        const key = `${method}@${target}`;
        misses[key] = (misses[key] ?? 0) + Number(missed);
        console.log(name, method, 'target', target, 'bytes', input.length, '->', res.warm.buffer.length,
          'meas', `${ref.meas.width}x${ref.meas.height}`, 'SSIM', res.measured.toFixed(6),
          'miss', missed, 'encodes', res.warm.encodes, ...timing(res));
      }
    }
  }
  console.log('Misses', JSON.stringify(misses));
  console.log('Process peak RSS KiB', process.resourceUsage().maxRSS);
}

async function run() {
  console.log(process.version, process.platform, process.arch, os.cpus()[0].model,
    'sharp', sharp.versions.sharp, 'webp', sharp.versions.webp, 'threads', sharp.concurrency());
  const usageMsg = 'Usage: benchmark [flat|texture [cap]] [--smoke|--expanded]';
  const args = process.argv.slice(2);
  if (args[0] === 'flat' || args[0] === 'texture') {
    assert.ok(args.length <= 2, usageMsg);
    const [fixture, cap] = args;
    const input = fixture === 'texture' ? await grain(8, false, 2048, 2048)
      : await sharp({ create: { width: 2048, height: 2048, channels: 3, background: 'green' } }).png().toBuffer();
    const start = performance.now();
    const usage = process.cpuUsage();
    const { buffer: _buffer, ...result } = await optimize(input, {
      maxSsimDimension: cap === undefined ? undefined : Number(cap),
    });
    const { user, system } = process.cpuUsage(usage);
    console.log(JSON.stringify({ fixture, ...result, cpuMs: (user + system) / 1000,
      wallMs: performance.now() - start, peakRssKiB: process.resourceUsage().maxRSS }));
    return;
  }

  assert.ok(args.length <= 1, usageMsg);
  if (args.length === 1) {
    assert.ok(args[0] === '--smoke' || args[0] === '--expanded', usageMsg);
    await runExpanded(args[0] === '--expanded' ? 20 : 1);
    return;
  }

  const fixtures = { gradient: await photo(480, 320), texture: await grain(8, false, 480, 320),
    alpha: await grain(8, true, 480, 320) };
  for (const [name, input] of Object.entries(fixtures)) {
    const ref = await reference(input);
    for (const [method, encode] of Object.entries(legacyMethods)) {
      const res = await measureCase(input, ref, encode, 5);
      console.log(name, method, 'bytes', input.length, '->', res.warm.buffer.length, 'SSIM', res.measured.toFixed(6),
        'encodes', res.warm.encodes, 'median CPU ms', res.cpuMedian.toFixed(1), 'median/p95 wall ms',
        res.wallMedian.toFixed(1), res.wallP95.toFixed(1));
    }
  }
  console.log('Process peak RSS KiB', process.resourceUsage().maxRSS);
}

run();
