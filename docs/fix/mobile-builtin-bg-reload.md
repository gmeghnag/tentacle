# fix/mobile-builtin-bg-reload — The Tools sheet reloads itself after a link drop

> **Status:** executed, with Amendment 1. Flow 34 is green on the simulator. Review pending.
> **Branch:** `fix/mobile-builtin-bg-reload`
> **Type:** fix · **Size:** S · **Blast:** cross-module · **Suited:** Sonnet, standard Review
> **Changelog:** `changelog.d/mobile-builtin-bg-reload.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-01*

Owner 01/12: «Lancia e fixa builtin». In the build-4 simulator QA
(`.tentacle/tmp/qa-0112-testflight/REPORT.md`, `bgcheck-1.png`), the app was
backgrounded with the Tools sheet open. After it came back, Built-in said
"Couldn't load built-in tools · Tap to try again" until tapped. In the same
shot MCP loaded (`0`), and neither Skills nor Built-in had a count.

- **Trigger:** background, then resume, with the sheet open. No pull needs to be
  in flight.
- **Magnitude:** deterministic in the repro. All three session-scoped pulls fail
  (skills, built-ins, context). The host-level pulls (MCP, session list) succeed.
- **Collateral:** the Skills count disappears. The 29/11 "Skills count vanished"
  report has the same signature, so it is very likely the same class. The 29/11
  shot itself was not re-examined.

**Root cause (A, the reported bug).** On a re-dial the client emits `up`
(`packages/client/src/remote-client.ts:4156`) **before** it starts re-attaching
sessions (`:4157-4159`). The controller runs its refresh synchronously from that
`up` (`apps/mobile/src/session-info-controller.ts:716-720`). `sessionContext`,
`sessionSkills` and `sessionTools` only check `this.up`
(`remote-client.ts:1342-1392`), so their frames reach the new connection before
`session/open`. The daemon refuses with `UnknownSession` -32003
(`packages/daemon/src/connection.ts:1089-1098`, reached from `:849-870`).
`settle` maps that to kind `error`. No further `up` arrives, so the error stays.

**Defect B (the orchestrator's lead: real, but not enough on its own).** A pull
cut in flight rejects with `RpcError(InternalError, "connection closed")`
(`packages/transport/src/peer.ts:254`; a send on a closed peer gives
`"peer is closed"`, `:148`). `isOffline` (`session-info-controller.ts:285-287`)
does not match either. The section reads "Couldn't load" for the whole outage.
`linkFrom` then sets `link = "up"` for a non-offline error (`:610-616`), after
the `down` event, so the offline banner is lost too. Fixing only B leaves A: the
`up` refresh still fails.

**Repro** (`.tentacle/tmp/mobile-builtin-bg-reload/repro.test.ts`, 2026-12-01).
It uses a real `SessionHost` + `Connection`, and a `RemoteClient` dialling through
`createForegroundGate` (the harness of
`apps/mobile/test/session-resync-link.test.ts`). The port is wired like
`App.tsx:670-751`. The core of it:

```ts
const handle = client.newSession(undefined, sid);
for await (const _ of handle.send("hi")) {}
const info = createSessionInfo({ /* phase "open", mcpStatus, sessionList, */
  session: () => ({ skills: () => handle.skills(), tools: () => handle.tools(),
                    context: () => handle.context() }),
  onLink: (l) => client.onLinkStatus((s) => l(s.state === "up" ? "up" : "down")) });
await info.open();
if (cutInFlight) { const p = info.refresh(); gate.suspend(); await p; } else gate.suspend();
await sleep(50); gate.resume(); await sleep(500);
```

Output on this branch, before any source edit (ids shortened):

```
--- cutInFlight=false
opened: mcp=ready skills=ready builtins=ready
link reconnecting
suspended: mcp=ready skills=ready builtins=ready
link up
  skills rejected code=-32003 "unknown session: … (not open on this connection)"
  context rejected code=-32003 "unknown session: … (not open on this connection)"
  tools rejected code=-32003 "unknown session: … (not open on this connection)"
resumed+500ms: mcp=ready skills=error:error builtins=error:error
--- cutInFlight=true
link reconnecting
  mcp|entry|skills|tools|context rejected code=-32603 "connection closed"
suspended: mcp=error:error skills=error:error builtins=error:error
link up
  skills|context|tools rejected code=-32003 "unknown session: …"
resumed+500ms: mcp=ready skills=error:error builtins=error:error
```

**Design probe** (same file). It patches the client instance so the three reads
`await whenLive(entry)` before sending. No source file changes. Both variants
then end `resumed+500ms: mcp=ready skills=ready builtins=ready`. The idle case
reports no pull error. The cut case reports only the `connection closed` ones,
which is defect B. Run: 4 pass.

A fresh worktree needs `bun install --frozen-lockfile` before any of this
resolves.

## Implementation

*— claude-sonnet-5-5, 2026-12-01* · **APPROVED** (details delegated by the owner;
no AGENTS §7 trust rule is touched)

### Load-bearing assumption

A session-scoped read sent **after** the session is live on the current link
succeeds, and `whenLive` (`remote-client.ts:5039-5068`) resolves exactly then:
`up && phase === "live" && liveGen === gen`. The design probe above proves it by
execution. `listArtifacts` already waits this way (`:3242-3245`), which is why
artifacts do not have bug A.

### Preconditions

- Waiters are re-checked by `kick()` on link up and stop
  (`remote-client.ts:4100`, `:4163`, `:5030-5036`). `whenLive` rejects for a
  closed, failed or stopped session (`:5041-5057`).
- `RemoteSession.skills/tools/context` pass the id once the session has one
  (`remote-session.ts:1926-1969`). With no id, nothing waits.
- The Tools sheet runs `openInfo` (`screens/SessionScreen.tsx:1388-1394` →
  `session-screen-controller.ts:2032-2034`). That installs the one `up` → `run()`
  listener (`session-info-controller.ts:715-724`).
- `peer.handleClose` rejects the pending requests with the two exact messages
  above. Reconnect dials asynchronously, so cut rejections paint before the next
  `up` run.
- §7 "Don't serialize the RPC peer" still holds: this is a client-side wait before
  a send. It adds no lock to `Connection` handlers. There is no protocol change.

### Design

1. **A, in the client.** `sessionContext`, `sessionSkills`, `sessionTools` and
   `browserStatus` (`remote-client.ts:4533`) get one private helper. Keep the
   existing immediate `not connected to the daemon` rejection first, where it
   exists. *(Corrected in execution: `browserStatus` had none, so with the wait
   it stayed pending for the whole outage, against the "no hang" row below, and
   `run()` awaits it. It gets the same immediate rejection.)* Then, if there is a `channelFactory`, a `sessionId` and
   `this.sessions.get(sessionId)`, `await this.whenLive(entry)`. Then call
   `this.peer`, read **after** the wait. In every other case send at once, as
   today: no id, an id this client never registered, or no factory. Do **not** add
   `listArtifacts`'s re-send loop. A read cut after the send still rejects, and
   the caller asks again.
2. **B, in the controller.** `isOffline` is true for the current "not connected"
   match, **or** for an `RpcError` with code `InternalError` and a message that is
   exactly `connection closed` or `peer is closed`. `settle` is shared by every
   pull (mcp, entry, skills, built-ins, context, artifacts; `run`, `pullTools`,
   `loadContext`), so this covers the class. The existing `up` → `run()` reloads
   them. Offline already has its own copy (`tools-view.ts:308-309`).

### Orchestrator decisions

- **Where to fix A → the client (recommended, picked).** A controller-only fix
  needs timers, or has to rely on a `capabilities` report as a side effect,
  because `InfoSession` has no "re-attached" signal. The client fix reuses
  `whenLive` and also covers the TUI's `/skills` sync and `/context`.
  **Consequence:** Blast is **cross-module**, not the `contained` that the brief
  and `TODO.md` expected. AGENTS §10 puts a change to a widely used client in that
  class. It is not load-bearing.
- **Do not reuse `isTransportLoss` (`compact-slot.ts:82-90`) → picked.** It also
  counts timeouts and every non-`RpcError`. With the link up, no `up` follows, so
  a real failure would read "Offline" for good, with no retry.
- **Include `browserStatus` → yes.** It has the same race. Today the error is
  swallowed (`session-info-controller.ts:401-408`).
- **Do not retry on `UnknownSession` in the controller → picked.** With A fixed,
  that code is a real answer and must stay "Couldn't load".

### Files

1. `packages/client/src/remote-client.ts`: the helper and the four reads. Update
   their doc comments ("not re-sent after a drop" stays true).
2. `apps/mobile/src/session-info-controller.ts`: `isOffline` and its comment.
3. `apps/mobile/test/session-info-resume.test.ts` (new) and
   `apps/mobile/test/session-info-controller.test.ts`.
4. `apps/mobile/e2e/flows/34-hub-tools.yaml`.
5. `changelog.d/mobile-builtin-bg-reload.fixed.md`:
   `- **The Tools sheet reloads by itself after the app comes back.** Skills and built-in tools no longer stay on "Couldn't load" after backgrounding the app or losing the connection.`

### Failure modes

| Case | Converges to |
|---|---|
| Read issued while the link is down | immediate "not connected" → offline → the next `up` reloads it (no hang) |
| Cut after the send, or between the wait and the send | `connection closed` / `peer is closed` → offline → the next `up` reloads it |
| Drop again while waiting | the waiter stays and resolves on a later live link. Waiters run in insertion order, so the newer run's answer lands last |
| Slow re-attach | the section stays `loading`, never a false error |
| Session not resumed, or closed | `whenLive` rejects → "Couldn't load" + retry |
| Client stopped while waiting | rejects with the stop error. `connection closed` reads offline; any other reason reads "Couldn't load" |
| Real daemon error (`InternalError` with another message, `UnknownSession`, `MCP connection closed`) | stays "Couldn't load" + retry, and is reported to `onPullError` |
| Daemon handler that throws exactly `connection closed` with the link up | would read offline until Refresh. Accepted: the match is exact and no such session-info path is known (not audited exhaustively) |
| `close()` or reopen while a read waits | the late answer is dropped by the generation check |
| Older daemon | `MethodNotFound` → `unsupported`, unchanged |

### Tests

All red before green (§9). Sync with a `until` that throws, never a fixed sleep.

1. **`session-info-resume.test.ts`** (real daemon and client, the harness above).
   A fake port cannot show bug A.
   - Idle: suspend, wait for `link === "down"`, resume. Poll until skills,
     built-ins and context are `ready` **and** were re-asked (count the calls).
     `onPullError` is never called. Today it is red with `error:error`.
   - Cut: `refresh()` then `suspend()`. While down, every section that was cut is
     `offline`, `state().link === "down"`, and nothing is reported. After resume,
     all are `ready`.
   - `client.browserStatus(sid)`, called synchronously inside an `up` listener,
     does not reject with `UnknownSession`.
   - While down, `client.sessionTools(sid)` still rejects at once with "not
     connected".
2. **`session-info-controller.test.ts`** (fake port, `:66-113`). Add `tools` and
   `artifacts` to the fake. For each of the two cut messages, make **every** pull
   reject with it, send `down`, and expect offline, the banner, no `onPullError`.
   Then send `up` and expect all `ready` with one re-ask each. Negatives:
   `RpcError(InternalError, "boom")`, `"MCP connection closed"`, `UnknownSession`
   and a plain `Error("connection closed")` stay `error` with retry and are
   reported.
3. **Non-vacuity:** remove the wait from `sessionTools` → test 1 goes red. Revert
   `isOffline` → test 2 and the cut case of test 1 go red.
4. **E2E (cheap: add it).** `19-lock-unlock-button.yaml` already backgrounds the
   app with `pressKey: Home` + `launchApp: {stopApp: false}`. Append to
   `34-hub-tools.yaml`, after the `demo` assert: those two steps, then tap
   `tools-segment-<built-in segment id>` (`ToolsSheet.tsx:159`). Wait for a
   built-in band `tools-<band.key>` (`:94`) and `assertNotVisible` "Couldn't load.*".
   Take the exact ids from `tools-view.ts`. The old rows can satisfy the wait
   before the resume refresh lands, so this flow is a smoke check. Test 1 is the
   proof, and Review must say so, and whether the flow was run.

### Validation

`bun test apps/mobile/test/session-info-resume.test.ts apps/mobile/test/session-info-controller.test.ts`,
then `bun run check`.

### Notes / debt

- With the sheet closed there is no `up` listener. A `loadContext` or `pullTools`
  cut by a drop stays offline until the next history replace, hub tap or sheet
  open. No "Couldn't load" is on screen then, and `open()` reloads every section.
  Left as is. With A fixed, those calls made during a re-attach now succeed.
- The feeds (schedules, apps, capabilities) are not pulls. This change does not
  touch them.

### Amendment 1 — APPROVED by the orchestrator 2026-12-01 09:40 (owner «fixa builtin»; mobile-only, contained) (claude-sonnet-5-5, 2026-12-01)

**What the plan missed.** The repro does not mount the screen. After a
background, on `up` the real screen runs the resync it owes
(`session-screen-controller.ts` `link()` → `resync()`). That is
`controller.leave()` → `detachSession`, then a new `attach()`. The sheet's `up`
reads wait on the OLD entry. It goes `closing`, and `whenLive` rejects them with
the client's own `UnknownSession` ("the session was closed"). Nothing asks again
after the new attach. The "Session not resumed, or closed" row is wrong for this
path.

**Proposal.**
- `session-info-controller.ts`: add `reattached()`. It does nothing unless the
  sheet is `watching`; otherwise it runs `open()`.
- `session-screen-controller.ts`: call it when `attach()` ends `open`. This
  covers `resync` and the retry-on-up path.
- Use `open()`, not `refresh()`: only `open()` re-follows `autoAccept` and
  `capabilities`. From reading the code, those feeds probably stay on the dead
  handle after a resync today (not verified by a run).
- Keep fix A: a plain link drop runs no resync, so nothing else covers it.
- Test: real daemon + `createSessionScreen` + open sheet, then background and
  resume. Skills, built-ins and context end `ready`. Red on this tree. Flow 34
  goes green. Also check that a capability change on the new handle repaints.
- Open point: the old-handle errors may flash, and are still logged, before the
  re-run.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

**Load-bearing check** (the scratch `repro.test.ts`, before any edit): 4 pass.
Both plain scenarios ended `skills=error builtins=error` (`-32003`). Both probe
scenarios ended all `ready`. It holds for what it models, which does not include
the screen (Amendment 1).

**As built:**
- `remote-client.ts`: `onceAttached()`, used by `sessionContext`,
  `sessionSkills`, `sessionTools` and `browserStatus`. It stays synchronous when
  there is nothing to wait for.
- `session-info-controller.ts`: `isOffline` also matches the peer's two exact
  rejections.
- `session-info-resume.test.ts` (new, 7 tests) and 6 tests added to
  `session-info-controller.test.ts`. Beyond the plan: drop while waiting, client
  closed while waiting, unregistered id.
- `34-hub-tools.yaml` e2e steps (`tools-segment-tool`, `tools-tool:shell`) and
  the changelog fragment. **The fragment's claim is not true in the app yet.**
- Drift: the `browserStatus` immediate rejection (Design 1). No schema or
  protocol change.

**Red** (before the source edit): resume file 4 fail / 3 pass (the 3 are
guards). Controller file 52 pass / 2 fail (both cut messages, `error:error`; the
4 negatives are guards). In the cut case the test waits on the client's status,
so that red lands on the assertion.

**Mutations** (each reverted):

| Mutation | Result |
|---|---|
| M1 `sessionTools` does not wait | 3 fail: idle, cut, drop-while-waiting |
| M2 old `isOffline` | 3 fail: both controller cut cases, real-daemon cut |
| M3 no immediate check in `browserStatus` | 1 fail: while-down, `Received: "pending"` |

**Green:** 23 covering test files, 326 pass / 0 fail. `biome check` on the 4
changed TS files is clean. The full gate was not run (the orchestrator's).

**E2E: RED with the fix** (run `1796113690564`):

```
34-hub-tools  FAIL    75       1
GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0 quarantined (of 1; 75 s)
```

It failed at `scrollUntilVisible tools-tool:shell`. The screenshot shows
"Couldn't load built-in tools". The app log (`Documents/tentacle-log.txt`):

```
08:33:09.360Z info qtrace ev=link state=up
08:33:09.361Z info qtrace ev=resync state=start
08:33:09.369Z warn client-error source=session-info section=skills  error=RpcError code=-32003
08:33:09.369Z warn client-error source=session-info section=context error=RpcError code=-32003
08:33:09.372Z warn client-error source=session-info section=tools   error=RpcError code=-32003
08:33:09.387Z info qtrace ev=attach state=start
```

No base-commit e2e run was made: there is no green run to pair it with. Make it
together with the amendment's passing run.

**Confirmation** (scratch `.tentacle/tmp/mobile-builtin-bg-reload/repro-screen.test.ts`,
not versioned). It uses `createSessionScreen` + `createSessionController`, a real
daemon and the foreground gate. Script: `screen.open()`, `openInfo()`,
`appState("background")`, `gate.suspend()`, `appState("active")`,
`gate.resume()`, with `phone.client.onLinkStatus → screen.link()`.

```
link up / resync start / pull error skills|context|tools -32003 / attach start / attach ok / resync kept
after: skills=error/error builtins=error/error
```

With one change made from outside (the `trace` hook calls `screen.openInfo()`
after `resync kept`): `after: skills=ready builtins=ready`.

### Amendment 1 — as built

*— claude-sonnet-5-5, 2026-12-01.* This supersedes "the fragment's claim is not
true" and the RED e2e result above.

**Load-bearing re-check:** `repro.test.ts` 4 pass. `repro-screen.test.ts`: the
three reads get `-32003` before the re-attach, and an `openInfo()` after the
resync ends `ready`.

**As built:**
- `session-info-controller.ts`: `reattached()` runs `open()` only while
  `watching`.
- `session-screen-controller.ts` `attach()`: calls it on success, before
  `loadContext()`. With the sheet open, context is read twice. This is harmless.
- `session-info-resume.test.ts`: one real daemon + `createSessionScreen` test.
- `session-info-controller.test.ts`: two fake-port tests. The first checks that
  a switch on the NEW handle repaints and the old listener is gone. The second
  checks the no-op when never opened or after `close()`. The repaint check is
  here, not in the real-daemon test.
- Drift: flow 34 now waits for the first band, `tools-tool:fs_read`.
  `scrollUntilVisible tools-tool:shell` failed with the fix in (run
  `1796114342486`): the screen showed Skills 4 and Built-in 14, `shell` was in
  the hierarchy, and the list had not scrolled. So the earlier RED run
  `1796113690564` is not the pair for the green run below.

**Red:** screen test, before the source edit: 7 pass / 1 fail,
`skills`/`builtins` `error:error`. The two fake-port tests were red only on the
missing method; M5 and M6 prove them.

**Mutations** (each reverted; the two files then 64 pass / 0 fail):

| Mutation | Result (63 pass / 1 fail each) |
|---|---|
| M4 `attach()` does not call `reattached()` | the real-screen test fails |
| M5 no `watching` guard | the closed-sheet no-op test fails |
| M6 `refresh()` instead of `open()` | the new-handle repaint test fails |

**Green:** 64 covering test files, 1218 pass / 0 fail. `biome check` on the 5
changed TS files is clean. No schema or protocol change. The full gate was not
run (the orchestrator's).

**E2E, final flow.** RED is this tree minus the `reattached()` call, which
behaves as `57b4fb23` does. `main` itself was not run. The failure screenshot
shows "Couldn't load built-in tools" and no Skills or Built-in count.

```
RED   run 1796114732674
34-hub-tools  FAIL    71       1
GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0 quarantined (of 1; 71 s)
GREEN run 1796114637384
34-hub-tools  PASS    56       1
GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 56 s)
```

The flow is still a smoke check (old rows can satisfy the wait). The proof is
the real-screen test. The full e2e gate was not run.

**Left as is:**
- The reads on the old handle are still sent to `onPullError`. A brief error
  flash is possible; it was not measured.
- A failed resync followed by the retry on `up` goes through the same
  `attach()`. It has no test of its own.
- The green run printed an `RpcError: connection closed` stack at teardown. From
  reading the code, it is the held `HOLD Charlie` turn, which `e2e/seed.ts:97-101`
  starts without a `catch`. That file is unchanged. Not checked on `main`.

## Review

*— claude-opus-5-5, 2026-12-01.* Fresh context. The signature is the one the
brief assigned; this session's runtime reports `claude-sonnet-5-5`, the same
model that wrote the plan, so shared blind spots are possible.

**Verdict: APPROVE.** No HIGH or MEDIUM finding.

**Gate:** `bun run test` 23434 pass / 15 skip / 0 fail (1605 files). The diff
adds no skip; the 15 were not compared with `main` (§6 names five opt-ins).
Lint clean, typecheck clean. The two touched test files: 64 pass / 0 fail.

**E2E, `--only 34-hub-tools`** (full gate not run). RED = the three source files
written back to their `main` content, branch flow and tests kept; then restored
(`git status` clean).

```
RED   run 1796115491164
34-hub-tools  FAIL    71       1
GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0 quarantined (of 1; 71 s)
GREEN run 1796115409342
34-hub-tools  PASS    56       1
GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 56 s)
```

The RED screenshot shows the reported symptom ("Couldn't load built-in tools",
no Skills count). The flow stays a smoke check; the real-screen test is the
proof.

**Mutations** (each made a test fail, then reverted): the wait removed from
each of the four reads; `browserStatus` immediate rejection removed;
`isOffline` peer match off; `"peer is closed"` alone dropped; no
`reattached()` call; no `watching` guard; `refresh()` instead of `open()`.

**Premises:** TRUE for `peer.ts:148,254`, the daemon `lookup` refusal
(`connection.ts:856-870,1089-1098`), `up` emitted before `recover`, and
`whenLive`'s resolve condition. The `main` symptom was re-proved by the e2e RED;
`repro.test.ts` was not re-run.

**Attacks tried:**
- §7 "Don't serialize the peer": the wait is client-side, per read. Holds.
- Deadlock: `recover`, `openOn` and the reducer path read above await none of
  the four reads. `kick()` runs on step, link up and stop. Nothing found.
- TUI callers: link-down still rejects at once; `SkillsSync.settle` keeps its
  2 s bound. `browserStatus` now rejects instead of queueing. Nothing found.
- Sheet closed, or screen left: `info.close()` clears `watching`; `resync` uses
  `controller.leave`, so the open sheet stays watched. Holds.
- Old answers after `reattached()`: dropped by the generation bump. The flash
  and `onPullError` entries before the new attach remain, as documented.

**Executor:** the as-built matches the diff. It disclosed the plan's miss, the
flow change, the unpaired earlier RED run and the untested retry path.
