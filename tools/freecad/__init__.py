"""
Song Bridge Workbench for FreeCAD — SONG JSON-RPC bridge.

A FreeCAD workbench that embeds the SONG JSON-RPC bridge for AI control.

Installation:
  Install the tool through SONG (drag the .songtool package onto the SONG
  window, or use the External Tools tab). SONG copies the tool into its
  plugins directory, runs install_hook.py to resolve the FreeCAD executable,
  and launches app.py with the bridge port injected.

Structure:
  __init__.py            — Package init
  InitGui.py             — GUI startup (FreeCAD calls this)
  freecad_methods.py     — FreeCAD API wrappers + unified execute dispatcher
  freecad_http_server.py — HTTP JSON-RPC 2.0 server (Qt main-thread marshaling)
  app.py                 — Launcher (SONG spawns this)
  install_hook.py        — Install-time FreeCAD path resolution
  bridge_context.json    — SONG plugin manifest (canonical)
  tooldocs/              — Auto-loaded documentation
"""

__version__ = "1.0.0"
__author__ = "Song Project"
__license__ = "MIT"
