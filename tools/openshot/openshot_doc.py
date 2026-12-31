# -*- coding: utf-8 -*-
"""
openshot_doc.py — the `.osp` project document model (headless / engine mode).

OpenShot's project file is a JSON document (see openshot_qt/settings/
_default.project). The GUI owns a `ProjectDataStore` over the same structure
and mutates it through `app.updates`; this module is the headless equivalent:

  * build / edit the document (clips, effects, transitions, titles, tracks,
    markers, playhead),
  * validate it (unique ids, layers, readers),
  * save / load `.osp` files,
  * translate the document into the JSON that libopenshot's Timeline.SetJson
    consumes for rendering.

Clip/effect payloads are produced with `json.loads(openshot.Clip(...).Json())`
and `json.loads(openshot.<Effect>(...).Json())` so the shapes match exactly what
the GUI and libopenshot expect.
"""

from __future__ import annotations

import copy
import json
import os
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# ── defaults (mirror openshot_qt/settings/_default.project) ────────────────

DEFAULT_PROFILE = "HD 720p 30 fps"
DEFAULT_WIDTH = 1280
DEFAULT_HEIGHT = 720
DEFAULT_FPS = {"num": 30, "den": 1}
DEFAULT_DISPLAY_RATIO = {"num": 16, "den": 9}
DEFAULT_PIXEL_RATIO = {"num": 1, "den": 1}
DEFAULT_SAMPLE_RATE = 48000
DEFAULT_CHANNELS = 2
DEFAULT_CHANNEL_LAYOUT = 3          # openshot.LAYOUT_STEREO
LAYER_STEP = 1_000_000              # layers are 1000000, 2000000, ...


# ── profile helpers ────────────────────────────────────────────────────────

_profile_cache = None  # [(description, file_stem, path, Profile)]


def _scan_profiles():
    """Scan the bundled OpenShot profile files once (cached)."""
    global _profile_cache
    if _profile_cache is not None:
        return _profile_cache

    import openshot  # type: ignore
    from openshot_env import profiles_dir

    found = []
    root = profiles_dir()
    if root and Path(root).is_dir():
        for entry in sorted(Path(root).iterdir()):
            if not entry.is_file():
                continue
            try:
                profile = openshot.Profile(str(entry))
                found.append({
                    "description": profile.info.description,
                    "long_name": getattr(profile.info, "long_name", "") or "",
                    "width": profile.info.width,
                    "height": profile.info.height,
                    "fps": {"num": profile.info.fps.num, "den": profile.info.fps.den},
                    "file": str(entry),
                })
            except Exception:
                continue
    _profile_cache = found
    return found


def list_profiles(query: str = "") -> List[Dict[str, Any]]:
    """List bundled profiles (description, width, height, fps)."""
    rows = _scan_profiles()
    q = (query or "").strip().lower()
    if q:
        rows = [r for r in rows if q in r["description"].lower() or q in r["file"].lower()]
    return rows


def list_titles() -> List[Dict[str, Any]]:
    """List bundled SVG title templates by name."""
    from openshot_env import titles_dir

    root = titles_dir()
    if not root:
        return []
    return sorted(({"name": p.stem, "path": str(p)} for p in Path(root).glob("*.svg")), key=lambda item: item["name"])


def find_profile(name: str = DEFAULT_PROFILE) -> Optional[Dict[str, Any]]:
    """Resolve a profile by description, file stem, or path."""
    import openshot  # type: ignore

    target = (name or DEFAULT_PROFILE).strip()
    if not target:
        target = DEFAULT_PROFILE

    # A direct profile file path (legacy or user profile).
    if Path(target).is_file():
        try:
            profile = openshot.Profile(target)
            return {
                "description": profile.info.description,
                "width": profile.info.width,
                "height": profile.info.height,
                "fps": {"num": profile.info.fps.num, "den": profile.info.fps.den},
                "display_ratio": {
                    "num": profile.info.display_ratio.num,
                    "den": profile.info.display_ratio.den,
                },
                "pixel_ratio": {
                    "num": profile.info.pixel_ratio.num,
                    "den": profile.info.pixel_ratio.den,
                },
                "file": target,
            }
        except Exception:
            return None

    rows = _scan_profiles()
    lowered = target.lower()
    for row in rows:
        if row["description"].lower() == lowered:
            return _with_ratios(row)
    for row in rows:
        if Path(row["file"]).stem.lower() == lowered:
            return _with_ratios(row)
    for row in rows:
        if lowered in row["description"].lower():
            return _with_ratios(row)
    for row in rows:
        if lowered in Path(row["file"]).stem.lower():
            return _with_ratios(row)
    return None


def _with_ratios(row: Dict[str, Any]) -> Dict[str, Any]:
    """Add display_ratio/pixel_ratio by loading the profile file."""
    try:
        import openshot  # type: ignore
        profile = openshot.Profile(row["file"])
        row = dict(row)
        row["display_ratio"] = {
            "num": profile.info.display_ratio.num,
            "den": profile.info.display_ratio.den,
        }
        row["pixel_ratio"] = {
            "num": profile.info.pixel_ratio.num,
            "den": profile.info.pixel_ratio.den,
        }
    except Exception:
        pass
    return row


# ── document helpers ───────────────────────────────────────────────────────

def _new_id(prefix: str = "") -> str:
    return (prefix + str(uuid.uuid4())).replace("-", "")


def _default_layer(layer_number: int, order: int) -> Dict[str, Any]:
    return {
        "id": f"L{order + 1}",
        "label": "",
        "number": layer_number,
        "y": 0,
        "lock": False,
    }


def _layer_order(layer_number: int) -> int:
    """Index (0-based) of a layer number (1000000 -> 0)."""
    try:
        return max(0, int(layer_number // LAYER_STEP) - 1)
    except Exception:
        return 0


class ProjectDoc:
    """An in-memory `.osp` document."""

    def __init__(self, profile_name: str = DEFAULT_PROFILE, **overrides: Any):
        self.data = self._new_document(profile_name, **overrides)
        self.path: Optional[str] = None

    # ── construction ────────────────────────────────────────────────────

    def _new_document(self, profile_name: str, width=None, height=None,
                      fps=None, sample_rate=None, **_: Any) -> Dict[str, Any]:
        profile = find_profile(profile_name) or {
            "description": DEFAULT_PROFILE,
            "width": DEFAULT_WIDTH,
            "height": DEFAULT_HEIGHT,
            "fps": dict(DEFAULT_FPS),
            "display_ratio": dict(DEFAULT_DISPLAY_RATIO),
            "pixel_ratio": dict(DEFAULT_PIXEL_RATIO),
        }
        doc = {
            "id": _new_id("P"),
            "fps": fps or dict(profile["fps"]),
            "display_ratio": dict(profile.get("display_ratio") or DEFAULT_DISPLAY_RATIO),
            "pixel_ratio": dict(profile.get("pixel_ratio") or DEFAULT_PIXEL_RATIO),
            "width": int(width or profile["width"]),
            "height": int(height or profile["height"]),
            "sample_rate": int(sample_rate or DEFAULT_SAMPLE_RATE),
            "channels": DEFAULT_CHANNELS,
            "channel_layout": DEFAULT_CHANNEL_LAYOUT,
            "settings": {},
            "clips": [],
            "effects": [],
            "files": [],
            "duration": 300,
            "scale": 15.0,
            "tick_pixels": 100,
            "playhead_position": 0,
            "profile": profile["description"],
            "layers": [_default_layer(LAYER_STEP * (i + 1), i) for i in range(5)],
            "markers": [],
            "progress": [],
            "history": {"undo": [], "redo": []},
            "version": {"openshot-qt": "3.1.1", "libopenshot": "0.3.2"},
        }
        return doc

    def new(self, profile_name: str = DEFAULT_PROFILE, **overrides: Any) -> Dict[str, Any]:
        self.data = self._new_document(profile_name, **overrides)
        self.path = None
        return self.summary()

    # ── profile ─────────────────────────────────────────────────────────

    def set_profile(self, name: str) -> Dict[str, Any]:
        profile = find_profile(name)
        if not profile:
            raise ValueError(f"Unknown profile: {name!r}. Call list_profiles to see options.")
        doc = self.data
        doc["profile"] = profile["description"]
        doc["width"] = profile["width"]
        doc["height"] = profile["height"]
        doc["fps"] = dict(profile["fps"])
        if profile.get("display_ratio"):
            doc["display_ratio"] = dict(profile["display_ratio"])
        if profile.get("pixel_ratio"):
            doc["pixel_ratio"] = dict(profile["pixel_ratio"])
        return {"profile": doc["profile"], "width": doc["width"], "height": doc["height"],
                "fps": doc["fps"]}

    # ── layers ──────────────────────────────────────────────────────────

    def _ensure_layer(self, layer_number: int) -> Dict[str, Any]:
        for layer in self.data["layers"]:
            if int(layer.get("number", 0)) == int(layer_number):
                return layer
        order = _layer_order(layer_number)
        layer = _default_layer(layer_number, order)
        self.data["layers"].append(layer)
        self.data["layers"].sort(key=lambda item: item.get("number", 0))
        return layer

    def add_track(self, label: str = "") -> Dict[str, Any]:
        existing = [int(l.get("number", 0)) for l in self.data["layers"]]
        next_number = (max(existing) + LAYER_STEP) if existing else LAYER_STEP
        layer = _default_layer(next_number, _layer_order(next_number))
        layer["label"] = label or ""
        self.data["layers"].append(layer)
        self.data["layers"].sort(key=lambda item: item.get("number", 0))
        return layer

    def rename_track(self, layer: int, label: str) -> Dict[str, Any]:
        layer_obj = self._ensure_layer(layer)
        layer_obj["label"] = label or ""
        return layer_obj

    def lock_track(self, layer: int, locked: bool) -> Dict[str, Any]:
        layer_obj = self._ensure_layer(layer)
        layer_obj["lock"] = bool(locked)
        return layer_obj

    def remove_track(self, layer: int) -> bool:
        layer = next((l for l in self.data["layers"] if int(l.get("number", 0)) == int(layer)), None)
        if layer is None:
            return False
        self.data["layers"].remove(layer)
        self.data["clips"] = [c for c in self.data["clips"] if int(c.get("layer", 0)) != int(layer)]
        return True

    def list_tracks(self) -> List[Dict[str, Any]]:
        tracks = []
        for layer in sorted(self.data["layers"], key=lambda l: l.get("number", 0)):
            number = int(layer.get("number", 0))
            tracks.append({
                "layer": number,
                "label": layer.get("label", ""),
                "locked": bool(layer.get("lock", False)),
                "clip_count": sum(1 for c in self.data["clips"] if int(c.get("layer", 0)) == number),
            })
        return tracks

    # ── clips ───────────────────────────────────────────────────────────

    def _require_clip(self, clip_id: str) -> Dict[str, Any]:
        for clip in self.data["clips"]:
            if clip.get("id") == clip_id:
                return clip
        raise KeyError(f"Unknown clip id: {clip_id!r}")

    def find_clip(self, clip_id: str) -> Optional[Dict[str, Any]]:
        try:
            return self._require_clip(clip_id)
        except KeyError:
            return None

    def add_clip(self, path: str, layer: int = LAYER_STEP, position: float = 0.0,
                 start: float = 0.0, end: Optional[float] = None,
                 **props: Any) -> Dict[str, Any]:
        """Add a media clip. `end` defaults to the reader's duration."""
        import openshot  # type: ignore

        clip = openshot.Clip(path)
        clip_json = json.loads(clip.Json())
        clip_json["id"] = _new_id("C")
        clip_json["layer"] = int(layer)
        clip_json["position"] = float(position)
        clip_json["start"] = float(start)
        reader_duration = float((clip_json.get("duration") or 0.0))
        if end is None:
            end = reader_duration if reader_duration > 0 else 300.0
        clip_json["end"] = float(end)
        if end is not None and reader_duration > 0:
            clip_json["duration"] = max(1.0, float(end) - float(start))
        for key, value in props.items():
            if value is not None:
                clip_json[key] = value

        self._ensure_layer(int(layer))
        self.data["clips"].append(clip_json)
        self._bump_duration(clip_json)
        self._register_file(clip_json, path)
        return self._clip_summary(clip_json)

    def add_title(self, template: str, layer: int = LAYER_STEP, position: float = 0.0,
                  duration: float = 150.0, text: Optional[str] = None,
                  **props: Any) -> Dict[str, Any]:
        """Add a title clip: an SVG template or generated text."""
        import openshot  # type: ignore
        from openshot_env import titles_dir

        template = str(template or "Bar_1")
        if text is not None or template.lower() in ("text", "plain", "title"):
            reader = openshot.QtTextReader(
                self.data["width"], self.data["height"], 0, 0,
                openshot.GRAVITY_CENTER, text or "Title",
                openshot.QFont("sans", 48), "#ffffff", "#000000",
            )
        else:
            titles = titles_dir()
            if not titles:
                raise RuntimeError("Could not locate OpenShot's titles directory.")
            candidates = [
                Path(template),
                Path(titles) / template,
                Path(titles) / f"{template}.svg",
            ]
            chosen = next((p for p in candidates if p.exists()), None)
            if chosen is None:
                available = sorted(p.stem for p in Path(titles).glob("*.svg"))
                raise ValueError(
                    f"Unknown title template {template!r}. "
                    f"Call list_titles for valid names (e.g. {available[:5]})."
                )
            reader = openshot.QtImageReader(str(chosen))

        clip = openshot.Clip(reader)
        clip_json = json.loads(clip.Json())
        clip_json["id"] = _new_id("T")
        clip_json["layer"] = int(layer)
        clip_json["position"] = float(position)
        clip_json["start"] = 0.0
        clip_json["end"] = float(duration)
        clip_json["duration"] = float(duration)
        for key, value in props.items():
            if value is not None:
                clip_json[key] = value

        self._ensure_layer(int(layer))
        self.data["clips"].append(clip_json)
        self._bump_duration(clip_json)
        return self._clip_summary(clip_json)

    def add_color_clip(self, color: str = "#000000", layer: int = LAYER_STEP,
                       position: float = 0.0, duration: float = 150.0,
                       **props: Any) -> Dict[str, Any]:
        """Add a solid-colour clip (generated PPM image)."""
        import tempfile
        from pathlib import Path as _Path

        color = str(color or "#000000").lstrip("#")
        if len(color) == 3:
            color = "".join(ch * 2 for ch in color)
        try:
            r, g, b = int(color[0:2], 16), int(color[2:4], 16), int(color[4:6], 16)
        except Exception:
            raise ValueError("color must be a hex string like '#ff8800'")

        width, height = self.data["width"], self.data["height"]
        out_dir = _Path(tempfile.gettempdir()) / "song_openshot"
        out_dir.mkdir(parents=True, exist_ok=True)
        image_path = out_dir / f"color_{r:02x}{g:02x}{b:02x}_{width}x{height}.ppm"
        if not image_path.exists():
            with open(image_path, "w", encoding="ascii") as handle:
                handle.write(f"P3\n{width} {height}\n255\n")
                row = f"{r} {g} {b}\n"
                handle.write(row * (width * height))
        return self.add_clip(str(image_path), layer=layer, position=position,
                             end=duration, **props)

    def _register_file(self, clip_json: Dict[str, Any], path: str) -> None:
        """Record the media file in the project's `files[]` and link the clip.

        OpenShot's project schema links every clip to a `files[]` record via
        `clip["file_id"]`, and each record carries the reader JSON (width,
        height, duration, media_type, ...). Without this link OpenShot's save
        path raises `KeyError: 'file_id'` and thumbnails 404.
        """
        try:
            resolved = str(Path(path).expanduser().resolve())
        except Exception:
            resolved = str(path)

        files = self.data.setdefault("files", [])
        existing = next((f for f in files if f.get("path") == resolved), None)
        if existing is None:
            reader = copy.deepcopy(clip_json.get("reader") or {})
            reader["path"] = resolved
            reader["id"] = _new_id("F")
            reader["media_type"] = self._media_type(clip_json)
            files.append(reader)
            existing = reader

        clip_json["file_id"] = existing.get("id")

    _IMAGE_EXTENSIONS = (
        ".bmp", ".dpx", ".exr", ".gif", ".jpg", ".jpeg", ".pam", ".pbm", ".pcx",
        ".pgm", ".png", ".pnm", ".ppm", ".psd", ".sgi", ".svg", ".tga", ".thm",
        ".tif", ".tiff", ".webp", ".xbm", ".xpm", ".xwd",
    )

    @classmethod
    def _media_type(cls, clip_json: Dict[str, Any]) -> str:
        """OpenShot's `get_media_type()` for a clip's reader."""
        reader = clip_json.get("reader") or {}
        path = str(reader.get("path") or "").lower()
        is_image = path.endswith(cls._IMAGE_EXTENSIONS)
        if reader.get("has_video") and not is_image:
            return "video"
        if reader.get("has_video") and is_image:
            return "image"
        if reader.get("has_audio") and not reader.get("has_video"):
            return "audio"
        return "video"

    def _bump_duration(self, clip_json: Dict[str, Any]) -> None:
        end = float(clip_json.get("position", 0.0)) + float(clip_json.get("end", 0.0))
        if end > float(self.data.get("duration", 0.0)):
            self.data["duration"] = max(300, int(end) + 50)

    def _clip_summary(self, clip_json: Dict[str, Any]) -> Dict[str, Any]:
        reader = clip_json.get("reader") or {}
        return {
            "id": clip_json.get("id"),
            "layer": clip_json.get("layer"),
            "position": clip_json.get("position"),
            "start": clip_json.get("start"),
            "end": clip_json.get("end"),
            "duration": clip_json.get("duration"),
            "name": reader.get("path") or clip_json.get("title") or clip_json.get("type"),
            "type": clip_json.get("type"),
            "effects": [e.get("class_name") for e in (clip_json.get("effects") or [])],
        }

    def list_clips(self, layer: Optional[int] = None) -> List[Dict[str, Any]]:
        clips = self.data.get("clips", [])
        if layer is not None:
            clips = [c for c in clips if int(c.get("layer", 0)) == int(layer)]
        return [self._clip_summary(c) for c in clips]

    def get_clip(self, clip_id: str) -> Dict[str, Any]:
        return copy.deepcopy(self._require_clip(clip_id))

    def remove_clip(self, clip_id: str) -> bool:
        clip = self._require_clip(clip_id)
        self.data["clips"].remove(clip)
        return True

    def update_clip(self, clip_id: str, **props: Any) -> Dict[str, Any]:
        clip = self._require_clip(clip_id)
        for key, value in props.items():
            if value is not None:
                clip[key] = value
        return self._clip_summary(clip)

    def move_clip(self, clip_id: str, layer: Optional[int] = None,
                  position: Optional[float] = None) -> Dict[str, Any]:
        clip = self._require_clip(clip_id)
        if layer is not None:
            clip["layer"] = int(layer)
            self._ensure_layer(int(layer))
        if position is not None:
            clip["position"] = float(position)
        self._bump_duration(clip)
        return self._clip_summary(clip)

    def trim_clip(self, clip_id: str, start: Optional[float] = None,
                  end: Optional[float] = None) -> Dict[str, Any]:
        clip = self._require_clip(clip_id)
        if start is not None:
            clip["start"] = float(start)
        if end is not None:
            clip["end"] = float(end)
        clip["duration"] = max(1.0, float(clip.get("end", 1.0)) - float(clip.get("start", 0.0)))
        self._bump_duration(clip)
        return self._clip_summary(clip)

    def split_clip(self, clip_id: str, frame: float) -> Dict[str, Any]:
        """Split a clip at a timeline frame (same layer). Returns both halves."""
        clip = self._require_clip(clip_id)
        fps = self.data["fps"]
        fps_value = float(fps["num"]) / float(fps["den"] or 1)
        at_seconds = float(frame) / fps_value if fps_value else float(frame)
        position = float(clip.get("position", 0.0))
        duration = float(clip.get("duration", 0.0))
        if not (0 < at_seconds < duration):
            raise ValueError(f"Split point {frame} is outside the clip "
                             f"(0..{int(duration * fps_value)} frames).")
        right = copy.deepcopy(clip)
        right["id"] = _new_id("C")
        right["start"] = float(clip.get("start", 0.0)) + at_seconds
        right["end"] = float(clip.get("end", duration))
        right["position"] = position + at_seconds
        right["duration"] = float(right["end"]) - float(right["start"])
        clip["end"] = float(clip.get("start", 0.0)) + at_seconds
        clip["duration"] = at_seconds
        self.data["clips"].append(right)
        self._bump_duration(right)
        return {"left": self._clip_summary(clip), "right": self._clip_summary(right)}

    def set_clip_property(self, clip_id: str, prop: str, value: Any) -> Dict[str, Any]:
        clip = self._require_clip(clip_id)
        if prop not in clip:
            allowed = [k for k in clip if k in (
                "location_x", "location_y", "scale_x", "scale_y", "rotation",
                "alpha", "volume", "gravity", "anchor", "display", "mixing")]
            raise KeyError(f"Unknown clip property {prop!r}. Try: {', '.join(allowed)}")
        self._apply_value(clip, prop, value)
        return self._clip_summary(clip)

    # ── effects ──────────────────────────────────────────────────────────

    def _require_effect(self, clip_id: str, effect_id: str) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        clip = self._require_clip(clip_id)
        for effect in clip.get("effects") or []:
            if effect.get("id") == effect_id:
                return clip, effect
        raise KeyError(f"Unknown effect id {effect_id!r} on clip {clip_id!r}")

    def add_effect(self, clip_id: str, class_name: str, **properties: Any) -> Dict[str, Any]:
        """Attach a libopenshot effect (Brightness, Blur, Crop, …) to a clip."""
        import openshot  # type: ignore

        clip = self._require_clip(clip_id)
        effect_cls = getattr(openshot, class_name, None)
        if effect_cls is None or not class_name[:1].isupper():
            raise ValueError(f"Unknown effect class {class_name!r}. Call list_effects.")
        effect = effect_cls()
        effect_json = json.loads(effect.Json())
        effect_json["id"] = _new_id("E")
        effect_json["layer"] = int(clip.get("layer", 0))
        effect_json["start"] = float(clip.get("start", 0.0))
        effect_json["end"] = float(clip.get("end", 0.0))
        effect_json["duration"] = float(clip.get("duration", 0.0))
        for key, value in properties.items():
            if value is not None and key in effect_json:
                self._apply_value(effect_json, key, value)
        clip.setdefault("effects", []).append(effect_json)
        return {
            "id": effect_json["id"],
            "class_name": effect_json.get("class_name"),
            "name": effect_json.get("name"),
            "properties": [k for k in effect_json if k not in
                           ("class_name", "description", "name", "type", "id", "layer",
                            "start", "end", "duration", "position", "order", "parent_effect_id",
                            "has_audio", "has_video", "has_tracked_object")],
        }

    def list_clip_effects(self, clip_id: str) -> List[Dict[str, Any]]:
        clip = self._require_clip(clip_id)
        return [{"id": e.get("id"), "class_name": e.get("class_name"),
                 "name": e.get("name")} for e in (clip.get("effects") or [])]

    def get_effect(self, clip_id: str, effect_id: str) -> Dict[str, Any]:
        _, effect = self._require_effect(clip_id, effect_id)
        return copy.deepcopy(effect)

    @staticmethod
    def _apply_value(target: Dict[str, Any], prop: str, value: Any) -> Any:
        """Set a property on a clip/effect JSON, preserving keyframed shape.

        Most numeric properties are libopenshot `Keyframe` objects serialised as
        `{"Points": [...]}`. Assigning a bare number over one destroys the
        structure, so a later `add_keyframe` fails with "not keyframed". Update
        the first point's value instead, like OpenShot's own UI does.
        """
        current = target.get(prop)
        if isinstance(current, dict) and "Points" in current:
            points = current["Points"]
            if points:
                points[0]["co"]["Y"] = value
            else:
                current["Points"] = [{
                    "co": {"X": 1.0, "Y": value},
                    "handle_left": {"X": 0.5, "Y": value},
                    "handle_right": {"X": 0.5, "Y": value},
                    "handle_type": 0, "interpolation": 0,
                }]
            return current
        target[prop] = value
        return value

    def set_effect_property(self, clip_id: str, effect_id: str, prop: str, value: Any) -> Dict[str, Any]:
        _, effect = self._require_effect(clip_id, effect_id)
        if prop not in effect:
            raise KeyError(f"Unknown effect property {prop!r} for {effect.get('class_name')}")
        self._apply_value(effect, prop, value)
        return {"effect_id": effect_id, "property": prop, "value": value}

    def add_keyframe(self, clip_id: str, prop: str, frame: int, value: Any,
                     interpolation: str = "BEZIER", effect_id: Optional[str] = None) -> Dict[str, Any]:
        """Insert a keyframe (X=frame number, Y=value) for a keyframed property."""
        import openshot  # type: ignore

        if effect_id is not None:
            _, target = self._require_effect(clip_id, effect_id)
        else:
            target = self._require_clip(clip_id)
        if prop not in target:
            raise KeyError(f"Unknown keyframable property {prop!r}")
        current = target[prop]
        if not (isinstance(current, dict) and "Points" in current):
            raise KeyError(f"Property {prop!r} is not keyframed (single value).")
        points = current["Points"]
        interp_map = {"BEZIER": openshot.BEZIER, "LINEAR": openshot.LINEAR,
                      "CONSTANT": openshot.CONSTANT}
        interp = interp_map.get(str(interpolation).upper(), openshot.BEZIER)
        frame_x = float(frame)
        # Replace an existing point at the same X, else append and sort.
        points[:] = [p for p in points if float((p.get("co") or {}).get("X", 0)) != frame_x]
        points.append({
            "co": {"X": frame_x, "Y": float(value)},
            "handle_left": {"X": frame_x - 0.25, "Y": float(value)},
            "handle_right": {"X": frame_x + 0.25, "Y": float(value)},
            "handle_type": 0,
            "interpolation": int(interp),
        })
        points.sort(key=lambda item: float((item.get("co") or {}).get("X", 0)))
        return {"clip_id": clip_id, "effect_id": effect_id, "property": prop,
                "frame": frame, "value": value, "interpolation": str(interpolation).upper(),
                "point_count": len(points)}

    def remove_keyframe(self, clip_id: str, prop: str, frame: int,
                        effect_id: Optional[str] = None) -> Dict[str, Any]:
        if effect_id is not None:
            _, target = self._require_effect(clip_id, effect_id)
        else:
            target = self._require_clip(clip_id)
        if prop not in target or not isinstance(target[prop], dict):
            raise KeyError(f"Unknown keyframed property {prop!r}")
        points = target[prop].get("Points") or []
        before = len(points)
        target[prop]["Points"] = [p for p in points if float((p.get("co") or {}).get("X", 0)) != float(frame)]
        return {"clip_id": clip_id, "property": prop, "frame": frame,
                "removed": before - len(target[prop]["Points"])}

    def remove_effect(self, clip_id: str, effect_id: str) -> bool:
        clip, effect = self._require_effect(clip_id, effect_id)
        clip["effects"].remove(effect)
        return True

    def reorder_effect(self, clip_id: str, effect_id: str, order: int) -> Dict[str, Any]:
        clip, effect = self._require_effect(clip_id, effect_id)
        effects = clip.get("effects") or []
        effects.remove(effect)
        effect["order"] = int(order)
        effects.insert(max(0, min(len(effects), int(order))), effect)
        for index, item in enumerate(effects):
            item["order"] = index
        return {"effect_id": effect_id, "order": effect["order"]}

    # ── transitions ─────────────────────────────────────────────────────

    def add_transition(self, from_clip_id: str, to_clip_id: str,
                       kind: str = "fade", duration: Optional[float] = None) -> Dict[str, Any]:
        """Insert a fade `Mask` transition between two overlapping clips."""
        import openshot  # type: ignore
        from openshot_env import transitions_dir

        left = self._require_clip(from_clip_id)
        right = self._require_clip(to_clip_id)
        # The transition overlaps where the two clips meet.
        overlap_start = float(right.get("position", 0.0))
        left_end = float(left.get("position", 0.0)) + float(left.get("duration", 0.0))
        if duration is None:
            duration = max(1.0, min(left_end, left_end - overlap_start) if overlap_start <= left_end else 1.0)
        duration = float(duration)
        transition_svg = None
        base = transitions_dir()
        if base:
            candidate = Path(base) / f"{kind}.svg"
            if candidate.is_file():
                transition_svg = candidate
        if transition_svg is None and base:
            candidate = Path(base) / "fade.svg"
            if candidate.is_file():
                transition_svg = candidate
        if transition_svg is None:
            raise RuntimeError("Could not locate OpenShot's transitions directory (fade.svg).")

        reader = openshot.QtImageReader(str(transition_svg))
        # A fade runs 1.0 -> -1.0 over the transition's length **in frames**
        # (OpenShot: AddPoint(1, 1.0) / AddPoint(round(end * fps) + 1, -1.0)).
        fps = self.data.get("fps") or {"num": 30, "den": 1}
        fps_value = float(fps.get("num") or 30) / float(fps.get("den") or 1) or 30.0
        end_frame = int(round(duration * fps_value)) + 1
        brightness = openshot.Keyframe()
        brightness.AddPoint(1, 1.0, openshot.BEZIER)
        brightness.AddPoint(max(2, end_frame), -1.0, openshot.BEZIER)
        contrast = openshot.Keyframe(3.0)

        item = {
            "id": _new_id("X"),
            # The Mask must sit on the UPPER clip's layer: it masks the clip it
            # overlaps, and libopenshot only composites it above that clip.
            "layer": int(right.get("layer", left.get("layer", LAYER_STEP))),
            "title": "Transition",
            "type": "Mask",
            "position": overlap_start,
            "start": 0.0,
            "end": duration,
            "brightness": json.loads(brightness.Json()),
            "contrast": json.loads(contrast.Json()),
            "reader": json.loads(reader.Json()),
            "replace_image": False,
        }
        self._ensure_layer(item["layer"])
        # Transitions live in the timeline's top-level `effects` list (the .osp
        # schema OpenShot's UI writes); `clips` is for media only.
        self.data.setdefault("effects", []).append(item)
        self._bump_duration(item)
        return {"id": item["id"], "type": "Transition", "layer": item["layer"],
                "position": item["position"], "duration": duration, "template": transition_svg.stem}

    def list_transitions(self) -> List[Dict[str, Any]]:
        from openshot_env import transitions_dir

        base = transitions_dir()
        if not base:
            return []
        return sorted(({"name": p.stem, "path": str(p)} for p in Path(base).glob("*.svg")), key=lambda item: item["name"])

    # ── markers ─────────────────────────────────────────────────────────

    def add_marker(self, position: int, label: str = "") -> Dict[str, Any]:
        # The timeline UI renders markers from `vector`/`icon` (see
        # timeline/js/controllers.js `markerPath`); without them the marker is
        # in the project data but draws nothing.
        marker = {"id": _new_id("M"), "position": int(position), "label": label or "",
                  "icon": "blue.png", "vector": "blue"}
        self.data.setdefault("markers", []).append(marker)
        return marker

    def list_markers(self) -> List[Dict[str, Any]]:
        return list(self.data.get("markers", []))

    def remove_marker(self, marker_id: str) -> bool:
        markers = self.data.get("markers", [])
        for marker in markers:
            if marker.get("id") == marker_id:
                markers.remove(marker)
                return True
        return False

    # ── playhead / duration ─────────────────────────────────────────────

    def get_playhead(self, frame: bool = False) -> int:
        return int(self.data.get("playhead_position", 0))

    def set_playhead(self, frame: int) -> int:
        self.data["playhead_position"] = max(0, int(frame))
        return self.data["playhead_position"]

    def duration_frames(self) -> int:
        fps = self.data["fps"]
        fps_value = float(fps["num"]) / float(fps["den"] or 1)
        longest = 0.0
        for clip in self.data.get("clips", []):
            end = float(clip.get("position", 0.0)) + float(clip.get("end", 0.0))
            longest = max(longest, end)
        return int(round(longest * fps_value))

    # ── summary / validation ────────────────────────────────────────────

    def summary(self) -> Dict[str, Any]:
        doc = self.data
        return {
            "id": doc.get("id"),
            "profile": doc.get("profile"),
            "width": doc.get("width"),
            "height": doc.get("height"),
            "fps": doc.get("fps"),
            "sample_rate": doc.get("sample_rate"),
            "channels": doc.get("channels"),
            "duration_frames": self.duration_frames(),
            "playhead": doc.get("playhead_position", 0),
            "clips": {c["id"]: c for c in self.list_clips()},
            "tracks": self.list_tracks(),
            "markers": self.list_markers(),
            "file_count": len(doc.get("files", [])),
            "path": self.path,
        }

    def validate(self) -> List[str]:
        problems = []
        ids = [c.get("id") for c in self.data.get("clips", []) if c.get("id")]
        if len(ids) != len(set(ids)):
            problems.append("Duplicate clip ids found.")
        layers = {int(l.get("number", 0)) for l in self.data.get("layers", [])}
        for clip in self.data.get("clips", []):
            if int(clip.get("layer", 0)) not in layers:
                problems.append(f"Clip {clip.get('id')} references missing layer {clip.get('layer')}.")
            reader = clip.get("reader") or {}
            if not reader.get("path") and clip.get("type") != "Mask":
                problems.append(f"Clip {clip.get('id')} has no reader path.")
        for marker in self.data.get("markers", []):
            if int(marker.get("position", 0)) < 0:
                problems.append(f"Marker {marker.get('id')} has a negative position.")
        return problems

    # ── serialization ───────────────────────────────────────────────────

    def to_project_json(self) -> Dict[str, Any]:
        """Return the full project document as a dict (including layers/files)."""
        return copy.deepcopy(self.data)

    def to_timeline_json(self) -> str:
        """Return the JSON string libopenshot Timeline.SetJson expects.

        libopenshot only reads the timeline-relevant keys (clips, effects, fps,
        dimensions, ...); the GUI-only bookkeeping keys are simply ignored.
        """
        doc = copy.deepcopy(self.data)
        doc.pop("history", None)
        doc.pop("version", None)
        doc.pop("profile", None)
        doc.pop("layers", None)
        doc.pop("markers", None)
        doc.pop("files", None)
        doc.pop("progress", None)
        doc.pop("settings", None)
        doc.pop("scale", None)
        doc.pop("tick_pixels", None)
        return json.dumps(doc)

    def save(self, path: str) -> str:
        # Match the GUI's relative-path handling for project files.
        target = Path(path).expanduser()
        target.parent.mkdir(parents=True, exist_ok=True)
        payload = copy.deepcopy(self.data)
        payload["version"]["openshot-qt"] = payload.get("version", {}).get("openshot-qt", "3.1.1")
        with open(target, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=1)
        self.path = str(target)
        return self.path

    @classmethod
    def load(cls, path: str, profile_name: Optional[str] = None) -> "ProjectDoc":
        target = Path(path).expanduser()
        if not target.is_file():
            raise FileNotFoundError(f"Project file not found: {path}")
        with open(target, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        doc = cls.__new__(cls)
        doc.data = data
        doc.path = str(target)
        return doc


def project_from_json(data: Dict[str, Any]) -> ProjectDoc:
    doc = ProjectDoc.__new__(ProjectDoc)
    doc.data = copy.deepcopy(data)
    doc.path = None
    return doc
