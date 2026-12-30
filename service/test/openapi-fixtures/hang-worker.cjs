'use strict';

// Never replies, so the job holds its slot (503 for others) until the server's deadline (504).
process.once('message', () => setInterval(() => {}, 1000));
