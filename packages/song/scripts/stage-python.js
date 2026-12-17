#!/usr/bin/env node

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const tar = require('tar');

const VERSION = '3.12.16+20261211';
const SHA256 = 'f9dad5bbd14035202bf9598e2032ac15d3036b6ab3e1acaaa13d3f9986168b82';
const URL = 'https://github.com/astral-sh/python-build-standalone/releases/download/20261211/cpython-3.12.16%2B20261211-x86_64-pc-windows-msvc-install_only.tar.gz';
const root = path.join(__dirname, '..', 'bundled-tools', 'python');

async function stagePython(platform = process.platform, arch = process.arch) {
  if (platform !== 'win32') return;
  if (arch !== 'x64') throw new Error(`Bundled Python is not available for Windows ${arch}; only x64 is supported.`);
  const destination = path.join(root, 'win32-x64');
  const marker = path.join(destination, '.song-python-version');
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === `${VERSION}\n${SHA256}\n` &&
      fs.existsSync(path.join(destination, 'python.exe')) &&
      fs.existsSync(path.join(destination, 'Lib', 'venv', '__init__.py')) &&
      fs.existsSync(path.join(destination, 'Lib', 'ensurepip', '__init__.py'))) return;
  if (fs.existsSync(destination)) throw new Error(`Unexpected Python runtime at ${destination}. Move it aside before staging the pinned version.`);

  fs.mkdirSync(root, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(root, '.stage-'));
  try {
    console.log(`[Python] Downloading Python ${VERSION} for Windows x64`);
    const response = await fetch(URL, { signal: AbortSignal.timeout(300000) });
    if (!response.ok) throw new Error(`Python download failed: HTTP ${response.status}`);
    const archive = Buffer.from(await response.arrayBuffer());
    const digest = crypto.createHash('sha256').update(archive).digest('hex');
    if (digest !== SHA256) throw new Error('Python download checksum mismatch');
    const archivePath = path.join(temporary, 'python.tar.gz');
    fs.writeFileSync(archivePath, archive);
    await tar.x({ file: archivePath, cwd: temporary, strict: true });
    const extracted = path.join(temporary, 'python');
    for (const relativePath of ['python.exe', 'Lib/venv/__init__.py', 'Lib/ensurepip/__init__.py']) {
      if (!fs.existsSync(path.join(extracted, relativePath))) throw new Error(`Bundled Python is missing ${relativePath}`);
    }
    fs.writeFileSync(path.join(extracted, '.song-python-version'), `${VERSION}\n${SHA256}\n`);
    fs.renameSync(extracted, destination);
    console.log(`[Python] Staged runtime at ${destination}`);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (require.main === module) {
  stagePython().catch(error => {
    console.error(`[Python] ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { stagePython };