# fix/push-computer-claim — a real push is refused as `wrong-computer` (name vs id)

> **Status:** implementation (APPROVED — orchestrator decisions below)
> **Branch:** `fix/push-computer-claim`
> **Size:** M · **Blast:** load-bearing (push trust boundary: app open path + NSE) · **Suited:** Opus plan + fresh-context Opus review, Sonnet exec
> **Changelog:** `changelog.d/push-computer-claim.fixed.md` (text in *Files*)

## Context

*— claude-opus-5-5, 2026-11-29*

Build 3's simulator QA (`.tentacle/tmp/qa-2911d-testflight/REPORT.md`): after the
envelope fix, a REAL daemon push tapped cold still lands on «Couldn't open this
notification». App log (`EVIDENCE-app-log-real-daemon-push.txt`):

```
2026-11-29T21:08:31.414Z info notify line=tap default cold
2026-11-29T21:08:31.527Z info notify line=open fail wrong-computer
```

QA control: the same push carrying the computer ID instead of the name opens the
session (`push-control-byid-landed.png`). Not a build-2 regression: it was masked
by `no-envelope` until bc2001bd.

The two ends disagree on what the sealed plaintext's `computer` is:

- **Daemon / protocol = display NAME.** `cli/serve.ts:380-384` passes
  `{ privateKey, name: identity.name }`; `push-notifier.ts:292,299,457` writes
  `computer.name` into the plaintext; the schema documents it as «A computer's
  display name on a push» (`protocol/src/push.ts:71`, used at `:274`). The Live
  Activity notifier does the same (`live-activity-notifier.ts:121-127,649`).
- **App = record ID.** `notification-action.ts:247` refuses a push unless
  `isRecordOfComputer(computer.id, message.computer)` (`computer-store.ts:107-109`:
  equal, or `<claimed>.` prefix) and filters project records the same way (`:252-257`);
  `notifications-expo.ts:170` (`openInApp`) repeats the check;
  `push-render.ts:154` and the NSE `PushRender.swift:188` put `message.computer`
  into the routing hints as `computerId`; `foreground-presentation.ts:38` compares
  it with the screen's computer id.

Both suites are green because each tests its own assumption: the daemon test
expects `computer: "gabriel-mac"` (`push-notifier.test.ts:269`), the app tests
seal `computer: "computer-1"` = the record id (`notification-action.test.ts:53`).
No test builds a push the daemon way and opens it the app way.

The record id IS a function of the pinned key: pairing returns
`computer.id = deviceIdOf(identity.publicKey)` (`pairing-handler.ts:217-221`;
`deviceIdOf` = sha256 hex prefix, `device-store.ts:129-131`), and the app files
`id = projectRecordId(computer.id, project.key)` = `<computerId>.<hash16>`, or the
bare computer id for a legacy record (`pairing-flow.ts:454-481`,
`computer-store.ts:97-99`). The pinned key (`computerKey`) already authenticated
the envelope (HPKE Auth, `notification-action.ts:224-232`). So the claim adds no
identity the key does not already carry — and as a name it collides (two Macs
named alike) and a phone-side rename must never move routing.

**Repro** (2026-11-29, `.tentacle/tmp/push-computer-claim/contract.test.ts`, run
with `bun test <path>`; imports the main checkout's sources, identical to this
branch's — `git diff --stat HEAD main -- apps/mobile/src packages/*/src` empty):

```ts
// Red-first contract: the daemon BUILDS a push (createPushNotifier + a real
// identity, the same `computer()` shape cli/serve.ts:380-384 passes), the app
// OPENS it (openNotificationResult) with the record recordFor() files at pairing
// from the result pairing-handler.ts:217-221 returns.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
const W = "/Users/gmeghnag/tentacle";
const { encodeBase64Url } = await import(`${W}/packages/protocol/src/index.ts`);
const { publicKeyOf } = await import(`${W}/packages/transport/src/push-seal.ts`);
const { createPushNotifier } = await import(`${W}/packages/daemon/src/push-notifier.ts`);
const { deviceIdOf } = await import(`${W}/packages/daemon/src/device-store.ts`);
const { writePushRegistration, readPushRegistrations } = await import(
  `${W}/packages/daemon/src/push-store.ts`
);
const { recordFor } = await import(`${W}/apps/mobile/src/pairing-flow.ts`);
const { openNotificationResult } = await import(`${W}/apps/mobile/src/notification-action.ts`);

test("a daemon-built push opens on the app that paired with it", async () => {
  const computerPriv = new Uint8Array(32).fill(9);
  const computerPub = publicKeyOf(computerPriv);
  const identity = { publicKey: computerPub, privateKey: computerPriv, name: "Gabriel's Mac", createdAt: 1 };
  const devicePush = new Uint8Array(32).fill(3);
  const configDir = mkdtempSync(join(import.meta.dir, "cfg-"));
  const DEV = "aaaaaaaaaaaaaaaa";
  writePushRegistration(configDir, {
    deviceId: DEV, token: "a".repeat(64), env: "sandbox",
    key: encodeBase64Url(publicKeyOf(devicePush)), registeredAt: 1,
  });
  const deliveries: { payload: unknown }[] = [];
  const notifier = createPushNotifier({
    now: () => 1_000,
    registrations: {
      registered: () => [DEV],
      read: (id: string) => readPushRegistrations(configDir).registrations.get(id),
      forget: () => {},
    },
    describe: () => ({ title: "t", cwd: "/proj/one" }),
    computer: () => ({ privateKey: identity.privateKey, name: identity.name }),
    sink: (d: { payload: unknown }) => { deliveries.push(d); return Promise.resolve("sent"); },
    graceMs: 0,
  });
  notifier.onPushEvent("S", { type: "update", update: {
    type: "permission_request", requestId: "r1", toolCallId: "c1", tool: "shell", title: "run",
    options: [
      { optionId: "allow_once", kind: "allow_once", name: "Allow" },
      { optionId: "reject_once", kind: "reject_once", name: "Deny" },
    ],
  } }, { clients: 0, devices: [] });
  for (let i = 0; i < 50; i++) await Promise.resolve();
  expect(deliveries).toHaveLength(1);
  const record = recordFor(
    { deviceId: DEV, computer: { id: deviceIdOf(identity.publicKey), name: identity.name },
      project: { key: "proj-one", cwd: "/proj/one", label: "one" } },
    { key: computerPub, addresses: ["127.0.0.1:1"] }, "phone", 1,
  );
  const pinned = [{ id: record.id, computerKey: record.computerKey, cwd: record.project?.cwd }];
  const opened = openNotificationResult(deliveries[0]?.payload, pinned, [
    { privateKey: encodeBase64Url(devicePush) },
  ]);
  expect(opened.ok ? "ok" : opened.reason).toBe("ok");
});
```

```
error: expect(received).toBe(expected)
Expected: "ok"
Received: "wrong-computer"
(fail) a daemon-built push opens on the app that paired with it [12.22ms]
 0 pass
 1 fail
```

Same reason string as the device log. (In the worktree, `apps/mobile` has no
`node_modules`; the committed test lives in `apps/mobile/test/` where the gate
resolves it — `apps/mobile/package.json:45` already has `@tentacle/daemon` as a
devDependency, used by e.g. `apps/mobile/test/session-link.test.ts`.)

## Implementation

*— claude-opus-5-5, 2026-11-29*

#### Orchestrator decisions

The owner delegated the details. Options considered:

- **(A) Daemon sends the id** (`computer = deviceIdOf(publicKey)`): a wire meaning
  change (`protocol.d` note), the owner's `serve` needs a new binary, and the app
  keeps cross-checking a value that is a hash of the key it just authenticated with.
- **(B, CHOSEN) The app routes by the authenticating key only; `computer` stays
  what the protocol says — a display name, never read for routing.** App + NSE
  only. No wire, schema or plaintext change → no `protocol.d` note, no
  `PROTOCOL_VERSION` move, **the owner's running daemon needs NO new binary**: its
  pushes open as soon as the fixed app is installed (next TestFlight build).
- (C) A new `computerId` field next to the name: a wire change for a value the
  phone can already derive from the key — rejected for the same reason as (A).

**Does (B) weaken an AGENTS §7 trust rule? No.** Identity = the pinned key
(§7 «identity with the user»; the key is the identity). Today the record is chosen
by `key AND claim`; after (B) by `key` alone, and the claim is no longer read for
any routing decision, so a sender can only ever land on records whose PINNED key
authenticated its envelope — exactly the set it could reach before. What is lost
is only the detection of a sender that is authenticated as X yet writes some other
string in a display field; with (B) that string decides nothing. The NSE already
takes the banner's name from the phone's own directory (`PushPipeline.swift:55`
`peer.name`), not from the plaintext. → Implementation **APPROVED**.

### Load-bearing assumption

**A record's computer is fully determined by its pinned `computerKey`**: every
record the app holds for one computer carries the same `computerKey`, and two
different computers never share one. Proof: `recordFor` sets
`computerKey: encodeBase64Url(payload.key)` for both the legacy and the project
shape (`pairing-flow.ts:460-481`), and `computer.id = deviceIdOf(publicKey)`
(`pairing-handler.ts:221`, `device-store.ts:129-131`) is a function of that same
key — so "same key ⇔ same computer id". `openNotificationResult` already narrows
project records by `other.computerKey === computer.computerKey`
(`notification-action.ts:254`); (B) just drops the redundant id-prefix term.

### Preconditions

- The envelope is authenticated against each pinned key before anything is read
  (`notification-action.ts:218-236`; `openPush` HPKE Auth, kid = AEAD aad,
  `protocol/src/push.ts:287-294`). Unchanged.
- `message.computer` has exactly these readers (grep `message.computer|msg.computer|.data.computer`):
  `notification-action.ts:247,256`, `notifications-expo.ts:170`,
  `push-render.ts:154`, `foreground-presentation.ts:38` (via the fake message of
  `presentFromHints`, `:56-59`), Swift `PushRender.swift:188`. All are rewired below.
- `openInApp` (`notifications-expo.ts:139-180`) has NO caller in `apps/mobile`
  (grep `openInApp\b`: only its definition) — a stale duplicate of
  `openNotification`.
- `setCurrentScreen` (`notifications-expo.ts:25`) has no caller, so
  `presentFromHints` today always sees `{kind:"other"}`: the hint's `computerId`
  is latent, but it must still carry a value the phone wrote (not the plaintext's).
- A record id is `<computerId>` or `<computerId>.<hex16>` and the computer id is
  lowercase hex (no `.`) — `computer-store.ts:97-99`, `device-store.ts:129-131`;
  `computerIdOf(record)` = `record.computerId ?? record.id` (`computer-store.ts:88-90`).
- The NSE picks the directory peer by kid (`PushPipeline.swift:30`,
  `PushDirectory.swift:109`); a directory peer's `computerId` is the RECORD id
  (`push-directory.ts:148` writes `computer.id`), so several project records of one
  computer share one kid. Their `name` is the computer's name (same pairing result).
- TS `render` and Swift `renderMessage` share one spec, the fixture
  `apps/mobile/test/fixtures/push-render-v1.json`, asserted by
  `push-render.test.ts` and `PushCoreTests.swift:153-192` (`bun run test:swift`,
  `package.json:32`).

### Design

1. **Open by key** (`notification-action.ts`): delete the claim check (`:247-251`)
   and the `isRecordOfComputer` term in the project filter (`:256`); the candidate
   records are `computers.filter(other => other.computerKey === computer.computerKey)`,
   then `recordForProject(…, message.data.cwd)` as today. `UnopenedReason`
   `"wrong-computer"` is removed (no path produces it; keeping a dead reason
   invites a later re-use). The `computer.id` returned is the record that matched
   by key + cwd.
2. **`openInApp`** (`notifications-expo.ts:139-180`): delete it and the
   `isRecordOfComputer` import (unused duplicate; one open path, `openNotification`).
   If the executor finds a caller after all, make it delegate to `openNotification`
   instead — never keep a second claim check.
3. **Hints carry the phone's own computer id, never the plaintext's.** The id put
   in `NotificationHints.computerId` is the COMPUTER id of the peer whose pinned key
   opened the push:
   - TS: `RenderPeer` gains `computerId: string` (`push-render.ts:132-134`);
     `hints()` uses `peer.computerId` (`:154`).
   - Swift: `RenderPeer` gains `computerId` (`PushRender.swift:163-169`);
     `hints()` uses `peer.computerId` (`:188`); `PushPipeline.swift:55` passes
     `computerId: computerIdOfRecord(peer.computerId)` — a new pure helper in
     `PushDirectory.swift`: the substring before the first `.` (the same rule as
     `isRecordOfComputer`, `computer-store.ts:107-109`; mirrors TS
     `computerIdOf`). Stripping the project suffix makes the hint independent of
     which project record the kid lookup returned first.
   - Fixture `push-render-v1.json`: every case's `peer` gains `"computerId"`, and
     the message's `computer` becomes a NAME different from it (e.g. message
     `"computer": "Gabriel's Mac"`, peer `"computerId": "c0ffee01"`), expected
     `hints.computerId` = the peer's id. Both implementations then fail if either
     reads `msg.computer` for the hint.
4. **Foreground compare** (`foreground-presentation.ts:38`): compare the screen's
   record id with the hint's computer id via
   `isRecordOfComputer(screen.computerId, <hint computer id>)`, so a project
   record's screen matches its computer's hint. `shouldPresent` takes the opened
   `{ computerId, sessionId }` (not a `PushMessage`), and `presentFromHints` stops
   faking a `PushMessage` (`:59`). Latent today (no `setCurrentScreen` caller), but
   it is the third reader of the claim and must not keep the name/id confusion.
5. **Protocol: comment only.** `protocol/src/push.ts:71` doc → «A computer's
   display name on a push. Display only: the phone routes by the pinned key that
   authenticated the envelope, never by this field.» No schema edit (the generated
   `protocol.json` carries no JSDoc; `protocol/test/json-schema.test.ts` stays green).
   Daemon untouched.

### Files

In dependency order (protocol → app TS → NSE Swift):

1. `packages/protocol/src/push.ts` — the `PUSH_COMPUTER_MAX` comment (:71).
2. `apps/mobile/src/notification-action.ts` — design 1.
3. `apps/mobile/src/notifications-expo.ts` — design 2.
4. `apps/mobile/src/push-render.ts` — design 3 (TS).
5. `apps/mobile/src/foreground-presentation.ts` — design 4.
6. `apps/mobile/test/fixtures/push-render-v1.json` — design 3 fixture.
7. `apps/mobile/targets/notification-service/PushCore/PushRender.swift`,
   `PushDirectory.swift` (helper), `PushPipeline.swift:55` — design 3 (Swift).
8. Tests: `apps/mobile/test/push-contract.test.ts` (new),
   `apps/mobile/test/notification-action.test.ts`, `push-render.test.ts`,
   foreground-presentation's test (grep `presentFromHints` in `apps/mobile/test`),
   `apps/mobile/native-tests/PushCoreTests/Tests/PushCoreTests/PushCoreTests.swift`.
9. `changelog.d/push-computer-claim.fixed.md`:
   `- **Tapping a push notification opens its session again.** A real push from your computer was refused as «Couldn't open this notification»: the app now recognises the computer by the key it paired with, not by its name.`

### Failure modes

- **Two paired computers with the same name** → routing is by key; each push
  lands on its own computer's records. Pinned by a contract-test case.
- **Phone-side rename / daemon-side rename** → the name is not read for routing;
  the banner keeps the directory's name. Pinned (contract case: daemon renamed
  after pairing still opens).
- **A hostile/confused paired daemon writes another computer's id or name in
  `computer`** → it opens only its OWN records (key-matched); it cannot land on
  another computer. Pinned: the old "claims ANOTHER computer" test is REWRITTEN to
  assert it opens on the key's own record (`computer.id` = the authenticating
  record), never on `computer-2`'s.
- **A push sealed by an unpinned/other key** → `not-opened` as today
  (`notification-action.test.ts:553-558` kid test, unchanged).
- **Several project records, cwd matches none / several** → `unknown-project`
  as today (`recordForProject`, `:154-170`); unchanged, still pinned.
- **Legacy record (id = computer id, no project)** → matched by key, then the
  `cwd === undefined` fallback (`:169`). Pinned by a contract case with a legacy
  `recordFor` result (no `project`).
- **Version skew** — none on the wire: an old daemon (the owner's running `serve`)
  sends exactly what it sends today, and the fixed app opens it; an old app with a
  new daemon is today's behaviour (daemon unchanged). NSE and app ship in one build.
- **NSE peer lookup returns a different project record of the same computer** →
  the hint's computer id is the record-id prefix, identical for all of them.
  Pinned by a Swift test of the helper (`"c1.0123456789abcdef"` → `"c1"`,
  `"c1"` → `"c1"`).

### Tests

All red on today's code first (§9), on the property's assertion, not an import error:

1. **`apps/mobile/test/push-contract.test.ts` (the ONE shared contract):** daemon
   builds (`createPushNotifier` + a real key, `computer()` returning
   `{ privateKey, name }` as `serve.ts:380-384` does) → app opens
   (`openNotificationResult` with the record `recordFor` files from the pairing
   result shaped as `pairing-handler.ts:217-221`, `id: deviceIdOf(publicKey)`).
   Asserts `ok`, the opened record id = the paired record's id, the message's
   session/request ids. Red today: `wrong-computer` (Repro above). Cases: project
   record; legacy record; two computers with the same name (each push opens on
   its own); computer renamed after pairing. Mutation check: re-add the claim
   check → red.
2. `notification-action.test.ts`: the `wrong-computer` expectations (`:462-468`,
   `:536`) become "opens on the key's record"; the fixture message's `computer`
   becomes a name (≠ any record id). Mutation: route by `isRecordOfComputer(id,
   message.computer)` again → red.
3. `push-render.test.ts` + fixture: `hints.computerId` = `peer.computerId` while
   `message.computer` is a name. Red today (hint = the name).
4. `PushCoreTests.swift`: the shared fixture (red today in Swift too — run
   `bun run test:swift`), plus the `computerIdOfRecord` helper cases.
5. Foreground test: a project-record screen id `c1.<hex16>` + hint `c1` +
   same session → not presented; other session → presented.

Gate: `bun run check` + `bun run test:swift`. Device: none needed for the logic;
the next TestFlight build's QA re-runs the real-daemon cold tap
(`.tentacle/tmp/qa-2911d-testflight/p1-push-cold.yaml`) against the owner's
UNCHANGED `serve`.

## Execution

*— claude-sonnet-5-5, 2026-11-29*

**Load-bearing check: holds.** `recordFor` writes `computerKey =
encodeBase64Url(payload.key)` for both record shapes, and `pairing-handler.ts`
returns `computer.id = deviceIdOf(identity.publicKey)`.

**Red first** (production code untouched):

- `push-contract.test.ts`: 4/4 fail, `Received: "wrong-computer"`.
- That file plus `notification-action`, `push-render` and
  `foreground-presentation`: 32 pass, 28 fail. The project-record screen case
  failed with `Received: true`.
- `bun run test:swift`, new fixture and old Swift: `Executed 18 tests, with 13
  failures`, all `testEveryRenderVectorMatches` (the hint was the name).

**As built:** Files 1–7 and 9 as planned (protocol comment; open by key and
`wrong-computer` removed; `openInApp` deleted; TS and Swift hints from
`peer.computerId`; `computerIdOfRecord`; foreground compare through
`isRecordOfComputer`; fixture; changelog). No schema change, so `protocol.json`
was not regenerated (`json-schema.test.ts` passes).

**Drift:**

- The worktree had no workspace dependencies, so no mobile test could load. Ran
  `bun install --frozen-lockfile` (no tracked change).
- The contract test imports `push-notifier`, `push-store` and `device-store` by
  relative path: the `@tentacle/daemon` index does not export them.
- `setCurrentScreen` has no production caller, but `notification-wiring.test.ts`
  calls it. That test passes unchanged.
- `shouldPresent` also shows the banner when the screen has no `computerId`.
- The old lookalike assertion (`computer-10`, same key → refused) is gone: the
  same key now means the same computer.

**Mutations** (each applied, seen red, reverted):

| Mutation | Result |
|---|---|
| Filter candidates by the plaintext's `computer` again | contract + action: 23 fail (all 4 contract cases) |
| TS hint = `msg.computer`, and foreground compares ids whole (one run) | 4 fail: 3 `push-render` (incl. the vectors), 1 project-record foreground case |
| `computerIdOfRecord` returns the whole id | Swift: 19 tests, 1 failure |
| Swift hint = `message.computer` (the pre-change code) | 13 failures (red run above) |

**Final:** 14 covering files: `183 pass, 0 fail`. `test:swift`: `19 tests, 0
failures`. `bunx tsc -p apps/mobile`: clean. `biome check` on `apps/mobile/src`,
`apps/mobile/test` and `push.ts`: clean. The full `bun run check` is left to the
orchestrator. No simulator e2e was run (the plan needs none).

**Unverified:** no test covers the `PushPipeline.swift` call that passes
`computerIdOfRecord(peer.computerId)` (it compiles under `test:swift`; the helper
is tested). The real-daemon cold tap is for the next TestFlight build's QA.

## Review

*— claude-opus-5-5, 2026-11-29* (fresh context; same model as the planner, different from the executor)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- **Gate:** `bun run test` 22232 pass / 5 skip (opt-in) / 0 fail; `bun run typecheck` clean;
  `bun run lint` clean (2883 files); `bun run test:swift` 19 XCTest pass, 0 fail.
  Touched TS files: 60 pass.
- **Mutation (non-vacuity):** (1) re-add the claim filter (`other.id` prefix =
  `message.computer`) in `notification-action.ts:248` → all 4 contract cases + the
  notification-action suite red; (2) hint back to `msg.computer` (`push-render.ts:156`)
  → render + fixture-vector tests red; (3) foreground `===` instead of
  `isRecordOfComputer` (`foreground-presentation.ts:46`) → project-record case red.
  Reverted; `git status` clean.
- **Premises:** checked TRUE — readers of `message.computer` all rewired (grep: none
  left in app/NSE); `openInApp` had no caller; answered-set keyed by the opened
  record id on both `has` (`notification-action.ts:308`) and `add`
  (`notification-dispatch.ts:147`), same record as before for honest senders.
- **Attacks tried:** (a) cross-computer landing via a forged `computer` — impossible,
  filter is by the authenticating pinned key only; (b) same-name computers — pinned
  by contract test; (c) NSE kid lookup returning a project record — hint stripped by
  `computerIdOfRecord`, Swift-tested; (d) `tn.computerId` used for trust — no, only
  the latent foreground decision reads it. All found nothing.
- **§7 trust boundary** (identity with the user): unchanged — the reachable record
  set is exactly the key's records, as before.
- **Not verified:** real-daemon cold tap on a device (the simulator e2e gate was not
  run in this review, so there is no e2e red→green pair); stays with the next TestFlight QA.
- **Executor behaviour:** followed the plan file-for-file; no drift found.
