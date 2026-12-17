import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const songDir = path.join(root, 'packages', 'song');
const releaseDir = path.join(root, 'bin', 'release', 'macos-arm64');
const { version } = JSON.parse(readFileSync(path.join(songDir, 'package.json'), 'utf8'));

function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: 'inherit', cwd: root, ...options });
}

function capture(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
}

function resolveIdentity(kind, policy, variable) {
  const output = capture('security', ['find-identity', '-v', '-p', policy]);
  const identities = [...output.matchAll(/([A-F0-9]{40}) "([^"]+)"/g)]
    .filter(([, , name]) => name.startsWith(`Developer ID ${kind}:`));
  const configured = process.env[variable];
  const matches = configured
    ? identities.filter(([, hash, name]) => configured === hash || configured === name)
    : identities;
  if (matches.length !== 1) {
    throw new Error(`Expected one valid Developer ID ${kind} identity. Check the Keychain or set ${variable}.`);
  }
  return matches[0][2];
}

function notarize(installer, credentials) {
  console.log('Submitting Song to the Apple notary service...');
  const result = JSON.parse(capture('xcrun', [
    'notarytool', 'submit', installer, ...credentials, '--wait', '--output-format', 'json'
  ]));
  console.log(`Apple notarization: ${result.status} (${result.id})`);
  if (result.status !== 'Accepted') {
    if (result.id) run('xcrun', ['notarytool', 'log', result.id, ...credentials]);
    throw new Error('Apple did not accept the Song installer.');
  }
  run('xcrun', ['stapler', 'staple', installer]);
  run('xcrun', ['stapler', 'validate', installer]);
}

function buildRelease() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('Run this release target with native arm64 Node.js on an Apple Silicon Mac.');
  }
  const appIdentity = resolveIdentity('Application', 'codesigning', 'MACOS_SIGNING_IDENTITY');
  const installerIdentity = resolveIdentity('Installer', 'basic', 'MACOS_INSTALLER_IDENTITY');
  if (appIdentity.split(' (').at(-1) !== installerIdentity.split(' (').at(-1)) {
    throw new Error('The app and installer signing identities must belong to the same Apple developer team.');
  }
  const credentials = ['--keychain-profile', process.env.MACOS_NOTARY_PROFILE || 'Cohira-App'];
  capture('xcrun', ['notarytool', 'history', ...credentials, '--output-format', 'json']);

  mkdirSync(releaseDir, { recursive: true });
  const staging = mkdtempSync(path.join(releaseDir, '.song-'));
  const installerName = `Song-${version}-macos-arm64.pkg`;
  try {
    run('pnpm', ['run', 'build:core']);
    run(process.execPath, [
      path.join(root, 'node_modules', '@electron-forge', 'cli', 'dist', 'electron-forge.js'),
      'package', '--platform=darwin', '--arch=arm64'
    ], {
      cwd: songDir,
      env: { ...process.env, SONG_PACKAGE_OUT_DIR: staging, SONG_RELEASE_SIGNING_IDENTITY: appIdentity }
    });
    const app = path.join(staging, 'Song-darwin-arm64', 'Song.app');
    const installer = path.join(staging, installerName);
    const executable = path.join(app, 'Contents', 'MacOS', 'Song');
    if (capture('lipo', ['-archs', executable]).trim() !== 'arm64') {
      throw new Error('Expected a native arm64-only Song executable.');
    }
    run('codesign', ['--verify', '--deep', '--strict', app]);
    run(process.execPath, ['scripts/smoke-packaged-song.mjs', app], { cwd: songDir });
    run('productbuild', ['--component', app, '/Applications', '--identifier', 'cohira.ai.song',
      '--version', version, '--sign', installerIdentity, installer]);
    notarize(installer, credentials);
    run('pkgutil', ['--check-signature', installer]);
    run('spctl', ['--assess', '--type', 'install', '--verbose=2', installer]);
    const output = path.join(releaseDir, installerName);
    renameSync(installer, output);
    console.log(`Signed and notarized installer: ${output}`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

try {
  buildRelease();
} catch (error) {
  console.error(error.stderr?.toString().trim() || error.message);
  process.exitCode = 1;
}
