# Audacity — Worked Examples


**Paths:** Examples use `<export_dir>/...` as a placeholder for a directory that exists on the
current machine (e.g. a workspace folder, or the user's Documents). Replace it with a real
absolute path appropriate for the OS — do not write to `/tmp`, which does not exist on Windows.

Concrete flows for the AI. All calls go through
`audacity.execute(action, params)`.

---

## 1. Orient yourself

```
audacity.execute("ping")
→ {"ok": true, "pipe": "<export_dir>/audacity_script_pipe.to.1000", "raw": "BatchCommand finished: OK"}
```

If `ping` returns a "pipe not found" error, tell the user to enable
mod-script-pipe and restart Audacity.

---

## 2. Import → normalize → export

The bread-and-butter flow:

```
audacity.execute("import_audio", {"path": "/home/user/audio/podcast.wav"})
→ {"ok": true, "raw": "BatchCommand finished: OK"}

audacity.execute("select_all")
→ {"ok": true, ...}

audacity.execute("normalize", {"peak_level": -1.0})
→ {"ok": true, ...}

audacity.execute("export_audio", {"path": "/home/user/audio/podcast_normalized.mp3"})
→ {"ok": true, ...}
```

---

## 3. Trim a section (select + delete)

```
# Select 10s → 30s, then delete it (via a raw command).
audacity.execute("select_time", {"start": 10.0, "end": 30.0})
audacity.execute("send_command", {"command": "Delete:"})
```

---

## 4. Generate a tone

```
audacity.execute("tone", {"frequency": 440.0, "amplitude": 0.8, "duration": 5.0})
→ {"ok": true, ...}
```

Then export it:

```
audacity.execute("export_audio", {"path": "/home/user/audio/a440.wav"})
```

---

## 5. Apply a custom effect via apply_effect

```
# Any effect command name works; extra kwargs become parameters.
audacity.execute("apply_effect", {"name": "Reverb", "RoomSize": 75.0, "Damping": 50.0})
```

---

## 6. Add a label

```
audacity.execute("add_label", {"text": "intro", "start": 0.0, "end": 5.0})
```

---

## 7. Inspect the project

```
audacity.execute("get_info")
→ {"ok": true, "info": "..."}   # raw text — parse it
```

---

## 8. Common mistakes

| Mistake | Fix |
|---------|-----|
| Applying an effect with nothing selected | `select_all()` / `select_time()` first |
| Forgetting to import before editing | `import_audio(path)` first |
| Exporting to a relative path | Use an absolute path |
| Guessing an effect name | Check the Scripting Reference / `send_command("Help:")` |
| Assuming multi-project state | Audacity scripting is one project at a time |
