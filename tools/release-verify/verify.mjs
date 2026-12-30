import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ArchiveError, readTarball } from './tar.mjs';

export const MAX_TARBALL_BYTES = 4 * 1024 * 1024;
export const SCOPE =
  'Byte integrity only. These checksums do not establish who built or published the tarball.';

// Compared with the checkout as well as required to exist.
const DOCUMENTS = ['LICENSE', 'README.md'];

const hash = (algorithm, data, encoding = 'hex') =>
  createHash(algorithm).update(data).digest(encoding);
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
// Git may check text out with CRLF, so line endings alone are not a content difference.
const normalizeText = (data) => data.toString('utf8').replaceAll('\r\n', '\n');

function readBoundedFile(path) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`${path} is not a regular file`);
    if (stat.size > MAX_TARBALL_BYTES) throw new Error(`${path} is larger than ${MAX_TARBALL_BYTES} bytes`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** The allowlist is reviewed by hand; a damaged one must never verify anything. */
export function parseInventory(value) {
  const valid = isObject(value)
    && typeof value.name === 'string' && value.name !== ''
    && Array.isArray(value.files) && value.files.length > 0
    && value.files.every((file) => typeof file === 'string' && file !== '')
    && new Set(value.files).size === value.files.length;
  if (!valid) throw new Error('expected-inventory.json needs a name and a non-empty list of unique files');
  return value;
}

function checkMetadata(data, { root, inventory, fileName }, fail) {
  const manifest = readJson(join(root, 'package.json'));
  const lock = readJson(join(root, 'package-lock.json'));

  let packed;
  try {
    packed = JSON.parse(data.toString('utf8'));
  } catch {
    packed = undefined;
  }
  if (!isObject(packed)) {
    fail('METADATA_INVALID', 'packed package.json is not a JSON object');
    return {};
  }

  if (packed.name !== inventory.name) {
    fail('NAME_MISMATCH', `packed name is ${JSON.stringify(packed.name)}, allowlist expects "${inventory.name}"`);
  }
  const versions = {
    'package-lock.json': lock.version,
    'package-lock.json root package': lock.packages?.['']?.version,
    'packed package.json': packed.version,
  };
  for (const [source, version] of Object.entries(versions)) {
    if (version !== manifest.version) {
      fail('VERSION_MISMATCH', `${source} has version ${JSON.stringify(version)}, release manifest has "${manifest.version}"`);
    }
  }
  // npm pack drops the @ and turns the scope separator into a dash.
  const expectedName = `${inventory.name.replace(/^@/, '').replace('/', '-')}-${manifest.version}.tgz`;
  if (fileName !== expectedName) {
    fail('VERSION_MISMATCH', `tarball is named ${JSON.stringify(fileName)}, expected "${expectedName}"`);
  }

  for (const key of [...new Set([...Object.keys(manifest), ...Object.keys(packed)])].sort()) {
    if (key === 'version' || isDeepStrictEqual(manifest[key], packed[key])) continue;
    fail('METADATA_MISMATCH', `packed package.json field "${key}" differs from the release manifest`);
  }
  return { name: packed.name, version: packed.version };
}

function checkBaseline(report, baseline, fail) {
  const usable = isObject(baseline) && baseline.schemaVersion === 1 && baseline.ok === true
    && typeof baseline.tarball?.sha256 === 'string'
    && Array.isArray(baseline.files) && baseline.files.every(isObject);
  if (!usable) {
    fail('BASELINE_INVALID', 'baseline is not a passing schemaVersion 1 report');
    return;
  }
  const before = new Map(baseline.files.map((file) => [file.path, file.sha256]));
  const after = new Map(report.files.map((file) => [file.path, file.sha256]));
  const changed = [...new Set([...before.keys(), ...after.keys()])].sort()
    .filter((path) => before.get(path) !== after.get(path));
  for (const path of changed) fail('BASELINE_MISMATCH', `${path} does not match the baseline checksum`);
  if (baseline.tarball.sha256 !== report.tarball.sha256) {
    fail('BASELINE_MISMATCH', changed.length
      ? 'tarball does not match the baseline checksum'
      : 'tarball does not match the baseline checksum, although every member does (compression or archive headers differ)');
  }
}

/**
 * Verify one local tarball against the checkout at `root`. Reads files only: nothing is
 * extracted, installed, executed or sent anywhere. The report is a pure function of the
 * inputs, with no timestamps or absolute paths, so equal inputs give equal reports.
 */
export function verifyTarball(tarballPath, { root, inventory, baseline }) {
  parseInventory(inventory);
  const tarball = readBoundedFile(tarballPath);
  const failures = [];
  const fail = (code, message) => failures.push({ code, message });
  const report = {
    schemaVersion: 1,
    ok: false,
    scope: SCOPE,
    package: {},
    tarball: {
      file: basename(tarballPath),
      size: tarball.length,
      shasum: hash('sha1', tarball),
      sha256: hash('sha256', tarball),
      integrity: `sha512-${hash('sha512', tarball, 'base64')}`,
    },
    files: [],
    failures,
  };

  let members;
  try {
    members = readTarball(tarball);
  } catch (error) {
    if (!(error instanceof ArchiveError)) throw error;
    // Nothing inside an untrustworthy archive is worth reporting on.
    fail(error.code, error.message);
    return report;
  }
  report.files = members
    .map(({ path, size, data }) => ({ path, size, sha256: hash('sha256', data) }))
    .sort(byPath);

  const contents = new Map(members.map(({ path, data }) => [path, data]));
  const expected = new Set(inventory.files);
  for (const path of [...expected].sort()) {
    if (!contents.has(path)) fail('MISSING_FILE', `${path} is not in the tarball`);
  }
  for (const { path } of report.files) {
    if (!expected.has(path)) fail('UNEXPECTED_FILE', `${path} is not in expected-inventory.json`);
  }

  for (const path of DOCUMENTS) {
    const data = contents.get(path);
    // Required here too, so that editing the allowlist cannot waive them.
    if (!data) {
      if (!expected.has(path)) fail('MISSING_FILE', `${path} is not in the tarball`);
    } else if (normalizeText(data).trim() === '') {
      fail('DOCUMENT_EMPTY', `${path} is empty`);
    } else if (normalizeText(data) !== normalizeText(readFileSync(join(root, path)))) {
      fail('DOCUMENT_MISMATCH', `${path} differs from the checkout`);
    }
  }

  const metadata = contents.get('package.json');
  if (metadata) {
    report.package = checkMetadata(metadata, { root, inventory, fileName: report.tarball.file }, fail);
  } else if (!expected.has('package.json')) {
    fail('MISSING_FILE', 'package.json is not in the tarball');
  }

  if (baseline !== undefined) checkBaseline(report, baseline, fail);
  report.ok = failures.length === 0;
  return report;
}
