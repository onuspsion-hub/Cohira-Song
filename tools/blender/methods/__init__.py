"""Blender bridge methods package."""

from .core import create, get_object, get_scene, get_scene_graph, delete, set_name, duplicate, get_transform, set_transform, set_visibility, set_parent, set_material, select, edit, keyframe, render, viewport_screenshot
from .render import set_active_camera, set_render_engine, set_render_samples, set_render_output, set_render_resolution, set_render_fps, set_render_transparent, set_motion_blur, get_render_settings, set_shadows, set_ambient_occlusion, set_raytracing, set_eevee_samples
from .viewport import set_viewport_shading, set_viewport_lighting, set_viewport_shadows, set_proportional_editing, set_snap
from .properties import set_custom_property, get_custom_property, get_custom_properties
from .animation import create_action, assign_action, get_action, push_to_nla, get_nla_tracks, set_nla_strip, calculate_motion_path, clear_motion_path, set_frame, play_animation, stop_animation, get_frame, get_frame_count, set_timeline, set_interpolation, set_fcurve_modifier, keyframe_bone
from .particles import add_particle_system, set_particle_settings, get_particle_systems, remove_particle_system
from .physics import add_cloth, set_cloth_settings, get_cloth_settings, remove_cloth, add_soft_body, set_soft_body_settings, get_soft_body_settings, remove_soft_body, add_fluid_domain, add_fluid_flow, add_fluid_effector, set_fluid_domain_settings, set_fluid_flow_settings, set_fluid_effector_settings, get_fluid_settings, remove_fluid, bake_fluid, rigidbody_world_add, rigidbody_world_remove, rigidbody_add, rigidbody_remove, rigidbody_get, rigidbody_set, rigidbody_bake_to_keyframes, physics_bake, physics_free_bake
from .vertex_color import add_vertex_color, set_vertex_color, get_vertex_color, remove_vertex_color
from .scene import get_objects, get_selected, get_active_object, get_materials, delete_all, delete_objects, new_material, set_material_property, delete_material, text_set, text_get, set_mode, join_objects, parent_clear, get_vertex_count, get_edge_count, get_face_count, get_vertices, get_edges, get_faces, get_face_normals, get_selection_counts, get_mesh_info, get_bounds
from .sculpt import sculpt_brush_list, sculpt_brush_get, sculpt_brush_set, sculpt_brush_select, sculpt_brush_stroke, sculpt_mode_toggle, sculpt_optimize, sculpt_symmetry_get, sculpt_symmetry_set, sculpt_symmetrize, sculpt_dyntopo_toggle, sculpt_dyntopo_set_detail_size, sculpt_mask_init, sculpt_mask_filter, sculpt_mask_extract, sculpt_face_sets_create, sculpt_face_set_edit, sculpt_face_set_extract, sculpt_mesh_filter, sculpt_color_filter
from .curves import add_bezier_curve, add_bezier_circle, add_nurbs_curve, add_nurbs_circle, add_path, curve_select_all, curve_delete, curve_subdivide, curve_extrude, curve_handle_type_set, curve_spline_type_set, curve_cyclic_toggle, curve_switch_direction, curve_smooth, curve_decimate, curve_separate, curve_hide, curve_reveal
from .modifiers import modifier_add, modifier_remove, modifier_apply, modifier_apply_all, modifier_list, modifier_set, modifier_enable, modifier_move_to_top, modifier_move_to_bottom
from .rigging import add_armature, add_bone, add_constraint, set_constraint_influence, add_driver, bind, bone_parent, set_bone_roll, delete_bone, pose_bone, bone_constraint, get_bones, set_weight, get_vertex_groups
from .io import export_scene, import_file, inspect_blend, align_armature_to_mesh
from .shape_keys import add_shape_key, set_shape_key_value, keyframe_shape_key, get_shape_keys
from .uv import uv_unwrap
from .world import set_world
from .collections import create_collection, add_to_collection, get_collections
from .window import get_window_geometry, get_window_state, toggle_fullscreen, window_set_position, window_set_decorations, window_set_always_on_top, window_embed, window_release
from ._common import _safe_wrap, _err, _get_obj, _get_view3d_shading, _get_fluid_mod, _get_mesh_data
