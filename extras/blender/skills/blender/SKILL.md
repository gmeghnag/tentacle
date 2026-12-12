---
name: blender
description: Build 3D models, scenes, animations and renders with Blender (bpy scripts run headless). Use when the user asks for a Blender scene, a 3D render, a bpy script, or a .glb export.
---

# Blender: write a bpy script, render it, look, fix, present

Written for **Blender 5.x**. Blender is the user's own install: never download
or install it.

**Security.** A bpy script is arbitrary Python that runs with the user's full
rights. Never ask the user for an always-allow rule on `blender` (it would
approve every later script unseen). Always write the script with `fs_write`,
so the user can read it in that prompt before it runs.

## 1. Locate

Find the binary once and run `<blender> --version`:

- macOS: `/Applications/Blender.app/Contents/MacOS/Blender` (not on PATH).
- Linux: `blender` on PATH (`command -v blender`).
- Windows: `C:\Program Files\Blender Foundation\Blender <ver>\blender.exe`.

Not found → tell the user in one sentence that Blender must be installed, and
stop. Major version not 5 → say so, continue, and do not trust the 5.x notes.

## 2. Write

Write `render/<name>.py` with `fs_write`. Rules:

- Start from an empty scene: delete all objects, or run with `--factory-startup`.
- Every output path is **relative** and short: `render/<name>.png`. Never type a
  long absolute path (they get mis-copied). In the script use
  `os.path.abspath("render/<name>.png")`: it resolves against the shell's cwd.
- Add a camera aimed at the subject (a `TRACK_TO` constraint on an empty works)
  and at least a key light plus a world/sky colour.
- Defaults: Cycles, 64 samples, denoise on, 1024×768. Device CPU unless the user
  asks for GPU.
- Build big objects from small functions (one per part) and keep the script
  short: a long script is where output gets truncated.

## 3. Run

```
<blender> -b --factory-startup --python-exit-code 1 -P render/<name>.py
```

The shell timeout defaults to 120 s. For animations or heavy scenes pass a
larger `timeout`, or lower samples/resolution first. The bundled `run.py`
(this skill's dir) wraps a script and prints one `OK <png> <w>x<h>` line or the
traceback tail: `<blender> -b --factory-startup -P <skill dir>/run.py -- render/<name>.py render/<name>.png`.

## 4. Look

On success, `fs_read` the PNG, then `image_view` the ref it returns. Judge it
honestly: is the subject in frame, is the camera inside a wall, are parts
floating or intersecting, is it too dark?

## 5. Fix

On a traceback or a bad image, make the **smallest** fix with `fs_edit` — do
not rewrite the whole script. At most 2 fix tries; then report what is wrong.
On an `AttributeError` for a bpy name, read `notes-5x.md` (in this skill's dir)
first: Blender 5 removed APIs that older examples still use.

If the script came back empty or cut off, do not retry the same thing: split
the build into parts (several shorter scripts, or fewer details per part).

## 6. Present

**Always end by calling the `present` tool on the final PNG** — `image_view`
only shows it to YOU, never to the user; without `present` the user (on the
phone, the web or the TUI) sees no image at all. `present` takes any workspace
file (max 20 MiB) and shows it on every client. Then mention the script path so
the user can re-run it.

## 7. Optional: .glb

Only when asked: `bpy.ops.export_scene.gltf(filepath="render/<name>.glb")`,
then `present` it as a file. Say that procedural (Cycles node) materials are
lost in glTF: only PBR basics survive.
