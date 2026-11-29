# fix/mobile-push-tap-lands-on-computers — A notification tap lands on Computers, not on its session

> **Status:** implementation (APPROVED)
> **Branch:** `fix/mobile-push-tap-lands-on-computers`
> **Type:** fix · **Size:** M · **Blast:** contained (mobile notification routing; no wire, persistence or trust change) · **Suited:** Opus plan, Sonnet exec, standard Review
> **Changelog:** `changelog.d/mobile-push-tap-lands-on-computers.fixed.md`

## Context

*— claude-opus-5-5, 2026-11-29*

TestFlight build 1, iOS 18.3.1: tapping a delivered `ask` notification, then
entering the passcode, lands on **Computers**, not on the session the
notification is about. App lock delay is «Never», so the passcode at launch is
the app lock's fail-closed `loading` cover or iOS's own unlock, not a lock
episode (`app-lock.ts:170` — `never` uncovers once the setting is read).

**Owner 2026-11-29 10:30:** the app was fully CLOSED (swiped away) when the
notification was tapped, so this is the COLD-START path
(`drainColdStartResponse`, `notifications-expo.ts:105`), with the passcode
asked at launch. Reproduce that path first.

The fix ships in TestFlight build 2. `fix/mobile-push-permission-never-asked`
runs first in the same area; this branch is rebased after it merges (expect an
`App.tsx` conflict at most).

The tap path, as it is: the response goes to `dispatchNotification`
(`notification-wiring.ts:142-146`; the cold one comes from the drain at
`:152-159`) → `decideAction` → `navigate` → `routeQueue.route(route,
navigationRef.isReady())` (`App.tsx:3299`), which parks it until `onReady`
(`App.tsx:3242-3246`).

**Repro** (2026-11-29, `.tentacle/tmp/mobile-push-tap-lands-on-computers/repro.test.ts`,
run with `bun test <path>` from the worktree root; real `sealPush`, real
`dispatchNotification`, real `createAppLock` and `createRouteQueue`):

```ts
const RECORD = projectRecordId("c1", "/home/me/tentacle");           // how pairing files a record (pairing-flow.ts:476)
const peers = [{ id: RECORD, computerKey: encodeBase64Url(publicKeyOf(computerSk)) }];
const keys = [{ privateKey: encodeBase64Url(phoneSk) }];
// userInfo = { tp: sealPush(JSON(msg with computer: "c1", sessionId: "s1"), computerSk, phonePk) }

test("(d) a genuine tap on a PROJECT record routes to the record the envelope opened as", async () => {
  const out = await dispatchNotification({ actionId: "default", userInfo }, deps({ peers, keys }));
  expect(out).toMatchObject({ kind: "navigated", route: { computerId: RECORD, sessionId: "s1" } });
});
test("(a) cold start before the material is readable: silent 'computers', no reason said", async () => {
  const r = deps({ peers: [], keys: [] });
  await dispatchNotification({ actionId: "default", userInfo }, r.d);
  expect(r.refused).not.toEqual([]);
});
test("(c) re-pair: same project → same record id, same pinned key → still opens", ...);
test("(b) a tap while the app lock covers: the route goes out under the cover", () => {
  const lock = createAppLock({ now: () => NOW });                    // cold start: covered
  const q = createRouteQueue((r) => went.push(r));
  q.route({ computerId: RECORD, sessionId: "s1" }, /* navigator ready */ true);
  expect(went).toEqual([]);
});
```

```
record: c1.9ecca7673623f910 outcome: {"kind":"navigated","route":{"computerId":"c1","sessionId":"s1","title":"Fix the failing test","archived":false}}
(fail) repro > (d) …            expected computerId "c1.9ecca7673623f910", received "c1"
outcome: {"kind":"navigated","route":"computers"} refused: []
(fail) repro > (a) …            Expected: not []
re-pair record id: true
(pass) repro > (c) …
lock state at cold start: {"cover":"lock","prompt":false,"locked":true}
navigated while locked: 1
(fail) repro > (b) …            received [{ computerId: "c1.9ecca7673623f910", sessionId: "s1" }]
 1 pass  3 fail
```

**What the repro says, per candidate:**

- **(d) — not in the TODO, CONFIRMED, a code bug.** A genuine envelope opens
  as the project record `c1.<hash>` (`isRecordOfComputer`,
  `computer-store.ts:107-109`, lets it), but the route is built from the
  plaintext's bare `msg.computer` (`notification-action.ts:106-119`, called at
  `:208-209`). No record has the id `c1` (records are `<computerId>.<hash>`,
  `computer-store.ts:92-99`, `pairing-flow.ts:476`), so the Session screen's
  `LINKS.get("c1")` throws `unknown computer c1` (`App.tsx:770-776`,
  `:2063-2068`). The correct route builder already exists twice and is dead:
  the dispatcher's `route` dep (`notification-dispatch.ts:37-42`) is never
  called, and `notification-wiring.ts:124-135` (which uses
  `opened.computer.id`) feeds it. The existing dispatch test passes only
  because its fixture's record id IS the bare id
  (`notification-dispatch.test.ts:25,146`).
- **(a) — the code cannot be "not loaded yet", but the failure is SILENT.**
  The keys and peers are read from the shared Keychain item at the moment of
  the tap (`App.tsx:3282-3289` → `push-directory-expo.ts:129-141`), not from
  React's `computers` state, so a cold start does not race the store load.
  What IS wrong: every way the envelope can fail to open (no `tp` — the NSE's
  placeholder sets `userInfo = [:]`, per `docs/fix/mobile-push-tap-open.md`
  M1; an empty directory; no key/computer pair opens it; an unknown
  plaintext) is the same undefined (`notification-action.ts:127-186`), and a
  plain tap on it navigates to `computers` with NO refusal and NO log line
  (`notification-action.ts:196-203` returns `open`, not `refuse`, so
  `notification-dispatch.ts:82-88`'s `refuse` never runs).
- **(b) — CONFIRMED in the model.** The route queue's only gate is
  `navigationRef.isReady()` (`App.tsx:3299`); `LockGate` keeps the navigator
  MOUNTED under the cover (`LockGate.tsx:182-198`: children rendered, a
  `fullScreen` `Modal` above), so a cold tap is pushed under a presented
  modal. The lock was meant to hold it (`app-lock.ts:59`: "F20: task 17
  routes a notification's Open after the unlock") — never wired. Whether
  react-native-screens drops that push on device is not unit-testable; the fix
  removes the question by not navigating under the cover.
- **(c) — ruled out.** A re-pair of the same project gives the same record id
  (`projectRecordId` is deterministic, repro line `re-pair record id: true`)
  and the computer's pinned key is unchanged, so the envelope still opens; the
  directory is rewritten on every store change (`push-directory-expo.ts:15-17`).
  If it ever did not open, the new log line names it (`not-opened`).

So the device symptom «Computers» is one of: the NSE placeholder / an
unopenable envelope (silent today), or the push under the cover lost by the
native stack; and once either is fixed, (d) would land the tap on a session
error. All three are fixed; the new log lines tell, on the phone, which one
the owner hit.

## Implementation

*— claude-opus-5-5, 2026-11-29* · **APPROVED** (orchestrator, delegated)

### Load-bearing assumption

**The record the envelope authenticated as is the record the app holds and
opens.** `openNotification` iterates the directory's peers, whose ids are the
store's record ids (`push-directory-expo.ts:104-110` `publicHalf` →
`computer.id`; read back as `peer.computerId` at `:139`), and returns that
peer as `computer` (`notification-action.ts:185`). The Session screen resolves
that same id through `LINKS.get` → the store (`App.tsx:770-776`). Repro (d)
proves the opened record is `c1.<hash>` while the route says `c1`.

### Preconditions

- The route comes only from the plaintext THIS app opened, never from
  `userInfo.tn` (`notification-action.ts:196-203`, Design 3 / F5). Using
  `computer.id` (the pinned record the AEAD authenticated as) keeps that and is
  stricter than the claimed `msg.computer`. No trust rule moves.
- `LockGate` renders its children under the cover (`LockGate.tsx:182-198`);
  the lock has ONE instance with `subscribe` (`app-lock.ts:320-347`,
  `App.tsx:3367-3371`), whose listener runs on every `dispatch` including the
  `setSetting` that uncovers a `never` launch (`App.tsx:3424`).
- The queue exists and is pure (`notification-route-queue.ts`), one slot, last
  wins (docs/fix/mobile-push-tap-open.md Design 2).
- The wiring's `log` is the app-log `notify` channel, ids and kinds only
  (`App.tsx:3304`).

### Design

1. **(d) One route builder.** `openRoute(message, computer)` in
   `notification-action.ts` sets `computerId: computer.id` (the opened record).
   Delete the dead second and third builders: the `route` dep of
   `NotificationDispatchDeps`, the `route`/`title`/`archived` fields of
   `notification-wiring.ts` (App passes neither `title` nor `archived`), and
   `src/notification-route.ts` + `test/notification-route.test.ts` (no prod
   caller once the dep is gone). One truth, no rig that injects a route the
   code never calls.
2. **(a) An unopened tap says why.** `openNotification` gets a sibling
   `openNotificationResult(...)` returning `{ ok: true, message, computer } |
   { ok: false, reason }`, `reason ∈ "no-envelope" | "no-keys" | "not-opened" |
   "unknown-plaintext" | "wrong-computer"` (`no-keys` = no peers or no push
   keys; the others map 1:1 to the existing early returns at `:131-185`);
   `openNotification` stays a thin wrapper (its callers unchanged). The open
   decision for an unopened tap becomes `{ do: "open", route: "computers",
   unopened: reason }`; the dispatcher passes it on as `navigate("computers",
   { unopened: reason })` and also calls `refuse("unverified")` (one log line,
   as for an action). The app, when that route LANDS (step 3), shows one native
   `Alert`: «Couldn't open this notification» / «It isn't readable on this
   phone. Open the session from the list.» — copy from a pure
   `unopenedNotice(reason)` in `notification-dispatch.ts` (the reason is
   logged, not shown: the person can't act on it).
3. **(b) The target waits for the unlock AND the navigator.** The queue's gate
   becomes `{ navigator: boolean; covered: boolean }`; ready = `navigator &&
   !covered`. `route` returns `"sent" | "parked-nav" | "parked-lock"`, `flush`
   returns whether it sent. `App.tsx`: the gate is `{ navigator:
   navigationRef.isReady(), covered: lock.current?.view().cover === "lock" }`;
   `flush` runs in `onNavigatorReady` (as now) AND in a `lockInstance.subscribe`
   listener when `view.cover === "none"`, deferred one `requestAnimationFrame`
   so the Modal's dismissal commits before the push (re-reads the gate then).
   Either order (navigator first or unlock first) converges on one send.
4. **Log lines** (app-log `notify`, ids/kinds only, never text): the
   dispatcher gets an optional `log` dep and writes `tap <actionId>
   <cold|warm>` (the source is passed by the wiring: drain vs listener),
   `open ok <recordId>` / `open fail <reason>`, `route session|computers`; the
   App writes `navigate sent|parked-nav|parked-lock` and `navigate flushed`.

### Files

1. `apps/mobile/src/notification-action.ts` — `openNotificationResult` +
   reason; `openRoute` uses `computer.id`; unopened open carries `unopened`.
2. `apps/mobile/src/notification-dispatch.ts` — drop `route` dep; `navigate`
   gets the optional `{ unopened }`; `refuse` on an unopened tap; optional
   `log`; `unopenedNotice`.
3. `apps/mobile/src/notification-route-queue.ts` — the `{navigator, covered}`
   gate and the returned outcome.
4. `apps/mobile/src/notification-wiring.ts` — drop `route`/`title`/`archived`;
   pass `log` and the cold/warm source; `navigate` signature.
5. `apps/mobile/App.tsx` — gate from the lock, lock-listener flush, Alert on
   an unopened landing, log lines (`:2971-2990`, `:3242-3246`, `:3299`).
6. Delete `apps/mobile/src/notification-route.ts`,
   `apps/mobile/test/notification-route.test.ts`. (Corrected at execution:
   that test file also holds the ONLY tests of `foreground-presentation.ts`
   (`shouldPresent`, `presentFromHints`), so those `describe` blocks move
   verbatim to `test/foreground-presentation.test.ts`; only the
   `notificationRoute` block is deleted.)
7. Tests (below) + `changelog.d/mobile-push-tap-lands-on-computers.fixed.md`:
   `- **A notification tap opens its session.** Tapping a notification — also with the app closed or locked — now opens the session it is about instead of the Computers list, and a notification the phone cannot read says so.`

### Failure modes

- **Tap while ready and uncovered (warm, unlocked):** sent at once, as today.
- **Cold start, navigator not mounted (`computers === null`, `App.tsx:3536-3543`):**
  `parked-nav` → `onReady` flush; if still covered it stays parked → the lock
  listener flushes at uncover. Unlock first, navigator later: the listener's
  flush finds `navigator: false`, keeps it; `onReady` sends. One send either way.
- **Auth cancelled / app backgrounded while covered:** stays parked; the next
  uncover sends it (the target is still valid). Never sent under the cover.
- **Two taps before the flush:** last wins (one slot, unchanged).
- **Re-lock between park and flush:** the deferred flush re-reads the gate and
  keeps it parked.
- **Unopenable tap:** lands on Computers after the unlock with one Alert and a
  `open fail <reason>` line — never silent. An answer action on it still
  refuses `unverified`, sends nothing (unchanged).
- **Record removed between tap and flush:** the Session screen shows its
  existing `unknown computer` error (today's behaviour for a stale route; not
  widened).
- **Unmount / `stop()`:** the parked route dies with the app (nothing to land on).
- **Version skew:** none (no wire or on-disk change).

### Tests

Red before green on the property's assertion (§9), each shown failing on the
current code first:

- `test/notification-dispatch.test.ts`: (d) a project record `c1.<hash>` →
  `route.computerId === "c1.<hash>"` (red: `"c1"`; the rig's fixture moves to a
  project record id so the existing Open test stops passing vacuously);
  (a) a default tap with no `tp`, with empty material, with a forged sender →
  `navigate("computers", { unopened: "no-envelope" | "no-keys" | "not-opened" })`,
  `refused === ["unverified"]`, and a `open fail <reason>` log line (red:
  `refused` empty, no reason); a genuine tap logs `tap default cold`, `open ok
  c1.<hash>`, `route session`.
- `test/notification-action.test.ts`: `openNotificationResult` reasons, one
  per early return; `openNotification` unchanged on the same inputs.
- `test/notification-route-queue.test.ts`: ready navigator + covered →
  `parked-lock`, nothing sent (red: sent); uncover → one send; navigator first
  vs unlock first → exactly one send; re-cover before flush → still parked;
  two taps → last wins.
- Mutation check: revert `openRoute` to `msg.computer` → the (d) test fails;
  drop `covered` from the gate → the lock test fails.
- On device (not unit-testable, unverified until build 2): the owner's
  cold-start tap lands on the session; app-log shows `tap default cold`, `open
  ok`, `navigate parked-lock`, `navigate flushed`.

#### Orchestrator decisions

- **Dead route builders: delete (recommended)** vs keep `notification-route.ts`
  and make the dispatcher call it. Delete: one builder, and the dead seam is
  what hid (d). Chosen: delete.
- **Unopened tap: native `Alert` after landing (recommended)** vs an inline
  line on the Computers screen. Alert: no new component, no mockup, shown once,
  only after the unlock. Chosen: Alert.
- **Flush on uncover: deferred one frame (recommended)** vs synchronous in the
  lock listener. Deferred: the Modal's dismissal commits first, and the gate is
  re-read. Chosen: deferred.

None of these weakens an AGENTS §7 trust rule: the route still comes only from
the plaintext this phone opened, now keyed by the pinned record it
authenticated as.

## Execution

*— claude-sonnet-5-5, 2026-11-29*

**Load-bearing check (before any edit):** `publicHalf` writes `computer.id`
(`push-directory-expo.ts`), `readAnswerMaterial` reads it back as the peer id.
Re-ran the Context repro: (a), (b), (d) fail, (c) passes (1 pass, 3 fail); (d)
received `computerId: "c1"`, expected `c1.9ecca7673623f910`.

**As built**
1. Dispatch tests first, RED on the old code (5 pass, 6 fail, all on
   assertions: `"c1"` for the record id, `refused` empty, no log lines). Queue
   and App-wiring tests, RED (1 pass, 13 fail, all on assertions).
2. `notification-action.ts`: `openNotificationResult` (`openNotification` wraps
   it), `openRoute(message, computer)`, `unopened` on the open decision, and an
   `onOpened` callback on `DecideDeps` so the dispatcher logs `open ok|fail`
   without opening the envelope twice.
3. `notification-dispatch.ts`: `route` dep removed; `navigate(route,
   {unopened})`, `refuse("unverified")` on an unopened tap, `log`, `source`,
   `unopenedNotice`.
4. `notification-route-queue.ts`: `{navigator, covered}` gate, `RouteOutcome`,
   `flush` returns boolean.
5. `notification-wiring.ts`: `route`/`title`/`archived` removed; `log` passed;
   the cold drain sends `source: "cold"`.
6. `App.tsx`: `routeGate`, `flushRoute` (`onReady` and the lock listener, one
   `requestAnimationFrame` later), `Alert` on an unopened landing, `navigate
   <outcome>` / `navigate flushed` lines. The queue carries
   `{route, unopened}`, so last-wins covers the notice too.
7. Deleted `notification-route.ts` and its test; changelog fragment added.

**Drift**
- `notification-route.test.ts` also held the only `foreground-presentation.ts`
  tests: moved verbatim to `test/foreground-presentation.test.ts` (plan
  corrected under Files).
- Two assertions in `notification-action.test.ts` (unopened `default` / `open`
  tap) now expect `unopened: "no-envelope"`, per Design 2.
- The dispatcher's `refuse` → `navigate("computers")` branch for a plain tap
  is unreachable, as it already was before this change (`decideAction` never
  refuses a plain tap); left untouched.
- The `openNotificationResult` and `unopenedNotice` tests cover new API, so
  they have no behavioural red.

**Mutations** (each reverted)
- `openRoute` → `msg.computer`: 2 fail (`an Open tap navigates to the
  plaintext's session`, `a project record: …`); 89 pass.
- `covered` dropped from the queue gate: 4 fail (`a ready navigator under the
  cover parks`, `navigator first, unlock later`, `re-covered before the
  deferred flush`, `two taps under the cover`); 10 pass.
- `App.tsx` gate `covered: false`: 1 fail (`the gate is the navigator AND the
  lock's cover`); 13 pass.

**Checks:** the notification, foreground, push, app-lock, deep-link,
pending-link, workflow-screens and native-sheets test files: 414 pass, 0 fail.
`tsc -p apps/mobile` clean; `biome check apps/mobile` clean. No schema or
protocol change. The full gate was not run here (the orchestrator's). The old
repro now reports 4 pass, but its (b) still passes a boolean gate, so its (b)
result proves nothing; the queue tests are the evidence for (b).

**Unverified:** `App.tsx` wiring is pinned by source-text tests only. On build 2,
a cold-start tap should land on the session, with app-log `tap default cold`,
`open ok`, `navigate parked-lock` (or `parked-nav`), `navigate flushed`.

### Fix round 1

*— claude-sonnet-5-5, 2026-11-29*

1. **HIGH, wrong project's record: FIXED.** The load-bearing assumption above
   was false: the seal authenticates the computer, not the record. Among the
   records with that key, `recordForProject` (`notification-action.ts`) now
   picks by the plaintext's `cwd`: the exact `project.cwd`, else the one folder
   that `fitPushMessage` could have clipped to it, else the one record whose
   project is unknown. Otherwise the result is `unknown-project` (a tap says it
   is unreadable; an action refuses `unverified`). Answer actions and the
   answered set use the same record. `App.tsx` adds each record's project to the
   directory peers (`withRecordProjects`, from `KEYCHAIN_STORE.list()`; if that
   read fails, several records give `unknown-project`).
2. **MEDIUM, fallback notice raised a false error: FIXED.**
   `isOwnFallbackNotice` requires the local `timeInterval` trigger AND
   `tn.kind` = `fallback`. Such a tap lands on Computers with no Alert and no
   `refused` line (`open fail no-envelope` is still logged). A remote push that
   copies `tn` still gets the notice. No route comes from `tn`.
3. **MEDIUM, unpinned notice and cold source: FIXED.**
   `test/notification-wiring.test.ts` runs the real wiring and expo adapter over
   a fake `expo-notifications`. The `App.tsx` half is pinned by source text only.

**Drift:** the plan did not list `notifications-expo.ts` logic or a record join.
Both are needed for findings 1 and 2. No directory-format, Swift or wire change.
`openInApp` (`notifications-expo.ts`) still takes the first matching record; `rg`
over `src` and `App.tsx` finds no caller, so it is left untouched.

**Red (before the fix):** records and wiring files, 4 pass, 9 fail, all on
assertions (e.g. expected B's id, received A's; the fallback tap). The
`App.tsx` project-join pin: 15 pass, 1 fail. The cold-source and options pins
were green before the fix (finding 3 is missing coverage), so mutations prove
them. The `withRecordProjects` test covers new API and has no behavioural red.

**Mutations** (each reverted; fail counts)
- exact match → first record: 8 (records).
- clipped-`cwd` match disabled: 1.
- `ownNotice` ignored by the dispatcher: 1 (own notice tap).
- trigger type ignored: 1 (remote push copying the hints).
- wiring drops `options`: 2 (cold start, remote push).
- wiring drops `source: "cold"`: 1.
- `App.tsx` drops `...options`: 1.
- `App.tsx` `computers` returns bare peers: 1.

**Checks:** notification, foreground, push, app-lock, deep-link, pending-link,
computer, workflow-screens and native-sheets tests: 499 pass, 0 fail.
`tsc -p apps/mobile` clean; `biome check .` clean. Full gate not run (the
orchestrator's script).

**Unverified (device, build 2):** that iOS reports the fallback's trigger as
`timeInterval` through expo (if not, the old false Alert shows); with two
projects paired, that a tap opens the pushing project's session. A `cwd` clipped
to 16 bytes could match a paired sibling when the pushing project is unpaired.

### Fix round 2

*— claude-sonnet-5-5, 2026-11-29*

1. **MEDIUM, the `withRecordProjects` join was untested: FIXED** (test only,
   no production change). Fix round 1's «The `withRecordProjects` test covers
   new API» was false: no test called it. Two tests in
   `test/notification-records.test.ts` now run the app's path over in-memory
   Keychains: `createComputerStore` (projects A and B, plus one record that
   goes unreadable after the directory named it), `rewritePushDirectory`,
   `readAnswerMaterial`, `withRecordProjects`. One asserts each peer's folder
   (records reversed; the broken one gets none). The other seals B's push to
   the directory's push key and opens B's record.

**Red** (the code was already right, so the red is by mutation; each reverted,
`test/notification-records.test.ts`, green 11 pass, 0 fail):

```
== return the bare peer
(fail) … > each peer gets its own record's folder; a broken record gets none
(fail) … > a push from B, sealed to the directory's key, opens B's record
 9 pass  2 fail
== join by position
(fail) … > each peer gets its own record's folder; a broken record gets none
 10 pass  1 fail
== broken entry not tolerated
(fail) … > each peer gets its own record's folder; a broken record gets none
(fail) … > a push from B, sealed to the directory's key, opens B's record
 9 pass  2 fail
restored: true
```

**Checks:** the `test/notification*` files and `push-directory.test.ts`: 123
pass, 0 fail. Mobile `tsc` clean; `biome check` on the changed test clean.
Full gate not run (the orchestrator's script). Device behaviour is still
unverified (build 2, as above).

## Review

*— claude-sonnet-5-5, 2026-11-29*

The brief asked for the signature `claude-opus-5-5`, but this session reports
`claude-sonnet-5-5`. That is the executor's model, in a fresh context only, so
shared blind spots are possible.

**REQUEST-CHANGES.**

1. **HIGH — a tap can open the wrong project's record**
   (`apps/mobile/src/notification-action.ts:181-206`, route at `:131`).
   All projects on one computer share its identity key (`serve.ts:752`,
   `identity.json` per configDir). The phone's push keys are shared too. So the
   AEAD authenticates the *computer*, not the record: the loop returns the first
   peer with that key, and `isRecordOfComputer` accepts every `c1.*`.
   Failure: projects A and B are paired and B sends a push. The tap routes to
   A's record, dials A's daemon, and B's session is not there. Repro
   (`.tentacle/tmp/<slug>/two-projects.test.ts`: peers `[A, B]`, same key,
   `turn_done` with `cwd: /home/me/b`): expected `c1.70f828031da59860` (B),
   received `c1.008248c075cd83e8` (A). The load-bearing assumption is FALSE.
   The record must also match the plaintext's `cwd`. Note that `cwd` is
   `config.cwd` (`serve.ts:378`), while the id hashes `projectKey(config.cwd)`
   (`serve.ts:773`). Answer actions use the same `computer.id` (that part
   predates this diff). No test has two records.
2. **MEDIUM — the app's own fallback notice now raises a false error.**
   `notifications-expo.ts` `scheduleFallbackNotice` sends only `data.tn`, with
   no `tp`. A tap on «Couldn't reach X — tap to answer» therefore gives
   `no-envelope`, and the new Alert says «Couldn't open this notification / It
   isn't readable on this phone», plus `refused unverified`. No failure mode or
   test covers it. Do not fix this by trusting `tn` for the route.
3. **MEDIUM — the unopened notice and the cold source are unpinned**
   (`App.tsx` `navigate`, `notification-wiring.ts` `navigate` and drain).
   Three mutations each survive (56 pass, 0 fail): App drops `...options`
   (no Alert, silent again); the wiring drops `options` (same); the wiring drops
   `source: "cold"` (the device log this plan relies on says `warm`).

**Gate:** the 4 touched test files: 61 pass, 0 fail. `bun run lint` and
`bun run typecheck` are clean. The full suite was not run (outside this brief).
**Mutations** (run against 3 notification test files, all reverted): `msg.computer` 2 fail;
`covered` dropped from `route` 3 fail, from `flush` 2 fail; no `refuse` 3 fail;
inverted uncover listener 1 fail; the three in finding 3 survive.
**Attacks:** two project records (finding 1); local notices (finding 2); the
route still never comes from `tn` (holds); `lock.current` is set during render,
before the effects that read it (holds); either navigator/unlock order sends
once (holds). Not verified: whether one frame is enough on device for the Modal
to dismiss. The premise table and Context repro on `main` were not re-run.
**Executor:** Execution's mutation claims matched where re-run in kind; the
plan's single-record assumption was checked only with one-record fixtures.

### Round 2

*— claude-sonnet-5-5, 2026-11-29* (same model as the executor, fresh context at round 1)

**REQUEST-CHANGES** (one test gap; no behaviour defect found in `git diff HEAD~1`).

1. **MEDIUM — the join that makes the HIGH fix work is untested**
   (`notification-action.ts`, `withRecordProjects`).
   `test/notification-records.test.ts:14` imports it and never calls it. Fix
   round 1's «The `withRecordProjects` test covers new API» is false.
   Mutation `return peer;`: 71 pass, 0 fail. In production no peer would then
   have a `cwd`, so with two projects paired every tap and answer would end in
   `unknown-project`. The `App.tsx` pin checks only the call's source text. A
   test is needed that feeds directory peers plus `ComputerEntry` records
   (paired and broken) into it, then opens B's push.

**Round 1 findings:** 1 holds (first-record mutation 6 fail; guessing
`records[0]` 3 fail; no clip ladder 1 fail). 2 holds (`ownNotice` ignored,
trigger check dropped, adapter mapping dropped: 1 fail each; expo's Swift
serializer emits `timeInterval` / `push`). 3 holds (cold source 1 fail, wiring
options 2, App options 1; bare peers in `App.tsx` 1).
**Regressions checked:** push `cwd` and pairing `project.cwd` are both
`config.cwd` (`serve.ts:378`, `:773`); the clip sizes seen match the ladder
(256, 64). `openInApp` has no caller. The old scratch repro still fails, as
expected: its two peers carry no `cwd`.
**Gate:** notification and foreground tests 111 pass, 0 fail; typecheck and lint
clean. `bun run test`: 21980 pass, 5 skip, 1 fail, in
`packages/mcp/test/connect.test.ts` (outside this diff; 8/8 pass alone).
All mutations were reverted. Device behaviour is not verified.

### Round 3

*— claude-sonnet-5-5, 2026-11-29* (same model as the executor)

**PASS.** Round 2's finding is fixed. `git diff HEAD~1` changes one test file
and this doc, with no production code. The two new tests run the real store,
directory write and read, and `withRecordProjects`, over an in-memory Keychain.
**Mutations** (`notification-records.test.ts`, each reverted): bare peer 2 fail;
join by position 1; broken entry not tolerated 2; broken peers dropped 1; first
record's folder for every peer 2.
**Checks:** the `notification*`, push-directory and foreground tests: 128 pass,
0 fail; `bun run typecheck` and `bun run lint` clean. The full suite was not
re-run this round (round 2's run is above). Device behaviour is not verified
(build 2).
