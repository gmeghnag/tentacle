# feat/web-v2-rail — The web transcript on the phone's step rail

> **Status:** implementation (APPROVED 2026-12-10, owner delegated the details)
> **Branch:** `feat/web-v2-rail`
> **Type:** feat · **Size:** M · **Blast:** contained (apps/web only; the phone's pure modules are imported unchanged) · **Suited:** Opus; standard in-context Review (no §7 invariant touched)
> **Changelog:** `changelog.d/web-v2-rail.changed.md` — «The web transcript shows tool steps on the phone's rail: grouped runs that expand, a live ∴ and shimmer on Thinking, Reduce Motion respected.»

## Context

*— claude-sonnet-5-5, 2026-12-10*

The web transcript (`apps/web/src/screens/Session.tsx:176`) still draws the modern-shell look: each tool is a bordered `<details>` box with a glyph (`transcript/Rows.tsx:95-118`), runs of ≥ 2 are a `<details class="tool-group">` summarised «Ran N tools» (`tool-groups.ts:13-62`), and a reasoning row is a grey line «∴ Thought · 12 s» (`Session.tsx:188-199`). The live turn is a static «◌ Running» (`Session.tsx:225-227`). The phone draws the same rows as a thread: a rail, a node per step, an intent row with a `$ command` branch line, a group header «Ran 2 commands · 1 error», a breathing ∴ and a shimmering «Thinking».

Owner chose **variant A** of `.tentacle/mockups/web-v2/` (10/12 21:00; reference `A.inline.html`, rail CSS at `:3488-3668`). Two later owner rulings (10/12) are binding:

1. **Chevron gap.** In the mockup the group header's chevron is too close to «Ran 2 commands · 1 error» (screenshot 20:58). Give the disclosure glyph a proper gap, match the phone's group header spacing, and align it on the rail.
2. **Error node = colour + word, as on the phone, for now — NO ✕ shape.** This supersedes the task's earlier «✕» line. The mockup's `.wv-node-x` (`A.inline.html:3534`) is therefore NOT ported. The owner is colour-blind, so the failure is always also a word: `exit 125` at the end of the `$` line, or «· failed» in the trailing (`tool-steps.ts:759-773`, `:878-883`), and «1 error» in the group header.

Out of scope: inline charts/diagrams/images (`feat/web-inline-visuals`). Builds on `feat/web-modern-shell` and `fix/web-tools-left` (merged).

**Repro (feat = capability missing):** run the web build, open a session with a turn of ≥ 2 shell calls, one failing, then a thinking phase. Observed on current branch: boxed rows «● Bash …», group «Ran 3 tools · 1 error» in a box, static «◌ Running», no rail, no animation. (Screenshots of before/after go in Execution.)

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

### Load-bearing assumption

**The web can render the phone's own projection instead of re-deriving it.** The web already imports the phone's pure modules unchanged — `tool-steps.ts` (`web/src/scene3d-web.ts:20`, `thought-view.ts:6`), `theme.ts` (`scene3d-web.ts:19`), `tool-summary.ts` (`transcript/Rows.tsx:2`), `transcript-rows.ts` — so `stepLayout`, `groupCellView`, `stepRowView`, `thoughtRowView` (`tool-steps.ts:284`, `:640`, `:809`, `:1094`), `step-rail.ts` (imports only `theme.ts`, `step-rail.ts:21`), `step-blink.ts` (imports `motion.ts` and a type from `thinking-motion.ts`) and `thinking-motion.ts` (imports `clock.ts`, `theme-beta.ts` → `theme.ts`) are reachable from the web bundle with no change. `motion.ts` is documented «Pure: no React, no imports» (`motion.ts:5`). The executor's FIRST step: a 10-line `bun test` importing all of them from `apps/web/test/` and `bun run typecheck` — if any pulls `react-native`, STOP and fix the plan (the fallback is a type-only seam, not a copy).

### Preconditions

- `stepLayout(rows, running, isBlock, askedCallId)` returns per-row-key `StepCell`s (`hidden | step | group | member | groupThought | thought | context`, each with a `ThreadPos {up, down}` for the rail line: `tool-steps.ts:38-114`) and the live `tail` (`:139-150`). The phone passes `minRun: 1`, so a lone call groups too (`:304-306`); the web adopts that (the web's own `groupRows` ≥ 2 rule goes away).
- `isBlock` is the web's `isWebBlockRow` (`scene3d-web.ts:47`): charts/scenes/artifacts end a run and are absent from `cells` (`tool-steps.ts:277-283`), so they keep rendering through `TranscriptTool` untouched.
- `groupCellView(cell, open)` yields the header `{text, expanded}`, the live step under a collapsed header, the open list and the lead thought (`:640-657`); open state is a list of ids with `toggleOpen`/`isOpen` (`:713-719`).
- The phone's group header: one `❯` (`chevron.ts` `CHEVRON_BOX.group` = 12, `chevronTurn("group", open)` = 0°/90° + lift 3.5), `gap: 4` to the text, row padding `space.inset` (`screens/transcript/TranscriptRow.tsx:28,873-899,1468-1469`).
- No-reasoning-text rule (`docs/fix/web-hide-reasoning.md`, `thought-view.ts:1-5`): `stepLayout` folds reasoning text into a step as `thought` (`StepNodeCell.thought`, `tool-steps.ts:43-53`); the web must pass it nowhere visible. Only `ms` is ever shown.
- Nothing here touches protocol, persistence, broker or transport: web renders what `web-session` already gives (`t.rows`, `t.turn`, `view.asks`). No `protocol.d/` note.

### Design

Pure modules decide, components render (AGENTS §7); every number comes from the phone's modules, never re-typed.

1. **Projection** — new pure `apps/web/src/step-view.ts`: `railItems(rows, running, isBlock, open: readonly string[], askedCallId?)` → ordered items `{kind:"step"|"groupHeader"|"thought"|"context"|"row", …}` built from `stepLayout` + `groupCellView` + `stepRowView(row, null, true, …)` + `thoughtRowView` + `thinkingLabel(since)`. It passes `thought = null` into `stepRowView` (never the text). It replaces `tool-groups.ts` (`groupRows`/`groupWords`, deleted with its test). Group text is the phone's `summary` («Ran 2 commands · 1 error»).
2. **Rail geometry** — new pure `apps/web/src/rail-vars.ts`: `railVars(subline: boolean)` → CSS custom properties (`--rail-gutter` = `GUTTER`, `--rail-ny` = `nodeY(1, subline)`, branch top/height = `branchGeometry(1)`, `--rail-turn` = `BRANCH_TURN`, `--rail-reach` = `BRANCH_REACH`), set inline on each step. Browser type scale is 1, so the phone's pt numbers are CSS px. The CSS only consumes the variables (the mockup's `.wv-up/.wv-down/.wv-branch`, `A.inline.html:3502-3528`, minus `.wv-node-x`). Line colour `--c-sep`.
3. **Node looks** — `runningDotLook(reduce)` / `thoughtLook(live)` (`step-blink.ts`): running = filled accent dot that blinks; finished = dot in the tone; thought-done = ring in `--c-thought`; thinking-live = filled accent. Failure: the dot keeps the phone's error tone (red) and the WORD is always present (`exitSuffix`, `failedWords`, header «1 error»). No ✕.
4. **Motion** — new pure `apps/web/src/motion-css.ts`: `motionCss(): string` generates `@keyframes` from the phone's curves — `breatheCurve(0..2)` + `BREATHE_MS`, `STEP_BLINK_CURVE` + `STEP_BLINK_LOOP_MS`, `shimmerSweep` + `SHIMMER_MS` — so the curve is the app's and cannot drift; rendered once as a `<style>` by `App`. `phaseDelay(now, loopMs)` returns `-(now % loopMs)` ms, applied as `animation-delay` so every running dot shares ONE blink phase (the phone's one-clock rule, `step-blink.ts:3-7`). Live clock: a 1 s tick hook feeding `thinkingLabel(ms)` (`thinking-motion.ts:110`), tabular figures. The shimmer is a gradient `background-clip: text` on «Thinking» and on a running step's intent (`StepRowView.shimmer`, `tool-steps.ts:756`).
5. **Reduce Motion** — `usePrefersReducedMotion()` (matchMedia + change listener) feeds `thinkingLook(reduce)` / `runningDotLook(reduce)`, so the pure modules decide `animate`; CSS `@media (prefers-reduced-motion: reduce)` also forces `animation: none` (belt and braces). Static = solid accent ∴, plain `--c-sec` word, steady dot (`thinking-motion.ts:117-127`).
6. **Group header & chevron** — a real `<button aria-expanded>` (not `<details>`), the open ids kept in `Session` state via `toggleOpen`/`isOpen`; the phone's `phase` opens the live group. ONE `❯` turned by `chevronTurn("group", open)` (CSS `rotate`, 150 ms, none under Reduce Motion). **Owner fix:** the chevron box is `--rail-gutter` (10 px) wide with the glyph centred, and the box is centred ON the rail line (rail x = `--m-step-up-left` 4.5 + ½ line = 5 px, so box left 0), so glyph and rail share one axis; the gap to the text is `GROUP_HEAD_GAP` = 10 px (the phone: 4 pt gap + glyph left-aligned in a 12 pt box ⇒ ≈ 8 pt of air; the mockup's ≈ 3 px is the bug). The constant lives in `rail-vars.ts` and is pinned by a test; the executor confirms by screenshot that the air is ≥ 8 px at 1440/800, light and dark.
7. **Step body** — tap a step: the command lines, result and (for diffs) the existing `DiffBody` (`Rows.tsx:111-115`). `stepRowView(..., full=true)` (the web has the room); a view with `file` set falls back to today's `DiffBody`/`<pre>` (the phone's `FileBody` is not ported — debt). `<button aria-expanded>`, a11y label = `StepRowView.a11yLabel`.
8. **Permission wait** — if `view.asks` carries the call id, pass it as `askedCallId` so the step shows the phone's «waiting for you» ring (no clock, no blink); verify the field in `web-asks.ts` at execution, else pass `undefined` and note it.

#### Orchestrator decisions (all picked by the planner; owner delegated)

- **Group threshold:** the phone's `minRun: 1` (a lone call is a group too). *Rejected:* keeping the web's ≥ 2 — two grammars for one rail.
- **Open state:** React state in `Session` + phone's `toggleOpen`; a live group is open (phone `phase`). *Rejected:* `<details>` (no control over the chevron box/gap, no shared projection).
- **Keyframes:** generated from the phone's curves at runtime (`motionCss`). *Rejected:* hand-copied CSS keyframes (drift) and a build-time codegen (a new tool for ~40 lines).
- **Error node:** colour + word only (owner 10/12). A ✕ shape stays a possible later step if the owner asks.
- **Variant A only;** B/C mockups are not built.
- None of these weakens an AGENTS §7 trust rule ⇒ approved.

### Files

Dependency order (all under `apps/web/`, nothing in `apps/mobile` or `packages/`):

1. `src/rail-vars.ts` (new, pure) · `src/motion-css.ts` (new, pure) · `src/step-view.ts` (new, pure; replaces `src/tool-groups.ts`, deleted).
2. `src/thought-view.ts` — reuse `thoughtLook`/`thoughtRowView` for the orphan thought node (or fold into `step-view.ts` and delete).
3. `src/transcript/Rail.tsx` (new: `StepRow`, `GroupHeader`, `ThinkingRow`, `Node`; renders the view-models only) · `src/transcript/Rows.tsx` (remove `ToolGroup`/`ToolDetails` boxes; keep `ToolRow` only if still used by blocks).
4. `src/screens/Session.tsx:176-227` — iterate the projection; the `◌ Running` footer becomes `ThinkingRow` from `tail`; open-ids state; `askedCallId`.
5. `src/styles.css` — rail, node, branch, header, shimmer/breathe classes (consume the variables; delete `.tool-group*`, `.tone-error .glyph` box styles where replaced); the generated keyframes arrive by `<style>`.
6. `src/strings.ts` — drop `TONE_WORDS` glyph use only where replaced (keep the words).
7. Tests (below) · `changelog.d/web-v2-rail.changed.md` · screenshots under `docs/feat/web-v2-rail/` (1440 and 800 px, light and dark).

### Failure modes

- **Empty / one row:** a single finished call = a group header with a count of 1, rail without up/down on its ends (`ThreadPos`). A turn with only text draws no rail.
- **Streaming:** rows grow at the tail; group key = first member's key (stable, `tool-groups.ts:28`'s rule kept by `stepLayout`'s `groupKey`) so open state survives; a run that closes (text arrives) keeps its open ids.
- **Running → error / denied / queued:** every status has its word (`running`, `queued`, `denied`, `failed`/`exit N`); never colour alone.
- **Reasoning text:** never rendered (test greps the DOM for a canary string in `ReasoningRow.text`, and `StepNodeCell.thought`).
- **Reload / reconnect:** projection is a pure function of rows, so a reload re-derives the same rail; `ms` absent → «Thought» with no clock (`thoughtRowView`).
- **Reduce Motion toggled live:** the hook re-renders; animations drop at once.
- **Narrow width (800 px):** command line truncates with ellipsis, the trailing is never cut (the phone's rule); no horizontal scroll.
- **Tab in background:** CSS animations pause by themselves; the clock re-syncs from `since` on return.
- **Scroll-follow:** row heights change on open/close; `follow-dom.ts` measures after layout — a test with the existing follow fakes is not added, the executor checks by hand once (live use).
- **Version skew / protocol:** none — no wire change.

### Tests

Red before green (§9): each test is first shown failing against the current tree (missing module or old DOM), then green; mutations noted.

- `test/rail-vars.test.ts` — `railVars(true/false)` equals `nodeY`/`branchGeometry`/`GUTTER`/`BRANCH_TURN` of `step-rail.ts`; `GROUP_HEAD_GAP ≥ 8` and the chevron box = `GUTTER` (the owner's gap fix). Mutation: change `GROUP_HEAD_GAP` to 3 → red.
- `test/motion-css.test.ts` — the generated keyframes contain the phone's `breatheCurve` samples and `STEP_BLINK_CURVE` stops; durations equal `BREATHE_MS`/`SHIMMER_MS`/`STEP_BLINK_LOOP_MS`; `phaseDelay` is `-(now % loop)` and equal for two dots sampled at one `now`. Mutation: perturb one curve point → red.
- `test/step-view.test.ts` — rows (user, assistant, 3 tool calls with one `error` and an `exit 125`, a reasoning row with a canary text, a chart block) → items: header «Ran 3 commands · 1 error», the error step has the word `exit 125`, no item contains the canary, the chart is a plain row and ends the run, `open` list expands the members; `minRun: 1` lone call = header «Ran 1 command».
- `test/rail-render.test.tsx` (the `modern-shell-render.test.ts` pattern, server render): rail elements with `data-stack` on a described shell step; header `aria-expanded` flips; the error step shows its word and NO `✕`; with `reduceMotion` true no element carries an animation class/`data-animate`, with false the running dot and Thinking do; ∴ has three dots.
- `test/tokens.test.ts` stays green (palette mirror).
- **Core user journey** (AGENTS §8; web is the one client, daemon faked at its real boundary with `web-session`'s existing fakes, `test/web-session.test.ts` pattern): «who: the user on the web sends a prompt → the daemon streams thinking, a described shell call (running), its failure, then text → the web shows, in order: Thinking row with clock → running step (blink + shimmer) → error step with its word, header «Ran 1 command · 1 error» → the answer». Cross-cutting rules named: **permission routing** (an ask for the running call shows the `waiting` ring and leaves broker routing untouched — only if the ask carries the call id, else asserted as a plain `asks` row), **reasoning-text privacy**, **reload convergence** (re-project the final rows = the same DOM). No forward-compat/auto-accept interaction (no protocol change). RED before the feature (old DOM has boxes, no rail), kept running afterwards; non-vacuous by mutation (break `isWebBlockRow` wiring or drop `thought = null` → red).
- Full `bun run check` before done; lint baseline clean.
- Live use (before `done`): browser screenshots 1440/800 × light/dark of a real session recorded in Execution; the owner's check on the chevron gap against the 20:58 screenshot.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

**Load-bearing check: PASSED.** `apps/web/test/phone-modules.test.ts` imports `tool-steps`, `step-rail`, `step-blink`, `thinking-motion` from the web graph: green, and `tsc -p apps/web` is clean. Environment note: the worktree needed a full `bun install --frozen-lockfile` (CI's `--filter '!@tentacle/mobile'` leaves `apps/mobile` without its `@tentacle/core` link, so even the existing `thought-view` test failed to resolve before it).

**As built** (all under `apps/web/`):
- `src/rail-vars.ts`, `src/motion-css.ts`, `src/step-view.ts` (new, pure) · `src/transcript/Rail.tsx`, `use-reduce-motion.ts` (new) · `Session.tsx` iterates `RailTranscript`; `App.tsx` renders `motionCss()` once as `<style>`; `styles.css` rail CSS (the `.tool-group*` rules are gone); `Rows.tsx` loses `ToolGroup`.
- Deleted `tool-groups.ts`, `thought-view.ts` and their tests (replaced by `step-view`).
- Tests: `rail-vars`, `motion-css`, `step-view`, `rail-render` (markup + the core user journey on the real `SessionHost` fake with a gated, failing, described `shell` call and the phone answering the ask), `phone-modules`. `test/support/daemon.ts` gained a `shell` tool, `release()`, `reasoning`, `shellCall`.
- Changelog fragment `changelog.d/web-v2-rail.changed.md` was already there; kept.

**Drift from Implementation:**
1. `breatheCurve` lives in `thinking-motion.ts`, not `motion.ts` (plan said motion) — import fixed.
2. Group open key is the phone's `groupKey` = `group:<first row key>`, and step bodies use a SECOND open set (row keys): one set would collide, a group's key being its first member's.
3. The phone's collapsed header shows the live step under it, it does not auto-open (the plan's «phase opens the live group» was wrong): `groupCellView` followed as is.
4. Header words stay «Ran 1 command» while a call runs (phone: mobile-tool-group-header D2).
5. **Step 8 (permission ring): fallback taken.** `AskRow.id` is a request UUID, not the call id (journey run: ask id ≠ call id `c1`), so `askedCallId` is `undefined`; the ask stays the plain `AskWaiting` row. Adding a call id to the web's asks is a follow-up.
6. Tick: no new hook; the session's existing 1 s `now` feeds the clocks. Blink phase is taken from the wall clock when the dot mounts (`phaseDelay(Date.now(), …)`), not per render.
7. The mockup's ✕ is not ported (owner 10/12): error = red dot + words (`exit 125` on the `$` line, `failed`, «1 error»).

**Red before green — honest note:** the new unit tests were written against modules that did not exist yet, so their red-before-code state is an import failure, not an assertion; the property-level evidence is the mutations below. The journey is red on the pre-feature tree by construction (old DOM: boxed `<details>` «Ran N tools», static `◌ Running`, no rail).

**Mutations (each shown red, then reverted):**
- `GROUP_HEAD_GAP` 10 → 3: `rail-vars` red (`Expected >= 8, Received 3`).
- `STEP_BLINK_CURVE` input 0.499 → 0.4 (phone file, reverted): `motion-css` red.
- `runningDotLook(reduce)` → `(false)` in `Rail.tsx`: `rail-render` Reduce Motion test red.
- `isBlock` replaced by `() => false` in `railItems`: `step-view` chart test and `scene3d-web` OD9 test red.
- Orphan thought label set from the reasoning text: `step-view` «only its duration» red.

**Gate (narrow, per the owner's budget):** `bun test apps/web/test` 189 pass / 0 fail; `tsc --noEmit -p apps/web` clean; `biome check apps/web` clean. The full gate is the orchestrator's.

**Unverified / debt:**
- **Live use not done:** no browser in this environment, so no screenshots (1440/800 × light/dark) and no check of the chevron air against the 20:58 screenshot (CSS: box 10 px on the rail axis, gap 10 px). The task stays in `execution` until the owner (or a run with a browser) checks it; also scroll-follow when a group opens.
- The phone's `FileBody` is not ported (file steps fall back to `DiffBody` / the plain result).
- A live shimmer's bright band uses `--c-accent`; the look vs the mockup is unchecked by eye.

## Review

*— (empty)*


## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; different model family from the executor, Sonnet)

**Verdict: APPROVE-WITH-NITS (pass).** Gate (narrow, apps/web): `bun test apps/web/test` 189 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Web-only diff, so no mobile e2e run. No privacy hits (no IP, user, host or key path in the diff).

Findings (none HIGH/MEDIUM):
1. LOW `apps/web/src/step-view.ts:90` — mutation: pass the canary as `stepRowView`'s `thought` argument (with `thoughtFirst` left default). `step-view` and `rail-render` stay green (16/16), so the canary tests do not pin the `null`. Rail.tsx renders no field that carries the thought, so there is no leak today, but a future render of such a field would not be caught.
2. LOW — Live use (screenshots at 1440/800, light/dark; chevron gap by eye) is not done, as Execution says. The task stays in `execution` until it is done.

Attacks tried: the privacy mutation above (survives, see 1); rendering of reasoning rows (`renderRow` returns null for `reasoning` and `context`; the rail owns them); open-set collision between group keys and step keys (two sets, no collision); ask-ring fallback (`askedCallId` undefined, plain ask row; consistent with drift 5); lone call as a group (`minRun: 1`).

Executor: honest about red-before-green, drifts and unverified live use.
