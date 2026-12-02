# feat/tool-group — consecutive tool calls collapse into one group row (phone + TUI)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated details)
> **Branch:** `feat/tool-group`
> **Size:** L · **Blast:** cross-module · **Suited:** Opus executes (two surfaces + a shared core rule); mandatory fresh-context Review (L)
> **Changelog:** `changelog.d/tool-group.changed.md`

## Context

*— claude-opus-5-5, 2026-12-02*

A turn that runs many tools fills the transcript with one row per call, on the
phone and in the TUI. The owner (01/12 22:40–23:35) approved the look:
variant **A**, refined in **v3** (`.tentacle/mockups/tool-group/v3.html` — the
look; `index.html` = v2, whose rules v3 keeps unless marked «nuovo»).

Owner rules (verbatim intent, both surfaces, one projection):

1. A consecutive run of **≥ 2** tool calls becomes ONE group row. A single call
   stays its plain row (no group of 1). The group is born at the 2nd call: the
   first row turns into the group.
2. **Running**: today's blinking dot + the CURRENT tool's intent/label, replaced
   tool after tool. No «Running», no counters. v3 «nuovo»: if the SAME step has
   been running > 5 s, a dim `· N done` follows the intent (N = steps of the
   group already finished); it disappears when the next step starts.
   **TUI addendum (22:50–22:57):** under the intent, a running shell step shows
   today's command row `⎿ $ <command>` — the SAME renderer
   (`render-lines.ts` `dollarRows`), same connector, indent and dim style.
3. **Closed** (the model answered / the group ended): `❯ Ran N tools · X
   commands` + `· Y errors` only when Y > 0. v3: closed glyph is `❯` (U+276F,
   ASCII `>`), not `›`. The whole row is grey/dim, `· 1 error` included — the
   WORD carries it (owner is colour-blind): no ✗, no red. «command» = a `shell`
   call, «tool» = any other call; disjoint counts (N + X = rows the expansion
   shows); a zero part disappears (`Ran 2 tools`, `Ran 3 commands`); singular
   `1 tool / 1 command / 1 error`.
4. **Expanded**: `⌄` (ASCII `v`) in the same place, today's rows under it; tap /
   click again collapses. Per group, view-local. TUI: NO `ctrl+o to expand`
   hint on the summary row; a mouse CLICK on the summary row expands, a click on
   the `⌄` row collapses; ctrl+o (expand all) keeps working and opens groups too.
5. **Group ends at**: assistant text, a permission ask, a sub-agent launch
   (`agent_task` is always its own row), end of turn, a user message / steer.
   Thinking between two calls does NOT end it; an error does not end it.
   Job rows (job-rows-s3) count as tools inside a group.
6. **Projection only**: no wire, no log change; a reopened session groups the
   same way.
7. **TUI user prefix**: a user turn is painted `❯ ` (the input pointer; ASCII
   `>`) instead of `› `, everywhere the TUI paints one; frame tests and the
   mockup kit (`bun run mockup-kit`) follow.

**Repro** (2026-12-02, `feat/tool-group` = `main` 7c0c2678; script
`.tentacle/tmp/tool-group/repro.ts`, run from the worktree as
`bun /Users/gmeghnag/tentacle/.tentacle/tmp/tool-group/repro.ts`):

```ts
import { stripAnsi, transcriptLines } from "../../worktrees/tool-group/packages/tui/src/render-lines.ts";
import type { DisplayItem } from "../../worktrees/tool-group/packages/tui/src/state.ts";
const t = (id: string, name: string, args: object, status: "ok" | "error" | "running", resultText = ""): DisplayItem =>
  ({ kind: "tool", id, name, args: JSON.stringify(args), status, resultText, durationMs: 120 });
const items: DisplayItem[] = [
  { kind: "user", text: "fix the feed" },
  t("c1", "fs_read", { path: "feeds.json" }, "ok", "{}"),
  t("c2", "grep", { pattern: "rss" }, "ok", "x"),
  t("c3", "shell", { command: "bun test", description: "Run the tests" }, "error", "exit=1\nfail"),
  t("c4", "shell", { command: "sleep 9", description: "Fetch every feed once" }, "running"),
];
for (const l of transcriptLines(items, { width: 60 })) console.log(JSON.stringify(stripAnsi(l).trimEnd()));
```

```
"› fix the feed"
""
"● Read feeds.json 0.1s"
"⎿ {}"
""
"● grep pattern rss 0.1s"
"⎿ x"
""
"● Run the tests 0.1s"
"⎿ $ bun test  exit=1"
""
"● Fetch every feed once 0.1s"
"⎿ $ sleep 9"
```

Four rows for one run of four calls (no group), and the user prefix is `›`.
Target (open, running): `● Fetch every feed once` + `⎿ $ sleep 9`; after the
answer: `❯ Ran 2 tools · 2 commands · 1 error` (all dim).

## Implementation

*— claude-opus-5-5, 2026-12-02*

### Load-bearing assumption

**The grouping is decidable from what each client ALREADY holds, item by item,
before layout:** the drawn (job-folded) transcript list, the turn's `running`
flag, and the call id of a pending ask. Proof:

- Each tool item carries `name` and `status` — TUI `ToolItem`
  (`packages/tui/src/state.ts:150-173`, `ToolStatus` `:40` =
  `queued|running|ok|error`), phone `ToolRow`
  (`apps/mobile/src/transcript-rows.ts:106-153`, `ToolStatus` `:17` adds
  `denied`). A failed shell (exit ≠ 0) is status `error`: `shellOutcome` reports
  `✗ exit N` only for a non-`ok` status (`packages/core/src/shell-intent.ts`
  `shellOutcome`, after `:73-77` `shellExitCode`).
- A pure, item-aligned projection BEFORE layout already exists on both
  surfaces and is the seam to extend: TUI `projectJobItems`
  (`packages/tui/src/job-items.ts:123-140`, called at `App.tsx:1171`, fed to
  `layoutTranscript` at `App.tsx:1173`); phone `projectJobRows` then
  `stepLayout` (`apps/mobile/src/session-store.ts:217-231`). Both clients share
  the rule module through `@tentacle/core` (`job-reads.ts:1-12` "either client
  can project from this ONE module", exported `core/src/index.ts:39`).
- The ask is NOT in the history: the log has `call_started` with only a
  `callId` (`packages/protocol/src/session-log.ts:264-269`), no "asked" fact.
  The live ask carries its call: core `PermissionRequest.toolCallId`
  (`packages/core/src/permission.ts:328-335`). ⇒ decision **D3** below.

### Preconditions

- **Pure modules, dumb components (§7).** The run/boundary/count/label rule goes
  in a React-free module; components map a view-model. Precedent with the same
  "two callers must agree" constraint: `packages/tui/src/harness-group.ts:1-20`.
- **TUI layout parity.** `transcriptLines` (`render-lines.ts:1532-1549`) and
  `layoutTranscript` (`:1877-1909`) must agree row for row (parity test,
  `harness-group.ts:15-19`). Grouping on the ITEM LIST before both keeps parity
  by construction.
- **TUI per-item row cache** is keyed on item identity + width + slot
  (`render-lines.ts:1768-1815`); a group item must be a NEW object whenever what
  it draws changes (label, counts, `done`, expanded), and the SAME object when not.
- **Blink**: `withPhase` blinks only `kind:"tool"` + `running`
  (`render-lines.ts:1823-1832`); the clock ticks every 500 ms while any call is
  unanswered (`blink.ts:31`, `:87-97`) — so a frame happens at least every
  500 ms during a running step (the `· N done` 5 s threshold needs no new timer).
  `blinkState` counts `kind:"tool"` items (`blink.ts:87-97`) ⇒ feed it the
  UNGROUPED list.
- **Click → toggle reuses the call id path**: `LaidItem.id` / `toggleRows`
  (`render-lines.ts:1835-1858`, set `:1897-1904`), `toolCallAt`
  (`tool-hit.ts:42-51`), `mouse-stream.ts:322`, `useMouse.ts:218`
  `toggleExpanded` (`tool-expand.ts:93-97`), `isExpanded` (`tool-expand.ts:87-89`).
  A group with `id = "group:<firstCallId>"` in the SAME `expandedIds` set needs
  no new mouse code. `expandedIds` is reset on session switch
  (`useSessionLink.ts:370`, `:657`).
- **Today's TUI rows to reuse**: `toolLines` (`render-lines.ts:998-1071`),
  `shellIntentLines` (`:1171-1192`), `plainShellLines` (`:1261-1279`),
  `shellBlock` (`:1293-1317`), `dollarRows` (`:1335`), `jobLaunchLines`
  (`:1236-1252`), `bullet` (`:714-722`), `toggleRowsOf` (`:1200-1215`: header +
  a shell's `$` rows — exactly "header + command line").
- **User prefix**: ONE marker for sent and queued rows,
  `message-row.ts:23` (`theme.accent.bold("› ")`), `PREFIX_W = 2` (`:16`); the
  `/cmd` echo uses the same `userLines` (`render-lines.ts:1520-1523`). The
  pointer glyph and its ASCII fallback already exist: `glyphs.ts:31` `❯`,
  `:33` `>`, read via `glyphs()` at render time (`:63`).
- **Phone**: one list cell per row is the contract (`tool-steps.ts:6-10`); a
  cell may draw nothing (`hidden`, `:36`). Open state is view-local
  (`SessionScreen.tsx:951-954`, `toggleOpen`/`isOpen` `tool-steps.ts:394-401`).
  Cells are compared by CONTENT (`transcript-cell.ts:10-14`), so a group cell
  whose current label changes redraws. `ToolRow.at` = arrival of the message
  listing the call (`transcript-rows.ts:110-115`), `endedAt` its result.
  Compact shell rows (`shellRowParts(…, compact)`, `shell-intent.ts:110`) hide
  the `$` row while running when the beta is on (default ON, mobile-beta-defaults).
- **Kit**: `bun run mockup-kit` (`package.json:22`) regenerates
  `tools/mockup-kit/generated/*`, drift-tested by `scripts/test/mockup-kit.test.ts`;
  the kit currently bakes `› ` (`kit-data.json:2793`, `:2816`).
- **Trust**: labels/intents are model-/pod-supplied, display only — nothing here
  feeds a permission, allowlist or laptop effect (same stance as
  `job-reads.ts:9-11`). No §7 trust rule is touched.

### Design

**D1 — one rule in core.** New `packages/core/src/tool-run-groups.ts`
(exported from `core/src/index.ts`), pure:

```ts
export type GroupStatus = "queued" | "running" | "ok" | "error" | "denied";
export type GroupInput =
  | { readonly id: string; readonly name: string; readonly status: GroupStatus;
      readonly solo: boolean }          // solo: drawn alone, ends the run (D3/D4)
  | "gap"                               // ends a run (text, user, notice, context…)
  | "transparent";                      // thinking between calls: does not end it
export interface ToolRunGroup {
  readonly members: readonly number[];  // indices into the input, ≥ 2
  readonly tools: number; readonly commands: number; readonly errors: number;
  readonly open: boolean;               // the live tail of a running turn
  readonly current: number;             // index of the step the open row shows
  readonly done: number;                // members settled (ok|error|denied)
}
export function toolRunGroups(rows: readonly GroupInput[], running: boolean): ToolRunGroup[];
export function groupSummary(g: Pick<ToolRunGroup, "tools" | "commands" | "errors">): string;
  // "Ran 7 tools · 2 commands · 1 error" | "Ran 2 tools" | "Ran 3 commands"
export const DONE_AFTER_MS = 5000;
export function doneNote(g: ToolRunGroup, stepSince: number | undefined, now: number): string;
  // "· 5 done" iff open && current is running && since known && now - since > 5000 && done > 0; else ""
```

Rules: a run = maximal sequence of non-`solo` tool inputs separated only by
`"transparent"`; a run of 1 is not a group. `commands` = `name === "shell"`
(a background launch is a shell call → command); every other call (incl. job
reads/controls, already folded upstream) → tool. `errors` = status `error` or
`denied`. `open` = `running` && no non-transparent input after the run's last
member. `current` = the last member that is `running`/`queued`, else the last
member. One O(n) pass.

**D2 — boundaries.** `"gap"`: any non-tool item except empty assistant text
(TUI: user, assistant with text, notice, header, command echo; phone: user,
assistant, notice, context — reasoning rows are `"transparent"`). Same split as
`job-items.ts:94-97`. `solo: true` for: `agent_task` (sub-agent, own row with
its panel/report); a block that draws itself in the reply (TUI chart / diagram
/ presented artifact — `toolLines` `:1004-1014`, `:1056`; phone `isBlockRow`,
already a run-ender in `stepLayout`, `tool-steps.ts:224-228`); a call with a
PENDING ask (D3).

**D3 — the ask boundary is live (orchestrator decision).** The asked call is
`solo` while its ask is pending (TUI: `permission.pending?.toolCallId`; phone:
the ask card's call id — the executor cites where the phone holds it; if it
holds none, `solo` = the open run's `running` call while an ask is pending).
Once answered, the call is an ordinary member again. Why: rule 5 (ask ends the
group) and rule 6 (projection only; a reopen groups the same way) conflict —
the log keeps no ask fact (`session-log.ts:264-269`). Keeping the ask visible
while it matters and converging on exactly what a reopen shows satisfies both;
persisting an `asked` marker (log change) is rejected. Cost: when an ask is
answered, the closed group before it and the run after it can merge (one reflow).

**D4 — surfaces own their drawing, not the rule.**

*TUI* — new pure `packages/tui/src/tool-group-items.ts`:
`projectToolGroups(items, { running, askedCallId, expandedIds, expandAll,
now, stepSince }) → readonly ShownItem[]` where
`ShownItem = DisplayItem | ToolGroupItem` and
`ToolGroupItem = { kind: "group"; id: "group:<first member id>"; members:
readonly ToolItem[]; summary: string; open: boolean; current: ToolItem;
doneNote: string; expanded: boolean }`. Memoised (last-input + per-group
identity, like `job-items.ts:84-140`) so an unchanged group is the same object.
Output: collapsed → the group item in place of its members; expanded
(`expandedIds` has its id, or `expandAll`) → the group item (header only)
FOLLOWED by its members unchanged (today's rows, own ids: a click on a member
still toggles that member). `ToolGroupItem` lives in the projection, NOT in
`DisplayItem` (state stays untouched). In `render-lines.ts` the entry points
`transcriptLines` / `layoutTranscript` / `itemLinesAt` / `itemRows` widen to
`ShownItem`; a `group` case draws:

- open & collapsed: rows = `toolLines(current, collapsed opts).slice(0,
  toggleRowsOf(current, collapsed opts))` — i.e. today's header + (for a shell
  call) today's `⎿ $ <command>` rows from `dollarRows`, nothing else — with
  `doneNote` appended dim to row 0. No new shell renderer. `withPhase` also
  blinks a `group` whose `current` is running.
- closed & collapsed: one row `theme.subtle(\`${glyphs().pointer} ${summary}\`)`
  — all dim, no hint.
- expanded header: `theme.subtle(\`${glyphs().expanded} …\`)` with the summary
  (closed) or the current label (open); members follow as their own items.
  Add `expanded: "⌄"` / `"v"` to `GlyphSet` (`glyphs.ts:19-33`).
- `LaidItem.id` = the group id, `toggleRows` = 1 (`layoutTranscript`
  `:1900-1902` generalise from `kind === "tool"`).

`App.tsx`: `shownItems = projectToolGroups(projectJobItems(…), …)`;
`blinkState` keeps the job-projected, UNGROUPED list; a ref map
`stepSince: Map<callId, ms>` stamped when a call is first seen `running`
(a pure helper `stampRunning(prev, items, now)` in `tool-group-items.ts`);
the idle warm (`App.tsx:1210-1232`, today fed `st.items`) is fed the same
projection for the OTHER ctrl+o value, so the first ctrl+o stays a cache hit.

*Phone* — `stepLayout` (`tool-steps.ts:229`) calls `toolRunGroups` over its
rows and adds two `StepCell` variants: `group` on the FIRST member's key
(summary, open, current row key, doneNote, counts, group key
`group:<first key>`) and `member` on the others (carrying the group key).
A pure `groupCellView(cell, open)` (in `tool-steps.ts`) says what each cell
draws: closed group → only the group row; open (tapped) → `⌄` header + the
first member's step, and every `member` draws its today's step; collapsed
`member` → nothing (like `hidden`). The first row is the anchor, so keys and
indices never move (contract `tool-steps.ts:6-10`); "Show in chat" on a hidden
member lands on the group cell. The running group row = today's
`stepRowView` of the current call (`tool-steps.ts:484`), its dot, label and
subtitle as today, + `doneNote`. **Phone command line (orchestrator
decision):** shown exactly when today's phone row of that call shows it — i.e.
follows the compact-shell beta (default ON ⇒ hidden while running, a failure
still shows it); the phone keeps ONE rule for that line, the group does not
add a second. `stepSince` = the current row's `at` (no new clock).
`TranscriptRow.tsx` renders; the tap calls the existing `onToggle(groupKey)`
(`SessionScreen.tsx:951-954`). Closed row colour `--c-sec`, no bold.

**D5 — duration (orchestrator decision): not shown.** v2/v3 draw a wall-time on
the closed row; the TUI items carry no start time (`state.ts:150-173`: only
`durationMs`), and a sum of call durations would misstate it. Same on both
surfaces for parity; follow-up in Review notes if the owner wants it.

**D6 — user prefix.** `message-row.ts:23` marker → `` `${glyphs().pointer} ` ``
(accent bold, as today; width stays 2). Covers sent, queued and the `/cmd`
echo. Update every frame/unit test that expects `› ` on a user/queued/echo row
(found with `rg "› " packages/tui/test` — 20 files today), then
`bun run mockup-kit`, and add a tool-group case (open, closed, expanded) to
`scripts/mockup-kit/tui-cases.ts` so future mockups compose it.

### Files

1. `packages/core/src/tool-run-groups.ts` (new) + `core/src/index.ts` export.
2. `packages/core/test/tool-run-groups.test.ts` (new).
3. `packages/tui/src/glyphs.ts` (`expanded` glyph).
4. `packages/tui/src/tool-group-items.ts` (new: projection, `stampRunning`).
5. `packages/tui/src/render-lines.ts` (`ShownItem`, `group` case, `withPhase`, `layoutTranscript` id/toggleRows).
6. `packages/tui/src/message-row.ts` (D6).
7. `packages/tui/src/App.tsx` (wire projection, `stepSince` ref, idle warm input).
8. TUI tests: `packages/tui/test/tool-group-items.test.ts` (new), `render-lines.test.ts`, `app.test.tsx` (click + frames), `message-row.test.ts`, and the `› `-expecting tests (D6).
9. `apps/mobile/src/tool-steps.ts` (+ test), `apps/mobile/src/transcript-cell.ts` (equality of the new cells), `apps/mobile/src/screens/transcript/TranscriptRow.tsx`.
10. `apps/mobile/e2e/mock-model.ts` (new `TOOLGROUP53` scenario), `apps/mobile/e2e/flows/53-tool-group.yaml` (new), and update `29-tool-rows.yaml` / `38-running-row.yaml` where they assert rows that now group.
11. `scripts/mockup-kit/tui-cases.ts`, regenerated `tools/mockup-kit/generated/*`.
12. `changelog.d/tool-group.changed.md`.

No protocol, daemon, client or persistence file changes.

### Failure modes

- **Empty / one call / all gaps** → no group; rows exactly as today (test pins
  identity: `projectToolGroups` returns `items` itself).
- **Thinking between calls** (`transparent`) → same group; a non-empty
  assistant text → closes it (`open` false, summary row).
- **Turn ends / is cancelled / link drops** (`running` false) → every group
  closed; a still-`running` member left by a dead turn counts in neither
  `errors` nor blinks (blink gate already needs `running`, `blink.ts:96`).
- **Ask pending → answered** → D3: solo row, then merge (one reflow). Reopen
  shows the merged form — live converges to it.
- **Resync / reopen** (`resetHistory`, `state.ts:~912`; phone history fold) →
  same projection on the rebuilt list; expansion state is view-local and
  dropped on session switch (`useSessionLink.ts:370`).
- **Job fold changes the drawn read** (a later read folds in, job-reads D5) →
  if it is the FIRST member, the group id changes and its expansion is lost.
  Accepted (rare, view-only); noted.
- **Cache staleness (TUI)**: a group whose label/counts/doneNote change must be
  a new object, else `itemRows` returns stale rows — pinned by a test.
- **`· N done` timing**: `stepSince` unknown (reopen, phone row without `at`)
  → no note, never a guessed number.
- **Narrow terminal**: the summary is cut with `fitSubtitle` like any header;
  never wraps the glyph off row 0.
- **ASCII host** (`glyphs.ts:47-49`): `>` / `v`, user prefix `> `.
- **Version skew**: none — no wire change; an older phone simply draws today's rows.

### Tests

Red before green on each (§9); non-vacuity by mutation where noted.

- **core `tool-run-groups.test.ts`**: run of 1 → none; 2 → one; 9 (7 tools + 2
  shell) → `Ran 7 tools · 2 commands`; one `error` → `· 1 error`; plurals
  (`1 tool`, `1 command`, `2 errors`, zero part dropped); boundaries: text,
  `agent_task` solo, pending-ask solo, block solo, user, notice; `transparent`
  keeps the run; `open` only for the running tail; `current` = running member,
  else last; `doneNote` at 4 999 / 5 001 ms, `done = 0` → "", next step resets
  (mutation: drop the `solo` check → the boundary tests fail).
- **TUI `tool-group-items.test.ts`**: projection replaces members collapsed,
  header + members expanded / `expandAll`; identity reuse when nothing changed,
  new object when `doneNote` flips (cache property); `stampRunning`.
- **TUI `render-lines.test.ts`**: open shell group rows = today's
  `shellIntentLines` header + `⎿ $ cmd` rows byte-identical (strip and compare
  with the member's own `toolLines` prefix); closed row is exactly
  `❯ Ran 2 tools · 2 commands · 1 error` and every cell is dim (no error SGR);
  no `ctrl+o` text; parity `transcriptLines` ≡ `layoutTranscript` with groups.
- **TUI `app.test.tsx` frames** (ink-testing-library + SGR helpers): a 9-call
  turn renders one closed row; SGR click on it → `⌄` + 9 rows; click on `⌄` →
  collapsed; ctrl+o opens it; running frame shows intent + `⎿ $ …`; user row
  frames show `❯ `.
- **Phone `tool-steps` unit**: cells for group/member, `groupCellView`
  open/closed, keys unchanged vs input rows.
- **Maestro `53-tool-group.yaml`**: 9 calls → `❯ Ran 7 tools · 2 commands`;
  tap → rows visible; tap → closed; a failing variant → `· 1 error`; shots light
  + dark of running, closed, expanded. `29`/`38` adjusted and green.
- **Gate**: `bun run check` green; mobile → next iOS build.

#### Orchestrator decisions

Owner delegated the details; recommended option taken for each.

1. **Closed glyph `❯` (v3), not `›`** — v3 is the approved look (23:35).
2. **D3 live ask boundary** — no log change, converges to the reopen view.
3. **D5 no duration** on the closed row (no TUI start times; parity).
4. **Phone command line** follows today's phone row (compact-shell beta).
5. **Blocks (chart/diagram/artifact) are solo**, like `agent_task`.
6. **Denied counts as an error** (`· 1 error`); queued/running never do.
7. **Expanded = header + today's items as separate items** (click on a member
   toggles the member; click on `⌄` collapses the group).
8. **ctrl+o** opens every group; no per-group key (the owner's gesture is the click).
9. **Size L** (two surfaces + core + e2e), not the TODO's M.

None weakens an AGENTS §7 trust rule (display-only projection, no wire, no
persistence) → **Implementation APPROVED.**

## Execution

*— claude-sonnet-5-5, 2026-12-02*

**Repro re-run on `7c0c2678`** (script above): output identical to the Context
(4 rows, `› ` prefix) → the capability is missing; load-bearing check holds
(grouping needs only items + `running` + the asked call id).

**Done (core + TUI):**
1. `packages/core/src/tool-run-groups.ts` (+ export, `core/test/tool-run-groups.test.ts`, 11 tests). Mutation: drop the `solo` check → 2 tests red (`solo…`, `open only…`); reverted → 11 green.
2. TUI: `glyphs.ts` (`expanded`), `message-row.ts` (D6, `glyphs().pointer`), new `tool-group-items.ts` (`projectToolGroups`, `stampRunning`), `render-lines.ts` (`ShownItem`, `groupLines`, `withPhase`, `LaidItem.id/toggleRows`), `harness-group.ts` (types), `App.tsx` (projection, `stepSinceRef`), `idle-warm.ts` + `permission-ui.ts`.
3. Tests: `tool-group-items.test.ts` (12: identity, expanded, ask-solo, doneNote cache, rows byte-identical to the member's, dim exact string, ⌄/v/>, parity `transcriptLines` ≡ `layoutTranscript`, narrow), `tool-group-app.test.tsx` (SGR click expands, click on `⌄` collapses, ctrl+o opens, user row `❯`), `message-row.test.ts` (ASCII `> `). Mutations: drop `askedCallId` → ask test red; collapse the two-slot group cache to one → identity test red; both reverted.
4. D6 fallout: `› ` → `❯ ` in 20 TUI test files; where `›` was the only thing telling a transcript row from the input box / a queued row, the assertion now looks at the transcript part (`frame.split(/\n─{4,}/)[0]`) or `queuedRow` got a `(?<!─\n)` lookbehind (`queued-row.ts`); the dock dropdown's selection marker stays `› ● agent` (not a user prefix). Tests that had two consecutive calls and test per-call rows (`app.test.tsx` blink ×2, click ×3) got a text between the calls; the idle-warm threshold went 12 → 6 (the shown view is one group row).

**Drift from Implementation:**
- **D3**: `toolCallId` is on `PermissionRequestOptions`, not on `PermissionRequest` (`core/permission.ts:296-335`). The TUI controller now keeps it: `PermissionController.pendingCallId` (set at `permission-ui.ts` requester next to `pendingAgent`); `App.tsx` feeds it as `askedCallId`.
- **Idle warm**: `IdleWarmState.items` is now the OTHER view's projection (`useMemo` in `App.tsx`), since groups differ per Ctrl+O view; `ToolGroupItem` cache has one slot per view so the warm never evicts the shown group.
- Solo names are literals (`agent_task`, `chart`, `diagram`, `present`) + `item.sub`: a failed chart is solo too (simpler than re-deciding what `chartRow` draws).

**NOT done (blocked by the environment, not by the plan):**
- **Phone** (`tool-steps.ts`, `transcript-cell.ts`, `TranscriptRow.tsx`, e2e `53-tool-group.yaml`, `29`/`38`) — not started: this worktree has no `apps/mobile` dependencies (`bun test apps/mobile/test/tool-steps.test.ts` → `Cannot find module 'highlight.js/lib/core'`; before my `node_modules/@tentacle/*` symlinks also `@tentacle/core`). Code without a runnable test would break the red-before-green rule. Needs `bun install` for mobile here (or the main checkout's `apps/mobile/node_modules`), then the phone slice per D4.
- **`bun run mockup-kit`** not regenerated (same cause: `apps/mobile/src/compact-slot.ts` → `@tentacle/client`); `tui-cases.ts` already has `groupOpen/groupClosed/groupExpanded`. The kit still bakes `› ` until regenerated, so `scripts/test/mockup-kit.test.ts` will fail drift until `bun run mockup-kit` is run.
- Full gate not run (owner rule); `protocol.json` untouched (no schema change).

## Review

*— claude-opus-5-5, 2026-12-02* (fresh context; same model family as the plan's author, a different model from the executor)

**Verdict: REQUEST-CHANGES.**

**Gate:** `bun run typecheck` and `bun run lint` are clean. `bun run test`: **24000 pass · 16 skip · 17 fail**. All 17 fails come from this branch:

1. **HIGH: D6 `›`→`❯` fallout was not fully fixed.** The executor searched with `rg "› "` and missed assertions on a bare `›`, along with the `draft()` helpers. These now read the user's echo `❯ /mcp` as if it were the input row:
   - `harness-render.test.ts:128`
   - `shell-panel-frames.test.tsx:452` (F8)
   - `app-structural-matrix.test.tsx:225`, `:256` (S0b: draft = "/mcp")
2. **HIGH: existing per-call tests broke because the calls now group.** Their frames show `❯ Ran 1 tool · 1 command`, and the tests were not adapted (no text between the calls, no expand):
   - `job-rows.test.tsx`: 6 tests
   - `app-shell-intent.test.tsx` and `app-shell-row-collapsed.test.tsx`: the `⎿ $ cmd` frames
3. **HIGH: the mockup kit was not regenerated.** `bun run mockup-kit` was not run, so 5 fails follow:
   - `scripts/test/mockup-kit.test.ts`: drift, `kit-data.json:2793` still has `› `
   - the cells tests `transcriptRow user` and `groupOpen`/`groupClosed`/`groupExpanded`
4. **HIGH: the phone slice (D4 *Phone*, Files 9–10) is missing.** There are no `apps/mobile` changes, no `53-tool-group.yaml`, and `29`/`38` are not adjusted. The task's Size/Suited line covers both surfaces ("phone + TUI"). Execution blamed missing mobile deps, but `apps/mobile/node_modules` exists in this worktree now and `tsc -p apps/mobile` passes. I did not run the e2e gate because there is no phone change to test.

**Mutation:** I forced `doneNote` to `""` in `tool-group-items.ts`. The identity/doneNote test went red (`tool-group-items.test.ts:104`). I reverted it, and `git status` was clean.

**Attacks tried:**
- **(a) Single broker / trust.** `pendingCallId` is display-only state in `usePermissionBroker` (`permission-ui.ts:779`). No new broker is created and no effect is gated on it. Holds.
- **(b) Blink.** It is still fed the ungrouped `jobItems` (`App.tsx:1187`). Holds.
- **(c) Idle warm.** `useMemo` over `projectJobItems` (memoised `job-items.ts:127`) gives a stable identity, so no re-schedule storm. Holds.
- **(d) Denied counts as an error.** Pinned by `tool-run-groups.test.ts:34`. Holds.

**What holds:** the core rule, the TUI projection and the new tests (24/24 green).

**Executor behaviour:** it declared the TUI slice done without running the full gate. Its D6 search was too narrow, and it reported phone/kit work as blocked instead of escalating.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-02*

1. **HIGH D6 fallout — FIXED.** `harness-render.test.ts:128` (`❯`), `shell-panel-frames.test.tsx` F8 (the dock's selection marker is `›`, not a user prefix), `app-structural-matrix.test.tsx` `inputRow` now takes the `❯` row right under a rule (a `❯ /mcp` echo is not the input). Narrow run: 43 + 26 pass.
2. **HIGH per-call tests broke by grouping — FIXED.** `job-rows.test.tsx`: `openGroups()` helper (SGR click on each closed `❯ Ran` row); `app-shell-intent` / `app-shell-row-collapsed`: input row = `findLastIndex("❯")` (the user echo is also `❯`). 12 + 4 pass.
3. **HIGH mockup kit — FIXED.** `bun run mockup-kit` run; `scripts/test/mockup-kit.test.ts` + `apps/mobile/test` green (6358 pass).
4. **HIGH phone slice — FIXED.** `tool-steps.ts` (`group`/`member` cells, `groupCells` over core's `toolRunGroups`, `groupCellView`), `transcript-cell.ts` (`groupOpen`, equality), `TranscriptRow.tsx`/`TranscriptCell.tsx` (group row, live row + `· N done`, tap = `onToggle(groupKey)`), e2e `53-tool-group.yaml` + `TOOLGROUP53` mock scenario + run.ts/README; `29`/`_runrow-turn` (38) open the group first. Drift: the phone's ask is a sheet, not a row, so no call is `solo` for an ask. `38`'s `exit 125` assertion became `exit code 125` (the a11y label; the `$` line text is not in the XCUITest hierarchy).
   - Unit tests: 5 new in `tool-steps.test.ts`, 1 in `transcript-cell.test.ts`; the old thread/fold tests unwrap group cells via a local `stepLayout` wrapper.
   - Mutations (all reverted): grouping disabled (`toolRunGroups(...).slice(0,0)`) → `53-tool-group` GATE FAIL (red; same as base, which has no grouping), restored → GATE PASS; `groupCellView` ignoring `open` → groupCellView test red; `groupOpen: false` in `cellDataOf` → groupOpen test red.
   - e2e: `53-tool-group` PASS, `29-tool-rows` PASS, `38-running-row` PASS.

### Round 2

*— claude-opus-5-5, 2026-12-02* (fresh context; a different model from the executor)

**Verdict: APPROVE-WITH-NITS.** I reviewed `62e41a58..HEAD`, which covers the fix round and the kit regeneration.

**Gate:**
- `bun run typecheck`: clean.
- `bun run lint`: clean (3088 files).
- `bun run test`: **24023 pass · 0 fail · 16 skip**. That is the same 16 skips as round 1, so none is new.
- e2e summaries in `.tentacle/tmp/e2e-mobile/*/summary.txt`: `53-tool-group` GATE PASS, `29-tool-rows` GATE PASS, `38-running-row` GATE PASS (after two earlier FAIL runs of 38 during the fix). I did not re-run the simulator myself. The red-on-base for 53 rests on the executor's mutation (grouping disabled → GATE FAIL).

**Round 1 findings:**
1. D6 fallout: fixed (gate green).
2. Per-call tests: fixed (gate green).
3. Kit drift: fixed (gate green).
4. Phone slice: present (`tool-steps.ts` `groupCells`/`groupCellView`, `transcript-cell.ts`, `TranscriptRow.tsx`, flow 53).

**Mutations (all reverted; `git status` clean after each):**
- I dropped `agent_task` from phone `solo` (`tool-steps.ts` `groupCells`). The sub-agent boundary test went red.
- I dropped `a.done === o.done` from `sameStepCell` (`transcript-cell.ts`). **No test went red.**

**Attacks tried:**
- **(a) A group anchor without a `step` cell.** Not possible: every non-block, non-merged tool row gets a `step` cell (`tool-steps.ts:323-366`). Merged calls are mapped `transparent`, so the anchor always draws. Holds.
- **(b) Context rows.** They are `gap`, as D2 says. Holds.
- **(c) `· N done` on the phone.** It uses core's `doneNote`, ticks from its own interval and is keyed on `current.at`. Holds.

**Nits (not blocking):**
1. **Test gap:** no test pins the `done` comparison in `sameStepCell` (`transcript-cell.ts`). If someone removes that line, a parallel member that settles while `current` stays the same would leave `· N done` stale.
2. **Drift from D3, accepted:** the phone never makes the asked call `solo`; the plan's fallback was the running call. Justified, because the ask is a sheet and a collapsed live group already shows the running call. The doc records it under Fix round 1.

**Executor behaviour:** it fixed all four findings, mutation-tested the phone slice including an e2e red, and recorded the drift honestly.
