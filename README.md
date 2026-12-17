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

See the [Song documentation](packages/song/docs/README.md) and [RPC tool guide](SONG-RPC-TOOL-GUIDE.md).
