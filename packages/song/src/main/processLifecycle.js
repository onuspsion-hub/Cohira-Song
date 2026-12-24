const { spawn, execFile } = require('child_process');

// Only processes launched here get a separate, owned process group. Never
// infer ownership from a port number or signal another application's group.
function spawnManagedProcess(command, args, options = {}) {
  const proc = spawn(command, args, { ...options, detached: process.platform !== 'win32' });
  proc.songProcessGroup = process.platform !== 'win32';
  proc.songStartedAt = Date.now();
  return proc;
}

function isAlive(proc) {
  if (!proc?.pid) return false;
  if (proc.songProcessGroup) {
    try { process.kill(-proc.pid, 0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  }
  return proc.exitCode === null && proc.signalCode == null;
}

async function stopManagedProcess(proc, { graceMs = 5000, forceMs = 2000 } = {}) {
  if (!isAlive(proc)) return;
  if (process.platform === 'win32') {
    await new Promise((resolve, reject) => execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'],
      { windowsHide: true }, error => error && isAlive(proc) ? reject(error) : resolve()));
    return;
  }
  const signal = value => {
    try {
      if (proc.songProcessGroup) process.kill(-proc.pid, value);
      else proc.kill(value);
    } catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  signal('SIGTERM');
  await new Promise((resolve, reject) => {
    const start = Date.now(); let forced = false;
    const poll = () => {
      try {
        if (!isAlive(proc)) { clearInterval(timer); resolve(); return; }
        const elapsed = Date.now() - start;
        if (!forced && elapsed >= graceMs) { signal('SIGKILL'); forced = true; }
        if (elapsed >= graceMs + forceMs) throw new Error('The tool process did not exit after termination.');
      } catch (error) { clearInterval(timer); reject(error); }
    };
    const timer = setInterval(poll, 50);
    poll();
  });
}

// Bounded shell/grep execution with process-tree cancellation. child_process
// exec's AbortSignal only kills its immediate shell, leaving workers behind.
function runManagedCommand(command, args, options = {}) {
  const { signal, timeout = 30000, maxBuffer = 1024 * 1024, ...spawnOptions } = options;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const proc = spawnManagedProcess(command, args, { ...spawnOptions, stdio: 'pipe' });
    let stdout = ''; let stderr = ''; let bytes = 0; let error = null; let stopping = false;
    const terminate = reason => {
      if (stopping) return;
      stopping = true;
      error ||= reason;
      stopManagedProcess(proc).catch(stopError => {
        clearTimeout(timer); signal?.removeEventListener('abort', abort);
        proc.stdout.destroy(); proc.stderr.destroy(); reject(stopError);
      });
    };
    const abort = () => terminate(signal.reason);
    const timer = setTimeout(() => terminate(Object.assign(new Error('Command timed out'), { killed: true })), timeout);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const collect = (data, stream) => {
      bytes += Buffer.byteLength(data);
      if (bytes > maxBuffer) { terminate(Object.assign(new Error('Command output exceeded buffer'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })); return; }
      if (stream === 'stdout') stdout += data;
      else stderr += data;
    };
    proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', data => collect(data, 'stdout'));
    proc.stderr.on('data', data => collect(data, 'stderr'));
    proc.on('error', value => { error = value; });
    proc.once('close', (code, exitSignal) => {
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      if (signal?.aborted) { reject(signal.reason); return; }
      if (!error && code !== 0) error = Object.assign(new Error(`Command exited with ${code ?? exitSignal}`), { code, killed: !!exitSignal });
      resolve({ stdout, stderr, error });
    });
  });
}

module.exports = { spawnManagedProcess, stopManagedProcess, runManagedCommand };
