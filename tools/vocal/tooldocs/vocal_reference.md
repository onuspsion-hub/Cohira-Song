# Vocal Tool Reference

## Contents

1. [Overview](#overview)
2. [Quick Start](#quick-start)
3. [Actions: Speak](#actions-speak)
4. [Actions: Hear](#actions-hear)
5. [Actions: Log](#actions-log)
6. [Actions: Config](#actions-config)
7. [Push Events](#push-events)
8. [Guidelines](#guidelines)
9. [Troubleshooting](#troubleshooting)

> **Setting up Whisper / piper?** See the companion doc `vocal_install.md`.

## Overview

Vocal lets the AI and the user talk. Every action is invoked the same way:

```
vocal.execute(action="<name>", params={...})
```

All actions return a plain dict. Failures return `{"error": "...", "hint": "..."}`.

## Quick Start

```
vocal.execute(action="test_whisper")
vocal.execute(action="speak", params={"text": "Hello!"})
# … end your turn; the user's reply arrives as a vocal.transcript push …
```

## Actions: Speak

### `speak(text)`
Speak text aloud. Logs it and pushes a `vocal.speak` event to the webview, which
speaks it via SpeechSynthesis (`tts_engine="browser"`) or plays piper audio
(`tts_engine="piper"`).

## Actions: Hear

### `get_transcript()`
Return the user's most recent spoken reply (pull fallback).

### `transcribe(audio_path)`
Transcribe a local audio file via the configured Whisper server.

## Actions: Log

### `get_log(limit=50)`
Return the conversation log (both sides, newest last).

### `clear_log()`
Clear the log.

## Actions: Config

### `get_config()`
Return the current config.

### `set_config(...)`
Store config. Fields:
- `whisper_url` — Whisper server URL.
- `whisper_type` — `"openai"` | `"whispercpp"`.
- `whisper_model` — model name (OpenAI only).
- `whisper_api_key` — API key (OpenAI only).
- `tts_engine` — `"browser"` | `"piper"`.
- `piper_model` — path to a `.onnx` voice model (piper only).
- `listen_mode` — `"push-to-talk"` | `"vad"`.

### `test_whisper()`
Verify the Whisper server is reachable.

## Actions: Local Whisper Server

Vocal can start/stop a local whisper.cpp server and report its status.

### `whisper_status()`
Return `{"running": bool, "pid": int|null}`.

### `whisper_start()`
Start the local whisper.cpp server (uses `whisper_server_binary`,
`whisper_server_model`, `whisper_server_port` from config). Returns
`{"ok": true, "pid": ...}` or an error.

### `whisper_stop()`
Stop the local whisper.cpp server if running.

Config fields for the local server:
- `whisper_server_binary` — path to `whisper-server` (default `"whisper-server"`).
- `whisper_server_model` — path to a `.bin` model.
- `whisper_server_port` — port (default `8080`).

## Push Events

| Event | Audience | Payload |
|-------|----------|---------|
| `vocal.speak` | webview | `{text, engine, audio?}` |
| `vocal.transcript` | Song + webview | `{text, timestamp}` |
| `vocal.log_updated` | webview | `{entry}` or `{cleared}` |
| `vocal.config_updated` | webview | `{config}` |
| `vocal.whisper_status` | webview | `{running, pid}` |

`vocal.transcript` auto-resumes the AI (the user's reply wakes the model).

## Guidelines

- `test_whisper()` first, every session.
- `speak()` then **stop** — wait for the user's `vocal.transcript`.
- Keep spoken text short and conversational.
- Read `get_log()` to recall the conversation.

## Troubleshooting

- **"No Whisper server configured"** — `set_config` with `whisper_url`.
- **"Cannot reach Whisper"** — the server is down; tell the user.
- **"No transcript"** — the user hasn't spoken yet.
- **"piper binary not found"** — install piper or set `PIPER_BINARY`.
- **Mic not working** — Song must grant mic permission (see `vocal_install.md`).
