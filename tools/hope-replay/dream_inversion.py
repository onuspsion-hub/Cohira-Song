"""
HOPE Dream Training — Information Inversion Module

Converts logged SONG conversation turns into training Q&A pairs using
Information Inversion: "what question would test whether the model retained
this experience?"

Design principles:
- High correction_delta turns → model was wrong, learn the correction
- Low correction_delta turns → model was right, reinforce the knowledge
- Mix in Wikipedia grounding to prevent catastrophic forgetting
- High-delta pairs are replayed more (CosmoCore-style intensified replay)
"""

import json
import gzip
import random
import re
from typing import List, Dict, Optional, Tuple


def invert_turn(turn: Dict, generator=None) -> List[Dict]:
    """
    Convert a single logged turn into one or more training Q&A pairs.

    Args:
        turn: A replay buffer turn dict with 'turn' and 'response' fields.
        generator: Optional DreamGenerator. If provided, it synthesizes N
                   varied questions from the target answer (information
                   inversion). If None, the original user question is used
                   verbatim (code mode).

    Returns:
        A list of training pair dicts (possibly empty if the turn is not
        suitable for training).
    """
    user_msg = turn.get("turn", {})
    response = turn.get("response", {})

    user_content = user_msg.get("content", "").strip()
    if not user_content:
        return []

    # No minimum word count: short follow-ups ("and its population?") are
    # valid training questions now that context is carried on the pair. The
    # prior turns supply the referents a bare follow-up would otherwise lack.

    # Determine target: if corrected (high delta), use final_response
    # Otherwise use initial_response (model was already right)
    delta = response.get("correction_delta", 0.0)
    initial = response.get("initial_response", "").strip()
    final = response.get("final_response", "").strip()

    if delta > 0.3 and final:
        # Model was corrected — learn the correction
        target = final
        source = "corrected"
    elif initial:
        # Model was already right — reinforce
        target = initial
        source = "reinforced"
    else:
        return []

    # Skip very short responses (not informative)
    if len(target.split()) < 5:
        return []

    # Generate questions: model-based inversion or verbatim echo.
    if generator is not None:
        questions = generator.generate(target, original_question=user_content)
    else:
        questions = [user_content]

    context = turn.get("context", [])
    pairs = []
    for q in questions:
        pairs.append({
            "question": q,
            "answer": target,
            "source": source,
            "delta": delta,
            "log_tier": turn.get("log_tier", "summarized"),
            "epistemic_state": response.get("epistemic_state", "unknown"),
            "context": context,
        })
    return pairs


def invert_turns(turns: List[Dict], generator=None) -> List[Dict]:
    """Convert a list of turns into training pairs.

    When a generator is present, question synthesis is batched across all
    turns (one request per `batch_size` facts) to exploit the vLLM server's
    prefix cache, instead of one request per turn.
    """
    # Fast path: no generator -> verbatim echo, no batching needed.
    if generator is None:
        pairs = []
        for turn in turns:
            pairs.extend(invert_turn(turn, generator=None))
        return pairs

    # Determine each turn's target answer + source (mirror invert_turn's
    # selection logic) so we can batch the question synthesis.
    targets = []          # parallel to turns
    sources = []
    deltas = []
    epistemic = []
    log_tiers = []
    for turn in turns:
        user_msg = turn.get("turn", {})
        response = turn.get("response", {})
        user_content = user_msg.get("content", "").strip()
        delta = response.get("correction_delta", 0.0)
        initial = response.get("initial_response", "").strip()
        final = response.get("final_response", "").strip()

        if not user_content:
            targets.append(None)
            sources.append(None)
            deltas.append(delta)
            epistemic.append(response.get("epistemic_state", "unknown"))
            log_tiers.append(turn.get("log_tier", "summarized"))
            continue

        if delta > 0.3 and final:
            target = final
            source = "corrected"
        elif initial:
            target = initial
            source = "reinforced"
        else:
            target = None
            source = None

        # Skip very short responses (not informative).
        if target is not None and len(target.split()) < 5:
            target = None
            source = None

        targets.append(target)
        sources.append(source)
        deltas.append(delta)
        epistemic.append(response.get("epistemic_state", "unknown"))
        log_tiers.append(turn.get("log_tier", "summarized"))

    # Batch-generate questions for the turns that have a valid target.
    valid_facts = [t for t in targets if t is not None]
    if valid_facts:
        question_lists = generator.generate_batch(valid_facts)
    else:
        question_lists = []

    # Reassemble pairs, mapping batched questions back to their turns.
    pairs = []
    qi = 0
    for i, turn in enumerate(turns):
        target = targets[i]
        if target is None:
            continue
        questions = question_lists[qi] if qi < len(question_lists) else []
        qi += 1
        if not questions:
            # Fall back to the original user question on synthesis failure.
            questions = [turn.get("turn", {}).get("content", "").strip()]
            questions = [q for q in questions if q]
        for q in questions:
            pairs.append({
                "question": q,
                "answer": target,
                "source": sources[i],
                "delta": deltas[i],
                "log_tier": log_tiers[i],
                "epistemic_state": epistemic[i],
                "context": turn.get("context", []),
            })
    return pairs


def load_wikipedia_grounding(path: str, n_pairs: int = 50) -> List[Dict]:
    """
    Load Wikipedia hub articles and convert to Q&A pairs for grounding.

    Uses the first sentence as a "question" (topic) and the article text
    as the "answer" (knowledge to retain).

    Args:
        path: Path to wikipedia_hubs_clean.jsonl.gz
        n_pairs: Number of grounding pairs to generate

    Returns:
        List of grounding training pairs.
    """
    pairs = []
    count = 0

    try:
        with gzip.open(path, "rt", encoding="utf-8", errors="replace") as f:
            for line in f:
                if count >= n_pairs:
                    break
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue

                text = rec.get("text", "").strip()
                if not text or len(text.split()) < 20:
                    continue

                # Use article title or first sentence as question
                title = rec.get("title", "")
                if not title:
                    # Extract first sentence
                    first_sent = text.split(". ")[0] + "."
                    title = f"What is {first_sent[:50]}?"

                # Truncate long articles to reasonable training length
                words = text.split()
                if len(words) > 500:
                    text = " ".join(words[:500])

                pairs.append({
                    "question": title,
                    "answer": text,
                    "source": "wikipedia_grounding",
                    "delta": 0.0,
                    "epistemic_state": "grounding",
                })
                count += 1
    except FileNotFoundError:
        print(f"Warning: Wikipedia grounding file not found: {path}")

    return pairs


def apply_replay_weighting(
    pairs: List[Dict],
    high_delta_threshold: float = 0.3,
    high_replay: int = 5,
) -> List[Dict]:
    """
    Weight high-signal pairs for intensified replay (CosmoCore-style).

    High correction_delta pairs (the model was wrong and got corrected) are
    the richest learning signal, so they are duplicated `high_replay` times.
    Low-delta pairs (already-correct reinforcement) are kept once.

    Each duplicated pair gets a `replay_weight` field so downstream consumers
    can distinguish intentional duplication from distinct examples.

    NOTE: superseded by weighted_sample() in create_training_mixture, which
    keys on both log tier and delta magnitude. Kept for backward compatibility.

    Args:
        pairs: List of training pair dicts (each has a 'delta' field)
        high_delta_threshold: Delta above which a pair is "high-signal"
        high_replay: Number of times to duplicate high-signal pairs

    Returns:
        List of pairs with high-signal pairs duplicated.
    """
    weighted = []
    for p in pairs:
        delta = p.get("delta", 0.0)
        if delta > high_delta_threshold:
            for _ in range(high_replay):
                weighted.append({**p, "replay_weight": high_replay})
        else:
            weighted.append({**p, "replay_weight": 1})
    return weighted


def weighted_sample(pairs: List[Dict], n: int) -> List[Dict]:
    """Sample up to `n` pairs with importance weighting.

    Weights are multiplicative:
      - verbatim log tier: 5x
      - correction_delta > 0.6: additional 3x

    This makes high-signal corrections (e.g. "London" -> "Paris", delta 0.85)
    far more likely to be sampled than near-misses (delta 0.32), which is the
    whole point of the delta metric.
    """
    if not pairs:
        return []
    weights = []
    for p in pairs:
        w = 1.0
        if p.get("log_tier") == "verbatim":
            w *= 5.0
        if p.get("delta", 0.0) > 0.6:
            w *= 3.0
        weights.append(w)
    total = sum(weights)
    if total <= 0:
        return list(pairs[:n])
    probs = [w / total for w in weights]
    return random.choices(pairs, weights=probs, k=min(n, len(pairs)))


def create_training_mixture(
    experience_turns: List[Dict],
    wiki_path: str,
    grounding_ratio: float = 0.25,
    generator=None,
    high_delta_threshold: float = 0.3,
    high_replay: int = 5,
) -> List[Dict]:
    """
    Create a training mixture of experience pairs and Wikipedia grounding.

    Args:
        experience_turns: Logged turns from the replay buffer
        wiki_path: Path to Wikipedia hubs file for grounding
        grounding_ratio: Fraction of training data that should be grounding
                         (default 0.25 = 25%)
        generator: Optional DreamGenerator for information inversion
        high_delta_threshold: Delta above which pairs are replayed more
        high_replay: Replay multiplier for high-delta pairs

    Returns:
        Mixed list of training pairs.
    """
    # Invert experience turns
    experience_pairs = invert_turns(experience_turns, generator=generator)

    if not experience_pairs:
        return []

    # Importance-weighted sampling: verbatim tier 5x, delta>0.6 additional 3x.
    # This keys on both log tier and delta magnitude, so a "London"->"Paris"
    # correction (delta 0.85) is sampled far more often than a near-miss
    # (delta 0.32). Supersedes the coarse fixed-duplication of
    # apply_replay_weighting (kept for backward compatibility).
    experience_pairs = weighted_sample(experience_pairs, len(experience_pairs))

    # Calculate how much grounding we need
    n_experience = len(experience_pairs)
    # If grounding_ratio = 0.25, then grounding = 25% of total
    # total = experience + grounding
    # grounding = 0.25 * (experience + grounding)
    # grounding * 0.75 = 0.25 * experience
    # grounding = experience / 3
    n_grounding = int(n_experience * grounding_ratio / (1.0 - grounding_ratio))

    # Load grounding pairs
    grounding_pairs = load_wikipedia_grounding(wiki_path, n_grounding)

    # Combine and shuffle
    mixed = experience_pairs + grounding_pairs
    random.shuffle(mixed)

    return mixed


def format_for_training(pairs: List[Dict], tokenizer=None) -> List[Dict]:
    """
    Format training pairs for the HOPE model.

    Each pair becomes a full user -> assistant exchange rendered with the
    base model's NATIVE chat template (via tokenizer.apply_chat_template).
    The old "Question:/Answer:" scaffolding is gone — it triggered the base
    model's Q&A-document chaining behavior.

    Args:
        pairs: List of training pair dicts
        tokenizer: Optional tokenizer for tokenization

    Returns:
        List of formatted training examples.
    """
    examples = []
    for pair in pairs:
        if tokenizer is not None:
            msgs = [
                {"role": "user", "content": pair["question"]},
                {"role": "assistant", "content": pair["answer"]},
            ]
            text = tokenizer.apply_chat_template(
                msgs, tokenize=False, add_generation_prompt=False)
        else:
            text = f"{pair['question']}\n{pair['answer']}"

        example = {
            "text": text,
            "source": pair["source"],
            "delta": pair["delta"],
        }

        if tokenizer is not None:
            tokens = tokenizer.encode(text, add_special_tokens=False)
            example["tokens"] = tokens

        examples.append(example)

    return examples


def get_dream_dataset(
    replay_buffer,
    wiki_path: str,
    threshold: float = 0.3,
    max_turns: int = 100,
    grounding_ratio: float = 0.25,
    generator=None,
    high_delta_threshold: float = 0.3,
    high_replay: int = 5,
) -> Tuple[List[Dict], Dict]:
    """
    End-to-end dream dataset creation from replay buffer.

    Args:
        replay_buffer: ReplayBuffer instance
        wiki_path: Path to Wikipedia grounding data
        threshold: Minimum correction_delta for high-signal turns
        max_turns: Maximum number of experience turns to use
        grounding_ratio: Fraction of grounding data
        generator: Optional DreamGenerator for information inversion
        high_delta_threshold: Delta above which pairs are replayed more
        high_replay: Replay multiplier for high-delta pairs

    Returns:
        Tuple of (training_examples, stats_dict)
    """
    # Get high-signal turns
    turns = replay_buffer.get_high_signal_turns(
        threshold=threshold,
        limit=max_turns
    )

    if not turns:
        # Fall back to recent turns if no high-signal
        turns = replay_buffer.get_recent(limit=max_turns)

    # Create training mixture
    pairs = create_training_mixture(
        turns, wiki_path, grounding_ratio,
        generator=generator,
        high_delta_threshold=high_delta_threshold,
        high_replay=high_replay,
    )

    # Format for training
    examples = format_for_training(pairs)

    stats = {
        "experience_turns": len(turns),
        "experience_pairs": len([p for p in pairs if p["source"] != "wikipedia_grounding"]),
        "grounding_pairs": len([p for p in pairs if p["source"] == "wikipedia_grounding"]),
        "total_pairs": len(pairs),
        "avg_delta": sum(p["delta"] for p in pairs) / max(len(pairs), 1),
    }

    return examples, stats


if __name__ == "__main__":
    # Test with sample data
    sample_turn = {
        "turn": {"role": "user", "content": "What is the capital of France?"},
        "response": {
            "initial_response": "The capital of France is London.",
            "final_response": "The capital of France is Paris.",
            "correction_delta": 0.85,
            "epistemic_state": "correction_accepted"
        }
    }

    pairs = invert_turn(sample_turn)
    print("Inverted pairs:")
    print(json.dumps(pairs, indent=2))

    # Test with low-delta turn
    sample_turn2 = {
        "turn": {"role": "user", "content": "What is 2+2?"},
        "response": {
            "initial_response": "2+2 equals 4.",
            "final_response": "2+2 equals 4.",
            "correction_delta": 0.05,
            "epistemic_state": "confident"
        }
    }

    pairs2 = invert_turn(sample_turn2)
    print("\nLow-delta pairs (reinforced):")
    print(json.dumps(pairs2, indent=2))
