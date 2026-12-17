/**
 * @file Configuration window embedders tab module.
 * @description Embedder configuration and vector store management.
 */

// ============================================================
// Embedders Tab
// ============================================================

async function initEmbeddersTab() {
  // Setup provider selection
  document.querySelectorAll('.provider-option').forEach(option => {
    option.addEventListener('click', () => selectEmbedderProvider(option.dataset.provider));
  });
  
  // Setup buttons
  document.getElementById('btn-fetch-ollama-models').addEventListener('click', fetchOllamaModels);
  document.getElementById('btn-fetch-lm-models').addEventListener('click', fetchLmStudioModels);
  document.getElementById('btn-test-ollama').addEventListener('click', testOllamaConnection);
  document.getElementById('btn-test-lmstudio').addEventListener('click', testLmStudioConnection);
  document.getElementById('btn-test-embed').addEventListener('click', testEmbedding);
  document.getElementById('btn-reindex').addEventListener('click', reindexAll);
  document.getElementById('btn-clear-db').addEventListener('click', clearDatabase);
  document.getElementById('btn-save-embedder').addEventListener('click', saveEmbedderSettings);
  
  // Load current config
  await loadEmbedderConfig();
  await loadVectorStoreStats();
}

async function loadEmbedderConfig() {
  try {
    const config = await window.songApi.getEmbedderConfig();
    if (config) {
      selectEmbedderProvider(config.provider || 'none');
      
      document.getElementById('ollama-endpoint').value = config.ollamaEndpoint || 'http://localhost:11434';
      document.getElementById('ollama-model').value = config.ollamaModel || '';
      document.getElementById('lmstudio-endpoint').value = config.lmStudioEndpoint || 'http://localhost:1234';
      document.getElementById('lmstudio-model').value = config.lmStudioModel || '';
    }
  } catch (error) {
    console.error('Failed to load embedder config:', error);
  }
}

function selectEmbedderProvider(provider) {
  // Update radio buttons
  document.querySelectorAll('input[name="embedder-provider"]').forEach(radio => {
    radio.checked = radio.value === provider;
  });
  
  // Update visual selection
  document.querySelectorAll('.provider-option').forEach(option => {
    option.classList.toggle('selected', option.dataset.provider === provider);
  });
  
  // Show/hide provider-specific settings
  document.getElementById('ollama-settings').style.display = provider === 'ollama' ? 'block' : 'none';
  document.getElementById('lmstudio-settings').style.display = provider === 'lmstudio' ? 'block' : 'none';
}

async function fetchOllamaModels() {
  const endpoint = document.getElementById('ollama-endpoint').value;
  const select = document.getElementById('ollama-model');
  
  select.innerHTML = '<option>Loading...</option>';
  select.disabled = true;
  
  try {
    const models = await window.songApi.fetchEmbedderModels('ollama');
    select.innerHTML = '<option value="">Select a model...</option>';
    
    models.forEach(model => {
      const option = createElement('option', { value: model }, model);
      select.appendChild(option);
    });
    
    select.disabled = false;
    showStatus('Models fetched successfully', 'success');
  } catch (error) {
    select.innerHTML = '<option value="">Failed to fetch</option>';
    select.disabled = false;
    showStatus('Failed to fetch models: ' + error.message, 'error');
  }
}

async function fetchLmStudioModels() {
  const endpoint = document.getElementById('lmstudio-endpoint').value;
  const select = document.getElementById('lmstudio-model');
  
  select.innerHTML = '<option>Loading...</option>';
  select.disabled = true;
  
  try {
    const models = await window.songApi.fetchEmbedderModels('lmstudio');
    select.innerHTML = '<option value="">Select a model...</option>';
    
    models.forEach(model => {
      const option = createElement('option', { value: model }, model);
      select.appendChild(option);
    });
    
    select.disabled = false;
    showStatus('Models fetched successfully', 'success');
  } catch (error) {
    select.innerHTML = '<option value="">Failed to fetch</option>';
    select.disabled = false;
    showStatus('Failed to fetch models: ' + error.message, 'error');
  }
}

async function testOllamaConnection() {
  showStatus('Testing Ollama connection...', 'info');
  
  try {
    const result = await window.songApi.testEmbedderConnection({
      provider: 'ollama',
      ollamaEndpoint: document.getElementById('ollama-endpoint').value
    });
    
    if (result.success) {
      showStatus('Ollama connection successful!', 'success');
    } else {
      showStatus('Connection failed: ' + result.error, 'error');
    }
  } catch (error) {
    showStatus('Connection failed: ' + error.message, 'error');
  }
}

async function testLmStudioConnection() {
  showStatus('Testing LM Studio connection...', 'info');
  
  try {
    const result = await window.songApi.testEmbedderConnection({
      provider: 'lmstudio',
      lmStudioEndpoint: document.getElementById('lmstudio-endpoint').value
    });
    
    if (result.success) {
      showStatus('LM Studio connection successful!', 'success');
    } else {
      showStatus('Connection failed: ' + result.error, 'error');
    }
  } catch (error) {
    showStatus('Connection failed: ' + error.message, 'error');
  }
}

async function testEmbedding() {
  const text = document.getElementById('test-embed-text').value.trim();
  if (!text) {
    showStatus('Please enter text to embed', 'warning');
    return;
  }
  
  showStatus('Generating embedding...', 'info');
  
  try {
    const result = await window.songApi.testEmbed(text);
    
    if (result.success) {
      document.getElementById('embed-result').style.display = 'block';
      
      // Show preview (first few values)
      const preview = result.embedding.slice(0, 5).map(v => v.toFixed(6)).join(', ') + '...';
      document.getElementById('embed-preview').textContent = preview;
      document.getElementById('embed-dimensions').textContent = result.embedding.length;
      document.getElementById('embed-tokens').textContent = result.tokens || 'unknown';
      
      showStatus('Embedding generated successfully', 'success');
    } else {
      showStatus('Failed to generate embedding: ' + result.error, 'error');
    }
  } catch (error) {
    showStatus('Failed to generate embedding: ' + error.message, 'error');
  }
}

async function loadVectorStoreStats() {
  try {
    const stats = await window.songApi.getVectorStoreStats();
    const statusEl = document.getElementById('vector-store-status');
    
    if (stats) {
      statusEl.innerHTML = `
        <div>Documents: ${stats.documentCount || 0}</div>
        <div>Status: ${stats.status || 'unknown'}</div>
      `;
    } else {
      statusEl.textContent = 'No data available';
    }
  } catch (error) {
    document.getElementById('vector-store-status').textContent = 'Failed to load stats';
  }
}

async function reindexAll() {
  const confirmed = await confirmDialog('Re-index all documents? This may take a while.');
  if (!confirmed) return;
  
  showStatus('Re-indexing documents...', 'info');
  
  try {
    await window.songApi.reindexAll();
    showStatus('Re-indexing complete', 'success');
    await loadVectorStoreStats();
  } catch (error) {
    showStatus('Re-indexing failed: ' + error.message, 'error');
  }
}

async function clearDatabase() {
  const confirmed = await confirmDialog('Clear all vector data? This cannot be undone.');
  if (!confirmed) return;
  
  try {
    await window.songApi.clearVectorStore();
    showStatus('Database cleared', 'success');
    await loadVectorStoreStats();
  } catch (error) {
    showStatus('Failed to clear database: ' + error.message, 'error');
  }
}

async function saveEmbedderSettings() {
  const provider = document.querySelector('input[name="embedder-provider"]:checked')?.value || 'none';
  
  const config = {
    provider,
    ollamaEndpoint: document.getElementById('ollama-endpoint').value,
    ollamaModel: document.getElementById('ollama-model').value,
    lmStudioEndpoint: document.getElementById('lmstudio-endpoint').value,
    lmStudioModel: document.getElementById('lmstudio-model').value
  };
  
  try {
    await window.songApi.saveEmbedderConfig(config);
    showStatus('Embedder settings saved', 'success');
  } catch (error) {
    showStatus('Failed to save settings: ' + error.message, 'error');
  }
}

