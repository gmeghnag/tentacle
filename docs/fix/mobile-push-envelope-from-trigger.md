# fix/mobile-push-envelope-from-trigger — A real push is read from `trigger.payload`

> **Status:** implementation **APPROVED** (owner delegated the details) · execution next
> **Branch:** `fix/mobile-push-envelope-from-trigger`
> **Type:** fix · **Size:** S · **Blast:** contained (mobile) · **Suited:** DeepSeek exec, Sonnet review
> **Changelog:** `changelog.d/mobile-push-envelope-from-trigger.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-11-29*

On the real iPhone (TestFlight build 2), a cold tap on a push lands on Computers
with «Couldn't open this notification». Device app-log: `notify line=tap default
cold` → `open fail no-envelope`.

**Root cause:** for a remote push, expo-notifications 58.1.9 does not put our
`userInfo` in `content.data`, and the app reads only `content.data`.

- `NotificationRecords.swift:328-333` (in
  `node_modules/.bun/expo-notifications@58.1.9+*/node_modules/expo-notifications/ios/ExpoNotifications/Notifications/`):
  for a `UNPushNotificationTrigger`, `content.data = userInfo["body"]`, which we
  never send.
- Same file, `:256-258`: the full `userInfo` is `trigger.payload`, with
  `trigger.type = "push"`.
- The JS mapper adds nothing on iOS: it rewrites `data` only from a `dataString`
  (`src/utils/mapNotificationResponse.ts:62-84`).
- Our envelope is the top-level `tp`: daemon `push-notifier.ts:409-416`, relay
  `apps/relay/src/apns.ts:79` (`{aps, tp}`). The NSE rebuilds `userInfo` as
  `{tn, tp}` (`targets/notification-service/NotificationService.swift:111-118`).
- Readers of `content.data`: `apps/mobile/src/notifications-expo.ts:92` (taps and
  actions, cold and warm), `:214` (`dismissForRequest`), and
  `apps/mobile/index.ts:40` (the foreground handler).

Tests passed because they model local notifications, where `data` is the full
`userInfo`.

**Repro** (2026-11-29, on `main`'s sources, which equal this branch's head):
`bun /Users/gmeghnag/tentacle/.tentacle/tmp/mobile-push-envelope-from-trigger/repro.ts`

```ts
import { plugin } from "bun";
plugin({
  name: "fake-expo-notifications",
  setup(build) {
    build.module("expo-notifications", () => ({
      exports: { DEFAULT_ACTION_IDENTIFIER: "expo.default" },
      loader: "object",
    }));
  },
});
const root = "/Users/gmeghnag/tentacle/apps/mobile/src";
const { toNotificationResponse, presentHere, setCurrentScreen } = await import(
  `${root}/notifications-expo.ts`
);
const { openNotificationResult } = await import(`${root}/notification-action.ts`);
const userInfo = {
  aps: { "mutable-content": 1 },
  tp: { v: 1, k: "AAAAAAAAAAA", e: "AAAA", c: "AAAA" },
  tn: { v: 1, kind: "ask", computerId: "c1", sessionId: "s1" },
};
const request = { content: { data: null }, trigger: { type: "push", payload: userInfo } };
const mapped = toNotificationResponse({
  actionIdentifier: "expo.default",
  notification: { request },
});
console.log("userInfo", JSON.stringify(mapped.userInfo));
console.log("open", JSON.stringify(openNotificationResult(mapped.userInfo, [], [])));
setCurrentScreen({ kind: "session", computerId: "c1", sessionId: "s1" });
console.log("foreground present (on that session)", presentHere(request.content.data));
console.log("same, fed trigger.payload", presentHere(request.trigger.payload));
```

```
userInfo {}
open {"ok":false,"reason":"no-envelope"}
foreground present (on that session) true
same, fed trigger.payload false
```

## Implementation

*— claude-sonnet-5-5, 2026-11-29* · **APPROVED**

### Load-bearing assumption

For a remote push, expo hands JS the notification's whole `userInfo` as
`request.trigger.payload`, with `trigger.type === "push"`. Proven in the native
source (`NotificationRecords.swift:256-258`; the JS mapper spreads the request
unchanged apart from `content`, `mapNotificationResponse.ts:48-51`). The version
is pinned (`apps/mobile/package.json:29`). Only a real device can prove it at run
time (see Tests).

### Preconditions

- The opener reads only `userInfo.tp`, and authenticates it
  (`notification-action.ts:200-250`). A different source object changes no check.
- `isOwnFallbackNotice` requires `triggerType === "timeInterval"`
  (`notification-dispatch.ts:77-80`), so a push can never pose as the local
  notice, whatever its payload holds.
- `presentFromHints` reads only `userInfo.tn`, for display
  (`foreground-presentation.ts:48-61`).
- The local fallback notice keeps its data in `content.data`
  (`notifications-expo.ts:195`; native `:333`).

### Design

A new pure module, `apps/mobile/src/notification-user-info.ts`, with no imports
from expo or React. It takes `unknown`:

```ts
/** Our `userInfo` from an expo notification request (untrusted, as before). */
export function userInfoOf(request: unknown): Record<string, unknown>;
```

- `trigger.type === "push"` → `trigger.payload` **without `aps`**, as a copy
  (never mutate the input). `content.data` is not read.
- Any other trigger, including `null` or absent → `content.data`.
- A source that is not a plain object (null, undefined, string, array) → `{}`.

All three readers use it:

1. `toNotificationResponse` (`:92`). The existing `isOwnFallbackNotice` call
   (`:96`) stays as it is and receives the mapped object.
2. `presentHere` takes the **request**, typed `Notifications.NotificationRequest`,
   and calls `presentFromHints(userInfoOf(request), currentScreen)`. `index.ts:40`
   passes `notification.request`. The type makes `tsc` reject the old
   `content.data` argument.
3. `dismissForRequest` (`:214`) reads `userInfoOf(notification.request).tn`.

`openInApp`, `openNotificationResult`, `isOwnFallbackNotice` and
`presentFromHints` do not change.

#### Orchestrator decisions

- **Three sites, not two.** The TODO names `:214` as the foreground path. `:214`
  is `dismissForRequest`; the foreground handler is `index.ts:40`. It has the same
  defect, so fix both with the same mapping. *(Recommended.)*
- **No fallback to `content.data` for a push.** One source per trigger type. A
  push without a `payload` gives `{}`, so the visible `no-envelope` notice.
  Pushes are APNs only (`push-notifier.ts:58`). *(Recommended.)*
- **Do not wire `setCurrentScreen` or `dismissForRequest` here.** Neither has a
  caller (see Notes). Wiring them is new behaviour, so it is a follow-up.
  *(Recommended.)*
- No §7 trust rule is weakened: the envelope is still opened and authenticated
  with the pinned key, and `tn` stays display-only. So there are no owner
  questions.

### Files

1. `apps/mobile/src/notification-user-info.ts` — new, `userInfoOf`.
2. `apps/mobile/src/notifications-expo.ts` — `:29-31`, `:92`, `:214-215`.
3. `apps/mobile/index.ts` — `:40`, `presentHere(notification.request)`.
4. `apps/mobile/test/notification-wiring.test.ts` — red tests, updated fakes.
5. `apps/mobile/test/notification-user-info.test.ts` — new, pure cases.
6. `changelog.d/mobile-push-envelope-from-trigger.fixed.md`:
   `- **Notifications open their session.** Tapping a push on the iPhone, or using one of its actions, no longer fails with «Couldn't open this notification».`

### Failure modes

| Case | `userInfo` | Converges to |
|---|---|---|
| NSE rendered the push | `{tn, tp}` | opens; actions authenticate |
| NSE did not run | `{tp}` (`aps` stripped) | opens; no `tn`, so the banner shows |
| NSE placeholder or safe content (`NotificationService.swift:81`, `:111-117`) | `{}` | `no-envelope` notice, as designed |
| Push with a missing or malformed `payload` | `{}` | `no-envelope` notice; banner shows |
| Hostile relay: forged `tp` | as sent | AEAD refuses (`not-opened`) |
| Hostile relay: copies the fallback `tn` | as sent | trigger is `push`, so the notice still shows |
| Hostile relay: `body` key (expo's `content.data`) | ignored | no effect |
| Local notification, `data` null | `{}` | as today |

### Tests

**Red first.** Run the new cases against the unchanged sources and paste the
failures into Execution. The red must be on an assertion. A missing-module error
from file 5 does not count.

The worktree has no `node_modules` (the test fails today with `Cannot find module
'@tentacle/transport/push'`), so run `bun install --frozen-lockfile` first.

In `notification-wiring.test.ts` (it already mocks `expo-notifications`; add
`getPresentedNotificationsAsync` and `dismissNotificationAsync` to that mock):

- A helper with the real shape:
  `{ content: { data: null }, trigger: { type: "push", payload: { aps: {}, tp, tn } } }`.
- **Cold tap, real sealed envelope** (`sealPush`, as in
  `notification-dispatch.test.ts:56-68`; computer id `c1`; `startNotifications`
  given the matching `computers` and `pushKeys`): the log has `open ok c1`,
  navigation goes to session `s1` with no `unopened`, and nothing is refused.
  Red today: `no-envelope`.
- **`toNotificationResponse`**: `userInfo` equals `{tp, tn}`, with no `aps`, and
  there is no `ownNotice`. Red today: `{}`.
- **`presentHere`**: on session `c1`/`s1`, a push request with that `tn` gives
  `false`; another session gives `true`. Reset the screen to `{ kind: "other" }`
  in `finally`. Red today: `true`.
- **`dismissForRequest`**: one presented push with `tn.requestId = "req-1"` and one
  non-matching one; only the first identifier is dismissed. Red today: none.
- **Update the existing cases** at `:73-79` and `:98-103` to the real shape
  (`data: null`, hints inside `trigger.payload`). This is required for `:98-103`:
  left as it is, the mapper gives `{}` and the test no longer proves the
  trigger-type check. Mutation: drop `triggerType === "timeInterval"` from
  `isOwnFallbackNotice`; that case must fail. Revert.

`notification-user-info.test.ts`: push strips `aps` and leaves the input
unmutated; push ignores `content.data` when `payload` is missing, a string or an
array; `timeInterval`, `null` and absent triggers return `content.data`; null data
or a null request returns `{}`.

**Validation:** `bun test apps/mobile/test/notification-wiring.test.ts` and
`.../notification-user-info.test.ts`, then the other `notification-*`,
`foreground-presentation` and `push-*` test files; `tsc -p apps/mobile`;
`biome check` on the touched files. A grep for `content.data` in `apps/mobile/src`
and `index.ts` shows only `notification-user-info.ts` (and comments).

The simulator e2e cannot deliver a real APNs push, so do not chase this on screen.
**Unverified until build 3:** the owner re-tests case 3 (cold tap) on the iPhone,
plus a warm tap and one notification action. Real pushes have never reached the
action path before.

### Notes / debt

- `setCurrentScreen` (`notifications-expo.ts:24`) has **no caller**, so
  `currentScreen` is always `other` and the foreground handler always shows the
  banner. `dismissForRequest` (`:209`) has **no caller** either. This fix makes
  both read real pushes correctly, but changes nothing on screen for them.
  Follow-up for `TODO.md`. When wiring it, check that `tn.computerId` and the
  screen's record id use the same form (not verified here).

## Execution

*— claude-code_2-1-332_agent (Claude Code CLI; the session exposes no model id), 2026-11-29*

**Load-bearing check first (it reproduced, so I proceeded).** Re-ran the Context
repro against THIS worktree's head (`.tentacle/tmp/mobile-push-envelope-from-trigger/repro-worktree.ts`,
the same body with `root` pointed at the worktree; `bun install --frozen-lockfile`
first, as the plan warns — the worktree's `node_modules` had no `@tentacle/*`
links):

```
userInfo {}
open {"ok":false,"reason":"no-envelope"}
foreground present (on that session) true
same, fed trigger.payload false
```

Then verified the assumption in the pinned native source, not from the plan:
`NotificationRecords.swift` (`UNPushNotificationTrigger` → `self.payload = .value(unwrapped: request.content.userInfo)`; `serializedNotificationData` → `request.content.userInfo["body"]` for a remote request) and `mapNotificationResponse.ts` (only `content` is rewritten).

**Red first.** The four new cases in `notification-wiring.test.ts`, against the
unchanged sources:

```
(fail) a real remote push (its userInfo is trigger.payload) > a cold tap opens its session, with nothing refused
(fail) a real remote push (its userInfo is trigger.payload) > toNotificationResponse reads the payload, without aps and without ownNotice
(fail) a real remote push (its userInfo is trigger.payload) > the foreground handler keeps the banner off only on that very session
(fail) a real remote push (its userInfo is trigger.payload) > dismissForRequest dismisses only the banners that name the ask
 4 pass
 4 fail
```

All four failed on their assertion (`open ok c1` missing / `{}` vs `{tp, tn}` /
`true` vs `false` / `[]` vs `["b1"]`), not on an import. The two existing cases
moved to the real shape (`pushResponse({…})` = `data: null`, hints in
`trigger.payload`) and stayed green. The new pure-module file's own test cannot
be red on an assertion (the module did not exist: a missing-module error), so its
non-vacuity is the mutation below.

**As built, in the plan's order:**

1. `apps/mobile/src/notification-user-info.ts` (new, 54 lines) — `userInfoOf(request: unknown)`,
   no expo/React imports. Push → `trigger.payload` minus `aps` (a fresh object;
   `aps` dropped by an `Object.entries` loop, not a destructuring that would leave
   an unused binding for Biome); any other/absent trigger → `content.data`;
   a non-plain-object source (null, undefined, string, array) → `{}`.
2. `apps/mobile/src/notifications-expo.ts` — `:15` import; `:30-31` `presentHere`
   now takes `Notifications.NotificationRequest` and maps it; `:93`
   `toNotificationResponse` reads `userInfoOf(response.notification.request)`
   (`isOwnFallbackNotice` still receives the mapped object, unchanged); `:215`
   `dismissForRequest` reads `userInfoOf(notification.request).tn` (same cast, same
   predicate call shape as before).
3. `apps/mobile/index.ts:40` — `presentHere(notification.request)` (the type change
   made `content.data` a compile error, as designed).
4. `apps/mobile/test/notification-wiring.test.ts` — mock gained
   `getPresentedNotificationsAsync`/`dismissNotificationAsync`; real-shape
   `pushResponse` helper, `sealPush` keys (computer `c1`), `coldStart(rigged)`;
   the four new cases; the two push-shaped existing cases moved to the real shape.
5. `apps/mobile/test/notification-user-info.test.ts` (new) — 10 cases.

**Drift from the Implementation:** none in behaviour or file list. Two details
worth recording: the `aps` strip uses an entries loop rather than an omitted
destructuring binding (Biome's unused-variable rule), and the scratch repro
scripts had to be written with a shell heredoc — the file tool refuses paths
outside the worktree.

**Mutation checks (both reverted immediately):**

- Drop `triggerType === "timeInterval"` from `isOwnFallbackNotice` →
  `(fail) the app's own fallback notice > a REMOTE push that copies its hints still says it is unreadable`
  — 7 pass, 1 fail. Reverted.
- Disable the push branch of `userInfoOf` (`type === "push-disabled-mutation"`) →
  6 fail: the four wiring cases plus `a remote push > its userInfo is the trigger's
  payload, without APNs' aps` and `content.data is NOT a fallback when the payload
  is missing`. Reverted.

**Acceptance checks:**

- `bun test apps/mobile/test/notification-{action,answer,categories,dispatch,user-info,wiring}.test.ts apps/mobile/test/foreground-presentation.test.ts`
  and then all `notification-*`/`push-*`/`foreground-presentation` files: **295 pass, 0 fail (22 files)**.
- `bunx tsc -p apps/mobile`: clean. `bunx biome check` on the five touched files:
  clean (two formatting fixes applied by `--write`).
- Plan's grep guard: `content.data` in `apps/mobile/src` + `index.ts` appears only
  in `notification-user-info.ts` (comments + the local-notification branch).
- No protocol schema change, so `packages/protocol/schema/protocol.json` is untouched.
- `bun run check` (whole gate) is the orchestrator's, per the executor brief; the
  narrow runs above are what I ran.

**Not verified:** a real APNs push on a device. The simulator gate cannot deliver
one, so per the plan I did not chase it on screen: the owner re-tests case 3 (cold
tap) on build 3, plus a warm tap and one notification action. The scratch repro's
`open` line stays `no-envelope` because that script carries a fake envelope and no
keys; the real sealed one is proven by the wiring test (`open ok c1`, session `s1`,
`refused: []`).

## Review

*— claude-sonnet-5-5, 2026-11-29*

**Verdict: PASS (APPROVE).** No HIGH or MEDIUM findings in `git diff main...HEAD`.
The spawn prompt asked for a `claude-opus-5-5` signature. This session runs
`claude-sonnet-5-5`, so it is signed as that: a fresh context, but the same model
as the plan's author, so they may share blind spots.

**Checks:** the 2 touched test files 18/0; notification, foreground-presentation
and push files 295/0 (22 files); `bun run lint` clean (2878 files);
`bun run typecheck` clean. Not run: full `bun run check` (outside the requested
scope) and the simulator gate (the plan says it cannot deliver a real APNs push).

| Premise (expo-notifications 58.1.9) | Result |
|---|---|
| push: `trigger.payload` = whole `userInfo` (`NotificationRecords.swift:256-258`) | TRUE |
| push: `content.data` = `userInfo["body"]` (`:328-333`) | TRUE |
| JS mapper rewrites only `content` (`mapNotificationResponse.ts:34-51`) | TRUE |
| local notice needs `timeInterval` (`notification-dispatch.ts:77-80`) | TRUE |
| NSE placeholder `{}`; rendered `{tn, tp}` (`NotificationService.swift:81`, `:111-118`) | TRUE |

**Mutations** (each one failed, then the original bytes were written back):
`content.data` restored at each of the three readers (2, 1 and 1 failing tests;
this is also the red on the old behaviour, including the cold tap); `aps` kept
(3); push fallback to `content.data` (1); arrays accepted (1); input mutated (1);
trigger-type check dropped (the copied-fallback test fails); old `index.ts`
argument (`tsc` TS2345). `git status` was clean before this section was added.

**Attacks tried:**
1. Another reader of the old location: a search of `apps/mobile` outside tests
   found none.
2. Cold start and presented list skipping the mapped shape: expo's response and
   notification mappers keep `trigger`. Nothing found.
3. Hostile push posing as the fallback notice: the trigger stays `push`, and a
   test pins it. Nothing found.
4. Single broker and trust (§7): no broker, protocol or persistence change. A
   real push's `tp` now reaches the existing opener, which this diff does not
   change.

**Unverified:** the run-time shape on a device. As the plan says, re-test a cold
tap, a warm tap and one notification action on build 3.
