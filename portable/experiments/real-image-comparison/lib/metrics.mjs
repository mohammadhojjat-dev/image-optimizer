// Quality measurement that shares no code with either engine: both engines score themselves with
// ssim.js on a downscaled image, so this file deliberately does not import it.

const RADIUS = 5;
const SIGMA = 1.5;
const C1 = (0.01 * 255) ** 2;
const C2 = (0.03 * 255) ** 2;

const KERNEL = (() => {
  const weights = Array.from({ length: 2 * RADIUS + 1 }, (_, i) => Math.exp(-((i - RADIUS) ** 2) / (2 * SIGMA ** 2)));
  const sum = weights.reduce((a, b) => a + b, 0);
  return Float64Array.from(weights, (w) => w / sum);
})();

function assertComparable(a, b) {
  for (const image of [a, b]) {
    if (image.data.length !== image.width * image.height * 4) {
      throw new Error('Expected RGBA pixel data');
    }
  }
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`Cannot compare ${a.width}x${a.height} with ${b.width}x${b.height}`);
  }
}

function luma({ data, width, height }) {
  const out = new Float64Array(width * height);
  for (let i = 0, p = 0; i < out.length; i += 1, p += 4) {
    out[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }
  return out;
}

// Separable Gaussian over fully covered windows only, so no border padding is invented.
function blur(src, width, height) {
  const outW = width - 2 * RADIUS;
  const outH = height - 2 * RADIUS;
  const rows = new Float64Array(outW * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < outW; x += 1) {
      let sum = 0;
      for (let k = 0; k < KERNEL.length; k += 1) sum += KERNEL[k] * src[y * width + x + k];
      rows[y * outW + x] = sum;
    }
  }
  const out = new Float64Array(outW * outH);
  for (let y = 0; y < outH; y += 1) {
    for (let x = 0; x < outW; x += 1) {
      let sum = 0;
      for (let k = 0; k < KERNEL.length; k += 1) sum += KERNEL[k] * rows[(y + k) * outW + x];
      out[y * outW + x] = sum;
    }
  }
  return out;
}

function product(a, b) {
  const out = new Float64Array(a.length);
  for (let i = 0; i < out.length; i += 1) out[i] = a[i] * b[i];
  return out;
}

/** Mean luminance SSIM at full resolution: 11x11 Gaussian window, sigma 1.5, no downsampling. */
export function ssimFullResolution(a, b) {
  assertComparable(a, b);
  const { width, height } = a;
  if (Math.min(width, height) < KERNEL.length) {
    throw new Error(`SSIM needs at least ${KERNEL.length}px on each edge, got ${width}x${height}`);
  }
  const x = luma(a);
  const y = luma(b);
  const muX = blur(x, width, height);
  const muY = blur(y, width, height);
  const xx = blur(product(x, x), width, height);
  const yy = blur(product(y, y), width, height);
  const xy = blur(product(x, y), width, height);
  let total = 0;
  for (let i = 0; i < muX.length; i += 1) {
    const mx = muX[i];
    const my = muY[i];
    const varX = xx[i] - mx * mx;
    const varY = yy[i] - my * my;
    const cov = xy[i] - mx * my;
    total += ((2 * mx * my + C1) * (2 * cov + C2)) / ((mx * mx + my * my + C1) * (varX + varY + C2));
  }
  return total / muX.length;
}

/** PSNR over R, G and B. Unlike luminance SSIM it also responds to chroma error. Identical input is Infinity. */
export function psnrRgb(a, b) {
  assertComparable(a, b);
  let squared = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    for (let c = 0; c < 3; c += 1) squared += (a.data[i + c] - b.data[i + c]) ** 2;
  }
  const mse = squared / (a.width * a.height * 3);
  return mse === 0 ? Infinity : 10 * Math.log10(255 ** 2 / mse);
}

export function median(values) {
  if (values.length === 0) throw new Error('median of no values');
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
