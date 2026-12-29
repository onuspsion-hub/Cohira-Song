# -*- coding: utf-8 -*-
"""
go2tv_methods.py — Go2TV casting wrappers for the SONG JSON-RPC bridge.

Wraps the `go2tv` CLI (https://github.com/alexballas/go2tv) so the model can
cast internet media (URLs) and local files to Smart TVs and Chromecast devices
on the local network.

Every wrapper returns a structured dict:
    {"success": bool, "result": any, "error": str or None}

A single unified entry point `go2tv.execute(action, params)` dispatches to these
wrappers, so SONG sees ONE tool instead of many individual methods.

go2tv is an external CLI process, so there is no GUI main-thread constraint —
subprocess calls are safe from the HTTP worker thread. Playback is a long-lived
subprocess that we track so it can be stopped on demand.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

# ── Playback state (shared with the launcher) ──
_lock = threading.Lock()
_active_process: Optional[subprocess.Popen] = None
_active_media: Optional[str] = None
_active_target: Optional[str] = None


def _find_go2tv() -> Optional[str]:
    """Locate the go2tv binary on PATH or in common locations."""
    env = os.environ.get("GO2TV_PATH")
    if env and Path(env).exists():
        return env

    # Common install locations (POSIX paths only exist on non-Windows).
    if sys.platform != "win32":
        candidates = [
            # Flatpak install (app.go2tv.go2tv) — newest, preferred.
            "/var/lib/flatpak/exports/bin/app.go2tv.go2tv",
            "/usr/local/bin/go2tv",
            "/usr/bin/go2tv",
            "/snap/bin/go2tv",
            "/opt/go2tv/go2tv",
        ]
        for p in candidates:
            if Path(p).exists():
                return p

    # Fall back to PATH lookup (shutil.which honours PATHEXT on Windows).
    for name in ("go2tv", "go2tv.exe"):
        found = shutil.which(name)
        if found:
            return found

    return None


def _run_go2tv(args: List[str], timeout: float = 30.0) -> Dict[str, Any]:
    """Run a short-lived go2tv command and capture its output."""
    binary = _find_go2tv()
    if not binary:
        return {
            "success": False,
            "error": (
                "go2tv binary not found. Install it (https://github.com/alexballas/go2tv) "
                "or set GO2TV_PATH to its location."
            ),
        }

    try:
        proc = subprocess.run(
            [binary] + args,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return {
            "success": proc.returncode == 0,
            "result": {
                "stdout": proc.stdout.strip(),
                "stderr": proc.stderr.strip(),
                "returncode": proc.returncode,
            },
            "error": None if proc.returncode == 0 else (proc.stderr.strip() or f"exit code {proc.returncode}"),
        }
    except subprocess.TimeoutExpired:
        return {"success": False, "error": f"go2tv command timed out after {timeout}s"}
    except FileNotFoundError:
        return {"success": False, "error": "go2tv binary not found on PATH"}
    except Exception as e:
        return {"success": False, "error": f"{type(e).__name__}: {e}"}


def _parse_device_list(stdout: str) -> List[Dict[str, str]]:
    """Parse `go2tv -l` output into a list of device dicts.

    go2tv prints lines like:
        • Living Room TV DLNA [http://192.168.1.100:8060/]
        • Chromecast Chromecast [http://192.168.1.50:8009]
    """
    devices: List[Dict[str, str]] = []
    for line in stdout.splitlines():
        line = line.strip()
        if not line or line.startswith("Scanning"):
            continue
        # Strip leading bullet
        line = re.sub(r"^[•*\-]\s*", "", line)
        # Extract URL in brackets
        m = re.search(r"\[(https?://[^\]]+)\]", line)
        url = m.group(1) if m else ""
        # Remaining text is the name/type
        name = re.sub(r"\s*\[https?://[^\]]+\]\s*$", "", line).strip()
        if url:
            devices.append({"name": name, "url": url})
    return devices


# ═══════════════════════════════════════════════════════════════════════════
# ACTIONS
# ═══════════════════════════════════════════════════════════════════════════

def _parse_device_json(stdout: str) -> Optional[List[Dict[str, str]]]:
    """Parse `go2tv -l -json` output (v3.0.0+). Returns None if not JSON."""
    text = stdout.strip()
    if not text.startswith("["):
        return None
    try:
        raw = json.loads(text)
    except ValueError:
        return None
    devices: List[Dict[str, str]] = []
    for d in raw:
        if not isinstance(d, dict):
            continue
        url = d.get("url") or ""
        if not url:
            continue
        devices.append({
            "name": d.get("name", ""),
            "url": url,
            "type": d.get("type", ""),
            "audio_only": bool(d.get("audio_only", False)),
        })
    return devices


def list_devices() -> Dict[str, Any]:
    """Discover Smart TVs and Chromecast devices on the network."""
    # `-json` is machine-readable and avoids the interactive TTY picker that
    # go2tv otherwise wants for `-l`. Older builds (2.x) don't have the flag,
    # so fall back to plain `-l` and scrape the bulleted output.
    res = _run_go2tv(["-l", "-json"], timeout=30.0)
    if res["success"]:
        devices = _parse_device_json(res["result"]["stdout"])
        if devices is not None:
            return {
                "success": True,
                "result": {"devices": devices, "count": len(devices)},
                "error": None,
            }

    res = _run_go2tv(["-l"], timeout=30.0)
    if not res["success"]:
        return res

    devices = _parse_device_list(res["result"]["stdout"])
    return {
        "success": True,
        "result": {"devices": devices, "count": len(devices)},
        "error": None,
    }


def play_url(url: str, target: Optional[str] = None, transcode: bool = False) -> Dict[str, Any]:
    """Cast an internet media URL to a device.

    Args:
        url: The media URL (http/https) to cast.
        target: Device URL (from list_devices). If omitted, the first device is used.
        transcode: Force transcoding with ffmpeg (for incompatible formats).
    """
    global _active_process, _active_media, _active_target

    if not url or not isinstance(url, str):
        return {"success": False, "error": "url is required"}

    binary = _find_go2tv()
    if not binary:
        return {
            "success": False,
            "error": "go2tv binary not found. Install it or set GO2TV_PATH.",
        }

    # Resolve target
    if not target:
        devices = list_devices()
        if not devices["success"] or not devices["result"]["devices"]:
            return {"success": False, "error": "No target specified and no devices found"}
        target = devices["result"]["devices"][0]["url"]

    args = ["-u", url, "-t", target]
    if transcode:
        args.append("-tc")

    # Stop any existing playback first
    stop()

    try:
        proc = subprocess.Popen(
            [binary] + args,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        with _lock:
            _active_process = proc
            _active_media = url
            _active_target = target
        return {
            "success": True,
            "result": {"url": url, "target": target, "transcode": transcode, "pid": proc.pid},
            "error": None,
        }
    except Exception as e:
        return {"success": False, "error": f"{type(e).__name__}: {e}"}


def play_file(path: str, target: Optional[str] = None, transcode: bool = False) -> Dict[str, Any]:
    """Cast a local media file to a device.

    Args:
        path: Absolute path to the local media file.
        target: Device URL (from list_devices). If omitted, the first device is used.
        transcode: Force transcoding with ffmpeg.
    """
    if not path or not isinstance(path, str):
        return {"success": False, "error": "path is required"}

    p = Path(path)
    if not p.exists():
        return {"success": False, "error": f"File not found: {path}"}

    return play_url(str(p.resolve()), target=target, transcode=transcode)


def stop() -> Dict[str, Any]:
    """Stop the current playback (terminate the go2tv process)."""
    global _active_process, _active_media, _active_target

    with _lock:
        proc = _active_process
        media = _active_media
        _active_process = None
        _active_media = None
        _active_target = None

    if proc is None:
        return {"success": True, "result": {"stopped": False, "reason": "no active playback"}, "error": None}

    try:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        return {"success": True, "result": {"stopped": True, "media": media}, "error": None}
    except Exception as e:
        return {"success": False, "error": f"{type(e).__name__}: {e}"}


def get_status() -> Dict[str, Any]:
    """Return the current playback state."""
    with _lock:
        proc = _active_process
        media = _active_media
        target = _active_target

    playing = proc is not None and proc.poll() is None
    return {
        "success": True,
        "result": {
            "playing": playing,
            "media": media,
            "target": target,
            "pid": proc.pid if proc else None,
        },
        "error": None,
    }


def get_version() -> Dict[str, Any]:
    """Return the go2tv binary version."""
    res = _run_go2tv(["-version"], timeout=10.0)
    if res["success"]:
        return {"success": True, "result": res["result"]["stdout"], "error": None}
    return res


# ═══════════════════════════════════════════════════════════════════════════
# UNIFIED ENTRY POINT
# ═══════════════════════════════════════════════════════════════════════════

_ALL_METHODS = None


def _get_all_methods_cached():
    """Return the full method table, building it once and caching."""
    global _ALL_METHODS
    if _ALL_METHODS is None:
        _ALL_METHODS = get_all_methods()
    return _ALL_METHODS


def execute(action, params=None):
    """Unified entry point for all Go2TV operations.

    This is the single method exposed to SONG. The LLM (or a human) calls it
    with an `action` name and a `params` dict, and it dispatches to the
    correct wrapper function.

    Args:
        action: The operation name, e.g. "list_devices", "play_url", "stop".
                May be given with or without the "go2tv." prefix.
        params: Optional dict of keyword arguments for the action.

    Returns:
        The result of the action, or a structured error dict.
    """
    if params is None:
        params = {}

    if not isinstance(action, str) or not action:
        return {
            "error": "Invalid action: must be a non-empty string",
            "hint": "Call go2tv.list_actions to see available operations",
        }

    action = action.strip()
    if action.startswith("go2tv."):
        action = action[len("go2tv."):]

    methods = _get_all_methods_cached()

    fn = methods.get("go2tv." + action)
    if fn is None:
        fn = methods.get(action)

    if fn is None:
        suggestions = [m[len("go2tv."):] for m in methods if m.startswith("go2tv.")]
        close = [s for s in suggestions if action in s or s in action][:5]
        hint = f"Unknown action '{action}'."
        if close:
            hint += f" Did you mean: {', '.join(close)}?"
        else:
            hint += " Call go2tv.list_actions to see all available operations."
        return {"error": f"Unknown action: {action}", "hint": hint}

    try:
        if isinstance(params, dict):
            return fn(**params)
        elif isinstance(params, (list, tuple)):
            return fn(*params)
        else:
            return fn(params)
    except TypeError as e:
        return {
            "error": f"Invalid parameters for '{action}': {e}",
            "hint": "Check the parameter names and types in the reference docs",
        }
    except Exception as e:
        return {
            "error": f"{type(e).__name__}: {e}",
            "action": action,
            "hint": "See go2tv_reference.md for correct usage",
        }


def list_actions():
    """Return a list of all available action names (without the 'go2tv.' prefix)."""
    methods = _get_all_methods_cached()
    return sorted(m[len("go2tv."):] for m in methods if m.startswith("go2tv."))


def get_all_methods():
    """Return a dict of {method_name: callable} for JSON-RPC registration."""
    return {
        "go2tv.list_devices": list_devices,
        "go2tv.play_url": play_url,
        "go2tv.play_file": play_file,
        "go2tv.stop": stop,
        "go2tv.get_status": get_status,
        "go2tv.get_version": get_version,
    }


def get_public_methods():
    """Return the public JSON-RPC method table exposed to SONG.

    This is intentionally a SINGLE method (`go2tv.execute`) plus a few
    meta/helper methods, so SONG shows ONE tool entry instead of many.
    """
    return {
        "go2tv.execute": execute,
        "go2tv.list_actions": list_actions,
    }
