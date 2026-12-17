// ====== Cohira — THEME CONFIG RENDERER ======
console.log('[ThemeConfig] Loaded');

const VARS = [
  '--bg', '--surface', '--border',
  '--text', '--text-muted',
  '--accent', '--accent-text',
  '--user-bubble-bg', '--user-bubble-text',
  '--bot-bubble-bg', '--bot-bubble-text'
];

const PRESETS = {
  light: {
    '--bg':               '#ffffff',
    '--surface':          '#f5f5f5',
    '--surface2':         '#eaeaea',
    '--border':           '#d4d4d4',
    '--text':             '#111111',
    '--text-muted':       '#666666',
    '--text-faint':       '#aaaaaa',
    '--user-bubble-bg':   '#111111',
    '--user-bubble-text': '#ffffff',
    '--bot-bubble-bg':    '#eeeeee',
    '--bot-bubble-text':  '#111111',
    '--accent':           '#111111',
    '--accent-text':      '#ffffff',
  },
  dark: {
    '--bg':               '#0c0c0c',
    '--surface':          '#111111',
    '--surface2':         '#1a1a1a',
    '--border':           '#2a2a2a',
    '--text':             '#f0f0f0',
    '--text-muted':       '#777777',
    '--text-faint':       '#444444',
    '--user-bubble-bg':   '#ffffff',
    '--user-bubble-text': '#000000',
    '--bot-bubble-bg':    '#1a1a1a',
    '--bot-bubble-text':  '#e0e0e0',
    '--accent':           '#ffffff',
    '--accent-text':      '#000000',
  },
  sepia: {
    '--bg':               '#fdf6e3',
    '--surface':          '#f5ead0',
    '--surface2':         '#ecdfc0',
    '--border':           '#d4c5a0',
    '--text':             '#3a2e1a',
    '--text-muted':       '#7a6a4a',
    '--text-faint':       '#a89878',
    '--user-bubble-bg':   '#3a2e1a',
    '--user-bubble-text': '#fdf6e3',
    '--bot-bubble-bg':    '#ecdfc0',
    '--bot-bubble-text':  '#3a2e1a',
    '--accent':           '#3a2e1a',
    '--accent-text':      '#fdf6e3',
  },
  contrast: {
    '--bg':               '#ffffff',
    '--surface':          '#f0f0f0',
    '--surface2':         '#e0e0e0',
    '--border':           '#000000',
    '--text':             '#000000',
    '--text-muted':       '#333333',
    '--text-faint':       '#555555',
    '--user-bubble-bg':   '#000000',
    '--user-bubble-text': '#ffffff',
    '--bot-bubble-bg':    '#e0e0e0',
    '--bot-bubble-text':  '#000000',
    '--accent':           '#000000',
    '--accent-text':      '#ffffff',
  }
};

let currentTheme = {};

// ── Helpers ──────────────────────────────────────────────────────────────────

function isValidHex(v) { return /^#[0-9a-fA-F]{6}$/.test(v); }

function themeVarsFromPayload(theme) {
  if (!theme || typeof theme !== 'object') return {};
  if (theme.vars && typeof theme.vars === 'object') return theme.vars;
  return theme;
}

function applyTheme(theme) {
  theme = { ...themeVarsFromPayload(theme) };
  // Derive surface2/text-faint from sibling vars if not provided
  if (!theme['--surface2'] && theme['--surface']) theme['--surface2'] = lightenDarken(theme['--surface'], -10);
  if (!theme['--text-faint'] && theme['--text-muted']) theme['--text-faint'] = lightenDarken(theme['--text-muted'], 30);
  currentTheme = { ...currentTheme, ...theme };
  updatePreview();
}

function lightenDarken(hex, amt) {
  // Quick lighten/darken for derived colors
  let r = parseInt(hex.slice(1,3),16);
  let g = parseInt(hex.slice(3,5),16);
  let b = parseInt(hex.slice(5,7),16);
  r = Math.max(0, Math.min(255, r + amt));
  g = Math.max(0, Math.min(255, g + amt));
  b = Math.max(0, Math.min(255, b + amt));
  return '#' + [r,g,b].map(x => x.toString(16).padStart(2,'0')).join('');
}

function updatePreview() {
  const box    = document.getElementById('previewBox');
  const header = document.getElementById('pvHeader');
  const user   = document.getElementById('pvUser');
  const bot    = document.getElementById('pvBot');

  if (!box) return;
  box.style.background    = currentTheme['--bg']            || '';
  box.style.borderColor   = currentTheme['--border']        || '';
  header.style.background = currentTheme['--surface']       || '';
  header.style.color      = currentTheme['--text']          || '';
  header.style.borderBottom = `1px solid ${currentTheme['--border'] || '#ddd'}`;

  user.style.background   = currentTheme['--user-bubble-bg']   || '';
  user.style.color        = currentTheme['--user-bubble-text']  || '';
  bot.style.background    = currentTheme['--bot-bubble-bg']     || '';
  bot.style.color         = currentTheme['--bot-bubble-text']   || '';
  bot.style.borderColor   = currentTheme['--border']            || '';

  const msgs = box.querySelector('.preview-messages');
  if (msgs) msgs.style.background = currentTheme['--bg'] || '';
}

function populatePickers(theme) {
  theme = themeVarsFromPayload(theme);
  VARS.forEach(varName => {
    const val = theme[varName];
    if (!val) return;
    document.querySelectorAll(`[data-var="${varName}"]`).forEach(el => {
      el.value = val;
    });
  });
  updatePreview();
}

function readPickersToTheme() {
  const theme = {};
  VARS.forEach(varName => {
    const textInput = document.querySelector(`input[type="text"][data-var="${varName}"]`);
    if (textInput && isValidHex(textInput.value)) {
      theme[varName] = textInput.value;
    }
  });
  // Add derived vars
  if (theme['--surface']) theme['--surface2'] = lightenDarken(theme['--surface'], -10);
  if (theme['--text-muted']) theme['--text-faint'] = lightenDarken(theme['--text-muted'], 30);
  return theme;
}

// ── Wire pickers ─────────────────────────────────────────────────────────────

function setupPickers() {
  VARS.forEach(varName => {
    const colorInput = document.querySelector(`input[type="color"][data-var="${varName}"]`);
    const textInput  = document.querySelector(`input[type="text"][data-var="${varName}"]`);
    if (!colorInput || !textInput) return;

    // Color wheel → text + live preview
    colorInput.addEventListener('input', () => {
      textInput.value = colorInput.value;
      currentTheme[varName] = colorInput.value;
      updatePreview();
    });

    // Text field → color wheel + live preview
    textInput.addEventListener('input', () => {
      if (isValidHex(textInput.value)) {
        colorInput.value = textInput.value;
        currentTheme[varName] = textInput.value;
        updatePreview();
      }
    });
  });
}

// ── Preset buttons ────────────────────────────────────────────────────────────

function setupPresets() {
  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.preset;
      if (!PRESETS[key]) return;
      applyTheme({ ...PRESETS[key] });
      populatePickers(currentTheme);
      document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });
}

// ── Save / Reset ─────────────────────────────────────────────────────────────

async function saveTheme() {
  const theme = readPickersToTheme();
  try {
    const result = await window.songApi.saveTheme({ mode: 'light', vars: theme });
    if (result && result.success === false) {
      throw new Error(result.error?.message || result.error || 'Theme save failed');
    }
    const msg = document.getElementById('status-msg');
    if (msg) {
      msg.textContent = '✓ Saved';
      setTimeout(() => { msg.textContent = ''; }, 2000);
    }
  } catch (err) {
    console.error('[ThemeConfig] Save failed:', err);
  }
}

function resetTheme() {
  applyTheme({ ...PRESETS.light });
  populatePickers(currentTheme);
  document.querySelectorAll('.preset-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.preset === 'light');
  });
}

// ── Init ─────────────────────────────────────────────────────────────────────

async function init() {
  setupPickers();
  setupPresets();

  document.getElementById('apply-btn').addEventListener('click', saveTheme);
  document.getElementById('reset-btn').addEventListener('click', resetTheme);

  // Add status message element above footer buttons
  const footer = document.querySelector('.footer');
  const statusEl = document.createElement('div');
  statusEl.id = 'status-msg';
  statusEl.style.cssText = 'font-size:11px;color:#22c55e;text-align:center;padding:4px 0;';
  footer.prepend(statusEl);

  // Load saved theme
  try {
    const saved = await window.songApi.getTheme();
    if (saved && Object.keys(saved).length > 0) {
      applyTheme(saved);
      populatePickers(saved);
    } else {
      resetTheme();
    }
    // Also apply theme to this window's own styling
    applyWindowTheme(saved || {});
    // Listen for theme changes from other windows
    window.songApi.onThemeUpdated((theme) => {
      applyTheme(theme);
      populatePickers(theme);
      applyWindowTheme(theme);
    });
  } catch (err) {
    resetTheme();
  }
}

// Apply theme to this window's own CSS variables (separate from preview)
function applyWindowTheme(vars) {
  vars = themeVarsFromPayload(vars);
  if (!vars || typeof vars !== 'object') return;
  const root = document.documentElement;
  Object.entries(vars).forEach(([key, val]) => {
    if (key.startsWith('--')) root.style.setProperty(key, val);
  });
}

document.addEventListener('DOMContentLoaded', init);
