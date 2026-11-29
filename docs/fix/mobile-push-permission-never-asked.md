# fix/mobile-push-permission-never-asked — the notification permission is never asked on an install that finds its pairings already stored

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner)
> **Branch:** `fix/mobile-push-permission-never-asked`
> Type: fix · **Size:** S–M · **Blast:** contained · **Suited:** Opus plan, Sonnet exec, standard Review (+ simulator sweep before TestFlight build 2)
> **Changelog:** `changelog.d/mobile-push-permission-never-asked.fixed.md`

## Context

*— claude-opus-5-5, 2026-11-29*

**Problem (owner, 2026-11-29, first TestFlight build).** An approval ask was
sent, no notification arrived, and iOS Settings shows NO «Notifications» entry
for tentacle. iOS creates that entry only once the app has requested the
permission, so this install never asked.

**Evidence.**
- Serve log `~/assistant/.tentacle/serve.log`: every registration is the OLD dev
  build's `push-registered a3b1d932 sandbox` (last at :1197). Nothing new
  registered after the TestFlight install, and the daemon keeps sending to the
  old registration (`push-sent ask a3b1d932`, :1278).
- The OS prompt is requested ONLY from `PUSH.paired()` (`apps/mobile/App.tsx:3555`,
  in pairing `onDone`). Its predicate requires a pairing in THIS session:
  `pairedNow && hasComputer && !asked && permission === "undetermined"`
  (`apps/mobile/src/push-registration.ts:245-248`, called with `pairedNow: true`
  only at `push-manager.ts:376`). An install that finds its computers already in
  the Keychain never pairs, so it is never asked. That happens on an upgrade from
  another build of the bundle, and on a delete + reinstall (the Keychain survives
  both). No permission means no token, so it never registers
  (`planPushRegistration` → `no-permission`, `push-registration.ts:164`).
- The Settings row is a dead end. Every non-granted sync sets phase
  `notifications-off` (`push-registration.ts:417-418`), including `undetermined`,
  and `notificationsView` shows that phase's copy «Notifications are off for
  tentacle in iOS Settings» (`push-registration.ts:219-220`, `push-manager.ts:126-135`).
  But iOS has no such entry until the app asks. The toggle (shown ON and
  switchable) never asks either: `setEnabledForAll` only syncs
  (`push-manager.ts:290-298`).
- Decision 10's «explainer line» was never built. `paired()` goes straight to
  `platform.request()` (`push-manager.ts:379`). The `App.tsx:3552` comment («with
  its explainer») describes code that does not exist.
- `asked` is no app-owned memory. `readAsked` is `status !== "undetermined"`
  (`push-expo.ts:93-100`), the same fact as `permission`.

**Repro** (2026-11-29, `.tentacle/tmp/mobile-push-permission-never-asked/repro.ts`,
run with `bun <path>` from the repo root; its relative imports reach
`apps/mobile/src` of the checkout it sits in, which matched this branch's code):

```ts
// A computer already paired (Keychain survived a reinstall / TestFlight
// upgrade), OS permission `undetermined`, no pairing in this session.
import { createPushManager } from "../../../apps/mobile/src/push-manager.ts";

let permission: "undetermined" | "granted" = "undetermined";
let requests = 0;
let registers = 0;
const PUSH = createPushManager({
  store: { get: async () => undefined, setPush: async () => {} },
  toggle: { read: async () => ({ enabled: true, writable: true }), write: async () => {} },
  platform: {
    permission: async () => permission,
    request: async () => { requests += 1; permission = "granted"; return permission; },
    asked: async () => permission !== "undetermined",
    facts: async () => ({ token: "a".repeat(64), env: "production", key: "k".repeat(43) }),
  },
});
const client = {
  pushRegister: async () => { registers += 1; return { push: "on" as const, graceSeconds: 0 }; },
  pushUnregister: async () => {},
};
for (let i = 0; i < 3; i++) await PUSH.sync("mac", () => client); // launch + reconnects
const row = PUSH.viewForAll([{ id: "mac", name: "Mac" }], permission);
console.log(JSON.stringify({ requests, registers, permission, row }));
```

```
{"requests":0,"registers":0,"permission":"undetermined","row":{"enabled":true,"detail":"Notifications are off for tentacle in iOS Settings","switchable":true}}
```

Three link-ups produce zero OS requests and zero registrations. The row claims
an iOS Settings entry that does not exist.

**Constraints (owner).**
- Decision 10 (`docs/feat/mobile-push.md:406-409`, «asked only when needed and
  explained») still holds. Ask only when there is a reason (≥1 paired computer)
  and the OS says `undetermined`, with an explanation, once per INSTALL.
- The asked-flag must live where a reinstall clears it, so not the Keychain.
- Settings must never send the person to an iOS entry that does not exist.
  While `undetermined`, the row offers the ask itself.
- `fix/mobile-probe-dead-project` merges first and may touch `App.tsx`. This
  branch is rebased after it, so App.tsx wiring stays minimal.
- Ships in TestFlight build 2.

## Implementation

*— claude-opus-5-5, 2026-11-29* — **APPROVED** (orchestrator, owner-delegated; no AGENTS §7 trust rule is touched: the change is phone-local UI + OS permission, no wire, no persistence format, no broker)

### Load-bearing assumption

**A link coming UP is a reliable "there is a reason" moment that already runs
through the push manager, without pairing.** Proven:
- `PUSH.sync(computerId, …)` runs on every link-up of a paired computer
  (`App.tsx:1516-1523`). It is pinned by `push-wiring-guards.test.ts:25-29`.
- `sync` goes through the manager (`push-manager.ts:271-274`), so an ask placed
  in the manager needs NO new App.tsx trigger.
- After a grant, the same sync's registrar reads the permission again and
  registers. The registrar calls `deps.permission()` on every sync
  (`push-registration.ts:399-400, 414-424`), and `planPushRegistration` registers when
  `granted` and the hash is new this process (`:104-122`). The grant therefore
  registers the TestFlight token/env in the SAME link-up, and the daemon replaces
  the stale `a3b1d932` sandbox record. Its ring, `push-sent … <new id>`, is the
  device check.

> **Corrected in Execution (claude-sonnet-5-5): this was FALSE for the first
> connection.** `openComputer` resolves after `initialize`, which emits no link
> status. Only `RemoteClient.dial()` (a re-dial) calls `emitStatus` with `up`,
> and the watcher subscribes after that resolve. So `PUSH.sync` ran only after a
> drop and re-dial. The guard test pinned that the call exists in the source, not
> that it ever fires. The trigger is now `followLinkUp` in the link registry's
> `open` (addendum point 3). «No new App.tsx trigger» no longer holds.

### Preconditions

- The OS permission read never prompts (`readPermission`, `push-expo.ts:71-78`).
  The request prompts at most once per install (`requestPermission`, `:81-87`).
- `onChange` → `pushChanged` → `refreshPush` re-reads the OS permission and
  re-renders the row (`App.tsx:2974-2979, 2993-2998`). After an ask, the row
  updates with no new wiring.
- The phone-wide toggle is a Keychain item (`push-toggle-store.ts:24`). It is the
  person's decision and stays where it is. Only the new asked-flag avoids the
  Keychain.
- `expo-file-system` is already a dependency (`apps/mobile/package.json:23`).
  The app already writes to `Paths.document` (`app-log-fs-expo.ts:24`). The
  Documents directory lives inside the app container, which iOS deletes on
  uninstall and keeps on an upgrade of the same bundle id.
- `react-native`'s `Alert` is already used for confirmations (`App.tsx:2637,
  2831`).
- The e2e flows never meet an `undetermined` permission. Maestro grants every
  permission by default, and the only two flows that name permissions set
  `notifications: allow` (`e2e/flows/18-camera-denied.yaml:19-21`,
  `20-camera-close.yaml:18-20`). The new explainer therefore cannot cover a
  flow's screen.

### Design

#### Orchestrator decisions

The owner delegated the details; each one takes the recommended option.

1. **Trigger = link-up, through `sync` (chosen) and still at pairing.**
   Rejected: at app launch over the Computers list. That needs new App.tsx
   wiring (conflicts with probe-dead-project), and it asks before the person is
   using any computer. `paired()` keeps calling the same path, so a first
   pairing still asks right away.
2. **Explainer = a native `Alert` before the OS sheet (chosen).** Copy:
   - Title: «Get notified when a computer needs you».
   - Body: «tentacle tells this iPhone when a computer asks for your approval or
     finishes a task. iOS will ask you to allow it next.»
   - Buttons: «Not now» (cancel) · «Continue».

   Rejected: an in-app sheet, which needs render wiring in App.tsx. Also
   rejected: no explainer, which breaks decision 10's «explained». iOS's own
   prompt carries no app text for notifications, so the explanation must come
   first.
3. **Asked-flag = a file `tentacle-push-asked` in `Paths.document` (chosen),
   written BEFORE the explainer shows.** A kill mid-ask then never re-nags, and
   Settings still offers the ask. Rejected: the Keychain (survives a reinstall:
   the bug's own cause), and `Paths.cache` (iOS may purge it, which would nag
   again). Content: one line `v1`, but only existence is read.
4. **«Not now» consumes this install's automatic ask (chosen).** After that,
   only the Settings row asks. «Once per install» means never twice
   unprompted.
5. **Settings while `undetermined` (chosen):** the row shows the switch OFF and
   switchable, with detail «Turn on to get notified when a computer needs you —
   iOS will ask to allow it». Flipping it ON calls the OS request directly (the
   tap and the row text are the explanation, so there is no second explainer).
   The flag is written, then the normal `setEnabled(true)` sync registers on a
   grant. On a denial, iOS now HAS the entry, so the existing «off in iOS
   Settings» copy becomes true. Rejected: keeping the switch ON while
   `undetermined`. The person would have to flip it off and on to be asked, and
   ON is a lie while nothing can arrive.
6. **The phone switch stored OFF suppresses the automatic ask (chosen).** A
   person who turned notifications off is not asked unprompted. The Settings flip
   ON still asks.

**Pure decision** (`push-registration.ts`):
```ts
export interface PermissionAskInput {
  readonly hasComputer: boolean;        // ≥1 paired computer
  readonly enabled: boolean;            // the phone-wide switch
  readonly permission: PushPermission;
  readonly askedThisInstall: boolean;   // the Documents flag (NOT the OS status)
}
export function shouldAskNotificationPermission(i: PermissionAskInput): boolean {
  return i.hasComputer && i.enabled && !i.askedThisInstall && i.permission === "undetermined";
}
```
`pairedNow` is removed, because it is the bug. The copy is exported constants:
`PUSH_ASK_TITLE`, `PUSH_ASK_BODY`, `PUSH_ASK_LATER`, `PUSH_ASK_CONTINUE`,
`PUSH_ASK_ROW_TEXT`. The view rule goes in `notificationsView`: `permission ===
"undetermined"` gives `{ enabled: false, detail: PUSH_ASK_ROW_TEXT, switchable:
true }`, before the phase copy. `viewForAll` applies the same rule to its final
`{ ...view, enabled, switchable }` (`push-manager.ts:362`); there,
`computers.length === 0` stays as today.

**Manager** (`push-manager.ts`):
- `PushPlatform` gains `markAsked(): Promise<void>` and `explain():
  Promise<boolean>` (true = Continue). `asked()` now means "this install already
  ran its automatic ask" (the file exists). Its read failing counts as `true`, so
  the app does not nag.
- One private `askOnce(hasComputer)` keeps a single in-flight promise for the
  whole manager. It reads `permission` and `asked` and applies the predicate. If
  the ask is due, it sets an in-memory `askedThisSession = true`, runs
  `await markAsked().catch(() => {})`, then `if (await explain()) await
  request()`, then `onChange`.
- `sync`: `await ready(); await askOnce(true);` and then the registrar sync as
  today.
- `paired`: `await askOnce(hasComputer)` + `onChange`.
- `setEnabledForAll(…, true, …)`: if `computers.length > 0` and `permission() ===
  "undetermined"`, it waits for any in-flight `askOnce`, re-reads the permission,
  and if still `undetermined` runs `markAsked` + `request()` (no explainer). Then
  the loop runs as today. Turning the switch OFF never asks.

**Native adapter** (`push-expo.ts`, the ONE native file of the push path):
- `readAskedThisInstall()`: `new File(Paths.document, PUSH_ASKED_FILE).exists`,
  with a throw counting as `true`.
- `markAskedThisInstall()`: `.write("v1")`.
- `explainPushAsk()`: a Promise around `Alert.alert(PUSH_ASK_TITLE,
  PUSH_ASK_BODY, [{ text: PUSH_ASK_LATER, style: "cancel", onPress: → false },
  { text: PUSH_ASK_CONTINUE, onPress: → true }], { cancelable: false })`.
- The OS-status `readAsked` is deleted.

**App.tsx (minimal, three spots):**
1. The `PUSH` platform (`App.tsx:327-332`) gets `asked: readAskedThisInstall,
   markAsked: markAskedThisInstall, explain: explainPushAsk`.
2. The row renders only once the first OS permission read has landed too, so a
   granted person never sees one frame of the ask copy (the state starts
   `"undetermined"`, `App.tsx:2962`). At `App.tsx:2985-2989`, use
   `Promise.all([PUSH.ready(), readPermission().then(setPushPermission)]).then(()
   => setPushReady(true))`.
3. Fix the `App.tsx:3549-3555` comment (no false «explainer» claim; it now
   points to `askOnce`).

The toggle handler (`App.tsx:3660-3671`) is unchanged.

### Files

1. `apps/mobile/src/push-registration.ts`: the predicate, the copy constants, and
   (if `notificationsView` moves here) nothing else.
2. `apps/mobile/src/push-manager.ts`: `PushPlatform` fields, `askOnce`, `sync`,
   `paired`, `setEnabledForAll`, the undetermined view rule in
   `notificationsView` and `viewForAll`.
3. `apps/mobile/src/push-expo.ts`: the asked-file pair and the explainer Alert;
   drop `readAsked`.
4. `apps/mobile/App.tsx`: the three spots above.
5. Tests: `apps/mobile/test/push-registration.test.ts`, `push-manager.test.ts`,
   `push-wiring-guards.test.ts`, `push-expo-rules.test.ts`.
6. E2e: one new flow, `apps/mobile/e2e/flows/<next-free>-push-ask-undetermined.yaml`.
7. Docs: `docs/feat/mobile-push.md:406-409`, a one-line pointer: «asked at the
   first link-up or pairing of an install, see
   docs/fix/mobile-push-permission-never-asked.md».
8. `changelog.d/mobile-push-permission-never-asked.fixed.md`: «- **Notifications
   are asked for on an updated or reinstalled iPhone app.** The app used to ask
   only right after pairing, so an install that found its computers already
   paired was never asked and got no notifications; it now asks (once, with a
   short explanation) when it connects to a paired computer, and Settings offers
   the ask while iOS has not been asked yet.»

### Failure modes

- **Several computers' links come up at once.** The single in-flight `askOnce`
  produces one explainer and one request. Every sync awaits it, then registers
  on a grant.
- **«Not now».** The flag is set, nothing is requested, and the row shows the ask
  copy (switch off). There is no automatic ask again on this install. The
  Settings flip asks.
- **The app is killed or backgrounded with the explainer up.** The flag was
  already written, so there is no re-nag. Settings still asks. `sync` stays
  pending on a dead process, which is harmless.
- **The flag write fails** (Documents unwritable, near-impossible). The in-memory
  `askedThisSession` stops a second ask this launch. The next launch may explain
  once more. This is accepted and stated, and it is never a loop within a
  session.
- **The flag read fails.** It counts as asked: no automatic ask, the Settings
  ask still works.
- **Permission is denied or unavailable.** There is never an explainer or a
  request (the predicate and the `setEnabledForAll` guard). The row shows today's
  «off in iOS Settings» copy, which is true now that the entry exists, or
  unavailable.
- **The Settings flip races the auto explainer.** `setEnabledForAll` awaits the
  in-flight ask first and re-reads the permission. If it is no longer
  `undetermined`, there is no second request.
- **The phone switch is stored OFF.** No automatic ask.
- **A restore from an iCloud backup to a new phone** may restore the Documents
  flag. The automatic ask is then skipped, but the Settings row offers it, so the
  person is never stuck. Accepted.
- **The app lock is up when the link comes up.** The Alert can present above the
  RN lock screen (cf. eval/lock-own-window). Its text carries no session content,
  so nothing private is exposed. Accepted.
- **The old `a3b1d932` sandbox registration.** After a grant, the next sync
  registers the new token/env (process hash differs), which supersedes it on the
  daemon. If the old token later comes back APNs-`gone`, the daemon deletes it on
  its own. No phone action.
- **e2e:** notifications are always allowed (Preconditions), so existing flows see
  no Alert.

### Tests

Red before green: R1–R3 fail on the current code on their ASSERTION, not on a
missing symbol. Run them against `main` first and paste the red output into
Execution.

- **R1 `push-registration.test.ts`** (replaces `:450-462`): an ask with NO
  pairing this session. `shouldAskNotificationPermission({ hasComputer: true,
  enabled: true, permission: "undetermined", askedThisInstall: false })` is
  `true`. On old code, `pairedNow` is undefined, so it is false: red. The table
  then covers `hasComputer: false`, `enabled: false`, `askedThisInstall: true`,
  and granted / denied / unavailable, all `false`. Mutation: dropping
  `askedThisInstall` turns it red.
- **R2 `push-manager.test.ts`, row:** `notificationsView({ enabled: true, phase:
  "notifications-off" }, "Mac", "undetermined")` and `viewForAll([mac],
  "undetermined")` give `enabled: false`, `switchable: true`, and a `detail` that
  equals `PUSH_ASK_ROW_TEXT` and does not contain «iOS Settings». Old code says
  «…in iOS Settings», enabled true: red. The same call with `"denied"` keeps
  today's copy (non-vacuity of the rule).
- **R3 `push-manager.test.ts`, the bug's scenario** (the repro as a test): a
  computer already stored, `undetermined`, explain → true, request → granted.
  After 3 sequential syncs plus 2 concurrent syncs for `c1` / `c2`:
  `explains === 1`, `requests === 1`, `markAsked === 1`, and `pushRegister` is
  called (the first sync registers after the grant). Old code: `requests === 0`,
  red.
- **R4, «Not now»:** explain → false. Then `requests === 0`, the flag is set, a
  later sync gives `explains === 1` still, and `setEnabledForAll([c1], true)`
  gives `requests === 1` with no extra explain, then a register.
- **R5, asked this install already** (`asked → true`): sync gives explain 0 and
  request 0. The Settings flip ON still requests 1.
- **R6, the switch stored OFF:** sync gives explain 0. The flip ON gives request
  1.
- **R7, decided permission** (granted, denied, unavailable): explain 0, request 0
  on sync and on the flip. Granted registers as today.
- **R8, storage faults:** an `asked()` throw counts as asked (explain 0). A
  `markAsked` rejection still explains once, and a second sync in the same
  manager gives explain 1.
- **R9, a flip racing the auto ask:** start sync (explain pending), call
  `setEnabledForAll(true)`, resolve explain → true. Then `requests === 1`.
- **Adapt** the existing `paired()` tests (`push-manager.test.ts:264-303`) to the
  new platform fields. Their property (once, only undetermined, only with a
  computer) stays.
- **Guards** (source-text, repo pattern):
  - `push-expo-rules.test.ts`: `push-expo.ts` contains `Paths.document` and
    `PUSH_ASKED_FILE`. The asked functions do not mention `pushKeychain` /
    `SecureStore`. There is no `readAsked` reading `getPermissionsAsync`.
  - `push-wiring-guards.test.ts`: the App.tsx `PUSH` platform passes `markAsked:`
    and `explain:`.

  Mutation check for both: point the flag at `pushKeychain` and the guard goes
  red.
- **E2e** `<n>-push-ask-undetermined.yaml`, simulator, before build 2:
  `launchApp` with `clearState` and `permissions: { notifications: unset }`, the
  pairing subflow as in `push-placeholder.yaml`, then open the computer. Assert
  the explainer title is visible, tap «Not now», open Settings, and assert that
  `notifications-detail` shows the ask copy and the toggle is off. The OS sheet
  itself is not asserted: Maestro cannot reliably answer SpringBoard prompts
  (`push-placeholder.yaml:3`).
- **Device check** (owner, TestFlight build 2): the explainer appears on the
  first open of a paired computer, iOS Settings then lists «Notifications», and
  the serve log shows a NEW `push-registered <id> production` followed by
  `push-sent ask <new id>`.

## Execution

*— claude-sonnet-5-5, 2026-11-29*

**Load-bearing check: FAILED as written.** See the note under «Load-bearing
assumption». I did not stop the task. Addendum point 3, part of the approved
scope, names this failure as the probable root cause and orders «reproduce it
first, red before green», so I did that and fixed it there. **The orchestrator
should confirm this call.**

**Red before green.**
- Trigger, real in-process daemon (`connection.test.ts`, «a link that is ALREADY
  up»), with `followLinkUp` doing only the old bare `onStatus` subscription:
  `expect(received).toEqual(expected) · Expected - 3 + Received + 1` (received
  `[]`, expected `["link-open"]`), `0 pass 1 fail`. Green after adding the
  immediate call.
- R1–R3 on the unchanged sources: `push-manager.test.ts` 35 pass / 8 fail (R2,
  R3, R3b, R4, R5, R6, R8b, R9). R1 and its table failed in
  `push-registration.test.ts` (`Expected: true, Received: undefined`). R7 and R8
  are negative properties, so they were green on the old code.

**As built, in order.**
1. `push-trace.ts` (new, pure): `pushStep` (log with `ms`, plus the bound),
   `tracedPushPlatform` and `tracedPushSink`. Bounds: permission 10 s, facts
   25 s, env and token 10 s each (inside `push-expo.ts`), request 120 s because a
   person is answering. The explainer and the register RPC are logged but not
   bounded here. New log kind `push`.
2. `push-registration.ts`: the predicate, the copy constants, and `attempt`. A
   sync that throws now sets phase `failed`.
3. `push-manager.ts`: `askOnce`, the Settings-flip ask, the `undetermined` row
   rule, the sync reason in the log.
4. `link-status-watcher.ts`: `followLinkUp`.
5. `push-expo.ts`: the asked-file pair, the explainer, bounded env and token;
   `readAsked` deleted.
6. `App.tsx`: platform and log wiring, the trigger, the permission reads, the
   comment.
7. E2e flow `49-push-ask-undetermined.yaml` plus its entry in `e2e/run.ts`
   `FLOWS`, the `mobile-push.md` pointer, and the changelog fragment (it also
   mentions first-connection registration). No schema change.

**Drift from Implementation.**
- **The trigger moved** from the Sessions screen's watcher to `LINKS.open`, so
  every screen's dial counts. The watcher's `PUSH.sync` is gone and its memo
  dependencies are `[]` (Biome). **Visible consequence:** the Computers list
  dials paired computers, so the explainer can now appear at launch over that
  list. Decision 1 had rejected that timing.
- A link dialled while the app is held in the background also syncs at once. A
  needed explainer is then raised in the background, and a register attempt on
  that link ends as `failed` until the `up` on resume.
- The `undetermined` row rule does not apply to phase `failed`. Without this
  exception a hung permission read would show the ask copy and hide the failure.
- In the registrar, the permission read moved after the H2 debt drain, so a hung
  read cannot block an owed unregister.
- `App.tsx` reads the permission through `PUSH.permission()` (bounded and
  logged). `pushReady` is set even if that read rejects.
- `paired()` also awaits `ready()`.
- The worktree had no mobile dependencies, so I ran
  `bun install --frozen-lockfile`.

**Mutations** (each applied, seen red, reverted):

| mutation | red |
|---|---|
| drop `!askedThisInstall` | R1 table, R5, R8 |
| drop the in-flight ask (`asking ??` and the wait loop) | R3b, R9 |
| `sync` calls `syncOnce` instead of `attempt` | 3 `push-trace` tests (permission, facts, next sync) |
| drop the `request` bound | `push-trace` request test |
| flag read through `pushKeychain` | `push-expo-rules` flag guard |
| drop `markAsked:` in `App.tsx` | ask-wiring guard |
| drop `PUSH.sync` in `LINKS.open` | both trigger guards |
| no immediate call in `followLinkUp` | real-daemon test (the red run above) |

**Gate (scoped).** `bun test --parallel ./apps/mobile/test`: 6129 pass, 0 fail
(370 files). `tsc -p apps/mobile --noEmit`: clean. `biome check apps/mobile`:
clean. The full repo gate is left to the orchestrator.

**Not verified.**
- The e2e flow was not run (no simulator run). Its text assertion on
  `notifications-detail` and its `checked: false` selector are the likely weak
  points: `push-placeholder.yaml` warns that Maestro may not see RN text.
- `push-expo.ts` (`File`, `Alert`) is only type-checked and source-guarded. The
  device check in the plan still applies.
- If the explainer `Alert` were never presented, the ask would stay in flight,
  and syncs and the toggle would wait behind it until relaunch.
- The device evidence is **not fully explained**. The missing first-link sync
  explains «Not checked yet» and why the toggle fixed it. It does not explain why
  the re-pair showed no prompt, or how the old toggle path (which never requests)
  registered while iOS Settings had shown no Notifications entry. The new `push`
  log lines are the way to check this on the next build.

### Fix round 1

*— claude-sonnet-5-5, 2026-11-29*

Tests only, no production change: both review findings were unpinned behaviour in
correct code, so each red run is a mutation of that code.

- **Finding 1:** `link-status-watcher.test.ts`, with a fake `StatusSource`:
  each later `up` fires `link-up`; `reconnecting` and `stopped` fire nothing.
- **Finding 2:** `push-manager.test.ts` R10: while `explain` is still pending,
  the asked flag is set and was written once.

| mutation (applied, seen red, reverted) | red |
|---|---|
| delete `onUp("link-up")` | finding 1 test: `Expected - 2` (both `link-up` missing), 4 pass 1 fail |
| fire `link-up` on every state | finding 1 test: `Received + 2`, 4 pass 1 fail |
| `markAsked()` moved after `explain()` | R10: `Expected: true, Received: false`, 43 pass 1 fail |

**Gate (scoped).** `link-status-watcher`, `push-manager` and `connection` tests:
80 pass, 0 fail. `biome check` on the two changed test files: clean. `git status`
before this append listed only those two files. The full gate is left to the
orchestrator's script.

## Review

### Orchestrator addendum (2026-11-29 10:20, device evidence after the plan) — part of the APPROVED scope

*— claude-opus-5-5 (orchestrator)*

**What the owner saw on the TestFlight build 1 iPhone (iOS 18.3.1):**
- They re-paired `assistant` through the app (so `onDone` → `PUSH.paired(id, true)` ran). **No permission prompt appeared.**
- Settings → Notifications shows the switch **ON** with **«Not checked yet»** (phase `unknown`).
- iOS Settings → tentacle has **no Notifications entry**.

So the stored `asked`/`pairedNow` predicate is NOT the whole story. Either a platform call never settles (e.g. `permission()` / `getPermissionsAsync`, `asked()`, or `getIosPushNotificationServiceEnvironmentAsync`, which hang in this build), or the registrar's sync is never triggered (link `up` → `onStatus`). A throw would have shown «unavailable» copy, not `unknown`.

**Add to this fix:**
1. **App-log lines on every push step,** through the existing `APP_LOG` (same pattern as the `timing` lines in `connection.ts`):
   - permission read: value + ms;
   - `asked`: value;
   - explain / request: outcome + ms;
   - env read: value or failure;
   - token obtained: yes/no + ms, NEVER the token;
   - `pushRegister` sent / answer status;
   - sync triggered by: reason.

   This is how the next build's «Export logs» shows where it stops.
2. **A timeout on each native push call** (permission, request, env, token). A call that never settles becomes a logged failure with a phase the row can show, never a silent `unknown`. Test it red-before-green with a fake that never resolves.
3. **Check that a link `up` triggers the registrar sync on this path,** including a link that is already up when the push manager first runs. Add a test for it.

**Update 10:20.** Switching the Settings toggle OFF → ON fixed it on the device. The row went to «On — this computer can send notifications», and the serve logged `push-registered 9c0b2045 production` (the new device id from the re-pair). So the native calls work. What was missing is the TRIGGER: neither the re-pair (`PUSH.paired`) nor the link coming up started the registrar on that install, and only the toggle's `setEnabled` did. Point 3 above is the probable root cause: reproduce it first, red before green.

## Review

*— claude-opus-5-5, 2026-11-29* (requested signature; this session's model id is claude-sonnet-5-5, the same family as the executor line in the doc, so blind spots may be shared)

**REQUEST-CHANGES** (tests only; no HIGH, and no production defect found).

1. **MEDIUM**, `apps/mobile/src/link-status-watcher.ts:32-34`: deleting `onUp("link-up")` leaves the six touched test files green. `connection.test.ts:242-256` pins only `link-open`. The branch also removed the old source guard on `if (up) { PUSH.sync`. Failure: after that regression, a re-dial never syncs. A first sync that failed (drop, token timeout, daemon restart) is then not retried until a new link is opened. Needed: a fake `StatusSource` test where `up` fires `link-up` and other states fire nothing.
2. **MEDIUM**, `apps/mobile/src/push-manager.ts:366-367`: moving `markAsked()` after `explain()` leaves the same files green. Decision 3 and the "killed with the explainer up" failure mode are unpinned. Failure: a kill mid-ask leaves no flag, so the next launch nags again. Needed: assert the flag is set while `explain` is still pending.

**Gate:** typecheck and lint clean (2857 files). `bun run test`: 21947 pass, 5 skip, 0 fail (1501 files). The baseline names 3 opt-in skips; I did not identify the other 2 (the touched files have none). Touched files: 125 pass, 0 skip.

**Mutations** (`.tentacle/tmp/mobile-push-permission-never-asked/mutate.ts`; files restored, `git status` clean before this append). 14 of 18 went red: link-open, asked flag, phone switch, session flag, Settings ask, ask serialisation, asked-read fault, ask in sync, attempt catch, timeout, ask row, `viewForAll` override, Keychain flag, registry sync. Survivors: findings 1 and 2; `asking ??` (redundant with the wait loop and session flag); the zero-computer view rule (low).

**Premises:** "`PUSH.sync` runs on every link-up" was FALSE (corrected in the doc). TRUE: the registrar reads the permission on each sync; `onLinkStatus` keeps a Set, so `followLinkUp` and the screen watcher coexist; `dial()` emits `up`. `File.write` writes a missing file (`FileSystemFile.swift:112-119`).

**Attacks, no HIGH/MEDIUM:** reusing the `SessionsRoute` watcher (`stop()` clears `current`); a suspended or background dial (`up` fires on re-dial, per finding 1); `forget` racing a pending ask (the client getter is lazy); tracing keeps the error object, so `-32601` survives; logged fields carry no token. §7: no wire, broker or persistence-format change. Note: `probeAll` dials through `LINKS`, so the explainer can show over the Computers list at launch (follows from the registry trigger).

**Not done:** the e2e flow 49 / simulator run, the device check, and a red run on `main` (Repro, R1–R3).

### Round 2

*— claude-opus-5-5, 2026-11-29* (requested signature; the session's model id is claude-sonnet-5-5)

**PASS.** `git diff HEAD~1` (75a9c0f0) touches two test files and this doc, with no production code. Both round 1 findings are closed:
- Deleting `onUp("link-up")` now fails 1 test; firing it on every state also fails 1.
- Moving `markAsked()` after `explain()` now fails 1 test (R10).

The full mutation set was re-run with `link-status-watcher.test.ts` added: 16 of 18 red. The 2 survivors are the ones round 1 rated below MEDIUM (`asking ??`, the zero-computer view rule). R10 syncs on a polled condition, not a fixed sleep. The three tests files run for finding closure (`link-status-watcher`, `push-manager`, `connection`): 80 pass, 0 fail. Typecheck and lint clean. Sources were restored (`git status` clean before this append). The full suite was not re-run in this round.
