# feat/scene3d-tui-browser — the 3D scene in the TUI: one row + `^X^O` opens it in the browser

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-10; the pod-origin choice below keeps the AGENTS §7 trust rule, it does not weaken it)
> **Branch:** `feat/scene3d-tui-browser`
> Type: feat · Size: M · Blast: contained · Suited: a weaker model may execute (pure row module + one opener + one chord target); standard in-context Review
> **Changelog:** `changelog.d/scene3d-tui-browser.added.md` — `- **3D scenes in the terminal.** A \`scene3d\` call shows as one row; \`Ctrl+X Ctrl+O\` opens the scene, rotatable, in your browser (offline).`

## Context

*— claude-sonnet-5-5, 2026-12-10*

Slice **S3** of `docs/eval/scene3d.md` (D6), as REPLACED by «Owner decisions — S0
mockups» (2026-12-09): the braille wireframe is out (and the in-TUI rasterizer is
parked, «ci penso»). The owner chose **TUI row A** (`.tentacle/mockups/scene3d/tui.inline.html`,
`browser.inline.html`): ONE line `● Scene <title> · 3D · <n> objects · … · ^X^O open in
browser`. `●`, because `◆` is the sub-agents' glyph; `^X^O`, the existing artifact
chord, because a bare `o` would be typed into the prompt. `^X^O` writes a
self-contained HTML file — the SAME bundled viewer as the phone + the scene JSON,
no network, strict CSP — into tentacle's cache dir (never the workspace) and opens
the default browser. With no browser (ssh/server) the row shows the file path and
«open it on the phone». **The model never writes HTML.**

Built on merged S1 (`packages/core/src/scene3d/`: spec, `validateScene`,
`canonicalSceneJson`, `summarizeScene`) and S2a (the page + its standalone mode,
`packages/core/src/scene3d/page.ts:109-125`, `packages/core/scene3d-viewer/driver.ts:469-539`).
Nothing is forked; no second renderer.

**Colour-blind rule (owner):** nothing is encoded by hue. The row's states are words
(`open in browser` / `saved <path>`), the glyph is always `●`.

**Repro (capability missing)** — 2026-12-10, this branch: `rg -n "scene3d" packages/tui/src`
finds only `render-lines.ts:818-819` (the generic row's title) and
`tool-group-items.ts:55` (`SOLO_NAMES`); `^X^O` (`chord.ts:44` → `App.tsx:2599`
`newestArtifact`) ignores a scene call, so a scene is a generic tool row with no way
to view it. The executor re-runs this before the first edit.

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

### Load-bearing assumption

**The standalone page is already complete: `scene3dPage` bundle + `scene3dStandaloneBlock`
makes a file a browser can draw with nothing else — so this slice writes no renderer
and no HTML of its own, only assembles `CSP prefix + committed page + data block`.**
Proof: the committed page is the phone's asset (`SCENE3D_RENDERER_PATH`,
`page.ts:15`), the driver reads the block by `SCENE3D_STANDALONE_ID` on load
(`driver.ts:484-500`, listener at `:537-539`), and the block escapes `<` so data can
never close its element (`page.ts:122-125`). The CSP prefix is `artifactCsp({network:false})`
(`artifact-csp.ts:56-58`) as the file's FIRST bytes — the rule `wrapArtifactBytes`
already follows (`artifact-open.ts:196-208`). Cheapest proof before building the rest:
a scratch script in `.tentacle/tmp/scene3d-tui-browser/` writes the assembled file for
the S2a balcony scene; the executor opens it once in a real browser (see Tests, T6 —
the one thing no gate can show).

### Preconditions

- **A scene row is the tool call's own args** (`ToolItem.args`, `state.ts:157-163`); no
  artifact, no wire, no protocol change (eval D5; `scene3d-core.md` load-bearing
  assumption). Hence **no `protocol.d/` note, no `PROTOCOL_VERSION` edit**.
- The tool is registered and offered (`packages/cli/src/wiring.ts`, 3 hits) — S2a.
- `scene3d` already has its own row: `SOLO_NAMES` (`tool-group-items.ts:55`), title
  from `args.title` (`render-lines.ts:818-821`). Chart/diagram rows draw in the row's
  place from `toolLines` (`render-lines.ts:1050-1062`, `chartRow` `:931-966`): the
  scene row follows that seam (a `sceneRow` beside `chartRow`/`diagramRow`).
- `validateScene(raw, {mode:"client"})` re-validates pod-forgeable args
  (`validate.ts:76-`; a `v` > 1 returns `reason:"newer"`, `:100-106`).
- `^X^O` today = `newestArtifact(items)` → `runArtifact` (`chord.ts:25,44`;
  `App.tsx:2599-2605`); the artifact opener writes to a per-process `0700` temp dir
  removed at exit and spawns the OS opener with no shell, quiet stdio (`os-open.ts:226-247`,
  `launch` `:155-216`). SSH detection precedent: `createLinkOpener().ssh`
  (`os-open.ts:259-262`). WSL/win32 handling lives in `launch` — reuse it, never copy.
- Cache-dir rule precedent: `$XDG_CACHE_HOME` (absolute only) else `~/.cache`, then
  `tentacle/…` (`packages/agent/src/tool-output.ts:154-175`).
- **Pod origin (AGENTS §7):** a pod can forge the args. The file contains only OUR
  bundle + data that this client re-validated and re-serialised; the page re-validates
  again (`page.ts:12-13`). Still, opening a browser on the laptop for pod-supplied
  data is gated like the artifact opener (`artifact-open.ts:14-17`, `confirmText`
  `:132-148`): decided below.
- Embedding the page in the compiled binary: precedent `with { type: "text" }`
  (`packages/cli/src/browser-extension-assets.ts:1-20`, `packages/config/src/builtin-skills.ts:15`).

### Design

**Pure module `packages/tui/src/scene3d-row.ts`** (AGENTS §7: logic out of `.tsx`):

- `sceneRowView(tool: {args, status}) → SceneRowView | undefined` — parse args JSON,
  `validateScene(…, {mode:"client"})`; `undefined` (⇒ the generic row, never a crash)
  for a running/queued call, bad JSON, invalid, `newer`. On ok: `{ title, objects,
  variants, size }` from `summarizeScene` (`summary.ts:30-52`) — never re-count.
- `sceneRowLine(view, cols, state) → string` — the ONE line. English (the TUI's
  language; the mockup is English; eval D7's Italian TUI caption is superseded by
  the owner's mockup): `● Scene <title> · 3D · <n> object(s) · <v> variants · 4.2 × 1.3 × 2.6 m · ^X^O open in browser`.
  Fitting to `cols` drops, in order: size, variants, then truncates the title with `…`;
  the hint segment and `3D` stay as long as `cols ≥ 24`; below that only `● Scene <title>`.
  `state` = `{ kind: "idle" }` | `{ kind: "saved", path }` → the hint becomes
  `saved <path> · open it on the phone` (path shown last, never truncated mid-path:
  title shrinks first; if the path still does not fit it wraps onto a 2nd row, so the
  path is always copyable). Singular `1 object`.
- `newestOpenable(items) → {kind:"artifact", meta} | {kind:"scene", callId, args} | undefined`
  — by **transcript position** across both kinds (the later row wins); within
  artifacts keep `newestArtifact`'s `createdAt` rule (call it, don't re-implement).
  A scene counts only if `sceneRowView` is defined. `^X^O` thus opens "the newest
  thing you can open".
- `sceneHtml(input: {page: string, scene: string, locale: "en", background: string}) → string`:
  `artifactCsp({network:false}) + page(with the data block inserted before </body>)`;
  `scene` = `canonicalSceneJson(spec)` of the VALIDATED spec (never the raw args),
  `variant: null`, `words:{reset:"Reset view"}`. Refuses (throws) a page without the
  `scene3dPageInfo` header — a wrong asset never reaches a browser.
- `sceneFileName(canonicalJson, page) → "scene-<16 hex>.html"`: sha256 of
  `scene3dPageStamp(page) + canonicalJson` — OUR name, never the title/id; the same
  scene + build → the same file (idempotent re-open).

**Page asset** `packages/tui/src/scene3d-page.ts`: `import page from
"../../../apps/mobile/assets/scene3d/renderer.html" with { type: "text" }` and
`export const SCENE3D_PAGE: string`. Bun types an `.html` import as an HTML bundle, so
if tsc complains, cast through `unknown` with a runtime `typeof === "string"` guard
and a test that the string starts with the page header. This is what the compiled
binary carries; nothing is read from `apps/` at run time. (~610 KB, eval measured
`js=610531 B`; the binary already inlines assets this way.)

**Opener** — extend `os-open.ts` (the only module that spawns/writes): 
`createSceneOpener(over)` returning `{ write(name, html): Promise<string>; open(path):
Promise<void>; browserAvailable(): boolean }`.
- `write`: dir = `<cache root>/tentacle/scene3d/` (absolute `XDG_CACHE_HOME`, else
  `<home>/.cache`; if neither is writable, fall back to the artifact opener's
  per-process temp dir — never the cwd/workspace; a relative base is ignored),
  `mkdir` mode `0700`, file mode `0600`, name must match `^scene-[0-9a-f]{16}\.html$`
  (last guard, like `PLAN_FILE_RE`, `os-open.ts:131`). Prunes to the newest 20 files of
  that dir after a write (bounded cache; best-effort, errors swallowed — never blocks
  the open). Returns the path.
- `open`: `launch(deps, {file})` — the same single-argv, no-shell, quiet-stdio spawn
  (AGENTS §7 "never write raw to the terminal"); errors keep their `code`.
- `browserAvailable()`: false when `SSH_CONNECTION`/`SSH_TTY` is set, or on linux
  non-WSL with neither `DISPLAY` nor `WAYLAND_DISPLAY`; true on darwin/win32/WSL.
  A spawn failure (`ENOENT`, non-zero exit) is treated the same as "no browser".

**App wiring** (`App.tsx`, the chord target at `:2599` and `runArtifact` area `:2363`):
- `openNewestArtifact` → `newestOpenable(items)`; `artifact` keeps today's path
  byte-for-byte; `scene` → `runScene(callId, args)`.
- `runScene`: pure decision first (`sceneOpenStep(origin, available)` in
  `scene3d-row.ts`: `confirm` for `pod`, else `open`/`save-only`). **Pod origin ⇒ a
  y/N confirm, not remembered**, reusing the artifact confirm line's slot; text:
  `Open "<title>" (3D scene from the pod) in your browser? tentacle's own viewer · no network · not remembered (y/N)`.
  Local ⇒ write + open. No browser ⇒ write only, record `{callId → path}` in App state
  and push one `info` notice with the path.
- `RenderOptions` gains `sceneSaved?: ReadonlyMap<string, string>` (callId → path),
  consumed by `sceneRow` in `render-lines.ts` → `sceneRowLine(…, {kind:"saved"})`.
  Memo key includes the path (the layout runs every frame, `render-lines.ts:973`).
- A failed write/open → `pushNotice(warning(…))` through the existing
  `artifactOpenError`-style one-liner (never a stack); the row stays idle.
- Mouse: a click on the scene row keeps the generic header behaviour (expand);
  only the chord opens. (No new mouse path.)

#### Orchestrator decisions

1. **Pod origin ⇒ confirm (y/N, not remembered)** — *recommended, chosen.* Eval D4
   said «pod origin ⇒ confirm»; D5 said «no ask» (nothing is requested of the laptop
   by the pod). The stricter one costs one line of UI, matches the artifact opener,
   and cannot weaken the §7 rule «every pod-requested laptop effect is gated on the
   laptop». Rejected: no ask (relies on the re-validation alone).
2. **File lives in the cache dir, not the per-process temp dir** — *chosen*, as the
   owner decided («tentacle's cache dir»): the path stays valid after the TUI quits
   (the ssh/phone case needs a path that is still there). Bounded by prune-20.
3. **Language: English** row text (mockup A), not eval D7's Italian caption.
4. **`^X^O` picks by transcript position** across artifacts and scenes — *chosen*;
   rejected: scenes only when no artifact exists (a surprising "older thing opens").
5. **Phone viewer's default locale stays untouched**: the standalone block says
   `locale:"en"`, `words.reset:"Reset view"` (the page already defaults to English,
   `driver.ts:497-498`).

### Files

In dependency order (no protocol/daemon/client change):
1. `packages/tui/src/scene3d-page.ts` — the embedded page (new).
2. `packages/tui/src/scene3d-row.ts` — pure: `sceneRowView`, `sceneRowLine`,
   `newestOpenable`, `sceneOpenStep`, `sceneHtml`, `sceneFileName` (new).
3. `packages/tui/src/os-open.ts` — `createSceneOpener`, `browserAvailable`,
   cache-dir resolution (+ `exit`-free: nothing removed at exit).
4. `packages/tui/src/render-lines.ts` — `sceneRow` beside `chartRow`/`diagramRow`
   (`:1050-1062`), `RenderOptions.sceneSaved`.
5. `packages/tui/src/App.tsx` — chord target, `runScene`, saved-path state, confirm
   reuse (extend the confirm state; do not fork it).
6. `packages/cli/src/…` — only where `createArtifactOpener()` is injected into
   `startTui` (find with `rg createArtifactOpener packages/cli/src`): inject the scene
   opener alongside. (Absent seam ⇒ the existing `NO_ARTIFACT_OPENER` style notice.)
7. Tests (below), `changelog.d/scene3d-tui-browser.added.md`.
8. Docs: `docs/eval/scene3d.md` D6 row S3 → «shipped: row + browser open».

### Failure modes

- **Invalid / newer / forged args:** `sceneRowView` → `undefined` → the generic tool
  row (with the tool's own result text); `^X^O` skips it. Never a throw in the layout.
- **Running/queued call:** generic spinner row; not openable until settled.
- **Narrow terminal:** the line degrades by the drop order; ≥ 1 col never crashes;
  path wrap guarantees the path is whole.
- **No browser (ssh, bare server, `xdg-open` missing, WSL interop off):** file is
  written, the row shows `saved <path> · open it on the phone`, one notice with the
  same path; no spawn is attempted when `browserAvailable()` is false, and one that
  fails converges to the same state.
- **Cache dir unwritable / read-only HOME:** fall back to the per-process temp dir;
  if that fails, a warning notice and the row stays idle — never the workspace.
- **Two scenes / a re-open:** names are content hashes ⇒ idempotent; prune keeps 20.
- **Pod origin:** confirm every time; declined ⇒ nothing written or spawned.
- **Wrong/old page asset:** `sceneHtml` throws on a missing header ⇒ a warning notice,
  no file.
- **Hostile text** (title with ANSI/newlines/`<`/`../`): the row strips control chars
  (reuse the existing row sanitiser used for titles), the title never reaches a path
  (`sceneFileName` is hash-only) and the data block escapes `<` (`page.ts:124`).
- **Concurrent ^X^O twice:** two writes of the same bytes to the same name — harmless
  (`flag:"w"`, same content); second spawn opens a second tab (accepted).
- **Resume / reload:** rows are rebuilt from the log's tool calls, so the row
  reappears; `sceneSaved` (an in-memory hint) does not — the row shows `idle` again,
  which is true (the file may still exist; `^X^O` rewrites it).

### Tests

(`ink-testing-library`, SGR stripped by the harness; pure first. Match `chart-lines.test.ts` /
`artifact-open.test.ts` / `os-open.test.ts` style; the opener tests use the injected
`OsOpenDeps` fakes — fake spawner, fake `writeFile`/`mkdtemp` — no real I/O.)

- **T1 `scene3d-row.test.ts` (pure, red first):** valid args → `sceneRowView` fields
  equal `summarizeScene`'s (objects/variants/size); each of running, bad JSON, invalid,
  `v:2` (`newer`) → `undefined`. `sceneRowLine` at widths 120/80/50/30/24/10: exact
  strings, never longer than `cols`, drop order size → variants → title…, `1 object`
  singular, `●` first, the hint present at ≥ 24, **no ANSI/hue-only encoding** (plain
  text assertions). `saved` state: path whole on its own row.
- **T2 `newestOpenable`:** scene after artifact → scene; artifact after scene →
  artifact; two artifacts keep the `createdAt` tie rule; invalid scene ignored;
  empty → `undefined` (the existing `NO_ARTIFACT_IN_TRANSCRIPT` notice).
- **T3 `sceneHtml`:** starts with the exact `artifactCsp({network:false})` bytes;
  contains the page header, exactly one `application/json` block with id
  `tentacle-scene3d`, `<` escaped (a title `</script><script>alert(1)`), the scene
  inside is the CANONICAL JSON of the validated spec (an unknown extra key in the args
  is gone); no `http://`/`https://` URL, no `<link>`/`<img>`/`@import` introduced by
  us; throws on a page with no header.
- **T4 `sceneFileName`:** matches `^scene-[0-9a-f]{16}\.html$`; same input → same
  name; a title with `../x` or a different page stamp → a different, still-safe name.
- **T5 `createSceneOpener` (os-open.test.ts, fakes):** writes under the cache root,
  modes `0700`/`0600`, never under `cwd`; relative `XDG_CACHE_HOME` ignored; unwritable
  → temp fallback; a name outside the regex is refused before any write; prune keeps
  the newest 20; `open` = ONE argv spawn, no shell, `QUIET_STDIO` (macOS `open`, linux
  `xdg-open`, WSL `explorer.exe` through the same `launch`); `browserAvailable` false
  for `SSH_CONNECTION`/`SSH_TTY`/no display, true on darwin; spawn `ENOENT` ⇒ the
  caller's "no browser" path.
- **T6 App-level (`app.test.tsx` pattern, a scene tool call in the transcript):**
  (a) `^X^O` with a local scene → the fake opener got exactly one `write` + one `open`;
  (b) no browser → row now reads `saved <path> · open it on the phone` and a notice;
  (c) **pod origin** → the confirm line is shown, nothing is written until `y`, `n`/
  esc writes nothing, and the confirm is not remembered (a second `^X^O` asks again);
  (d) artifact present + older scene → `^X^O` still opens the artifact exactly as
  before (regression for the existing chord).
- **Manual (the one thing no gate shows):** open the written file for the S2a balcony
  scene in a real browser once — drawn, rotates, variants chips, no network request
  (devtools) — record the result in Execution. Unverified by the gate until then.
- **Red/green + mutation (§9):** T1–T6 are written first and fail on current `main`
  (modules absent / chord ignores scenes). Mutations the executor must run and revert:
  drop the CSP prefix (T3 fails); use the title in the file name (T4); write into
  `cwd` (T5); skip the pod confirm (T6c); look only at artifacts in the chord (T6d).
- Gate: `bun test packages/tui/test/scene3d-row.test.ts` per slice, then `bun run check`
  (lint baseline clean; `tsc` incl. the `.html` text import).

## Execution

*— claude-sonnet-5-5, 2026-12-10* (resumed after a stopped DeepSeek run; its working-tree edits were reviewed and kept)

As built, in plan order: `scene3d-page.ts` (+ `scene3d-assets.d.ts` for the `.html` text import), `scene3d-row.ts` (`sceneRowView`, `sceneRowLine`, `newestOpenable`, `sceneOpenStep`, `sceneHtml`, `sceneFileName`, plus `scenePayload`, `sceneOpenError`, `NO_SCENE_OPENER`), `os-open.ts` (`createSceneOpener`), `render-lines.ts` (`sceneRow`, `RenderOptions.sceneSaved`, row-cache key), `App.tsx` (`runScene`, shared confirm slot `OpenConfirm`, `sceneSaved` state, chord → `newestOpenable`), `run.tsx` (injects `createSceneOpener()`), `chord.ts` (comment), changelog fragment, eval D6 row S3.

Drift: the opener is injected in `packages/tui/src/run.tsx` (not `packages/cli`); the added helpers above. No protocol change ⇒ no `protocol.d/` note.

Tests: `scene3d-row.test.ts` (T1–T4), `os-open.test.ts` (T5), `app-scene3d.test.tsx` (T6a–d). `bun test` of those + `app.test.tsx`: 217 pass, 0 fail; `biome check packages/tui` clean.

Mutations (each applied, run on the three scene files, reverted; all caught):
- M1 drop CSP prefix → 3 fail (T3 ×2, T6a)
- M2 title/JSON in file name → 4 fail (T4 ×3, T6a)
- M3 write under cwd → 3 fail (T5 ×3)
- M4 skip pod confirm → 2 fail (T6c, `sceneOpenStep`)
- M5 chord ignores scenes → 4 fail (T6a/b/c, T2)

Not run here: whole-repo typecheck/lint/full suite (the orchestrator's gate). Manual T6 (open the written file for the balcony scene in a real browser: drawn, rotates, chips, no network) is **unverified** — needs a person with a browser. Red-on-main for T1–T6 holds trivially (modules absent on main).

### Fix round 1

*— Claude Code agent 2.1.332, 2026-12-10* (the harness exposes no model id; executor of round 1)

Two repo scans failed deterministically on this branch; both reproduced first, on the
committed tree, before any edit (`bun test` of the two files):

```
packages/tui/test/notice-wording.test.ts:93
+ "packages/tui/src/App.tsx:2452 Couldn't open the scene: this build can't draw its spec."
+ "packages/tui/src/App.tsx:2487 Scene saved to ${path} — the browser didn't open: ${why.slice(0, 160)}"
+ "packages/tui/src/App.tsx:2496 Scene saved to ${path} — open it on the phone."
packages/tui/test/theme-no-stray.test.ts:54
+ "scene3d-row.ts:39: export const SCENE_BACKGROUND = \"#111111\";"
```

Fixes (docs/eval/notices-audit.md §3):
- `theme.ts:338` — `SCENE_PAGE_BACKGROUND = "#111111"` now lives in the one file
  allowed to name a colour (the TUI token table; `CHART_PALETTE`/`MASCOT` precedent).
  It is the BROWSER page's background, not a terminal token, so it is a module
  constant, not a `Tokens` key; `scene3d-row.ts` no longer exports it and
  `App.tsx:54,2463` reads it from theme.
- `App.tsx:2452` — «Couldn't open the scene · this build can't draw its spec» (rule 5
  shape: «Couldn't <verb> · <reason>», no full stop).
- `App.tsx:2488` — «Couldn't open the browser · the scene is saved at <path> · <why>»
  (replaces the em dash and the `saved… didn't open` pair; still converges to
  `saved <path>`, and the path is kept).
- `App.tsx:2498` — «Scene saved to <path> · open it on the phone».
- `scene3d-row.ts:292` — `sceneOpenError` also joins with «·», rule 5, same defect
  class (the scan does not flag it; changed for consistency).

Mutations (each applied, run, restored byte-identical — sha256 `86380eb9…4933`):
- M6 put `background: "#111111"` back in `App.tsx` → `theme-no-stray` fails
  (`App.tsx:2463: background: "#111111"`), 6 pass / 1 fail.
- M7 put the em dash and full stop back on the saved notice → `notice-wording` fails
  (`App.tsx:2498 Scene saved to ${path} — open it on the phone.`), 5 pass / 1 fail.

Verification: `notice-wording`, `theme-no-stray`, `theme`, `scene3d-row`,
`app-scene3d`, `os-open`, `render-lines`, `app.test.tsx` → 386 pass, 0 fail;
`biome check` on the three changed files clean. `tsc -p packages/tui` reports only
the pre-existing `@tentacle/protocol` path-mapping errors (every file, not just
these); the whole-repo gate is the orchestrator's.

## Review

*— (not started)*

### Review round 1

*— claude-opus-5-5, 2026-12-10* (fresh context; a different model family from the executor's)

**Verdict: PASS (APPROVE-WITH-NITS).** No HIGH/MEDIUM findings.

- Gate (touched files): `scene3d-row`, `os-open`, `app-scene3d`, `app` tests: 217 pass, 0 fail. `bun run lint` is clean and `bun run typecheck` is clean. The full suite and the mobile e2e were not run (the diff touches no mobile code).
- Mutation: `sceneOpenStep` with the pod confirm disabled → 2 fail; reverted, tree byte-identical.
- Premises: the standalone page and block, the CSP prefix as the first bytes, the `0700`/`0600` modes, and the no-shell `launch` all hold in the code. Privacy grep of the diff: no IPs, user names, or key paths.
- Attacks tried: (1) a forged pod scene → the confirm every time, not remembered, nothing written before `y`; (2) invalid, newer, or running args → the generic row, skipped by the chord; (3) a hostile title → sanitized, and the file name is hash-only; (4) no browser or an open failure → converges to `saved <path>`; (5) prune-20 never removes the file just written (it has the newest mtime).
- Nits (LOW): the pod confirm says «in your browser» even when no browser is available (it then saves only); a pod `y` with no `sceneOpener` gives a notice after the prompt; an overwrite does not re-apply mode `0600`. Manual browser check T6 is still unverified.
- Executor: stayed in scope and followed the plan.

### Round 2

*— claude-opus-5-5, 2026-12-10*

**Verdict: PASS.** The diff (`612cd794`) fixes two repo-scan failures: notice wording and the stray colour moved into `theme.ts`. Behaviour is unchanged.
- Gate: scene3d/os-open/theme-no-stray tests 99 pass, `notice-wording` 6 pass, 0 fail; lint and typecheck clean.
- Mutation: `SCENE_PAGE_BACKGROUND` changed to `#111112` → no test fails (tests pass the background in explicitly, so the App-level value is unpinned) — LOW. Reverted, tree clean.
- Round 1 nits (confirm text with no browser, mode `0600` on overwrite, pod `y` with no opener) were not addressed; they are LOW and still stand. The new notice strings have no test asserting them (the repo scan only checks their shape) — LOW.
