# Go2TV Examples — Worked Examples

Progressive examples showing how to cast media to a TV or Chromecast.

---

## Example 1: Discover devices

```json
{"action": "list_devices", "params": {}}
```

**Result:**
```json
{
  "success": true,
  "result": {
    "devices": [
      {"name": "Living Room TV DLNA", "url": "http://192.168.1.100:8060/"},
      {"name": "Chromecast Chromecast", "url": "http://192.168.1.50:8009"}
    ],
    "count": 2
  }
}
```

---

## Example 2: Cast an internet URL to the first device

```json
{"action": "play_url", "params": {"url": "https://example.com/movie.mp4"}}
```

When `target` is omitted, the first discovered device is used.

---

## Example 3: Cast a URL to a specific device

```json
{"action": "play_url", "params": {"url": "https://example.com/movie.mp4", "target": "http://192.168.1.50:8009"}}
```

---

## Example 4: Cast a local file

```json
{"action": "play_file", "params": {"path": "/home/user/Videos/movie.mp4", "target": "http://192.168.1.100:8060/"}}
```

---

## Example 5: Cast with transcoding (incompatible format)

```json
{"action": "play_url", "params": {"url": "https://example.com/movie.mkv", "target": "http://192.168.1.50:8009", "transcode": true}}
```

Requires ffmpeg to be installed.

---

## Example 6: Check playback status

```json
{"action": "get_status", "params": {}}
```

**Result:**
```json
{"success": true, "result": {"playing": true, "media": "https://example.com/movie.mp4", "target": "http://192.168.1.50:8009", "pid": 12345}}
```

---

## Example 7: Stop playback

```json
{"action": "stop", "params": {}}
```

**Result:**
```json
{"success": true, "result": {"stopped": true, "media": "https://example.com/movie.mp4"}}
```

---

## Example 8: Full workflow (discover → cast → verify → stop)

1. `list_devices` → get the target URL.
2. `play_url` with the URL and target.
3. `get_status` → confirm `playing: true`.
4. `stop` → end playback.
