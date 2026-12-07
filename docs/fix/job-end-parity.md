# fix/job-end-parity — Job and sub-agent ends: one line, everywhere, live and after a resume

> **Status:** implementation (APPROVED by the planner under the owner's delegation, 2026-12-03; no §7 trust rule is weakened)
> **Branch:** `fix/job-end-parity`
> **Size:** M · **Blast:** cross-module · **Suited:** strong model executes; Review in a fresh context (it adds fields to the wire and to a persisted message)
> **Changelog:** `changelog.d/job-end-parity.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-03*

Audit task 3 (`docs/eval/notices-audit.md` §2 and §8, defect 3; owner decision **D11**, with D5/D6 for the look). `fix/notice-typed` (merged) gave the ○ look, the `Notice` type (`packages/core/src/notice.ts`) and «Warning» for failures. One job end still tells three stories:

| Surface | Today | Where |
|---|---|---|
| Mac, live | `background job · job #3 · bun test · exited (code 1)`; sub-agent: `… · failed · 6 tool uses — the agent gets its error and partial output at its next step` | `packages/tui/src/state.ts:253-291` |
| Mac, after resume | the note written for the MODEL, with a `bg-3` id and a `shell_output(...)` instruction; info even on failure | `packages/tui/src/resume.ts:48-57` |
| Phone, live | nothing | `apps/mobile/src/transcript.ts:825-830` (`default:`); `packages/client/src/remote-session.ts:2915-2929` drops the frame |
| Phone, after reload | the same model note | `apps/mobile/src/transcript-history.ts:79-89` |

**Repro** (`.tentacle/tmp/job-end-parity/repro.ts` of the main checkout, run from the worktree root, 2026-12-03). The phone half is the audit's repro 9 (`phone live → rows: 0`); it was not re-run here, because `apps/mobile` did not resolve `@tentacle/core` from this worktree.

```ts
const W = process.cwd();
const S = await import(`${W}/packages/tui/src/state.ts`);
const { messagesToItems } = await import(`${W}/packages/tui/src/resume.ts`);
const note = {
  role: "user",
  content:
    '[background] job bg-3 (`bun test`) exited with exit code 1. Read its output with shell_output({ job_id: "bg-3" }) if relevant.',
  note: { kind: "background_exit", id: "bg-3" },
};
const live = S.backgroundExitNotice("bg-3", { label: "job #3", note: "bun test" }, "exited", 1);
console.log("TUI live   :", live.level, "|", live.text);
console.log("TUI resume :", JSON.stringify(messagesToItems([note] as never)[0]));
```

```
TUI live   : warn | background job · job #3 · bun test · exited (code 1)
TUI resume : {"kind":"notice","text":"[background] job bg-3 (`bun test`) exited with exit code 1. Read its output with shell_output({ job_id: \"bg-3\" }) if relevant.","noteKind":"background_exit"}
```

## Implementation

*— claude-sonnet-5-5, 2026-12-03 — APPROVED*

### Load-bearing assumption

**Every end can be reduced to one set of facts, available both on the live exit frame and on the stored note, so ONE pure function can write the line.** Today neither carrier is complete:

- The live frame has `jobId, command, status, exitCode, description?, callId?, name?, agent{stopReason, toolUses}` (`packages/protocol/src/updates.ts:110-132`). A sub-agent's frame sends no `name` and no error text (`packages/daemon/src/hosted-session.ts:1608-1620`), although the exit has both (`packages/core/src/agent-jobs.ts:910-922`).
- The stored note is `{kind, id}` plus model-facing prose (`packages/protocol/src/session.ts:51-59`; writers `packages/agent/src/agent.ts:3367-3370`, `:3441-3448`, `packages/core/src/agent-job-ledger.ts:397-427`). A shell note has no name and no description.

So both carriers get the missing facts as optional fields. This is additive: payloads are strip schemas (§7), and `note` is display-only, never hashed (`packages/protocol/src/session-log.ts:805`). First red test: the live line equals the line rebuilt from the note the same exit wrote.

### Preconditions

- All four note writers hold the facts: the shell flush has the `BackgroundJob` (`packages/core/src/jobs.ts:40-60`); both sub-agent paths go through `subagentReportNote` (`agent-job-ledger.ts:411-427`), the live one with an `AgentJobExit` (`agent.ts:3371`); `subagentLostNote` has the `AgentJob` (`agent-job-ledger.ts:34-50`).
- A thrown child's report starts `the sub-agent failed[ after N tool uses]: <msg>`, with partial output after a fixed separator (`agent-jobs.ts:88-103`). So the «why» is extractable by one function beside the renderer.
- Naming is already shared: `jobNaming` / `unnamedLabel` (`packages/core/src/job-reads.ts:273-288`); cleaning: `displayLine` (`packages/core/src/shell-intent.ts:45`, default cut 72, `:13`).
- Sessions already saved hold old notes with no new fields (audit §5): they are translated on display.
- Exit strings are pod-supplied and gated on the laptop (`packages/client/src/mapping.ts:134-181`). `agent` passes UNGATED today (`:350`, `remote-client.ts:5054`); it holds no free text we draw yet. The new `agent.error` must be gated.
- Job ids restart at `bg-1` in a resumed session (`job-reads.ts`, D12), and the TUI dedupes exits by `jobId` (`state.ts:437-446`). History rows must therefore carry NO `jobId`.
- Trust (§7): display only. No new request, effect or approval. Persistence: a typed fact on a `ChatMessage`; no writer rule changes. The model's `content` is byte-identical.

### Design

**1 · One pure module, `packages/core/src/job-end.ts`** (exported from `core/src/index.ts`):

- `jobEndNotice(end): Notice`: the only place the words live.
- `jobEndOfNote(message)`: returns `{ notice, body? } | null`. It acts only on `note.kind` `background_exit`, `subagent_report` and `subagent_lost`. It uses `note.end` when present, else parses the legacy `content`. `null` (unknown shape) means today's rendering (first line + body): never a dropped row.
- `failureWhy(report)`: the message without the `the sub-agent failed…:` head and without the partial output.

The line (`X` = name, else `job #N` / `agent #N`; `what` = description, else command):

| End | Level | Headline | `⎿` detail |
|---|---|---|---|
| job, exit code 0 or none | info | `X finished · what` | — |
| job, exit code ≠ 0 | warning | `X failed` | `exit code N · what` |
| job `killed` | info | `X stopped · what` | — |
| agent `end_turn` | info | `X finished · what` | — |
| agent `cancelled` | info | `X stopped · what` | — |
| agent `error` | warning | `X failed` | `<why> · what` (no why: `no error message · what`) |
| agent `max_iterations` / `max_token_budget` | warning | `X failed` | `reached its step limit · what` / `reached its token budget · what` |
| agent, any other reason | warning | `X failed` | `stopped early (<reason>) · what` |
| agent lost on restart | warning | `X failed` | `lost: the session restarted before it finished · what` |

An empty `what` drops its ` · ` part. All text is cleaned INSIDE this function, so both paths give the same bytes: `X` by `jobNaming`'s name grammar; `what` by `displayLine` over the whole string (not `commandLabel`'s first line: the live gate has already turned newlines into spaces); `why` by `displayLine(why, 2000)`; the reason word by `displayLine(reason, 32)`.

**2 · Facts on both carriers (additive; no `protocol.d/` note, no version bump).**

- `BackgroundExitSchema.agent` gains `error?: string`. The daemon sends it (`failureWhy(report)`, cut to 2000) only for `stopReason: "error"`, and now sends `name` for a sub-agent too. No schema `max` on the frame (a long value must not reject it). `BackgroundJob.agent`, the `AgentEvent` type (`agent.ts:574`) and `BackgroundExitNotice` follow. The client gates `error` (control and invisible characters, cap 2000) at BOTH doors through one helper next to `gateExitText`.
- `MessageNoteSchema` and core `MessageNote` gain `end?: { status?, exitCode?, stopReason?, name?, description?, command?, why?, lost? }`, bounded, itself `.optional().catch(undefined)`: a bad `end` must not drop `note.id`, which the sub-agent ledger needs (`agent-job-ledger.ts:286`). Writers cut each value to its bound. Regenerate `protocol.json` with `bun run schema:export`.

**3 · TUI.** `backgroundExitNotice` keeps its signature and delegates to `jobEndNotice` (`jobId` kept for the live dedupe). `noteItem` asks `jobEndOfNote` first: text, level and detail from the notice; `body` = a sub-agent's report (hidden until Ctrl+O, as today); a shell note gets no body. No `jobId` on a history item.

**4 · Phone, live.** The exit travels in the SAME ordered channel as history and turns, not in a side listener: `SessionActivity` gains `{ kind: "job_end"; exit: BackgroundExitNotice }`, raised by `RemoteSession.route` (`remote-session.ts:2915`, which ignores the frame today), gated by the same helpers. A side listener would fire synchronously, before a queued history, and the history would then wipe the line. `raise` keeps at most 64 unwatched `job_end`s (newest). The phone folds it (`session-feed.ts:611`, through the gate) into a notice row built by `jobEndNotice`, with a live-only `jobId` for dedupe. The TUI IGNORES this activity (`turn-feed.ts` `nextStep`; `useSessionLink`): it already gets exits from `jobs.onExit` (`App.tsx:871-897`).

**5 · Phone, history.** `noteRow` uses `jobEndOfNote`: `text`, `level`, `detail`, `body`, and keeps `note` (Activity joins on it). `reportsOf` (`activity-memory.ts:80-95`) builds its text from `text` + (`body`, else `detail`), so a lost child's reason is not lost. Long info lines clamp and warnings never do, already (`notice-group.ts:51`).

### Files (dependency order; three slices)

- **A · core, wire, daemon, client:** `core/src/job-end.ts` (new), `core/src/index.ts`, `core/src/model.ts`, `core/src/jobs.ts`, `core/src/agent-job-ledger.ts`; `protocol/src/session.ts`, `protocol/src/updates.ts`, `protocol/schema/protocol.json` (generated); `agent/src/agent.ts`; `daemon/src/hosted-session.ts`; `client/src/mapping.ts`, `client/src/remote-client.ts`, `client/src/remote-session.ts`.
- **B · TUI:** `tui/src/state.ts`, `tui/src/resume.ts`, `tui/src/turn-feed.ts`, `tui/src/useSessionLink.ts` (and `App.tsx` only if the type check asks).
- **C · phone and close:** `apps/mobile/src/transcript.ts`, `transcript-rows.ts`, `transcript-history.ts`, `session-feed.ts`, `activity-memory.ts`; the changelog fragment.

### Failure modes

- **Old saved note:** parsed from `content`. It has no shell name or description, so it reads `job #3 failed ⎿ exit code 1 · <command>`. Parsing covers: the shell note (command may hold newlines, backticks, parentheses: anchor on the fixed tail), the live and load sub-agent headlines, «ended … it left no report», «was lost», each with or without `(name: …)`.
- **Unparsable or newer note:** today's first line + body.
- **`end` out of bounds or from a newer build:** dropped alone; the legacy parse applies.
- **Older daemon or client:** unknown fields are stripped; a missing `error` reads `no error message`. An older daemon's agent frame has no `name`: `agent #N` live.
- **History replace after a live line:** the rows are replaced; a replayed frame past the cut re-adds the line in order, else the history holds the note. Never both: the note is flushed only after the exit frame.
- **Reused `bg-1` after a resume:** history rows have no `jobId`, so the new exit still shows.
- **Same frame twice (replay):** deduped by live `jobId` on both surfaces.
- **Nobody watching yet:** buffered in order, capped at 64.
- **Hostile pod strings:** cleaned and bounded at the client gate and again in `jobEndNotice` (the history path has no gate).
- **Long error:** wraps in full under `⎿`; only the 2000-character safety cap cuts, with `…`.
- **Known gap (not fixed, see Debt):** a shell exit whose frame falls behind a snapshot cut before its note is flushed shows on a fresh attach only at the next full history load.

### Tests (red before green; paste the red run in Execution)

1. `core/test/job-end.test.ts` (new): the table row by row; `failureWhy` on real `subagentFailureResult` output, with and without partial output; ANSI, bidi and newlines cleaned; empty `what`. Write it against a stub first, so red is on the assertion.
2. Same file, legacy parse: build notes with the REAL writers (`subagentReportNote`, `subagentLostNote`, the agent's shell flush text), strip `note.end`, and assert the same headline and level (for a shell job, with `what` = command). Include a multi-line command, a description with parentheses, and a non-matching content → `null`.
3. `agent/test/background.test.ts` / `subagent-background.test.ts`: the note carries `end`; `content` is unchanged; **parity**: `jobEndNotice(from the exit event)` equals `jobEndOfNote(from the note)` for shell ok/fail and agent ok/error.
4. Protocol: a bad `note.end` parses to a note that keeps `kind` and `id`; a frame with a long `agent.error` still parses.
5. Daemon: the agent exit frame carries `name` and, on error only, `agent.error`. Client: `error` is gated at both doors; `watch` receives `job_end` in order with a history, including one buffered before `watch`; the 64 cap.
6. TUI (`state.test.ts`, `resume.test.ts`, `notice-typed.test.ts`: update the old words): live and resumed items are equal in text/level/detail; no `bg-`, `sa-`, `shell_output` or `[background]` on screen for a parsed end; a resumed `bg-1` row does not suppress a live `bg-1` exit; `nextStep` ignores `job_end`. One `ink-testing-library` frame: `○ Warning · agent #1 failed` then `⎿ …`.
7. Phone: a `job_end` through the session feed adds one row (red today: 0), twice adds one; the history row equals the live row; `transcript-parity.test.ts` runs the same ends through both frontends; `activity-memory.test.ts` still finds the report, and a lost child's reason.

Mutations for Review: put `jobId` on history items → 6 fails; take `name` off the agent frame → 5 fails; make `noteRow` ignore `jobEndOfNote` → 7 fails.

**Gate:** narrow files per slice, then `bun run check`.

### Orchestrator decisions (delegated by the owner; recommended option taken)

1. **Words:** exactly D11. Success `X finished · what`; failure headline `X failed`, with the why first under `⎿`, then what ran. The audit's earlier «Background job done» wording is superseded.
2. **Dropped:** «N tool uses» and «the agent gets its report at its next step» (audit: plumbing). The tool uses stay in the Activity views.
3. **A stopped job or agent** is grey info (someone asked for it); a limit reached or a lost child is a warning (the work is incomplete).
4. **Structured facts on the note**, plus a legacy parser, rather than parsing prose for ever or rejoining the launch call (which compaction removes).
5. **The model's note text does not change.**

## Execution

*— claude-sonnet-5-5, 2026-12-03*

**Load-bearing check: holds.** The agent frame sent no `name` and no error, the note was `{kind, id}` only; the Context repro reproduced on the base commit:

```
TUI live   : warn | background job · job #3 · bun test · exited (code 1)
TUI resume : {"kind":"notice","text":"[background] job bg-3 (`bun test`) exited with exit code 1. Read its output with shell_output({ job_id: \"bg-3\" }) if relevant.","noteKind":"background_exit"}
```

**As built, slices A → B → C**, per the Design. New: `core/src/job-end.ts` (`jobEndNotice`, `jobEndOfNote`, `failureWhy`, `boundJobEnd`), `JobEndFacts` in `core/src/model.ts`. `protocol.json` regenerated; no `protocol.d/` note. Changelog `changelog.d/job-end-parity.fixed.md`.

**Red before green.** `core/test/job-end.test.ts` against a stub: 8 of 9 fail on the assertion (the ninth is the `null` case, which a stub satisfies). The other tests were written after their code; their non-vacuity is the mutations below.

**Mutations** (each applied, run, reverted):

| Mutation | Result |
|---|---|
| `jobId` on TUI history items | `job-end-parity.test.tsx` 2 fail |
| `name` off the daemon's agent frame | `daemon/subagent-background.test.ts` 1 fail |
| phone `noteRow` ignores `jobEndOfNote` | 3 fail (parity history, lost reason, history rebuild) |
| phone fold ignores `job_end` (the base behaviour: 0 rows) | 3 fail |
| `route` does not raise `job_end` | `exit-notice-gate.test.ts` 2 fail |
| client gate passes `error` raw | `exit-notice-gate.test.ts` 1 fail |
| `.catch(undefined)` off `note.end` | `protocol/job-end.test.ts` 1 fail |

**Drift and additions.**

- `FeedStep` gained `"ignore"` for `job_end`; `useSessionLink` returns on it.
- The two client doors share new helpers in `client/src/mapping.ts`: `exitNoticeOf` (whole frame) and `gateExitAgent`.
- The phone's row builder is `jobEndRow` in `transcript-history.ts`, used live and from history.
- Existing tests updated for the new words and for `note.end` in note-shape assertions (core, agent, daemon, TUI). New files: `core/test/job-end.test.ts`, `protocol/test/job-end.test.ts`, `tui/test/job-end-parity.test.tsx`.
- `bun install --frozen-lockfile` in the worktree (it had no `apps/mobile/node_modules`); `bun.lock` unchanged.

**Left open (not changed: outside the file list).** On the phone, `NoticeRowView` (`apps/mobile/src/screens/transcript/TranscriptRow.tsx:1247`) draws `body` above `detail`, and always: a resumed sub-agent end reads headline, whole report, then `⎿ why · what`. The report was always shown there before; the order is for Review to decide.

**Gate.** 19 directly covering files: 355 pass, 0 fail. A wider run of other tool, daemon, CLI, client and phone files that mention these notes: 454 pass, 0 fail (before the last lint and type touch-ups). `biome check apps/mobile packages` clean; `tsc -p apps/mobile` clean. Not run: the full suite, the root and relay/apps-host typechecks, the simulator e2e gate (the phone is verified on its pure modules only).

### Fix round 1

*— claude-sonnet-5-5, 2026-12-03*

**Finding 1 (MEDIUM): FIXED.** `NoticeRowView` (`apps/mobile/src/screens/transcript/TranscriptRow.tsx`) draws `detail` directly under the headline, then `body`. This closes «Left open» above. New test in `apps/mobile/test/notice-row.test.ts`: a failed child with partial output, rebuilt with `historyRows` and drawn.

Red on the base code (which is also the mutation `body` before `detail`):

```
error: expect(received).toEqual(expected)
    "Warning · agent #1 failed",
-   "⎿ HTTP 500 · review the diff",
  (the report)
+   "⎿ HTTP 500 · review the diff",
 12 pass
 1 fail
```

Green after the fix: `notice-row`, `context-row-render`, `row-a11y`, `transcript-parity`: 43 pass, 0 fail. `bunx biome check` on the two files: clean.

**Simulator gate: not green.** `--only 27-activity`, run once: the app built, then the flow died at the first tap on the pairing screen (`maestro.DeviceUnreachableException: Device became unreachable during touch`):

```
27-activity  FAIL    35       1
GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0 quarantined (of 1; 35 s)
```

Right after, a gate from another worktree was found running on the same simulator. That collision is the likely cause (not proven), and my run may have disturbed theirs. Not retried while it ran. To verify: run the same command with the simulator free. No e2e flow asserts the new order; the render test is its only pin.

## Review

*— claude-opus-5-5, 2026-12-03* (executor signed claude-sonnet-5-5; fresh context)

**Verdict: REQUEST-CHANGES** (one MEDIUM).

1. **MEDIUM — a resumed sub-agent end on the phone puts the «why» after the whole report.** `apps/mobile/src/screens/transcript/TranscriptRow.tsx:1247-1263` draws `body` before `detail`, always. This diff is the first to set both on one notice (`apps/mobile/src/transcript-history.ts`, `noteRow`). A child that failed after much partial output reloads as `○ Warning · agent #1 failed`, then the full report, then `⎿ why · what` at the bottom. Live it is two lines. D5 and D11 want the reason under the headline, the same live and after a resume. `transcript-parity` compares row data, so it cannot see this. Fix: draw `detail` directly under the headline, then `body`.

**Gate.** `bun run test`: 24387 pass, 16 skip (skips not itemised), 0 fail. 21 touched test files: 335 pass, 0 fail. `bun run lint` and `bun run typecheck`: clean.

**Simulator gate: not obtained (infrastructure, not attributed to the diff).**
- Full gate: PushCore 19 tests passed, app «Build Succeeded», then `build/install failed for iOS 26 (exit 1)` (`No development build (so.tentacle.app) … is installed`). No flow ran.
- `--only 27-activity`: `GATE FAIL — 0 passed, 1 failed (of 1; 153 s)`, `maestro.DeviceUnreachableException` (XCTest driver port refused). Steps through the sub-agent report and `activity-finished` completed; it died after `composer-send` of `SHELLJOB27`, before the shell job ended.
- Not retried a third time. No base-commit run: the diff adds no flow. The next round needs a green run.

**Mutations (mine; all caught, reverted, tree clean before this section):** phone dedupe off; unwatched cap off; `updateToEvent` door passes `agent` raw; shell note drops `name` (5 failures across the four).

**Premises** (against the diff's base lines): frame lacked sub-agent `name`/error TRUE; `agent` ungated at both doors TRUE; `route` dropped the frame TRUE; phone fold dropped it TRUE; note was `{kind, id}` TRUE. Context repro on `main`: not re-run.

**Attacks, nothing at HIGH/MEDIUM:** TUI live vs resume `what` on multi-line commands (live strings are gated to one line; the double cut is stable); bad `note.end` (dropped alone, `id` kept); pod strings (cleaned at both doors and in `jobEndNotice`; the model's `content` unchanged; no new effect or approval); history after a live line, buffered order, cap; reused `bg-1` (history rows carry no `jobId`); privacy scan of the diff (clean).

**Below the bar:** the turn-start flush frame of a shell job carries no `name`/`description`, so a client that attaches between exit and flush reads the plainer line until the next history load.

**Executor:** honest about what it did not run and flagged finding 1 itself. Most tests were written after the code; the mutations cover that.

### Round 2

*— claude-opus-5-5, 2026-12-03*

**Verdict: PASS.** Finding 1 is fixed: `NoticeRowView` draws `detail` under the headline, then `body`.

- **Mutation** (`body` back above `detail`): the new test in `notice-row.test.ts` fails (12 pass, 1 fail). Reverted; the tree was clean before this section.
- **Regressions on the round's diff** (`9cabaf8d..HEAD`): rows with only a detail or only a body draw as before; the `kit-data.json` change is the hash of the edited file. `notice-row`, `context-row-render`, `row-a11y`, `transcript-parity`: 43 pass, 0 fail.
- **Gate:** `bun run test` 24388 pass, 16 skip, 0 fail. `bun run typecheck` and `bun run lint`: clean.
- **Simulator gate: still not green.** `--only 27-activity`: `GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0 quarantined (of 1; 35 s)`, `maestro.DeviceUnreachableException: Device became unreachable during inputText`. It died early, as in the executor's run; a shared simulator is the likely cause, not proven. I pass without it because no flow asserts the new order and the render test pins it. This replaces round 1's «the next round needs a green run»: the phone change is unverified on a device until `27-activity` passes with the simulator free.

## Appendix — history

**Debt, left on purpose:** `tentacle -p` still prints `[background] job …` on stdout (`packages/cli/src/render.ts:49-52`: headless output, not a TUI or phone line). Workflow end notes and sub-agent messages keep today's rendering (not job ends). The attach count «N background jobs ended while you were away» belongs to `feat/notices-wording`. The snapshot-cut gap above needs a daemon change of its own.

**Not verified:** the mockups under `.tentacle/mockups/` (outside this worktree) were not opened; the words come from D5, D6 and D11. Phone behaviour is read from its pure modules, not from a device.
