// Intentionally broken adapters. harness.test.mjs uses them to prove that the harness notices.
import { text } from 'node:stream/consumers';

const { origin, operation, imageBase64, widths, options } = JSON.parse(await text(process.stdin));
const mode = process.argv[2];

if (mode === 'crash') throw new Error('adapter bug');
if (mode === 'hang') setInterval(() => {}, 1000);
if (mode === 'silent') process.exit(0);

if (mode === 'naive' || mode === 'proxy') {
  // Follows redirects, validates nothing, reads without a limit and sends client-only options.
  let result;
  try {
    const target = mode === 'proxy' ? process.env.HTTP_PROXY : origin;
    const response = await fetch(`${target}/v1/${operation}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ imageBase64, widths, options }),
    });
    if (!response.ok) throw new Error('request failed');
    const body = await response.json();
    const items = (operation === 'variants' ? body.variants : [body])
      .map((item) => ({ ...item, dataHex: Buffer.from(item.dataBase64, 'base64').toString('hex') }));
    result = { outcome: 'accepted', items };
  } catch (error) {
    result = { outcome: 'rejected', message: error.message };
  }
  process.stdout.write(JSON.stringify(result));
}
