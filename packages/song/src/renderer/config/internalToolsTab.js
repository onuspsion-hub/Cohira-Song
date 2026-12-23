/**
 * @file Configuration window internal tools tab module.
 * @description Internal tool toggle and category management.
 */

// ============================================================
// Internal Tools Tab
// ============================================================

async function initInternalToolsTab() {
  // Setup buttons
  document.getElementById('btn-enable-all-tools').addEventListener('click', enableAllInternalTools);
  document.getElementById('btn-disable-all-tools').addEventListener('click', disableAllInternalTools);
  document.getElementById('btn-save-internal-tools').addEventListener('click', saveInternalTools);
  
  // Load tools
  await loadInternalTools();
  
  // Listen for updates
  window.songApi.onInternalToolsUpdated((tools) => {
    enabledInternalTools = tools;
    updateInternalToolsCheckboxes();
  });
}

async function loadInternalTools() {
  try {
    const [allTools, enabled] = await Promise.all([
      window.songApi.getInternalTools(),
      window.songApi.getEnabledInternalTools()
    ]);
    
    internalTools = allTools || [];
    enabledInternalTools = enabled || [];
    
    renderInternalTools();
  } catch (error) {
    showStatus('Failed to load internal tools: ' + error.message, 'error');
  }
}

function renderInternalTools() {
  const container = document.getElementById('internal-tools-container');
  container.innerHTML = '';
  
  // Group tools by category
  const categories = {};
  internalTools.forEach(tool => {
    if (!categories[tool.category]) {
      categories[tool.category] = [];
    }
    categories[tool.category].push(tool);
  });
  
  // Render each category
  Object.entries(categories).forEach(([category, tools]) => {
    const categoryEl = createElement('div', { className: 'tool-category' });
    
    // Header with actions
    const header = createElement('div', { className: 'tool-category-header' }, [
      createElement('h4', { className: 'tool-category-title' }, category),
      createElement('div', { className: 'tool-category-actions' }, [
        createElement('button', {
          className: 'btn btn-small',
          onclick: () => enableCategory(category)
        }, 'Enable All'),
        createElement('button', {
          className: 'btn btn-small',
          onclick: () => disableCategory(category)
        }, 'Disable All')
      ])
    ]);
    categoryEl.appendChild(header);
    
    // Tool grid
    const grid = createElement('div', { className: 'tool-grid' });
    
    tools.forEach(tool => {
      const isEnabled = enabledInternalTools.includes(tool.name);
      const card = createElement('div', { 
        className: `tool-card ${isEnabled ? '' : 'disabled'}` 
      });
      
      // Checkbox
      const checkbox = createElement('input', {
        className: 'tool-card-checkbox',
        type: 'checkbox',
        dataset: { tool: tool.name }
      });
      // Explicitly set checked state after creation
      checkbox.checked = isEnabled;
      checkbox.addEventListener('change', (e) => {
        toggleInternalTool(tool.name, e.target.checked);
        card.classList.toggle('disabled', !e.target.checked);
      });
      
      // Info
      const info = createElement('div', { className: 'tool-card-info' }, [
        createElement('div', { className: 'tool-card-name' }, [
          tool.name,
          tool.important ? createElement('span', {
            className: 'important-badge',
            dataset: { tip: 'Song recommends keeping this one on — most conversations need it.' }
          }, 'Important') : null
        ]),
        createElement('div', { className: 'tool-card-description' }, tool.description)
      ]);
      
      card.appendChild(checkbox);
      card.appendChild(info);
      grid.appendChild(card);
    });
    
    categoryEl.appendChild(grid);
    container.appendChild(categoryEl);
  });
}

function updateInternalToolsCheckboxes() {
  document.querySelectorAll('.tool-card-checkbox').forEach(checkbox => {
    const toolName = checkbox.dataset.tool;
    const isEnabled = enabledInternalTools.includes(toolName);
    checkbox.checked = isEnabled;
    checkbox.closest('.tool-card').classList.toggle('disabled', !isEnabled);
  });
}

function toggleInternalTool(toolName, enabled) {
  if (enabled) {
    if (!enabledInternalTools.includes(toolName)) {
      enabledInternalTools.push(toolName);
    }
  } else {
    const index = enabledInternalTools.indexOf(toolName);
    if (index > -1) {
      enabledInternalTools.splice(index, 1);
    }
  }
}

function enableCategory(category) {
  const toolsInCategory = internalTools.filter(t => t.category === category);
  toolsInCategory.forEach(tool => {
    if (!enabledInternalTools.includes(tool.name)) {
      enabledInternalTools.push(tool.name);
    }
  });
  updateInternalToolsCheckboxes();
}

function disableCategory(category) {
  const toolsInCategory = internalTools.filter(t => t.category === category);
  const toolNames = toolsInCategory.map(t => t.name);
  enabledInternalTools = enabledInternalTools.filter(name => !toolNames.includes(name));
  updateInternalToolsCheckboxes();
}

function enableAllInternalTools() {
  enabledInternalTools = internalTools.map(t => t.name);
  updateInternalToolsCheckboxes();
}

function disableAllInternalTools() {
  enabledInternalTools = [];
  updateInternalToolsCheckboxes();
}

async function saveInternalTools() {
  try {
    await window.songApi.setInternalToolsEnabled(enabledInternalTools);
    showStatus('Internal tools configuration saved', 'success');
  } catch (error) {
    showStatus('Failed to save: ' + error.message, 'error');
  }
}

