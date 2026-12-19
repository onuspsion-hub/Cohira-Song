# Cohira Song

Song is an Electron desktop app for AI chat, local inference, document retrieval, and tool integrations.

This repository contains the app in `packages/song` and its internal libraries in `packages/llm-core` and `packages/tool-core`. All three packages build from this checkout. External tools can be installed separately through Song.

## Development

Use Node.js 22.13 or later and pnpm 11.16.0.

```sh
pnpm install --frozen-lockfile
pnpm start
```

Run `pnpm build` to compile the libraries and `pnpm test` to test the workspace. On macOS, use a canonical temporary directory if a test compares paths under `/var` and `/private/var`.

## Packaging

Run `pnpm package` on the target platform. On Apple Silicon, `pnpm package:mac` produces `bin/Song-darwin-arm64/Song.app` and runs the packaged app smoke test. Platform-specific scripts are also available for Linux x64 and Windows x64.

On Windows, `pnpm make:win64` builds a native WiX MSI under `bin/make/wix/x64/`. The build requires WiX Toolset v3 (`candle.exe` and `light.exe`) on `PATH`.

For a distributable Apple Silicon installer, run `pnpm package:macos-arm64` on an Apple Silicon Mac with Xcode's command-line tools. The target signs Song with a Developer ID Application identity, signs the installer with a Developer ID Installer identity, and submits the installer to Apple for notarization. The verified and stapled installer is written to `bin/release/macos-arm64/`.

Both signing identities and their private keys must be available in the Keychain. When the Keychain contains multiple matching identities, set `MACOS_SIGNING_IDENTITY` and `MACOS_INSTALLER_IDENTITY` to the desired certificate names or fingerprints. The target uses the `Cohira-App` notarytool Keychain profile by default. Set `MACOS_NOTARY_PROFILE` to use another profile.

Packaged Song downloads and verifies its pinned Codex CLI the first time Codex is selected. The first setup requires access to `registry.npmjs.org`. Song caches the platform-specific CLI in its user-data directory and reuses it on subsequent runs.

See the [Song documentation](packages/song/docs/README.md) and [RPC tool guide](SONG-RPC-TOOL-GUIDE.md).
