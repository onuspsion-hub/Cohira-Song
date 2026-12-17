/**
 * @file Configuration window shared utilities.
 * @description Common functions used by all configuration renderers.
 *
 * Theme functions (applyTheme, initTheme) are provided by
 * src/renderer/core/theme.js which must be loaded before this file.
 */

// ============================================================
// Status Messages
// ============================================================

/**
 * Show a status message in the UI.
 * @param {string} message - Message text to display
 * @param {string} [type=''] - Message type: 'success', 'error', 'warning', 'info', or '' for neutral
 * @param {HTMLElement|null} [element=null] - Optional target element (defaults to #status-message)
 */
function showStatus(message, type = '', element = null) {
  const statusEl = element || document.getElementById('status-message');
  if (!statusEl) return;

  statusEl.textContent = message;
  statusEl.className = 'status-message';

  if (type) {
    statusEl.classList.add(`status-${type}`);
  }

  // Auto-clear after 5 seconds for success messages
  if (type === 'success') {
    setTimeout(() => {
      if (statusEl.textContent === message) {
        statusEl.textContent = '';
        statusEl.className = 'status-message';
      }
    }, 5000);
  }
}

/**
 * Clear the current status message.
 * @param {HTMLElement|null} [element=null] - Optional target element (defaults to #status-message)
 */
function clearStatus(element = null) {
  const statusEl = element || document.getElementById('status-message');
  if (statusEl) {
    statusEl.textContent = '';
    statusEl.className = 'status-message';
  }
}

// ============================================================
// DOM Utilities
// ============================================================

/**
 * Create DOM element with attributes and children
 * @param {string} tag - Element tag name
 * @param {Object} attrs - Attributes to set
 * @param {Array|string} children - Child elements or text content
 * @returns {HTMLElement} Created element
 */
function createElement(tag, attrs = {}, children = null) {
  const el = document.createElement(tag);
  
  Object.entries(attrs).forEach(([key, value]) => {
    if (key === 'className') {
      el.className = value;
    } else if (key === 'dataset') {
      Object.entries(value).forEach(([dataKey, dataValue]) => {
        el.dataset[dataKey] = dataValue;
      });
    } else if (key.startsWith('on') && typeof value === 'function') {
      const eventName = key.slice(2).toLowerCase();
      el.addEventListener(eventName, value);
    } else if (key === 'checked' || key === 'disabled' || key === 'selected') {
      // Boolean properties must be assigned as properties, not attributes:
      // setAttribute('checked', false) sets the string "false", which is truthy
      // and leaves the checkbox permanently checked.
      el[key] = !!value;
    } else {
      el.setAttribute(key, value);
    }
  });
  
  if (children) {
    if (Array.isArray(children)) {
      children.forEach(child => {
        if (child) {
          el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
        }
      });
    } else if (typeof children === 'string') {
      el.textContent = children;
    } else {
      el.appendChild(children);
    }
  }
  
  return el;
}

/**
 * Debounce function calls
 * @param {Function} fn - Function to debounce
 * @param {number} delay - Delay in milliseconds
 * @returns {Function} Debounced function
 */
function debounce(fn, delay) {
  let timeoutId;
  return function (...args) {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn.apply(this, args), delay);
  };
}

/**
 * Throttle function calls
 * @param {Function} fn - Function to throttle
 * @param {number} limit - Time limit in milliseconds
 * @returns {Function} Throttled function
 */
function throttle(fn, limit) {
  let inThrottle;
  return function (...args) {
    if (!inThrottle) {
      fn.apply(this, args);
      inThrottle = true;
      setTimeout(() => inThrottle = false, limit);
    }
  };
}

// ============================================================
// Form Utilities
// ============================================================

/**
 * Get form data as object
 * @param {HTMLFormElement|HTMLElement} form - Form element or container
 * @returns {Object} Form data object
 */
function getFormData(form) {
  const data = {};
  const inputs = form.querySelectorAll('input, select, textarea');
  
  inputs.forEach(input => {
    if (input.name) {
      if (input.type === 'checkbox') {
        data[input.name] = input.checked;
      } else if (input.type === 'number' || input.dataset.type === 'number') {
        data[input.name] = parseFloat(input.value) || 0;
      } else {
        data[input.name] = input.value;
      }
    }
  });
  
  return data;
}

/**
 * Set form data from object
 * @param {HTMLFormElement|HTMLElement} form - Form element or container
 * @param {Object} data - Data to set
 */
function setFormData(form, data) {
  Object.entries(data).forEach(([key, value]) => {
    const input = form.querySelector(`[name="${key}"]`);
    if (input) {
      if (input.type === 'checkbox') {
        input.checked = Boolean(value);
      } else {
        input.value = value ?? '';
      }
    }
  });
}

/**
 * Validate required fields
 * @param {HTMLFormElement|HTMLElement} form - Form element or container
 * @returns {boolean} True if valid
 */
function validateRequired(form) {
  const required = form.querySelectorAll('[required]');
  let valid = true;
  
  required.forEach(field => {
    if (!field.value.trim()) {
      field.classList.add('invalid');
      valid = false;
    } else {
      field.classList.remove('invalid');
    }
  });
  
  return valid;
}

// ============================================================
// List/Table Utilities
// ============================================================

/**
 * Render a list from data
 * @param {Array} items - Array of items
 * @param {Function} renderFn - Function to render each item
 * @param {HTMLElement} container - Container element
 * @param {Object} options - Options { emptyMessage, onSelect }
 */
function renderList(items, renderFn, container, options = {}) {
  container.innerHTML = '';
  
  if (!items || items.length === 0) {
    if (options.emptyMessage) {
      container.innerHTML = `<div class="text-muted text-small" style="padding: 16px; text-align: center;">${options.emptyMessage}</div>`;
    }
    return;
  }
  
  items.forEach((item, index) => {
    const el = renderFn(item, index);
    if (el) {
      if (options.onSelect) {
        el.addEventListener('click', () => options.onSelect(item, index));
      }
      container.appendChild(el);
    }
  });
}

/**
 * Create a list item element
 * @param {Object} options - { title, subtitle, active, data }
 * @returns {HTMLElement} List item element
 */
function createListItem(options = {}) {
  const item = createElement('div', {
    className: `list-item ${options.active ? 'active' : ''}`
  });
  
  const content = createElement('div', { className: 'list-item-content' });
  
  if (options.title) {
    content.appendChild(createElement('div', { className: 'list-item-title' }, options.title));
  }
  
  if (options.subtitle) {
    content.appendChild(createElement('div', { className: 'list-item-subtitle' }, options.subtitle));
  }
  
  item.appendChild(content);
  
  if (options.data) {
    Object.entries(options.data).forEach(([key, value]) => {
      item.dataset[key] = value;
    });
  }
  
  return item;
}

// ============================================================
// Modal/Dialog Utilities
// ============================================================

/**
 * Show confirmation dialog
 * @param {string} message - Confirmation message
 * @returns {Promise<boolean>} True if confirmed
 */
async function confirmDialog(message) {
  return new Promise((resolve) => {
    const confirmed = window.confirm(message);
    resolve(confirmed);
  });
}

/**
 * Show prompt dialog
 * @param {string} message - Prompt message
 * @param {string} defaultValue - Default value
 * @returns {Promise<string|null>} User input or null if cancelled
 */
async function promptDialog(message, defaultValue = '') {
  return new Promise((resolve) => {
    const result = window.prompt(message, defaultValue);
    resolve(result);
  });
}

// ============================================================
// Async Utilities
// ============================================================

/**
 * Wrap async function with loading state
 * @param {Function} fn - Async function
 * @param {Object} options - { loadingMessage, successMessage, errorMessage }
 * @returns {Function} Wrapped function
 */
function withLoading(fn, options = {}) {
  return async function (...args) {
    const statusEl = document.getElementById('status-message');
    
    try {
      if (options.loadingMessage) {
        showStatus(options.loadingMessage, 'info');
      }
      
      const result = await fn.apply(this, args);
      
      if (options.successMessage) {
        showStatus(options.successMessage, 'success');
      }
      
      return result;
    } catch (error) {
      const message = options.errorMessage || error.message || 'An error occurred';
      showStatus(message, 'error');
      throw error;
    }
  };
}

/**
 * Retry async operation with exponential backoff
 * @param {Function} fn - Async function
 * @param {number} maxRetries - Maximum retries
 * @param {number} delay - Initial delay in ms
 * @returns {Promise} Result of fn
 */
async function retryAsync(fn, maxRetries = 3, delay = 1000) {
  let lastError;
  
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (i < maxRetries - 1) {
        await new Promise(resolve => setTimeout(resolve, delay * Math.pow(2, i)));
      }
    }
  }
  
  throw lastError;
}

// ============================================================
// Export for module systems (if needed)
// ============================================================

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    initTheme,
    applyTheme,
    showStatus,
    clearStatus,
    createElement,
    debounce,
    throttle,
    getFormData,
    setFormData,
    validateRequired,
    renderList,
    createListItem,
    confirmDialog,
    promptDialog,
    withLoading,
    retryAsync
  };
}
