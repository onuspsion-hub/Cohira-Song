#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '..');
const platformKey = `${process.platform}-${process.arch}`;
const binaryName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
const destinationDir = path.join(repoRoot, 'bundled-tools', 'llama.cpp', platformKey);
const destination = path.join(destinationDir, binaryName);

function expandHome(value) {
  if (!value || typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function resolveSource() {
  const explicit = process.argv[2] || process.env.LLAMA_SERVER_PATH || '';
  if (explicit) return expandHome(explicit);

  const result = spawnSync('/bin/sh', ['-lc', 'command -v llama-server'], {
    encoding: 'utf8'
  });
  if (result.status === 0) {
    return (result.stdout || '').trim().split('\n')[0] || '';
  }

  return '';
}

const source = resolveSource();
if (!source || !fs.existsSync(source)) {
  console.error('Could not find llama-server. Pass a path or set LLAMA_SERVER_PATH.');
  console.error('Example: npm run stage:llama -- /opt/homebrew/bin/llama-server');
  process.exit(1);
}

fs.mkdirSync(destinationDir, { recursive: true });
fs.copyFileSync(source, destination);
if (process.platform !== 'win32') {
  fs.chmodSync(destination, 0o755);
}

console.log(`Staged llama-server for ${platformKey}: ${destination}`);
