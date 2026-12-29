'use strict';

// Exclusive output publication by competing CLI processes.
//
// The CLI stages its output in a `.image-optimizer-*` directory beside the
// target, then publishes with link(2). Each writer here is a separate process
// running the unmodified CLI behind a preload that pauses it at that link call,
// after its "does the output exist?" check has passed. The parent releases
// writers over IPC, so every case opens the race window explicitly instead of
// relying on sleeps or scheduling.
//
// Filesystem limitations:
// - Publishing needs hard links. FAT/exFAT and some network or FUSE mounts lack
//   them; the CLI then fails without writing. Cases needing links are skipped
//   there. Set TMPDIR to choose the filesystem under test.
// - The injected link errors simulate such filesystems, they do not test one.
// - Results apply to the local filesystem used, not to NFS or multi-host writers.
// - Cleanup is only claimed for handled failures. A writer killed outright
//   (e.g. SIGKILL) can leave its staging directory behind.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const CLI_PATH = path.resolve(process.env.IMAGE_OPTIMIZER_CLI || path.join(__dirname, '../dist/cli.js'));
const STAGING_PREFIX = '.image-optimizer-';
const WIDTHS = [40, 48, 56, 64, 72, 80];
const HANG_GUARD_MS = 120_000;

// Serialized into a file and loaded with `node --require` in each writer.
function installLinkBarrier() {
  const fsp = require('node:fs/promises');
  const realLink = fsp.link;
  fsp.link = async (staged, target) => {
    const command = await new Promise((resolve) => {
      process.once('message', resolve);
      process.send({ staged, target });
    });
    process.disconnect();
    if (command.fail) {
      throw Object.assign(new Error(`${command.fail}: injected link failure`), { code: command.fail });
    }
    return realLink(staged, target);
  };
}

async function missingCapability(dir, create) {
  const source = path.join(dir, 'probe-source');
  const dest = path.join(dir, 'probe-dest');
  await fsp.writeFile(source, 'probe');
  try {
    await create(source, dest);
    return undefined;
  } catch (err) {
    return err.code || String(err);
  } finally {
    await fsp.rm(dest, { force: true });
    await fsp.rm(source, { force: true });
  }
}

async function makeInput(filePath) {
  const width = 96;
  const height = 96;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[i] = (x * 3 + y) % 256;
      raw[i + 1] = (y * 5 + x) % 256;
      raw[i + 2] = ((x ^ y) * 7) % 256;
    }
  }
  await sharp(raw, { raw: { width, height, channels: 3 } }).png().toFile(filePath);
}

function assertRejected(result, code, message) {
  assert.equal(result.status, 1, `stdout: ${result.stdout} stderr: ${result.stderr}`);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), { schemaVersion: 1, ok: false, error: { code, message } });
}

const assertAlreadyExists = (result) => assertRejected(result, 'INVALID_INPUT', 'Output path already exists');

test('CLI output publication across competing processes', { timeout: HANG_GUARD_MS }, async (t) => {
  // realpath: the CLI resolves the output directory, and the barrier reports that path.
  const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'io-cli-publication-')));
  const children = new Set();
  t.after(async () => {
    await Promise.all([...children].map((child) => new Promise((resolve) => {
      child.once('close', resolve);
      child.kill('SIGKILL');
    })));
    await fsp.rm(root, { recursive: true, force: true });
  });

  const input = path.join(root, 'input.png');
  await makeInput(input);
  const barrier = path.join(root, 'barrier.cjs');
  await fsp.writeFile(barrier, `'use strict';\n(${installLinkBarrier})();\n`);

  const linkError = await missingCapability(root, fsp.link);
  const needsLinks = { skip: linkError && `hard links unavailable in ${os.tmpdir()} (${linkError})` };
  const symlinkError = await missingCapability(root, fsp.symlink);
  const needsSymlinks = {
    skip: needsLinks.skip || (symlinkError && `symlinks unavailable in ${os.tmpdir()} (${symlinkError})`),
  };

  let caseCount = 0;
  async function newTarget() {
    const dir = path.join(root, `case-${++caseCount}`);
    await fsp.mkdir(dir);
    return path.join(dir, 'out.webp');
  }

  // `held` resolves once the writer is paused at link(); `done` once it exits.
  function startWriter(target, width) {
    const child = spawn(
      process.execPath,
      ['--require', barrier, CLI_PATH, input, '--output', target, '--width', String(width)],
      { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
    );
    children.add(child);
    const writer = { width, reachedLink: false, release: (command = {}) => child.send(command) };

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    writer.done = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (status, signal) => {
        children.delete(child);
        resolve({ status, signal, stdout, stderr });
      });
    });
    writer.held = new Promise((resolve, reject) => {
      child.once('message', (call) => {
        writer.reachedLink = true;
        resolve(call);
      });
      writer.done.then(
        (result) => reject(new Error(`writer exited before publishing: ${JSON.stringify(result)}`)),
        reject,
      );
    });
    writer.held.catch(() => {}); // Not every case waits for the barrier.
    return writer;
  }

  // Starts writers and returns once all are staged and paused with the target absent.
  async function holdWriters(target, widths) {
    const writers = widths.map((width) => startWriter(target, width));
    const calls = await Promise.all(writers.map((writer) => writer.held));
    for (const [i, call] of calls.entries()) {
      assert.equal(call.target, target);
      assert.equal(path.dirname(path.dirname(call.staged)), path.dirname(target));
      writers[i].stagedBytes = await fsp.readFile(call.staged);
    }
    const entries = await fsp.readdir(path.dirname(target));
    assert.equal(entries.length, widths.length, 'only staging directories exist before release');
    assert.ok(entries.every((name) => name.startsWith(STAGING_PREFIX)), entries.join());
    return writers;
  }

  async function assertOnlyTargetRemains(target) {
    assert.deepEqual(await fsp.readdir(path.dirname(target)), [path.basename(target)]);
  }

  async function assertPublishedBy(writer, result, target) {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.output, target);

    const bytes = await fsp.readFile(target);
    assert.ok(bytes.equals(writer.stagedBytes), 'published bytes are exactly what the winner staged');
    assert.equal(bytes.length, payload.optimizedSize);
    assert.equal((await sharp(bytes).metadata()).format, 'webp');
    // Decode every pixel: metadata alone would accept a truncated file.
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, writer.width);
    assert.equal(info.height, writer.width); // Square input.
    assert.equal(data.length, info.width * info.height * info.channels);
  }

  await t.test('simultaneous writers: exactly one publishes, the rest fail cleanly', needsLinks, async () => {
    const target = await newTarget();
    const writers = await holdWriters(target, WIDTHS);

    for (const writer of writers) writer.release();
    const results = await Promise.all(writers.map((writer) => writer.done));

    const winners = results.flatMap((result, i) => (result.status === 0 ? [i] : []));
    assert.equal(winners.length, 1, JSON.stringify(results));
    const [winner] = winners;
    await assertPublishedBy(writers[winner], results[winner], target);
    results.forEach((result, i) => { if (i !== winner) assertAlreadyExists(result); });
    await assertOnlyTargetRemains(target);
  });

  await t.test('late writers cannot replace a completed publication', needsLinks, async () => {
    const target = await newTarget();
    const [first, ...late] = await holdWriters(target, WIDTHS.slice(0, 3));

    first.release();
    const firstResult = await first.done;
    await assertPublishedBy(first, firstResult, target);

    for (const writer of late) writer.release();
    for (const writer of late) assertAlreadyExists(await writer.done);
    await assertPublishedBy(first, firstResult, target);
    await assertOnlyTargetRemains(target);
  });

  await t.test('a file created after the availability check is left unchanged', needsLinks, async () => {
    const target = await newTarget();
    const [writer] = await holdWriters(target, [WIDTHS[0]]);
    await fsp.writeFile(target, 'keep-me', { flag: 'wx' });

    writer.release();
    assertAlreadyExists(await writer.done);
    assert.equal(await fsp.readFile(target, 'utf8'), 'keep-me');
    await assertOnlyTargetRemains(target);
  });

  await t.test('a dangling symlink created after the availability check is not followed', needsSymlinks, async () => {
    const target = await newTarget();
    const [writer] = await holdWriters(target, [WIDTHS[0]]);
    const destination = path.join(root, 'symlink-destination.webp');
    await fsp.symlink(destination, target);

    writer.release();
    assertAlreadyExists(await writer.done);
    assert.equal(await fsp.readlink(target), destination);
    await assert.rejects(fsp.lstat(destination), { code: 'ENOENT' });
    await assertOnlyTargetRemains(target);
  });

  await t.test('writers started against an existing file never reach publication', async () => {
    const target = await newTarget();
    await fsp.writeFile(target, 'keep-me');
    const writers = WIDTHS.slice(0, 3).map((width) => startWriter(target, width));

    for (const writer of writers) {
      // A writer that wrongly gets this far would wait forever, so let it finish and fail below.
      writer.held.then(() => writer.release(), () => {});
      assertAlreadyExists(await writer.done);
      assert.equal(writer.reachedLink, false);
    }
    assert.equal(await fsp.readFile(target, 'utf8'), 'keep-me');
    await assertOnlyTargetRemains(target);
  });

  for (const code of ['EPERM', 'EOPNOTSUPP', 'EXDEV']) {
    await t.test(`injected ${code} from link: no output, no fallback, staging removed`, async () => {
      const target = await newTarget();
      const [writer] = await holdWriters(target, [WIDTHS[0]]);

      writer.release({ fail: code });
      assertRejected(await writer.done, 'PROCESSING_FAILED', 'Failed to publish output file via hard-link');
      assert.deepEqual(await fsp.readdir(path.dirname(target)), []);
    });
  }
});
