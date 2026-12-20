"""
HOPE Replay Buffer — logs SONG conversation turns for nested learning.

Each turn is logged with a correction_delta computed via semantic similarity
(using Ollama's qwen3-embedding model). High-delta turns indicate the model
was wrong and got corrected — the richest training examples for dream training.

Architecture:
- Append-only JSONL file (one JSON object per line)
- Conversation index for efficient lookup
- Automatic log tiering: verbatim for high-signal turns, summarized for low-signal
- Error logging that never interrupts the session
"""
import json
import os
import time
import uuid
import gzip
import requests
import numpy as np
from datetime import datetime, timezone

OLLAMA_URL = "http://localhost:11434"
EMBEDDING_MODEL = "qwen3-embedding"


def _token_overlap_delta(initial: str, final: str) -> float:
    """Fallback correction delta via Jaccard distance on word sets.

    Used when Ollama embeddings are unavailable so a failed embedding does not
    silently read as "model was perfectly right" (delta 0.0). Returns a real
    signal from token overlap instead.
    """
    a = set((initial or "").lower().split())
    b = set((final or "").lower().split())
    if not a and not b:
        return 0.5  # no signal at all — conservative middle value
    if not a or not b:
        return 1.0  # one side empty — maximally different
    overlap = len(a & b)
    union = len(a | b)
    return round(1.0 - overlap / union, 4)


def compute_correction_delta(initial: str, final: str) -> float:
    """
    Compute semantic difference between initial and final responses using
    cosine distance on Ollama embeddings.

    Returns 0.0 if identical meaning, 1.0 if completely different.

    On embedding failure, falls back to token-overlap (Jaccard) distance so a
    failed embedding never masquerades as a perfect (delta 0.0) response.
    """
    try:
        emb_initial = _get_embedding(initial)
        emb_final = _get_embedding(final)

        similarity = np.dot(emb_initial, emb_final) / (
            np.linalg.norm(emb_initial) * np.linalg.norm(emb_final)
        )
        return round(1.0 - similarity, 4)
    except Exception as e:
        print(f"[HOPE-REPLAY] Embedding error: {e}", flush=True)
        return _token_overlap_delta(initial, final)


def _get_embedding(text: str) -> np.ndarray:
    response = requests.post(
        f"{OLLAMA_URL}/api/embed",
        json={"model": EMBEDDING_MODEL, "input": text},
        timeout=30,
    )
    response.raise_for_status()
    return np.array(response.json()["embeddings"][0])


class ReplayBuffer:
    def __init__(self, path="replay_data"):
        self.path = path
        self.buffer_file = os.path.join(path, "replay_buffer.jsonl")
        self.index_file = os.path.join(path, "replay_buffer_index.json")
        self.meta_file = os.path.join(path, "replay_buffer_meta.json")
        self.error_file = os.path.join(path, "replay_buffer_errors.log")

        os.makedirs(path, exist_ok=True)

        # Cache of recent turn embeddings for novel-topic detection, keyed by
        # turn id. Avoids recomputing N embeddings per logged turn.
        self._embedding_cache = {}

        # Initialize index if needed
        if not os.path.exists(self.index_file):
            self._write_index({})

        # Initialize meta if needed
        if not os.path.exists(self.meta_file):
            self._write_meta({
                "total_turns": 0,
                "total_conversations": 0,
                "high_signal_turns": 0,
                "last_updated": None,
            })

    def _is_novel_topic(self, content: str, window: int = 50) -> bool:
        """Return True if `content` is semantically distinct from recent turns.

        Compares the embedding of `content` against the embeddings of the last
        `window` turns. Embeddings are cached (keyed by turn id) so repeated
        calls do not re-embed the same text. Falls back to False (not novel) on
        any embedding failure, so a broken embedding never inflates verbatim
        tiering.
        """
        content = (content or "").strip()
        if not content:
            return False
        recent = self.get_recent(limit=window)
        if not recent:
            return True
        try:
            emb_new = _get_embedding(content)
        except Exception:
            return False

        for turn in recent:
            prev_content = turn.get("turn", {}).get("content", "")
            if not prev_content:
                continue
            tid = turn.get("id")
            if tid and tid in self._embedding_cache:
                emb_prev = self._embedding_cache[tid]
            else:
                try:
                    emb_prev = _get_embedding(prev_content)
                except Exception:
                    continue
                if tid:
                    self._embedding_cache[tid] = emb_prev
            denom = np.linalg.norm(emb_new) * np.linalg.norm(emb_prev)
            if denom == 0:
                continue
            similarity = float(np.dot(emb_new, emb_prev) / denom)
            if similarity > 0.6:
                return False
        return True

    def log_turn(self, conversation_id, session_id, turn, response):
        """Log a single turn with correction delta computation."""
        timestamp = datetime.now(timezone.utc).isoformat()
        turn_index = self._get_conversation_turn_index(conversation_id)

        # Compute correction delta
        initial = response.get("initial_response", "")
        final = response.get("final_response", "")
        if initial and final:
            delta = compute_correction_delta(initial, final)
            response["correction_delta"] = delta
        elif "correction_delta" not in response:
            response["correction_delta"] = 0.0

        # Compute novel_topic if the caller did not already set it.
        if "novel_topic" not in response:
            user_content = turn.get("content", "") if isinstance(turn, dict) else ""
            response["novel_topic"] = self._is_novel_topic(user_content)

        # Determine log tier
        delta = response.get("correction_delta", 0.0)
        novel = response.get("novel_topic", False)
        tools = response.get("tools_called", [])
        models = response.get("models_consulted", [])
        epistemic = response.get("epistemic_state", "confident")

        if delta > 0.3 or novel or tools or models or epistemic in ("correction_accepted", "retrieval_triggered"):
            log_tier = "verbatim"
        else:
            log_tier = "summarized"

        entry = {
            "id": str(uuid.uuid4()),
            "conversation_id": conversation_id,
            "session_id": session_id,
            "timestamp": timestamp,
            "turn_index": turn_index,
            "log_tier": log_tier,
            "turn": turn,
            "response": response,
        }

        # Write to buffer (append-only)
        try:
            with open(self.buffer_file, "a") as f:
                f.write(json.dumps(entry) + "\n")

            # Update index
            index = self._read_index()
            is_new_conversation = conversation_id not in index
            if is_new_conversation:
                index[conversation_id] = {"first_byte": os.path.getsize(self.buffer_file) - len(json.dumps(entry)) - 1, "turns": 0}
            index[conversation_id]["turns"] += 1
            self._write_index(index)

            # Update meta
            meta = self._read_meta()
            meta["total_turns"] += 1
            if is_new_conversation:
                meta["total_conversations"] += 1
            if delta > 0.3:
                meta["high_signal_turns"] += 1
            meta["last_updated"] = timestamp
            self._write_meta(meta)

            return {"ok": True, "turn_index": turn_index, "correction_delta": delta, "log_tier": log_tier}
        except Exception as e:
            self._log_error(f"Failed to log turn: {e}")
            return {"error": str(e)}

    def get_high_signal_turns(self, since=None, threshold=0.3, limit=50):
        """Retrieve high-signal turns for dream training."""
        turns = []
        try:
            with open(self.buffer_file, "r") as f:
                for line in f:
                    if len(turns) >= limit:
                        break
                    try:
                        entry = json.loads(line.strip())
                        delta = entry.get("response", {}).get("correction_delta", 0.0)
                        if delta >= threshold:
                            if since and entry.get("timestamp", "") < since:
                                continue
                            turns.append(entry)
                    except json.JSONDecodeError:
                        continue
        except FileNotFoundError:
            pass
        return turns

    def get_stats(self):
        """Get replay buffer statistics."""
        meta = self._read_meta()
        return meta

    def get_recent(self, limit=10):
        """Get recent logged turns."""
        turns = []
        try:
            with open(self.buffer_file, "r") as f:
                lines = f.readlines()
                for line in lines[-limit:]:
                    try:
                        turns.append(json.loads(line.strip()))
                    except json.JSONDecodeError:
                        continue
        except FileNotFoundError:
            pass
        return turns

    def get_conversation_history(self, conversation_id, up_to_turn_index=None, max_turns=20):
        """Return the prior turns of a conversation, in chronological order.

        Reconstructs the multi-turn context that precedes a given turn so a
        follow-up question ("what about the second one?") can be trained with
        the earlier turns it refers to, instead of as an orphaned Q&A pair.

        Args:
            conversation_id: The conversation to reconstruct.
            up_to_turn_index: Only include turns with turn_index strictly less
                              than this value (i.e. the history *before* the
                              turn at this index). If None, include all turns.
            max_turns: Cap on the number of prior turns to return (most recent
                       first, then reversed to chronological). Prevents
                       unbounded context growth on very long conversations.

        Returns:
            A list of turn dicts (chronological), each with 'role' and
            'content' normalized for direct use as chat history. Empty if the
            conversation has no prior turns.
        """
        turns = []
        try:
            with open(self.buffer_file, "r") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        entry = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if entry.get("conversation_id") != conversation_id:
                        continue
                    ti = entry.get("turn_index", 0)
                    if up_to_turn_index is not None and ti >= up_to_turn_index:
                        continue
                    turns.append(entry)
        except FileNotFoundError:
            return []

        # Sort by turn_index (chronological), then keep only the most recent
        # `max_turns` prior turns.
        turns.sort(key=lambda e: e.get("turn_index", 0))
        if max_turns is not None and len(turns) > max_turns:
            turns = turns[-max_turns:]

        # Normalize into chat-history messages: the user's message and the
        # expert's final answer (the answer the model should have given).
        history = []
        for entry in turns:
            user_content = (entry.get("turn", {}) or {}).get("content", "").strip()
            if user_content:
                history.append({"role": "user", "content": user_content})
            # The expert's answer is the final_response (the corrected answer).
            final = (entry.get("response", {}) or {}).get("final_response", "").strip()
            if final:
                history.append({"role": "assistant", "content": final})
        return history

    def clear(self):
        """Clear the replay buffer (for testing)."""
        for f in [self.buffer_file, self.index_file, self.meta_file]:
            if os.path.exists(f):
                os.remove(f)
        self._embedding_cache = {}
        self._write_index({})
        self._write_meta({
            "total_turns": 0,
            "total_conversations": 0,
            "high_signal_turns": 0,
            "last_updated": None,
        })

    def remove_turn(self, turn_id):
        """Remove a single turn by its id, rewriting the buffer file.

        Returns a dict with the removed entry (or an error if not found).
        """
        removed = None
        kept = []
        try:
            with open(self.buffer_file, "r") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        entry = json.loads(line)
                    except json.JSONDecodeError:
                        kept.append(line)  # preserve unparseable lines as-is
                        continue
                    if entry.get("id") == turn_id:
                        removed = entry
                    else:
                        kept.append(json.dumps(entry))
        except FileNotFoundError:
            return {"error": "buffer file not found"}

        if removed is None:
            return {"error": f"turn not found: {turn_id}"}

        # Rewrite the buffer without the removed entry.
        try:
            with open(self.buffer_file, "w") as f:
                f.write("\n".join(kept) + ("\n" if kept else ""))
        except Exception as e:
            self._log_error(f"Failed to rewrite buffer on remove: {e}")
            return {"error": str(e)}

        # Rebuild the index and meta from the remaining entries.
        self._rebuild_index_and_meta()

        return {"ok": True, "removed": removed}

    def _rebuild_index_and_meta(self):
        """Recompute the conversation index and meta from the buffer file."""
        index = {}
        total_turns = 0
        high_signal = 0
        last_updated = None
        try:
            with open(self.buffer_file, "r") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        entry = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    cid = entry.get("conversation_id")
                    if cid is None:
                        continue
                    if cid not in index:
                        index[cid] = {"turns": 0}
                    index[cid]["turns"] += 1
                    total_turns += 1
                    delta = entry.get("response", {}).get("correction_delta", 0.0)
                    if delta > 0.3:
                        high_signal += 1
                    ts = entry.get("timestamp")
                    if ts and (last_updated is None or ts > last_updated):
                        last_updated = ts
        except FileNotFoundError:
            pass

        self._write_index(index)
        self._write_meta({
            "total_turns": total_turns,
            "total_conversations": len(index),
            "high_signal_turns": high_signal,
            "last_updated": last_updated,
        })

    def _get_conversation_turn_index(self, conversation_id):
        index = self._read_index()
        if conversation_id in index:
            return index[conversation_id]["turns"]
        return 0

    def _read_index(self):
        try:
            with open(self.index_file, "r") as f:
                return json.load(f)
        except (FileNotFoundError, json.JSONDecodeError):
            return {}

    def _write_index(self, index):
        try:
            with open(self.index_file, "w") as f:
                json.dump(index, f)
        except Exception as e:
            self._log_error(f"Failed to write index: {e}")

    def _read_meta(self):
        try:
            with open(self.meta_file, "r") as f:
                return json.load(f)
        except (FileNotFoundError, json.JSONDecodeError):
            return {
                "total_turns": 0,
                "total_conversations": 0,
                "high_signal_turns": 0,
                "last_updated": None,
            }

    def _write_meta(self, meta):
        try:
            with open(self.meta_file, "w") as f:
                json.dump(meta, f)
        except Exception as e:
            self._log_error(f"Failed to write meta: {e}")

    def _log_error(self, message):
        try:
            with open(self.error_file, "a") as f:
                f.write(f"[{datetime.now(timezone.utc).isoformat()}] {message}\n")
        except Exception:
            pass
