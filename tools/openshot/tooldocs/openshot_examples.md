# OpenShot Worked Examples

Each recipe uses `openshot.execute(action, params)`. Action names may omit the
`openshot.` prefix. All coordinates/times are in seconds unless noted; `layer`
1000000 is the first track.

## 1. Start clean and add a video

```python
openshot.execute("check_dependencies")
openshot.execute("new_project", {"profile": "HD 720p 30 fps"})
clip = openshot.execute("add_clip", {
    "path": "/path/to/input.mp4",
    "layer": 1000000,
    "position": 0,
    "end": 20,
})
clip_id = clip["id"]
openshot.execute("get_project_state")
```

## 2. Trim the first 2 seconds then move it

```python
openshot.execute("trim_clip", {"clip_id": clip_id, "start": 2.0, "end": 10.0})
openshot.execute("move_clip", {"clip_id": clip_id, "position": 1.5})
```

## 3. Split at 5 seconds (frame = seconds * fps)

```python
ops = openshot.execute("split_clip", {"clip_id": clip_id, "frame": 5 * 30})
left_id, right_id = ops["left"]["id"], ops["right"]["id"]
```

## 4. Title card over the video

Styled SVG template with your own text:

```python
title = openshot.execute("add_title", {
    "template": "Bar_1",       # from list_titles()
    "text": "Prompt to 3D",    # optional: replaces the template's text
    "layer": 2000000,          # track 2 (draws on top of track 1)
    "position": 0,
    "duration": 4,             # seconds
})
title_id = title["id"]
```

Plain text title (transparent background, custom color/size):

```python
txt = openshot.execute("add_title", {
    "text": "Hello Song\nmade in Song",
    "text_color": "#ffffff",
    "font_size": 64,
    "layer": 2000000,
    "position": 0,
    "duration": 4,
})
```

## 5. Brightness fade-in with keyframes

`frame` is a **0-based timeline frame** (`seconds * fps`). Brightness uses
`-1.0` = black and `0.0` = normal. This fades in from black over 1 second
starting at timeline second 2 (frame 60 at 30 fps):

```python
fx = openshot.execute("add_effect", {"clip_id": clip_id, "class_name": "Brightness"})
effect_id = fx["id"]
openshot.execute("add_keyframe", {"clip_id": clip_id, "effect_id": effect_id,
                                  "property": "brightness", "frame": 60,
                                  "value": -1.0, "interpolation": "LINEAR"})
openshot.execute("add_keyframe", {"clip_id": clip_id, "effect_id": effect_id,
                                  "property": "brightness", "frame": 90,
                                  "value": 0.0, "interpolation": "LINEAR"})
```

## 6. Fade transition between two overlapping clips

```python
a = openshot.execute("add_clip", {"path": "/a.mp4", "layer": 1000000, "position": 0, "end": 10})
b = openshot.execute("add_clip", {"path": "/b.mp4", "layer": 1000000, "position": 9, "end": 10})
openshot.execute("add_transition", {"from_clip_id": a["id"], "to_clip_id": b["id"],
                                    "kind": "fade", "duration": 1})
```

## 7. Solid colour background under a title

```python
bg = openshot.execute("add_color_clip", {"color": "#101820", "layer": 1000000,
                                         "position": 0, "duration": 5})
openshot.execute("add_title", {"template": "Bar_2", "layer": 2000000,
                               "position": 0.5, "duration": 4})
```

## 8. Export a video (async) and check the result

```python
job = openshot.execute("export_video", {"path": "/path/to/out.mp4",
                                        "codec": "libx264", "bit_rate": 4000000,
                                        "end_frame": 150})
# returns {"job_id": "...", "status": "queued", "path": "..."}
status = openshot.execute("get_job_status", {"job_id": job["job_id"]})
```

Synchronous render (blocks):

```python
result = openshot.execute("export_video", {"path": "/path/to/out.mp4",
                                           "background": False, "end_frame": 60})
```

## 9. Save a still frame and a quick preview

```python
openshot.execute("export_frame", {"frame": 45, "path": "/tmp/frame.png"})
openshot.execute("render_preview", {"path": "/tmp/preview.mp4",
                                     "duration_seconds": 3, "width": 480})
```

## 10. Save the project

```python
openshot.execute("save_project", {"path": "/path/to/project.osp"})
```

## 11. Live GUI: play the project for the user

```python
openshot.execute("is_gui_connected")      # {"gui_connected": True, "mode": "gui"}
openshot.execute("set_playhead", {"frame": 0})
openshot.execute("play")
# ... later
openshot.execute("pause")
```

## 12. Discover before you reference

```python
openshot.execute("list_profiles", {"query": "1080"})
openshot.execute("list_effects")
openshot.execute("get_effect_properties", {"class_name": "Blur"})
openshot.execute("list_titles")
```

## Error recovery

- `Unknown action ...` → call `openshot.list_actions`.
- `Unknown effect class ...` → call `list_effects` for exact names.
- `Unknown clip id ...` → call `get_project_state` and use the current ids.
- `Unknown title template ...` → call `list_titles`; the error lists examples.
- `bindings_ok: false` from `check_dependencies` → OpenShot isn't installed or
  its bindings aren't on the path; see `openshot_install.md`.
