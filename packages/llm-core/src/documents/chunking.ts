/**
 * Chunking utilities — pure functions for splitting text into chunks.
 *
 * Strategies:
 *   - word: split by word count, respect sentence boundaries
 *   - char: split by character count
 *   - token: split by approximate token count (simple whitespace heuristic)
 */

import type { ChunkingOptions } from '../types.js';

export interface Chunk {
  text: string;
  start: number;
  end: number;
}

/**
 * Split text into overlapping chunks.
 */
export function chunkText(text: string, opts: ChunkingOptions = {}): Chunk[] {
  const {
    chunkSize = 500,
    overlap = 50,
    strategy = 'word',
    respectBoundaries = true,
  } = opts;

  if (!text || chunkSize <= 0) return [];

  switch (strategy) {
    case 'char':
      return chunkByChar(text, chunkSize, overlap);
    case 'token':
      return chunkByToken(text, chunkSize, overlap);
    case 'word':
    default:
      return chunkByWord(text, chunkSize, overlap, respectBoundaries);
  }
}

/**
 * Extract string content from various input shapes.
 */
export function extractText(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input && typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    if (typeof obj.content === 'string') return obj.content;
    if (typeof obj.text === 'string') return obj.text;
  }
  return String(input ?? '');
}

// ─── Internal implementations ─────────────────────────────────────────────────

function chunkByWord(
  text: string,
  chunkSize: number,
  overlap: number,
  respectBoundaries: boolean
): Chunk[] {
  const words = text.split(/\s+/);
  const chunks: Chunk[] = [];
  let start = 0;

  while (start < words.length) {
    let end = Math.min(start + chunkSize, words.length);

    if (respectBoundaries && end < words.length) {
      // Try to end at a sentence boundary
      const searchStart = Math.max(end - 20, start);
      for (let i = end - 1; i >= searchStart; i--) {
        if (/[.!?]$/.test(words[i] ?? '')) {
          end = i + 1;
          break;
        }
      }
    }

    const chunkWords = words.slice(start, end);
    const chunkText = chunkWords.join(' ');
    const charStart = words.slice(0, start).join(' ').length + (start > 0 ? 1 : 0);
    const charEnd = charStart + chunkText.length;

    chunks.push({ text: chunkText, start: charStart, end: charEnd });

    const step = Math.max(chunkSize - overlap, 1);
    start += step;
  }

  return chunks;
}

function chunkByChar(text: string, chunkSize: number, overlap: number): Chunk[] {
  const chunks: Chunk[] = [];
  let start = 0;

  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length);
    chunks.push({ text: text.slice(start, end), start, end });
    start += Math.max(chunkSize - overlap, 1);
  }

  return chunks;
}

function chunkByToken(text: string, chunkSize: number, overlap: number): Chunk[] {
  // Simple whitespace tokenization heuristic
  const tokens = text.split(/(\s+|[.,;!?])/).filter((t) => t.length > 0);
  const chunks: Chunk[] = [];
  let start = 0;

  while (start < tokens.length) {
    const end = Math.min(start + chunkSize, tokens.length);
    const chunkTokens = tokens.slice(start, end);
    const chunkText = chunkTokens.join('');
    const charStart = tokens.slice(0, start).join('').length;
    const charEnd = charStart + chunkText.length;

    chunks.push({ text: chunkText, start: charStart, end: charEnd });
    start += Math.max(chunkSize - overlap, 1);
  }

  return chunks;
}
