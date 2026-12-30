'use strict';

// Exits without replying, so the server must answer 500.
process.once('message', () => process.exit(1));
