/**
 * Go2TV Cast — SONG tool UI.
 *
 * Talks to the bridge's own JSON-RPC endpoint on the same origin (the page is
 * served by the same HTTP server that answers go2tv.execute), so no port
 * juggling is needed.
 */

const $ = (id) => document.getElementById(id);

const els = {
  version: $('version'),
  btnRefresh: $('btn-refresh'),
  btnStop: $('btn-stop'),
  btnCast: $('btn-cast'),
  npStatus: $('np-status'),
  npMedia: $('np-media'),
  npTarget: $('np-target'),
  devices: $('devices'),
  deviceCount: $('device-count'),
  url: $('url'),
  transcode: $('transcode'),
  msg: $('msg'),
  bridgeDot: $('bridge-dot'),
  bridgeText: $('bridge-text'),
};

let state = {
  devices: [],
  selected: null,   // device url
  playing: false,
  busy: false,
};

// ── JSON-RPC plumbing ───────────────────────────────────────────────────────

let _rpcId = 0;

async function rpc(method, params) {
  const res = await fetch('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: ++_rpcId,
      method,
      params: params || {},
    }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || 'JSON-RPC error');
  return data.result;
}

/** Call a go2tv action through the unified entry point. */
async function action(name, params) {
  const out = await rpc('go2tv.execute', { action: name, params: params || {} });
  if (!out || out.success === false) {
    throw new Error((out && out.error) || `${name} failed`);
  }
  return out.result;
}

// ── rendering ───────────────────────────────────────────────────────────────

function setMsg(text, kind) {
  els.msg.textContent = text || '';
  els.msg.className = 'msg' + (kind ? ' ' + kind : '');
}

function setBridge(ok, text) {
  els.bridgeDot.className = 'dot ' + (ok ? 'dot-ok' : 'dot-bad');
  els.bridgeText.textContent = text;
}

function badgeClass(type) {
  const t = (type || '').toLowerCase();
  if (t === 'chromecast') return 'badge badge-chromecast';
  if (t === 'dlna') return 'badge badge-dlna';
  if (t === 'airplay') return 'badge badge-airplay';
  return 'badge';
}

function renderDevices() {
  els.deviceCount.textContent = state.devices.length ? String(state.devices.length) : '';
  els.devices.innerHTML = '';

  if (!state.devices.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No devices found.';
    els.devices.appendChild(li);
    return;
  }

  for (const dev of state.devices) {
    const li = document.createElement('li');
    if (state.selected === dev.url) li.classList.add('selected');

    const nameRow = document.createElement('div');
    nameRow.className = 'dev-name';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = dev.name || '(unnamed)';
    nameRow.appendChild(nameSpan);

    if (dev.type) {
      const badge = document.createElement('span');
      badge.className = badgeClass(dev.type);
      badge.textContent = dev.type;
      nameRow.appendChild(badge);
    }

    const urlRow = document.createElement('div');
    urlRow.className = 'dev-url';
    urlRow.textContent = dev.url;

    li.appendChild(nameRow);
    li.appendChild(urlRow);

    li.addEventListener('click', () => {
      state.selected = dev.url;
      renderDevices();
    });

    els.devices.appendChild(li);
  }
}

function renderNowPlaying() {
  const playing = state.playing;
  els.npStatus.textContent = playing ? 'playing' : 'idle';
  els.npStatus.className = 'pill ' + (playing ? 'pill-playing' : 'pill-idle');
  els.btnStop.disabled = !playing;
  if (!playing) {
    els.npMedia.textContent = '—';
    els.npTarget.textContent = '—';
  }
}

// ── actions ─────────────────────────────────────────────────────────────────

async function refreshDevices(showSpinner) {
  if (state.busy) return;
  state.busy = true;
  if (showSpinner) {
    els.devices.innerHTML = '<li class="empty">Scanning…</li>';
    els.deviceCount.textContent = '';
  }
  try {
    const res = await action('list_devices');
    state.devices = res.devices || [];
    // Keep the selection if the device is still present, else pick the first.
    if (!state.devices.some((d) => d.url === state.selected)) {
      state.selected = state.devices.length ? state.devices[0].url : null;
    }
    renderDevices();
    setBridge(true, 'bridge connected');
    if (showSpinner) {
      setMsg(
        state.devices.length
          ? `Found ${state.devices.length} device(s).`
          : 'No devices found — is the TV on and on the same network?',
        state.devices.length ? 'info' : 'error'
      );
    }
  } catch (err) {
    setBridge(false, 'bridge error');
    setMsg(err.message, 'error');
  } finally {
    state.busy = false;
  }
}

async function refreshStatus() {
  try {
    const st = await action('get_status');
    state.playing = !!st.playing;
    if (st.playing) {
      els.npMedia.textContent = st.media || '—';
      els.npTarget.textContent = st.target || '—';
    }
    renderNowPlaying();
  } catch (err) {
    // Status polling failures shouldn't spam the UI; just mark the bridge.
    setBridge(false, 'bridge error');
  }
}

async function doCast() {
  const url = els.url.value.trim();
  if (!url) {
    setMsg('Enter a media URL first.', 'error');
    els.url.focus();
    return;
  }
  if (!state.selected) {
    setMsg('Select a device first.', 'error');
    return;
  }

  els.btnCast.disabled = true;
  setMsg('Starting playback…', 'info');
  try {
    await action('play_url', {
      url,
      target: state.selected,
      transcode: els.transcode.checked,
    });
    // The bridge reports the process as playing immediately; confirm via status.
    await refreshStatus();
    if (state.playing) {
      setMsg('Cast started.', 'ok');
    } else {
      setMsg('Cast command sent, but playback is not active.', 'error');
    }
  } catch (err) {
    setMsg(err.message, 'error');
  } finally {
    els.btnCast.disabled = false;
  }
}

async function doStop() {
  els.btnStop.disabled = true;
  try {
    await action('stop');
    await refreshStatus();
    setMsg('Playback stopped.', 'info');
  } catch (err) {
    setMsg(err.message, 'error');
  }
}

// ── wiring ──────────────────────────────────────────────────────────────────

els.btnRefresh.addEventListener('click', () => refreshDevices(true));
els.btnCast.addEventListener('click', doCast);
els.btnStop.addEventListener('click', doStop);
els.url.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doCast();
});

async function init() {
  try {
    const version = await action('get_version');
    els.version.textContent = version ? String(version).replace(/^Go2TV Version:\s*/, 'v') : '';
  } catch (_) {
    els.version.textContent = '';
  }
  renderNowPlaying();
  await refreshDevices(false);
  await refreshStatus();
  // Keep the now-playing panel honest while the model casts from chat.
  setInterval(refreshStatus, 3000);
}

init();
