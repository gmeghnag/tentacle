# Blender 5.x API notes

Older examples (2.8–3.x, most of the training data) use names Blender 5
removed. When a bpy name fails, check here first; when it is not here, list
what exists instead of guessing:
`print(sorted(p.identifier for p in thing.bl_rna.properties))`.

## Animation: actions are layered (no `Action.fcurves`)

`action.fcurves` is gone. Keyframing an object still works the old way:

```python
obj.location = (0, 0, 0); obj.keyframe_insert(data_path="location", frame=1)
obj.location = (0, 0, 2); obj.keyframe_insert(data_path="location", frame=48)
```

To reach the F-curves (interpolation, modifiers), go through the slot's
channel bag:

```python
from bpy_extras import anim_utils
ad = obj.animation_data
bag = anim_utils.action_get_channelbag_for_slot(ad.action, ad.action_slot)
for fc in bag.fcurves:
    for kp in fc.keyframe_points:
        kp.interpolation = "LINEAR"
```

Rotation driven per frame is often simpler with a driver or by keyframing
`rotation_euler` at the first and last frame with LINEAR interpolation.

## Render engines

- `scene.render.engine`: `"CYCLES"`, `"BLENDER_EEVEE"`, `"BLENDER_WORKBENCH"`.
  (`"BLENDER_EEVEE_NEXT"` existed only in 4.2–4.x.)
- Cycles denoise: `scene.cycles.use_denoising = True`,
  `scene.cycles.denoiser = "OPENIMAGEDENOISE"`; samples: `scene.cycles.samples`.
- CPU: `scene.cycles.device = "CPU"`.
- Output: `scene.render.filepath = os.path.abspath("render/x.png")`,
  `scene.render.image_settings.file_format = "PNG"`, then
  `bpy.ops.render.render(write_still=True)`.

## Materials: Principled BSDF input names (since 4.0)

| old | now |
|---|---|
| `Specular` | `Specular IOR Level` |
| `Subsurface` | `Subsurface Weight` |
| `Transmission` | `Transmission Weight` |
| `Clearcoat` | `Coat Weight` |
| `Sheen` | `Sheen Weight` |
| `Emission` | `Emission Color` (+ `Emission Strength`) |

`Base Color`, `Metallic`, `Roughness`, `IOR`, `Alpha` are unchanged. Look up an
input by name with `bsdf.inputs.get("…")` and check it is not `None`.

## Meshes and modifiers

- `mesh.use_auto_smooth` and `auto_smooth_angle` are gone (4.1): use
  `obj.data.shade_smooth()` or `bpy.ops.object.shade_smooth_by_angle(angle=…)`
  with the object selected and active.
- Bevel modifier: the clamp flag is `use_clamp_overlap` (no `clamp_overlap`).
- `mathutils.Vector` has no `.name`: keep names on objects, not vectors.

## Compositor

The scene compositor is a node group: `scene.compositing_node_group`
(no `scene.node_tree` / `scene.use_nodes` setup). Avoid the compositor for a
still render: Cycles denoising is enough.

## Export

`bpy.ops.export_scene.gltf(filepath=os.path.abspath("render/x.glb"))` writes a
binary glTF. Only PBR basics survive; procedural node materials are lost.
