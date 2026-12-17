const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createWriteStream } = require('node:fs');
const tar = require('tar');

// These are the platform variants pinned by the Codex SDK in pnpm-lock.yaml.
const version = '0.139.0';
const runtimes = {
  'darwin-arm64': ['aarch64-apple-darwin', 'o+0ZKWwgDFMMLO7rwinzO0PQsgK+Vme1pMN2GeAxsX29ZgGZcyPICfpJbeGSUO1mb2a36Skjx6nfdRnxMY0r7w=='],
  'darwin-x64': ['x86_64-apple-darwin', '9gkBWzu6DB2rqU4DbpxD3DE5bofGpsK46Lp0h0I+bKWc2IIcxvSi8K2utKmBLoJCbKrn4JQu7dFNGRqEfENung=='],
  'linux-arm64': ['aarch64-unknown-linux-musl', 'tBQE5lZciRHeWZGuURgjP9S717MvTIpQMc593+DNxY2LQxozkngOkzFSQd1+/UmQKGrCqdFLu5irIwPXpSZyEw=='],
  'linux-x64': ['x86_64-unknown-linux-musl', '14UgzDS+X4crkvdt6S02A/ZZOrS8ZyWiuTRpguCtnhNamb7unSuDxy86BWgpAl3sqiTaN2CP8VLyp2ohQ8Nbzw=='],
  'win32-arm64': ['aarch64-pc-windows-msvc', 'nlwRjsYotH1Rtqu/Q0VwQbIeO2UX1mkHK84Ov9qn/hl29QqqoBtno0tRyqIPbkXFIVQuWiAYXlV3ugLwH5fTrQ=='],
  'win32-x64': ['x86_64-pc-windows-msvc', 'lQrVLNz+90wdvWVNFDvCkHQRiAK9ZllmkTka3c8eqSDqdJk35Gpgppfv9Xtw5M2ZBtTq0sBdWBiCMyzGDBSpmQ==']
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
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code) ||
          !await fs.stat(executable).then(stat => stat.isFile(), () => false)) throw error;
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

module.exports = { ensureCodexRuntime };
