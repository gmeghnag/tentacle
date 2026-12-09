# feat/web-grant-pairing — The paired phone mints, lists and revokes browser grants (web client S3)

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner)
> **Branch:** `feat/web-grant-pairing`
> **Size:** L · **Blast:** load-bearing · **Suited:** strong model executes; mandatory fresh-context Review red-teaming §7 pod-not-trusted (browser = untrusted client), protocol (both ends, strip schemas), don't-serialize-the-peer, logic-in-pure-modules
> **Changelog:** `changelog.d/web-grant-pairing.added.md`

Decision record: `docs/eval/web-client.md` (D1 threat model, D4 path B steps 2/4/5, D6 slice table — this is slice **S3**; owner Q1–Q5 and the mockup decisions at the end of its Review). Builds on S2 `docs/feat/web-grant-core.md` (merged `eaf1a0ac`): its `WebGrantStore`, `web` verdict and `web` principal are reused, not redone.

## Context

*— claude-opus-5-5, 2026-12-09*

S2 gave the daemon a memory-only grant store, a `web` verdict in
`DeviceAuthority` and a restricted `web` principal — but nothing can mint a
grant: the store is created per `serve` with the comment "Nothing mints one
until `device/web_grant` (S3)" (`packages/cli/src/serve.ts:939-941`). S3 adds
the minting path the eval designed (D4 steps 2, 4, 5): the **already-paired
phone** scans the browser's QR with its in-app scanner, shows ONE confirm sheet
(owner pick **3A**), and calls `device/web_grant` over its own E2E link; the
**daemon** decides and records. The phone also lists the grants
(`device/web_grants`) and revokes one (`device/web_revoke`), which closes the
browser's socket.

Scope is S3 only. The browser app (S5) and the relay mailbox that hands the
browser its computer card (S4) do not exist yet: S3 is driven by a **fake
browser card** — a QR string built by the same `formatWebPayload` S4/S5 will use,
plus a test-side X25519/ML-DSA key pair that dials the daemon as a Noise IK
initiator (the S2 `device-accept-web.test.ts` harness).

Owner constraints this slice implements:
- Grant defaults (Q2): scope **Chat**, **Read-only** selectable; duration
  **1 / 8 / 24 h, default 8 h**; daemon cap 24 h; memory only.
- QRLjacking mitigations (Q3): **in-app scanner only** (never an OS deep link),
  **origin shown and warned** when it is not `app.tentacle.so`, the **SAS**,
  least privilege.
- Approvals stay phone-only (Q4) — unchanged by S3.
- App text in **English** (owner 2026-12-08: the Italian in the mockups was for
  review only). The owner is colour-blind: no meaning carried by hue alone.

**Repro** (capability missing, 2026-12-09, branch at `eaf1a0ac`): a ripgrep for
`web_grant|WebGrant` over `packages/protocol/src`, `packages/client/src`,
`apps/mobile/src` and `packages/daemon/src/connection.ts` → `No files found`.
`Method` has `device/pair`, `device/push_*`, `device/live_activity_*` only
(`packages/protocol/src/methods.ts:362-403`). The only writer of
`WebGrantStore.issue` is the S2 test suite.

## Implementation

*— claude-opus-5-5, 2026-12-09* · **APPROVED** (orchestrator decisions below; none weakens an AGENTS §7 trust rule)

### Load-bearing assumption

**A connection's principal is fixed at the handshake and checked on the daemon's
side before any device-only method runs, so `device/web_*` gated on
`principal.kind === "device"` is unreachable from a browser, a pod, a pairing
key or the plain route.** Proof:
- The principal is set once in the constructor (`connection.ts:197`, `:344`,
  default `token`) and "never upgraded in place" (`connection.ts:226-229`).
- A `web` principal is stopped by the S2 allowlist right after `initialize`,
  before any other dispatch (`connection.ts:485-489` →
  `web-allowlist.ts:62-66`: a method outside `WEB_CHAT_METHODS` is denied); a
  `pairing` principal is stopped next (`connection.ts:494-501`).
- A `token` principal (the plain route, a pod's `serve --stdio`, the
  in-process worker — `connection.ts:344`) reaches the `switch`; the device-only
  pattern refuses it there (`DevicePushRegister`, `connection.ts:848-857`).
- `device-accept.ts` builds only `device`, `web` or `pairing` principals from
  the verdict of the completed handshake (`device-accept.ts:290-345`) — so a
  device principal is a key in THIS project's registry with its pinned ML-DSA
  fp (`device-authority.ts:251-281`).

### Preconditions

- **Grant store (S2):** `WebGrantStore.issue` checks ttl `(0, 24 h]`, ≤ 4 live
  per issuer, duplicate live key; leaves "issuer may mint / registry key /
  session daemon-hosted" to the caller (`web-grants.ts:1-11`, `:82-117`).
  `size()` is documented as "S3's list" (`web-grants.ts:196-199`); there is no
  enumerator yet — S3 adds `list(now)`.
- **Revoke closes now:** `DeviceAuthority.revokeWebGrant(id)` revokes in the
  store and closes the `web:<id>` live set immediately
  (`device-authority.ts:396-404`); the 1 s poll closes on expiry/idle/issuer
  removal (S2 Execution item 3).
- **Admission:** `authorize` admits a grant key only when its issuer is still a
  device here (`device-authority.ts:298-318`); a registry key is checked first
  (`:261-281`) — so a grant for a registry key would be dead weight; S3 refuses
  it at issue time.
- **Memory only:** the store holds a `Map` and writes nothing
  (`web-grants.ts:6-7`, `:73-76`); `serve` creates it per process
  (`serve.ts:941`).
- **Live sessions:** `SessionHost.get(id)` returns only a LIVE session
  (`session-host.ts:1247-1250`); a browser can attach only to a live one (S2
  refuses `reopen`/`create`, `web-allowlist.ts:77-86`). `session/list` entries
  carry `archived: boolean` (`protocol/src/session.ts:2814`).
- **Device-only RPC pattern, client side:** `RemoteClient.pushRegister` —
  reject when not up, `this.call(peer, Method…, params)` (`remote-client.ts:1470-1477`);
  method ↔ schema registration in `methods.ts:590-593`.
- **New methods are free** (AGENTS §7 forward compatibility; eval D4 "Protocol
  class"): an older daemon answers `MethodNotFound`. No `protocol.d/` note.
  `protocol.json` is generated: the executor runs `bun run schema:export`
  (`package.json:20`) so the drift gate (`protocol/test/json-schema.test.ts:38`)
  stays green.
- **QR codec precedent:** `pairing.ts` — strict `decodeBase64Url`
  (`pairing.ts:95`), `parsePairingPayload`/`formatPairingPayload`
  (`:219`, `:278`), a payload `v` of its own (`:7-12`).
- **SAS precedent:** `pairingSas` over `prefix ‖ Cx ‖ fp(C) ‖ Dx ‖ fp(D)`, 32-byte
  arguments enforced (`transport/src/pairing-sas.ts:26-63`), re-exported on the
  `@tentacle/transport/noise` subpath the app already loads
  (`noise-channel.ts:69-75`).
- **Deep links never carry a web QR:** `pairingTextFromUrl` accepts only the
  `tentacle://pair?` prefix (`apps/mobile/src/deep-link.ts:35`, `:53-61`).
- **Phone facts:** a paired computer record holds the pinned `computerKey`, the
  optional `computerPqId` (absent on a v1 record) and `project.label`
  (`apps/mobile/src/computer-store.ts:40-80`); the camera is ONE native seam
  (`scanner.tsx:1-14`) with pure permission/lifetime modules
  (`camera-access.ts`, `scan-session.ts:1-22`); device authentication with a
  custom prompt is `lock-auth.authenticate(prompt)` (`lock-auth.ts:82-100`), as
  a notification's Approve does. Settings is app-wide over every paired
  computer, reaching each link through `CLIENTS.get(id)` (`App.tsx:3838-3851`).
- **Peer concurrency:** every new daemon handler is synchronous — no await, no
  lock (AGENTS §7 "Don't serialize the RPC peer").

### Design

**1. Protocol — `packages/protocol/src/web-grant.ts` (new) + `web-payload.ts` (new).**
Strip schemas (never `.strict()`), all bounded:
- `device/web_grant` params `{ browserKey: b64url (43 chars = 32 B), browserPqId:
  b64url 32 B, label: string ≤ 64, origin: string ≤ 200, sessionId, scope:
  "chat" | "read", ttlMs: int, > 0, ≤ 24 h }` → result
  `{ granted: true, grantId, expiresAt } | { granted: false, reason: string ≤ 40 }`.
  Known reasons as constants: `ttl`, `issuer-cap`, `duplicate-key`,
  `registry-key`, `session-not-live`, `unavailable`. `reason` is a bounded
  string, not an enum, so a newer daemon's reason never fails an older phone's
  parse (the phone maps unknown → a generic line).
- `device/web_revoke` `{ grantId }` → `{ revoked: boolean }`.
- `device/web_grants` `{}` → `{ grants: WebGrantInfo[] (≤ 64) }`,
  `WebGrantInfo = { grantId, label, origin, sessionId, sessionTitle?, scope,
  issuedAt, expiresAt, connected: boolean, mine: boolean }`.
- `Method.DeviceWebGrant|DeviceWebRevoke|DeviceWebGrants` + their
  `methods.ts` schema entries; exported from the package index.
- `web-payload.ts`: `tentacle://web?v=1&k=<b64url Bx>&q=<b64url fp(Bq)>&r=<b64url
  16 B rv>&o=<origin>&n=<label>` (eval D4 step 1) — `parseWebPayload` (refusals:
  not our prefix, a `tentacle://pair` QR → `pairing-qr`, other `v`, bad key /
  fp / rv length, label/origin over cap or with control characters) and
  `formatWebPayload` (S3's fake browser card; S4/S5's producer). Its `v` is the
  payload's own version (the `pairing.ts:7-12` rule). `rv` is parsed and
  carried but unused until S4.
- `webOriginVerdict(origin)` → `official` (exactly `https://app.tentacle.so`) |
  `foreign` (any other parseable `http(s)` origin) | `invalid` — pure, in
  `web-payload.ts`.

**2. Transport — `packages/transport/src/web-sas.ts` (new).** `webSas(Cx, fp(C),
Bx, fp(Bq))`, the `pairingSas` shape with prefix `tentacle-web-sas/1` (eval D4
step 4), 32-byte arguments enforced, re-exported beside `pairingSas` on the
`noise` subpath. Byte order and output (6 digits, `formatPairingSas` grouping)
are part of the definition — S4's browser must agree byte for byte.

**3. Daemon.**
- `WebGrantStore.list(now)` → live grants (copies), and `connected(id)` read via
  the existing connection count (`isConnected(id)`).
- `DeviceAuthority` (it owns the registry snapshot and the store):
  `issueWebGrant(issuerId, input)` → refuses `registry-key` when
  `deviceIdOf(browserKey)` is in `snapshot.devices` or `snapshot.adoptable`
  (`device-authority.ts:260-261`), `unavailable` when built without a store,
  else `store.issue`; audits `web-grant <id8> by <issuer8> scope=<s> ttl=<h>h`
  (ids only — never keys, labels or origins). `listWebGrants(callerId)` maps
  `list()` to `WebGrantInfo` minus the title, `mine = issuer === callerId`.
  `revokeWebGrant` (S2) is reused as is.
- `Connection` gets an optional `webGrants?: WebGrantIssuer` (an interface of
  those three methods). `device-accept.ts` passes `authority` to every
  connection it builds (`device-accept.ts:305-308`); the plain route, pod daemons
  and the worker never pass it.
- Handlers in the device-only block (next to `DevicePushRegister`,
  `connection.ts:848`), each synchronous:
  1. `principal.kind !== "device"` → `Unauthorized` ("only a paired device may
     manage browser grants"). A `web`/`pairing` principal never gets here
     (allowlist / pairing gate) — two layers, each pinned by a mutation.
  2. no `webGrants` → `MethodNotFound` (a host without the device route).
  3. `web_grant`: decode keys (bad length → `InvalidParams`);
     `this.host.get(sessionId)` undefined → `{granted:false, reason:"session-not-live"}`;
     else `issueWebGrant(principal.id, …)`. The issuer is the PRINCIPAL's id,
     never a parameter.
  4. `web_grants`: `listWebGrants(principal.id)`, `sessionTitle` filled from
     `this.host.get(sessionId)` when live.
  5. `web_revoke`: `revokeWebGrant(grantId)` → `{revoked}`. Any device of this
     project may revoke any grant on this daemon (decision 2).

**4. Client — `RemoteClient.webGrant / webRevoke / webGrants`**, the
`pushRegister` shape (`remote-client.ts:1470-1477`), schema-validated by the peer.

**5. Phone (pure modules decide, components render — AGENTS §7).**
- `web-grant-sheet.ts` — the ONE-sheet view-model (owner 3A). Input: the parsed
  payload, the paired computers (connected ones), their live sessions
  (`archived === false`), the person's choices. Output: rows
  `Address`, `Browser` (marked "as it describes itself" — the label is
  browser-chosen), `Computer`, `Project`, `Session`, `Access` (Chat — "approvals
  stay on this phone" / Read-only), `Duration` (1 h · 8 h · 24 h, default 8 h),
  the SAS line "Does the browser show 482 913?", and the buttons. Origin:
  `official` → plain row; `foreign` → a warning block with an icon AND the text
  "Warning: this code doesn't come from tentacle. Don't continue.", the primary
  button reads "Connect anyway", Cancel first; `invalid` → refused, no Connect.
  Default target: the most recently active live session of the connected
  computer last used; Computer/Session rows expand to an inline choice list
  inside the same sheet. Refusals with their own copy, Connect disabled with the
  reason visible (empty-action rule): no connected computer; no live session;
  a v1 record without `computerPqId` ("Pair this computer again"). The SAS is
  `webSas(pinned computerKey, pinned computerPqId, k, q)` — from what the phone
  pinned at pairing, never from the QR. `grantParamsOf(view)` builds the wire
  params.
- `web-grant-flow.ts` — reducer: `scanning → confirm → authenticating →
  granting → granted | failed`. The scanner intake accepts only
  `parseWebPayload` success (a pairing QR → "This is a pairing code — use Add
  computer"); authentication failure returns to `confirm` with no RPC; result /
  error mapping: each known reason → its sentence, unknown → generic,
  `MethodNotFound` → "Update tentacle on <computer> to connect browsers", not
  connected → "<computer> is offline".
- `web-grants-list.ts` — the «Connected browsers» view-model across computers:
  rows "<label> · <project> · <Chat|Read-only> · expires 18:40", a status WORD
  ("Connected" / "Not connected") never colour alone, "Disconnect" with
  pending/failed states, an older daemon's row ("Update tentacle on <computer>"),
  sorted by expiry. Refreshed on screen focus and after each grant/revoke.
- Components (dumb): `screens/ConnectBrowserScreen.tsx` (the camera preview via
  the existing `scanner.tsx` seam + `WebGrantSheet`), `ui/WebGrantSheet.tsx`,
  and in `SettingsScreen.tsx` a "Browsers" section: the row "Connect a browser"
  and the «Connected browsers» rows. `App.tsx` wiring: the route, the per-computer
  `CLIENTS.get(id)` calls, `lock-auth.authenticate("Connect a browser to <project>")`
  before `webGrant`. The scanner hook in `scanner.tsx` is typed to the pairing
  stage; widen it to a boolean "at intake" input (the smallest diff) so both
  screens share the ONE `expo-camera` import — record the exact shape in
  Execution.
- No deep link: `tentacle://web` is never routed (`deep-link.ts:53` already
  returns `undefined`); a test pins it.
- The phone stores nothing about grants (the daemon's memory is the truth).

#### Orchestrator decisions

Each the recommended option; none weakens a §7 trust rule.
1. **Refusals are a result, not an RPC error** (`granted:false, reason` as a
   bounded string). Alternative (RpcError codes): the phone would parse error
   messages. Rejected.
2. **Revoke and list span the daemon, not only the caller's grants** (`mine`
   flag shown). Revoking only reduces access; one person owns the project's
   phones. Alternative "own grants only" would leave a second phone unable to
   cut a browser the first one let in. Mint stays per-issuer (S2 cap of 4).
3. **Device authentication before every grant** (`lock-auth.authenticate`),
   per eval D4 "a paired-but-lost phone". On a device with no passcode at all
   (`capability() === "none"`) the grant proceeds — the phone itself is
   unprotected and no app lock can exist there; the sheet says so in one line.
4. **A foreign origin warns, does not block** (owner Q3: "shown and warned"):
   "Connect anyway", Cancel first; an unparseable origin is refused.
5. **Target session = the phone's most recent live session, changeable in the
   sheet.** The browser QR names no computer (eval D4 step 1), so the phone
   picks; Settings is app-wide (`App.tsx:3838`).
6. **The browser label is shown as self-described** and bounded (64 chars, no
   control characters), on both ends.
7. **No `protocol.d/` note** — three additive methods (eval D4).
8. **The first-connect push to the phone** (eval D4 mitigation list) is left
   to S5, where a browser can first connect; not in owner Q3's list of
   required v1 mitigations.
9. **The changelog fragment ships now** (`added`): the phone entry is
   user-visible, phrased honestly as the phone side of browser access.

### Files

Dependency order:
1. `packages/protocol/src/web-grant.ts` (new), `web-payload.ts` (new),
   `methods.ts` (3 methods + schema entries), `index.ts` (exports);
   `bun run schema:export` → `packages/protocol/schema/protocol.json`.
2. `packages/transport/src/web-sas.ts` (new), `noise-channel.ts` (re-export).
3. `packages/daemon/src/web-grants.ts` (`list`, `isConnected`),
   `device-authority.ts` (`issueWebGrant`, `listWebGrants`, `WebGrantIssuer`),
   `device-accept.ts` (pass `authority` as `webGrants`), `connection.ts` (option
   + three handlers).
4. `packages/client/src/remote-client.ts` (three methods).
5. `apps/mobile/src/web-grant-sheet.ts`, `web-grant-flow.ts`,
   `web-grants-list.ts` (new, pure); `scanner.tsx` (stage widening);
   `screens/ConnectBrowserScreen.tsx`, `ui/WebGrantSheet.tsx` (new);
   `screens/SettingsScreen.tsx`; `App.tsx` (route + wiring).
6. `changelog.d/web-grant-pairing.added.md`.
7. Tests (below).

### Failure modes

| Case | Convergence |
|---|---|
| A browser (`web`) calls `device/web_*` | Allowlist denies (`Unauthorized`) before dispatch; store untouched. Red test. |
| A pod / plain-route / worker (`token`) calls them | `Unauthorized` at the principal check; capability absent there anyway. Red test (with an issuer injected, proving the PRINCIPAL check, not the absence). |
| A `pairing` key calls them | Pairing gate (`connection.ts:494-501`). |
| Session closed/archived between the list and Connect | `session-not-live` → the sheet says so, re-lists sessions. |
| Session closes after the grant | The browser's `session/open` fails (S2: no reopen); grant expires by idle/absolute. Listed until then. |
| 5th grant from one phone / duplicate key / bad ttl | `issuer-cap` / `duplicate-key` / `ttl` → named sentence; nothing recorded. |
| Browser key = a registry device key | `registry-key`; nothing recorded (it would never be admitted as `web`). |
| Malformed key/fp length, oversized label/origin | `InvalidParams` from the daemon's decode / the schema caps; the phone's parser refused it first. |
| Older daemon | `MethodNotFound` → "Update tentacle on <computer>…"; never retried in a loop. |
| Phone link drops mid-grant | The RPC rejects → `failed` "<computer> is offline"; if the daemon did issue, the grant appears in «Connected browsers» on the next refresh and can be revoked (no silent orphan). |
| Revoke while the browser is connected | `revokeWebGrant` closes its socket at once (`device-authority.ts:400-404`); next handshake denied. Test. |
| Revoke of an unknown/expired id | `{revoked:false}`; the list refresh drops the row. |
| Issuing phone revoked | S2 cascade (`revokeIssuer` at the tick, issuer check in `authorize`). Unchanged. |
| Daemon restart | Every grant gone (memory); the list is empty; the browser is denied. Test. |
| Auth (Face ID) fails / cancelled | Back to `confirm`; no RPC. Test. |
| A phishing page fires `tentacle://web?…` as a link | Not routed (`deep-link.ts:53`). Test. |
| A relay-substituted card (S4) | The phone's SAS uses its PINNED computer key; a browser given another card shows another code. S3 pins the computation; the comparison is the person's. |
| Concurrency | Handlers synchronous; no lock on `Connection` (§7). |

### Tests

All red first on the property's assertion (not an import error); non-vacuity
by mutation, each reverted.
- **`packages/daemon/test/web-grant-rpc.test.ts` (MANDATORY red)** — Connection
  built with an injected issuer spy (the `new Connection(d, host, …, {principal})`
  pattern, `live-activity-notifier.test.ts:1032`):
  (G1) `web` principal → all three methods `Unauthorized`, the spy never called.
  Mutation A: add the three methods to `WEB_CHAT_METHODS` → still refused by the
  principal check; mutation B: drop the principal check → G2 fails.
  (G2) `token` principal (pod / plain route) with the issuer present →
  `Unauthorized`, spy never called. (G3) `pairing` → `Unauthorized`.
  (G4) `device` → granted, the spy saw `issuer = principal.id` even when params
  carry a forged `issuerDeviceId` (stripped). (G5) not-live session →
  `session-not-live`. (G6) no issuer option → `MethodNotFound`.
- **`device-authority-web.test.ts` (extend)** — `issueWebGrant` refuses a
  registry key and an adoptable key; issued grant → `authorize(Bx, Bq)` gives the
  `web` verdict; `listWebGrants` `mine`/`connected`; audit line has ids only (no
  label/origin/key bytes).
- **`device-accept-web.test.ts` (extend, real Noise)** — end to end with the fake
  browser card: a phone (device key) grants over its own connection; a browser
  key pair dials → `web` principal; the phone's `device/web_revoke` → the browser
  handle is closed (poll with `until`, never a sleep) and the next `authorize` is
  `false`. Memory only: the config dir's file list is identical before and
  after the grant; a fresh `DeviceAuthority` + `WebGrantStore` over the same dir
  lists nothing and denies the browser.
- **`web-grants.test.ts` (extend)** — `list` returns live only, copies; `isConnected`.
- **`packages/protocol/test/web-grant.test.ts`** — strip (unknown field dropped),
  caps (label 65, origin 201, ttl 0 and 24 h + 1, grants 65), result union both
  arms, unknown reason string accepted. **`web-payload.test.ts`** — round trip;
  refusals (pair QR, wrong `v`, 31/33-byte key, bad rv, control chars, oversize);
  `webOriginVerdict` (official exact match; `https://app.tentacle.so.evil.com`,
  `http://app.tentacle.so`, a port, a path → not official).
- **`packages/transport/test/web-sas.test.ts`** — fixed vectors (byte order);
  differs from `pairingSas` on the same inputs (domain separation); 32-byte
  enforcement.
- **`packages/client/test`** — the three methods pass params through and reject
  when not connected (the `pushRegister` test pattern).
- **`apps/mobile/test/web-grant-sheet.test.ts`** — defaults Chat + 8 h; foreign
  origin → warning TEXT + icon flag present and button "Connect anyway" (assert
  words, not a colour); invalid origin → no Connect; v1 record → "Pair this
  computer again"; no live session → Connect disabled with its reason; SAS from
  the pinned key (mutation: compute from a QR-supplied key → test fails);
  `grantParamsOf` ttl 1/8/24 h in ms. **`web-grant-flow.test.ts`** — pair QR
  refused with its sentence; auth fail → `confirm`, no RPC; each reason →
  sentence, unknown → generic; `MethodNotFound` → update line.
  **`web-grants-list.test.ts`** — status words, expiry text, revoke
  pending/failed, older-daemon row, sort. **`deep-link.test.ts` (extend)** —
  `tentacle://web?v=1&…` → `undefined`.
- Gate before done: `bun run check` (typecheck, lint clean baseline, full test).

## Execution

*— claude-opus-5-5, 2026-12-09*

**Load-bearing check re-run: holds.** The principal is set once in the
constructor (`connection.ts` `this.principal = options.principal ?? { kind: "token" }`);
the `web` allowlist and the `pairing` gate run before the `switch`; the
device-only cases refuse any other principal. Line numbers drifted by a few
since the plan, not the shape. Repro (capability missing) confirmed before
the first edit: no `device/web_*` in `Method`, no writer of
`WebGrantStore.issue` outside the S2 tests.

**As built, in dependency order**
1. Protocol: `protocol/src/web-grant.ts` (three methods' strip schemas,
   `WebGrantRefusal` constants, caps), `web-payload.ts` (`parseWebPayload`,
   `formatWebPayload`, `webOriginVerdict`), `methods.ts` (3 `Method` entries +
   `RequestSchemas`), `index.ts` exports; `bun run schema:export` regenerated
   `schema/protocol.json`; `json-schema.test.ts` got the 6 fixtures and the
   union count 14 → 15.
2. Transport: `transport/src/web-sas.ts` (`webSas`, prefix `tentacle-web-sas/1`),
   re-exported on `noise-channel.ts`.
3. Daemon: `web-grants.ts` (`list(now)` copies of live grants, `isConnected`,
   optional `origin` on the grant); `device-authority.ts` (`WebGrantRequest`,
   `WebGrantIssueOutcome`, `WebGrantListing`, `WebGrantIssuer`,
   `issueWebGrant` refusing `registry-key` / `unavailable`, audit
   `web-grant <id8> by <issuer8> scope=<s> ttl=<h>h`, `listWebGrants`);
   `device-accept.ts` passes `webGrants: authority`; `connection.ts`
   (`webGrants` option, `webGrantCaller` = principal check THEN capability,
   `webGrant` / `webGrantList` / revoke case, all synchronous).
4. Client: `RemoteClient.webGrant / webRevoke / webGrants` (the
   `pushRegister` shape).
5. Phone: pure `web-grant-sheet.ts`, `web-grant-flow.ts`, `web-grants-list.ts`;
   wiring `use-web-grants.ts` (hook), `ui/WebGrantSheet.tsx`,
   `screens/ConnectBrowserScreen.tsx`, a "Browsers" `BandSection` in
   `SettingsScreen.tsx` (refreshes on open), `routes.ts`
   (`ConnectBrowser: undefined`), `App.tsx` (route, `CLIENTS.get(id)` calls,
   `lock-auth.authenticate("Connect a browser to <project>")`, `capability`
   read by the screen). `band-screens.test.ts` count 12 → 13 ("Browsers").
6. `changelog.d/web-grant-pairing.added.md`.

**Drift from the Implementation (and why)**
- **Result shape:** `{ status: "granted", grantId, expiresAt } | { status: "refused", reason }`
  instead of `granted: true|false`. The JSON-Schema export refuses a union that
  is not discriminated by a STRING literal (`json-schema.ts` `tagOf`), and the
  boolean form was an untagged union. Same semantics (refusal = result,
  bounded string reason).
- **Reused sub-schemas exported by name** (`WebKey32Schema`, `WebGrantIdSchema`):
  the export also refuses an anonymous schema reused across `$defs`.
- **`origin` stored on the grant** (optional, display only): the store had no
  origin field and the list must show it. A direct S2 issue without one lists
  as `"unknown"`.
- **Scanner widening (exact shape):** `usePairingCamera(onText, at: PairingStage | boolean)`;
  `true` reads as `intake`, `false` as `review` (any non-intake stage ends the
  session). `QrScanner` gained `purpose?: "pair" | "web"` for the viewfinder
  copy. `scannerLive(session, stage)` and the one `expo-camera` import are
  unchanged.
- **The e2e real-Noise test is a new file** `daemon/test/device-accept-web-grant.test.ts`
  rather than an extension of `device-accept-web.test.ts` (that harness grants
  directly in the store; this one must never).
- **"connected" in the sheet** = a live link exists in `CLIENTS` (it may be
  reconnecting); a call on a dropped link rejects and shows "<computer> is
  offline".
- **First-connect push** not built (decision 8, S5).

**Red before green** — `web-grant-rpc.test.ts` run with the `webGrants`
option wired but no handlers: `2 pass, 5 fail` — G2 `Expected: -32001 Received: -32005`,
G4/G5/G5b `RpcError: unexpected method: device/web_grant`, G6 `Expected: -32601 Received: -32005`
(G1/G3 already green: the S2 allowlist and the pairing gate). After the
handlers: `7 pass, 0 fail`.

**Mutations (each reverted, suite green after)**
- A: the three methods added to `WEB_CHAT_METHODS` → G1 still green
  (`device/web_grant` with the granted session id reaches the principal check
  and is refused; `web_grants`/`web_revoke` are also stopped by the allowlist's
  session-id rule). 
- B: principal check in `webGrantCaller` disabled → **G2 red**.
- C: `adoptable` dropped from `issueWebGrant`'s registry refusal → **the
  registry/adoptable test red**.
- D: `webGrants: authority` removed from `device-accept.ts` → **both
  real-Noise tests red**.
- E: SAS computed from the card's key instead of the pinned computer key →
  **sheet SAS test red**.
- F: auth failure treated as success in the reducer → **auth-fail test red**.

**Tests run (narrow, all green):** protocol `web-grant`, `web-payload`,
`json-schema`, `methods`, `forward-compat`, `pairing-payload`; transport
`web-sas`, `pairing-sas`; daemon `web-grant-rpc`, `device-authority-web`,
`web-grants`, `device-accept-web-grant`, `device-accept-web`, `device-accept`,
`device-authority`, `web-allowlist`, `daemon-discover`,
`live-activity-notifier`; client `web-grant-client`, `push-register`; mobile
`web-grant-sheet`, `web-grant-flow`, `web-grants-list`, `deep-link`,
`band-screens`, `scan-session(-wiring)`, the pairing/settings wiring guards;
`scripts/test/changelog*.test.ts`. Biome clean on every changed file.

**Unverified here (environment):** this worktree has no `apps/mobile/node_modules`
(the filtered install), so `tsc -p apps/mobile` cannot resolve React Native /
`@tentacle/*` here, and mobile tests importing `@tentacle/transport/noise` or
`@tentacle/client` do not resolve (pre-existing: `pairing-flow.test.ts` fails
the same way). `web-grant-sheet.test.ts` was run green by temporarily pointing
its two `@tentacle/transport/noise` imports at the source path (reverted). The
mobile typecheck and the simulator e2e (no flow written for this slice) are the
gate's/next step's. `tsc -p packages/daemon` and `-p packages/client` show no
error in any file this task touched.

## Review

*— claude-opus-5-5, 2026-12-09* (fresh context; same model as the plan's author, different from the executor — deepseek)

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM finding.

**Gate:** `bun run check` green — typecheck (incl. `tsc -p apps/mobile`, which resolved here), lint clean, test 25991 pass / 24 skip / 0 fail (1805 files).

**Mutations (each reverted, tree byte-clean by `git status`):**
1. `webGrantCaller` principal check narrowed to `web` only → G2 (token principal with issuer) FAILS. ✔
2. `sasOf` uses the card's key instead of the pinned `computerKey` → "SAS is from the PINNED computer key" FAILS. ✔
3. `issueWebGrant` registry/adoptable refusal disabled → "registry device key and adoptable legacy key are refused" FAILS. ✔

**Attacks tried:** (a) browser/pod/pairing reaching `device/web_*`: allowlist + pairing gate + principal check, issuer = `principal.id` (forged param stripped, G4) — holds. (b) Peer serialization: all three handlers synchronous, no await/lock — holds. (c) Strip schemas, bounded fields, refusal as bounded string; no `.strict()`; three additive methods, no `protocol.d/` needed — holds. (d) Origin look-alikes: raw-string exact match for `official` — holds. (e) SAS only shown when Connect is enabled, from pinned key — holds. (f) Privacy scan of the diff (IPs, user/host names, key paths) — nothing.

**Nits (no change required to merge):**
- `connection.ts:983-989`: the `discover()` JSDoc now sits above `webGrantCaller` (the new methods were inserted between it and `discover()` at :1052).
- `methods.ts:416`, `web-grant.ts:9`: say `granted: false`; the wire tag is `status: "refused"`.
- `App.tsx` never passes `lastComputerId`, so the default computer is the first connected one, not "the computer last used" (plan §5).
- E2E: no simulator flow exists for this slice, so I did not run the iOS gate; nothing to show red→green.

**Executor:** followed the plan; drift (`status` tag) is justified by the JSON-Schema export. Its "mobile typecheck unverified" note is now resolved by this gate run.
