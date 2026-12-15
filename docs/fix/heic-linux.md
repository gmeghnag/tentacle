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
| `ffmpeg` (≥ 8.1, D1c) | `<abs> -nostdin -hide_banner -loglevel error -protocol_whitelist file -i in.heic -frames:v 1 -q:v 3 -y out-k.jpg` | the same plus `-s <W>x<H>` before `-frames:v`, W/H the DISPLAYED size scaled to longest side `edge` (D2c's `rotation` swaps them for 90/270) |

`80` is `HEIC_JPEG_QUALITY` (`heic.ts:24`). ffmpeg's mjpeg `-q:v` is a codec scale, not 0–100 (`ffmpeg.1:2076-2077`); `3` is chosen as «high», and the byte cap is still governed by `convertHeicWith`'s ×0.75 steps. `-protocol_whitelist file` is present (Step 0). **`-s`, not `-vf` (Step 0, ffmpeg 8.1):** a grid HEIC is composed through an internal complex filtergraph, so `-vf` is rejected («Simple and complex filtering cannot be used together») and `-filter_complex "[0:v:0]…"` selects ONE 512×512 tile (it upscaled to 2048×2048). `-s WxH` produces exactly that frame (verified 1024×768, 2048×1536, 2048×1536 on 12/24/48 MP grids) and does not preserve aspect by itself — hence the exact dims from D2c, never a square box.

**D1c — ffmpeg version floor 8.1 (Step 0).** ffmpeg 7.1.6 (Debian 13) and 8.0 expose every grid tile as its own 512×512 video stream (48 streams; `-frames:v 1` writes one tile), and 7.1 also ignores `irot`; 8.1 composes the full 4032×3024 and rotates. Ubuntu 24.04's ffmpeg 6.1.1 cannot open a HEIC at all. So a found `ffmpeg` is usable only when `<abs> -hide_banner -version` says `ffmpeg version X.Y` with X.Y ≥ 8.1; the check is a bounded child (`env: {}`) and its answer is memoized per resolved path for the converter's life. Below the floor it is treated as absent (D4's sentence names the floor).

**D2b — heif-dec has no resize (confirmed by Step 0: `-q`/`--quality` only): downscale in-process with image_view's existing pieces.** Decode once at full size with heif-dec, then `readJpegHeader` → `decodeJpeg` (its `MAX_JPEG_DECODE_BYTES` budget refuses an oversize decode with its own sentence) → apply the header's orientation like `image-view.ts` `jpegPart` (`:443-457`) → `renderRegionWith` over the whole picture at `maxEdge: edge`, `maxBytes: MAX_IMAGE_BYTES` (so `convertHeicWith` keeps owning the byte steps) → `createJpegEncoder`. A PNG fallback (`image-codecs.ts:84-85`) is refused (`the HEIC could not be converted (no JPEG encoder)`). Factor the shared decode-orient-render steps of `makeFromJpeg` into one exported helper in `image-view.ts` (e.g. `downscaleJpeg(bytes, edge)`) rather than copying them. This decodes a decoder's output in our process: the same class of input `image_view` already decodes from any workspace JPEG, behind the same budget — no new trust class.

**D2c — Size without a decoder dialect: a pure `readHeifSize(bytes)` in `core/src/heic.ts`.** It walks the ISO-BMFF boxes `meta` → `pitm` (the primary item id) → `iprp`/`ipco` (properties) + `ipma` (associations) and returns the `ispe` width/height associated with the primary item (for a grid, the grid item's own `ispe` is the full picture: 4032×3024 for the 8×6/512 sample, Step 0), plus the primary item's `irot` as `rotation` (0/90/180/270; fixture `small-orient-6` is 64×48 stored, 270 → displayed 48×64). Bounded: box sizes checked against the buffer, at most N boxes / associations, 64-bit sizes and size-0 handled, anything unexpected → `undefined` (which `heicTarget` turns into «corrupt (no readable size)», `heic.ts:83-84`). The Linux `HeicOps.size()` is `readHeifSize(bytes)` — no child for the size, no `heif-info`/`ffprobe` output to parse. A lying `ispe` is caught by `checkHeicOutput`. `heicTarget` only needs the longest side (rotation-invariant), but ffmpeg's `-s` needs the DISPLAYED box, which is why `rotation` is returned.

**D3 — Confinement and caps of each child.**
- `env: {}`, `stdin: "ignore"`, `stdout`/`stderr: "pipe"`, `cwd` = the fresh `mkdtemp(join(realpath(os.tmpdir()), "tentacle-heic-"))` dir (Linux has no `DARWIN_USER_TEMP_DIR`; `tmpRoot` stays injectable); the bytes are written there as `in.heic` (`heic-convert.ts:247-251` pattern); removed in `finally` (`:281-284`).
- **Memory cap (no root):** the decoder runs as `/bin/sh -c 'ulimit -v <KiB> && exec "$0" "$@"' <decoder argv…>`. The decoder argv are positional parameters, never interpolated into the script. `<KiB>` = new `HEIC_DECODER_MEMORY_BYTES / 1024`, **`HEIC_DECODER_MEMORY_BYTES = 4 GiB`** of address space. Step 0 raised it from 2 GiB: 12 MP grids convert under 2 GiB, but a 24 MP grid (5712×4284, 8×7 tiles) is OOM-killed at 2 GiB (`xstack` binds every tile at once) in ffmpeg 8.1 — it needs ≥ 3 GiB, and a 48 MP grid `-s 2048×1536` converts at 4 GiB. `heif-dec` needs far less (a 48 MP conversion passes 2 GiB). If `ulimit -v` fails, `&&` stops the run: fail closed on the cap, the refusal quotes the shell's line. (`prlimit --as=` is NOT used: util-linux is not on every minimal image, `sh` is.)
- **bwrap when present and working:** found by the same D1b lookup (`bwrap`). Its usability is probed once per process (`bwrap <D3 flags> -- /bin/true`, exit 0 within the timeout); a positive result is memoized, a negative one too (logged nowhere; Ink may own the terminal). When usable the argv becomes `bwrap --unshare-all --die-with-parent --new-session --clearenv --ro-bind /usr /usr --ro-bind-try /bin /bin --ro-bind-try /lib /lib --ro-bind-try /lib64 /lib64 --ro-bind-try /etc/ld.so.cache /etc/ld.so.cache --ro-bind-try <decoder's dir> <decoder's dir> --dev /dev --proc /proc --bind <work> <work> --chdir <work> -- /bin/sh -c '…' …` (flag spellings pinned at Step 0 from `bwrap --help`). `--unshare-all` includes the network namespace: no network; the user's home is not mounted, so the decoder cannot read the user's files; it writes only in `<work>`.
- **Without bwrap**: the same child, unconfined by namespaces but still: no network use is needed or requested, env empty, cwd = our temp dir, no user path in argv, memory cap, 20 s SIGKILL, gate of 2, strict output checks. **This deliberately differs from macOS H3 («never an unconfined run»)**: the owner's instruction is «use bwrap when present, never require it». The doc of the converter says which mode ran nowhere user-visible; Notes keeps the residual risk.
- Timeout: per child, `HEIC_CONVERT_TIMEOUT_MS` (reuse `runSips`'s body as a generic `runChild(spawn, argv, dir, timeoutMs)`; `runSips` becomes a thin wrapper so the macOS argv is unchanged).
- Output: `readOutput(join(work, "out-k.jpg"))` unchanged (`heic-convert.ts:177-205`).

**D4 — The refusals (one sentence each, no file name; callers prefix it).**
- No decoder found (or an ffmpeg below D1c's floor): `no HEIC decoder on this host: install libheif (heif-dec; on Ubuntu also libheif-plugin-libde265) or ffmpeg 8.1 or newer to read HEIC` → `fs_read`: `<name>: no HEIC decoder …`; attach: `cannot attach <path>: no HEIC decoder …`. New constant `HEIC_NO_DECODER_LINUX` in `core/src/heic.ts` (one truth, pinned by test). Step 0: Ubuntu 24.04's `libheif-examples` alone has `heif-convert` but fails `Unsupported feature: Unsupported codec` without that plugin, so the hint must name it.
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
3. `packages/tools/src/heic-convert.ts` — generic `runChild` (in a shared `heic-child.ts` with `gated`/`readOutput`/`errorLine`/`undecodable`, since the Linux half pushes the converter past ~450 lines); `createHeicConverter`; `defaultHeicConverter` dispatches. `packages/tools/src/heic-convert-linux.ts` — `createLinuxHeicConverter` (deps: `platform`, `exists`, `spawn`, `tmpRoot`, `timeoutMs`, `pathEnv`, `encode` for T9).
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
| F14 | ffmpeg found but below 8.1 (7.1/8.0 = one tile; 6.1 cannot open HEIC) | treated as absent → D4's sentence, which names the floor (T13) |
| F15 | heif-dec present but its HEVC plugin missing (Ubuntu 24.04 without `libheif-plugin-libde265`) | the child exits non-zero → `could not be decoded (Could not decode image: 0: Unsupported feature: Unsupported codec)`; D4's hint names the plugin |

### Tests

All with the injected seams (`platform`, `exists`, `spawn`, `tmpRoot`, `timeoutMs`, `pathEnv`), the fake-spawner pattern of `packages/tools/test/heic-convert.test.ts:51-77` (it writes the output file the argv names). New file `packages/tools/test/heic-convert-linux.test.ts`; `packages/core/test/heic.test.ts` for the parser. Red first: add the exports as stubs returning `undefined`, show T1–T3 failing on their assertion, then implement.

- **T1** Linux + `heif-dec` only → converts: the result is the JPEG; argv[last two] are `in.heic`/`out-0.jpg` inside `tmpRoot`; the decoder path is the found absolute one; wrapped by `/bin/sh -c 'ulimit -v …'`.
- **T1b** Linux + `heif-convert` only → used with the same argv shape.
- **T2** Linux + only `ffmpeg` (a `-version` reporting 8.1) → converts; with a shrink the argv carries `-s <W>x<H>` (displayed dims, e.g. `24x32` for the 270° fixture at edge 32); with no shrink it carries no `-s`; it carries `-protocol_whitelist file`.
- **T13** ffmpeg reporting 8.0 → `HEIC_NO_DECODER_LINUX`, no conversion child; the version probe runs once for two conversions.
- **T2b** both present → `heif-dec` chosen (preference order).
- **T3** none → exactly `HEIC_NO_DECODER_LINUX`; the spawner was never called.
- **T4** timeout (`timeoutMs: 20`, a child that never exits) → `the HEIC took over … s to decode`, `kill("SIGKILL")` called, the temp dir gone.
- **T5** no argv of any spawn (decoder, bwrap probe) contains the source path the caller knows nor any path outside `tmpRoot` except the decoder/bwrap/sh binaries and the bwrap system binds; `env` is `{}` (or `--clearenv` under bwrap).
- **T6** `pathEnv: ".:relative/bin:"` with `exists` true for those → not found → T3's sentence.
- **T7** bwrap: probe exit 0 → every decoder argv starts with the bwrap prefix and contains `--unshare-all`; probe exit non-zero → no bwrap prefix, still converts; the probe ran once for two conversions.
- **T8** `ulimit` failure (fake sh exits 2 with a stderr line) → refusal quoting it.
- **T9** D2b: heif-dec full-size output + a shrink → output longest side == edge, `image/jpeg`; with `createJpegEncoder(null)` (PNG fallback) → `the HEIC could not be converted (no JPEG encoder)`.
- **T10** gate: 3 conversions, the 3rd spawns only after one finishes (mixed darwin/linux not needed; same module gate).
- **T11** `readHeifSize` on `fixtures/heic/small-orient-1.heic` and `-6.heic` → `{ w: 64, h: 48, rotation: 0 | 270 }`; truncated at every 16-byte prefix → `undefined`, never a throw; a box claiming a size past the buffer → `undefined`.
- **T12** dispatch: `createHeicConverter({ platform: "win32" })` → `undefined`; `darwin` → the sips converter (existing tests unchanged and green).
- Non-vacuity (§9): drop the `isAbsolute` filter → T6 red; drop the `ulimit` wrapper → T1 red; swap the preference order → T2b red.
- Optional live (`TENTACLE_SLOW_TESTS=1`-style opt-in is NOT added; Step 0's container run is recorded in Execution instead).

No journey test: one host, one client, no cross-principal path (AGENTS §8 journey rule does not apply).

## Execution

*— deepseek-v4.1-flash (executor; model id as delegated by the doc's Suited field), 2026-12-15*

### Step 0 — evidence, before any code (containers, no Linux host reachable)

| Probe | Result |
|---|---|
| Debian 13, libheif 1.23.7 | `heif-dec -q 80 in.heic out.jpg` converts; **no resize option**; `--with-aux` is opt-in, so no extra files |
| Debian 13, ffmpeg 7.1.6 | exposes each 512×512 grid tile as its own stream (one tile only) and ignores `irot`; `-protocol_whitelist` exists |
| Ubuntu 24.04, libheif 1.17.6 | `heif-convert` only, and it refuses `Unsupported feature: Unsupported codec` until `libheif-plugin-libde265` is installed → the install sentence names it |
| Ubuntu 24.04, ffmpeg 6.1.1 | cannot open a HEIC at all |
| ffmpeg 8.0 / 8.1 (static) | 8.0 does not compose the grid; **8.1 composes** 4032×3024 and applies `irot` → floor 8.1 |
| ffmpeg ≥ 8.1 and a shrink | `-vf scale` is REJECTED (*Simple and complex filtering cannot be used together*), `-filter_complex "[0:v:0]"` picks ONE tile; `-s WxH` works and preserves nothing → the displayed dims must be computed from `ispe` + `irot` |
| memory (`ulimit -v`) | 12 MP grid converts at 2 GiB; 24 MP (5712×4284) OOMs at 2 GiB, works ≥ 3 GiB; 48 MP with `-s 2048x1536` works at 4 GiB → `HEIC_DECODER_MEMORY_BYTES` = 4 GiB |
| `heif-dec` orientation | applies `irot` (fixture orient-6 → 48×64, EXIF orientation 1), while `sips` writes stored 64×48 + EXIF 6 — both upright to `checkHeicOutput`, which only checks the longest side |
| `bwrap` in the containers | unusable (no unprivileged userns) → F6's fallback is the path exercised; `ulimit -v` works under `dash` |

### As built, in order

1. `packages/core/src/heic.ts` — `HeifRotation` / `HeifSize` (`:78-83`), `HEIC_DECODER_MEMORY_BYTES` (`:36`), `HEIC_NO_DECODER_LINUX` (`:42`), and the pure `readHeifSize` (`:301`): `meta` → `pitm` → `iprp` (`ipco` + `ipma`) → the primary item's `ispe` + `irot`. `ipma`'s flags bit 0 selects 2-byte associations (1-byte otherwise) — the one thing that was wrong at first. Bounded (`MAX_BOXES`), `try/catch` → `undefined`, never a throw.
2. `packages/core/test/heic.test.ts` — a `readHeifSize` describe (3 tests): the fixtures' sizes (`{64,48,0}`, `{64,48,270}`), the three tiled samples (4032×3024, 5712×4284, 8064×6048), and a truncation sweep.
3. `packages/tools/src/heic-child.ts` (new) — the edge both hosts share: `HeicSpawn`/`HeicChild`/`HeicSpawnOptions`, `PIPE_BYTES`, `REASON_CHARS`, `MAX_CONVERSIONS = 2`, `drain`, `errorLine`, `undecodable`, `runChild` (timeout → `SIGKILL` + pipes cancelled, `env: {}`), `readOutput` (`O_NOFOLLOW`, regular file only, `MAX_IMAGE_BYTES` cap) and `gated` (ONE FIFO of 2 for both hosts).
4. `packages/tools/src/heic-convert.ts` — the sips half unchanged but on the shared `runChild`; `HeicConverterDeps`; `createHeicConverter` dispatches darwin → `sips`, linux → `createLinuxHeicConverter`, anything else → `undefined`; re-exports the Linux factory and its deps.
5. `packages/tools/src/heic-convert-linux.ts` (new) — `createLinuxHeicConverter` (`:195`). Lookup on every call (`DECODERS` (`:33`) name order outranks directory order) over absolute `PATH` entries plus `SEARCH_DIRS`, deduped (`absoluteDirs`); `ffmpeg` must report ≥ 8.1 (`FFMPEG_FLOOR`), its `-version` memoized per resolved path in a per-converter `Map`; one temp dir per conversion (`mkdtemp("tentacle-heic-")`), `in.heic` + `out-<n>.jpg`, removed in `finally`; argv is always `/bin/sh -c 'ulimit -v 4194304 && exec "$0" "$@"' <decoder> …` (`ULIMIT_SCRIPT`, `:54`), and under `bwrap` the whole `sh` is prefixed (`bwrapPrefix`, `:126`: `--unshare-all --die-with-parent --new-session --clearenv`, `--ro-bind /usr`, `--ro-bind-try` `/bin` `/lib` `/lib64` `/etc/ld.so.cache` and the decoder's own dir, `--dev /dev --proc /proc`, `--bind <work> <work> --chdir <work> --`). `size()` is in-process (`readHeifSize`); ffmpeg gets `-s <displayed w>x<h>` (`displayed`, `:106` — `irot` 90/270 swaps) only when a shrink is asked; libheif gets the whole picture and core's `downscaleJpeg`. No decoder → `HEIC_NO_DECODER_LINUX` before any temp dir exists.
6. `packages/tools/src/image-view.ts` — `makeFromJpeg`'s decode-orient-render step extracted unchanged into `renderJpegPart` (`:473`); `NO_JPEG_ENCODER` (`:467`); `downscaleJpeg` (`:515`) renders the whole picture at `edge` with `maxBytes = Number.MAX_SAFE_INTEGER` (the HEIC converter owns its byte steps) and refuses when the encoder handed back a PNG.
7. `packages/tools/src/index.ts` — exports `heic-child.ts` (`heic-convert.ts` already re-exports the Linux factory and `LinuxDeps`).
8. `changelog.d/heic-linux.fixed.md` (the header's bullet); `docs/feat/image-heic.md` D7's «`serve` on Linux» row now points here.

### Drift from Implementation (and why)

- **T11's truncation claim was wrong.** "every 16-byte prefix → `undefined`" does not hold: a prefix past the `meta` box still parses. The test asserts the true property — never a throw, and if a size comes back it is the same size — plus one specific cut-`meta` prefix → `undefined`.
- **T1/T1b/T2b's first red run was the harness, not the code.** The fake wrote the output relative to the test process (now `resolve(options.cwd, …)`, as a real child would), and `unwrap` read the decoder at `sh + 2` instead of `sh + 3`; the output argv is the relative `out-<n>.jpg` the plan's argv shape names.
- **The bwrap probe runs on the first conversion, in that conversion's own work dir**, with the exact flag shape a real run uses (then memoized per converter), instead of a bare `-- /bin/true` probe: a wrong flag set then falls back at the probe instead of failing every conversion. Per-converter, not per-process — `defaultHeicConverter` memoizes one converter per process, so in practice once.
- **No `realpath` on the Linux tmp root** (the sips half keeps it): the paths we pass stay literally under the root the host gave, which is what the argv assertions and `bwrap --bind` need.
- **`-s`, not `-vf`** (Step 0); the size is the DISPLAYED box (`ispe` turned by `irot`) scaled so its longest side is the planned edge.
- **`ulimit -v 4194304`** is derived from `HEIC_DECODER_MEMORY_BYTES / 1024`, not a literal.
- **`downscaleJpeg`'s refusals are wrapped** as `the HEIC could not be converted (<refusal>)`, which carries `no JPEG encoder` (F9) without a special-case branch.

### Tests and results

- `bun test packages/core/test/heic.test.ts` → **21 pass, 0 fail**.
- `bun test packages/tools/test/heic-convert-linux.test.ts` → **17 pass, 0 fail** (the 16 planned plus one for `irot` in the `-s` box: the 270° fixture at edge 32 asks for `24x32`).
- Adjacent, unchanged behaviour: `bun test test/heic-convert.test.ts test/image-view*.test.ts test/image-codecs.test.ts test/fs-read-image.test.ts test/pdf-images.test.ts` → **138 pass**; `test/heic-convert.live.test.ts` (real `sips` on this Mac) → **5 pass**.
- `bunx biome check` on the eight changed TS files → clean.
- RED before green: a no-op converter (`{ refused: "not implemented" }`) → **14 fail / 2 pass**.
- Non-vacuity (§9), each reverted and the file's checksum re-verified: relative `PATH` entries allowed → T6 red (1 fail); `ulimit` dropped from the shell → T1 red; `DECODERS` reordered ffmpeg-first → T2b red; `irot` ignored in the `-s` box → the new rotation test red; core's `ipma` 2-byte bit flipped → the `readHeifSize` parser tests red (2 fail).

### Unverified

- **No real Linux host was reachable, so there is no live end-to-end use** (AGENTS §10): the core journey was exercised only as the Step 0 container runs plus these fake-spawner tests. The owner (or a Linux TUI/`serve`) can confirm with one `fs_read` of a `.heic`.
- **The bwrap flag set has never run on a bwrap-capable host** (the containers have no userns). The probe is the net that turns a wrong flag set into the unconfined-with-bounds fallback, but it is unproven.
- The 4 GiB cap is a container measurement, not a distribution-independent one: a decoder that needs more for a LEGAL (< 64 MP) source refuses (`could not be decoded (Killed)`), never crashes the daemon.

### Fix round 1

*— claude-sonnet-4-5, 2026-12-15*

**Finding MEDIUM (bwrap breaks a decoder outside `/usr` for the process's life) — FIXED**, all three of the review's options together:

1. **The probe runs the decoder itself** (`heic-convert-linux.ts:275-296`), with `-version` for ffmpeg / `--help` for libheif (`:204`), not `/bin/true`. An exit under bwrap's own diagnostic (`BWRAP_DIAGNOSTIC`, `:208`) or a timeout is «cannot confine»; a usage exit is a run. That negative is memoized as before, so a namespace that starts but cannot exec the decoder falls back to **unconfined** (O5, «never require it») instead of failing every read with `could not be decoded (bwrap: execvp …)`. To tell those apart, the shared child edge gained `runChildRaw` (`heic-child.ts:78-112`) returning exit code + both pipes; `runChild` is now a wrapper over it, byte-identical in behaviour.
2. **What the decoder needs is bound** (`:144-165`): its own directory, its `realpath` target's directory (a `bin/` symlink), and a package manager's whole tree when it lives in one (`TREE_ROOTS`, `:51` — `/home/linuxbrew/.linuxbrew`, whose `lib/` and `Cellar/` a lone `bin/` mount never provided). `LinuxDeps.realpath` is injectable (`:82`), default `realpathSync` in a `try`.
3. **`/snap/bin` is no longer searched** (`DENIED_DIRS`, `:58`, applied to `PATH` entries too): a snap wrapper needs snapd and cannot run under `bwrap`, so it was a listed path that never worked.

Drift from Implementation (D3): the probe is `<bwrap prefix> <decoder> -version|--help`, not `<bwrap prefix> -- /bin/true`; `<decoder's dir>` became the bind set above; `/snap/bin` left D1b's search list. All three are the review's own fix options; D3's intent (probe once, unusable ⇒ unconfined) is unchanged.

Regression tests (red on the pre-fix code, on the property):
- `heic-convert-linux.test.ts:340` — bwrap that starts but cannot exec the decoder ⇒ conversion argv starts `/bin/sh`, not `bwrap` (was red: `--unshare-all` present).
- `:349` — a Linuxbrew decoder (`/home/linuxbrew/.linuxbrew/bin/heif-dec` → `Cellar/libheif/1.19.5/bin/heif-dec`) is namespaced **and** its `bin`, `Cellar/…/bin` and tree root are in the argv (was red: only `…/.linuxbrew/bin`).
- `:369` — `/snap/bin/heif-dec` from `PATH` is refused as no decoder (was red: it converted).
- `:322` now asserts the probe argv is the decoder with `--help`, once.

Red evidence (pre-fix, `bun test packages/tools/test/heic-convert-linux.test.ts`): `16 pass / 4 fail`, the four above.

Mutation non-vacuity (each applied, run, reverted — `git status` shows only the three edited files afterwards):
- probe back to `/bin/true` ⇒ `:322` + `:340` red (18 pass / 2 fail);
- `TREE_ROOTS` emptied ⇒ `:349` red (19/1);
- `DENIED_DIRS` emptied ⇒ `:369` red (19/1);
- `dirs.add(dirname(real))` dropped ⇒ `:349` red (19/1).

Green: `bun test heic-convert-linux heic-convert core/heic image-view` → 69 pass / 0 fail; `bunx biome check` on the three files clean. Full gate left to the orchestrator.

Unverified: **still no Linux host** — the fallback path is proven over the fake spawner only; confirm in a bwrap-capable VM with Linuxbrew libheif (one `fs_read` of a `.heic` inside such a host, with `bwrap` installed).

## Review

*— claude-opus-5-5, 2026-12-15* (fresh-context adversarial, round 1; scope `git diff main...HEAD`)

**Verdict: REQUEST-CHANGES (1 MEDIUM).**

Gate run: `bun test` of `heic-convert-linux`, `core/heic`, `heic-convert`, `image-view` → 66 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full parallel suite not run by this round.

Mutation non-vacuity (each reverted, `git status` clean after): PATH absolute filter dropped → T6 red; ffmpeg floor 8.1→8.0 → T13 red; `irot` forced to 0 → T11 + ffmpeg `-s` box test red; `ulimit -v` removed from the script → T1 red; bwrap probe memo `??=`→`=` → T7 red. All hold.

Holds: no user path in any argv; `env: {}` + `--clearenv`; PATH relative/empty entries skipped; `ulimit` fails closed (`&&`); shared FIFO gate (`heic-child.ts`) so macOS+Linux stay at 2; `readOutput` O_NOFOLLOW/regular/cap reused; macOS `sips` argv unchanged (`runSips` now a thin `runChild` wrapper); D2b refuses a PNG fallback; `readHeifSize` bounded, never throws. No §7 trust rule touched (no pod/protocol/persistence/broker change); no stdio inherited. No owner IP/name/host/key path in the diff (only the generic `/home/linuxbrew` search dir).

**MEDIUM — bwrap breaks every decoder outside `/usr` (Linuxbrew, snap) for the process's life.** `heic-convert-linux.ts:126-161` binds only `dirname(decoder)` and the probe (`:208-218`) runs `/bin/true`, not the decoder. `SEARCH_DIRS` (`:37-43`) lists `/home/linuxbrew/.linuxbrew/bin` and `/snap/bin`, whose entries are symlinks into `../Cellar/…` (libs in `/home/linuxbrew/.linuxbrew/lib`) or to `/usr/bin/snap` (needs snapd). Scenario: Fedora/Ubuntu desktop with working unprivileged bwrap + `brew install libheif` → probe passes (memoized), every conversion then fails to exec inside the namespace → `the HEIC could not be decoded (bwrap: execvp …)` on every read, with no fallback and an install hint that says to install what is already installed. Fail-loud, not unsafe, but a listed search path never works confined. Fix options: bind the decoder's `realpath` prefix (e.g. the Linuxbrew prefix) read-only, and/or make the probe exec the decoder itself (`-version`/`--help`) so a namespace that cannot run it is known before the first conversion; or drop `/snap/bin` (snap apps cannot run under bwrap). Unverified on Linux (no host): confirm in a bwrap-capable VM with Linuxbrew libheif.

Implementing model's behaviour: Step 0 drift (ffmpeg floor 8.1, `-s` not `-vf`, 4 GiB cap) is recorded honestly in the plan; tests use the existing fake-spawner seams and are non-vacuous.

### Round 2

*— claude-opus-5-5, 2026-12-15* (scope `git diff HEAD~1`, commit `c99b3cbee`)

**Verdict: PASS.** The round-1 MEDIUM is fixed: the probe now runs THE DECODER (`--help` / `-version`) inside the real bind set; Linuxbrew decoders bind `dirname(realpath)` + the whole `/home/linuxbrew/.linuxbrew` tree; `/snap/bin` is denied even from `PATH`; a probe ending in a `bwrap:` diagnostic (or a hang) falls back to unconfined.

Gate: the 4 HEIC/image-view test files → 69 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean.

Mutations (each reverted; `git status` clean after): probe back to `/bin/true` → probe-argv + exec-fallback tests red; `DENIED_DIRS` filter dropped → snap test red; probe predicate weakened to «didn't hang» → both fallback tests red; tree-root bind broken → Linuxbrew test red.

Residual (LOW, not blocking): the probe counts any non-`bwrap:` exit as usable, so a decoder in another prefix (e.g. `/opt/x/bin` with libs in `/opt/x/lib`) that fails in the dynamic loader (exit 127, `error while loading shared libraries`) still refuses every conversion instead of falling back; treating exit 127 as unusable would close it. And the probe is memoized per converter, not per decoder path. Both are loud refusals, never an unconfined surprise. Still unverified on a real bwrap-capable Linux host.

## Notes / debt

- **Unconfined fallback.** Without a working `bwrap`, a compromised decoder runs with the user's file and network access (bounded only in time and memory). The owner chose «never require it»; a seccomp/landlock confinement without bwrap is a follow-up.
- **One decoder per call (F8).** A heif-dec-only host refuses a source whose full decode exceeds `MAX_JPEG_DECODE_BYTES` when a shrink is needed; trying ffmpeg next is a possible follow-up.
- **Sub-agents** get no image store (`subagent.ts:617`): a HEIC there reads like any image today (text path). Follow-up only if the owner wants pictures in sub-agents.
- **Pods**: no store with `--model-proxy` (`image-policy.ts:39-41`). Enabling one is an AGENTS §7 pod-trust decision (pod-made image bytes to the laptop's model) — owner question for a separate task, not this fix.
- Windows unchanged (F13).
