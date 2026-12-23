const path = require('path');
const { utils: { fromBuildIdentifier } } = require('@electron-forge/core');

const topLevelBinDir = process.env.SONG_PACKAGE_OUT_DIR
  ? path.resolve(process.env.SONG_PACKAGE_OUT_DIR)
  : path.resolve(__dirname, '..', '..', 'bin');
const workspaceRoot = path.resolve(__dirname, '..', '..');
const releaseSigningIdentity = process.env.SONG_RELEASE_SIGNING_IDENTITY;

function ensureNestedDependency(parentPackageName, dependencyName) {
  const fs = require('fs');
  const parentPackageDir = path.dirname(require.resolve(`${parentPackageName}/package.json`, { paths: [__dirname] }));
  const dependencyDir = path.dirname(require.resolve(`${dependencyName}/package.json`, { paths: [__dirname] }));
  const nestedDependency = path.join(parentPackageDir, 'node_modules', dependencyName);

  if (fs.existsSync(nestedDependency)) {
    if (process.platform !== 'win32' || !fs.lstatSync(nestedDependency).isSymbolicLink()) return;
    fs.rmSync(nestedDependency, { recursive: true, force: true });
  }

  fs.mkdirSync(path.dirname(nestedDependency), { recursive: true });
  if (process.platform === 'win32') {
    fs.cpSync(dependencyDir, nestedDependency, { recursive: true, dereference: true });
    return;
  }
  const relativeTarget = path.relative(path.dirname(nestedDependency), dependencyDir);
  fs.symlinkSync(relativeTarget, nestedDependency, 'junction');
}

function materializeWorkspaceDependency(packageName) {
  const fs = require('fs');
  const packageDirectoryName = packageName.split('/').pop();
  const source = path.join(workspaceRoot, 'packages', packageDirectoryName);
  const destination = packageDestination(path.join(__dirname, 'node_modules'), packageName);

  if (!fs.existsSync(source)) return;
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, {
    recursive: true,
    dereference: true,
    filter: (sourcePath) => !sourcePath.includes(`${path.sep}node_modules${path.sep}`)
  });
}

function ensureVscodeSqliteBinary() {
  const fs = require('fs');
  const relativeBinary = path.join('@vscode', 'sqlite3', 'build', 'Release', 'vscode-sqlite3.node');
  const destination = path.join(__dirname, 'node_modules', relativeBinary);
  const candidates = [
    destination,
    path.join(workspaceRoot, 'node_modules', relativeBinary)
  ];
  const source = candidates.find(candidate => fs.existsSync(candidate));

  if (!source) {
    throw new Error(
      '@vscode/sqlite3 native binary is missing. Run pnpm install on Windows before packaging Song.'
    );
  }
  if (source !== destination) {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
  }
}

function readPackageMetadata(packageRoot) {
  const fs = require('fs');
  return JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
}

function findPackageRootFromResolved(resolvedPath, packageName) {
  const fs = require('fs');
  let current = fs.statSync(resolvedPath).isDirectory() ? resolvedPath : path.dirname(resolvedPath);

  while (current !== path.dirname(current)) {
    if (fs.existsSync(path.join(current, 'package.json')) &&
        readPackageMetadata(current).name === packageName) {
      return current;
    }
    current = path.dirname(current);
  }

  throw new Error(`Could not find package root for ${resolvedPath}`);
}

function packageJsonPathForNodeModules(nodeModulesRoot, packageName) {
  const parts = packageName.split('/');
  if (packageName.startsWith('@')) {
    return path.join(nodeModulesRoot, parts[0], parts[1], 'package.json');
  }
  return path.join(nodeModulesRoot, packageName, 'package.json');
}

function resolvePackageRoot(packageName) {
  const fs = require('fs');
  const searchRoots = [__dirname, workspaceRoot];

  for (const searchRoot of searchRoots) {
    const directPackageJson = packageJsonPathForNodeModules(path.join(searchRoot, 'node_modules'), packageName);
    if (fs.existsSync(directPackageJson)) {
      return path.dirname(directPackageJson);
    }

    try {
      return findPackageRootFromResolved(require.resolve(packageName, { paths: [searchRoot] }), packageName);
    } catch (error) {
      // Keep checking other roots.
    }
  }

  throw new Error(`Unable to resolve runtime package ${packageName}`);
}

function packageDestination(destinationNodeModules, packageName) {
  const parts = packageName.split('/');
  if (packageName.startsWith('@')) {
    return path.join(destinationNodeModules, parts[0], parts[1]);
  }
  return path.join(destinationNodeModules, packageName);
}

function copyRuntimeDependency(packageName, destinationNodeModules, seen = new Set()) {
  const fs = require('fs');
  if (packageName === '@openai/codex' || packageName.startsWith('@openai/codex-') && packageName !== '@openai/codex-sdk') return;
  if (seen.has(packageName)) return;
  seen.add(packageName);

  const sourceRoot = fs.realpathSync(resolvePackageRoot(packageName));
  const metadata = readPackageMetadata(sourceRoot);
  const resolvedPackageName = metadata.name || packageName;
  const destination = packageDestination(destinationNodeModules, resolvedPackageName);

  try {
    if (fs.lstatSync(destination).isSymbolicLink()) {
      fs.unlinkSync(destination);
    } else {
      fs.rmSync(destination, { recursive: true, force: true });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(sourceRoot, destination, {
    recursive: true,
    dereference: true,
    filter: (sourcePath) => {
      const relative = path.relative(sourceRoot, sourcePath).split(path.sep).join('/');
      if (packageName === '@vscode/sqlite3') {
        if (/^(deps|src|node_modules)(\/|$)/.test(relative) || relative === 'binding.gyp') return false;
        if (relative.startsWith('build/') &&
            relative !== 'build/Release' &&
            relative !== 'build/Release/vscode-sqlite3.node') return false;
      }
      if (packageName === 'pdf-parse' && /^lib\/pdf\.js\/v/.test(relative) &&
          !/^lib\/pdf\.js\/v1\.10\.100(\/|$)/.test(relative)) return false;
      const normalized = path.normalize(sourcePath);
      return !normalized.includes(`${path.sep}.git${path.sep}`) &&
        !normalized.includes(`${path.sep}node_modules${path.sep}.cache${path.sep}`);
    }
  });

  const dependencyNames = Object.keys({
    ...(metadata.dependencies || {}),
    ...(metadata.optionalDependencies || {})
  });

  for (const dependencyName of dependencyNames) {
    try {
      copyRuntimeDependency(dependencyName, destinationNodeModules, seen);
    } catch (error) {
      if (!metadata.optionalDependencies || !Object.prototype.hasOwnProperty.call(metadata.optionalDependencies, dependencyName)) {
        throw error;
      }
      console.warn(`[ForgeHook] Optional dependency ${dependencyName} was not packaged: ${error.message}`);
    }
  }
}

function findPackagedAppRoot(outDir) {
  const fs = require('fs');
  const macAppRoot = path.join(outDir, 'Song.app', 'Contents', 'Resources', 'app');
  if (fs.existsSync(path.join(macAppRoot, 'package.json'))) {
    return macAppRoot;
  }

  const directAppRoot = path.join(outDir, 'resources', 'app');
  if (fs.existsSync(path.join(directAppRoot, 'package.json'))) {
    return directAppRoot;
  }

  if (fs.existsSync(path.join(outDir, 'package.json'))) {
    return outDir;
  }

  throw new Error(`Could not find packaged app root under ${outDir}`);
}

function materializeRuntimeDependencies(appRoot) {
  const fs = require('fs');
  const appPackage = readPackageMetadata(appRoot);
  const destinationNodeModules = path.join(appRoot, 'node_modules');
  fs.mkdirSync(destinationNodeModules, { recursive: true });

  for (const dependencyName of Object.keys(appPackage.dependencies || {})) {
    copyRuntimeDependency(dependencyName, destinationNodeModules);
  }
}

function resolveForgeOutputDirectory(outputPath) {
  if (typeof outputPath === 'string') return outputPath;
  if (Array.isArray(outputPath?.outputPaths) && outputPath.outputPaths[0]) {
    return outputPath.outputPaths[0];
  }
  if (outputPath?.outputPath) return outputPath.outputPath;
  return null;
}

module.exports = {
  outDir: topLevelBinDir,
  packagerConfig: {
    name: 'Song',
    executableName: 'Song',
    appBundleId: fromBuildIdentifier({
      darwin: 'cohira.ai.song',
      linux: 'cohira.ai.song',
      win32: 'cohira.ai.song'
    }),
    appCopyright: 'Copyright © 2026 Song Project',
    icon: './build-resources/icon',
    prune: false,
    asar: false,
    extraResource: [
      'bundled-tools'
    ],
    // macOS specific signing settings
    osxSign: {
      hardenedRuntime: true,
      gatekeeperAssess: false,
      entitlements: 'build-resources/entitlements.mac.plist',
      'entitlements-inherit': 'build-resources/entitlements.mac.plist',
      ...(releaseSigningIdentity && {
        identity: releaseSigningIdentity,
        continueOnError: false,
        preAutoEntitlements: false,
        optionsForFile: () => ({
          entitlements: path.join(__dirname, 'build-resources', 'entitlements.mac.plist')
        })
      })
    },
    ignore: [
      /\/node_modules\/@openai\/codex(?:\/(?:.*)|-(?:darwin|linux|win32)-[^/]+(?:\/.*)?)?$/,
      // Local dev state and logs never ship — on any build, signed or not.
      /^\/(?:storage|src\/main\/logs)(?:\/|$)/,
      /\.log$/,
      /\/\.env(?:\.[^/]+)?$/,
      /\/\.cache$/,
      /^\/build-resources\/installer-(?:background|banner)\.bmp$/,
      // Drop docs from the package, EXCEPT the default system prompt: the app
      // reads docs/SYSTEM_PROMPT.md at runtime (src/main/systemPrompt.js) and
      // silently falls back to a one-line stub if it is missing.
      /^\/(?!docs\/SYSTEM_PROMPT\.md$).*\.md$/,
      // Smoke-test scripts are not runtime code.
      /^\/src\/main\/test_[^/]+\.js$/,
      /\/(test|__tests__|tests|powered-test|example|examples)\//,
      /\/(jest|jest\.config|eslint|\.eslintrc|\.gitignore|\.travis\.yml|\.npmignore|tsconfig)\.js.*/,
      /\.map$/,
      /\.ts$/,
      /\.tsx$/,
      /\.less$/,
      /\.scss$/
    ]
  },
  // @vscode/sqlite3 uses Node-API, so its platform binary is ABI-stable and
  // does not need to be rebuilt for Electron. Rebuilding would unnecessarily
  // require a local C++ compiler toolchain.
  rebuildConfig: { onlyModules: [] },
  hooks: {
    prePackage: async (_forgeConfig, platform, arch) => {
      await require('./scripts/stage-python').stagePython(platform, arch);
      // electron-packager's dependency walker does not always follow pnpm's hoisted
      // layout for native packages, even though Node can resolve these modules.
      ensureNestedDependency('@vscode/sqlite3', 'node-addon-api');
      ensureNestedDependency('@vscode/sqlite3', 'tar');
      ensureVscodeSqliteBinary();
      materializeWorkspaceDependency('@song-swarm/llm-core');
      materializeWorkspaceDependency('@song-swarm/tool-core');
    },
    packageAfterCopy: async (_forgeConfig, buildPath) => {
      materializeRuntimeDependencies(buildPath);
      console.log(`[ForgeHook] Runtime dependencies prepared for native rebuild in ${buildPath}`);
    },
    postPackage: async (forgeConfig, outputPath) => {
      const outDir = resolveForgeOutputDirectory(outputPath);
      if (!outDir) {
        console.warn('[ForgeHook] Could not determine packaged output path');
        return;
      }
      const appRoot = findPackagedAppRoot(outDir);
      console.log(`[ForgeHook] Runtime dependencies packaged into ${appRoot}`);

      // Toolbox removed - no bundled tools to clean up
      // Tools are now installed to user plugins directory only
      console.log('[ForgeHook] Skipping toolbox cleanup - toolbox removed');
    }
  },
  makers: [
    // Windows
    {
      name: '@electron-forge/maker-wix',
      config: {
        name: 'Song',
        description: 'Cohira Song - Universal Shell for AI-assisted tools',
        manufacturer: 'Cohira',
        appUserModelId: 'ai.cohira.song',
        icon: './build-resources/icon.ico',
        arch: 'x64',
        upgradeCode: '10D1C88B-01C2-4E3E-9BF5-65EC9F9ABE33',
        shortcutFolderName: 'Cohira',
        defaultInstallMode: 'perUser',
        ui: {
          chooseDirectory: true,
          images: {
            background: path.join(__dirname, 'build-resources', 'installer-background.bmp'),
            banner: path.join(__dirname, 'build-resources', 'installer-banner.bmp')
          }
        },
        lightSwitches: ['-sice:ICE38', '-sice:ICE64'],
        features: {
          autoUpdate: false,
          autoLaunch: false
        },
        beforeCreate: (creator) => {
          creator.wixTemplate = creator.wixTemplate
            .replace(
              'InstallScope="{{PackageScope}}"/>',
              'InstallScope="{{PackageScope}}" InstallPrivileges="limited"/>'
            )
            .replace(
              '<Directory Id="{{ProgramFilesFolder}}">',
              '<Directory Id="LocalAppDataFolder">'
            )
            .replace('{{ApplicationName}} (Machine - MSI)', '{{ApplicationName}}')
            .replace('{{ApplicationName}} (Machine)', '{{ApplicationName}}')
            .replace('{{ApplicationName}} (User - MSI)', '{{ApplicationName}}')
            .replace('{{ApplicationName}} (User)', '{{ApplicationName}}');
        }
      }
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['win32']
    },
    // macOS
    {
      name: '@electron-forge/maker-dmg',
      platforms: ['darwin'],
      config: {
        name: 'Song',
        icon: './build-resources/icon.png'
      }
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin']
    },
    // Linux
    {
      name: '@electron-forge/maker-deb',
      platforms: ['linux'],
      config: {
        options: {
          name: 'song',
          bin: 'Song',
          productName: 'Song',
          maintainer: 'Song Project <song@cohira.ai>',
          homepage: 'https://cohira.ai',
          icon: './build-resources/icon.png',
          categories: ['Development'],
          description: 'Song is a universal shell that integrates AI-powered tools into a cohesive workspace.',
          synopsis: 'Universal Shell for AI-assisted tools'
        }
      }
    },
    {
      name: '@electron-forge/maker-rpm',
      platforms: ['linux'],
      config: {
        options: {
          name: 'song',
          bin: 'Song',
          productName: 'Song',
          homepage: 'https://cohira.ai',
          icon: './build-resources/icon.png',
          categories: ['Development'],
          description: 'Song is a universal shell that integrates AI-powered tools into a cohesive workspace.',
          synopsis: 'Universal Shell for AI-assisted tools'
        }
      }
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['linux']
    }
  ],
  plugins: []
};
