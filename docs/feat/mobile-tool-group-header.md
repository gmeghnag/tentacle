# feat/mobile-tool-group-header — phone: «❯ Ran …» exists from the first call, only the running step under it

> **Status:** implementation (APPROVED — orchestrator, owner-delegated details)
> **Branch:** `feat/mobile-tool-group-header`
> **Size:** M · **Blast:** contained · **Suited:** a weaker model may execute; standard Review + simulator shots
> **Changelog:** `changelog.d/mobile-tool-group-header.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-07*

Owner, 07/12: «appena si passa alla prima tool call/comando va creato il gruppo
❯ Ran N …, che si aggiorna man mano che sotto scorrono comandi/tool», and «come
terminal: appena finiscono tutti rimane solo il gruppo». Phone only; the TUI is
unchanged. This replaces the V1 slot rule of `docs/feat/mobile-tool-group-live.md`
(merged fc0fbba3), where the `❯ Ran …` row appears only once the slot closes.

**Spec:** `.tentacle/mockups/mobile-tool-group-header/final.inline.html` (the 7
moments, ON/OFF, lone call, expanded) and `setting.inline.html` (placement S1),
in the main checkout. Later owner changes win over the mockup text:

1. The live dot sits BESIDE the intent, on the intent line, not centred between
   the intent and the `$` line. The command line has no dot.
2. ONE switch: «Show commands» leaves Beta, REPLACES «Compact shell rows», is ON
   by default, and applies to the live step AND the expanded group. It lives in
   Settings, not in the session sheet. (The mockup note saying the two switches
   do not touch is superseded.)

**Rule:** header from the first call, counts update live. Under it ONLY the step
in progress: intent line (blinking dot + elapsed) or «Thinking»; for a described
shell command, a second line `$ …` (mono, grey, one line, ellipsis) when the
switch is on. Finished steps vanish from under it at once; the counts and the
expanded `⌄` list keep them. At turn end only the closed group remains.
Permission wait as today. Errors in words (`· 1 error`, `exit N`).

**Repro** (2026-12-07, `.tentacle/tmp/mobile-tool-group-header/repro.test.ts`).
The worktree has no mobile deps, so it imports the main checkout's
`apps/mobile/src` (the branch point, no code change on this branch):

```ts
import { test } from "bun:test";
import { groupCellView, stepLayout } from "../../../apps/mobile/src/tool-steps.ts";
import type { Row } from "../../../apps/mobile/src/transcript-rows.ts";

const tool = (key: string, status: "ok" | "running" | "error"): Row =>
  ({ kind: "tool", key, id: key, name: "shell", args: '{"command":"x","description":"d"}', status, at: 1 }) as unknown as Row;

test("repro", () => {
  const show = (label: string, rows: Row[]) => {
    const layout = stepLayout(rows, true);
    const out = [...layout.cells].map(([k, c]) =>
      c.kind === "group" || c.kind === "member"
        ? [k, c.kind, groupCellView(c, false).header?.kind ?? null]
        : [k, c.kind],
    );
    console.log(label, JSON.stringify(out), "tail:", layout.tail !== null);
  };
  show("A first call running:", [tool("a", "running")]);
  show("B call done, thinking:", [tool("a", "ok")]);
  show("C failed then running:", [tool("a", "error"), tool("b", "running")]);
});
```

```
A first call running: [["a","group","live"]] tail: false
B call done, thinking: [["a","group",null]] tail: true
C failed then running: [["a","step"],["b","group","live"]] tail: false
```

A: no header while the step runs. B: no header while it thinks. C: a failed call
stays on screen outside the group, and no count includes it.

## Implementation

*— claude-sonnet-5-5, 2026-12-07* — **APPROVED** (orchestrator, owner-delegated;
no AGENTS §7 trust rule is touched: display only)

### Load-bearing assumption

**A header-only anchor cell leaves the «Thinking» footer directly under the
header, and the layout already carries the live counts in every phase.**

- `groupCells` sets `summary: groupSummary(g)` on the anchor whatever the phase
  (`apps/mobile/src/tool-steps.ts:605`). Core counts the running call too
  (`packages/core/src/tool-run-groups.ts` `summarize`). Only `groupCellView`
  (`tool-steps.ts:639`) hides the summary while the group is live.
- An open group is the tail run of a running turn (`toolRunGroups`: `flush(running)`
  last). After its anchor come only members, reasoning and merged reset calls,
  and none of them draws while collapsed. So the footer (`TailPane.tsx`) stays
  the «Thinking» slot, unthreaded (`slotThinking`), and is not moved into the
  list (fluidity-s4).

### Preconditions

- The rule is pure: `stepLayout` / `groupCellView` / `stepRowView`
  (`tool-steps.ts:284`, `:639`, `:809`). `GroupRows` / `GroupLiveRow` only draw
  (`TranscriptRow.tsx:797`, `:855`) (§7).
- The phone makes a failed or denied call `solo` (`groupInputOf`,
  `tool-steps.ts:449-471`, from `docs/feat/tui-group-step-preview.md`). The TUI
  has its own adapter (`packages/tui/src/tool-group-items.ts`), so dropping the
  clause on the phone cannot change TUI frames.
- `compact` hides the `$` row except on error/denied
  (`packages/core/src/shell-intent.ts` `shellRowParts`). `stepRowView` takes it
  as its 5th argument and draws `subline` = `$ <first line>` (`tool-steps.ts:838`).
  `StepNode` draws it as one ellipsized mono grey line.
- The switch is stored as `{v:1, compactShell}`, default `{compactShell: true}`
  (`apps/mobile/src/shell-rows-store.ts:21-24`, `:81-87`). Only a user pick
  writes it. Its row is in Beta (`SettingsScreen.tsx:636-653`). It reaches the
  cells through `SessionScreen` → `CellData.compactShell`
  (`transcript-cell.ts:38`, `:85`, `:124`, `:215`) and `openOutputSteps`
  (`output-sticky.ts:84`).
- Every step node sits at `NODE_Y = size.touch / 2` (`step-rail.ts:21`), used by
  `up`, `down` and `nodeBox` (`StepNode.tsx` styles). With a `$` line the two
  text rows are centred in the touch target, so `NODE_Y` falls between them. At
  default type the intent's middle is 13 pt and the node is at 22 pt.

### Orchestrator decisions

1. **Failed and denied calls join the group** (phone only). The approved mockup
   says so («il telefono lo tiene dentro e lo conta, · 1 error»; moment 2: the
   failed command is already gone from under the header). This reverses the
   phone half of tui-group-step-preview and of fix/e2e-group-row-flows. The TUI
   keeps failures outside.
2. **A waiting call is not counted and has no `$` line** (mockup moments 4/4·;
   the command is in the ask sheet). If it is the first call, there is no header
   until it is answered (never `Ran` with zero calls).
3. **Switch OFF = today's compact behaviour**: no `$` on running, queued or ok
   steps. A failed or denied step still shows `$ …` (+ `exit N`) in the expanded
   list, because errors are said in words.
4. **Unchanged by the switch:** a shell call with no description (its command IS
   its one line) and a background job's launch row (`launchJobStepView` never
   followed the old switch).
5. **Stored bytes unchanged, in-memory name inverted.** `ShellRowsSettings`
   becomes `{ showCommands: boolean }`, default `true`. The store reads
   `showCommands = !compactShell` and writes `{v:1, compactShell: !showCommands}`.
   An explicit earlier pick keeps its meaning, no migration is needed, and a
   fresh install gets ON.
6. **Wording and placement.** Settings, a section «Shell commands» between
   Diagrams and Beta; row title «Show commands», detail «Shell steps also show
   their $ command, while they run and in the opened list.» (the mockup's «…
   while they run» is now too narrow). testID `settings-show-commands`; the
   error banner keeps `shell-rows-error`.
7. **The dot is on the intent line for every two-line step** (live, expanded
   list, job launch), so the rail has one rule and a node does not jump when a
   step finishes.

### Design

**D1 — grouping (`tool-steps.ts` `groupInputOf`).** Remove the
`row.status === "error" || row.status === "denied"` clauses from `solo`. Blocks,
`agent_task` and the asked call stay solo.

**D2 — the view (`groupCellView`).** `GroupCellView` becomes:

```ts
{ header: { text: string; expanded: boolean } | null; // every anchor, never a member
  live: ToolRow | null; // anchor && collapsed && phase === "tool" → cell.current
  step; lead; } // as today
```

| anchor, collapsed | header | under it |
| --- | --- | --- |
| `"tool"` | `❯ Ran …` | the current step (`live`) |
| `"thinking"` | `❯ Ran …` | nothing from the cell: the footer «Thinking» |
| `null` | `❯ Ran …` | nothing |

Expanded is as today: `⌄`, then the list; the running step is its own member row.

**D3 — component (`GroupRows`).** Draw `header`, then `live` through
`GroupLiveRow` (lone thread, tap toggles the group, testID `tool-<id>-<status>`),
then `lead` and `step`. No new styles unless the shots show a gap that differs
from the mockup.

**D4 — the waiting row (`stepRowView`).** Pass `compact || waiting` to
`shellRowParts`.

**D5 — the switch.** Rename `compactShell` → `showCommands` through store →
`App.tsx` → `SettingsScreen` → `SessionScreen` (default `true`) → `CellData` /
`CellEnv` / `sameCellData` → `StepProps`. At the two `stepRowView` call sites and
in `openOutputSteps`, `compact = !showCommands`. An absent prop must read as ON
(`showCommands !== false`), not as today's `=== true`. Move the row per decision
6. The TUI config key `beta.compactShell` is not touched.

**D6 — the dot (`step-rail.ts`).** Add `nodeY(fontScale, subline: boolean)`:
`false` → `NODE_Y`; `true` → the intent row's middle,
`max(0, (touch − title − mono) / 2) + title / 2`, with the same capped scale as
`branchGeometry`. `branchGeometry.top = nodeY(fontScale, true)`; the end stays on
the `$` line's middle (height 19.5 at default type). `StepNode` applies that y to
`up.height`, `down.top` and `nodeBox.top` (`y − 7`).

### Files

1. `apps/mobile/src/tool-steps.ts` — D1, D2, D4; update the doc comments.
2. `apps/mobile/src/step-rail.ts` — D6.
3. `apps/mobile/src/shell-rows-store.ts`, `shell-rows-expo.ts` (comment) — D5.
4. `apps/mobile/src/transcript-cell.ts`, `output-sticky.ts` (caller only) — D5.
5. `apps/mobile/src/screens/transcript/TranscriptRow.tsx`, `TranscriptCell.tsx`,
   `screens/SessionScreen.tsx`, `screens/SettingsScreen.tsx`, `App.tsx` — D3, D5.
6. `apps/mobile/src/ui/StepNode.tsx` — D6.
7. `apps/mobile/e2e/flows/` `08b`, `08c`, `27`, `29`, `36`, `38`, `_runrow-turn`,
   `53`; `e2e/run.ts` comments; `e2e/README.md` row 53.
8. `changelog.d/mobile-tool-group-header.changed.md`:
   `- **Phone tool groups.** «❯ Ran …» now appears with the first call and counts up while only the running step shows under it; failed calls are counted inside; «Show commands» (Settings, on by default) replaces «Compact shell rows».`
9. `tools/mockup-kit/generated/` only if the gate reports drift
   (`bun run mockup-kit`).

### Failure modes

- **Turn stopped or disconnected with a call unsettled:** `running` false →
  `phase: null` → closed summary, as today.
- **Parallel calls:** one live row, core's `current`; the others are in the counts.
- **Ask on a later call:** the earlier calls show `❯ Ran …` (plus their live step
  if one still runs), then the waiting row. Answered → one group again, with the
  same `group:<first key>`, so the expanded state holds.
- **Text between calls:** it closes the group; the next call opens a new header.
- **A turn with no tool:** no header; «Thinking», then text.
- **Unreadable or newer stored record:** reads ON, never overwritten
  (`ShellRowsPreserved`, unchanged).
- **A memoised cell after a switch flip:** `showCommands` must be in
  `sameCellData` and the `cellEnv` deps, else rows keep the old `$` line.
- **Large Dynamic Type:** `nodeY` and the branch use the same capped scale; the
  branch stays taller than `BRANCH_TURN`.
- **Resume / resync:** same pure projection from rows; nothing new is stored.

### Tests

Run `bun install --frozen-lockfile` first (the worktree has no mobile deps).
Write each test, show it RED on the unchanged source, then implement.

- `tool-steps.test.ts`
  - Collapsed anchor has a header in `"tool"`, `"thinking"` and `null`; `live` is
    set only in `"tool"`; a member draws nothing.
  - A lone running call → `Ran 1 command` + `live`.
  - A finished call followed by a running one: `live` is the running one only.
  - `[ok, error, running]` is ONE group, `Ran 3 commands · 1 error`; the same for
    `denied`.
  - A lone failed last call while running: group `"thinking"`, `tail.up === false`.
  - Asked first call: no group cell, a `waiting` step; with the switch ON the
    waiting view's `subline` is null.
  - Rewrite the tests that pin the old rule (failed ⇒ solo; thinking ⇒ header
    null; `header.kind === "live"`). Do not weaken the others.
- `step-rail.test.ts`: `nodeY(s, true)` is the intent row's middle at 0.82, 1,
  1.4 and the cap; `nodeY(s, false) === NODE_Y`; branch height 19.5 at scale 1
  and its end unchanged.
- `step-rail-render.test.ts`: `StepNode` uses `nodeY` for the thread and the node.
- `shell-rows-store.test.ts`: default `showCommands: true`; stored
  `compactShell:true` → `false`, `false` → `true`; the written bytes are inverted;
  a newer record is preserved.
- `settings-beta.test.ts`: `settings-show-commands`, `value={shellRows.showCommands}`,
  placed before `title="Beta"`; no `beta-compact-shell`, no «Compact shell rows».
- `transcript-cell.test.ts`: flipping `showCommands` breaks cell equality.
- e2e flows (red on the unchanged app, green after; `--only` each):
  - `53`: while it thinks `group-group:.*` is VISIBLE and no `tool-mocked-.*` is;
    closed summary gains the failed call (`Ran 6 tools · 2 commands · 1 error`;
    confirm the counts against `mock-model.ts` `TOOLGROUP_PROMPT`); `-error` is
    visible only after the tap.
  - `29`: at the footer moment the header is visible and neither `-error` nor
    `-ok` is; the error step is reached after opening the group.
  - `08b` / `08c`: `… · 1 error, collapsed`; tap; then `-error` / `-denied`.
  - `38` + `_runrow-turn`: while running, `group-group:.*` is
    `Ran 1 command, collapsed` with the running step under it; switch id
    `settings-show-commands`, default checked; second phase `38-commands-off`.
  - `36`: new switch id. `27`: wait for the text `Ran 1 tool · 1 command.*`
    instead of any group id (a header now exists before the calls end).
  - If the simulator cannot run in the chain, say so under Execution as
    unverified.

Mutations: restore the error/denied `solo` (the one-group test goes red); return
`header: null` for `"thinking"` (red); return `NODE_Y` from `nodeY` (red).

**Simulator shots before done** (402 pt): moments 1, 2, 3, 4·, 5, 6, switch OFF,
the Settings row; check the dot sits beside the intent and the header-to-step
spacing against the mockup.

## Execution

*— claude-sonnet-5-5, 2026-12-07*

**Load-bearing check re-run** (after `bun install --frozen-lockfile`; worktree had
no deps): the Repro printed exactly the plan's three lines, A `[["a","group","live"]]`,
B `[["a","group",null]] tail: true`, C `[["a","step"],["b","group","live"]]`.

**As built, in order**

- **D1** `tool-steps.ts:468` — `solo` keeps blocks, `agent_task` and the asked
  call; the error/denied clauses are gone.
- **D2** `tool-steps.ts:641-678` — `GroupCellView` is
  `{ header: {text, expanded} | null, live: ToolRow | null, step, lead }`; the
  anchor always has a header, `live` only while collapsed and `phase === "tool"`.
- **D3** `TranscriptRow.tsx` `GroupRows` — draws the header, then `live` through
  `GroupLiveRow`, then `lead`/`step`.
- **D4** `stepRowView` passes `compact || waiting` to `shellRowParts`.
- **D5** `compactShell` → `showCommands` through the store (`showCommands =
  !compactShell` on read, inverse on write, default `true`), `App.tsx`,
  `SettingsScreen` (new «Shell commands» section before Beta, title «Show
  commands», testID `settings-show-commands`), `SessionScreen` (default `true`;
  `compact = !showCommands` for `openOutputSteps`), `CellData`/`CellEnv`/
  `sameCellData`, `StepProps` (`showCommands !== false` = ON).
- **D6** `step-rail.ts` `nodeY(fontScale, subline)` (NODE_Y one-line, intent-row
  middle with a `$` line, capped scale); `branchGeometry.top = nodeY(…, true)`
  so the branch height is 19.5 pt at scale 1; `StepNode` applies `y` to the up
  thread, down thread and node box.
- **e2e** flows `08b`, `08c`, `27`, `29`, `36`, `38` + `_runrow-turn`, `53`,
  `e2e/run.ts` comments, `README.md` row 53.
- `changelog.d/mobile-tool-group-header.changed.md` written.

**Drift:** none from the Implementation. Two small extra edits: the stale
`groupCells` comment (`tool-steps.ts:518`) and the store/App doc comments
(`shell-rows-store.ts:5,11`, `App.tsx:3030`) that still named the old switch.
`08b`/`08c` assert `Ran 1 tool · 1 error` (the ask tool is `fs_write`, not a
shell row — checked against `mock-model.ts`).

**Mutations (all red, then restored)**

- error/denied back in `solo` → 4 tool-steps tests fail.
- `header: null` for `"thinking"` → the phase/slot tests fail.
- `nodeY` returns `NODE_Y` always → 3 step-rail tests fail.
- store inverse dropped (`showCommands: r.compactShell`) → 2 store tests fail.

**e2e (red before green)** — simulator `0B43D716…`, `--only` the seven flows.

- Green (this branch): `GATE PASS — 7 passed, 0 failed, 0 known-bug, 0
  quarantined (of 7; 951 s)` (08b, 08c, 27, 29, 36, 38, 53).
- Red (the same tree with D1/D2 mutated back to the base behaviour, since a
  checkout to the base commit is not allowed here): `53-tool-group FAIL`,
  `GATE FAIL — 0 passed, 1 failed … (of 1; 91 s)`.

**Unverified:** the visual dot/spacing check against the mockup — the shots were
produced (`53-tool-group-*`, `38-commands-off-*`, `36-default-settings-shell-*`)
but this agent has no image viewer; the owner can look at them. Everything else
was covered by unit tests + the simulator gate.

## Review

*— (reviewer)*

**Verdict: APPROVE-WITH-NITS**

- Gate parts re-run: `bun test apps/mobile` 6668 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean.
- Mutation: error back in `solo` → `tool-steps.test.ts` 4 fail (80 pass); reverted, tree clean.
- Privacy grep over the diff: no owner IP, user name, host or key path.
- Attacks tried: memoised cell after a switch flip (`showCommands` is in `sameCellData` and the `cellEnv` deps: holds); absent prop reads ON (`=== false`: holds); stored bytes inverted once (store tests: holds).
- Nit (low): Settings footnote and row subtitle carry the same sentence (`SettingsScreen.tsx` Shell commands section).
- Not re-run: the simulator gate (Execution reports 7/7 green, red on 53 with D1/D2 mutated); visual dot/spacing unverified by the executor.
- Same model family as the executor (claude-sonnet-5-5 → claude-opus-5-5, fresh context).

*— claude-opus-5-5, 2026-12-07*
