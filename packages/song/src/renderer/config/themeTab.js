/**
 * @file Configuration window theme tab module.
 * @description Theme variable customization and preset management.
 */

// ============================================================
// Theme Tab
// ============================================================

const THEME_VARIABLES = [
  { key: '--bg', label: 'Background' },
  { key: '--surface', label: 'Surface' },
  { key: '--surface2', label: 'Surface Secondary' },
  { key: '--border', label: 'Border' },
  { key: '--border-strong', label: 'Border Strong' },
  { key: '--text', label: 'Text' },
  { key: '--text-muted', label: 'Text Muted' },
  { key: '--text-faint', label: 'Text Faint' },
  { key: '--navy', label: 'Cohira Navy' },
  { key: '--accent', label: 'Accent' },
  { key: '--accent-dark', label: 'Accent Dark' },
  { key: '--accent-soft', label: 'Accent Soft' },
  { key: '--accent-text', label: 'Accent Text' },
  { key: '--user-bubble-bg', label: 'User Bubble Background' },
  { key: '--user-bubble-text', label: 'User Bubble Text' },
  { key: '--bot-bubble-bg', label: 'Bot Bubble Background' },
  { key: '--bot-bubble-text', label: 'Bot Bubble Text' }
];

const THEME_PRESETS = {
  light: { ...COHIRA_LIGHT_THEME },
  dark: { ...COHIRA_DARK_THEME },
};

let themeTabInitialized = false;

async function initThemeTab() {
  if (themeTabInitialized) return;
  themeTabInitialized = true;

  // Load current theme
  try {
    const themeState = normalizeThemeConfig(await window.songApi.getTheme());
    themeMode = themeState.mode;
    themeVars = getEffectiveThemeVars(themeState);
    renderColorGrid();
    updateModeButtons();
    updatePreview();
  } catch (error) {
    console.error('Failed to load theme:', error);
  }
  
  // Setup preset buttons
  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => applyMode(btn.dataset.mode));
  });
  
  // Setup save/reset buttons
  document.getElementById('btn-save-theme').addEventListener('click', saveTheme);
  document.getElementById('btn-reset-theme').addEventListener('click', resetTheme);
  
  // Listen for theme updates
  window.songApi.onThemeUpdated((theme) => {
    const themeState = normalizeThemeConfig(theme);
    themeMode = themeState.mode;
    themeVars = getEffectiveThemeVars(themeState);
    updateModeButtons();
    updateColorInputs();
    updatePreview();
  });
}

function normalizeThemeConfig(theme) {
  if (!theme || typeof theme !== 'object') return { mode: 'dark', vars: { ...THEME_PRESETS.dark } };
  const looksLikeLegacyVars = Object.keys(theme).some(key => key.startsWith('--'));
  if (looksLikeLegacyVars) return { mode: 'light', vars: { ...THEME_PRESETS.light, ...theme } };
  const mode = ['system', 'light', 'dark'].includes(theme.mode) ? theme.mode : 'dark';
  return { mode, vars: { ...(theme.vars || {}) } };
}

function systemModeKey() {
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getEffectiveThemeVars(themeState) {
  if (themeState.mode === 'system') {
    return { ...THEME_PRESETS[systemModeKey()], ...themeState.vars };
  }
  return { ...THEME_PRESETS[themeState.mode], ...themeState.vars };
}

function renderColorGrid() {
  const container = document.getElementById('color-grid');
  container.innerHTML = '';
  
  THEME_VARIABLES.forEach(variable => {
    const row = createElement('div', { className: 'color-picker-group' }, [
      createElement('label', { className: 'color-picker-label' }, variable.label),
      createElement('input', {
        className: 'color-picker-input',
        type: 'color',
        dataset: { key: variable.key },
        value: themeVars[variable.key] || '#000000'
      }),
      createElement('input', {
        className: 'form-input color-picker-text',
        type: 'text',
        dataset: { key: variable.key },
        value: themeVars[variable.key] || '#000000'
      })
    ]);
    
    container.appendChild(row);
  });
  
  // Setup listeners
  container.querySelectorAll('input[type="color"]').forEach(input => {
    input.addEventListener('input', (e) => {
      const key = e.target.dataset.key;
      const value = e.target.value;
      if (themeMode === 'system') {
        themeMode = systemModeKey();
        updateModeButtons();
      }
      themeVars[key] = value;
      
      // Sync text input
      const textInput = container.querySelector(`input[type="text"][data-key="${key}"]`);
      if (textInput) textInput.value = value;
      
      applyTheme({ mode: themeMode, vars: themeVars });
      updatePreview();
    });
  });
  
  container.querySelectorAll('input[type="text"]').forEach(input => {
    input.addEventListener('change', (e) => {
      const key = e.target.dataset.key;
      let value = e.target.value.trim();
      
      // Validate hex color
      if (!value.startsWith('#')) value = '#' + value;
      if (!/^#[0-9a-fA-F]{6}$/.test(value)) return;
      if (themeMode === 'system') {
        themeMode = systemModeKey();
        updateModeButtons();
      }
      
      themeVars[key] = value;
      
      // Sync color input
      const colorInput = container.querySelector(`input[type="color"][data-key="${key}"]`);
      if (colorInput) colorInput.value = value;
      
      applyTheme({ mode: themeMode, vars: themeVars });
      updatePreview();
    });
  });
}

function updateColorInputs() {
  const container = document.getElementById('color-grid');
  
  THEME_VARIABLES.forEach(variable => {
    const value = themeVars[variable.key];
    if (!value) return;
    
    const colorInput = container.querySelector(`input[type="color"][data-key="${variable.key}"]`);
    const textInput = container.querySelector(`input[type="text"][data-key="${variable.key}"]`);
    
    if (colorInput) colorInput.value = value;
    if (textInput) textInput.value = value;
  });
}

function applyMode(mode) {
  if (!['system', 'light', 'dark'].includes(mode)) return;
  themeMode = mode;
  themeVars = getEffectiveThemeVars({ mode, vars: {} });
  applyTheme({ mode, vars: mode === 'system' ? {} : themeVars });
  updateModeButtons();
  updateColorInputs();
  updatePreview();
}

function updateModeButtons() {
  document.querySelectorAll('.preset-btn').forEach(btn => {
    const isActive = btn.dataset.mode === themeMode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });
}

function updatePreview() {
  const preview = document.querySelector('.preview-area');
  if (preview) {
    preview.style.setProperty('--preview-bg', themeVars['--bg']);
    preview.style.setProperty('--preview-surface', themeVars['--surface']);
    preview.style.setProperty('--preview-text', themeVars['--text']);
  }
}

async function saveTheme() {
  try {
    const payload = { mode: themeMode, vars: themeMode === 'system' ? {} : themeVars };
    const saveResult = await window.songApi.saveTheme(payload);
    if (saveResult && saveResult.success === false) {
      throw new Error(saveResult.error?.message || saveResult.error || 'Theme save failed');
    }
    applyTheme(payload);
    showStatus('Theme saved', 'success');
  } catch (error) {
    showStatus('Failed to save theme: ' + error.message, 'error');
  }
}

async function resetTheme() {
  applyMode('system');
  await saveTheme();
  showStatus('Theme reset to Cohira system default', 'info');
}
