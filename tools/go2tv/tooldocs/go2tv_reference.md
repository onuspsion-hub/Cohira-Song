# Go2TV Reference — Full API Reference

This document is the complete API reference for the Go2TV Cast tool. Every
operation goes through the unified `go2tv.execute` entry point.

**Calling convention:**

```json
{"action": "list_devices", "params": {}}
{"action": "play_url", "params": {"url": "https://example.com/movie.mp4", "target": "http://192.168.1.50:8009"}}
```

The `action` name may be given with or without the `go2tv.` prefix.
Call `go2tv.list_actions` to enumerate every available action at runtime.

---

## Actions

### `list_devices`

Discover Smart TVs (DLNA/UPnP) and Chromecast devices on the local network.

**Params:** none

**Returns:**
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

**Tip:** Always call this first. The `url` field of a device is what you pass
as the `target` parameter to `play_url` / `play_file`.

---

### `play_url`

Cast an internet media URL to a device.

**Params:**

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `url` | string | **Yes** | The http/https media URL to cast. |
| `target` | string | No | Device URL (from `list_devices`). Defaults to the first discovered device. |
| `transcode` | boolean | No | Force transcoding with ffmpeg (for incompatible formats). Default `false`. |

**Returns:**
```json
{
  "success": true,
  "result": {"url": "https://...", "target": "http://192.168.1.50:8009", "transcode": false, "pid": 12345}
}
```

**Note:** Starting a new cast automatically stops the previous one.

---

### `play_file`

Cast a local media file to a device.

**Params:**

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `path` | string | **Yes** | Absolute path to the local media file. |
| `target` | string | No | Device URL (from `list_devices`). Defaults to the first discovered device. |
| `transcode` | boolean | No | Force transcoding with ffmpeg. Default `false`. |

**Returns:** same shape as `play_url`.

---

### `stop`

Stop the current playback (terminate the go2tv process).

**Params:** none

**Returns:**
```json
{"success": true, "result": {"stopped": true, "media": "https://..."}}
```

If nothing is playing, returns `{"stopped": false, "reason": "no active playback"}`.

---

### `get_status`

Return the current playback state.

**Params:** none

**Returns:**
```json
{
  "success": true,
  "result": {"playing": true, "media": "https://...", "target": "http://192.168.1.50:8009", "pid": 12345}
}
```

---

### `get_version`

Return the go2tv binary version.

**Params:** none

**Returns:** `{"success": true, "result": "Go2TV Version: v2.5.0"}`

---

## Error Handling

All actions return a structured dict. On failure:

```json
{"success": false, "error": "go2tv binary not found. Install it or set GO2TV_PATH."}
```

Common errors:

| Error | Fix |
|-------|-----|
| `go2tv binary not found` | Install go2tv or set `GO2TV_PATH`. |
| `No target specified and no devices found` | Ensure the TV/Chromecast is on the same network and powered on. |
| `File not found: ...` | Check the local file path. |
| `go2tv command timed out` | Device discovery can be slow; retry. |

---

## Supported Media

go2tv supports video, audio, and image files. The CLI accepts any file type;
transcoding (via ffmpeg) handles incompatible formats. Common types: mp4, avi,
mkv, mpeg, mov, webm, m4v, mp3, flac, wav, jpg, jpeg, png.
