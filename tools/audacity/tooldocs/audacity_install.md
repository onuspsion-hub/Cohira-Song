# Audacity — Install & Setup


**Paths:** Examples use `<export_dir>/...` as a placeholder for a directory that exists on the
current machine (e.g. a workspace folder, or the user's Documents). Replace it with a real
absolute path appropriate for the OS — do not write to `/tmp`, which does not exist on Windows.

The Audacity tool drives Audacity over its **named pipe** (`mod-script-pipe`).
There are no Python dependencies — the bridge uses only the standard library.

---

## Requirements

- **Audacity** installed (https://www.audacityteam.org/download/).
- **Python 3.6+** (Song's shared venv already provides this).

---

## Enable mod-script-pipe (one-time)

1. Open Audacity.
2. Go to **Edit → Preferences → Modules**.
3. Find **mod-script-pipe** (it shows "New" the first time) and set it to
   **Enabled**.
4. **Restart Audacity.**
5. Re-open Preferences → Modules and confirm it now shows **Enabled**.

---

## Pipe paths

The bridge auto-detects the pipe per OS:

| OS | To pipe | From pipe |
|----|---------|-----------|
| Linux | `<export_dir>/audacity_script_pipe.to.<uid>` | `<export_dir>/audacity_script_pipe.from.<uid>` |
| macOS | `<export_dir>/audacity_script_pipe.to.<uid>` | `<export_dir>/audacity_script_pipe.from.<uid>` |
| Windows | `\\.\pipe\ToSrvPipe` | `\\.\pipe\FromSrvPipe` |

Override with the `AUDACITY_PIPE_TO` / `AUDACITY_PIPE_FROM` environment
variables for non-standard installs.

---

## Verify it works

Audacity ships a test script. From a terminal:

```bash
python3 pipe_test.py
```

(`pipe_test.py` is in Audacity's `scripts/piped-work/` folder, or on GitHub:
https://github.com/audacity/audacity/blob/master/scripts/piped-work/pipe_test.py)

If it prints a response, the pipe is working. Then in Song, call
`audacity.execute(action="ping")` to confirm the bridge connects.

---

## Security note

Scripting drives Audacity from outside the UI and is **unauthenticated** —
anything that can write the pipe can make Audacity read/write files and run
code. Do not enable mod-script-pipe on a multi-user system or expose the pipe
to a network. Only run commands the user explicitly asked for.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| "pipe not found" | Audacity not running, or mod-script-pipe not enabled | Enable it + restart Audacity |
| "Timed out" | Audacity busy/unresponsive | Retry once, then report |
| Effect did nothing | Nothing selected | `select_all()` / `select_time()` first |
| Non-OK response | Wrong command name/param | Check the Scripting Reference |
| Pipe path wrong | Non-standard install | Set `AUDACITY_PIPE_TO` / `AUDACITY_PIPE_FROM` |
