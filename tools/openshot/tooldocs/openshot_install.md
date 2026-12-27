# OpenShot Install & Troubleshooting

## Requirements

- **OpenShot 3.x** (`openshot-qt`) and its **libopenshot Python bindings**
  (`openshot` SWIG module).
- **Python 3.12** on Linux — the system `openshot` bindings are built for the
  distro Python (3.12 on Ubuntu 24 / Mint 22); earlier/later interpreters
  cannot import them.
- `ffprobe` (from `ffmpeg`) is used for media probing when available.
- `xvfb-run` / `Xvfb` for headless GUI testing.

## Installing OpenShot (Linux)

```bash
sudo apt install openshot-qt python3-openshot
```

That installs:

| Piece | Typical location |
|---|---|
| Bindings | `/usr/lib/python3/dist-packages/openshot.py` |
| App package | `/usr/lib/python3/dist-packages/openshot_qt/` |
| GUI executable | `/usr/bin/openshot-qt` |
| Profiles / titles / transitions | `.../openshot_qt/profiles`, `titles`, `transitions/common` |

## Verify

```bash
/usr/bin/python3.12 -c "import openshot; print(openshot.GetVersion())"   # e.g. 0.3.2
openshot-qt --version                                                    # e.g. 3.1.1
```

## Installing the tool in SONG

1. Install the `.songtool` through SONG (drag onto the window, or External
   Tools tab). The install hook resolves the bindings dir, the `openshot_qt`
   assets dir, and the `openshot-qt` executable into `song-env.json`.
2. Launch the tool. **Live GUI mode is the default**: SONG starts OpenShot
   with the bridge injected inside its process, so you see the timeline and
   preview update as the AI edits.
3. Use `--headless` (or `OPENSHOT_HEADLESS=1`, or run with no display) for
   bulk/background work.

## Environment / overrides

| Variable | Purpose |
|---|---|
| `OPENSHOT_BINDINGS_PATH` | Dir containing `openshot.py` |
| `OPENSHOT_QT_PATH` | Dir of the `openshot_qt` package (assets) |
| `OPENSHOT_QT_EXE` | Path to the `openshot-qt` executable |
| `OPENSHOT_PROFILES_PATH` / `OPENSHOT_TITLES_PATH` / `OPENSHOT_TRANSITIONS_PATH` | Override asset dirs |
| `OPENSHOT_HEADLESS` | `1` forces headless mode |
| `PYTHONNOUSERSITE` | Set to `1` when a user-site PyQt5 shadows the system one |

## The two modes

- **Live GUI (default)** — `app.py` runs `openshot_gui_child.py`, which patches
  `OpenShotApp.gui()` to start the bridge in-process. Edits go through
  OpenShot's `app.updates`, so the window and undo/redo stay in sync. Playback
  actions (`play`/`pause`/`seek`/`undo`/`redo`) work here.
- **Headless** (`--headless` / `--no-gui` / `OPENSHOT_HEADLESS=1` / no display)
  — the bridge edits the `.osp` document model directly and renders with
  libopenshot. Use for bulk/batch work, CI, and background renders.

Heavy exports from a live session run in a short-lived `--headless --job` worker
so the user's window stays responsive.

## Troubleshooting

### `bindings_ok: false` in `check_dependencies`
The `openshot` module was not importable. Confirm the bindings exist
(`python3 -c "import openshot"` under /usr/bin/python3.12) and that the tool's
launcher is using Python 3.12. Set `OPENSHOT_BINDINGS_PATH` if OpenShot lives
in a non-standard location.

### "Cannot mix incompatible Qt library (5.15.18) with this library (5.15.13)"
Two PyQt5 installs are on the path (system + user site). The launcher sets
`PYTHONNOUSERSITE=1` for the GUI child; if you launch manually, export it:

```bash
PYTHONNOUSERSITE=1 xvfb-run -a openshot-qt
```

### "PATH_OPENSHOT_INSTALL/transitions could not be found"
libopenshot couldn't find its bundled SVGs. Set
`openshot.Settings.Instance().PATH_OPENSHOT_INSTALL` to the `openshot_qt`
package dir — the tool does this automatically when `OPENSHOT_QT_PATH` is set
(install hook writes it).

### Headless tests need Qt for titles
`QtTextReader` / `QtHtmlReader` / `QtImageReader` (titles) need a Qt platform;
run with `QT_QPA_PLATFORM=offscreen`.

### Live GUI doesn't attach
- Make sure a display is available (`DISPLAY`/`WAYLAND_DISPLAY`); otherwise the
  launcher falls back to headless automatically.
- Check `is_gui_connected` — `mode: "headless"` means the GUI child wasn't
  started or failed to import OpenShot.
- If the child fails, see its log output for the import error (usually a
  binding/path issue above).
