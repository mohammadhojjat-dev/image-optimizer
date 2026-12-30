import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { ArchiveError, readTarball } from '../tar.mjs';
import { END, archive, member } from './helpers.mjs';

const rejects = (tarball, code, message, options) =>
  assert.throws(() => readTarball(tarball, options), (error) => {
    assert.ok(error instanceof ArchiveError, `expected ArchiveError, got ${error}`);
    assert.equal(error.code, code);
    if (message) assert.match(error.message, message);
    return true;
  });

test('reads regular members, including a prefixed path and empty or block-sized files', () => {
  const members = readTarball(archive([
    member({ path: 'package/a.txt', data: 'hello', mode: 0o755 }),
    member({ path: 'b.txt', prefix: 'package/deep', data: Buffer.alloc(512, 1) }),
    member({ path: 'package/empty' }),
  ]));
  assert.deepEqual(members.map(({ path, size, mode }) => [path, size, mode]), [
    ['a.txt', 5, 0o755],
    ['deep/b.txt', 512, 0o644],
    ['empty', 0, 0o644],
  ]);
  assert.equal(members[0].data.toString(), 'hello');
});

test('rejects unsafe paths', () => {
  for (const path of [
    '/etc/passwd', '../evil', 'package/../evil', 'package/./a', 'package//a', 'package/a/',
    'package\\..\\evil', 'package/C:evil', 'C:/evil', 'package/a.', 'package/a ', 'package/a\n',
    'package/caf\xe9', 'other/a', 'package', '',
  ]) {
    rejects(archive([member({ path })]), 'UNSAFE_PATH');
  }
  rejects(archive([member({ path: 'evil', prefix: 'package/..' })]), 'UNSAFE_PATH');
});

test('rejects links and every other non-regular member type', () => {
  rejects(archive([member({ path: 'package/a', type: '2', link: '/etc/passwd' })]), 'UNEXPECTED_MEMBER_TYPE', /symbolic link/);
  rejects(archive([member({ path: 'package/a', type: '1', link: 'package/b' })]), 'UNEXPECTED_MEMBER_TYPE', /hard link/);
  for (const type of ['\0', '3', '4', '5', '6', '7', 'g', 'x', 'K', 'L', 'Z']) {
    rejects(archive([member({ path: 'package/a', type })]), 'UNEXPECTED_MEMBER_TYPE');
  }
  rejects(archive([member({ path: 'package/a', link: 'b' })]), 'ARCHIVE_MALFORMED', /link target/);
});

test('rejects exact and case-insensitive duplicates', () => {
  const twice = (a, b) => archive([member({ path: a, data: '1' }), member({ path: b, data: '2' })]);
  rejects(twice('package/a', 'package/a'), 'DUPLICATE_MEMBER');
  rejects(twice('package/README.md', 'package/readme.md'), 'DUPLICATE_MEMBER');
});

test('rejects special mode bits', () => {
  rejects(archive([member({ path: 'package/a', mode: 0o4755 })]), 'UNSAFE_MODE');
});

test('rejects malformed, ambiguous and truncated archives', () => {
  const ok = member({ path: 'package/a', data: 'hello' });
  rejects(Buffer.from('not gzip'), 'ARCHIVE_MALFORMED', /gzip/);
  rejects(Buffer.alloc(0), 'ARCHIVE_MALFORMED');
  rejects(archive([ok]).subarray(0, -9), 'ARCHIVE_MALFORMED', /gzip/);
  rejects(Buffer.concat([archive([ok]), Buffer.alloc(8)]), 'ARCHIVE_MALFORMED', /after the gzip stream/);
  rejects(gzipSync(Buffer.alloc(100)), 'ARCHIVE_MALFORMED', /multiple of 512/);
  rejects(archive([ok], Buffer.alloc(0)), 'ARCHIVE_MALFORMED', /end-of-archive/);
  rejects(archive([ok], Buffer.alloc(512)), 'ARCHIVE_MALFORMED', /end-of-archive/);
  rejects(archive([ok, END, ok]), 'ARCHIVE_MALFORMED', /after the end-of-archive/);

  const badSum = Buffer.from(ok);
  badSum[0] ^= 1;
  rejects(archive([badSum]), 'ARCHIVE_MALFORMED', /checksum/);
  const badPadding = Buffer.from(ok);
  badPadding[1023] = 1;
  rejects(archive([badPadding]), 'ARCHIVE_MALFORMED', /padding/);

  const corrupt = (edit) => archive([member({ path: 'package/a', data: 'hello', corrupt: edit })]);
  rejects(corrupt((h) => h.write('ustar  \0', 257, 'latin1')), 'ARCHIVE_MALFORMED', /ustar/);
  rejects(corrupt((h) => { h[50] = 65; }), 'ARCHIVE_MALFORMED', /terminator/);
  rejects(corrupt((h) => { h[124] = 0x80; }), 'ARCHIVE_MALFORMED', /octal/);
  rejects(corrupt((h) => h.write('77777777777', 124, 'latin1')), 'ARCHIVE_MALFORMED', /truncated/);
});

test('bounds decompression', () => {
  const big = archive([member({ path: 'package/a', data: Buffer.alloc(100_000) })]);
  rejects(big, 'ARCHIVE_TOO_LARGE', undefined, { maxUnpackedBytes: 50_000 });
});
