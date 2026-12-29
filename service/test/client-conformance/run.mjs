import { readdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ADAPTERS, UNTESTED_NOTES } from './adapters.mjs';
import { FixtureError, loadFixtures } from './lib/fixtures.mjs';
import { runSuite } from './lib/harness.mjs';

const USAGE = 'Usage: node service/test/client-conformance/run.mjs [--adapter NAME]... [--case ID]... [--fixtures FILE]...';
const LABELS = { pass: 'pass', fail: 'FAIL', deviates: 'DEVIATES', skipped: 'skipped' };

class UsageError extends Error {}

function select(available, wanted, key, kind) {
  if (!wanted) return available;
  for (const value of wanted) {
    if (!available.some((entry) => entry[key] === value)) throw new UsageError(`Unknown ${kind} "${value}"`);
  }
  return available.filter((entry) => wanted.includes(entry[key]));
}

function parseOptions() {
  try {
    return parseArgs({
      options: {
        adapter: { type: 'string', multiple: true },
        case: { type: 'string', multiple: true },
        fixtures: { type: 'string', multiple: true },
      },
    }).values;
  } catch (error) {
    throw new UsageError(`${error.message}\n${USAGE}`);
  }
}

function printReport(adapters, cases, results) {
  const idWidth = Math.max(...cases.map(({ id }) => id.length)) + 2;
  const row = (first, cells) => console.log((first.padEnd(idWidth) + cells.map((cell) => cell.padEnd(10)).join('')).trimEnd());

  row('case', adapters.map(({ name }) => name));
  for (const { id } of cases) {
    row(id, adapters.map(({ name }) => LABELS[results.find((r) => r.id === id && r.adapter === name).status]));
  }

  const notable = results.filter(({ details }) => details.length > 0);
  if (notable.length > 0) console.log();
  for (const { adapter, id, status, details } of notable) {
    console.log(`${LABELS[status]} ${adapter} ${id}`);
    for (const detail of details) console.log(`  ${detail}`);
  }

  console.log();
  for (const { name } of adapters) {
    const count = (status) => results.filter((r) => r.adapter === name && r.status === status).length;
    console.log(`${name}: ${count('pass')} passed, ${count('fail')} failed, ${count('deviates')} known deviations, ${count('skipped')} skipped`);
  }
}

function printUntested(tested) {
  const clients = readdirSync(new URL('../../clients/', import.meta.url), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !tested.has(entry.name))
    .map(({ name }) => name).sort();
  for (const name of clients) {
    const reason = ADAPTERS.some((adapter) => adapter.name === name) ? 'not selected' : 'no adapter';
    console.log(`${name}: UNTESTED (${reason})${UNTESTED_NOTES[name] ? ` - ${UNTESTED_NOTES[name]}` : ''}`);
  }
}

async function main() {
  const options = parseOptions();
  const cases = select(loadFixtures(options.fixtures), options.case, 'id', 'case');
  const adapters = select(ADAPTERS, options.adapter, 'name', 'adapter').map((adapter) => {
    const command = adapter.resolveCommand();
    // A missing runtime is an error, not a skip: a green run must mean every listed client ran.
    if (!command) throw new UsageError(`Adapter "${adapter.name}" cannot run: needs ${adapter.requires}`);
    return { ...adapter, command };
  });
  const results = await runSuite(adapters, cases);
  printReport(adapters, cases, results);
  printUntested(new Set(adapters.map(({ name }) => name)));
  return results.some(({ status }) => status === 'fail') ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (error) => {
  const expected = error instanceof UsageError || error instanceof FixtureError;
  console.error(expected ? error.message : error);
  process.exitCode = 2;
});
