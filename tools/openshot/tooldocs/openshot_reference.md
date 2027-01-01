# OpenShot Action Reference

Every operation goes through the single entry point:

```
openshot.execute(action, params)
```

The action name may omit the `openshot.` prefix. All actions return a dict;
failures carry an `error` key (and usually a `hint`).

## Contents

1. [Discovery & state](#discovery--state)
2. [Project files](#project-files)
3. [Clips](#clips)
4. [Titles & colour clips](#titles--colour-clips)
5. [Effects & keyframes](#effects--keyframes)
6. [Transitions](#transitions)
7. [Tracks, markers, playhead](#tracks-markers-playhead)
8. [Playback (live GUI)](#playback-live-gui)
9. [Preview & export](#preview--export)
10. [Async jobs](#async-jobs)
11. [Mode & window](#mode--window)
12. [Concepts](#concepts)

---

## Discovery & state

### `check_dependencies()`
Report what is available: `{ok, libopenshot, bindings_ok, openshot_qt_path,
profiles_dir, titles_dir, transitions_dir, gui_exe, gui_connected, mode}`.
Start every session with this.

### `get_project_state(summary=True)`
Current project summary: `{profile, width, height, fps, sample_rate, channels,
duration_frames, playhead, clips{id → summary}, tracks, markers, file_count,
path, gui_connected}`.

### `get_project_json()`
The full `.osp` document dict (advanced / escape hatch).

### `list_profiles(query="")`
List bundled profiles: `{total, profiles:[{description, width, height, fps, file}]}`.
414 profiles ship with OpenShot (search e.g. `query="720"`).

### `set_profile(profile)`
Set the project profile by description, file stem, or path (e.g.
`"HD 720p 30 fps"`). Updates width/height/fps and the profile description.

### `list_effects()`
Every effect libopenshot supports: `{total, effects:[{class_name, name,
description, has_video, has_audio}]}` (24 effects: Bars, Blur, Brightness,
Caption, ChromaKey, ColorShift, Crop, Hue, Mask, Negate, Pixelate, Saturation,
Shift, Wave, …).

### `get_effect_properties(class_name)`
Properties of one effect class: `{class_name, name, properties:{name:{default,
keyframed}}}`. Call this before `set_effect_property` / `add_keyframe`.

### `list_titles()` / `list_transitions()` / `list_codecs()` / `get_export_presets()`
Bundled title SVG templates (47), transition SVGs (fade, wipes, …), the
video/audio codecs this libopenshot build accepts, and OpenShot's export presets.

### `is_gui_connected()`
`{gui_connected, mode}` — whether the live OpenShot window is attached.

---

## Project files

### `new_project(profile="HD 720p 30 fps", width=None, height=None, fps=None, sample_rate=None)`
Create a fresh empty project and make it current.

### `open_project(path, force=False)`
Load a `.osp` file (becomes the current project; in live mode it opens in the
window). In live mode, if the current project has unsaved changes, returns an
error unless `force=True` (so unsaved work is never silently discarded and no
modal dialog blocks the bridge).

### `save_project(path=None)`
Save the current project to `path` (or its existing path).

### `probe_media(path)`
Inspect a file without adding it: `{path, name, kind(image/video/audio),
duration, width, height, fps, has_video, has_audio, video_codec, audio_codec,
sample_rate, channels}`.

### `import_media(path)`
Probe + register the file in the project's `files[]` (does not place a clip).

---

## Clips

A clip is one media item on a track. `position`, `start`, `end`, `duration` are
**seconds** on the timeline; `layer` is the track number (first track =
`1000000`, next = `2000000`, …; higher layers draw on top).

### `add_clip(path, layer=1000000, position=0.0, start=0.0, end=None, **props)`
Place a media file (video, audio, image) on a track. `end` defaults to the
media duration. Returns the clip summary including its `id`. Extra `props` are
merged onto the clip JSON (`location_x`, `scale_x`, `rotation`, `alpha`,
`volume`, …).

### `add_color_clip(color="#000000", layer=1000000, position=0.0, duration=5.0)`
A solid-colour clip (hex colour) for backgrounds / dividers. `duration` is in
seconds (default 5s).

### `add_title(template=None, layer=2000000, position=0.0, duration=5.0, text=None, text_color=None, font_size=None, font_family=None)`
Add a title clip (rendered from an SVG file via `QtImageReader`, with a proper
`file_id` and `files[]` record so it saves and reloads cleanly):
- `text="Hello"` (no `template`): generates a clean transparent SVG title
  (supports `\n` line breaks, `font_size` in pt, `font_family`, `text_color`).
- `template="Bar_1", text="Hello"` (or `text="Line 1\nLine 2"`): fills that
  template's text lines while preserving its styling/shadow layers.
- `template="Bar_1"` (no `text`): uses the bundled SVG template as-is.

`duration` is in seconds (default 5s).

### `list_clips(layer=None)` / `get_clip(clip_id)`
List clip summaries (optionally filtered by track) or the full clip dict.

### `remove_clip(clip_id)`
Delete a clip (and its effects).

### `update_clip(clip_id, **props)`
Patch arbitrary clip keys (e.g. `title`, `display`, `gravity`).

### `move_clip(clip_id, layer=None, position=None)`
Move to another track and/or timeline position.

### `trim_clip(clip_id, start=None, end=None)`
Change the in/out points (seconds, relative to the source clip).

### `split_clip(clip_id, frame)`
Split at a **0-based timeline frame** (`seconds * fps`), even if the clip sits
at a non-zero `position` or has a non-zero `start` trim. Returns `{left, right}`.

### `set_clip_property(clip_id, property, value)`
Set an animatable/transform property by name: `location_x`, `location_y`,
`scale_x`, `scale_y`, `rotation`, `alpha`, `volume`, `gravity`, `anchor`,
`display`, `mixing`.

---

## Effects & keyframes

### `add_effect(clip_id, class_name, **properties)`
Attach an effect (from `list_effects()`; e.g. `Brightness`, `Blur`, `Crop`,
`ChromaKey`, `Saturation`, `Shift`, `Wave`) to a clip. Optional properties set
initial values. Returns `{id, class_name, name, properties}`.

### `list_clip_effects(clip_id)` / `get_effect(clip_id, effect_id)`
List / read the effects on a clip.

### `set_effect_property(clip_id, effect_id, property, value)`
Set an effect property (name from `get_effect_properties`). On a keyframed
property this updates all existing points' values so later keyframes don't
override the new value.

### `add_keyframe(clip_id, property, frame, value, interpolation="BEZIER", effect_id=None)`
Insert a keyframe on a clip property or an effect property (`effect_id`).
`frame` is a **0-based timeline frame** (`seconds * fps`); the bridge converts
it to libopenshot's internal source-clip frame coordinate
(`start*fps + 1` at the clip's first timeline frame) so keyframes land where
you expect regardless of the clip's `position` or `start` trim.
`interpolation`: `BEZIER`, `LINEAR`, or `CONSTANT`. Replaces an existing point
at the same frame.

**Brightness values:** `-1.0` = black, `0.0` = normal, `> 0` = brighter. For a
1-second fade-in on a clip starting at timeline frame `F` (at 30 fps):
`add_keyframe(..., "brightness", F, -1.0, "LINEAR", effect_id)` and
`add_keyframe(..., "brightness", F + 30, 0.0, "LINEAR", effect_id)`.

### `remove_keyframe(clip_id, property, frame, effect_id=None)`
Remove the keyframe at the given 0-based timeline `frame`.

### `remove_effect(clip_id, effect_id)` / `reorder_effect(clip_id, effect_id, order)`
Remove an effect or change its order in the clip's effect stack.

---

## Transitions

### `add_transition(from_clip_id, to_clip_id, kind="fade", duration=None)`
Insert a fade/wipe `Mask` transition where two clips overlap (the GUI's own
transition schema). `kind` picks a template from `list_transitions()` (default
`fade`). Returns `{id, type:"Transition", layer, position, duration, template}`.

---

## Tracks, markers, playhead

### `list_tracks()` / `add_track(label="")` / `remove_track(layer)` / `rename_track(layer, label)` / `lock_track(layer, locked=True)`
Manage tracks (layers). `add_track` appends the next track number.

### `add_marker(position=None, label="", frame=None)` / `list_markers()` / `remove_marker(marker_id)`
Markers on the timeline. OpenShot's native schema stores marker `position` in
**seconds**; pass `position` in seconds or `frame` (0-based timeline frame,
convenient with `seconds * fps`). If neither is given, uses the playhead.

### `get_playhead()` / `set_playhead(frame)` / `seek(frame)` / `set_speed(speed)`
Read/move the playhead. `frame` is a 0-based timeline frame (`get_playhead`
returns `{"frame": ...}`). `seek`/`set_speed` drive the GUI when attached.

---

## Playback (live GUI)

### `play()` / `pause()` / `stop()`
Start / pause / stop playback in the live OpenShot window. In headless mode
these return `{gui_connected: false}`.

### `undo()` / `redo()`
Undo/redo the last edit (live GUI; uses OpenShot's own history).

---

## Preview & export

### `export_video(path, codec="mpeg4", audio_codec="aac", bit_rate=2000000, fps=None, width=None, height=None, start_frame=None, end_frame=None, background=True)`
Render the project to a video file. With `background=True` (default) returns a
`job_id` immediately (async); `background=False` blocks and returns the render
result `{path, codec, frames, video_frames, width, height, fps, seconds, bytes}`.
In live mode, background renders run in a short-lived headless worker so the
window stays responsive.

**Codecs:** `list_codecs()` returns `video` (what `IsValidCodec()` accepts) and
`video_encodable` (what can really encode here) — trust `video_encodable`.
On this libopenshot 0.3.2 build `libx264` is accepted but writes a single frame
and then returns `AVERROR_EOF`, leaving an audio-only file; the engine
therefore defaults to `mpeg4`, auto-substitutes a working codec when you ask
for a broken one, and reports the codec it actually used in `codec`.
`render_video()` also counts decoded video frames after writing and raises
instead of returning success if the file has no video. `libx265` also works;
`libvpx`/`prores` fail to write a header/tag into mp4.

### `export_frame(frame, path, width=None, height=None)`
Write one 0-based timeline frame to a PNG/JPG still.

### `preview_frame(frame, path=None)`
Render one 0-based timeline frame to PNG (pass `path` to save it).

Paths in `.osp` files (`@assets/...`, relative paths, or absolute paths) are
resolved against the project file's folder automatically, so previews and
exports work regardless of the process working directory.

### `render_preview(path, duration_seconds=5.0, width=480)`
Quick low-res preview of the first N seconds.

---

## Async jobs

### `openshot.submit_job(action, params)` (RPC method)
Enqueue any action on a worker thread; returns `{job_id, status:"queued"}`.

### `openshot.get_job_status(job_id)`
`{job_id, status, action, result, error, progress}`; status is one of
`queued`, `running`, `completed`, `failed`, `cancelled`.

### `openshot.list_jobs()` / `openshot.cancel_job(job_id)`
List jobs / cancel a queued-or-running job.

When a job completes, SONG receives a WebSocket push:

```
{"method": "openshot.job_completed", "params": {"job_id", "status", "result"}}
```

---

## Mode & window

### `set_mode(mode)`
`"gui"` or `"headless"`. Headless is intended for bulk/batch work; the GUI is
the default so the user can watch.

### `open_editor()` / `close_editor()`
Attach the live OpenShot window / close it.

### `reload_project()`
Ask the live window to re-open the current `.osp`.

### `set_window_geometry(x=None, y=None, width=None, height=None, state="")`
Move/resize the OpenShot window (`normal|maximized|fullscreen|minimized`).

### `list_recent_projects()`
Placeholder for OpenShot's recent projects list.

---

## Concepts

- **Profile** — resolution/fps preset (the `.osp` stores its *description*
  string, e.g. `HD 720p 30 fps`).
- **Layer / track** — numbers `1000000`, `2000000`, … Track 1 is the bottom;
  higher numbers draw over lower ones.
- **Clip JSON** — `openshot.Clip(path).Json()`; the tool builds clips this way
  so the shapes always match libopenshot.
- **Effect JSON** — `openshot.<Effect>().Json()`; keyframed properties are
  `{Points:[{co:{X:frame,Y:value}, handle_left, handle_right, interpolation}]}`.
- **Live vs headless** — the action names are identical in both modes; live
  mode routes writes through OpenShot's `UpdateManager` (`app.updates`) so the
  window and undo/redo stay in sync. Results report `gui_connected`.
