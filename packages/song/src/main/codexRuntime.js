const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createWriteStream } = require('node:fs');
const tar = require('tar');

// These are the platform variants pinned by the Codex SDK in pnpm-lock.yaml.
const version = '0.180.0';
const runtimes = {
  'darwin-arm64': ['aarch64-apple-darwin', '19IG8fNGmwNPqdkP9EusfDJKCP1iexr+WqpgUMSBD5fSstK25p4G+g4w43G1Mlu286PI+nFEDWyA1bjVSTxAJA=='],
  'darwin-x64': ['x86_64-apple-darwin', 'ActayWiZ1sOVQCZkZEMFzRB5eEYi8Baiesav+QLZSkwjH8ZTPMRVVM/9mRkHRXv0LYdsjYrEr8okKSPNiqmHCA=='],
  'linux-arm64': ['aarch64-unknown-linux-musl', '8biBqj5XLrjfB1PKB5/WlZjKUGhQ8koRBVi5CIRwg97ZXlcd039vizJ3gOfr/3z/0sUaI+9Rx8GVEtS+fsQ5sA=='],
  'linux-x64': ['x86_64-unknown-linux-musl', 'J4NDVus5omTCK+onN+a8KFUcXmP2ddc3FB/FPikrGQfIU5eJyMZ/5gu5bvp49+9pbbvx2YwO6VDMqmT+arcyQg=='],
  'win32-arm64': ['aarch64-pc-windows-msvc', 'Xgm/yL/aXoyP3AGMPKCGf7n0MK6svAjEr9KZCjodbGnhESTLEpxgw13Qotc4swycbqmRVLOTMvArq/jrVOFbcw=='],
  'win32-x64': ['x86_64-pc-windows-msvc', 'd2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q==']
};

let pendingInstall;

async function installRuntime(root) {
  const platformKey = `${process.platform}-${process.arch}`;
  const runtime = runtimes[platformKey];
  if (!runtime) throw new Error(`Codex is unavailable for ${platformKey}.`);
  const [triple, integrity] = runtime;
  const release = `${version}-${platformKey}`;
  const binary = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const relativeExecutable = path.join('vendor', triple, 'bin', binary);
  const destination = path.join(root, release);
  const executable = path.join(destination, relativeExecutable);
  if (await fs.stat(executable).then(stat => stat.isFile(), () => false)) return executable;

  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const work = await fs.mkdtemp(path.join(root, '.download-'));
  try {
    const archive = path.join(work, 'codex.tgz');
    const unpacked = path.join(work, 'unpacked');
    const response = await fetch(`https://registry.npmjs.org/@openai/codex/-/codex-${release}.tgz`, {
      redirect: 'error',
      signal: AbortSignal.timeout(300000)
    });
    if (!response.ok || !response.body) throw new Error(`Codex download failed (HTTP ${response.status}).`);

    const hash = createHash('sha512');
    let bytes = 0;
    const verifyStream = new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > 256 * 1024 * 1024) return callback(new Error('Codex download exceeded the size limit.'));
        hash.update(chunk);
        callback(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body), verifyStream, createWriteStream(archive));
    if (hash.digest('base64') !== integrity) throw new Error('Codex download failed its integrity check.');

    await fs.mkdir(unpacked);
    await tar.x({ file: archive, cwd: unpacked, strip: 1, strict: true });
    await fs.chmod(path.join(unpacked, relativeExecutable), 0o755);
    try {
      await fs.rename(unpacked, destination);
    } catch (error) {
      // A second Song process may have published the verified runtime first.
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error;
      if (!await fs.stat(executable).then(stat => stat.isFile(), () => false)) {
        // An interrupted installation can leave directories without a binary.
        // Move that incomplete cache aside before publishing the verified one.
        await fs.rename(destination, path.join(work, 'incomplete-runtime'));
        try { await fs.rename(unpacked, destination); }
        catch (publishError) {
          if (!await fs.stat(executable).then(stat => stat.isFile(), () => false)) throw publishError;
        }
      }
    }
    return executable;
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

function ensureCodexRuntime(provider = {}) {
  if (provider.codexPathOverride) return Promise.resolve(provider.codexPathOverride);
  const { app } = require('electron');
  if (!app?.isPackaged) return Promise.resolve(null);
  if (!pendingInstall) {
    pendingInstall = installRuntime(path.join(app.getPath('userData'), 'codex-runtime'))
      .finally(() => { pendingInstall = null; });
  }
  return pendingInstall;
}

module.exports = { ensureCodexRuntime, CODEX_RUNTIME_VERSION: version };
