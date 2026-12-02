# feat/mobile-tool-group-live — phone: the tool group is one live slot from the first call

> **Status:** implementation (APPROVED — orchestrator, owner-delegated details)
> **Branch:** `feat/mobile-tool-group-live`
> **Size:** M · **Blast:** cross-module · **Suited:** strong model executes (core + client + phone + e2e); fresh-context Review recommended (cross-module, touches the ask plumbing)
> **Changelog:** `changelog.d/mobile-tool-group-live.changed.md`

## Context

*— claude-opus-5-5, 2026-12-02*

feat/tool-group (merged) groups a run of **≥ 2** tool calls on both surfaces.
On the phone, the owner found two problems with it (02/12, mockups
`.tentacle/mockups/tool-group-live/`, `index.html`; **CHOSEN = V1**,
`v1.inline.html`):

- While the model thinks between two calls, the open group still shows the
  last FINISHED call, with a `· N done` note that wraps onto its own line. The
  live «Thinking» node is then stacked UNDER it, so you see three rows
  (mockup «Oggi: cosa non va»). The 5 s timer of `· N done` also counts the
  thinking time.
- A lone call never groups, so a turn reads differently depending on how many
  calls it made.

**Owner rule (V1, phone only):**

1. The group is born at the FIRST tool call. A lone call also closes into
   `❯ Ran 1 command` / `❯ Ran 1 tool`.
2. While the turn works, the group is ONE LIVE SLOT: a single row with what
   happens NOW. That is either the current tool's intent (blinking dot +
   elapsed time on the right) or «Thinking». It is replaced IN PLACE as the
   model alternates, and a «Thinking»/«Thought» row is never stacked under it.
3. No `· N done` on the phone.
4. When assistant text arrives, the slot closes into the grey
   `❯ Ran N tools · M commands [· K errors]` row. Expanded (`⌄`), it lists
   every step AND the thought steps (`○ Thought · 3 s`) in order.
5. A call WAITING FOR PERMISSION leaves the slot for its own row (steady ring
   + `waiting for you`, plus the ask sheet as today). The steps before it close
   into `❯ Ran …`. After the answer it goes back into the live slot.
6. Errors are said in words (`· 1 error`), never by hue alone (the owner is
   colour-blind).

**The TUI stays EXACTLY as today** (owner: «la TUI la lascerei come è oggi che
mi piace un botto»): same frames, the ≥ 2 rule, `· N done`. If a turn uses no
tool, no group is born: «Thinking», then the text, as today (mockup note).

**Repro** (2026-12-02; script
`.tentacle/tmp/mobile-tool-group-live/repro.ts`. This worktree has no
`apps/mobile/node_modules`, so it was run as `repro-main.ts`, the same script
pointed at the main checkout's `apps/mobile/src`. That checkout = `main`
f20930c9, which this branch was cut from with a clean tree):

```ts
import { stepLayout } from "../../../apps/mobile/src/tool-steps.ts";
import type { Row } from "../../../apps/mobile/src/transcript-rows.ts";
const tool = (key: string, status: "ok" | "running", at: number): Row =>
  ({ kind: "tool", key, id: key, name: "shell", args: '{"command":"curl x"}', status, at, ...(status === "ok" ? { endedAt: at + 1000, durationMs: 1000 } : {}) }) as unknown as Row;
const user: Row = { kind: "user", key: "u", text: "go", at: 0 } as unknown as Row;
const think = (key: string, at: number): Row => ({ kind: "reasoning", key, text: "hm", version: 2, at }) as Row;
const show = (label: string, rows: Row[]) => {
  const l = stepLayout(rows, true);
  console.log(label, JSON.stringify({ cells: [...l.cells].map(([k, c]) => [k, c.kind]), tail: l.tail === null ? null : { up: l.tail.up } }));
};
show("A lone running call:", [user, think("r1", 1), tool("c1", "running", 3000)]);
show("B group of 2, then thinking:", [user, tool("c1", "ok", 1000), tool("c2", "ok", 3000), think("r2", 5000)]);
```

```
A lone running call: {"cells":[["r1","hidden"],["c1","step"]],"tail":null}
B group of 2, then thinking: {"cells":[["r2","hidden"],["c1","group"],["c2","member"]],"tail":{"up":true}}
```

- **A:** a lone call is a plain `step`, not a group (rule 1 missing).
- **B:** while thinking, the group cell is live (it draws the finished `c2` +
  `DoneNote`) AND the tail «Thinking» footer is drawn under it (`up: true`).
  That is two live rows, so rule 2 is missing.

## Implementation

*— claude-opus-5-5, 2026-12-02*

### Load-bearing assumption

**On the phone, the live slot needs no new list position.** While a group is
open, nothing between its anchor cell and the end of the rows draws anything.
So the existing footer «Thinking» node (`TailPane`) already sits exactly where
the anchor's live row sits. The slot is then just "the anchor draws the live
tool, OR the footer draws Thinking, never both". Proof:

- A group is `open` only when it is the tail run of a running turn: anything
  that is not transparent after it flushes it closed
  (`packages/core/src/tool-run-groups.ts:48-62`). So after an open group's
  first member, only members, reasoning rows and merged reset calls can follow.
- What those rows draw:
  - A collapsed member draws nothing (`groupCellView`,
    `apps/mobile/src/tool-steps.ts:457-460`).
  - Reasoning rows draw nothing: they are folded or tail rows set `HIDDEN`
    (`tool-steps.ts:316-318`, `:339-342`), and their `GroupInput` is
    `"transparent"` (`:396-397`).
  - Merged reset calls are `HIDDEN` too (`:306-311`).
- The footer «Thinking» exists only while `isThinking`
  (`tool-steps.ts:153-174`, `:372-379`). `isThinking` is false while any call
  of the trailing batch is unfinished (`:164-171`), which is exactly when the
  group has a live `current` (core `summarize` `:79-82`). So the two phases are
  mutually exclusive.
- The footer is drawn in the list footer under the rows
  (`apps/mobile/src/screens/session/TailPane.tsx:39-52`). It reads the `tail`
  slice, so a reasoning delta does not redraw the list (fluidity-s4,
  `tool-steps.ts:92-96`). Moving the «Thinking» row into a list cell would
  break that. Keeping it in the footer keeps it.

Repro B above shows the overlap today (group live + `tail.up: true`).

### Preconditions

- **One rule in core, TUI untouched.** The TUI calls
  `toolRunGroups(items…)` without options (`packages/tui/src/tool-group-items.ts:125`)
  and `doneNote` (`:104`). The phone calls them at `tool-steps.ts:412` and
  `TranscriptRow.tsx:821`. A defaulted option keeps the TUI's call
  byte-identical (§7 «logic in pure modules»: the rule stays in the ONE core
  module).
- **Phone cells:**
  - The phone draws one list cell per row (`tool-steps.ts:6-10`).
  - The group anchor is the first member's cell, so keys never move
    (`:57-60`, `:419-439`).
  - Cells are compared by content (`apps/mobile/src/transcript-cell.ts:139`
    region, `sameStepCell`).
  - The live group row is `GroupLiveRow`: today's `stepRowView` of `current`,
    thread `LONE`, with `DoneNote` under it (`TranscriptRow.tsx:836-873`).
    `DoneNote` sits at `:804-834`.
- **Thought rows already exist.** The orphan `thought` cell draws
  `○ Thought · 12 s` through `thoughtRowView` (`tool-steps.ts:832-853`).
  When `ms` is unknown it draws `Thought` with no number, never a guessed one
  (`:838-840`). A live reasoning row gets its `ms` when it ends
  (`transcript-rows.ts:98-103`). `totalMs` sums a batch (`tool-steps.ts:141-144`).
- **The ask's call id is on the wire, but not on the laptop.**
  - `permission_request.toolCallId` is required (`packages/protocol/src/permission.ts:85`),
    and so is `question_request.toolCallId` (`protocol/src/question.ts:49`).
  - The core requester option already has the field, documented as
    process-internal (`packages/core/src/permission.ts:328-333`).
  - The client router drops it: `RouterAction.prompt` has no `toolCallId`
    (`packages/client/src/permission-router.ts:52-80`, built at `:522-562`),
    and `RemoteClient` passes only `signal/turnId/agent/workflow/requestId/preview`
    (`packages/client/src/remote-client.ts:5655-5666`).
  - The router's `agent` is absent exactly when the call asked for itself
    (`permission-router.ts:60-63`).
- **The phone's sheet is in the screen state:** `SessionScreenState.sheet: SheetState`
  (`apps/mobile/src/session-screen-controller.ts:303`). The asking state is
  committed from the requester's options (`apps/mobile/src/permission-sheet.ts:545-579`).
  The store derives the list from `list(rows, running, ledger)`
  (`apps/mobile/src/session-store.ts:279-283`, memo `:240-249`).
- **Consequence for the TUI (verified):**
  - The TUI reads `options.toolCallId` into `pendingCallId`
    (`packages/tui/src/permission-ui.ts:782`) and feeds it to the projection
    as `askedCallId` (`packages/tui/src/App.tsx:1203`, `:1250-1255`), which
    makes the asked call `solo` (`tool-group-items.ts:58`).
  - Since the TUI is always over RPC (§7), that id is never set today, so
    today's TUI frames never split a group at an ask.
  - Plumbing the id (D5) would change TUI frames. So the TUI must stop
    feeding it (D6) to stay as today.
- **Trust (§7 «a pod is not trusted»).** The call id, labels and intents are
  pod-/model-supplied and display-only. They pick which row reads
  `waiting for you`; they never feed a permission, an allowlist or a laptop
  effect. The ask sheet (the only thing that decides) is unchanged. No trust
  rule is weakened.

### Design

**D1 — core: a run length option.**
`toolRunGroups(rows, running, opts?: { readonly minRun?: number })` defaults to
`minRun: 2`. `flush` tests `run.length >= minRun`
(`tool-run-groups.ts:50`). The phone passes `{ minRun: 1 }`. The TUI does not
pass it, so its rule is unchanged. `groupSummary`/`doneNote` are untouched.
`groupSummary` already says `Ran 1 command` / `Ran 1 tool` / `· 1 error`
(`:86-95`).

**D2 — phone: the slot is one decision in `stepLayout` (pure).**

The group cell's `live: boolean` becomes
`phase: "tool" | "thinking" | null`:

- `null`: closed (not open).
- `"tool"`: open, and `current` is live.
- `"thinking"`: open, and the layout is thinking.

When the phase is `"thinking"`, the layout's `tail.up` is `false`: the footer
IS the slot, so there is no thread above it.

`groupCellView(cell, open)`:

- **collapsed + `"tool"`:** header `{ kind: "live", current }`, i.e.
  today's `GroupLiveRow` without `DoneNote`.
- **collapsed + `"thinking"`:** header `null`. The cell draws nothing, and the
  footer «Thinking» (`testID thinking-footer`, unchanged) is the slot.
- **collapsed + `null`:** the summary row (today).
- **open (tapped):** the `⌄` summary header + the expanded list (D4). While
  the turn still thinks, the footer follows with `up: true`, as today's
  footer.

So, collapsed, the user sees ONE row, replaced in place. The only reflow is
the row's own height.

**D3 — no `· N done` on the phone.** Delete `DoneNote` and
`DONE_NOTE_TICK_MS` (`TranscriptRow.tsx:804-834`, `:870`). Drop `done` from the
phone's group cell, from `GroupCellView` and from `sameStepCell`. Core
`doneNote` stays (the TUI uses it).

**D4 — the expanded list: steps and thoughts, in order.** In `groupCells`,
every reasoning batch belongs to the group's expanded list when it is:

- folded into a member (before the first member inside the run, or between
  members), or
- an orphan batch that trails the last member, before the gap that closed it.

The batch's FIRST row gets a new cell
`{ kind: "groupThought", groupKey, ms: totalMs(batch), thread }`. Its other
rows stay `hidden`. `groupCellView`: open → a `thought` row (`thoughtRowView`,
the existing ring + `Thought · N s`); closed → nothing.

- The trailing batch stays the slot (footer) while the turn is thinking. It
  becomes a `groupThought` only when it is no longer the live tail.
- In the open list, the threads of the members and thoughts are one thread:
  `up` = not first, `down` = not last of the list. These are computed in
  `groupCells`, not in the component.
- The orphan `thought` node that today follows a group's last member as its
  own visible row (`flushOrphan`, `tool-steps.ts:276-287`) is absorbed this
  way. Rule 4 says it shows only when the group is open (mockup ERR «aperta»).

**D5 — the waiting row.**

- **Client.** `RouterAction.prompt` gains `toolCallId?: string`, set from
  `entry.update.toolCallId`. `RemoteClient` passes it into the requester
  options' existing `toolCallId`. Display-only, like `agent`.
- **Phone sheet.** `SheetState.asking` gains
  `callId: string | null` = `options.toolCallId` when `options.agent` is
  undefined (the call asked for itself), else `null`. A sub-agent's ask
  points at its `agent_task`, which already has its own row.
- **Store.** `list(rows, running, ledger, askedCallId)`, with `askedCallId`
  read from `s.sheet` (`kind === "asking"` → `callId`) and added to the memo
  key.
- **`stepLayout(rows, running, isBlock, askedCallId?)`.** That call's
  `GroupInput` is `solo: true`, so the members before it flush CLOSED into
  `❯ Ran …` (core `:56-58`). Its own `step` cell gets `waiting: true`.
- **Drawing.** `stepRowView` with `waiting` gives the ring node (the existing
  `queued` look, `StepDot` `tool-steps.ts:519`) and trailing
  `waiting for you`, with no clock and no blink (`liveFrom` absent).
- **After the answer.** Once answered, dismissed or aborted, `callId` goes
  back to null. The call is an ordinary member again, so the run re-forms as
  ONE open group with it as `current` (mockup PERM frame 3: «le due righe
  diventano una»).

This replaces tool-group's recorded drift ("no call is solo for an ask",
`tool-steps.ts:386`).

**D6 — the TUI stays as today.** `App.tsx:1203` and `:1250-1255` stop feeding
`permission.pendingCallId` as `askedCallId`; both pass nothing. Before D5 the
value was always null over RPC, so the frames are byte-identical to today's.
`permission-ui.ts` keeps `pendingCallId` (display state, unused by the
projection). No TUI frame test changes.

**D7 — e2e + kit.**

- **Mock scenarios.** Lone call; thinking ↔ tool alternation; an ask inside
  a run; a failing step.
- **Flows.** Every flow that asserts a phone tool row by its
  `tool-<id>-<status>` testID after a turn now finds it only after tapping the
  group (`group-group:…`). Found by
  `rg -n 'id: "tool-' apps/mobile/e2e/flows`:
  - `08-permission`, `08b`, `08c`
  - `27-activity`
  - `29-tool-rows`
  - `31-chart-inline` (a chart is a block → solo, expected unchanged; verify)
  - `38-running-row` / `_runrow-turn`
  - `41-file-view-shots`, `41-transcript-type-shots`
  - `50-tool-toggles-shots`
  - `53-tool-group`
  - any other hit
- **Kit.** Then `bun run mockup-kit` (the `--m-transcript-row-k-done-note-tick-ms`
  token goes away; new cells come from the sources).

#### Orchestrator decisions

The owner delegated the details. The recommended option is taken for each.

1. **Core option `minRun` (default 2), not a phone-only fork of the rule.**
   One rule module; the TUI's call is unchanged.
2. **The slot = anchor live row XOR the existing footer «Thinking».** The
   footer is not moved into a cell (it would redraw the list per reasoning
   delta, against fluidity-s4). Rejected alternative: draw «Thinking» inside
   the anchor cell.
3. **A tap while the slot shows «Thinking» does nothing.** The footer is not
   a toggle; the mockup does not ask for it. Revisit if the owner wants it.
4. **Plumb the asked call id through the client** (the existing core field),
   instead of guessing "the running call while an ask is pending". Parallel
   calls and sub-agent asks make the guess wrong.
5. **The TUI ignores the plumbed id (D6)** so its frames stay as today. The
   TUI's tool-group D3 (ask splits a group) was never live over RPC; enabling
   it now would change TUI frames, which the owner excluded.
6. **Sub-agent asks mark no row** (their `agent_task` is solo with its panel).
7. **A thought with no measured time** shows `Thought` with no number (the
   existing rule).

None weakens an AGENTS §7 trust rule:

- the call id is display-only;
- no broker is added, so the single broker is untouched;
- there is no wire, log or persistence change.

→ **Implementation APPROVED.**

### Files

In dependency order:

1. `packages/core/src/tool-run-groups.ts` (D1) + `packages/core/test/tool-run-groups.test.ts`.
2. `packages/client/src/permission-router.ts`, `packages/client/src/remote-client.ts` (D5) + their router/requester tests.
3. `packages/tui/src/App.tsx` (D6: the two `askedCallId` feeds) + one pin test in `packages/tui/test/tool-group-app.test.tsx`.
4. `apps/mobile/src/permission-sheet.ts` (`callId`) + test.
5. `apps/mobile/src/tool-steps.ts` (D1 `minRun: 1`, D2 `phase`, D3 no `done`, D4 `groupThought`, D5 `askedCallId`/`waiting`) + `apps/mobile/test/tool-steps.test.ts`.
6. `apps/mobile/src/session-store.ts` (`askedCallId` into `list` + memo key).
7. `apps/mobile/src/transcript-cell.ts` (equality: `phase`, `groupThought.ms`/thread, `waiting`) + test.
8. `apps/mobile/src/screens/transcript/TranscriptRow.tsx` (drop `DoneNote`; `groupThought` row; waiting row via `stepRowView`).
9. `apps/mobile/e2e/mock-model.ts` + the flows in D7.
10. `scripts/mockup-kit/*` if a case is needed, plus a regenerated `tools/mockup-kit/generated/*`.
11. `changelog.d/mobile-tool-group-live.changed.md`.

No protocol, daemon, persistence, or TUI render file changes. `protocol.json`
stays untouched.

### Failure modes

- **A turn with no tool**: no group; «Thinking» then text, as today
  (`minRun: 1` needs a call).
- **A turn cut short** (cancel, error, link drop → `running` false): every
  group is closed → `❯ Ran …` (V1: always closes). A member left `running`
  by a dead turn neither blinks nor counts as an error (core).
- **Ask answered / dismissed / aborted / superseded**: `callId` → null → the
  run re-forms, one reflow. A reopen shows the same merged form (no ask is
  persisted), so live converges to it.
- **Ask arrives before its call's row** (no row has that id): nothing is
  split; the sheet shows as today. The split happens once the row lands, and
  this converges.
- **Forged/foreign `toolCallId`** (a pod): at most a wrong row reads
  `waiting for you`. The sheet, which decides, shows the real request.
  Display only (§7).
- **Parallel calls**: `current` = the last live member (core `:79-82`). The
  slot shows one of them. Ask on one: only that one leaves the slot.
- **Reload / older sessions**: every lone call shows `❯ Ran 1 …` (intended:
  V1). Stored thoughts carry `ms` → `Thought · N s`.
- **Expanded while live**: header `⌄ summary`, the list, then the footer
  «Thinking» (`up: true`) while it thinks.
- **Narrow width / Dynamic Type**: the summary row is today's footnote row
  (`TranscriptRow.tsx:784-788`), single line + ellipsis as today. No new
  wrapping text (the `· N done` wrap is gone).
- **Version skew**: `toolCallId` is required on the wire, so every daemon
  sends it. An older phone draws feat/tool-group's rows. No new frames.

### Tests

Red before green on each (§9). Each is shown failing on `main`'s behaviour on
the property's assertion, then green.

- **core**: `minRun: 1` → a lone call is a group (`Ran 1 command`). Default
  (no opts) → a lone call is still none: the existing tests stay untouched and
  green. Mutation: hard-code `>= 2` → the `minRun` test goes red.
- **phone `tool-steps.test.ts`**:
  - (a) Lone call → `group` cell (red today: `step`, repro A).
  - (b) Group + trailing reasoning while running → `phase: "thinking"`,
    `groupCellView(…, false).header === null`, `tail.up === false` (red today:
    repro B).
  - (c) Running call → `phase: "tool"`, header `live`, and no `done` key on
    cell or view.
  - (d) A closed group's open list = `[thought, c1, thought, c2, thought]`
    in row order, with one continuous thread, `ms` from the batch, and
    `undefined` when unmeasured.
  - (e) `askedCallId = c3` → `c3` is solo with `waiting: true`, the earlier
    members are a closed `Ran 2 …` group, and the live slot is not on `c3`.
    Clearing it → one open group with `current = c3`.
  - (f) A failing step → the closed summary contains `· 1 error`.
  - Mutations: ignore `askedCallId` → (e) red; drop `phase` → (b) red.
- **phone `transcript-cell.test.ts`**: a change in `phase`, `waiting` or a
  `groupThought`'s `ms` redraws. This is the tool-group Round-2 nit: also pin
  that dropping one comparison turns the test red.
- **phone sheet**: `callId` set from `options.toolCallId` with no `agent`;
  `null` with an `agent`.
- **client**: the router's `prompt` action carries the update's `toolCallId`
  (red: absent). `RemoteClient` hands it to the requester options (a fake
  requester records it).
- **TUI pin** (`tool-group-app.test.tsx`): a 2-call run with an ask whose
  options carry `toolCallId` = a member → the frame shows the SAME single
  group row as with no ask. Red on `main` when the broker is fed the id
  directly (today's feed splits); green after D6. **All other TUI tests
  untouched and green**: that is the byte-identity proof.
- **e2e (Maestro)**:
  - `53-tool-group` extended:
    - a lone call → `❯ Ran 1 command`;
    - the thinking ↔ tool alternation shows one slot (`thinking-footer`
      visible while no `tool-…-running` row and no `group-…` summary are
      visible, then the reverse);
    - no `done` text anywhere;
    - `· 1 error`;
    - tap → steps + `Thought` rows;
    - light + dark shots.
  - `08-permission`: `waiting for you` visible while the sheet is up, gone
    after «Allow once».
  - The D7 flows adjusted and GATE PASS.
- **Gate**: `bun run check` green (lint baseline clean). Mobile → next iOS
  build.

## Execution

*— claude-opus-5-5, 2026-12-02* (resumed DeepSeek's partial tree after a
watchdog stop; its edits were kept after review, the gaps below filled in)

**Load-bearing check, re-run.** `repro-main.ts` (main checkout, `f20930c9`)
vs `repro.ts` (this worktree):

```
main:   A lone running call: {"cells":[["r1","hidden"],["c1","step"]],"tail":null}
        B group of 2, then thinking: {"cells":[["r2","hidden"],["c1","group"],["c2","member"]],"tail":{"up":true}}
branch: A lone running call: {"cells":[["r1","groupThought"],["c1","group"]],"tail":null}
        B group of 2, then thinking: {"cells":[["r2","hidden"],["c1","group"],["c2","member"]],"tail":{"up":false}}
```

On main, A is a plain step and B has two live rows. On the branch, A is a group
and B's footer is the only slot (`c1` has `phase: "thinking"`, so it draws
nothing).

**As built, in plan order:**

1. Core D1: `toolRunGroups(rows, running, opts?: { minRun })`, defaulting to
   2 (`packages/core/src/tool-run-groups.ts:42-63`). The test is
   `tool-run-groups.test.ts` «toolRunGroups minRun».
2. Client D5: `RouterAction.prompt.toolCallId`, passed through unchanged
   (`permission-router.ts:60-67`, `:537`), and `RemoteClient` hands it to the
   requester options (`remote-client.ts:5659-5660`). Tested for a prompt and a
   question (router) and through a fake daemon (`remote.test.ts`).
3. TUI D6: both `askedCallId` feeds were removed (`App.tsx:1201-1209`,
   `:1251-1260`). The pin test (`tool-group-app.test.tsx`) raises an ask with
   `toolCallId` = a member: the run stays one row.
4. Sheet: `SheetState.asking.callId` (`permission-sheet.ts:118-125`, `:572`).
5. `tool-steps.ts`:
   - `minRun: 1`;
   - `phase` replaces `live`, and `done` is gone;
   - `slotThinking` turns `tail.up` off;
   - `groupItems` builds the expanded list (folded and trailing thought
     batches, in row order, on one thread), and `groupThoughtCellView` draws
     a thought only while the group is open;
   - `askedCallId` makes that call `solo` and gives it `waiting`, and
     `stepRowView(…, waiting)` draws a ring + `waiting for you` with no
     clock and no blink.
6. `session-store.ts`: `askedCallId` comes from `s.sheet` into `list` and the
   memo key.
7. `transcript-cell.ts`: equality covers `phase`, `waiting` and
   `groupThought` (`ms`/thread), and `groupOpenOf` knows `groupThought`.
8. `TranscriptRow.tsx`: `DoneNote`/`DONE_NOTE_TICK_MS` are deleted, the
   `groupThought` row is drawn in `ReasoningRowView`, and `waiting` is passed
   into `stepRowView`.
9. e2e (D7):
   - `mock-model.ts`: TOOLGROUP53 now thinks before each round, and SLOWLY
     before round 2 (`thinkMs` × 3). A new `TOOLGROUP53ONE` prompt makes one
     `fs_read` call.
   - `53-tool-group`: while round 2 thinks, the slot is the footer alone (no
     `tool-mocked-*`, no `group-group:*`, no ` done`), with a shot. Expanded,
     `thought-*` rows show. A lone call shows `Ran 1 tool, collapsed`, with a
     shot.
   - `08-permission`: `waiting for you` is visible while the ask is parked and
     gone after Allow. The group is tapped to reach the step.
   - `08b`/`08c`: the group is tapped before the step asserts.
   - `29-tool-rows`: while round 3 thinks, no step row is visible (it used to
     assert the finished error step).
   - `31`, `38`/`_runrow-turn`, `41-*`, `50`, `27` are unchanged. They already
     tap the group, or assert only while a call runs.
10. `bun run mockup-kit`: only `--m-transcript-row-k-done-note-tick-ms` goes
    away (`tokens.css`, `kit-data.json`).
11. `changelog.d/mobile-tool-group-live.changed.md`.

**Drift.**

- *Added test:* the plan had no store test. `session-store.test.ts` «an
  asking sheet's callId marks its call `waiting`» pins the `sheet → list`
  wiring.
- *D2 expanded-while-thinking:* `tail.up` is `false` whenever the open group
  is in its thinking phase, expanded or not. `stepLayout` does not know the tap
  state, and moving it there would make the layout read `openSteps`. So, when
  expanded, the footer draws without a thread line joining it to the list.
  This is cosmetic only, and is recorded here for the Review.

**Red → green.**

- The repro above is red on main and green here.
- Every new unit test was shown red by mutating the code back to main's
  behaviour, then green on revert. In the list below, *red* means those tests
  failed under the mutation, and the number is how many failed.
  - core `>= 2` hard-coded: both minRun tests red.
  - phone `minRun: 1` dropped: 11 red, including the lone-call test.
  - `row.key === askedCallId` dropped: (e) red.
  - `waiting: true` dropped: (e) red.
  - the `"thinking"` branch of `groupCellView` dropped: (b) red.
  - `!slotThinking` dropped: 4 red (footer/thread tests).
  - `groupThought` not set: 8 red, including (d).
  - transcript-cell, each comparison dropped on its own: `phase`, `waiting`
    and `ms` each turn the redraw test red.
  - sheet `callId` set for an agent's ask too: the sheet test red.
  - store passes `null`: the store test red.
  - router drops `toolCallId`: both router tests red.
  - `RemoteClient` drops it: the remote test red.
  - TUI re-feeds `pendingCallId`: the D6 pin red.
- All were reverted. The diffstat was identical before and after.

**Narrow gate.**

- The 11 touched test files: 416 pass, 0 fail.
- `e2e-flows` + `e2e-mock-toolrows`: 86 pass.
- `tsc -p apps/mobile`: clean.
- `biome check` on the changed files: clean after `--write` (formatting
  only).

**Bug found by e2e (and fixed).**

- *What happened.* The simulator showed the asked call still as the live slot
  (`Write a.txt · 25 s`), with no `waiting for you`.
- *Why.* A phone tool row's `key` is its own row key (`transcript.ts`
  `pushTool`), NOT the call id (`row.id`). The plan's `askedCallId` was
  matched against `row.key`.
- *Why the unit tests missed it.* Their fixture set `key === id`.
- *Fix.*
  - `tool-steps.ts` `groupInputOf` uses `row.id === askedCallId`.
  - The `waiting` flag goes on the cell of the row whose `id` matches.
  - The D5 test and the store test now use `id = call-<key>`. The D5 test
    also asserts that the row KEY marks nothing. It was shown red on the
    key-matching code (1 fail), then green.
- *Same cause in the flows.* The group testID is `group-group:<first row
  key>`, so `08`/`08b`/`08c` tap `group-group:.*` (`index: -1`), not
  `group-group:<callId>`.

**e2e:**

- *Run 1* (`1796204334333`, the build before the fix):
  `GATE FAIL — 8 passed, 3 failed (of 11)`. These passed: 27, 29 (with its
  new single-slot assertion), 31, 38, 41 ×2, 50, and 53 (thinking slot alone,
  `thought-*` rows, lone `Ran 1 tool`). The three 08 flows failed on the
  key/id bug above.
- *Run 2* (`1796205925307`, the 08 flows, after the fix):
  `GATE PASS — 3 passed, 0 failed (of 3; 211 s)`. Together, the 11 affected
  flows all pass.
- *Not run:* the full e2e suite (the orchestrator's gate).
- *Red on main:* not built separately. Main's flows hold none of the new
  assertions, and the new ones (29's slot, 53's slot/lone/thoughts, 08's
  waiting row) assert behaviour main's code lacks (repro above).

### Fix round 1

1. **HIGH 1 (trust test).** `toolCallId` is DISPLAY-ONLY (it draws the phone's
   `waiting for you` row; no approval is keyed on it). `foreign-turns.test.ts:778`
   now pins `toolCallId === "t1"` and keeps `origin` undefined; the comment at
   `core/src/permission.ts:328` says display-only. Mutation: dropping the
   pass-through in `remote-client.ts` → that test red (reverted).
2. **HIGH 2 (kit).** `bun run mockup-kit` run (twice: the source moved);
   `scripts/test/mockup-kit.test.ts` 42 pass.
3. **MEDIUM 3 (leading thought).** The group anchor carries `lead` (the thought
   before the first call); its own row stays `hidden`; `groupCellView.lead` is
   drawn by `GroupRows` under the header. Tests: «a leading thought is drawn
   under the header». Mutation (leading thought kept as a `groupThought` row)
   → 5 red (reverted).
4. **MEDIUM 4 (`Ran` on live calls).** In `groupCells`, a CLOSED run of a running
   turn that still has a queued/running call gets `phase: "tool"` and that call
   as `current`. Tests: «a closed run with a call still running…» (solo
   agent_task; ask on the 2nd of two parallel calls). Mutation (`stillLive`
   off) → red (reverted).
5. Low (`up` under an open thinking group): not touched.

Gate: `bun test` tool-steps + transcript-cell + foreign-turns + mockup-kit: green;
`tsc -p apps/mobile` clean; biome clean on touched files. E2e
`53-tool-group` on 0B43D716: `GATE PASS — 1 passed, 0 failed` (run 1796215020214).
No red e2e run on main (not run). `ps-cmd.test.ts` fails not investigated.

*— claude-sonnet-5-5, 2026-12-02*

### Fix round 2

1. **MEDIUM (old unfinished call lives again).** `groupCells` now computes
   `turnStart` (last `user` row); `stillLive` applies only to groups that start
   after it (`apps/mobile/src/tool-steps.ts`). Test «an old turn's unfinished
   call is not live in the next turn»: RED before (old group `phase: "tool"`),
   green after. Mutation (condition removed) → 1 red (reverted).
2. Low: `transcript-cell.test.ts` now pins the three `lead` comparisons (ms, up,
   down). Mutation (the three lines deleted) → 1 red (reverted).
3. Low: `session-store.test.ts` status `"done"` → `"ok"`.
4. Not touched: footer `up: false` under an open thinking group; `ps-cmd.test.ts`
   (merge: keep main's).

Narrow tests (tool-steps, transcript-cell, session-store): all pass; biome clean
on touched files; `tsc -p apps/mobile` clean. E2e not re-run (pure-logic change;
flow 53 passed in round 1).

*— claude-sonnet-5-5, 2026-12-02*

## Review

**Verdict: REQUEST-CHANGES** — 2 HIGH, 2 MEDIUM.

1. **HIGH — the client change breaks a test that guards a trust rule.**
   `packages/client/test/foreign-turns.test.ts:778` («Laptop-internal
   attribution never comes from the wire») expects no `toolCallId`. It now
   gets `"t1"` through `packages/client/src/remote-client.ts:5660`. The plan
   and Execution never mention this test. Fix: say in D5 why a display-only id
   is allowed, or use a separate display-only field. Then make the test pin
   that rule, keeping the `origin` check. Also correct the "process-internal"
   comment at `packages/core/src/permission.ts:328`.
2. **HIGH — the mockup kit is out of date.** Its hash for `tool-steps.ts` is
   `26e00152`; HEAD's is `f70b179c` (`tools/mockup-kit/generated/kit-data.json:14`).
   The no-drift test fails. Run `bun run mockup-kit`.
3. **MEDIUM — the first thought is drawn ABOVE the group header.**
   `groupItems` (`apps/mobile/src/tool-steps.ts`) puts it on a row before the
   anchor, and the anchor draws the header. Think → call → text, then tap:
   `○ Thought`, `⌄ Ran 2 commands`, steps. The header moves down on tap and
   cuts the thread. Seen in `53-tool-group-expanded-light.png`. This breaks D4
   (the list follows the header). Test (d) checks cell kinds only, so it
   cannot see this.
4. **MEDIUM — calls that have not finished read `Ran …`.** With `minRun: 1`, a
   solo row closes the calls before it. Parallel shell + `agent_task`, both
   running: the shell shows `❯ Ran 1 command`, with no live row (base: a live
   `step`). An ask on the second of two parallel calls does the same to the
   first, which is only queued (asks come before any call runs).

**Low:** the footer under an OPEN thinking group has `up: false`; D2 says `true`.

**Gate (`bun run check`):** FAIL. Typecheck and lint clean; 24111 pass, 16
skip, 5 fail. Two fails are findings 1–2. The other three are in
`ps-cmd.test.ts`, a file this branch does not touch; not re-run on main. The 16
skips (documented baseline: 5) were not examined.

**E2e:** no final GATE line: my full run (`1796207449624`) was stopped at the
time limit. Before that 67 flows passed, including 08/08b/08c, 29 and 53, and
`34-hub-scheduled` timed out (not re-run; cause unknown). No red run on main.

**Mutations, all red, all reverted, tree clean:** ask ignored in `solo`;
`!slotThinking` dropped; `waiting` dropped from cell equality; TUI ask feed
restored (live projection only, not the idle one). Memo key and
`groupThought.ms` not mutated.

**Premises:** Context repro B on base: TRUE (group live). "`isThinking` and a
live `current` exclude each other": TRUE. "Call id is display-only": no
deciding read found by grep. "Nothing draws between the anchor and the end":
TRUE collapsed, but D4 missed the rows BEFORE the anchor (finding 3). The
other cited lines were not checked one by one.

**Attacks tried:** leading thought (finding 3); parallel calls (finding 4);
merged reset inside a run (held: merged only when `ok`); ask on an earlier
parallel call (held); repro script `probe-review.ts` in the task scratch folder.

**Executor:** the pure rules are well tested, but the claimed gate misses two
red tests outside the touched files, and the expanded shot was not checked
against the mockup. Reviewer wrote the plan's model family too
(claude-opus-5-5), so blind spots may be shared; the executor was DeepSeek.

*— claude-opus-5-5, 2026-12-02*

### Round 2

Reviewed `af986cc3..HEAD`: the fixes are in `9af9aff9`; HEAD holds only gate
fixes to two test files.

**Verdict: REQUEST-CHANGES** — all 4 findings fixed; 1 new MEDIUM.

| Round 1 finding | Now | Mutation |
| --- | --- | --- |
| HIGH 1, trust test | fixed; `origin` still pinned as absent | drop the pass-through → red |
| HIGH 2, stale kit | fixed; the no-drift test passes | not needed |
| MEDIUM 3, thought above header | fixed; seen in the new flow 53 screenshot | never draw `lead` → red |
| MEDIUM 4, unfinished reads `Ran` | fixed; Round 1 probe now shows live rows | `stillLive` off → red |

**New MEDIUM — an old unfinished call comes back to life.** `stillLive`
(`apps/mobile/src/tool-steps.ts:554`) checks every group, not only the current
turn's. If a turn dies and leaves a call `running`, the next turn draws that
old call as live again. Probe `probe-r2.ts`, rows `[user, old running, user,
new running]`: both groups get `phase: "tool"`, so two live slots. The listed
failure mode says a dead turn's call never blinks. I found nothing in
`transcript.ts` that settles a call when its turn ends; I did not reproduce the
dead turn on a device. Fix: apply `stillLive` only after the last gap that is
not a solo row, and add this case as a test.

**Low:**
- `transcript-cell.ts`: deleting the three `lead` comparisons keeps all tests
  green. The plan asks for a test that goes red.
- `session-store.test.ts:394` uses status `"done"`, which does not exist
  (`as never` hides it). Use `"ok"`.
- `ps-cmd.test.ts`: main already fixed this its own way (`TUI_PID`), so expect
  a merge conflict; keep main's. I could not simulate the merge.
- Footer thread under an open thinking group: still `up: false`.

**Gate:** `bun run check` PASS — 24118 pass, 16 skip, 0 fail; typecheck and
lint clean. The 16 skips were not examined.

**E2e:** run `1796215020214`, flow 53: `GATE PASS — 1 passed, 0 failed`
(executor's run; I read its summary and screenshot). `34-hub-scheduled`
(Round 1 timeout), my rerun `1796217004793`: `GATE PASS — 1 passed, 0 failed,
0 known-bug, 0 quarantined (of 1; 59 s)`. No full gate since the fixes; no red run on main.

All my mutations are reverted; only this doc changed.

*— claude-opus-5-5, 2026-12-02*

### Round 3

**Verdict: PASS (APPROVE-WITH-NITS)** — no HIGH or MEDIUM left. Reviewed
`06c78e50..HEAD` (the fixes are in `b68a16bf` and `8b43a38f`).

| Round 2 finding | Now | Mutation |
| --- | --- | --- |
| MEDIUM, old call live again | fixed; `probe-r2.ts`: the old call is closed, the new one live | drop the turn limit → red |
| Low, `lead` not tested | fixed | delete the three comparisons → red |
| Low, status `"done"` | fixed, now `"ok"` | not needed |

**Attacks on the fix:**
- A steer adds a `user` row mid-turn, so it could cut the turn in two. Held by
  code reading: the agent adds steers only between rounds, after the calls end.
- Round 1 probe, parallel calls and asks: same good result as Round 2.
- Not covered: a turn that starts with no `user` row keeps the old turn start,
  so a stale call could still show live. Not reproduced; low.

**Low, left open:** the footer under an open thinking group has `up: false`
(D2 says `true`); `ps-cmd.test.ts` will probably conflict at merge (keep main's).

**Gate:** `bun run check` PASS — 24119 pass, 16 skip (not examined), 0 fail;
typecheck and lint clean.

**E2e:** not run this round. Still owed before the merge: one full e2e gate.
The only full run was stopped early, before the fixes, and there is no red run
on main.

Mutations reverted; only this doc changed.

*— claude-opus-5-5, 2026-12-02*
