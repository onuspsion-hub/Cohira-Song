/**
 * Vocal — voice conversation UI.
 *
 * - Speaks AI text via SpeechSynthesis (browser) or plays piper audio.
 * - Captures the user's mic via MediaRecorder and POSTs to /transcribe.
 * - Shows the shared conversation log, live-updated via WebSocket.
 */

const $ = (id) => document.getElementById(id);
const els = {
  log: $('log'),
  listen: $('btn-listen'),
  whisper: $('btn-whisper'),
  config: $('btn-config'),
  configPanel: $('config-panel'),
  connStatus: $('conn-status'),
  meterBar: $('meter-bar'),
};

let state = {
  config: null,
  recording: false,
  mediaRecorder: null,
  chunks: [],
  listenMode: 'push-to-talk',
};

// ── JSON-RPC ──────────────────────────────────────────────────────────────
async function rpc(method, params = {}) {
  const res = await fetch('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  return data.result;
}

async function action(name, params = {}) {
  const result = await rpc('vocal.execute', { action: name, params });
  if (result && result.error) throw new Error(result.error);
  return result;
}

// ── log rendering ─────────────────────────────────────────────────────────
function renderLog(log) {
  els.log.innerHTML = '';
  for (const entry of log) {
    const div = document.createElement('div');
    div.className = `entry ${entry.speaker}`;
    const speaker = document.createElement('span');
    speaker.className = 'speaker';
    speaker.textContent = entry.speaker === 'ai' ? 'AI' : 'You';
    div.appendChild(speaker);
    div.appendChild(document.createTextNode(entry.text));
    els.log.appendChild(div);
  }
  els.log.scrollTop = els.log.scrollHeight;
}

async function refreshLog() {
  try {
    const res = await action('get_log', { limit: 100 });
    renderLog(res.log || []);
  } catch (_) {}
}

// ── TTS ───────────────────────────────────────────────────────────────────
function speakBrowser(text) {
  const u = new SpeechSynthesisUtterance(text);
  speechSynthesis.speak(u);
}

function speakPiper(audioDataUrl) {
  const audio = new Audio(audioDataUrl);
  audio.play().catch(() => {});
}

// ── mic capture ───────────────────────────────────────────────────────────
// Shared audio graph for the level meter (created once per recording session).
let meterAudioContext = null;
let meterAnalyser = null;
let meterRaf = null;

function startMeter(stream) {
  meterAudioContext = new (window.AudioContext || window.webkitAudioContext)();
  const source = meterAudioContext.createMediaStreamSource(stream);
  meterAnalyser = meterAudioContext.createAnalyser();
  meterAnalyser.fftSize = 512;
  source.connect(meterAnalyser);

  const data = new Uint8Array(meterAnalyser.fftSize);
  const tick = () => {
    meterAnalyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / data.length);
    // Map RMS (0..~0.5) to a 0..100% bar width.
    const pct = Math.min(100, Math.round(rms * 200));
    els.meterBar.style.width = pct + '%';
    meterRaf = requestAnimationFrame(tick);
  };
  meterRaf = requestAnimationFrame(tick);
}

function stopMeter() {
  if (meterRaf) { cancelAnimationFrame(meterRaf); meterRaf = null; }
  if (meterAudioContext) { meterAudioContext.close(); meterAudioContext = null; }
  meterAnalyser = null;
  els.meterBar.style.width = '0%';
}

async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  startMeter(stream);
  state.chunks = [];
  state.mediaRecorder = new MediaRecorder(stream);
  state.mediaRecorder.ondataavailable = (e) => {
    if (e.data.size > 0) state.chunks.push(e.data);
  };
  state.mediaRecorder.onstop = async () => {
    const blob = new Blob(state.chunks, { type: state.mediaRecorder.mimeType || 'audio/webm' });
    stream.getTracks().forEach((t) => t.stop());
    stopMeter();
    await sendAudio(blob);
  };
  state.mediaRecorder.start();
  state.recording = true;
  els.listen.classList.add('recording');
  els.listen.textContent = '⏹ Stop';
}

function stopRecording() {
  if (state.mediaRecorder && state.recording) {
    state.mediaRecorder.stop();
    state.recording = false;
    els.listen.classList.remove('recording');
    els.listen.textContent = '🎤 Listen';
  }
}

async function sendAudio(blob) {
  const form = new FormData();
  form.append('file', blob, 'audio.webm');
  try {
    const res = await fetch('/transcribe', { method: 'POST', body: form });
    const data = await res.json();
    if (data.error) {
      addSystemEntry(`Transcription failed: ${data.error}`);
    } else {
      addLogEntry('user', data.text);
    }
  } catch (e) {
    addSystemEntry(`Transcription failed: ${e.message}`);
  }
}

// ── VAD (simple energy-based silence detection) ───────────────────────────
let vadTimer = null;

async function startVad() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  startMeter(stream);

  state.chunks = [];
  state.mediaRecorder = new MediaRecorder(stream);
  state.mediaRecorder.ondataavailable = (e) => {
    if (e.data.size > 0) state.chunks.push(e.data);
  };
  state.mediaRecorder.onstop = async () => {
    const blob = new Blob(state.chunks, { type: state.mediaRecorder.mimeType || 'audio/webm' });
    stream.getTracks().forEach((t) => t.stop());
    stopMeter();
    await sendAudio(blob);
  };
  state.mediaRecorder.start();
  state.recording = true;
  els.listen.classList.add('recording');
  els.listen.textContent = '🎤 Listening…';

  let silenceMs = 0;
  const data = new Uint8Array(meterAnalyser.fftSize);
  vadTimer = setInterval(() => {
    meterAnalyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / data.length);
    if (rms < 0.02) {
      silenceMs += 100;
      if (silenceMs >= 1500) stopVad();
    } else {
      silenceMs = 0;
    }
  }, 100);
}

function stopVad() {
  if (vadTimer) { clearInterval(vadTimer); vadTimer = null; }
  if (state.mediaRecorder && state.recording) {
    state.mediaRecorder.stop();
    state.recording = false;
    els.listen.classList.remove('recording');
    els.listen.textContent = '🎤 Listen';
  }
}

// ── log helpers ───────────────────────────────────────────────────────────
function addLogEntry(speaker, text) {
  const div = document.createElement('div');
  div.className = `entry ${speaker}`;
  const s = document.createElement('span');
  s.className = 'speaker';
  s.textContent = speaker === 'ai' ? 'AI' : 'You';
  div.appendChild(s);
  div.appendChild(document.createTextNode(text));
  els.log.appendChild(div);
  els.log.scrollTop = els.log.scrollHeight;
}

function addSystemEntry(text) {
  const div = document.createElement('div');
  div.className = 'entry ai';
  div.appendChild(document.createTextNode(text));
  els.log.appendChild(div);
  els.log.scrollTop = els.log.scrollHeight;
}

// ── WebSocket push ────────────────────────────────────────────────────────
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.onopen = () => { els.connStatus.textContent = 'connected'; els.connStatus.className = 'status ok'; };
  ws.onclose = () => {
    els.connStatus.textContent = 'reconnecting…';
    els.connStatus.className = 'status err';
    setTimeout(connectWs, 2000);
  };
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }
    handlePush(msg.method, msg.params || {});
  };
}

function handlePush(method, params) {
  switch (method) {
    case 'vocal.speak':
      if (params.engine === 'piper' && params.audio) {
        speakPiper(params.audio);
      } else {
        speakBrowser(params.text);
      }
      addLogEntry('ai', params.text);
      break;
    case 'vocal.transcript':
      addLogEntry('user', params.text);
      break;
    case 'vocal.log_updated':
      refreshLog();
      break;
    case 'vocal.config_updated':
      state.config = params.config;
      break;
    case 'vocal.whisper_status':
      updateWhisperButton(params);
      break;
    default:
      break;
  }
}

// ── whisper server control ────────────────────────────────────────────────
function updateWhisperButton(status) {
  if (status && status.running) {
    els.whisper.textContent = '🔊 Whisper (running)';
    els.whisper.classList.add('recording');
  } else {
    els.whisper.textContent = '🔊 Whisper';
    els.whisper.classList.remove('recording');
  }
}

async function refreshWhisperStatus() {
  try {
    const status = await action('whisper_status');
    updateWhisperButton(status);
  } catch (_) {}
}

async function toggleWhisper() {
  try {
    const status = await action('whisper_status');
    if (status.running) {
      await action('whisper_stop');
    } else {
      await action('whisper_start');
    }
    await refreshWhisperStatus();
  } catch (e) {
    addSystemEntry(`Whisper control failed: ${e.message}`);
  }
}

// ── config panel ──────────────────────────────────────────────────────────
async function loadConfig() {
  try {
    state.config = await action('get_config');
    $('cfg-whisper-url').value = state.config.whisper_url || '';
    $('cfg-whisper-type').value = state.config.whisper_type || 'openai';
    $('cfg-whisper-model').value = state.config.whisper_model || 'whisper-1';
    $('cfg-whisper-key').value = state.config.whisper_api_key || '';
    $('cfg-tts-engine').value = state.config.tts_engine || 'browser';
    $('cfg-piper-model').value = state.config.piper_model || '';
    $('cfg-listen-mode').value = state.config.listen_mode || 'push-to-talk';
    $('cfg-whisper-binary').value = state.config.whisper_server_binary || '';
    $('cfg-whisper-model-path').value = state.config.whisper_server_model || '';
    $('cfg-whisper-port').value = state.config.whisper_server_port || 8080;
    state.listenMode = state.config.listen_mode || 'push-to-talk';
  } catch (_) {}
}

async function saveConfig() {
  const fields = {
    whisper_url: $('cfg-whisper-url').value.trim(),
    whisper_type: $('cfg-whisper-type').value,
    whisper_model: $('cfg-whisper-model').value.trim(),
    whisper_api_key: $('cfg-whisper-key').value,
    tts_engine: $('cfg-tts-engine').value,
    piper_model: $('cfg-piper-model').value.trim() || null,
    listen_mode: $('cfg-listen-mode').value,
    whisper_server_binary: $('cfg-whisper-binary').value.trim() || null,
    whisper_server_model: $('cfg-whisper-model-path').value.trim() || null,
    whisper_server_port: parseInt($('cfg-whisper-port').value, 10) || 8080,
  };
  try {
    state.config = await action('set_config', fields);
    state.listenMode = fields.listen_mode;
    els.configPanel.classList.add('hidden');
  } catch (e) {
    addSystemEntry(`Save failed: ${e.message}`);
  }
}

// ── wiring ────────────────────────────────────────────────────────────────
function wire() {
  els.listen.onclick = () => {
    if (state.recording) {
      if (state.listenMode === 'vad') stopVad();
      else stopRecording();
    } else {
      if (state.listenMode === 'vad') startVad().catch((e) => addSystemEntry(e.message));
      else startRecording().catch((e) => addSystemEntry(e.message));
    }
  };
  els.config.onclick = () => {
    loadConfig();
    els.configPanel.classList.remove('hidden');
  };
  els.whisper.onclick = toggleWhisper;
  $('btn-close-config').onclick = () => els.configPanel.classList.add('hidden');
  $('btn-save-config').onclick = saveConfig;
}

// ── boot ──────────────────────────────────────────────────────────────────
async function boot() {
  wire();
  connectWs();
  await loadConfig();
  await refreshLog();
  await refreshWhisperStatus();
}

boot();
