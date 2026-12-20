# Jupyter — Install & Setup

The Jupyter tool drives Jupyter over its **REST API** + **kernel WebSockets**.
Dependencies are `requests` and `websockets` (installed from `requirements.txt`).

---

## Requirements

- **Jupyter** installed (JupyterLab or classic Notebook):
  ```bash
  pip install jupyterlab   # or: pip install notebook
  ```
- **Python 3.9+** (Song's shared venv provides this).

---

## Start Jupyter (with a token)

```bash
jupyter lab --no-browser --port 8888 --NotebookApp.token='your-secret-token'
```

Or classic Notebook:

```bash
jupyter notebook --no-browser --port 8888 --NotebookApp.token='your-secret-token'
```

Jupyter prints a URL with a token on first launch; use that token (or set your
own with `--NotebookApp.token`).

---

## Configure the bridge

The bridge reads these environment variables:

| Variable | Default | Purpose |
|----------|---------|---------|
| `JUPYTER_URL` | `http://127.0.0.1:8888` | Jupyter server URL |
| `JUPYTER_TOKEN` | *(none)* | Jupyter server token |

Set `JUPYTER_TOKEN` to the token you used when starting Jupyter.

---

## UI (webview)

The tool embeds the JupyterLab (or Notebook) UI directly in Song's tool panel
via `uiUrl`. The user sees and interacts with the same notebooks the AI drives.
The `uiUrl` points at Jupyter's own port (8888), distinct from the bridge's
JSON-RPC port (7339).

---

## Verify it works

In Song, call:

```
jupyter.execute(action="get_version")
```

If it returns the Jupyter version, the connection is working.

---

## Security note

Jupyter's token grants full code execution on the machine. Keep the token
secret, and only run code the user explicitly asked for.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| "Cannot reach Jupyter" | Jupyter not running | Start `jupyter lab` / `jupyter notebook` |
| "auth failed" | Wrong token | Check `JUPYTER_TOKEN` |
| "kernel busy" / "timed out" | Kernel stuck | `interrupt_kernel` / `restart_kernel` |
| "No kernel available" | No kernel started | `start_kernel` first |
| Port conflict | Non-default port | Set `JUPYTER_URL` |
