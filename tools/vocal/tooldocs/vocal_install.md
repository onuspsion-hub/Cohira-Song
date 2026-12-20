# Vocal — Install & Setup

Vocal lets the AI speak (TTS) and hear (STT via Whisper). Dependencies are
`websockets` and `requests` (installed from `requirements.txt`).

---

## Requirements

- **A Whisper server** (one of):
  - **whisper.cpp** — local, private. See "whisper.cpp setup" below.
  - **OpenAI API** — cloud, easy. Set `whisper_url` to
    `https://api.openai.com` and `whisper_api_key` to your key.
- **ffmpeg** — required for the whisper.cpp path (converts the webview's
  webm/ogg mic capture to 16kHz mono WAV). OpenAI's API accepts webm directly.
- **Optional: piper** for offline neural TTS (see below).

---

## whisper.cpp setup (local, private)

whisper.cpp is a fast, local speech-to-text engine. Build it once:

```bash
git clone https://github.com/ggml-org/whisper.cpp.git ~/whisper.cpp
cd ~/whisper.cpp
# CPU-only:
cmake -B build -DCMAKE_BUILD_TYPE=Release
# …or with CUDA (NVIDIA GPU):
cmake -B build -DGGML_CUDA=ON -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release -j$(nproc)
```

Download a model (smaller = faster, less accurate):

```bash
cd ~/whisper.cpp
./models/download-ggml-model.sh base.en   # 141 MB, good for voice
# or: tiny.en (75 MB), small.en (466 MB), medium.en (1.5 GB)
```

Start the server:

```bash
~/whisper.cpp/build/bin/whisper-server \
  -m ~/whisper.cpp/models/ggml-base.en.bin \
  --host 127.0.0.1 --port 8080
```

Then configure Vocal:

```
vocal.execute("set_config", {
  "whisper_url": "http://127.0.0.1:8080",
  "whisper_type": "whispercpp"
})
```

The bridge converts the mic audio to 16kHz mono WAV via ffmpeg before sending
it to whisper.cpp (set `FFMPEG_BINARY` if ffmpeg isn't on PATH).

---

## Configure the bridge

The bridge stores config in `~/.song_vocal/vocal.json` (override `VOCAL_DATA_DIR`).
Set it via the webview's **⚙ Settings** panel, or via the AI:

```
vocal.execute("set_config", {
  "whisper_url": "http://127.0.0.1:8080",
  "whisper_type": "whispercpp"
})
```

| Field | Default | Purpose |
|-------|---------|---------|
| `whisper_url` | *(none)* | Whisper server URL |
| `whisper_type` | `openai` | `openai` or `whispercpp` |
| `whisper_model` | `whisper-1` | Model (OpenAI only) |
| `whisper_api_key` | *(none)* | API key (OpenAI only) |
| `tts_engine` | `browser` | `browser` or `piper` |
| `piper_model` | *(none)* | Path to a `.onnx` voice |
| `listen_mode` | `push-to-talk` | `push-to-talk` or `vad` |

---

## Piper (offline TTS)

Piper is a standalone binary, not a pip package:

1. Install piper (https://github.com/rhasspy/piper) or `pip install piper-tts`.
2. Download a voice model from Hugging Face `rhasspy/piper-voices`, e.g.
   `en_US-lessac-medium.onnx` + its `en_US-lessac-medium.onnx.json`.
3. Set `piper_model` to the `.onnx` path and `tts_engine` to `piper`.
4. If the binary isn't on PATH, set `PIPER_BINARY` to its full path.

---

## Microphone permission (Song)

The webview needs mic access. Song's main process must grant `getUserMedia`
permission to the Vocal webview (via `setPermissionRequestHandler` in
`webViewManager.js`). This is a Song-side change — if the mic doesn't work, check
that this permission handler is in place.

---

## Verify it works

```
vocal.execute(action="test_whisper")
vocal.execute(action="speak", params={"text": "Hello!"})
```

Then click **🎤 Listen** in the webview and speak — your words should appear in
the log and be pushed to the AI.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| "No Whisper server configured" | No `whisper_url` | `set_config` |
| "Cannot reach Whisper" | Server down | Start whisper.cpp / check URL |
| "piper binary not found" | piper not installed | Install piper / set `PIPER_BINARY` |
| Mic not working | Permission not granted | Check Song's mic permission handler |
| No transcript | User hasn't spoken | Click Listen and speak |
