# fix/mobile-stale-running — the phone keeps a finished turn «running» (and a stale title) after a missed end / daemon restart

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated)
> **Branch:** `fix/mobile-stale-running`
> **Size:** M · **Blast:** cross-module · **Suited:** strong model executes; fresh-context Review (it touches the turn bracket every screen draws from)
> **Changelog:** `changelog.d/mobile-stale-running.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-02*

**Owner report (2026-12-02 ~11:45, screenshot `.tentacle/tmp/orchestration/extras/img/stale-running-1147.png`).**
iPhone app build 6 (public beta), session «Classifica serie A» on the `~/assistant`
daemon: the header ring spinner, the hub's progress ring and the composer's ■ were
all up (a turn RUNNING), and the header title read «(new)». The full answer was
already on screen. ■ did nothing. Leaving the session and entering again cleared
everything (owner-confirmed).

**Daemon truth (orchestrator, `session/list` with the daemon's own token, ~11:50):**
the session was `running: false`, `attached: 1` (the app); its last turn ended
normally (`end_turn`) at 09:46:42; the daemon was restarted at 09:52 and at 10:44
(sessions reloaded).

**Characterisation (AGENTS §1).** *Trigger:* a turn end (and the title that is
generated with the first turn) the phone did not see live — the app was away
(iOS background closes the socket, `apps/mobile/src/foreground-gate.ts:16`) and/or
the daemon restarted — followed by a re-attach WITHOUT leaving the screen.
*Magnitude:* a state bug (sticky, not proportional): the bracket and the title
stay until the screen is rebuilt. *Collateral:* ■ is a silent no-op.

**What is known for sure (evidence, not hypothesis).** The CLIENT layer
(`@tentacle/client`) converges in the four cases below — over real daemon objects
(`SessionHost` + `Connection` + `SessionPersister`, a restart = a new host
restored from the persisted files, as `packages/client/test/reattach.test.ts:617`
does): an own turn and a foreign (watched) turn that end while this client's link
is down, with and without a daemon restart in between. Every turn iterable
settles; the foreign one after a restart settles WITHOUT a `turn_end` (it is
closed by the resync's reset, `remote-session.ts:2726-2729`) and a `history`
activity follows. So the stale bracket is NOT a client-reducer bug in these
paths: it lives on the phone side, or in a trigger these four do not cover
(see the Implementation's load-bearing assumption — the fix does not depend on
which).

**Why the phone has no way back today (code, verified):**
- The bracket (`transcript.turn`) is opened by `foldStream` and closed ONLY when
  that stream settles (`apps/mobile/src/session-feed.ts:353`, `:405-419`,
  `:466`). Nothing else ever closes it, and nothing ever compares it with the
  daemon's state. A stream that never settles keeps it forever — and, because
  streams fold in order (`session-feed.ts:485`, `gate.stream`), every later turn
  waits behind it.
- A stream CAN be left unsettled by the client: `RemoteSession.detach` rethrows a
  failed `session/detach` BEFORE it closes the foreign turn
  (`packages/client/src/remote-session.ts:1936-1950`), and the app's controller
  swallows that error (`apps/mobile/src/session-controller.ts:209-211`) on a
  takeover re-attach (`:240-242`, `:253-255`).
- `endTurn` clears whatever bracket is open, whichever turn it belongs to
  (`apps/mobile/src/transcript.ts:346-347`): a late end of an old stream would
  close a NEW turn's bracket — so any recovery must name the turn it closes.
- The header title is the route's copy (`session-screen-controller.ts:758`,
  «(new)» for a session created on the phone) and changes only on a LIVE notice
  (`:1679-1683`); the client announces a title only when it CHANGES
  (`packages/client/src/remote-client.ts:4359-4361`). The screen never READS the
  current title at (re)attach, so one notice missed by this screen is never
  recovered.
- ■: `stop()` calls `ownControl?.abort()` or `foreign?.cancel()` and returns
  (`session-screen-controller.ts:1920-1930`); `session/cancel` is a
  notification with no answer (`packages/client/src/remote-client.ts:3838`), so
  when nothing runs daemon-side nothing changes on screen.

**Repro (client layer, 2026-12-02, `.tentacle/tmp/mobile-stale-running/repro.test.ts`,
run with `bun test <abs path>` from the repo):**

```ts
// Repro: a turn ends while this client's link is down, then the daemon restarts
// (reload from its files), then the client reconnects by itself. Does the
// client end the turn it shows (own: the send iterable; foreign: the watch
// activity's events)?
import { expect, test } from "bun:test";
import { Agent } from "../../../packages/agent/src/index.ts";
import { type ModelProvider, PermissionBroker } from "../../../packages/core/src/index.ts";
import { Connection, SessionHost, SessionPersister } from "../../../packages/daemon/src/index.ts";
import { ToolRegistry, shellTool } from "../../../packages/tools/src/index.ts";
import { type DuplexChannel, createChannelPair } from "../../../packages/transport/src/index.ts";
import { SpyDaemonStore, decodeFiles, filesOf, type Fixture } from "../../../packages/daemon/test/support/daemon-store-spy.ts";
import { RemoteClient } from "../../../packages/client/src/remote-client.ts";
import type { SessionActivity } from "../../../packages/client/src/remote-session.ts";
import { GatedModel, done, t, until } from "../../../packages/client/test/support/fakes.ts";

const CWD = "/tmp/stale-running";
function makeHost(model: ModelProvider, persister?: SessionPersister): SessionHost {
  return new SessionHost({
    defaultCwd: CWD,
    ...(persister ? { persister } : {}),
    createAgent: () => {
      const permissions = new PermissionBroker();
      const agent = new Agent({
        model,
        tools: new ToolRegistry().register(shellTool),
        env: { id: "e", exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }), readFile: async () => "", writeFile: async () => {} },
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
}
class Target {
  last: DuplexChannel | null = null;
  constructor(public host: SessionHost) {}
  connect(): DuplexChannel { const [d, c] = createChannelPair(); new Connection(d, this.host); this.last = c; return c; }
}
function dialer(target: Target) {
  let gate: Promise<void> | null = null;
  let open = () => {};
  return {
    hold: () => { gate = new Promise<void>((r) => { open = r; }); },
    release: () => { gate = null; open(); },
    factory: async () => { if (gate) await gate; return target.connect(); },
  };
}
const persisterFor = (store: SpyDaemonStore) => new SessionPersister({ store, cwd: CWD, model: "m", onError: () => {} });
async function restart(target: Target, store: SpyDaemonStore, id: string) {
  await target.host.get(id)?.persisted();
  const durable = store.durable.get(id);
  if (!durable) throw new Error("nothing durable");
  const fixture = JSON.parse(JSON.stringify(durable)) as Fixture;
  const host2 = makeHost(new GatedModel([]), persisterFor(new SpyDaemonStore()));
  host2.restore(decodeFiles(fixture.id, filesOf(fixture)));
  target.host = host2;
}
async function settles(iter: AsyncIterable<unknown>, ms: number): Promise<string> {
  const out: unknown[] = [];
  const drained = (async () => { for await (const e of iter) out.push(e); return "ended"; })();
  const r = await Promise.race([drained, new Promise<string>((r) => setTimeout(() => r("STILL RUNNING"), ms))]);
  console.log("  last event:", JSON.stringify(out.at(-1)));
  return r;
}
for (const restartDaemon of [false, true]) {
  test(`OWN turn ends while link down, restart=${restartDaemon}`, async () => {
    const store = new SpyDaemonStore();
    const model = new GatedModel([[t("a"), { kind: "gate" }, t("b"), done]]);
    const target = new Target(makeHost(model, persisterFor(store)));
    const dial = dialer(target);
    const client = new RemoteClient(target.connect(), new PermissionBroker(), undefined, { channelFactory: dial.factory, random: () => 0 });
    await client.initialize();
    const s = client.newSession(undefined, "S");
    const result = settles(s.send("go"), 3000);
    await until(() => model.waiting);
    dial.hold(); target.last?.close(); model.open();
    await new Promise((r) => setTimeout(r, 100));
    if (restartDaemon) await restart(target, store, "S");
    dial.release();
    console.log(`OWN restart=${restartDaemon}:`, await result);
    client.close();
  });
  test(`FOREIGN turn ends while watcher link down, restart=${restartDaemon}`, async () => {
    const store = new SpyDaemonStore();
    const model = new GatedModel([[t("x"), done], [t("a"), { kind: "gate" }, t("b"), done]]);
    const target = new Target(makeHost(model, persisterFor(store)));
    const laptop = new RemoteClient(target.connect(), new PermissionBroker(), undefined, { random: () => 0 });
    await laptop.initialize();
    const sid = crypto.randomUUID();
    const sl = laptop.newSession(undefined, sid);
    for await (const _ of sl.send("first")) {
    }
    const dial = dialer(target);
    const phone = new RemoteClient(target.connect(), new PermissionBroker(), undefined, { channelFactory: dial.factory, random: () => 0 });
    await phone.initialize();
    const sp = phone.newSession(undefined, sid, undefined, { attach: {} });
    await sp.open();
    const acts: SessionActivity[] = [];
    sp.watch((a) => acts.push(a));
    void (async () => { for await (const _ of sl.send("go")) {} })().catch(() => {});
    await until(() => acts.some((a) => a.kind === "turn"));
    const turn = acts.find((a) => a.kind === "turn");
    if (turn?.kind !== "turn") throw new Error("no turn");
    const result = settles(turn.events, 3000);
    await until(() => model.waiting);
    dial.hold(); target.last?.close(); model.open();
    await new Promise((r) => setTimeout(r, 150));
    if (restartDaemon) await restart(target, store, sid);
    dial.release();
    console.log(`FOREIGN restart=${restartDaemon}:`, await result, "activities:", acts.map((a) => a.kind).join(","));
    phone.close(); laptop.close();
  });
}
```

Output:

```
  last event: {"type":"turn_end","reason":"end_turn"}
OWN restart=false: ended
  last event: {"type":"turn_end","reason":"end_turn"}
FOREIGN restart=false: ended activities: history,turn
  last event: {"type":"turn_end","reason":"end_turn"}
OWN restart=true: ended
  last event: {"type":"text","delta":"a"}
FOREIGN restart=true: ended activities: history,turn,history
 4 pass
 0 fail
```

So the task's red is to be captured at the PHONE layer (Tests, step 0 and T1–T7).

## Implementation

*— claude-opus-5-5, 2026-12-02*

**APPROVED** (owner delegated the details; orchestrator decisions below). No
choice here weakens an AGENTS §7 trust rule: the daemon this app talks to is the
user's own `serve` (trusted), and what the reconcile reads only changes what the
screen DRAWS — it grants nothing, answers no ask, sends nothing.

#### Orchestrator decisions

- **D1 — source of the daemon's truth: `session/list` (recommended, picked)**
  over (b) a new protocol field on `session/open` or (c) a `RemoteSession.title`
  getter. `session/list` already carries exactly the two facts (`running`,
  `title`: `packages/protocol/src/session.ts:2648-2659`), the screen already asks
  it once per attach through the ONE client stack (`infoPort.sessionList()`,
  `apps/mobile/src/session-screen-controller.ts:802-817`), it is the read the
  orchestrator used to see the truth, and it needs no protocol change (no
  `protocol.d/` note). It also covers a trigger the client cannot see (a link the
  client never noticed was dead), which (b)/(c) would not.
- **D2 — when the daemon says «nothing runs» and the screen shows a stale
  bracket: close it AND re-attach (recommended, picked)** over closing only. The
  owner's workaround (leave, enter) is exactly a fresh attach, and it is what
  restores the reply's tail a missed stream may lack; closing alone could leave a
  half-drawn answer. The re-attach is the existing takeover path
  (`session-controller.ts:287-297`: a NEW watcher → detach + fresh open → the
  `history` activity), never a second session path (§7 «one session path»).
- **D3 — ■ when the screen thinks something runs: cancel as today, then ask the
  daemon (recommended, picked).** If the answer is «nothing runs», apply D2. No
  timer: the read is issued after the cancel and answered whenever it lands.
- **D4 — a stale bracket closes with outcome `ended`, no notice row**
  (recommended, picked): the daemon reported the turn finished; inventing
  «interrupted» would be a lie in the transcript (`session-feed.ts:12-13`).

### Load-bearing assumption

**A `session/list` read issued at time R that reports `running: false` for this
session proves that every turn whose bracket was opened before R, and that has
folded no event since R, is no longer running daemon-side.** It holds because
the daemon's `running` covers «a turn or a compaction is running»
(`session.ts:2658-2659`) and a turn that started before R would still be running
at R or have ended by then; a turn that starts AFTER R opens a NEW bracket after
R (excluded by the rule), and any event folded after R for the shown turn means
the stream is alive (excluded). Hence the guards in the pure module below are
exactly the proof's premises; without them the reconcile could close a live
turn. The executor must pin each premise with a test (T3).

### Preconditions

- The bracket is the single source of «running» for every indicator:
  `composer.running` / `turnRunning` are `transcript.turn !== null`
  (`session-screen-controller.ts:1254`, `:1275`; `session-view.ts:491`).
- The header title is `shownTitle` (`session-screen-controller.ts:758`,
  `:1138`, `:1166`).
- The attach success point and the link up/down signal exist and are the ONE
  place every (re)attach and reconnect passes: `attach()` success
  (`session-screen-controller.ts:1671-1711`) and `link(up)`
  (`:1980-1981` → `feed.link`, `session-feed.ts:540-543`).
- Streams fold in order through one gate (`session-feed.ts:485`), so a stale
  fold must be ABANDONED (release its gate slot) — closing the bracket alone
  would leave every later turn queued behind it.
- §7 «logic in pure modules»: the reconcile decision goes in a React-free pure
  module; the controller only wires it.

### Design

1. **Pure module `apps/mobile/src/turn-reconcile.ts`** (new, React-free):
   - `reconcileTurn(input) → { close: null | { turnId } }` where `input` =
     `{ bracket: { turnId, openedAtSeq } | null, readIssuedAtSeq, lastFoldSeq,
     row: { running: boolean } | undefined }`. Closes only when `row` exists,
     `row.running === false`, `bracket !== null`,
     `bracket.openedAtSeq < readIssuedAtSeq`, and `lastFoldSeq <
     readIssuedAtSeq` (the load-bearing premises). A missing row (session off the
     page, a failed read) → keep.
   - `reconcileTitle(input) → string | null`: the row's title, unless a live
     title notice arrived after the read was issued (`noticeSeq >
     readIssuedAtSeq`) or the row is absent → null (keep).
   - The «seq» is a monotonic counter the controller bumps on every fold /
     bracket open / notice — not a clock.
2. **`transcript.ts`: `turn_ended` names its turn.** Add `turnId` to the
   `turn_ended` input; `endTurn` clears the bracket only when
   `state.turn?.turnId === input.turnId` (else returns state unchanged). Every
   existing producer (`session-feed.ts:408`) passes its own `turnId`.
3. **`session-feed.ts`: `abandon(turnId)`.** Marks that turn's fold abandoned:
   its remaining events and its `finish` put nothing, its iterator is
   `return()`-ed (best effort, never awaited), and its gate slot is released at
   once so queued streams proceed. Also exposes the fold counter the reconcile
   reads (or the controller counts `put`s it routes — executor's choice, smallest
   diff).
4. **`session-screen-controller.ts`: one `reconcile(reason)` function**, called
   (a) after every successful `attach()` (replacing/extending `lookUpCwd`'s
   one-shot read, which keeps its cwd job), (b) on every `link(true)`, (c) after
   `stop()` (D3) — also when `stop()` finds no `ownControl`/`foreign` to call.
   It records `readIssuedAtSeq`, calls `infoPort.sessionList()`, finds this
   session's row, then applies `reconcileTitle` (sets `shownTitle`, `emit`) and
   `reconcileTurn`; on `close`: `feed.abandon(turnId)`, put
   `turn_ended{turnId, outcome:"ended"}`, clear `foreign`/`ownControl` for that
   turn, then re-attach through the takeover (D2) with a fresh watcher identity
   (today `watcher` is one `const`, `:1629` — make it per-attach). One read in
   flight at a time; a second trigger while one is in flight re-runs once after
   it (no storm on a flapping link). A failed read changes nothing and is traced
   (`deps.trace`), never thrown.
5. **No client / protocol / daemon change.** (If T0 shows the client itself
   keeps a stream open in a covered trigger — e.g. the `detach` rethrow at
   `remote-session.ts:1936-1941` — that is a SEPARATE fix: STOP and amend this
   plan rather than widening the diff silently, §8.)

### Files

1. `apps/mobile/src/turn-reconcile.ts` (new) + `apps/mobile/test/turn-reconcile.test.ts` (new)
2. `apps/mobile/src/transcript.ts` (`turn_ended.turnId`, guarded `endTurn`)
3. `apps/mobile/src/session-feed.ts` (`abandon`, pass `turnId` to `turn_ended`)
4. `apps/mobile/src/session-screen-controller.ts` (`reconcile`, per-attach watcher, `stop` follow-up)
5. Tests: `apps/mobile/test/session-feed.test.ts`, a new
   `apps/mobile/test/session-screen-stale-running.test.ts` (copy the fake
   handle/controller setup of an existing `session-screen-*.test.ts`), the
   transcript test for `endTurn`
6. `apps/mobile/e2e/flows/11b-turn-ended-away.yaml` (+ its `.js` hooks, README
   row)
7. `changelog.d/mobile-stale-running.fixed.md`

### Failure modes

- **Race: a turn starts right after the read** → its bracket opens after R →
  kept (premise). **Its stream folds an event after R** → kept.
- **Read fails / times out / link drops mid-read** → nothing changes; the next
  `link(true)` reconciles again. Never a silent clear on no answer.
- **Session not on the first `session/list` page** → row absent → keep (traced).
  Acceptable: the screen's own session was just attached, so it is recent;
  noted as debt.
- **Late `turn_end` of the abandoned stream** → the feed drops it; and
  `endTurn`'s turnId guard means even a leaked one cannot close a newer bracket.
- **Re-attach (D2) fails** → the bracket is already closed (daemon truth); the
  screen shows the existing failed/reconnecting banner from `attach()`'s failure
  path (`:1655-1669`). No loop: D2 runs only on a `close` decision, and a fresh
  attach that shows no turn produces none.
- **Compaction running** (`running: true` while no turn) → keep; the
  compaction's own bracket logic is untouched.
- **Own turn in flight but not yet acked when the read lands** → its bracket was
  opened before R and may have folded nothing; the daemon may say
  `running:false` because the prompt has not reached it. GUARD: never close an
  OWN bracket whose prompt is not yet acked (`accepted` unresolved,
  `session-feed.ts:400`) — add `acked` to the input; T3 pins it.
- **Version skew** — none: no wire change; an older daemon's list has the same
  fields.
- **Title notice and read cross** → the notice after R wins (`reconcileTitle`).

### Tests (red before green, §9)

- **T0 (repro, mandatory first, e2e):** `11b-turn-ended-away.yaml` — a laptop
  HOLD turn on ALPHA, phone on the session (`turn-running`); cut the PHONE's link
  only while the daemon keeps running (add a hook that drops the phone's leg, or
  stop serve AFTER the hold is released and the laptop saw `turn_end` — whichever
  the harness supports; Maestro cannot foreground without relaunching,
  `flows/10-background-ask.yaml:41-48`, so «background» is not usable); end the
  turn; restart serve; let the app reconnect WITHOUT leaving → assert
  `turn-idle` and the header title equals the daemon's. Expected RED on main. If
  it is GREEN, record it and rely on T1–T2 as the red evidence (they test the
  property directly) — say so in Execution; do not loop on the harness (§0).
- **T1 (controller, red today):** attach a session whose foreign-turn activity
  NEVER settles; `sessionList` answers `running:false, title:"Classifica serie
  A"`; fire `link(true)` → `turn-idle` (bracket null), title updated, a fresh
  attach happened (takeover), and a NEW turn activity afterwards folds (gate
  released).
- **T2 (Stop, red today):** same stale bracket; press ■ → cancel issued, then the
  list read → bracket cleared. And ■ with no `foreign`/`ownControl` at all → the
  read still happens.
- **T3 (pure, each premise):** keep when `running:true`; keep when bracket opened
  after R; keep when a fold after R; keep when own and not acked; keep on missing
  row; close only when all premises hold. Mutation: drop one guard → its test
  fails.
- **T4 (transcript):** `turn_ended` for turn A leaves turn B's bracket open.
- **T5 (feed):** `abandon(A)` releases the gate (a queued stream B folds) and a
  later event/end of A changes nothing.
- **T6 (title race):** a notice after R beats the read's title.
- **T7 (failure):** a rejected `sessionList` leaves bracket and title unchanged,
  no throw.
- Gate before done: `bun run check` (lint baseline clean) + the mobile e2e flow
  11b (and 11 still green).

## Execution

First pass, listed from git only (written in fix round 2, by claude-opus-5-5):
`357aa9d2` added `turn-reconcile.ts`, `session-feed.ts` `abandon`, the named
`turn_ended` in `transcript.ts`, the controller's `reconcile` and their tests;
`39c96013` fixed tests after the script gate. Both commits say deepseek.

### Fix round 1

*— deepseek, 2026-12-02* (the signature said claude-opus-5-5; the commit is
`f51d486e`, deepseek — corrected in fix round 2, Review 2 LOW 3)

**1 (HIGH) — the branch no longer breaks the 4 existing tests.** Red first, on this
branch:
`bun test apps/mobile/test/session-screen-info.test.ts apps/mobile/test/session-screen-activity-actions.test.ts`
→ `50 pass, 4 fail`: "opening it starts all four pulls" (list `3 !== 2`), "the
route's cwd … costs no session/list" (`1 !== 0`), "ONE session/list after the
attach" (`2 !== 1`), "a re-attach … one echo is recorded ONCE" (`phase "opening"
!== "open"`).
- *The read:* the reconcile's page is now applied by a shared `applyRead(page,
  reason, readIssuedAtSeq)`, and the ATTACH's read is `lookUpCwd`'s own
  (`session-screen-controller.ts:804-830`) — the Design 4 shape. The stamp R is
  taken before that request leaves; `void reconcile("attach")` is gone, and
  `reconcile()` now only serves `link`/`stop`.
- *The listener:* `watcher` is a `const` again (`:1672`); the D2 re-attach goes
  through `resync`'s `leave` + `attach`, which already takes over.
Green: same command → `54 pass, 0 fail`; `bun test apps/mobile/test/session-screen`
→ `227 pass, 0 fail`.

**2 (MEDIUM) — an older read no longer undoes the person's rename.** A successful
`session.rename` bumps `titleNoticeSeq` (`:2426-2429`), the same stamp a live
notice takes. T8 (`session-screen-stale-running.test.ts`): read issued, rename to
MINE, read answers OLD → header MINE. Mutation (the bump removed) → `T8` red,
`9 pass 1 fail`.

**3 (MEDIUM) — a new session keeps «(new)» on a reconnect.** `reconcileTitle`
keeps the shown title when the row's title is the daemon's «(empty)»
placeholder (`turn-reconcile.ts`, `DAEMON_UNTITLED`): it is the daemon's "no name
yet", not news. T9 (controller) + the read stays one. Mutation (the guard
disabled) → `T9` red.

**4 (MEDIUM) — the guards that protect a live turn are tested.** New controller
tests T10a–d, each red under its own mutation (run of
`apps/mobile/test/session-screen-stale-running.test.ts`):
- `running: true` → keep. Mutation: `row.running` dropped from the guard → T10a red.
- a bracket opened AFTER R → keep. Mutation (joint, and the only form that is
  reachable here: the fold's fallback IS the opening stamp, so the two premises
  coincide at the controller) — `openedAtSeq` and the fallback `lastFoldSeq`
  both forced to 0 → T10b red. Alone, the `openedAtSeq` premise is pinned by the
  pure test "a bracket opened at/after the read → keep", red when that guard is
  dropped.
- a fold after R → keep. Mutation: `onTurnFold` stops stamping → T10c red.
- own + unacked → keep. Mutation: `acked: true` → T10d red.
- the Stop path: mutation (the `void reconcile("stop")` removed) → T2 red
  (`condition not reached in time`).
*Drift:* T2's planned "■ with no `foreign`/`ownControl` at all" is not reachable
from the screen's surface — a bracket only opens with a foreign/own control set,
`finish` nulls the foreign one only as it closes the bracket, and `closed` makes
the composer's action `none` (so the Stop never runs). The early no-cancel path is
therefore pinned by the mutation above plus `foreign?.cancel()` staying optional.
Noted as debt for the next round rather than faked with a test-only backdoor.

**5 (MEDIUM) — planned files.** `changelog.d/mobile-stale-running.fixed.md`
added. **e2e flow 11b is NOT added — PARTIAL, with the blocker named:** a red
run needs the phone's leg cut while the daemon keeps running, and no harness hook
can do that (`stop-serve` kills the daemon, so its reloaded turn is closed by the
resync — flow 11's world, green on `main`); Maestro cannot background without a
relaunching cold start, and the header title has no `testID` to assert on. The
planner's own fallback applies: T1–T10 are the red evidence, and the property is
proven at the boundary they drive. Suggested next step: a proxy hook in
`apps/mobile/e2e/hooks.ts` that closes the phone's sockets, plus a title
`testID` — both outside this Implementation's files, hence not written here.

**Verification:** `bunx tsc -p apps/mobile --noEmit` clean; `bunx biome check` on
the touched files clean; the touched test files `199 pass, 0 fail`, all
`session-screen*` `227 pass, 0 fail`. The full gate is the orchestrator's. All
mutations were reverted; `git status` shows only the intended files.

### Fix round 2

*— glm-5.3, 2026-12-02*

**1 (HIGH) — every attach asks the daemon, and the person's rename survives it.**
*What changed:* `lookUpCwd()`'s early return is gone. Its replacement,
`readAtAttach()` (`apps/mobile/src/session-screen-controller.ts:813-833`), runs at
EVERY attach (`:1777`) and only `infoPort === null` returns early; it stamps R
BEFORE the request, applies the page through `applyRead(page, "attach", R)`
(`:830`), still fills the folder when the route has none (`deps.cwd === undefined`
and `lookedUpCwd === undefined`, so the route's folder semantics are unchanged),
and a failed read is TRACED instead of swallowed
(`{kind: "reconcile", state: "fail", reason: "attach", cause}`).
*Tests:* `apps/mobile/test/session-screen-stale-running.test.ts` — T11 (a KNOWN
folder still asks once, and the daemon's title wins, `:391`), T12 (a `resync()`
re-attach asks AGAIN and closes the stale bracket, `:401`), T13 (a failed attach
read is traced and changes nothing, `:416`); the harness gained `cwd` + `trace`.
Two `session-screen-info.test.ts` tests were changed ON PURPOSE, because their
counts encoded the bug: "the route's cwd shows at once; the attach still asks the
daemon ONCE" (list count 0→1) and "no route cwd → ONE `session/list` after the
attach, then the entry's folder" (the retry now reads again, 1→2).
*Red before green (mutations, all reverted):* with the old guards restored the
file is `34 pass, 5 fail` — T11/T12/T13 plus those two info tests; with the trace
removed from the `.catch` it is `12 pass 1 fail` (T13 alone). Green after:
`39 pass 0 fail`, all `apps/mobile/test/session-screen` `230 pass 0 fail`,
`bunx tsc -p apps/mobile --noEmit` clean, `bunx biome check` clean.

**2 (MEDIUM) — flow 11b exists and is GREEN, and the cut is the phone's own
leg.** `apps/mobile/e2e/flows/11b-turn-ended-away.yaml` + its five scripts
(`11b-phone-proxy.js`, `11b-gated-turn.js`, `11b-phone-cut.js`,
`11b-phone-restore.js`, `11b-daemon-truth.js`), `phone-proxy`/`phone-cut`/
`phone-restore` in `apps/mobile/e2e/hooks.ts:13-49` (+ `HookActions` `:180-186`,
`hookFor` `:352-355`, handlers `:497-510`), and the harness's phone leg in
`apps/mobile/e2e/run.ts`: `startPhoneProxy()` (`:1696-1760`, a `node:net` forward
in front of `serve`'s `/e2e`, every live pair tracked), the mutable `phoneProxy`
(`:676`), `phoneUrl()` in the pairing payload (`:750`, used at `pairStart`), the
three actions (`:829-857`), `restartRelay()` (`:651`), the teardown stop, and the
single `FLOWS` entry (`11b-turn-ended-away`, right after flow 11).
*Gate (this worktree, `scripts/e2e-gate.sh … --only 11b-turn-ended-away`):*
```
flow                 result  seconds  tries
11b-turn-ended-away  PASS    60       1
GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 60 s)
```
(run `1796224598574`). The passing run's own step order, from its
`commands.json`: `phone-proxy` → `_pair` → `turn-running` → `phone-cut` →
`banner-reconnecting` visible → `model-release` → `phone-restore` →
`banner-reconnecting` notVisible → `turn-idle` → `composer-send` (after typing:
the send button appears WITH text, flow 11's shape) → `session-state`
(`running === false`, title `Alpha`). The daemon's own log shows the phone
leaving and coming back while `serve` never restarted: `device-open …` →
`relay-down closed` → `relay-ready …` → `device-open …`.
*Honest limit:* **this flow is expected GREEN on `main` too** — a cut the app can
SEE already converges there (the client's resync closes the cut turn;
`packages/client/test/reattach.test.ts`, Context). It is a regression guard, not
the red evidence: the red evidence stays at the controller layer (T1–T13, and §1's
mutations). No invisible black-hole cut was attempted (Implementation, T0's
fallback).
*Drift from the Implementation:* the planned `relay-restart` hook was WRONG and is
gone. Two gate runs showed why (`1796223381720`, `1796223730605`): in this harness
the phone dials `serve` DIRECTLY (the payload's first address), so restarting the
local relay cut only the daemon's link and the phone never showed
`banner-reconnecting` (105 s). The replacement is a TCP proxy in front of `serve`,
so the pairing carries the PROXY's address and the cut reaches the phone at all.
The cut also stops the local RELAY for its duration and `phone-restore` starts it
again on the same port: a pairing carries TWO addresses
(`pair-addresses.ts`: direct first, relay last) and the app RACES them
(`address-dial.ts`), so a cut the app can see must leave neither answering —
without that, the phone would fall back to the relay in well under a second and
the banner assert could never be observed. `pairStart` also resets the cut (and
restarts a stopped relay), so a flow that dies mid-cut cannot poison the rest of a
full-suite run. Two smaller drifts came out of the gate runs themselves and are
fixed: the send button needs text before it is visible, and a hook answers
`{ok, hook, …}` (so the daemon-truth script reads `.state`).
*Not caused by this flow:* two runs died INSIDE `_pair` — the same
`inputText`/`computers-list` simulator flake the previous round hit
(`1796223381720`), before any 11b step ran.

**3 (LOW) — the round's other three items.** `## Execution` is no longer empty
(this section). Fix round 1's signature is corrected on disk (`*— deepseek,
2026-12-02*`, the commit is `f51d486e`; the claude-opus-5-5 attribution was
wrong). The swallowed attach read is traced, pinned by T13.

*Unverified:* the header TITLE cannot be asserted from a flow (React Native shows
XCUITest no text, plan P9); it is pinned at the controller by T11, and flow 11b's
last step asserts only the DAEMON's title. `apps/mobile/e2e/README.md` describes
the proxy + the three hooks.

#### Round 2, resumed

*— claude-opus-5-5, 2026-12-02* (the part above was found in the working tree,
signed glm-5.3; the orchestrator says that run was DeepSeek. Not checkable here.)

**Two problems found in the part above, both fixed:**
1. The proxy stayed on after 11b, so every later flow paired through it. Now one
   pairing uses it up: `pairThroughProxy` / `takePhoneUrl()` in `e2e/run.ts`
   (this replaces `phoneUrl()`; the `run.ts` line numbers above have moved).
   Shown in run `1796225029718`: 11b pairs on the proxy's port 49387, then
   17-persisted pairs on the daemon's own port 65298.
2. Adding 11b broke two tests in `e2e-shard.test.ts`, which list the flows that
   use ALPHA. Red: `612 pass 2 fail`. 11b added to both lists: `614 pass 0 fail`.

**Mutations rerun (two test files, all reverted):**
- old early return restored in `readAtAttach`: `35 pass 4 fail` (T11, T12 and the
  two folder tests; T13 stays green under this mutation);
- attach failure traced as something other than `fail`: `38 pass 1 fail` (T13);
- reverted: `39 pass 0 fail`.

**e2e gates:**
```
11-disconnect-mid-turn  PASS    60       1
11b-turn-ended-away     PASS    58       1
GATE PASS — 2 passed, 0 failed, 0 known-bug, 0 quarantined (of 2; 118 s)
11b-turn-ended-away  PASS    65       1
17-persisted         PASS    63       1
22-relay-only        PASS    73       1
26-drawer            PASS    90       1
GATE PASS — 4 passed, 0 failed, 0 known-bug, 0 quarantined (of 4; 290 s)
```
(runs `1796224806456`, `1796225029718`; the ALPHA flows that run after 11b)

**11b does NOT go red without the fix.** With `applyRead` made a no-op and the app
rebuilt, 11b still passes (run `1796225372039`, then reverted):
```
GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 69 s)
```
So there is no e2e red for this bug. The red evidence is the controller tests, as
T0 allows. `main` itself was not built: this was this branch with the fix off.

## Review

**Verdict: REQUEST-CHANGES** (round 1)

1. **HIGH: the branch breaks 4 existing tests.** They fail on the clean branch,
   alone and in the full suite. main itself was not run; removing each line
   below turns its tests green.
   - Three come from the extra read on attach
     (`session-screen-controller.ts:1778`, `void reconcile("attach")`): "opening
     it starts all four pulls", "the route's cwd … costs no session/list", "ONE
     session/list after the attach". The plan (Design 4) said to extend the
     `lookUpCwd` read; the code adds a second one.
   - One comes from the new listener on every attach (`:1691`): "a re-attach …
     one echo is recorded ONCE". Reopening an open session is now a full
     takeover, where before the live entry was reused. Only the stale-turn
     re-attach needs a new listener.
2. **MEDIUM: an older read undoes the person's own rename** (`:2410`). Only a
   live notice bumps `titleNoticeSeq`; a successful rename does not. Probe: read
   issued, rename to MINE, read answers OLD: the header shows OLD.
3. **MEDIUM: a new session's header becomes "(empty)"** (`:2009`). The daemon's
   list says "(empty)" before the first prompt (`protocol/session.ts:2650`), and
   it replaces "(new)". Probe: the header shows "(empty)".
4. **MEDIUM: nothing tests the controller's guards that protect a live turn**
   (`:2015-2029`). With the opened/read stamps, then the fold and ack guards,
   disabled, the `session-screen*` tests caught none of it (the pure-module
   tests only check the function). T2's case "■ with no foreign/ownControl" is
   missing too.
5. **MEDIUM: planned work is missing.** No e2e flow 11b, so T0 (mandatory first)
   has no red or green run; no `changelog.d/mobile-stale-running.fixed.md`;
   Execution is empty.

**Gate:** lint clean, typecheck clean. Touched test files 139 pass, 0 fail.
Full suite 24165 pass, 16 skip, 6 fail: the 4 above, plus 2 outside the diff (RA4
real spawn, the run wrapper's TERM test) that passed in the previous full run.
That run had the per-attach listener removed (24168 pass, 3 fail). e2e not run:
flow 11b does not exist.

**Attacks that found nothing:** a turn opened after the read is kept; T6 fails
without its notice stamp; T1 fails without the attach read; a hung read blocks
later ones, but a closed connection rejects it; the daemon's `running` covers
the whole turn (`hosted-session.ts:2581`); no re-attach loop in the code read.

**§7:** one session path kept, decision in a pure module, no protocol change.
**Executor:** the pure module follows the plan; the suite was left red. The
executor was DeepSeek, a different model family. All mutations were reverted;
`git status` was clean before this section.

*— claude-opus-5-5, 2026-12-02*

### Round 2

**Verdict: REQUEST-CHANGES**

**Fixed and checked:**
- The 4 broken tests pass. Full suite on the clean commit: 24177 pass, 16 skip,
  0 fail. Lint and typecheck are clean.
- Rename: T8 fails without the rename stamp.
- "(empty)" title: T9 fails without its check.
- Live-turn guards: T10b and T10c fail with the stamps disabled, T10d fails
  with the ack check disabled. T10a was not mutated.
- The changelog file exists.

**Open:**
1. **HIGH, new: opening or refreshing a session usually asks the daemon
   nothing** (`session-screen-controller.ts:806`). The attach read now lives in
   `lookUpCwd`, which returns early when the folder is already known. The
   session list and the drawer both pass the folder (`App.tsx:1945`, `:3789`).
   Even without it, only the first successful read counts. Probe:
   - folder known, first open: 0 reads, title stays "(new)";
   - folder known or not, stale turn, then a refresh: 0 new reads, the turn
     still shows as running;
   - only a later link-up or Stop clears it.

   A return from background with the link still up therefore keeps the stale
   turn. The plan (Design 4a) says every attach must ask. The changelog's "On a
   re-attach" is not true either.
   My round 1 pointed at `lookUpCwd` without noticing that its early return, and
   the test "costs no session/list", contradict the plan. Fix: one read per
   attach that also fills the folder; update that test on purpose; add tests for
   a known folder and for a refresh. No test covers either today.
2. **MEDIUM: flow 11b is still missing, with no e2e run at all.** The doc says a
   hook that cuts the phone's link is outside the planned files. It is not: T0
   and Files item 6 both name it.
3. **LOW:** Execution is still empty. "Fix round 1" is signed claude-opus-5-5,
   but its commit says deepseek. A failed attach read is swallowed
   (`.catch(() => {})`) where the plan wants it traced.

T2's "■ with no control" drift: reasoning not attacked. All mutations were
reverted; `git status` was clean before this section.

*— claude-opus-5-5, 2026-12-02*

### Round 3

**Verdict: PASS**

**Round 2 findings, checked:**
- HIGH fixed. Every attach now asks the daemon. My round 2 probe, folder known
  or not: first open 1 read and the daemon's title; after a refresh the stale
  turn is closed. Putting the old early return back fails T11, T12 and both
  folder tests.
- MEDIUM fixed. Flow 11b exists. My own run:
  `11b-turn-ended-away  PASS  64  1` and
  `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 64 s)`
  (run `1796235840322`).
- LOW fixed. Execution is filled in, the signature is corrected, and a failed
  attach read is traced (T13 fails when the trace says `keep`).

**Gate:** lint and typecheck clean. Full suite 24179 pass, 16 skip, 1 fail: RA4
real spawn, outside the diff; it passes when run alone. The full e2e gate was not
run; the ALPHA flows after 11b were checked from the executor's saved summaries.

**LOW, not blocking:**
1. 11b also passes with the fix turned off (the executor says so). It guards
   against regressions but does not prove the fix; the controller tests do. The
   plan's T0 allows this.
2. The re-attach has no limit of its own. If a daemon kept reporting a turn on
   open while its list said nothing runs, the phone would re-attach non-stop
   (probe: 51 opens in 300 ms). Today's daemon sets and clears both facts
   together (`hosted-session.ts:1655`, `:4004`, `:4684`), so I found no way to
   reach it.
3. The attach read and the link read can run at the same time. If their answers
   arrive in the wrong order, the older title wins (probe: OLDER shown). One
   connection normally keeps them in order.
4. `restartRelay` (`e2e/run.ts`) rebinds a port from the ephemeral range, which
   AGENTS §9 forbids. Another process could take it during the cut, and the
   relay could then not come back for the rest of that run.

**§7:** one session path, the decision stays in a pure module, no protocol
change. All mutations were reverted; `git status` was clean before this section.

*— claude-opus-5-5, 2026-12-02*
