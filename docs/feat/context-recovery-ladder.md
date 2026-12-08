# feat/context-recovery-ladder — room-left nudges, then a recovery ladder instead of «context full»

> **Status:** implementation (APPROVED — orchestrator, owner-delegated 2026-12-08)
> **Branch:** `feat/context-recovery-ladder`
> Type: feat · **Size:** M · **Blast:** load-bearing (agent loop: request assembly, an in-turn history replacement) · **Suited:** Opus executes; mandatory fresh-context Review red-teaming the in-turn replacement (persistence barrier, RPC peer, one loop)
> **Changelog:** `changelog.d/context-recovery-ladder.added.md`

## Context

*— claude-opus-5-5, 2026-12-08*

Slice 4 of `docs/eval/context-exhaustion.md` («Recovery ladder + pre-flight in
the loop»). Owner 08/12: «Si grazie». Binding: that eval's **Owner decisions**
(2026-11-28), Q1 (revised), Q2, Q4, Q5, Q6.

**Trigger (owner TUI, 08/12, Qwen4 NVFP4, window 262,144).** The model reached
~255.2k tokens with **no nudge at all**, and the turn died with «the context
window is full … it was not sent». With the Q4 constants: margin =
⌈262,144/50⌉ = 5,243, so room = 262,144 − 255,200 − 5,243 = 1,701 < floor 4,096
→ the pre-flight refused the round (`agent.ts:1963-1971`). On its way there the
conversation crossed `warn` (prompt ≥ 244,613) and `ultimatum` (≥ 250,757), and
nothing acted on either.

**Why (verified, the repro).** Slices 1–3 landed: the planner computes the
pressure levels (`packages/core/src/context-budget.ts:30,93-104`), the loop
plans every round (`agent.ts:1963`, `:2565-2603`), bounded compaction exists
(`Agent.prepareCompaction`, `agent.ts:1468-1520`). But the ONLY consumers of a
level are the two `=== "full"` refusals:

```
$ rg -n 'level ===|"warn"|ultimatum|prepareCompaction' packages/agent/src --glob '!**/test/**'
packages/agent/src/agent.ts:1964:      if (budget?.level === "full") {
packages/agent/src/agent.ts:2385:        if (finalBudget?.level === "full") {
packages/agent/src/agent.ts:1468:  async prepareCompaction(
packages/agent/src/session.ts:449:    const prepared = await this.agent.prepareCompaction(this.id, this.messages, signal);
```
(run 2026-12-08 on this branch = `main` 135979fc). So: no instruction at
`warn`/`ultimatum` (the model sees only its fill-% line, `agent.ts:2466-2504`),
and no ladder at `full` — `prepareCompaction` is called only by manual
`/compact`. The executor's first red test (Tests T1, the 262k case) is the
runnable repro.

**Owner decisions applied (exactly).**
- Thresholds on **room left** (window − prompt − margin), not a percentage:
  room ≤ 3 × floor (≈12k) → explicit instruction «update memory / the plan if
  needed, then call `context_reset`»; room ≤ 1.5 × floor (≈6k) → ultimatum
  «call `context_reset` now, nothing else»; below the floor the round is not
  sent and the ladder runs. Same for any window (32k … 1M).
- Ladder: lossless prune → bounded compaction → retry the round ONCE → clear
  failure notice. **`contextPrune` stays OFF** (Q2), so by default the prune
  step is a no-op; it runs only for a user who turned `contextPrune` on.
- `context.autoCompact: true` by default; off → the ladder ends at the failure
  notice (after the prune, if any).
- Q5: the instructions are live only (never persisted); a compaction is an
  epoch (persisted). Q6: the soft built-in default window gates nothing.

## Implementation

*— claude-opus-5-5, 2026-12-08*

### Load-bearing assumption

**The loop can already replace the history IN PLACE inside a turn, and every
runtime treats that as a barrier + a persisted new segment — so a compaction
installed the same way needs no new protocol, persistence or transport path.**
Proof: `runContextReset` commits `messages.length = 0; messages.push(...next)`
in one synchronous stretch and yields `{ type: "context_reset", messages }`
(`agent.ts:3328-3339`); the daemon turns that event into its barrier and
persists (`daemon/src/hosted-session.ts:4713-4718` → `historyReplaced`,
`:6022-6040`, which names the active turn because `compacting` is false
in-turn); the laptop worker flushes its store on it
(`cli/src/local-runtime.ts:846-851`); the wire is `history_replaced{reason:
"context_reset"}` = «history replaced INSIDE a turn, the snapshot names it»
(`protocol/src/updates.ts:345-356`), which clients APPEND
(`tui/src/turn-feed.ts:91-92`, `tui/src/state.ts:870-871`,
`apps/mobile/src/transcript.ts:647`). The messages array is the session's own
(`agent.ts:1028`), and `prepareCompaction` is non-mutating (`agent.ts:1462-1467`).

### Preconditions

- Pressure levels exist and are pure: `full` < 4,096 ≤ `ultimatum` ≤ 6,144 <
  `warn` ≤ 12,288 < `ok` (`context-budget.ts:93-104`); room = window − prompt −
  margin (`:76-77`).
- A plan exists only for a HARD window (Q6): `planRequest` returns `undefined`
  for the implicit default with no server window (`agent.ts:2576-2581`). So no
  nudge and no ladder on a soft window — the Q6 rule, unchanged.
- The three context-full exits are today's `ContextFullError` throws: pre-flight
  (`agent.ts:1964-1971`), server refusal (`:2062-2069`), `length` at a full
  window (`:2105-2129`). The ladder hooks exactly these three.
- Bounded re-asks keep the step budget with `budgetFrom++` (`agent.ts:2040-2047`);
  a reset sets `budgetFrom = iteration + 1` (`:2296-2305`).
- `withStatusLine` appends a request-only tail user message (`context-awareness.ts:108-117`)
  — the shape for a live-only instruction that keeps the cached prefix.
- `context_reset` is offered only when configured (`AgentConfig.contextReset`,
  `agent.ts:853-866`; wired from `config.contextReset.enabled`, `cli/src/wiring.ts:1549-1565`).
- `turnFrom` is a `const` index (`agent.ts:1718`) used only for old-image
  projection (`:1294`).
- `maybePrune` gates on `pruneAtPercent` and the gain (`agent.ts:1322-1360`); off
  when `contextPrune` is absent (`:1329-1332`).
- One loop for every runtime: `serve` (daemon and pod `serve --stdio`), the
  worker and one-shot all build the agent in `cli/src/wiring.ts`
  (`contextBudget` at `:1180-1185`, passed `:1764`); the TUI and phone see only
  wire updates.
- Manual `/compact` holds the busy slot, exclusive with a turn
  (`hosted-session.ts:5888-5902`): it cannot race the in-turn ladder.
- Config keys of this family are top-level objects merged per key
  (`config/src/schema.ts:666-695`, `resolve.ts:1039-1049`, `profile.ts:88,152`,
  `profile-session.ts:40-41,132-133`, `key-docs.ts:1226-1255`).

### Design

1. **Pure decisions — `packages/agent/src/context-recovery.ts` (new, React-free,
   table-tested; AGENTS §7 «logic in pure modules»).**
   - `pressureInstruction(budget, resetOffered): string | undefined` —
     `warn` → «[context: ~{room}k tokens of room left in a {window}k window.
     Update memory / the plan if needed, then call context_reset with a restart
     prompt that lets you carry on.]»; `ultimatum` → «[context: only ~{room}k
     tokens of room left. Call context_reset now, with your restart prompt —
     nothing else: no other tool call, no other text.]»; `ok`/`full`, or
     `resetOffered === false` → `undefined`.
   - `ladderStep(state): "prune" | "compact" | "fail"` over
     `{ pruneConfigured, pruned, autoCompact, compacted }` — prune first only
     when configured and not yet tried; compact when on and not yet done; else
     fail. Plus the failure outcome for the notice.
2. **Nudge (live only, Q5).** In the round, after `planRequest` (`agent.ts:1963`):
   when the level is `warn`/`ultimatum` and `context_reset` is in this round's
   `tools`, append the instruction as a request-only tail user message (after
   the status line, the `withStatusLine` shape). Never pushed to `messages`,
   never persisted; repeated every round while the zone lasts. Its ~60 tokens
   are not re-planned: the 2 % margin covers them.
3. **The ladder (`private async *recoverContext`, `agent.ts`).** Entered from
   the three exits instead of throwing, once per turn (`ladderRan`):
   - **prune** (only with `contextPrune` configured): one forced batch
     (`maybePrune(..., { force: true })` skips the `pruneAtPercent`/gain gates),
     re-plan; fits → retry.
   - **compact** (`autoCompact`): `prepareCompaction(sessionId, messages, signal)`,
     then the sizes (`fromTokens` = the plan's prompt or the measured usage;
     `toTokens` = `contextUsage(prepared.history)`), then the COMMIT in one
     synchronous stretch, mirroring `Session.compact` (`session.ts:466-475`)
     and `runContextReset` (`agent.ts:3328-3339`): stamp `compacted` on
     `history[summaryIndex]` only; `messages.length = 0; push(...)`;
     `anchors.delete`; `forgetPrune`; `hooks.forgetModelRequestBaseline`; yield
     `{ type: "context_reset", messages, cause: "auto_compact" }`.
   - **retry**: `budgetFrom++` (the retry does not spend a step), `unseen = 0`,
     recompute `turnFrom` onto the new history (see Failure modes), `continue`
     the loop — the round is planned again.
   - **fail**: still full on the retry (any of the three exits), compaction off,
     or compaction failed → `ContextFullError` with a `recovery` outcome; its
     message (`describeContextFull`, `core/src/truncation.ts:158-185`) gains one
     sentence: «automatic compaction is off (context.autoCompact)», «compacted
     {from} → {to} tokens, still does not fit», or «automatic compaction failed:
     {reason}». Same failed-turn path as today.
   - For a `length` stop the partial text is kept (today's rule); a tool call
     cut by it is still never run.
4. **Event, not a wire change.** The `context_reset` AgentEvent gains an
   optional internal `cause?: "auto_compact"` (`agent.ts:655`). The daemon maps
   it unchanged (`daemon/src/mapping.ts:450` → none; barrier as today); the
   wire stays `history_replaced{reason:"context_reset"}`. Clients append the
   new history; its first message is the compaction summary carrying
   `compacted`, which already renders the «Context compacted · from → to»
   separator — so no protocol bump, no `protocol.d/` note, no persisted-format
   change. The plain CLI (`cli/src/render.ts:58`) prints «context compacted»
   for that cause.
5. **Config `context.autoCompact`** (default `true`): schema, resolve (+source),
   defaults, key-docs, profile per-key merge, profile-session class, load;
   `wiring.ts` passes `autoCompact` to the MAIN agent only.

#### Orchestrator decisions

(owner-delegated, 08/12; none weakens an AGENTS §7 trust rule)

- **D1 — reuse the `context_reset` event/wire for the in-turn compaction.**
  Recommended: identical barrier semantics, zero protocol/persistence change.
  Rejected: `history_replaced{reason:"compact"}` mid-turn (clients do not append
  on it, `turn-feed.ts:94`) or a new reason (a `PROTOCOL_VERSION` bump + a
  persisted `LogBaseReason` value, `protocol/src/session-log.ts:129`, for a
  label).
- **D2 — instructions are request-only, at the tail, every round in the zone.**
  Recommended: Q5 (live only), keeps the cached prefix. Rejected: storing them
  like the fill line (persisted, Q5 forbids), or narrowing `tools` to
  `context_reset` at the ultimatum (breaks the prompt cache, not asked).
- **D3 — no instruction unless `context_reset` is offered** (disabled, or a
  sub-agent): telling a model to call a tool it lacks is noise. The ladder
  still runs where configured.
- **D4 — the ladder is the MAIN agent's only** (`autoCompact` not passed to the
  sub-agent runner). A child keeps today's `ContextFullError`, which reaches
  the parent as the tool's error. A child compaction is debt.
- **D5 — one ladder per turn** (the eval's «one compaction, one retry per
  turn»). A second fill in the same turn fails with the notice; the user's next
  message starts a turn with a fresh ladder. Alternative (re-arm after a
  successful round, capped) rejected for now: unbounded-looking, not asked.
- **D6 — the forced final report (`max_iterations`, `agent.ts:2378-2387`) gets
  no ladder**: its failure already falls through to `max_iterations`
  (`:2437-2444`). Debt.
- **D7 — key `context.autoCompact`** (the owner's literal key, a new top-level
  `context` object), not `contextCompaction.auto`.

### Files

Dependency order:
1. `packages/core/src/truncation.ts` — `ContextFullError` / `describeContextFull`
   take an optional `recovery` outcome; its tests (`packages/core/test/…truncation…`).
2. `packages/config/src/{schema,resolve,defaults,key-docs,profile,profile-session,load}.ts`
   — `context.autoCompact` (+ tests next to the `contextReset` ones).
3. `packages/agent/src/context-recovery.ts` (new) + `packages/agent/test/context-recovery.test.ts`.
4. `packages/agent/src/agent.ts` — `AgentConfig.autoCompact`, event `cause`,
   nudge, `recoverContext`, `maybePrune` `force`, `turnFrom` `let`; tests in
   `packages/agent/test/context-full.test.ts` (extend) and a new
   `packages/agent/test/context-ladder.test.ts`.
5. `packages/cli/src/wiring.ts` (main agent `autoCompact`), `packages/cli/src/render.ts` (cause).
6. Daemon / TUI / mobile: **tests only** (`hosted-session` barrier + persist on
   an auto-compaction; TUI frame and mobile transcript show the compaction
   separator). Code there only if those tests show the separator missing — then
   STOP and update this plan.
7. `changelog.d/context-recovery-ladder.added.md`.

### Failure modes

- **Model ignores both instructions** → room < floor → ladder (T1). Converges:
  compacted and retried, or a clear notice.
- **One round jumps `ok` → `full`** (a huge tool output): no instruction was
  possible; the ladder runs. Same convergence.
- **Compaction fails** (`CompactError`: window too small, a part that never
  fits, empty/cut summary; or a provider error): history untouched
  (`prepareCompaction` mutates nothing) → failure notice naming the reason.
- **Abort during compaction**: `throwIfAborted` in `prepareCompaction`; the loop
  ends `cancelled`, history untouched. An abort after the commit lands on the
  new history (the reset's rule).
- **Still full after compaction** (tail + skills too large on a small window):
  the retry hits an exit again with `ladderRan` → notice with from → to. Never a
  second compaction in the turn (bounded).
- **Steer / enqueue during a slow compaction**: no lock added (AGENTS §7 peer);
  the queue is drained at the loop's next drain point after the retry, never
  lost (test with `until`).
- **`/compact` or `/clear` from another client mid-ladder**: refused by the busy
  slot (`hosted-session.ts:5889`). A model `context_reset` cannot race: the
  ladder runs between rounds, before any tool call.
- **Stale `turnFrom`**: after the replacement, `turnFrom` becomes the new index
  of the turn's opener when the tail contains it
  (`newLen − (oldLen − turnFrom)`), else the first tail index — so the current
  turn's images are not projected out.
- **Persistence / version skew**: the daemon persists through the existing
  `context_reset` barrier; pod daemons persist nothing (laptop saves from
  `session/log`, unchanged); an older client sees a known wire update. No
  protocol bump.
- **Soft default window**: no plan → no nudge, no ladder (Q6).
- **`autoCompact: false`**: prune (if configured) → notice «automatic compaction
  is off».

### Tests

Red first on `main` (the property's assertion, not a missing import), then
green; non-vacuity by mutation (drop the nudge append; skip the commit).
Fakes: the scripted model and `contextBudget` of
`packages/agent/test/context-full.test.ts`, the summariser fakes of
`packages/agent/test/compact-bounded.test.ts`, `until` from
`packages/client/test/support/fakes.ts`.

- **T1 (the trigger, 262,144 window).** Anchored usage climbs 240k → 246k →
  252k → 255.2k across rounds; the model never calls `context_reset`. Assert:
  round requests at 246k carry the warn text, at 252k the ultimatum, none at
  240k; at 255.2k no round is sent, one `context_reset{cause:"auto_compact"}`
  event, `messages[summaryIndex].compacted` set, the retry round IS sent with
  a prompt < window − margin − floor, the turn ends `end_turn`. Red on `main`:
  no instruction, `ContextFullError("preflight")`.
- **T2 thresholds (pure, table)**: `pressureInstruction` at room = 12,288 /
  12,289 / 6,144 / 6,145 / 4,095 for windows 32,768, 262,144, 1,000,000;
  `undefined` when `resetOffered` is false.
- **T3 class × step × outcome** (table over the three exits: pre-flight,
  `length` at full window, server refusal 400): {autoCompact on, off} ×
  {contextPrune absent, configured} × {retry fits, retry still full,
  compaction throws `CompactError`, abort during compaction}. Assert the event
  sequence, the history (untouched on fail/abort), the error's recovery
  sentence, and that `prepareCompaction` is called at most once per turn.
- **T4** instructions never enter `messages` or the persisted log; absent with
  `contextReset` unset; absent on a soft default window.
- **T5** the retry does not spend a step (`maxIterations: 1` still completes).
- **T6** `turnFrom`: an image attached to the current turn survives the
  compaction in the retry request (with `image_view` on).
- **T7** sub-agent: same overflow → `ContextFullError` as today (no compaction).
- **T8** daemon: an auto-compaction mid-turn emits `history_replaced{context_reset}`
  naming the turn and persists the new segment; a steer enqueued during a slow
  compaction is delivered (`until`).
- **T9** TUI frame and mobile transcript after the event show the compaction
  separator with figures, not a context-reset restart row.
- **T10** config: `context.autoCompact` defaults `true`, `false` resolves and
  merges per profile; `ContextFullError` messages for the three outcomes.

## Execution

### As built (slices 1–3)

*— deepseek, 2026-12-08* (as recorded by the branch; the narrative below is
reconstructed from the diff, see Fix round 1 for the current state)

- `packages/core/src/truncation.ts`: `ContextRecovery` outcome, one sentence
  appended to `describeContextFull`.
- `context.autoCompact` in config: schema, resolve (+source), defaults,
  key-docs, profile per-key merge, profile-session class, load.
- `packages/agent/src/context-recovery.ts` (pure): `pressureInstruction`,
  `ladderStep`, `ladderRecovery`, `turnFromAfterReplacement`.
- `packages/agent/src/agent.ts`: `pressureInstruction` as a request-only tail
  message, `recoverContext` (prune → compact → one retry → fail), the
  `context_reset{cause:"auto_compact"}` event, `maybePrune(force)`, `turnFrom`
  as `let`.
- CLI wiring (`autoCompact` to the MAIN agent only), `render.ts` prints
  «context compacted» for the cause, `docs/guide/configuration.md`.
- Tests: `context-recovery.test.ts` (pure), `context-ladder.test.ts`
  (T1, T2, T4, T5, T7), `context-full.test.ts`, config and render tests.

Drift from the Implementation at this point: the daemon/TUI/mobile were left
"tests only" (step 6) and those tests were not written; step 7's changelog
fragment was missing. Both are closed in Fix round 1.

### Fix round 1

*— claude-opus-5-5, 2026-12-08* (executor, fresh context)

**1. HIGH — the compaction's verbatim tail shown twice: FIXED.** Root cause: the
barrier could not tell a model reset (its history is all new: append it) from an
in-turn auto-compaction (its history is `[summary, ...tail]`, the tail copied
from what the client already shows: appending repeats it). Fix, in dependency
order: `HistoryReplacedSchema.cause?: "auto_compact"` (optional field, strip
schema — forward-compatible, no `protocol.d/` note, no bump); the agent's event
cause reaches the daemon (`hosted-session.ts:4716,6022-6074`); the client
records it (`remote-session.ts:447-455,2822,2889-2925`) and forwards it on the
turn's `context_reset` (a tracked turn) or raises the untracked `history`
activity with reason `compact`; `tui/src/state.ts:875-882` and
`apps/mobile/src/transcript.ts:804-814` then draw ONE compaction separator
(reused `compactionItemOf` / `compactionRow`, figures from the summary) and
append nothing. Red before green (mutations, each reverted):

- daemon `historyReplaced("context_reset", event.cause)` → without cause:
  `✗ an in-turn AUTO-compaction's barrier … [1 expect]` (daemon test)
- client `onContextReset(…, replaced.autoCompaction === true)` → `false`:
  `✗ the turn's event carries the cause … [2 expect]`
- TUI `if (event.cause === "auto_compact")` → `if (false)`:
  `✗ keeps the transcript and appends ONE compaction separator … [4 expect]`
- mobile `if (event.cause === "auto_compact")` → `if (false)`:
  `✗ keeps the transcript and adds ONE compact step … [2 expect]`

**2. MEDIUM — the `length` retry ended on an assistant turn: FIXED.** The
`length` exit pushes the cut reply's partial text, so the compacted history can
end on an assistant message — a prefill to some providers. `recoverContext`
(`agent.ts:1690-1719`) now pushes `TRUNCATION_REASK_NOTE` (the loop's own re-ask
wording) inside the commit stretch and yields the matching `context_note`, so
the retry ends on a user turn. Mutation (`input.stage === "length"` → `false`):
`✗ a length stop at a full window … [3 expect]`.

**3. MEDIUM — missing planned tests: FIXED (T3-for-`length`/`refused`/still-full,
T6, T8, T9).** Added: `context-ladder.test.ts` length exit (user-turn assertion +
partial text kept), server refusal via the provider's 400 shape, still-full
(ONE compaction, «compacted … still does not fit»), T6 (a long history so the
compaction summarises a head and keeps a tail; the current turn's image is in
the retry request and no placeholder), and a steer queued during the compaction
arriving on the retry. `daemon/test/context-reset-barrier.test.ts` (cause + cut
names the turn + persisted segment), `tui/test/context-reset.test.ts` and
`apps/mobile/test/transcript.test.ts` (separator, not a restart row, no second
tail). T2/T4/T5/T7 already existed.

**4. MEDIUM — changelog fragment: FIXED.** `changelog.d/context-recovery-ladder.added.md`.

**Gate:** `packages/tui/test`, `packages/client/test` and `packages/daemon/test`
7171 pass / 1 skip (opt-in) / 0 fail; the protocol, agent and CLI files touched
by the feature 870 pass / 0 fail (87 files); `bunx biome check` on the twelve
changed sources clean; `bun run protocol:bump` refreshed `protocol.json` (no
`protocol.d/` notes). Full `bun run check` left to the gate script (this fix
round may not run the whole suite).

### Fix round 1

*— claude-opus-5-5, 2026-12-08* (executor, fresh context; the orchestrator's
script gate, red on this branch and green on `main`)

Reproduced both reds in one run of the two files: `✗ tentacle/SKILL.md is stale`
(T8) and `✗ T6 the registry's carried keys equal CARRIED's` (`extra:
["context.autoCompact"]`).

**1. HIGH — builtin skill stale: FIXED.** `bun run skills:gen` regenerated
`packages/config/builtin-skills/tentacle/SKILL.md` (the new `context` config
section's one line). That line took the file to 12 112 chars, over the skill's
pinned 12 000 (`builtin-skills.test.ts` ≤ 12 000), so five static (non-generated)
sentences were tightened to 11 998: the intro's first clause, the resume line,
the `--token-command` parenthetical, and two clauses in the pod/attach paragraph.
The generated blocks were never hand-edited.

**2. HIGH — `context.autoCompact` carried vs CARRIED: FIXED, carried as `W`
(workspace).** Decision from the design: the ladder lives in the agent loop,
which runs daemon-side for every runtime *including a pod* (`serve --stdio`), so
the setting must reach the pod; its siblings `contextAwareness`,
`contextReset` and `contextPrune` are all `W`. A laptop's `false` must keep a
pod round from being compacted, while the pod's own env/file still wins (W's
rule), so `W` — not `P`, and not `no` (default `true` would silently override a
laptop `false` in every pod). Changes: the optional wire field
`contextAutoCompact` (`protocol/src/session.ts`: additive, stripped by older
peers, no bump, no `protocol.d/` note); the `W` row in `CARRIED`
(`cli/src/carried-settings.ts`); the key's W-table row and the three count pins
in `carried-settings.test.ts` (10 P + 20 W, 29 keys, 28 sent when
`agentTaskDescription` is unset); the `CARRIED.length` pin in
`key-docs-carried.test.ts` (29 → 30); `protocol.json` refreshed with
`bun run schema:export` (no `protocol.d/` note, so no merge-time bump).

Mutations, each reverted and re-run green:

| Mutation | Result |
|---|---|
| `context.autoCompact` back to `carried: "no"` | caught — 2 fails (set + class) |
| `CARRIED.contextAutoCompact.class` `W` → `P` | caught — 3 fails (class + W overlay) |
| the generated `context` line deleted from SKILL.md | caught — stale block fails |

**Gate:** the four affected files (builtin-skills, key-docs-carried,
carried-settings, protocol json-schema) 147 pass / 0 fail; `bun run typecheck`
0 errors; `bunx biome check` on the four changed sources clean. Full gate left
to the script.

## Review

### Round 1 — REQUEST-CHANGES

*— claude-opus-5-5, 2026-12-08* (fresh context; a different model family from the executor, deepseek)

**Gate:** touched files 205 pass / 0 fail (7 files); `bun run typecheck` clean; `bun run lint` clean. Full `bun run test` not run.
**Mutation:** dropping the nudge append fails T1 (7 pass / 1 fail); reverted, and `git status` is clean afterwards.

**Findings**
1. **HIGH: clients show the compaction's verbatim tail twice.** D1 premise: "clients append the new history". That holds for a model reset, whose new history has no tail. It is false for a compaction, which keeps `[summary, ...tail]`, the tail copied from `recentTailStart` (`compact.ts:607`). The TUI (`tui/src/state.ts:870`, then `appendHistory` at `:953`) and mobile (`apps/mobile/src/transcript.ts:647`) append everything. Repro (`.tentacle/tmp/context-recovery-ladder/dup.ts`):
   `user:"CURRENT TURN PROMPT" / assistant:"recent work" / notice:"compacted · ctx 255k → ~9k" / user:"CURRENT TURN PROMPT" / assistant:"recent work"`. So D1 does not hold for this cause, and the plan's step-6 STOP condition applies: a wire or client change is needed. Ideas: append only the summary, or send a reason the clients handle.
2. **MEDIUM: planned tests T6, T8 and T9 are missing**, and so is T3 for the `length` and `refused` exits and for the "retry still full" case. T8 and T9 would have caught #1. The `length` retry is never run: its history ends with the partial assistant text (`agent.ts:2365-2366`), so the retry request ends on an assistant turn. Some providers treat that as a prefill, or reject it.
3. **MEDIUM: `changelog.d/context-recovery-ladder.added.md` is missing** (Files step 7), even though the feature is user-visible. The Execution section is also empty.

**Attacks tried**
- Sub-agent gets no ladder: holds (`subagent.ts:619` does not pass `autoCompact`).
- Commit is one synchronous stretch, and the daemon barrier and persist are unchanged: holds (`hosted-session.ts:4713`).
- No lock added to the peer: holds.
- Privacy scan of the diff: clean.

### Round 2 — APPROVE-WITH-NITS

*— claude-opus-5-5, 2026-12-08* (fresh context; a different model family from the executor, deepseek)

Reviewed `8b1108bf..HEAD`, i.e. the round-1 fix plus the gate-script commit.

**Gate:** touched tests 796 pass / 0 fail (ladder, client, daemon barrier, TUI, mobile transcript, protocol incl. json-schema drift); `bun run typecheck` and `bun run lint` clean. Full `bun run test` not run.

**Round-1 findings**
- **H1 fixed.** The daemon now forwards `cause` on `history_replaced`. That field is optional and stripped by older peers, so no protocol bump is needed (AGENTS §7: new fields are free). `RemoteSession` passes it on the turn's event and sends the frontend `history` as `compact`. The TUI and mobile add ONE compaction separator instead of appending the history.
- **M2 fixed.** Tests were added for the `length` and `refused` exits and for the daemon, client, TUI and mobile behaviour. A `length` retry now ends on a user turn: `TRUNCATION_REASK_NOTE` is pushed inside the commit.
- **M3 fixed.** The changelog fragment is present.

**Mutations (each reverted; `git status` clean afterwards):**

| Mutation | Result |
|---|---|
| TUI `auto_compact` branch removed | caught (1 fail) |
| mobile `auto_compact` branch removed | caught (1 fail) |
| client drops `cause` on the turn event | caught (1 fail) |
| daemon drops `cause` | caught (1 fail) |
| ladder re-ask push removed | caught (1 fail) |
| client `history` reason always `context_reset` | **survives** (5 pass) |

**Nits**
1. **No test for the `history` branch for a turn this client doesn't track** (`client/src/remote-session.ts:2921`). The code is correct, but if it regresses, a client that is not following that turn shows the tail twice again.
2. **The ladder emits the `context_note` before `context_reset`** (`agent.ts:1714`). The note therefore falls before the barrier, in the old epoch. The daemon handles it with no `await` (`hosted-session.ts:4690-4760`), so the commit-to-barrier stretch still has no gap, but a client that resyncs after the cut won't see the note. Cosmetic.

## Review

### Round 3 — REQUEST-CHANGES

*— claude-opus-5-5, 2026-12-08* (fresh context. Same model as the round-2 reviewer and the plan author; a different family from the executor, deepseek.)

Scope: `git diff main...HEAD`.

**Gate:** touched tests (agent ladder/recovery, client, daemon barrier, TUI, mobile transcript, cli render, config, core, protocol) 1613 pass / 0 fail. `bun run lint` is clean and `bun run typecheck` is clean. The full `bun run test` and the mobile e2e gate were not run: the mobile change is one reducer branch, already pinned by its unit test.

**Findings**
1. **MEDIUM — `turnFrom` is off by one after a `length` exit.** `packages/agent/src/agent.ts` (`recoverContext`) pushes `TRUNCATION_REASK_NOTE` onto `next` BEFORE it calls `turnFromAfterReplacement` with `newLength: next.length`. That end-aligned formula therefore counts the re-ask as part of the tail, and the result is one too high. Scratch check (old 10 messages, tail from 6, opener at 8, 2 messages of summary): the correct value is `4`, the computed value is `5`. Effect: in the retry, the current turn's opener falls inside `[0, turnFrom)`, so its images are projected out as "old". Fix: compute `nextTurnFrom` before the push, or pass `next.length` from before the push.
2. **MEDIUM — T6 is vacuous** (`packages/agent/test/context-ladder.test.ts:479-531`). Two mutations both leave all 13 tests passing: (a) dropping `turnFrom = outcome.turnFrom` at the pre-flight site; (b) making `turnFromAfterReplacement` return `newLength`, so every message counts as old. The picture is evidently never projected in this setup, whatever `turnFrom` is. It needs a setup where the projection actually fires, shown red under mutation (b). It should also cover the `length` path of finding 1.

**Mutations (each reverted; `git status` clean afterwards):** nudge append removed → caught (T1 fails). Both `turnFrom` mutations → survive (finding 2).

**Attacks tried**
- Commit → barrier: there is no `await` between `messages.length = 0` and the `context_reset` yield. Holds.
- Sub-agent: `autoCompact` is passed only to the MAIN agent (`cli/src/wiring.ts`, the `buildAgent` options). Holds.
- Protocol: `cause` is an optional strip field, so no bump is needed (§7 forward-compat). Holds.
- Privacy scan of the diff (IPs, home paths, names, key files): nothing found.
- Off-by-one with the re-ask: found (finding 1).

**Executor:** the plan was followed closely and the earlier findings were fixed with tests. The T6 test was written but never checked by mutation, which is the §9 gap behind both findings.

### Round 2

*— claude-opus-5-5, 2026-12-08*

**Verdict: APPROVE.**

Reviewed the fix commit `84590272` and the fixture commit `edae4e61`.

**Gate:** `packages/agent/test` plus the touched cli, client, daemon, TUI and mobile tests: 1584 pass / 0 fail. `bun run lint` is clean and `bun run typecheck` is clean.

**Mutations (each reverted; `git status` clean afterwards):**

| Mutation | Result |
|---|---|
| `turnFromAfterReplacement` returns `newLength` | caught — both T6 tests fail |
| pre-flight site drops `turnFrom = outcome.turnFrom` | caught — T6 pre-flight test fails |
| re-ask counted in `newLength` (the round-3 off-by-one) | survives — explained below |

**Round-3 findings**
- **Finding 2 (T6 vacuous): fixed.** The new opener carries two answers after it, so a stale `turnFrom` really does age the picture.
- **Finding 1 (off by one): fixed in code.** The computation now runs before the push (`agent.ts:1702-1710`). Correction to round 3: the off-by-one had **no observable effect**. `projectOldImages` (`old-images.ts:54-70`) ages an image only when at least `OLD_IMAGE_TURNS` answers follow it inside `[0, turnFrom)`, and a `turnFrom` one past the opener has none. So no behavioural test can pin it, and it is no longer a finding.

**No regressions:** the fixture line (`engine-runtime.test.ts`) only adds `context.autoCompact`.

Verdict: PASS

### Round 3 fixes — EXECUTED

*— deepseek-v4.1, 2026-12-08*

1. **`turnFrom` off-by-one (fixed).** `recoverContext` now computes
   `nextTurnFrom` BEFORE it appends `TRUNCATION_REASK_NOTE`
   (`packages/agent/src/agent.ts:1702-1712`), so the re-ask is no longer
   counted as part of the compacted tail.
2. **T6 vacuous (fixed).** `packages/agent/test/context-ladder.test.ts` was
   rewritten. The turn now BEGINS at the picture and already has two answers
   after it, so `projectOldImages` actually fires: a stale index ages the
   picture out. A second test covers the `length` exit (two cut answers, the
   re-ask, the retry) and asserts the retry ends on a user turn.
   `drive` takes an explicit `newFrom` so the turn can start at the picture.

| Mutation (reverted) | Result |
|---|---|
| `turnFromAfterReplacement` returns `newLength` | caught — both new T6 tests fail |
| all three `turnFrom = outcome.turnFrom` dropped | caught — both new T6 tests fail |

Honest limitation: the `+1` alone (computing with the post-push length) cannot
be observed through `projectOldImages` — with the end one past the opener there
is still no answer after it in `[0, end)`, so no aging flips. The two tests pin
the caller's moved index (mutations above); the one-index correction is proven
by construction, not by a red test.

**Gate:** `context-ladder.test.ts` 14 pass / 0 fail;
`context-recovery.test.ts` + `old-images.test.ts` 25 pass / 0 fail;
`bunx biome check` clean on both changed files. Full gate left to the script.
