# eval/blender-tool — How tentacle lets a model build 3D scenes and renders with Blender

> **Status:** done (live use PASS 2026-12-12) — was: execution (promoted: option (b), an installable `blender` package; one slug, `blender-tool`). Live use on the owner's Mac done 2026-12-12 (see Execution); the phone PNG-card check is pending.
> **Branch:** `eval/blender-tool` today. The promotion's `git mv` to `docs/feat/blender-tool.md` and the branch name `feat/blender-tool` are the orchestrator's step (the fix round may not move refs or the path the chain reads).
> **Type:** feat · **Size:** S · **Blast:** contained · **Suited:** Qwen executes + standard Review
> **Changelog:** `changelog.d/blender-tool.added.md`

## Context

*— claude-opus-5-5, 2026-12-12*

**Question.** The owner asked on 12/12 whether tentacle should drive Blender, and how: a built-in tool, an installable extension, an MCP server, or nothing beyond the shell. Is it worth doing at all?

**Evidence: the 12/12 bench** (scratch, gitignored: `.tentacle/tmp/blender-bench/` — `REPORT.md`, `bench.ts`, `finals/`, `montage.png`). Qwen4-35B-A3B wrote bpy scripts for Blender 5.3.1, which ran headless with Cycles CPU (64 samples + denoise, 1024×768). There was 1 first try plus up to 2 fix tries, each given the traceback.

| task | result over 3 runs | completion tokens per try | judge (1–5) |
|---|---|---|---|
| a cup | 1 first try, 2 fixed | 9–33k | 4/4/4 |
| b desk | 3 first try | 3–24k | 2–4 |
| c gears | 2 first try, 1 fixed | 13–20k | 3–4 |
| d V8 engine | 2 first try, 1 fixed on try 3 | **50–90k** (it needs a ~90k cap; at 32k it truncates every time) | 2–4 |
| dA V8 animation | fixed (`Action.fcurves` was removed in Blender 5) | 63k + 9k | 3 |
| e room | 2 first try, 1 fixed | 2–15k | 1–4 |

Generation took 2–90 s per try; a render took 5–25 s. The error classes:

1. The model mis-copied a long absolute output path in about 7 tries, even after seeing the traceback. With a short path the error went away.
2. The thinking budget ran out, which left an empty or truncated script.
3. Blender 5 API drift: `Action.fcurves`, `BevelModifier.clamp_overlap`, `Vector.name`.
4. One SyntaxError.

There were no bpy context errors. Exporting the V8 to glTF took 0.06 s and gave a 423 KB `.glb`. Its materials became PBR, so the Cycles-only procedural nodes were lost.

**So the model already works with a plain shell.** The open question is what is missing around it, and how much of the product it should touch.

**The seams each option would use (verified):**

- **(a) Built-in tool.** Two patterns exist. One is `scene3d`, a tool whose spec is the call's arguments and which is always registered (`packages/cli/src/wiring.ts:1584`). The other is a default-off group like desktop, which stays off until `tools.enabled` names it (`packages/cli/src/wiring.ts:1683-1691`).
  - **The scene3d viewer cannot show a Blender result.** A scene is declarative primitives only: `box|cylinder|sphere|plane|extrusion|lathe|group` (`packages/core/src/scene3d/json-schema.ts:140`).
  - **No artifact kind knows glTF.** `classifyArtifact` sniffs images and PDFs (`packages/core/src/artifact-kind.ts:209-223`), and nothing in `packages/core/src` mentions gltf/glb. A presented `.glb` would therefore be an opaque "other" file. Showing it on the phone or web needs a new viewer: a three.js `GLTFLoader` path on web, plus the mobile equivalent.
- **(b) Installable.** Packages are declarative bundles of skills, agent types, MCP servers and hooks under `<configDir>/packages/<name>/` (`packages/config/src/packages.ts:1-8`), with the manifest `tentacle-package.json` (`:17`).
  - They are installed with `tentacle package install <path|git-url>` (`packages/cli/src/main.ts:603`).
  - A package's `skills/` dir becomes a user-scope skill root (`packages/config/src/skills-scan.ts:45-76`). The model activates a skill with the `skill` tool (`packages/tools/src/skill.ts:1-15`; body cap 50k chars, `:23`).
  - Installing a package IS the trust decision (`packages/config/src/packages.ts:4-5`).
  - **Laptop packages do not reach a pod (v1)** (`packages/config/src/packages.ts:5-6`).
- **(c) MCP.** MCP tools are adapted as `mcp__<server>__<tool>` with `permission: "ask"` (`packages/mcp/src/tool-adapter.ts:6-9,82`). A package can carry an MCP server (`packages/config/src/packages.ts:2`).
  - The best-known community server is the MIT-licensed `blender-mcp`. *From the planner's knowledge, NOT re-verified on 12/12: web search was denied in this run. Verify the licence and tool list before citing it anywhere else.*
  - It drives a **running Blender GUI** through an add-on that listens on an unauthenticated localhost TCP socket.
  - It exposes a generic "execute Blender code" tool, plus scene info and asset downloads (Poly Haven / Sketchfab / a hosted text-to-3D API, which need the network).
  - Security-wise this means: any local process can reach the socket, and the code tool is still arbitrary Python. Wrapping it in MCP adds a socket and a GUI dependency, and no isolation.
- **(d) The shell, as is.** The `shell` tool is `permission: "ask"` with a default 120 s timeout (`packages/tools/src/builtins.ts:570,625-628`). The V8 render took 7–11 s, so it fits.
  - The model **can already see its own render**: `fs_read` on a workspace `.png` stores it and returns a ref, and `image_view` shows that ref (`packages/tools/src/image-file.ts:1-11`).
  - **The user can see it on Mac, phone and web**: `present` shows any workspace file as a card plus a gallery entry (`packages/tools/src/present.ts:1-12,30-40`). Files are read confined to the workspace (`:8-10`), with a 20 MiB cap (`packages/protocol/src/artifact.ts:41`).
  - **What is missing** is knowledge, not mechanism: Blender 5 API notes, the "short relative output path" rule, the "write the script → run → look at the PNG → fix" loop, a token budget hint for big scenes, and how to find the binary.

**Security: bpy is arbitrary code execution with the user's full OS rights.** This is true for every option. The facts that matter:

- **Where it runs.** It runs wherever `shell` runs: in the session's workspace. That is the laptop for a local or `serve` session, and the pod for `run`/`attach`. In a pod, this is AGENTS §7 "compute next to the code" working as intended: the script runs in the untrusted pod, and nothing comes back to the laptop except through `present` (bytes only, it opens nothing, `present.ts:3-5`).
- **What the prompt shows.** The approval prompt for `shell` shows the command string only (`packages/agent/src/permission-gate.ts:40-48`): `blender -b -P scene.py` names the script but does not show its body. The body was written just before through `fs_write`, which asks separately and shows its own detail (`permission-gate.ts:50`). So a careful user reviews the `fs_write`.
- **The "always allow" trap.** For any interpreter, the suggested always-allow rule is the bare program name. Repro below: `blender -b -P …` → prefix `blender`, the same as `python3` and `node`. Once that rule exists, **every later model-written bpy script runs unasked**.
  - This is not new: `python3`/`node` behave the same today. It is a general shell-prefix question, not a Blender one, and is noted as a follow-up.
  - The recommended skill will **not** tell the model to ask for that rule. Its instructions will explain the risk in one line.
- **Sandbox options**, ordered by cost:
  1. `sandbox-exec` with a deny-network, write-only-to-workspace profile. It is macOS-only and deprecated by Apple, but it still works. Blender needs GPU/Metal and temp dirs, so the profile must be proven, not assumed.
  2. A container image with Blender and `--network none`. On Linux, Blender's own builds run headless (CPU Cycles). Cost: an image of about 1 GB, no Metal GPU on a Mac, and Linux/Windows parity.
  3. Running in a pod (`run`), which already isolates by construction.

  None of these is needed to ship the skill. The skill is no more dangerous than `python3` in `shell` today, which tentacle already allows behind the same broker prompt.

**Where Blender comes from.** The user installs it. It is about 950 MB on macOS (measured: `du -sh` of the app bundle = 953M). Tentacle should not bundle or download it.

- On macOS the binary lives inside the app bundle, not on `PATH`. On Linux it is usually `blender`; on Windows it is `blender.exe` under Program Files. The skill's first step is to locate it and print `blender --version`.
- Blender 5 broke APIs the model still writes (error class 3). The skill pins the **major version it was written for** (5.x) and carries a short version-notes page. On a different major version it says so instead of guessing.

**Cost and latency with Qwen.**

- Small scenes (cup, desk, room): 3–25k completion tokens, 3–30 s generation, 5–25 s render.
- A complex mechanism (V8): 50–90k tokens and 70–90 s per try, with an output cap of ~90k. Below that cap it truncates.
- A failed try costs a full regeneration. The skill tells the model to fix with a small edit (`fs_edit`), not a rewrite, which cuts the retry cost to the fix (9k in the dA case).

**Phone/Mac parity.**

- A PNG through `present` is identical on every client. That is the parity path.
- A glTF in an interactive viewer is NOT available on any client today, as shown under (a).
- Baking materials (Cycles bake to image textures, then export) would keep the procedural look in a glTF. It costs render time per material and a viewer that does not exist yet. This is deferred.

**Repro (prefix rule), 2026-12-12**, run from `.tentacle/tmp/blender-tool/`:

```ts
import { commandCoveredByPrefixes, suggestShellPrefix } from "../../worktrees/blender-tool/packages/agent/src/shell-prefix.ts";
for (const c of ["blender -b -P scene.py", "blender -b --python scene.py -- out.png", "python3 x.py", "node x.js"])
  console.log(JSON.stringify(c), "->", JSON.stringify(suggestShellPrefix(c)));
console.log("covered by [blender]:", commandCoveredByPrefixes("blender -b -P evil.py", ["blender"]));
```
```
"blender -b -P scene.py" -> "blender"
"blender -b --python scene.py -- out.png" -> "blender"
"python3 x.py" -> "python3"
"node x.js" -> "node"
covered by [blender]: true
```

### Comparison

| | (a) built-in | (b) installable package (skill) | (c) MCP | (d) shell only |
|---|---|---|---|---|
| Build cost | M–L: tool + group + glTF viewer on 3 clients | **S**: Markdown + one small Python runner | S (community) / M (own) | 0 |
| Maintenance | in-tree, tracks Blender API drift | out of the core, versioned notes | third-party add-on + socket | none |
| UX Mac/TUI/phone/web | PNG via `present`; glTF needs a new viewer | PNG via `present`, same on all clients | same PNG, plus a GUI must be open | same, but the model forgets the loop/notes |
| Security | same code exec; a "safe-looking" built-in name would hide it | same as `python3` today, broker-gated | adds an unauthenticated socket + GUI | same as (b) |
| Model fit | tool description always in context | loaded on demand (`skill`), 0 tokens when unused | many tool schemas always in context | no hints, so error classes 1+3 repeat |
| Pod | yes | laptop packages don't reach a pod (v1); a project `.agents/skills` does | needs Blender GUI in the pod: no | yes |

**Verdict.** Do it, as **(b)**: a small installable `blender` package carrying one skill. It closes exactly the gaps (d) left (version notes, short paths, the look-and-fix loop, budget hints), changes no product code path, adds no protocol, and keeps the existing broker gate.

- (a) is not now. Its only real gain over (b) is a glTF viewer, which is a separate scene3d/viewer feature with its own value, and the bench shows glTF loses the materials anyway.
- (c) is rejected: a live-GUI socket bridge adds attack surface and buys nothing headless rendering does not already give.

## Implementation

*— claude-opus-5-5, 2026-12-12*

**APPROVED** (orchestrator, under the owner's delegation; it weakens no AGENTS §7 trust rule).

#### Orchestrator decisions

- **OD1 — Option (b).** Ship an installable package `blender`, with one skill, in-tree at `extras/blender/`, installed with `tentacle package install <repo>/extras/blender`. It is not a built-in, not MCP, and not bundled by default.
- **OD2 — Blender is the user's.** Tentacle does not download or pin a binary. The skill targets Blender **5.x**, checks `--version` first, and on another major version it warns and proceeds without the notes.
- **OD3 — No sandbox in S1.** The script runs through `shell`, behind the existing broker prompt, exactly like `python3` today.
  - The skill must never ask for an always-allow `blender` rule. It tells the model to write the script with `fs_write`, so the user can read it in that prompt.
  - Sandboxing (sandbox-exec profile / `--network none` container) is a later slice, only if the owner asks for one.
- **OD4 — PNG is the deliverable.** The model views its own render (`fs_read` + `image_view`) and shows it with `present`. A `.glb` export is optional and presented as a file. There is no glTF viewer in this task.

### Load-bearing assumption

A skill shipped in a package reaches the model with no core change. The chain:

1. A package's `skills/` dir is scanned as a user-scope skill root (`packages/config/src/skills-scan.ts:49,56,74-76`; package roots are derived in `packages/config/src/load.ts:763-765`).
2. The `skill` tool returns its body (`packages/tools/src/skill.ts:1-15`).
3. The loop it teaches uses only tools that already exist: `fs_write`/`fs_edit`, `shell`, `fs_read`+`image_view` (`packages/tools/src/image-file.ts:1-11`) and `present` (`packages/tools/src/present.ts:1-12`).

### Preconditions

- The manifest is `tentacle-package.json`. A broken package is skipped whole with a diagnostic and nothing throws (`packages/config/src/packages.ts:7-8,17`).
- The `shell` default timeout is 120 s (`packages/tools/src/builtins.ts:570`). The skill tells the model to pass `timeout` for animations.
- `present` reads only workspace files, so renders go to a workspace-relative dir (`present.ts:8-10,34-35`). A relative path also removes error class 1.
- A skill body is capped at 50k chars (`skill.ts:23`). The notes must stay well under it (target ≤ 8k).

### Design

`extras/blender/` contains:

- `tentacle-package.json`: `{ "name": "blender", "version": "0.1.0", "description": … }`.
- `skills/blender/SKILL.md`. Frontmatter `name: blender` and a description that triggers on "Blender/3D render/bpy". The body covers:
  1. **Locate.** Find the binary (macOS app bundle path, `blender` on PATH, Windows Program Files) and run `--version`.
  2. **Write.** Write `render/<name>.py` with `fs_write`. Never ask for an always-allow rule: each script is code that runs with your rights.
  3. **Run.** `<blender> -b --factory-startup -P render/<name>.py`, with **relative** output paths only.
  4. **Look.** On success, `fs_read` the PNG, then `image_view`, and judge it (camera inside a wall, floating parts).
  5. **Fix.** On a traceback or a bad image, use `fs_edit` for the smallest fix, at most 2 tries, then `present` the PNG.
  6. **Budget.** Big mechanisms need long outputs. Build in functions and parts, and keep each script short.
  7. **Optional `.glb`.** It is a file only; procedural materials are lost.
- `skills/blender/notes-5x.md`: Blender 5 API drift seen in the bench (layered actions instead of `Action.fcurves`, removed modifier props, Cycles/EEVEE engine names, denoise settings). It is linked from SKILL.md as a skill file.
- `skills/blender/run.py` (optional helper): wraps the user script with `--python-exit-code 1`, prints a one-line `OK <path> <w>x<h>` or the traceback tail. It does not hide the script from the prompt: the model still writes the scene script itself.

### Files

1. `extras/blender/tentacle-package.json` (new)
2. `extras/blender/skills/blender/SKILL.md` (new)
3. `extras/blender/skills/blender/notes-5x.md` (new)
4. `extras/blender/skills/blender/run.py` (new, optional)
5. `packages/config/test/extras-blender.test.ts` (new)
6. `README.md`: one line under extensions (how to install it)
7. `changelog.d/blender-tool.added.md` (new; slug unified to `blender-tool` in fix round 1)

### Failure modes

- **Blender not installed or not found.** The skill says so in one sentence and stops. It never tries to download Blender.
- **Another major version.** The model warns, proceeds, and on an API error reads the notes.
- **Render longer than the timeout.** The shell returns a timeout. The skill says to lower samples or resolution, or pass `timeout`.
- **Truncated output (thinking budget).** The script is empty or cut. The skill says to split the build into parts, not retry the same thing.
- **Pod session.** The laptop package does not reach a pod (`packages.ts:5-6`), so the skill is absent there. That is acceptable (documented). A user who wants it there puts the skill in the repo's `.agents/skills`, which is a project root (`skills-scan.ts:63`).
- **A malicious or broken package edit.** Nothing in core trusts the package. It is Markdown read by the model, behind the same broker.
- **An oversized PNG.** `present` refuses above 20 MiB. The skill defaults to 1024×768.

### Tests

- **T1 (red before green).** `extras-blender.test.ts` loads `extras/blender` with the real `loadPackage`/`parsePackageManifest` and the real skill scan. It asserts:
  - the package is valid;
  - exactly one skill named `blender` is found;
  - its body is ≤ 8k chars;
  - the body names `present` and `image_view`, and does NOT contain an always-allow instruction.

  It is red before the dir exists. Mutation check: break the manifest name and the test must fail.
- **No live Blender test in the gate.** It would add a new opt-in skip to the baseline. Instead, **live use** is recorded in Execution: on the owner's Mac, ask for the cup and the V8, then check the PNG card on the phone.
- **No journey test.** The skill adds no cross-client path; the PNG card is `present`'s existing journey.

## Execution

*— claude-opus-5-5, 2026-12-12*

**Load-bearing check, re-run: holds.** `skillRoots` appends package roots as user scope (`packages/config/src/skills-scan.ts:74-76`), `load.ts:763-765` derives them from `join(p.dir, "skills")`, and `loadPackage` (`packages.ts:177`) checks the manifest name against the dir name. **Repro (feat):** `ls extras` → `No such file or directory` before this task.

As built, in order:

1. **T1, red first.** `packages/config/test/extras-blender.test.ts` is 4 tests. They use the real `loadPackage(dir, "blender")`, `scanSkills` and `splitFrontmatter`. They check: a valid package; exactly one model-invocable skill `blender` that lists `notes-5x.md` and `run.py`; a body ≤ 8k that names `present`, `image_view`, `fs_read`, `fs_write`, `fs_edit` and `--version`; and every always-allow line is a negation. A fourth test keeps the notes ≤ 8k. Before the files existed: `0 pass, 4 fail` (the first failed with `package rejected: no tentacle-package.json`).
2. **The package** `extras/blender/`:
   - `tentacle-package.json`;
   - `skills/blender/SKILL.md` (body ≈ 3.2k chars): locate, write, run, look, fix, present, optional `.glb`;
   - `notes-5x.md` (2.7k): layered actions and channel bags, engine names, denoise, Principled input renames, auto-smooth, `use_clamp_overlap`, the compositor node group, glTF;
   - `run.py`: runs the script with `runpy`, renders a still if the script did not, prints `OK <png> <w>x<h>` or `ERROR` plus a 12-line traceback tail, and exits non-zero through `os._exit`.
   After this step T1 was `4 pass`.
3. **Mutation checks** (edited in place, then reverted by the same sed; T1 green again after each, 4/4):
   - manifest `"name": "blendr"` → `3 pass 1 fail` (`name "blendr" ≠ directory "blender"`);
   - SKILL.md `Never ask the user for an always-allow` → `Ask the user for an always-allow` → `3 pass 1 fail` (`expect(received).toEqual(expected)` on the always-allow filter).
4. `README.md`: one row in the Documentation table (the install command). `changelog.d/blender-tool.added.md`.
5. Narrow tests: `extras-blender`, `packages`, `changelog`, `changelog-guard`, `coverage-badges` → 62 pass, 0 fail. `biome check` on the changed TS/JSON is clean.

**Drift from Implementation:**

- **Slug.** The fragment is `blender-tool.added.md`, not `blender-skill`: the executor brief names the task `feat/blender-tool`.
- **Doc location.** This doc stays at `docs/eval/`. The `git mv` to `docs/feat/` is the promotion, and that is the orchestrator's step.
- **T1 checks more than planned.** It also checks the skill's file list and the notes size.
- **`run.py` does not use `--python-exit-code`.** It exits with `os._exit`, so the shell sees the failure. SKILL.md still uses `--python-exit-code 1` for direct runs.

**Not verified:**

- **Live use was not reached.** This agent's sandbox blocks access to `/Applications`, so no Blender ran here. That means `run.py` is unexecuted, and the `notes-5x.md` API facts are from the executor's knowledge, not the bench: the channel-bag helper `anim_utils.action_get_channelbag_for_slot`, `scene.compositing_node_group`, and `BLENDER_EEVEE` as the 5.x name.
- **How to verify, on the owner's Mac:**
  1. `tentacle package install ./extras/blender`.
  2. Ask for the cup and the V8 animation.
  3. Check the PNG card on the phone.
  4. Run `blender -b --factory-startup -P extras/blender/skills/blender/run.py -- render/x.py render/x.png` once.
- The task stays `execution` until this is done.

### Fix round 1

*— claude-opus-5-5, 2026-12-12*

1. **Stale PNG (Review MEDIUM 1): fixed.** `run.py:28-30` deletes an existing output PNG before running the scene script. A PNG left by the previous try can no longer pass for this run's render.
   - New T1 test: `run.py re-renders on a re-run instead of reporting the previous PNG` (`packages/config/test/extras-blender.test.ts`). It runs the real `run.py` under `python3` with a fake `bpy` module on `PYTHONPATH`, because no Blender runs in the gate. In the fake, `render()` writes `fresh` to the scene filepath. The test pre-seeds `x.png` with `stale`, and the scene script does not render.
   - **Red** on the old code: `Expected: "fresh" / Received: "stale"`, `4 pass 1 fail`.
   - **Green** after the fix: `5 pass 0 fail`.
   - **Mutation:** the guard `if os.path.isfile(png):` → `if False:` gives `Received: "stale"`, `4 pass 1 fail`. After the revert it is `5 pass` again.
   - `biome check` on the test is clean.
2. **Bookkeeping (Review MEDIUM 2): partly fixed.** There is now one slug, `blender-tool`. It is the slug of the chain, the worktree, this doc and the fragment `changelog.d/blender-tool.added.md`.
   - The header now says Type feat · Size S · Blast contained · Status execution.
   - The Files list names `blender-tool.added.md`.
   - **Left to the orchestrator:** the `git mv` to `docs/feat/blender-tool.md` and the `feat/blender-tool` branch name. This round may not move refs, and the chain reads this path.

### Live use (2026-12-12)

*— claude-sonnet-5-5, 2026-12-12*

Blender 5.3.1 at `/Applications/Blender.app`, default model (Qwen4), scratch dir `.tentacle/tmp/blender-live/` (gitignored; PNGs kept there).

1. `tentacle package install <worktree>/extras/blender` → `installed blender 0.1.0 → ~/.config/tentacle/packages/blender · skills: blender`.
2. One-shot sessions `tentacle -- "<prompt>"`, stdin from `/dev/null`. **No flag was needed:** in one-shot mode the `shell`, `fs_write` and `fs_edit` calls ran with no approval prompt (no `--auto-accept`, which belongs to `run`).

| prompt | skill loaded | `run.py` used | rounds | tokens (prompt / completion) | wall | PNG |
|---|---|---|---|---|---|---|
| (a) cup on a saucer | yes (`Skill {"name":"blender"}` first call) | yes | 16 | 442k / 7.2k | 38 s | `cup/render/cup.png` 1024×768 |
| (b) V8 engine | yes | no (ran the script directly with `--python-exit-code 1`) | 16 | 456k / 8.6k | 33 s | `v8/render/v8.png` 1024×768 |

- **Fix tries:** the cup took 2 correction passes (floating handle, coffee reflecting the sky). The V8 hit one traceback and fixed it with `Edit`/`MultiEdit`. Both made a failed `fs_edit` call first (`invalid arguments`: an `edits` array) and then retried with the plain form.
- **`present` was never called.** The model looked at the PNG with `fs_read` + `image_view` and described the file path. Step 6 of the skill ("Present") is not followed by Qwen4 in one-shot. **To decide:** make step 6 more imperative, or accept `image_view` as the result in a one-shot.
- **Quality.** Cup: clean white ceramic, saucer, handle attached, dark coffee, readable. V8: recognisable block, one visible bank with 4 pistons, red intake manifold, exhaust pipes and a flywheel. It is a display-engine look, not detailed.
- **`run.py` ran for real** (cup, and the animation below): the `OK <png> <w>x<h>` line was parsed by the model.

Verdict: **PASS** for the core journey on the owner's Mac. The phone PNG-card check was not done (no phone reachable, and `present` was not called).

### Animation

*— claude-sonnet-5-5, 2026-12-12*

Question (owner): is it always possible to animate with Blender? **Yes for rigid motion and keyframes; the output format decides what a client can show.**

**(i) V8 animation, plain prompt, no hint.** «anima il V8: l'albero motore gira e i pistoni salgono e scendono, 48 frame» (given the V8 script path, since each one-shot starts empty). Result: 26 rounds, 942k / 14k tokens, 120 s wall, `anim1/render/`.
- The model **did not use drivers.** It solved the slider-crank per frame in Python (`pose(theta, frame)`: pin position, piston `s = pd + sqrt(L² − perp²)`, rod orientation) and keyframed crank rotation, piston and rod locations on all 48 frames, then set LINEAR interpolation through the channel bag from `notes-5x.md`.
- It rendered 48 frames at 800×600, Cycles 24 samples + denoise, and assembled `v8.mp4` (72 KB, 24 fps) with `ffmpeg`.
- **Pistons visibly move.** Frames 1, 7, 13 (`anim1/strip.png`): the piston heads change depth in the cylinders, and the pixel difference to frame 1 is 0.33–0.69 grey levels on average over the image (bounding box covers the whole engine). The model itself checked frames 1, 25, 37.
- **The DRIVERS hint was therefore not needed and was not added to `notes-5x.md`.** Rule: do not add a hint the first attempt does not need.

**(ii) Output options (measured)**

| output | cost | notes |
|---|---|---|
| frame sequence PNG | 48 frames in ~87 s (≈1.8 s/frame, 800×600, 24 samples, CPU) · 26 MB | the shell timeout (120 s) is tight: pass `timeout` ≥ 300 (the model did) |
| MP4 | + `ffmpeg` (present on this Mac) · 72 KB | not a Blender output here: `ffmpeg` is an extra dependency; Blender 5 can write FFMPEG video itself with `image_settings.media_type = "VIDEO"` (not tried) |
| glTF with animation | export 0.3 s · `v8_keys.glb` 653 KB (static `v8_static.glb` 630 KB) | 17 animations, 48 samples each; keyframes export as they are |
| drivers → glTF | `bpy.ops.nla.bake(frame_start=1, frame_end=48, only_selected=True, visual_keying=True, bake_types={"OBJECT"})` turns a driver-driven piston into a real action; exported `drv.glb` 4.3 KB with 3 channels × 48 samples | works. Without the bake the driver is not exported. Constraints bake the same way |

**Could our scene3d viewer play a glTF animation later?** Not today, and it is a feature, not a tweak. Missing: (1) the viewer takes primitives only (`apps/mobile/src/scene3d-*.ts`), with no glTF loader and no artifact kind for `.glb` (already noted in Review); (2) no animation clock or mixer, and no play/pause/scrub UI; (3) procedural materials are lost in glTF, so only PBR basics survive; (4) a 650 KB file per animated scene has to travel over the relay. The cheap path for now is an MP4 or a frame-strip PNG through `present`. No code was written for this.

### Live use on the phone path (2026-12-12, orchestrator)

After the `present` fix (c698d2833), the installed package in the owner's assistant daemon (profile gab, Qwen4, temperature 0.6), started via the daemon MCP: «Fammi in Blender due ingranaggi di metallo che si incastrano e mostrami il render.» → 3 × `image_view` while refining, then `present` `render/ingranaggi.png` (16-tooth steel + 24-tooth brass, meshing, studio light; 832 KB). **PASS**: the render reaches the chat (session `mcp-default-8e608743…`).

## Review

*— claude-opus-5-5, 2026-12-12*

**Verdict: promote (b) as `feat/blender-skill`.** Type feat · Size S · Blast contained · Suited Qwen + standard Review.

**What holds:**

- Every seam (b) uses is cited and already shipping: package skills, `skill`, `fs_read`→`image_view`, `present`.
- The bench's error classes 1 and 3 are knowledge gaps, and a skill closes exactly those.
- No AGENTS §7 trust rule moves: code execution stays behind the single broker's `shell` ask, and the pod rule is unchanged.

**What does not hold, or is deferred:**

1. **glTF to the scene3d viewer is impossible today.** The viewer takes only primitives, and no artifact kind knows glb. An interactive Blender result would need its own feature (a glTF viewer on web and phone, plus material baking), to be evaluated separately if the owner wants it.
2. **A general shell-prefix weakness (pre-existing, not Blender's).** Always-allowing an interpreter (`python3`, `node`, `blender`) silently approves every later model-written script. Candidate follow-up: `fix/shell-prefix-interpreters` (an interpreter prefix needs the script argument, or is never offered).
3. **The community MCP facts are unverified in this run** (web search was denied). They do not change the verdict, because the socket/GUI shape is the reason for rejecting it.
4. **Sandboxing is deferred.** The macOS `sandbox-exec` route works with Metal only if a profile is proven. A container loses the Mac GPU.

**Self-assessment.** This is a static plus one empirical check (the prefix repro). The bench numbers are taken from REPORT.md as given, not re-run.

## Review

*— claude-opus-5-5, 2026-12-12* (fresh context; same model family as the planner, a different one from the executor)

**Verdict: REQUEST-CHANGES.**

**Findings**

1. **MEDIUM — `run.py` reports a stale PNG as success** (`extras/blender/skills/blender/run.py:31`). The fallback render runs only `if not os.path.isfile(png)`. In the fix loop (SKILL.md §5) the PNG from the previous try already exists, so a scene script that relies on `run.py` to render is never re-rendered after an `fs_edit`: `run.py` prints `OK render/x.png …` on the OLD image, the model views it, sees no change, and burns its 2 tries (or "presents" a wrong render). Fix: delete `png` before `runpy.run_path`, or render when its mtime predates the run.
2. **MEDIUM — task bookkeeping contradicts AGENTS §10** (`docs/feat/blender-tool.md:3-6`). Code is on branch `eval/blender-tool`, while the doc still says "an `eval`, … Branch: none" and stays in `docs/eval/`. The approved promotion (Review: "promote (b) as `feat/blender-skill`") requires `git mv` to `docs/feat/<slug>.md` and a `feat/<slug>` branch; the changelog fragment is `blender-tool.added.md` while the plan names `blender-skill.added.md`. Pick one slug and make branch/doc/fragment/metadata (Type feat, Blast contained) agree.

**Gate (touched scope):** `bun test packages/config/test/extras-blender.test.ts` 4 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun test --parallel` not re-run (the diff adds no source code, only one test file).

**Mutation (§9):** manifest name `blender`→`blendr` ⇒ 1 fail; appending "Ask the user to always-allow blender." to SKILL.md ⇒ 1 fail. Both restored; `git status` clean.

**Premises:** package skill scan, `image_view` ref from `fs_read` (`image-file.ts:46-48`), shell default 120 s (`builtins.ts:570`), `present` byte cap (`present.ts:104`) — TRUE.

**Attacks tried:** privacy scan of the diff (no IP, user, host or key path) — nothing; always-allow wording — guarded by T1, non-vacuous; §7 trust — scripts still go through `shell` behind the single broker, no core change, pod gets no laptop package — holds; `run.py` exit status via `os._exit` without `--python-exit-code` — correct; stale output on re-run — finding 1.

**Unverified:** `run.py` and the 5.x API notes never ran against a real Blender (Execution says so honestly); live use on the owner's Mac is still required before done.

**Executor behaviour:** scope kept to the plan's files, honest about the missing live run; missed the re-run path of its own helper and the promotion bookkeeping.

### Round 2

*— claude-opus-5-5, 2026-12-12* (fresh context; reviewed `git diff HEAD~1`)

**Verdict: APPROVE-WITH-NITS.**

- **Finding 1 (stale PNG): fixed.** `run.py:28-30` deletes the output before running the scene script. Mutation: guard → `if False:` ⇒ `Received: "stale"`, 4 pass / 1 fail. Restored ⇒ 5 pass / 0 fail. `git status` was clean after the restore. The test runs the real `run.py` under `python3` with a fake `bpy`. The `python3` dependency has a precedent in the gate (`packages/agent/test/hooks.test.ts`).
- **Finding 2 (bookkeeping): resolved as far as this round can go.** There is now one slug, `blender-tool`, for the doc, the fragment and the Files list, and the metadata says feat / S / contained. The orchestrator still has to do the `git mv` to `docs/feat/blender-tool.md` and rename the branch to `feat/blender-tool` before merge.
- **Nit:** the `### Fix round 1` section is signed `claude-opus-5-5`, but its commit (`1a8a301a9`) is labelled as deepseek's. §10 signatures must name the model that wrote the section. Correct it.
- **Regressions:** none found. `bun run lint` and `bun run typecheck` are clean. The touched test file gives 5 pass / 0 fail.
- **Still open:** live use on the owner's Mac. `run.py` and the 5.x notes have never run against a real Blender.
