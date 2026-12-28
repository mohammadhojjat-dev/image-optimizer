process.env.HOST ??= '127.0.0.1';
process.env.BODY_SIZE_LIMIT ??= 'Infinity';

await import('./build/index.js');
