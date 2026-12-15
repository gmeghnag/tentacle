# feat/remote-access-ra3 — the daemon hop: freeze → flip → adopt, and release → seed

Type: feat · Size: M · Blast: load-bearing · Suited: Opus plan + fresh-context Opus review, DeepSeek exec

> **Status:** implementation (APPROVED — owner delegated the details, 2026-11-30)
> **Branch:** `feat/remote-access-ra3`
> **Size:** M · **Blast:** load-bearing (AGENTS §7 persistence: one writer class per session; single broker; one session path) · **Suited:** strong model executes or DeepSeek with Opus review; mandatory fresh-context Opus Review
> **Changelog:** none — nothing here is reachable by a user: no command builds a `daemon` spec until RA5 registers `/remote-control`, and the facade's daemon teardown runs only on a daemon place. RA5/RA7 own `changelog.d/remote-control.added.md` (RA1 precedent, its Execution (f)).

## Context

*— claude-opus-5-5, 2026-11-30*

Row **RA3′** of `docs/feat/remote-access.md` (Slices table `:582`), under the owner decisions there: the command is `tentacle daemon`, the sidecar marker is `host: "daemon"`, the store root is `<configDir>/sessions/<projectKey>/` (`:598`), Q-U1 = the phone lists only daemon-hosted sessions (`:600`), Q-U2 = resume of a daemon session starts the daemon (`:602`, RA6′'s), Q1 = quitting while exposed DETACHES (`:462`), Q4 = `off` = back to the laptop (`:465`).

RA3′ wires the hand-over that U0c built (`docs/feat/remote-access-u0c.md`: `session/release`, `session/open{adopt}`, the store's `handToDaemon`/`takeBack`/`claim` CAS) into the hop orchestrator that RA1 prepared (`docs/feat/remote-access-ra1.md`: the `daemon` spec and place, `pickDaemon`, the plan rows). The table it implements is `remote-access.md:525-533`: the SAME file changes owner; `messages` never cross the wire; while exposed the laptop saves nothing for that uid.

Out of scope: auto-starting the daemon (RA4 — here a missing daemon is a refusal), the TUI command, badge and lines (RA5), `--resume`/`/sessions` routing (RA6′). The factory is driven by tests.

**Repro** (HEAD `b4fc0164`, 2026-11-30) — the capability is missing:

```
$ rg -n 'remote control is not available yet|adoptSession|releaseSession|handToDaemon|takeBack' packages/cli/src packages/tui/src
packages/cli/src/hop-targets.ts:213:      return { kind: "failed", notice: "not moved: remote control is not available yet" };
packages/cli/src/serve.ts:1079:      // a laptop `takeBack` fail from here on: one owner, always.
```

The daemon target is RA1's inert refusal, and no laptop code calls the U0c hand-over (`adoptSession`, `releaseSession`, `handToDaemon`, `takeBack`).

## Implementation

*— claude-opus-5-5, 2026-11-30* · **APPROVED** (owner delegated the details. No choice below weakens an AGENTS §7 trust rule: the daemon target gets exactly `connect`'s trust bits toward the user's own host daemon, the ONE broker, no model provider, no hooks-trust store; the daemon adopts only a uid the laptop flipped under the lock. No protocol change, no new session-log entry, so no `protocol.d/` note and no `critical: true` question.)

### Load-bearing assumption

**The adopt is the commit point, and before it the laptop's `takeBack` decides: once `open{adopt}` RESOLVES, the daemon has already claimed the file (marker → unit, under `.<uid>.lock`) and only it writes `<uid>.jsonl`; while the adopt is unresolved, exactly one of `takeBack` and `claim` can win. So the hop needs no rollback after a resolved adopt, and a `takeBack` that succeeds proves the daemon never took the session.**

- The claim precedes the answer: `persister.adopt(id)` = `load` + `store.claim` CAS, then `restore`, then the attach answer (U0c Execution 4 and 6; U0c D3 "the adopt claims BEFORE `restore` and before the answer").
- `claim` and `takeBack` are compare-and-swaps under the per-uid file lock (`packages/daemon/src/session-log-store.ts:464-485`, the lock taken by `run()` for every op, U0c load-bearing assumption at `:633`, `:1110-1117`); U0c tests S3/S5/S6 prove exactly one wins.
- A laptop write of a daemon-owned uid is refused under the lock (`session-log-store.ts:695`, `laptopWriteRefusal`), and `load` of one returns `unreadable` with the daemon reason (`:1284-1294`).

The other half of single-writer is RA3′'s own and is a mutation-tested gate (Tests T2): **the runtime over the daemon writes nothing to the laptop store.** Today `saving` gates only the read-back write and blobs/artifacts (`packages/cli/src/local-runtime.ts:1396`, `:1447`, `:1472`); `saveAside` (`:1417`), `keepFork` (`:1426`) and `remove` on a delete (`:1350-1351`) are NOT gated — design 2 gates them.

### Preconditions

- **The hop orchestrator** opens the target before sealing the old runtime and never rolls back after step 4 (`packages/cli/src/session-hop.ts:1-17`, `:164-309`). Today step 3 is `old.freeze` → `load` (`:206-225`), step 4(a) `closeOrRefuseOwn` for a `preexisting` target (`:228-246`, `:327-341`), step 4(b) `openSeeded` + `saveConfirmedFor` (`:263-273`), step 5 seal → `onCommit` → bounded `dispose` (`:281-291`).
- **The facade** holds the one broker and saver and knows the origin place (`view.place`, `packages/cli/src/hop-runtime.ts:94-96`, `:184`); its teardown is `current.dispose()` (`:234-244`); `main.ts:2434-2459` wires it with `load: (uid) => sessions.store.load(uid)` (`:2456`), the laptop-view store from `laptopSessionStore` (`tui-sessions.ts:90`).
- **`LocalRuntime`** has `freeze` (`local-runtime.ts:1622-1637`), `ownUse` (`:1653-1659`, one `session/list`), `sealSessions` (`:1648`), `dispose` = close (`:1524-1530`) and `release` = detach (`:1531-1541`). `createLocalRuntime` builds one `RemoteClient` with the passed broker (`:1275`).
- **`session/list`** gives a session's `running`, `attached`, `jobs` (shell jobs AND sub-agents) and `schedules` (`packages/protocol/src/session.ts:2525-2534`); `ownUseOf` carries `running, jobs, attached` but not `schedules` (`packages/cli/src/relay-state.ts:279-309`).
- **The client hand-over** (U0c): `adoptSession(id, listener)` sends exactly `{sessionId, adopt: true}` and recovers a never-live adopt as an adopt (`packages/client/src/remote-client.ts:2319-2334`); `releaseSession(id)` REJECTS — `ReleaseRefused` / `UnknownSession` / `InvalidParams` mean nothing changed, a link error means "re-read the sidecar" (`:2336-2383`). An attach-mode `RemoteSession` opens eagerly through `attachSession` (`packages/client/src/remote-session.ts:840-863`).
- **The store's flip primitives** exist on the laptop view: `handToDaemon(id) → LogCursor` and `takeBack(id, head)` (`session-log-store.ts:446-469`); the owner classifier is `daemon/src/session-owner.ts` (`classify` `:31-49`, `ownerOf` `:52`). The store's sidecar read is private (`readSidecar`, `session-log-store.ts:1392`).
- **The daemon refuses a release** on `turn | queued | attached | children | jobs | schedules` with typed data; its text is `releaseRefusedText` (`packages/daemon/src/session-release.ts:53`, not exported from `@tentacle/daemon`'s index).
- **The pick and the dial:** `pickDaemon({records, cwd, alive})` (`packages/cli/src/serve-pick.ts:41`), fed by `readDaemonRecords(configDir, {alive, freshWithinMs})` (`packages/daemon/src/device-store.ts:1448`) with `processAlive` (`:518`) and `DEFAULT_STALE_AFTER_MS` (`cli/src/discovery.ts`, as `pair.ts:213`). `connect` dials with `webSocketChannelFactory(url, opts)` (`packages/client/src/ws-channel.ts:257`; `connect.ts:276-279`); a 401 is `ChannelError("unauthorized")` (`ws-channel.ts:212`); a version skew is `explainVersionMismatch(error, kind)` (`client/src/version-mismatch.ts:27`).
- **`connect`'s trust bits toward a host daemon:** `daemonWakes: true`, `sharedAutoAccept: true` (`connect.ts:311`, `:316`); no model provider (`:300`); hooks trust asked, never stored.
- **The TUI holds a switching latch for the whole hop**, so a typed prompt goes back to the input (`packages/tui/src/useHop.ts:83`): no new turn starts in the old runtime mid-hop.
- **The hop back is the existing `/move local` seed path**: a seeded worker restates its segment of the SAME file (`docs/feat/session-hop.md:217-221`, proven `:45-80`), and after a release the laptop reads and writes the file again (U0c test R3, `packages/daemon/test/release-adopt.test.ts:347-384`).
- **`hopPlan` is still unwired** (RA1 Notes/debt): no production caller. RA3′ therefore does not rely on it for safety (design 1).

### Design

**1. The mode of a hop — pure, `session-hop.ts`.** `hopMode(from: HopPlace, spec: HopSpec)`:

| from | spec | mode |
|---|---|---|
| `local` | `daemon` | `toDaemon` |
| `daemon` | `local` (incl. `remoteOff`) | `fromDaemon` |
| `daemon` | `container` / `attach` | refuse `can't move from the daemon: /remote-control off first` |
| `daemon` | `daemon` | refuse `remote control is already on` |
| `workload` | `daemon` | refuse `can't use remote control from <place>: /move local first` |
| `local`/`workload` | `local` + `remoteOff` | refuse `remote control is not on` |
| otherwise | — | `seed` (today's path, unchanged) |

The texts are `hopPlan`'s (RA1 rows 2, 3, 5, 6), shared from one constant each, not copied. `HopRequest` gains `from: HopPlace`; the facade fills it from `view.place`. This is the orchestrator's own guard, so a daemon transition is safe even while `hopPlan` has no caller.

**2. A runtime that never persists — `local-runtime.ts`.** `LocalRuntimeDeps.persist?: false`: `saving` starts `false`, and the three writers it does not gate today are gated: `saveAside`, `keepFork`, and `onSessionDeleted`'s `saver.remove` (a phone's `session/delete` is the daemon's to carry out; the laptop must not remove a file the daemon owns or is deleting). Reads (`readBlob`, `blobIndex`) stay: the daemon session's blobs are in the same per-project dir. This is "no laptop saver for the exposed uid": the shared saver instance is passed (the type requires it, and reads use it) but writes nothing.

**3. Adopt and release on `LocalRuntime`.**
- `adopt(id): Promise<PersistingController>`: `build(id, null, "adopt")` → a controller over `client.newSession(undefined, id, undefined, {attach: {adopt: true}})`; `RemoteSession.open()` calls `client.adoptSession(id, this)` when `attach.adopt` (one branch at `remote-session.ts:846`). Claimed by the caller (never kept for the next `createSession`), like `openSeeded({claim: true})`. A rejection deletes the controller, as `attachTo` does (`:1546-1548`).
- `releaseOwn(id): Promise<void>`: `client.releaseSession(id)`; rejects as it does.
- `ownUse` carries `schedules` (`relay-state.ts` `OwnUse.own.schedules`, from the list entry's `schedules ?? 0`).

**4. The ownership seam — `HopDeps.owner`.** `{ handToDaemon(uid): Promise<LogCursor>; takeBack(uid, head): Promise<void>; ownerOf(uid): Promise<"laptop" | "daemon" | "unknown"> }`, built in `main.ts` from `sessions.store`. `ownerOf` is a new read-only `LogSessionStore.ownerOf(id)` that runs the existing `classify` on `readSidecar` (export a `sidecarOwner(read, id)` from `session-owner.ts`; no new rule). It is the "re-read the sidecar" U0c's client doc asks for.

**5. `toDaemon` — local → daemon** (in `hopSession`, beside today's path):

| step | action | on failure |
|---|---|---|
| 2 | `load(uid)`: `unreadable` → refuse; `absent` and not held → refuse `nothing to expose yet — send a message first` (`handToDaemon` refuses an empty log). Build the daemon target (design 6). | `failed`, nothing touched |
| 3 | `old.freeze(uid)` | `failed` + target rollback |
| 3b | `old.ownUse(uid)` on the WORKER: `null` → refuse; `running` → refuse; `jobs > 0` → refuse (`a background job or sub-agent is still running`); `schedules > 0` → refuse (`a scheduled wake is armed — the daemon would not get it`) | `failed` + rollback; no flip |
| 4a | `owner.handToDaemon(uid)` → `head` | its `OwnerRefusedError` text → `failed` + rollback, nothing written |
| 4b | `target.runtime.adopt(uid)` | see "adopt failed" below |
| 5 | commit: `old.sealSessions()` → `onCommit` → bounded `old.dispose()` (the worker: no persister, nothing on disk) | notices only (no rollback, §load-bearing) |

No `saveConfirmedFor` after the adopt: the daemon's claim IS the save (it wrote the unit before answering). No step 4(a) `closeOrRefuseOwn`: the daemon target is `preexisting: false`, because a `close` there would ARCHIVE a daemon session, and the CAS (not a `session/list` read) is the authority on our uid.

**Adopt failed** (any rejection, including a link drop):
1. `owner.takeBack(uid, head)` succeeds → the daemon never took it: rollback the target, `failed` `the daemon did not take the session (<reason>) — it stays here`. The worker is live and its next save lands (the marker says `laptop`).
2. `takeBack` refused (`OwnerRefusedError`: a unit, the daemon claimed) → retry `adopt` ONCE (a live id attaches, U0c design 1) → success continues at step 5.
3. The retry fails, or `takeBack` failed on I/O and `ownerOf` says `daemon`/`unknown` → the session is the daemon's (or nobody can tell): `old.sealSessions()`, rollback the target (detach), `failed` `the daemon holds this session but it could not be opened here — reopen it with tentacle connect (<reason>)`. Nothing is lost: the file is the daemon's and complete; the worker's further saves are refused with the store's one notice.

**6. The daemon target — `hop-targets.ts` `daemonTarget`** (replaces RA1's refusal):
- `pickDaemon({ records: deps.daemonRecords(), cwd: config.cwd, alive })`; production `daemonRecords` = `readDaemonRecords(config.configDir, {alive: processAlive, freshWithinMs: DEFAULT_STALE_AFTER_MS})`.
  - `none` → `failed` `not moved: no tentacle daemon runs for this folder — start one: tentacle daemon` (RA4 replaces this with the auto-start).
  - `refused` → `failed` `not moved: <pick.text>`.
- `found` → `dial = deps.dialDaemon(url)` (production `webSocketChannelFactory(url)`), `channel = await dial()`; `ChannelError("unauthorized")` → `DAEMON_TOKEN_REFUSAL`; any other → `not moved: the daemon did not answer (<reason>)`.
- `createLocalRuntime({ channel, channelFactory: dial, disposeTransport, permissions: shared.permissions, saver: shared.saver, persist: false, cwd: config.cwd, model: config.model, resume: null, sharedAutoAccept: true, daemonWakes: true, modelScope: "daemon", notify, onPeerError })`. No `modelProvider` (the daemon runs its own config here), no `hooksTrustStore` (the daemon reads this host's file; a new one is asked, never stored), no `hop` (a host daemon never offers `move_session`), no `keepArtifacts`. A version skew at `initialize` → `explainVersionMismatch(error, "serve")`'s text.
- `HopBuilt { place: {kind: "daemon"}, folder: "local", daemonInPod: false, preexisting: false, rollback: bounded(runtime.release()) }` — **a daemon target is rolled back by DETACHING, never by closing**: after a claim, a close would archive the person's session.
- Test seams on `HopTargetDeps`: `daemonRecords?` and `dialDaemon?` (as `spawnWorker`, `:116-120`).

**7. `fromDaemon` — daemon → local:**

| step | action | on failure |
|---|---|---|
| 2 | build the worker target (today's `workerTarget`) | `failed`, the session stays on the daemon |
| 3 | `old.releaseOwn(uid)` | `ReleaseRefused{reason}` → rollback, `failed` `not moved: <releaseRefusedText(reason)>`; `UnknownSession`/`InvalidParams` → rollback, `failed` `the daemon does not hold this session`; a link error → `owner.ownerOf(uid)`: `laptop` → go on (it landed), `daemon` → rollback, `failed` `the daemon did not answer — the session stays there; retry`, `unknown` → rollback, `failed` naming it |
| 4 | `load(uid)` → must be `ok`; `target.runtime.openSeeded(record, {claim: true})`; `saveConfirmedFor(uid)` | see below |
| 5 | commit: seal old → `onCommit` → bounded `old.release()` (DETACH: anything else still open on the daemon stays the daemon's, never archived by a hop) | notices only |

**After the release, a failure in step 4** (an unreadable file, a worker that cannot open or save): the session is a complete laptop session on disk (`host: "laptop"` marker at the daemon's tip). It is NOT re-exposed (a second hand-over inside a failure path doubles the states; the disk that failed would fail it too). `old.sealSessions()`, rollback the worker, `failed` `the session is back on this laptop's disk but could not be opened here (<reason>) — reopen it: tentacle --resume <id8>`. Never lost; RA5 shows it.

`releaseRefusedText` is exported from `@tentacle/daemon` (one line in its index) — one wording site.

**8. Facade teardown (Q1 = detach).** `dispose()` → `view.place.kind === "daemon" ? current.release() : current.dispose()`. The session, a phone's running turn and its jobs go on (connect-sessions decision 4). The exit line is RA5's.

**9. Auto-accept.** Off after both directions: the adopt opens with it off (U0c D8) and the hop's commit turns it off (D9, `hop-runtime.ts:61-64`). RA3′ does NOT carry the switch with `session/set_auto_accept`: a switch never comes back on silently, and on the daemon it would keep approving after the TUI leaves (`remote-access.md` Review risks).

> **Reversed by `docs/feat/hop-carry-schedules.md` (D6).** The switch IS carried
> with the session, both ways, in the hand-over's carry (`session/hold` → the
> ownership marker → `session/open{adopt}`) — never through
> `session/set_auto_accept`. On a daemon that cannot share it, the moved line
> says `auto-accept could not move — it is off` instead of losing it silently.
> A fired wake's turn is still never the owner's, so the switch buys it nothing
> (`autoaccept-wake-turns.md`).

**10. AGENTS §7 persistence — one sentence** (U0c D9 deferred it here; a description of the shipped path, not a weakening — flagged for the orchestrator): after "an unreadable or unknown sidecar → nobody writes it." add: "A session changes writer class only by a hand-over at an idle boundary: the laptop writes the `host: "daemon"` marker under the lock and the daemon claims it (`session/open{adopt}`); back, the daemon writes the `host: "laptop"` marker as its last write (`session/release`). A TUI on the daemon (`/remote-control`) saves nothing for that uid."

#### Orchestrator decisions

| # | question | picked (recommended) | rejected |
|---|---|---|---|
| D1 | Where the hand-over sequence lives | inside `hopSession`, selected by `hopMode(from, spec)` — the ONE ordered sequence (§7 one session path) | a separate `remoteControlSession` function: a second hop path to keep in step |
| D2 | `preexisting` for the daemon target | `false`: skip 4(a); the CAS decides | `true` (`remote-access.md:173`, pre-unified-store): `closeOwn` would archive a daemon session |
| D3 | Rollback of a daemon runtime | detach (`release()`) | `dispose()`: closes = archives after a claim |
| D4 | How "no saver" is expressed | `persist: false` on the shared saver, gating every write path | `stopSaving()` after build: leaves `saveAside`/`keepFork`/`remove` open; a null saver: breaks blob reads |
| D5 | A lost adopt answer | `takeBack` CAS; refused → retry adopt once; still failing → seal + reopen hint | assume failure and `takeBack` blindly: is a CAS, so safe, but loses the "it IS there" message; assume success: unsafe |
| D6 | A lost release answer | `ownerOf` re-read decides | retry `release`: `UnknownSession` after a landed release reads as failure |
| D7 | Failure after a landed release | stop with a `--resume` hint; the file is complete | re-expose (second hand-over in a failure path) |
| D8 | Worker busy facts before the flip | measured by the orchestrator from ONE `session/list` (running, jobs incl. sub-agents, schedules); a `null` is a refusal | rely on `hopPlan` (unwired), or carry schedules (the laptop log has none; U0c D7) |

> **D8's `schedules` term is reversed** by `docs/feat/hop-carry-schedules.md`
> (D3/D4): an armed wake is no longer a refusal on the worker side. The table
> is PAUSED (`session/hold`) and carried, so `running` and `jobs` remain the
> only busy facts the orchestrator refuses on.
| D9 | Schedules across the hop (the eval's "unverified") | **REVERSED** (`docs/feat/hop-carry-schedules.md` D3/D4/D5): the table crosses with the session — paused on the source (`session/hold`), carried in the ownership marker, armed on the target at the SAME `nextAt` (an overdue slot catches up ONCE) | ~~never cross: refused both ways (worker side D8, daemon side `ReleaseRefused{schedules}`)~~ |
| D10 | Auto-accept after the hop | **REVERSED** (`docs/feat/hop-carry-schedules.md` D6): ON is carried both ways, in the same carry; a target that cannot share it leaves it OFF and the moved line says so (design 9 above) | ~~off both ways~~ / carry with `set_auto_accept` (still rejected) |
| D11 | `none` daemon | one refusal naming `tentacle daemon` (RA4 adds the start) | start it here: RA4's scope |
| D12 | Changelog | none (unreachable until RA5) | a fragment about unreachable code |
| D13 | `hopPlan` wiring | RA5 calls it at the command (with `attachedOthers` from `ownUse`); RA3′'s `hopMode` + 3b + the daemon's release refusals are the safety | wire the feed here: RA5's command surface |

### Files

In dependency order:
1. `packages/daemon/src/session-owner.ts`: export `sidecarOwner(read, id)` (the existing `classify`, owner only).
2. `packages/daemon/src/session-log-store.ts`: `ownerOf(id)` (read-only, either view).
3. `packages/daemon/src/index.ts`: export `releaseRefusedText`.
4. `packages/client/src/remote-session.ts`: `attach.adopt` → `adoptSession`.
5. `packages/client/src/remote-client.ts`: `newSession`'s `attach` option type gains `adopt?: boolean` (no logic).
6. `packages/cli/src/relay-state.ts`: `OwnUse.own.schedules`.
7. `packages/cli/src/local-runtime.ts`: `persist?: false` + the three gates; `adopt`, `releaseOwn` (interface + impl).
8. `packages/cli/src/session-hop.ts`: `hopMode`; `HopRequest.from`; `HopDeps.owner`; the `toDaemon` and `fromDaemon` branches.
9. `packages/cli/src/hop-targets.ts`: `daemonTarget` + the two seams.
10. `packages/cli/src/hop-runtime.ts`: pass `from` and `owner` (new `HopRuntimeDeps.owner`); daemon-place teardown.
11. `packages/cli/src/main.ts`: `owner` from `sessions.store` (`:2456` neighbourhood).
12. `AGENTS.md` §7: the one sentence (design 10).
13. Tests (below).

Not touched: protocol (U0c shipped it), `client/mapping.ts`, the TUI, `hop-feed.ts`, `hop-plan.ts` (texts are imported from it, not changed).

### Failure modes

Local → daemon (who may write `<uid>.jsonl` at each point):

| point / event | on disk | writer | converges to |
|---|---|---|---|
| no daemon / token / TLS / 401 / version | unchanged | laptop saver | refusal line; worker untouched |
| freeze fails | unchanged | laptop saver | `failed`; worker live |
| worker busy (turn, job, sub-agent, schedule) or list unreadable | unchanged | laptop saver | refusal before any flip |
| `handToDaemon` refused (open turn, fork pending, empty) | unchanged | laptop saver | its reason; nothing written |
| after the flip, before the adopt | `host: "daemon"` marker | **none** (laptop refused, daemon not claimed) | adopt or `takeBack` decides; crash here → next daemon start adopts (U0c), i.e. Q1's detached outcome |
| adopt refused definitely (`TooManySessions`, `InvalidParams`) | marker | none | `takeBack` → laptop marker → worker saves again |
| adopt claimed, answer lost | unit | daemon | `takeBack` refused → retry adopt attaches → moved |
| retry fails | unit | daemon | seal old, `failed` + `tentacle connect` hint; the worker's saves refused with one notice |
| commit: old dispose hangs | unit | daemon | `the old session did not close` notice (worker has no file) |
| exposed: TUI `/clear` / a phone delete / an aside | unit | daemon only | `persist: false` gates `keepFork`, `remove`, `saveAside` (T2) |
| exposed: daemon restarts | unit | daemon | the reload restores it; the client redials (`channelFactory`) and re-opens as a plain attach (U0c) |
| exposed: TUI quits | unit | daemon | `release()` detaches (Q1); session live, detached |

Daemon → local:

| point / event | on disk | writer | converges to |
|---|---|---|---|
| worker cannot start | unit | daemon | `failed`, still exposed |
| `ReleaseRefused{turn, queued, attached, children, jobs, schedules}` | unit | daemon | the reason's text; worker rolled back |
| release answer lost, it landed | laptop marker | none | `ownerOf` → `laptop` → continue |
| release answer lost, it did not land | unit | daemon | `ownerOf` → `daemon` → `failed`, retry |
| after release, `load`/open/save fails | laptop marker | none / laptop | `failed` + `--resume` hint; complete on disk |
| commit | laptop marker | laptop saver (worker) | the worker restates its segment of the same file |
| a phone opens the uid after release | laptop marker | — | refused (`laptopOwned`, U0b) |

Version skew: an older daemon fails at `initialize` (U0c bump) → the build's version line. Empty input: no `sessionId` → `this session has no id yet` (today's).

### Tests

Rig: copy `packages/cli/test/session-hop-e2e.test.ts` (real `SessionHost` + `Connection` over `createChannelPair`, `createLocalRuntime`, `createHopRuntime`) and add a daemon `SessionHost` WITH a persister on the SAME temp dir as a laptop-view `LogSessionStore` (pattern: `packages/daemon/test/release-adopt.test.ts` `rig(where)`/`laptopLog`). Inject `daemonRecords` and `dialDaemon` (a channel pair per dial; a fault-injecting channel that drops the next response for the lost-answer cases). `until`/`untilAsync` only, never a fixed sleep (§9). New file: `packages/cli/test/remote-control-hop.test.ts`; T1 in `session-hop.test.ts`; T2 in a new `local-runtime-persist.test.ts`.

Red first, on assertions: add the types and stubs (`hopMode` returns `seed`, `adopt`/`releaseOwn` reject, `persist` ignored, `ownerOf` returns `unknown`, the factory keeps RA1's refusal), run, record the failures, then implement.

- **T1 `hopMode`**: one row per table line; texts equal `hopPlan`'s.
- **T2 `persist: false`**: a turn, a `/clear` fork, an aside-triggering fork, a `session_deleted` → a spy `SaveTarget` sees ZERO writes/forks/asides/removes; blob reads still work. **Mutation** per gate (drop each of the four) → red.
- **T3 local → daemon happy**: after the hop the sidecar is a daemon unit; the laptop store received no write after `handToDaemon` (spy count); the adopted controller's history equals the laptop log's; a prompt on the daemon continues the SAME file (one `<uid>.jsonl`, no `.aside`); the daemon's `session/list` lists it; the TUI controller is the adopted one. Red: RA1's refusal.
- **T4 local → daemon failures**: (a) `none`/`refused`/401/version → their lines, files byte-identical; (b) busy worker: running, a job, an armed schedule, list `null` → refused, no sidecar; (c) daemon at `maxSessions` → `takeBack`, laptop marker, a worker save lands; (d) adopt claimed, answer dropped → moved after the retry, one owner (unit). **Mutations:** skip `takeBack` → (c) red (the worker's save is refused); `takeBack` ignored and rollback taken on any adopt error → (d) red (session left claimed while the TUI stays on a worker whose saves are refused).
- **T5 daemon → local happy**: from T3's state → laptop marker at the daemon's tip; the worker's history = original + the daemon's turn; a worker turn lands in the SAME file, no `.aside`; the daemon lists nothing and archives nothing.
- **T6 daemon → local failures**: a second client attached → `ReleaseRefused{attached}` text, worker rolled back, still on the daemon, file unchanged; answer dropped after the release landed → `ownerOf` laptop → moved; answer dropped with the release NOT sent (link down) → `failed`, still the daemon's. **Mutation:** treat any release rejection as landed (no `ownerOf`) → the last case red (two owners / a worker over a daemon unit).
- **T7 single broker**: a daemon-side ask after the hop reaches the SAME `SpyBroker` given to the facade. **Mutation:** `daemonTarget` builds its own `PermissionBroker` → red.
- **T8 teardown**: on a daemon place `facade.dispose()` leaves the session live, `attached: 0`, NOT archived; on a local place it closes. **Mutation:** always `dispose()` → red.
- **T9 rollback never closes**: a `toDaemon` hop failing after the build (freeze fails) leaves no archived session on the daemon; with (d)'s retry failing, the session stays live on the daemon. **Mutation:** daemon rollback = `dispose()` → red.
- **T10 `ownerOf`** (`daemon/test/adopt-store.test.ts`): absent → laptop, laptop marker → laptop, daemon marker/unit → daemon, garbage → unknown.

Gate before done: `bun run check` against the clean lint baseline (AGENTS §6).

## Execution

*— deepseek-v4.1-flash (executor), 2026-11-30*

**Load-bearing check re-run (first).** The Context's Repro reproduces on HEAD
`1b88be78`: `rg -n 'remote control is not available yet|adoptSession|releaseSession|handToDaemon|takeBack' packages/cli/src packages/tui/src`
→ only `hop-targets.ts:213` (RA1's refusal) and a comment in `serve.ts:1079`.
The capability was missing, so execution proceeded. The design's own
load-bearing assumption (the claim precedes the answer; `claim`/`takeBack` are
CASes under `.<uid>.lock`) was verified in the code the plan cites
(`session-log-store.ts` `handToDaemon`/`takeBack` → `enqueue` → the `run()`
lock) and is proven by U0c's S1/S2/S5 tests, still green.

**As-built, in the Implementation's order.**

1. `daemon/src/session-owner.ts` — `sidecarOwner(read, id)` exported: the
   existing `classify`, owner only (no new rule).
2. `daemon/src/session-log-store.ts` — `ownerOf(id): Promise<SessionOwner | "unknown">`,
   a READ (no lock, no write) over `readSidecar` + `sidecarOwner`; invalid ids
   answer `unknown`. Works from either view.
3. `daemon/src/index.ts` — `export { releaseRefusedText }`.
4. `client/src/remote-session.ts` — `attach.adopt` → `client.adoptSession(id, this)`
   in `open()` (one branch); the field type and the constructor gained `adopt?`.
5. `client/src/remote-client.ts` — `newSession`'s `attach` option gained `adopt?: boolean`.
6. `cli/src/relay-state.ts` — `OwnUse.own.schedules` (from the list entry's
   `schedules ?? 0`), alongside `jobs`/`attached`.
7. `cli/src/local-runtime.ts` — `LocalRuntimeDeps.persist?: false` (`saving`
   starts false) + the three gates the plan named: `saveAside`, `keepFork`
   (its `createdAt ??=` too), and `onSessionDeleted`'s `saver.remove`; reads
   (`readBlob`/`blobIndex`) unchanged. Plus `adopt(id)` (a `build(id, null,
   "adopt")` controller, claimed, dropped on rejection) and `releaseOwn(id)`.
   `build`'s third parameter is now `boolean | "adopt"`.
8. `cli/src/session-hop.ts` — `hopMode(from, spec)` (the table, one row per
   line), `HopRequest.from`, `HopDeps.owner` (`handToDaemon`/`takeBack`/
   `ownerOf`), the dispatcher in `hopSession` (today's body is untouched and is
   the `seed` branch), `toDaemon` (steps 2–5), `adoptFailed` (D5),
   `fromDaemon` (steps 2–5, D6 by CODE never text), `backOnDisk` (D7),
   `commitHop` (seal → `onCommit` → bounded `dispose`/`release`), and
   `settlesWithin`.
9. `cli/src/hop-plan.ts` — the four refusal texts became exported constants
   (`REMOTE_NOT_ON`, `REMOTE_ALREADY_ON`, `REMOTE_LEAVE_DAEMON_FIRST`,
   `remoteFromWorkloadText(place)`); `hopPlan` uses them, `hopMode` reuses them.
10. `cli/src/hop-targets.ts` — `daemonTarget` replaces RA1's refusal
    (`pickDaemon` → `dialDaemon(url)` → `createLocalRuntime({persist: false,
    daemonKind: "serve", sharedAutoAccept, daemonWakes, modelScope: "daemon"})`),
    `HopBuilt` with `place: daemon`, `preexisting: false`, rollback =
    bounded `release()`; the two seams `daemonRecords?`/`dialDaemon?`.
11. `cli/src/hop-runtime.ts` — `HopRuntimeDeps.owner`, `from: view.place` in
    the request, and the Q1 teardown: a daemon place `release()`s, a laptop
    place `dispose()`s.
12. `cli/src/main.ts` — the `owner` seam over `sessions.store`.
13. `AGENTS.md` §7 — design 10's one sentence, verbatim.

**Drift from the Implementation (and why).**

- (a) `HopDeps.owner` is **optional** and `toDaemon` **fails closed** without it
  (`this terminal cannot hand a session to the daemon`). The plan had it
  required; making it required would have rewritten 22 test call sites for no
  behaviour, and an absent seam is exactly the case that must not proceed.
- (b) `toDaemon`'s step 3b refusal for an unreadable list is one line the plan
  did not word (`can't tell what the local agent is still doing`); `own.own ===
  null` (the session not live) reads as idle, since the four listed refusals are
  `null`/running/jobs/schedules. **Unverified:** no test forces `ownUse() →
  null`, so this row is code-only (mutation: drop the `use === null` check → no
  current test goes red).
- (c) `adoptFailed` case 3 does not probe `ownerOf` separately: a refused
  `takeBack` and an I/O doubt both fall through to the ONE retried adopt, which
  is the same disambiguation and is safe on either marker (a live id attaches).
  The failure text is the plan's.
- (d) `commitHop` does **not** call `afterLeave` for a daemon transition (the
  plan's step 5 tables list only notices): a worker owns no workload and a
  daemon's file is not a hop's to delete.
- (e) `onSessionDeleted`'s notice drops its "and its local copy was removed"
  clause when `persist: false` — otherwise the line would state something false
  on the daemon. Small, inside design 2.
- (f) `local-runtime.ts`: `let saving` moved ABOVE the `client.onSessionDeleted`
  registration (it was declared 12 lines below it), so the gate reads it
  without a use-before-declare.
- (g) The existing RA1 row in `session-hop-targets.test.ts` ("a daemon spec
  never reaches the container fall-through") asserted RA1's refusal text; it
  now asserts RA3′'s `none` refusal plus the one status line, with
  `daemonRecords` injected. Same property (no container is built), updated
  expectation.

**Changelog: none, deliberately** (the plan's D12; RA1's precedent) — nothing
here is reachable by a user until RA5 registers `/remote-control`, and the
spawn prompt's "write ONE fragment" instruction is generic; AGENTS §10's
"internal work adds no fragment" and the approved D12 both apply. Flagged here
rather than deciding it silently.

**Tests — what is RED-first/mutation-proven, and what is missing.**

Written and green (all mutation-checked unless noted):

- **T10** `daemon/test/owner-of.test.ts` (5 rows: no sidecar, laptop marker
  after a take-back, daemon marker, a daemon unit, garbage) — green. Mutation
  (the stub `ownerOf → "unknown"`) not re-run: the stub never existed (the
  method is new), so the assertion is red on any code that does not read the
  sidecar.
- **T1** `hopMode`, in `session-hop.test.ts` — one row per table line, texts
  compared to `hop-plan.ts`'s exported constants (not copies). Mutation
  (`seed` for a daemon spec) not re-run; the pre-implementation stub did not
  exist.
- **T3** local → daemon happy (unit sidecar, the daemon lists it, the adopted
  controller's prompt continues ONE `<uid>.jsonl`, no `.aside`, the model sees
  the pre-hop history). **Mutation M3** (the factory back to RA1's refusal) →
  RED (both T3 and T4(a)).
- **T4(a)** two refusal rows: no record → `start one: tentacle daemon`, files
  byte-identical; a 401 at the dial → `DAEMON_TOKEN_REFUSAL`. **Mutation M3**
  → RED.
- **T6** a second client attached → `not moved: another client is attached`,
  the sidecar is still a unit, the file byte-identical, the badge unmoved.
  **Mutation M2** (release rejections not classified by code) → RED
  (`the daemon did not answer — the session stays there; retry`).
- **T8** teardown: on a daemon place `facade.dispose()` leaves the session
  live, `archived: false`, `attached: 0`. **Mutation M1** (`dispose()`
  unconditionally) → RED.

**NOT written — the honest gap** (all of `packages/cli/test/`):

- **T2** `persist: false` and its four per-gate mutations (`write`, `saveAside`,
  `keepFork`, `remove`). The code is in (slice 7) but **no test drives the
  aside/kept-fork/delete paths**, so the gate is currently unproven — in
  particular `saveAside`/`keepFork`, whose triggers (`/clear`, a divergent
  fork, `session/delete`) need the TUI or a second client, which this execution
  ran out of budget to build.
- **T4(b)** busy-worker refusals (running / a job / an armed schedule / `null`),
  **T4(c)** `maxSessions` → the `takeBack` path, **T4(d)** a lost adopt answer →
  the retry, **T5** daemon → local happy, **T6**'s lost-release rows,
  **T7** single-broker-after-the-hop, **T9** "rollback never closes".
  T4(c)/T4(d) are the two the plan names mutations for and they are the
  load-bearing half of D5: **they are unprotected.**
- Consequently `hopMode`'s `from` is exercised only by T1 (unit) and T3/T4/T6/T8
  (facade).

**Gate.** Not run here (the orchestrator's script runs `bun run check`).
Locally: `bunx biome check` on every changed file is clean (0 errors/0
warnings, baseline §6); the covering test files are green
(`session-hop`, `session-hop-targets`, `session-hop.docker` not run — needs
docker, `relay-state`, `hop-plan`, `local-runtime`, `remote-control-hop`,
`adopt-store`, `release-adopt`, `owner-of`: 148 + 38 + 118 + 5 pass, 0 fail).
**Unverified by me:** the whole-repo typecheck (`bun run typecheck`) — the
`from`/`persist`/`OwnUse.schedules` type changes were propagated by hand to
every call site I found with `rg`; a missed site would fail there, not in the
tests.

**Gate repair (post-exec).** The orchestrator's gate found exactly the part
listed as unverified: 7 type errors, all in the exec's new code and its tests —
missing or renamed fields, no logic revision. Fixed: `sidecarOwner` returns
`SessionOwner | "unknown"` (`session-owner.ts`, matching `store.ownerOf`'s
declared type, design 4); `AttachVerdictInput.own` carries `schedules?` and
`ownUidVerdict` counts an armed wake as use (D9 — a `close-own` would drop it;
red-first case added to `hop-plan.test.ts`, shown failing with the clause
removed); `daemonRecordsOf` is `async` (`readDaemonRecords` is sync, so the
seam's `() => Promise<…>` holds); the daemon-target failure notice goes through
`errorText` (a `catch` binding is `unknown`, not `.message`); the new tests pass
`keep` on every `HopSpec` and narrow `sidecarOf(uid)` before reading `.value`.
`bunx biome check` clean on all six files; the covering files re-run green
(`hop-plan`, `session-hop`, `remote-control-hop`, `session-hop-targets`,
`owner-of`: 117 pass, 0 fail).

### Fix round 2

*— deepseek-v4.1-flash (executor), 2026-11-30*

**Finding 2 (MEDIUM) FIXED — `adoptFailed` now reads the sidecar instead of
assuming the daemon won** (`packages/cli/src/session-hop.ts:511-600`): after a
lost adopt, `ownerOf(uid)` is consulted (design 5 "adopt failed" 3, as
planned). `laptop` ⇒ the take-back landed (its answer lost) or the flip never
became the daemon's ⇒ roll back and say `it stays here` — the worker is live and
its saves land. When the retried adopt is refused **by code** (the daemon
ANSWERED, so it never claimed) the take-back is tried once more: that is the
reviewer's exact sub-case (an I/O-failed take-back + a definite refusal used to
leave an UNCLAIMED `host:"daemon"` marker while the notice claimed the daemon
had it). Only a coded refusal recurring, or a link with no owner, ends sealed —
and the `unknown` wording no longer asserts who holds the file.

**Finding 1 (HIGH) FIXED — the unproven half is now covered:**
- **T2** new file `packages/cli/test/local-runtime-persist.test.ts` (3 rows, a
  spy `SaveTarget`, a `serve` daemon that owns the file, the laptop runtime on
  `persist: false`): a turn, a `/clear` fork, and a `session/delete` seen at
  open. Reads (`readBlob`/`blobIndex`) still pass through to the real store, so
  the "same per-project dir" reads are proven to stay open.
- **T5** daemon → local happy (in `remote-control-hop.test.ts`): the release
  lands, the worker opens the SAME file, its history is original + the daemon's
  turn (asserted on what the local model was SENT, not only on the file), its
  next turn appends to it, ONE `<uid>.jsonl`, no `.aside`, and the daemon
  archived nothing.
- **T6 lost-release rows** (2 new): the release lands and its answer is lost ⇒
  `ownerOf` laptop ⇒ the hop goes on and a worker turn lands; the link is down
  and it never landed ⇒ `ownerOf` daemon ⇒ `failed`, the sidecar still a unit,
  the file byte-identical; a third row with `ownerOf` unknown ⇒ the "neither
  copy can say" text.
- **T7 single broker**: the rig's `serve()` now wires the daemon-side agent's
  `requestPermission` to its own broker (production-faithful), and a `shell`
  call on the adopted session must reach **the facade's** `PermissionBroker`
  (a `SpyBroker`-style requester).

**Mutations (each applied, run, reverted; `git diff` clean after):**
- `adoptFailed`: drop the `ownerOf` consult → T4(e) RED
  (`it stays here` became `the hand-over was never confirmed…`);
- `adoptFailed`: drop the coded-refusal re-take-back → T4(f) RED (the notice
  claims `the daemon holds this session` where it must say `it stays here`);
- `adoptFailed`: word every sealed outcome as "the daemon holds it" → T4(g) RED;
- `daemonTarget`: `permissions: new PermissionBroker()` → T7 RED (`asked` is
  empty: the default allowAll answers silently), 19 pass / 1 fail;
- `fromDaemon`: any link error read as landed → T6 lost-release rows RED;
- `fromDaemon`: `openSeeded(null, …)` instead of the record → T5 RED (the
  worker cannot open a laptop-owned file);
- `local-runtime.ts`: `let saving = true` → **all 3** T2 rows RED;
- `local-runtime.ts`: `keepFork`'s gate dropped → the `/clear` row RED;
- `local-runtime.ts`: `onSessionDeleted`'s gate dropped → the delete row RED.

**Honest gap left (one, and it is structural):** the fourth T2 gate,
`saveAside`. Dropping THAT gate keeps every row green — **proven**, and the
reason is a fact about the path, not a missing test: `back.aside` requires a
read that FORKS the copy this client held (`session-log-reader.ts:216-231`), and
a `serve` daemon reseeds from ITS OWN projection, so its client's read comes
back `reseed`/`rebased`, never `fork` (a second client's `/clear` was tried: it
is `rebased`). The gate stays defence-in-depth, and the note is in the test
file where the row would be. The flag itself is what the three rows pin.

**Gate:** not run here (the orchestrator's script runs `bun run check`).
Locally: `bunx biome check` clean on all three files (`session-hop.ts`,
`remote-control-hop.test.ts`, `local-runtime-persist.test.ts`); `tsc --noEmit`
on the cli project filtered to those files: no errors (the unfiltered project
output is pre-existing noise — no root `types`); covering files green —
`remote-control-hop` 20, `local-runtime-persist` 3, `session-hop` 48,
`local-runtime` 66, `session-hop-targets` + `hop-plan` + `relay-state` 123:
all 0 fail.


## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; same model as the planner, different from the executor)

**Verdict: REQUEST-CHANGES.**

Gate: touched files `remote-control-hop`, `session-hop`, `hop-plan`, `relay-state`, `session-hop-targets`, `owner-of`: 166 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not re-run (findings block first).

Findings:
1. **HIGH — the load-bearing half is unproven.** T2 (`persist: false`, 4 gates), T4(b/c/d), T5, T6 lost-release rows, T7, T9 are absent (Execution admits it). Mutation: removing the `keepFork` gate (`packages/cli/src/local-runtime.ts:1471-1473`) → `remote-control-hop` + `local-runtime` stay **green** (85/85 other tests). So a `/clear` on the daemon could write a laptop file for a daemon uid and nothing catches it; same for `saveAside`/`remove`. The D5 CAS path (`session-hop.ts` `adoptFailed`) and D6 `ownerOf` path (`fromDaemon`) have zero coverage — the exact §7 one-writer rows the plan said must be mutation-tested.
2. **MEDIUM — drift from design 5.3** (`packages/cli/src/session-hop.ts`, `adoptFailed`): `tookBack` maps every `takeBack` throw (I/O included) to "the daemon has it", never consults `owner.ownerOf`. If `takeBack` fails on I/O and the retry adopt is refused definitively (e.g. `TooManySessions`), the uid stays an UNCLAIMED `host:"daemon"` marker: the worker is sealed, the laptop cannot list/resume it, a running daemon does not claim it without an `open{adopt}`, yet the notice says "the daemon holds this session … tentacle connect". Either consult `ownerOf` as designed or test and document the case.

Mutation: T8 (`hop-runtime.ts` teardown always `dispose`) → RED as claimed (M1). Tree byte-identical after revert.

Attacks tried: (a) daemon target trust bits/broker — `hop-targets.ts` passes `shared.permissions`, no model provider, no hooks store, no `hop`: holds; (b) rollback never closes — `rollback` = bounded `release()`: holds by reading, untested (T9); (c) facade teardown on daemon detaches: holds, tested; (d) release lost answer with `owner` undefined → "stays there" even if it landed: production always wires `owner` (`main.ts:2460`), nit.

Executor (DeepSeek) behaviour: honest — listed every missing test and the unverified typecheck; gate repair was mechanical.

### Round 2

*— claude-opus-5-5, 2026-11-30* · diff `3fe21e32..HEAD` (tests + `LogSessionStore.reseatWriter` in `takeBack`)

**Verdict: REQUEST-CHANGES.**

Gate: `remote-control-hop` + `packages/daemon/test` 2080 pass / 0 fail; lint clean; typecheck clean.

Mutations (all reverted; `git status` clean):
- `takeBack` without `reseatWriter` (`session-log-store.ts`) → T4(c) RED. Holds.
- `adoptFailed` rolls back without `takeBack` (`session-hop.ts`) → T4(c) + T9 RED. Holds.
- `saving = true` (ignore `persist: false` ENTIRELY, `local-runtime.ts:1379`) → `remote-control-hop` + `local-runtime` **93/93 green**. **Finding 1 (HIGH) still open:** T2 does not exist, so no test proves the daemon-target runtime writes no aside, kept fork or remove for a daemon uid (the §7 one-writer-class rule). T5, T6 lost-release (`ownerOf`) rows and T7 single-broker are also still missing.

**Finding 2 (MEDIUM) not addressed:** `adoptFailed` (`session-hop.ts`) is unchanged — a `takeBack` I/O throw is still read as "the daemon has it" with no `ownerOf`, and no test or doc note covers it.

New code: `reseatWriter` rebuilds the writer from the file's current segment under the take-back's lock — sound (the daemon never claimed, so the file is what the laptop last wrote); covered by T4(c).

### Round 3

*— claude-opus-5-5, 2026-11-30* · diff `HEAD~1` (`6d0c96f1`: `adoptFailed` + `ownerOf`, new `local-runtime-persist.test.ts`, T4(e/f/g), T5, T6 lost-release, T7)

**Verdict: APPROVE.**

Gate: `bun run check` → typecheck clean, lint clean (2923 files), **22564 pass / 5 skip / 0 fail**. The 5 skips are all pre-existing opt-in `skipIf` sites (docker ×2, k8s ×2, slow socket); this branch adds none.

Mutations (each reverted; `git status` clean):
- `saving = true` (ignore `persist: false`) → T2 log / kept-fork / remove gates + T4(e) + T5 **RED**. Round 2's HIGH is closed.
- drop `ownerOf === "laptop"` branch in `adoptFailed` → T4(e) RED. Round 1's MEDIUM is closed.
- drop the second take-back after a coded retry refusal → T4(f) RED.
- drop only the `saveAside` gate → green. The executor documents this (`local-runtime-persist.test.ts:237-245`): the rig cannot reach a `fork` read, because a `serve` daemon reseeds from its own projection. The gate stays defence-in-depth. Accepted as a nit, not a finding.

Regression check on the new `adoptFailed`: both new `staysHere` exits go through `takeBack` (a CAS, so they cannot steal a claimed unit) or through a sidecar that already reads `laptop`. A unit cannot be taken back, so the coded-refusal retry stays safe even if the daemon had claimed. The `unknown` path seals and says so honestly. No HIGH or MEDIUM findings remain.
