"""blender_methods.py — facade over the methods/ package.

All bridge functions live in methods/*.py. This module imports them
and exposes the unified blender.execute dispatcher + method table.
"""

import bpy
import queue
import threading
import uuid

from .methods.core import create, get_object, get_scene, get_scene_graph, delete, set_name, duplicate, get_transform, set_transform, set_visibility, set_parent, set_material, select, edit, keyframe, render, viewport_screenshot, create_mesh
from .methods.render import set_active_camera, set_render_engine, set_render_samples, set_render_output, set_render_resolution, set_render_fps, set_render_transparent, set_motion_blur, get_render_settings, set_shadows, set_ambient_occlusion, set_raytracing, set_eevee_samples, set_render_denoise, aim_camera, render_animation
from .methods.viewport import set_viewport_shading, set_viewport_lighting, set_viewport_shadows, set_proportional_editing, set_snap
from .methods.properties import set_custom_property, get_custom_property, get_custom_properties
from .methods.animation import create_action, assign_action, get_action, push_to_nla, get_nla_tracks, set_nla_strip, calculate_motion_path, clear_motion_path, set_frame, play_animation, stop_animation, get_frame, get_frame_count, set_timeline, set_interpolation, set_fcurve_modifier, keyframe_bone
from .methods.particles import add_particle_system, set_particle_settings, get_particle_systems, remove_particle_system
from .methods.physics import add_cloth, set_cloth_settings, get_cloth_settings, remove_cloth, add_soft_body, set_soft_body_settings, get_soft_body_settings, remove_soft_body, add_fluid_domain, add_fluid_flow, add_fluid_effector, set_fluid_domain_settings, set_fluid_flow_settings, set_fluid_effector_settings, get_fluid_settings, remove_fluid, bake_fluid, rigidbody_world_add, rigidbody_world_remove, rigidbody_add, rigidbody_remove, rigidbody_get, rigidbody_set, rigidbody_bake_to_keyframes, physics_bake, physics_free_bake
from .methods.vertex_color import add_vertex_color, set_vertex_color, get_vertex_color, remove_vertex_color
from .methods.scene import get_objects, get_selected, get_active_object, get_materials, delete_all, delete_objects, new_material, set_material_property, delete_material, new_glass_material, text_set, text_get, set_mode, join_objects, parent_clear, get_vertex_count, get_edge_count, get_face_count, get_vertices, get_edges, get_faces, get_face_normals, get_selection_counts, get_mesh_info, get_bounds
from .methods.sculpt import sculpt_brush_list, sculpt_brush_get, sculpt_brush_set, sculpt_brush_select, sculpt_brush_stroke, sculpt_mode_toggle, sculpt_optimize, sculpt_symmetry_get, sculpt_symmetry_set, sculpt_symmetrize, sculpt_dyntopo_toggle, sculpt_dyntopo_set_detail_size, sculpt_mask_init, sculpt_mask_filter, sculpt_mask_extract, sculpt_face_sets_create, sculpt_face_set_edit, sculpt_face_set_extract, sculpt_mesh_filter, sculpt_color_filter
from .methods.curves import add_bezier_curve, add_bezier_circle, add_nurbs_curve, add_nurbs_circle, add_path, curve_select_all, curve_delete, curve_subdivide, curve_extrude, curve_handle_type_set, curve_spline_type_set, curve_cyclic_toggle, curve_switch_direction, curve_smooth, curve_decimate, curve_separate, curve_hide, curve_reveal
from .methods.modifiers import modifier_add, modifier_remove, modifier_apply, modifier_apply_all, modifier_list, modifier_set, modifier_enable, modifier_move_to_top, modifier_move_to_bottom
from .methods.rigging import add_armature, add_bone, add_constraint, set_constraint_influence, add_driver, bind, bone_parent, set_bone_roll, delete_bone, pose_bone, bone_constraint, get_bones, set_weight, get_vertex_groups, get_weights, add_humanoid_rig, fit_rig_to_mesh, rig_and_bind
from .methods.io import export_scene, import_file, open_file, save_file, inspect_blend, align_armature_to_mesh
from .methods.shape_keys import add_shape_key, set_shape_key_value, keyframe_shape_key, get_shape_keys
from .methods.uv import uv_unwrap
from .methods.world import set_world, set_world_hdri
from .methods.collections import create_collection, add_to_collection, get_collections
from .methods.window import get_window_geometry, get_window_state, toggle_fullscreen, window_set_position, window_set_decorations, window_set_always_on_top, window_embed, window_release
from .methods._common import _safe_wrap, _err, _get_obj, _get_view3d_shading, _get_fluid_mod, _get_mesh_data


# ── async job queue ──────────────────────────────────────────────────────
# Long-running operations (render, render_animation, physics_bake, bake_fluid,
# export_scene) can take minutes. submit_job() enqueues them and returns a
# job_id immediately; a main-thread timer drains the queue one job at a time.
# bpy is main-thread-only, so the worker MUST run on Blender's main thread
# (registered via bpy.app.timers in __init__.py), not a background thread.
# Completion is reported via a callback (wired to the WebSocket server) and
# via get_job_status().

_job_queue = queue.Queue()
_jobs = {}                       # job_id -> {"status", "action", "result"}
_jobs_lock = threading.Lock()
_completion_callbacks = []       # list of callables(job_id, status, result)


def _register_completion_callback(cb):
    """Register a callback invoked on every job completion/failure. Used by the
    WebSocket server to push blender.job_completed events."""
    _completion_callbacks.append(cb)


def _notify_completion(job_id, status, result):
    for cb in list(_completion_callbacks):
        try:
            cb(job_id, status, result)
        except Exception:
            pass


def submit_job(action, params=None):
    """Enqueue an action to run asynchronously and return {job_id, status, position}.

    Use this for long-running operations (render, render_animation,
    physics_bake, bake_fluid, export_scene) so the HTTP request returns
    immediately instead of blocking for minutes. The result is available via
    get_job_status(job_id) or the blender.job_completed push event.
    """
    job_id = str(uuid.uuid4())
    with _jobs_lock:
        position = _job_queue.qsize()
        _jobs[job_id] = {"status": "queued", "action": action, "result": None}
    _job_queue.put((job_id, action, params or {}))
    return {"job_id": job_id, "status": "queued", "position": position}


def get_job_status(job_id):
    """Return the status of an async job: {job_id, status, action, result}.
    status is one of "queued", "running", "completed", "failed", "cancelled"."""
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'. Call list_jobs to see active jobs.")
        return {
            "job_id": job_id,
            "status": job["status"],
            "action": job.get("action"),
            "result": job.get("result"),
        }


def list_jobs():
    """List all async jobs (queued/running/finished) with their status."""
    with _jobs_lock:
        return [
            {"job_id": jid, "status": j["status"], "action": j.get("action")}
            for jid, j in _jobs.items()
        ]


def cancel_job(job_id):
    """Cancel a queued (not yet running) async job."""
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'. Call list_jobs to see active jobs.")
        if job["status"] == "queued":
            job["status"] = "cancelled"
            return {"job_id": job_id, "status": "cancelled"}
        return _err(
            f"Job '{job_id}' is '{job['status']}' and cannot be cancelled.",
        )


def _drain_jobs():
    """Main-thread timer callback: run one queued job, then reschedule.

    Runs on Blender's main thread (registered via bpy.app.timers), so it can
    safely call bpy functions. Returns the interval (seconds) until the next
    invocation.
    """
    try:
        job_id, action, params = _job_queue.get_nowait()
    except queue.Empty:
        return 0.1

    with _jobs_lock:
        if _jobs.get(job_id, {}).get("status") == "cancelled":
            return 0.1
        _jobs[job_id]["status"] = "running"

    result = execute(action, params)
    is_err = isinstance(result, dict) and "error" in result
    status = "failed" if is_err else "completed"
    with _jobs_lock:
        _jobs[job_id]["status"] = status
        _jobs[job_id]["result"] = result
    _notify_completion(job_id, status, result)
    return 0.1


def get_all_methods():
    """Return a dict of {method_name: wrapped_callable} for JSON-RPC registration.

    All method names use the 'blender.' namespace prefix per SONG-RPC-TOOL-GUIDE.md.
    """
    _w = _safe_wrap

    return {
        # ── Core building blocks ──
        "blender.create": _w(create, "blender.create"),
        "blender.create_mesh": _w(create_mesh, "blender.create_mesh"),
        "blender.get_object": _w(get_object, "blender.get_object"),
        "blender.get_scene_graph": _w(get_scene_graph, "blender.get_scene_graph"),
        "blender.delete": _w(delete, "blender.delete"),
        "blender.set_name": _w(set_name, "blender.set_name"),
        "blender.duplicate": _w(duplicate, "blender.duplicate"),
        "blender.get_transform": _w(get_transform, "blender.get_transform"),
        "blender.set_transform": _w(set_transform, "blender.set_transform"),
        "blender.set_visibility": _w(set_visibility, "blender.set_visibility"),
        "blender.set_parent": _w(set_parent, "blender.set_parent"),
        "blender.set_material": _w(set_material, "blender.set_material"),
        "blender.select": _w(select, "blender.select"),
        "blender.edit": _w(edit, "blender.edit"),
        "blender.keyframe": _w(keyframe, "blender.keyframe"),
        "blender.render": _w(render, "blender.render"),
        "blender.render_animation": _w(render_animation, "blender.render_animation"),
        "blender.viewport_screenshot": _w(viewport_screenshot, "blender.viewport_screenshot"),
        "blender.set_active_camera": _w(set_active_camera, "blender.set_active_camera"),
        "blender.aim_camera": _w(aim_camera, "blender.aim_camera"),
        "blender.set_render_engine": _w(set_render_engine, "blender.set_render_engine"),
        "blender.set_render_samples": _w(set_render_samples, "blender.set_render_samples"),
        "blender.set_render_output": _w(set_render_output, "blender.set_render_output"),
        "blender.set_render_resolution": _w(set_render_resolution, "blender.set_render_resolution"),
        "blender.set_render_fps": _w(set_render_fps, "blender.set_render_fps"),
        "blender.set_render_transparent": _w(set_render_transparent, "blender.set_render_transparent"),
        "blender.set_motion_blur": _w(set_motion_blur, "blender.set_motion_blur"),
        "blender.get_render_settings": _w(get_render_settings, "blender.get_render_settings"),
        "blender.set_shadows": _w(set_shadows, "blender.set_shadows"),
        "blender.set_ambient_occlusion": _w(set_ambient_occlusion, "blender.set_ambient_occlusion"),
        "blender.set_raytracing": _w(set_raytracing, "blender.set_raytracing"),
        "blender.set_eevee_samples": _w(set_eevee_samples, "blender.set_eevee_samples"),
        "blender.set_render_denoise": _w(set_render_denoise, "blender.set_render_denoise"),
        "blender.set_viewport_shading": _w(set_viewport_shading, "blender.set_viewport_shading"),
        "blender.set_viewport_lighting": _w(set_viewport_lighting, "blender.set_viewport_lighting"),
        "blender.set_viewport_shadows": _w(set_viewport_shadows, "blender.set_viewport_shadows"),
        "blender.set_proportional_editing": _w(set_proportional_editing, "blender.set_proportional_editing"),
        "blender.set_snap": _w(set_snap, "blender.set_snap"),
        "blender.set_custom_property": _w(set_custom_property, "blender.set_custom_property"),
        "blender.get_custom_property": _w(get_custom_property, "blender.get_custom_property"),
        "blender.get_custom_properties": _w(get_custom_properties, "blender.get_custom_properties"),
        "blender.create_action": _w(create_action, "blender.create_action"),
        "blender.assign_action": _w(assign_action, "blender.assign_action"),
        "blender.get_action": _w(get_action, "blender.get_action"),
        "blender.push_to_nla": _w(push_to_nla, "blender.push_to_nla"),
        "blender.get_nla_tracks": _w(get_nla_tracks, "blender.get_nla_tracks"),
        "blender.set_nla_strip": _w(set_nla_strip, "blender.set_nla_strip"),
        "blender.calculate_motion_path": _w(calculate_motion_path, "blender.calculate_motion_path"),
        "blender.clear_motion_path": _w(clear_motion_path, "blender.clear_motion_path"),
        "blender.add_particle_system": _w(add_particle_system, "blender.add_particle_system"),
        "blender.set_particle_settings": _w(set_particle_settings, "blender.set_particle_settings"),
        "blender.get_particle_systems": _w(get_particle_systems, "blender.get_particle_systems"),
        "blender.remove_particle_system": _w(remove_particle_system, "blender.remove_particle_system"),
        "blender.add_cloth": _w(add_cloth, "blender.add_cloth"),
        "blender.set_cloth_settings": _w(set_cloth_settings, "blender.set_cloth_settings"),
        "blender.get_cloth_settings": _w(get_cloth_settings, "blender.get_cloth_settings"),
        "blender.remove_cloth": _w(remove_cloth, "blender.remove_cloth"),
        "blender.add_soft_body": _w(add_soft_body, "blender.add_soft_body"),
        "blender.set_soft_body_settings": _w(set_soft_body_settings, "blender.set_soft_body_settings"),
        "blender.get_soft_body_settings": _w(get_soft_body_settings, "blender.get_soft_body_settings"),
        "blender.remove_soft_body": _w(remove_soft_body, "blender.remove_soft_body"),
        "blender.add_fluid_domain": _w(add_fluid_domain, "blender.add_fluid_domain"),
        "blender.add_fluid_flow": _w(add_fluid_flow, "blender.add_fluid_flow"),
        "blender.add_fluid_effector": _w(add_fluid_effector, "blender.add_fluid_effector"),
        "blender.set_fluid_domain_settings": _w(set_fluid_domain_settings, "blender.set_fluid_domain_settings"),
        "blender.set_fluid_flow_settings": _w(set_fluid_flow_settings, "blender.set_fluid_flow_settings"),
        "blender.set_fluid_effector_settings": _w(set_fluid_effector_settings, "blender.set_fluid_effector_settings"),
        "blender.get_fluid_settings": _w(get_fluid_settings, "blender.get_fluid_settings"),
        "blender.remove_fluid": _w(remove_fluid, "blender.remove_fluid"),
        "blender.bake_fluid": _w(bake_fluid, "blender.bake_fluid"),
        "blender.add_vertex_color": _w(add_vertex_color, "blender.add_vertex_color"),
        "blender.set_vertex_color": _w(set_vertex_color, "blender.set_vertex_color"),
        "blender.get_vertex_color": _w(get_vertex_color, "blender.get_vertex_color"),
        "blender.remove_vertex_color": _w(remove_vertex_color, "blender.remove_vertex_color"),

        # ── Scene queries ──
        "blender.get_scene": _w(get_scene, "blender.get_scene"),
        "blender.get_objects": _w(get_objects, "blender.get_objects"),
        "blender.get_selected": _w(get_selected, "blender.get_selected"),
        "blender.get_active_object": _w(get_active_object, "blender.get_active_object"),
        "blender.get_materials": _w(get_materials, "blender.get_materials"),
        "blender.delete_all": _w(delete_all, "blender.delete_all"),
        "blender.delete_objects": _w(delete_objects, "blender.delete_objects"),

        # ── Materials ──
        "blender.new_material": _w(new_material, "blender.new_material"),
        "blender.new_glass_material": _w(new_glass_material, "blender.new_glass_material"),
        "blender.set_material_property": _w(set_material_property, "blender.set_material_property"),
        "blender.delete_material": _w(delete_material, "blender.delete_material"),

        # ── Text ──
        "blender.text_set": _w(text_set, "blender.text_set"),
        "blender.text_get": _w(text_get, "blender.text_get"),

        # ── Mode & object management ──
        "blender.set_mode": _w(set_mode, "blender.set_mode"),
        "blender.join_objects": _w(join_objects, "blender.join_objects"),
        "blender.parent_clear": _w(parent_clear, "blender.parent_clear"),

        # ── Mesh data — Read ──
        "blender.get_vertex_count": _w(get_vertex_count, "blender.get_vertex_count"),
        "blender.get_edge_count": _w(get_edge_count, "blender.get_edge_count"),
        "blender.get_face_count": _w(get_face_count, "blender.get_face_count"),
        "blender.get_vertices": _w(get_vertices, "blender.get_vertices"),
        "blender.get_edges": _w(get_edges, "blender.get_edges"),
        "blender.get_faces": _w(get_faces, "blender.get_faces"),
        "blender.get_face_normals": _w(get_face_normals, "blender.get_face_normals"),
        "blender.get_selection_counts": _w(get_selection_counts, "blender.get_selection_counts"),
        "blender.get_mesh_info": _w(get_mesh_info, "blender.get_mesh_info"),
        "blender.get_bounds": _w(get_bounds, "blender.get_bounds"),

        # ── Sculpting — Brush Management ──
        "blender.sculpt_brush_list": _w(sculpt_brush_list, "blender.sculpt_brush_list"),
        "blender.sculpt_brush_get": _w(sculpt_brush_get, "blender.sculpt_brush_get"),
        "blender.sculpt_brush_set": _w(sculpt_brush_set, "blender.sculpt_brush_set"),
        "blender.sculpt_brush_select": _w(sculpt_brush_select, "blender.sculpt_brush_select"),

        # ── Sculpting — Stroke & Mode ──
        "blender.sculpt_brush_stroke": _w(sculpt_brush_stroke, "blender.sculpt_brush_stroke"),
        "blender.sculpt_mode_toggle": _w(sculpt_mode_toggle, "blender.sculpt_mode_toggle"),
        "blender.sculpt_optimize": _w(sculpt_optimize, "blender.sculpt_optimize"),

        # ── Sculpting — Symmetry ──
        "blender.sculpt_symmetry_get": _w(sculpt_symmetry_get, "blender.sculpt_symmetry_get"),
        "blender.sculpt_symmetry_set": _w(sculpt_symmetry_set, "blender.sculpt_symmetry_set"),
        "blender.sculpt_symmetrize": _w(sculpt_symmetrize, "blender.sculpt_symmetrize"),

        # ── Sculpting — Dyntopo ──
        "blender.sculpt_dyntopo_toggle": _w(sculpt_dyntopo_toggle, "blender.sculpt_dyntopo_toggle"),
        "blender.sculpt_dyntopo_set_detail_size": _w(sculpt_dyntopo_set_detail_size, "blender.sculpt_dyntopo_set_detail_size"),

        # ── Sculpting — Mask ──
        "blender.sculpt_mask_init": _w(sculpt_mask_init, "blender.sculpt_mask_init"),
        "blender.sculpt_mask_filter": _w(sculpt_mask_filter, "blender.sculpt_mask_filter"),
        "blender.sculpt_mask_extract": _w(sculpt_mask_extract, "blender.sculpt_mask_extract"),

        # ── Sculpting — Face Sets ──
        "blender.sculpt_face_sets_create": _w(sculpt_face_sets_create, "blender.sculpt_face_sets_create"),
        "blender.sculpt_face_set_edit": _w(sculpt_face_set_edit, "blender.sculpt_face_set_edit"),
        "blender.sculpt_face_set_extract": _w(sculpt_face_set_extract, "blender.sculpt_face_set_extract"),

        # ── Sculpting — Filters ──
        "blender.sculpt_mesh_filter": _w(sculpt_mesh_filter, "blender.sculpt_mesh_filter"),
        "blender.sculpt_color_filter": _w(sculpt_color_filter, "blender.sculpt_color_filter"),

        # ── Physics — Rigid Body ──
        "blender.rigidbody_world_add": _w(rigidbody_world_add, "blender.rigidbody_world_add"),
        "blender.rigidbody_world_remove": _w(rigidbody_world_remove, "blender.rigidbody_world_remove"),
        "blender.rigidbody_add": _w(rigidbody_add, "blender.rigidbody_add"),
        "blender.rigidbody_remove": _w(rigidbody_remove, "blender.rigidbody_remove"),
        "blender.rigidbody_get": _w(rigidbody_get, "blender.rigidbody_get"),
        "blender.rigidbody_set": _w(rigidbody_set, "blender.rigidbody_set"),
        "blender.rigidbody_bake_to_keyframes": _w(rigidbody_bake_to_keyframes, "blender.rigidbody_bake_to_keyframes"),

        # ── Physics — Cache ──
        "blender.physics_bake": _w(physics_bake, "blender.physics_bake"),
        "blender.physics_free_bake": _w(physics_free_bake, "blender.physics_free_bake"),

        # ── Curves — Primitives ──
        "blender.add_bezier_curve": _w(add_bezier_curve, "blender.add_bezier_curve"),
        "blender.add_bezier_circle": _w(add_bezier_circle, "blender.add_bezier_circle"),
        "blender.add_nurbs_curve": _w(add_nurbs_curve, "blender.add_nurbs_curve"),
        "blender.add_nurbs_circle": _w(add_nurbs_circle, "blender.add_nurbs_circle"),
        "blender.add_path": _w(add_path, "blender.add_path"),

        # ── Curves — Edit ──
        "blender.curve_select_all": _w(curve_select_all, "blender.curve_select_all"),
        "blender.curve_delete": _w(curve_delete, "blender.curve_delete"),
        "blender.curve_subdivide": _w(curve_subdivide, "blender.curve_subdivide"),
        "blender.curve_extrude": _w(curve_extrude, "blender.curve_extrude"),
        "blender.curve_handle_type_set": _w(curve_handle_type_set, "blender.curve_handle_type_set"),
        "blender.curve_spline_type_set": _w(curve_spline_type_set, "blender.curve_spline_type_set"),
        "blender.curve_cyclic_toggle": _w(curve_cyclic_toggle, "blender.curve_cyclic_toggle"),
        "blender.curve_switch_direction": _w(curve_switch_direction, "blender.curve_switch_direction"),
        "blender.curve_smooth": _w(curve_smooth, "blender.curve_smooth"),
        "blender.curve_decimate": _w(curve_decimate, "blender.curve_decimate"),
        "blender.curve_separate": _w(curve_separate, "blender.curve_separate"),
        "blender.curve_hide": _w(curve_hide, "blender.curve_hide"),
        "blender.curve_reveal": _w(curve_reveal, "blender.curve_reveal"),

        # ── Modifiers ──
        "blender.modifier_add": _w(modifier_add, "blender.modifier_add"),
        "blender.modifier_remove": _w(modifier_remove, "blender.modifier_remove"),
        "blender.modifier_apply": _w(modifier_apply, "blender.modifier_apply"),
        "blender.modifier_apply_all": _w(modifier_apply_all, "blender.modifier_apply_all"),
        "blender.modifier_list": _w(modifier_list, "blender.modifier_list"),
        "blender.modifier_set": _w(modifier_set, "blender.modifier_set"),
        "blender.modifier_enable": _w(modifier_enable, "blender.modifier_enable"),
        "blender.modifier_move_to_top": _w(modifier_move_to_top, "blender.modifier_move_to_top"),
        "blender.modifier_move_to_bottom": _w(modifier_move_to_bottom, "blender.modifier_move_to_bottom"),

        # ── Animation ──
        "blender.set_frame": _w(set_frame, "blender.set_frame"),
        "blender.play_animation": _w(play_animation, "blender.play_animation"),
        "blender.stop_animation": _w(stop_animation, "blender.stop_animation"),
        "blender.get_frame": _w(get_frame, "blender.get_frame"),
        "blender.get_frame_count": _w(get_frame_count, "blender.get_frame_count"),
        "blender.set_timeline": _w(set_timeline, "blender.set_timeline"),
        "blender.set_interpolation": _w(set_interpolation, "blender.set_interpolation"),
        "blender.set_fcurve_modifier": _w(set_fcurve_modifier, "blender.set_fcurve_modifier"),
        "blender.keyframe_bone": _w(keyframe_bone, "blender.keyframe_bone"),

        # ── Rigging ──
        "blender.add_armature": _w(add_armature, "blender.add_armature"),
        "blender.add_bone": _w(add_bone, "blender.add_bone"),
        "blender.add_constraint": _w(add_constraint, "blender.add_constraint"),
        "blender.set_constraint_influence": _w(set_constraint_influence, "blender.set_constraint_influence"),
        "blender.add_driver": _w(add_driver, "blender.add_driver"),
        "blender.bind": _w(bind, "blender.bind"),
        "blender.bone_parent": _w(bone_parent, "blender.bone_parent"),
        "blender.set_bone_roll": _w(set_bone_roll, "blender.set_bone_roll"),
        "blender.delete_bone": _w(delete_bone, "blender.delete_bone"),
        "blender.pose_bone": _w(pose_bone, "blender.pose_bone"),
        "blender.bone_constraint": _w(bone_constraint, "blender.bone_constraint"),
        "blender.get_bones": _w(get_bones, "blender.get_bones"),
        "blender.set_weight": _w(set_weight, "blender.set_weight"),
        "blender.get_vertex_groups": _w(get_vertex_groups, "blender.get_vertex_groups"),
        "blender.get_weights": _w(get_weights, "blender.get_weights"),
        "blender.add_humanoid_rig": _w(add_humanoid_rig, "blender.add_humanoid_rig"),
        "blender.fit_rig_to_mesh": _w(fit_rig_to_mesh, "blender.fit_rig_to_mesh"),
        "blender.rig_and_bind": _w(rig_and_bind, "blender.rig_and_bind"),

        # ── Import / Export ──
        "blender.export_scene": _w(export_scene, "blender.export_scene"),
        "blender.import_file": _w(import_file, "blender.import_file"),
        "blender.open_file": _w(open_file, "blender.open_file"),
        "blender.save_file": _w(save_file, "blender.save_file"),
        "blender.inspect_blend": _w(inspect_blend, "blender.inspect_blend"),
        "blender.align_armature_to_mesh": _w(align_armature_to_mesh, "blender.align_armature_to_mesh"),

        # ── Shape keys ──
        "blender.add_shape_key": _w(add_shape_key, "blender.add_shape_key"),
        "blender.set_shape_key_value": _w(set_shape_key_value, "blender.set_shape_key_value"),
        "blender.keyframe_shape_key": _w(keyframe_shape_key, "blender.keyframe_shape_key"),
        "blender.get_shape_keys": _w(get_shape_keys, "blender.get_shape_keys"),

        # ── UV mapping ──
        "blender.uv_unwrap": _w(uv_unwrap, "blender.uv_unwrap"),

        # ── World / environment ──
        "blender.set_world": _w(set_world, "blender.set_world"),
        "blender.set_world_hdri": _w(set_world_hdri, "blender.set_world_hdri"),

        # ── Collections ──
        "blender.create_collection": _w(create_collection, "blender.create_collection"),
        "blender.add_to_collection": _w(add_to_collection, "blender.add_to_collection"),
        "blender.get_collections": _w(get_collections, "blender.get_collections"),

        # ── Window control ──
        "blender.window.get_geometry": _w(get_window_geometry, "blender.window.get_geometry"),
        "blender.window.get_state": _w(get_window_state, "blender.window.get_state"),
        "blender.window.toggle_fullscreen": _w(toggle_fullscreen, "blender.window.toggle_fullscreen"),
        "blender.window.set_position": _w(window_set_position, "blender.window.set_position"),
        "blender.window.set_decorations": _w(window_set_decorations, "blender.window.set_decorations"),
        "blender.window.set_always_on_top": _w(window_set_always_on_top, "blender.window.set_always_on_top"),
        "blender.window.embed": _w(window_embed, "blender.window.embed"),
        "blender.window.release": _w(window_release, "blender.window.release"),

        # ── Introspection (anti-guessing) ──
        "blender.list_actions": _w(list_actions, "blender.list_actions"),
        "blender.list_action_signatures": _w(list_action_signatures, "blender.list_action_signatures"),
    }


# ═══════════════════════════════════════════════════════════════════════════
# UNIFIED EXECUTION DISPATCHER
# ═══════════════════════════════════════════════════════════════════════════

# Cache of the full method table so we don't rebuild it on every call.
_ALL_METHODS = None



def _get_all_methods_cached():
    """Return the full method table, building it once and caching."""
    global _ALL_METHODS
    if _ALL_METHODS is None:
        _ALL_METHODS = get_all_methods()
    return _ALL_METHODS



def execute(action, params=None):
    """Unified entry point for all Blender operations.

    This is the single method exposed to SONG. The LLM (or a human) calls it
    with an `action` name and a `params` dict, and it dispatches to the
    correct wrapped bpy function.

    Args:
        action: The operation name, e.g. "create", "set_transform", "get_objects".
                May be given with or without the "blender." prefix.
        params: Optional dict of keyword arguments for the action.

    Returns:
        The result of the action, or a self-contained error dict:
        {"error": "..."} where the message includes recovery info.
    """
    if params is None:
        params = {}

    if not isinstance(action, str) or not action:
        return _err("Invalid action: must be a non-empty string. Call blender.list_actions to see available operations.")

    # Normalise the action name (strip optional "blender." prefix)
    action = action.strip()
    if action.startswith("blender."):
        action = action[len("blender."):]

    methods = _get_all_methods_cached()

    # Try exact match first
    fn = methods.get("blender." + action)
    if fn is None:
        # Try without prefix (in case a bare name was registered)
        fn = methods.get(action)

    if fn is None:
        # Build a helpful "did you mean" suggestion
        suggestions = [m[len("blender."):] for m in methods if m.startswith("blender.")]
        close = [s for s in suggestions if action in s or s in action][:5]
        if close:
            return _err(f"Unknown action '{action}'. Did you mean: {', '.join(close)}?")
        return _err(f"Unknown action '{action}'. Call blender.list_actions to see all available operations.")

    # Dispatch
    try:
        if isinstance(params, dict):
            return fn(**params)
        elif isinstance(params, (list, tuple)):
            return fn(*params)
        else:
            return fn(params)
    except TypeError as e:
        return _err(f"Invalid parameters for '{action}': {e}")
    except Exception as e:
        return _err(f"{type(e).__name__}: {e}")



def list_actions():
    """Return a list of all available action names (without the 'blender.' prefix)."""
    methods = _get_all_methods_cached()
    return sorted(m[len("blender."):] for m in methods if m.startswith("blender."))


def list_action_signatures():
    """Return {action_name: signature_string} for every action.

    This is the anti-guessing tool: the model can look up the EXACT parameter
    names for any action instead of guessing (which produces the wall of
    "unexpected keyword argument" errors). Each value is the Python signature,
    e.g. "add_bone(armature, bone, head=(0, 0, 0), tail=(0, 0, 2), parent=None,
    connected=False)".

    Call this whenever you are unsure of an action's parameter names — it is
    cheap and authoritative.
    """
    import inspect
    methods = _get_all_methods_cached()
    out = {}
    for name, fn in methods.items():
        if not name.startswith("blender."):
            continue
        action = name[len("blender."):]
        try:
            # functools.wraps in _safe_wrap preserves the original signature.
            sig = inspect.signature(fn)
            out[action] = str(sig)
        except (TypeError, ValueError):
            out[action] = "(unknown signature)"
    return out



def get_public_methods():
    """Return the public JSON-RPC method table exposed to SONG.

    This is intentionally a SINGLE method (`blender.execute`) plus a few
    meta/helper methods, so SONG shows ONE tool entry instead of 200+.
    The full operation set remains reachable through `blender.execute`.

    Window-control methods are also exposed (without the "blender." prefix)
    so SONG's native-embedding bridge can dock/undock the Blender window.
    """
    _w = _safe_wrap
    return {
        "blender.execute": _w(execute, "blender.execute"),
        "blender.list_actions": _w(list_actions, "blender.list_actions"),
        "blender.list_action_signatures": _w(list_action_signatures, "blender.list_action_signatures"),
        # Async job management
        "blender.submit_job": _w(submit_job, "blender.submit_job"),
        "blender.get_job_status": _w(get_job_status, "blender.get_job_status"),
        "blender.list_jobs": _w(list_jobs, "blender.list_jobs"),
        "blender.cancel_job": _w(cancel_job, "blender.cancel_job"),
        # Window control (used by SONG's native embedding bridge)
        "window.set_position": _w(window_set_position, "window.set_position"),
        "window.set_decorations": _w(window_set_decorations, "window.set_decorations"),
        "window.set_always_on_top": _w(window_set_always_on_top, "window.set_always_on_top"),
        "window.embed": _w(window_embed, "window.embed"),
        "window.release": _w(window_release, "window.release"),
    }

