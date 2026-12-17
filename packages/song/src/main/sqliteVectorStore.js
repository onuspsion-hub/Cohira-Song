/**
 * @file SQLite vector store.
 * @description SQLite-backed vector store with FTS5 for hybrid search.
 * Embeddings stored as BLOBs; cosine similarity computed in JS.
 * FTS5 provides keyword search alongside vector search.
 */

// ============================================
// Dependencies: @vscode/sqlite3 (async API for Electron main process)
//

const sqlite3 = require('@vscode/sqlite3').verbose();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { logger } = require('./logger');
const { codes, result, wrap } = require('./errorCodes');
const { embedderManager } = require('./embedders');

// Re-export chunking utilities from vectorStore.js
const { chunkText, extractText } = require('./chunkingUtils');

// ============================================
// COSINE SIMILARITY
// ============================================

/**
 * Calculate cosine similarity between two Float32Arrays or arrays
 * @param {Float32Array|number[]} a
 * @param {Float32Array|number[]} b
 * @returns {number}
 */
function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) {
    return 0;
  }

  let dotProduct = 0;
  let magnitudeA = 0;
  let magnitudeB = 0;

  for (let i = 0; i < a.length; i++) {
    const ai = a[i];
    const bi = b[i];
    dotProduct += ai * bi;
    magnitudeA += ai * ai;
    magnitudeB += bi * bi;
  }

  magnitudeA = Math.sqrt(magnitudeA);
  magnitudeB = Math.sqrt(magnitudeB);

  if (magnitudeA === 0 || magnitudeB === 0) {
    return 0;
  }

  return dotProduct / (magnitudeA * magnitudeB);
}

// ============================================
// EMBEDDING SERIALIZATION
// ============================================

/**
 * Serialize embedding array to Buffer for BLOB storage
 * @param {number[]} embedding - Array of floats
 * @returns {Buffer}
 */
function serializeEmbedding(embedding) {
  const floatArr = new Float32Array(embedding);
  // Copy to avoid issues with ArrayBuffer byteOffset (TypedArray may not start at offset 0)
  return Buffer.from(floatArr.buffer, floatArr.byteOffset, floatArr.byteLength);
}

/**
 * Deserialize BLOB buffer back to number array
 * @param {Buffer} blob
 * @returns {number[]}
 */
function deserializeEmbedding(blob) {
  if (!blob || blob.length === 0) return [];
  // Read the buffer as Float32 values (each float = 4 bytes)
  const len = Math.floor(blob.length / 4);
  const floatArr = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    floatArr[i] = blob.readFloatLE(i * 4);
  }
  return Array.from(floatArr);
}

// ============================================
// SQLITE VECTOR STORE
// ============================================

class SqliteVectorStore {
  /**
   * @param {string} dbPath - Path to SQLite database file
   * @param {Object} [options]
   * @param {string} [options.collectionName] - Collection name within DB (default: 'documents')
   */
  constructor(dbPath, options = {}) {
    this.dbPath = dbPath;
    this.collectionName = options.collectionName || 'documents';
    this.embedder = embedderManager.getEmbedder();
    this.db = null;
    this._dimension = null;

    // Ensure directory exists
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this._open();
    this._ensureSchema();
  }

  /**
   * Open the SQLite database connection
   */
  _open() {
    try {
      this.db = new sqlite3.Database(this.dbPath);
      // Enable WAL mode for better concurrent read performance
      this.db.exec('PRAGMA journal_mode = WAL');
      // Enable foreign keys
      this.db.exec('PRAGMA foreign_keys = ON');
      logger.info({ dbPath: this.dbPath }, '[SqliteVectorStore] Database opened');
    } catch (err) {
      logger.error({ err, dbPath: this.dbPath }, '[SqliteVectorStore] Failed to open database');
      throw err;
    }
  }

  /**
   * Execute a SQL statement with promise support
   * @param {string} sql
   * @param {Array} [params]
   * @returns {Promise<any>}
   */
  _exec(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.db.run(sql, params, function(err) {
        if (err) {
          reject(err);
        } else {
          resolve(this);
        }
      });
    });
  }

  /**
   * Execute a SQL query with promise support
   * @param {string} sql
   * @param {Array} [params]
   * @returns {Promise<Array>}
   */
  _all(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.db.all(sql, params, (err, rows) => {
        if (err) {
          reject(err);
        } else {
          resolve(rows);
        }
      });
    });
  }

  /**
   * Execute a SQL query with promise support (single row)
   * @param {string} sql
   * @param {Array} [params]
   * @returns {Promise<Object|null>}
   */
  _get(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.db.get(sql, params, (err, row) => {
        if (err) {
          reject(err);
        } else {
          resolve(row || null);
        }
      });
    });
  }

  /**
   * Create tables and triggers if they don't exist
   */
  async _ensureSchema() {
    const prefix = this.collectionName;

    // Main documents table
    await this._exec(`
      CREATE TABLE IF NOT EXISTS "${prefix}" (
          id TEXT PRIMARY KEY,
          text TEXT NOT NULL,
          embedding BLOB NOT NULL,
          dimension INTEGER DEFAULT 0,
          metadata TEXT DEFAULT '{}',
          source TEXT DEFAULT 'unknown',
          added_at INTEGER DEFAULT (strftime('%s','now') * 1000),
          enabled INTEGER DEFAULT 1
      );
    `);

    // Add enabled column if upgrading from older schema
    try {
      await this._exec(`ALTER TABLE "${prefix}" ADD COLUMN enabled INTEGER DEFAULT 1`);
    } catch (_) {
      // Column already exists — ignore
    }

    // FTS5 virtual table for keyword search
    await this._exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS "${prefix}_fts" USING fts5(
          text,
          content='${prefix}',
          content_rowid='rowid'
      );
    `);

    // Triggers to keep FTS index in sync
    await this._exec(`
      CREATE TRIGGER IF NOT EXISTS "${prefix}_ai" AFTER INSERT ON "${prefix}" BEGIN
          INSERT INTO "${prefix}_fts"(rowid, text) VALUES (new.rowid, new.text);
      END;
    `);

    await this._exec(`
      CREATE TRIGGER IF NOT EXISTS "${prefix}_ad" AFTER DELETE ON "${prefix}" BEGIN
          INSERT INTO "${prefix}_fts"("${prefix}_fts", rowid, text) VALUES('delete', old.rowid, old.text);
      END;
    `);

    await this._exec(`
      CREATE TRIGGER IF NOT EXISTS "${prefix}_au" AFTER UPDATE ON "${prefix}" BEGIN
          INSERT INTO "${prefix}_fts"("${prefix}_fts", rowid, text) VALUES('delete', old.rowid, old.text);
          INSERT INTO "${prefix}_fts"(rowid, text) VALUES (new.rowid, new.text);
      END;
    `);

    // Settings table
    await this._exec(`
      CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
      );
    `);

    // Indexes for common queries
    await this._exec(`CREATE INDEX IF NOT EXISTS idx_${prefix}_source ON "${prefix}"(source);`);
    await this._exec(`CREATE INDEX IF NOT EXISTS idx_${prefix}_added ON "${prefix}"(added_at);`);

    logger.info({ collection: prefix }, '[SqliteVectorStore] Schema ensured');
  }

  /**
   * Get the current embedding dimension (cached)
   * @returns {number}
   */
  async getDimension() {
    if (this._dimension !== null) return this._dimension;

    // Try to infer from existing data
    const row = await this._get(
      `SELECT dimension FROM "${this.collectionName}" WHERE dimension > 0 LIMIT 1`
    );

    if (row && row.dimension > 0) {
      this._dimension = row.dimension;
    } else {
      // Probe by generating one embedding
      try {
        const probe = await this.embedder.embed('dimension probe');
        this._dimension = probe.length;
      } catch {
        this._dimension = 0;
      }
    }

    return this._dimension;
  }

  /**
   * Add documents to the store.
   * If documents already have pre-computed embeddings (from documentProcessor),
   * they are used directly. Otherwise, chunks are embedded here.
   * @param {Array<Object>} documents - Documents with id/text/content and optional embedding
   * @returns {Promise<{success: boolean, count: number, error?: string}>}
   */
  async addDocuments(documents) {
    const docs = Array.isArray(documents) ? documents : [documents];
    let count = 0;
    const batch = [];

    try {
      for (const doc of docs) {
        // Check if this doc already has a pre-computed embedding (from documentProcessor)
        const hasPrecomputedEmbedding = doc.embedding && Array.isArray(doc.embedding) && doc.embedding.length > 0;
        const text = extractText(doc);

        if (hasPrecomputedEmbedding) {
          // Use the pre-computed embedding directly — no re-chunking, no re-embedding
          const dim = doc.embedding.length;
          batch.push({
            id: doc.id || crypto.randomUUID(),
            text: text,
            embedding: serializeEmbedding(doc.embedding),
            dimension: dim,
            metadata: typeof doc.metadata === 'object' ? JSON.stringify(doc.metadata || {}) : '{}',
            source: doc.source || 'unknown',
            addedAt: Date.now()
          });

          if (batch.length >= 50) {
            await this._insertBatch(batch);
            count += batch.length;
            batch.length = 0;
          }
        } else {
          // No pre-computed embedding — chunk and embed here
          const chunks = chunkText(text);
          for (const chunk of chunks) {
            const embedding = await this.embedder.embed(chunk);
            const dim = embedding.length;

            batch.push({
              id: doc.id || crypto.randomUUID(),
              text: chunk,
              embedding: serializeEmbedding(embedding),
              dimension: dim,
              metadata: typeof doc.metadata === 'object' ? JSON.stringify(doc.metadata || {}) : '{}',
              source: doc.source || 'unknown',
              addedAt: Date.now()
            });

            if (batch.length >= 50) {
              await this._insertBatch(batch);
              count += batch.length;
              batch.length = 0;
            }
          }
        }
      }

      // Flush remaining
      if (batch.length > 0) {
        await this._insertBatch(batch);
        count += batch.length;
      }

      // Update stored dimension
      if (count > 0) {
        this._dimension = batch[0]?.dimension || 0;
      }

      logger.info({ count, collection: this.collectionName }, '[SqliteVectorStore] Documents added');
      return { success: true, count };
    } catch (err) {
      logger.error({ err, collection: this.collectionName }, '[SqliteVectorStore] Error adding documents');
      return result(codes.STORAGE_ERROR, 'Failed to add documents', { err: err.message });
    }
  }

  /**
   * Insert a batch of documents
   * @param {Array} batch
   * @returns {Promise<void>}
   */
  async _insertBatch(batch) {
    return new Promise((resolve, reject) => {
      const stmt = this.db.prepare(
        `INSERT OR REPLACE INTO "${this.collectionName}" (id, text, embedding, dimension, metadata, source, added_at)` +
        ` VALUES (?, ?, ?, ?, ?, ?, ?)`
      );

      this.db.serialize(() => {
        this.db.run('BEGIN TRANSACTION');
        batch.forEach(item => {
          stmt.run([
            item.id,
            item.text,
            item.embedding,
            item.dimension,
            item.metadata,
            item.source,
            item.addedAt
          ]);
        });
        this.db.run('COMMIT', (err) => {
          stmt.finalize();
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    });
  }

  /**
   * Search by vector similarity
   * @param {string} query - Search query text
   * @param {number} [topK=4] - Max results
   * @param {number} [threshold=0.25] - Minimum similarity score
   * @returns {Promise<Array<Object>>}
   */
  async vectorSearch(query, topK = 4, threshold = 0.25) {
    try {
      const queryEmbedding = await this.embedder.embed(query);
      const queryDim = queryEmbedding.length;

      // Fetch all enabled documents with matching dimension
      const rows = await this._all(
        `SELECT id, text, embedding, dimension, metadata, source, added_at FROM "${this.collectionName}" WHERE dimension = ? AND enabled = 1`,
        [queryDim]
      );

      if (rows.length === 0) {
        return [];
      }

      // Compute cosine similarity for each document
      const scored = rows.map(row => ({
        id: row.id,
        content: row.text,
        text: row.text,
        score: cosineSimilarity(queryEmbedding, deserializeEmbedding(row.embedding)),
        similarity: 0, // will be set after filtering
        metadata: this._parseMetadata(row.metadata),
        source: row.source,
        added_at: row.added_at
      }));

      // Filter by threshold, sort descending, take topK
      return scored
        .filter(r => r.score >= threshold)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK)
        .map(r => {
          r.similarity = r.score;
          return r;
        });
    } catch (err) {
      logger.error({ err, query }, '[SqliteVectorStore] Vector search failed');
      return [];
    }
  }

  /**
   * Search by keyword using FTS5
   * @param {string} query - Search terms
   * @param {number} [topK=10] - Max results
   * @returns {Promise<Array<Object>>}
   */
  async keywordSearch(query, topK = 10) {
    try {
      // Wrap query in double-quotes so FTS5 treats it as a literal phrase.
      // Unquoted "word:rest" is parsed as a column-qualified term (column:term),
      // which fails when the query doesn't map to a real FTS5 column name.
      const quotedQuery = `"${query.replace(/"/g, '""')}"`;
      const prefix = this.collectionName;
      const rows = await this._all(
        `SELECT d.id, d.text, d.metadata, d.source, d.added_at, rank` +
        ` FROM "${prefix}_fts" f` +
        ` JOIN "${prefix}" d ON d.rowid = f.rowid` +
        ` WHERE f."${prefix}_fts" MATCH ? AND d.enabled = 1` +
        ` ORDER BY rank ASC LIMIT ?`,
        [quotedQuery, topK]
      );

      return rows.map(row => ({
        id: row.id,
        content: row.text,
        text: row.text,
        score: Math.max(0, Math.min(1, 1 / (1 + Math.exp(-row.rank)))), // Sigmoid normalization of FTS5 rank to 0-1
        similarity: 0,
        metadata: this._parseMetadata(row.metadata),
        source: row.source,
        added_at: row.added_at
      }));
    } catch (err) {
      logger.error({ err, query }, '[SqliteVectorStore] Keyword search failed');
      return [];
    }
  }

  /**
   * Hybrid search combining vector similarity and keyword relevance
   * @param {string} query - Search query
   * @param {number} [topK=4] - Max results returned
   * @param {number} [vectorThreshold=0.25] - Min vector similarity
   * @param {number} [vectorWeight=0.7] - Weight for vector vs keyword (0-1)
   * @returns {Promise<Array<Object>>}
   */
  async hybridSearch(query, topK = 4, vectorThreshold = 0.25, vectorWeight = 0.7) {
    try {
      // Run both searches independently with generous topK
      const kTopK = Math.max(topK * 3, 10);
      const [vectorResults, keywordResults] = await Promise.all([
        this.vectorSearch(query, kTopK, vectorThreshold),
        this.keywordSearch(query, kTopK)
      ]);

      // Merge results by ID, combining scores
      const merged = new Map();

      for (const r of vectorResults) {
        merged.set(r.id, { ...r, vectorScore: r.score, keywordScore: 0 });
      }

      for (const r of keywordResults) {
        const existing = merged.get(r.id);
        if (existing) {
          existing.keywordScore = r.score;
        } else {
          merged.set(r.id, { ...r, vectorScore: 0, keywordScore: r.score });
        }
      }

      // Compute combined score
      const scored = Array.from(merged.values()).map(r => {
        const combined = (vectorWeight * r.vectorScore) + ((1 - vectorWeight) * r.keywordScore);
        return {
          ...r,
          score: combined,
          similarity: r.vectorScore, // Keep vector similarity separate
          vectorScore: r.vectorScore,
          keywordScore: r.keywordScore
        };
      });

      // Sort by combined score, take topK
      return scored
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
    } catch (err) {
      logger.error({ err, query }, '[SqliteVectorStore] Hybrid search failed');
      // Fall back to vector search only
      return this.vectorSearch(query, topK, vectorThreshold);
    }
  }

  /**
   * Generic search method — uses hybrid search by default
   * This is the primary interface used by callers
   * @param {string} query
   * @param {number} [topK=4]
   * @param {number} [threshold=0.25]
   * @returns {Promise<Array>}
   */
  async search(query, topK = 4, threshold = 0.25) {
    return this.hybridSearch(query, topK, threshold);
  }

  /**
   * Get a document by ID
   * @param {string} id
   * @returns {Promise<Object|null>}
   */
  async getById(id) {
    try {
      const row = await this._get(
        `SELECT id, text, embedding, dimension, metadata, source, added_at FROM "${this.collectionName}" WHERE id = ?`,
        [id]
      );

      if (!row) return null;

      return {
        id: row.id,
        content: row.text,
        text: row.text,
        embedding: deserializeEmbedding(row.embedding),
        dimension: row.dimension,
        metadata: this._parseMetadata(row.metadata),
        source: row.source,
        added_at: row.added_at
      };
    } catch (err) {
      logger.error({ err, id }, '[SqliteVectorStore] Error getting document');
      return null;
    }
  }

  /**
   * Delete documents matching a filter
   * @param {Object|Function} filter - {id: string} or function(item) -> boolean
   * @returns {Promise<{success: boolean, deleted: number}>}
   */
  async delete(filter) {
    try {
      let deleted = 0;
      
      if (typeof filter === 'function') {
        // Load all, filter, delete matching
        const all = await this._all(`SELECT id FROM "${this.collectionName}"`);
        for (const row of all) {
          const doc = await this.getById(row.id);
          if (doc && filter(doc)) {
            const result = await this._exec(`DELETE FROM "${this.collectionName}" WHERE id = ?`, [row.id]);
            deleted += result.changes || 0;
          }
        }
      } else if (filter && filter.id) {
        const result = await this._exec(`DELETE FROM "${this.collectionName}" WHERE id = ?`, [filter.id]);
        deleted = result.changes || 0;
      }

      logger.info({ deleted, collection: this.collectionName }, '[SqliteVectorStore] Documents deleted');
      return { success: true, deleted };
    } catch (err) {
      logger.error({ err }, '[SqliteVectorStore] Error deleting documents');
      return result(codes.STORAGE_ERROR, 'Failed to delete documents', { err: err.message });
    }
  }

  /**
   * Count documents in the store
   * @returns {Promise<number>}
   */
  async count() {
    const row = await this._get(`SELECT COUNT(*) as cnt FROM "${this.collectionName}"`);
    return row ? row.cnt : 0;
  }

  /**
   * Get all documents from the store (for re-indexing)
   * @returns {Promise<Array<{id, text, metadata, source}>>}
   */
  async getAllDocuments() {
    return this._all(`SELECT id, text, metadata, source FROM "${this.collectionName}"`);
  }

  /**
   * Clear all documents from the store
   * @returns {Promise<{success: boolean}>}
   */
  async clear() {
    try {
      const prefix = this.collectionName;
      // Delete from main table (FTS triggers handle the rest)
      await this._exec(`DELETE FROM "${prefix}"`);
      // Rebuild FTS index to be safe
      await this._exec(`INSERT INTO "${prefix}_fts"("${prefix}_fts") VALUES('rebuild')`);
      this._dimension = null;
      logger.info({ collection: prefix }, '[SqliteVectorStore] Cleared');
      return { success: true };
    } catch (err) {
      logger.error({ err }, '[SqliteVectorStore] Error clearing');
      return result(codes.STORAGE_ERROR, 'Failed to clear store', { err: err.message });
    }
  }

  /**
   * Get store statistics
   * @returns {Promise<Object>}
   */
  async stats() {
    const [countRow, sources, dimStats, avgDim] = await Promise.all([
      this._get(`SELECT COUNT(*) as total FROM "${this.collectionName}"`),
      this._all(`SELECT source, COUNT(*) as cnt FROM "${this.collectionName}" GROUP BY source`),
      this._all(`SELECT dimension, COUNT(*) as cnt FROM "${this.collectionName}" GROUP BY dimension`),
      this._get(`SELECT AVG(dimension) as avg_dim FROM "${this.collectionName}" WHERE dimension > 0`)
    ]);

    return {
      totalDocuments: countRow?.total || 0,
      sources: sources.reduce((acc, s) => { acc[s.source] = s.cnt; return acc; }, {}),
      dimensions: dimStats.reduce((acc, d) => { acc[d.dimension] = d.cnt; return acc; }, {}),
      averageDimension: avgDim?.avg_dim ? Math.round(avgDim.avg_dim) : 0,
      dbPath: this.dbPath,
      collectionName: this.collectionName
    };
  }

  /**
   * List all documents grouped by source (file), with enabled status and chunk counts.
   * @returns {Promise<Array<{source: string, chunks: number, enabled: boolean, type: string, addedAt: number}>>}
   */
  async listDocuments() {
    try {
      const rows = await this._all(
        `SELECT source, COUNT(*) as chunks,
                SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) as enabled_chunks,
                MIN(added_at) as added_at,
                MAX(metadata) as sample_metadata
         FROM "${this.collectionName}"
         GROUP BY source
         ORDER BY added_at DESC`
      );

      return rows.map(row => {
        let meta = {};
        try { meta = JSON.parse(row.sample_metadata || '{}'); } catch (_) {}
        return {
          source: row.source,
          chunks: row.chunks,
          enabledChunks: row.enabled_chunks,
          enabled: row.enabled_chunks > 0,
          type: meta.fileType || 'unknown',
          name: meta.fileName || row.source,
          addedAt: row.added_at,
          metadata: meta
        };
      });
    } catch (err) {
      logger.error({ err }, '[SqliteVectorStore] Error listing documents');
      return [];
    }
  }

  /**
   * Enable or disable all chunks for a given source (file).
   * @param {string} source - The source filename
   * @param {boolean} enabled - Whether to enable or disable
   * @returns {Promise<{success: boolean, updated: number}>}
   */
  async setDocumentEnabled(source, enabled) {
    try {
      const val = enabled ? 1 : 0;
      const result = await this._exec(
        `UPDATE "${this.collectionName}" SET enabled = ? WHERE source = ?`,
        [val, source]
      );
      return { success: true, updated: result.changes || 0 };
    } catch (err) {
      logger.error({ err, source }, '[SqliteVectorStore] Error setting document enabled');
      return { success: false, error: err.message };
    }
  }

  /**
   * Delete all chunks for a given source (file).
   * @param {string} source - The source filename
   * @returns {Promise<{success: boolean, deleted: number}>}
   */
  async deleteDocument(source) {
    try {
      const result = await this._exec(
        `DELETE FROM "${this.collectionName}" WHERE source = ?`,
        [source]
      );
      return { success: true, deleted: result.changes || 0 };
    } catch (err) {
      logger.error({ err, source }, '[SqliteVectorStore] Error deleting document');
      return { success: false, error: err.message };
    }
  }

  /**
   * Get workspace-level document statistics.
   * @returns {Promise<{docCount: number, chunkCount: number, enabledCount: number, sizeBytes: number}>}
   */
  async getDocumentStats() {
    try {
      const row = await this._get(
        `SELECT COUNT(DISTINCT source) as doc_count,
                COUNT(*) as chunk_count,
                SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) as enabled_count
         FROM "${this.collectionName}"`
      );
      return {
        docCount: row?.doc_count || 0,
        chunkCount: row?.chunk_count || 0,
        enabledCount: row?.enabled_count || 0,
        sizeBytes: 0 // SQLite doesn't expose per-table size easily
      };
    } catch (err) {
      logger.error({ err }, '[SqliteVectorStore] Error getting document stats');
      return { docCount: 0, chunkCount: 0, enabledCount: 0, sizeBytes: 0 };
    }
  }

  /**
   * Store a setting in the database
   * @param {string} key
   * @param {string} value
   * @returns {Promise<void>}
   */
  async setSetting(key, value) {
    await this._exec(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`, [key, String(value)]);
  }

  /**
   * Get a setting from the database
   * @param {string} key
   * @returns {Promise<string|null>}
   */
  async getSetting(key) {
    const row = await this._get(`SELECT value FROM settings WHERE key = ?`, [key]);
    return row ? row.value : null;
  }

  /**
   * Close the database connection
   */
  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
      logger.info({ dbPath: this.dbPath }, '[SqliteVectorStore] Database closed');
    }
  }

  /**
   * Parse metadata JSON string to object
   * @param {string} metadataStr
   * @returns {Object}
   */
  _parseMetadata(metadataStr) {
    if (!metadataStr || metadataStr === '{}') return {};
    try {
      return JSON.parse(metadataStr);
    } catch {
      return {};
    }
  }
}

// ============================================
// MIGRATION: JSON Collections -> SQLite
// ============================================

/**
 * Migrate legacy JSON-file collections into the SQLite store
 * @param {string} jsonDir - Path to old JSON collection directory
 * @param {SqliteVectorStore} targetStore - Target SQLite store
 * @param {Object} [options]
 * @param {boolean} [options.archiveOriginal=true] - Rename old files to .bak
 * @returns {Promise<{success: boolean, migrated: number, errors: number, archived: boolean}>}
 */
async function migrateJsonToSqlite(jsonDir, targetStore, options = {}) {
  const archiveOriginal = options.archiveOriginal !== false;
  let migrated = 0;
  let errors = 0;

  if (!fs.existsSync(jsonDir)) {
    logger.info({ jsonDir }, '[Migration] No JSON directory found, nothing to migrate');
    return { success: true, migrated: 0, errors: 0, archived: false };
  }

  const files = fs.readdirSync(jsonDir).filter(f => f.endsWith('.json'));
  if (files.length === 0) {
    logger.info({ jsonDir }, '[Migration] No JSON collections found');
    return { success: true, migrated: 0, errors: 0, archived: false };
  }

  logger.info({ files: files.length, jsonDir }, '[Migration] Starting JSON -> SQLite migration');

  for (const file of files) {
    const filePath = path.join(jsonDir, file);
    const collectionName = file.replace('.json', '');

    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!Array.isArray(data) || data.length === 0) continue;

      // Re-embed with real embedder (old embeddings are fake hash-based)
      const docs = data.map(item => ({
        id: item.id || crypto.randomUUID(),
        text: item.text || '',
        metadata: item.metadata || {},
        source: item.source || collectionName
      }));

      const addResult = await targetStore.addDocuments(docs);
      if (addResult.success) {
        migrated += data.length;

        // Archive original file
        if (archiveOriginal) {
          fs.renameSync(filePath, filePath + '.bak');
        }
      } else {
        errors++;
      }
    } catch (err) {
      logger.error({ err, file }, '[Migration] Error migrating collection');
      errors++;
    }
  }

  logger.info({ migrated, errors, archived: archiveOriginal }, '[Migration] Complete');
  return { success: errors === 0, migrated, errors, archived: archiveOriginal };
}

// ============================================
// SQLITE VECTOR STORE MANAGER
// ============================================

class SqliteVectorStoreManager {
  /**
   * @param {string} dbPath - Global SQLite database path
   */
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.stores = new Map();
    this.defaultStore = new SqliteVectorStore(dbPath, { collectionName: 'documents' });
  }

  /**
   * Get vector store for a workspace
   * Each workspace gets its own collection within the same database
   * @param {string} workspaceId
   * @returns {SqliteVectorStore}
   */
  getStore(workspaceId) {
    if (!this.stores.has(workspaceId)) {
      // Use sanitized workspace ID as collection name
      const collectionName = 'ws_' + workspaceId.replace(/[^a-zA-Z0-9_]/g, '_');
      this.stores.set(workspaceId, new SqliteVectorStore(this.dbPath, { collectionName }));
    }
    return this.stores.get(workspaceId);
  }

  /**
   * Search across a workspace's collection
   * @param {string} workspaceId
   * @param {string} query
   * @param {number} [topK=4]
   * @param {number} [threshold=0.25]
   * @returns {Promise<Array>}
   */
  async search(workspaceId, query, topK = 4, threshold = 0.25) {
    const store = this.getStore(workspaceId);
    return store.search(query, topK, threshold);
  }

  /**
   * Add documents to a workspace
   * @param {string} workspaceId
   * @param {Array} documents
   * @returns {Promise<{success: boolean, count: number}>}
   */
  async addDocuments(workspaceId, documents) {
    const store = this.getStore(workspaceId);
    return store.addDocuments(documents);
  }

  /**
   * List documents for a workspace (grouped by source)
   * @param {string} workspaceId
   * @returns {Promise<Array>}
   */
  async listDocuments(workspaceId) {
    const store = this.getStore(workspaceId);
    return store.listDocuments();
  }

  /**
   * Enable or disable a document's chunks for a workspace
   * @param {string} workspaceId
   * @param {string} source
   * @param {boolean} enabled
   * @returns {Promise<{success: boolean, updated: number}>}
   */
  async setDocumentEnabled(workspaceId, source, enabled) {
    const store = this.getStore(workspaceId);
    return store.setDocumentEnabled(source, enabled);
  }

  /**
   * Delete a document's chunks for a workspace
   * @param {string} workspaceId
   * @param {string} source
   * @returns {Promise<{success: boolean, deleted: number}>}
   */
  async deleteDocument(workspaceId, source) {
    const store = this.getStore(workspaceId);
    return store.deleteDocument(source);
  }

  /**
   * Get document stats for a workspace
   * @param {string} workspaceId
   * @returns {Promise<Object>}
   */
  async getDocumentStats(workspaceId) {
    const store = this.getStore(workspaceId);
    return store.getDocumentStats();
  }

  /**
   * Get stats across all stores
   * @returns {Promise<Object>}
   */
  async stats() {
    const result = {
      default: await this.defaultStore.stats(),
      workspaces: {}
    };

    for (const [wsId, store] of this.stores) {
      result.workspaces[wsId] = await store.stats();
    }

    return result;
  }

  /**
   * Get all documents across all stores (for re-indexing)
   * @returns {Promise<Array<{workspaceId, id, text, metadata, source}>>}
   */
  async getAllDocuments() {
    const all = [];
    // Include default store
    for (const doc of await this.defaultStore.getAllDocuments()) {
      all.push({ ...doc, workspaceId: '__default__' });
    }
    // Include all workspace stores
    for (const [wsId, store] of this.stores) {
      for (const doc of await store.getAllDocuments()) {
        all.push({ ...doc, workspaceId: wsId });
      }
    }
    return all;
  }

  /**
   * Clear all documents from all stores
   */
  async clear() {
    await this.defaultStore.clear();
    for (const store of this.stores.values()) {
      await store.clear();
    }
  }

  /**
   * Close all database connections
   */
  closeAll() {
    this.defaultStore.close();
    for (const store of this.stores.values()) {
      store.close();
    }
    this.stores.clear();
  }
}

// ============================================
// EXPORTS
// ============================================

module.exports = {
  SqliteVectorStore,
  SqliteVectorStoreManager,
  migrateJsonToSqlite,
  cosineSimilarity,
  serializeEmbedding,
  deserializeEmbedding
};