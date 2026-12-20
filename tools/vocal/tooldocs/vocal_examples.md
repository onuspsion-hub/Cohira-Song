# Vocal — Worked Examples

Concrete flows for the AI. All calls go through `vocal.execute(action, params)`.

---

## 1. Orient yourself

```
vocal.execute("test_whisper")
→ {"ok": true, "text": ""}
```

If it errors, tell the user to configure the Whisper server.

---

## 2. Greet the user

```
vocal.execute("speak", {"text": "Hi! How can I help you today?"})
→ {"ok": true, "engine": "browser", "text": "Hi! How can I help you today?"}
```

Then **end your turn**. The user's spoken reply arrives as a push:

```
vocal.transcript { "text": "Can you summarize this report?", "timestamp": ... }
```

---

## 3. Read the conversation

```
vocal.execute("get_log", {"limit": 20})
→ {"log": [
    {"speaker": "ai",   "text": "Hi! How can I help you today?", "timestamp": ...},
    {"speaker": "user", "text": "Can you summarize this report?", "timestamp": ...}
  ]}
```

---

## 4. Transcribe a file

```
vocal.execute("transcribe", {"audio_path": "/home/user/audio/meeting.wav"})
→ {"text": "..."}
```

---

## 5. Configure the Whisper server

```
vocal.execute("set_config", {
  "whisper_url": "http://127.0.0.1:8080",
  "whisper_type": "whispercpp"
})
```

---

## 6. Switch to piper TTS

```
vocal.execute("set_config", {
  "tts_engine": "piper",
  "piper_model": "/home/user/piper/en_US-lessac-medium.onnx"
})
vocal.execute("speak", {"text": "Now using offline neural voices."})
```

---

## 7. Common mistakes

| Mistake | Fix |
|---------|-----|
| Talking without stopping | `speak()` then end your turn; wait for `vocal.transcript` |
| Long spoken text | Keep it short — it's read aloud |
| Forgetting the Whisper server | `test_whisper()` first |
| Assuming the user replied | Check `get_transcript()` / `get_log()` |
