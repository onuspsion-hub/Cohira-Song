/**
 * @file Renderer core tooltip module.
 * @description Shared hover/focus tooltips driven by data-tip attributes.
 *
 * Why not the native `title` attribute:
 *  - every container in Song is `overflow: hidden/auto`, so a CSS ::after
 *    tooltip is clipped at the edges;
 *  - Chromium does not dispatch pointer events to disabled form controls, so
 *    a hover tooltip on a disabled <select> would never appear (the Model and
 *    Thinking selectors start out disabled — exactly when a hint is needed);
 *  - the chat sidebar can be flipped to the right, so positions must be
 *    computed rather than hardcoded.
 *
 * This module keeps ONE floating element on <body>, positioned with
 * getBoundingClientRect + viewport clamping, so it is never clipped.
 *
 * Usage:
 *   <button data-tip="Clear the conversation">…</button>
 *   <div class="header-select-group" data-tip="Pick who answers…">…</div>
 *
 * Optional attributes:
 *   data-tip-title="Heading"      bold first line
 *   data-tip-pos="top|bottom|left|right"   force a side (default: auto)
 *
 * A tooltip resolves to the nearest ancestor carrying data-tip, so wrapping a
 * disabled <select> in a data-tip container is enough.
 */

const TOOLTIP_DELAY_MS = 350;
const TOOLTIP_GAP = 8;
const TOOLTIP_MARGIN = 8;

let _tipEl = null;
let _tipTrigger = null;
let _showTimer = null;
let _stylesInjected = false;
let _tooltipsInitialized = false;

/**
 * Inject the tooltip stylesheet once. Kept here (not in the HTML files) so
 * both the main window and the configuration window share one definition.
 * @returns {void}
 */
function _injectTooltipStyles() {
  if (_stylesInjected) return;
  _stylesInjected = true;
  const style = document.createElement('style');
  style.id = 'song-tooltip-styles';
  style.textContent = `
    .song-tooltip {
      position: fixed;
      z-index: 9000;
      max-width: 300px;
      padding: 8px 10px;
      border-radius: 8px;
      /* Same surface/border/text language as the context menu, so a tooltip
         reads as part of the same design system in both themes. */
      background: var(--surface, #f5f8fb);
      color: var(--text, #07111f);
      border: 1px solid var(--border-strong, #b8cbd8);
      font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      font-size: 12px;
      line-height: 1.45;
      text-align: left;
      box-shadow: 0 6px 22px rgba(0, 0, 0, 0.18);
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.12s ease;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .song-tooltip.visible { opacity: 1; }
    .song-tooltip .song-tooltip-title { display: block; font-weight: 650; margin-bottom: 3px; }
    .song-tooltip .song-tooltip-line { display: block; }
  `;
  document.head.appendChild(style);
}

/**
 * Create (once) the single floating tooltip element.
 * @returns {HTMLElement} The tooltip element.
 */
function _ensureTooltipEl() {
  if (_tipEl) return _tipEl;
  _injectTooltipStyles();
  _tipEl = document.createElement('div');
  _tipEl.id = 'song-tooltip';
  _tipEl.className = 'song-tooltip';
  _tipEl.setAttribute('role', 'tooltip');
  _tipEl.hidden = true;
  document.body.appendChild(_tipEl);
  return _tipEl;
}

/**
 * Fill the tooltip from a trigger's data-tip attributes.
 * @param {HTMLElement} trigger
 * @returns {void}
 */
function _renderTooltip(trigger) {
  const tip = _ensureTooltipEl();
  tip.textContent = '';

  const title = trigger.dataset.tipTitle;
  if (title) {
    const titleEl = document.createElement('span');
    titleEl.className = 'song-tooltip-title';
    titleEl.textContent = title;
    tip.appendChild(titleEl);
  }

  String(trigger.dataset.tip || '').split('\n').forEach((line) => {
    if (!line.trim()) return;
    const lineEl = document.createElement('span');
    lineEl.className = 'song-tooltip-line';
    lineEl.textContent = line;
    tip.appendChild(lineEl);
  });
}

/**
 * Position the tooltip against its trigger, clamped to the viewport.
 * @param {HTMLElement} trigger
 * @returns {void}
 */
function _positionTooltip(trigger) {
  const tip = _tipEl;
  if (!tip) return;

  const rect = trigger.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();
  const viewportW = window.innerWidth;
  const viewportH = window.innerHeight;

  let side = trigger.dataset.tipPos || '';
  if (!side) {
    const fitsBelow = rect.bottom + TOOLTIP_GAP + tipRect.height <= viewportH - TOOLTIP_MARGIN;
    side = fitsBelow ? 'bottom' : 'top';
  }

  let top;
  let left;
  if (side === 'top' || side === 'bottom') {
    top = side === 'bottom'
      ? rect.bottom + TOOLTIP_GAP
      : rect.top - tipRect.height - TOOLTIP_GAP;
    left = rect.left + (rect.width - tipRect.width) / 2;
  } else if (side === 'right') {
    left = rect.right + TOOLTIP_GAP;
    top = rect.top + (rect.height - tipRect.height) / 2;
  } else {
    left = rect.left - tipRect.width - TOOLTIP_GAP;
    top = rect.top + (rect.height - tipRect.height) / 2;
  }

  left = Math.max(TOOLTIP_MARGIN, Math.min(left, viewportW - tipRect.width - TOOLTIP_MARGIN));
  top = Math.max(TOOLTIP_MARGIN, Math.min(top, viewportH - tipRect.height - TOOLTIP_MARGIN));

  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

/**
 * Show the tooltip for a trigger immediately.
 * @param {HTMLElement} trigger
 * @returns {void}
 */
function _showTooltip(trigger) {
  if (!trigger || !trigger.isConnected) return;
  if (!trigger.dataset.tip) return;

  // Never pop a tooltip for something the user cannot see (scrolled out of a
  // pane, or in a hidden tab). The pointer can't really reach it, but a
  // programmatic event or a fast scroll can.
  const rect = trigger.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;
  if (rect.bottom < 0 || rect.top > window.innerHeight ||
      rect.right < 0 || rect.left > window.innerWidth) return;

  // A native title would pop a second, OS-styled tooltip a second later.
  // Stash it rather than deleting it, so the text is not lost for good if the
  // element is later cloned or moved out from under this module.
  if (trigger.hasAttribute('title')) {
    trigger.dataset.tipNativeTitle = trigger.getAttribute('title');
    trigger.removeAttribute('title');
  }

  _tipTrigger = trigger;
  _renderTooltip(trigger);

  const tip = _tipEl;
  tip.hidden = false;
  tip.classList.remove('visible');
  _positionTooltip(trigger);
  tip.classList.add('visible');
  trigger.setAttribute('aria-describedby', 'song-tooltip');
}

/**
 * Attach a tooltip to an element built in JavaScript.
 * @param {HTMLElement} el
 * @param {string} text - Tooltip body; newlines become separate lines.
 * @param {{title?: string, pos?: 'top'|'bottom'|'left'|'right'}} [options]
 * @returns {HTMLElement} The same element, for chaining.
 */
function attachTooltip(el, text, options = {}) {
  if (!el || !text) return el;
  el.dataset.tip = String(text);
  if (options.title) el.dataset.tipTitle = String(options.title);
  if (options.pos) el.dataset.tipPos = String(options.pos);
  return el;
}

/**
 * Hide the tooltip and cancel any pending show.
 * @returns {void}
 */
function _hideTooltip() {
  if (_showTimer) {
    clearTimeout(_showTimer);
    _showTimer = null;
  }
  if (_tipTrigger) {
    _tipTrigger.removeAttribute('aria-describedby');
    // Put the native title back so the element is left exactly as we found it.
    if (_tipTrigger.dataset.tipNativeTitle !== undefined) {
      _tipTrigger.setAttribute('title', _tipTrigger.dataset.tipNativeTitle);
      delete _tipTrigger.dataset.tipNativeTitle;
    }
    _tipTrigger = null;
  }
  if (!_tipEl) return;
  _tipEl.classList.remove('visible');
  _tipEl.hidden = true;
}

/**
 * Schedule the tooltip after a short hover delay.
 * @param {HTMLElement} trigger
 * @returns {void}
 */
function _scheduleTooltip(trigger) {
  if (_showTimer) clearTimeout(_showTimer);
  _showTimer = setTimeout(() => {
    _showTimer = null;
    _showTooltip(trigger);
  }, TOOLTIP_DELAY_MS);
}

/**
 * Resolve the data-tip trigger under the pointer.
 * Falls back to a hit test so disabled controls still get a tooltip.
 * @param {PointerEvent} event
 * @returns {HTMLElement|null}
 */
function _resolveTooltipTrigger(event) {
  let target = event.target;
  if (target && target.nodeType !== 1) target = target.parentElement;
  if (target && target.closest) {
    const found = target.closest('[data-tip]');
    if (found) return found;
  }
  // Disabled form controls do not dispatch pointer events; hit-test instead.
  if (typeof document.elementFromPoint === 'function' &&
      typeof event.clientX === 'number' && typeof event.clientY === 'number') {
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (hit && hit.closest) return hit.closest('[data-tip]');
  }
  return null;
}

/**
 * Wire up delegated tooltip listeners. Safe to call more than once.
 * @returns {void}
 */
function setupTooltips() {
  if (_tooltipsInitialized) return;
  _tooltipsInitialized = true;

  document.addEventListener('pointerover', (event) => {
    const trigger = _resolveTooltipTrigger(event);
    if (!trigger) {
      if (_tipTrigger) _hideTooltip();
      return;
    }
    if (trigger === _tipTrigger) return;
    _hideTooltip();
    _scheduleTooltip(trigger);
  }, true);

  // Keyboard users: focus shows the tooltip right away.
  document.addEventListener('focusin', (event) => {
    let target = event.target;
    if (target && target.nodeType !== 1) target = target.parentElement;
    const trigger = target && target.closest ? target.closest('[data-tip]') : null;
    if (!trigger) return;
    _hideTooltip();
    _showTooltip(trigger);
  }, true);

  document.addEventListener('focusout', () => _hideTooltip(), true);
  document.addEventListener('pointerdown', () => _hideTooltip(), true);
  document.addEventListener('pointerleave', () => _hideTooltip(), true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') _hideTooltip();
  }, true);

  window.addEventListener('scroll', () => _hideTooltip(), true);
  window.addEventListener('resize', () => _hideTooltip());
}
