# OBS Studio — Worked Examples

Concrete flows for the AI. All calls go through `obs.execute(action, params)`.

---

## 1. Orient yourself

```
obs.execute("get_version")
→ {"obsVersion": "30.0.0", "obsWebSocketVersion": "5.4.0", ...}
```

If it returns a connection error, tell the user to enable obs-websocket and
check `OBS_WS_PASSWORD`.

---

## 2. Switch scenes

```
obs.execute("list_scenes")
→ {"scenes": [{"sceneName": "Intro"}, {"sceneName": "Game"}, ...]}

obs.execute("set_current_scene", {"name": "Game"})
→ {"ok": true, ...}   # or the raw responseData
```

---

## 3. Record a session

```
obs.execute("start_recording")
obs.execute("get_record_status")
→ {"outputActive": true, ...}

# … later …
obs.execute("stop_recording")
```

---

## 4. Go live (confirm with the user first!)

```
obs.execute("start_stream")
obs.execute("get_stream_status")
→ {"outputActive": true, ...}

obs.execute("stop_stream")
```

---

## 5. Mute a source

```
obs.execute("list_sources")
→ {"inputs": [{"inputName": "Mic/Aux"}, {"inputName": "Desktop Audio"}, ...]}

obs.execute("set_source_muted", {"name": "Mic/Aux", "muted": true})
```

---

## 6. Save a replay buffer

```
obs.execute("save_replay_buffer")
```

---

## 7. Use a raw request type

```
obs.execute("send_request", {"request_type": "GetVersion"})
```

---

## 8. Common mistakes

| Mistake | Fix |
|---------|-----|
| Referencing a scene/source by a wrong name | `list_scenes()` / `list_sources()` first |
| Going live without confirming | Confirm with the user before start_stream/start_recording |
| Assuming a source is in the current scene | `set_source_visible` only works on the current scene |
| Forgetting to verify | Check `get_record_status()` / `get_stream_status()` after start/stop |
