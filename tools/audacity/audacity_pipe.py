"""
audacity_pipe.py — named-pipe client for Audacity's mod-script-pipe.

Audacity's scripting interface is a named pipe (NOT HTTP). This module is a
port of Audacity's own ``pipeclient.py`` (MIT, from audacity/scripts/piped-work/)
that:

  * resolves the per-OS pipe paths,
  * sends a newline-terminated command string to the ``.to`` pipe,
  * reads the response from the ``.from`` pipe,
  * keeps the pipe open across calls (Audacity's pipe is persistent).

Pipe paths (per Audacity's scripting docs):
  * Linux / macOS:  /tmp/audacity_script_pipe.to.<uid>  and  .from.<uid>
  * Windows:        \\\\.\\pipe\\ToSrvPipe  and  \\\\.\\pipe\\FromSrvPipe

Override with the AUDACITY_PIPE_TO / AUDACITY_PIPE_FROM environment variables
for non-standard installs.
"""

from __future__ import annotations

import os
import sys
import time
from typing import Optional

# ── errors ──────────────────────────────────────────────────────────────────

class PipeError(Exception):
    """Base class for pipe errors."""


class PipeNotFound(PipeError):
    """The pipe does not exist — Audacity is not running or mod-script-pipe is
    not enabled."""


class PipeTimeout(PipeError):
    """No response from Audacity within the timeout."""


# ── pipe path resolution ────────────────────────────────────────────────────

def _default_pipe_paths():
    """Return (to_path, from_path) for the current OS."""
    if sys.platform == "win32":
        return r"\\.\pipe\ToSrvPipe", r"\\.\pipe\FromSrvPipe"
    # Linux and macOS both use /tmp with the uid suffix.
    uid = os.getuid() if hasattr(os, "getuid") else 0
    return (
        f"/tmp/audacity_script_pipe.to.{uid}",
        f"/tmp/audacity_script_pipe.from.{uid}",
    )


def pipe_paths():
    """Resolve the (to, from) pipe paths, honoring env overrides."""
    to_path = os.environ.get("AUDACITY_PIPE_TO") or _default_pipe_paths()[0]
    from_path = os.environ.get("AUDACITY_PIPE_FROM") or _default_pipe_paths()[1]
    return to_path, from_path


# ── client ──────────────────────────────────────────────────────────────────

class AudacityPipe:
    """A persistent named-pipe client for Audacity.

    Usage::

        pipe = AudacityPipe()
        pipe.connect()
        reply = pipe.send("GetInfo:")
        pipe.close()
    """

    def __init__(self, to_path: Optional[str] = None, from_path: Optional[str] = None,
                 timeout: float = 10.0):
        self.to_path = to_path
        self.from_path = from_path
        self.timeout = timeout
        self._to = None
        self._from = None

    # -- lifecycle --

    def connect(self) -> "AudacityPipe":
        """Open both pipe ends. Raises PipeNotFound if the pipe is absent."""
        to_path, from_path = pipe_paths()
        self.to_path = self.to_path or to_path
        self.from_path = self.from_path or from_path

        if not os.path.exists(self.to_path):
            raise PipeNotFound(
                f"Audacity pipe not found at {self.to_path}. "
                "Is Audacity running with mod-script-pipe enabled? "
                "(Edit → Preferences → Modules → mod-script-pipe → Enabled, then restart.)"
            )

        # Open the "to" pipe for writing (blocking open — Audacity must be
        # reading). Open the "from" pipe for reading.
        self._to = open(self.to_path, "w", encoding="utf-8")
        self._from = open(self.from_path, "r", encoding="utf-8")
        return self

    def close(self) -> None:
        for f in (self._to, self._from):
            if f is not None:
                try:
                    f.close()
                except Exception:
                    pass
        self._to = None
        self._from = None

    def __enter__(self) -> "AudacityPipe":
        return self.connect()

    def __exit__(self, *exc) -> None:
        self.close()

    @property
    def is_connected(self) -> bool:
        return self._to is not None and self._from is not None

    # -- send --

    def send(self, command: str) -> str:
        """Send one command line and return the raw response text.

        The command is written to the ``.to`` pipe; Audacity replies on the
        ``.from`` pipe. Responses are plain text (often prefixed with
        ``BatchCommand finished: OK``) and must be parsed by the caller.
        """
        if not self.is_connected:
            self.connect()

        cmd = command.strip()
        if not cmd.endswith("\n"):
            cmd += "\n"

        self._to.write(cmd)
        self._to.flush()

        # Read the response. Audacity writes a response line (or several) back.
        # We read until we see the "BatchCommand finished" sentinel or hit the
        # timeout.
        deadline = time.time() + self.timeout
        chunks = []
        while time.time() < deadline:
            line = self._read_line(deadline)
            if line is None:
                break
            chunks.append(line)
            if "BatchCommand finished" in line:
                break
        return "".join(chunks)

    def _read_line(self, deadline: float) -> Optional[str]:
        """Read one line from the ``.from`` pipe, blocking up to the deadline.

        Uses a small busy-wait with select() so we can honor the timeout without
        blocking forever on a pipe that never responds.
        """
        import select

        remaining = deadline - time.time()
        if remaining <= 0:
            raise PipeTimeout("Timed out waiting for Audacity response.")

        # select() only works on sockets on Windows; for a pipe there we
        # fall back to a blocking read (Audacity answers promptly).
        if sys.platform == "win32":
            line = self._from.readline()
            return line if line != "" else None

        try:
            ready, _, _ = select.select([self._from], [], [], remaining)
        except (ValueError, OSError):
            return None
        if not ready:
            raise PipeTimeout("Timed out waiting for Audacity response.")

        line = self._from.readline()
        if line == "":
            return None  # EOF
        return line


# ── convenience ─────────────────────────────────────────────────────────────

def send_command(command: str, timeout: float = 10.0) -> str:
    """One-shot helper: connect, send, close. For simple callers/tests."""
    with AudacityPipe(timeout=timeout) as pipe:
        return pipe.send(command)
