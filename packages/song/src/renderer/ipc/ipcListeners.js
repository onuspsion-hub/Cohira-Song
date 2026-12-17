/**
 * @file Renderer IPC listeners module.
 * @description IPC event listeners from the main process for tool, streaming, and UI updates.
 */

// ====== IPC LISTENERS ======
/**
 * Attach all IPC event listeners from the main process.
 * @returns {void}
 */
function setupIpcListeners() {
  // Listen for active tool changes
  if (window.songApi && window.songApi.onActiveToolChanged) {
    window.songApi.onActiveToolChanged((payload) => {
      handleActiveToolChanged(payload);
    });
  }

  if (window.songApi && window.songApi.onWorkspaceUpdated) {
    window.songApi.onWorkspaceUpdated(async ({ workspaceId, workspace, action }) => {
      if (action === 'deleted' && workspaceId === currentWorkspaceId) {
        await syncShellSelectorsToWorkspace(null);
        return;
      }
      if (workspaceId !== currentWorkspaceId) return;
      if (workspace) {
        shellCurrentWorkspace = workspace;
        workspaceSettings = {
          showReasoning: workspace.showReasoning || false
        };
        window.workspaceSettings = workspaceSettings;
      }
      await syncShellSelectorsToWorkspace(currentWorkspaceId);
    });
  }
  
  // Listen for tool status updates
  if (window.songApi && window.songApi.onToolStatusUpdated) {
    window.songApi.onToolStatusUpdated((payload) => {
      handleToolStatusUpdated(payload);
    });
  }
  
  // Listen for tool redocked events
  if (window.songApi && window.songApi.onToolRedocked) {
    window.songApi.onToolRedocked((payload) => {
      handleToolRedocked(payload);
    });
  }

  // Listen for services/tool list updates → repopulate tool selector
  if (window.songApi && window.songApi.onServicesUpdated) {
    window.songApi.onServicesUpdated((tools) => {
      renderToolSelector(tools);
    });
  }

  // JSON-RPC tools are managed from the configuration window; do not add them
  // to the main tool selector because they cannot be started/stopped/docked.

  // Tool launched by process spawn
  if (window.songApi && window.songApi.onToolLaunched) {
    window.songApi.onToolLaunched(({ toolId }) => {
      appendSystemMessage(`▶ Tool "${toolId}" launched`);
      const tool = (window._lastToolList || []).find(t => t.toolId === toolId);
      updateStartStopButtons(tool || null, 'running', window._nativeToolEmbedded);
      if (tool && tool.uiUrl) {
        loadWebviewUrl(tool.uiUrl);
      } else if (tool && activeToolId === toolId) {
        showNativeCard(toolId);
        // Only send panel bounds (which triggers embed) if the tool is not
        // configured to start undocked. Undocked tools wait for the Dock button.
        // tool.dockedByDefault is the effective (service-level) value.
        const dockedByDefault = tool.dockedByDefault !== false;
        if (dockedByDefault) {
          sendToolPanelBounds();
        }
      }
      // If this tool is configured to enter chat-only mode on activation, do so
      // now that it is actually running (the start button was pressed).
      if (tool && tool.chatOnlyOnActivate && activeToolId === toolId && typeof setChatOnlyMode === 'function') {
        setChatOnlyMode(true);
      }
    });
  }

  // Native window embedded — send fresh bounds so it fills the panel
  if (window.songApi && window.songApi.onToolNativeEmbedded) {
    window.songApi.onToolNativeEmbedded(({ toolId, success, positioned }) => {
      if (toolId === activeToolId) {
        window._nativeToolEmbedded = !!success;
        const tool = (window._lastToolList || []).find(t => t.toolId === toolId);
        updateStartStopButtons(tool || null, 'running', window._nativeToolEmbedded);
      }
      if (success) {
        if (positioned) {
          appendSystemMessage(`🪟 Native "${toolId}" positioned via bridge`);
        } else {
          appendSystemMessage(`🪟 Native "${toolId}" running — window not controlled by Song`);
        }
        // Update the native card if it's the active tool
        if (toolId === activeToolId) {
          showNativeCard(toolId, positioned);
        }
      } else {
        appendSystemMessage(`Failed to position "${toolId}" via bridge`, true);
      }
    });
  }

  // Tool process stopped
  if (window.songApi && window.songApi.onToolStopped) {
    window.songApi.onToolStopped(({ toolId, code, error }) => {
      const msg = error
        ? `✘ Tool "${toolId}" failed to start: ${formatUserError(error)}`
        : `■ Tool "${toolId}" stopped (exit ${code ?? '?'})`;
      appendSystemMessage(msg, !!error);
      const tool = (window._lastToolList || []).find(t => t.toolId === toolId);
      if (toolId === activeToolId) {
        window._nativeToolEmbedded = false;
      }
      updateStartStopButtons(tool || null, error ? 'error' : 'stopped', window._nativeToolEmbedded);
      // Clear the WebContentsView if the stopped tool is the active one
      if (toolId === activeToolId) {
        showPlaceholder();
      }
    });
  }

  // Tool primed — activated and ready to use
  if (window.songApi && window.songApi.onToolPrimed) {
    window.songApi.onToolPrimed((payload) => {
      if (!payload) return;
      if (
        Object.prototype.hasOwnProperty.call(payload, 'workspaceId') &&
        payload.workspaceId !== currentWorkspaceId
      ) return;
      const { name, capabilities, quickStart, port, description, tools, tooldocs } = payload;

      // Format capabilities list (show first 5)
      const capsList = capabilities.slice(0, 5).join(', ');
      const moreCaps = capabilities.length > 5 ? ` (+${capabilities.length - 5} more)` : '';

      // Build the priming message
      let message = `**${name}** is now active and ready to use.`;

      if (description) {
        message += `\n\n${description}`;
      }

      message += `\n\n**Capabilities:** ${capsList}${moreCaps}`;

      if (quickStart) {
        message += `\n\n**Quick Start:** ${quickStart}`;
      }

      message += `\n\nPort: ${port} | Status: running`;

      // Add helper examples if available
      if (tools && tools.ai_helpers) {
        const helpers = Object.entries(tools.ai_helpers).slice(0, 2);
        if (helpers.length > 0) {
          message += '\n\n**Examples:**';
          helpers.forEach(([name, desc]) => {
            message += `\n- ${name}: ${desc}`;
          });
        }
      }

      // Add tooldocs info if available
      if (tooldocs && tooldocs.files && tooldocs.files.length > 0) {
        message += '\n\n📚 **Documentation auto-loaded into CodeView:**';
        for (const doc of tooldocs.files) {
          message += `\n- \`${doc.name}\` (${doc.lineCount} lines) — use cv_get_content("${doc.name}") to read`;
        }
      }

      appendSystemMessage(message);
    });
  }

  // Live chat streaming updates — also receive tool-call / message-updated events
  if (window.songApi && window.songApi.onChatStream) {
    window.songApi.onChatStream(({ workspaceId, message }) => {
      if (!workspaceId || workspaceId !== currentWorkspaceId) {
        return;
      }
      if (!message) {
        return;
      }
      
      // System messages (errors, notices) — render directly so provider errors
      // (e.g. HTTP 402 out-of-credits) surface in chat instead of silently
      // disappearing. The main process emits these via addMessage('system', ...).
      if (message.role === 'system') {
        appendMessage('system', message.content, null, null, message.timestamp, message.metadata || {});
        scrollToBottom();
        return;
      }

      // Tool-call in-flight: render directly
      if (message.role === 'tool') {
        console.log('[onChatStream] tool message received:', {
          id: message.id,
          contentLength: message.content?.length,
          metadata: message.metadata
        });
        // Ensure message id is passed so updates can target the same bubble
        const meta = Object.assign({}, message.metadata || {}, { messageId: message.id });
        appendMessage('tool', message.content, null, null, message.timestamp, meta);
        scrollToBottom();
        return;
      }
      
      // Handle streaming updates for chronological messages
      // These are messages created by assistant-stream-started events
      if (message.metadata && message.metadata.isStreamingUpdate) {
        // Check if this is a chronological message (has a specific message ID)
        if (message.id && message.metadata?.isChronological) {
          // Update the specific streaming bubble
          updateStreamingAssistantBubble(message.id, message.content, message.reasoning);
        } else {
          // Legacy: update the old streaming indicator
          const typingIndicator = ensureTypingIndicator();
          updateStreamingIndicator(message.content || '', message.reasoning || '');
          if (message.reasoning && message.reasoning.trim()) {
            updateReasoningDuringToolExecution(message.reasoning);
          }
        }
        return;
      }
      
      // For non-streaming assistant messages
      if (message.role === 'assistant') {
        if (message.id && message.metadata?.isChronological) {
          // This is a chronological message - it should have been created by assistant-stream-started
          // Just update it in case it wasn't
          updateStreamingAssistantBubble(message.id, message.content, message.reasoning);
        } else {
          // Legacy: update the streaming indicator
          const typingIndicator = document.getElementById('typingIndicator');
          if (typingIndicator && message.content) {
            updateStreamingIndicator(message.content || '', message.reasoning || '');
          }
        }
      }
    });
  }
  
  // Tool call status updates (legacy - kept for backward compatibility)
  if (window.songApi && window.songApi.onToolCallStatus) {
    window.songApi.onToolCallStatus(({ workspaceId, status }) => {
      if (!workspaceId || workspaceId !== currentWorkspaceId) return;
      if (!status) return;
      
      // Find the tool call bubble in the DOM and update its styling
      const toolBubbles = document.querySelectorAll('.msg-tool-bubble');
      toolBubbles.forEach(bubble => {
        // Check if this bubble corresponds to the tool call
        // We'll need to match by tool name and args or by a data attribute
        if (bubble.textContent.includes(status.name)) {
          // Remove any existing status classes
          bubble.classList.remove('in-progress', 'completed', 'failed');
          // Add the new status class
          bubble.classList.add(status.status);
        }
      });
    });
  }
  
  // NEW: Chronological streaming events for clean message sequencing
  // These events ensure messages appear in strict chronological order
  
  // When a new assistant response turn starts
  if (window.songApi && window.songApi.onAssistantStreamStarted) {
    window.songApi.onAssistantStreamStarted(({ workspaceId, data }) => {
      if (!workspaceId || workspaceId !== currentWorkspaceId) return;
      if (!data || !data.messageId) return;
      
      console.log('[onAssistantStreamStarted] Creating new assistant bubble:', {
        messageId: data.messageId,
        turnNumber: data.turnNumber
      });
      
      // Create a new streaming assistant bubble
      createStreamingAssistantBubble(data.messageId, data.turnNumber, workspaceId);
    });
  }
  
  // When a tool call starts - create the tool bubble immediately
  if (window.songApi && window.songApi.onToolCallStarted) {
    window.songApi.onToolCallStarted(({ workspaceId, data }) => {
      if (!workspaceId || workspaceId !== currentWorkspaceId) return;
      if (!data || !data.id) return;
      
      console.log('[onToolCallStarted] Creating tool bubble:', {
        toolCallId: data.id,
        toolName: data.name,
        turnNumber: data.turnNumber
      });
      
      // Create the tool bubble immediately with in-progress status
      const meta = {
        toolCallId: data.id,
        toolName: data.name,
        toolArgs: data.args,
        toolStatus: 'in-progress',
        turnNumber: data.turnNumber,
        isChronological: true
      };
      
      appendMessage('tool', '', null, null, data.timestamp, meta);
    });
  }
  
  // When a tool call completes - update with the result
  if (window.songApi && window.songApi.onToolCallCompleted) {
    window.songApi.onToolCallCompleted(({ workspaceId, data }) => {
      if (!workspaceId || workspaceId !== currentWorkspaceId) return;
      if (!data || !data.id) return;
      
      console.log('[onToolCallCompleted] Updating tool bubble:', {
        toolCallId: data.id,
        toolName: data.name,
        status: data.status,
        hasResult: !!data.result
      });
      
      // Update the existing tool bubble with the result
      const content = data.result || data.error || '';
      const meta = {
        toolCallId: data.id,
        toolName: data.name,
        toolArgs: data.args,
        toolStatus: data.status,
        turnNumber: data.turnNumber,
        isChronological: true
      };
      
      // Find and update the existing tool bubble
      const msgId = `tool-${data.id}`;
      const existingBubble = messagesContainer.querySelector(`.msg-tool-bubble[data-msg-id="${msgId}"]`);
      
      if (existingBubble) {
        updateToolBubbleContent(existingBubble, content, meta);
        existingBubble.classList.remove('in-progress', 'completed', 'failed');
        existingBubble.classList.add(data.status);
      } else {
        // Bubble doesn't exist, create it
        appendMessage('tool', content, null, null, data.timestamp, meta);
      }
    });
  }
  
  // When an assistant stream ends - finalize the message
  if (window.songApi && window.songApi.onAssistantStreamEnded) {
    window.songApi.onAssistantStreamEnded(({ workspaceId, data }) => {
      if (!workspaceId || workspaceId !== currentWorkspaceId) return;
      if (!data || !data.messageId) return;
      
      console.log('[onAssistantStreamEnded] Finalizing assistant bubble:', {
        messageId: data.messageId,
        contentLength: data.content?.length,
        turnNumber: data.turnNumber
      });
      
      // Finalize the streaming assistant bubble
      finalizeStreamingAssistantBubble(data.messageId, data.content, data.reasoning);
    });
  }

  // Workspace busy-state: notify the tab strip so background tabs can show a
  // persistent "working" spinner while their turn runs (even when not active).
  if (window.songApi && window.songApi.onWorkspaceBusyChanged) {
    window.songApi.onWorkspaceBusyChanged(({ workspaceId, isBusy }) => {
      if (!workspaceId) return;
      setProcessing(!!isBusy, workspaceId);
      if (typeof window.updateTabBusy === 'function') {
        window.updateTabBusy(workspaceId, !!isBusy);
      }
    });
  }

  // Push events from external sources (JSON-RPC WebSocket, MCP notifications)
  if (window.songApi && window.songApi.onPushEvent) {
    window.songApi.onPushEvent((event) => {
      if (!event) return;
      // Tool (JSON-RPC) events/errors go to the model as tool context, not chat.
      if (event.source === 'jsonrpc') return;
      const formatted = `🔔 [${event.source}:${event.endpointId}] ${event.method}: ${JSON.stringify(event.params)}`;
      appendSystemMessage(formatted);
    });
  }

  // Load initial tool list
  if (window.songApi && window.songApi.listTools) {
    window.songApi.listTools().then(tools => {
      renderToolSelector(tools || []);
    }).catch(() => {});
  }

  console.log('[Renderer] IPC listeners registered');
}
