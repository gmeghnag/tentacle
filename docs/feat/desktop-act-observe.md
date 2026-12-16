# feat/desktop-act-observe — `desktop_do`: batched steps that return what changed

> **Status:** implementation (APPROVED, owner delegated the details 2026-12-16)
> **Branch:** `feat/desktop-act-observe`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** Opus plan, Sonnet exec, mandatory fresh-context review + act-loop bench before/after (owner 13/12 core-loop rule)
> **Changelog:** `changelog.d/desktop-act-observe.added.md` — one bullet: «**Desktop control acts in bursts.** `desktop_do` runs up to 10 clicks, typing and key presses in one window in one call, stops at the first failure or unexpected change, and returns the window's changes (and, on request, a crop) in the same result; only the newest 2 desktop frames are resent to the model, and desktop frames are never written to disk.»

## Context

*— claude-opus-5-5, 2026-12-16*

Roadmap slice 3 of `docs/eval/realtime-desktop.md` §6 (`:497`), the «biggest win first» (`:505`).
Owner 2026-12-16, Q1 «Sì» (`:522-524`): accessibility tree + batched actions first; continuous video
only if the bench shows it is needed. Owner Q6 «Sì, non salvarle» (`:538-540`): desktop frames are
not persisted on `serve`.

**Problem (verified on `main` d0c56e89d).** An action costs about two model rounds — act, then look
(eval §2.3 `:226`), and a round's TTFT is a fixed 0.5–2 s that a smaller image barely moves (eval §2.2
reading 1, `:218`). Nothing lets the model act several times, or see the effect of an act, inside one
round:
- each acting tool runs ONE helper `input` op and returns one line of text
  (`packages/tools/src/desktop.ts:1578-1591` type, `:1637-1650` keys, `:1743-1762` mouse);
- seeing the effect needs a separate `desktop_shot` or `desktop_tree` call (`:1374`, `:1450`);
- every request re-sends the newest 20 tool images (`packages/providers/src/images.ts:34`,
  `selectToolImageIds` `:169-191`), so a long desktop task re-uploads up to 20 frames per round;
- every `desktop_shot` is written to the session image store (`desktop.ts:1423-1430`), which on
  `serve` lands on disk (`packages/daemon/src/attachment-store.ts:527-529`, memory-only only when
  there is no disk, `:521-526`) — against owner Q6.

**What this slice adds (eval §3 (a), `:286-307`):** (1) `desktop_do` — batched steps on tree nodes
(or shot pixels), stop on failure or unexpected change, a tree DIFF and an optional crop in the same
result; (2) accessibility-first wording (the tree is the default look); (3) context hygiene — only
the newest 2 desktop frames inline. Built on `fix/desktop-background-windows` (merged): a step by
`node` runs in the background through accessibility, otherwise the helper brings the window to the
front itself; a focus miss is never a stop (its D1/D2, `docs/fix/desktop-background-windows.md:120-155`).
Measured with `feat/desktop-latency-trace` spans (`docs/feat/desktop-latency-trace.md:46-49`).

**Repro (the capability is missing)**, 2026-12-16 on `d0c56e89d`:

```
$ rg -c desktop_do packages            → no match (0 files)
$ rg -n "^export const MAX_TOOL_IMAGES" packages/providers/src/images.ts
34:export const MAX_TOOL_IMAGES = 20;
$ bun test packages/providers/test/tool-image-select.test.ts packages/tools/test/desktop-actions.test.ts
 68 pass
 0 fail
 329 expect() calls
```

The executor re-runs these on current `main` before any edit, and records the **before** bench
(Tests → B1) on the second test Mac before touching code.

## Implementation

*— claude-opus-5-5, 2026-12-16*

**APPROVED** — the owner delegated the details; the recommended options are taken under
«Orchestrator decisions». No choice weakens an AGENTS §7 trust rule: no pod, broker, protocol,
session-log or model-credential path moves; the one storage change makes frames LESS durable.

### Load-bearing assumption

**A batch of the steps `desktop_do` accepts needs exactly ONE decision of `decideDesktopAction`,
the same one a single `desktop_type`/`desktop_mouse` on that window gets — so one ask (or none,
under a lease or auto-accept) covers the batch without widening what the person approves.**

- The pure rules decide type/keys/mouse on a window by the WINDOW, the lease and the grants, not by
  the op: rule 1 never-capture (`packages/core/src/desktop-lease.ts:250-256`), 5 browser
  (`:331-341`), 5b terminal (`:345-352`), 7 the lease's own window → `run` (`:376-384`), 8 another
  window (`:387-400`), 9 the ordinary ask / auto-accept grant (`:404-413`). The only op-dependent
  rules are 6 (`type` + `passwordField`, `:354-356`; the tools never set it — a password field is
  refused by the helper per call, `password_field`/`secure_input`) and 6b (`hard` chords, `:361-374`).
- `desktop_do` refuses up front everything that would make the steps differ: a `hard` key chord, a
  closing chord, a system chord (`decideDesktopKeys`, `desktop.ts:1615-1629`), a terminal or browser
  window (`asWindow` flags, `desktop.ts:1063-1064`). What is left is decided once, by `targetOf`
  (`desktop.ts:1116-1160`) with op `mouse` or `type`.
- The helper re-checks EVERY step on its own: the token is live and armed for this window, the
  window exists and has not moved (`expect`) — Mac `actingWindow`
  (`native/desktop-mac/Sources/TentacleDesktop/main.swift:257-282`), Windows `Request::Input`
  (`native/desktop-win/src/wire.rs:255-260`); a `node` step re-finds the node by index + role +
  bounds and refuses `moved` otherwise (background-windows D2). So a batch can only stop early, never
  reach further than its steps one by one would.

### Preconditions

- **One-shot tokens differ per OS.** Windows CONSUMES a `once` token on its first `take`
  (`native/desktop-win/src/latch.rs:207-209`); Mac only looks it up (`Control.swift:218-228`) and TS
  disarms it after the op (`done`, `desktop.ts:1226-1228`, called in `act`'s `finally`,
  `:1256-1270`). ⇒ a batch on a one-shot decision arms ONE one-shot PER STEP
  (`DesktopLeases.armOnce`, `packages/tools/src/desktop-leases.ts:397-417`, same `turnId` so a
  person's stop still revokes the turn, `:455-461`); a lease token (`tokenOf`, `desktop.ts:1195-1198`)
  serves all steps. `act` cannot be reused per step as is (it disarms after each op) — the batch loop
  calls `backend.call` itself and keeps `act`'s lease-ending rule (`endsLease`, `:1237-1247`).
- **Observing after acting is covered.** `observe` on the lease's own window is rule 7 `run`
  (`desktop-lease.ts:376-384`); under a one-shot the batch's ONE ask names the read («… then reads
  the window's elements»). The read keeps `desktop_tree`'s identity + never-capture check
  (`desktop.ts:1477-1490`).
- **The tree cache** keeps per window only bounds/role/cap (`TreeCacheEntry`, `desktop.ts:453-457`,
  filled at `:1491-1504`) — not enough to diff; it gains the rendered rows.
- **Node fields** for the diff: `i, depth, role, name, value?, bounds?, enabled, focused, password?`
  (`DesktopNodeInfo`, `packages/tools/src/desktop-wire.ts:155-168`).
- **Crop codec exists**: `image_view`'s PNG region path (`makeFromPng`, `packages/tools/src/image-view.ts:407-440`:
  `readPngHeader` → `decodePng` → `renderRegion`, `packages/core/src/image-region.ts:222-241`).
- **Image store**: `putTool` (`attachment-store.ts:463`) takes the memory-only branch only when the
  store has no disk (`:521-526`); `serve` gives it one (`:126-128`, `:150`). A ref whose bytes are
  gone becomes «[image unavailable — …]», never a silent drop (`images.ts:466-467`).
- **Tool images per request**: `selectToolImageIds` walks newest-first over `role:"tool"` messages
  (`images.ts:169-191`); the tool NAME is on the assistant's `toolCalls` (`ToolCall.name`,
  `packages/core/src/model.ts:26-31`), linked by `toolCallId` (`:39`).
- **Tool lists**: the acting group is `DESKTOP_ACTION_TOOL_NAMES` (`desktop.ts:105-113`), which the
  sub-agent filter reads (`packages/agent/src/subagent.ts:564`); the config group is
  `TOOL_GROUPS.desktop` (`packages/core/src/tool-groups.ts:53-64`). Acting tools are offered only with
  `actions` (`desktop.ts:1954-1956`), i.e. only on a host with a kill switch, never in a pod.
- **Concurrency**: acting tools hold the exclusive `desktop:input` key (`INPUT_KEY`, `desktop.ts:439`).
- **Asks**: one broker, through `gate` (`desktop.ts:980-1041`); the payload becomes the ask's
  `detail` (`desktop-lease.ts:574-590`); no wire change (`tool` stays `DESKTOP_ACTION_TOOL`, `:580`).
- **Trace**: spans `helper:<op>`, `store`, `model:ttft`, `model:decode`, `tool:<name>`; sink
  `TENTACLE_DESKTOP_TRACE=1` → `<configDir>/desktop/desktop-trace.jsonl`
  (`docs/feat/desktop-latency-trace.md:98`).

### Design

**D1 — the tool.** `desktop_do` (new, `DESKTOP_DO_TOOL_NAME`), `permission: "none"`,
`concurrency: INPUT_KEY`, acting group only.

```ts
{ window: string,
  steps: Step[]            // 1..DESKTOP_DO_MAX_STEPS (10)
  look?: "tree" | "none",  // default "tree": the window's changes after the last step
  crop?: boolean }         // also a small picture around the last step's target
Step =
  | { do: "click" | "double" | "right"; node?: number; at?: {x,y} }
  | { do: "type"; text: string; node?: number }      // node: SET that field (replaces), background
  | { do: "keys"; keys: string }                      // lease-covered chords only
  | { do: "scroll"; node?: number; at?: {x,y}; delta?: {x,y} }
  // every step: wait?: number  — ms to let the app react BEFORE this step (0..2000, default 0)
```
No `move`/`drag` (they stay in `desktop_mouse`).

**D2 — order of a call** (all checks before any act, so a refused batch does nothing):
1. **Validate every step** with the single tools' own rules: `node` exists in the window's last tree
   (`nodeRefOf`, `desktop.ts:1293-1298`), `at` needs a shot and lies inside it (`scalePoint`,
   `:1301-1316`), exactly one of `node`/`at`, text ≤ `DESKTOP_TYPE_MAX_CHARS`, keys through
   `decideDesktopKeys`: `refuse` → refused; `close` or `hard` → refused with «a chord asked every
   time (or one that closes the window) goes alone through desktop_keys». Factor the per-tool parsing
   into shared helpers; the single tools call the same helpers (no copy).
2. **Decide once**: `targetOf(ctx, window, op, limits, payload)` with op `type` if any step types,
   else `mouse`. The window `terminal` or `browser` → refused before any ask («desktop_do does not
   batch in a terminal, an editor or a browser: use the single tools, asked one by one»).
   Payload: `do N steps: 1) click node 12 (AXButton) · 2) fill node 14 (AXTextField) with "…" · 3)
   press enter · then read its elements`, each typed text capped at `DESKTOP_ASK_PAYLOAD_MAX` like
   `desktop_type` (`:1570`); never truncate the LIST (the person sees every step).
3. **Arm**: `armedFor` once. A lease → that token for all steps; a one-shot → this token for step 1,
   a fresh `armOnce(session, window, DESKTOP_ONCE_MS, turnId)` for each later step, each disarmed
   right after its op.
4. **Run the steps in order** — before each step k ≥ 2:
   - `ctx.signal` aborted → stop («aborted»);
   - the lease path: `leases.tokenOf(session)` is null (a person's stop ended it) → stop «stopped by the user»;
   - `windowsNow` (`desktop.ts:1044`) — the **unexpected change** check against the listing taken by
     `targetOf`: the window is gone → stop «window closed»; its bounds changed → stop «the window
     moved or resized»; a window of the SAME app appeared that was not listed before (a dialog, a
     save panel) → stop «a new window of <app> appeared: window <id>» (named with `appWindowsLine`,
     the precedent `vanished` uses, `:1098-1103`; another app's new window is not named);
   - then `wait` ms, then the helper `input` op with the step's args, exactly as the single tool
     builds them (`expect` from the tree for a node, from the shot for `at`, `desktop.ts:1278-1286`).
   A helper error stops the batch: `endsLease` errors close a lease (`act`'s rule, `:1265`);
   others (`moved`, `covered`, `not_focused`, `not_settable`, `password_field`, `secure_input`) keep
   it. Per step the result records `ok` + the helper's `path` (`DesktopInputResult`, `desktop-wire.ts:253-256`).
5. **Observe** (unless `look: "none"`, and also after a stop, unless the token died or the window is
   gone): settle `DESKTOP_DO_SETTLE_MS` (150 ms, injectable `sleep`), then ONE tree read through the
   function factored out of `createTreeTool` (`readTree`: helper call, identity + never-capture check,
   cache update, rendered rows), with the same `maxNodes` as the cached tree (default 800).
   - a cached tree exists → **diff** (D3); none → the full tree as `desktop_tree` renders it;
   - `crop: true` → D4.
6. **Result text** (inside `untrustedDesktopFrame(app)`, through `net`):
   ```
   did 2 of 3 steps in TextEdit (window 41):
   1 ✓ click node 12 (in the background)   2 ✓ type 5 characters (brought it to the front first)
   3 ✗ stopped: a new window of TextEdit appeared: window 57 "Save"
   changes (812 → 815 nodes; indexes are the NEW tree's):
   + 13 · AXSheet "Save"
   ~ 5 · AXTextArea = "hello" (was "")
   - was 9 · AXStaticText "Loading"
   focus: 5 · AXTextArea
   ```
   «no change in the window's elements» when the diff is empty (it tells the model that an `AXPress`
   did nothing, the Electron case of background-windows D2). `isError` only when step 1 itself failed
   (nothing done); a later stop is a normal result that says so.

**D3 — the diff (pure, `packages/tools/src/desktop-tree-diff.ts`).** Rows are keyed by
`(depth, role, name)`; trim the common prefix and suffix, then LCS on the middle; a matched pair
whose `value`/`enabled`/`focused` differ is `~`; unmatched old rows are `-` (with the OLD index,
marked `was`), unmatched new rows `+` (new index). Bounded: a middle over 250 000 cells, or more
than `DESKTOP_DIFF_MAX_LINES` (60) changes → no diff, the full tree instead, with «large change».
A password field's value is never rendered, old or new (the `desktop_tree` rule, `desktop.ts:1508-1515`).
The cache keeps the rendered rows (not the raw reply), so the diff compares exactly what the model saw.

**D4 — the crop.** One `checkedShot(info, limits.maxEdge)` (`desktop.ts:598`; identity +
never-capture checked there), then `image_view`'s PNG region path (export `makeFromPng` or a thin
wrapper): region = the last step's target box (node bounds, or `at` ± 60 points) grown to at least
320×200 points, clamped to the window, as fractions of the window's bounds; `maxEdge` 512, the model's
byte cap. A JPEG reply (the helper's > 8 MB fallback) → no crop, one line says so. Stored with
`transient: true` (D5), label `desktop crop <app>`; the result carries it as `image`. It refreshes
NO `shotCache` entry (its pixels are not a whole-window coordinate space).

**D5 — desktop frames are never on disk (owner Q6).** `ToolImagePut` (`packages/core/src/tool-images.ts:53-57`)
gains `transient?: true`: `putTool` takes the memory-only branch for it even with a disk (no
`write`, no tool mark), still charged to the session's tool sub-cap. A later DURABLE put of an id
held transient lands it on disk (no dedup short-circuit). Used by `desktop_do`'s crop AND
`desktop_shot` (`desktop.ts:1423-1430`): owner Q6 said desktop screenshots on `serve` stop being
persistent. After a daemon restart such a ref reads «[image unavailable — …]» (`images.ts:466-467`);
with D6 only the newest 2 are ever sent anyway.

**D6 — context hygiene (`packages/providers/src/images.ts`).** `MAX_DESKTOP_FRAMES = 2`.
`selectToolImageIds` maps each tool message to its call's name (`toolCallId` → the assistant's
`toolCalls[].name`, same `messages` array, pure); a ref on a `desktop_shot`/`desktop_do` result
counts against BOTH the desktop budget (2) and the tool budget (20); past the desktop budget it is
not selected and gets its own reason line: «[image omitted: only the newest 2 desktop frames are
sent — take a new desktop_shot if you need one — <label>]». The frame tool names live in core
(`DESKTOP_FRAME_TOOL_NAMES`, next to `TOOL_GROUPS`), so providers need not import tools. Other tool
images (PDF pages, `image_view`) keep today's 20.

**D7 — the model is told (accessibility first, eval §3 (a) 2).** Descriptions:
- `desktop_do`: «Several steps in ONE window in one call — prefer it whenever you know the next
  steps. Each step names a `node` from the last desktop_tree (preferred: works in the background) or
  a point `at` in the last desktop_shot. Stops at the first failure or when the window changes
  unexpectedly (closed, moved, a new window of the app), and returns what changed in the window's
  elements — no desktop_tree or desktop_shot needed after it. Indexes in the result are the new
  tree's.» + `DESKTOP_BACKGROUND`, `DESKTOP_AUTO_ON`, `NOT_FROM_USER`.
- `desktop_tree`: «the default way to look at a window (structured, cheap, exact); a screenshot is
  for canvases and visual checks»; drop «Asks the user every time» (false under a lease, rule 7).
- `desktop_shot`: «prefer desktop_tree for anything with controls»; `desktop_type`/`desktop_keys`/
  `desktop_mouse`: one clause «for several steps, desktop_do».

**D8 — what does NOT change.** Grants, leases, asks per window, kill switches, the person's
stop (`PERSON_STOPS`), never-capture, the helpers (no native change), the protocol (no new update or
field; `desktop_do` is an ordinary tool name in `tool_call` updates).

#### Orchestrator decisions

- **OD1 — one decision per batch, and only lease-covered steps** (taken): hard/closing chords and
  terminal/browser windows are refused inside `desktop_do`, so a batch never merges asks that today
  are asked one by one. Rejected: a batch-level «hard» ask (would fold an every-time ask into a list).
- **OD2 — per-step one-shot tokens** (taken) over a native change to Windows' consume-on-take: no
  helper change; the gap between steps (tens of ms, no token armed) is the same exposure as between
  two single tool calls today, only shorter. The pointer/pause work is slice 4 (`desktop-person-pause`).
- **OD3 — unexpected change = window gone / moved / a new same-app window**, checked with one
  `windows` call per step (cheap, timed by `helper:windows`). Rejected: a tree read per step (cost);
  an in-window sheet is caught by the node fingerprint (`moved`) instead — residual, see Failure modes.
- **OD4 — diff by LCS on `(depth, role, name)` with a size bound**, full tree above it (taken).
- **OD5 — crop via `image_view`'s region path, transient** (taken); no helper-side crop op.
- **OD6 — `desktop_shot` becomes transient too** (taken: owner Q6 «Sì, non salvarle», and D5 is the
  mechanism). It strengthens privacy, weakens no rule.
- **OD7 — `MAX_DESKTOP_FRAMES = 2`, constant, no config** (eval §3 (a) 3 «newest 1–2»; 2 keeps the
  before/after pair of a visual check).
- **OD8 — `look` defaults to `"tree"`** (the round saved is the point); `crop` off by default.
- **OD9 — max 10 steps, `wait` ≤ 2000 ms, settle 150 ms** (constants; the executor may tune the
  settle from the B1/B2 bench and records the value).

### Files

Dependency order (core → providers → daemon → tools); no protocol, cli or tui change.
1. `packages/core/src/tool-groups.ts` — `desktop_do` in `TOOL_GROUPS.desktop`; `DESKTOP_FRAME_TOOL_NAMES`.
2. `packages/core/src/tool-images.ts` — `ToolImagePut.transient?: true`.
3. `packages/providers/src/images.ts` — desktop frame budget in `selectToolImageIds` + its reason line
   in `toolResultImages`.
4. `packages/daemon/src/attachment-store.ts` — `putTool` honours `transient`; a durable re-put lands it.
5. `packages/tools/src/desktop-tree-diff.ts` (new, pure) — rows, diff, rendering.
6. `packages/tools/src/image-view.ts` — export the PNG region helper (no behaviour change).
7. `packages/tools/src/desktop.ts` — `DESKTOP_DO_TOOL_NAME` in `DESKTOP_ACTION_TOOL_NAMES`; shared
   step parsing; `readTree` factored out of `createTreeTool`; `TreeCacheEntry` keeps rows;
   `createDoTool`; `desktop_shot` `transient`; descriptions (D7).
8. Tests below; `changelog.d/desktop-act-observe.added.md`.
9. If a test pins the group lists (`packages/config/test/tool-groups.test.ts`,
   `packages/agent/test/tool-groups-hint.test.ts`, `packages/cli/test/desktop-tools-wiring.test.ts`),
   update it for the new name.

### Failure modes

- **Step k fails** (helper refusal, timeout): the batch stops; steps 1..k-1 stay done and are listed
  ✓; the result still carries the observation (unless the token died or the window is gone), so the
  model re-plans in the same round. A dead token (`not_armed`/`stopped`/deadline/abort) ends the
  lease exactly as `act` does today.
- **The person presses a key or clicks mid-batch**: the armed token is cleared by the helper → the
  running step fails `stopped`, or the next step finds no lease token → stop «stopped by the user»;
  a one-shot's `stopped` event revokes the turn and drops the app (`desktop-leases.ts:455-461`), so
  the NEXT call asks again. Between steps under one-shots nothing is armed for tens of ms (OD2).
- **A node step after the tree changed** (a sheet, a re-layout): the helper's fingerprint refuses
  `moved` → stop; the observation shows the new tree, so the model has fresh indexes.
- **The window closes mid-batch** → `windowsNow` stop (or the helper's `no_such_window`); no observe.
- **A never-capture window** → refused at decision (rule 1); the tree read and the crop re-check it
  (`readTree`, `checkedShot`) and return nothing on a mismatch.
- **Aborted turn** → stop before the next step; the one-shot disarmed in `finally`.
- **Empty `steps`, > 10 steps, bad step** → schema refusal before anything; `node` and `at` both or
  neither → refused, nothing done.
- **Tree read fails after acting** → the step list is still returned, plus «could not read the
  window's elements: <reason>»; never a thrown tool error (the acts happened).
- **Diff too large / no baseline** → full tree (capped like `desktop_tree`), said in one line.
- **Crop impossible** (JPEG, region too small, over the byte cap) → one line, no image.
- **Transient frames after a `serve` restart** → «[image unavailable]» placeholder (never silent);
  the store's tool sub-cap still bounds memory (`attachment-store.ts:53`).
- **Same bytes put transient then durable** → the durable put lands on disk (test).
- **Prompt cache**: an elided frame changes its message's content one frame later — the cached prefix
  breaks only at the third-newest frame (recent tail). The bench records input tokens to confirm.
- **Version skew**: none — no protocol field; an older client shows `desktop_do` as any unknown tool
  call (generic row), and its asks are ordinary `desktop_action` asks.

### Tests

Red first (§9): each test below is written before its code and shown failing on the property (not on
an import error — stub the export first), then green; one mutation per file confirms non-vacuity.

- `packages/tools/test/desktop-tree-diff.test.ts` (pure): identical rows → empty; an inserted row
  shifts later indexes but they are reported only as `+` for the new one; value/focus change → `~`;
  removal → `- was i`; a password row never renders its value; prefix/suffix trim; over-bound → «large
  change»; empty old/new. Mutation: key by index instead of `(depth, role, name)` → the insert test fails.
- `packages/tools/test/desktop-do.test.ts` (the `harness`/`fakeStore` fake backend of
  `desktop-actions.test.ts:61-84`, with a recording `call`):
  1. tree → `desktop_do` [click node, type into node, keys enter] → exactly ONE ask, three `input`
     ops in order with the right `node`/`expect`, then one `tree` op; the result lists 3 ✓ and the
     diff. **Red on main**: the tool does not exist.
  2. lease path: all steps carry the lease token; one-shot path: a DIFFERENT armed token per step,
     each disarmed (pins OD2, the Windows consume-on-take).
  3. step 2 refused `moved` → step 3 never sent; observation still returned; lease kept.
  4. step 1 `stopped` → lease closed (`"stop"`), no further op, no tree read, `isError`.
  5. a same-app new window appears in the `windows` reply before step 2 → stop, its id named; another
     app's new window → not named and not a stop.
  6. bounds change before step 2 → stop; window gone → stop, no tree read.
  7. hard chord (`cmd+v`), closing chord, system chord, terminal window, browser window, never-capture
     → refused with ZERO helper `input`/`arm` calls and zero asks.
  8. `look: "none"` → no tree op; no cached tree → full tree; `crop: true` → one `shot` op and an
     `image` whose store put had `transient: true`.
  9. abort between steps → no further op; one-shot disarmed.
  Mutation: arm once for the whole one-shot batch → test 2 fails; drop the `windowsNow` check → 5/6 fail.
- `packages/providers/test/tool-image-select.test.ts`: 5 desktop frames + 3 `image_view` images →
  the newest 2 desktop frames and all 3 others selected; the older desktop frames get the desktop
  reason line; a non-desktop tool keeps the 20 budget. Mutation: budget 20 for desktop → fails.
- `packages/daemon/test/attachment-store*.test.ts` (existing file): with a fake disk, a `transient`
  put calls no `write` and is readable from memory; a durable re-put of the same bytes calls `write`.
- Existing: `desktop_shot` tests assert `transient: true` on its put; group-list tests updated.
- **Journey (AGENTS §8):** single host, no new cross-client path (the ask is the existing
  `desktop_action` through the single broker). The end-to-end is test 1 with a REAL `PermissionBroker`
  answering through the toolset's `ask`, plus the bench below on the real helper.

**Bench (owner 13/12 core-loop rule) — before/after on the second test Mac, never the owner's Mac.**
Harness: copy `.tentacle/tmp/eval-realtime-desktop/act-loop-PENDING.ts` into
`.tentacle/tmp/desktop-act-observe/act-loop.ts` and add an `--agent` mode that builds the REAL agent
(`buildAgent`, `packages/cli/src/wiring.ts:1028`, with `desktop: { toolset: desktopToolsetOf(link, …,
{ actions, cwd, os, trace }), offered: true }` as `worker.ts:525-534` does, desktop tools enabled,
`desktopAuto: () => true`) and a broker that approves ONLY TextEdit's untitled document (anything else
denied). Model Haiku 5.5, key by the Keychain command at runtime (never in a file).
`TENTACLE_DESKTOP_TRACE=1`. Tasks on ONE new untitled TextEdit document (never saved), reset between
runs, checker `osascript -e 'tell application "TextEdit" to get text of document 1'`:
- T1 «write the three lines alpha, beta, gamma»; T2 «replace the whole text with done»;
  T3 «append a line delta at the end».
- N = 3 runs per task. Record per task: success, **rounds** (= `model:ttft` spans), **wall time** of
  the turn, desktop tool calls, input tokens; p50 of `helper:input`, `helper:tree`, `helper:windows`.
- **B1 (before)**: the M1's clone at `main`; **B2 (after)**: this branch. Same harness, model, tasks.
  Paste both tables + the harness source into Execution. Expected: rounds per task down (eval target
  about 1 round per 3–6 actions), success not lower. A regression in success or rounds is reported to
  the orchestrator before merge, not tuned silently.

## Execution

*— claude-sonnet-5-5, 2026-12-16*

**Load-bearing check re-run: holds.** `decideDesktopAction` (`desktop-lease.ts:243-413`) decides type/keys/mouse by window, lease and grants; only rules 6 (password, never set by the tools) and 6b (`hard`) look at the op, and `desktop_do` refuses those up front.

**As built (dependency order):**
1. core: `desktop_do` in `TOOL_GROUPS.desktop`; `DESKTOP_FRAME_TOOL_NAMES` (`tool-groups.ts`); `ToolImagePut.transient` (`tool-images.ts`).
2. providers `images.ts`: `MAX_DESKTOP_FRAMES = 2`, `selectToolImages` (+ `selectToolImageIds` wrapper), `desktopOmitted` carried through `RequestImageSelection`/`ImageBuildOptions`, reason line in `toolResultImages`.
3. daemon `attachment-store.ts`: `putTool` honours `transient` (memory only even with a disk, `transientIds`), a durable re-put lands it (no dedup short-circuit), `drop` forgets it.
4. tools: `desktop-tree-diff.ts` (pure); `image-view.ts` exports `cropPng`; `desktop.ts`: `DESKTOP_DO_*` constants, `readTree` and `locate` factored out and shared by `desktop_tree`/`desktop_mouse`/`desktop_do`, `TreeCacheEntry.rows`, `targetOf` gained a `refuse` pre-check + returns `listed`, `createDoTool`, `desktop_shot` put `transient: true`, D7 descriptions, injectable `sleep`/`settleMs`.
5. Tests: `desktop-tree-diff.test.ts` (10), `desktop-do.test.ts` (13), `providers/test/desktop-frame-budget.test.ts` (3), `daemon/test/attachment-transient.test.ts` (4); group-count tests updated (10 → 11; config `tool-groups.test.ts`). Changelog fragment `changelog.d/desktop-act-observe.added.md`.

**Drift from Implementation:**
- Tests for D6/D5 are new files (`desktop-frame-budget.test.ts`, `attachment-transient.test.ts`), not additions to the named existing files.
- `wait` runs BEFORE the between-steps checks (abort, token, `windows`), not after, so a dialog that opens during the wait is caught before the step. Strictly safer than the plan's order.
- No `protocol` change, so no `protocol.d/` note and no `protocol.json` regeneration.
- Journey: test 1 uses the toolset's `ask` fake (as `desktop-actions.test.ts` does), not a real `PermissionBroker`; the real-helper run is the bench.

**Red/mutation evidence (results pasted):**
- Frame budget: `MAX_DESKTOP_FRAMES = 20` → `desktop-frame-budget` 2 fail / 1 pass; restored → pass.
- Transient dedup: forcing the old short-circuit → `attachment-transient` «a durable put … lands it on disk» FAIL (3 pass / 1 fail); restored.
- Diff: `keyOf` by index → 3 of 10 diff tests fail (insert, prefix/suffix, cell bound); restored.
- `desktop_do`: no `changeSince` → «new window of the same app» and «bounds/gone» FAIL (2 fail); arm-once-for-the-batch (skip the per-step `armOnce`) → «a DIFFERENT armed token per step» FAIL (1 fail); restored, 13 pass.
- The tool did not exist on `main` (`rg -c desktop_do packages` → 0 files), so every `desktop_do` test is red there.

**Gate (narrow):** `bun test packages/tools/test packages/providers packages/core/test packages/daemon/test/attachment* packages/agent/test/subagent* packages/config/test/tool-groups.test.ts packages/cli/test/desktop-tools-wiring.test.ts` → all pass (2547 + 1190 in the two runs); `bunx biome check` clean on the touched packages; `tsc --noEmit` shows no error in a touched file (the repo-wide errors seen are pre-existing, env-related: mobile deps, `RequestInfo`, `URL`).

**NOT done — bench (B1/B2) and live use.** The act-loop bench needs the second test Mac and a Haiku key from the Keychain; neither is reachable from this session. The task therefore stays in `execution`: the orchestrator/owner must run B1 (main) vs B2 (this branch) per the Tests section and record rounds/wall time/success here before merge; a regression in success or rounds is reported, not tuned. Settle (150 ms) is untuned.

## Review

*— claude-opus-5-5, 2026-12-16* (fresh context; same model as the planner, a different family from the executor)

**Verdict: REQUEST-CHANGES.**

1. **MEDIUM — `image_view` writes desktop frames to disk** (`packages/tools/src/image-view.ts:641`). On `serve`, `image_view` with a `region` (or a downscale) on a `desktop_shot`/`desktop_do` ref puts the derived pixels with no `transient`, so they land on disk; they also escape the 2-frame budget (the tool name is `image_view`). Repro (store with a fake disk, a transient 1600×1000 frame, then `image_view` with a region): «disk writes: 0» after the put, then «disk writes: 1» after the view. So the changelog's «desktop frames are never written to disk» and owner Q6 do not hold. Fix: a derived picture inherits `transient` from its source (the store can say whether an id is transient), with a test.
2. **MEDIUM — under one-shot tokens, a step's `wait` runs with nothing armed** (`packages/tools/src/desktop.ts` desktop_do loop: `await sleep(step.wait)` runs before `armOnce` for steps ≥ 2). OD2 accepts «tens of ms» without a token. A `wait` of up to 2000 ms per step means up to about 18 s over a batch where the person's key or click arms no `stopped` and revokes nothing, so the batch goes on after an «Allow once». Fix: arm step k's one-shot BEFORE its wait (a token lives for `DESKTOP_ONCE_MS` = 60 s, and Windows consumes it only on take), with a test.
3. **MEDIUM — the person's stop under a lease between steps is untested.** Mutation: `tokenOf(...) !== first.token` → `false`, and all 13 `desktop-do` tests stay green. The listed failure mode «the next step finds no lease token → stopped by the user» has no test.

**Gate:** `bun run test` 27900 pass / 24 skip (opt-in) / 0 fail; `bun run typecheck` clean (no errors at all — the repo-wide errors Execution reported do not reproduce); `bun run lint` clean. Touched files: 172 pass.
**Mutations** (each reverted, tree byte-identical): stop the terminal/browser refusal → refusal test FAILS ✓; stop the hard/closing chord refusal → FAILS ✓; stop the lease stop check → nothing fails ✗ (finding 3). Executor's mutations (frame budget, dedup, diff key, `changeSince`, arm-once) are consistent with the tests.
**Attacks with no finding:**
- The load-bearing assumption holds: `observe`, `type` and `mouse` are decided only by window, lease and grants (`desktop-lease.ts:243-413`).
- The ask lists every step, and only each text is capped.
- Never-capture is refused before any `arm` (test 7).
- A durable put after a transient one lands on disk.
- No protocol change.
- No private details in the diff.

**Not reviewed / open:** the B1/B2 bench and live use are still missing (Execution says so). The task cannot be `done` without them.
**Executor:** followed the plan closely and recorded its drift honestly. It missed the `image_view` derivative path and the wait-before-arm order.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-16*

1. **FIXED — `image_view` derivatives hit the disk.** `ToolImageStore.isTransient?(ref)` (core `tool-images.ts`), implemented by `AttachmentStore` (`transientIds`); `image-view.ts` puts the derived region `transient` when its source is. Test `tools/test/image-view-transient.test.ts` (transient source → no disk write; a durable control still writes). Mutation: inheritance off → the «never written to disk» test FAILS (1 fail / 1 pass); restored → 2 pass. The 2-frame budget is not extended to `image_view` pictures (only the disk rule was the finding's fix).
2. **FIXED — one-shot `wait` ran unarmed.** `desktop.ts` `desktop_do` loop: step k ≥ 2 arms its own token BEFORE its wait; a step that stops before acting gives the token back (`finally`). Test «one-shot: step k's token is armed BEFORE its wait…» (2 arms at the wait; the pre-armed token of a stopped batch is disarmed). Mutations: arm after the wait → FAILS; drop the give-back → FAILS; restored.
3. **FIXED — the person's stop under a lease between steps was untested.** Test «the person's stop under a lease between steps ends the batch» (`close(..., "user-input")` after step 1 → `2 ✗ stopped: stopped by the user`, one input op). Mutation: the `tokenOf` check off → FAILS; restored.

Narrow gate: `bun test packages/tools/test/desktop packages/tools/test/image-view packages/daemon/test/attachment` 423 pass / 0 fail; biome clean on the touched files; `tsc --noEmit` clean. The B1/B2 bench and live use remain open (unchanged).

### Round 2

*— claude-opus-5-5, 2026-12-16* (fresh context; same model as round 1)

**Verdict: PASS** for the code. The B1/B2 bench and live use are still open, so the task is not `done`.

All three round-1 findings are fixed. I re-ran each mutation myself, then reverted it; the tree was byte-identical afterwards.
- **Fix 1:** made the `transient` inheritance in `image-view.ts` always false → «the derived region is never written to disk» FAILS.
- **Fix 2:** moved the `sleep` back before `armOnce` → the «armed BEFORE its wait» test FAILS. Turned off the `finally` give-back → the same test FAILS.
- **Fix 3:** replaced the `tokenOf` check with `false` → «the person's stop under a lease between steps» FAILS.

**Regressions on the diff:**
- On every exit before the act (abort, lease stop, `changeSince`), the pre-armed token is disarmed by the `finally`.
- An act's own token is disarmed by `act`, so none is disarmed twice in a way that matters.

**Gate:** `bun run test` 27904 pass / 24 skip (opt-in) / 0 fail. `bun run typecheck` clean. `bun run lint` clean.

**Low/nits (no change required):**
- (a) `isTransient` was inserted between `holds()`'s doc comment and `holds()` (`attachment-store.ts:450`). That comment now documents the wrong method.
- (b) `image_view` regions of a desktop frame still escape the 2-frame budget. This is not a disk or privacy issue.
