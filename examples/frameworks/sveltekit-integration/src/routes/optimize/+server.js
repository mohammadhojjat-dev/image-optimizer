import { OptimizerError, optimize } from 'image-optimizer-ssim';

const MAX_INPUT_BYTES = 16 * 1024 * 1024;

const ERROR_STATUS = {
  INVALID_INPUT: 400,
  INVALID_OPTIONS: 400,
  UNSUPPORTED_FORMAT: 415,
  LIMIT_EXCEEDED: 413,
  THRESHOLD_NOT_MET: 422,
  PROCESSING_FAILED: 500,
};

async function readBoundedBody(request) {
  if (!request.body) {
    throw new OptimizerError('INVALID_INPUT', 'Request body is required');
  }

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_INPUT_BYTES) {
        throw new OptimizerError('LIMIT_EXCEEDED', `Request exceeds ${MAX_INPUT_BYTES} bytes`);
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally {
    reader.releaseLock();
  }
}

function errorResponse(error) {
  const code = error instanceof OptimizerError ? error.code : 'INTERNAL_ERROR';
  const message = error instanceof OptimizerError ? error.message : 'Unexpected server error';
  if (!(error instanceof OptimizerError)) {
    console.error('Unexpected error while optimizing request', error);
  }
  const headers = code === 'LIMIT_EXCEEDED' ? { Connection: 'close' } : undefined;
  return Response.json({ code, error: message }, {
    status: error instanceof OptimizerError ? ERROR_STATUS[code] : 500,
    headers,
  });
}

export async function POST({ request }) {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null && Number(contentLength) > MAX_INPUT_BYTES) {
    return errorResponse(new OptimizerError('LIMIT_EXCEEDED', 'Payload too large'));
  }

  try {
    const input = await readBoundedBody(request);
    const result = await optimize(input, {
      maxInputBytes: MAX_INPUT_BYTES,
      onThresholdFailure: 'throw',
    });

    return new Response(new Uint8Array(result.buffer), {
      headers: {
        'Content-Type': 'image/webp',
        'X-Optimized-Quality': String(result.quality),
        'X-Optimized-Ssim': String(result.actualSsim),
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
