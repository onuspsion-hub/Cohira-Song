# SONG API Reference

This document describes the APIs available in SONG: the Orchestrator REST API, Bridge Protocol, and IPC interface.

## Table of Contents

- [Orchestrator REST API](#orchestrator-rest-api)
- [Bridge Protocol](#bridge-protocol)
- [IPC Interface](#ipc-interface)
- [Tool Execution API](#tool-execution-api)

## Orchestrator REST API

The Orchestrator runs an Express server on port 9000 for external tool integration.

### Base URL

```
http://localhost:9000
```

### Endpoints

#### GET /api/status

Returns the current status of SONG.

**Response:**
```json
{
  "status": "running",
  "version": "1.0.0",
  "activeTool": "tool-id",
  "workspaces": 3
}
```

#### POST /api/tools/:id/command

Send a command to a specific tool.

**Request:**
```json
{
  "command": "execute_code",
  "params": {
    "code": "print('Hello')",
    "language": "python"
  }
}
```

**Response:**
```json
{
  "success": true,
  "result": "Hello",
  "executionTime": 45
}
```

#### GET /api/tools/:id/status

Get the status of a tool.

**Response:**
```json
{
  "id": "tool-id",
  "name": "My Tool",
  "status": "running",
  "port": 7331,
  "pid": 12345
}
```

#### POST /api/chat/message

Send a message to the chat system.

**Request:**
```json
{
  "message": "Hello, AI!",
  "workspaceId": "workspace-uuid",
  "includeContext": true
}
```

**Response:**
```json
{
  "messageId": "msg-uuid",
  "status": "streaming",
  "sessionId": "session-uuid"
}
```

#### GET /api/workspaces

List all workspaces.

**Response:**
```json
{
  "workspaces": [
    {
      "id": "workspace-uuid",
      "name": "Project Alpha",
      "documentCount": 5,
      "messageCount": 42
    }
  ]
}
```

#### POST /api/workspaces

Create a new workspace.

**Request:**
```json
{
  "name": "New Project",
  "systemPrompt": "You are a helpful assistant..."
}
```

**Response:**
```json
{
  "id": "new-workspace-uuid",
  "name": "New Project",
  "createdAt": "2024-01-15T10:30:00Z"
}
```

## Bridge Protocol

The Bridge Protocol enables external tools to integrate with SONG via TCP and UDP.

### Discovery (UDP)

Tools broadcast their presence via UDP to port 7399.

**Beacon Format:**
```json
{
  "type": "bridge_register",
  "service_id": "a1b2c3d4-...",
  "port": 7331,
  "host": "127.0.0.1",
  "application": "My Tool",
  "description": "What your tool does",
  "context": { ... }
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | string | yes | Must be `"bridge_register"` |
| `service_id` | string | yes | Stable UUID for this tool instance |
| `port` | number | yes | TCP port SONG should connect to |
| `host` | string | no | Bind address (default `"127.0.0.1"`) |
| `application` | string | no | Human-readable tool name |
| `description` | string | no | Short description |
| `context` | object | no | Full manifest (same as bridge_context.json) |

### Registration

SONG responds to beacons by connecting to the tool's TCP port.

### Communication (TCP)

Tools run a TCP server and accept line-delimited JSON messages.

**Every message is exactly one line of JSON, terminated by `\n`.**

#### Request Format (SONG → Tool)

```json
{"id": 1, "code": "window.setGeometry(100, 200, 800, 600)"}
```

| Field | Type | Description |
|-------|------|-------------|
| `id` | number | Request ID, echoed back in response |
| `code` | string | Python code to execute in the tool's namespace |

#### Response Format (Tool → SONG)

```json
{"id": 1, "result": "None", "stdout": "", "error": null}
```

| Field | Type | Description |
|-------|------|-------------|
| `id` | number | Echoed from request |
| `result` | string | `repr()` of the expression result, or `null` |
| `stdout` | string | Anything printed during execution |
| `error` | string or null | Traceback if an exception occurred, `null` on success |

#### Ping (SONG → Tool)

```json
{"ping": true}
```

#### Pong (Tool → SONG)

```json
{"alive": true, "port": 7335, "service_id": "a1b2c3d4-...", "context": {...}}
```

#### Save Context (SONG → Tool)

```json
{"save_context": {"application": "my-tool", "capabilities": [...]}}
```

#### Save Response (Tool → SONG)

```json
{"saved": true, "path": "/path/to/bridge_context.json"}
```

### Supported Methods

#### execute_code

Execute code in the tool's environment.

**Parameters:**
| Name | Type | Required | Description |
|------|------|----------|-------------|
| code | string | Yes | Code to execute |
| language | string | Yes | Programming language |
| timeout | number | No | Timeout in milliseconds |

**Result:**
| Name | Type | Description |
|------|------|-------------|
| output | string | Standard output |
| error | string | Standard error |
| exitCode | number | Process exit code |
| executionTime | number | Execution time in ms |

#### read_file

Read a file from the workspace.

**Parameters:**
| Name | Type | Required | Description |
|------|------|----------|-------------|
| path | string | Yes | File path |
| encoding | string | No | File encoding (default: utf8) |

**Result:**
| Name | Type | Description |
|------|------|-------------|
| content | string | File contents |
| size | number | File size in bytes |
| modified | string | Last modified timestamp |

#### write_file

Write to a file in the workspace.

**Parameters:**
| Name | Type | Required | Description |
|------|------|----------|-------------|
| path | string | Yes | File path |
| content | string | Yes | Content to write |
| encoding | string | No | File encoding |

**Result:**
| Name | Type | Description |
|------|------|-------------|
| success | boolean | Write success |
| bytesWritten | number | Bytes written |

#### get_context

Get the tool's current context.

**Result:**
| Name | Type | Description |
|------|------|-------------|
| workspace | string | Current workspace ID |
| files | array | Open files |
| selection | object | Current selection |

## IPC Interface

IPC communication between main and renderer processes.

### Renderer to Main

#### chat:send

Send a chat message.

**Payload:**
```javascript
{
  message: "Hello!",
  workspaceId: "workspace-uuid",
  attachments: []
}
```

**Returns:** `Promise<{sessionId, messageId}>`

#### chat:clear

Clear the current chat session.

**Returns:** `Promise<void>`

#### tool:launch

Launch an external tool.

**Payload:**
```javascript
"tool-uuid"
```

**Returns:** `Promise<{success, pid}>`

#### tool:stop

Stop a running tool.

**Payload:**
```javascript
"tool-uuid"
```

**Returns:** `Promise<void>`

#### file:upload

Upload a document.

**Payload:**
```javascript
{
  path: "/path/to/file.pdf",
  name: "document.pdf",
  type: "application/pdf"
}
```

**Returns:** `Promise<{documentId, chunks}>`

#### config:save

Save configuration.

**Payload:**
```javascript
{
  providers: [...],
  services: [...],
  theme: {...}
}
```

**Returns:** `Promise<void>`

#### config:load

Load configuration.

**Returns:** `Promise<config>`

#### state:get

Get current state.

**Returns:** `Promise<state>`

### Main to Renderer

#### chat:stream-chunk

Streaming response chunk.

**Payload:**
```javascript
{
  sessionId: "session-uuid",
  content: "chunk of text",
  index: 5
}
```

#### chat:stream-end

Streaming complete.

**Payload:**
```javascript
{
  sessionId: "session-uuid",
  fullResponse: "complete response"
}
```

#### chat:tool-call

Tool call detected.

**Payload:**
```javascript
{
  sessionId: "session-uuid",
  toolCall: {
    name: "shell",
    arguments: { command: "ls -la" }
  }
}
```

#### chat:tool-result

Tool execution result.

**Payload:**
```javascript
{
  sessionId: "session-uuid",
  toolCallId: "call-uuid",
  result: { output: "...", error: null }
}
```

#### tool:status

Tool status update.

**Payload:**
```javascript
{
  toolId: "tool-uuid",
  status: "running", // or "stopped", "error"
  pid: 12345
}
```

#### tool:discovered

New tool discovered.

**Payload:**
```javascript
{
  name: "New Tool",
  port: 7332,
  manifest: {...}
}
```

#### state:change

State update.

**Payload:**
```javascript
{
  key: "activeTool",
  value: "tool-uuid"
}
```

#### file:upload-progress

Upload progress.

**Payload:**
```javascript
{
  documentId: "doc-uuid",
  progress: 45, // percent
  status: "processing"
}
```

#### file:upload-complete

Upload complete.

**Payload:**
```javascript
{
  documentId: "doc-uuid",
  chunks: 12,
  status: "complete"
}
```

## Tool Execution API

Tools available to the AI for execution.

### shell

Execute shell commands.

**Schema:**
```json
{
  "name": "shell",
  "description": "Execute a shell command",
  "parameters": {
    "type": "object",
    "properties": {
      "command": {
        "type": "string",
        "description": "Command to execute"
      },
      "timeout": {
        "type": "number",
        "description": "Timeout in milliseconds",
        "default": 30000
      }
    },
    "required": ["command"]
  }
}
```

**Example:**
```json
{
  "name": "shell",
  "arguments": {
    "command": "ls -la",
    "timeout": 5000
  }
}
```

### read_file

Read file contents.

**Schema:**
```json
{
  "name": "read_file",
  "description": "Read a file",
  "parameters": {
    "type": "object",
    "properties": {
      "path": {
        "type": "string",
        "description": "File path"
      },
      "offset": {
        "type": "number",
        "description": "Start offset"
      },
      "limit": {
        "type": "number",
        "description": "Max lines to read"
      }
    },
    "required": ["path"]
  }
}
```

### write_file

Write to a file.

**Schema:**
```json
{
  "name": "write_file",
  "description": "Write to a file",
  "parameters": {
    "type": "object",
    "properties": {
      "path": {
        "type": "string",
        "description": "File path"
      },
      "content": {
        "type": "string",
        "description": "Content to write"
      },
      "append": {
        "type": "boolean",
        "description": "Append mode",
        "default": false
      }
    },
    "required": ["path", "content"]
  }
}
```

### grep_search

Search files with regex.

**Schema:**
```json
{
  "name": "grep_search",
  "description": "Search files",
  "parameters": {
    "type": "object",
    "properties": {
      "pattern": {
        "type": "string",
        "description": "Search pattern (regex)"
      },
      "path": {
        "type": "string",
        "description": "Directory to search"
      },
      "include": {
        "type": "string",
        "description": "File pattern"
      }
    },
    "required": ["pattern", "path"]
  }
}
```

### list_dir

List directory contents.

**Schema:**
```json
{
  "name": "list_dir",
  "description": "List directory",
  "parameters": {
    "type": "object",
    "properties": {
      "path": {
        "type": "string",
        "description": "Directory path"
      }
    },
    "required": ["path"]
  }
}
```

### web_search

Search the web.

**Schema:**
```json
{
  "name": "web_search",
  "description": "Search the web",
  "parameters": {
    "type": "object",
    "properties": {
      "query": {
        "type": "string",
        "description": "Search query"
      },
      "num_results": {
        "type": "number",
        "description": "Number of results",
        "default": 5
      }
    },
    "required": ["query"]
  }
}
```

### fetch_webpage

Fetch webpage content.

**Schema:**
```json
{
  "name": "fetch_webpage",
  "description": "Fetch a webpage",
  "parameters": {
    "type": "object",
    "properties": {
      "url": {
        "type": "string",
        "description": "URL to fetch"
      }
    },
    "required": ["url"]
  }
}
```

---

For configuration options, see CONFIGURATION.md.
