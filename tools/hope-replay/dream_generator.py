"""
HOPE Dream Generator — synthesizes varied training questions.

Two modes:
  - "code":  rule-based. Returns the original user question verbatim (the
             current behavior). No model involved.
  - "model": calls a vLLM-served LLM (OpenAI-compatible /v1 endpoint) to
             rephrase a fact into N varied questions that probe the same
             underlying knowledge. This is the "information inversion" step
             that makes the fast memory generalize rather than memorize.

The model is a reasoning model (emits a `reasoning` field before `content`),
so we request a generous max_tokens and keep only `content`.

Batching (for prefix-cache / KV-cache efficiency):
  The vLLM server has 128k context and prefix caching enabled. Sending one
  request per fact re-sends the instruction prefix and pays full reasoning
  latency every time. Instead, `generate_batch` packs many facts into a
  SINGLE request with a stable instruction prefix, so the prefix is computed
  once and reused across all facts. The model returns a JSON object mapping
  fact index -> list of questions, which we parse back out.

  `generate()` (single fact) is kept for compatibility and small jobs; it
  delegates to `generate_batch` under the hood.
"""

import json
from typing import List, Optional, Dict

import requests


DEFAULT_CONFIG = {
    "mode": "code",                 # "code" | "model"
    "url": "http://192.168.5.90:8000/v1",
    "model": "Cold_Fusion_2",
    "num_questions": 3,
    "max_tokens": 600,
    "timeout_sec": 60,
    # Batching knobs (model mode only).
    "batch_size": 32,               # facts per request (0/1 = no batching)
    "batch_max_tokens": 8192,       # max_tokens when batching
}


class DreamGenerator:
    """Generates training questions from a fact, either via code or a model."""

    def __init__(self, config: Optional[dict] = None):
        cfg = dict(DEFAULT_CONFIG)
        if config:
            cfg.update(config)
        self.config = cfg

    # -- public API ---------------------------------------------------------
    def generate(self, fact: str, original_question: Optional[str] = None) -> List[str]:
        """Return a list of questions that test retention of `fact`.

        In "code" mode this is just the original question (or a trivial
        rephrase). In "model" mode it's N varied questions from the LLM.
        """
        mode = self.config.get("mode", "code")
        if mode == "model":
            qs = self._generate_model(fact)
            if qs:
                return qs
            # Fall back to code on any failure.
        return self._generate_code(fact, original_question)

    def generate_batch(self, facts: List[str]) -> List[List[str]]:
        """Return questions for many facts, batched into few requests.

        Returns a list parallel to `facts`: each element is the list of
        questions for that fact (possibly empty on failure). In "code" mode
        this is just `[[f] for f in facts]`.
        """
        mode = self.config.get("mode", "code")
        if mode != "model":
            return [[f.strip()] for f in facts]

        batch_size = int(self.config.get("batch_size", 32))
        if batch_size <= 1:
            # No batching: one request per fact.
            return [self._generate_model(f) for f in facts]

        results: List[List[str]] = [[] for _ in facts]
        for i in range(0, len(facts), batch_size):
            chunk = facts[i:i + batch_size]
            chunk_results = self._generate_model_batch(chunk)
            for j, qs in enumerate(chunk_results):
                results[i + j] = qs
        return results

    # -- code mode ----------------------------------------------------------
    def _generate_code(self, fact: str, original_question: Optional[str]) -> List[str]:
        if original_question and original_question.strip():
            return [original_question.strip()]
        # No original question available — synthesize a trivial one.
        return [f"What is {fact.strip()[:80]}?"]

    # -- model mode ---------------------------------------------------------
    def _generate_model(self, fact: str) -> List[str]:
        """Single-fact request (used when batching is disabled)."""
        url = self.config.get("url", "").rstrip("/")
        model = self.config.get("model", "")
        n = int(self.config.get("num_questions", 3))
        max_tokens = int(self.config.get("max_tokens", 600))
        timeout = float(self.config.get("timeout_sec", 60))

        if not url or not model:
            return []

        prompt = (
            f"Generate {n} varied questions that test whether someone has "
            f"retained the following fact:\n\n"
            f"FACT: {fact}\n\n"
            f"Output ONLY a JSON array of {n} strings. No other text."
        )

        payload = {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "max_tokens": max_tokens,
            "temperature": 0.7,
        }

        try:
            resp = requests.post(
                f"{url}/chat/completions",
                json=payload,
                timeout=timeout,
            )
            resp.raise_for_status()
            data = resp.json()
        except Exception as e:
            print(f"[DREAM-GEN] vLLM request failed: {e}")
            return []

        try:
            content = data["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError):
            return []

        return self._parse_questions(content)

    def _generate_model_batch(self, facts: List[str]) -> List[List[str]]:
        """One request for many facts, exploiting prefix caching.

        The instruction prefix is identical across all facts, so with prefix
        caching the server computes it once. The model returns a JSON object
        mapping fact index -> list of questions.
        """
        url = self.config.get("url", "").rstrip("/")
        model = self.config.get("model", "")
        n = int(self.config.get("num_questions", 3))
        max_tokens = int(self.config.get("batch_max_tokens", 8192))
        timeout = float(self.config.get("timeout_sec", 60))

        if not url or not model:
            return [[] for _ in facts]

        # Stable instruction prefix (identical for every fact -> cacheable).
        instruction = (
            f"For each fact below, generate {n} varied questions that test "
            f"whether someone has retained that fact. Return a single JSON "
            f"object mapping the fact's index (an integer) to a JSON array "
            f"of {n} question strings. Do not include any other text.\n\n"
        )

        # Facts as a numbered list (the numbering is the stable structure).
        fact_lines = []
        for i, fact in enumerate(facts):
            fact_lines.append(f"[{i}] {fact.strip()}")
        facts_block = "\n".join(fact_lines)

        prompt = instruction + facts_block

        payload = {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "max_tokens": max_tokens,
            "temperature": 0.7,
        }

        try:
            resp = requests.post(
                f"{url}/chat/completions",
                json=payload,
                timeout=timeout,
            )
            resp.raise_for_status()
            data = resp.json()
        except Exception as e:
            print(f"[DREAM-GEN] vLLM batch request failed: {e}")
            return [[] for _ in facts]

        try:
            content = data["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError):
            return [[] for _ in facts]

        mapping = self._parse_batch_mapping(content, len(facts))
        return [mapping.get(i, []) for i in range(len(facts))]

    @staticmethod
    def _parse_batch_mapping(content: str, n_facts: int) -> Dict[int, List[str]]:
        """Parse a JSON object {index: [questions]} out of the model's content."""
        if not content:
            return {}
        content = content.strip()
        # Strip markdown code fences if present.
        if content.startswith("```"):
            content = content.strip("`")
            if content.startswith("json"):
                content = content[4:]
            content = content.strip()
        try:
            obj = json.loads(content)
        except json.JSONDecodeError:
            start = content.find("{")
            end = content.rfind("}")
            if start == -1 or end == -1 or end <= start:
                return {}
            try:
                obj = json.loads(content[start:end + 1])
            except json.JSONDecodeError:
                return {}

        if not isinstance(obj, dict):
            return {}

        mapping: Dict[int, List[str]] = {}
        for key, val in obj.items():
            # Keys may be ints or strings ("0", "1", ...).
            try:
                idx = int(key)
            except (ValueError, TypeError):
                continue
            if 0 <= idx < n_facts and isinstance(val, list):
                mapping[idx] = [str(q).strip() for q in val if str(q).strip()]
        return mapping

    @staticmethod
    def _parse_questions(content: str) -> List[str]:
        """Parse a JSON array of strings out of the model's content."""
        if not content:
            return []
        content = content.strip()
        # Strip markdown code fences if present.
        if content.startswith("```"):
            content = content.strip("`")
            if content.startswith("json"):
                content = content[4:]
            content = content.strip()
        try:
            arr = json.loads(content)
        except json.JSONDecodeError:
            # Try to find the first [...] block.
            start = content.find("[")
            end = content.rfind("]")
            if start == -1 or end == -1 or end <= start:
                return []
            try:
                arr = json.loads(content[start:end + 1])
            except json.JSONDecodeError:
                return []
        if isinstance(arr, list):
            return [str(q).strip() for q in arr if str(q).strip()]
        return []


def build_generator(config: Optional[dict] = None) -> DreamGenerator:
    """Factory for a DreamGenerator from a config dict."""
    return DreamGenerator(config)
