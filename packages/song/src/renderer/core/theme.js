/**
 * @file Renderer core theme module.
 * @description Theme application and initialization.
 * Shared between main renderer and configuration windows.
 */

const COHIRA_LIGHT_THEME = {
  '--bg': '#ffffff',
  '--surface': '#f5f8fb',
  '--surface2': '#edf5f7',
  '--border': '#dbe7ee',
  '--border-strong': '#b8cbd8',
  '--text': '#07111f',
  '--text-muted': '#5b6d80',
  '--text-faint': '#8292a4',
  '--navy': '#061b30',
  '--accent': '#00bfa6',
  '--accent-dark': '#008f80',
  '--accent-soft': '#dcfff9',
  '--accent-text': '#061b30',
  '--warning': '#ffcb66',
  '--danger': '#c2414b',
  '--focus-ring': 'rgba(0, 191, 166, 0.28)',
  '--user-bubble-bg': '#061b30',
  '--user-bubble-text': '#ffffff',
  '--bot-bubble-bg': '#f5f8fb',
  '--bot-bubble-text': '#07111f',
};

const COHIRA_DARK_THEME = {
  '--bg': '#06131f',
  '--surface': '#092536',
  '--surface2': '#123a49',
  '--border': '#1e5968',
  '--border-strong': '#2b7486',
  '--text': '#f4fbff',
  '--text-muted': '#a8c4cc',
  '--text-faint': '#7fa0aa',
  '--navy': '#061b30',
  '--accent': '#00c7b1',
  '--accent-dark': '#10a795',
  '--accent-soft': '#113b3f',
  '--accent-text': '#06131f',
  '--warning': '#ffcb66',
  '--danger': '#ff5a5f',
  '--focus-ring': 'rgba(0, 199, 177, 0.32)',
  '--user-bubble-bg': '#123a49',
  '--user-bubble-text': '#f4fbff',
  '--bot-bubble-bg': '#092536',
  '--bot-bubble-text': '#f4fbff',
};

let currentThemeState = { mode: 'dark', vars: { ...COHIRA_DARK_THEME } };
let systemThemeListener = null;

function systemPrefersDark() {
  return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

function normalizeTheme(theme) {
  if (!theme || typeof theme !== 'object') return { mode: 'dark', vars: { ...COHIRA_DARK_THEME } };
  const looksLikeLegacyVars = Object.keys(theme).some(key => key.startsWith('--'));
  if (looksLikeLegacyVars) return { mode: 'light', vars: { ...COHIRA_LIGHT_THEME, ...theme } };

  const mode = ['light', 'dark', 'system'].includes(theme.mode) ? theme.mode : 'dark';
  if (mode === 'system') return { mode, vars: { ...(theme.vars || {}) } };
  const fallback = mode === 'dark' ? COHIRA_DARK_THEME : COHIRA_LIGHT_THEME;
  return { mode, vars: { ...fallback, ...(theme.vars || {}) } };
}

function resolveTheme(theme) {
  const normalized = normalizeTheme(theme);
  if (normalized.mode === 'system') {
    const systemVars = systemPrefersDark() ? COHIRA_DARK_THEME : COHIRA_LIGHT_THEME;
    return {
      mode: systemPrefersDark() ? 'dark' : 'light',
      vars: { ...systemVars, ...normalized.vars },
    };
  }
  return normalized;
}

function setThemeModeDataset(effectiveMode, configuredMode) {
  const root = document.documentElement;
  root.dataset.theme = effectiveMode;
  root.dataset.themeMode = configuredMode;
}

/*   ====== RENDERER CORE: THEME ======
 * Apply theme CSS variables to the document root.
 * @param {Object} theme - Theme state or legacy variable object
 */
function applyTheme(theme) {
  if (!theme || typeof theme !== 'object') return;
  currentThemeState = normalizeTheme(theme);
  const resolved = resolveTheme(currentThemeState);
  const root = document.documentElement;
  setThemeModeDataset(resolved.mode, currentThemeState.mode);
  Object.entries(resolved.vars).forEach(([key, val]) => {
    if (key.startsWith('--')) root.style.setProperty(key, val);
  });
}

function watchSystemTheme() {
  if (!window.matchMedia || systemThemeListener) return;
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  systemThemeListener = () => {
    if (currentThemeState.mode === 'system') applyTheme(currentThemeState);
  };
  if (query.addEventListener) query.addEventListener('change', systemThemeListener);
  else if (query.addListener) query.addListener(systemThemeListener);
}

/**
 * Initialize theme by loading from the main process and setting up
 * a listener for live theme updates.
 */
async function initTheme() {
  try {
    const theme = await window.songApi.getTheme();
    applyTheme(theme);
    watchSystemTheme();
    window.songApi.onThemeUpdated(applyTheme);
  } catch (err) {
    console.warn('[Renderer] Could not load theme:', err.message);
  }
}
