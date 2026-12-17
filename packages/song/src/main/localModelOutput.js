/**
 * Shared local-model output normalization.
 *
 * This mirrors the Cohira app's local model boundary handling so Song does not
 * paper over model-specific prompt/template failures in individual features.
 */

const LOCAL_MODEL_BOUNDARY_TOKENS = [
  '<|im_end|>',
  '<|im_start|>',
  '<|im_start|>user',
  '<|im_start|>assistant',
  '<|im_start|>system',
  '<|im_start|user',
  '<|im_start|assistant',
  '<|im_start|system',
  '<|start_header_id|>',
  '<|start_header_id|>user<|end_header_id|>',
  '<|start_header_id|>assistant<|end_header_id|>',
  '<|start_header_id|>system<|end_header_id|>',
  '<|eot_id|>',
  '<|endoftext|>',
  '<|end_of_text|>'
];

const LOCAL_MODEL_STOP_SEQUENCES = [
  '<|im_start|>user',
  '<|im_start|user',
  '<|im_start|>system',
  '<|im_start|system',
  '<|start_header_id|>user<|end_header_id|>',
  '<|start_header_id|>system<|end_header_id|>',
  '<|eot_id|>',
  '<|endoftext|>',
  '<|end_of_text|>',
  '\nUSER:',
  '\nUser:',
  '\nSYSTEM:',
  '\nSystem:'
];

const REASONING_BLOCK = /<thinking[\s\S]*?<\/think>/gi;
const VISIBLE_REASONING_TAGS = /<\/?think>/gi;
const RAW_TOOL_PROTOCOL_PATTERN =
  /^\s*Action:\s*[A-Za-z0-9_.:-]+[\s\S]*?\bInput:\s*(?:[{[]|$)/i;
const RAW_TOOL_PROTOCOL_MESSAGE =
  'The selected local model tried to call a Song tool using malformed tool syntax. No tool was run and no files were changed. Try again, switch models, or disable tools for this request.';
const ASSISTANT_TURN_PATTERN =
  /<\s*\|\s*im_start\s*\|\s*>\s*assistant|<\s*\|\s*im_start\s*\|\s*assistant|<\s*\|\s*start_header_id\s*\|\s*>\s*assistant\s*<\s*\|\s*end_header_id\s*\|\s*>/i;
const CONTROL_TOKEN_PATTERN =
  /<\s*\|\s*im_start\s*\|\s*>?\s*(?:user|assistant|system)?|<\s*\|\s*(?:im_end|start_header_id|end_header_id|eot_id|endoftext|end_of_text)\s*\|\s*>?/gi;
const PLAIN_ASSISTANT_TURN_PATTERN =
  /(?:^|\n)\s*(?:ASSISTANT|Assistant|assistant)\s*:\s*/;
const PLAIN_ROLE_BOUNDARY_PATTERNS = [
  /(?:^|\n)\s*(?:USER|User|user)\s*:\s*/g,
  /(?:^|\n)\s*(?:SYSTEM|System|system)\s*:\s*/g,
  /(?:^|\n)\s*(?:ASSISTANT|Assistant|assistant)\s*:\s*/g
];
const LOCAL_MODEL_BOUNDARY_PATTERNS = [
  /<\s*\|\s*im_end\s*\|\s*>/i,
  /<\s*\|\s*im_start\s*\|\s*>\s*(?:user|assistant|system)?/i,
  /<\s*\|\s*im_start\s*\|\s*(?:user|assistant|system)/i,
  /<\s*\|\s*start_header_id\s*\|\s*>\s*(?:user|assistant|system)?\s*<\s*\|\s*end_header_id\s*\|\s*>/i,
  /<\s*\|\s*eot_id\s*\|\s*>/i,
  /<\s*\|\s*endoftext\s*\|\s*>/i,
  /<\s*\|\s*end_of_text\s*\|\s*>/i,
  /<[^>\n]{0,24}im[_-]?end[^>\n]{0,24}>?/i,
  /<[^>\n]{0,24}im[_-]?start[^>\n]{0,48}(?:user|assistant|system)?/i,
  /&lt;[^&\n]{0,24}im[_-]?end[^&\n]{0,24}(?:&gt;)?/i,
  /&lt;[^&\n]{0,24}im[_-]?start[^&\n]{0,48}(?:user|assistant|system)?(?:&gt;)?/i
];
const REPEATED_BLOCK_MIN_CHARS = 80;
const REPEATED_BLOCK_MIN_REPEATS = 3;
const REPEATED_BLOCK_MAX_PARTS = 8;

function normalizeEscapedControlTokens(content) {
  return String(content || '')
    .replace(/\uFF1C/g, '<')
    .replace(/\uFF1E/g, '>')
    .replace(/\uFF5C/g, '|')
    .replace(/&lt;(\|(?:im_start|im_end|start_header_id|end_header_id|eot_id|endoftext|end_of_text)\|)&gt;/gi, '<$1>')
    .replace(/&lt;(\|\s*im_start\s*\|\s*(?:user|assistant|system))/gi, '<$1')
    .replace(/&lt;(\|\s*im_end\s*\|)&gt;\s*&lt;(\|\s*im_start\s*\|\s*(?:user|assistant|system))/gi, '<$1><$2')
    .replace(/&lt;(\/?think)&gt;/gi, '<$1>');
}

function afterFirstAssistantTurn(content) {
  const match = ASSISTANT_TURN_PATTERN.exec(content);
  if (!match) return content;
  return content.slice(match.index + match[0].length);
}

function afterFirstPlainAssistantTurn(content) {
  const text = String(content || '');
  const match = PLAIN_ASSISTANT_TURN_PATTERN.exec(text);
  if (!match) return text;

  const prefix = text.slice(0, match.index).trim();
  if (prefix && !/(^|\n)\s*(?:USER|User|user|SYSTEM|System|system)\s*:/m.test(prefix)) {
    return text;
  }

  return text.slice(match.index + match[0].length);
}

function firstBoundaryIndex(content) {
  let boundaryIndex = -1;
  for (const token of LOCAL_MODEL_BOUNDARY_TOKENS) {
    const index = content.indexOf(token);
    if (index >= 0 && (boundaryIndex < 0 || index < boundaryIndex)) {
      boundaryIndex = index;
    }
  }
  for (const pattern of LOCAL_MODEL_BOUNDARY_PATTERNS) {
    const match = pattern.exec(content);
    if (match && (boundaryIndex < 0 || match.index < boundaryIndex)) {
      boundaryIndex = match.index;
    }
  }
  for (const pattern of PLAIN_ROLE_BOUNDARY_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(content))) {
      if (match.index === 0) {
        continue;
      }
      if (boundaryIndex < 0 || match.index < boundaryIndex) {
        boundaryIndex = match.index;
      }
      break;
    }
  }
  return boundaryIndex;
}

function removeVisibleControlText(content) {
  return String(content || '')
    .replace(REASONING_BLOCK, '')
    .replace(VISIBLE_REASONING_TAGS, '')
    .replace(CONTROL_TOKEN_PATTERN, '')
    .replace(/^\s*(?:ASSISTANT|Assistant|assistant)\s*:\s*/, '');
}

function normalizeRepeatBlock(content) {
  return String(content || '').replace(/\s+/g, ' ').trim();
}

function collapseRepeatedParts(parts, joiner) {
  if (!Array.isArray(parts) || parts.length < REPEATED_BLOCK_MIN_REPEATS) {
    return { parts, repetitionDetected: false };
  }

  let repetitionDetected = false;
  const output = [];
  for (let i = 0; i < parts.length;) {
    let collapsed = false;
    const remaining = parts.length - i;
    const maxBlockSize = Math.min(REPEATED_BLOCK_MAX_PARTS, Math.floor(remaining / REPEATED_BLOCK_MIN_REPEATS));

    for (let blockSize = 1; blockSize <= maxBlockSize; blockSize++) {
      const block = parts.slice(i, i + blockSize);
      const key = normalizeRepeatBlock(block.join(joiner));
      if (key.length < REPEATED_BLOCK_MIN_CHARS) {
        continue;
      }

      let repeats = 1;
      while (i + ((repeats + 1) * blockSize) <= parts.length) {
        const nextKey = normalizeRepeatBlock(
          parts.slice(i + (repeats * blockSize), i + ((repeats + 1) * blockSize)).join(joiner)
        );
        if (nextKey !== key) {
          break;
        }
        repeats += 1;
      }

      if (repeats >= REPEATED_BLOCK_MIN_REPEATS) {
        output.push(...block);
        i += repeats * blockSize;
        repetitionDetected = true;
        collapsed = true;
        break;
      }
    }

    if (!collapsed) {
      output.push(parts[i]);
      i += 1;
    }
  }

  return { parts: output, repetitionDetected };
}

function collapseRepeatedLocalModelOutput(content) {
  let text = String(content || '').trim();
  if (!text) {
    return { content: text, repetitionDetected: false };
  }

  let repetitionDetected = false;

  const paragraphParts = text.split(/\n{2,}/).map(part => part.trim()).filter(Boolean);
  if (paragraphParts.length >= REPEATED_BLOCK_MIN_REPEATS) {
    const paragraphResult = collapseRepeatedParts(paragraphParts, '\n\n');
    if (paragraphResult.repetitionDetected) {
      text = paragraphResult.parts.join('\n\n');
      repetitionDetected = true;
    }
  }

  const lineParts = text.split(/\n+/).map(part => part.trim()).filter(Boolean);
  if (lineParts.length >= REPEATED_BLOCK_MIN_REPEATS) {
    const lineResult = collapseRepeatedParts(lineParts, '\n');
    if (lineResult.repetitionDetected) {
      text = lineResult.parts.join('\n');
      repetitionDetected = true;
    }
  }

  return { content: text, repetitionDetected };
}

function selectVisibleCandidate(content) {
  const assistantCandidate = afterFirstPlainAssistantTurn(afterFirstAssistantTurn(content));
  if (assistantCandidate !== content) {
    return assistantCandidate;
  }

  const boundaryIndex = firstBoundaryIndex(content);
  if (boundaryIndex > 0) {
    const prefix = removeVisibleControlText(content.slice(0, boundaryIndex)).trim();
    if (prefix) return content;
  }
  return assistantCandidate;
}

function parseLocalModelOutput(content) {
  if (!content) {
    return { content: content || '', stoppedAtBoundary: false, repetitionDetected: false };
  }

  const normalized = normalizeEscapedControlTokens(content);
  if (RAW_TOOL_PROTOCOL_PATTERN.test(normalized)) {
    return { content: RAW_TOOL_PROTOCOL_MESSAGE, stoppedAtBoundary: false, repetitionDetected: false };
  }
  const candidate = selectVisibleCandidate(normalized);
  const boundaryIndex = firstBoundaryIndex(candidate);
  const visible = boundaryIndex >= 0 ? candidate.slice(0, boundaryIndex) : candidate;
  const cleaned = removeVisibleControlText(visible)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const collapsed = collapseRepeatedLocalModelOutput(cleaned);
  return {
    content: collapsed.content,
    stoppedAtBoundary: boundaryIndex >= 0 && collapsed.content.length > 0,
    repetitionDetected: collapsed.repetitionDetected
  };
}

function sanitizeLocalModelOutput(content) {
  return parseLocalModelOutput(content).content;
}

/**
 * Strip special/control tokens from arbitrary text (tool results, user input,
 * fetched web content, etc.) before it is sent to a provider.
 *
 * Unlike sanitizeLocalModelOutput, this does NOT perform turn-selection or
 * repetition-collapsing — it only removes the literal control tokens that
 * strict tokenizers (e.g. Ollama) reject, such as `<|endoftext|>`,
 * `<|im_start|>`, `<|eot_id|>`, etc. This keeps legitimate content intact
 * while preventing "special token is not allowed" errors.
 *
 * @param {string} content - Raw text to sanitize.
 * @returns {string} Text with special tokens removed.
 */
function stripSpecialTokens(content) {
  if (!content) return content || '';
  const normalized = normalizeEscapedControlTokens(content);
  return String(normalized)
    .replace(CONTROL_TOKEN_PATTERN, '')
    .replace(/<\s*\|\s*(?:im_end|start_header_id|end_header_id|eot_id|endoftext|end_of_text)\s*\|\s*>/gi, '')
    .replace(/<\s*\|\s*im_start\s*\|\s*>\s*(?:user|assistant|system)?/gi, '')
    .replace(/<\s*\|\s*im_start\s*\|\s*(?:user|assistant|system)/gi, '')
    .replace(/<\s*\|\s*start_header_id\s*\|\s*>\s*(?:user|assistant|system)?\s*<\s*\|\s*end_header_id\s*\|\s*>/gi, '')
    .replace(/<\s*\|\s*eot_id\s*\|\s*>/gi, '')
    .replace(/<\s*\|\s*endoftext\s*\|\s*>/gi, '')
    .replace(/<\s*\|\s*end_of_text\s*\|\s*>/gi, '');
}

module.exports = {
  LOCAL_MODEL_STOP_SEQUENCES,
  collapseRepeatedLocalModelOutput,
  parseLocalModelOutput,
  sanitizeLocalModelOutput,
  stripSpecialTokens
};
