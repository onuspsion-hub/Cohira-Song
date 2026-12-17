import { describe, it, expect } from 'vitest';
import { chunkText, extractText } from '../documents/chunking.js';

describe('chunkText', () => {
  it('splits text into word-based chunks', () => {
    const text = 'The quick brown fox jumps over the lazy dog. ' +
      'Now is the time for all good men to come to the aid of the party.';
    const chunks = chunkText(text, { chunkSize: 10, overlap: 2, strategy: 'word' });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0].text.split(/\s+/).length).toBeLessThanOrEqual(12); // chunkSize + some boundary slack
  });

  it('respects sentence boundaries when configured', () => {
    const text = 'First sentence. Second sentence. Third sentence. Fourth sentence.';
    const chunks = chunkText(text, { chunkSize: 3, overlap: 0, strategy: 'word', respectBoundaries: true });
    // Each chunk should end at a sentence boundary
    for (const chunk of chunks) {
      expect(chunk.text.endsWith('.') || chunk.text.endsWith('!') || chunk.text.endsWith('?')).toBe(true);
    }
  });

  it('handles char strategy', () => {
    const text = 'abcdefghijklmnopqrstuvwxyz';
    const chunks = chunkText(text, { chunkSize: 5, overlap: 0, strategy: 'char' });
    expect(chunks).toHaveLength(6); // 26 / 5 = 5.2 → 6 chunks
    expect(chunks[0].text).toBe('abcde');
  });

  it('returns empty array for empty text', () => {
    expect(chunkText('')).toEqual([]);
  });
});

describe('extractText', () => {
  it('returns strings as-is', () => {
    expect(extractText('hello')).toBe('hello');
  });

  it('extracts from { content: ... } objects', () => {
    expect(extractText({ content: 'hello' })).toBe('hello');
  });

  it('extracts from { text: ... } objects', () => {
    expect(extractText({ text: 'hello' })).toBe('hello');
  });
});
