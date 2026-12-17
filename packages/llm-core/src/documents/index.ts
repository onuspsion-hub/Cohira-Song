/**
 * Documents module — parsing, chunking, and processing.
 */

export { chunkText, extractText, type Chunk } from './chunking.js';
export {
  detectType,
  getSupportedTypes,
  processDocument,
  extractText as parseDocument,
} from './parsers.js';
