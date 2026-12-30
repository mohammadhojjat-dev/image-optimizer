'use strict';

// Deliberately breaks the documented result. The server forwards worker results
// unchecked, so this reaches the client as a live 200 response.
const { response } = require('./optimize-200.json');

process.once('message', () => {
  const { evaluations, ...result } = response;
  result.optimizedSize = String(result.optimizedSize);
  process.send({ ok: true, result }, () => process.exit(0));
});
