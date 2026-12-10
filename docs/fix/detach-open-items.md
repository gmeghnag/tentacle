# fix/detach-open-items — the detach-live leftovers, re-triaged on current main

> **Status:** implementation (APPROVED — orchestrator decisions below)
> **Branch:** `fix/detach-open-items` (off `main` 048e71b1)
> **Type:** fix · **Size:** M · **Blast:** load-bearing · **Suited:** strong model executes (slice A touches the exit-save path, §7 persistence); fresh-context Review mandatory
> **Changelog:** `changelog.d/detach-open-items.fixed.md` — slice B only (the timer is user-visible); slice A changes no line the user sees (see Context)

## Context

*— claude-opus-5-5, 2026-12-10*

`TODO.md:370` (**fix/detach-open-items**) lists the candidates a read-only triage
found on main 34aab38 (2026-11-09), plus `fix/detached-autowake-followups`. The
spec: re-triage each on CURRENT main, close what is fixed with evidence, fix the
rest in small slices. Triage on this branch's base (main 048e71b1):

| Item | Verdict on 048e71b1 | Evidence |
|---|---|---|
| (3) Enter typed for `/quit` approves a just-opened ask | **FIXED** (`fix/quit-enter-ask`, merge fa0fbabe) | `tui/src/permission-reply.ts:166-177`: an approval answers only when `ctx.armed`; a refusal always goes through |
| (4) `fs_multi_edit` ask shows `—` | **FIXED** (`feat/detach-small-fixes`, merge 54881cf0) | `agent/src/permission-gate.ts:58-59` + `multiEditSubject` `:111`; repro below: `dialog rows: ["src/a.ts · 2 edits"]` |
| (5) `[resume] … — (empty)` after exit | **FIXED** (same merge) | `cli/src/tui-sessions.ts:68` (`implicit`), `:169` (`silent = live \|\| implicit`); tests in that task (`main.test.ts`, `tui-sessions.test.ts`), review round 2 PASS |
| (9d) `ps` says `1 background job(s) running` after the exit | **FIXED** (same merge) | the pure state is unchanged by design (repro below) — the fix is the writer: a known exit re-polls the count, `cli/src/relay.ts:454` (`onExit`), `:618-636` (`staleJobs`, re-poll once while the poll owns the number); a current pod sends `jobs` frames anyway |
| (9a) F6 refused-wake streak keeps the relay alive | **CLOSED by the owner** 07/12 | `docs/TODO-done.md:270` («LOW review nits, no work since; closed»); F6 was already «accepted» in `docs/fix/detached-autowake.md:189` |
| (9b) F7 weak test bounds | **CLOSED by the owner** 07/12 | same line |
| (9c) F8 `handedWakeRef` / refusal predicate → pure modules | **CLOSED by the owner** 07/12 | same line |
| (7) `dispose()` takes no seal → false "not saved" | **OPEN** — narrower than filed | repro below |
| (2) `thinking…` timer starts at attach | **OPEN** | static, below |
| (8) a TUI closing during ITS model call breaks the turn for the other TUI | **OPEN** — split out (decision D4) | static, below |

**(7), as it is today.** `quit()` seals every controller after its last save
(`cli/src/local-runtime.ts:1784-1789`, the FAIL 39 fix), and so does `release()`
(`:1693-1702`); `dispose()` does not (`:1683-1691`: `allFlushed` →
`closeSessions` → `client.close()`). A turn the close ends then flushes a read
that fails on the closed peer; unsealed, `onFlushError` (`:711-717`, gated only on
`sealed`/`ended`) reaches `saver.failed` (`:1563`), which raises a "Session not
saved" notice. **The user does not see it today**: `runTuiSession` tears down
AFTER Ink unmounted (`cli/src/tui-sessions.ts:256`) and `NoticeHub` buffers a
notice nobody listens to (`cli/src/notice-hub.ts:16-20`); the exit drain
(`tui-sessions.ts:258`) returned `[]` in the repro (a later write clears the
failure: "Session saved again"). So the defect is an untrue saver state + notice
on every `dispose` mid-turn, one timing change away from an untrue exit line. The
hop path already seals before its `dispose` (`cli/src/session-hop.ts:660,688`).
Every non-detached TUI exits through `dispose` (`cli/src/main.ts:2483-2490`).

**(2), as it is today.** A TUI that attaches while a turn runs learns of it from
the snapshot: daemon `hosted-session.ts:2953` sends `turn: { turnId }` only
(`protocol/src/session.ts:688`, no time); the client raises a `turn` activity
(`client/src/remote-session.ts:2857,2949` → `startForeign` `:2769` → raise
`:2806-2812`, `SessionActivity` `:250-257`, no time); the TUI starts the timer at
`Date.now()` (`tui/src/useSessionLink.ts:437` → `startContinuation`,
`tui/src/state.ts:563-571`), and the spinner counts from `turnStartedAt`
(`tui/src/spinner-slot.ts:55`). A turn running for 4 minutes shows `0s` at
attach. Not run as a repro here: the slice's journey test is written red first
(Tests).

**(8), as it is today.** A pod session's model call resolves its link ONCE per
call (`cli/src/serve.ts:1640-1646`, `ready()`); the chunked request is bound to
that connection. When that TUI's connection closes, `peer.close` rejects its
pending requests "connection closed" (`transport/src/peer.ts:274-276`), so the
in-flight call fails; `release` cancels the turn only when NO serving link is left
(`daemon/src/connection.ts:440-447`), so with another TUI attached the turn goes
on — but the call it was waiting on is gone, and nothing re-issues it on the
other link. No code anywhere re-routes an in-flight call.

**Repro (2026-12-10, this branch = main 048e71b1).** Both scripts run from
`.tentacle/tmp/detach-open-items/` and import the worktree's sources.

`r459.ts` (items 4, 9d) → output:

```
== (4) fs_multi_edit ask ==
title: "Edit a file"
dialog rows: ["src/a.ts · 2 edits"]

== (9d) relay `ps` after a job exit ==
after the poll (jobs=1): {"state":"running","detail":"1 background job(s) running"}
after job_exit (pure state): {"state":"running","detail":"1 background job(s) running"}
```

(9d)'s pure state is the same as on 34aab38 on purpose: `feat/detach-small-fixes`
fixed the writer (`relay.ts` re-poll), not the reducer — its Execution item (9d).

`r7-dispose.test.ts` (item 7) → `bun test ./r7-dispose.test.ts`:

```
dispose disk: header | base | system:s | title | turn_start | user:one | assistant:first | title | turn_end | checkpoint
dispose drain lines: [] notices: ["Warning · Session not saved — could not read the history back: peer is closed · the conversation continues · tentacle retries after the next turn","Session saved again"]
seal+dispose disk: header | base | system:s | title | turn_start | user:one | assistant:first | title | turn_end | checkpoint
seal+dispose drain lines: [] notices: []
quit disk: header | base | system:s | title | turn_start | user:one | assistant:first | title | turn_end | checkpoint | turn_start
quit drain lines: [] notices: []
 3 pass
```

`seal+dispose` (the fix, simulated) writes the SAME disk rows as `dispose` and
raises no notice.

```ts
// .tentacle/tmp/detach-open-items/r7-dispose.test.ts
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import { type ChatRequest, type ExecutionEnvironment, type ModelProvider, PermissionBroker,
  type StreamEvent, noticePlainText } from "@tentacle/core";
import { Connection, LogSessionStore, SessionHost } from "@tentacle/daemon";
import { ToolRegistry } from "@tentacle/tools";
import { createChannelPair } from "@tentacle/transport";
import { createLocalRuntime } from "../../worktrees/detach-open-items/packages/cli/src/local-runtime.ts";
import { SessionSaver } from "../../worktrees/detach-open-items/packages/cli/src/session-saver.ts";

const env: ExecutionEnvironment = { id: "noop", exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "", writeFile: async () => {} };
let calls = 0;
class Hang implements ModelProvider {
  readonly id = "hang";
  async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
    calls++;
    if (calls === 1) { yield { type: "text", delta: "first" }; yield { type: "done" }; return; }
    yield { type: "text", delta: "partial" };
    await new Promise<void>((resolve) => req.signal?.addEventListener("abort", () => resolve()));
    throw new Error("aborted");
  }
}
for (const mode of ["dispose", "seal+dispose", "quit"] as const) {
  test(`(7) ${mode} mid-turn: exit drain lines`, async () => {
    calls = 0;
    const dir = await mkdtemp(join(tmpdir(), "r7-"));
    const host = new SessionHost({ defaultCwd: dir, createAgent: () => ({
      agent: new Agent({ model: new Hang(), tools: new ToolRegistry(), env, systemPrompt: "s" }),
      permissions: new PermissionBroker() }) } as ConstructorParameters<typeof SessionHost>[0]);
    const [d, c] = createChannelPair();
    new Connection(d, host);
    const notices: string[] = [];
    const saver = new SessionSaver(new LogSessionStore(join(dir, "laptop")), (t) => notices.push(noticePlainText(t)));
    const runtime = await createLocalRuntime({ channel: c, disposeTransport: () => {},
      permissions: new PermissionBroker(), saver, cwd: dir, model: "m", resume: null });
    const ctl = runtime.createSession();
    for await (const _ of ctl.send("one")) {}
    await ctl.flushed?.();
    const it = ctl.send("two")[Symbol.asyncIterator]();
    await it.next(); // the turn is live
    const turn = (async () => { try { for (;;) { if ((await it.next()).done) break; } } catch {} })();
    const rt = runtime as any;
    if (mode === "dispose") await rt.dispose();
    else if (mode === "seal+dispose") { await rt.flushed(); rt.sealSessions(); await rt.dispose(); }
    else console.log("quit ->", JSON.stringify(await rt.quit()));
    const lines = await saver.drain(); // the real exit path drains right after teardown
    await turn;
    await new Promise((r) => setTimeout(r, 300));
    console.log(mode, "later drain:", JSON.stringify(await saver.drain()));
    // (disk dump of <dir>/laptop/*.jsonl entry types elided)
    console.log(mode, "drain lines:", JSON.stringify(lines), "notices:", JSON.stringify(notices));
    expect(lines).toEqual([]);
  });
}
```

**Observation, not in scope:** mid-turn, `quit` keeps the second turn's
`turn_start`, `dispose` keeps nothing of it (it takes no last read-back,
`local-runtime.ts:1683-1686` vs `:1774-1781`). Whether a real TUI exit reaches
`dispose` mid-turn (Ctrl+C / SIGHUP rather than a confirmed `/quit` that waits
the turn's end) was not checked; slice A does not change what is written
(repro: identical rows). Recorded for the Review, not fixed here.

## Implementation

*— claude-opus-5-5, 2026-12-10*

**APPROVED** (owner delegated the details; decisions below, none weakens a §7
trust rule).

#### Orchestrator decisions

- **D1 — close (3)(4)(5)(9d) as fixed, (9a)(9b)(9c) as owner-closed** (table
  above). No code. Recommended over re-opening: each has a merged fix + a
  passing review, or an explicit owner close.
- **D2 — (7): seal in `dispose`, after its flush, exactly as `release` does.**
  Recommended over (b) making `dispose` take `quit`'s last read-back: (b) changes
  WHAT is saved on every TUI exit (a persistence change, §7), while the filed
  defect is only the untrue failure; (a) is proven to write the same rows.
- **D3 — (2): the snapshot's running turn carries its AGE (`elapsedMs`, a
  duration the daemon computes), not a start timestamp.** Recommended over a
  wall-clock `startedAt`: a pod's clock is not the laptop's, a duration needs no
  skew handling. Only on `SnapshotTurn` (the attach path); not on `turn_start`
  (a live receipt is the start, ± latency; a fresh TUI never attaches by replay,
  `attach-run.ts` opens without `since`). A turn RESUMED after a daemon restart
  (`hosted-session.ts:1766`) has no known start → the field is omitted → today's
  behaviour (counts from attach). Never a guess.
- **D4 — (8) is NOT in this task.** It is M–L, load-bearing (agent loop + the
  §7 model tunnel), and has a real design choice (re-issuing an in-flight call on
  another link pays the model twice and discards the partial stream; or ending
  the round with a retryable error the agent loop would need to learn). Not a
  small slice. At merge the orchestrator rewrites the TODO line to leave (8) as
  its only open item (a status edit, not a new item).

### Load-bearing assumption

Sealing a controller before the close changes nothing that is written — only
whether a failure is reported. Proven: `seal()` sets `sealed`
(`local-runtime.ts:1169-1171`); a sealed `flush()` returns before any read
(`:721-725`) and a sealed read's error is not reported (`:715`); the repro's
`dispose` vs `seal+dispose` disk rows are identical. And the same sequence is
already the shipped shape of `release` (`:1693-1702`) and of the hop
(`session-hop.ts:660,688`).

### Preconditions

- `dispose`'s callers end the runtime: `client.close()` + `disposeTransport()`
  (`local-runtime.ts:1689-1690`); no caller saves through it afterwards
  (`main.ts:2490`, `hop-runtime.ts:263`, `hop-targets.ts:688,800,1008` rollback
  targets, `oneshot-session.ts:181` after its own `saveNow`).
- No exit net reads `saveConfirmed` of a runtime that exits by `dispose`: a
  detached run's TUI exits through `finish`/`quit` (`main.ts:2374-2376,2484-2485`,
  `attach-run.ts:678`); a plain `run`'s net deletes unconditionally (AGENTS §7,
  `engine-runtime.ts:423`).
- Protocol: payloads are strip schemas, a new optional field is free (AGENTS §7
  forward compat) — an older client drops `elapsedMs`, an older daemon sends
  none. No `protocol.d/` note. `protocol.json` is regenerated on the branch with
  `bun run schema:export` (`package.json:23`; the drift test needs it).
- The daemon's clock is injectable (`hosted-session.ts:1307,1464`); each turn
  already has a per-turn record (`this.turns`, `:1180`), set at the turn start
  (`:4176`) and the send-now successor start (`:4398`).
- The client converts at receipt with its own clock: the snapshot step already
  carries `now: this.clock.now()` (`remote-client.ts:5055-5061`), and `times`
  is the precedent of a display-only field passed through the reducer untouched
  (`session-reducer.ts:128-139,395-401`).

### Design

**Slice A — (7).** `dispose` (`local-runtime.ts:1683`): after `await
allFlushed()`, seal every controller (the same loop as `release`, or call the
runtime's own `sealSessions`), then `closeSessions` as today. Comment: a turn the
close ends must not report a false "not saved" (FAIL 39's rule, now on every
exit).

**Slice B — (2).** One fact, daemon → wire → client → TUI:
1. protocol `SnapshotTurnSchema` (`session.ts:688`): `elapsedMs:
   z.number().int().min(0).optional()` — "how long the turn has been running,
   by the daemon's clock, when the snapshot was taken; absent when unknown".
2. daemon: `this.turns` value gains `startedAt?: number`, set to `this.now()` at
   `:4176` and `:4398`; never at `:1500`/`:1766` (restored/resumed: unknown).
   `snapshotPage` (`:2953`): `turn: { turnId, ...(startedAt !== undefined ? {
   elapsedMs: Math.max(0, Math.round(this.now() - startedAt)) } : {}) }`.
3. client: `readSnapshotPages` (`remote-client.ts:5455`) keeps
   `first.turn.elapsedMs` (`turnElapsedMs`); the snapshot step input gets
   `turnStartedAt = now - turnElapsedMs` (client clock); the reducer passes it to
   the `reset` output untouched (like `times`); `onReset` hands it to
   `startForeign` (`remote-session.ts:2857,2949`), which puts `startedAt?:
   number` on the raised `turn` activity (`SessionActivity`, `:250-257`) — only
   when the turn is NEW to this client (`turnFor(...) ??`), never moving a
   tracked turn's start.
4. TUI: `useSessionLink.ts:437` →
   `startContinuation(stateRef.current, activity.startedAt ?? Date.now())`.
   Clamp `min(startedAt, Date.now())` in that call (a skewed value never shows a
   negative timer). No new view logic beyond that one expression.

**Amendment (executor, 2026-12-10): the snapshot names only a turn AT the
cut.** D3's "a fresh TUI never attaches by replay" does not hold for a turn
still in its FIRST model round. The cut moves only at a committed round or a
barrier (`recordCut`, `hosted-session.ts` ~3017). Until then, a fresh
`session/open` gets a snapshot with no `turn`, and the turn arrives as the
REPLAYED `turn_start` (`startForeign` from the update path). The age is then
unknown and is not guessed: `startedAt` stays absent and the timer counts from
the attach. Shown by the journey test's second row. A turn that has run long
enough to matter has almost always committed a tool round, so the slice covers
the filed case. Covering the first round too would need a new wire fact (an age
on the replayed `turn_start`, or a `running` member on the snapshot that is
independent of the cut). That is a design choice for the orchestrator, outside
the approved shape; it is recorded here and not built.

### Files

Slice A: `packages/cli/src/local-runtime.ts` (dispose); test
`packages/cli/test/local-runtime-persist.test.ts` (or `local-runtime.test.ts`,
whichever already builds a real `SessionHost` + `SessionSaver`: the persist one
does, `:111-157`).

Slice B (dependency order): `packages/protocol/src/session.ts` →
`packages/protocol/schema/protocol.json` (`bun run schema:export`) →
`packages/daemon/src/hosted-session.ts` → `packages/client/src/remote-client.ts`,
`packages/client/src/session-reducer.ts`, `packages/client/src/remote-session.ts`
→ `packages/tui/src/useSessionLink.ts`; tests in `packages/daemon/test/`,
`packages/client/test/`, `packages/tui/test/app.test.tsx`;
`changelog.d/detach-open-items.fixed.md`.

### Failure modes

- **A — a save pending at dispose:** `allFlushed` is awaited BEFORE the seal
  (unchanged), so a committed round still lands. **A turn ending under the
  close:** sealed → no read (it would fail on the closed peer anyway; repro).
  **closeSessions throws:** controllers are sealed, the runtime is ending — no
  notice for a session that is going away. **A hop rollback target disposed:**
  sealed, nothing of it should be saved (the hop already seals the old one).
- **B — older daemon** (no field) → `startedAt` undefined → `Date.now()`, today's
  behaviour. **Older client** → field stripped. **Resumed turn after a daemon
  restart** → omitted (D3). **Pod lies** (huge `elapsedMs`) → display only, a
  long timer; the pod already controls everything it streams (§7: a pod is not
  trusted, nothing here is an effect on the laptop). **Clock step backwards on
  the daemon** → `Math.max(0, …)`; the schema's `min(0)` never sees a negative
  from our daemon. **Snapshot of a second page** (`cursor` set) → no `turn`
  (unchanged, `:2953`). **A turn already tracked by this client** (reconnect) →
  its start is not moved. **Send-now successor** → its own start (`:4398`).

### Tests

- **A (red → green):** "dispose mid-turn: no 'not saved' notice, same rows on
  disk" — the repro's `dispose` case as a real test: hanging model, a completed
  turn, a second turn live, `dispose()`, then assert the saver's notices contain
  no "not saved" and `saver.drain()` is `[]`, and the log still holds turn one
  (`turn_end` + its messages). Red on 048e71b1 (repro: the notice is there).
  Mutation: drop the seal → red. Existing `quit`/`release`/FAIL 39 tests
  (`relay.test.ts:1828`, `attach-run.test.ts:1165`) stay green.
- **B daemon:** injected `now`; a turn started at t0, `now = t0 + 90 000` →
  `snapshotPage().turn` is `{ turnId, elapsedMs: 90000 }`; a resumed turn → no
  `elapsedMs`; no turn → no `turn`. Red first (the field does not exist).
- **B reducer (pure):** a `snapshot` input with `turnStartedAt` → the `reset`
  output carries it; without → absent.
- **B journey (AGENTS §8) — "a TUI attaches to a turn that has run 90 s → its
  timer starts at 90 s":** real `SessionHost` (injected clock) + real
  `Connection` + a second `createLocalRuntime`/`RemoteClient` client with its real
  `initialize`, opening the session mid-turn (no `since`, as `attach-run`); assert
  the watched `turn` activity's `startedAt === clientNow - 90 000`. Then
  `app.test.tsx` (ink-testing-library): a session raising that activity → the
  spinner row shows the 90 s age, not `0s`. Red on 048e71b1. Mutation: drop the
  `?? Date.now()` input (always `Date.now()`) → red. Cross-cutting rules crossed:
  forward compat (field absent → old behaviour, one test row), pod not trusted
  (display only, no laptop effect).
- Gate before done: `bun run check` (lint baseline clean).

**Live use:** slice B is user-facing — one real `tentacle attach` to a detached
run mid-turn, timer checked, recorded in Execution; if no container engine is
reachable by the agent, say so and the orchestrator asks the owner.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check (re-run first): holds.** `seal()` sets `sealed`
(`local-runtime.ts:1169-1171`); a sealed `flush()` returns before any read
(`:721-725`); a sealed read error is not reported (`:715`).

**Slice A — DONE.** `packages/cli/src/local-runtime.ts` `dispose`: after
`await allFlushed()`, every controller is sealed (the same loop as `release`),
then `closeSessions` as before. Test: `local-runtime-persist.test.ts`, "dispose
mid-turn (detach-open-items item 7)". It is the repro as a real test: notices
contain no "not saved", `saver.drain()` is `[]`, and the log still holds
`user`/`assistant`/`turn_end` of turn one.
- RED on the unfixed code: `+ "Warning · Session not saved — could not read the
  history back: peer is closed · …"`. GREEN after the fix.
- Mutation = the red run (no seal). `local-runtime`, `relay`, `attach-run` and
  `session-hop` tests: 282 pass.

**Slice B — DONE as approved, with one limit found (Amendment under Design).**
In dependency order:
1. `protocol/src/session.ts` `SnapshotTurnSchema.elapsedMs` (optional int ≥ 0).
   `protocol.json` regenerated with `bun run schema:export`; drift test 22 pass.
2. `daemon/src/hosted-session.ts`:
   - the `turns` record gains `startedAt?`, set to `this.now()` at the turn start
     and at the send-now successor;
   - NOT at the restored turn (`:1500`) or the resumed turn (`resume`);
   - a new private `snapshotTurn(turnId)` adds
     `elapsedMs: max(0, round(now − startedAt))`.
3. `client`:
   - `Snap.turnElapsedMs` from the first page;
   - the snapshot step input gets `turnStartedAt = clock.now() − elapsedMs`;
   - the reducer passes it to `reset` untouched;
   - both reset sites (`onReset`, `onContextReset`) pass it to `startForeign`,
     but only for a turn NOT already tracked (`turnFor(…) ??`);
   - `startForeign` puts `startedAt` on the raised `turn` activity.
4. `tui/src/useSessionLink.ts`:
   `startContinuation(state, Math.min(activity.startedAt ?? now, now))`.

Tests, each RED first:
- Daemon (`history-cut.test.ts`): injected clock, 90 s → `{turnId, elapsedMs:
  90000}`; a clock stepped back → `0`. Red: the field was missing.
- Resumed turn (`persistence.test.ts` B1): asserts there is no `elapsedMs`.
  Mutation: `startedAt` set on the resumed turn → red (`+ "elapsedMs": 0`).
- Reducer (`session-reducer.test.ts`): `turnStartedAt` passes through; absent
  stays absent. Red: `Received: undefined`.
- Journey (`client/test/turn-age-attach.test.ts`): real `SessionHost` with an
  injected clock + `Connection`, and two `RemoteClient`s. B's clock runs an hour
  behind the daemon. A's turn commits one tool round and hangs; the daemon
  clock moves +90 s; B attaches. Asserts
  `startedAt === CLIENT_NOW − 90 000`. Red: `Received: undefined`.
  - Row 2 (a turn still in its first round, so not at the cut) asserts
    `startedAt` is absent. That is the limit described in the Amendment.
- Forward compat (`snapshot-times.test.ts`): an older raw daemon sends `turn`
  without `elapsedMs` → no `startedAt`.
- TUI (`app-session-link-layer.test.tsx`; the plan named `app.test.tsx`, but
  this file already raises `turn` activities): `startedAt = now − 90 s` →
  `Working… 1m 3Xs`. Red: `Working… 0s`. A start in the future → the timer
  reaches `1s`.

**Mutations (all red, then reverted):**
- daemon `snapshotTurn` returns `{turnId}` only → journey row 1 red;
- `onReset`/`onContextReset` drop `out.turnStartedAt` → journey row 1 red;
- resumed turn given a start → B1 red;
- the TUI clamp dropped → the future-start row red: the timer stays pinned at
  `0s`. My first version of that row asserted only `0s`, which passed under the
  mutation, so it was vacuous: `formatDuration` already floors a negative at 0.
  I rewrote it to assert that the timer advances.
- The pre-change hook (always `Date.now()`) is the TUI row's red run.

**Drift from Implementation:**
- (a) The first-round limit (Amendment).
- (b) `tui/src/turn-feed.ts` changed too: the TUI's structural copy of
  `SessionActivity` gained `startedAt?`.
- (c) `daemon/test/context-reset-barrier.test.ts`: two `toEqual({turnId})` →
  `toMatchObject`. The turn now carries its age; those tests pin the turn's
  identity.
- (d) The TUI test file (above).

No `protocol.d/` note: an optional strip field (AGENTS §7).

**Narrow runs:** every touched file plus `serve-persistence`,
`context-reset-barrier`, `snapshot-times`, the client test dir and the TUI
foreign-turn files. All green except
`client/test/chart-args-roundtrip.test.ts`: it cannot resolve `@tentacle/core`
from `apps/mobile/src`, because this worktree has no `apps/mobile/node_modules`.
That is environmental; no mobile file was touched. Biome is clean on every
changed file. Whole-repo typecheck, lint and test were not run (the
orchestrator's gate).

**Live use: NOT done.** A real `tentacle attach` to a detached run mid-turn
needs a container engine. This session could not query podman (permission
prompt, non-interactive). The task stays `execution` until the owner checks the
timer once.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model family as the
planner, a different model from the executor)

**Verdict: APPROVE** (no HIGH/MEDIUM). Live use is still owed (Execution says
NOT done): the task stays `execution` until the owner checks the timer once.

**Gate:** touched files 209 pass / 0 fail; `bun run lint` clean; `bun run
typecheck` clean. Full `bun run test`: run 1 had 2 fails, run 2 had 1 fail
(`diagram-wiring.test.ts`, mermaid under parallel load; it passes alone and is
untouched by this diff), run 3 had 26924 pass / 24 skip / 0 fail.

**Mutations** (each reverted; tree byte-identical, `git status` clean):
- daemon `snapshotTurn` always sends `{ turnId }` → the journey row and the
  history-cut row go red;
- `useSessionLink` ignores `startedAt` → the 90 s TUI row goes red;
- `dispose` without the seal → the persist row goes red.

**Premises checked:** `seal`/`flush` sealed early return and the suppressed
error (`local-runtime.ts:715,722`) TRUE. `release` uses the same shape (`:1702`)
TRUE. `turns.set` sites TRUE: 4192/4414 are stamped; 1502/1768 (restored and
resumed) and 4452 (unstarted end) are not. The client default clock is
`Date.now` (`remote-client.ts:611`), the same domain as the hook's `Date.now()`
TRUE. No detached-run net reads `saveConfirmed` after `dispose`: `attach-run.ts`
only calls `release`/`quit`; `main.ts:2490` disposes only without `finish` TRUE.

**Attacks tried:**
1. *`allFlushed` timeout (3 s) then seal.* An in-flight read that fails later
   is now silent. That error was a true failure before. But `dispose` runs in
   teardown after Ink has unmounted, so its notice had nowhere visible to go.
   `release` has shipped the same behaviour. Low risk, no finding.
2. *A turn this client already tracks* (reconnect): `turnFor(...) ??` keeps its
   start. Holds.
3. *Skew or a lying pod:* the age is a duration, converted with the receiver's
   clock. The hook clamps it to `now` (pinned by the future-start row). It is
   display only, with no effect on the laptop (§7 "a pod is not trusted").
   Holds.
4. *Forward compat:* the new field is optional in a strip schema, and the
   absent-field row is pinned in `snapshot-times.test.ts`. No `protocol.d/`
   note is needed. Holds.
5. *Privacy scan of the diff* (IPs, user/host names, key paths): none.

**Known limit (recorded by the executor, not a defect of this diff):** a turn
still in its FIRST model round is not at the cut, so the timer counts from the
attach. Covering it needs a new wire fact: an orchestrator design choice.

**Executor behaviour:** stayed within the plan. The one drift (the first-round
limit) was found, pinned by a test, and recorded honestly instead of being
forced. The changelog states the limit.
