import assert from 'node:assert/strict';
import os from 'node:os';
import sharp from 'sharp';
import { ssim } from 'ssim.js';
import { optimize } from '../src';
import { grain, photo } from './fixtures';

async function reference(input: Buffer) {
  const { data, info: { width, height } } = await sharp(input).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width, height };
}

async function score(ref: Awaited<ReturnType<typeof reference>>, buffer: Buffer) {
  const decoded = await reference(buffer);
  const image = (data: Buffer) => ({ width: ref.width, height: ref.height,
    data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) });
  return Math.min(1, ssim(image(ref.data), image(decoded.data)).mssim);
}

// Reproduce the 0.1 search for these unscaled fixtures, including the first miss.
async function earlyStop(input: Buffer) {
  const ref = await reference(input);
  const raw = { width: ref.width, height: ref.height, channels: 4 as const };
  let buffer = Buffer.alloc(0) as Buffer;
  let encodes = 0;
  for (const quality of [90, 85, 80, 75, 70]) {
    const candidate = await sharp(ref.data, { raw }).webp({ quality, effort: 5 }).toBuffer();
    encodes++;
    if (await score(ref, candidate) < 0.98) {
      if (quality === 90) buffer = candidate;
      break;
    }
    buffer = candidate;
  }
  return { buffer, encodes };
}

const methods = {
  fixed80: async (input: Buffer) => ({
    buffer: await sharp(input).rotate().webp({ quality: 80, effort: 5 }).toBuffer(), encodes: 1,
  }),
  earlyStop,
  grid: async (input: Buffer) => ({ ...await optimize(input), encodes: 5 }),
};

async function run() {
  console.log(process.version, process.platform, process.arch, os.cpus()[0].model,
    'sharp', sharp.versions.sharp, 'webp', sharp.versions.webp, 'threads', sharp.concurrency());
  const [fixture, cap] = process.argv.slice(2);
  if (fixture !== undefined) {
    assert.ok(fixture === 'flat' || fixture === 'texture', 'Use flat or texture for a resource probe');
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
  const fixtures = { gradient: await photo(480, 320), texture: await grain(8, false, 480, 320),
    alpha: await grain(8, true, 480, 320) };
  for (const [name, input] of Object.entries(fixtures)) {
    const ref = await reference(input);
    for (const [method, encode] of Object.entries(methods)) {
      const warm = await encode(input);
      const cpu = [], wall = [];
      for (let i = 0; i < 5; i++) {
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
      if ('actualSsim' in warm) {
        // These fixtures fit the default cap and also skipped legacy downsampling.
        assert.ok('measurementWidth' in warm && 'measurementHeight' in warm);
        assert.deepEqual([warm.measurementWidth, warm.measurementHeight], [ref.width, ref.height]);
        assert.equal(warm.actualSsim, measured);
      }
      console.log(name, method, 'bytes', input.length, '->', warm.buffer.length, 'SSIM', measured.toFixed(6),
        'encodes', warm.encodes, 'median CPU ms', cpu[2].toFixed(1), 'median/p95 wall ms',
        wall[2].toFixed(1), wall[4].toFixed(1));
    }
  }
  console.log('Process peak RSS KiB', process.resourceUsage().maxRSS);
}

run();
