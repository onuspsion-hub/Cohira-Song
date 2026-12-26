/**
 * @file Agentic tool loop (OpenAI tool_calls schema).
 * @description Implements the main tool-calling loop with streaming support and event emission.
 */

const { TOOL_DEFINITIONS, getAllToolDefinitions } = require('./definitions');
const { executeTool } = require('./executor');
const { reactLoop } = require('./reactLoop');
const internalToolsState = require('../internalToolsState');
const eventBus = require('../eventBus');
const { logger } = require('../logger');
const { stripSpecialTokens } = require('../localModelOutput');
const localMedia = require('../localMedia');
const { randomUUID } = require('crypto');
const { waitForAbort } = require('../cancellation');

const MAX_ROUNDS = 200;

function hasVisibleText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

async function agenticLoop(callOnce, messages, opts = {}) {
  // tool call status updates will be emitted via opts.eventEmitter if provided
  opts.signal?.throwIfAborted();
  
  if (!opts.enableTools) {
    const result = await callOnce(messages, null);
    return typeof result === 'string' ? result : (result.content || '');
  }

  if (opts.useReact) {
    return reactLoop(callOnce, messages, { ...(opts.toolContext || {}), signal: opts.signal });
  }

  // Set tool processing state if event emitter is available
  if (opts.eventEmitter) {
    opts.eventEmitter.emit('tool-processing-started', opts.workspaceId);
  }

  const loopMessages = [...messages];
  localMedia.registerFromValue(loopMessages);
  let round = 0;
  const executedToolCalls = [];

  // Buffer for push events that arrive between model iterations
  const pendingPushEvents = [];

  // Listen for push events from external sources (JSON-RPC, MCP)
  const pushEventHandler = (event) => {
    localMedia.registerFromValue(event.params);
    const formatted = `[Push Event from ${event.source}:${event.endpointId}] ${event.method}: ${JSON.stringify(event.params)}`;
    logger.debug({ source: event.source, method: event.method }, '[AgenticLoop] Push event received');
    pendingPushEvents.push(formatted);
  };
  eventBus.on('push-event', pushEventHandler);

  // Track current turn's streaming message ID for chronological updates
  let currentStreamMessageId = null;

  try {
  while (round < MAX_ROUNDS) {
    opts.signal?.throwIfAborted();
    round++;
    
    // Generate a unique message ID for this turn's assistant response
    currentStreamMessageId = `assistant-${Date.now()}-${round}`;
    
    // Emit event to create a new assistant bubble for this turn
    if (opts && opts.eventEmitter && typeof opts.eventEmitter.emit === 'function') {
      opts.eventEmitter.emit('assistant-stream-started', opts.workspaceId || null, {
        messageId: currentStreamMessageId,
        turnNumber: round,
        timestamp: Date.now()
      });
    }
    
    // Inject any pending push events before this model call
    while (pendingPushEvents.length > 0) {
      const event = pendingPushEvents.shift();
      loopMessages.push({ role: 'user', content: event });
    }

    // Pass current stream message ID so callOnce can emit updates to the right bubble
    let choice;
    try {
      choice = await callOnce(loopMessages, getEnabledToolDefinitions(), null, { 
        currentStreamMessageId,
        turnNumber: round 
      });
    } catch (err) {
      // The provider call failed (HTTP 429/400/500, timeout, etc.). Emit a
      // finalize event with empty content so the renderer removes the empty
      // streaming bubble (otherwise it lingers as a blank white block). The
      // error itself is surfaced by sendMessage's catch as a system message.
      if (opts && opts.eventEmitter && typeof opts.eventEmitter.emit === 'function') {
        opts.eventEmitter.emit('assistant-stream-ended', opts.workspaceId || null, {
          messageId: currentStreamMessageId,
          content: '',
          reasoning: null,
          turnNumber: round,
          timestamp: Date.now(),
          error: err && err.message ? err.message : String(err)
        });
      }
      throw err;
    }
    
    // Normalize: streaming path uses camelCase 'toolCalls', non-streaming may use 'tool_calls'
    let toolCalls = choice.tool_calls || choice.toolCalls || [];
    
    // Basic validation: ensure tool calls have required fields
    if (Array.isArray(toolCalls)) {
      toolCalls = toolCalls.filter(tc => tc && tc.function && tc.function.name)
        .map(tc => tc.id ? tc : { ...tc, id: randomUUID() });
    }
    
    if (!toolCalls || toolCalls.length === 0) {
      // No tool calls - this is the final response. Emit completion event.
      //
      // Pending push events: if an async tool result/error arrived while we
      // were working (e.g. comfyui.job_completed), inject it and continue
      // instead of ending the turn — the model must see tool results/errors,
      // not have them silently dropped (and only shown in chat).
      if (pendingPushEvents.length > 0) {
        logger.info({
          workspaceId: opts.workspaceId,
          count: pendingPushEvents.length
        }, '[AgenticLoop] Injecting pending push events before final answer');
        continue;
      }

      if (opts && opts.eventEmitter && typeof opts.eventEmitter.emit === 'function') {
        opts.eventEmitter.emit('assistant-stream-ended', opts.workspaceId || null, {
          messageId: currentStreamMessageId,
          responseMetrics: choice.responseMetrics,
          content: choice.content || '',
          reasoning: choice.reasoning || null,
          wireReasoning: opts.reasoningField ? choice.wireReasoning : undefined,
          wireReasoningOrigin: opts.reasoningField ? opts.reasoningOrigin : undefined,
          turnNumber: round,
          timestamp: Date.now()
        });
      }
      return { content: choice.content || '', toolCalls: executedToolCalls };
    }

    // Tool-only assistant turns are control flow, not user-facing output.
    // Close the placeholder bubble so renderer state does not accumulate blank rows.
    if (opts && opts.eventEmitter && typeof opts.eventEmitter.emit === 'function') {
      const hasVisibleAssistantTurn =
        hasVisibleText(choice.content) || hasVisibleText(choice.reasoning);
      if (!hasVisibleAssistantTurn) {
        opts.eventEmitter.emit('assistant-stream-ended', opts.workspaceId || null, {
          messageId: currentStreamMessageId,
          content: '',
          reasoning: null,
          wireReasoning: opts.reasoningField ? choice.wireReasoning : undefined,
          wireReasoningOrigin: opts.reasoningField ? opts.reasoningOrigin : undefined,
          turnNumber: round,
          timestamp: Date.now(),
          emptyAssistantTurn: true,
          toolCalls
        });
      } else {
        // The turn has reasoning (or content) but is a tool-only turn. Finalize
        // the bubble so the streaming cursor is removed and the reasoning is
        // shown cleanly — otherwise the cursor lingers as a white block at the
        // end of every reasoning bubble between tool calls.
        opts.eventEmitter.emit('assistant-stream-ended', opts.workspaceId || null, {
          messageId: currentStreamMessageId,
          responseMetrics: choice.responseMetrics,
          content: choice.content || '',
          reasoning: choice.reasoning || null,
          wireReasoning: opts.reasoningField ? choice.wireReasoning : undefined,
          wireReasoningOrigin: opts.reasoningField ? opts.reasoningOrigin : undefined,
          turnNumber: round,
          timestamp: Date.now(),
          toolCalls
        });
      }
    }
    
    // Add assistant message with tool calls to conversation history
    // For Ollama, add index field to each tool call function and remove id field
    let formattedToolCalls = toolCalls;
    if (opts && opts.isOllama) {
      formattedToolCalls = toolCalls.map((tc, index) => {
        const { id, ...rest } = tc; // Remove id field
        // Fix arguments format for Ollama - convert JSON string to object
        let fixedFunction = { ...tc.function };
        if (typeof tc.function.arguments === 'string') {
          try {
            fixedFunction.arguments = JSON.parse(tc.function.arguments);
          } catch (e) {
            // If parsing fails, keep as string
            fixedFunction.arguments = tc.function.arguments;
          }
        }
        return {
          ...rest,
          function: {
            ...fixedFunction,
            index: index
          }
        };
      });
    }
    
    loopMessages.push({
      role: 'assistant',
      content: choice.content || null,
      ...(opts.reasoningField && typeof choice.wireReasoning === 'string' && choice.wireReasoning ? { [opts.reasoningField]: choice.wireReasoning } : {}),
      tool_calls: formattedToolCalls
    });
    
    const openedImages = [];
    // Process each tool call - emit chronological events
    for (const tc of toolCalls) {
      opts.signal?.throwIfAborted();
      let args = {};
      if (tc.function.arguments) {
        if (typeof tc.function.arguments === 'string') {
          try { 
            // For Ollama, arguments might be a JSON string
            args = JSON.parse(tc.function.arguments); 
          } catch (parseError) {
            // If parsing fails, treat as a simple string argument
            args = { text: tc.function.arguments };
          }
        } else if (typeof tc.function.arguments === 'object') {
          args = tc.function.arguments;
        }
      }
      console.log(`[Tools] ${tc.function.name}(${JSON.stringify(args)})`);

      // Emit "tool-call-started" event BEFORE executing the tool
      // This creates the tool bubble in the UI immediately
      if (opts && opts.eventEmitter && typeof opts.eventEmitter.emit === 'function') {
        opts.eventEmitter.emit('tool-call-started', opts.workspaceId || null, {
          id: tc.id,
          name: tc.function.name,
          args: args,
          status: 'in-progress',
          timestamp: Date.now(),
          turnNumber: round
        });
      }

      opts.signal?.throwIfAborted();
      const toolContext = {
        ...(opts.toolContext || {}),
        signal: opts.signal,
      };
      try {
        const result = await waitForAbort(executeTool(tc.function.name, args, toolContext), opts.signal);
        opts.signal?.throwIfAborted();
        localMedia.registerFromValue(result);
        // Strip special/control tokens (e.g. <|endoftext|>) from tool results
        // before they are fed back to the provider. Fetched web content and
        // other external data can contain these tokens, which strict
        // tokenizers (Ollama) reject with "special token is not allowed".
        const imageResult = result && typeof result === 'object' && result.imageAttachment ? result : null;
        const resultStr = stripSpecialTokens(String(imageResult ? imageResult.content : result));
        const prepared = opts.prepareToolResult ? opts.prepareToolResult(resultStr) : { wireContent: resultStr };
        const { wireContent, stashName } = prepared;
        if (imageResult?.sendToModel) openedImages.push(imageResult.imageAttachment);
        console.log(`[Tools] Result (${resultStr.length} chars): ${resultStr.slice(0, 200)}${resultStr.length > 200 ? '...' : ''}`);

        // Emit "tool-call-completed" event AFTER tool execution
        // This updates the tool bubble with the actual result
        if (opts && opts.eventEmitter && typeof opts.eventEmitter.emit === 'function') {
          opts.eventEmitter.emit('tool-call-completed', opts.workspaceId || null, {
            id: tc.id,
            name: tc.function.name,
            args: args,
            status: 'completed',
            result: resultStr,
            wireContent,
            stashName,
            imageAttachments: imageResult ? [imageResult.imageAttachment] : undefined,
            timestamp: Date.now()
          });
        }

        executedToolCalls.push({ id: tc.id, name: tc.function.name, args, result: resultStr });

        console.log(`[Tools] Adding to loopMessages: tool_name=${tc.function.name}, content length=${resultStr.length}`);
        
        // Use correct format based on provider: Ollama uses tool_name (the
        // FUNCTION name, per Ollama's tool-calling docs), others use tool_call_id.
        if (opts && opts.isOllama) {
          loopMessages.push({ role: 'tool', tool_name: tc.function.name, content: wireContent });
        } else {
          loopMessages.push({ role: 'tool', tool_call_id: tc.id, content: wireContent });
        }
      } catch (error) {
        if (opts.signal?.aborted || error.name === 'AbortError') {
          opts.eventEmitter?.emit('tool-call-completed', opts.workspaceId || null, {
            id: tc.id, name: tc.function.name, args, status: 'cancelled',
            error: 'Stopped by user. The tool did not confirm completion.', timestamp: Date.now()
          });
          opts.signal?.throwIfAborted();
          throw error;
        }
        console.error(`[Tools] Error executing ${tc.function.name}:`, error);
        const errorMessage = `Error: ${error.message}`;

        // Emit "tool-call-completed" event with failed status
        if (opts && opts.eventEmitter && typeof opts.eventEmitter.emit === 'function') {
          opts.eventEmitter.emit('tool-call-completed', opts.workspaceId || null, {
            id: tc.id,
            name: tc.function.name,
            args: args,
            status: 'failed',
            error: error.message,
            wireContent: errorMessage,
            timestamp: Date.now()
          });
        }

        executedToolCalls.push({ id: tc.id, name: tc.function.name, args, error: error.message });

        // Use correct format based on provider: Ollama uses tool_name (the
        // FUNCTION name), others use tool_call_id.
        if (opts && opts.isOllama) {
          loopMessages.push({ role: 'tool', tool_name: tc.function.name, content: errorMessage });
        } else {
          loopMessages.push({ role: 'tool', tool_call_id: tc.id, content: errorMessage });
        }
      }
    }
    opts.signal?.throwIfAborted();
    if (openedImages.length) {
      loopMessages.push({ role: 'user', content: 'Images opened by the image_open tool:', _songImages: openedImages, _songSyntheticImage: true });
    }
  }

  return { content: '(reached max tool rounds without a final answer)', toolCalls: executedToolCalls };
  } finally {
    eventBus.removeListener('push-event', pushEventHandler);
    if (opts.eventEmitter) {
      opts.eventEmitter.emit('tool-processing-completed', opts.workspaceId);
    }
  }
}

/**
 * Get tool definitions filtered by enabled state
 * @returns {Array} Enabled tool definitions (including MCP tools)
 */
function getEnabledToolDefinitions() {
  // Ensure internal tools state is initialized
  if (!internalToolsState.getEnabledTools) {
    return getAllToolDefinitions();
  }
  
  const enabledTools = internalToolsState.getEnabledTools();
  const staticToolNames = new Set(TOOL_DEFINITIONS.map(tool => tool.function.name));
  return getAllToolDefinitions().filter(tool => {
    const name = tool.function?.name;
    return !staticToolNames.has(name) || enabledTools.includes(name);
  });
}

module.exports = { 
  TOOL_DEFINITIONS,           // All definitions
  getEnabledToolDefinitions,  // Filtered by enabled state
  executeTool, 
  agenticLoop 
};
