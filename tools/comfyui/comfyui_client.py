"""
comfyui_client.py — thin HTTP client over ComfyUI's REST API.

Stdlib-only (urllib) so this tool has zero pip dependencies. Wraps the routes
documented at https://docs.comfy.org/development/comfyui-server/comms_routes:

  GET  /system_stats
  GET  /object_info            GET /object_info/{node_class}
  GET  /models                 GET /models/{folder}
  GET  /queue                  POST /queue
  GET  /history                GET /history/{prompt_id}          POST /history
  POST /prompt                 GET /prompt
  POST /interrupt
  POST /free
  POST /upload/image           POST /upload/mask
  GET  /view

Every method raises ComfyUIError on connection failure or a non-2xx response,
with a clear, model-readable message.
"""

import json
import mimetypes
import os
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid


class ComfyUIError(Exception):
    """Raised when a ComfyUI HTTP call fails or ComfyUI is unreachable."""


class ComfyUIClient:
    def __init__(self, host="127.0.0.1", port=8188, timeout=30.0):
        self.host = host
        self.port = port
        self.timeout = timeout
        self.client_id = str(uuid.uuid4())

    @property
    def base_url(self):
        return f"http://{self.host}:{self.port}"

    # ── low-level request helpers ───────────────────────────────────────

    def _request(self, method, path, data=None, headers=None, timeout=None):
        url = f"{self.base_url}{path}"
        body = None
        req_headers = dict(headers or {})
        if data is not None and not isinstance(data, (bytes, bytearray)):
            body = json.dumps(data).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/json")
        else:
            body = data
        req = urllib.request.Request(url, data=body, headers=req_headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.timeout) as resp:
                raw = resp.read()
                return resp.status, raw
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                detail = json.loads(raw)
            except Exception:
                detail = raw.decode("utf-8", errors="replace")
            raise ComfyUIError(f"ComfyUI returned HTTP {e.code} for {method} {path}: {detail}")
        except urllib.error.URLError as e:
            raise ComfyUIError(
                f"Could not reach ComfyUI at {self.base_url} ({e.reason}). "
                "Is it running? Call check_server() for diagnostics."
            )
        except OSError as e:
            raise ComfyUIError(f"Could not reach ComfyUI at {self.base_url}: {e}")

    def _get_json(self, path, timeout=None):
        status, raw = self._request("GET", path, timeout=timeout)
        return json.loads(raw)

    def _post_json(self, path, data=None, timeout=None):
        status, raw = self._request("POST", path, data=data or {}, timeout=timeout)
        if not raw:
            return {}
        return json.loads(raw)

    # ── system / discovery ──────────────────────────────────────────────

    def system_stats(self):
        return self._get_json("/system_stats")

    def object_info(self, node_class=None):
        if node_class:
            return self._get_json(f"/object_info/{urllib.parse.quote(node_class)}")
        return self._get_json("/object_info")

    def models(self, folder=None):
        if folder:
            return self._get_json(f"/models/{urllib.parse.quote(folder)}")
        return self._get_json("/models")

    def embeddings(self):
        return self._get_json("/embeddings")

    # ── queue / history ──────────────────────────────────────────────────

    def queue(self):
        return self._get_json("/queue")

    def queue_clear(self):
        return self._post_json("/queue", {"clear": True})

    def queue_delete(self, prompt_ids):
        return self._post_json("/queue", {"delete": list(prompt_ids)})

    def history(self, prompt_id=None, max_items=None):
        if prompt_id:
            return self._get_json(f"/history/{urllib.parse.quote(prompt_id)}")
        path = "/history"
        if max_items:
            path += f"?max_items={int(max_items)}"
        return self._get_json(path)

    def history_clear(self):
        return self._post_json("/history", {"clear": True})

    def interrupt(self):
        return self._post_json("/interrupt", {})

    def free(self, unload_models=True, free_memory=True):
        return self._post_json("/free", {"unload_models": unload_models, "free_memory": free_memory})

    # ── prompt submission ───────────────────────────────────────────────

    def post_prompt(self, workflow, extra_data=None):
        """Submit an API-format workflow graph. Returns {prompt_id, number, node_errors}."""
        payload = {"prompt": workflow, "client_id": self.client_id}
        if extra_data:
            payload["extra_data"] = extra_data
        return self._post_json("/prompt", payload)

    def wait_for_prompt(self, prompt_id, timeout=300.0, poll_interval=1.0, should_abort=None):
        """Poll /history/{prompt_id} until it appears (i.e. execution finished).

        Returns the history entry dict {status, outputs}. Raises ComfyUIError on
        timeout, or if `should_abort()` returns True (used by reset_jobs to stop
        a worker that is blocked waiting on a prompt that was interrupted
        externally).
        """
        deadline = time.time() + timeout
        while time.time() < deadline:
            if should_abort is not None and should_abort():
                raise ComfyUIError("Execution aborted (job reset).")
            result = self.history(prompt_id)
            entry = result.get(prompt_id)
            if entry is not None:
                return entry
            time.sleep(poll_interval)
        raise ComfyUIError(
            f"Timed out after {timeout}s waiting for prompt {prompt_id}. "
            "It may still be queued behind other work — check get_queue()."
        )

    # ── canvas bridge (song_canvas_bridge custom node) ───────────────────

    def canvas_ping(self):
        """Is the canvas-bridge custom node installed and is a tab listening?"""
        return self._get_json("/song_canvas/ping")

    def canvas_show(self, graph, kind="api", title="song_graph"):
        """Push a graph to the live ComfyUI canvas.

        `kind` is "api" (API-format export) or "ui" (frontend workflow export).
        Returns {"ok": True, "pushed": True, "listeners": N}.
        """
        return self._post_json(
            "/song_canvas/show", {"graph": graph, "kind": kind, "title": title}
        )

    def templates_index(self):
        """List the bundled workflow templates (names are usable with templates_get)."""
        return self._get_json("/templates/index.json")

    def template_json(self, name):
        """Fetch one bundled template as JSON. `name` is the file stem."""
        if not name.endswith(".json"):
            name = name + ".json"
        return self._get_json(f"/templates/{urllib.parse.quote(name)}")

    def userdata_list(self, directory="workflows", recurse=True):
        """List files under a userdata directory (e.g. saved workflows)."""
        qs = urllib.parse.urlencode(
            {"dir": directory, "recurse": "true" if recurse else "false", "split": "false"}
        )
        return self._get_json(f"/userdata?{qs}")

    def userdata_save(self, rel_path, content_bytes, overwrite=True):
        """Write a file into ComfyUI's userdata directory (e.g. workflows/foo.json)."""
        qs = urllib.parse.urlencode({"overwrite": "true" if overwrite else "false"})
        quoted = urllib.parse.quote(rel_path, safe="")
        return self._request(
            "POST",
            f"/userdata/{quoted}?{qs}",
            data=content_bytes,
            headers={"Content-Type": "application/json"},
        )

    # ── images ───────────────────────────────────────────────────────────

    def view_image_bytes(self, filename, subfolder="", image_type="output"):
        qs = urllib.parse.urlencode({"filename": filename, "subfolder": subfolder, "type": image_type})
        status, raw = self._request("GET", f"/view?{qs}")
        return raw

    def upload_image(self, file_path, subfolder="", image_type="input", overwrite=True):
        """Upload a local image file so it can be referenced by a LoadImage node.

        Returns {"name": ..., "subfolder": ..., "type": ...} as ComfyUI reports it.
        """
        if not os.path.exists(file_path):
            raise ComfyUIError(f"Local file not found: {file_path}")
        filename = os.path.basename(file_path)
        content_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
        with open(file_path, "rb") as f:
            file_bytes = f.read()

        boundary = uuid.uuid4().hex
        parts = []

        def _field(name, value):
            parts.append(
                f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode("utf-8")
            )

        _field("subfolder", subfolder)
        _field("type", image_type)
        _field("overwrite", "true" if overwrite else "false")
        parts.append(
            (
                f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{filename}"\r\n'
                f"Content-Type: {content_type}\r\n\r\n"
            ).encode("utf-8")
        )
        parts.append(file_bytes)
        parts.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
        body = b"".join(parts)

        status, raw = self._request(
            "POST",
            "/upload/image",
            data=body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        return json.loads(raw)
