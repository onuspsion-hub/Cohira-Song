/**
 * SQLite vector store with FTS5 hybrid search.
 *
 * Embeddings stored as BLOBs (Float32Array).
 * Supports per-collection table namespacing.
 *
 * Based on SONG's mature sqliteVectorStore.js, refactored for the new interface.
 */

import type { VectorStore } from './base.js';
import type { Chunk, Embedding, SearchResult, RetrievalOptions } from '../types.js';
import sqlite3 from '@vscode/sqlite3';
import crypto from 'crypto';

interface StoredRow {
  id: string;
  content: string;
  source: string | null;
  metadata: string | null;
  embedding: Buffer;
  dimension: number;
  enabled: number;
  added_at: number;
}

export interface DocumentRecord {
  id: string;
  content: string;
  source: string;
  metadata: Record<string, unknown>;
  embedding?: Embedding;
  dimension: number;
  enabled: boolean;
  addedAt: number;
}

export interface DocumentStats {
  totalDocuments: number;
  sources: Record<string, number>;
  dimensions: Record<number, number>;
  averageDimension: number;
  dbPath: string;
  collectionName: string;
}

export interface SourceDocument {
  source: string;
  chunks: number;
  enabledChunks: number;
  enabled: boolean;
  type: string;
  name: string;
  addedAt: number;
  metadata: Record<string, unknown>;
}

export class SqliteVectorStore implements VectorStore {
  private db: sqlite3.Database;
  private collection: string;
  private dimensions: number;

  constructor(dbPath: string, collection: string, dimensions: number) {
    this.collection = this.sanitizeName(collection);
    this.dimensions = dimensions;
    this.db = new sqlite3.Database(dbPath);
    this.initTables();
  }

  // ─── Core operations ────────────────────────────────────────────────────────

  async addChunks(chunks: Chunk[], embeddings: Embedding[]): Promise<void> {
    if (chunks.length !== embeddings.length) {
      throw new Error('Chunks and embeddings must have the same length');
    }

    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO ${this.collection}_chunks
       (id, content, source, metadata, embedding, dimension, enabled, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const now = Date.now();
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const embedding = embeddings[i];
      if (embedding.length !== this.dimensions) {
        throw new Error(
          `Embedding dimension mismatch: expected ${this.dimensions}, got ${embedding.length}`
        );
      }
      stmt.run(
        chunk.id,
        chunk.content,
        chunk.source ?? null,
        chunk.metadata ? JSON.stringify(chunk.metadata) : null,
        serializeEmbedding(embedding),
        embedding.length,
        1,
        now
      );
    }

    stmt.finalize();
  }

  async search(queryEmbedding: Embedding, opts: RetrievalOptions = {}): Promise<SearchResult[]> {
    const { limit = 5, minScore = 0 } = opts;

    if (queryEmbedding.length !== this.dimensions) {
      throw new Error(
        `Query embedding dimension mismatch: expected ${this.dimensions}, got ${queryEmbedding.length}`
      );
    }

    return new Promise((resolve, reject) => {
      this.db.all(
        `SELECT id, content, source, metadata, embedding FROM ${this.collection}_chunks
         WHERE enabled = 1 AND dimension = ?`,
        [queryEmbedding.length],
        (err, rows: StoredRow[]) => {
          if (err) return reject(err);

          const scored = rows
            .map((row) => ({
              chunk: rowToChunk(row),
              score: cosineSimilarity(queryEmbedding, deserializeEmbedding(row.embedding)),
            }))
            .filter((s) => s.score >= minScore)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);

          resolve(scored);
        }
      );
    });
  }

  async keywordSearch(query: string, opts: RetrievalOptions = {}): Promise<SearchResult[]> {
    const { limit = 5 } = opts;

    return new Promise((resolve, reject) => {
      // FTS5 query syntax: escape quotes, prefix match
      const safeQuery = query.replace(/"/g, '""').trim();
      const ftsQuery = safeQuery.split(/\s+/).map((t) => `"${t}"*`).join(' ');

      this.db.all(
        `SELECT c.id, c.content, c.source, c.metadata, c.embedding,
                rank AS score
         FROM ${this.collection}_fts
         JOIN ${this.collection}_chunks c ON ${this.collection}_fts.rowid = c.rowid
         WHERE ${this.collection}_fts MATCH ? AND c.enabled = 1
         ORDER BY rank
         LIMIT ?`,
        [ftsQuery, limit],
        (err, rows: Array<StoredRow & { score: number }>) => {
          if (err) return reject(err);
          const maxRank = Math.max(...rows.map((r) => Math.abs(r.score)), 1);
          resolve(
            rows.map((row) => ({
              chunk: rowToChunk(row),
              score: 1 - Math.abs(row.score) / maxRank,
            }))
          );
        }
      );
    });
  }

  async hybridSearch(
    queryEmbedding: Embedding,
    queryText: string,
    opts: RetrievalOptions = {}
  ): Promise<SearchResult[]> {
    const { limit = 5, hybridWeight = 0.5 } = opts;

    const vectorResults = await this.search(queryEmbedding, { limit: limit * 2 });
    const keywordResults = await this.keywordSearch(queryText, { limit: limit * 2 });

    const merged = new Map<string, SearchResult>();

    for (const r of vectorResults) {
      merged.set(r.chunk.id, { chunk: r.chunk, score: r.score * hybridWeight });
    }

    for (const r of keywordResults) {
      const existing = merged.get(r.chunk.id);
      if (existing) {
        existing.score += r.score * (1 - hybridWeight);
      } else {
        merged.set(r.chunk.id, { chunk: r.chunk, score: r.score * (1 - hybridWeight) });
      }
    }

    return Array.from(merged.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  async listChunks(): Promise<Chunk[]> {
    return new Promise((resolve, reject) => {
      this.db.all(
        `SELECT id, content, source, metadata FROM ${this.collection}_chunks`,
        (err, rows: StoredRow[]) => {
          if (err) return reject(err);
          resolve(rows.map(rowToChunk));
        }
      );
    });
  }

  async deleteBySource(source: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.db.run(
        `DELETE FROM ${this.collection}_chunks WHERE source = ?`,
        [source],
        (err) => {
          if (err) return reject(err);
          resolve();
        }
      );
    });
  }

  async clear(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.db.run(`DELETE FROM ${this.collection}_chunks`, (err) => {
        if (err) return reject(err);
        this.db.run(`DELETE FROM ${this.collection}_fts`, (err2) => {
          if (err2) return reject(err2);
          resolve();
        });
      });
    });
  }

  async close(): Promise<void> {
    return new Promise((resolve) => {
      this.db.close((err) => {
        if (err) console.error('Error closing SQLite store:', err);
        resolve();
      });
    });
  }

  // ─── Document-level operations (from SONG) ────────────────────────────────

  async addDocuments(
    documents: Array<{
      id?: string;
      content: string;
      source?: string;
      metadata?: Record<string, unknown>;
      embedding?: Embedding;
    }>
  ): Promise<{ count: number }> {
    const now = Date.now();
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO ${this.collection}_chunks
       (id, content, source, metadata, embedding, dimension, enabled, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let count = 0;
    for (const doc of documents) {
      const embedding = doc.embedding;
      if (!embedding || embedding.length === 0) {
        throw new Error('Document must have a pre-computed embedding');
      }
      if (embedding.length !== this.dimensions) {
        throw new Error(
          `Embedding dimension mismatch: expected ${this.dimensions}, got ${embedding.length}`
        );
      }

      stmt.run(
        doc.id ?? crypto.randomUUID(),
        doc.content,
        doc.source ?? 'unknown',
        doc.metadata ? JSON.stringify(doc.metadata) : null,
        serializeEmbedding(embedding),
        embedding.length,
        1,
        now
      );
      count++;
    }

    stmt.finalize();
    return { count };
  }

  async getById(id: string): Promise<DocumentRecord | null> {
    return new Promise((resolve, reject) => {
      this.db.get(
        `SELECT id, content, source, metadata, embedding, dimension, enabled, added_at
         FROM ${this.collection}_chunks WHERE id = ?`,
        [id],
        (err, row: StoredRow | undefined) => {
          if (err) return reject(err);
          resolve(row ? rowToDocument(row) : null);
        }
      );
    });
  }

  async delete(filter: { id: string } | ((doc: DocumentRecord) => boolean)): Promise<{ deleted: number }> {
    if (typeof filter === 'function') {
      const all = await this.listChunks();
      let deleted = 0;
      for (const chunk of all) {
        const doc = await this.getById(chunk.id);
        if (doc && filter(doc)) {
          await this._exec(`DELETE FROM ${this.collection}_chunks WHERE id = ?`, [doc.id]);
          deleted++;
        }
      }
      return { deleted };
    }

    const result = await this._exec(
      `DELETE FROM ${this.collection}_chunks WHERE id = ?`,
      [filter.id]
    );
    return { deleted: (result as any).changes || 0 };
  }

  async count(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.db.get(
        `SELECT COUNT(*) as cnt FROM ${this.collection}_chunks`,
        (err, row: { cnt: number } | undefined) => {
          if (err) return reject(err);
          resolve(row?.cnt ?? 0);
        }
      );
    });
  }

  async stats(): Promise<DocumentStats> {
    const [countRow, sources, dimStats, avgDim] = await Promise.all([
      this._get<{ total: number }>(`SELECT COUNT(*) as total FROM ${this.collection}_chunks`),
      this._all<{ source: string; cnt: number }>(
        `SELECT source, COUNT(*) as cnt FROM ${this.collection}_chunks GROUP BY source`
      ),
      this._all<{ dimension: number; cnt: number }>(
        `SELECT dimension, COUNT(*) as cnt FROM ${this.collection}_chunks GROUP BY dimension`
      ),
      this._get<{ avg_dim: number }>(
        `SELECT AVG(dimension) as avg_dim FROM ${this.collection}_chunks WHERE dimension > 0`
      ),
    ]);

    return {
      totalDocuments: countRow?.total || 0,
      sources: sources.reduce((acc, s) => { acc[s.source] = s.cnt; return acc; }, {} as Record<string, number>),
      dimensions: dimStats.reduce((acc, d) => { acc[d.dimension] = d.cnt; return acc; }, {} as Record<number, number>),
      averageDimension: avgDim?.avg_dim ? Math.round(avgDim.avg_dim) : 0,
      dbPath: (this.db as any).filename ?? '',
      collectionName: this.collection,
    };
  }

  async listDocuments(): Promise<SourceDocument[]> {
    const rows = await this._all<{
      source: string;
      chunks: number;
      enabled_chunks: number;
      added_at: number;
      sample_metadata: string;
    }>(
      `SELECT source, COUNT(*) as chunks,
              SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) as enabled_chunks,
              MIN(added_at) as added_at,
              MAX(metadata) as sample_metadata
       FROM ${this.collection}_chunks
       GROUP BY source
       ORDER BY added_at DESC`
    );

    return rows.map((row) => {
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(row.sample_metadata || '{}'); } catch { /* ignore */ }
      return {
        source: row.source,
        chunks: row.chunks,
        enabledChunks: row.enabled_chunks,
        enabled: row.enabled_chunks > 0,
        type: (meta.fileType as string) || 'unknown',
        name: (meta.fileName as string) || row.source,
        addedAt: row.added_at,
        metadata: meta,
      };
    });
  }

  async setDocumentEnabled(source: string, enabled: boolean): Promise<{ updated: number }> {
    const result = await this._exec(
      `UPDATE ${this.collection}_chunks SET enabled = ? WHERE source = ?`,
      [enabled ? 1 : 0, source]
    );
    return { updated: (result as any).changes || 0 };
  }

  async deleteDocument(source: string): Promise<{ deleted: number }> {
    const result = await this._exec(
      `DELETE FROM ${this.collection}_chunks WHERE source = ?`,
      [source]
    );
    return { deleted: (result as any).changes || 0 };
  }

  async getDocumentStats(): Promise<{ docCount: number; chunkCount: number; enabledCount: number }> {
    const row = await this._get<{
      doc_count: number;
      chunk_count: number;
      enabled_count: number;
    }>(
      `SELECT COUNT(DISTINCT source) as doc_count,
              COUNT(*) as chunk_count,
              SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) as enabled_count
       FROM ${this.collection}_chunks`
    );
    return {
      docCount: row?.doc_count || 0,
      chunkCount: row?.chunk_count || 0,
      enabledCount: row?.enabled_count || 0,
    };
  }

  // ─── Settings table ─────────────────────────────────────────────────────────

  async setSetting(key: string, value: string): Promise<void> {
    await this._exec(
      `INSERT OR REPLACE INTO ${this.collection}_settings (key, value) VALUES (?, ?)`,
      [key, value]
    );
  }

  async getSetting(key: string): Promise<string | null> {
    const row = await this._get<{ value: string }>(
      `SELECT value FROM ${this.collection}_settings WHERE key = ?`,
      [key]
    );
    return row?.value ?? null;
  }

  // ─── Schema initialization ────────────────────────────────────────────────────

  private initTables(): void {
    // Main chunks table with document-level metadata
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ${this.collection}_chunks (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        source TEXT DEFAULT 'unknown',
        metadata TEXT DEFAULT '{}',
        embedding BLOB NOT NULL,
        dimension INTEGER DEFAULT 0,
        enabled INTEGER DEFAULT 1,
        added_at INTEGER DEFAULT (strftime('%s','now') * 1000)
      )
    `);

    // FTS5 virtual table with content= for auto-sync triggers
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS ${this.collection}_fts USING fts5(
        text,
        content='${this.collection}_chunks',
        content_rowid='rowid'
      )
    `);

    // Auto-sync triggers (from SONG's mature implementation)
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${this.collection}_fts_ai AFTER INSERT ON ${this.collection}_chunks BEGIN
        INSERT INTO ${this.collection}_fts(rowid, text) VALUES (new.rowid, new.content);
      END;
    `);

    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${this.collection}_fts_ad AFTER DELETE ON ${this.collection}_chunks BEGIN
        INSERT INTO ${this.collection}_fts("${this.collection}_fts", rowid, text) VALUES('delete', old.rowid, old.content);
      END;
    `);

    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${this.collection}_fts_au AFTER UPDATE ON ${this.collection}_chunks BEGIN
        INSERT INTO ${this.collection}_fts("${this.collection}_fts", rowid, text) VALUES('delete', old.rowid, old.content);
        INSERT INTO ${this.collection}_fts(rowid, text) VALUES (new.rowid, new.content);
      END;
    `);

    // Settings table (per-collection)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ${this.collection}_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);

    // Indexes for common queries
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_${this.collection}_source ON ${this.collection}_chunks(source);`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_${this.collection}_added ON ${this.collection}_chunks(added_at);`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_${this.collection}_enabled ON ${this.collection}_chunks(enabled);`);
  }

  // ─── Promise wrappers for sqlite3 callbacks ─────────────────────────────────

  private _exec<T = unknown>(sql: string, params: unknown[] = []): Promise<T> {
    return new Promise((resolve, reject) => {
      this.db.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve(this as T);
      });
    });
  }

  private _all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return new Promise((resolve, reject) => {
      this.db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows as T[]);
      });
    });
  }

  private _get<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      this.db.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row as T | undefined);
      });
    });
  }

  private sanitizeName(name: string): string {
    return name.replace(/[^a-zA-Z0-9_]/g, '_');
  }
}

// ─── Serialization helpers ──────────────────────────────────────────────────

export function serializeEmbedding(embedding: Embedding): Buffer {
  const buf = Buffer.alloc(embedding.length * 4);
  for (let i = 0; i < embedding.length; i++) {
    buf.writeFloatLE(embedding[i], i * 4);
  }
  return buf;
}

export function deserializeEmbedding(buffer: Buffer): Embedding {
  const arr = new Float32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4);
  return Array.from(arr);
}

// ─── Cosine similarity (same as memory store) ───────────────────────────────

function cosineSimilarity(a: Embedding, b: Embedding): number {
  if (a.length !== b.length) {
    throw new Error(`Embedding dimension mismatch: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function parseMetadata(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function rowToChunk(row: StoredRow): Chunk {
  return {
    id: row.id,
    content: row.content,
    source: row.source ?? undefined,
    metadata: row.metadata ? parseMetadata(row.metadata) : undefined,
  };
}

function rowToDocument(row: StoredRow): DocumentRecord {
  return {
    id: row.id,
    content: row.content,
    source: row.source ?? 'unknown',
    metadata: parseMetadata(row.metadata),
    embedding: deserializeEmbedding(row.embedding),
    dimension: row.dimension,
    enabled: row.enabled === 1,
    addedAt: row.added_at,
  };
}
