# Documents

Parse, extract, and chunk documents of various formats.

## Supported Formats

| Format | Extension | Parser |
|--------|-----------|--------|
| Plain text | `.txt` | Native |
| Markdown | `.md`, `.markdown` | Native |
| HTML | `.html`, `.htm` | Native |
| PDF | `.pdf` | `pdf-parse` (optional) |
| Word | `.docx` | `mammoth` (optional) |
| CSV | `.csv` | `csv-parser` (optional) |
| EPUB | `.epub` | `epub` (optional) |

## Parsing Documents

### From File Path

```typescript
import { processDocument } from '@song-swarm/llm-core/documents';

const { text, type, source } = await processDocument('./report.pdf');
console.log(type); // 'pdf'
console.log(text.length); // extracted text length
```

### From Buffer

```typescript
import { extractText, detectType } from '@song-swarm/llm-core/documents';

const buffer = fs.readFileSync('./report.pdf');
const type = detectType('report.pdf'); // 'pdf'
const { text } = await extractText(buffer, type, 'report.pdf');
```

### Detect Type

```typescript
import { detectType, getSupportedTypes } from '@song-swarm/llm-core/documents';

const type = detectType('file.docx'); // 'docx'
const types = getSupportedTypes(); // ['txt', 'md', 'html', 'pdf', 'docx', 'csv', 'epub']
```

## Chunking Text

Split text into overlapping chunks for embedding and retrieval:

```typescript
import { chunkText } from '@song-swarm/llm-core/documents';

const chunks = chunkText(longText, {
  chunkSize: 500,      // Words per chunk
  overlap: 50,         // Words of overlap between chunks
  strategy: 'word',    // 'word' | 'char' | 'token'
  respectBoundaries: true, // Try to end at sentence boundaries
});

// chunks: Array<{ text: string, start: number, end: number }>
```

### Chunking Strategies

- **word** (default): Split by word count, optionally respect sentence boundaries
- **char**: Split by character count
- **token**: Split by approximate token count (whitespace heuristic)

## Extract Text

Normalize various input shapes to string:

```typescript
import { extractText } from '@song-swarm/llm-core/documents';

extractText('hello');           // 'hello'
extractText({ content: 'hi' });  // 'hi'
extractText({ text: 'hey' });   // 'hey'
extractText(null);              // ''
```

## Full Pipeline

```typescript
import { processDocument, chunkText } from '@song-swarm/llm-core/documents';
import { getEmbedder } from '@song-swarm/llm-core/embedders';
import { SqliteVectorStore } from '@song-swarm/llm-core/store';

async function indexDocument(filePath: string) {
  // 1. Parse
  const { text, type, source } = await processDocument(filePath);

  // 2. Chunk
  const chunks = chunkText(text, { chunkSize: 500, overlap: 50 });

  // 3. Embed
  const embedder = getEmbedder({ provider: 'ollama', model: 'nomic-embed-text', baseUrl: '...' });
  const embeddings = await embedder.embedBatch(chunks.map(c => c.text));

  // 4. Store
  const store = new SqliteVectorStore('./docs.db', 'documents', embedder.dimensions);
  await store.addChunks(chunks, embeddings);
}
```

## Chunk Interface

```typescript
interface Chunk {
  text: string;    // Chunk content
  start: number;   // Start position in original text
  end: number;     // End position in original text
}
```

## ParsedDocument Interface

```typescript
interface ParsedDocument {
  text: string;      // Extracted text content
  type: DocumentType; // 'txt' | 'md' | 'html' | 'pdf' | 'docx' | 'csv' | 'epub'
  source: string;    // Original filename or source identifier
}
```
