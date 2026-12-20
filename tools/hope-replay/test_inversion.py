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
        "initial_response": "2+2 equals 4, which is a small even number.",
        "final_response": "2+2 equals 4, which is a small even number.",
        "correction_delta": 0.05,
        "epistemic_state": "confident"
    }
}
result2 = invert_turn(turn_correct)
print(f"Question: {result2['question']}")
print(f"Answer: {result2['answer']}")
print(f"Source: {result2['source']}")
assert result2["answer"] == "2+2 equals 4, which is a small even number.", "Should use initial_response when correct"
assert result2["source"] == "reinforced", "Should be classified as reinforced"
print("PASS\n")

# Test 3: invert_turns (batch)
print("=== Test 3: invert_turns (batch) ===")
turns = [turn_corrected, turn_correct]
results = invert_turns(turns)
print(f"Processed {len(results)} turns")
assert len(results) == 2, "Should process both turns"
assert results[0]["source"] == "corrected"
assert results[1]["source"] == "reinforced"
print("PASS\n")

# Test 4: get_dream_dataset with mock turns
print("=== Test 4: get_dream_dataset ===")
mock_turns = [
    {
        "turn": {"role": "user", "content": "Explain quantum entanglement."},
        "response": {
            "initial_response": "I don't know about that.",
            "final_response": "Quantum entanglement is a phenomenon where particles become correlated in such a way that the state of one instantly influences the other, regardless of distance.",
            "correction_delta": 0.8,
            "epistemic_state": "retrieval_triggered"
        }
    },
    {
        "turn": {"role": "user", "content": "What's the weather like?"},
        "response": {
            "initial_response": "I can't check the weather without a location.",
            "final_response": "I can't check the weather without a location.",
            "correction_delta": 0.02,
            "epistemic_state": "confident"
        }
    }
]
dataset = get_dream_dataset(mock_turns, max_turns=10, experience_ratio=0.8)
print(f"Generated {len(dataset)} training pairs")
print(f"First pair question: {dataset[0]['question']}")
assert len(dataset) > 0, "Should generate at least one pair"
print("PASS\n")

print("All tests passed!")
