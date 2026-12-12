"""Run a bpy scene script inside Blender and print one short result line.

Usage (paths relative to the shell's cwd):
  <blender> -b --factory-startup -P <skill dir>/run.py -- render/x.py render/x.png

The scene script is the model's own file (written with fs_write, so the user
saw it). It should set up the scene; if it does not render, this renders a
still to the given PNG. Prints `OK <png> <w>x<h>` or `ERROR <type>: <msg>`
plus the last traceback lines, and exits non-zero on failure.
"""

import os
import runpy
import sys
import traceback

import bpy

TAIL_LINES = 12


def main() -> int:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if len(argv) != 2:
        print("ERROR usage: run.py -- <script.py> <out.png>")
        return 2
    script, png = (os.path.abspath(p) for p in argv)
    # A PNG left by a previous try must not pass for this run's render.
    if os.path.isfile(png):
        os.remove(png)
    try:
        runpy.run_path(script, run_name="__main__")
        if not os.path.isfile(png):
            scene = bpy.context.scene
            scene.render.filepath = png
            scene.render.image_settings.file_format = "PNG"
            bpy.ops.render.render(write_still=True)
    except BaseException as error:  # noqa: BLE001 - report everything, incl. SystemExit
        if isinstance(error, SystemExit) and not error.code:
            pass
        else:
            tail = traceback.format_exc().strip().splitlines()[-TAIL_LINES:]
            print(f"ERROR {type(error).__name__}: {error}")
            print("\n".join(tail))
            return 1
    if not os.path.isfile(png):
        print(f"ERROR no image written at {argv[1]}")
        return 1
    image = bpy.data.images.load(png, check_existing=False)
    width, height = image.size
    bpy.data.images.remove(image)
    print(f"OK {argv[1]} {width}x{height}")
    return 0


code = main()
sys.stdout.flush()
# Blender ignores a script's exit status in background mode; os._exit makes
# the shell see the failure without needing --python-exit-code.
os._exit(code)
