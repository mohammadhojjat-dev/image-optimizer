// Windows cannot deliver catchable POSIX signals to a child process.
process.on('message', (message) => {
  if (message === 'SIGTERM') {
    process.disconnect();
    process.emit('SIGTERM');
  }
});
