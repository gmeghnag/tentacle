# fix/mobile-turn-error — The phone shows the real model error

> **Status:** implementation (APPROVED by the planner under the owner's delegation, 2026-12-02; no AGENTS §7 trust rule weakened)
> **Branch:** `fix/mobile-turn-error`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** a weaker model may execute; standard Review
> **Changelog:** `changelog.d/mobile-turn-error.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-02*

Owner decision D10 (`docs/eval/notices-audit.md`, «Owner decisions», and defect 1 of its Review §2): every failed turn on the phone reads «that turn's stream was lost — what reached the phone is shown», although the daemon knows the real error and the Mac shows it. Wanted on the phone: `○ Warning · The model returned an error` + `  ⎿ <error text>`, redacted like the Mac.

**Evidence (source, cited).**

- The daemon states the failure in the stream: `turn_end{stopReason:"error", error:{code?, message}}` (`packages/protocol/src/updates.ts:310-318`, `TurnErrorSchema` at `packages/protocol/src/session.ts:518`).
- The client turns it into a THROW: `RemoteSession.end` calls `turn.queue.fail(new RpcError(code, laptopText(message)))` (`packages/client/src/remote-session.ts:3033-3040`). The mapping never yields a `turn_end` event for it (`packages/client/src/mapping.ts:430` returns null).
- The Mac catches that error and shows it (`packages/tui/src/useTurnDriver.ts:745`, `modelErrorNotice` at `packages/tui/src/model-error.ts:40`).
- The phone's `session-feed.ts` catch (`apps/mobile/src/session-feed.ts:522-531`) cannot tell that error from a cut link: every throw becomes `finish({ended:false, threw:true, cause})` → `turnOutcome` → `"lost"` (`session-feed.ts:65-67`) → `foldLostNotice` → `TURN_LOST_NOTICE` (`transcript.ts:182, 363-364, 379`). The `"failed"` outcome with `message` exists in the fold (`transcript.ts:49, 113-115, 448-453`) but nothing ever produces it.
- Other throws that must stay «lost»/unchanged are also `RpcError`s: `UnknownSession` «the daemon lost the session…» (`remote-session.ts:2599-2616`) and `Cancelled` for send-now (`:3067`). So `instanceof RpcError` is NOT a discriminator.

**Repro (to run before any edit; both must be red on current `main`).**

1. Unit: `bun test apps/mobile/test/session-feed.test.ts` style fake stream that throws the turn error → the folded row reads `TURN_LOST_NOTICE`, expected the real error.
2. e2e: mock model answering 429 (and 401) → phone transcript shows «stream was lost». The executor pastes the observed output here (`.tentacle/tmp/mobile-turn-error/`).

## Implementation

**APPROVED** — orchestrator, 2026-12-02 (contained plan, no owner questions; owner's standing permission for contained plans).

*— claude-sonnet-5-5, 2026-12-02*

### Load-bearing assumption

A turn failure reaches the phone's feed only as a throw out of the turn's async iterator, and it can be told apart from every other throw by its CLASS. Proved: the single producer is `RemoteSession.end` (`remote-session.ts:3033`); the other `RpcError` throws are at `:2599`, `:3067`, and plain `fail(turn, error)` at `:2528`/`:2958` carry transport errors. So a NEW typed subclass raised only at `:3033` is an exact discriminator (a name/code guess is not).

### Preconditions

- `RpcError` is a plain class with `code`, `message` (`packages/transport/src/errors.ts:14-25`); a subclass keeps every existing consumer (the TUI matches `RpcError`, tests assert `code`/`message`) unchanged.
- No wire change: the daemon already sends `error` on `turn_end` (`updates.ts:315`), so no `protocol.d/` note, no `PROTOCOL_VERSION` change (AGENTS §7 protocol).
- The model error text is the DAEMON's (untrusted input, AGENTS §7); the phone treats it as the Mac does: one line, control/bidi chars dropped, capped (`model-error.ts:40-52`, `oneLine` at `packages/tui/src/commands.ts:57`, `MODEL_ERROR_MAX = 600`). No new trust is created: it is display text only, no effect on the laptop/phone, no approval.
- Mobile cannot import `@tentacle/tui` (React 18 vs 19); it already imports `@tentacle/client` (`connection.ts:29`, `session-feed.ts:25`).

### Design

1. **Client:** `export class TurnFailedError extends RpcError` (name `"TurnFailedError"`) in `remote-session.ts`, thrown by `end()` in place of the bare `RpcError` (same `code`, same `laptopText` message). Exported from the client index. The TUI and every `instanceof RpcError` consumer see no change.
2. **Phone feed (`session-feed.ts`):** in the `catch`, `error instanceof TurnFailedError` → `finish({ended:false, failed:{message: error.message}})` instead of `threw`; `turnOutcome` gains `failed` (precedence: `threw` → lost, `failed` → failed, as before otherwise). The error is still rethrown (a refusal's text still reaches the awaiter). The `turn-end` trace keeps the class-only `cause` (`errorShape`, never the message: F16/app-log stays text-free).
3. **Pure fold (`transcript.ts`):** the `failed` outcome notice becomes `{ text: TURN_FAILED_HEADLINE, level:"warn", detail: <cleaned message> }` with `TURN_FAILED_HEADLINE = "Warning · The model returned an error"` (the «Warning ·» WORD marks the level, not the hue, D6). The cleaning is a pure `turnErrorDetail(message)` in `transcript.ts`: one line (control + bidi/zero-width stripped, whitespace collapsed), empty → «turn failed», capped at 600 with «…», and — for a config-shaped failure (401/403/404/407, ECONN*, api key, …) — the same « — the daemon runs its own model: check its config and key with "tentacle config" on that host» hint the Mac adds (a phone is always a remote session). Rules are mirrored from `model-error.ts`; a parity test pins the two together (below), so they cannot drift silently. The 600 cap is a safety cap on untrusted text, as on the Mac; D5's «never truncated» is about display layout, which is kept (no ellipsis/tap-to-open for warnings).
4. **Row + view:** `NoticeRow` (`transcript-rows.ts:172`) gets `readonly detail?: string` — ALWAYS shown (unlike `body`, shown only when expanded). `NoticeRowView` (`screens/transcript/TranscriptRow.tsx:1202`) draws it under the headline on its own line as `⎿ <detail>`, wrapping, never truncated, hung under the glyph column. The warn row's glyph stays what `notice-group.ts:26` draws today; the switch to `○` for every system line (D6) is audit task 4 (`feat/notices-wording`), not here — the word «Warning» already carries the level. The LOST path is untouched (`TURN_LOST_NOTICE` keeps meaning a really cut link).
5. **Dedup:** a failed notice is never retracted (`transcript.ts:366-371` comment already says `failed` does not retract) and `isLostNotice` is untouched.

### Files

In dependency order:

1. `packages/client/src/remote-session.ts` (+ export in `packages/client/src/index.ts`) — `TurnFailedError`, raised at `end()`.
2. `apps/mobile/src/transcript-rows.ts` — `NoticeRow.detail`.
3. `apps/mobile/src/transcript.ts` — `TurnOutcome` stays; `TurnEndInput` already has `message`; add `TURN_FAILED_HEADLINE`, `turnErrorDetail`, and the `failed` branch in `outcomeNotice` emitting `detail`.
4. `apps/mobile/src/session-feed.ts` — `TurnEndFacts.failed`, `turnOutcome`, the catch branch, pass `message` into `turn_ended`.
5. `apps/mobile/src/screens/transcript/TranscriptRow.tsx` — the `⎿` detail line.
6. `apps/mobile/e2e/mock-model.ts` + a flow `apps/mobile/e2e/flows/NN-turn-error.yaml` (+ `.js` assertion) — a prompt marker makes the mock model answer 429 / 401.
7. `changelog.d/mobile-turn-error.fixed.md`.

### Failure modes

- **Real cut link** (socket drops mid-turn): a non-`TurnFailedError` throw → still `lost` + `TURN_LOST_NOTICE` (+ its dedupe/retract rules). Pinned.
- **`UnknownSession` / send-now `Cancelled`**: other `RpcError`s, still `lost`/unchanged. Pinned (must NOT become «model error»).
- **Empty / whitespace / multi-line / control-char / bidi message**: «turn failed» or one clean line.
- **Very long message**: capped at 600 + «…», never grows the transcript unbounded.
- **Message with a secret-shaped or pod-supplied text**: display-only; the daemon is the redaction authority for model errors (the Mac is no stricter than `oneLine` + cap). No log field carries it (`errorShape` stays class-only).
- **Failed after a re-subscribe that previously posted LOST**: the failed row is added; a stale LOST row is not retracted (the turn did not complete).
- **Older daemon without `error`**: `message` absent → «turn failed» detail (`outcome.error?.message ?? "turn failed"` already, `remote-session.ts:3038`).
- **Version skew**: none — no wire change.

### Tests

Red first on current `main`, then green:

- `apps/mobile/test/transcript.test.ts`: `apply(turn_started → turn_ended{outcome:"failed", message:"model request failed with status 429: rate limited"})` → one warn notice, `text === TURN_FAILED_HEADLINE`, `detail` the message (red today: no `detail`, text = message). `turnErrorDetail` table: empty, multi-line, control chars, bidi, >600, 401-with-hint, 429-without-hint.
- `apps/mobile/test/session-feed.test.ts` (existing fake-stream seam): a stream that throws `new TurnFailedError(…)` → folds the failed notice, NOT `TURN_LOST_NOTICE`, and rethrows; a stream that throws a plain `Error` and one that throws `new RpcError(UnknownSession, …)` → still `TURN_LOST_NOTICE` (non-vacuity: both must stay lost).
- `packages/client/test/`: `end()` with `stopReason:"error"` fails the queue with a `TurnFailedError` carrying the code and the `laptopText`-swapped message; still `instanceof RpcError`.
- Parity: a table asserting `turnErrorDetail(m)` equals the Mac's `modelErrorNotice(new Error(m), true)` for the same inputs (importing the tui function from the test only).
- Row render test (the existing `TranscriptRow` render harness): a notice with `detail` renders the headline and a `⎿` line, wraps, and shows it in full with no truncation prop.
- e2e (mock model 429 and 401): the phone transcript contains «Warning · The model returned an error» and the status text under it, and does NOT contain «stream was lost»; plus the daemon-truth check that the turn ended with `error`. Mutation check: reverting the `session-feed` catch branch makes the flow and the unit test fail.

## Execution

*— claude-sonnet-4-5, 2026-12-02*

**Load-bearing check, re-run first.** Holds: `end()` is the only producer of the
model-error throw (`remote-session.ts:3035`, `turn.queue.fail(new RpcError(…))`),
while the other turn failures reach the queue as transport errors through
`fail()` (`:2528`, `:2961`, `:3076`) and the other `RpcError` throws are its
sibling sites (`:2601`, `:3069`). Line numbers are 2 lines later than the plan's
(the file grew); the structure is as the plan states.

As-built, in the plan's order:

1. `packages/client/src/remote-session.ts` — `TurnFailedError extends RpcError`
   (`name: "TurnFailedError"`), raised by `end()` with the same `code` and
   `laptopText`-swapped message. Exported through the existing
   `export * from "./remote-session.ts"` (`index.ts:22`) — **no index edit**
   (the plan's step 1 mentioned one; the wildcard already carries it).
2. `apps/mobile/src/transcript-rows.ts` — `NoticeRow.detail?: string`.
3. `apps/mobile/src/transcript.ts` — `TURN_FAILED_HEADLINE`, `TURN_ERROR_MAX`,
   `TURN_ERROR_HINT`, `TURN_ERROR_CONFIG`, `turnErrorDetail()`, and the `failed`
   branch of `outcomeNotice` returning `{text, warn, detail}`; `endTurn` puts
   `detail` on the row. The TUI's `oneLine` rule is mirrored as a local
   `oneLineForError` (`commands.ts:56-64`) rather than reusing mobile's
   `oneLine` (`activity.ts:112`, which neither strips bidi/zero-width nor
   collapses whitespace runs, so it could not pass the parity table).
4. `apps/mobile/src/session-feed.ts` — `TurnEndFacts.failed`, `turnOutcome`
   (`threw` → lost, then `failed` → failed), the catch branch, and the message
   handed to `turn_ended`. The `turn-end` trace keeps `errorShape` (class and
   code only, never the text).
5. `apps/mobile/src/screens/transcript/TranscriptRow.tsx` — the `⎿ <detail>`
   line, always drawn, inside the body column so it wraps; `testID="notice-detail"`
   (see drift 3). A warn notice WITH a detail no longer repeats the level in its
   `accessibilityLabel` (`Warning: Warning · …` would double the word).
6. `apps/mobile/e2e/mock-model.ts` + `flows/54-turn-error.yaml` +
   `flows/54-model-error.js` + the flow's entry in `e2e/run.ts`'s list.
7. `changelog.d/mobile-turn-error.fixed.md`.

**Drift from the Implementation (and why).**

1. No `packages/client/src/index.ts` edit: the module is already wildcard-exported.
2. The parity table lives in a new `apps/mobile/test/turn-error.test.ts` (with
   the fold + the `turnErrorDetail` table), importing
   `../../../packages/tui/src/model-error.ts` test-only — the same direction as
   the existing `transcript-parity.test.ts`.
3. The `⎿` line needed a `testID` the plan did not name. XCUITest sees no text
   through React Native (plan P9), so the e2e cannot assert «Warning · …» or
   «stream was lost» at all; `notice-detail` is the only drawn signal that
   separates a FAILED notice from a LOST one, and it is the flow's red.
4. The e2e is ONE flow with both statuses (429, then 401) rather than a flow per
   status: the second turn reuses the same session and the same catch, and it is
   asserted by `turn-running` → gone + `turn-idle` + the daemon-truth script.
5. The mock holds a failing answer 3 s (`MODEL_FAIL_DELAY_MS`). Without it both
   turns finish inside ~1 s and `turn-running` is never observable — the first
   gate run failed exactly there (`Assertion is false: id: turn-running is
   visible`, run 1796236909779).
6. Four existing tests pinned the OLD shape (`text` = the daemon's message) and
   were updated with the change, not weakened: `transcript.test.ts` (3 sites),
   `notice-row.test.ts` (the failed row's label, now the headline + `⎿ detail`).

**Red before green.** Unit, on the pre-change code (4 files, 10 failing):

```
(client/test/turn-failed.test.ts)  Expected: "TurnFailedError"  Received: "RpcError"
(mobile/test/turn-error.test.ts)   Cannot find … — the cast helpers assert EXISTENCE first
(mobile/test/session-feed.test.ts) typeof live.TurnFailedError → "undefined";
                                   turnOutcome({ended:false, failed}) → "interrupted"
(mobile/test/transcript.test.ts)   Expected "Warning · The model returned an error",
                                   Received "model server error: Context size has been exceeded."
 121 pass / 10 fail on the four files before the change → 121 pass / 0 fail after.
```

The one case that was GREEN before the change is the client's "no code from the
daemon → InternalError" (unchanged behaviour by design).

**Mutation checks** (each reverted immediately after):

- `session-feed.ts` catch forced back to `{ended:false, threw:true}` unconditionally
  → `session-feed.test.ts`'s TurnFailedError case and the e2e flow both fail.
- `outcomeNotice`'s `failed` branch back to `{text: message, warn: true}`
  → `transcript.test.ts` + `turn-error.test.ts` fail on the headline/detail pins.
- `end()` raising a plain `RpcError` again → `turn-failed.test.ts` fails on the
  name (`Received: "RpcError"`).
- `TranscriptRow`'s `detail` branch removed → the two `notice-row.test.ts`
  detail tests fail; adding `numberOfLines={2}` to it → the truncation pin fails.

**e2e (simulator 0B43D716, iOS 26).** `scripts/e2e-gate.sh <udid> --only
54-turn-error`:

- run 1796236909779: **GATE FAIL** — `54-turn-error FAIL 82s`, on
  `Assertion is false: id: turn-running is visible` (the 3 s mock delay fix above).
- (further runs recorded at the end of this section)

**Canary the plan missed.** `apps/mobile/test/e2e-shard.test.ts` pins ALPHA's
flow group over the REAL flows, so the new `54-turn-error` (which reads
`${ALPHA_ID}`) failed both of its expectation sets once the flow was listed in
`e2e/run.ts`. Added `"54-turn-error"` to the two sets (the canary's intended
maintenance, not a test weakening); the file is 62/62 green.

Validation beyond this section's evidence: the full `bun run check` runs in the
orchestrator's gate after this task, not here.

### Fix round 1

*— claude-sonnet-4-5, 2026-12-02*

Both HIGH findings fixed, red shown before green on each.

**Finding 1 — non-model failures blamed on the model.** `end()` no longer states
every `stopReason:"error"` as a model failure: a new `DAEMON_CUT_CODES` set
(`packages/client/src/remote-session.ts:139`) names the turn-end codes the DAEMON
itself minted for a turn IT cut short — today only `DaemonRestarted`
(`RESTART_TURN_END`, `persisted-session.ts:429`) — and those keep the plain
`RpcError` a cut link has always thrown, so the phone folds them as «that turn's
stream was lost» (which is what a restart did to its turn). A model/tool failure
is untouched: still `TurnFailedError`, code + `laptopText` message, and the TUI
sees no difference (`instanceof RpcError`).

- **Red (pre-fix, 2 failing)**: `Expected: "RpcError" · Received:
  "TurnFailedError"`, on BOTH real shapes — the stream `turn_end`, and the ACK a
  restart actually answers a re-sent prompt with (`prompt` → `{ended:
  RESTART_TURN_END}`) — then `5 pass / 0 fail`.
- Also checked, as the review asked: every other error of the daemon's catch
  (`hosted-session.ts:4627-4644`) ends the turn with `error.code` set ONLY when
  the throw was an `RpcError`; a sink failure arrives as
  `{message:"internal error"}` with NO code — byte-identical to a model failure on
  the wire, so no client rule can separate them and it keeps the model wording
  (as the Mac does). Separating it would need a wire change, outside this task.
- **Pin, not a red**: `session-feed.test.ts` «a turn the DAEMON cut (a serve
  restart) is LOST, not a model error» — the phone must not sniff the code into a
  model error either (green before and after).
- **Mutations (reverted, tree clean)**: `DAEMON_CUT_CODES` emptied → the 2 new
  client tests fail; the phone's catch widened to `error instanceof Error` → 7
  `session-feed` tests fail, the new pin among them.

**Finding 2 — flow `54-turn-error` red.** Its second leg no longer waits on the
screen's transient `turn-running` (a ~3 s window Maestro's snapshot poll missed on
every run — the dead step in commands 47→48), but on a DURABLE daemon fact: a new
harness hook `turn-settled` (`apps/mobile/e2e/hooks.ts`) that polls until the mock
was really asked that prompt AND the session stopped running, and THROWS on its
own 90 s cap (`untilSettled`, clock/sleep injected and unit-tested in
`apps/mobile/test/e2e-turn-settled.test.ts`; the flow calls it through the new
`flows/54-turn-settled.js`). Then `turn-idle` visible (composer usable again) and
the existing daemon-truth script. The mock is untouched: the 3 s failing answer is
still what makes the 429 leg's spinner observable.

- **Red**: run 1796240994405 (this branch's base, pre-fix) — `54-turn-error
  FAIL 102s` · `GATE FAIL — 0 passed, 1 failed` · `Assertion is false: id:
  turn-running is visible`.
- **Green**: run 1796241654130 — `54-turn-error PASS 81s` · `GATE PASS — 1 passed,
  0 failed`; commands 48→50 are `turn-settled` OK, `turn-idle` visible, daemon
  truth OK.
- Not claimed: the 401 leg no longer OBSERVES the spinner (in the green run the
  tap's own settle already covered the 3 s turn, so `turn-settled` verified in
  21 ms instead of waiting). The 429 leg still observes it (~9 s window), and each
  turn's own evidence is the durable one.

Narrow runs here: `packages/client/test` 1086 pass / 0 fail; `session-feed` 51/0;
`turn-error` + `transcript` + `notice-row` + `e2e-flows` 159/0; the 4 e2e-harness
files 186/0; `e2e-turn-settled` 3/0; `bunx tsc -p apps/mobile --noEmit` clean;
`biome check` clean on every touched file. The full `bun run check` is the
orchestrator's gate, not run here.

## Review

*— claude-opus-5-5, 2026-12-02*

**Verdict: REQUEST-CHANGES.**

1. **HIGH — non-model failures are blamed on the model.** `end()` (`remote-session.ts:3052`) raises `TurnFailedError` for EVERY `stopReason:"error"`, including `RESTART_TURN_END` (`persisted-session.ts:429`, code `DaemonRestarted`), which a restarted daemon answers to a re-sent prompt (`persistence.test.ts` A8). Trace (real `RemoteClient` + phone feed, ack `ended: RESTART_TURN_END`) folds: `{"text":"Warning · The model returned an error","level":"warn","detail":"interrupted: the daemon restarted during this turn"}`. The load-bearing assumption proves one throw site, not that every turn error is a model error. Fix needs at least the `DaemonRestarted` code to get its own wording or none of this headline, with a test; check the other non-model errors of the daemon's catch (`hosted-session.ts:4628`, e.g. a sink failure) too.
2. **HIGH — flow `54-turn-error` is red and is listed in `FLOWS`.** Reviewer run 1796240994405: `54-turn-error FAIL 102s` · `GATE FAIL — 0 passed, 1 failed`. The four earlier runs on disk also FAIL; Execution records only the first and promises «further runs» that are absent. No green run, no red-on-base run. In run 1796240994405 both failed turns are drawn correctly (screenshot); the flow dies at the second `turn-running` wait (`54-turn-error.yaml:98-101`): tap on send ends 20:53:26, the assert gives up 20:53:46, by which time the 401 turn (3 s hold) is over. Fix the flow (wait on something that persists, e.g. a daemon-truth hook or a second `notice-detail`; note `notice-detail` from the 429 turn is already visible), then paste red + green GATE lines.

Gate: 6 touched test files 193 pass / 0 fail; `bun run lint` clean; `bun run typecheck` passed. Full `bun run check` and full e2e gate not run.

Mutations (reverted, tree clean): feed catch widened to `instanceof Error` → 6 fail; `end()` raising plain `RpcError` → 2 fail.

Attacks with nothing HIGH/MEDIUM: other `RpcError` throws stay LOST; trace stays text-free; cleaning matches `commands.ts:56-64` / `model-error.ts`; no wire change; no private data added to the doc or diff read.

Executor: unit work and pins are sound; e2e left failing and unreported.

### Round 2

*— claude-opus-5-5, 2026-12-02*

**Verdict: PASS.** Reviewed `git diff HEAD~1`; no new HIGH/MEDIUM.

- Finding 1 fixed. The round-1 trace (restart end on the prompt ack) now folds the LOST line. Mutation `DAEMON_CUT_CODES` emptied → 2 client tests fail and the trace shows the model headline again.
- Finding 2 fixed. HEAD: run 1796242536537 `54-turn-error PASS 81s` · `GATE PASS — 1 passed, 0 failed`. Red with the feed's `failed` branch disabled (app rebuilt): run 1796242767749 `54-turn-error FAIL 187s` · `GATE FAIL — 0 passed, 1 failed`, `Assertion is false: id: notice-detail is visible`.
- `untilSettled` mutation (returns without the fact) → 2 tests fail. The hooks server has `idleTimeout: 0`, so a long wait is not cut by Bun.
- Gate: 7 touched test files 199 pass / 0 fail; `bun run typecheck` and `bun run lint` clean. Full `bun run check` and full e2e gate not run. Mutations reverted.
- Accepted limits: a code-less non-model failure (e.g. a sink error) keeps the model wording; the flow's 401 leg checks daemon truth, not its own drawn row.

---

**Orchestrator decisions** (delegated by the owner; recommended option taken):

- Discriminator = a typed `TurnFailedError` subclass of `RpcError` (exact, additive) over message/code sniffing or a protocol change.
- The Mac's cleaning rules are mirrored in mobile with a parity test, not moved into a shared package (keeps Blast contained; revisit if a third surface needs them).
- The `○` glyph for every system line stays with audit task 4; this task ships the WORD «Warning ·» + the `⎿` detail line.

### Owner questions

None.
