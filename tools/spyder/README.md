# Spyder SONG Tool

Drive Spyder (the scientific Python IDE) from SONG via JSON-RPC 2.0.

## Architecture

```
┌─────────┐  JSON-RPC 2.0   ┌──────────────────────────────────┐
│  SONG   │ ───────────────→ │  Spyder (Qt app, native window) │
│ (model) │   HTTP :7333     │  ┌────────────────────────────┐  │
└─────────┘                  │  │  spyder_song_bridge plugin  │  │
                             │  │  (SpyderPluginV2 → HTTP)    │  │
                             │  └────────────┬───────────────┘  │
                             │               │ plugin API        │
                             │  editor / ipyconsole / vars /     │
                             │  debugger / profiler / explorer    │
                             └──────────────────────────────────┘
```

## How it works

1. **`app.py`** — launcher. Finds the Spyder executable cross-platform and
   launches it. The bridge plugin auto-starts inside Spyder.
2. **`spyder_song_bridge/`** — a `SpyderPluginV2` package. On `on_initialize`
   it starts a threaded HTTP JSON-RPC server. Every method call is marshalled
   to the Qt main thread (Spyder widgets are not thread-safe).
3. **`install_plugin.py`** — install hook. SONG runs this during `.songtool`
   install; it pip-installs the plugin into Spyder's runtime env so Spyder
   discovers it via the `spyder.plugins` entry-point group.

## Install

The plugin is installed automatically when the `.songtool` is installed. It
requires Spyder 6.x (conda-constructor installer or conda env).

## Actions

See `tooldocs/spyder_reference.md` for the full action reference.

## Files

| File | Purpose |
|------|---------|
| `app.py` | Launcher (finds + starts Spyder) |
| `install_plugin.py` | Install hook (pip-installs the plugin into Spyder's env) |
| `spyder_song_bridge/` | The Spyder plugin package |
| `spyder_song_bridge/__init__.py` | `SpyderPluginV2` + entry point |
| `spyder_song_bridge/http_server.py` | Threaded HTTP JSON-RPC server |
| `spyder_song_bridge/methods.py` | Action dispatcher |
| `bridge_context.json` | SONG manifest + system prompt |
| `manifest.json` | SONG tool manifest |
| `tooldocs/spyder_reference.md` | Action reference (auto-loaded into CodeView) |
