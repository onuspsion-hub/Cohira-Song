// Stop waiting as soon as the user cancels, even if a plugin ignores its
// cancellation signal. The original promise stays observed to avoid late
// unhandled rejections; callers must also pass the signal to the transport.
function waitForAbort(promise, signal) {
  if (!signal) return Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(signal.reason); };
    const cleanup = () => signal.removeEventListener('abort', abort);
    Promise.resolve(promise).then(
      value => { cleanup(); resolve(value); },
      error => { cleanup(); reject(error); }
    );
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}
module.exports = { waitForAbort };
