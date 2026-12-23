#!/usr/bin/env node
import fs from 'node:fs';
import module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(packageDir, '..', '..');

function defaultTargetPath() {
  if (process.platform === 'darwin') {
    return path.join(repoRoot, 'bin', `Song-darwin-${process.arch}`, 'Song.app');
  }
  if (process.platform === 'win32') {
    return path.join(repoRoot, 'bin', 'Song-win32-x64');
  }
  return path.join(repoRoot, 'bin', `Song-linux-${os.arch() === 'arm64' ? 'arm64' : 'x64'}`);
}

function findAppRoot(targetPath) {
  const candidates = [
    path.join(targetPath, 'Contents', 'Resources', 'app'),
    path.join(targetPath, 'resources', 'app'),
    targetPath
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
  }

  throw new Error(`Could not find packaged app root under ${targetPath}`);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function assertExists(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} is missing: ${filePath}`);
  }
}

const targetPath = path.resolve(process.argv[2] || defaultTargetPath());
const appRoot = findAppRoot(targetPath);
const packageJsonPath = path.join(appRoot, 'package.json');
const packageJson = readJson(packageJsonPath);
const requireFromApp = createRequire(packageJsonPath);
const missingDependencies = [];
const builtinModules = new Set([...module.builtinModules, ...module.builtinModules.map((name) => `node:${name}`)]);

assertExists(path.join(appRoot, packageJson.main || 'src/main/main.js'), 'Main process entry');

for (const dependencyName of Object.keys(packageJson.dependencies || {})) {
  const packageJsonCandidate = dependencyName.startsWith('@')
    ? path.join(appRoot, 'node_modules', ...dependencyName.split('/'), 'package.json')
    : path.join(appRoot, 'node_modules', dependencyName, 'package.json');
  if (!fs.existsSync(packageJsonCandidate)) {
    missingDependencies.push(`${dependencyName}: package.json is missing`);
  } else if (readJson(packageJsonCandidate).name !== dependencyName) {
    missingDependencies.push(`${dependencyName}: package.json is not the package root`);
  }
}

function walkJavaScriptFiles(root) {
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const absolutePath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkJavaScriptFiles(absolutePath));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(absolutePath);
    }
  }
  return files;
}

function isPackageSpecifier(specifier) {
  return specifier &&
    !specifier.startsWith('.') &&
    !specifier.startsWith('/') &&
    !builtinModules.has(specifier) &&
    specifier !== 'electron';
}

const packageSpecifiers = new Set();
for (const filePath of walkJavaScriptFiles(path.join(appRoot, 'src', 'main'))) {
  const source = fs.readFileSync(filePath, 'utf8');
  for (const match of source.matchAll(/require\(['"]([^'"]+)['"]\)/g)) {
    if (isPackageSpecifier(match[1])) {
      packageSpecifiers.add(match[1]);
    }
  }
}

for (const specifier of packageSpecifiers) {
  try {
    requireFromApp.resolve(specifier);
  } catch (error) {
    missingDependencies.push(`${specifier}: ${error.message}`);
  }
}

const requiredFiles = [
  'node_modules/@vscode/sqlite3/build/Release/vscode-sqlite3.node',
  'node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js',
  'node_modules/@modelcontextprotocol/sdk/dist/cjs/client/sse.js',
  'node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js',
  'node_modules/@openai/codex-sdk/dist/index.js'
];

for (const relativePath of requiredFiles) {
  assertExists(path.join(appRoot, relativePath), relativePath);
}

// The default system prompt is read from docs/SYSTEM_PROMPT.md at runtime.
// The packager ignores *.md, so a missing file silently degrades every
// packaged build to the one-line fallback in src/main/systemPrompt.js.
const systemPromptPath = path.join(appRoot, 'docs', 'SYSTEM_PROMPT.md');
assertExists(systemPromptPath, 'Default system prompt (docs/SYSTEM_PROMPT.md)');
if (fs.statSync(systemPromptPath).size < 200) {
  throw new Error('Packaged default system prompt is unexpectedly small: ' + systemPromptPath);
}

const modules = path.join(appRoot, 'node_modules');
if (fs.readdirSync(path.join(modules, '@openai')).some(name =>
  name === 'codex' || /^codex-(darwin|linux|win32)-/.test(name)
)) {
  throw new Error('Packaged Song contains the optional Codex CLI.');
}
const sqlite = path.join(modules, '@vscode', 'sqlite3');
const pdfVersions = path.join(modules, 'pdf-parse', 'lib', 'pdf.js');
if (fs.existsSync(path.join(sqlite, 'build', 'Release', 'obj.target')) ||
    fs.existsSync(path.join(sqlite, 'deps')) ||
    fs.readdirSync(pdfVersions).filter(name => /^v\d/.test(name)).join() !== 'v1.10.100') {
  throw new Error('Packaged Song contains unused SQLite or PDF.js files.');
}

function targetPlatform(target) {
  const base = path.basename(target);
  if (target.endsWith('.app') || base.includes('darwin-')) return 'darwin';
  if (base.includes('win32-') || target.endsWith('.exe')) return 'win32';
  if (base.includes('linux-')) return 'linux';
  return process.platform;
}

function packagedExecutable(target) {
  const platform = targetPlatform(target);
  if (platform === 'darwin') {
    return path.join(target, 'Contents', 'MacOS', 'Song');
  }
  if (platform === 'win32') {
    return path.join(target, 'Song.exe');
  }
  return path.join(target, 'Song');
}

function runNativeLaunchSmoke(target) {
  if (targetPlatform(target) !== process.platform) {
    console.log(`[smoke] Skipping launch smoke for ${targetPlatform(target)} on ${process.platform}`);
    return;
  }

  const executable = packagedExecutable(target);
  assertExists(executable, 'Packaged executable');
  const smokeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'song-packaged-smoke-'));
  try {
    const result = spawnSync(executable, [], {
      env: {
        ...process.env,
        LOG_DIR: path.join(smokeDir, 'logs'),
        SONG_PACKAGED_SMOKE_TEST: smokeDir
      },
      encoding: 'utf8',
      timeout: 180000,
      windowsHide: true
    });

    if (result.error) throw result.error;
    if (result.status !== 0 || !fs.existsSync(path.join(smokeDir, 'ready'))) {
      const logPath = path.join(smokeDir, 'logs', 'app.log');
      const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').slice(-10000) : '';
      throw new Error(`Packaged Song launch smoke failed with exit ${result.status}\n${result.stderr || result.stdout || ''}\n${log}`);
    }

    console.log('[smoke] Packaged Song main window loaded successfully');
  } finally {
    fs.rmSync(smokeDir, { recursive: true, force: true });
  }
}

if (missingDependencies.length > 0) {
  throw new Error(`Packaged Song is missing runtime dependencies:\n${missingDependencies.join('\n')}`);
}

if (targetPlatform(targetPath) === 'win32') {
  assertExists(path.join(path.dirname(appRoot), 'bundled-tools', 'python', 'win32-x64', 'python.exe'), 'Bundled Windows Python');
}

console.log(`[smoke] Packaged Song dependencies resolved from ${appRoot}`);
runNativeLaunchSmoke(targetPath);
