# Cohira Song

Song is a desktop app that puts an AI assistant next to the software you already use.
Chat on the left, a real application on the right — and the AI can actually drive it:
Blender, ComfyUI, Audacity, OBS, FreeCAD, a spreadsheet, your own scripts.

One window. No terminal required.

---

## Install

Download the installer for your computer from the
[Releases page](https://github.com/onuspsion-hub/Cohira-Song/releases/latest):

| Your computer | Download |
|---------------|----------|
| Windows (64-bit) | `Song.msi` |
| macOS (Apple Silicon) | `Song-0.2.0-macos-arm64.pkg` |
| Ubuntu / Debian | `song_0.2.0_amd64.deb` |
| Fedora / openSUSE | `song-0.2.0-1.x86_64.rpm` |
| Linux, any distro | `Song-linux-x64-0.2.0.zip` (unzip and run `Song`) |

## Get it working (3 steps)

1. **Open Song.**
2. **Pick a model.** Use the **Provider** and **Model** boxes at the top of the window.
   - Have a cloud account? Choose your provider (OpenAI, Anthropic, OpenRouter, …) and paste your API key.
   - Nothing listed? Click the **⚙** icon → **Models** tab → pick a provider → **Save**.
   - Want to run it locally? Install [Ollama](https://ollama.com) and choose **Ollama** — Song lists your local models automatically.
3. **Type a message** at the bottom and press Enter.

That's it. You have an AI chat with full access to your files, the web, and a code editor.

## Add a tool (optional)

Tools let the AI operate a real program — for example, build a 3D scene in Blender
or generate an image in ComfyUI.

Song does **not** preload tools. You download only the ones you'll use:

1. Open the [tools folder](https://github.com/onuspsion-hub/Cohira-Song/tree/main/tools).
2. Download the `.songtool` file you want (e.g. `blender.songtool`, `comfyui.songtool`).
3. In Song: **⚙** icon → **External Tools** tab → **Add Tool** → drop the file in.
4. Select the tool from the dropdown at the top of the window. The AI can now use it.

You can also just drag a `.songtool` file onto the Song window.

Available tools: `audacity` · `bambuddy` · `blender` · `codeview` · `comfyui` · `docsmith` ·
`freecad` · `go2tv` · `jupyter` · `libreoffice` · `mocapanything` · `monaco` · `obs` · `spyder` · `unreal`

Some tools need their host application installed first (Blender needs Blender, ComfyUI
needs ComfyUI, and so on). Each tool folder has a README explaining what it requires.

## What else it does

- **Chat with any model** — OpenAI, Anthropic, OpenRouter, Ollama, LM Studio, vLLM, and more.
- **Run models locally** — Song can download and run models on your own machine.
- **Ask about your documents** — drop in PDFs, Word files, or text, and the AI reads them.
- **Let the AI use your computer** — run commands, read and write files, search the web, edit code.
- **Multiple workspaces** — each one keeps its own model, documents, and conversation.
- **Sessions are saved** — close the app, come back later, the conversation is still there.

---

## For developers

This repository contains the app in `packages/song` and its internal libraries in
`packages/llm-core` and `packages/tool-core`. All three packages build from this checkout.

### Development

Use Node.js 22.13 or later and pnpm 11.16.0.

```sh
pnpm install --frozen-lockfile
pnpm start
```

Run `pnpm build` to compile the libraries and `pnpm test` to test the workspace.
On macOS, use a canonical temporary directory if a test compares paths under
`/var` and `/private/var`.

### Packaging

Run `pnpm package` on the target platform. On Apple Silicon, `pnpm package:mac` produces
`bin/Song-darwin-arm64/Song.app` and runs the packaged app smoke test. Platform-specific
scripts are also available for Linux x64 and Windows x64.

On Windows, `pnpm make:win64` builds a native WiX MSI under `bin/make/wix/x64/`. The build
requires WiX Toolset v3 (`candle.exe` and `light.exe`) on `PATH`.

For a distributable Apple Silicon installer, run `pnpm package:macos-arm64` on an Apple
Silicon Mac with Xcode's command-line tools. The target signs Song with a Developer ID
Application identity, signs the installer with a Developer ID Installer identity, and
submits the installer to Apple for notarization. The verified and stapled installer is
written to `bin/release/macos-arm64/`.

Both signing identities and their private keys must be available in the Keychain. When the
Keychain contains multiple matching identities, set `MACOS_SIGNING_IDENTITY` and
`MACOS_INSTALLER_IDENTITY` to the desired certificate names or fingerprints. The target
uses the `Cohira-App` notarytool Keychain profile by default. Set `MACOS_NOTARY_PROFILE` to
use another profile.

Packaged Song downloads and verifies its pinned Codex CLI the first time Codex is selected.
The first setup requires access to `registry.npmjs.org`. Song caches the platform-specific
CLI in its user-data directory and reuses it on subsequent runs.

### Writing a tool

Tools are separate processes that speak JSON-RPC 2.0 over HTTP and ship a
`bridge_context.json` manifest. See the [RPC tool guide](SONG-RPC-TOOL-GUIDE.md) and the
reference implementation in [`tools/`](tools).

### More documentation

- [Song documentation](packages/song/docs/README.md) — architecture, modules, configuration
- [RPC tool guide](SONG-RPC-TOOL-GUIDE.md) — how to build an external tool

## License

MIT — see [LICENSE](LICENSE).
