/**
 * @file Chunking utilities.
 * @description Text chunking and extraction helpers.
 * Shared by both vectorStore.js and sqliteVectorStore.js.
 */

// ============================================

/**
 * Split text into chunks
 * @param {string} text
 * @param {number} chunkSize - Characters per chunk (rough proxy for tokens)
 * @param {number} overlap - Overlap between chunks
 * @returns {Array<string>}
 */
function chunkText(text, chunkSize = 500, overlap = 50) {
  const cleanText = text.replace(/\s+/g, ' ').trim();
  const words = cleanText.split(' ');
  const chunks = [];

  let currentChunk = [];
  let currentSize = 0;

  for (const word of words) {
    const wordSize = word.length + 1;

    if (currentSize + wordSize > chunkSize && currentChunk.length > 0) {
      chunks.push(currentChunk.join(' '));

      // Keep overlap
      const overlapSize = Math.min(overlap, currentChunk.length);
      currentChunk = currentChunk.slice(-overlapSize);
      currentSize = currentChunk.reduce((sum, w) => sum + w.length + 1, 0);
    }

    currentChunk.push(word);
    currentSize += wordSize;
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk.join(' '));
  }

  return chunks;
}

/**
 * Extract text from documents
 */
function extractText(document) {
  if (typeof document === 'string') {
    return document;
  }

  if (document.content) {
    return document.content;
  }

  if (document.text) {
    return document.text;
  }

  return JSON.stringify(document);
}

module.exports = { chunkText, extractText };
