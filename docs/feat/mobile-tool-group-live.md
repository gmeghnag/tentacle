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

## Review
