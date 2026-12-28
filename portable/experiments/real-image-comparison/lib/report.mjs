import { median } from './metrics.mjs';

const num = (value, digits) => (value === Infinity ? 'inf' : value.toFixed(digits));
const pct = (value) => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`;

function table(headers, rows) {
  const line = (cells) => `| ${cells.join(' | ')} |`;
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)].join('\n');
}

const caseName = (c) => `${c.id} ${c.maxWidth ?? 'native'}`;
const pair = (portable, sharp, format) => [portable, sharp].map((r) => (r.ok ? format(r) : 'miss'));
const quality = (score) => (score ? `${num(score.ssim, 4)} / ${num(score.psnrDb, 1)}` : 'n/a');

/** Medians over cases where both engines met the target. Strict misses never enter a ratio. */
export function summarize(comparisons) {
  const both = comparisons.filter((c) => c.portable.ok && c.sharp.ok);
  const middle = (fn) => (both.length ? median(both.map(fn)) : null);
  return {
    cases: comparisons.length,
    bothMet: both.length,
    portableMissed: comparisons.filter((c) => !c.portable.ok).length,
    sharpMissed: comparisons.filter((c) => !c.sharp.ok).length,
    sameDimensions: both.filter((c) => c.portable.width === c.sharp.width && c.portable.height === c.sharp.height).length,
    sameQuality: both.filter((c) => c.portable.quality === c.sharp.quality).length,
    byteRatio: middle((c) => c.portable.bytes / c.sharp.bytes),
  };
}

export function renderReport({ generatedAt, environment: env, settings, checks, comparisons, timings, rejected }) {
  const groups = settings.targets.flatMap((target) => settings.widths.map((width) => ({
    target,
    width,
    rows: comparisons.filter((c) => c.target === target && c.maxWidth === width),
  }))).filter((group) => group.rows.length > 0);

  const sections = [
    '# Portable WASM and Sharp on real JPEGs',
    `Generated ${generatedAt} on ${env.platform}, ${env.cpu} (${env.logicalCpus} logical CPUs). `
      + `Node ${env.node}, Chromium ${env.browser}, Sharp ${env.sharp}, libvips ${env.libvips}, libwebp ${env.libwebp}, `
      + `sharp.concurrency() ${env.sharpConcurrency}.`,
    `Checks: ${checks.total - checks.failures.length}/${checks.total} passed.`
      + checks.failures.map((failure) => `\n- FAILED: ${failure}`).join(''),
    '## Summary',
    'The bytes ratio is the median of portable divided by Sharp over cases where both met the target.',
    table(
      ['Target', 'Width', 'Both met', 'Portable missed', 'Sharp missed', 'Same dimensions', 'Same quality chosen', 'Bytes ratio'],
      groups.map(({ target, width, rows }) => {
        const s = summarize(rows);
        return [target, width ?? 'native', `${s.bothMet}/${s.cases}`, s.portableMissed, s.sharpMissed,
          `${s.sameDimensions}/${s.bothMet}`, `${s.sameQuality}/${s.bothMet}`,
          s.byteRatio === null ? 'n/a' : `${num(s.byteRatio, 2)}x`];
      }),
    ),
  ];

  for (const target of settings.targets) {
    const rows = comparisons.filter((c) => c.target === target);
    sections.push(
      `## Target SSIM ${target}`,
      'Paired cells are portable then Sharp. "miss" is a strict-mode error, with no fallback output.',
      table(
        ['Image, width', 'Output size', 'Quality', 'Bytes', 'Byte difference', 'SSIM reported by engine'],
        rows.map((c) => {
          const { portable: p, sharp: s } = c;
          return [
            caseName(c),
            pair(p, s, (r) => `${r.width}x${r.height}`).join(', '),
            pair(p, s, (r) => r.quality).join(', '),
            pair(p, s, (r) => r.bytes).join(', '),
            p.ok && s.ok ? pct(p.bytes / s.bytes - 1) : 'n/a',
            pair(p, s, (r) => num(r.reportedSsim, 4)).join(', '),
          ];
        }),
      ),
      'Independent quality at full output resolution, as SSIM / RGB PSNR in dB. Each output is scored against both engines\' resized source.',
      table(
        ['Image, width', 'Portable output, portable reference', 'Portable output, Sharp reference', 'Sharp output, portable reference', 'Sharp output, Sharp reference', 'The two references'],
        rows.map((c) => [
          caseName(c),
          ...[c.portable, c.sharp].flatMap((r) => (r.ok
            ? [quality(r.againstPortableReference), quality(r.againstSharpReference)]
            : ['miss', 'miss'])),
          quality(c.referenceAgreement),
        ]),
      ),
    );
  }

  const span = (t) => `${num(t.medianMs, 0)} (${num(t.minMs, 0)}-${num(t.maxMs, 0)})`;
  sections.push(
    '## Latency',
    `Milliseconds for a complete five-quality search: median (min-max) of ${settings.measuredRuns} sequential runs after one discarded run. `
      + 'The target does not change the work done, so each image and width is timed once.',
    table(
      ['Image, width', 'Portable, new worker per call', 'Portable, reused worker', 'Sharp in Node', 'New worker / Sharp', 'Reused worker / Sharp'],
      timings.map((t) => [caseName(t), span(t.newWorker), span(t.reusedWorker), span(t.sharp),
        `${num(t.newWorker.medianMs / t.sharp.medianMs, 1)}x`, `${num(t.reusedWorker.medianMs / t.sharp.medianMs, 1)}x`]),
    ),
    '## Rejected inputs',
    'These never enter the tables above. Every rejection happened before a worker was created.',
    table(
      ['Image', 'Input bytes', 'Code', 'Sharp can decode it', 'Content'],
      rejected.map((r) => [r.id, r.inputBytes, r.code ?? 'ACCEPTED', r.sharpDecodes ? 'yes' : 'no', r.content]),
    ),
  );
  return `${sections.join('\n\n')}\n`;
}
