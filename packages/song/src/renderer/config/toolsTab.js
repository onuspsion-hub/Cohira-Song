/**
 * @file Configuration window external tools tab module.
 * @description External tool registration, launch, and management.
 */

// ============================================================
// External Tools Tab
// ============================================================

/**
 * Build a field label with a "?" help dot. The dot carries a data-tip that
 * core/tooltip.js renders on hover or keyboard focus.
 * @param {string} text - Label text.
 * @param {string} tip - Explanation (newlines become separate lines).
 * @returns {HTMLElement}
 */
function toolLabel(text, tip) {
  const label = createElement('label', { className: 'form-label' }, text);
  label.appendChild(createElement('button', {
    type: 'button',
    className: 'help-dot',
    'aria-label': 'Help',
    dataset: { tip }
  }, '?'));
  return label;
}

async function initExternalToolsTab() {
  await loadExternalTools();

  document.getElementById('btn-refresh-tools').addEventListener('click', loadExternalTools);
  document.getElementById('btn-add-tool').addEventListener('click', showAddToolPanel);
  document.getElementById('btn-clear-all-tools').addEventListener('click', clearAllTools);
  document.getElementById('btn-browse-tools').addEventListener('click', openToolsFolder);

  // Listen for service updates
  window.songApi.onServicesUpdated(() => {
    loadExternalTools();
  });
}

async function loadExternalTools() {
  try {
    // Use new installed tools API instead of discovery
    const tools = await window.songApi.listInstalledTools();
    externalTools = tools || [];
    renderExternalToolList();
  } catch (error) {
    showStatus('Failed to load tools: ' + error.message, 'error');
  }
}

function renderExternalToolList() {
  const container = document.getElementById('external-tool-list');
  container.innerHTML = '';

  if (externalTools.length === 0) {
    container.innerHTML = '<div class="empty-state"><strong>No tools installed</strong>Click Get Tools to download the .songtool files you want, then click Add Tool.</div>';
    return;
  }

  externalTools.forEach(tool => {
    const statusClass = `status-${tool.status || 'stopped'}`;
    // Get display name from various sources
    const displayName = tool.manifest?.name ||
                       tool.manifest?.application ||
                       tool.manifest?.id ||
                       tool.toolId ||
                       'Unnamed Tool';
    const item = createElement('div', {
      className: `list-item ${tool.toolId === currentToolId ? 'active' : ''}`,
      dataset: { id: tool.toolId }
    }, [
      createElement('div', { className: 'list-item-content' }, [
        createElement('div', { className: 'list-item-title' }, displayName),
        createElement('div', { className: 'list-item-subtitle' },
          `Port ${tool.port || 'none'} • ${tool.status || 'unknown'}`
        )
      ]),
      createElement('span', { className: `badge ${statusClass}` }, tool.status || 'unknown')
    ]);

    item.addEventListener('click', () => selectExternalTool(tool.toolId));
    container.appendChild(item);
  });
}

function selectExternalTool(toolId) {
  currentToolId = toolId;
  renderExternalToolList();
  renderToolDetail();
}

function renderToolDetail() {
  const panel = document.getElementById('tool-detail-panel');
  const tool = externalTools.find(t => t.toolId === currentToolId);

  if (!tool) {
    panel.innerHTML = `
      <div class="tool-detail-empty">
        <p>Select a tool</p>
        <p>Choose an installed tool from the list to edit its launch command, port, URL, and status.</p>
      </div>
    `;
    return;
  }

  const statusOptions = ['running', 'idle', 'stopped', 'error', 'disabled'];
  const statusSelect = createElement('select', {
    className: 'form-select',
    id: 'tool-status'
  }, statusOptions.map(s =>
    createElement('option', { value: s, selected: tool.status === s }, s)
  ));

  // Get display name from various sources
  const displayName = tool.manifest?.name ||
                     tool.manifest?.application ||
                     tool.manifest?.id ||
                     tool.toolId ||
                     'Unnamed Tool';

  panel.innerHTML = '';
  panel.appendChild(createElement('div', { className: 'detail-surface' }, [
    createElement('div', { className: 'detail-header' }, [
      createElement('div', {}, [
        createElement('h3', {}, displayName),
        createElement('p', { className: 'description' }, tool.manifest?.description || 'Installed bridge tool')
      ]),
      createElement('span', { className: `badge status-${tool.status || 'stopped'}` }, tool.status || 'unknown')
    ]),

    createElement('div', { className: 'field-grid' }, [
      createElement('div', { className: 'form-group' }, [
        toolLabel('Tool ID', 'The tool\'s name inside Song. It is set by the tool package and does not change.'),
        createElement('input', {
          className: 'form-input',
          value: tool.toolId,
          disabled: true
        })
      ]),

      createElement('div', { className: 'form-group' }, [
        toolLabel('Port', 'The local network port the tool listens on for commands.\nSong picks a free one when you install it — you only need to change this if another program is already using it.'),
        createElement('input', {
          className: 'form-input',
          id: 'tool-port',
          value: tool.port || ''
        })
      ]),

      createElement('div', { className: 'form-group' }, [
        toolLabel('Status', 'Whether the tool is running right now.\nRunning = the AI can use it. Stopped = it is installed but not started.'),
        statusSelect
      ]),

      createElement('div', { className: 'form-group full-span' }, [
        toolLabel('Launch Command', 'The command Song runs to start this tool. It comes from the tool package — you rarely need to touch it.'),
        createElement('input', {
          className: 'form-input',
          id: 'tool-launch-command',
          value: tool.launchCommand || ''
        })
      ]),

      createElement('div', { className: 'form-group full-span' }, [
        toolLabel('Working Directory', 'The folder the tool runs from. It comes from the tool package.'),
        createElement('input', {
          className: 'form-input',
          id: 'tool-working-dir',
          value: tool.workingDir || ''
        })
      ]),

      createElement('div', { className: 'form-group full-span' }, [
        toolLabel('UI URL', 'If the tool has its own web interface, this is the address Song shows in the tool panel.\nLeave it empty for tools that open their own window.'),
        createElement('input', {
          className: 'form-input',
          id: 'tool-ui-url',
          value: tool.uiUrl || ''
        })
      ]),

      createElement('div', { className: 'form-group full-span' }, [
        createElement('label', { className: 'form-label' }, 'Chat-only mode on activate'),
        createElement('input', {
          type: 'checkbox',
          id: 'tool-chat-only',
          checked: !!tool.chatOnlyOnActivate
        }),
        createElement('p', { className: 'form-hint' },
          'When this tool is activated, collapse the window to chat-only sidebar mode.')
      ]),

      createElement('div', { className: 'form-group full-span' }, [
        createElement('label', { className: 'form-label' }, 'Dock by default'),
        createElement('input', {
          type: 'checkbox',
          id: 'tool-dock-default',
          checked: tool.dockedByDefault !== false
        }),
        createElement('p', { className: 'form-hint' },
          'Embed this tool into the Song tool window automatically when it launches. Only applies to native-window tools (e.g. FreeCAD, Blender).')
      ])
    ]),

    createElement('div', { className: 'form-actions' }, [
      createElement('button', {
        className: 'btn btn-primary',
        onclick: saveToolChanges
      }, 'Save Changes'),
      createElement('button', {
        className: 'btn',
        onclick: () => launchTool(tool.toolId),
        dataset: { tip: 'Start the tool now. It must be running before the AI can use it.' }
      }, 'Launch'),
      createElement('button', {
        className: 'btn',
        onclick: () => stopTool(tool.toolId),
        dataset: { tip: 'Stop the tool. It stays installed — you can start it again any time.' }
      }, 'Stop'),

      createElement('button', {
        className: 'btn btn-danger',
        onclick: () => removeTool(tool.toolId),
        dataset: { tip: 'Uninstall the tool and delete its files. You can always install it again from the tools folder.' }
      }, 'Remove')
    ])
  ]));
}

function showAddToolPanel() {
  currentToolId = null;
  const panel = document.getElementById('tool-detail-panel');

  panel.innerHTML = '';
  panel.appendChild(createElement('div', { className: 'detail-surface' }, [
    createElement('div', { className: 'detail-header' }, [
      createElement('div', {}, [
        createElement('h3', {}, 'Add Tool'),
        createElement('p', { className: 'description' }, 'Install a tool from a downloaded .songtool package.')
      ])
    ]),

    createElement('div', {
      className: 'drop-zone',
      id: 'tool-drop-zone',
      style: 'border: 2px dashed var(--border, #555); border-radius: 8px; padding: 24px; text-align: center; margin-bottom: 16px; color: var(--text-muted, #999);'
    }, [
      createElement('div', { style: 'font-size: 28px; margin-bottom: 8px;' }, '📦'),
      createElement('div', { style: 'font-weight: 600; margin-bottom: 4px;' }, 'Drag & drop a .songtool file here'),
      createElement('div', { style: 'font-size: 12px;' }, 'or use the Browse button below')
    ]),

    createElement('p', { className: 'description' },
      'Install a tool from a downloaded .songtool package, or from a local folder ' +
      'containing a bridge_context.json manifest. Dependencies are installed automatically.'
    ),

    createElement('div', { className: 'form-group' }, [
      toolLabel('Tool Package (.songtool)', 'The file you downloaded from the tools folder. This is the normal way to add a tool.'),
      createElement('div', { className: 'input-with-button' }, [
        createElement('input', {
          className: 'form-input',
          id: 'new-tool-package',
          placeholder: '/path/to/tool.songtool',
          readonly: true
        }),
        createElement('button', {
          className: 'btn',
          onclick: browseToolPackage
        }, 'Browse...')
      ])
    ]),

    createElement('div', { className: 'form-group' }, [
      toolLabel('Tool Directory', 'For developers: install straight from a folder containing a bridge_context.json file, instead of a packaged .songtool file.'),
      createElement('div', { className: 'input-with-button' }, [
        createElement('input', {
          className: 'form-input',
          id: 'new-tool-dir',
          placeholder: '/path/to/tool/directory',
          readonly: true
        }),
        createElement('button', {
          className: 'btn',
          onclick: browseToolDirectory
        }, 'Browse...')
      ])
    ]),

    createElement('div', { className: 'form-group', id: 'validation-results', style: 'display: none;' }, [
      createElement('label', { className: 'form-label' }, 'Validation Results'),
      createElement('div', { id: 'validation-output' })
    ]),

    createElement('div', { className: 'form-group', id: 'install-progress', style: 'display: none;' }, [
      createElement('label', { className: 'form-label' }, 'Installation Progress'),
      createElement('div', { className: 'status-message status-info', id: 'progress-message' }, 'Ready to install'),
      createElement('pre', { id: 'progress-output', style: 'font-size: 11px; max-height: 150px; overflow: auto; background: var(--surface); padding: 8px; border-radius: 4px; margin-top: 8px;' })
    ]),

    createElement('div', { className: 'form-actions' }, [
      createElement('button', {
        className: 'btn btn-primary',
        id: 'btn-install-tool',
        onclick: installNewTool,
        disabled: true
      }, 'Install Tool'),
      createElement('button', {
        className: 'btn',
        onclick: () => selectExternalTool(null)
      }, 'Cancel')
    ])
  ]));

  setupToolDropZone();
}

/**
 * Wire up drag-and-drop on the "Add Tool" drop zone so users can drop a
 * `.songtool` package directly onto the panel.
 * @returns {void}
 */
function setupToolDropZone() {
  const zone = document.getElementById('tool-drop-zone');
  if (!zone || !window.songApi || !window.songApi.installToolPackageWithProgress) return;

  const isSongtool = (e) => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || files.length === 0) return false;
    return Array.from(files).some((f) => f.name && f.name.toLowerCase().endsWith('.songtool'));
  };

  zone.addEventListener('dragover', (e) => {
    if (!isSongtool(e)) return;
    e.preventDefault();
    e.stopPropagation();
    zone.style.borderColor = 'var(--accent, #4a9eff)';
    zone.style.background = 'rgba(74, 158, 255, 0.08)';
  });

  zone.addEventListener('dragleave', () => {
    zone.style.borderColor = '';
    zone.style.background = '';
  });

  zone.addEventListener('drop', async (e) => {
    if (!isSongtool(e)) return;
    e.preventDefault();
    e.stopPropagation();
    zone.style.borderColor = '';
    zone.style.background = '';

    const files = Array.from(e.dataTransfer.files);
    const pkg = files.find((f) => f.name && f.name.toLowerCase().endsWith('.songtool'));
    if (!pkg) return;

    document.getElementById('new-tool-package').value = pkg.path;
    document.getElementById('btn-install-tool').disabled = false;
    showStatus(`Selected "${pkg.name}" — click Install Tool`, 'info');
  });
}

async function browseToolDirectory() {
  try {
    const result = await window.songApi.browseDirectory();
    if (!result || result.canceled) return;

    const dir = result.path;
    document.getElementById('new-tool-dir').value = dir;

    // Validate the directory
    const validationOutput = document.getElementById('validation-output');
    const validationResults = document.getElementById('validation-results');
    const installBtn = document.getElementById('btn-install-tool');

    validationResults.style.display = 'block';
    validationOutput.innerHTML = '<div class="text-muted">Validating...</div>';
    installBtn.disabled = true;

    const validationResult = await window.songApi.validateTool(dir);

    if (validationResult.valid) {
      validationOutput.innerHTML = `
        <div class="status-message status-success">✓ Valid tool manifest found</div>
        <div class="mt-2"><strong>Tool ID:</strong> ${validationResult.manifest.id || validationResult.manifest._service_id}</div>
        <div><strong>Name:</strong> ${validationResult.manifest.name || validationResult.manifest.application || 'N/A'}</div>
        ${validationResult.manifest.port ? `<div><strong>Port:</strong> ${validationResult.manifest.port}</div>` : ''}
        ${validationResult.warnings.length > 0 ? `
          <div class="mt-2"><strong>Warnings:</strong></div>
          <ul class="text-small" style="color: var(--text-muted);">
            ${validationResult.warnings.map(w => `<li>${w}</li>`).join('')}
          </ul>
        ` : ''}
      `;
      installBtn.disabled = false;
    } else {
      validationOutput.innerHTML = `
        <div class="status-message status-error">✗ Validation failed</div>
        <ul class="mt-2 text-small" style="color: var(--text-faint);">
          ${validationResult.errors.map(e => `<li>${e}</li>`).join('')}
        </ul>
      `;
    }
  } catch (error) {
    showStatus('Failed to browse directory: ' + error.message, 'error');
  }
}

async function browseToolPackage() {
  try {
    const result = await window.songApi.browseFile({
      title: 'Select a .songtool package',
      filters: [{ name: 'SONG Tool Package', extensions: ['songtool'] }]
    });
    if (!result || result.canceled || !result.path) return;

    const pkgPath = result.path;
    document.getElementById('new-tool-package').value = pkgPath;

    const installBtn = document.getElementById('btn-install-tool');
    installBtn.disabled = false;
  } catch (error) {
    showStatus('Failed to browse package: ' + error.message, 'error');
  }
}

async function installNewTool() {
  const pkgPath = document.getElementById('new-tool-package').value;
  const dir = document.getElementById('new-tool-dir').value;

  if (!pkgPath && !dir) {
    showStatus('Please select a .songtool package or a tool directory', 'error');
    return;
  }

  const installBtn = document.getElementById('btn-install-tool');
  const progressSection = document.getElementById('install-progress');
  const progressMessage = document.getElementById('progress-message');
  const progressOutput = document.getElementById('progress-output');

  installBtn.disabled = true;
  progressSection.style.display = 'block';
  progressOutput.textContent = '';

  // Listen for progress updates
  const removeListener = window.songApi.onToolInstallProgress((progress) => {
    if (progress.step) {
      progressMessage.textContent = progress.message || `Step: ${progress.step}`;
      progressMessage.className = 'status-message status-info';
    }
    if (progress.data) {
      progressOutput.textContent += progress.data;
      progressOutput.scrollTop = progressOutput.scrollHeight;
    }
  });

  try {
    const result = pkgPath
      ? await window.songApi.installToolPackageWithProgress(pkgPath, {})
      : await window.songApi.installToolWithProgress(dir, {});
    removeListener();

    if (result.success) {
      progressMessage.textContent = `Tool "${result.toolId}" installed successfully!`;
      progressMessage.className = 'status-message status-success';
      showStatus('Tool installed successfully', 'success');

      // Refresh the tool list
      await loadExternalTools();

      // Select the newly installed tool
      setTimeout(() => selectExternalTool(result.toolId), 500);
    } else {
      progressMessage.textContent = `Installation failed: ${result.error}`;
      progressMessage.className = 'status-message status-error';
      showStatus('Installation failed: ' + result.error, 'error');
      installBtn.disabled = false;
    }
  } catch (error) {
    removeListener();
    progressMessage.textContent = `Error: ${error.message}`;
    progressMessage.className = 'status-message status-error';
    showStatus('Installation error: ' + error.message, 'error');
    installBtn.disabled = false;
  }
}

// Legacy function - kept for compatibility but redirects to new flow
async function addNewTool() {
  showAddToolPanel();
}

async function saveToolChanges() {
  if (!currentToolId) return;

  try {
    const port = parseInt(document.getElementById('tool-port').value);
    const status = document.getElementById('tool-status').value;
    const launchCommand = document.getElementById('tool-launch-command').value;
    const workingDir = document.getElementById('tool-working-dir').value;
    const uiUrl = document.getElementById('tool-ui-url').value;
    const chatOnlyOnActivate = document.getElementById('tool-chat-only').checked;
    const dockedByDefault = document.getElementById('tool-dock-default').checked;

    await window.songApi.updateToolPort(currentToolId, port);
    await window.songApi.setToolStatus(currentToolId, status);
    await window.songApi.updateToolExtra(currentToolId, {
      launchCommand: launchCommand || null,
      workingDir: workingDir || null,
      uiUrl: uiUrl || null,
      chatOnlyOnActivate,
      dockedByDefault
    });

    showStatus('Tool settings saved', 'success');
    await loadExternalTools();
  } catch (error) {
    showStatus('Failed to save tool: ' + error.message, 'error');
  }
}

async function launchTool(toolId) {
  try {
    await window.songApi.launchTool(toolId);
    showStatus('Tool launched', 'success');
    await loadExternalTools();
  } catch (error) {
    showStatus('Failed to launch tool: ' + error.message, 'error');
  }
}

async function stopTool(toolId) {
  try {
    const stopped = await window.songApi.stopTool(toolId);
    if (!stopped?.success) throw new Error(stopped?.error?.message || stopped?.error || 'Tool stop failed');
    showStatus('Tool stopped', 'success');
    await loadExternalTools();
  } catch (error) {
    showStatus('Failed to stop tool: ' + error.message, 'error');
  }
}

async function removeTool(toolId) {
  const confirmed = await confirmDialog(
    `Remove tool "${toolId}"?\n\n` +
    `This will unregister the tool from Song AND delete its plugin directory.\n` +
    `This action cannot be undone.`
  );
  if (!confirmed) return;

  try {
    await window.songApi.removeTool(toolId);
    showStatus('Tool removed and plugin directory deleted', 'success');
    currentToolId = null;
    await loadExternalTools();
    renderToolDetail();
  } catch (error) {
    showStatus('Failed to remove tool: ' + error.message, 'error');
  }
}

async function clearAllTools() {
  const confirmed = await confirmDialog(
    'Clear ALL tools?\n\n' +
    'This will unregister ALL tools from Song AND delete their plugin directories.\n' +
    'Built-in tools will be unregistered but their directories will be preserved.\n' +
    'This action cannot be undone.'
  );
  if (!confirmed) return;

  try {
    const result = await window.songApi.clearAllTools();
    showStatus(`Cleared ${result.count} tools and deleted their directories`, 'success');
    currentToolId = null;
    await loadExternalTools();
    renderToolDetail();
  } catch (error) {
    showStatus('Failed to clear tools: ' + error.message, 'error');
  }
}

/**
 * Open the public tools folder in the user's browser. Song does not preload
 * tools — people download only the .songtool packages they want.
 */
const TOOLS_URL = 'https://github.com/onuspsion-hub/Cohira-Song/tree/main/tools';

function openToolsFolder() {
  if (window.songApi?.openExternal) {
    window.songApi.openExternal(TOOLS_URL);
  } else {
    window.open(TOOLS_URL, '_blank');
  }
}
