#!/usr/bin/env python3
"""
test_humanoid_rig.py — Headless verification of the humanoid rig template.

Runs inside Blender (background mode). Verifies:

  1. add_humanoid_rig builds exactly 20 bones (no stray default "Bone").
  2. Every bone's rest-pose orientation (matrix_local, armature space) is
     consistent: spine/neck/head point up with local Z forward, arms point
     sideways with local Z up, legs point down with local Z forward.
  3. No weightless leaf bones (MoCapAnything's leaf-bone cleanup assumes
     3ds Max Biped conventions and would mis-handle them).

Usage:
    blender --background --factory-startup --python test_humanoid_rig.py

Exit code 0 = all checks passed, non-zero = failure.
"""

import os
import sys

import bpy

_here = os.path.dirname(os.path.abspath(__file__))
if _here not in sys.path:
    sys.path.insert(0, _here)

from methods.rigging import add_humanoid_rig  # noqa: E402

FAILURES = []


def check(name, cond, detail=""):
    status = "PASS" if cond else "FAIL"
    print(f"[{status}] {name}" + (f"  {detail}" if detail else ""))
    if not cond:
        FAILURES.append(name)


def _axis(m, col):
    """Return the (x,y,z) of a matrix_local column (armature-space axis)."""
    return (round(m[0][col], 3), round(m[1][col], 3), round(m[2][col], 3))


def main():
    result = add_humanoid_rig("TestRig", scale=1.0)
    arm = bpy.data.objects.get("TestRig")

    check("armature created", arm is not None)
    if arm is None:
        sys.exit(1)

    bones = list(arm.data.bones)
    check("exactly 20 bones (no stray default)", len(bones) == 20, f"got {len(bones)}: {[b.name for b in bones]}")
    check("no 'Bone' default bone", "Bone" not in [b.name for b in bones])

    # Expected orientation per bone group (armature-space matrix_local columns).
    # Y = head->tail direction, Z = roll axis.
    expected = {
        # spine chain: Y up (+Z), Z forward (-Y)
        "Hips": ((0, 0, 1), (0, -1, 0)),
        "Spine": ((0, 0, 1), (0, -1, 0)),
        "Spine1": ((0, 0, 1), (0, -1, 0)),
        "Spine2": ((0, 0, 1), (0, -1, 0)),
        "Neck": ((0, 0, 1), (0, -1, 0)),
        "Head": ((0, 0, 1), (0, -1, 0)),
        # arms: Y sideways (±X), Z up (+Z)
        "LeftShoulder": ((-1, 0, 0), (0, 0, 1)),
        "LeftArm": ((-1, 0, 0), (0, 0, 1)),
        "LeftForeArm": ((-1, 0, 0), (0, 0, 1)),
        "LeftHand": ((-1, 0, 0), (0, 0, 1)),
        "RightShoulder": ((1, 0, 0), (0, 0, 1)),
        "RightArm": ((1, 0, 0), (0, 0, 1)),
        "RightForeArm": ((1, 0, 0), (0, 0, 1)),
        "RightHand": ((1, 0, 0), (0, 0, 1)),
        # legs: Y down (-Z), Z forward (-Y). The UpLeg bones are slightly
        # angled outward (head x=0, tail x=±0.1), so their Y axis has a small
        # X component — we only assert the Z (roll) axis strictly and that Y is
        # dominantly downward.
        "LeftUpLeg": ((0, 0, -1), (0, -1, 0)),
        "LeftLeg": ((0, 0, -1), (0, -1, 0)),
        "LeftFoot": ((0, -1, 0), (0, 0, 1)),
        "RightUpLeg": ((0, 0, -1), (0, -1, 0)),
        "RightLeg": ((0, 0, -1), (0, -1, 0)),
        "RightFoot": ((0, -1, 0), (0, 0, 1)),
    }

    # Bones whose Y axis is slightly angled (legs) — only check Z strictly and
    # Y dominantly downward.
    angled = {"LeftUpLeg", "RightUpLeg"}

    for b in bones:
        if b.name not in expected:
            continue
        exp_y, exp_z = expected[b.name]
        m = b.matrix_local
        got_y = _axis(m, 1)
        got_z = _axis(m, 2)
        # Z (roll) must always match strictly — this is the bone-direction contract.
        z_ok = all(abs(a - b_) < 0.05 for a, b_ in zip(got_z, exp_z))
        if b.name in angled:
            # Y must be dominantly downward (negative Z), X may be small.
            y_ok = got_y[2] < -0.9 and abs(got_y[0]) < 0.5
        else:
            y_ok = all(abs(a - b_) < 0.05 for a, b_ in zip(got_y, exp_y))
        check(f"{b.name} orientation", y_ok and z_ok, f"Y={got_y} Z={got_z}")

    # No weightless leaf bones: every bone should have a child or be a hand/foot/head.
    leaf_bones = [b.name for b in bones if not b.children]
    expected_leaves = {"Head", "LeftHand", "RightHand", "LeftFoot", "RightFoot"}
    check("leaf bones are only hands/feet/head", set(leaf_bones) == expected_leaves, f"leaves={leaf_bones}")

    print()
    if FAILURES:
        print(f"{len(FAILURES)} check(s) FAILED: {FAILURES}")
        sys.exit(1)
    print("All checks passed.")


if __name__ == "__main__":
    main()
