/**
 * @file Document processor.
 * @description Extracts text from PDF, DOCX, CSV, Markdown, and plain text files.
 * Provides chunking and embedding integration for the RAG pipeline.
 */

const fs = require('fs');
const path = require('path');
const { logger } = require('./logger');

let pdfParse = null;
try { pdfParse = require('pdf-parse'); } catch (e) { logger.warn('[DocumentProcessor] pdf-parse not available'); }
let mammoth = null;
try { mammoth = require('mammoth'); } catch (e) { logger.warn('[DocumentProcessor] mammoth not available'); }
let csv = null;
try { csv = require('csv-parser'); } catch (e) { logger.warn('[DocumentProcessor] csv-parser not available'); }
let marked = null;
try { marked = require('marked'); } catch (e) { logger.warn('[DocumentProcessor] marked not available'); }

async function extractPdfText(buffer) {
  if (!pdfParse) return '';
  try {
    const data = await pdfParse(buffer);
    return data.text;
  } catch (err) {
    return '';
  }
}

async function extractDocxText(buffer) {
  if (!mammoth) return '';
  try {
    const result = await mammoth.extractRawText({ buffer: Buffer.from(buffer) });
    return result.value;
  } catch (err) {
    return '';
  }
}

function extractTxtText(buffer) {
  return buffer.toString('utf8');
}

function extractCsvText(buffer) {
  if (!csv) return buffer.toString('utf8');
  return new Promise((resolve, reject) => {
    const rows = [];
    const { Readable } = require('stream');
    const readable = new Readable();
    readable._read = () => {};
    readable.push(buffer.toString('utf8'));
    readable.push(null);
    readable.pipe(csv()).on('data', (row) => rows.push(JSON.stringify(row)))
      .on('end', () => resolve(rows.join('\n'))).on('error', reject);
  });
}

function extractHtmlText(buffer) {
  const html = buffer.toString('utf8');
  return html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractMarkdownText(buffer) {
  const md = buffer.toString('utf8');
  return md.replace(/^#{1,6}\s+/gm, '').replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1').replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

class DocumentProcessor {
  constructor() {
    this.supportedTypes = {
      '.pdf': 'pdf', '.txt': 'txt', '.docx': 'docx', '.csv': 'csv',
      '.html': 'html', '.htm': 'html', '.md': 'markdown', '.markdown': 'markdown'
    };
  }

  async process(input, options = {}) {
    const { fileName = 'unknown', type = this.detectType(fileName),
      chunkSize = 500, chunkOverlap = 50 } = options;
    let text = typeof input === 'string' ? input : await this.extractText(input, type);
    if (!text || text.trim() === '') {
      return result(codes.NO_TEXT_CONTENT, 'No text content extracted from document', { fileName, type });
    }
    const { chunkText } = require('./vectorStore');
    const chunks = chunkText(text, chunkSize, chunkOverlap);
    let embeddings = null;
    if (options.generateEmbeddings) {
      try {
        const { embedderManager } = require('./embedders');
        const embedder = embedderManager.getEmbedder();
        embeddings = await embedder.embedBatch(chunks);
      } catch (err) {
        // Embedding failed (e.g. Ollama not running) — fall back to hash-based
        logger.warn({ fileName, err: err.message }, '[DocumentProcessor] Embedding failed, using hash fallback');
        const { FallbackEmbedder } = require('./embedders');
        const fallback = new FallbackEmbedder();
        embeddings = await fallback.embedBatch(chunks);
      }
    }
    const metadata = this.extractMetadata(text, fileName, type);
    return {
      success: true,
      type, fileName, text, chunks, embeddings, metadata,
      chunkCount: chunks.length, wordCount: text.split(/\s+/).length,
      charCount: text.length
    };
  }

  detectType(fileName) {
    const ext = path.extname(fileName).toLowerCase();
    return this.supportedTypes[ext] || 'txt';
  }

  async extractText(buffer, type) {
    try {
      switch (type) {
        case 'pdf': return await extractPdfText(buffer);
        case 'docx': return await extractDocxText(buffer);
        case 'txt': return extractTxtText(buffer);
        case 'csv': return await extractCsvText(buffer);
        case 'html': return extractHtmlText(buffer);
        case 'markdown': return extractMarkdownText(buffer);
        default: return extractTxtText(buffer);
      }
    } catch (err) {
      return extractTxtText(buffer);
    }
  }

  extractMetadata(text, fileName, type) {
    const metadata = { fileName, fileType: type, fileSize: text.length,
      wordCount: text.split(/\s+/).length,
      lineCount: text.split('\n').length,
      processedAt: new Date().toISOString() };
    const firstLine = text.split('\n')[0];
    if (firstLine && firstLine.length > 10 && firstLine.length < 200) {
      metadata.title = firstLine.substring(0, 100);
    }
    const hasCyrillic = /[А-Яа-яЁё]/.test(text);
    const hasChinese = /[\u4e00-\u9fff]/.test(text);
    const hasJapanese = /[\u3040-\u309f\u30a0-\u30ff]/.test(text);
    if (hasChinese) metadata.language = 'zh';
    else if (hasJapanese) metadata.language = 'ja';
    else if (hasCyrillic) metadata.language = 'ru';
    else metadata.language = 'en';
    metadata.summary = text.substring(0, 200);
    return metadata;
  }

  async processBatch(documents, options = {}) {
    const results = [], errors = [];
    for (const doc of documents) {
      try {
        results.push({ success: true, result: await this.process(doc, options) });
      } catch (err) {
        errors.push({ success: false, error: err.message,
          file: doc.fileName || 'unknown' });
      }
    }
    return { results, errors, summary: { total: documents.length,
      success: results.length, failed: errors.length } };
  }

  getSupportedTypes() {
    return { ...this.supportedTypes };
  }
}

const processor = new DocumentProcessor();

module.exports = {
  DocumentProcessor, processor,
  processDocument: (input, options) => processor.process(input, options),
  processBatch: (documents, options) => processor.processBatch(documents, options),
  extractText: (buffer, type) => processor.extractText(buffer, type),
  detectType: (fileName) => processor.detectType(fileName),
  getSupportedTypes: () => processor.getSupportedTypes()
};
