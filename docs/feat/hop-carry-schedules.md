# feat/hop-carry-schedules — schedules and auto-accept move with the session

> **Status:** implementation (APPROVED — owner delegated, 2026-12-15)
> **Branch:** `feat/hop-carry-schedules`
> **Size:** M · **Blast:** load-bearing (the session hand-over between writer classes, AGENTS §7 persistence; the on-disk ownership marker; protocol) · **Suited:** strong executor + mandatory fresh-context Review
> **Changelog:** `changelog.d/hop-carry-schedules.changed.md`

## Context

*— claude-opus-5-5, 2026-12-15*

Moving a session between the laptop worker and the project's daemon
(`/remote-control` and back, `docs/feat/remote-access-ra3.md`) **refuses** when
a scheduled wake (`schedule_create` / `/schedule`) is armed, and the session
lands with auto-accept **off**. Neither was asked of the owner (unowned-decisions
audit #18). Owner decision 2026-12-15 («ok procedi»): **reverse both — schedules
and auto-accept move with the session.** This reverses RA3 **D8/D9**
(`remote-access-ra3.md:141-142`, «never cross: refused both ways») and **D10**
(`:143`, «off both ways»; design 9 at `:126`).

Evidence (current code):
- laptop → daemon refuses: `packages/cli/src/session-hop.ts:481-483`
  (`busy.schedules > 0` → «a scheduled wake is armed — the daemon would not get it»).
- daemon → laptop refuses: `packages/daemon/src/session-release.ts:38`
  (`schedules > 0` → `ReleaseRefused{schedules}`), raised at
  `packages/daemon/src/session-host.ts:1723-1726`.
- auto-accept off after laptop → daemon: the adopt restores the record built
  from the laptop's file, which has no auto-accept («D8: no auto-accept comes
  back on», `session-host.ts:1555-1557`); daemon → laptop: the worker opens the
  released file with `openSeeded(stored.record, {claim:true})`
  (`session-hop.ts:625`), no auto-accept either. The TUI no longer clears it
  itself (`packages/tui/src/useHop.ts:320-322`, OD5), so the loss is purely the
  hand-over's.

Out of scope: pods (they never schedule, `docs/feat/cron-tool.md` D1) and the
pod hops (`commitHop`'s `dispose` path for workloads).

**Repro** (executor: run on current `main` before any edit, paste output here):
`bun test packages/cli/test/remote-control-hop.test.ts -t "schedul"` — the
existing case at `remote-control-hop.test.ts:586` (`own: { schedules: 1 }`)
pins the refusal; `bun test packages/daemon/test/session-release.test.ts` pins
`["schedules", { schedules: 1 }]` (`:29`). Both green today = the capability is
missing.

## Implementation

*— claude-opus-5-5, 2026-12-15*

### Load-bearing assumption

**The hand-over already has ONE durable commit record per direction, and it is
the ownership marker** — so a carry written INTO that record moves exactly when
ownership moves, never apart from it:
- laptop → daemon: the laptop writes the `host: "daemon"` marker under the
  session's lock (`session-log-store.ts:447-463`, `handToDaemon`); the daemon's
  claim reads that marker and writes its OWN unit from the loaded record in one
  store write (`session-persister.ts:546-563`:
  `store.claim(id, loaded.marker, encodeSidecar(sidecarOf(loaded.record)))`).
  `sidecarOf` already serialises `schedules` and `autoAccept`
  (`daemon-state-file.ts:220-262`, fields at `:196`, `:204`). So: put the carry
  in the daemon marker, merge it into `loaded.record` before the claim, and the
  claim IS the carry's commit.
- daemon → laptop: `persister.release` writes the log tail AND the
  `host: "laptop"` marker as ONE unit, «the marker is its commit (D4)»
  (`session-persister.ts:268-303`); the marker already carries an optional
  `title` (`:294-299`). So: put the carry in that marker.
- Both markers are re-readable after a lost answer: that is exactly what the
  hop already does (`session-hop.ts:617-628`, `ownerOf`; `adoptFailed`
  `:528-561`).

Why not the RPC payload alone: the adopt deliberately reads nothing from params
(«the FILE is the truth», `session-host.ts:1422-1423`, protocol
`session.ts:2087-2096`), and a carry that rides only the release ANSWER is lost
when the answer is lost while the release landed (`session-hop.ts:612-630`:
`who === "laptop"` → continue) — that is «on neither».

### Preconditions

- A schedule is a plain record: `ScheduledJob` (`core/src/schedule.ts:135-163`)
  with `nextAt`, `fires`, `failures`, `expiresAt`, `target?.workflow`, `last?`.
- A host re-arms a restored table at construction, catch-up ONCE for an overdue
  slot: `hosted-session.ts:1676-1685` (`this.scheduleTable = restored?.schedules`,
  then `armSchedules()`), rule in `core/src/schedule.ts:548` (`scheduleStep`,
  header `:16`: «catch-up ONCE»); cron-tool «Missed fires» (`cron-tool.md:254`).
- Restored auto-accept: `hosted-session.ts:1603` (`restored?.autoAccept === true`).
- Auto-accept is daemon-side, shared state for BOTH sources: the worker
  (`cli/src/worker.ts:237` `sharedAutoAccept: true`) and the host daemon
  (`hop-targets.ts:415`); `OpenResult.autoAccept` present ⇔ the daemon shares it
  (`protocol/src/session.ts:2116-2124`). It is a boolean, no scope/rules
  (`hosted-session.ts:4776-4795`); the browser `AutoRule`s (`:413`) are config,
  not session state, and do not move.
- A worker-only seed field has a precedent: `OpenParams.apps`, «only the
  in-process worker takes them» (`session.ts:2076-2080`).
- The ownership marker is v6 `OwnerMarker` (`daemon-state-file.ts:148-155`),
  classified by ONE function on both sides (`session-owner.ts:32-48`); an
  unparseable file → `unknown` → nobody writes (`:38-42`).
- A closed session's timer is never re-armed (`hosted-session.ts:5903`), and
  release closes it (`session-host.ts:1735-1737`, `hosted.archive`).
- Fired turns are not owner turns, so carrying auto-accept does not make the
  daemon auto-approve a scheduled turn's tools (`hosted-session.ts:5147`:
  `ownerTurns.has(active)`): no §7 trust rule is weakened.

### Design

**D1. Carry shape (one type, both directions).** `HandoverCarry =
{ schedules?: ScheduledJob[]; autoAccept?: true }`, empty = `{}`. Validated with
the existing `parseScheduleRecords` (`daemon/src/schedules-view.ts:174`, the
sidecar's own validator and caps) wherever it is read.

**D2. Marker v9.** `OwnerMarker` gains optional `carry`. A marker with a
non-empty carry is written at a NEW `DAEMON_STATE_VERSION_OWNER_CARRY = 9`; an
empty carry stays v6 byte-identical (the split pattern of `sidecarOf`,
`daemon-state-file.ts:229-246`). An older build reads v9 as `unknown` → refuses
every write, files untouched (§7 on-disk rule) — honest, never a half-load.

**D3. Hold on the source worker** (new method `session/hold
{sessionId, on: boolean}` → `HandoverCarry` when `on`, `{}` when off). `on`:
disarm the schedule timer (table kept, no fire, no new arm until `off`) and
answer the table + auto-accept AS OF the hold. `off`: re-arm with
`armSchedules()` (an overdue slot → catch-up ONCE). Answered by any
`SessionHost`; used only on the worker. A hold of a session that is closed or
absent → `UnknownSession`.

**D4. Laptop → daemon (`toDaemon`), ordering:**
1. build target; `freeze` (unchanged, `session-hop.ts:455`).
2. **`hold on`** → `carry` (from here the worker never fires).
3. `ownUse` (unchanged, AFTER the hold so no fire slips between); delete the
   `schedules > 0` refusal (`:481-483`). `running`/`jobs` refusals stay.
4. `owner.handToDaemon(uid, carry)` → marker `host:"daemon"` + carry (v9 iff non-empty).
5. `adopt` → daemon `persister.adopt` merges `marker.carry` into the record
   (`schedules`, `autoAccept`) BEFORE `store.claim` — the claim writes them in
   the unit (commit); `restore(record)` arms them with the SAME `nextAt`.
6. commit (unchanged) disposes the worker — its held table dies with it.
Every path that leaves the session on the laptop (`failed()` after step 2,
`staysHere` in `adoptFailed`) sends **`hold off`** first.

**D5. Daemon → laptop (`fromDaemon`), ordering:**
1. build target (worker).
2. `releaseOwn` → daemon closes the session (timer disarmed) and writes ONE unit:
   log tail + `host:"laptop"` marker **with carry** (`record.schedules`,
   `record.autoAccept`). Remove the `schedules` reason from `releaseRefusal`
   and from `ReleaseRefusedReason` (pre-public breaking, D8).
3. On success OR on a lost answer whose `ownerOf` is `laptop`: read the carry
   from the marker (`HopOwner.ownerOf` → returns `{owner, carry}`; one re-read).
4. `openSeeded(stored.record, {claim:true, carry})` → `OpenParams.autoAccept`
   (exists) + new `OpenParams.schedules`, honoured only by a create on the
   worker (like `apps`); the worker's `restored.schedules` arms them, same
   `nextAt`.
5. Confirm: the opened session's auto-accept (`OpenResult.autoAccept`) equals
   the carry's; else a note «auto-accept could not move — it is off».
The laptop marker's carry is read ONLY by step 3 of the hop that wrote it;
every later marker write (`handToDaemon`, `takeBack`) replaces it, so a stale
carry is inert.

**D6. Auto-accept confirm both ways.** After adopt / open, compare
`controller`'s shared auto-accept snapshot with the carry; a mismatch keeps the
target's value (off) and appends a note to the `moved` line. A target that
cannot share it (`OpenResult.autoAccept` absent) → off + note.

**D7. Catch-up rule (stated).** The target re-arms with the carried `nextAt`.
A slot that passed during the hop is overdue: it fires at the target's first
idle check, ONCE, and the next slot is computed from now (`scheduleStep`,
`core/src/schedule.ts:548`; `cron-tool.md:254-259`) — exactly a daemon restart's
rule. The held source never fires it.

**D8. Protocol.** New: `ScheduledJobSchema`, `HandoverCarrySchema`,
`Method.Hold` (`session/hold`), `OpenParams.schedules`; removed:
`ReleaseRefusedReason "schedules"`; changed meaning: a release / a daemon
transition no longer refuses armed schedules. A mixed pair would silently drop
`schedules` (strip schema) → **`protocol.d/hop-carry-schedules.md`** (bump at
merge). No new session-log entry type.

#### Orchestrator decisions

- **OD1 — carrier = the ownership marker (D2), not the RPC payload alone.**
  Recommended: it is the hand-over's existing commit record, so lost answers and
  a daemon crash converge from disk. Rejected: params/answer only (lost on a lost
  release answer — «neither»); a log entry (forbidden by the brief).
- **OD2 — source stops firing by HOLD (pause), not delete.** Recommended: a
  failed hop un-holds the same in-memory table, nothing to rebuild. Rejected:
  cancel-then-recreate (a crash between = neither).
- **OD3 — the laptop marker's carry is consumed only by the hop**, not by a
  later `--resume`. Recommended: matches cron-tool's «the worker never
  persists» — a laptop crash mid-hop kills the target worker, which loses its
  wakes exactly as a TUI exit does today. Rejected: resume-time consumption (a
  new laptop-store write path + resurrection of stale wakes).
- **OD4 — remove `ReleaseRefusedReason "schedules"`** (pre-public: no shim).

No choice weakens a §7 trust rule (pods excluded; the daemon already trusts the
laptop's handed-over file; fired turns stay non-owner, `hosted-session.ts:5147`).

### Files

1. `packages/protocol/src/session.ts` — `ScheduledJobSchema`,
   `HandoverCarrySchema`, `HoldParams/Result`, `OpenParams.schedules`; drop
   `"schedules"` from `ReleaseRefusedReason` / `RELEASE_REFUSED_REASONS`
   (`:2560-2584`). `methods.ts` — `Hold`. `protocol.d/hop-carry-schedules.md`.
2. `packages/daemon/src/daemon-state-file.ts` — marker `carry`, v9, parse +
   encode (`encodeOwnerMarker` `:463`); `session-owner.ts` unchanged (it
   classifies via `parseStateFile`).
3. `packages/daemon/src/session-persister.ts` — `adopt` merges the carry (`:546`);
   `release` writes it (`:294`).
4. `packages/daemon/src/session-release.ts` — drop the schedules reason (`:38`, `:49`).
5. `packages/daemon/src/hosted-session.ts` — `hold(on)`; `session-host.ts` —
   route `session/hold`; created worker session takes `OpenParams.schedules`
   as `restored.schedules`.
6. `packages/daemon/src/session-log-store.ts` — `handToDaemon(id, carry)` (`:459`);
   marker read returns the carry.
7. `packages/client/src/remote-client.ts` — `hold()`, `openSeeded` passes `schedules`.
8. `packages/cli/src/local-runtime.ts` — `hold` on `LocalRuntime` (`:211` area);
   `openSeeded` carry.
9. `packages/cli/src/session-hop.ts` — D4/D5/D6; `HopOwner.handToDaemon(uid,
   carry)`, `ownerOf` → `{owner, carry}`.
10. `docs/feat/remote-access-ra3.md` — mark D8 (schedules part), D9, D10 and
    design 9 «reversed by `docs/feat/hop-carry-schedules.md`».
11. `changelog.d/hop-carry-schedules.changed.md`.

### Failure modes

| Step / fault | Converges to |
|---|---|
| hold fails / no answer (→D4) | refuse «can't hold the scheduled wakes»; `hold off` best-effort; nothing flipped; worker armed |
| `ownUse` busy/unknown after hold | `hold off`, refuse (as today) — worker armed, catch-up once if a slot passed |
| `handToDaemon` refused | `hold off`, refuse; no marker written |
| adopt answer lost, `takeBack` wins | `hold off`; laptop marker; daemon never claimed ⇒ only the worker (exactly once) |
| adopt answer lost, daemon claimed | retried adopt attaches the live session (idempotent, `session-host.ts:1430`); worker disposed ⇒ only the daemon |
| neither copy can say | worker sealed+disposed; the `host:"daemon"` marker still CARRIES the table ⇒ a later `tentacle attach` adopt arms it on the daemon (never lost, never both: the worker is gone) |
| laptop crash after hold, before flip | worker dies with its wakes — today's TUI-exit rule (cron-tool: the worker never persists) |
| laptop crash after flip | marker carries the table ⇒ next adopt arms it on the daemon |
| daemon crash before the claim write | marker still `host:"daemon"`+carry ⇒ take-back or later adopt as above |
| daemon crash after the claim write | its unit holds the schedules ⇒ reload re-arms, catch-up once |
| release refused (turn/queued/attached/…) | nothing changed, daemon armed |
| release write fails | `session-host.ts:1740-1752`: record restored on the daemon, still armed |
| release answer lost, `ownerOf` laptop | carry read from the marker ⇒ worker arms it |
| release answer lost, `ownerOf` daemon/unknown | «stays there», daemon armed (its unit) |
| daemon crash after release write | laptop marker has the carry ⇒ step D5.3 reads it |
| laptop open fails after release (`backOnDisk`) | session on laptop disk; wakes lost like a TUI exit (OD3) — notice names it: «its scheduled wakes did not move» |
| carry fails validation on read | adopt refused `InvalidParams` (daemon side; marker untouched → take-back) / laptop: open WITHOUT them + note — never a half table |
| auto-accept not honoured | target off + note (D6) |
| version skew | `VersionMismatch` at `initialize` (D8 bump); an older build reading a v9 marker → `unknown`, writes nothing |

Never both: the source is held (D4) or closed (D5) **before** the record that
moves ownership is written, and only the owner of that record arms.

### Tests

Red before green: each test below fails on current `main` (the refusal, or off).
- `packages/cli/test/remote-control-hop.test.ts`: replace the `schedules: 1`
  refusal (`:586`) by **hop with an armed recurring wake → moved; the daemon's
  `session/list` shows 1 schedule with the SAME `nextAt`; advance the injected
  clock past `nextAt` → the fire runs on the daemon, the worker's `ownUse`
  shows none and no worker turn**. Back again: same on the worker.
- **Lost adopt answer** (fake drops the adopt's response): take-back wins →
  worker still armed, daemon none; daemon-claimed variant → daemon armed,
  worker disposed; count across both = exactly 1 (mutation: skip `hold off` → red).
- **Lost release answer**, `ownerOf` laptop → carry read from the marker, worker armed.
- `daemon/test/release-adopt.test.ts`: marker carry merged into the claimed unit
  (read the sidecar: `schedules`, `autoAccept`); v6 byte-identical when empty;
  v9 unknown to the classifier of an older version list (mutation: write v6
  with carry → red).
- `daemon/test/session-release.test.ts:29`: the schedules case now `null`.
- **Auto-accept**: on before → on after, both directions; a target answering
  without `autoAccept` → off + note.
- Overdue slot during the hop → exactly one catch-up fire on the target
  (mutation: re-arm from the old slot → red).
- **Journey (AGENTS §8):** *the owner arms a recurring wake in the TUI (worker),
  runs `/remote-control`, and the phone attached to the daemon sees the wake's
  turn run there at the same time*. Real `SessionHost` daemon + persister rig, TUI
  runtime and a fake phone client with its real `initialize` capabilities on a
  real `Connection`; injected clock; asserts the phone receives the fired turn
  (`scheduled_fire` row + turn end) and the laptop worker none. Crosses: the
  single broker (fired turn's asks), auto-accept (carried, still non-owner for
  fired turns), persistence ownership (marker/claim), forward compat (bump).

## Execution

*— claude-opus-5-5, 2026-12-15*

As built, in dependency order (protocol → daemon → client → cli → docs/tests).

**The carry, end to end.** `ScheduledJobSchema`/`HandoverCarry` + `session/hold`
(`HoldParams`/`HoldResult`) and `OpenParams.schedules` in the protocol;
`ReleaseRefusedReason` loses `schedules`; the daemon state file goes to v9
(`OwnerMarker.carry` + `MARKER_CARRY_KEYS`, an empty carry still encoded exactly
as v6); the persister merges the marker's carry into the claimed sidecar on
`adopt` and writes it on `release`; `HostedSession.hold/seedSchedules` pause and
re-arm the table as of the hold; `session-hop` does D4 (hold, then `ownUse`),
D5 (`staysHere`/adopt-failure hold off) and D6 (the note when the target cannot
share auto-accept). `LogSessionStore.handToDaemon(id, carry)` /
`hopOwner(id) → {owner, carry}` and `RemoteClient.holdSession` /
`openSession{schedules}` carry it; `LocalRuntime.hold` + `openSeeded{claim,carry}`.

**One production fix outside the files list** (approved shape, needed for D6 both
ways): `packages/client/src/remote-session.ts` `seedAutoAccept` gated on
`this.autoAccept.shared()` — the daemon's FIRST snapshot — which a hop's fresh
target has not sent yet, so the seed was silently dropped. It now gates on
`this.client.sharedAutoAccept` (the TRUST bit), with the reason in a comment.

**Drift from Implementation:** `HoldResultSchema` is GONE — the JSON-schema
exporter refuses two exported names for one schema object
(`schema exported under two names: HandoverCarry and HoldResult`), so `HoldResult`
is a TYPE alias of `HandoverCarry` and `methods.ts` registers `HandoverCarrySchema`
as the result. No wire change. Also: `hop-plan.ts`'s `ownUidVerdict` still counts a
TARGET copy's armed wakes as "in use" — that is the "someone is using it" rule for
a copy we would have to close, not the source-side refusal D3 reverses. Left as is.

### Slices

1. **D3–D6 on the facade — DONE.** `packages/cli/test/remote-control-hop.test.ts`,
   describe «D4/D5 the wakes and the auto-accept travel WITH the session», 7 rows:
   an armed recurring wake moves at the SAME `nextAt` and fires on the daemon, then
   again on the worker after the hop back; a lost adopt answer + a taken-back file →
   the worker keeps its wakes exactly once; a lost adopt answer the daemon CLAIMED →
   the daemon keeps them, the worker none; a lost release answer → the carry is read
   off the marker and the worker arms the SAME slot; auto-accept on → on both ways;
   a target that cannot share it → off + `auto-accept could not move — it is off`;
   an overdue slot catches up ONCE on the target, then again ONCE back home. The rig
   gained `SchedSeam` (one clock + timers a test never runs), `shares`/`initialTrust`
   /`localTrust`, `firedIn(seen)`, and the T4(b) «armed wake → refused» row was
   removed with the behaviour it pinned. `rig` bug found and fixed while writing it:
   the default owner dropped the carry (`handToDaemon(uid)`), now `(uid, carry)`.
2. **The marker carries it — DONE.** `packages/daemon/test/release-adopt.test.ts`,
   describe «T7 the hand-over carry», 4 rows: the marker's carry merged into the
   CLAIMED sidecar (schedules + autoAccept, armed at the same slot); a release writes
   it into the laptop v9 marker and an empty carry stays a plain v6; pure rules
   (empty carry byte-identical to v6, v6+carry refused, v9-with-empty-carry refused,
   v9 unknown to an older build's 8-key list — pinned via a v10 refusal).
3. **The journey (AGENTS §8) — DONE.** `remote-control-hop.test.ts`, describe «J1
   core journey»: the owner arms a recurring wake in the TUI (the worker), runs
   `/remote-control`, and a PHONE — a real `RpcPeer` on a real `Connection`, its real
   `initialize` capabilities — attaches to the daemon and sees the wake's turn start
   and end there. Asserted: `turn_start` prompt `[scheduled sc-1 · every 10m · fire
   1] check CI` with `schedule {id, spec, fire:1, at: slot}` then `turn_end` for the
   same turn; the laptop worker's model saw nothing; `hosted.autoAccept === true`
   (carried) yet `desktopAuto(wakeTurnId) === false` while the phone's OWN prompt in
   the same session gets `true` (so the cross-cutter is proved both ways); one file,
   no aside. The verdict is read IN FLIGHT by the daemon's model, which waits for the
   phone to name the turn (`untilAsync`, never a sleep).
4. **`protocol.json` — DONE, regenerated** with `bun run schema:export` (never
   hand-edited): +167 lines. Two protocol tests were updated with it: the R4 reason
   list (`schedules` gone) and two new JSON-schema fixture sets (`session~1hold`
   params/result, `open{schedules,autoAccept}`).
5. **RA3 reversed — DONE.** `docs/feat/remote-access-ra3.md`: design 9, D8's
   `schedules` term, D9 and D10 marked reversed by this doc, each saying what now
   happens instead.
6. **Changelog — DONE.** `changelog.d/hop-carry-schedules.changed.md`, one bullet.

### Mutations (each RED before green, then reverted)

| Slice | Mutation | Where it went red |
|---|---|---|
| 1 | `staysHere` without its `hold off` | the taken-back row's slot never fires (timeout) |
| 1 | `adopt` merges `carrying(record, undefined)` | the claimed-side row arms no table |
| 1 | `release` marker without `carryOf(record)` | the lost-answer row comes back empty |
| 1 | `hold(true)` answering `{}` | the same-slot row: no table on the daemon |
| 1 | `restore`/`seedSchedules` re-basing `nextAt` off `now` | the overdue row (both directions) |
| 2 | `adopt` skips the merge | A7 |
| 2 | `release` writes no carry | R7 |
| 2 | `encodeOwnerMarker` stamping v9 always | C1 |
| 3 | `hold(true)` answering `{}` | J1, `daemon?.autoAccept` line |
| 3 | `hold` carrying no `schedules` | J1, the armed-table line |
| 3 | the fire's `turn_start` loses its `schedule` ref | J1, `start.schedule` |
| 3 | `desktopAuto` dropping the `ownerTurns` test | J1, `witness.desktop` `[false…]` |

### Gate (per-slice files, not the whole repo — AGENTS §4 forbids the full run here)

- `bun run schema:export` → `wrote packages/protocol/schema/protocol.json` (+167).
- `bun test packages/protocol/test` → **735 pass / 0 fail**.
- `bun test packages/daemon/test/release-adopt.test.ts packages/daemon/test/session-release.test.ts` → **24 pass / 0 fail**.
- `bun test packages/cli/test/remote-control-hop.test.ts` → **31 pass / 0 fail**.
- `bun test packages/cli/test/resume-hosted.test.ts` → **9 pass / 0 fail**.
- `bunx biome check --write` on all 22 changed TS/JSON files → clean (0 errors, 0 warnings).
- `bunx tsc --noEmit -p packages/{client,daemon,cli}` → **0 errors in the files this task touched**. Pre-existing baseline noise remains elsewhere (missing `@tentacle/browser`/`@tentacle/config` module types, `RoutingAutoAccept.current`, the TUI's implicit `any`s); `bun test packages/client/test` likewise reports 3 `apps/mobile` `Cannot find module '@tentacle/core'` errors, which are outside CI's install (`--filter '!@tentacle/mobile'`).

**Unverified by the agent (honest line):** the AGENTS §10 live use — one real
`/remote-control` on the owner's device with a real armed wake and a phone
watching it fire — plus the owner's full `bun run check`; and this carries the
table between the laptop and a `serve` daemon only (a pod keeps nothing, by
design).

### Fix round 1

*— claude-opus-5-5, 2026-12-15*

1. **MEDIUM (Review 1) — FIXED.** `OpenParams.schedules` is the worker's seed
   only, and validated. `SessionHostOptions.acceptsSchedulesSeed` (a TRUST bit
   next to `acceptsAppsSeed`, set by `cli/src/worker.ts:253` alone) gates it; a
   `serve` daemon and every other host ignore the param
   (`session-host.ts:536`, `:1582-1594`). Before anything is created, the table goes
   through `parseScheduleRecords(..., {workflowTargets: true, limits})`
   (`schedules-view.ts:174-186`, `:219-224`, `:263-265` — the new optional
   `limits` refuses more than `maxJobs` jobs and an `every` faster than
   `minIntervalMs`; the host's own `schedules.*` limits, defaults otherwise);
   `null` → `InvalidParams`, no session (`session-host.ts:1587-1593`). Pinned
   by `daemon/test/schedules.test.ts` «a hopped-in table is the WORKER's seed,
   validated»: a plain daemon arms no table (was armed), the worker arms the
   carried slot, and an unprefixed id / a duplicate id / `intervalMs: 1000` /
   11 jobs are each `InvalidParams` with nothing created.
2. **MEDIUM (Review 2) — FIXED.** `hold(false)`'s re-arm is pinned by the
   TIMER, not by `held`: `remote-control-hop.test.ts`'s `SchedSeam` now tracks
   LIVE timers (`clearTimeout` removes one) and `fire()` runs them as the event
   loop would; the take-back row asserts `liveTimers() === 1` after the failed
   hop and fires that timer (`:844-845`). The rig's worker stand-ins
   (`oldDaemon`, `localDaemon`) declare `acceptsSchedulesSeed` as the real
   worker does — without it the fix-1 gate made the hop-back rows red, which is
   the gate working, not a regression.

Mutations (each RED, then reverted; tree clean):
- hold(false) without `armSchedules()` → the take-back row, `liveTimers` (1 ≠ 0).
- the seed ungated (`params.schedules !== undefined`) → the plain-daemon row.
- the seed without `parseScheduleRecords` → the invalid-table row.
- the seed's `limits` arg dropped → the same invalid-table row (caps/interval).

Gate here (narrow files only, AGENTS §4): `daemon/test/{schedules,release-adopt,
session-release,session-owner}.test.ts` → 74 pass / 0 fail;
`cli/test/{remote-control-hop,resume-hosted,apps-resume,local-runtime}.test.ts`
→ 124 pass / 0 fail; `protocol/test/json-schema.test.ts` → 22 pass / 0 fail;
`bunx biome check` on the 5 changed TS files → clean; `tsc --noEmit -p
packages/{daemon,cli}` → 0 errors in touched files (pre-existing baseline
noise elsewhere unchanged). The orchestrator runs the full `bun run check`.

## Review

**Verdict: REQUEST-CHANGES.**

1. **MEDIUM — `OpenParams.schedules` is honoured by every host, unvalidated**
   (`packages/daemon/src/session-host.ts:1598-1603`). Plan D5.4 says «honoured
   only by a create on the worker (like `apps`)»; the code has no
   `acceptsAppsSeed`-style gate and skips `parseScheduleRecords` (the marker path
   uses it). Scenario: any client of `tentacle daemon` (phone/web) opens a new
   session with 1000 `every` jobs of `intervalMs: 1` → bypasses
   `SCHEDULE_MAX_JOBS` (10) and `SCHEDULE_MIN_INTERVAL_MS` (60 s), duplicate/
   unprefixed ids accepted → fired turns on the owner's model key at every idle
   check. Fix: gate to the worker host + validate (ids, caps) at the seed.
2. **MEDIUM — `hold off` re-arm is not pinned** (`packages/daemon/src/hosted-session.ts:5712`).
   Mutation: drop `this.armSchedules()` in `hold(false)` → all of
   `remote-control-hop.test.ts` + `packages/daemon/test` stay green (2594 pass).
   The «take-back» test (`remote-control-hop.test.ts:823-824`) calls
   `worker.checkSchedules()` by hand, so it proves `held = false`, not that the
   timer is armed again; a failed hop could leave the worker's wakes silent until
   the next turn end. Drive the timer (`sched` seam) instead of the direct call.

Gate: touched files 263 pass / 0 fail (9 files); `bun run lint` clean;
`bun run typecheck` clean; full `bun run check` not run here. Mutation above
reverted, tree byte-identical (`git status` clean). Attacks tried with nothing
found: privacy scan of the diff (no host/user/IP/key path); v9 marker
classification (v6 with `carry` refused, empty v9 refused); lost release answer
→ carry re-read from the marker; protocol note present, `PROTOCOL_VERSION`
untouched. Reviewer is the same model family as the planner (fresh context only).

*— claude-opus-5-5, 2026-12-15*

### Round 2

**Verdict: APPROVE.** Both round-1 findings fixed (`db8bd4230`).

1. Seed gate + validation (`session-host.ts:1583-1594`, `schedules-view.ts`):
   mutation «ungated `params.schedules`» → red (daemon-ignores test); mutation
   «caps off» (`maxJobs`+1000, interval floor 0) → red (InvalidParams test). Reverted.
2. Re-arm pinned (`remote-control-hop.test.ts:841-845`, timer-driven `SchedSeam`):
   mutation «drop `armSchedules()` in `hold(false)`» → red. Reverted.

Gate: daemon + protocol + touched cli tests 3365 pass / 0 fail; `bun run lint`
clean; `bun run typecheck` clean. Tree byte-identical after mutations. No new
finding on the round-2 diff.

*— claude-opus-5-5, 2026-12-15*
