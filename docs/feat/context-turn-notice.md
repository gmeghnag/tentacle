# feat/context-turn-notice — `turn_notice` typed update + shared `describeNotice`

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated 2026-12-08)
> **Branch:** `feat/context-turn-notice`
> **Type:** feat · **Size:** L · **Blast:** cross-module · **Suited:** strong model executes; Review mandatory fresh-context (L), red-teaming the AGENTS §7 protocol bullet
> **Changelog:** `changelog.d/context-turn-notice.changed.md`

## Context

*— claude-opus-5-5, 2026-12-09*

Slice 5 of `docs/eval/context-exhaustion.md` (table row 5, design §6 «One typed
notice»). Owner 2026-12-08: «Ok» to queue it; details delegated. Slice 4
(`feat/context-recovery-ladder`, merged at `c0d9a0df`) built the ladder; this
slice gives every notice the loop raises about a turn's end ONE typed fact on
the wire and ONE pure describer shared by the TUI, the phone and the plain CLI.

Today, verified:

- The cut-reply fact crosses the wire as `truncated_reply {reason, retrying}`
  (`packages/protocol/src/updates.ts:202-214`, class `display` at `:650`),
  yielded at three places in the loop (`packages/agent/src/agent.ts:2356`,
  `:2425`, `:2442-2446`). Its WORDS are built from that shape in three
  places: TUI and phone share core `truncationNotice`
  (`packages/core/src/truncation.ts:47`, called at `packages/tui/src/state.ts:837`
  and `apps/mobile/src/transcript.ts:753`), but the `-p` log has its own words
  (`packages/cli/src/log-events.ts:450-459`, «reply cut (output limit); re-asking»)
  and the CLI trace its own path (`packages/cli/src/render.ts:75-78`, `:214`).
- The ladder's steps (`agent.ts:1602-1727`) emit no notice of their own:
  - **prune** that makes room → `return {kind:"retry"}` at `agent.ts:1658`, no
    event at all: the user is never told the context was trimmed;
  - **compact** → only the history barrier `context_reset{cause:"auto_compact"}`
    (`agent.ts:1722`), which each frontend turns into its compaction separator
    (`packages/tui/src/state.ts:875-881`, `apps/mobile/src/transcript.ts:809-812`);
  - **fail** → `ContextFullError` (`agent.ts:1632-1641`), whose message is the
    pure `describeContextFull` (`packages/core/src/truncation.ts:180-190`) and
    reaches the user through the failed-turn path.
- `NoticeLevel` + the word «Warning» are already single-sourced
  (`packages/core/src/notice.ts:8-57`): meaning is in the word, never the hue
  (owner colour-blind).

The eval's «today each side has its own words» is partly stale (TUI and phone
already share `truncationNotice`); the real gaps are (1) no typed
cause/action/outcome fact, (2) a silent prune step, (3) the CLI's own words.

**Repro** (2026-12-09, this branch = `main` @ `ddade67f`):

```
$ rg -c "turn_notice|describeNotice" packages apps -g '!node_modules'
(no output: the kind and the describer do not exist)
$ rg -n "yield" packages/agent/src/agent.ts | rg "^1[67][0-9]{2}:"
1720:      yield { type: "context_note", text: TRUNCATION_REASK_NOTE, reason: "continue" };
1722:    yield { type: "context_reset", messages: [...input.messages], cause: "auto_compact" };
(the prune step, agent.ts:1656-1658, yields nothing)
$ rg -n "reply cut" packages/cli/src/log-events.ts
457:              ? `reply cut (output limit)${update.retrying === true ? "; re-asking" : ""}`
458:              : "reply cut (no stop reason)",
```

Note: the brief points at a TODO.md item **feat/context-turn-notice**; it is not
in this tree's `TODO.md`. The orchestrator adds the index line at merge (§10).

## Implementation

*— claude-opus-5-5, 2026-12-09*

**APPROVED** (orchestrator, owner-delegated). No choice below weakens an AGENTS
§7 trust rule: the kind is daemon → client display only, the pod gains no
capability, nothing is persisted.

### Load-bearing assumption

**A new `display` update kind is free to add: an older client skips it with ONE
`unsupported` notice and nothing hangs.** Proved: `UPDATE_CLASS` is a total
`Record` over `SessionUpdate["type"]` (`packages/protocol/src/updates.ts:637`,
so a new member without a class is a compile error) and its contract — «a client
MUST skip an unknown `display` event (reporting it once as `unsupported`)» — is at
`updates.ts:619-629`; `truncated_reply` itself was added this way (`:197-200`,
«Display class, so no `PROTOCOL_VERSION` bump»). The *removal* of
`truncated_reply` is the breaking part, handled by a `protocol.d/` note (D2).

### Preconditions

- Both frontends can import core: phone `@tentacle/core` dependency
  (`apps/mobile/package.json:11`) and already imports `truncationNotice` from it
  (`apps/mobile/src/transcript.ts:22`); core re-exports `truncation.ts` and
  `compaction-view.ts` (`packages/core/src/index.ts:15,17`).
- Wire both ends (AGENTS §7): agent → wire in `packages/daemon/src/mapping.ts:397-398`,
  wire → event in `packages/client/src/mapping.ts:400-410`.
- Notices are rendering-only, never persisted (AGENTS §7 persistence: «never
  rendering-only events»); `truncated_reply` is not in the session log today
  (`rg truncated_reply packages/core` hits only a comment, `truncation.ts:6`).
- The ladder runs once per turn and returns `retry` / `cancelled` / `fail`
  (`agent.ts:925-932`, `:1642-1652`): each step is a single, known point to emit.
- The prune step's fit check already computes the estimated prompt
  (`agent.ts:1577-1599`, `estimateUsed` → `planContextBudget`), and the
  compaction step already has `fact.fromTokens/toTokens` (`agent.ts:1680-1686`).
- An enum member added later to a KNOWN kind makes an older client report
  `malformed` (`updates.ts:195-198`): the enums below are closed on purpose.

### Design

**D1 — The fact (core type + wire schema, same shape).** In a new pure module
`packages/core/src/turn-notice.ts`:

```ts
export type NoticeCause = "output_limit" | "stream_cut" | "context_full";
export type NoticeAction = "continue" | "pruned" | "compacted" | "none";
export type NoticeOutcome = "retrying" | "failed";
export interface TurnNotice {
  readonly cause: NoticeCause;
  readonly action: NoticeAction;
  readonly outcome: NoticeOutcome;
  readonly before?: number; // tokens, context_full only
  readonly after?: number;
}
```

Wire: `TurnNoticeSchema = z.object({ type: z.literal("turn_notice"), cause: z.enum(…),
action: z.enum(…), outcome: z.enum(…), before: z.number().int().nonnegative().optional(),
after: … })` — a strip schema (never `.strict()`), `UPDATE_CLASS.turn_notice = "display"`.
AgentEvent (`agent.ts:~636`): `{ type: "turn_notice" } & TurnNotice`, flat, same
fields as the wire.

**D2 — `turn_notice` supersedes `truncated_reply` (Orchestrator decision 1).**
The loop yields `turn_notice` where it yields `truncated_reply` today:

| site | today | becomes |
|---|---|---|
| `agent.ts:2356` stream cut | `{reason:"cut", retrying:false}` | `{cause:"stream_cut", action:"none", outcome:"failed"}` |
| `agent.ts:2425` cut tool call | `{reason:"length", retrying:false}` | `{cause:"output_limit", action:"none", outcome:"failed"}` |
| `agent.ts:2442` length, budget left | `retrying:true` | `{cause:"output_limit", action:"continue", outcome:"retrying"}` |
| `agent.ts:2442` length, budget spent | `retrying:false` | `{cause:"output_limit", action:"none", outcome:"failed"}` |

`truncated_reply` is removed end to end (AgentEvent, daemon mapping, protocol
union + `UPDATE_CLASS` + schema, client mapping, TUI, phone, CLI render,
log-events). Removing a kind is «truly breaking» (AGENTS §7) → the executor
writes `protocol.d/context-turn-notice.md` (never edits `PROTOCOL_VERSION`).

**D3 — The ladder's steps (Orchestrator decision 2).**
- prune that fits (`agent.ts:1656-1658`): before `return {kind:"retry"}`, yield
  `{cause:"context_full", action:"pruned", outcome:"retrying", before: input.used,
  after: <the estimate fitsContext just computed>}` — refactor `fitsContext` to
  return the planned `promptTokens` (or `undefined`) alongside the verdict; no
  second estimate. A prune that does NOT fit emits nothing: the compaction that
  follows reports `before` from the same `input.used`.
- compaction (`agent.ts:1722`): right AFTER the `context_reset{auto_compact}`
  barrier, yield `{cause:"context_full", action:"compacted", outcome:"retrying",
  before: fact.fromTokens, after: fact.toTokens}`.
- fail: unchanged — `ContextFullError` and its `describeContextFull` text through
  the failed-turn path. No `turn_notice` for it (it would duplicate the failure
  line; today's style). The NA notice task decides whether it becomes a notice.

**D4 — One pure describer.** In `turn-notice.ts`:

```ts
export interface NoticeContext { readonly answered: boolean; readonly again?: boolean }
export function describeNotice(n: TurnNotice, ctx: NoticeContext): { short: Notice; full: string };
export function noticeRow(n: TurnNotice, ctx: NoticeContext): Notice | null;
```

- `describeNotice` is TOTAL over every cause × action × outcome (an incoherent
  combo falls back to its cause's generic sentence — never `undefined`/`NaN`).
  `short` = the row (`Notice` with level + headline + detail); `full` = one
  plain sentence for the CLI trace / `-p` log.
- For `output_limit` / `stream_cut`, `short` is EXACTLY today's
  `truncationNotice(reason, {answered, retrying, again})` output (mapping:
  `stream_cut`→`"cut"`, else `"length"`; `retrying` = `outcome==="retrying"`),
  so every existing TUI/phone wording test stays green unchanged — that is the
  parity guard. `truncationNotice` becomes a private helper of the new module
  (or is kept exported and called by it; executor's choice, one definition).
- `full` for those causes = `noticePlainText(short)` (what `render.ts` prints
  today, `render.ts:78`); log-events.ts uses `full` too, dropping its own words.
- New words, `context_full` (English, the WORD carries the meaning):
  `pruned·retrying` → `info("Context trimmed · 118k → 92k tokens")`;
  `compacted·retrying` → `info("Context compacted · 126k → 14k tokens")`;
  figures via core `formatTokens` (`packages/core/src/format.ts:21`); a missing number →
  the headline without figures. `context_full·*·failed` (not emitted, still
  described for totality) → `warning("Context full", "couldn't make room")`.
- `noticeRow` = `short`, except `context_full·compacted·retrying` → `null`:
  the barrier's compaction separator IS that row today (`state.ts:876-880`,
  `transcript.ts:810-811`); drawing both would repeat the figures.

**D5 — Frontends (rendering stays today's style).** TUI `state.ts:822-853` and
phone `transcript.ts:743-766` replace `case "truncated_reply"` with
`case "turn_notice"`: the `output_limit`/`stream_cut` branch keeps its exact
fold (re-ask merge via `reaskContinueAt`, per-turn dedupe, `reask` marker), the
word source becoming `describeNotice(...).short`; the `reask` marker condition
becomes `cause==="output_limit" && outcome==="retrying"`. `context_full` →
`noticeRow` → `pushNoticeItem` / `pushTyped`, or no change on `null`. CLI
`render.ts` and `AnswerSplit` dedupe key `${cause}/${action}/${outcome}`.

### Files

Dependency order:

1. `packages/core/src/turn-notice.ts` (new), `packages/core/src/index.ts` (export);
   `packages/core/src/truncation.ts` (only if `truncationNotice` moves).
2. `packages/protocol/src/updates.ts` — `TurnNoticeSchema`, union member,
   `UPDATE_CLASS.turn_notice: "display"`; remove `TruncatedReplySchema`
   (`:202-214`, `:589`, `:650`). `protocol.d/context-turn-notice.md` (new note).
   `packages/protocol/schema/protocol.json` via `bun run schema:export` so
   `json-schema.test.ts` is green on the branch (the merge's `protocol:bump`
   regenerates it again).
3. `packages/agent/src/agent.ts` — AgentEvent member (`~:636`), the four yield
   sites (D2), `fitsContext` return + the two ladder yields (D3).
4. `packages/daemon/src/mapping.ts:397-398`.
5. `packages/client/src/mapping.ts:400-410` (+ its event type if separate).
6. `packages/cli/src/render.ts:75-78, :94-125, :214-230`, `packages/cli/src/log-events.ts:450-459`.
7. `packages/tui/src/state.ts:822-853`.
8. `apps/mobile/src/transcript.ts:743-766`.
9. Tests listed below (migrating the 15 files + one fixture that name
   `truncated_reply`: `rg -l truncated_reply packages/*/test apps/*/test`).
10. `changelog.d/context-turn-notice.changed.md`: «**The context trim is shown.** When tentacle trims the context to make room it now says so, with the before/after size; the TUI, the phone and the plain CLI word every cut-reply and context notice the same way.»

### Failure modes

- **Version skew, older client ↔ newer daemon:** `turn_notice` is display → one
  `unsupported` line, the turn runs. The removal of `truncated_reply` makes the
  pair mismatch; the merge-time bump turns it into a clean `VersionMismatch` at
  `initialize` (AGENTS §7) instead of a silently lost cut notice.
- **A later new cause/action:** a new enum member of this known kind is a
  breaking change (`updates.ts:195-198`) → it needs its own `protocol.d/` note.
  Written into the schema's doc comment.
- **Missing numbers** (estimate unavailable, a pre-figures compaction): the
  headline without figures, never `NaN`/`0 → 0` (pinned).
- **Compaction notice vs the barrier on a resyncing client:** the notice is
  yielded AFTER `context_reset`, and `noticeRow` draws nothing for it, so a
  client that resyncs on the barrier loses nothing visible.
- **Abort during the ladder:** `cancelled` returns before either yield
  (`agent.ts:1669-1671`); no half-told step.
- **Duplicate notices in a turn:** the existing per-turn dedupe
  (`noticeSeenThisTurn`, `state.ts:342`) keys on the headline, unchanged; the
  ladder runs at most once per turn (`agent.ts:1642`).
- **Sub-agents:** a child keeps `ContextFullError` as its tool error
  (`packages/cli/src/wiring.ts:1766`); its own events nest — no new path.

### Tests

Red first for each (show the failing assertion, not an import error), then green:

- `packages/core/test/turn-notice.test.ts` (new): `describeNotice` over EVERY
  cause × action × outcome (3×4×2) × `answered` × `again` — non-empty `short.text`
  and `full`, no `undefined`/`NaN`; exact words for the emitted combos; for
  `output_limit`/`stream_cut` deep-equal to today's `truncationNotice` output
  (the parity table); figures present/absent; `noticeRow` null only for
  `context_full·compacted·retrying`.
- `packages/protocol/test/` (migrate `truncated-kind.test.ts` → `turn-notice-kind.test.ts`):
  parse round trip, an unknown extra field stripped, `UPDATE_CLASS.turn_notice === "display"`,
  `truncated_reply` no longer parses.
- Client mapping round trip (migrate `packages/client/test/truncated-mapping.test.ts`
  and `packages/daemon/test/truncated-mapping.test.ts`): for every combo,
  agent event → daemon mapping → wire parse → client mapping deep-equals the
  original event.
- Agent (`packages/agent/test/truncated-reply.test.ts`, `context-ladder.test.ts`):
  the four sites yield the D2 shapes; prune-that-fits yields `pruned·retrying`
  with `before > after`; compaction yields `compacted·retrying` immediately after
  the `context_reset{auto_compact}`; a failed ladder yields NO `turn_notice`.
  Non-vacuity by mutation: drop the prune yield → the test fails.
- TUI (`truncated-reply-notice.test.tsx`, `harness-lines.test.ts`) and phone
  (`reask-parity.test.ts`, `transcript.test.ts` + fixture): same frames/rows as
  today for the truncation cases; a new `Context trimmed · …` row on both; no
  extra row for `compacted`; the phone/TUI parity test covers `turn_notice`.
- CLI (`truncated-render.test.ts`): trace and `-p` log lines come from
  `describeNotice(...).full`.

#### Orchestrator decisions

1. **Remove `truncated_reply`, not keep it beside `turn_notice`** (recommended).
   Two kinds for one fact is debt; pre-public, breaking is allowed when it
   improves the design (AGENTS §7), via a `protocol.d/` note. Rejected: keeping
   it for older clients (a compat shim, which §7 forbids now).
2. **Emit `pruned` and `compacted`; the `fail` step stays the error**
   (recommended). Today's style is the failure line; a notice too would
   duplicate it. The NA notice UI task may promote it.
3. **Closed enums on the wire** (recommended): exact validation; growth is a
   noted break. Rejected: `z.string()` + a client-side fallback (a shim).
4. **Size L, not the eval's M**: ~10 source files across 7 packages + 15 test
   files to migrate. Per §10 an L runs on a strong model with fresh-context
   Review; splitting it would leave two kinds on the wire between slices.

## Execution

*— Claude (claude-code agent), 2026-12-09*

Load-bearing check re-run: `rg -n "turn_notice|describeNotice" packages apps` →
no hits before the change; `UPDATE_CLASS` is a total `Record`
(`updates.ts:637`). Held.

Built in the plan's dependency order:

1. **core** — new `packages/core/src/turn-notice.ts` (`TurnNotice`,
   `NoticeContext`, `describeNotice`, `noticeRow`), exported from `index.ts`.
   `describeNotice` delegates the cut causes to the kept-exported
   `truncationNotice` (one definition; parity in the TUI/phone wording).
   `context_full` rows: `pruned`/`compacted` are `info("Context trimmed · …")`
   / `info("Context compacted · …")` with `formatTokens` figures; every other
   combo is `warning("Context full", "couldn't make room")`. `full` is
   `noticePlainText(short)`.
2. **protocol** — `TurnNoticeSchema` (strip, closed enums), union member,
   `UPDATE_CLASS.turn_notice = "display"`; `TruncatedReplySchema`/member/class
   removed. `protocol.d/context-turn-notice.md` added; `bun run schema:export`
   regenerated `packages/protocol/schema/protocol.json` (json-schema test green).
3. **agent** — `AgentEvent` member `{type:"turn_notice"} & TurnNotice`; the four
   D2 sites rewritten; `fitsContext` now returns `{fits, promptTokens} |
   undefined` so the prune notice reports the estimate it already computed;
   the prune-that-fits and the post-`context_reset` compaction yields added.
4. **daemon/client** — both mapping arms carry the figures only when present.
5. **cli** — `render.ts` arm + `turnNoticeLine` (tag `[truncated]` for the cut
   causes, `[context]` for the ladder rows — a small choice the plan left open);
   `AnswerSplit` dedupe key `${cause}/${action}/${outcome}`;
   `log-events.ts` uses `describeNotice(...).full`.
6. **tui / phone** — both `case "turn_notice"` keep the exact re-ask fold for
   the cut causes and push `noticeRow` for `context_full` (nothing for
   `compacted`).
7. **tests** — migrated 15 files; renamed `protocol/.../truncated-kind.test.ts`
   → `turn-notice-kind.test.ts` and the two mapping tests →
   `turn-notice-mapping.test.ts`; new `core/test/turn-notice.test.ts` (3×4×2 ×
   answered × again totality, parity table, figures, `noticeRow`).

**Red before green**

- `core/test/turn-notice.test.ts` on a skeleton without `formatTokens`: 4 fail
  (`Received: "Context trimmed · 118000 → 92000 tokens"`), then 10 pass.
- Mutation checks (reverted after each):
  - drop the prune yield → `context-ladder` “a forced prune that fits retries
    without compacting” fails (13 pass / 1 fail);
  - drop the compaction yield → T1 fails (13/1);
  - `noticeRow` never `null` → TUI “an auto-compaction adds no second row” and
the phone parity case fail (`Received: "○ Context compacted · 126k → 14k
    tokens"`), 33 pass / 3 fail.

**Drift from the Implementation**

- The prune `after` is `fit.promptTokens` (the planned estimate), as designed.
- The plan's notion that a `turn_notice` would fail an older client is handled
  by the wire removal + `protocol.d/` note; nothing else changed.
- `packages/core/src/truncation.ts`'s header comment now names `turn_notice`
  (cosmetic).
- `apps/mobile/test/transcript.test.ts` could not be executed in this worktree
  (`apps/mobile` has no `node_modules`; `highlight.js` is not installed).
  `reask-parity.test.ts` runs green after linking `@tentacle/*` into
  `apps/mobile/node_modules` (gitignored); the transcript test's edits are the
  same mechanical event-shape swaps, and the fixture is JSON-valid.

Verification run here: core/turn-notice, protocol kind + json-schema,
client/daemon mapping, cli render, tui harness/notice/command-echo, agent
truncated/empty/context-full/context-ladder, mobile reask-parity — all green
(see per-slice report). `biome check` on every changed file: clean. Per-package
`tsc` on the touched packages shows only pre-existing environment errors (no
`@tentacle/protocol` path in the tui/daemon test projects, missing DOM libs,
missing mobile deps).

## Review

*— claude-opus-5-5, 2026-12-09* (fresh context; a different model family from the
deepseek executor; the same model as the plan's author, so the plan's own blind spots
may survive this pass)

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM findings.

**Gate (run by me):** `bun run test` 25900 pass · 24 skip · 0 fail (1790 files;
the diff adds no `.skip`/`skipIf`); touched files 956 pass / 0 fail (incl.
`apps/mobile` reask-parity + transcript); `bun run typecheck` clean (all four
projects); `bun run lint` clean. Mobile e2e gate not run: the phone change is
reducer-only (`transcript.ts:743-773`) and is covered by the parity tests.

**Premises:** `UPDATE_CLASS` total Record — TRUE (a missing class fails tsc);
display contract — TRUE; both mapping ends wired — TRUE (`daemon/src/mapping.ts:396`,
`client/src/mapping.ts:400`); notices not persisted — TRUE (no `turn_notice` in
core/daemon persistence); no `truncated_reply` left in src (`rg`) — TRUE;
`PROTOCOL_VERSION` untouched, `protocol.d/` note present — TRUE.

**Mutations (each reverted; tree confirmed clean with `git status`):** daemon drops
`before` → daemon mapping test FAILS; client drops `after` → client round-trip
FAILS; prune `after = input.used` → context-ladder T3 FAILS; core
`retrying = action==="continue"` → NOT caught (equivalent on every emitted combo,
so it differs only on incoherent combos; nit 1).

**Attacks tried:** (1) version skew: removal → note → `VersionMismatch` at
merge; `turn_notice` is display; holds. (2) Leftover consumers of the old kind
(web/relay/apps-host/log-events/render): none. (3) Abort mid-ladder: `cancelled`
returns before either yield; holds. (4) Compaction double row: `noticeRow` null,
pinned in the TUI and on the phone; holds. (5) Privacy scan of the diff (IPs, host names,
user paths, key files): clean.

**Nits (not blocking):**
1. `packages/core/test/turn-notice.test.ts`: the parity table does not pin cut
   causes on incoherent combos (`output_limit·none·retrying`), so `retrying`'s
   source is not mutation-tight.
2. `packages/agent/src/agent.ts:1667`: at the `length` stage, `before` is
   prompt+completion as measured by the server (`:2422`), while `after` is a prompt-only estimate.
   The units don't match (but this is what the plan prescribed); the result reads fine as long as before > after.
3. `packages/cli/src/log-events.ts:1`: the import sits above the module doc
   comment. Also, `-p` log always uses `answered: true`.

**Executor behaviour:** followed the plan's order and file list; it reported the
red-before-green and mutation results honestly, along with its environment limits; the one choice it made on its own
(the `[context]` tag) is minor and disclosed.
