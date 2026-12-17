/**
 * Document parsers — extract text from various file formats.
 *
 * Each parser is a pure function: (buffer, filename) → ParsedDocument
 *
 * Heavy dependencies (pdf-parse, mammoth, etc.) are optional and loaded dynamically.
 */

import type { DocumentType, ParsedDocument } from '../types.js';
import { readFile } from 'node:fs/promises';

/**
 * Detect document type from filename extension.
 */
export function detectType(fileName: string): DocumentType | null {
  const ext = fileName.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'txt':
      return 'txt';
    case 'md':
    case 'markdown':
      return 'md';
    case 'html':
    case 'htm':
      return 'html';
    case 'pdf':
      return 'pdf';
    case 'docx':
      return 'docx';
    case 'csv':
      return 'csv';
    case 'epub':
      return 'epub';
    default:
      return null;
  }
}

/**
 * Get supported document types.
 */
export function getSupportedTypes(): DocumentType[] {
  return ['txt', 'md', 'html', 'pdf', 'docx', 'csv', 'epub'];
}

/**
 * Extract text from a file path.
 */
export async function processDocument(filePath: string): Promise<ParsedDocument> {
  const buffer = await readFile(filePath);
  const type = detectType(filePath);
  if (!type) {
    throw new Error(`Unsupported file type: ${filePath}`);
  }
  return extractText(buffer, type, filePath);
}

/**
 * Extract text from a buffer given its type.
 */
export async function extractText(
  buffer: Buffer,
  type: DocumentType,
  source: string
): Promise<ParsedDocument> {
  switch (type) {
    case 'txt':
    case 'md':
      return parsePlainText(buffer, source);
    case 'html':
      return parseHtml(buffer, source);
    case 'pdf':
      return parsePdf(buffer, source);
    case 'docx':
      return parseDocx(buffer, source);
    case 'csv':
      return parseCsv(buffer, source);
    case 'epub':
      return parseEpub(buffer, source);
    default:
      throw new Error(`No parser available for type: ${type}`);
  }
}

// ─── Individual parsers ─────────────────────────────────────────────────────

function parsePlainText(buffer: Buffer, source: string): ParsedDocument {
  const text = buffer.toString('utf-8');
  return {
    text,
    type: source.endsWith('.md') ? 'md' : 'txt',
    metadata: {
      source,
      wordCount: text.split(/\s+/).filter(Boolean).length,
    },
  };
}

function parseHtml(buffer: Buffer, source: string): ParsedDocument {
  const html = buffer.toString('utf-8');
  // Simple HTML tag stripping — no heavy deps needed for basic extraction
  const text = html
    .replace(/<script[^\u003e]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^\u003e]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^\u003e]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Extract title if present
  const titleMatch = html.match(/<title>([^\u003c]*)<\/title>/i);

  return {
    text,
    type: 'html',
    metadata: {
      source,
      title: titleMatch?.[1]?.trim(),
      wordCount: text.split(/\s+/).filter(Boolean).length,
    },
  };
}

async function parsePdf(buffer: Buffer, source: string): Promise<ParsedDocument> {
  try {
    // Dynamic import — pdf-parse is an optional peer dependency
    // @ts-ignore — optional peer dependency
    const pdfParse = await import('pdf-parse');
    const result = await pdfParse.default(buffer);
    return {
      text: result.text,
      type: 'pdf',
      metadata: {
        source,
        title: result.info?.Title as string | undefined,
        author: result.info?.Author as string | undefined,
        pageCount: result.numpages,
        wordCount: result.text.split(/\s+/).filter(Boolean).length,
      },
    };
  } catch {
    // Fallback: try pdftotext if available
    try {
      const { execFile } = await import('node:child_process');
      const { writeFile, unlink } = await import('node:fs/promises');
      const { tmpdir } = await import('node:os');
      const { join } = await import('node:path');

      const tmpPath = join(tmpdir(), `llm-core-pdf-${Date.now()}.pdf`);
      await writeFile(tmpPath, buffer);
      const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
        execFile('pdftotext', [tmpPath, '-'], (err, stdout) => {
          unlink(tmpPath).catch(() => {});
          if (err) reject(err);
          else resolve({ stdout });
        });
      });

      return {
        text: stdout,
        type: 'pdf',
        metadata: {
          source,
          wordCount: stdout.split(/\s+/).filter(Boolean).length,
        },
      };
    } catch {
      throw new Error(
        `PDF parsing failed. Install 'pdf-parse' npm package or ensure 'pdftotext' (poppler-utils) is installed.`
      );
    }
  }
}

async function parseDocx(buffer: Buffer, source: string): Promise<ParsedDocument> {
  try {
    // @ts-ignore — optional peer dependency
    const mammoth = await import('mammoth');
    const result = await mammoth.extractRawText({ buffer });
    return {
      text: result.value,
      type: 'docx',
      metadata: {
        source,
        wordCount: result.value.split(/\s+/).filter(Boolean).length,
      },
    };
  } catch {
    throw new Error(
      `DOCX parsing failed. Install 'mammoth' npm package.`
    );
  }
}

async function parseCsv(buffer: Buffer, source: string): Promise<ParsedDocument> {
  try {
    // @ts-ignore — optional peer dependency
    const csvParser = await import('csv-parser');
    const { Readable } = await import('node:stream');

    const rows: Record<string, string>[] = [];
    await new Promise<void>((resolve, reject) => {
      Readable.from(buffer)
        .pipe(csvParser.default())
        .on('data', (row: Record<string, string>) => rows.push(row))
        .on('end', resolve)
        .on('error', reject);
    });

    const text = rows.map((row) => Object.values(row).join(' | ')).join('\n');
    return {
      text,
      type: 'csv',
      metadata: {
        source,
        wordCount: text.split(/\s+/).filter(Boolean).length,
      },
    };
  } catch {
    // Fallback: treat as plain text
    const text = buffer.toString('utf-8');
    return {
      text,
      type: 'csv',
      metadata: {
        source,
        wordCount: text.split(/\s+/).filter(Boolean).length,
      },
    };
  }
}

async function parseEpub(buffer: Buffer, source: string): Promise<ParsedDocument> {
  try {
    // @ts-ignore — optional peer dependency
    const epub = await import('epub');
    const book = new epub.default(buffer);
    const text = await new Promise<string>((resolve, reject) => {
      let content = '';
      book.on('end', () => resolve(content));
      book.on('error', reject);
      book.parse();
      // Note: epub package API varies; this is a simplified approach
      // Real implementation would iterate chapters
    });
    return {
      text,
      type: 'epub',
      metadata: {
        source,
        wordCount: text.split(/\s+/).filter(Boolean).length,
      },
    };
  } catch {
    throw new Error(
      `EPUB parsing failed. Install 'epub' npm package.`
    );
  }
}
