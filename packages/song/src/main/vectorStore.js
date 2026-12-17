/**
 * @file Vector database abstraction.
 * @description File-based vector store with pluggable embedding providers.
 * Embeddings come from embedders.js (Ollama, LM Studio, or fallback).
 * TODO Phase 2: Replace JSON-file storage with SQLite vector store.
 */

// ============================================

const fs = require('fs');
const path = require('path');
const { logger } = require('./logger');
const { codes, result, wrap } = require('./errorCodes');
const { embedderManager } = require('./embedders');
const { chunkText, extractText } = require('./chunkingUtils');

// ============================================
// VECTOR STORE - FILE BASED (JSON collections)
// ============================================

class VectorStore {
  constructor(basePath = null) {
    this.basePath = basePath || path.join(require('os').homedir(), '.song', 'data', 'vector_store');
    this.embedder = embedderManager.getEmbedder();
    this.collections = new Map();

    // Ensure base directory exists
    if (!fs.existsSync(this.basePath)) {
      fs.mkdirSync(this.basePath, { recursive: true });
    }
  }

  /**
   * Get collection path
   * @param {string} collectionName
   */
  getCollectionPath(collectionName) {
    return path.join(this.basePath, `${collectionName}.json`);
  }

  /**
   * Load collection from disk
   * @param {string} collectionName
   * @returns {Array}
   */
  loadCollection(collectionName) {
    const filePath = this.getCollectionPath(collectionName);

    if (fs.existsSync(filePath)) {
      try {
        const data = fs.readFileSync(filePath, 'utf8');
        return JSON.parse(data);
      } catch (err) {
        logger.error({ collectionName, err }, '[VectorStore] Error loading collection');
        return [];
      }
    }

    return [];
  }

  /**
   * Save collection to disk
   * @param {string} collectionName
   * @param {Array} data
   * @returns {{success: boolean, error?: object}}
   */
  saveCollection(collectionName, data) {
    const filePath = this.getCollectionPath(collectionName);

    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
      return { success: true };
    } catch (err) {
      logger.error({ collectionName, err }, '[VectorStore] Error saving collection');
      return result(codes.STORAGE_ERROR, 'Failed to save collection', { collectionName, err: err.message });
    }
  }

  /**
   * Create or get a collection
   * @param {string} collectionName
   * @returns {Object}
   */
  collection(collectionName) {
    if (!this.collections.has(collectionName)) {
      const data = this.loadCollection(collectionName);
      this.collections.set(collectionName, data);
    }

    // Use in-memory cache; write-through on mutations
    const cache = this.collections;

    return {
      add: async (documents) => {
        const data = cache.get(collectionName) || this.loadCollection(collectionName);

        const docs = Array.isArray(documents) ? documents : [documents];

        for (const doc of docs) {
          const text = extractText(doc);
          const chunks = chunkText(text);

          for (const chunk of chunks) {
            const embedding = await this.embedder.embed(chunk);

            data.push({
              id: doc.id || require('crypto').randomUUID(),
              text: chunk,
              embedding,
              metadata: doc.metadata || {},
              source: doc.source || 'unknown',
              addedAt: Date.now()
            });
          }
        }

        this.saveCollection(collectionName, data);
        this.collections.set(collectionName, data);
      },

      search: async (query, topK = 4, threshold = 0.25) => {
        const collection = cache.get(collectionName) || this.loadCollection(collectionName);
        const queryEmbedding = await this.embedder.embed(query);

        // Calculate cosine similarity
        const results = collection.map(item => {
          const similarity = this.cosineSimilarity(queryEmbedding, item.embedding);
          return {
            ...item,
            similarity,
            score: similarity
          };
        });

        // Filter by threshold and sort
        return results
          .filter(r => r.similarity >= threshold)
          .sort((a, b) => b.similarity - a.similarity)
          .slice(0, topK)
          .map(r => ({
            id: r.id,
            content: r.text,
            text: r.text,
            score: r.score,
            similarity: r.similarity,
            metadata: r.metadata,
            source: r.source
          }));
      },

      delete: async (filter) => {
        const data = cache.get(collectionName) || this.loadCollection(collectionName);
        const filtered = data.filter(item => {
          if (typeof filter === 'function') {
            return !filter(item);
          }
          if (filter.id) {
            return item.id !== filter.id;
          }
          return false;
        });

        this.saveCollection(collectionName, filtered);
        this.collections.set(collectionName, filtered);
      },

      count: () => {
        const data = cache.get(collectionName) || this.loadCollection(collectionName);
        return data.length;
      },

      get: (id) => {
        const collection = cache.get(collectionName) || this.loadCollection(collectionName);
        return collection.find(item => item.id === id);
      }
    };
  }

  /**
   * Calculate cosine similarity between two vectors
   * @param {Array<number>} a
   * @param {Array<number>} b
   * @returns {number}
   */
  cosineSimilarity(a, b) {
    if (!a || !b || a.length !== b.length) {
      return 0;
    }

    let dotProduct = 0;
    let magnitudeA = 0;
    let magnitudeB = 0;

    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      magnitudeA += a[i] * a[i];
      magnitudeB += b[i] * b[i];
    }

    magnitudeA = Math.sqrt(magnitudeA);
    magnitudeB = Math.sqrt(magnitudeB);

    if (magnitudeA === 0 || magnitudeB === 0) {
      return 0;
    }

    return dotProduct / (magnitudeA * magnitudeB);
  }

  /**
   * Delete all collections
   */
  clear() {
    const files = fs.readdirSync(this.basePath);
    for (const file of files) {
      if (file.endsWith('.json')) {
        fs.unlinkSync(path.join(this.basePath, file));
      }
    }
    this.collections.clear();
  }

  /**
   * List all collections
   * @returns {Array<string>}
   */
  listCollections() {
    return this.collections.keys();
  }
}

// ============================================
// VECTOR STORE MANAGER
// ============================================

class VectorStoreManager {
  constructor() {
    this.stores = new Map();
    this.defaultStore = new VectorStore();
  }

  /**
   * Get vector store for a workspace
   * @param {string} workspaceId
   * @returns {Object}
   */
  getStore(workspaceId) {
    if (!this.stores.has(workspaceId)) {
      const storePath = path.join(
        this.defaultStore.basePath,
        'workspaces',
        workspaceId
      );
      this.stores.set(workspaceId, new VectorStore(storePath));
    }
    return this.stores.get(workspaceId);
  }

  /**
   * Search across collections
   * @param {string} workspaceId
   * @param {string} query
   * @param {number} topK
   * @param {number} threshold
   * @returns {Promise<Array>}
   */
  async search(workspaceId, query, topK = 4, threshold = 0.25) {
    const store = this.getStore(workspaceId);
    const collection = store.collection('documents');
    return collection.search(query, topK, threshold);
  }

  /**
   * Add documents to workspace
   * @param {string} workspaceId
   * @param {Array} documents
   * @returns {Promise<void>}
   */
  async addDocuments(workspaceId, documents) {
    const store = this.getStore(workspaceId);
    const collection = store.collection('documents');
    await collection.add(documents);
  }
}

// ============================================
// SQLITE VECTOR STORE (Phase 2)
// ============================================

// Import SQLite classes — they share the same DB path but use real embeddings
const {
  SqliteVectorStore,
  SqliteVectorStoreManager,
  migrateJsonToSqlite,
  cosineSimilarity: sqliteCosineSimilarity,
  serializeEmbedding,
  deserializeEmbedding
} = require('./sqliteVectorStore');

// Both managers exist; the active one depends on config.
// By default we create the JSON one here; SQLite is created in main.js after init.
const vectorStoreManager = new VectorStoreManager();
let sqliteVectorStoreManager = null;

/**
 * Initialize the SQLite vector store manager.
 * Call this once during app startup after embedderManager.init().
 * @param {string} dbPath - Path to the SQLite database file
 */
function initSqliteStore(dbPath) {
  if (sqliteVectorStoreManager) return sqliteVectorStoreManager;
  sqliteVectorStoreManager = new SqliteVectorStoreManager(dbPath);
  logger.info({ dbPath }, '[VectorStore] SQLite store initialized');
  return sqliteVectorStoreManager;
}

/**
 * Get the currently active vector store manager.
 * Returns SQLite if initialized, otherwise falls back to JSON-based.
 * @returns {Object}
 */
function getActiveManager() {
  return sqliteVectorStoreManager || vectorStoreManager;
}

module.exports = {
  // Chunking
  chunkText,
  extractText,

  // Vector Store (JSON-based, legacy)
  VectorStore,
  VectorStoreManager,
  vectorStoreManager,

  // Vector Store (SQLite, Phase 2)
  SqliteVectorStore,
  SqliteVectorStoreManager,
  initSqliteStore,
  getActiveManager,
  get sqliteVectorStoreManager() { return sqliteVectorStoreManager; },
  migrateJsonToSqlite,
  serializeEmbedding,
  deserializeEmbedding,

  // Convenience functions — delegate to active manager
  search: (workspaceId, query, topK, threshold) =>
    getActiveManager().search(workspaceId, query, topK, threshold),

  addDocuments: (workspaceId, docs) =>
    getActiveManager().addDocuments(workspaceId, docs),

  listDocuments: (workspaceId) =>
    getActiveManager().listDocuments(workspaceId),

  setDocumentEnabled: (workspaceId, source, enabled) =>
    getActiveManager().setDocumentEnabled(workspaceId, source, enabled),

  deleteDocument: (workspaceId, source) =>
    getActiveManager().deleteDocument(workspaceId, source),

  getDocumentStats: (workspaceId) =>
    getActiveManager().getDocumentStats(workspaceId)
};
