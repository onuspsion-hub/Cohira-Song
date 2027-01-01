# -*- coding: utf-8 -*-
"""
openshot_env.py — locate the OpenShot installation (bindings, assets, GUI exe).

OpenShot is a separately-installed application. This module resolves:

  * the `openshot` libopenshot Python bindings (SWIG module),
  * the `openshot_qt` package directory (profile/title/transition assets and
    `PATH_OPENSHOT_INSTALL`),
  * the `openshot-qt` GUI executable.

Resolution order for every path is: explicit environment variable (injected by
SONG from `song-env.json`, written by install_hook.py) -> OS defaults ->
`shutil.which`.
"""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path
from typing import Optional

# ── Candidate directories (Linux defaults + common installs) ───────────────

_LINUX_BINDINGS_DIRS = (
    "/usr/lib/python3/dist-packages",
    "/usr/local/lib/python3/dist-packages",
    "/usr/lib/python3.12/dist-packages",
    "/usr/lib/python3.11/dist-packages",
)
_USER_BINDINGS_DIRS = (
    str(Path.home() / ".local/lib/python3/dist-packages"),
    str(Path.home() / ".local/lib/python3.12/site-packages"),
)

_OPENSHOT_QT_DIRS = (
    "/usr/lib/python3/dist-packages/openshot_qt",
    "/usr/local/lib/python3/dist-packages/openshot_qt",
    str(Path.home() / ".local/lib/python3/dist-packages/openshot_qt"),
    "/usr/share/openshot-qt",
    "/snap/openshot-qt/current/usr/lib/python3/dist-packages/openshot_qt",
)

_GUI_EXE_CANDIDATES = (
    "/usr/bin/openshot-qt",
    "/usr/local/bin/openshot-qt",
    "/snap/bin/openshot-qt",
    "/var/lib/flatpak/exports/bin/org.openshot.OpenShot",
    "/usr/bin/openshot",
)


def _env(name: str) -> str:
    value = os.environ.get(name, "")
    return value.strip() if isinstance(value, str) else ""


def _is_bindings_dir(directory: str) -> bool:
    return bool(directory) and (Path(directory) / "openshot.py").is_file()


def bindings_candidates() -> list:
    """Ordered candidate dirs that may contain the `openshot` bindings."""
    out = []
    for value in (_env("OPENSHOT_BINDINGS_PATH"), _env("OPENSHOT_QT_PATH")):
        if value:
            out.append(value)
    out.extend(_USER_BINDINGS_DIRS)
    out.extend(_LINUX_BINDINGS_DIRS)
    return out


def openshot_qt_path() -> Optional[str]:
    """Directory of the `openshot_qt` package (profile/title assets live here)."""
    explicit = _env("OPENSHOT_QT_PATH")
    if explicit and Path(explicit).is_dir():
        return explicit
    try:
        import openshot_qt  # type: ignore
        candidate = getattr(openshot_qt, "OPENSHOT_PATH", "") or os.path.dirname(openshot_qt.__file__)
        if candidate and Path(candidate).is_dir():
            return candidate
    except Exception:
        pass
    for candidate in _OPENSHOT_QT_DIRS:
        if Path(candidate).is_dir() and (Path(candidate) / "classes").is_dir():
            return candidate
    for base in bindings_candidates():
        candidate = str(Path(base) / "openshot_qt")
        if Path(candidate).is_dir() and (Path(candidate) / "classes").is_dir():
            return candidate
    return None


def profiles_dir() -> Optional[str]:
    for key in ("OPENSHOT_PROFILES_PATH",):
        explicit = _env(key)
        if explicit and Path(explicit).is_dir():
            return explicit
    root = openshot_qt_path()
    if root:
        candidate = Path(root) / "profiles"
        if candidate.is_dir():
            return str(candidate)
    return None


def titles_dir() -> Optional[str]:
    explicit = _env("OPENSHOT_TITLES_PATH")
    if explicit and Path(explicit).is_dir():
        return explicit
    root = openshot_qt_path()
    if root:
        candidate = Path(root) / "titles"
        if candidate.is_dir():
            return str(candidate)
    return None


def transitions_dir() -> Optional[str]:
    explicit = _env("OPENSHOT_TRANSITIONS_PATH")
    if explicit and Path(explicit).is_dir():
        return explicit
    root = openshot_qt_path()
    if root:
        candidate = Path(root) / "transitions" / "common"
        if candidate.is_dir():
            return str(candidate)
    return None


def gui_executable() -> Optional[str]:
    """Path to the openshot-qt executable, or None."""
    explicit = _env("OPENSHOT_QT_EXE")
    if explicit and Path(explicit).is_file():
        return explicit
    for name in ("openshot-qt", "openshot"):
        found = shutil.which(name)
        if found:
            return found
    for candidate in _GUI_EXE_CANDIDATES:
        if Path(candidate).is_file():
            return candidate
    return None


# ── Qt application (needed for SVG text / font rendering in headless mode) ──

_qt_app_instance = None


def ensure_qt_app():
    """Ensure a QGuiApplication exists before Qt renders SVG text or fonts.

    Without a QGuiApplication, `QtImageReader` loading an SVG containing
    `<text>` segfaults inside `QFontDatabase::findFont` (and QtTextReader /
    QFont calls fail or crash). In live GUI mode OpenShot's QApplication is
    already running and this is a no-op. In headless mode we create an
    offscreen QApplication on the calling thread and keep a strong reference
    so it is never garbage-collected.
    """
    global _qt_app_instance
    try:
        from PyQt5.QtCore import QCoreApplication
        existing = QCoreApplication.instance()
        if existing is not None:
            return existing
    except Exception:
        return None

    # Offscreen platform avoids needing an X server in headless workers.
    if not os.environ.get("DISPLAY") and not os.environ.get("WAYLAND_DISPLAY"):
        os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

    try:
        from PyQt5.QtWidgets import QApplication
        _qt_app_instance = QApplication.instance() or QApplication(["openshot-bridge"])
        _register_qt_atexit(_qt_app_instance)
        return _qt_app_instance
    except Exception:
        try:
            from PyQt5.QtGui import QGuiApplication
            _qt_app_instance = QGuiApplication.instance() or QGuiApplication(["openshot-bridge"])
            _register_qt_atexit(_qt_app_instance)
            return _qt_app_instance
        except Exception:
            return None


def _register_qt_atexit(app_obj) -> None:
    """Close our headless QApplication cleanly before Python finalizes."""
    import atexit

    def _cleanup():
        try:
            app_obj.closeAllWindows()
            app_obj.quit()
        except Exception:
            pass

    atexit.register(_cleanup)


# ── libopenshot bindings loader ────────────────────────────────────────────

_openshot_module = None


def ensure_openshot():
    """Import and return the `openshot` module, extending sys.path if needed.

    Raises ImportError (with a helpful message) when the bindings are absent.
    """
    global _openshot_module
    if _openshot_module is not None:
        ensure_qt_app()
        return _openshot_module

    ensure_qt_app()

    try:
        import openshot as module  # type: ignore
        _openshot_module = module
    except ImportError:
        for candidate in bindings_candidates():
            if _is_bindings_dir(candidate) and candidate not in sys.path:
                sys.path.append(candidate)
        import openshot as module  # type: ignore
        _openshot_module = module

    # libopenshot needs PATH_OPENSHOT_INSTALL for transitions/ and titles/.
    try:
        settings = module.Settings.Instance()
        qt_path = openshot_qt_path()
        if qt_path and not getattr(settings, "PATH_OPENSHOT_INSTALL", ""):
            settings.PATH_OPENSHOT_INSTALL = qt_path
    except Exception:
        pass

    return _openshot_module


def bindings_version() -> Optional[str]:
    """libopenshot version string, or None when unavailable."""
    try:
        return str(ensure_openshot().GetVersion())
    except Exception:
        return None


def describe() -> dict:
    """Report what is and is not available (used by check_dependencies)."""
    version = bindings_version()
    return {
        "libopenshot": version,
        "bindings_ok": version is not None,
        "openshot_qt_path": openshot_qt_path(),
        "profiles_dir": profiles_dir(),
        "titles_dir": titles_dir(),
        "transitions_dir": transitions_dir(),
        "gui_exe": gui_executable(),
    }
