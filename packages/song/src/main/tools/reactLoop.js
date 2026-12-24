/**
 * @file ReAct-style tool loop.
 * @description Implements a Thought/Action/Observation loop for tool-using models.
 */

const { logger } = require('../logger');
const { executeTool } = require('./executor');
const { stripSpecialTokens } = require('../localModelOutput');

const REACT_SYSTEM_SUFFIX = `
You have access to the following tools. To use a tool, output EXACTLY this format (no markdown, no extra text on those lines):
Thought: <your reasoning>
Action: <tool_name>
Input: <JSON object with arguments>

After receiving an Observation, continue with another Thought/Action or give your Final Answer:
Final Answer: <your response to the user>

Available tools:
- shell(command, cwd?)                   Run a shell command
- read_file(path)                        Read a file
- write_file(path, content)              Write a file
- list_dir(path?)                        List directory
- grep(pattern, path?, recursive?)       Search files
- jsonrpc_discover(endpoint_id)            Discover methods available on a JSON-RPC endpoint
- jsonrpc_execute(endpoint_id, method, args?) Execute a method on a JSON-RPC endpoint

CodeView (native code editor workspace):
- cv_open(name, path)                    Open file into named workspace slot
- cv_close(name, saveFirst?)            Close workspace (optionally save first)
- cv_discard(name)                       Close workspace, discarding changes
- cv_list_workspaces()                   List all open workspace slots
- cv_get_line(name, lineNum)            Get line by 0-based index
- cv_get_lines(name, start, end?)       Get range of lines [start, end)
- cv_set_line(name, lineNum, content)   Replace a line
- cv_insert_after(name, lineNum, content) Insert line after
- cv_insert_before(name, lineNum, content) Insert line before
- cv_delete_line(name, lineNum)         Delete a line
- cv_find(name, pattern, regex?, caseSensitive?) Search in workspace
- cv_replace(name, oldStr, newStr, ...) Replace text in workspace
- cv_get_content(name)                   Get full workspace content
- cv_get_diff(name)                      Get unified diff of changes
- cv_write_file(name, content)          Write complete file (preserves all whitespace)
- cv_apply_edit(name, oldString, newString) Precise surgical edit (requires unique match)
- cv_get_context(name, lineNum, radius?) Get context around a line
- cv_save(name, savePath?)              Save workspace to disk (atomic)
- cv_reset(name)                         Reset to original content
- cv_info(name?)                         Get workspace info (all if name omitted)

JSON-RPC tools:
  1. ALWAYS call jsonrpc_discover(endpoint_id) before jsonrpc_execute() to find available methods.
  2. Read the methods returned, then call jsonrpc_execute with the exact method name from discovery.
  3. Never guess a method name or make up an endpoint_id — always use jsonrpc_discover output.
  4. Endpoints are JSON-RPC 2.0 over HTTP/WebSocket with Bearer token auth.

IMPORTANT: The Input field MUST contain valid JSON with double quotes.
Examples: {"command": "ls -la"}, {"path": "/tmp/file.txt"}
Do NOT use single quotes or unquoted keys.
`;

async function reactLoop(callOnce, messages, toolContext) {
  toolContext?.signal?.throwIfAborted();
  const loopMessages = messages.map((m, i) => {
    if (m.role === 'system' && i === 0) {
      return { ...m, content: m.content + REACT_SYSTEM_SUFFIX };
    }
    return m;
  });
  if (!loopMessages.find(m => m.role === 'system')) {
    loopMessages.unshift({ role: 'system', content: REACT_SYSTEM_SUFFIX.trim() });
  }

  const MAX_ROUNDS = 100;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    toolContext?.signal?.throwIfAborted();
    const choice = await callOnce(loopMessages, null);
    toolContext?.signal?.throwIfAborted();
    const text = typeof choice === 'string' ? choice : (choice.content || '');

    const finalMatch = text.match(/Final Answer:\s*([\s\S]+)$/m);
    if (finalMatch) return finalMatch[1].trim();

    const actionMatch = text.match(/Action:\s*(\w+)\s*\nInput:\s*(\{[\s\S]*?\})(?:\n|$)/m);
    if (!actionMatch) {
      const altMatch = text.match(/Action:\s*(\w+)\s+Input:\s*(\{[\s\S]*?\})(?:\n|$)/);
      if (altMatch) {
        const toolName = altMatch[1].trim();
        let args = {};
        try { 
          args = JSON.parse(altMatch[2]); 
        } catch (e) {
            logger.warn({ err: e.message, input: altMatch[2] }, '[ReAct] Failed to parse JSON args');
          return `Error: Invalid JSON in Input field: ${altMatch[2]}. Please use valid JSON like {"command": "value"}`;
        }
          logger.info({ toolName, args }, `[ReAct] Invoking tool`);
        const observation = stripSpecialTokens(String(await executeTool(toolName, args, toolContext)));
          logger.debug({ toolName, observationPreview: String(observation).slice(0,200) }, `[ReAct] Observation`);
        loopMessages.push({ role: 'assistant', content: text });
        loopMessages.push({ role: 'user', content: `Observation: ${observation}` });
        continue;
      }
      return text;
    }

    const toolName = actionMatch[1].trim();
    let args = {};
    try { 
      args = JSON.parse(actionMatch[2]); 
    } catch (e) {
      return `Error: Invalid JSON in Input field. Please use valid JSON like {"command": "value"}`;
    }

      logger.info({ toolName, args }, `[ReAct] Invoking tool`);
    const observation = stripSpecialTokens(String(await executeTool(toolName, args, toolContext)));
      logger.debug({ toolName, observationPreview: String(observation).slice(0,200) }, `[ReAct] Observation`);

    loopMessages.push({ role: 'assistant', content: text });
    loopMessages.push({ role: 'user', content: `Observation: ${observation}` });
  }
  return '(reached max tool rounds without a final answer)';
}

// ============================================================
// AGENTIC LOOP — OpenAI tool_calls schema
// ============================================================

module.exports = { reactLoop };
