"""
unreal_methods.py — the unified action table for the Unreal Engine bridge.

Follows the SONG RPC tool convention: one `execute(action, params)` entry point
plus `list_actions()`. Actions fall into three groups:

  1. Interactive (Remote Execution) — run Python inside a live editor.
  2. Async jobs — slow work (lighting builds, headless runs) that runs in a
     background worker and reports completion via a WebSocket push.
  3. Headless — shell out to UnrealEditor-Cmd with -ExecutePythonScript for
     batch work with no live editor.

See tooldocs/unreal_reference.md for the full write-up.
"""

import os
import sys
import queue
import subprocess
import threading
import uuid
from pathlib import Path

from unreal_client import UnrealClientError, get_client
from unreal_mcp import UnrealMcpClient, McpError, get_client as get_mcp_client

# -- environment / config --------------------------------------------------

# Path to the UnrealEditor-Cmd binary (for headless -ExecutePythonScript runs).
# Resolved at install time into UE_EDITOR_CMD (song-env.json), or set it
# yourself. There is no sensible cross-platform default — the editor lives
# inside a source build or an engine install.
def _default_ue_editor_cmd():
    if sys.platform.startswith("win"):
        return r"C:\Program Files\Epic Games\UE_5.4\Engine\Binaries\Win64\UnrealEditor-Cmd.exe"
    if sys.platform == "darwin":
        return "/Users/Shared/Epic Games/UE_5.4/Engine/Binaries/Mac/UnrealEditor-Cmd"
    return "/opt/UnrealEngine/Engine/Binaries/Linux/UnrealEditor-Cmd"


UE_EDITOR_CMD = os.environ.get("UE_EDITOR_CMD") or _default_ue_editor_cmd()

# -- async job queue -------------------------------------------------------

_job_queue = queue.Queue()
_jobs = {}
_jobs_lock = threading.Lock()
_completion_callbacks = []


def _register_completion_callback(cb):
    _completion_callbacks.append(cb)


def _notify_completion(job_id, status, result):
    for cb in list(_completion_callbacks):
        try:
            cb(job_id, status, result)
        except Exception:
            pass


def _err(message, **extra):
    return {"error": message, **extra}


# -- interactive: remote execution ----------------------------------------

def check_connection():
    """Verify a live editor is reachable via Remote Execution. Call this first."""
    client = get_client()
    try:
        info = client.connect()
        return {"connected": True, **info}
    except UnrealClientError as e:
        return _err(str(e), hint=getattr(e, "hint", None))


def run_command(command, unattended=True, exec_mode="ExecuteFile"):
    """Run a Python command (string) inside the running editor and return its
    result. This is the universal escape hatch — any `unreal` Python API call
    works here. `exec_mode` is "ExecuteFile" (default), "ExecuteStatement", or
    "EvaluateStatement"."""
    client = get_client()
    try:
        return client.run_command(command, unattended=unattended, exec_mode=exec_mode)
    except UnrealClientError as e:
        return _err(str(e), hint=getattr(e, "hint", None))


def run_file(path, unattended=True):
    """Run a local Python file inside the running editor."""
    client = get_client()
    try:
        return client.run_file(path, unattended=unattended)
    except UnrealClientError as e:
        return _err(str(e), hint=getattr(e, "hint", None))


# -- interactive: typed conveniences --------------------------------------

def spawn_actor(actor_class, name=None, location=(0, 0, 0), rotation=(0, 0, 0)):
    """Spawn an actor of the given class (e.g. 'StaticMeshActor') at a location."""
    name_arg = f", name='{name}'" if name else ""
    code = (
        "import unreal\n"
        f"actor = unreal.EditorLevelLibrary.spawn_actor_from_class("
        f"unreal.{actor_class}, unreal.Vector({location[0]}, {location[1]}, {location[2]}), "
        f"unreal.Rotator({rotation[0]}, {rotation[1]}, {rotation[2]}){name_arg})\n"
        "print(actor.get_name() if actor else 'None')\n"
    )
    return run_command(code)


def import_asset(path, destination="/Game"):
    """Import an asset file into the content browser."""
    code = (
        "import unreal\n"
        f"tasks = unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks("
        f"[unreal.AssetImportTask(filename='{path}', destination_path='{destination}', "
        f"save=True, automated=True)])\n"
        "unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks(tasks)\n"
        "print('imported')\n"
    )
    return run_command(code)


def save_all():
    """Save all dirty assets and packages."""
    code = "import unreal\nunreal.EditorLoadingAndSavingUtils.save_dirty_packages(True, True)\nprint('saved')\n"
    return run_command(code)


# -- async: lighting build ------------------------------------------------

def build_lighting(timeout=3600):
    """Build lighting for the current level. This is SLOW — it runs as an async
    job and reports completion via the unreal.job_completed push."""
    return _enqueue_job("build_lighting", _run_lighting_build, timeout=timeout)


def _run_lighting_build():
    code = (
        "import unreal\n"
        "unreal.EditorLevelLibrary.build_lighting()\n"
        "print('lighting built')\n"
    )
    client = get_client()
    try:
        return client.run_command(code)
    except UnrealClientError as e:
        return _err(str(e))


# -- headless: -ExecutePythonScript ---------------------------------------

def run_headless(script_path, project=None, timeout=1800):
    """Run a Python script headlessly via UnrealEditor-Cmd -ExecutePythonScript.
    No live editor needed. `script_path` is a local .py file. Runs as an async
    job (headless runs can take minutes)."""
    if not Path(script_path).exists():
        return _err(f"Script not found: {script_path}")
    return _enqueue_job(
        "run_headless",
        _run_headless_job,
        script_path=script_path,
        project=project,
        timeout=timeout,
    )


def _run_headless_job(script_path, project=None):
    cmd = [UE_EDITOR_CMD]
    if project:
        cmd.append(project)
    cmd += ["-ExecutePythonScript", script_path, "-unattended", "-nop4", "-nosplash"]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=3600)
        return {
            "returncode": proc.returncode,
            "stdout": proc.stdout[-4000:],
            "stderr": proc.stderr[-4000:],
        }
    except subprocess.TimeoutExpired:
        return _err("Headless run timed out after 3600s.")
    except FileNotFoundError:
        return _err(
            f"UnrealEditor-Cmd not found at {UE_EDITOR_CMD}.",
            hint="Set UE_EDITOR_CMD to the path of your UnrealEditor-Cmd binary.",
        )


# -- async job machinery ---------------------------------------------------

def _enqueue_job(action, fn, timeout=300, **kwargs):
    job_id = str(uuid.uuid4())
    with _jobs_lock:
        position = _job_queue.qsize()
        _jobs[job_id] = {"status": "queued", "action": action, "result": None}
    _job_queue.put((job_id, fn, kwargs))
    return {"job_id": job_id, "status": "queued", "position": position}


def _worker():
    while True:
        item = _job_queue.get()
        if item is None:
            break
        job_id, fn, kwargs = item
        with _jobs_lock:
            if _jobs.get(job_id, {}).get("status") == "cancelled":
                _job_queue.task_done()
                continue
            _jobs[job_id]["status"] = "running"
        try:
            result = fn(**kwargs)
        except Exception as e:
            result = _err(str(e))
        is_err = isinstance(result, dict) and "error" in result
        status = "failed" if is_err else "completed"
        with _jobs_lock:
            _jobs[job_id]["status"] = status
            _jobs[job_id]["result"] = result
        _notify_completion(job_id, status, result)
        _job_queue.task_done()


_worker_thread = threading.Thread(target=_worker, daemon=True)
_worker_thread.start()


def get_job_status(job_id):
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'.", hint="Call list_jobs.")
        return {
            "job_id": job_id,
            "status": job["status"],
            "action": job.get("action"),
            "result": job.get("result"),
        }


def list_jobs():
    with _jobs_lock:
        return [
            {"job_id": jid, "status": j["status"], "action": j.get("action")}
            for jid, j in _jobs.items()
        ]


def cancel_job(job_id):
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'.", hint="Call list_jobs.")
        if job["status"] == "queued":
            job["status"] = "cancelled"
            return {"job_id": job_id, "status": "cancelled"}
        return _err(
            f"Job '{job_id}' is '{job['status']}' and cannot be cancelled.",
            hint="Only queued jobs can be cancelled.",
        )


# -- MCP (native editor toolset bridge) ------------------------------------

def mcp_check():
    """Verify the editor's native MCP server is reachable and return the
    handshake result. Requires the ModelContextProtocol + AllToolsets plugins."""
    client = get_mcp_client()
    try:
        result = client.initialize()
        return {"connected": True, "url": client.url, "result": result}
    except McpError as e:
        return _err(str(e), hint=getattr(e, "hint", None))


def mcp_list_toolsets():
    """List all available MCP toolsets (name + description)."""
    client = get_mcp_client()
    try:
        return {"toolsets": client.list_toolsets()}
    except McpError as e:
        return _err(str(e), hint=getattr(e, "hint", None))


def mcp_describe_toolset(toolset_name):
    """Return the full schema (tools, descriptions, input schemas) for a toolset."""
    client = get_mcp_client()
    try:
        return {"toolset": toolset_name, "schema": client.describe_toolset(toolset_name)}
    except McpError as e:
        return _err(str(e), hint=getattr(e, "hint", None))


def mcp_call_tool(tool_name, arguments=None, toolset_name=None):
    """Call a native MCP tool. `toolset_name` is required for toolset tools
    (e.g. 'EditorToolset.SceneTools'), omitted for top-level MCP tools."""
    client = get_mcp_client()
    try:
        return {"result": client.call_tool(tool_name, arguments=arguments, toolset_name=toolset_name)}
    except McpError as e:
        return _err(str(e), hint=getattr(e, "hint", None))


# -- dispatch table --------------------------------------------------------

ACTIONS = {
    "check_connection": check_connection,
    "run_command": run_command,
    "run_file": run_file,
    "spawn_actor": spawn_actor,
    "import_asset": import_asset,
    "save_all": save_all,
    "build_lighting": build_lighting,
    "run_headless": run_headless,
    "get_job_status": get_job_status,
    "list_jobs": list_jobs,
    "cancel_job": cancel_job,
    "mcp_check": mcp_check,
    "mcp_list_toolsets": mcp_list_toolsets,
    "mcp_describe_toolset": mcp_describe_toolset,
    "mcp_call_tool": mcp_call_tool,
}


def execute(action, params=None):
    fn = ACTIONS.get(action)
    if fn is None:
        return _err(
            f"Unknown action '{action}'.",
            hint="Call list_actions to see everything available.",
            available=sorted(ACTIONS.keys()),
        )
    try:
        return fn(**(params or {}))
    except TypeError as e:
        return _err(f"Bad params for '{action}': {e}", hint="Check parameter names against tooldocs.")
    except Exception as e:
        return _err(f"'{action}' failed: {e}")


def list_actions():
    return sorted(ACTIONS.keys())
