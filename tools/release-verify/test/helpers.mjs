import { gzipSync } from 'node:zlib';

const octal = (value, length) => `${value.toString(8).padStart(length - 1, '0')}\0`;

/** One ustar member. `corrupt(header)` runs before the checksum, so the header stays valid. */
export function member({ path, data = '', type = '0', mode = 0o644, link = '', prefix = '', corrupt }) {
  const body = Buffer.from(data);
  const header = Buffer.alloc(512);
  header.write(path, 0, 100, 'latin1');
  header.write(octal(mode, 8), 100, 'latin1');
  header.write(octal(0, 8), 108, 'latin1');
  header.write(octal(0, 8), 116, 'latin1');
  header.write(octal(body.length, 12), 124, 'latin1');
  header.write(octal(0, 12), 136, 'latin1');
  header.write(type, 156, 1, 'latin1');
  header.write(link, 157, 100, 'latin1');
  header.write('ustar\x0000', 257, 'latin1');
  header.write(prefix, 345, 155, 'latin1');
  corrupt?.(header);
  header.fill(' ', 148, 156);
  header.write(octal(header.reduce((a, b) => a + b, 0), 7), 148, 'latin1');
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

export const END = Buffer.alloc(1024);

/** Gzip already-encoded members, adding the end-of-archive marker unless told otherwise. */
export const archive = (members, end = END) => gzipSync(Buffer.concat([...members, end]));
