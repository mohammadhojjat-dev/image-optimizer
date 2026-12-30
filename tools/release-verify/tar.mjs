// Strict, dependency-free reader for the ustar archives that `npm pack` writes.
// It never touches the filesystem: members are parsed in memory and anything that
// is not a plain file under `package/` rejects the whole archive.
import { gunzipSync } from 'node:zlib';

const BLOCK = 512;
const ROOT = 'package/';
export const MAX_UNPACKED_BYTES = 16 * 1024 * 1024;

const TYPE_NAMES = {
  '\0': 'legacy file',
  1: 'hard link',
  2: 'symbolic link',
  3: 'character device',
  4: 'block device',
  5: 'directory',
  6: 'FIFO',
  7: 'contiguous file',
  g: 'global pax header',
  x: 'pax header',
  K: 'GNU long link',
  L: 'GNU long name',
};

export class ArchiveError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ArchiveError';
    this.code = code;
  }
}

const malformed = (message) => new ArchiveError('ARCHIVE_MALFORMED', message);
const isZero = (bytes) => bytes.every((byte) => byte === 0);

function readString(header, start, length, label) {
  const field = header.subarray(start, start + length);
  const nul = field.indexOf(0);
  if (nul === -1) return field.toString('latin1');
  if (!isZero(field.subarray(nul))) throw malformed(`${label} field has data after its terminator`);
  return field.toString('latin1', 0, nul);
}

function readOctal(header, start, length, label) {
  const text = header.toString('latin1', start, start + length);
  const match = /^([0-7]+)[ \0]*$/.exec(text);
  if (!match) throw malformed(`${label} field is not plain octal`);
  return Number.parseInt(match[1], 8);
}

function checkPath(path) {
  const unsafe = (reason) =>
    new ArchiveError('UNSAFE_PATH', `${JSON.stringify(path)} ${reason}`);
  if (!/^[\x20-\x7e]+$/.test(path)) throw unsafe('is empty or not printable ASCII');
  // Backslashes and colons are separators, drive letters or streams on Windows.
  if (/[\\:]/.test(path)) throw unsafe('contains a backslash or colon');
  if (path.startsWith('/')) throw unsafe('is absolute');
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw unsafe('contains an empty, "." or ".." segment');
    }
    // Windows drops these, so two distinct members could land on one file.
    if (/[. ]$/.test(segment)) throw unsafe('has a segment ending in a dot or space');
  }
  if (!path.startsWith(ROOT)) throw unsafe(`is outside ${ROOT}`);
}

function gunzip(tarball, maxUnpackedBytes) {
  let result;
  try {
    result = gunzipSync(tarball, { info: true, maxOutputLength: maxUnpackedBytes });
  } catch (error) {
    if (error.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new ArchiveError('ARCHIVE_TOO_LARGE', `unpacks to more than ${maxUnpackedBytes} bytes`);
    }
    throw malformed(`not a valid gzip stream (${error.code ?? error.message})`);
  }
  // zlib can stop early and silently ignore bytes after the gzip stream.
  if (result.engine.bytesWritten !== tarball.length) throw malformed('data after the gzip stream');
  return result.buffer;
}

/**
 * Parse a gzipped npm tarball. Returns `{ path, size, mode, data }` members with the
 * `package/` root removed, in archive order. Throws ArchiveError on anything unexpected.
 */
export function readTarball(tarball, { maxUnpackedBytes = MAX_UNPACKED_BYTES } = {}) {
  const tar = gunzip(tarball, maxUnpackedBytes);
  if (tar.length % BLOCK !== 0) throw malformed('size is not a multiple of 512 bytes');

  const members = [];
  const seen = new Map();
  let offset = 0;
  for (;;) {
    if (offset + 2 * BLOCK > tar.length) throw malformed('missing end-of-archive marker');
    const header = tar.subarray(offset, offset + BLOCK);
    if (isZero(header)) {
      if (!isZero(tar.subarray(offset))) throw malformed('data after the end-of-archive marker');
      return members;
    }

    const sum = header.reduce((total, byte, i) => total + (i >= 148 && i < 156 ? 32 : byte), 0);
    if (readOctal(header, 148, 8, 'checksum') !== sum) throw malformed('header checksum mismatch');
    if (header.toString('latin1', 257, 265) !== 'ustar\x0000') throw malformed('not a ustar header');

    const name = readString(header, 0, 100, 'name');
    const prefix = readString(header, 345, 155, 'prefix');
    const path = prefix ? `${prefix}/${name}` : name;

    // Check the type first: a link or pax header must be reported as such.
    const type = String.fromCharCode(header[156]);
    if (type !== '0') {
      const label = TYPE_NAMES[type] ?? 'unknown type';
      throw new ArchiveError('UNEXPECTED_MEMBER_TYPE', `${JSON.stringify(path)} is a ${label}, not a regular file`);
    }
    if (readString(header, 157, 100, 'link name') !== '') throw malformed('regular file has a link target');
    checkPath(path);

    // Case-insensitive, because such members overwrite each other on macOS and Windows.
    const key = path.toLowerCase();
    if (seen.has(key)) {
      throw new ArchiveError('DUPLICATE_MEMBER', `${JSON.stringify(path)} duplicates ${JSON.stringify(seen.get(key))}`);
    }
    seen.set(key, path);

    const mode = readOctal(header, 100, 8, 'mode');
    if (mode > 0o777) throw new ArchiveError('UNSAFE_MODE', `${JSON.stringify(path)} sets special mode bits`);
    const size = readOctal(header, 124, 12, 'size');
    const start = offset + BLOCK;
    const next = start + Math.ceil(size / BLOCK) * BLOCK;
    if (next > tar.length) throw malformed(`${JSON.stringify(path)} is truncated`);
    if (!isZero(tar.subarray(start + size, next))) throw malformed(`${JSON.stringify(path)} has non-zero padding`);

    members.push({ path: path.slice(ROOT.length), size, mode, data: tar.subarray(start, start + size) });
    offset = next;
  }
}
