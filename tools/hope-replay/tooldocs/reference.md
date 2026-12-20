# HOPE Replay Buffer API Reference

## Actions

### log_turn
Log a conversation turn with correction delta computation.

**Parameters:**
- `conversation_id` (string, optional): Unique conversation identifier. Auto-generated if not provided.
- `session_id` (string, optional): Unique session identifier. Auto-generated if not provided.
- `turn` (object): The user turn. Must contain `role` and `content`.
- `response` (object): The model response. Should contain `initial_response`, `final_response`, and optionally `tools_called`, `models_consulted`, `epistemic_state`, `novel_topic`.

**Example:**
```json
{
  "action": "log_turn",
  "params": {
    "conversation_id": "conv-123",
    "turn": {"role": "user", "content": "What is the capital of France?"},
    "response": {
      "initial_response": "The capital of France is London.",
      "final_response": "The capital of France is Paris.",
      "epistemic_state": "correction_accepted"
    }
  }
}
```

**Returns:** `{ok: true, turn_index: 0, correction_delta: 0.1799, log_tier: "verbatim"}`

### get_high_signal
Retrieve high-signal turns for dream training.

**Parameters:**
- `since` (string, optional): ISO8601 timestamp. Only return turns after this time.
- `threshold` (number, optional): Minimum correction_delta. Default: 0.3.
- `limit` (number, optional): Maximum number of turns. Default: 50.

**Returns:** Array of turn entries with correction_delta >= threshold.

### get_stats
Get replay buffer statistics.

**Returns:** `{total_turns, total_conversations, high_signal_turns, last_updated}`

### get_recent
Get recent logged turns.

**Parameters:**
- `limit` (number, optional): Maximum number of turns. Default: 10.

**Returns:** Array of the most recent turn entries.

### clear
Clear the replay buffer (for testing).

**Returns:** `{ok: true}`

## Log Tiering

Turns are automatically tiered based on signal value:

- **Verbatim** (full content): correction_delta > 0.3, OR novel_topic, OR tools/models consulted, OR epistemic_state is correction_accepted/retrieval_triggered
- **Summarized** (compressed): low delta, not novel, no tools/models, confident

## Files

The replay buffer stores data in the `replay_data/` directory:

- `replay_buffer.jsonl` — Append-only log, one JSON object per line
- `replay_buffer_index.json` — Conversation ID to byte offset index
- `replay_buffer_meta.json` — Running statistics
- `replay_buffer_errors.log` — Error log (never interrupts session)