# fix/mobile-probe-dead-project — one dead project holds every Computers row in «Checking…» for 69 s

> **Status:** implementation (APPROVED — orchestrator, owner-delegated)
> **Branch:** `fix/mobile-probe-dead-project`
> **Type:** fix · **Size:** M · **Blast:** cross-module · **Suited:** Sonnet exec, standard review (Opus plan)
> **Changelog:** `changelog.d/mobile-probe-dead-project.fixed.md`

## Context

*— claude-opus-5-5, 2026-11-29*

Owner, first TestFlight build on 4G (2026-11-29): «gli ci è voluto molto, ne
perde la UX». ONE paired project whose `serve` is down keeps EVERY row of the
Computers screen in «Checking…» for ~69 s, again on every 15 s reprobe.

**Evidence** — phone log `.tentacle/tmp/relay-slow/phone-log-0901.txt` (iOS
18.3.1, 4G; `ms` = since that dial began). Three dials start together at
08:57:22.87; two healthy projects finish `dial-init` at 1169 ms and 6118 ms;
the dead one:

```
08:57:23.631 timing phase=dial-open    ms=762   slot=2 kind=relay  ok=true
08:57:28.524 ws-close code=1001
08:57:28.524 timing phase=dial-confirm ms=5655  ok=false            ← daemon absent
08:57:28.525 dial host=172.20.10.13:4002
08:57:28.779 timing phase=dial-open    ms=5910  slot=3 kind=direct ok=false   (refused, fast)
08:57:28.779 dial host=192.168.1.6:4002
08:57:29.543 dial host=10.17.7.63:4002          (+750 ms stagger)
08:57:30.296 dial host=100.91.157.243:4002      (+750 ms stagger)
08:58:31.515 timing phase=dial-open    ms=68646 slot=4 kind=direct ok=false   ← iOS TCP timeout (~63 s)
08:58:31.516 timing phase=dial-open    ms=68647 slot=1 kind=direct ok=false
08:58:31.516 timing phase=dial-open    ms=68647 slot=0 kind=direct ok=false
08:58:46.568 dial host=relay.tentacle.so        ← 15 s reprobe, same shape again (68710 ms)
```

The earlier runs in the same file repeat it (68398–71448 ms). Successful opens
on 4G take 254–762 ms (relay); a refused direct fails in ~250 ms; a hanging one
only at the OS timeout. From the Mac: full dial + `initialize` over the relay
0.5 s; a dead serve via relay fails in 5.5 s.

Two causes, both in the phone app:

1. **No open bound on the phone's dial.** `openComputer`'s factory calls
   `firstAnswering(computer.addresses, steps, memory)` with NO options
   (`apps/mobile/src/connection.ts:389`), so `openDeadlineMs` is undefined
   (`packages/client/src/address-dial.ts:111,211,305`) and a round whose
   sockets never open waits for iOS. The CLI passes
   `openDeadlineMs: PAIRING_OPEN_DEADLINE_MS` (`packages/cli/src/connect-device.ts:154`),
   pairing too (`packages/client/src/pairing.ts:177`). The first dial is awaited
   before any `RemoteClient` exists (`connection.ts:408`), so no link-machine
   deadline covers it.
2. **The slowest probe gates every row.** `probeAll` awaits `Promise.all` over
   every record (`apps/mobile/App.tsx:880`), and the screen paints only when
   the whole read resolves (`App.tsx:1285-1293`); a tap's wait races the
   WHOLE read too (`App.tsx:1370-1375`).

**Repro** (2026-11-29, `.tentacle/tmp/mobile-probe-dead-project/repro.ts`, run
from that folder with `bun repro.ts`, against `main` = this branch's base):

```ts
// The phone's dial (connection.ts:389) vs the CLI's (connect-device.ts:154), with the
// log's shape: ring starts at the relay (lastAddress), it OPENS, its confirm fails
// (daemon absent); the directs then never open (4G). Hand-driven clock.
import { firstAnswering } from "../../../packages/client/src/address-dial.ts";

function run(label: string, openDeadlineMs: number | undefined): Promise<void> {
  const timers: { fn: () => void; at: number }[] = [];
  let now = 0;
  const timer = { schedule: (fn: () => void, ms: number) => { const t = { fn, at: now + ms }; timers.push(t); return { cancel: () => { t.at = Infinity; } }; } };
  const failed: string[] = [];
  const steps = {
    open: (a: string) => (a === "relay" ? Promise.resolve(a) : new Promise<string>(() => {})),
    abandon: () => {},
    confirm: () => Promise.reject(new Error("closed 1001 (daemon absent)")),
    failed: (f: { address: string }) => failed.push(f.address),
  };
  let outcome = "PENDING";
  firstAnswering(["d0", "d1", "d2", "d3", "relay"], steps, { lastGood: 4 }, { timer, openDeadlineMs })
    .then(() => { outcome = "answered"; }, (e: Error) => { outcome = `rejected at ${now} ms: ${e.message}`; });
  return (async () => {
    for (now = 0; now <= 70_000; now += 50) {
      for (const t of timers) if (t.at <= now) { t.at = Infinity; t.fn(); }
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    }
    console.log(`${label}: ${outcome}; failed() reported for: [${failed.join(",")}]`);
  })();
}
await run("phone today (no openDeadlineMs)", undefined);
await run("CLI / proposed (PAIRING_OPEN_DEADLINE_MS)", 15_000);
```

```
phone today (no openDeadlineMs): PENDING; failed() reported for: []
CLI / proposed (PAIRING_OPEN_DEADLINE_MS): rejected at 15000 ms: no address opened within 15000 ms; failed() reported for: []
```

Line 1 is the bug (70 s of fake time, still pending). Line 2 is the bound, and
also the trap this plan designs out: when the deadline ends the round, the
diagnoser is told NOTHING about the directs (see Failure modes F1).

## Implementation

*— claude-opus-5-5, 2026-11-29*

**APPROVED** (orchestrator, owner-delegated 2026-11-29). No choice below
weakens an AGENTS §7 trust rule: no protocol, persistence, broker or pod path
is touched; the dial stays the one `RemoteClient` ↔ `Connection` path.

#### Orchestrator decisions

- **D1 — the bound: the existing per-round `openDeadlineMs`, value
  `PAIRING_OPEN_DEADLINE_MS` (15 s). Recommended, chosen.** Parity with the CLI
  (`connect-device.ts:154`) and pairing (`pairing.ts:177`), zero new constant,
  zero change to the race's shape. The deadline is armed per ROUND
  (`address-dial.ts:305-316` inside `raceOnce`, called per round at `:171`), so
  after the relay's confirm fails the direct round gets its own 15 s: the dead
  row's first verdict lands at ≈ 5.6 + 15 ≈ 21 s instead of 68.6 s, and with D3
  no other row waits for it. Why not shorter: the bound must cover the LAST
  address of a round, which starts up to `(n-1) × STAGGER_MS` in
  (`address-dial.ts:240,257`); the earlier runs in the log list 8 addresses
  (relay starts ≤ 5.25 s in) and a 4G relay open took up to 762 ms plus radio
  wake — a 5 s bound would cut the relay off on exactly the network it exists
  for. Rejected: a new per-address bound in `firstAnswering` (a second timer
  kind in a shared seam three dialers use, for ~8 s on one row that is
  honestly «Checking…» meanwhile).
- **D2 — a deadline-ended round reports its still-pending opens through
  `steps.failed`.** Recommended, chosen. Needed by F1 below; only the phone
  passes `failed` (it is the only implementer: `connection.ts:348`; the CLI's
  steps at `connect-device.ts:141-150` and pairing's have none), so the CLI and
  pairing behave exactly as today.
- **D3 — progressive rows via a pure `probe-round.ts`; the tap waits on ITS
  row's landing.** Recommended, chosen. Rows keep their previous verdict
  across a reprobe until their own probe lands (today's "no repaint as
  `checking` on a reprobe", `App.tsx:1275-1276`, preserved).
- **D4 — the drawer's `loadRows` (`App.tsx:988`) is NOT made progressive.** It
  is a different screen, still awaits all, and is now bounded by D1 (≤ ~21 s
  instead of 69 s). Debt, not this bug.

### Load-bearing assumption

**The open deadline is armed once PER ROUND, so a round that starts after a
winner's handshake fails (the relay leg here) gets its own bound, and a late
open after it settles is abandoned/dropped.** Proven: `firstAnswering` loops
`raceOnce` per round (`address-dial.ts:170-185`; the fall-through
`round.slice(outcome.at + 1)` at `:184`); `raceOnce` arms `deadline` before the
first open when `openDeadlineMs !== undefined` (`:305-316`) and cancels it
only when a socket opens (`:294-295`) or the round finishes (`:230`); a late
open is `abandon`ed (`:284-287`), a late rejection dropped (`:265-267`).
Repro line 2 shows the deadline firing in the fall-through round (the relay
round had already opened and cancelled its own).

### Preconditions

- `openComputer`'s `dial` is the ONE factory for the first dial and every
  redial (`connection.ts:387-408,433`): bounding it bounds the probe
  (`App.tsx:887-889` → `LINKS.get` → `openComputer`). It bounds the OPEN only;
  a winner's `confirm` is untouched (`address-dial.ts:292-296`).
- `PAIRING_OPEN_DEADLINE_MS = 15_000` is exported from
  `@tentacle/client/pairing` (`packages/client/src/pairing.ts:146`), a subpath
  the app already imports (`apps/mobile/src/pairing-flow.ts:33`).
- The diagnoser counts an opened-then-unconfirmed dial toward `maybe-reset`
  and never resets the streak on an unopened one
  (`apps/mobile/src/link-diagnosis.ts:167-175`); only `ok()`/`unauthorized`
  reset it (`:150,178`). An observation also clears `absent` (`:147`).
- `projectSections` already treats a MISSING observation as `checking` and a
  section with any answer as `online` (`apps/mobile/src/project-rows.ts:281-298,331-340`);
  a failed row reads `stopped` when a sibling answered (`:205,307`). So a sparse
  observation array projects honestly with no projection change beyond the
  parameter type.
- Repo test seams exist: a hand-driven `DialTimer` (`address-dial.ts:46-48`,
  the `clock.timer`/`clock.delays()` helper in
  `packages/client/test/address-dial.test.ts:111-119,474-536`); the black-hole
  `Bun.listen` hanging address and `RNShapedWebSocket` in
  `apps/mobile/test/connection.test.ts:79,490-506`; the CLI's `deps.race`
  override shape (`connect-device.ts:154`, test `connect-device.test.ts:273`).

### Design

**Part 1 — bound the phone's open (D1, D2).**

- `connection.ts`: `OpenComputerDeps` gains
  `readonly race?: Pick<FirstAnsweringOptions, "timer" | "staggerMs" | "openDeadlineMs">`
  (a TEST knob, documented like `pairing.ts:109-111`; the app passes nothing).
  `dial` calls
  `firstAnswering(computer.addresses, steps, memory, { openDeadlineMs: PAIRING_OPEN_DEADLINE_MS, ...deps.race })`
  — the CLI's exact line.
- `address-dial.ts` `raceOnce`: track the candidates whose open is in flight
  (a `Set<Candidate>` beside the `inFlight` counter, `:215`, add at `:254`,
  delete in both open callbacks `:260,264`). The deadline callback (`:307-315`)
  builds the deadline `ChannelError("unreachable", …)` once, calls
  `steps.failed?.({ address, error })` for each still-pending candidate (the
  race IS undecided at that moment — the contract at `:81-89`), then
  `finish(...)` as today. Header comment of `openDeadlineMs` (`:104-111`)
  updated to say so.

**Part 2 — progressive rows (D3).** New pure, React-free
`apps/mobile/src/probe-round.ts` (AGENTS §7; `App.tsx` only wires):

```ts
export interface SectionInputs {            // moved from App.tsx:920
  readonly records: readonly ProjectRecordLike[];
  readonly observations: readonly (ProjectObservation | undefined)[]; // hole = not landed → `checking`
}
/** Probe every entry at once; `onLanded` fires as EACH settles (a broken entry lands at once,
 *  `{ ok: true, entries: [] }` / "ok" / absent false — today's App.tsx:883-884,939-940). Resolves when all landed. */
export function probeRound(
  entries: readonly ComputerEntry[],
  observe: (entry: Extract<ComputerEntry, { state: "paired" }>) => Promise<ProjectObservation>,
  onLanded?: (id: string, observation: ProjectObservation) => void,
): Promise<readonly ProjectObservation[]>;
/** `current` re-based onto `records` (this read's list) with `id`'s observation set; every
 *  other record keeps its observation BY ID from `current`; a record `current` never saw is a hole. */
export function withObservation(
  current: SectionInputs | undefined,
  records: readonly ProjectRecordLike[],
  id: string,
  observation: ProjectObservation,
): SectionInputs;
```

- `project-rows.ts`: widen `projectSections`' `observations` parameter to
  `readonly (ProjectObservation | undefined)[]` (the body already handles
  `undefined`, `:281,283`).
- `App.tsx` wiring only:
  - `probeAll` → `probeRound(entries, observeOne, onLanded)`, where
    `observeOne` is today's body (`App.tsx:886-893`) plus the diagnosis read AT
    ITS LANDING (`diagnoserFor(entry.id).current()/.absent()`, today read after
    all at `:939-940`). `readSectionInputs(onRecords, onLanded)` passes
    `recordsOf(entries)` with each landing; `loadRows` keeps awaiting the
    promise (D4).
  - Focus read (`:1285`): each landing, while `live`:
    `inputsRef.current = withObservation(inputsRef.current, records, id, obs)`,
    `painted.current = true`, `paint()`, `setError(undefined)`. On completion:
    `paint()` + `reprobeDelay` scheduling exactly as today (`:1298-1301`) —
    the 15 s timer still starts when the WHOLE round has landed, so rounds never
    overlap. The read's error path (`:1303-1309`) unchanged.
  - `paint()` = `setSections(sectionsOf(inputsRef.current, tapping.current ? [tapping.current] : []))`;
    `tapping` is a `useRef<string | undefined>` set by `awaitProbe` and cleared
    in its `finally` when still its own — so a progressive paint from the focus
    read cannot flip a tapped row back to its stale verdict.
  - `awaitProbe` (`:1359-1411`): races TAP_WAIT_MS against "the tapped id
    landed" (a promise resolved from this read's `onLanded` when `id` matches),
    not against the whole read. On landing: `withObservation` into
    `inputsRef`, then today's `tapSettled` / open / `setTick` logic on that
    row. Other rows of the tap's read are ignored (the `setTick` that follows a
    non-open re-reads all).

### Files

1. `packages/client/src/address-dial.ts` — deadline reports pending opens via `failed` (D2).
2. `packages/client/test/address-dial.test.ts` — T3.
3. `apps/mobile/src/connection.ts` — `deps.race`, `openDeadlineMs: PAIRING_OPEN_DEADLINE_MS` (D1).
4. `apps/mobile/test/connection.test.ts` — T1, T2.
5. `apps/mobile/src/project-rows.ts` — `observations` parameter type only.
6. `apps/mobile/src/probe-round.ts` (new) — `SectionInputs`, `probeRound`, `withObservation`.
7. `apps/mobile/test/probe-round.test.ts` (new) — T4, T5, T6.
8. `apps/mobile/App.tsx` — wiring (probeAll, focus read, `paint`, `tapping`, awaitProbe).
9. `changelog.d/mobile-probe-dead-project.fixed.md` — e.g. `- **A stopped project no longer holds the phone's Computers list in «Checking…».** Each project row shows its state as soon as its own check ends, and a computer address that never answers is given up after 15 s instead of iOS's ~60 s.`

### Failure modes

- **F1 — the bound turns a stopped project into «Needs attention».** Without
  D2, a deadline-ended round observes nothing for its directs (repro line 2:
  `failed()` empty), so the dial's LAST observation is the relay's
  opened-but-unconfirmed failure → `streak += 1` every dial
  (`link-diagnosis.ts:173-174`) → `maybe-reset` on the 3rd reprobe (~45 s) →
  the row says "pair again or remove" (`project-rows.ts:195-196,233-234`) for a
  merely stopped serve. Today it is masked only because the directs' late
  `opened:false` rejections arrive while the round is still undecided. D2
  restores that last `opened:false` observation → `unreachable` (then
  `stopped` via a sibling, `:205`). Pinned by T1b.
- **F2 — `absent` lost.** An observation clears `absent` (`:147`); D2's
  `opened:false` after a relay 4404 clears it — exactly what the directs'
  failures do today in the same order (ring starting at the relay). No
  regression; noted in Notes/debt (1001 vs 4404).
- **F3 — dangling connecting sockets.** A deadline cannot close an RN socket
  whose `open()` has not resolved; it lives to the OS timeout and its
  rejection is dropped (`address-dial.ts:265-267`), its late open abandoned
  (`:284-287`). Rounds are no longer serialised by the 69 s wait, so a dead
  project can have ~2–3 rounds' hung connects (≤ ~9 sockets) at once. Bounded,
  no daemon state (pre-handshake); debt.
- **F4 — a legitimately slow address cut off.** Only if NO socket of the round
  opens within 15 s; the relay (last, ≤ 5.25 s start with 8 addresses) still
  gets ≥ 9.75 s. Same bound the CLI has shipped with. A winner's handshake is
  never bounded by it.
- **F5 — out-of-order landings / stale reads.** Focus-read landings apply only
  while `live` (today's guard, `:1287`): an effect re-run drops the old read's
  remaining landings. A tap read and a focus read may land the same row in
  either order — both are fresh probes seconds apart; last wins, the next
  reprobe converges. Same as today's whole-read last-wins.
- **F6 — records change between reads** (pair, Remove): `withObservation`
  re-bases on THIS read's `records`, carrying by id: a removed record vanishes,
  a new one is a hole (`checking`) until its probe lands. Pinned by T6.
- **F7 — empty list / all broken.** `probeRound([])` resolves `[]` with no
  landing; the completion paint runs as today. Broken entries land at once.
- **F8 — section honesty.** `checking` → `online` the moment any project of
  the computer answers; the rest stay `checking` until their own landing;
  `offline` only when every row landed failed (`project-rows.ts:331-340`).
  Pinned by T5.
- **F9 — reprobe overlap.** The 15 s timer is armed at round completion, not
  at first landing, so a slow row never causes two concurrent rounds from the
  focus effect.

### Tests

All red on `main` on the PROPERTY's assertion (AGENTS §9). The executor
records each red run in Execution.

- **T1 (connection.test.ts) — the 69 s case, red.** Addresses
  `[hang1, hang2, relayLike]`, `lastAddress: relayLike` (the log's order: ring
  starts at the relay). `relayLike` = a `Bun.serve` WebSocket that upgrades and
  closes `1001` at once (open ok, confirm fails); `hang*` = the black-hole
  `Bun.listen` (`connection.test.ts:490-496`). `openComputer(computer,
  { WebSocket: RNShapedWebSocket, random, diagnosis, race: { staggerMs: 10,
  openDeadlineMs: 300 } })` must REJECT with `ChannelError` kind
  `unreachable` within a 3 s throwing bound (a `Promise.race` against a
  rejecting timer — not a fixed sleep as a sync point). Red on `main`: `race`
  is ignored, the dial hangs on the black holes → the bound throws.
  **T1b**, same harness, the SAME diagnoser across `MAYBE_RESET_STREAK` dials:
  `diagnosis.current()` is `unreachable`, never `maybe-reset`. Mutation: drop
  D2's `failed` reporting → `maybe-reset` → red.
- **T2 (connection.test.ts) — the production value, red.** `race: { timer:
  handTimer }` only: the scheduled delays include `PAIRING_OPEN_DEADLINE_MS`.
  Red on `main` (no deadline is scheduled; the hand timer is never used).
  Mutation: drop the `openDeadlineMs` default → red.
- **T3 (address-dial.test.ts) — deadline reports pending opens, red.** `[A, B,
  C]`, A opens and its confirm rejects, B and C hang; fire the deadline →
  `failed` received B and C with the `unreachable` deadline error, the promise
  rejects `unreachable`; a LATER rejection of B is still not reported (the
  existing `:265-267` rule). Red on `main`: `failed` is never called.
- **T4 (probe-round.test.ts) — progressive, red via extraction.** The executor
  FIRST lands `probeRound` as a faithful extraction of today's
  `App.tsx:880-896` (`Promise.all`, landings emitted only after all settle —
  today's observable), runs T4 RED, then makes it progressive. Entries A
  (observe never resolves — the hanging dial), B, C (resolve): B's and C's
  landings arrive while A is pending; A lands when it settles; the promise
  resolves after A.
- **T5 (probe-round.test.ts) — section honesty, red with T4.** Same computer,
  three projects: after B, C land ok →
  `projectSections(records, withObservation-chain)` section `online`, B/C
  ok, A `checking`; after A lands failed → A `stopped` (sibling answered).
- **T6 (probe-round.test.ts) — carry-over by id.** Previous inputs [A fail, B
  ok]; a new read with records [B, C] lands C → B keeps `ok`, A gone, C set; a
  fresh first read with no `current` → unlanded rows are holes. (New code; red
  trivially by absence — its value is F6, not the red.)
- Gate: `bun test apps/mobile/test/connection.test.ts apps/mobile/test/probe-round.test.ts packages/client/test/address-dial.test.ts packages/cli/test/connect-device.test.ts packages/client/test/pairing.test.ts`
  while iterating; `bun run check` before done (lint baseline clean). The
  existing deadline tests (`address-dial.test.ts:474-536`) and the CLI/pairing
  suites must stay green unchanged (they pass no `failed`).

#### Notes/debt

- The relay closed the dead project's leg with **1001**, not `RELAY_CLOSE_UNREGISTERED`
  (4404, `packages/protocol/src/relay.ts:71`), so `absent` was never set on the
  phone (`connection.ts:375-377`); the row still reads `stopped` via a sibling.
  Likely the proxy in front of the relay rewriting the code — separate eval.
- F3's hung sockets: a cancellable `open` in `DialSteps` would close them at
  the deadline; not needed for the fix.
- D4: the drawer's `loadRows` stays all-or-nothing (bounded by D1).

## Execution

*— claude-sonnet-5-5, 2026-11-29*

**Load-bearing check re-run: holds.** The Repro, before any edit, printed the
two lines of the Context verbatim. After D2, line 2 reads
`failed() reported for: [d0,d1,d2,d3]` (line 1 passes no deadline, so it is
unchanged: it calls the shared function as `main`'s phone did). The script ran
from the main checkout's `.tentacle/tmp/mobile-probe-dead-project/repro.ts`,
with its import pointed at this worktree. A `repro.ts` was already there and was
overwritten with that copy (the script is the one pasted above).

Setup: the worktree had no `apps/mobile` dependencies →
`bun install --frozen-lockfile` (no tracked file changed).

**As built, in order (Files 1–9, all done):**

1. D2, `address-dial.ts`: a `pending` set in `raceOnce`; the deadline reports
   each to `steps.failed` with the one error it then finishes with.
   T3 RED: `expected [B, C], received []`.
2. D1, `connection.ts`: `deps.race`, `openDeadlineMs: PAIRING_OPEN_DEADLINE_MS`.
   RED before: T1 and T1b `the dial did not settle within 3000 ms`; T2
   `Expected to contain: 15000, Received: []`. T1b's red on the old code is the
   hang; its own assertion is shown red by M1.
3. `probe-round.ts` (+ the `projectSections` type): first the faithful
   `Promise.all` extraction → T4, T5 and the F7 broken-entry test RED
   (`expected ["c"], received []`; section `checking`, expected `online`);
   T6 green, as planned. Then progressive → 7/7.
4. `App.tsx` wiring; changelog fragment. No protocol or schema change.

**Mutations** (each reverted):

| mutation | red |
|---|---|
| M1: deadline does not call `steps.failed` | T1b `Expected "unreachable", Received "maybe-reset"` (F1); T3 |
| M2: drop the `openDeadlineMs` default | T2 `Received: []` |
| landings only after all settle (the extraction) | T4, T5, F7 broken entry |

**Drift from Implementation:**

- Test helper `manualTimer.fireFor` (`address-dial.test.ts`) dropped every
  pending timer, including ones it did not fire, so firing the stagger lost the
  round's deadline (T3 timed out). It now keeps the others.
- `tapping` is `useRef<{ id, wait } | undefined>`, not `string | undefined`:
  with ids alone, an earlier wait on the same row would clear a later one's
  hold. "Own" cannot be `tapGeneration`, which `supersede()` also bumps.
- The tap's race also ends when its whole read ends without the tapped id (a
  removed record), so that case does not wait out `TAP_WAIT_MS`; a read that
  rejects before the landing rejects the wait, as before.
- The focus read's completion assigns `inputsRef` only when there are no
  records (F7). Otherwise all rows have landed, and re-assigning the whole read
  could overwrite a tap's newer observation.
- `loadRows` takes its probes from the observations; it still reads its
  diagnoses after all have landed (D4).

**Checks** (narrow; the full gate is the orchestrator's):
`bun test --parallel apps/mobile/test packages/client/test/address-dial.test.ts
packages/cli/test/connect-device.test.ts packages/client/test/pairing.test.ts`
→ 6162 pass, 0 fail, 372 files. `tsc -p apps/mobile` clean. `biome check` on the
8 changed TS/TSX files clean (after `--write` sorted imports).

**Unverified:** the `App.tsx` wiring has no behavioural test (not importable
from Bun; only the existing source guards cover it), and nothing ran on a
phone. To verify: on 4G with one paired project's `serve` stopped, healthy rows
should paint within seconds, the stopped one at ~21 s, never «pair again» across
3+ reprobes; tapping a row during a reprobe should keep it «Checking…» until its
own probe lands.

## Review

*— claude-opus-5-5, 2026-11-29* (fresh context; same model family as the plan's author, different from the executor)

**Verdict: APPROVE.** No HIGH/MEDIUM findings on `git diff main...HEAD`.

- **Gate (scoped, as briefed):** touched suites `connection`, `probe-round`,
  `address-dial`, `connect-device`, `pairing`, `project-rows` → 111 pass / 0 fail;
  `bun run lint` clean (2855 files); `bun run typecheck` clean (all four tsc).
  Full `bun run test` not re-run in this pass.
- **Mutations (all red, then reverted; `git status` empty afterwards):**
  M1 no `failed` at the deadline (`address-dial.ts:321`) → T1b + T3 red;
  M2 no `openDeadlineMs` default (`connection.ts:401`) → T2 red;
  M3 `probeRound` emits landings only after `Promise.all` → T4, T5, F7 red.
- **Attacks tried:** (1) F1 streak: relay opened-unconfirmed (+1) then the
  deadline's `opened:false` for each pending direct → last state `unreachable`
  (`link-diagnosis.ts:167-171`). Holds. (2) Deadline vs. winner: the timer is
  cancelled on the first open, so `failed` never fires after the race is decided;
  the pending opens' later rejections are still dropped. Holds. (3) The tapped row
  stuck at `checking`: timeout → `finally` clears `tapping`, then `setTick` → a
  new read repaints. On `drop` (backgrounded) nothing repaints until refocus,
  which is what `main` does too. Not a regression. (4) The focus read's completion
  no longer replaces `inputsRef`: every entry lands through `onLanded` before
  `Promise.all` resolves, and `[]` is handled explicitly (`App.tsx:1318`). Holds.
  (5) CLI and pairing pass no `failed` → unchanged behaviour (their suites are
  green).
- **§7:** no protocol, persistence, broker or pod path touched. The dial stays the
  single `firstAnswering` path. Logic is in the pure `probe-round.ts`, and
  `App.tsx` only wires it.
- **Residual (not blocking):** the progressive wiring in `App.tsx` (the `tapping`
  hold, last-wins between the tap read and the focus read) has no component test.
  It was checked by reading only.
- **Executor:** stayed on the plan's scope, the tests name their mutations, and
  there was no drift worth a finding.
