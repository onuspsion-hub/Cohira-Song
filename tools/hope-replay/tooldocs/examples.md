# HOPE Replay Buffer Examples

## Basic Turn Logging

```json
{
  "action": "log_turn",
  "params": {
    "turn": {"role": "user", "content": "What is 2+2?"},
    "response": {
      "initial_response": "4",
      "final_response": "4"
    }
  }
}
```
Low correction delta (same answer), will be summarized.

## High-Signal Turn (Correction)

```json
{
  "action": "log_turn",
  "params": {
    "turn": {"role": "user", "content": "What is the capital of France?"},
    "response": {
      "initial_response": "The capital of France is London.",
      "final_response": "The capital of France is Paris.",
      "epistemic_state": "correction_accepted"
    }
  }
}
```
High correction delta, will be logged verbatim and prioritized for dream training.

## Turn with Tool Usage

```json
{
  "action": "log_turn",
  "params": {
    "turn": {"role": "user", "content": "What's the weather in Tokyo?"},
    "response": {
      "initial_response": "I think it's sunny in Tokyo.",
      "tools_called": [
        {"tool": "web_search", "query": "weather Tokyo today", "result": "Rainy, 15°C"}
      ],
      "final_response": "It's currently rainy in Tokyo with a temperature of 15°C."
    }
  }
}
```
Tools consulted, will be logged verbatim.

## Retrieving High-Signal Turns for Dream Training

```json
{
  "action": "get_high_signal",
  "params": {
    "since": "2026-09-01T00:00:00Z",
    "threshold": 0.3,
    "limit": 100
  }
}
```
Returns up to 100 high-signal turns since September 1st for dream training.

## Checking Buffer Stats

```json
{
  "action": "get_stats"
}
```
Returns: `{total_turns: 150, total_conversations: 12, high_signal_turns: 23, last_updated: "2026-09-09T23:15:43Z"}`