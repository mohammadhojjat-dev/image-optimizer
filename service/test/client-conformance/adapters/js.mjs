import { text } from 'node:stream/consumers';
import { optimize, variants } from '../../../clients/js/client.mjs';

const { origin, operation, imageBase64, widths, options, timeoutMs } = JSON.parse(await text(process.stdin));
const image = Buffer.from(imageBase64, 'base64');

let items;
let failure;
try {
  items = operation === 'variants'
    ? await variants(image, widths, options, { origin, timeoutMs })
    : [await optimize(image, options, { origin, timeoutMs })];
} catch (error) {
  failure = error;
}

process.stdout.write(JSON.stringify(failure
  ? { outcome: 'rejected', message: `${failure.name}: ${failure.message}` }
  : {
      outcome: 'accepted',
      items: items.map((item) => ({
        requestedWidth: item.requestedWidth,
        width: item.width,
        height: item.height,
        format: item.format,
        actualSsim: item.actualSsim,
        targetSsim: item.targetSsim,
        thresholdMet: item.thresholdMet,
        sizeTargetMet: item.sizeTargetMet,
        dataHex: item.data.toString('hex'),
      })),
    }));
