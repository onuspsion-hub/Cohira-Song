/**
 * @file Renderer chat document-open module.
 * @description Opens supported files in CodeView and prepares a chat prompt.
 */

// ====== DOCUMENT OPEN ======
/**
 * Open selected files in CodeView or add unsupported file paths to the composer.
 * @returns {Promise<void>}
 */
async function handleOpenDocument(filePaths = undefined) {
  uploadBtn.disabled = true;
  uploadBtn.style.opacity = '0.4';

  try {
    const result = await window.songApi.openDocumentInCodeView(filePaths);

    if (result.error) {
      appendSystemMessage(`✗ ${result.error}`, true);
      return;
    }
    if (result.canceled || !result.files?.length) return;

    const prompts = [];
    for (const file of result.files) {
      if (file.error) {
        appendSystemMessage(`✗ ${file.fileName} — ${file.error}`, true);
      } else if (file.opened) {
        prompts.push(
          `I opened "${file.fileName}" in CodeView (workspace: ${file.codeViewName}; path: ${file.path}). ` +
          `File size: ${formatDocumentSize(file.sizeBytes)}. If it is small, you can read it in full; ` +
          `if it is large, do not try to read the entire file—inspect only the relevant sections.`
        );
      } else {
        prompts.push(`Please inspect this file: ${file.path}`);
      }
    }

    if (prompts.length > 0) {
      const draft = chatInput.value.trimEnd();
      chatInput.value = [draft, ...prompts].filter(Boolean).join('\n\n');
      chatInput.dispatchEvent(new Event('input', { bubbles: true }));
      chatInput.focus();
      appendSystemMessage('File details added to the chat input. Review and send when ready.', false);
    }

  } catch (err) {
    console.error('[Renderer] Could not open document:', err);
    appendSystemMessage(`✗ Could not open document: ${err.message || err}`, true);
  } finally {
    uploadBtn.disabled = false;
    uploadBtn.style.opacity = '';
  }
}

function formatDocumentSize(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;

  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes / 1024;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unitIndex]} (${bytes} bytes)`;
}
