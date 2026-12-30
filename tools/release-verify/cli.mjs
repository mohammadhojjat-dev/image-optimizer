#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { verifyTarball } from './verify.mjs';

const USAGE = 'Usage: node tools/release-verify/cli.mjs <tarball.tgz> [--baseline <report.json>]';

function main() {
  let args;
  try {
    args = parseArgs({ allowPositionals: true, options: { baseline: { type: 'string' } } });
    if (args.positionals.length !== 1) throw new Error('expected exactly one tarball path');
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }

  try {
    const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
    const { baseline } = args.values;
    const report = verifyTarball(args.positionals[0], {
      root: fileURLToPath(new URL('../../', import.meta.url)),
      inventory: readJson(new URL('./expected-inventory.json', import.meta.url)),
      baseline: baseline === undefined ? undefined : readJson(baseline),
    });
    console.log(JSON.stringify(report, null, 2));
    for (const { code, message } of report.failures) console.error(`${code}: ${message}`);
    return report.ok ? 0 : 1;
  } catch (error) {
    // An input that cannot be read is a failed verification, never a pass.
    console.error(`VERIFY_FAILED: ${error.message}`);
    return 1;
  }
}

process.exitCode = main();
