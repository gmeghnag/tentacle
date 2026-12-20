# fix/agent-message-below-fold — a sent message must be visible in the Activity detail

> **Status:** execution (Review pending)
> **Branch:** `fix/agent-message-below-fold`
> **Size:** S · **Blast:** contained · **Suited:** standard review
> **Changelog:** `changelog.d/agent-message-below-fold.fixed.md`

## Context

*— Ergo, 2026-12-20*

Two failures of the mobile e2e gate on a 402×874 pt screen (iPhone 17 Pro); both
pass on the 440 pt one.

1. **App defect** (flow `27-activity`): in a RUNNING agent's detail the person
   sends a message; `<Sent>` renders it at the END of the `activity-steps`
   ScrollView, below the visible part of the half sheet. Evidence: the list is
   visible at y 612–779 and `activity-mark-sent-*` is not in the hierarchy. The
   message and its sent/read mark must be scrolled into view — but only for a
   newly sent message, never for a step, a sent→read mark, or opening the sheet.
   The same applies to the Finished half (`activity-report`), where `<Sent>` is
   also at the end.
2. **Test defect** (flow `52-hscroll-swipe`, step 4): the drift swipe starts at
   `30%` of 874 = 262.2 pt, inside row-r4 (214–271), while it asserts row-r5.
   It must start on row-r5's plain text (278–307 pt) on both 874 and 956 pt.

**Repro:** the gate evidence above (2026-12-20, supplied with the task). No
simulator/e2e run here: the simulators and gate are in use; the orchestrator
runs the flows later. The red unit test below is the local reproduction of the
app defect.

## Implementation

*— Ergo, 2026-12-20*

### Load-bearing assumption

`recordSent` replaces only the target child's array in `SentMemory`
(`apps/mobile/src/subagent-detail.ts:38-41`), and `sheetDetail` hands that exact
array to `detailView` (`:306`). Therefore the raw array's **identity** changes
iff a new message arrived: a step changes the row, a read mark is derived from
`row.userRead`, and neither touches the array.

### Preconditions

- `<Sent>` is the last child of both ScrollViews
  (`apps/mobile/src/screens/SubagentDetail.tsx`, running and Finished halves).
- React Native must scroll after layout: `onContentSizeChange`, not the send
  tick. The sheet's own content-follow uses the same event
  (`apps/mobile/src/screens/ActivitySheet.tsx:356`).
- AGENTS §7: the decision is pure and tested; the component only renders.

### Design

- `SubagentDetailView.sentSource` carries the raw echo list. `sheetDetail` uses
  one shared `NO_SENT` empty array so an empty list's identity is stable.
- Pure `sentScrollOnLayout(state, childId, sent)`: no scroll on the opening
  baseline, on the same list, or on a child switch; one scroll when the list
  identity changed. `sentScrollStart` is the baseline.
- `SubagentDetail` keeps a ScrollView ref and the scroll state, and on
  `onContentSizeChange` scrolls to the end only when the pure rule says so.
  Both ScrollViews share the handler.

### Files

- `apps/mobile/src/subagent-detail.ts` — `sentSource`, `sentScrollStart`,
  `sentScrollOnLayout`, stable `NO_SENT`.
- `apps/mobile/src/screens/SubagentDetail.tsx` — refs + layout-driven scroll.
- `apps/mobile/test/subagent-detail.test.ts` — the pure rule.
- `apps/mobile/test/subagent-detail-scroll.test.ts` — the rendered wiring.
- `apps/mobile/e2e/flows/52-hscroll-swipe.yaml` — 32%→35% (arithmetic below).
- `changelog.d/agent-message-below-fold.fixed.md`.

### Failure modes

- Open with messages already present: baseline is the current list → no scroll.
- Step arrives / mark flips: same list reference → no scroll.
- New message: one scroll at layout; the next layout is a no-op.
- Child switch without unmount: new baseline, no scroll.
- Empty list: `NO_SENT` avoids a fresh `[]` looking like a new message.

### Tests

- Pure rule: baseline, one scroll on a new echo, no scroll on the same list,
  child switch re-baselines (`subagent-detail.test.ts`).
- Rendered: both `activity-steps` and `activity-report` scroll on a new echo
  only; opening, steps and read marks do not
  (`subagent-detail-scroll.test.ts`, component called + elements walked, with a
  refs-preserving hook dispatcher; fake `scrollToEnd`). No source-text reads.
- Flow 52 arithmetic: row-r5 plain text is y 278–307 pt on both screens (status
  bar + header are the same height in points; the table starts at 312). Start
  32%: `0.32×874 = 279.68`, `0.32×956 = 305.92` — both inside. The old 30% is
  `0.30×874 = 262.2`, inside row-r4 (214–271). End 35% keeps the 3% drift:
  `0.35×874 = 305.90`, `0.35×956 = 334.60`. Assertions unchanged.

## Execution

*— Ergo, 2026-12-20*

- Red on the old component (`bun test apps/mobile/test/subagent-detail-scroll.test.ts`):
  3 fail — the ScrollViews have no `ref` and no `onContentSizeChange`.
- Green after the change: `bun test apps/mobile/test/subagent-detail.test.ts
  apps/mobile/test/subagent-detail-scroll.test.ts` → 33 pass, 0 fail.
- `bun test apps/mobile/test` → 7356 pass, 0 fail (452 files).
- `bun run test` (full parallel gate) → 30287 pass, 29 skip, 0 fail.
- `NODE_OPTIONS=--max-old-space-size=8192 bun run typecheck` → pass.
- `bun run lint` → clean (after `biome check --write` on the two new/edited
  files).
- Not run: the simulators and the e2e gate (explicitly out of scope here);
  flows 27 and 52 are verified by the orchestrator later.

## Review