#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
install_hook.py — verify pymeshlab is importable after dependency install.

SONG runs this with the shared-venv Python right after `pip install` of
requirements.txt. It writes `song-env.json` with the resolved pymeshlab version
so the manifest can show what got installed. A non-zero exit fails the install.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    tool_dir = Path(argv[0]).resolve() if argv else Path(__file__).resolve().parent

    try:
        import pymeshlab as ml
    except Exception as exc:
        print(f"[meshlab install] pymeshlab not importable: {exc}", file=sys.stderr)
        print("[meshlab install] Try: pip install pymeshlab numpy", file=sys.stderr)
        return 1

    try:
        import numpy as np
        numpy_version = np.__version__
    except Exception:
        numpy_version = "unknown"

    version = getattr(ml, "__version__", None)
    if version is None:
        try:
            ms = ml.MeshSet()
            ms.create_sphere()
            version = "ok"
        except Exception as exc:
            print(f"[meshlab install] pymeshlab is importable but not usable: {exc}",
                  file=sys.stderr)
            return 1

    env = {
        "MESHLAB_PYMESHLAB_VERSION": str(version),
        "MESHLAB_NUMPY_VERSION": str(numpy_version),
    }
    try:
        (tool_dir / "song-env.json").write_text(json.dumps(env, indent=2))
    except Exception as exc:
        print(f"[meshlab install] could not write song-env.json: {exc}", file=sys.stderr)

    print(f"[meshlab install] pymeshlab {version}, numpy {numpy_version} — OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
