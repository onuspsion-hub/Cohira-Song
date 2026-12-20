#!/usr/bin/env python3
"""Test the dream inversion module."""
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from dream_inversion import invert_turn, invert_turns, get_dream_dataset

# Test 1: invert_turn with correction (high delta)
print("=== Test 1: invert_turn with correction ===")
turn_corrected = {
    "turn": {"role": "user", "content": "What is the capital of France?"},
    "response": {
        "initial_response": "The capital of France is London.",
        "final_response": "The capital of France is Paris.",
        "correction_delta": 0.45,
        "epistemic_state": "correction_accepted"
    }
}
result = invert_turn(turn_corrected)
print(f"Question: {result['question']}")
print(f"Answer: {result['answer']}")
print(f"Source: {result['source']}")
print(f"Delta: {result['delta']}")
assert result["answer"] == "The capital of France is Paris.", "Should use final_response for corrections"
assert result["source"] == "corrected", "Should be classified as corrected"
print("PASS\n")

# Test 2: invert_turn without correction (low delta)
print("=== Test 2: invert_turn without correction ===")
turn_correct = {
    "turn": {"role": "user", "content": "What is 2+2?"},
    "response": {
        "initial_response": "The sum of two and two is four.",
        "final_response": "The sum of two and two is four.",
        "correction_delta": 0.02,
    },
}
result2 = invert_turn(turn_correct)
print(f"Question: {result2['question']}")
print(f"Answer: {result2['answer']}")
print(f"Source: {result2['source']}")
assert result2["answer"] == "The sum of two and two is four.", "Should use initial_response when already correct"
assert result2["source"] == "reinforced", "Should be classified as reinforced"
print("PASS\n")

# Test 3: invert_turns (batch)
print("=== Test 3: invert_turns (batch) ===")
turns = [turn_corrected, turn_correct]
results = invert_turns(turns)
print(f"Input turns: {len(turns)}")
print(f"Output pairs: {len(results)}")
assert len(results) == 2, "Should invert both turns"
print("PASS\n")

# Test 4: get_dream_dataset with no grounding data
print("=== Test 4: get_dream_dataset (no grounding) ===")
dataset = get_dream_dataset([turn_corrected], grounding_path=None)
print(f"Total pairs: {len(dataset)}")
print(f"Experience pairs: {len([p for p in dataset if p['source'] == 'corrected'])}")
assert len(dataset) == 1, "Should have 1 experience pair with no grounding"
print("PASS\n")

print("All tests passed!")
