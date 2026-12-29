import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = (name) => fileURLToPath(new URL(`adapters/${name}`, import.meta.url));

function findPython() {
  const candidates = [process.env.PYTHON, 'python3', 'python'].filter(Boolean);
  return candidates.find((candidate) => (
    spawnSync(candidate, ['-c', 'import sys; sys.exit(sys.version_info < (3, 9))'], { stdio: 'ignore', windowsHide: true }).status === 0
  ));
}

// name:            must match the directory in service/clients/
// resolveCommand:  returns the adapter's command line, or null when its runtime is missing
// capabilities:    optional client features that fixtures may list under "needs"
// rejections:      how this client words each rejection reason
// knownDeviations: fixture id -> { outcome, note } for defects that are reported but not yet fixed
export const ADAPTERS = [
  {
    name: 'js',
    requires: 'Node.js >= 20.9',
    resolveCommand: () => [process.execPath, script('js.mjs')],
    capabilities: ['strict'],
    rejections: {
      'http-error': /HTTP \d{3}/,
      redirect: /Redirects are disabled/,
      'invalid-json': /HTTP 200: invalid JSON response/,
      'invalid-shape': /Invalid response item|Missing variants array/,
      'invalid-base64': /invalid dataBase64/i,
      'invalid-metadata': /invalid (image dimensions|requestedWidth|format|actualSsim|targetSsim|thresholdMet|sizeTargetMet)/i,
      'format-mismatch': /does not match requested format/,
      'strict-miss': /Error: Strict /,
      'body-limit': /exceeds MAX_RESPONSE_BYTES/,
      'truncated-body': /^Error: (aborted|Response aborted|Response closed prematurely)$/,
      timeout: /^(AbortError|TimeoutError):/,
    },
  },
  {
    name: 'python',
    requires: 'Python >= 3.9 as python3 or python, or set PYTHON',
    resolveCommand: () => {
      const python = findPython();
      return python ? [python, '-B', script('python.py')] : null;
    },
    capabilities: ['strict'],
    rejections: {
      'http-error': /HTTP \d{3}/,
      redirect: /HTTP 3\d\d/,
      'invalid-json': /^JSONDecodeError:/,
      'invalid-shape': /expected object|Invalid response item|Missing variants array/,
      'invalid-base64': /invalid dataBase64/i,
      'invalid-metadata': /invalid (image dimensions|requestedWidth|format|actualSsim|targetSsim|thresholdMet|sizeTargetMet)/i,
      'format-mismatch': /does not match requested format/,
      'strict-miss': /Error: Strict /,
      'body-limit': /exceeds MAX_RESPONSE_BYTES/,
      // http.client returns the short body without an error, so the cut-off JSON is what fails.
      'truncated-body': /^(JSONDecodeError|IncompleteRead):/,
      timeout: /timed out/,
    },
    knownDeviations: {
      'base64-noncanonical': {
        outcome: 'accepted',
        note: 'base64.b64decode(validate=True) ignores non-zero trailing bits; the JS, Go and PHP clients check for them.',
      },
      'json-nan-literal': {
        outcome: 'accepted',
        note: 'json.loads accepts NaN and Infinity unless parse_constant rejects them.',
      },
    },
  },
];

// Clients in service/clients/ without an adapter are always reported as untested. These notes
// record what an adapter author needs to know.
export const UNTESTED_NOTES = {
  dart: 'has no client-side strict option, so its adapter must not claim the "strict" capability',
  go: 'is package main, so an adapter must be compiled into that package or drive its CLI',
  php: 'can be loaded with require; its CLI only runs when it is the entry script',
};
