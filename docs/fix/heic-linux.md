# fix/heic-linux — HEIC → JPEG on a Linux host, with a decoder the user installed

> **Status:** implementation (APPROVED — orchestrator decisions under owner delegation, 2026-12-15)
> **Branch:** `fix/heic-linux`
> Type: fix · **Size:** M · **Blast:** cross-module (image tools, subprocess) · **Suited:** DeepSeek executes + Sonnet standard review
> **Changelog:** `changelog.d/heic-linux.fixed.md` — `- **HEIC/HEIF pictures now work on Linux too.** \`fs_read\` of an iPhone \`.heic\` (and a HEIC attached in a Linux terminal) is converted to JPEG with the decoder you installed — libheif's \`heif-dec\` (or \`heif-convert\`) or \`ffmpeg\` — in a child process bounded in time and memory, inside \`bwrap\` when it is available. With neither installed, the refusal says what to install.`

## Context

*— claude-opus-5-5, 2026-12-15*

HEIC → JPEG works only on a macOS host. `createSipsHeicConverter` returns `undefined` unless `platform === "darwin"` and `/usr/bin/sips` + `/usr/bin/sandbox-exec` exist (`packages/tools/src/heic-convert.ts:234-239`); that was decision H3/H5 of `docs/feat/image-heic.md` (`:231`, `:236`), with a Linux decoder left as a follow-up (`:340`). The owner asked «aggiungi supporto HEIC subito» and approved this fix on 2026-12-15 («ok procedi», unowned-decisions audit #12).

Owner constraints (binding):
- Use a decoder ALREADY on the host, never one shipped by tentacle. Preference: libheif `heif-dec` (older name `heif-convert`), then `ffmpeg`. Look on `PATH` plus the usual system dirs.
- Same bounds as macOS: the decoder sees only our temp copy, never the user's path; 20 s timeout (`HEIC_CONVERT_TIMEOUT_MS`, `packages/core/src/heic.ts:30`); at most 2 at once (`MAX_CONVERSIONS`, `heic-convert.ts:35`); a memory cap on the child without root; no network; the output read under the `MAX_IMAGE_BYTES` stat bound (`heic-convert.ts:177-205`); the same edge rules.
- Use `bwrap` when it is present and works unprivileged; never require it.
- No decoder → a refusal that names what to install.
- macOS path unchanged. Windows: report today's behaviour, do not change it.

**What happens today, where** (verified):

| Where | Today | Why |
|---|---|---|
| Linux `serve`, Linux worker `fs_read` | refused: `<name>: HEIC/HEIF pictures are converted by macOS's own decoder, and this host (linux) has none — convert it to JPEG first` | `wiring.ts:1629` passes `defaultHeicConverter()` = `undefined` off macOS → `image-file.ts:156-159` |
| Linux TUI attach | refused: `… converted by macOS's own decoder, and this computer has none — export it as JPEG first` | `attach-files.ts:505` → `:220-223` |
| Windows (`win32`) | the same two sentences with `(win32)` | the same `platform !== "darwin"` gate (`heic-convert.ts:237`). **Unchanged by this task.** |
| Sub-agent | NOT the platform gate. A child gets the parent's `fs_read` instance (`agent/src/subagent.ts:513-515`, filtered by name `:579`), so the same converter; but the child `Agent` (`subagent.ts:617`) is built without `toolImages` (no match for `toolImages` in `subagent.ts`), so `ctx.images` is absent (`agent/src/agent.ts:1974`) and `readImageFile` returns `undefined` at `image-file.ts:84` → today's text path for every image, not only HEIC. | Out of scope (not this gate). Follow-up if the owner wants pictures in sub-agents. |
| Pod (`run`/`attach`) | NOT the platform gate either. With `--model-proxy` the pod's image policy is `client` (`cli/src/image-policy.ts:39-41`), so the pod's agent gets no store (`daemon/src/session-host.ts:2266-2268`) and `fs_read` never reaches the image branch (`image-file.ts:84`). | When a pod ever gets a store, `defaultHeicConverter()` already runs where the tool runs (the pod process, `wiring.ts:1629`), so the Linux rule below applies there with no extra code. Giving a pod a store means pod-made image bytes reach the laptop's model: an AGENTS §7 «pod is not trusted» question, out of this fix (Notes). |

**Repro** (2026-12-15, this branch = `main` fa57ca70c): the existing test that pins the gate passes, i.e. Linux has no converter:

```
$ bun test packages/tools/test/heic-convert.test.ts -t "where there is a decoder"
 2 pass   13 filtered out   0 fail
# heic-convert.test.ts:101-103:
#   test("not macOS: none", () => {
#     expect(createSipsHeicConverter({ platform: "linux", exists: () => true })).toBeUndefined();
```

The executor's red test is the new one in Tests (T1): `createHeicConverter({ platform: "linux", … heif-dec present })` must return a converter that converts; on `main` that symbol does not exist / returns `undefined` — the red must fail on the assertion, so first add the export as `() => undefined`, see red, then implement.

Not reproduced live: no Linux host or container was reachable from the planner (container engine and web access needed an approval this run did not have). Step 0 below is therefore load-bearing.

## Implementation

*— claude-opus-5-5, 2026-12-15*

### Load-bearing assumption

**A decoder installed on a stock Linux host turns our temp copy of an iPhone HEIC (a tiled grid image) into one whole JPEG of the planned size, from a fixed argv with no user path, under a memory cap.** If a decoder emits a single tile, a depth map, or ignores the requested size, `checkHeicOutput` refuses it (`core/src/heic.ts:102-113`: JPEG, strict header, longest side == planned edge) — so the failure is a refusal, never a wrong picture — but the feature would not work.

What is verified from source on this machine:
- **ffmpeg 8.0.1 man pages** (Homebrew, `share/man/man1/`): `-y` «Overwrite output files without asking» (`ffmpeg.1:1441-1443`); `-frames[:stream_specifier] framecount` «Stop writing to the stream after framecount frames» (`ffmpeg.1:2067-2069`); `-q`/`-qscale` «fixed quality scale (VBR). The meaning of q/qscale is codec-dependent» (`ffmpeg.1:2070-2077`); `-vf filtergraph` (`ffmpeg.1:2340-2343`); `-nostdin` (`ffmpeg.1:2167-2172`); `-hide_banner` (`ffmpeg.1:1241`); `-loglevel`/`-v` (`ffmpeg.1:1121`); scale's `force_original_aspect_ratio` «Enable decreasing or increasing output video width or height if necessary to keep the original aspect ratio» (`ffmpeg-filters.1:22345-22349`).
- **NOT verified** (no Linux, no web this run): `heif-dec`/`heif-convert`/`heif-info` options (quality flag, any resize option, auxiliary-image files), whether ffmpeg's CLI composes a HEIF tile grid by itself and from which version, `-protocol_whitelist` on the input, `bwrap` flag spellings, `ulimit -v` in `/bin/sh` (dash). Step 0 pins every one of them.

**Step 0 (executor, before any code; STOP and fix this plan if anything contradicts it).** In a Debian stable and an Ubuntu LTS container (`apt-get install -y libheif-examples ffmpeg bubblewrap`), run and paste into Execution, verbatim:
1. `heif-dec --help` (and `heif-convert --help` where present), `heif-info --help`, `ffmpeg -hide_banner -version | head -1`, `ffmpeg -hide_banner -h full | grep -E -- '-protocol_whitelist|-nostdin'`, `bwrap --help`, `sh -c 'ulimit -v 1000000 && echo ok'`, `prlimit --help | grep -- --as`.
2. A real conversion of `packages/core/test/fixtures/heic/small-orient-1.heic` and `small-orient-6.heic` (64×48, grid-free, `README.md` there) and of ONE tiled HEIC of 12 MP class (make it on the second Mac: `sips -s format heic <a 4032×3024 JPEG> --out t.heic`; a picture with no personal content), with the exact argv of Design D2, each under the D3 confinement + cap: exit code, output size, `file out.jpg`.
3. Pin in this doc: the heif-dec quality flag and whether it has a resize option; whether it writes extra files; whether Debian's/Ubuntu's ffmpeg decodes the tiled sample to the full size; the output orientation of `small-orient-6.heic` vs the macOS path (`heic-convert.live.test.ts` is the reference).
Decision rules: if `heif-dec` has a resize option, D2's heif-dec row uses it and the in-process downscale (D2b) is dropped. If a distro's ffmpeg does NOT compose the tiled sample, add a version floor (the first version that does) to the ffmpeg lookup and name it in the refusal. If `bwrap` cannot start unprivileged in the container (user namespaces off), confirm D3's probe falls back, and record it.

### Preconditions

- **One converter type, one truth for the branching.** `HeicConverter` (`core/src/heic.ts:47-50`) never throws; `convertHeicWith(limits, ops)` (`heic.ts:116-155`) owns the size → target → decode → strict check → ×0.75 steps logic over two injected effects `HeicOps.size()` / `toJpeg(edge)` (`heic.ts:65-70`). A Linux converter only supplies new `HeicOps`.
- **`toJpeg(undefined)` means «do not resize»**; `edge` is passed only to shrink (`heic.ts:75-94`, `:132`).
- **The output is believed only after `checkHeicOutput`** (`heic.ts:102-113`); a lying size or a single tile fails the longest-side check.
- **Shared bounds already exist and are reusable**: the per-child timeout with SIGKILL and pipe cancel (`heic-convert.ts:135-171`), `drain` with `PIPE_BYTES` (`:89-103`), `readOutput` with `O_NOFOLLOW`, regular-file and `MAX_IMAGE_BYTES` checks (`:177-205`), `errorLine` (`:125-128`), the FIFO gate of 2 (`:207-228`). The gate is module state: Linux must use THE SAME `gated` so the process-wide limit stays 2.
- **Entry points do not change**: `fs_read` gets `defaultHeicConverter()` (`cli/src/wiring.ts:1629`), the TUI attach too (`tui/src/attach-files.ts:505`). Both render a converter refusal as `<name>: <refused>` (`image-file.ts:176-178`) / `cannot attach <path>: <why>` (`attach-files.ts:224-226`).
- **In-process JPEG downscale already exists** (used by `image_view` on untrusted workspace JPEGs): `readJpegHeader` (`core/src/jpeg-decode.ts:292`), `decodeJpeg` bounded by `MAX_JPEG_DECODE_BYTES` (`jpeg-decode.ts:390-400`), `renderRegionWith` (`core/src/image-region.ts:252-274`), `createJpegEncoder` (`tools/src/image-codecs.ts:71-87`, `Bun.Image`, falls back to PNG), composed in `makeFromJpeg` (`tools/src/image-view.ts:461-500`).
- **AGENTS §7 «never write raw to the terminal»**: the child's stdio is piped/ignored, never inherited (`HeicSpawnOptions`, `heic-convert.ts:37-44`).
- No §7 trust rule is touched: nothing crosses pod ↔ laptop; no protocol, persistence or broker change.

### Design

**D1 — Dispatch.** New `createHeicConverter(deps)` in `heic-convert.ts`: `darwin` → `createSipsHeicConverter(deps)` (unchanged, byte for byte); `linux` → `createLinuxHeicConverter(deps)` (new, always a converter); anything else → `undefined` (Windows unchanged). `defaultHeicConverter()` (`heic-convert.ts:292-295`) memoizes `createHeicConverter()` instead of `createSipsHeicConverter()`. Export both new factories from `packages/tools/src/index.ts`.

**D1b — Lookup at each conversion, not at start-up.** The Linux converter resolves its decoder on each call (a few `exists` checks), so a user who installs `heif-dec` into a running `serve` gets it on the next read with no restart. Search dirs: the ABSOLUTE entries of `process.env.PATH` (an empty or relative entry is skipped: a workspace file named `heif-dec` must never run), then `/usr/local/bin`, `/usr/bin`, `/bin`, `/home/linuxbrew/.linuxbrew/bin`, `/snap/bin`, de-duplicated, in that order. Names, in preference order: `heif-dec`, `heif-convert`, `ffmpeg`. The first name found in any dir wins (name order outranks dir order). The resolved path is absolute and goes into the argv as is.

**D2 — The argv (no user path ever; `in.heic` / `out-<k>.jpg` are inside our fresh temp dir; the child's cwd is that dir).**

| Decoder | `toJpeg(undefined)` | `toJpeg(edge)` |
|---|---|---|
| `heif-dec` / `heif-convert` | `<abs> <quality flag pinned at Step 0> 80 in.heic out-k.jpg` | as left, then **D2b** (unless Step 0 finds a resize option) |
| `ffmpeg` | `<abs> -nostdin -hide_banner -loglevel error -i in.heic -frames:v 1 -q:v 3 -y out-k.jpg` | the same plus `-vf scale=<edge>:<edge>:force_original_aspect_ratio=decrease` before `-q:v` |

`80` is `HEIC_JPEG_QUALITY` (`heic.ts:24`). ffmpeg's mjpeg `-q:v` is a codec scale, not 0–100 (`ffmpeg.1:2076-2077`); `3` is chosen as «high», and the byte cap is still governed by `convertHeicWith`'s ×0.75 steps. Add `-protocol_whitelist file` before `-i` only if Step 0 shows the option. A box of `edge×edge` with `decrease` makes the longest side exactly `edge` (checked anyway by `checkHeicOutput`).

**D2b — heif-dec has no resize (expected; Step 0 decides): downscale in-process with image_view's existing pieces.** Decode once at full size with heif-dec, then `readJpegHeader` → `decodeJpeg` (its `MAX_JPEG_DECODE_BYTES` budget refuses an oversize decode with its own sentence) → apply the header's orientation like `image-view.ts` `jpegPart` (`:443-457`) → `renderRegionWith` over the whole picture at `maxEdge: edge`, `maxBytes: MAX_IMAGE_BYTES` (so `convertHeicWith` keeps owning the byte steps) → `createJpegEncoder`. A PNG fallback (`image-codecs.ts:84-85`) is refused (`the HEIC could not be converted (no JPEG encoder)`). Factor the shared decode-orient-render steps of `makeFromJpeg` into one exported helper in `image-view.ts` (e.g. `downscaleJpeg(bytes, edge)`) rather than copying them. This decodes a decoder's output in our process: the same class of input `image_view` already decodes from any workspace JPEG, behind the same budget — no new trust class.

**D2c — Size without a decoder dialect: a pure `readHeifSize(bytes)` in `core/src/heic.ts`.** It walks the ISO-BMFF boxes `meta` → `pitm` (the primary item id) → `iprp`/`ipco` (properties) + `ipma` (associations) and returns the `ispe` width/height associated with the primary item (for a grid, the grid item's own `ispe` is the full picture). Bounded: box sizes checked against the buffer, at most N boxes / associations, 64-bit sizes and size-0 handled, anything unexpected → `undefined` (which `heicTarget` turns into «corrupt (no readable size)», `heic.ts:83-84`). The Linux `HeicOps.size()` is `readHeifSize(bytes)` — no child for the size, no `heif-info`/`ffprobe` output to parse. A lying `ispe` is caught by `checkHeicOutput`. Rotation (`irot`) does not change the longest side or the pixel count, which is all `heicTarget` uses (`heic.ts:86-93`).

**D3 — Confinement and caps of each child.**
- `env: {}`, `stdin: "ignore"`, `stdout`/`stderr: "pipe"`, `cwd` = the fresh `mkdtemp(join(realpath(os.tmpdir()), "tentacle-heic-"))` dir (Linux has no `DARWIN_USER_TEMP_DIR`; `tmpRoot` stays injectable); the bytes are written there as `in.heic` (`heic-convert.ts:247-251` pattern); removed in `finally` (`:281-284`).
- **Memory cap (no root):** the decoder runs as `/bin/sh -c 'ulimit -v <KiB> && exec "$0" "$@"' <decoder argv…>`. The decoder argv are positional parameters, never interpolated into the script. `<KiB>` = new `HEIC_DECODER_MEMORY_BYTES / 1024`, `HEIC_DECODER_MEMORY_BYTES = 2 GiB` of address space (a 64 MP RGBA frame is ~256 MB; ffmpeg's thread arenas need headroom — Step 0's 12 MP tiled sample must convert under it, else raise it and record why). If `ulimit -v` fails, `&&` stops the run: fail closed on the cap, the refusal quotes the shell's line. (`prlimit --as=` is NOT used: util-linux is not on every minimal image, `sh` is.)
- **bwrap when present and working:** found by the same D1b lookup (`bwrap`). Its usability is probed once per process (`bwrap <D3 flags> -- /bin/true`, exit 0 within the timeout); a positive result is memoized, a negative one too (logged nowhere; Ink may own the terminal). When usable the argv becomes `bwrap --unshare-all --die-with-parent --new-session --clearenv --ro-bind /usr /usr --ro-bind-try /bin /bin --ro-bind-try /lib /lib --ro-bind-try /lib64 /lib64 --ro-bind-try /etc/ld.so.cache /etc/ld.so.cache --ro-bind-try <decoder's dir> <decoder's dir> --dev /dev --proc /proc --bind <work> <work> --chdir <work> -- /bin/sh -c '…' …` (flag spellings pinned at Step 0 from `bwrap --help`). `--unshare-all` includes the network namespace: no network; the user's home is not mounted, so the decoder cannot read the user's files; it writes only in `<work>`.
- **Without bwrap**: the same child, unconfined by namespaces but still: no network use is needed or requested, env empty, cwd = our temp dir, no user path in argv, memory cap, 20 s SIGKILL, gate of 2, strict output checks. **This deliberately differs from macOS H3 («never an unconfined run»)**: the owner's instruction is «use bwrap when present, never require it». The doc of the converter says which mode ran nowhere user-visible; Notes keeps the residual risk.
- Timeout: per child, `HEIC_CONVERT_TIMEOUT_MS` (reuse `runSips`'s body as a generic `runChild(spawn, argv, dir, timeoutMs)`; `runSips` becomes a thin wrapper so the macOS argv is unchanged).
- Output: `readOutput(join(work, "out-k.jpg"))` unchanged (`heic-convert.ts:177-205`).

**D4 — The refusals (one sentence each, no file name; callers prefix it).**
- No decoder found: `no HEIC decoder on this host: install libheif (heif-dec) or ffmpeg to read HEIC` → `fs_read`: `<name>: no HEIC decoder on this host: install …`; attach: `cannot attach <path>: no HEIC decoder …`. New constant `HEIC_NO_DECODER_LINUX` in `core/src/heic.ts` (one truth, pinned by test).
- Timeout: today's `the HEIC took over 20 s to decode` (`heic-convert.ts:162`).
- Non-zero exit: today's `the HEIC could not be decoded (<first stderr line>)` (`:130-132`, `:164-166`).
- The undefined-converter sentences (`image-file.ts:156-159`, `attach-files.ts:220-223`) stay for Windows and a Mac without `sandbox-exec`: unchanged.

#### Orchestrator decisions

Recommended options taken under the owner's delegation (none weakens an AGENTS §7 trust rule):
- **O1 — size from a pure `ispe` parser (D2c)** rather than `heif-info`/`ffprobe` output. One parser for both decoders, tested on the repo's real HEIC fixtures, and its lie is caught by `checkHeicOutput`. Alternative rejected: two unverified text formats to parse.
- **O2 — heif-dec downscale in-process via image_view's pieces (D2b)** rather than requiring ffmpeg for every shrink. Keeps the owner's preference order meaningful (attach always shrinks to 2048, `heic.ts:22`). Dropped if Step 0 finds a heif-dec resize option.
- **O3 — lookup per call (D1b)**, absolute PATH entries only.
- **O4 — memory cap via `/bin/sh` `ulimit -v` (D3)**, fail closed if the shell refuses it.
- **O5 — bwrap probed once per process; absent/unusable → run without it** (owner: «never require it»).
- **O6 — sub-agents and pods unchanged** (Context table: not the platform gate); recorded as follow-ups.

### Files

1. `packages/core/src/heic.ts` — `readHeifSize`, `HEIC_NO_DECODER_LINUX`, `HEIC_DECODER_MEMORY_BYTES`; module comment: the decoder is the host's (macOS `sips`, Linux `heif-dec`/`ffmpeg`). Export from `packages/core/src/index.ts` if `heic.ts` exports are listed there explicitly.
2. `packages/tools/src/image-view.ts` — extract the decode-orient-render steps of `makeFromJpeg` into an exported `downscaleJpeg` (no behaviour change for `image_view`).
3. `packages/tools/src/heic-convert.ts` — generic `runChild`; `createHeicConverter`; `createLinuxHeicConverter` (deps: `platform`, `exists`, `spawn`, `tmpRoot`, `timeoutMs`, `pathEnv`); `defaultHeicConverter` dispatches. If the file grows past ~450 lines, put the Linux half in `heic-convert-linux.ts` importing the shared `gated`/`runChild`/`readOutput` (one gate).
4. `packages/tools/src/index.ts` — exports.
5. Tests (below). 6. `changelog.d/heic-linux.fixed.md` (text in the header). 7. `docs/feat/image-heic.md` D7 «`serve` on Linux» row → one line pointing here (legacy doc kept truthful).

No protocol, daemon, client, cli or tui source change (`wiring.ts:1629` and `attach-files.ts:505` already call `defaultHeicConverter()`).

### Failure modes

| # | Case | Result (how state converges) |
|---|---|---|
| F1 | No decoder on PATH / system dirs | D4 install sentence; nothing written; the temp dir is not even made |
| F2 | Relative/empty PATH entry, workspace holds `./heif-dec` | skipped; never executed (T6) |
| F3 | Decoder hangs | SIGKILL at 20 s, pipes cancelled, timeout sentence, temp dir removed |
| F4 | Decoder over the memory cap | it dies non-zero → `could not be decoded (<its line>)` |
| F5 | `ulimit -v` unsupported by `/bin/sh` | `&&` stops; refusal quoting the shell; never an uncapped run |
| F6 | bwrap present but userns disabled | probe fails once → unconfined-with-bounds path (D3); memoized |
| F7 | Decoder emits one tile / depth map / wrong size / symlink / >15 MiB | `checkHeicOutput` or `readOutput` refuses (`corrupt or truncated` / `no output` / over-cap sentence) |
| F8 | heif-dec full-size decode over `MAX_JPEG_DECODE_BYTES` (very large source needing a shrink) | `decodeJpeg`'s own refusal sentence (D2b); install ffmpeg is NOT silently tried (one decoder per call) — named in Notes |
| F9 | `Bun.Image` missing → PNG fallback in D2b | refused `no JPEG encoder`; never a PNG labelled JPEG |
| F10 | `ispe` absent / truncated / looping boxes | `readHeifSize` → `undefined` → `corrupt (no readable size)` |
| F11 | 3rd concurrent HEIC | waits in the shared FIFO gate (2 at once, Linux + macOS share it) |
| F12 | Decoder writes extra files (aux images) | in our temp dir only (bwrap) / cwd = temp dir; all removed in `finally` |
| F13 | Windows / other platforms | `undefined` as today; unchanged sentences |

### Tests

All with the injected seams (`platform`, `exists`, `spawn`, `tmpRoot`, `timeoutMs`, `pathEnv`), the fake-spawner pattern of `packages/tools/test/heic-convert.test.ts:51-77` (it writes the output file the argv names). New file `packages/tools/test/heic-convert-linux.test.ts`; `packages/core/test/heic.test.ts` for the parser. Red first: add the exports as stubs returning `undefined`, show T1–T3 failing on their assertion, then implement.

- **T1** Linux + `heif-dec` only → converts: the result is the JPEG; argv[last two] are `in.heic`/`out-0.jpg` inside `tmpRoot`; the decoder path is the found absolute one; wrapped by `/bin/sh -c 'ulimit -v …'`.
- **T1b** Linux + `heif-convert` only → used with the same argv shape.
- **T2** Linux + only `ffmpeg` → converts; with a shrink the argv carries `scale=<edge>:<edge>:force_original_aspect_ratio=decrease`; with no shrink it carries no `-vf`.
- **T2b** both present → `heif-dec` chosen (preference order).
- **T3** none → exactly `HEIC_NO_DECODER_LINUX`; the spawner was never called.
- **T4** timeout (`timeoutMs: 20`, a child that never exits) → `the HEIC took over … s to decode`, `kill("SIGKILL")` called, the temp dir gone.
- **T5** no argv of any spawn (decoder, bwrap probe) contains the source path the caller knows nor any path outside `tmpRoot` except the decoder/bwrap/sh binaries and the bwrap system binds; `env` is `{}` (or `--clearenv` under bwrap).
- **T6** `pathEnv: ".:relative/bin:"` with `exists` true for those → not found → T3's sentence.
- **T7** bwrap: probe exit 0 → every decoder argv starts with the bwrap prefix and contains `--unshare-all`; probe exit non-zero → no bwrap prefix, still converts; the probe ran once for two conversions.
- **T8** `ulimit` failure (fake sh exits 2 with a stderr line) → refusal quoting it.
- **T9** D2b: heif-dec full-size output + a shrink → output longest side == edge, `image/jpeg`; with `createJpegEncoder(null)` (PNG fallback) → `no JPEG encoder` refusal.
- **T10** gate: 3 conversions, the 3rd spawns only after one finishes (mixed darwin/linux not needed; same module gate).
- **T11** `readHeifSize` on `fixtures/heic/small-orient-1.heic` and `-6.heic` → `{ w: 64, h: 48 }`; truncated at every 16-byte prefix → `undefined`, never a throw; a box claiming a size past the buffer → `undefined`.
- **T12** dispatch: `createHeicConverter({ platform: "win32" })` → `undefined`; `darwin` → the sips converter (existing tests unchanged and green).
- Non-vacuity (§9): drop the `isAbsolute` filter → T6 red; drop the `ulimit` wrapper → T1 red; swap the preference order → T2b red.
- Optional live (`TENTACLE_SLOW_TESTS=1`-style opt-in is NOT added; Step 0's container run is recorded in Execution instead).

No journey test: one host, one client, no cross-principal path (AGENTS §8 journey rule does not apply).

## Execution

*— (executor), (date)*

## Review

*— (reviewer), (date)*

## Notes / debt

- **Unconfined fallback.** Without a working `bwrap`, a compromised decoder runs with the user's file and network access (bounded only in time and memory). The owner chose «never require it»; a seccomp/landlock confinement without bwrap is a follow-up.
- **One decoder per call (F8).** A heif-dec-only host refuses a source whose full decode exceeds `MAX_JPEG_DECODE_BYTES` when a shrink is needed; trying ffmpeg next is a possible follow-up.
- **Sub-agents** get no image store (`subagent.ts:617`): a HEIC there reads like any image today (text path). Follow-up only if the owner wants pictures in sub-agents.
- **Pods**: no store with `--model-proxy` (`image-policy.ts:39-41`). Enabling one is an AGENTS §7 pod-trust decision (pod-made image bytes to the laptop's model) — owner question for a separate task, not this fix.
- Windows unchanged (F13).
