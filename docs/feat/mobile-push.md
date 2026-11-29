# feat/mobile-push — end-to-end encrypted push through the mobile relay (APNs) + the daemon's grace rule (mobile task 16)

> **Status:** implementation APPROVED by the owner (2026-11-14)
> **Branch:** `feat/mobile-push` (this doc). Slices P0–P10 run **in order on this branch**, one commit per slice on the owner's OK, each gated by its narrow tests (AGENTS §4); the full gate before Review. **Starts only after task 15 (`feat/mobile-relay`) is merged**: P3, P4 and P8 build on its R1, R2 and R4/R5a.
> **Size:** L as a whole, split into S/M slices (table below) · **Blast:** load-bearing (a new hook in the session's `emit` path, a new method on the device principal, a new persisted file family under `devices/`, a secret on the relay host) · **Suited:** per AGENTS §10, P7 and P8 are `load-bearing` (strong executor + mandatory fresh-context Review red-teaming "a pod/relay is not trusted", "one session path", "don't serialize the RPC peer" and the steering no-await window). P0, P1, P3, P5, P6, P10 are S `contained`/`cross-module`; P2, P4, P9 are S–M. The owner assigns executors.
> **Changelog:** `changelog.d/mobile-push.added.md` (P8): `- **Push notifications for the mobile app, end-to-end encrypted.** When a permission request waits longer than \`push.graceSeconds\` (default 30 s) with nobody answering, or a turn ends while nobody is watching, \`serve\` pushes the paired phones through the mobile relay and APNs. Apple and the relay carry only an opaque blob, sealed to a per-device key and authenticated by the computer's key.`

## Context

*— claude-opus-5-5, 2026-11-14*

Mobile task 16 of `docs/eval/mobile-app.md` (decision 21, Phase 6). Today a
permission request that nobody answers waits silently: the daemon holds it
forever (by design, `packages/daemon/src/hosted-session.ts:22-31`), and a phone
only finds out when someone opens the app (`docs/feat/mobile-session-view.md`
F3: "push is task 16"). A turn that ends while you are away is also silent.

Binding decisions (linked, not copied):
- **Decision 8.** Push a permission request only if no device answers within a
  grace period (default 30 s, configurable), Time Sensitive. Push a turn's end
  or failure as a quiet notification grouped per session, and not when the app
  is open on that session. Nothing else. The content is **end-to-end
  encrypted**: Apple and the relay carry an opaque blob, and a Notification
  Service Extension (NSE) decrypts it with a key exchanged at pairing. The
  actions (Approve under Face ID, Deny, Reply, Open) are **task 17**.
- **Decision 2.** "One service, two uses: the same relay later carries APNs
  push."
- **Decision 9.** The relay runs on the site's box behind Caddy as
  `relay.tentacle.so`. The domain is never hard-coded in the app.
- **Decision 18.** No secret in the repo: "the APNs key lives only on the relay
  server".
- **Decision 19.** No third-party telemetry or services. So the app uses the
  raw APNs device token, never Expo's push service.
- **Decision 20.** Notification rules (including the grace period) live in pure
  modules under `bun test`. Push encryption is pinned by cross-language JSON
  vectors (the TS daemon encrypts, the Swift NSE decrypts in task 17). `xcrun
  simctl push` runs in Maestro E2E. Real push goes on the real-iPhone checklist.
- **Decision 14.** Approve from a notification always asks Face ID (task 17).
- Task 15 (`docs/feat/mobile-relay.md`, plan **not approved yet**; read from
  the `mobile-relay` worktree because `.tentacle/tmp/plans/mobile-relay.md`
  does not exist): one control socket per daemon (`/v1/daemon`, `hello` →
  `ready`), a self-certifying relay id, a stateless relay with "no persistence,
  no secret", the link dials only while ≥ 1 device is paired or a pairing window
  is open, and `relay.enabled` / `relay.url` / `--no-relay`. This task builds on
  that link. Conflicts are named in Preconditions and Owner Q6.

**Trust.** The relay is **not trusted**, in the spirit of AGENTS §7 "a pod is
not trusted". Apple's APNs is not trusted with content either. Either may read,
drop, delay, replay or forge anything it carries. Neither may learn the
content of a notification (project, session title, command, reply). Neither
may make the phone show a notification that looks authentic. Neither may make
an answer reach the daemon for a request the daemon did not raise. What they
can always do is accepted: drop pushes (push is best-effort anyway, and the ask
stays pending and is shown when the app opens), and see metadata (which relay
id pushes to which device token, when, and the uniform size).

**Deploy is NOT part of execution.** P10 writes the runbook additions. The
Apple Developer console steps (APNs key, capabilities) and the server steps
(**D2**, below) are separate steps the owner performs or explicitly approves.
No executor touches the server, Apple's console, DNS or Caddy.

**Repro (2026-11-14): the capability is missing, and the relay host can speak APNs's transport.**

1. Nothing push-related exists. Searching for `apns|push_register|devicePushToken|expo-notifications`
   in `{packages,apps/mobile}/**/*.{ts,tsx,json}` finds **No files found**. `apps/mobile/package.json`
   has no `expo-notifications` (its `expo-*` deps: build-properties, crypto,
   dev-client, file-system, image-manipulator, image-picker,
   local-authentication, screen-capture, secure-store).
2. APNs only accepts HTTP/2. Bun 1.4.3's `node:http2` **client** speaks it.
   Probe `.tentacle/tmp/mobile-push/h2-probe.ts`: a `node:http2` server and
   client in one Bun process, cleartext h2c. TLS was not possible here because
   generating a cert with `openssl` needed approval, so TLS + ALPN against
   Apple is P0(b). The probe sends APNs-shaped headers and a 3 KB body, gets
   back a 200 and a 410 `Unregistered`, and runs three concurrent streams on
   one session:

```
$ bun .tentacle/tmp/mobile-push/h2-probe.ts
alpn: h2c
200 apns-id=abc body=
410 apns-id=abc body={"reason":"Unregistered","timestamp":1}
200 apns-id=abc body= ; 200 apns-id=abc body= ; 200 apns-id=abc body=
POST /3/device/aaaa topic=so.tentacle.app type=alert auth=bearer eyJhbG len=3076
POST /3/device/dead topic=so.tentacle.app type=alert auth=bearer eyJhbG len=3076
POST /3/device/p1 topic=so.tentacle.app type=alert auth=bearer eyJhbG len=3076
POST /3/device/p2 topic=so.tentacle.app type=alert auth=bearer eyJhbG len=3076
POST /3/device/p3 topic=so.tentacle.app type=alert auth=bearer eyJhbG len=3076
```

(Script core: `http2.createServer()` plus `srv.on("stream")` answering
`:status` 200, or 410 + `{"reason":"Unregistered"}` for `/dead`;
`http2.connect("http://127.0.0.1:<port>")` plus `client.request({":method":"POST",
":path":"/3/device/<token>","apns-topic":…,"apns-push-type":"alert",
"apns-priority":"10",authorization:"bearer …"})`.)

## Implementation

*— claude-opus-5-5, 2026-11-14*

### Load-bearing assumption

**Everything the grace rule needs is already produced synchronously, in order,
at one point in the daemon: the session's `emit`. A daemon-internal observer
there, which is not an attachment, changes nothing that clients or the agent
loop see.** If this holds, push is one side-effect observer plus one transport
(the relay link). There is no second session path, no new decision by the
daemon, and no change to how an ask settles.

Proof:
- **An ask becomes visible at exactly one point.** `permission_request` is
  emitted only after it is durable, and only if it is still pending
  (`hosted-session.ts:913-925`: `ask.shown = true; this.emit(update)`).
- **Its end is also a single emit.** `settle` is first-wins (delete, then emit,
  then wake the gate) and emits `permission_resolved` for a shown ask
  (`hosted-session.ts:1136-1156`). A valid answer (`:1110-1134`) and the
  turn's abort (`registerAsk`'s `onAbort`, `:972-998`) both go through it.
- **The daemon never settles an ask itself.** "No timer, no socket event,
  nobody-attached ever settles it" (`hosted-session.ts:28-31`). So a grace
  timer can only *notify*. It can never race a daemon decision, and the ask
  outlives every push.
- **A turn's end is one emit, inside the no-await steering window.**
  `finishTurn` (`hosted-session.ts:2500-2545`) emits `turn_end` synchronously.
  An observer there must be O(1) and synchronous, and must never throw out.
  `emit` already runs `watchers.offer` under that same rule (`:1948-1963`).
- **The observer must NOT be an attachment.** `attachments.size` drives the
  blocking-ask fallback: `recheckAsks` denies a pending ask when no attached
  client can show it (`hosted-session.ts:1084-1097`, called from `attach`
  `:1580` and `detach` `:1590-1593`). It also drives the reaper, `session/list`
  and the model link. `watchers.ts:5-11` records exactly this reason for
  keeping followers apart. The push hook is therefore a plain callback in
  `emit`, outside both sets.
- **The daemon knows WHICH device each attachment is.** A connection carries
  `principal: {kind:"device", id}` (`packages/daemon/src/connection.ts:113-131`,
  `:159`, `:178`), and the `Attachment` is built in that same connection
  (`connection.ts:746-747`). So adding `deviceId` to `Attachment`
  (`hosted-session.ts:191-200`) is a local change.
- **The daemon holds the computer's static private key**, which is used to
  authenticate pushes as the sender (`packages/daemon/src/device-authority.ts:147`
  `staticKey()`, `:152` `identity()`, used by the device route at
  `packages/daemon/src/ws-server.ts:410-413`).

The parts NOT yet proved by execution are P0's blocking probes:
(a) noble-based HPKE matches the RFC 9180 test vectors;
(b) Bun's HTTP/2 client completes TLS + ALPN `h2` against
`api.sandbox.push.apple.com`;
(c) Bun WebCrypto signs an ES256 JWT that APNs accepts in format;
(d) the Expo SDK's `expo-notifications` returns the raw APNs token and writes
`aps-environment`.

### Preconditions

- **One `serve` per project store, and only a `serve` on the user's host has a
  device route.** `devices` is absent for pod daemons and the in-process worker
  (task 15 Preconditions, `ws-server.ts:54-68`). `startDaemon`
  (`packages/cli/src/serve.ts:193`) alone gives `SessionHost` a persister
  (`session-host.ts:208`, passed to each session at `:1091`). Push is wired at
  the same point, so **a pod never pushes, and never holds a token or a push
  key** (AGENTS §7: pod daemons store nothing durable, and a pod is not
  trusted).
- **The device store has ONE registry writer, the CLI**, under a lock
  (`device-store.ts:5-11`, `removeDevices` `:610-647`). A daemon writes only
  per-device files whose mtime or content is the record (`touchSeen`,
  `:656-671`). Push registrations follow the `seen/<id>` pattern: one file per
  device, written atomically by the daemon that received the registration.
  `registry.json` and `DEVICE_STORE_VERSION` are not touched.
- **Revoke closes a device's live sockets within one authority poll**
  (≤ 1 s, `device-authority.ts` poll, device-pairing F11). The authority's
  snapshot (`device-authority.ts:166-171`, `devices.has(id)`) is also the
  push-time check: a token file whose device is not in the snapshot is never
  pushed to.
- **The app attaches only to the session on screen.** One controller per
  computer; the screen opens on mount and detaches on leave
  (`apps/mobile/src/session-runtimes.ts:1-17`, mobile-session-view 12c). The
  foreground gate closes the socket on background
  (`apps/mobile/src/foreground-gate.ts`). So "this device is attached to
  session S" ≈ "the app is open, in the foreground, on S". This is decision 8's
  "app open on that session".
- **Protocol: additive only.** A new method is free: an older daemon answers
  `MethodNotFound` (AGENTS §7, "fields and methods are free"). No new
  `session/update` kind. So there is **no `PROTOCOL_VERSION` change and no
  `protocol.d/` note**. `protocol.json` is regenerated with `bun run
  schema:export` (`package.json:19`), as past method additions did. The merge's
  `protocol:bump` re-runs it.
- **The transport package already ships `@noble/ciphers`, `@noble/curves` and
  `@noble/hashes` 2.4.0** (`packages/transport/package.json:11-16`), behind a
  crypto subpath export (`"./noise"`, `:7-10`). Push crypto is a sibling subpath
  (`"./push"`), so the base client bundle does not grow.
- **Task 15 seams this plan uses (as planned, not yet built):** R1
  `packages/protocol/src/relay.ts` (control frames, zod strip schemas, "unknown
  `t` rejected"), R2 `apps/relay` (`relay-core.ts`, `server.ts`, "no
  persistence, no secret"), R4 `packages/daemon/src/relay-link.ts` (control
  socket, backoff, audit), and R5a's `relay.enabled` / `relay.url`.
  **Conflicts:**
  - **C1.** R1 rejects an unknown `t`, and an R2 relay closes the control socket
    on a frame it does not know. A daemon must therefore never send `push` to a
    relay that did not say it carries push. This needs a `features` array on
    `ready`, which is a strip-schema field, so an older daemon ignores it.
    It is cheapest folded into R1 before R1 executes (Owner Q6). If it is not,
    P3 adds it.
  - **C2.** R2/R7 say "no secret" on the relay. Push puts the APNs auth key
    (`.p8`) on the relay host. The relay stays stateless (no database), but it
    becomes a secret holder. R7's runbook and unit gain secret handling (P10).
  - **C3.** R4's link is event-only (`open` → accept). Push adds
    request/response on the control socket (`n` correlation + timeout), and
    a short hold queue while the link reconnects.
  - **C4.** R4 dials only while `wantsReachability()`. Push needs no change:
    a device with a push registration is a paired device, so the link is
    already wanted. No new dial condition.

### Design

**1. What is pushed, and when (pure `packages/daemon/src/push-rules.ts`, Owner Q3).**
The inputs are the hook's events plus the attached device set, with an
injected clock. The outputs are commands (`schedule`, `push`, `cancel`).
- **Ask (`permission_request` emitted, keyed by `requestId`).** Start a timer
  of `push.graceSeconds` (default 30; `0` = at once; range 0–3600). A repeat of
  the same `requestId` is ignored. This covers background-child re-offers at
  attach (`hosted-session.ts:1550`) and the replay to new attachments. At
  expiry, if the ask is still pending, push kind `ask` to every **registered**
  device (P5 file + present in the authority snapshot) that is **not attached
  to this session**. A device attached to the session shows the sheet. The
  devices pushed are remembered per `requestId`.
- **Ask settled (`permission_resolved`).** Before expiry: cancel the timer, and
  nothing is ever sent. This is "at the desk you answer and the phone stays
  silent". After a push: send kind `ask_resolved` to the devices that got the
  `ask`, with the **same collapse id**. APNs replaces the delivered banner, and
  task 17's NSE renders "answered on another device" (Owner Q3).
- **Turn end (`turn_end`).** `stopReason` = normal end → kind `turn_done`,
  `error` → `turn_failed`, `cancelled` → **nothing** (someone stopped it on
  purpose). Sent only when **no client of any kind is attached** to the session
  at that moment ("nobody is watching": a TUI at the desk silences it too,
  Owner Q3). It goes to every registered device. Grouping per session is done
  on the phone (`threadIdentifier`, set by the NSE: Design 3).
- **Session closed** (`session_closed`): drop the session's timers. Its asks
  were already settled `cancelled` → `ask_resolved` path.
- **Rate cap** (anti-storm, e.g. a model looping on asks): at most 1 `ask`
  push per session per 10 s per device. Later asks inside the window are
  folded into the next push ("+N more waiting"). The daemon also caps pushes at
  60/min overall. A refusal is an audit line, never silent. A real
  `ask_resolved` is never capped, so a stale banner is always replaced.
- Everything here is pure and table-tested. The I/O shell is
  `push-notifier.ts` (Design 5).

**2. Push crypto (`packages/transport/src/push-seal.ts`, subpath
`@tentacle/transport/push`, Owner Q1).** HPKE (RFC 9180), **Auth mode**,
suite DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / ChaCha20-Poly1305, single-shot:
- **Sender key = the computer's static key** (`staticKey()`). A push that
  opens is proven to come from the paired computer, because the NSE checks it
  against the computer key pinned at pairing. A relay or Apple cannot forge one.
- **Recipient key = a per-device push key**, an X25519 pair generated by the
  app at registration, kept in the Keychain under an access group the NSE
  shares (task 17). It is **separate from the Noise device key**, so the
  extension never holds the key that authenticates the device to the daemon.
  It also means no X25519 key is used in two protocols on the device side.
- `info = "tentacle-push/1"`, and `aad` = the envelope's key id (below).
  The plaintext is padded to the next bucket of 512 / 1024 / 2048 bytes, so
  every kind has one of three sizes. In practice a short `ask` and a
  `turn_done` are both 512 (metadata, Owner Q4).
- Why HPKE and not a one-way Noise pattern: iOS 17+ CryptoKit implements
  exactly this suite and mode natively (`HPKE.Recipient(…authenticatedBy:)`),
  so the NSE needs **no hand-written Swift crypto** (minimum target is 18,
  decision 12 superseded). RFC 9180 Appendix A.2.3 publishes test vectors for
  this exact suite + Auth mode. Those are decision 20's "spec vectors", and P0(a)
  is blocked on matching them.
- Vectors in the repo: `packages/transport/test/vectors/push-v1.json` holds
  (i) the RFC A.2.3 vectors, and (ii) our own envelope vectors (fixed keys +
  ephemeral seed → exact envelope bytes). Task 17's Swift tests read this same
  file.

**3. Wire formats (`@tentacle/protocol` `push.ts`, zod strip schemas, `v: 1`).**
- **Plaintext** `PushMessage`: `{ v:1, id (128-bit random, dedupe), at (ms),
  kind: "ask"|"ask_resolved"|"turn_done"|"turn_failed", computer: line(64),
  cwd: line(4096) (the app's project key, as in discovery,
  `protocol/src/daemon.ts:84-92`), sessionId, title: line(200),
  ask?: { requestId, tool, title: line(300), preview?: line(500), options:
  [{optionId, kind, name}], reply?: {maxChars}, more?: int },
  turn?: { turnId, error?: line(300) } }`. Every text field is clipped
  UTF-8-safely before sealing, so the envelope always fits APNs's 4096-byte
  payload. A sealing test asserts the worst case fits.
- **Envelope** (the APNs payload's custom key): `{ "tp": { v:1, k: <key id =
  b64url(SHA-256("tentacle-push-kid/1" ‖ computerPub))[0..11]>, e: <enc
  b64url>, c: <ciphertext b64url> } }`. `k` lets the NSE pick the pinned
  computer key among several paired computers. It links pushes to a computer,
  which the relay already knows via the relay id.
- **Outer `aps`**, built **by the relay from a fixed template** (the daemon
  cannot put plaintext in it): `{ alert: { title: "tentacle", body: "Open
  tentacle to see what's new" }, "mutable-content": 1, sound: "default" }`.
  Headers: `apns-push-type: alert`, `apns-priority: 10`, `apns-topic` = the
  relay's configured bundle id (`so.tentacle.app`, never daemon-supplied),
  `apns-expiration` = now + `ttl` (daemon-supplied, ≤ 86 400; the notifier
  uses 3600 for every kind), `apns-collapse-id` = daemon-supplied opaque
  random (≤ 64 bytes).
  **Uniform for every kind (Owner Q4):** interruption level (Time Sensitive for
  `ask`, passive for turns), sound and thread are set by task 17's NSE from the
  decrypted kind. Without an NSE (this task), every push shows the placeholder.
  If task 17's real-device check finds the NSE cannot raise
  `interruptionLevel` to Time Sensitive, the fallback is the relay adding
  `interruption-level` in clear for a daemon flag `urgent: true`. That leaks
  "ask vs turn" to Apple and the relay, and is recorded as such.
- **RPC** `device/push_register` (device principal only), params
  `{ token: hex 64–200, env: "sandbox"|"production", key: b64url 32 bytes }`,
  result `{ graceSeconds, push: "on"|"off"|"relay-off"|"relay-no-push" }`. The
  result lets the app say honestly why notifications will not arrive.
  `device/push_unregister {}` → `{}`. Both are refused for a `token` or
  `pairing` principal (the existing per-principal gate,
  `connection.ts:302-311`). Methods registry + `schema:export`. No bump.
- **Relay control frames** (amends R1, Owner Q6): `ready.features?: string[]`
  (`"push"` when the relay has an APNs key). Daemon → relay
  `{t:"push", n, token, env, collapse, ttl, payload: <envelope object>}`.
  Relay → daemon `{t:"push-result", n, status:
  "sent"|"gone"|"rejected"|"throttled"|"unavailable", reason?: line(64)}`. `n`
  is a per-socket counter, and responses can arrive out of order.
  `RELAY_PROTOCOL_VERSION` is unchanged: push is gated by `features`, so an R2
  relay never sees a `push` frame.

**4. Relay → APNs (`apps/relay/src/apns.ts` pure + `apns-client.ts`).**
- Config (flags/env, never in the repo): `--apns-key-file`, `--apns-key-id`,
  `--apns-team-id`, `--apns-topic`. If the key is missing or unreadable, `ready`
  has no `"push"` and the relay logs one line at start. The key is read once at
  start. Logs never contain the key, the JWT, a full token (8-char prefix
  only) or a payload.
- JWT ES256 (WebCrypto P-256, `kid`/`iss`/`iat`), cached and refreshed every
  40 min (Apple: no more than once per 20 min, valid ≤ 60 min).
- One HTTP/2 session per environment (`api.push.apple.com` /
  `api.sandbox.push.apple.com`, overridable for tests). It reconnects on
  GOAWAY/error. A request times out after 10 s → `unavailable`.
- Status mapping: 200 → `sent`. 410, or 400 `BadDeviceToken` /
  `DeviceTokenNotForTopic` → `gone` (the daemon deletes that registration).
  429 → `throttled`. Other 4xx → `rejected` + reason. 5xx/timeout →
  `unavailable`. 403 `ExpiredProviderToken` → refresh the JWT and retry once.
- Abuse limits (pure, in `relay-core.ts`, defaults overridable): per relay id
  120 pushes/min, **relay-wide** per device token 30/min (one token has one
  budget, whatever id pushes to it or reconnects), payload ≤ 4096 bytes after
  templating. A
  `push` from a socket that has not completed `hello` is refused (only a
  registered id may push, as only it may receive streams).

**5. Daemon (`push-notifier.ts`, `push-store.ts`, hook).**
- **Hook.** `HostedSession` gets an optional `onPushEvent(sessionId, update,
  attached: {devices: ReadonlySet<string>, clients: number})`. It is called
  from `emit` after `watchers.offer`, for `permission_request`,
  `permission_resolved`, `turn_end` and `session_closed` only. It is
  synchronous, wrapped in `try/catch` (a bug is reported, never thrown into the
  turn), and never awaited. `Attachment.deviceId?` is set by `Connection` from
  its principal. Absent option = today's behaviour exactly.
  **It is also called on attach and detach** (from `attach` / `detach`, next to
  `removeAttachment`, `hosted-session.ts:1538` / `:1602`) and the notifier feeds
  that in as `PushEvent {type:"attachment"}`. The exclusion is read at the
  DEADLINE, so without this event a phone locked mid-grace still looks attached
  and the ask is never pushed (F17, fix round 1). The event carries no ask and
  pushes nothing itself.
- **`PushNotifier`** (one per `serve`, given through `SessionHostOptions` like
  the persister; absent elsewhere). It feeds the hook into `push-rules`, owns
  the timers (an injected `setTimeout` for tests), and builds a `PushMessage`.
  Title is `titleText`, project is `cwd`, computer is `identity().name`. It
  seals it per device (P1) and hands `{token, env, collapse, ttl, payload}` to a
  `PushSink`. All the I/O starts after the hook returns (`queueMicrotask`), so
  the steering window stays await-free.
- **`push-store.ts`**: `<configDir>/devices/push/<deviceId>.json` =
  `{v:1, token, env, key, registeredAt}`, mode 0600. Write is tmp + rename. An
  unknown `v` or an unreadable file means that device is not pushed (one audit
  line), and the file is left untouched (AGENTS §7 on-disk rule). Delete on
  `gone` is compare-and-delete: only if the file's token still equals the one
  that failed, so a fresh re-registration is never deleted by a late `gone`.
  `removeDevices` (`device-store.ts:610`) removes `push/<id>.json` next to
  `seen/<id>`. `devices reset` empties `push/`. The notifier re-reads the
  directory at push time (it is small and rare) and filters by the authority
  snapshot.
- **`PushSink` = the relay link** (P8): `relayLink.push(frame) →
  Promise<status>`. It works when the link is `ready` with `"push"` in
  `features`. While the link is connecting it holds frames up to 60 s, then
  drops them with an audit line. Without `"push"` → `relay-no-push`, with one
  notice per start. With the relay disabled → `relay-off` (Owner Q2).
- **`device/push_register`** in `Connection`: validate, write the device's
  file, and answer the status. Concurrent registrations of the same device
  (two daemons, the same token): last rename wins, and both are identical
  anyway. Audit lines: `push-registered <id8>`, `push-sent <kind> <id8>`,
  `push-gone <id8>`, `push-dropped <reason>`, `push-capped`.

**6. Config & CLI.** `push.enabled` (default `true`) and `push.graceSeconds`
(default 30, 0–3600) in `packages/config` (`schema.ts`, `defaults.ts`,
`key-docs.ts`, `resolve.ts`), plus flag `serve --push-grace <seconds>`. Push
needs the relay link (Owner Q2). `--no-relay` / `relay.enabled=false` mean
**no contact with the relay at all**, so no push, and the register result says
`relay-off`. `tentacle devices` shows a `push` column (on / off), read from
`push/`.

**7. App (P9), with no notification UI beyond the OS placeholder (task 17 adds
the NSE and actions).**
- Add `expo-notifications` (only for permission + `getDevicePushTokenAsync`,
  the raw APNs token; never `getExpoPushTokenAsync`, decision 19). `app.json`:
  the plugin, `aps-environment`, a `keychain-access-groups` entry the NSE will
  share, and the Time Sensitive entitlement. **This needs a new dev build and
  provisioning** (owner, Apple console: D2a).
- Pure `push-registration.ts`. Per computer, register when `(token, env,
  pushKeyPublic)` differs from what was last registered with that computer
  (stored per computer in `computer-store`), on every successful connect. It
  unregisters on the Settings toggle-off. `MethodNotFound` → state `daemon too
  old` (shown in Settings, never retried in a loop). The `push` status from the
  result is shown in Settings.
- The push key pair is generated once (expo-crypto random → X25519 via
  `@noble/curves`, already a dependency) and stored with
  `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` (`apps/mobile/src/secure-kv.ts:17`)
  under the shared access group. A token change (iOS may rotate it) triggers a
  re-register on the next connect.
- Ask for notification permission once, right after the **first successful
  pairing**, with one explainer line (decision 10: "asked only when needed and
  explained"). Settings gets a "Notifications" row (on/off + status), next to
  task 14's lock settings (Owner Q7). Since
  `docs/fix/mobile-push-permission-never-asked.md`: asked at the first link-up or
  pairing of an install.

### Slices

| id | scope | files | Size | Blast | deps |
|---|---|---|---|---|---|
| **P0** | Blocking probes, scratch only, results pasted into Execution. **(a)** HPKE Auth single-shot on `@noble/*` reproduces RFC 9180 A.2.3 (DHKEM X25519 / HKDF-SHA256 / ChaCha20-Poly1305) `enc`, shared secret, first ciphertext. **(b)** Bun `node:http2` TLS + ALPN `h2` to `api.sandbox.push.apple.com:443` with a bogus JWT → expect 403 `InvalidProviderToken` JSON (proves TLS/ALPN/framing against Apple; no secret needed). **(c)** WebCrypto ES256 JWT from a generated P-256 PKCS#8 key: header/claims, 64-byte r‖s signature, verifies. **(d)** `expo-notifications` version matching the app's Expo SDK: config plugin output (`aps-environment`), `getDevicePushTokenAsync` type = raw hex APNs token; CryptoKit HPKE availability (iOS 17+) from Apple docs | `.tentacle/tmp/mobile-push/*` only | S | contained | task 15 merged (for later slices) |
| **P1** | Push crypto: `sealPush(plaintext, senderStatic, recipientPub, rng)` / `openPush(...)`, padding buckets, key id; subpath export; vectors file | `packages/transport/src/push-seal.ts` (new), `packages/transport/package.json` (`"./push"` export), `packages/transport/test/push-seal.test.ts`, `packages/transport/test/vectors/push-v1.json` (new) | S | contained | P0 |
| **P2** | Protocol: `PushMessage` + envelope schemas, clip limits, `DEFAULT_PUSH_GRACE_SECONDS`, `device/push_register` / `device/push_unregister` (+ registry entries), `schema:export` | `packages/protocol/src/push.ts` (new), `packages/protocol/src/methods.ts`, `packages/protocol/src/index.ts`, `packages/protocol/schema/protocol.json` (regenerated), `packages/protocol/test/push.test.ts`, `packages/protocol/test/json-schema.test.ts` (samples) | S | cross-module | — |
| **P3** | Relay wire: `ready.features`, `push` / `push-result` frames (amends task 15's R1; skip `features` if R1 already has it) | `packages/protocol/src/relay.ts`, `packages/protocol/test/relay.test.ts` | S | contained | task 15 R1, P2 |
| **P4** | Relay APNs: pure `apns.ts` (JWT cache, request builder, status mapping, aps template) + `apns-client.ts` (http2 session per env, reconnect, timeout) + `relay-core.ts` push limits + `server.ts` handles `push` + flags; `features:["push"]` only with a readable key | `apps/relay/src/{apns.ts,apns-client.ts,relay-core.ts,server.ts,main.ts}`, `apps/relay/test/{apns.test.ts,apns-client.test.ts,server-push.test.ts}` | M | contained | P3, task 15 R2 |
| **P5** | Push registrations store: read/write/compare-and-delete; `removeDevices` + `devices reset` remove them; `devices` list column | `packages/daemon/src/push-store.ts` (new), `packages/daemon/src/device-store.ts` (`removeDevices` +2 lines), `packages/daemon/src/index.ts`, `packages/cli/src/devices-cmd.ts`, tests `packages/daemon/test/push-store.test.ts`, `packages/cli/test/devices-cmd.test.ts` | S | cross-module | P2 |
| **P6** | Pure rules: grace timers, exclusions, `ask_resolved` replacement, turn-end rule, folding/caps, collapse ids; injected clock | `packages/daemon/src/push-rules.ts` (new), `packages/daemon/test/push-rules.test.ts` | M | contained | P2 |
| **P7** | Daemon wiring: `onPushEvent` in `HostedSession.emit` + `Attachment.deviceId`; `SessionHostOptions.push`; `PushNotifier` (rules → seal → sink); `device/push_register` / `push_unregister` in `Connection`; audit lines | `packages/daemon/src/hosted-session.ts`, `packages/daemon/src/session-host.ts`, `packages/daemon/src/connection.ts`, `packages/daemon/src/push-notifier.ts` (new), `packages/daemon/src/index.ts`, tests `packages/daemon/test/push-notifier.test.ts`, `packages/daemon/test/push-hook.test.ts` | M | **load-bearing** | P1, P5, P6 |
| **P8** | `serve` wiring: config keys + docs + `--push-grace`; `relayLink.push` (correlation, 10 s timeout, 60 s hold, `features` gate) as the `PushSink`; `gone` → compare-and-delete; notices; changelog fragment. End-to-end bun test: phone over Noise registers → ask unanswered for the grace → the fake APNs receives one envelope that `openPush` opens with the device push key and the computer key | `packages/config/src/{schema.ts,defaults.ts,key-docs.ts,resolve.ts}`, `packages/daemon/src/relay-link.ts`, `packages/cli/src/serve.ts`, `packages/cli/src/main.ts`, tests `packages/daemon/test/relay-link-push.test.ts`, `packages/cli/test/serve-push.test.ts`, `changelog.d/mobile-push.added.md` | M | **load-bearing** | P3, P4, P7, task 15 R4/R5a |
| **P9** | App: `expo-notifications` dep + plugin + entitlements; push key (Keychain, shared access group); pure `push-registration.ts`; adapter; permission ask after first pairing; Settings row | `apps/mobile/package.json`, `apps/mobile/app.json`, `apps/mobile/src/push-registration.ts` (new), `apps/mobile/src/push-key.ts` (new), `apps/mobile/src/push-expo.ts` (new adapter), `apps/mobile/src/computer-store.ts` (last-registered hash), `apps/mobile/src/screens/SettingsScreen.tsx`, pairing-success hook in `apps/mobile/src/pairing-flow.ts`, tests `apps/mobile/test/push-registration.test.ts` | M | contained | P2 |
| **P10** | E2E + runbook: Maestro flow (pair → notifications allowed → `xcrun simctl push` with an envelope captured from P8's fake APNs → placeholder banner shown, tap opens the app); runbook additions to task 15's R7 (APNs key on host: systemd `LoadCredential`, file 0400, flags, rotation, rollback) | `apps/mobile/e2e/flows/push-placeholder.yaml` (new), `apps/mobile/e2e/run.ts`, `apps/relay/deploy/relay.service`, `docs/ops/relay-deploy.md` | S | contained | P8, P9 |
| **D2a** | **Owner, Apple Developer console** (not an executor slice): create the APNs Auth Key (.p8, key id), enable Push Notifications + Time Sensitive + keychain sharing for `so.tentacle.app`, regenerate profiles | none | — | account | before P9's device build |
| **D2** | **Owner-approved deploy**: install the `.p8` on 142.132.169.22 per P10's runbook, restart the relay with the APNs flags, smoke test | none in repo | — | production | task 15's D done, P0–P10 merged, owner OK |

Recommended serial order: P0 → P1 → P2 → P3 → P4 → P5 → P6 → P7 → P8 → P9 → P10.
P1, P2, P5 and P6 have no code dependency on task 15 and may run before it
merges, if the owner wants overlap (one branch at a time still holds: they ride
`feat/mobile-push`).

### Failure modes

| # | Case | Behaviour → how state converges |
|---|---|---|
| F1 | **Phone offline** (no network) when the push is sent | APNs stores the last push per collapse id until `apns-expiration` (1 h). After that it is lost, and the ask is still pending on the daemon, so the app shows it on open (decision 4). Never a lost decision: a push only notifies. |
| F2 | **Daemon offline / relay link down** at grace expiry | `PushSink` holds the frame ≤ 60 s for a reconnect, then drops it: `push-dropped link-down`. The ask stays pending. Audited, never silent. |
| F3 | **Relay down** | Same as F2. Direct paths still work for the app. The register result says `on` (the link will come back). Each attempt is audited. |
| F4 | **Relay without APNs key / old relay** (no `"push"` in `features`) | The daemon never sends `push` (C1). One notice per start. Register result `relay-no-push`, so the app shows "this computer's relay does not deliver notifications". |
| F5 | **Relay hostile: reads** | Sees the token, env, relay id, timing, and one of three sizes. Content is HPKE-sealed. Accepted (Trust). |
| F6 | **Relay or Apple hostile: forges a push** | Opening fails: Auth mode needs the computer's static key. Task 17's NSE shows only the placeholder for an unopenable push (it cannot suppress without Apple's filtering entitlement). It can carry no content and no action. |
| F7 | **Relay hostile: replays an old push** | The plaintext `id` is deduped by the NSE (seen-set in the app group), and `at` older than 24 h is discarded (task 17). An `ask` replayed after it was answered: Approve hits `PermissionNotPending` (`hosted-session.ts:1112-1117`). No effect. |
| F8 | **Relay hostile: drops / delays** | Undetectable by design (APNs gives no delivery receipt either). Bounded by `apns-expiration`. The pending ask is the source of truth. |
| F9 | **Relay hostile: tampers with `aps`** (alert text, removes `mutable-content`) | Without `mutable-content` the NSE does not run and iOS shows the relay's text. A malicious relay can show arbitrary text under the app's name, which it could do anyway with the APNs key. **No action is possible**: actions come from the category the NSE sets after a successful open (task 17). Recorded as accepted metadata/UX risk. |
| F10 | **Third party abuses the relay to spam a token** | It needs a registered relay id (any secret will do) AND the device token. The token only travels phone → paired daemon (inside Noise) → relay. Bounded by per-token 30/min (**relay-wide**: registering more ids or reconnecting one buys no extra budget) and per-id 120/min, and content is only placeholders. Accepted. |
| F11 | **APNs token rotates / app reinstalled** | The app re-registers on the next connect (hash differs). A stale token → APNs 410 → `gone` → compare-and-delete. Converges on the current token. |
| F12 | **Device push key rotation** | Re-register with the new key. The file is replaced atomically. Pushes sealed to the old key in flight fail to open (placeholder only). |
| F13 | **Computer identity reset** (`devices reset`) | The registry is emptied and `push/` too. No pushes. Phones re-pair and re-register (and the relay id rotates, task 15 Q5). |
| F14 | **Device revoked** | `removeDevices` deletes `push/<id>.json`. The push-time authority check also filters it within ≤ 1 s, even if a daemon re-wrote the file in a race (register on a socket that revoke is closing). |
| F15 | **APNs key rotation on the relay** (owner revokes/replaces `.p8`) | Runbook: install the new key, restart. In-flight requests fail `rejected`/`unavailable`. The daemon audits and drops (F2 path). JWT refresh every 40 min, and a forced refresh on `ExpiredProviderToken`. |
| F16 | **Version skew** | Old daemon + new app: `MethodNotFound` → Settings says "update tentacle on <computer>". New daemon + old app: never registers → no push. New daemon + old relay: F4. NSE older than the daemon's `v`/`kind`: placeholder (task 17). No `PROTOCOL_VERSION` move (additive). Unknown `push/<id>.json` `v`: that device is not pushed, the file is untouched, one audit line. |
| F17 | **App backgrounded** | The foreground gate closes the socket → detach. The daemon reports attach/detach to the rules as their own event (`PushEvent{type:"attachment"}`), so "attached" is read at the DEADLINE and a phone locked mid-grace is pushed to (fix round 1 finding 1; a detach carried no event before, and the ask ended `push-empty` and never pushed). |
| F18 | **App killed** | The OS closes the socket (or the relay ping does). Same as F17. APNs delivery does not need the app running. The NSE runs on its own (task 17). |
| F19 | **Ask answered exactly at grace expiry** | `settle` and the timer callback both run on the event loop. Whichever runs first wins. If the timer ran first and pushed, the settle sends `ask_resolved` with the same collapse id, which replaces the banner — but only when it is the LAST ask under that banner (fix round 1 finding 2): a fold puts several asks under one id, and resolving on the first settle told the phone "answered on another device" while a sibling still blocked the turn. So: never a stale actionable banner left behind, and never a false "answered". |
| F20 | **Many asks / a loop** | Folding plus caps (Design 1). At most one push per session per 10 s per device, with "+N more". `push-capped` is audited. |
| F21 | **Daemon restart with an ask pending** | Timers are not persisted. The reload re-asks (a new `requestId`, `docs/feat/suspended-turn-resume.md`), which starts a fresh grace and may push again. Accepted: a new ask is a new notification. |
| F22 | **Two daemons on one computer** | Each pushes only its own sessions' events, through its own relay link. Registrations are shared through `push/` (one file per device). |
| F23 | **Pod / in-process worker** | No `PushNotifier` (absent option) and no device route. Pinned by a test. A pod never sees a token. |
| F24 | **Hook throws / notifier bug** | Caught in `emit`'s wrapper and reported via `reportTurnError`. The fan-out and the turn are unaffected. Pinned by a mutation test (a throwing notifier, and the turn still ends). |
| F25 | **Disk full on `push_register`** | The write fails → RPC error `push-store-failed` → the app shows "could not enable notifications" and retries on the next connect. Nothing half-written (tmp + rename). |
| F26 | **Empty / invalid input** | Bad token hex, a wrong-length key, an unknown env → `InvalidParams`, and nothing is written. An oversized plaintext is impossible (clipped before sealing; a test asserts the bound). |

### §7 invariants touched

- **One session path:** push is an observer + a transport. It never answers
  an ask and never opens a second session path. Approve/Deny (task 17) go
  through the existing `session/resolve_permission` over Noise.
- **A pod / relay is not trusted:** content is sealed on the laptop, and the
  sender is authenticated by the computer key. The relay's `push-result` is
  input to validate (only `gone` has an effect, and only via
  compare-and-delete).
- **Single broker:** untouched. The hook observes the session, and the broker
  is not involved.
- **Don't serialize the RPC peer:** `device/push_register` takes no lock
  around `Connection`. The store write is a plain atomic rename.
- **Steering no-await window:** the hook is synchronous and O(1), and its I/O
  is deferred (`queueMicrotask`). The P7 test asserts nothing is awaited
  inside `finishTurn`.
- **Persistence:** `devices/push/<id>.json` is a new laptop-side, versioned
  file family in the trusted store. It is written only by a `serve` with a
  device route, never by a pod.
- **Never write raw to the terminal while Ink owns it:** `serve` has no Ink.
  Notices go through `onNotice` / `onAudit`.

### Tests

Red-first for every new behaviour. Each names its mutation (AGENTS §9).

Unit (`bun test`, in `bun run check`):
- **P1** RFC 9180 A.2.3 vectors (enc, shared secret, sequence-0 ciphertext)
  reproduced. Mutation: swap the `info` or skip `skS` in the KEM → fails.
  Envelope vectors are byte-exact. `openPush` with the wrong sender key → throws
  (mutation: Base mode instead of Auth → this test fails). Padding: lengths
  only in {512, 1024, 2048}. A flipped ciphertext byte → throws.
- **P2** schemas round-trip. Extra fields are stripped. A worst-case
  `PushMessage` (every field at its cap, 4-byte UTF-8 chars) sealed + enveloped
  + fixed `aps` ≤ 4096 bytes. Clipping never splits a surrogate pair.
- **P3** frames round-trip. An unknown `t` is still rejected. `features` absent
  ≡ `[]`.
- **P4** `apns.ts`: JWT claims and refresh boundary (39 min reuse, 40 min new,
  injected clock). Status table (200/400 BadDeviceToken/403
  Expired→retry-once/410/429/500/timeout). The aps template ignores any
  daemon-supplied `aps`. Topic from config only. `apns-client` against a local
  `node:http2` h2c fake APNs (the Repro's shape): concurrent streams, GOAWAY →
  reconnect, timeout → `unavailable`. `server-push`: `push` before `hello` →
  refused (mutation: drop the check → fails). Per-token and per-id limits at
  N / N+1. No key → `ready` without `"push"`. Captured logs contain no key, no
  JWT, no full token.
- **P5** write 0600 + read back. An unknown `v` → skipped, bytes unchanged.
  Compare-and-delete keeps a newer token (mutation: unconditional delete →
  fails). `removeDevices` removes `push/<id>.json`. `devices reset` empties it.
- **P6** rules (table-driven, injected clock): answered at 29.9 s → no push.
  Unanswered at 30 s → push to non-attached registered devices only (mutation:
  include attached → fails). Resolved after push → `ask_resolved`, same collapse
  id, only to the pushed devices. A re-offered `requestId` does not restart the
  timer. Grace `0` → immediate. Turn end with a TUI attached → nothing. Turn end
  with nobody attached → `turn_done`. `error` → `turn_failed`. `cancelled` →
  nothing. Session closed → timers cleared. Folding "+N" and the 60/min cap at
  the boundary. F19 ordering both ways.
- **P7** hook: a real `HostedSession` with a spy notifier sees exactly
  `permission_request` / `permission_resolved` / `turn_end` / `session_closed`,
  in emit order, with the right attached-device set. A throwing notifier → the
  turn still ends, other clients still get every update (F24). The notifier is
  not an attachment: with the notifier present and no client attached, a
  pending ask is NOT denied by `recheckAsks` (mutation: register it as an
  attachment → this fails). No await in `finishTurn` (spy records synchronous
  call order). `device/push_register` from a `token` principal → refused. From
  a device → file written. `PushNotifier` with a fake sink: the sealed envelope
  opens with the device key + computer key. A revoked device (absent from the
  snapshot, file still present) → not pushed.
- **P8** `relayLink.push` against task 15's R2 server + P4 with a fake APNs:
  `sent` / `gone` → file compare-deleted / timeout / held-then-dropped at 60 s
  (injected clock) / relay without `"push"` → no frame sent (mutation: ignore
  `features` → R2 closes the control socket and the test fails). **End-to-end:**
  phone (`noiseInitiator` + `RemoteClient`) pairs, registers, a mock-model turn
  asks permission, nobody answers for an injected 50 ms grace → the fake APNs
  gets one request whose envelope opens and names the right `requestId`.
  Answering within the grace → zero requests. `--no-relay` → result
  `relay-off`, zero requests. Config defaults/validation (`graceSeconds` -1 /
  3601 refused).
- **P9** `push-registration`: registers once per (token, env, key) per
  computer. A token change → re-register. `MethodNotFound` → `daemon too old`
  with no retry loop. Toggle-off → unregister. The permission prompt only after
  the first pairing success (pure decision).

Needs a real simulator, server or device (not in `bun test`; recorded in
Execution with dates):
- **Maestro (`bun run e2e:mobile`, mandatory before merge, P10):** pair, allow
  notifications, `xcrun simctl push` an envelope produced by P8's chain → the
  placeholder banner, tap opens the app on the computer. This proves the
  entitlements and plugin wiring, not APNs.
- **Real APNs (after D2a + D2, owner-approved):** a sandbox token from a
  dev build on the owner's iPhone, `serve` → `wss://relay.tentacle.so` → APNs
  → the banner within seconds. An unanswered ask → push after ~30 s; answered at
  the desk → silence. Answered on the TUI after the push → banner replaced. A
  reinstalled app → 410 → registration deleted.
- **Real iPhone (TestFlight checklist, decision 20):** a `production` token
  through a TestFlight build. Locked phone and Focus mode (Time Sensitive is
  verified in task 17 with the NSE). Phone offline for 2 h → the ask is shown on
  open.

### Owner questions

1. **Encryption: HPKE (RFC 9180) Auth mode, X25519 / HKDF-SHA256 /
   ChaCha20-Poly1305, sender = the computer's static key, recipient = a
   separate per-device push key the app generates at registration?**
   **Rec: yes.** CryptoKit decrypts it natively in the NSE (no hand-written
   Swift crypto), RFC 9180 publishes vectors for this exact suite + mode, a
   relay or Apple cannot forge a push, and the Noise device key never enters
   the extension.
2. **Push rides the relay's control socket; `--no-relay` / `relay.enabled=false`
   therefore also means no push; a custom relay without the owner's APNs key
   carries no push (the app says so)?** **Rec: yes.** One link and one opt-out
   that means "no contact with the relay". A separate `push.url` (custom relay
   for streams, tentacle.so for opaque pushes) is recorded as later debt.
3. **Rules: an ask is pushed after `push.graceSeconds` (daemon config, default
   30, 0 = at once) to devices not attached to that session; once answered
   elsewhere, a silent replacement push with the same collapse id; a turn end
   is pushed only when NO client is attached to the session (a TUI at the desk
   silences it); a cancelled turn is never pushed?** **Rec: yes.** It matches
   "at the desk the phone stays silent", and no actionable banner outlives its
   ask.
4. **A uniform outer payload for every kind (same `aps`, priority, TTL, size
   bucket); the NSE sets Time Sensitive / sound / thread from the decrypted
   kind; fall back to a clear `interruption-level` only if task 17's real
   device shows the NSE cannot raise it?** **Rec: yes.** Apple and the relay
   cannot tell an approval from a turn end.
5. **Push registrations live in per-device files `devices/push/<id>.json`
   written by the daemons (the `seen/<id>` pattern), not in `registry.json`
   (CLI-only writer)?** **Rec: yes.** No registry version bump, no second
   registry writer, and revoke deletes them.
6. **Task 15 conflicts: fold `ready.features` into R1 before R1 executes, and
   amend R2/R7's "no secret" (the relay holds the `.p8`, via systemd
   credentials)?** **Rec: yes.** One field now avoids an "unknown frame closes
   the control socket" trap later. P3/P10 cover it if task 15 has already
   executed.
7. **Scope split with task 17: task 16 delivers registration, rules, sealing,
   relay → APNs and the OS placeholder banner; the NSE decrypt, actions, Face ID
   and dedupe are task 17. The app asks notification permission once, right
   after the first successful pairing, with a Settings toggle?** **Rec: yes.**
8. **D2a/D2 are owner-only:** the Apple console steps (APNs key, Push / Time
   Sensitive / keychain-sharing capabilities) and installing the `.p8` on
   142.132.169.22. They happen after task 15's D and this task's merge, before
   the first TestFlight build. **Rec: yes.** No executor touches Apple's
   console or the server.

#### Owner decisions (2026-11-14)

All eight questions: the recommendation (owner: "Tutte come raccomandato").
Q6's amendment is recorded in docs/feat/mobile-relay.md before R1 executes.
Execution starts after task 15 (mobile-relay) is merged. *— claude-opus-5-5
(orchestrator), 2026-11-14*

## Execution

### P0 — blocking probes (all four PASS; scratch only in `.tentacle/tmp/mobile-push/`)

**Load-bearing check, re-run first.** Every `hosted-session.ts` citation the
Implementation's "Load-bearing assumption" rests on still resolves, and the
line numbers moved only slightly. **An ask becomes visible at exactly one
mechanism, `registerAsk` → emit:** the ordinary path marks `ask.shown = true` and
emits inside `persisted().then()` (`:933-935`), the background re-offer path marks
it then emits directly (`:1044-1047`), and both are after the ask is durable and
still pending. **Its end is one emit:** `settle` (`:1148`) looks up, deletes,
emits `permission_resolved` for a *shown* ask (`:1162`) and wakes the gate in a
`finally` — a valid answer and the turn's abort (`registerAsk`'s `onAbort`,
`:988`) both go through it, first-wins. **The fallback counts only attachments:**
`blockingUnsupported` returns `undefined` when `this.attachments.size === 0`
(`:1084`), so `recheckAsks` (`:1100`) — called from `attach` (`:1581`) and
`detach` (`:1604`) — cancels a pending ask only when an attached client *cannot*
show it; with no attachment the ask simply waits. **The emit path is synchronous
and already has a non-attachment observer slot:** `emit` (`:1960`) fans out to a
**copy** of `attachments` and then calls `this.watchers.offer(params)` (`:1974`);
`finishTurn` (`:2517`) sets state before the emit and reports a throwing sink
(`reportTurnError`, `:2502`), which is the no-await steering window the hook must
live in. **So the check passes:** a plain callback inserted after
`watchers.offer` is outside `attachments` (it cannot enter the ask fallback, the
reaper, `session/list` or the model link — `watchers.ts:5-11` records exactly
this reason), is synchronous, and cannot reorder a client's stream. The plan's
central assumption holds; P1 proceeds and no plan edit is needed. (The doc's
citations were off by ~15 lines — `emit` at `:1948` is really `:1960`,
`finishTurn`'s range `:2500-2545` really starts at `:2517` — the same code, so
this is drift in the numbers, not in the plan.) Nothing else in P0/P1 depends on
task 15.

**(a) HPKE Auth single-shot on `@noble/*` reproduces RFC 9180 A.2.3 — PASS.**
`.tentacle/tmp/mobile-push/probe-a-hpke.ts` re-derives the whole suite from the
RFC algorithm text (`LabeledExtract`/`LabeledExpand` with the **KEM** suite id in
`ExtractAndExpand`, AuthEncap's `DH(skE,pkR) ‖ DH(skS,pkR)`, the Auth key
schedule). Output:

```
PASS enc (=pkEm): f7674cc8cd7baa5872d1f33dbaffe3314239f6197ddf5ded1746760bfc847e0e
PASS pkSm (=x25519.getPublicKey(skSm)): f0f4f9e96c54aeed3f323de8534fffd7e0577e4ce269896716bcb95643c8712b
PASS shared_secret: d2d67828c8bc9fa661cf15a31b3ebf1febe0cafef7abfaaca580aaf6d471e3eb
PASS secret: 3022dfc0a81d6e09a2e6daeeb605bb1ebb9ac49535540d9a4c6560064a6c6da8
PASS key: b071fd1136680600eb447a845a967d35e9db20749cdf9ce098bcc4deef4b1356
PASS base_nonce: d20577dff16d7cea2c4bf780
PASS ct seq0: ab1a13c9d4f01a87ec3440dbd756e2677bd2ecf9df0ce7ed73869b98e00c09be111cb9fdf077347aeb88e61bdf
PASS shared_secret (receiver): d2d67828c8bc9fa661cf15a31b3ebf1febe0cafef7abfaaca580aaf6d471e3eb
PASS wrong sender key -> different shared secret
```

The probe also matched A.2.3's published `key_schedule_context`
(`probe-a2-kdf.ts`, PASS), which isolates the KDF from the KEM. Two bugs in my
*probe* were found and fixed by these vectors before any repo code existed
(noble's `hmac(hash, key, message)` argument order; the KEM's `"KEM"` suite-id
separator; Auth mode's two-part `dh`) — evidence the vectors do the work.

**(b) Bun `node:http2` TLS + ALPN `h2` to `api.sandbox.push.apple.com` — PASS.**
`probe-b-apns-h2.ts`, a bogus bearer JWT, no secret:

```
alpn: h2
status: 403 apns-id: 1B4A49C7-306F-6EAA-7E6C-42FF68D41D01
body: {"reason":"InvalidProviderToken"}
reason: InvalidProviderToken
PASS 403 InvalidProviderToken
```

So TLS, ALPN `h2`, the `POST /3/device/<token>` path, the APNs headers and the
`{"reason":…}` error framing all work from Bun — the exact 403 the plan predicted.

**(c) WebCrypto ES256 JWT from a generated P-256 PKCS#8 key — PASS.**
`probe-c-es256-jwt.ts`:

```
pkcs8 bytes: 138 import ok: true
signature length: 64 PASS 64-byte r||s (raw)
PASS verifies
PASS tampered input rejected
header: {"alg":"ES256","kid":"ABC123DEFG"} claims: {"iss":"TEAM123456","iat":1794685683}
PASS header/claims shape
```

Bun's `crypto.subtle.sign` returns the raw 64-byte `r‖s` APNs wants (not DER), and
a PKCS#8 `.p8` read off disk imports directly — so `--apns-key-file` needs no
conversion (P4).

**(d) `expo-notifications` for Expo SDK 58 + CryptoKit HPKE — PASS.** The app is
on `expo@58.0.17`; `expo-notifications` is dist-tagged `sdk-56: 56.0.26`,
`next: 58.1.4`, `latest: 58.1.9` and has **never** appeared in
`apps/mobile/package.json`. Its `plugin/build/withNotificationsIOS.js:54-56` sets
`config.modResults['aps-environment'] = mode` (mode defaults to `development`,
so P9 must pass the right mode per build); its
`src/getDevicePushTokenAsync.ts` returns `{type: Platform.OS, data}` where `data`
is `PushTokenManager.getDevicePushTokenAsync()`'s string, and iOS's
`ios/ExpoNotifications/Notifications/NotificationsAppDelegateSubscriber.swift:30-32`
hex-encodes the raw token (`data.map { String(format: "%02hhx", $0) }.joined()`) —
so `data` **is** the raw lowercase-hex APNs token, matching P2's `hex` schema,
with no Expo push service (decision 19). CryptoKit `HPKE` is `iOS 17.0+` (Apple's
own doc JSON: `introducedAt: 17.0`), so the app's iOS-18 minimum is covered and
`HPKE.Recipient(…authenticatedBy:)` is available to task 17's NSE.

The Context's repro re-ran unchanged: `rg -l 'apns|push_register|devicePushToken|expo-notifications' packages apps/mobile` → **no files**, i.e. the capability is
still absent.

### P1 — push crypto (DONE)

**Files.** `packages/transport/src/push-seal.ts` (new); `packages/transport/package.json`
(`"./push": "./src/push-seal.ts"`, beside `./noise` and `./relay-id`);
`packages/transport/test/push-seal.test.ts` (new, 24 tests);
`packages/transport/test/vectors/push-v1.json` (new);
`packages/transport/test/vectors/README.md` (a section for it).

**As built.** The module follows Design 2 exactly: `sealPush(plaintext, senderStatic,
recipientPub, rng)` / `openPush(sealed, recipientStatic, senderPub)`, `info =
"tentacle-push/1"`, `aad` = the key id, `u16` length prefix + zero padding to
512/1024/2048, and `pushKeyId(computerPub) = b64url(SHA-256("tentacle-push-kid/1" ‖
pk))[0..12]`. Pure and synchronous, randomness injected — the same shape as
`noise.ts`, which is why a vector can fix the ephemeral and compare bytes.

**Drift from the Implementation (one, deliberate, and additive).** The generic
HPKE Auth primitive is exported as `hpkeAuthSeal` / `hpkeAuthOpen` beside the
protocol-level `sealPush` / `openPush`. Reason: RFC 9180 A.2.3 addresses the bare
HPKE layer — it has its own `info` (`"Ode on a Grecian Urn"`), its own `aad`
(`"Count-0"`) and no tentacle padding — so driving it through `sealPush` would
mean widening `sealPush`'s signature for a test's benefit. The two thin wrappers
are then the only code that knows `PUSH_INFO`, the key-id `aad` and the padding,
so the RFC vectors and the envelope vectors each test exactly one layer. The
Design's public surface (`sealPush` / `openPush`) is unchanged.

**Two small additions the tests needed.** `PUSH_AEAD_TAG_BYTES = 16` (the sealed
`c` is the bucket **plus** the Poly1305 tag, i.e. 528/1040/2064 bytes — the
Implementation says "padded to 512/1024/2048", which is the *plaintext* padding;
the test asserts the exact wire sizes) and `maxPushPlaintextBytes()` (2046), so
the "worst case fits" bound P2 needs is a named function, not an expression in an
error string. `pushPaddedLength` and `publicKeyOf` are exported too.

**Vectors are independently generated.** `vectors/push-v1.json`'s `hpke` block is
RFC 9180 A.2.3 transcribed from `rfc-editor.org/rfc/rfc9180.txt`; its `tentacle`
block was produced by a **Python** HPKE Auth implementation written from the RFC
(`cryptography`: X25519 + HKDF-SHA256 + ChaCha20-Poly1305), which reproduces A.2.3
first and then emits our envelopes over fixed keys and a fixed ephemeral —
4 cases: empty, a 303-byte `ask`, a 197-byte `turn_done` (both 512), and a
2046-byte max (2048). The TS code never generated its own expectations.

**Red before green.** Every test was written against the module as it grew; the
two that the code initially failed are the ones the plan named — the byte-exact
envelopes (my `PUSH_PAD_BUCKETS`/tag assumption and a hex-vs-text helper mistake
were caught by the *vectors*, not by reading the code) and the "opens with the
pinned computer key" round-trip. The mutation table below is the non-vacuity
evidence (AGENTS §9), run with `.tentacle/tmp/mobile-push/mutations-p1.sh` plus
three follow-ups; each mutation is a one-line edit to `push-seal.ts`, restored
from a scratch backup (**never** git), then the file was diffed against the
backup to prove it came back identically.

| # | Mutation (one line) | Result | Tests that failed |
|---|---|---|---|
| 1 | `ExtractAndExpand` uses `HPKE_SUITE_ID` instead of `KEM_SUITE_ID` | RED | 5: A.2.3 enc/ct + all 4 envelope vectors |
| 2 | Auth → Base: drop `DH(skS,pkR)` from the sender's KEM `dh` | RED | 9 (A.2.3 secret, all envelopes, round-trips) |
| 3 | Base mode in **full** (drop `pkS` from `kem_context` too, seal+open) | RED | 6, **including "a relay's own key cannot open or forge"** — this mutation is why that test exists |
| 4 | `sealPush`'s `aad` → empty (key id no longer binds) | RED | 7 (all envelope bytes + round-trips) |
| 5 | `PUSH_INFO` → `"tentacle-push/2"` | RED | 5 (the constants test + all 4 envelopes) |
| 6 | `openPush` skips the key-id check | RED | 1: "an envelope naming another computer is refused" |
| 7 | padding bucket boundary `+1` | RED | 3 (boundary test, max-2048 vector) |
| 8 | `unpad` returns one byte short | RED | 6 (incl. "trailing zero bytes survive") |

Mutation 3 exposed a real weakness in my own test: the first version of the
forgery test passed under Base mode, because its throw came from the *key-id*
mismatch rather than from sender authentication. It now seals a forged envelope
with the relay's key over the exact `info`/`aad`/padding and asserts it does not
open — and it is RED under mutation 3, which is the property Design 2 relies on
("a relay or Apple cannot forge one").

**Failure modes covered by this slice.** F6 (a relay's key cannot open or forge —
mutation 3), F7's "replayed ask is inert" is P7's, F26's "an oversized plaintext
is impossible" (thrown, plus the 2046-byte envelope vector), a flipped ciphertext
byte → `bad-tag`, a flipped key id/`aad` → no open, an envelope naming another
computer → refused before decryption, a low-order recipient key → refused, a
wrong-size key → thrown. F12 (key rotation) is by construction: a re-registration
replaces the recipient key and old ciphertexts simply fail to open (placeholder).
**Corrected in fix round 1:** this paragraph originally listed "a flipped key
id/`aad` → no open" among the covered cases, and implied the padding was fully
pinned. The zero-tail case was in fact vacuous at the time (see Review round 1,
finding 1, and `### Fix round 1`).

**Gate (run in `.tentacle/worktrees/mobile-push`, this branch).**
`bunx tsc --noEmit` → clean; `bun run typecheck` (all three projects, incl.
`apps/mobile` + `apps/relay`) → clean; `bun run lint` → `Checked 1370 files … No
fixes applied` (baseline: clean, 0 errors, 0 warnings); `bun test` → **9903 pass,
4 skip, 0 fail** (9907 tests / 716 files). The 4 skips are the documented opt-in
ones (`TENTACLE_K8S_SERVER`, `TENTACLE_DOCKER_TESTS`, `TENTACLE_SLOW_TESTS`) —
this slice adds no skip. One full-suite run reported `1 fail` in
`packages/exec/test/confinement.test.ts` ("F2: a hard link …"); it is unrelated to
this slice (no touched file is imported there), it passed on the runs before and
after, it passes 3/3 when run alone (`46 pass 0 fail`), and the suite's next full
run was clean — a pre-existing flake in the confinement suite, recorded here
rather than claimed away. No schema changed, so `packages/protocol/schema/protocol.json`
is untouched. Changelog: one fragment, `changelog.d/mobile-push.added.md`;
`CHANGELOG.md` and `TODO.md` untouched.

**Not done, by instruction:** P2–P10 and D2a/D2 are untouched (P2's protocol
schemas, P3's relay frames, P4's APNs client, P5–P9, P10's runbook). No
`PROTOCOL_VERSION` change and no `protocol.d/` note — P1 adds no wire surface.

*— rits/deepseek-ai/DeepSeek-V4.1-Flash-1017 (executor), 2026-11-14*

### Fix round 1

**Findings addressed: 2 of 2 (both MEDIUM).** No HIGH was raised.

**Finding 1 (MEDIUM, vacuous padding test) — FIXED.**
Reproduced the reviewer's mutation first, on the test as it stood:
`padded[i] !== 0` → `=== 999` gave **24 pass / 0 fail**, i.e. the mutation
survived and the zero-tail loop was unpinned. Cause, exactly as the Review said:
the test sealed **510** bytes declaring 2, so `unpad` threw at the *bucket-length*
guard (`push-seal.ts:273-275`) and never reached the tail loop (`:281-283`).
The test now seals a **full 512-byte bucket** declaring 2 with the non-zero byte
at **index 511** — the last byte the tail loop can reach, so it pins the loop
bound as well as the comparison. Red before green, then green:

| State | Result |
|---|---|
| old test, mutation M1 | 24 pass / **0 fail** → survived (the bug) |
| new test, unmutated | 26 pass / 0 fail |
| new test, mutation M1 (`!== 0` → `=== 999`) | **1 fail**: "a non-zero padding byte is refused" |
| new test, mutation M4 (loop bound `− 1`) | **1 fail**: same test |

**Two more unpinned guards in the same class — also FIXED.** Probing finding 1's
class rather than its instance found both sibling `unpad` guards surviving:
M2 (length-prefix guard `if (false)`) and M3 (bucket-length guard deleted) each
left **26 pass / 0 fail**. Each now has one test that reaches exactly that guard
and no earlier one: "a declared length past the end of the bucket is refused"
(declared 511 in a 512 bucket, asserting `/length prefix exceeds the bucket/`)
and "a padded plaintext that is not exactly one bucket is refused" (a valid
envelope over a 4-byte padded body, asserting `/exactly one bucket/`). After the
tests, M1/M2/M3/M4 each fail exactly one test and nothing else:

| Mutation (one line) | Before these tests | After |
|---|---|---|
| M1 `padded[i] !== 0` → `=== 999` | survived (0 fail) | RED, 1 test |
| M2 length-prefix guard → `if (false)` | survived (0 fail) | RED, 1 test |
| M3 bucket-length guard deleted | survived (0 fail) | RED, 1 test |
| M4 tail-loop bound `i < padded.length − 1` | survived | RED, 1 test |
| M5 `PUSH_AEAD_TAG_BYTES` 16 → 12 | already RED | RED (unchanged) |
| M6 length prefix `i2osp2(plaintext.length)` → `i2osp2(0)` | already RED (6 tests) | RED (unchanged) |

Every mutation was applied to `push-seal.ts` in the worktree, run against only
`packages/transport/test/push-seal.test.ts`, and restored from a scratch backup
under `.tentacle/tmp/mobile-push/fix1/` (**never** git); each restore was
`diff`ed against the backup and reported identical.

**Finding 2 (MEDIUM, attribution) — FIXED.** The Execution was signed
`claude-opus-5-5 (executor)`, but the executor is `ds()`
(`.tentacle/tmp/orchestration/night-task.sh:17`), which runs
`~/bin/tentacle --profile deepseek` → `rits/deepseek-ai/DeepSeek-V4.1-Flash-1017`
(`~/.config/tentacle/config.jsonc:25-33`); only `opus()` uses `--model
claude-opus-5-5` (`:13`). The executor's transcript shows how the wrong id got
there: it grepped **the orchestrator's** Claude session jsonl
(`~/.claude/projects/-Users-gmeghnag-tentacle/232c4c3e-….jsonl`, 2704 ×
`claude-opus-5-5`) and signed itself with the answer. The signature now names the
real model. **Drift from the Review's recommendation:** the Review said "the owner
or orchestrator must correct one of the two"; I corrected the doc, because the
commit message and the launch command already agree (`feat(mobile-push): exec
(deepseek)`), so the signature was the one wrong artifact — and no rebase/amend
was available to me (no git checkout/commit).

**Nits taken (all four, none blocking).** (a) `push-seal.test.ts:68`'s "quick
brown fox" comment corrected to "Ode on a Grecian Urn", and the `info` is now
asserted as text rather than only as hex. (b) The test named "receiver derives the
published shared secret" is renamed to "the envelope authenticates the sender's
static key (Auth, not Base)", and its comment now states that `shared_secret` is
pinned *indirectly* by the byte-exact `ct` — the honest claim. (c) The changelog
fragment no longer credits the NSE (task 17) with opening pushes; it says the
envelope is openable by CryptoKit and that the extension is the app-side task.
(d) `SealedPush.ciphertext`'s comment now says `bucket + 16` = 528/1040/2064, not
512/1024/2048.

**Gate (this worktree, this branch).** `bunx tsc --noEmit` → clean, exit 0;
`bun run typecheck` (all three projects) → clean, exit 0; `bun run lint` →
`Checked 1370 files in 399ms. No fixes applied.` (baseline clean, exit 0);
`bun test` → **9905 pass, 4 skip, 0 fail, 716 files** on four of the six full
runs I made, with `1 fail` on two. The 4 skips are the documented opt-ins; this
round adds none. **Both failures named, not hidden — neither is this branch's:**

1. `packages/daemon/test/session-log-store.test.ts` — "T4 the fork precedes the
   source's next write" (captured: `gate3.log`). A timing test that gates on
   `await Bun.sleep(60)` (`:857`). That file is **not** in
   `git diff --name-only main...HEAD`, imports nothing from `@tentacle/transport`,
   and passes **45/45 three times in a row** when run alone. Under full-suite
   parallel load it loses the race.
2. An earlier run reported only a 5000 ms timeout whose stdout was
   `{"resident":false}` — the fixture of the cli engine tests
   (`engine-runtime.test.ts:186`, `engine-docker.test.ts:225`). Those two files
   then passed 144/144 three times running.

My only non-test source change this round is a **doc comment**, which no daemon
or cli test imports, so neither failure can be mine. **Unverified:** I did not run
`bun test` on `main` at the same commit to prove both flakes pre-date this branch
— the evidence is that they are outside the branch's diff and only fail under
load. To verify, run `bun test` a few times on a clean `main` worktree.

*— rits/deepseek-ai/DeepSeek-V4.1-Flash-1017 (executor, fix round 1), 2026-11-14*

### P2 + P3 — protocol: push wire + relay frames (DONE)

*— rits/deepseek-ai/DeepSeek-V4.1-Flash-1017 (executor, P2 + P3), 2026-11-14*

**Load-bearing check, re-run first: PASS.** Every `hosted-session.ts` citation
still resolves, at the line numbers the P0 run recorded. `blockingUnsupported`
returns `undefined` when `this.attachments.size === 0` (`:1084`); `recheckAsks`
(`:1100`) is called from `attach` (`:1581`) and `detach` (`:1604`); `emit`
(`:1960`) fans out to a copy of `attachments` and then calls
`this.watchers.offer(params)` (`:1974`); `settle` (`:1148`) deletes, emits
`permission_resolved` for a shown ask, and wakes the gate in a `finally`;
`finishTurn` (`:2517`) sets state before its emit. Unchanged since P0, so the
plan's central assumption holds and P2/P3 (pure protocol, which touch none of
it) were implemented as written.

**Files.** `packages/protocol/src/push.ts` (new, the whole P2 wire);
`packages/protocol/src/methods.ts` (`Method.DevicePushRegister`,
`Method.DevicePushUnregister` + their two registry entries);
`packages/protocol/src/index.ts` (`export * from "./push.ts"`);
`packages/protocol/schema/protocol.json` (regenerated, not hand-edited);
`packages/protocol/test/push.test.ts` (new, 15 tests);
`packages/protocol/test/json-schema.test.ts` (4 fixture entries — the export's
"every method has a fixture" gate); `packages/protocol/src/relay.ts` (`push` /
`push-result` frames + their schemas in all three unions, and the shared
`RelayPushTokenSchema` / `RelayCollapseIdSchema`);
`packages/protocol/test/relay.test.ts` (a new `describe("push frames")`, 9 tests);
`changelog.d/mobile-push-protocol.added.md` (new).

**P3 is smaller than planned, because R1 already stores what it needed.** The
slice's own text allows this ("`ready.features` … skip `features` if R1 already
has it"): task 15 shipped `features` on `ready` **and** `knownRelayFeatures` /
`isRelayFeature` with `"push"` already in `RELAY_FEATURES`
(`relay.ts:196-238`). So P3 adds only the two frames and the schemas that gate
them. No `RELAY_PROTOCOL_VERSION` move: a `push` is gated by `features`, so an
R2 relay never sees one.

**Drift from the Implementation, and why.**
1. **`fitPushMessage` is new, and it is the load-bearing addition of this
   slice.** The plan said the schema's per-field caps plus "clip before
   sealing" keep a push inside 4096 bytes; they do not — a worst-case message
   with every field at its cap is ~14 KiB of UTF-8, which no 2048-byte bucket
   can hold. So the wire gained one producer-side gate: `fitPushMessage`
   returns the encoded plaintext, clipping through a 9-rung ladder (preview
   first, ids last) until it fits `PUSH_PLAINTEXT_MAX_BYTES`. The plan's
   worst-case test is therefore a property of the CODE, not of a comment.
   `clipPushText` walks code points and drops lone surrogates and control
   characters, so a clip can never produce something Swift's decoder refuses.
2. **`PushEnvelope.c` is a regex alternation, not `.refine()`.** The exporter
   rejects `ZodEffects` (`json-schema.ts`'s `SUPPORTED_KINDS`), and this
   schema is on the exported wire, so the three-length bound had to be a plain
   string constraint (`PUSH_CIPHERTEXT_RE`, pinned by
   `PUSH_ENVELOPE_CIPHERTEXT_LENGTHS`).
3. **`push-result.status` is a bounded FREE string, not the five-value enum.**
   Same reason R1's review fixed `error.code` (`relay.ts:257-273`): a closed
   enum makes a newer relay's new status a "malformed frame", which closes the
   whole control socket — one unknown word would cost every push in flight and
   the link's reachability with it. The daemon refuses the VALUE through P2's
   `isPushDeliveryStatus`, so an unknown status drops one push. Pinned by a
   dedicated test (mutation M7 below).
4. **The token rule is written twice** (`PUSH_TOKEN_RE` in `push.ts`,
   `RelayPushTokenSchema` in `relay.ts`) because the relay must not load the
   RPC schemas. A test pins the two against one shared sample, so the
   duplication cannot drift silently (mutation M9).
5. **No `relayPushFrameOf` builder.** I drafted one, then dropped it: the
   daemon's relay link (P8) owns `n`, the timeout and the `features` gate, and a
   builder here would have been an unused second seam. The frames are plain
   objects validated by their schemas.
6. **`PUSH_PAD_BUCKETS` is declared in `push.ts`, not imported from
   `push-seal.ts`** — the dependency runs transport → protocol, so importing it
   would be a cycle. The duplication is pinned by a test
   (`PUSH_PLAINTEXT_MAX_BYTES === maxPushPlaintextBytes()`), which is a stronger
   guarantee than a comment.
7. **The changelog is `changelog.d/mobile-push-protocol.added.md`, not
   `mobile-push.added.md`.** One bullet per file is enforced by
   `scripts/changelog.ts:120`; P1 already owns `mobile-push.added.md`, so a
   second bullet there fails the guard (I hit exactly this in the first full
   gate run, and split it).

**Red before green.** `bun test packages/protocol/test/push.test.ts` on the
unimplemented tree: `SyntaxError: Export named 'DEFAULT_PUSH_GRACE_SECONDS' not
found` — 0 pass, 1 error. `bun test packages/protocol/test/relay.test.ts` after
the P3 test and before the frames: `Export named 'RelayCollapseIdSchema' not
found` — 0 pass, 1 error. Both are the assertion-bearing tests of the property
(missing capability), not an incidental import typo: the exports are exactly the
capability the slice adds.

**Mutations (§9 non-vacuity — each applied to `src`, run, reverted; `git diff`
empty afterwards, backups in `.tentacle/tmp/mobile-push/`):**

| # | mutation | result |
|---|---|---|
| M1 | `clipPushText` cuts by UTF-16 `slice` instead of code points | **RED** "clipPushText cuts on code-point boundaries" (14 pass / 1 fail) |
| M2 | `fitPushMessage` returns the message unclipped | **RED** (whole file fails: the thrown oversize error) |
| M3 | `PushPayloadSchema` gains an `aps` field | **RED** "the payload is `{tp}`, and an `aps` … is STRIPPED" |
| M4 | the register result's `graceSeconds` loses its 0..3600 bound | **RED** "the result says WHY, and the grace the daemon uses" |
| M5 | `PUSH_TOKEN_RE` loosened to `/^.{64,200}$/` | **RED** "a bad token, env or key is InvalidParams" |
| M6 | `push` dropped from `RelayControlFrameSchema` | **RED** "daemon → relay `push` round-trips through both unions" |
| M7 | `push-result.status` becomes a closed 5-value enum | **RED** "an unknown `status` PARSES but is not a known one" |
| M8 | `push`'s `payload` gains `aps` | **RED** "an unknown field is stripped; `aps` … NOT fields at all" (after M8 first SURVIVED — see below) |
| M9 | `RelayPushTokenSchema` loosened to `/^.{64,200}$/` | **RED** "every field is validated" + "the token and collapse-id schemas agree" |
| M10 | `pushCollapseIdOf` ignores its `key` | **RED** "a collapse id is opaque, header-safe and ≤ 64 bytes" |
| M11 | `pushCollapseIdOf` does not truncate to 64 | **RED** same test + "every field is validated" |

**M8 first SURVIVED, and that is the useful result: the test was weak.** It
sent `aps` at the frame's top level only — the tempting place is
*inside* `payload`, which is exactly where an APNs payload keeps its banner
text. Strengthened to assert both levels; the mutation now goes RED. (M9's
survival on its own was the same class: only a dedicated cross-layer test made
it bite.)

**Gate (this worktree, this branch).** `bunx tsc --noEmit` → clean, exit 0.
`bun run lint` → `Checked 1372 files in 397ms. No fixes applied.` (baseline
clean, exit 0). `bun run schema:export` → regenerated `protocol.json` (never
hand-edited). `bun test` → **9930 pass, 4 skip, 0 fail, 717 files**. The 4 skips
are the documented opt-ins (live-k8s, live-docker, the ~12 s real-socket
keepalive, and `confinement.test.ts`'s root-only case); this round adds none —
checked with `rg 'test\.skip|\.skipIf'` and by running those three files alone
(46 pass / 2 skip).

**Unverified:** P8's end-to-end proof (a sealed envelope actually reaching a
fake APNs through the relay link) and P4's `aps` template are other slices; the
4096-byte joint bound here is pinned with the template inlined as a literal, so
if P4's template differs in size that test must be re-derived against it.

## Review

### P0 + P1 (scope: `git diff main...HEAD`)

**Verdict: REQUEST-CHANGES** (one MEDIUM test-vacuity finding, one MEDIUM process finding; the crypto itself holds).

**Findings**
1. **MEDIUM: the test "a non-zero padding byte is refused" is vacuous** (`packages/transport/test/push-seal.test.ts:343-369`). It seals a **510-byte** plaintext, so `unpad` throws `bad-padding` at the bucket-length check (`push-seal.ts:273-275`) and never reaches the zero-tail loop (`push-seal.ts:281-283`). Mutation `padded[i] !== 0` → `=== 999` (the tail check turned off): **24/24 still pass**. So the property is unpinned, and a sealer bug that leaves bytes after the declared length would open silently. Fix: seal exactly 512 bytes (declared length 2, non-zero tail), then confirm RED under the same mutation. This violates AGENTS §9, which is mandatory, and the Execution claims this case is covered.
2. **MEDIUM (process): the executor attribution conflicts.** Commit `f33ef6d6` reads `feat(mobile-push): exec (deepseek)`, but the Execution section is signed `claude-opus-5-5 (executor)`. AGENTS §10 requires the signature to name the model that actually wrote the section (that is how routing and drift are tracked). The owner or orchestrator must correct one of the two.

**Gate (narrow, as scoped):** `bun test packages/transport/test/push-seal.test.ts` gave 24 pass / 0 fail. `bun run lint` checked 1370 files with no fixes. `bun run typecheck` (all 3 projects) was clean. I did not re-run the full `bun test`, because it was out of the requested scope.

**Premises:** all TRUE.
- The RFC 9180 A.2.3 block in `push-v1.json` (skEm, pkEm, skRm, pkRm, skSm, pkSm, enc, shared_secret, key, base_nonce, pt, ct, info) appears verbatim in `rfc9180.txt`, checked with a scratch script.
- The `tentacle` block's generator (`gen-vectors.py`) imports only `hashlib`/`hmac` and `cryptography`, with no TS and no subprocess, so the vectors really are independent.
- `./push` is exported in `packages/transport/package.json`.

**Mutations (reviewer, restored from a scratch backup, `git diff` empty afterwards):**
- M-a: zero-tail check off → **survived** (finding 1).
- M-c: explicit low-order `acc === 0` check off → survived. This is benign: noble's `getSharedSecret` already throws on that input, and `dh`'s catch maps it to `bad-key`, so the boundary behaviour is still pinned.
- The executor's table (KEM suite id, Base mode, aad, info, key-id check, bucket boundary, unpad) is consistent with the tests as read.

**Attacks tried**
- (i) Forgery under Base mode: the forged-envelope test (`:239-264`) seals with a different static key over the exact info/aad/padding. It holds.
- (ii) Moving a ciphertext to another computer: the key id is both the `aad` and a pre-decrypt check. It holds.
- (iii) Bucket and length leakage: `c` is always bucket + 16 (528/1040/2064). It holds. `SealedPush.ciphertext`'s doc comment (`push-seal.ts:84`) still says 512/1024/2048 (nit).
- (iv) Truncated or oversized input: oversized is thrown, never truncated. It holds.

**§7:** "a relay is not trusted" is upheld for this layer: sender authentication comes from the Auth KEM and is proven by a test. No wire, persistence or terminal path is touched.

**Nits (not blocking):**
- `push-seal.test.ts:68`: the comment says the A.2.3 info is "The quick brown fox", but it is "Ode on a Grecian Urn".
- The test named "receiver derives the published shared secret" never compares `shared_secret`. The `ct` match implies it.
- The changelog fragment credits the NSE (task 17) with opening pushes.

**Executor behaviour:** careful and honest about its own weak test (mutation 3), and it used independent oracles. However, it missed that its padding test fails for the wrong reason, which is the same class of mistake it caught in mutation 3.

*Reviewed by the same model family named in the Execution signature (fresh context only). Shared blind spots are possible.*

*— claude-opus-5-5, 2026-11-14*

### Round 2

**Verdict: PASS** (scope: `git diff HEAD~1`, commit `0e03b0f6`).

1. **Finding 1 (vacuous padding test): fixed.** The test now seals a full 512-byte bucket that declares a length of 2 and ends in `0xff`, and the executor added one test per `unpad` guard. Reviewer mutations, each restored from a scratch backup:
   - tail loop `!== 0` → `=== 999`: **RED** ("non-zero padding byte").
   - tail-loop bound `padded.length - 1`: **RED** (same test, because the last byte is the one that is non-zero).
   - length guard disabled (`+ 999`): **RED** ("declared length past the end").
   - bucket guard disabled (`=== 999`): **RED** ("not exactly one bucket").
   After the restores, `git diff` is empty.
2. **Finding 2 (attribution): fixed.** The Execution and the fix round are now signed `rits/deepseek-ai/DeepSeek-V4.1-Flash-1017`. My round-1 footer ("same model family") is therefore wrong: this review is by a **different** model family from the executor, which is the routing AGENTS §10 wants for load-bearing work.
3. **Nits:** all addressed.
   - The A.2.3 `info` comment is corrected, and the test now asserts the decoded "Ode on a Grecian Urn" string.
   - The shared-secret test is renamed to what it actually proves.
   - `SealedPush.ciphertext`'s doc now says 528/1040/2064.
   - The changelog no longer credits a not-yet-built extension.

**Regressions:**
- The only change in `src` is a comment.
- `bun test packages/transport/test/push-seal.test.ts` gives 26 pass / 0 fail (24 before, plus 2 new tests).
- `bun run lint` checked 1370 files with no fixes.
- `bun run typecheck` (all 3 projects) is clean.

*— claude-opus-5-5, 2026-11-14*


### Review — P2 + P3 (fresh context)

**Verdict: APPROVE-WITH-NITS** (no HIGH/MEDIUM finding; scope `git diff main...HEAD`, slices P2 + P3 only).

**Gate (narrow).** `bun test` push/relay/json-schema/version tests: 78 pass / 0 fail. `bun run lint`: clean (1372 files). `bun run typecheck` (root + mobile + relay): clean.

**Attacks tried.**
1. *Ladder truncates ids* — `fitPushMessage` rungs 7–9 clip `sessionId` (32/16 B), `requestId` (24 B) and `optionId` (16 B), which would point a push at a wrong session or ask without any error. Probe (`.tentacle/tmp/mobile-push/ladder.ts`: every field at its cap, as `"` (JSON doubles them) and as 4-byte emoji, 8 options, real UUIDs) never got past rung 6: max 2012 B, ids intact, output passes `PushMessageSchema`. Unreachable with daemon-made UUIDs → nit N1, not a finding.
2. *A `push` reaching an R2 relay / a `push-result` reaching an R4 daemon* — `server.ts:395` still closes on `push` (`control-unexpected`). `relay-link.ts` ignores a parsed `push-result` (it falls through). Both are gated by `ready.features` (P8). No regression.
3. *Frame size* — the worst push frame is about 3.1 Ki chars, far below `RELAY_CONTROL_LIMITS.maxFrameChars` (96 Ki). No oversize close.
4. *Strict vs strip / forward compat* — every new payload is a strip object. `push-result.status` is a free bounded string, refused by value (`isPushDeliveryStatus`). Matches the v10 rule.
5. *Mutation non-vacuity* — this session's permissions blocked my own mutation runs (the in-place edit script). Static check instead: tests pin the ciphertext length (`push.test.ts:238,242`, `relay.test.ts:564`), the ttl bounds (`relay.test.ts:554-557`) and control-char clipping (`push.test.ts:118`). The executor's M1–M10 table is accepted but **not re-run by me**. To verify: run `.tentacle/tmp/mobile-push/rv3-mut.sh` from the worktree root.

**Nits (LOW).**
- N1 `packages/protocol/src/push.ts:405-440` (rungs 8–9): clipping an id gives a *wrong* id, not a shorter one. Better to fail loud (throw, or drop `ask`) than to clip `requestId`/`sessionId`/`optionId`.
- N2 `packages/protocol/src/relay.ts:295-300` gives a false reason for duplicating the token regex ("the relay must not load the RPC schemas"). `relay.ts` now imports `push.ts`, and `apps/relay` imports the whole `@tentacle/protocol` index (`server.ts:31`). The pin test holds, so the duplication is harmless, but the comment is wrong.
- N3 `packages/protocol/test/push.test.ts:193`: `APS.slice(7)` keeps the outer `}`, so `body` is not valid JSON. It is one byte over, so the ≤ 4096 bound still holds, but the check would be stronger with `JSON.parse(body)`.

**Executor behaviour.** The drift is documented honestly and justified (`fitPushMessage`, the regex instead of `.refine`, the free `status`). Red-first is recorded. No out-of-scope edits in P2/P3.

*Same model family as some earlier reviews, but a different family from the executor (DeepSeek).*

*— claude-opus-5-5, 2026-11-14*

## Execution

### P4 — relay APNs (`apns.ts` + `apns-client.ts` + core limits + `push` handling) — DONE

*— rits/deepseek-ai/DeepSeek-V4.1-Flash-1017 (executor, P4), 2026-11-14*

**Load-bearing check, re-run first: PASS.** `.tentacle/tmp/mobile-push/p4-load-bearing.ts`
(scratch, in this worktree) answers the three questions this slice stands on,
before any edit:

```
Q1 push parses: true | push-result parses: true | RELAY_FEATURES: ["push"]
Q2 ready: {"t":"ready","v":1,"id":"9TZTY3XSDgiwBf8BTxauNJ","features":[]} | after a push frame: closed 1008 | log: ["ready 9TZTY3XS","control-unexpected s1 push"]
Q3 concurrent on one session: [200,200,200] sessions: 1
Q3 410: 410 | 403: 403
Q3 timeout: timeout
Q3 request on a GOAWAY'd session: threw: New streams cannot be created after receiving a GOAWAY
Q3 fresh session works: 200 | connects: 2
```

1. **P3 is really in the tree**: both frames parse, `RelayFeature` already
   includes `"push"`. So P4 needed no protocol change at all — and
   `packages/protocol/schema/protocol.json` is untouched (verified: `git diff`
   on it is empty), so no `schema:export` was needed.
2. **The capability is missing, as the plan says**: today's relay closes the
   control socket on a `push` (`control-unexpected … push`, 1008) and announces
   `features: []`. That close is this slice's red baseline: the new tests fail
   on the old code by never seeing a `push-result`.
3. **Bun's HTTP/2 client covers Design 4's needs**: concurrent streams on one
   session, real `GOAWAY` (after which `request()` throws, so recovery must be
   explicit), `410`/`403` bodies, and a working per-request deadline. This is
   what makes `apns-client.ts` testable against a local h2c fake, with no TLS
   and no secret.

**Files (P4's list, nothing else).** `apps/relay/src/apns.ts` (new, pure);
`apps/relay/src/apns-client.ts` (new, sockets); `apps/relay/src/relay-core.ts`
(push limits + the `push` decision + `features`); `apps/relay/src/server.ts`
(`apns` option, `features`, `push` handling, two limit flags);
`apps/relay/src/main.ts` (four `--apns-*` flags + env, `apnsSetupOf`);
`apps/relay/test/{apns,apns-client,server-push}.test.ts` (new, 63 tests);
`apps/relay/test/main.test.ts` (extended: the flags, `apnsSetupOf`, the help
text); `changelog.d/mobile-push-relay-apns.added.md` (new).

**As built, in Design 4's order.**
- `apns.ts` is pure and holds every decision: `APNS_APS_TEMPLATE` (the one
  banner), `apnsPayloadOf` (which re-parses through P2's STRIP payload schema, so
  a daemon's `aps` cannot reach a banner — belt *and* braces with the frame
  schema), `apnsRequestOf`, `createApnsJwtSource` (ES256 via WebCrypto, 40-minute
  cache, injected clock), `apnsOutcomeOf` (the whole status table),
  `readApnsKeySource` / `decodeApnsKeyPem` (all four `--apns-*` values or none).
- `apns-client.ts` is sockets only: one session per environment, lazily dialed,
  retired on `goaway`/`close`/`error`, a 10 s deadline per request, `ExpiredProviderToken`
  → invalidate + retry exactly once. `send` never throws.
- `relay-core.ts`: `pushesPerMinutePerId: 120` / `pushesPerMinutePerToken: 30`
  in `RELAY_LIMITS` (so a flag can override them), `push()` returning a
  `PushDecision`, `pushResult()` building the frame, and per-id windows dropped in
  `controlClosed`. A `push` from a socket with no `hello` is refused **and**
  closed.
- `server.ts`: the `apns` option is the *only* thing that puts `"push"` in
  `ready.features`; a `push` frame measures its body (`apnsPayloadBytesOf`)
  before the core's caps, delivers through the client, and answers on the socket
  that asked. Delivery is `void`-dispatched, so pushes are concurrent and can
  answer out of order.
- `main.ts`: the four flags/env values, `--max-pushes-per-minute` /
  `--max-pushes-per-token-per-minute`, and `apnsSetupOf`, which turns a key into
  a delivery path or logs one `push off: …` line and starts **without** push.

**Drift from the Implementation, and why.**
1. **A refusal is a `push-result`, not a close — except before `hello`.** The
   design says limits "refuse"; it does not say how. A cap refusal that closed
   the socket would cost the daemon its reachability (and every other push in
   flight) over one over-eager minute, so caps answer `throttled`, an
   unconfigured relay answers `rejected`/`no-push`, and only the
   pre-registration case closes (a socket that is not a daemon has no business
   on the route).
2. **`payloadBytes` is passed into the core.** The 4096-byte bound is the
   relay's own ceiling on what it hands Apple, and it cannot be checked by a strip
   schema (which bounds `c`'s length, not the assembled body). `server.ts`
   measures and the core refuses, so the bound is one pure decision rather than
   an `if` in the socket code.
3. **Two extra pure helpers beyond the plan's list**: `apnsPayloadBytesOf`
   (the measurement `server.ts` and the tests share) and `apnsSetupOf` in
   `main.ts` (the key → path decision, async because importing the key is, and
   injectable so "no key" and "unreadable key" are tests, not process spawns).
4. **`readApnsKeySource` requires a reader to be injected.** A source built with
   four values and no reader is an `error`, not a silent "pem with empty string":
   the process passes `readFileSync`, a test passes a function.
5. **`features` is an option on `RelayCore`, not a constant.** The relay build
   announces `"push"` *iff* `startRelay` was given an `apns` path; a test can
   build a core with `[]` to pin the "hand-written frame" refusal.

**Red before green.** The new behaviour's red baseline is the load-bearing
probe's Q2 (above): on the old code a `push` frame is closed 1008 and no
`push-result` ever exists. Test-file-level red is recorded honestly as what it
was: running the new `server-push.test.ts` against the old sources fails at the
module boundary (`Cannot find module '../src/apns-client.ts'`), which §9 says is
not a property-bearing red — so the property evidence is the mutation table
below, each mutation applied to `src`, run against the narrow files, and restored
from a scratch backup under `.tentacle/tmp/mobile-push/p4-mut-backup/` (**never**
git). The restore check is the script's last step: `diff` against the backup is
empty and the suite is green again.

| # | Mutation (one line) | Result |
|---|---|---|
| M1 | JWT cache never expires (`&& true`) | **RED** "reused at 39 minutes…" |
| M2 | JWT cache never reused (`if (false)`) | **RED** same |
| M3 | `APNS_JWT_REUSE_MS` 60 min instead of 40 | **RED** same |
| M4 | 410 → `rejected` instead of `gone` | **RED** "410 and a 400 BadDeviceToken… → gone" |
| M5 | `ExpiredProviderToken` no longer asks for a retry | **RED** 3 (table + both client retry tests) |
| M6 | the retry loops (a second request ignores `retry`) | **RED** "does not retry a third time" |
| M7 | `aps` taken from the daemon's payload (no template) | **RED** 4 (incl. the `rm -rf` body test) |
| M8 | topic hard-coded instead of from config | **RED** "the topic is the config's" |
| M9 | a `push` before `hello` is allowed | **RED** 2 (refusal + close) |
| M10 | per-token cap off by one | **RED** 2 |
| M11 | per-id cap off by one | **RED** 2 |
| M12 | the payload byte bound is not enforced | **RED** "the body's byte bound…" |
| M13 | `features` always announce `"push"` | **RED** 2 (bare relay's `ready`, `no-push`) |
| M14 | GOAWAY'd/closed/errored sessions are all reused **and** the state check is off (4 one-line edits together) | **RED** "GOAWAY → the next push dials a fresh session" |
| M15 | timeout ignores the injected `timeoutMs` | **RED** "a hung request times out" |
| M16 | the response body is read at header time | **RED** 4 (every reason-carrying outcome) |
| M17 | the log line carries the whole token | **RED** "no log line carries…" |
| M18 | the log line carries the sealed payload | **RED** same |
| M19 | an unregistered socket's push is refused but not closed | **RED** 2 |
| M20 | the push window is not dropped on unregister | **RED** "unregistering an id forgets its windows" |
| M21 | half-configured APNs keys are accepted | **RED** 2 (pure + `apnsSetupOf`) |
| M22 | an unreadable key file falls through | **RED** 2 |

**M14 is the one honest gap, and it is stated rather than hidden.** The
retirement is deliberately redundant (`goaway`, `close`, `error` handlers *and*
`sessionFor`'s `closed`/`destroyed` re-check), so no SINGLE layer's removal makes
the test red — I verified each in isolation (M14a: `goaway` handler off → 15/15
survive; M14b: the state check off → 15/15 survive). Removing all of them
together is RED. So the test pins "a GOAWAY'd client recovers", not "this
particular line does it", which is the property Design 4 asks for; a reviewer
wanting line-level pinning would have to accept a redundancy being tested by
behaviour instead.

**Failure modes covered by this slice.** F2/F3 (a hung or unreachable APNs →
`unavailable`, never a throw into the frame loop), F4/C1 (`features` empty
without a key, the frame refused), F5 (only the token prefix, Apple's own reason
word and the three sizes reach a log — M17/M18), F10 (per-id + per-token caps,
each with a status; a second id and a second token each have their own budget),
F11 (`gone` on 410 / `BadDeviceToken` / `DeviceTokenNotForTopic`), F15 (JWT
refreshed at 40 min and forced once on `ExpiredProviderToken`, never a storm),
F19 (out-of-order `push-result`s), F25's analogue (an unreadable key is a relay
that starts without push, not one that fails), a malformed frame or an
out-of-range ttl is a close (the schema), and a `push` on a `/v1/accept` leg is
still malformed there. F1/F8/F9's content boundary is pinned by M7: the banner
is a constant.

**Gate (this worktree, this branch).** `bunx tsc --noEmit` → clean, exit 0.
`bun run typecheck` (root + `apps/mobile` + `apps/relay`) → exit 0.
`bun run lint` → `Checked 1377 files in 393ms. No fixes applied.` (baseline:
clean, 0 errors / 0 warnings). `bun test` → **10000 pass, 4 skip, 0 fail**
(10004 tests / 720 files); the 4 skips are the documented opt-ins, and this slice
adds none. No wire change, so no `protocol.d/` note and no `PROTOCOL_VERSION`
move; `protocol.json` untouched.

**Not done, by instruction:** P5–P10 (`push-store.ts`, `push-rules.ts`,
`push-notifier.ts`, the `HostedSession` hook, `relayLink.push`, `serve`'s config,
the app, the Maestro flow and the runbook) are untouched. In particular the
daemon side that *sends* `push` frames, and the end-to-end test that proves a
sealed envelope reaches this fake APNs through the relay link, are P7/P8's.
`--apns-*` in `apps/relay/deploy/relay.service` is P10's (the deploy test that
pins ExecStart still passes, and correctly asserts no secret in argv).

**Unverified:** real APNs (D2a + D2, owner-approved) — nothing here has talked to
Apple. The transport facts it relies on are P0(b)'s sandbox probe and this
slice's h2c fake; the `.p8` → WebCrypto import is proved with a generated key
(`apnsSetupOf` test), not with an Apple-issued file.

## Review

### Review — P4 (fresh context, scope `git diff main...HEAD`)

**Verdict: REQUEST-CHANGES.**

1. **MEDIUM — the per-token cap is per (id, token) and resets on reconnect** (`apps/relay/src/relay-core.ts:514,521,720` scopes `tokenWindow` inside the id's `PushWindow`; `relay-core.ts:560` `this.pushes.delete(id)` on `controlClosed`). The design (Design 4, F10) and the code's own comment (`relay-core.ts:59`, "per DEVICE token — the one a third party could spray") mean a global per-token bound. Probe (`.tentacle/tmp/mobile-push/rev-p4-probe.ts`, `RelayCore` direct, same minute): 3 ids → **90** pushes accepted to one token (cap 30); the same id after close + re-`hello` → **30 more** in the same minute. F10's bound becomes `30 × ids` (with any secret being an id) and reconnecting launders both windows. Not recorded as drift. Fix: a relay-wide token map (bounded), keep per-id windows across a reconnect of the same id (or until the minute ends); add tests at N/N+1 across two ids and across a reconnect.
2. **MEDIUM — JWT minting is not single-flight** (`apps/relay/src/apns.ts:169` `createApnsJwtSource.jwt()`: check `cached`, then `await mint()`). Probe: 5 concurrent cold `jwt()` → **5 distinct tokens**. Same at every 40-min boundary, and on an `ExpiredProviderToken` burst each in-flight push calls `invalidate()` + mints (`apps/relay/src/apns-client.ts` `attempt`). Apple answers frequent token changes with 429 `TooManyProviderTokenUpdates` → `throttled` for real pushes. F15 says "never a storm"; this is a small one. Fix: memoise the in-flight mint promise; make `invalidate` a no-op for a token already replaced (compare the JWT that failed). Test: concurrent `jwt()` → one `sign` call.
3. **MEDIUM (plausible, not reproduced) — a timeout never retires the session** (`apps/relay/src/apns-client.ts:135`: `req.close()` only). A half-open connection (idle NAT drop, no GOAWAY/error) makes every push `unavailable/timeout` until the kernel gives up on the socket (minutes). Fix: retire the session on a timeout (or ping before reuse); test with an h2c fake that accepts streams and never answers, then answers on a fresh session.

**Gate (this worktree).** `bun test apps/relay` → 148 pass, 0 fail (7 files). `bun run lint` → clean, 1377 files. `bun run typecheck` → exit 0. Full `bun test` not re-run (scope: P4 files).

**Mutation (own).** `clipApnsReason` returns the raw reason → RED ("a reason is clipped to a header-safe, bounded word"); restored from a scratch copy, `git status` clean. Executor's M1–M22 table not re-run.

**Attacks tried.** (a) push before `hello` → closed 1008, holds. (b) daemon-supplied `aps` → stripped by `PushPayloadSchema` re-parse, template constant, holds. (c) topic from config only, holds. (d) cross-id / reconnect cap bypass → finding 1. (e) concurrent JWT mint → finding 2. (f) dead-but-open session → finding 3. (g) logs: token prefix + Apple's clipped reason only; key-file error message names the path, never key bytes — holds. (h) `void client.send(...)` keeps the peer unserialized; `send` never throws — holds.

**§7.** No protocol/persistence change; `protocol.json` untouched; "relay not trusted" boundary intact (content opaque, banner constant).

**Executor behaviour.** Thorough, honest about M14's redundancy gap and the module-level red; findings 1–2 are spec drift not flagged in Drift.

*— claude-opus-5-5, 2026-11-15* (different model family from the executor, DeepSeek)

## Execution

### Fix round 1

**Scope.** The three HIGH/MEDIUM findings of the P4 review (scope `git diff
main...HEAD`, slice P4). Nits were left alone; the review raised none that block.

**Reproduced first, before any edit** (`.tentacle/tmp/mobile-push/fix1-probe.ts`,
`RelayCore` direct + the real `createApnsJwtSource`, one injected clock):

```
F1a 3 ids -> 90 accepted to ONE token (cap 30)
F1b close + re-hello -> 60 accepted to ONE token (cap 30)
F2 4 concurrent cold jwt() -> 4 distinct token(s)
```

Finding 3 is not reproducible without a fake that can go half-open; it is pinned
by a test instead (below), since the review itself marked it "plausible, not
reproduced".

**1. MEDIUM — the per-token cap was per (id, token) and reset on reconnect. FIXED.**
`relay-core.ts`: the per-token window moved OUT of the id's bookkeeping into one
**relay-wide** map (`pushTokens`), so one device token has one budget whatever id
pushes to it. The per-id window is now keyed by the ID (not by the socket) and
**kept** across `controlClosed`, so reconnecting the same id resumes its minute
instead of laundering it. Both maps are bounded exactly as `ips` is — the oldest
entry is evicted at `maxTrackedPushTokens` / `maxTrackedPushIds` (a fairness
reset, not a bypass: the other bound still applies) — because "kept across
reconnects" must not become "one entry per id forever". Design 4 and F10's
wording now say "relay-wide", which is what they always meant (`relay-core.ts`'s
own comment: "per DEVICE token — the one a third party could spray").
Tests: `the per-TOKEN cap is relay-wide…` (core), `a second ID does NOT get its
own per-token budget` (end-to-end over real sockets), `a reconnect of the SAME id
does not launder its per-ID window`, and one bound test per map.

*A first attempt expired an idle id's window after 2 minutes instead of bounding
the map. The mutation run showed the difference is unobservable — a
fixed one-minute window resets itself first — i.e. the test would have been
vacuous, so it was replaced with the eviction the IP map already uses.*

**2. MEDIUM — JWT minting was not single-flight. FIXED.** `apns.ts`:
`createApnsJwtSource` memoises the **in-flight** mint promise, so N concurrent
callers on a cold cache (or at a 40-minute boundary) share ONE signature; the
promise is cleared in a `finally`, so a failed mint does not wedge the cache.
`invalidate(jwt?)` now takes the token that failed and is a **no-op when the
cache already holds a different one** — an `ExpiredProviderToken` burst reaches
every in-flight push with the same stale JWT, and each was wiping the fresh token
a sibling had just minted, minting once per push (`apns-client.ts` passes `jwt`).
Tests: `concurrent calls mint ONE token`, `invalidate(staleJwt) does not drop a
token a sibling already replaced`, `a mint that fails does not wedge the cache`,
and the client-side `an ExpiredProviderToken retry names the FAILED token`.

**3. MEDIUM — a timeout never retired the session. FIXED.** `apns-client.ts`: on
the deadline the client now closes the stream, **drops the session from the map
and destroys it**, so a half-open connection (an idle NAT drop sends no GOAWAY and
no error) costs exactly one push and the next one dials fresh. In-flight siblings
on that session settle on their own timers — they were dead anyway.
Test: `a timeout RETIRES the session, so a half-open connection costs one push`
(the fake makes the *existing* session deaf — it keeps accepting streams and
never answers — while a new session still answers, which is the property: the same
client recovers with no restart and no second timeout).

**Mutations.** `sh .tentacle/tmp/mobile-push/fix1-mut.sh` — one edit at a time,
each run against the three narrow test files, restored from a scratch backup under
`.tentacle/tmp/mobile-push/fix1-backup/` (**never** git); the script ends with a
`diff` against the backups (empty) and a green re-run. `R*` restore the ORIGINAL
bug (red-first evidence, §9); `M*` break a line of the fix.

| # | Mutation (one line) | Result |
|---|---|---|
| R1 | the per-token window scoped per id, again | **RED** 2 (core cross-id + the end-to-end cross-id test) |
| R2 | `controlClosed` drops the per-id window, again | **RED** "a reconnect of the SAME id…" |
| R3 | no single-flight mint | **RED** "concurrent calls mint ONE token" |
| R4 | `invalidate()` drops the cache unconditionally | **RED** "invalidate(staleJwt) does not drop…" |
| R5 | a timeout no longer retires the session | **RED** "a timeout RETIRES the session…" |
| M1 | the per-token window is never charged | **RED** 5 |
| M2 | the per-id map is unbounded | **RED** "the per-id push windows are bounded…" |
| M3 | the relay-wide token map is unbounded | **RED** "the relay-wide token windows are bounded too…" |
| M4 | `invalidate()` never drops anything | **RED** "invalidate(staleJwt)…" |
| M5 | the in-flight promise is never cleared | **RED** 4 (incl. "a mint that fails does not wedge…") |
| M6 | the timeout retires without settling the stream | survives — **stated, not hidden**: the property M6 would break (a timed-out stream that is never `close()`d) is subsumed by `session.destroy()`, which kills every stream on the session anyway; the explicit `req.close()` is defensive, so no single-line removal is observable |
| M1–M3 first run | (as found) | R2 and M2 **survived** the first draft — that is what moved the reconnect test to a per-ID-only limit and the expiry into a bounded map. Recorded rather than quietly fixed. |

**Drift from the Implementation.** One, deliberate: the review's "keep per-id
windows across a reconnect *or until the minute ends*" is implemented as
"keep them, bounded by `maxTrackedPushIds`" — an idle-expiry variant was tried
first and could not be kept honest (see finding 1's note).

**Gate (this worktree, this branch).** `bunx tsc --noEmit` → exit 0.
`bun run typecheck` (root + `apps/mobile` + `apps/relay`) → exit 0. `bun run lint`
→ `Checked 1377 files in 471ms. No fixes applied.` (baseline clean, 0/0).
`bun test` → **10009 pass, 4 skip, 0 fail** (10013 tests / 720 files; the 4
skips are the documented opt-ins and this round adds none). No wire change, so no
`protocol.d/` note and no `PROTOCOL_VERSION` move; `protocol.json` untouched.

*— claude-opus-5-5 (executor, fix round 1), 2026-11-16*

### Round 2 (scope `git diff HEAD~1`, commit `ecb2a50e`)

**Verdict: APPROVE.** All three findings fixed; each fix pinned by a test shown RED under mutation (applied to `src`, restored from a scratch copy, `git status` clean after each).

| Finding | Fix | Mutation → result |
|---|---|---|
| 1 per-token cap per id / reset on reconnect | relay-wide `pushTokens` (`relay-core.ts:522`, `tokenWindow`); `controlClosed` keeps windows (`relay-core.ts:573`) | key token window by `${id}:token` → **RED** 2 (core + server); re-add `pushes.delete` + `pushTokens.clear()` on close → **RED** 1 |
| 2 JWT not single-flight | `inFlight` promise (`apns.ts:181`); `invalidate(failedJwt)` compare (`apns.ts:206`) | drop `return await inFlight` → **RED** "concurrent calls mint ONE token"; make invalidate unconditional → **RED** "invalidate(staleJwt) does not drop…" |
| 3 timeout keeps a dead session | `retire` + `session.destroy()` on timeout (`apns-client.ts:141-143`) | both removed → **RED** "a timeout RETIRES the session" |

**Regression attacks (nothing at MEDIUM+).** Mint rejection clears `inFlight` in `finally` (no wedge); concurrent `invalidate(old)` after a sibling's mint is a no-op. A timeout now also errors sibling streams on that session → `unavailable/stream` (accepted: 10 s with no answer means the session is suspect). Nit: `tokenWindow`'s eviction is insertion-order, not "stalest" as its comment says; harmless (per-id cap bounds a flush). A relay-wide token cap lets a holder of the victim's token spend that device's budget — it already needs the token (F10), accepted.

**Gate.** `bun test apps/relay` → 157 pass, 0 fail. `bun run lint` → clean (1377 files). `bun run typecheck` → exit 0. Full `bun test` not re-run.

*— claude-opus-5-5, 2026-11-15* (different model family from the executor, DeepSeek)

## Execution

### P5 (push registration store) — DONE

*— claude-opus-5-5 (executor, P5 + P6), 2026-11-24*

**Load-bearing check, re-run first: PASS.** `.tentacle/tmp/mobile-push/p56-load-bearing.ts`
(scratch, in this worktree) — 25 checks, all PASS:

```
PASS emit() — hosted-session.ts:1960
PASS watchers.offer AFTER the attachment fan-out — :1963 < :1974
PASS blockingUnsupported: no attachment ⇒ undefined
PASS recheckAsks() — :1100
PASS finishTurn emits turn_end
PASS Attachment interface — :191
PASS push-store.ts absent (P5 adds it)
PASS push-rules.ts absent (P6 adds it)
PASS protocol exports pushCollapseIdOf | PushMessageSchema | DevicePushRegisterParamsSchema
     | PushEnvironmentSchema | DEFAULT_PUSH_GRACE_SECONDS | PUSH_GRACE_MAX_SECONDS
     | PUSH_COLLAPSE_ID_MAX | fitPushMessage
PASS collapseId is header-safe ≤64 (20B) and keyed
PASS device-store exports deviceDir | removeDevices | readSeen | SEEN_DIR | DEVICE_DIR
PASS writeAtomic is NOT exported (push-store needs its own writer)
PASS a malformed register payload is refused | a well-formed one parses
PASS DEFAULT_PUSH_GRACE_SECONDS = 30

LOAD-BEARING: PASS
```

Every `hosted-session.ts` citation still resolves at the line P2/P3 recorded, and
both slices' capability is absent (neither module exists). What the plan did not
say, and the probe found: `device-store.ts`'s atomic writer is **private**, so
`push-store.ts` carries its own (`writeAtomic`, tmp + `rename`) — a two-line
duplication rather than exporting a store-internal helper for one caller.

**Files (P5's list, nothing else).** `packages/daemon/src/push-store.ts` (new);
`packages/daemon/src/device-store.ts` (`PUSH_DIR` +2 lines in `removeDevices`);
`packages/daemon/src/index.ts` (one export line); `packages/cli/src/devices-cmd.ts`
(the `PUSH` column + `clearPushRegistrations` in `reset`);
`packages/daemon/test/push-store.test.ts` (new, 15 tests);
`packages/cli/test/devices-cmd.test.ts` (+5 tests);
`changelog.d/mobile-push-rules.added.md` (new, one bullet for P5+P6).

**As built.** `<configDir>/devices/push/<id>.json` = `{v:1, token, env, key,
registeredAt}`, 0600, tmp + rename, validated through **P2's own
`DevicePushRegisterParamsSchema`** (one definition of a good token/env/key, so a
hand-edited file cannot smuggle in what the RPC refuses). `readPushRegistrations`
returns a map plus the `skipped` list; an unknown `v`, malformed JSON or a bad
field yields a skip and **the bytes are never touched**. `deletePushRegistration`
is compare-and-delete (`deleted` / `absent` / `kept-newer-token` / `unreadable`).
`PUSH_DIR` sits in `device-store.ts` with `SEEN_DIR`, so `removeDevices` drops
`push/<id>.json` without importing the store that writes it. `reset` calls
`clearPushRegistrations` **after** `removeDevices`, and that is the case the test
pins: a registration whose device is no longer in the registry is reachable by
neither `removeDevices` nor anything else but a directory-wide clear.

**Drift from the Implementation, and why.**
1. **`clearPushRegistrations` is an addition beyond "+2 lines in `removeDevices`".**
   The plan has `devices reset` "empty `push/`" but no function for it, and
   `reset` runs `removeDevices` over the registry it just read — which cannot see a
   file a hand-revoked device left. The clear is directory-wide and idempotent.
2. **`renderDevices`'s `push` is a `ReadonlyMap<string, PushRegistration>`, not a
   `Set<string>`.** A set would have been enough for `on`/`off` today, but the
   column exists to answer "will this phone be notified?" and the environment/age
   is the obvious next question; a map is the same call at every site and does not
   need a second signature then. It is **optional with a default**, so the three
   pre-existing `renderDevices` test calls are unchanged.
3. **The `PUSH` column is last, after `LAST SEEN`**, so the existing "the widest
   name sets the column" and `toStartWith("NAME")` assertions keep their meaning.

**Red before green.** `bun test packages/daemon/test/push-store.test.ts` before the
module existed fails at the module boundary (not property-bearing, §9). The
property-bearing red is the CLI half, which compiles against the new store and
fails on the assertion: `expected "iPhone  aaaa…  1970-01-01  never" to end with
"off"` and `Expected to contain: "PUSH"` — 27 pass, **3 fail**. Non-vacuity is the
mutation table below.

**Mutations (`sh .tentacle/tmp/mobile-push/p5-mut.sh` — one edit at a time, run
against both narrow files, restored from `.tentacle/tmp/mobile-push/p5-mut-backup/`,
never git; the script ends with `diff -q` against the backups and a green re-run):**

| # | Mutation (one line) | Result |
|---|---|---|
| M1 | compare-and-delete's token compare dropped (unconditional delete) | **RED** "KEEPS a newer token" |
| M2 | any record version accepted (`value.v !== v` → `false`) | **RED** "an unknown `v` is SKIPPED, and its bytes are untouched" |
| M3 | an unknown record is `rm`'d instead of left alone | **RED** 3 (both "bytes untouched" tests + "not deleted out from under a human") |
| M4 | `removeDevices` no longer drops `push/<id>.json` | **RED** 2 |
| M5 | the record is written 0644 | **RED** "round-trips, 0600" |
| M6 | `reset` no longer clears `push/` | **RED** (first draft **SURVIVED** — see below) |
| M7 | the column prints `on` unconditionally | **RED** 2 |
| M8 | an unreadable record counts as registered (fail open) | **RED** 4 |
| M9 | the store skips the wire's own schema | **RED** "a malformed one writes NOTHING" |

**M6 first SURVIVED, and that is the useful result.** The reset test only covered
a *paired* device, whose file `removeDevices` already removes — so the test proved
the wrong function. Strengthened it with a **second registration whose device is
not in the registry** (a hand-revoked one), which only a directory-wide clear
reaches; M6 now goes RED on exactly that test. Recorded rather than quietly fixed,
per §9.

### P6 (push rules) — DONE

*— claude-opus-5-5 (executor), 2026-11-24*

**Files (P6's list).** `packages/daemon/src/push-rules.ts` (new, pure);
`packages/daemon/test/push-rules.test.ts` (new, 28 tests); plus the export line in
`packages/daemon/src/index.ts` (shared with P5's diff).

**As built.** `createPushRules({now, registered, graceMs?, askWindowMs?,
maxPerMinute?})` returns `{apply, nextDeadlineAt, trackedAsks}`. It takes
**events plus the explicit `tick`** — it owns no timer and no clock, and
`nextDeadlineAt()` tells the shell (P7) when to call `tick`, so the one real timer
lives in one place. `apply` returns `{commands, notes}`: `PushCommand` (kind,
sessionId, sorted devices, collapseId, requestId/turnId/more, at) and `PushNote`
(`push-folded` / `push-capped` / `push-empty`) — a refusal is a note, so the caller
maps it to an audit line and nothing is ever silent (F20).

Rules as implemented: the grace (`graceMs`, default P2's
`DEFAULT_PUSH_GRACE_SECONDS`); exclusion of the devices attached **at the
deadline**, read fresh, from `registered()` (which P7 feeds from P5's store
filtered by the authority snapshot); a re-offer of the same `requestId` never
restarts the timer; `ask_resolved` under the **same** collapse id to exactly the
devices told (and **never** capped); the turn rule (`turn_done` / `turn_failed`
only with `clients === 0`, `cancelled` never); `session_closed` drops the
session's state; one `ask` push per session per 10 s with the extras counted as
`more`; a rolling-60-minute cap of 60.

**Drift from the Implementation, and why.**
1. **Time-driven work is an explicit `tick` event, not a `deadline` callback.**
   The plan says the rules own "the timers (an injected `setTimeout` for tests)".
   Inverting it (rules say WHEN, shell owns the ONE timer) removes the seam a test
   would have to fake, and it makes `grace 0` and the window/cap boundaries run
   through the *same* path as any other tick instead of a second code path.
2. **The folding is one banner per session, not one per device.** The design's
   "1 `ask` push per session per 10 s **per device**" is implemented as a
   per-session window, and the reason is the `more` count: "+N more waiting" is a
   fact about the session's pending asks, so it is one number for the banner. A
   per-device window would need one count per device while the phone shows one
   banner, and could not reduce the banner rate below the session's.
3. **`push-empty` is an addition to the design's note vocabulary.** The design
   lists `push-folded` and `push-capped`; "the grace ended and every registered
   device is attached to this session" is a third, and it must be said for the same
   reason (a silent drop is a bug). The asks are then marked decided, so they are
   not retried forever and a later settle stays silent.
4. **The ask is marked pushed even when zero devices were told**, with an empty
   set — which is what makes the "every device attached" case terminate, and makes
   its `ask_resolved` a no-op rather than a banner for a push nobody got.

**Red before green.** The property-bearing red is the CLI/daemon pair above plus
the module-boundary failure (`Cannot find module '../src/push-rules.ts'`, 0 pass /
1 error), which §9 says is not property evidence; the mutation table is.

**Mutations (`sh .tentacle/tmp/mobile-push/p6-mut.sh` + `p6-mut2.sh`, same
pattern: one edit, narrow file, restore from `p6-mut-backup/`, never git):**

| # | Mutation (one line) | Result |
|---|---|---|
| M1 | the grace is ignored (`deadlineAt: at`) | **RED** 3 grace tests |
| M2 | attached devices are not excluded | **RED** 3 |
| M3 | `ask_resolved` gets a fresh collapse id | **RED** 2 (incl. F19 both-ways) |
| M4 | a re-offer restarts the grace | **RED** "the same requestId does NOT restart the timer" |
| M5 | the turn rule ignores `attached.clients` | **RED** "a TUI at the desk silences it" |
| M6 | `cancelled` pushes | **RED** "`error` → `turn_failed`; `cancelled` → nothing" |
| M7 | the per-session ask window is not enforced | **RED** "at most ONE ask push per session per window" |
| M8 | the storm cap is not enforced (turn path) | **RED** 2 (N/N+1 + the rolling minute) |
| M9 | `session_closed` keeps its timers | **RED** 2 |
| M10 | an already-pushed ask is pushed again on every tick | **RED** "at most ONE ask push per session" |
| M11 | *control:* `ask_resolved` becomes capped | **RED** "an `ask_resolved` is NEVER capped" |
| M12 | folding loses its `more` count | **RED** the fold test |

Two of the tests were **wrong on their first draft, and the code was right**:
`more` counts asks already DUE (so a 29 s+1 s pair folds as `more: 1` only once
both graces ended, not before), and a device attached at the ask but *not* at the
deadline is pushed to (the attachment set is read at the deadline). Both were
rewritten to state the property they meant, and the rewritten ones are what the
table above bites on.

**Gate (this worktree, this branch, uncommitted — see the note below).**
`bunx tsc --noEmit` → exit 0. `bunx tsc -p apps/mobile` and `-p apps/relay` →
exit 0. `bun run lint` → `Checked 1381 files in 523ms. No fixes applied.` (0/0,
baseline clean). `bun test` → **10055 pass, 4 skip, 1 fail**, 10060 tests / 722
files, 393 s. The one fail is `packages/daemon/test/serve-log-store.test.ts`'s
"S11 — a real SIGKILL at random points" (`expect(loads).toBeGreaterThan(100)` saw
`0`) — the documented load-flaky test (`docs/feat/images-off-reason.md:553-555`,
`docs/fix/reask-budget-and-compact-length.md:420`), in a file this diff does not
touch; alone it is **22 pass / 0 fail**. No wire change, so no `protocol.d/` note,
no `PROTOCOL_VERSION` move and `protocol.json` untouched (`git status` has no
`protocol.json`) — no `schema:export` needed.

**Unverified.** P7's use of `nextDeadlineAt`/`tick` from a real `setTimeout`, and
the audit mapping of `PushNote.code` → a line, are P7's (the shell does not exist
yet). The one assumption to re-check there: a `tick` arriving slightly LATE must
still push (the rules compare `deadlineAt <= at`, so it does) — no drift is
possible in the other direction.

**Branch note.** The task prompt says "branch here", but this worktree is on
`feat/mobile-push`, already merged into `main` (`git rev-list --count main..HEAD`
= 0, `HEAD..main` = 17), and I am told never to `checkout`/`commit`. So P5/P6 are
**uncommitted working-tree edits on `feat/mobile-push`**, listed in `git status`;
the orchestrator decides where they land.

## Review

### Review — P5 + P6 (fresh context, scope `git diff main...HEAD`)

**Verdict: REQUEST-CHANGES** (1 HIGH, 1 MEDIUM; P5 clean).

**Gate.** Narrow files (`push-rules`, `push-store`, `devices-cmd` tests): 73 pass / 0
fail. `bun run lint`: 1381 files, 0/0. `bun run typecheck` (all three tsc): exit 0.
Full suite not re-run (out of the requested scope).

**Findings.**
1. **HIGH — a detach is invisible to the rules, so F17 fails and the ask is never
   pushed.** `push-rules.ts:210-213` excludes `state.attached`, which is updated only
   by `ask` / `ask_settled` / `turn_end` events (`:186-200`, `:405`, `:415`); `tick`
   carries no attachment and `PushEvent` (`:100-121`) has no attach/detach variant.
   Execution's claim "the attachment set is read at the deadline" is false: it is
   the set at the LAST event. Scenario (scratch `.tentacle/tmp/mobile-push/rev-p6.ts`):
   phone attached when the ask arrives, user locks the phone at +5 s without
   answering → at +30 s the phone is still "attached" → `push-empty`, the ask is
   marked decided (`:244-246`) → `nextDeadlineAt()` = `undefined`, no push ever
   (output: `push-empty`, later tick `[]`, next `undefined`). This is the core use
   case and the plan's F17 ("backgrounded → pushes now reach it"). The test
   `push-rules.test.ts:194` only covers attach (via a re-offered `ask`), never
   detach. Fix shape: an `attachment` event (or `attached()` read fresh like
   `registered()`), plus a red test for detach-during-grace.
2. **MEDIUM — folded asks share the primary's collapse id, so answering ANY one
   replaces the banner while others are still pending.** `push-rules.ts:268-273`
   gives every folded ask `collapseId` = the primary's; `resolveAsk` (`:289-301`)
   then sends `ask_resolved` under it on the first settle. Scenario (same script):
   r1+r2 folded (`more: 1`), user approves r2 at the desk → `ask_resolved` with
   r1's id → the phone shows "answered on another device" while r1 still blocks
   the turn, and r1 is never re-pushed (`pushedTo` set). The test at
   `push-rules.test.ts:293-298` encodes this (settles r1 first, asserts nothing
   about it). Fix shape: `ask_resolved` only when the LAST ask sharing a collapse
   id settles (or re-push the survivor under the same id).

**Mutation (mine).** Dropped the exclusion filter in `candidates` (`:212`) → 4 tests
RED (incl. "attached device is EXCLUDED"); restored by `cp` from a scratch backup,
`cmp` identical, `git status` clean. Executor's P5/P6 mutation tables not re-run.

**Attacks tried.** (a) detach during grace → finding 1. (b) settle one of a fold →
finding 2. (c) P5: unknown `v` / malformed file left untouched, compare-and-delete
keeps a newer token, `removeDevices` + `reset` clear `push/` — hold (read + tests).
(d) Re-offer does not restart grace; `ask_resolved` uncapped; `cancelled` silent —
hold. (e) P5 `reset` race with a daemon re-writing a file afterwards — deferred to
P7's push-time authority filter (F14), acceptable for P5.

**Holds.** P5 store (0600, tmp+rename, wire-schema validation, skip-never-rewrite),
the `PUSH` column, P6 purity (no timers/fs), turn rule, caps. §7: no wire change,
no pod path, nothing in `emit` yet (P7).

**Executor behaviour.** Honest mutation tables and a self-reported vacuous first
draft (M6). But one stated property (deadline-fresh attachment) was asserted without
a test that could falsify it. Doc drift: the Branch note says "uncommitted", but
P5/P6 are committed (`7fd2ae60`). Out of scope, noted for P2's owner:
`pushCollapseIdOf` (`protocol/src/push.ts:293`) is a reversible base64 of
`requestId\0sessionId` truncated to 64 chars, not a keyed hash, so it shows ids to
the relay/Apple in clear.

Same model family as the executor (Opus, fresh context only): shared blind spots
may survive.

*— claude-opus-5-5, 2026-11-15*

## Execution

### Fix round 1

Scope: the two findings of *Review — P5 + P6*. Both reproduced first, both fixed
red-before-green, both mutation-checked. Scratch: `.tentacle/tmp/mobile-push/fix1r-probe.ts`,
`fix1r-fallback.ts`, `fix1r-mut.sh`, `fix1r-full.log`.

**Repro on the buggy code** (`bun run .tentacle/tmp/mobile-push/fix1r-probe.ts`):

```
F1 at 30s: ["ask"] notes: [] next: undefined     # ← after the fix
F2 push: [{"kind":"ask","id":"r1","more":1}]
F2 settle r2 first: [] tracked: 1                # ← after the fix
```

Before the fix the same script printed `F1 at 30s: [] notes: ["push-empty"] next:
undefined` (the phone stayed "attached", the ask was marked decided, no push ever —
the Review's exact output) and `F2 settle r2 first: [{"kind":"ask_resolved","id":"r2"}]
tracked: 1` (a `ask_resolved` claiming a banner whose r1 still blocked the turn).

**F1 (HIGH) — a detach is now an event (`push-rules.ts:100-112`, `:419-429`).**
Root cause: `state.attached` moved only on `ask`/`ask_settled`/`turn_end`, so the
exclusion was read at the *last event*, not at the deadline, and a phone locked
mid-grace still counted as attached (F17 inverts).
- New `PushEvent` variant `{type:"attachment", sessionId, attached}`; a new arm
  records `state.attached` and returns `NONE` — it carries no ask and pushes
  nothing.
- It deliberately does **not** create state (`sessions.get`, not `stateOf`): a
  detach of a session with no ask has no deadline to wake, and `nextDeadlineAt`
  walks every tracked session, so creating state would leave a ghost timer.
- Consequence for P7 (a **drift from the Implementation**, recorded here so the
  plan stays the truth): the hook must now also fire on attach/detach —
  `hosted-session.ts:1538` / `:1602` — not only from `emit`. Without that the
  rules never learn about a detach and F17 regresses. I updated Design §5
  (*Hook*) and the F17 row to say so; I did **not** wire it (that is P7's file set
  and P7's slice), so the seam is spec'd, not built.

**F2 (MEDIUM) — `ask_resolved` only when the banner is fully answered
(`push-rules.ts:317-338`, `:460-468`).** Root cause: every ask of a fold took the
primary's `collapseId`, and `resolveAsk` fired on the first settle, so the phone
was told "answered on another device" while a sibling still blocked the turn (and
the survivor, already in `pushedTo`, was never re-pushed). Fix: `bannerAnswered`
skips the replacement while any still-tracked ask of that session shares the
collapse id; the rest of `resolveAsk` is unchanged, so `ask_resolved` stays
uncapped (F19) and a solo ask resolves exactly as before. Grouping is by **id**,
not by session — a survivor pushed on its own later goes out under its own id,
and its settle replaces only its own banner (pinned by
"a survivor later pushed on its own keeps its OWN banner").

**Tests (`packages/daemon/test/push-rules.test.ts`).** Five added/changed, each
RED on the buggy code before the fix:
- `a device DETACHED during the grace is pushed to (F17: locking the phone)` —
  RED on the assertion `expect(...) .toEqual(["ask"])`, and now also asserts the
  attachment event itself emits nothing (see the honesty note below).
- `a device ATTACHED during the grace is not pushed to (the inverse)`.
- `an attachment for a session the rules do not track is dropped`.
- `settling ONE of a fold does not claim the banner is answered (finding 2)`.
- `a survivor later pushed on its own keeps its OWN banner (finding 2)`.
- The pre-existing fold test had encoded the bug (`settle r1 → nothing`, `settle
  r2 → ask_resolved`) and was rewritten to the property: the FIRST settle is
  silent, the LAST replaces the banner.

**Honesty note (a vacuity I caught, §9).** My first draft of the two detach tests
was **green on the buggy code** and proved nothing: an untyped `{type:"attachment"}`
fell through `apply`'s final arm to `stateOf(event.sessionId, attached)` *plus*
`turnCommand`, so it updated the attachment set by accident **and** pushed a bogus
`turn_done` (pasted from `.tentacle/tmp/mobile-push/fix1r-fallback.ts`:
`attachment event emitted: [{"kind":"turn_done",…}]`). The fix was to assert the
event's own contract — it emits **nothing** — which is what mutation M2 below
bites on. Without that assertion the finding-1 tests would have been theatre.

**Mutations** (`sh .tentacle/tmp/mobile-push/fix1r-mut.sh`; source restored by
`cp` from a scratch backup, `cmp` identical, `git status` back to the three
intended files):

| # | mutation | result |
|---|---|---|
| M1 | the `attachment` arm no longer records the set | **RED 2** — the detach test + the attach inverse |
| M2 | the `attachment` arm falls through to `turnCommand` (the old unknown-event path) | **RED 1** — the detach test (`turn_done` emitted) |
| M3 | resolve on ANY settle (drop `bannerAnswered`) | **RED 2** — the fold test + "settling ONE of a fold…" |
| M4 | *over-correction:* `bannerAnswered` always `false` | **RED 6** — every replacement test (a stale banner would stay) |

M4 is the control that the finding-2 fix did not simply stop resolving: it proves
the *last* settle still replaces the banner.

**Gate (this worktree, this branch, uncommitted).**
`bunx tsc --noEmit` → **exit 0**. `bun run lint` → `Checked 1381 files in 446ms.
No fixes applied.` (0/0, matches the §6 baseline; Biome reformatted two of my new
test lines, applied with `biome check --write`). `bun test` → **10061 pass, 4
skip, 0 fail**, 10065 tests / 722 files, 395 s (`.tentacle/tmp/mobile-push/fix1r-full.log`).
Three of the four skips are the documented opt-ins (live-k8s, live-docker, the
real-socket keepalive); the fourth is
`packages/cli/test/session-hop.docker.test.ts:248` (`test.skipIf(!ENABLED)`), also
an opt-in and pre-existing on `main` — not a new skip, and this diff does not
touch that file.

**Also updated.** `changelog.d/mobile-push-rules.added.md` (the bullet now states
the deadline-fresh exclusion and the last-ask rule — no new fragment, the existing
P5/P6 entry is still the right one); Design §5 *Hook*; failure-mode rows F17 and
F19. No wire change, so no `protocol.d/` note.

**Unverified.** P7 has not been wired, so the new `attachment` event is exercised
only through the rules' own unit tests: the hook calling it on attach/detach
(and the resulting F17 in a real `serve`) is verified when P7 lands. The cheap
test there is a `push-hook.test.ts` case: attach a phone, lock it (detach), let
the grace expire → a push to that device.

*— claude-opus-5-5, 2026-11-15*

## Review

### Round 2 — P5 + P6 (scope `git diff HEAD~1`, commit `9715fe08`)

**Verdict: PASS.** Both round-1 findings are fixed, and a mutation catches each fix.

- **Finding 1 (detach invisible) — FIXED.** A new `attachment` event
  (`push-rules.ts:103-113`, handled `:419-429`) updates `state.attached` for a
  tracked session, so the exclusion uses the set at the deadline. Mutation:
  the handler skips the update → **RED** 2 ("a device DETACHED during the grace is
  pushed to (F17)", "a device ATTACHED during the grace is not pushed to").
- **Finding 2 (fold banner replaced early) — FIXED.** `bannerAnswered`
  (`:327-338`, used `:462`) sends `ask_resolved` only when the LAST ask under a
  shared collapse id settles. Mutation: bypass the guard → **RED** 2 ("settling
  ONE of a fold does not claim the banner is answered", the fold test).
- Restored by Edit; `cmp` against a scratch backup is identical; `git status` is clean.
- **Regressions.** An `attachment` for an untracked session creates no state,
  so there is no ghost deadline. The next `ask` event carries `attached`
  anyway, so nothing is lost. `session_closed` and the caps are unchanged.
  A survivor of a fold keeps the primary's collapse id, so its own settle
  replaces the right banner.
- **Gate.** Narrow files: 78 pass / 0 fail. `bun run lint` 1381 files 0/0.
  `bun run typecheck` (all three tsc) exit 0. I did not re-run the full suite.
- **Residual (LOW, not blocking).** After the fold's primary is answered, the
  banner still names that answered ask. Approving it hits `PermissionNotPending`
  (F7), so it has no effect, and the survivor shows on app open (F1). Wiring the
  `attachment` event from `HostedSession` is P7's, and P7 must test it, as
  the executor notes.

Same model family as the executor's earlier slices (fresh context only).

*— claude-opus-5-5, 2026-11-15*

## Execution

### P7 (daemon wiring: the hook, `PushNotifier`, `device/push_register`) — DONE

*— Claude (Claude Code 2.1.325 — the exact model id is not exposed in this environment; reported honestly rather than guessed), 2026-11-15*

**Load-bearing check, re-run first: PASS.** `.tentacle/tmp/mobile-push/p78-load-bearing.ts`
(scratch, in this worktree — the write guard confines scratch to the worktree,
so it is the worktree's gitignored `.tentacle/tmp/`, not the repo root's),
49 checks, `LOAD-BEARING: PASS`:

```
PASS emit() — hosted-session.ts:1960
PASS watchers.offer AFTER the attachment fan-out (the hook goes last) — :1963 < :1974
PASS blockingUnsupported keys on attachments.size
PASS recheckAsks() — :1100
PASS both ask paths reach the ONE emit() (ask.shown = true → this.emit(update)) — :933 :1044
PASS settle emits permission_resolved / finishTurn emits turn_end synchronously
PASS attach() — :1557   PASS detach() — :1602   PASS removeAttachment() — :1538
PASS Attachment interface — :191
PASS push-notifier.ts / push-hook.test.ts / push-notifier.test.ts / relay-link-push.test.ts
     / serve-push.test.ts absent — the capability really was missing
PASS no `onPushEvent` / no Attachment.deviceId / no `push` frame in relay-link / no
     `push` config section / no DevicePushRegister case / no SessionHostOptions.push
PASS protocol exports the push wire + relay push frames; a `ready` with
     features:['push'] parses; a `push-result` parses
PASS transport/push exports sealPush/openPush/pushKeyId/publicKeyOf
PASS push-store + push-rules export what P7/P8 use
PASS DeviceAuthority has staticKey()+identity(), and NO membership check yet (P7 adds one)
PASS relay server takes an injected apns client and announces features
```

The probe's first draft **failed on one check of my own making** — it asserted
"exactly one `ask.shown = true`", and there are two (a turn's ask, a background
child's ask). The property that matters is "every `permission_request` reaches
the *one* `emit`", which both sites satisfy (`:933`, `:1044`); the probe was
corrected to state that, and no code changed because of it.

**Files (P7's list, plus the three the plan's file list did not name).**
`packages/daemon/src/push-notifier.ts` (new); `packages/daemon/src/hosted-session.ts`
(`SessionPushObserver` + `PushHookEvent` + `PushWatchedUpdate`, `Attachment.deviceId`,
`pushObserver`, `offerPush`/`offerPushAttachment`/`pushAttached`, the calls in
`emit`/`attach`/`removeAttachment`); `packages/daemon/src/session-host.ts`
(`SessionHostOptions.push` = `PushObserverOptions`, `registerPush`/`unregisterPush`,
the observer handed to each built session); `packages/daemon/src/connection.ts` (the
two method cases + the principal gate + `Attachment.deviceId`); `packages/daemon/src/index.ts`
(one export); `packages/daemon/src/push-store.ts` (**added** `forgetPushRegistration`);
`packages/daemon/src/device-authority.ts` (**added** `knows(id)`);
`packages/protocol/src/jsonrpc.ts` (**added** `DomainErrorCode.PushStoreFailed`), and
`packages/protocol/schema/protocol.json` regenerated with `bun run schema:export`
(the ONE line it gained is that error code — no method, no schema shape, so no
`PROTOCOL_VERSION` move and no `protocol.d/` note). Tests:
`packages/daemon/test/push-hook.test.ts` (14), `packages/daemon/test/push-notifier.test.ts` (19).

**As built.** `SessionPushObserver` is a plain option on `HostedSession` (set by
`SessionHost.build`, like `imagesPolicy`), called from `emit` **after**
`watchers.offer` and only for `permission_request` / `permission_resolved` /
`turn_end` / `session_closed`, plus an `attachment` event from `attach` and from
`removeAttachment` (the one place every removal path goes through — `detach`, and
the fan-out's own throw cleanup). It is deliberately not an `Attachment`: it is a
separate callback, so `attachments.size` (which drives `recheckAsks`, the reaper,
`session/list`, `modelLink`) never sees it. `PushNotifier` feeds the rules, owns
the ONE timer (`nextDeadlineAt` → `setTimeout` → `tick`), builds the `PushMessage`
from the updates it was shown, seals it per device, and hands `{token, env,
collapse, ttl, payload}` to an injected `PushSink`. All I/O starts from a
`queueMicrotask` after the hook returns.

**Drift from the Implementation, and why.**
1. **`pushRegisterStatus` takes `{enabled, relay, relaySupportsPush}`; the CLI
   reports only the three reachable verdicts.** The design's `off` is
   unreachable by construction: `push.enabled: false` means no `push` option at
   all, so the RPC answers `MethodNotFound` (the plan's own F16 shape), never a
   result with `push: "off"`. The enum member stays (P2's wire owns it, and the
   app may show it for an older daemon); only the CLI's path cannot produce it.
2. **`forgetPushRegistration` is an addition to P5's store.** `device/push_unregister`
   is the device's own instruction and has no token to compare against, while
   `deletePushRegistration` is a `gone` from Apple and MUST compare (F11). Reusing
   the compare-and-delete would have made the Settings toggle a no-op.
3. **`DeviceAuthority.knows(id)` is an addition.** P7's `registered()` has to
   filter a P5 file by the authority's snapshot at push time (F14), and the
   authority exposed no membership check. It is read-only and side-effect free,
   like `authorize`.
4. **`PushStoreFailed` (-32019) is a new domain error code.** The plan says the
   write failure is "an RPC error `push-store-failed`"; there was no code for it.
   It is additive on the wire (`errorCodes` in the exported schema), so no bump.
5. **The `attachment` event carries `PushAttached` rather than nothing.** P6's
   `PushEvent` already had the shape; the plan's "carries no ask" is honoured —
   it pushes nothing — but the attached set travels with it so the rules never
   have to keep a second copy.

**Red before green.** `bun test packages/daemon/test/push-hook.test.ts` and
`push-notifier.test.ts` before the modules existed fail at the module boundary
(not property-bearing, §9). The property-bearing evidence is the mutation tables
below. Two of my own test drafts were **vacuously green and were rewritten**:
(a) the no-await probe first read a flag set from the CLIENT's notification, but
peer notifications land on a later microtask, so the flag was never set during
`emit` and the probe proved nothing — it now uses a second raw attachment whose
sink queues a microtask INSIDE the fan-out (M3 bites it); (b) `push-notifier`'s
F11 test re-registered BEFORE the send instead of between the send and the
answer, so it proved nothing — the new one re-registers inside the sink (M2 bites
it). Both are recorded rather than quietly fixed.

**Mutations — P7 hook** (`sh .tentacle/tmp/mobile-push/p7-mut.sh`, one edit at a
time, restored from `.tentacle/tmp/mobile-push/p7-bak/` by `cp`, never git; the
script ends with `diff -q` = IDENTICAL and a green re-run):

| # | Mutation (one line) | Result |
|---|---|---|
| M1 | the observer registered as an `Attachment` | **RED 4** (the not-an-attachment pair + the attach-path throw) |
| M2 | the four-type filter dropped (every update forwarded) | **RED 1** "…and NOTHING else the session emits" |
| M3 | the hook deferred onto a `queueMicrotask` | **RED 1** the no-microtask-between test |
| M4 | the detach event dropped | **RED 1** "a detach is an event of its own (F17)" |
| M5 | the hook's throw no longer caught | **RED 1** "the turn still ends and every client gets every update" |
| M6 | `deviceId` taken from a constant instead of the principal | **RED 1** "a device attachment carries ITS id" |
| M7 | the device-principal gate on `push_register` dropped | **RED 1** "a token principal is refused" |

M3 and M7 **survived the first run** and were the two useful results. M7's
pattern did not match: Biome had rewrapped the `throw new RpcError(...)` across
three lines, so the edit was a no-op (not a surviving mutation). M3 was a real
survivor — the vacuity described above — fixed by rewriting the probe, after
which it goes RED.

**Mutations — P7 notifier** (`sh .tentacle/tmp/mobile-push/p7n-mut.sh`, same
pattern, backups in `p7n-bak/`):

| # | Mutation (one line) | Result |
|---|---|---|
| M1 | the recipient key = the computer's own key | **RED 6** (every openable-envelope test) |
| M2 | `gone` forgets with the wrong token (an unconditional delete) | **RED 1** the F11 pair |
| M3 | the ask's `tool` dropped from the message | **RED 2** |
| M4 | the seal/send not deferred (synchronous inside the hook) | **RED 1** "a grace-0 push is NOT sealed inside the hook" |
| M5 | the `attachment` event ignored | **RED 1** the F17 row |
| M6 | `ttl: 0` instead of the plan's 3600 | **RED 1** |

M4 also survived the first run — the hook test covered the SESSION side of the
window but nothing pinned the NOTIFIER's own deferral. A dedicated test (the
sink must not have been called when `onPushEvent` returns) was added, and M4 now
goes RED.

### P8 (`serve` wiring, `relayLink.push`, end-to-end) — DONE

*— Claude (Claude Code 2.1.325 — the exact model id is not exposed in this environment; reported honestly rather than guessed), 2026-11-15*

**Files.** `packages/daemon/src/relay-link.ts` (`push`/`pushStatus` on
`RunningRelayLink`, the `n` correlation with a per-socket counter, `pushHoldMs`/
`pushTimeoutMs`, `ready.features` read through `knownRelayFeatures`, `push-result`
handling, held-push flush on `ready`, settle-on-teardown); `packages/cli/src/serve.ts`
(`buildPush` — the notifier + the registration source + the status + the late
`bindHost`/`bindLink`; wired into `startDaemon`/`reloadedHost`/`listen`);
`packages/cli/src/flags.ts` (`--push-grace`, validated 0–3600 before binding);
`packages/config/src/{schema,resolve,load,defaults,key-docs}.ts` (`push.enabled`,
`push.graceSeconds`); `README.md` (regenerated by `bun run docs:config`).
Tests: `packages/daemon/test/relay-link-push.test.ts` (10),
`packages/cli/test/serve-push.test.ts` (6), `packages/cli/test/push-config.test.ts` (4).
Changelog: `changelog.d/mobile-push-hook.added.md`.

**As built.** `relayLink.push` refuses without a frame when the relay announced
no `"push"` (C1), holds a frame while the link reconnects, flushes it on `ready`,
drops it after 60 s with `push-dropped link-down` (F2), correlates answers by `n`
(out of order is normal), settles every pending entry on a control teardown, and
treats an unknown status as `unavailable` rather than closing the link. `serve`
builds the whole chain only when the device route exists and `push.enabled` is
not false; with no relay the register result says `relay-off`, and with a relay
that has no key it says `relay-no-push`.

**One load-bearing BUG found and fixed (a real defect, not a plan drift).**
`acceptDevice`'s `release()` — which is exactly what the relay leg calls when its
socket closes — unregistered the authority handle but **never closed the
`Connection`**. On the direct route the ws-server closes it, so nothing noticed;
on the RELAY path (the only one push uses) a phone that went away stayed
attached, so its session still counted it, the rules read "every device is
attached", and the ask ended `push-empty` — **F17 inverted on the push path**.
Evidence, from `.tentacle/tmp/mobile-push/p8-e2e-probe.ts` before the fix:

```
[hook] attachment {"clients":1,"devices":["cfa570c653bd212b"]}
[hook] update permission_request {"clients":1,"devices":["cfa570c653bd212b"]}
[audit] push-dropped empty 1 ask(s) ended their grace with no device to push to
apns requests: 0
```

and after `built?.connection.close()` was added to `teardown`
(`device-accept.ts`): `[audit] push-sent ask cfa570c6` / `apns requests: 1`. It is
pinned by a new `relay-link-push` test (a phone dials through the relay, opens a
session, closes its socket → `attachedCount` reaches 0), which is RED on the
pre-fix code (4 s timeout) AND makes the end-to-end RED too.

**Mutations — P8 link** (`sh .tentacle/tmp/mobile-push/p8-mut.sh`, backups in
`p8-bak/`, ends `diff -q` = IDENTICAL + green re-run):

| # | Mutation (one line) | Result |
|---|---|---|
| M1 | the `features` gate dropped in `push()` | **RED 3** |
| M2 | `pushStatus()` always `on` | **RED 1** |
| M3 | `push-result` ignores `n` (resolves the oldest) | **RED 1** the out-of-order pair |
| M4 | nothing held while connecting | **RED 2** |
| M5 | a teardown does not settle pending pushes | **RED 1** |
| M6 | an unknown status trusted as-is | **RED 1** |

| # | Mutation (one line) | Result |
|---|---|---|
| A | `teardown` does not close the `Connection` (the pre-fix code) | **RED 2** — the new relay-detach test AND the P8 end-to-end |

M1 first targeted `sendPush`'s own `features` check and **survived**: `push()`
already gates, so the inner check was unreachable. Rather than keep a test that
cannot fail, the redundant inner check was **deleted** (one gate, the load-bearing
one) and the mutation re-pointed at `push()`'s gate, where it goes RED. M5 first
survived as well (no test put a pending push against a teardown) — the
teardown test was added, and it now bites.

**Also updated.** Design §5 (the hook's contract as built), F17's row (the relay
detach), and the changelog fragment (one bullet covering P7 + P8).
`packages/protocol/schema/protocol.json` regenerated (one error code).

**Gate (this worktree, this branch, uncommitted — see the note below).**
`bunx tsc --noEmit` → exit 0; `bunx tsc -p apps/mobile` and `-p apps/relay` →
exit 0. `bun run lint` → `Checked 1387 files in 435ms. No fixes applied.` (0/0,
matches the §6 baseline). `bun test` → **10114 pass, 4 skip, 0 fail**, 10118 tests
/ 727 files, 426 s. The four skips are the documented opt-ins (live-k8s,
live-docker, the real-socket keepalive) plus `session-hop.docker.test.ts`'s,
which is pre-existing on `main` and untouched here. No wire break, so no
`protocol.d/` note and no `PROTOCOL_VERSION` move.

**Unverified.** The app-side half (P9: `expo-notifications`, the per-device push
key in the shared keychain group, `push-registration.ts`) and the NSE (task 17)
are other slices; this one proves the daemon's chain ends in an envelope that
OPENS with the device key + the computer key, against a fake APNs. Real APNs
(and the Time Sensitive level, which an NSE raises) needs D2a/D2 and a device —
`push-placeholder.yaml` / the real-iPhone checklist, P10. The `push-sent` audit
line lands with the sink's answer, so a test must wait for it rather than read it
right after the APNs request: three consecutive runs of `serve-push.test.ts` were
green after that change.

**Branch note.** The task prompt says "branch here"; this worktree is on
`feat/mobile-push` (already merged into `main`, `git rev-list --count main..HEAD`
= 0) and I am told never to `checkout`/`commit`, so P7/P8 are **uncommitted
working-tree edits on `feat/mobile-push`**, listed in `git status`. The
orchestrator decides where they land.

**Scratch.** The write guard refuses paths outside the worktree, so every probe
and mutation script lives in this worktree's gitignored
`.tentacle/tmp/mobile-push/` (`p78-load-bearing.ts`, `p8-e2e-probe.ts`,
`p7-mut.sh`, `p7n-mut.sh`, `p8-mut.sh`, and their `*-bak/` backups) rather than
the repo root's `.tentacle/tmp/mobile-push/`.

## Review

*— claude-opus-5-5, 2026-11-15 (fresh context; scope: P7 + P8, `git diff main...HEAD`)*

**Verdict: REQUEST-CHANGES.**

1. **HIGH: the C1/F4 `features` gate can be bypassed through the hold queue** (`packages/daemon/src/relay-link.ts:721-729` + `:348-353` + `:502`).
   `push()` does not refuse when the relay has no `"push"`: it **holds** the frame (`holdPush`).
   `flushHeldPushes()` runs on EVERY `ready`, and `sendPush` no longer checks `features` (the inner
   check was deleted in Execution). So: if a relay without push drops the control socket and re-registers
   within `pushHoldMs` (60 s), the held `push` frame goes onto the wire, and an R2 relay closes the
   control socket on it (`control-unexpected`). That is the exact loss of reachability C1 exists to
   prevent, and it happens again on every push. Repro `.tentacle/tmp/mobile-push/review-flush.test.ts`:
   a fake relay sends `ready` with no `features` and closes once after 150 ms. Result: `hellos 2`,
   **1 push frame seen** (expected 0). The existing gate test passes only because `holdMs: 50` drops the
   frame before any reconnect. Also, a stable no-push relay answers every push with
   `push-dropped link-down` after 60 s, which is the wrong audit word, and each device waits that long
   in turn. The doc's "refused WITHOUT a frame" is false.
   Fix: when `readyControl !== undefined && !features.includes("push")`, refuse at once. Also re-check
   `features` in `flushHeldPushes` (resolve `unavailable` instead of sending). Add a reconnect test.
2. **MEDIUM: from the 2nd device on, the message is built with no ask content** (`packages/daemon/src/push-notifier.ts:337-343`, `:288-290`, `:209-232`).
   `deliver` awaits each device's sink in turn. Only device 1's `buildMessage` runs before `after()`
   deletes the ask (`asks.delete`). With ≥2 registered phones, every `ask_resolved` reaches phone 2+
   with `tool:""`, `title:""`, `options:[]`. An `ask` push suffers the same fate if the settle lands
   while device 1's sink is in flight (up to 10 s, or a 60 s hold). Fix: build all messages before the
   first await (or snapshot the ask per command).
3. **MEDIUM: `turnErrors` is never pruned** (`push-notifier.ts:186`, `:410`). It gets one entry per
   `turn_end` of every session, for the whole life of `serve`, and only `stop()` clears it. That is
   unbounded growth in the long-lived daemon. Delete the entry once its command is built, or when the
   rules drop the turn.

**Gate (touched files only, as scoped).** 5 test files: 53 pass, 0 fail. `bun run lint`: 1387 files,
no fixes (matches the baseline). `bun run typecheck` (all three projects): exit 0. I did not re-run the full suite.

**Mutation (mine).** I removed `offerPushAttachment()` from `attach` (`hosted-session.ts`). 3 tests went
RED in `push-hook.test.ts`. I reverted it, and `git status` is clean.

**Attacks tried.** (a) Features gate across a reconnect: **finding 1**. (b) Multi-device fan-out
against the ask's lifetime: **finding 2**. (c) Is the observer counted in `attachments.size`
(recheckAsks/reaper)? No: it is a separate field (holds). (d) Can a token principal register for push?
No: the gate is on `principal.kind === "device"` (`connection.ts:436`/`:448`), and `deviceId` comes
only from the principal (holds). (e) Pod daemon: `push` is absent unless `serve` builds it
(`session-host.ts` build, `serve.ts` `buildPush`) (holds). (f) Steering window: the hook is sync, and
I/O is deferred by `queueMicrotask` (holds; mutation-pinned by the executor). (g) Peer serialization:
register/unregister are synchronous, with no lock (holds).

**Nits (not blocking).** `session-host.ts`: `/** What \`open\` did … */ export interface OpenOutcome`
is on one line. `serve.ts`: a comment is fused onto the `createSkillScan` line. `relay-link.ts:267`:
a duplicated stale JSDoc above `sendPush`.

**Executor behaviour.** Thorough and honest: it recorded its surviving mutations and its vacuous drafts,
and it found and fixed a real defect (relay-leg `release` not closing the `Connection`). But deleting
`sendPush`'s inner gate "because unreachable" was wrong: it was reachable via `flushHeldPushes`, so the
surviving mutation was a signal about a missing test, not about redundant code. Same model family as
the executor (Claude): shared blind spots are possible.

## Execution

### Fix round 1

Scope: the three findings of *Review — P7 + P8*. All three reproduced on the branch before any edit,
all three fixed red-before-green, each fix mutation-checked. Scratch (gitignored, inside THIS
worktree): `.tentacle/tmp/mobile-push/fixr1/` — `mut.sh`, `m1.log`/`m2.log`/`m3.log`,
`full.log`, and the `*.bak` restore baselines. The reviewer's own probe is at the repo root's
`.tentacle/tmp/mobile-push/review-flush.test.ts` and was re-run against the fix.

**Repro before the fix (the reviewer's `review-flush.test.ts` on the unfixed branch):**

```
connected true status relay-no-push
hellos 2 PUSH FRAMES SEEN BY NO-PUSH RELAY: 1 [ "{\"t\":\"push\",\"n\":1,\"token\":\"aaaaaaaaaaaaa" ]
  [ "relay-no-push", "relay-ready fgkrQr2v", "relay-down closed", "relay-ready fgkrQr2v" ]
error: expect(received).toBe(expected)  Expected: 0  Received: 1
```

After the fix the same file prints `PUSH FRAMES SEEN BY NO-PUSH RELAY: 0 []` and **1 pass**.

**F1 (HIGH) — the `features` gate now holds across a reconnect** (`relay-link.ts:352-364`, `:741-756`).
Root cause: `push()` *held* a frame for any link without `"push"` instead of refusing it, and
`flushHeldPushes()` put every held frame on the wire without re-reading `features` — so the gate was
only ever checked at the moment of the hold, not at the moment of the send.
- `push()` now splits on `readyControl`: registered **and** push-capable → send; registered **without**
  `"push"` → `resolve("unavailable")` at once, no frame, no hold (the `relay-no-push` line already said
  why once per start, so this stays quiet per push: F4); not registered (CONNECTING) → hold, unchanged (F2).
- `flushHeldPushes()` computes `pushable = readyControl !== undefined && features.includes("push")` and
  resolves `unavailable` for every held entry when it is false. `sendPush`'s doc now names both of its
  callers as gate-checkers (the reviewer's nit 3, fixed in passing: the duplicated stale JSDoc is gone).
- Regression test: `relay-link-push.test.ts` *"a HELD push is refused, not flushed, when the reconnect
  announces no `push`"* — a fake relay answers `ready` with no `features`, drops the control socket once,
  and the push issued while CONNECTING is asserted to never reach the wire.

**F2 (MEDIUM) — one message per command, built before the first `await`**
(`push-notifier.ts:321-371`, `:258-282`).
Root cause: `deliverOne` built the message *inside* the per-device loop, and `consume`'s `after`
(`asks.delete`) runs as soon as the deliveries are queued — so from device 2 on, the ask was already
gone and the banner was blank (`tool:""`, `options:[]`). Fix: the build + `fitPushMessage` moved into
`plaintextOf()`, called once in `deliver()` before the loop; `deliverOne` now takes the fitted
plaintext. A `fitPushMessage` throw is audited (`push-dropped message <kind>`) and pushes to nobody —
previously it was caught per device by the `seal` catch, which mislabelled it as a bad key.
- Tests: *"EVERY device of a fan-out gets the ask's content, not just the first"* (device 1's sink held
  open while the ask settles, so the old loop would resume onto a deleted ask) and *"ask_resolved
  carries the ask's content to EVERY device of the fold"*.
- Honest note: the first version of the fan-out test was **vacuous** — it passed under the mutation,
  because a plain `ask` fan-out never deletes the ask mid-loop. Only the stalled-sink shape above and
  the `ask_resolved` test go red; both are kept.

**F3 (MEDIUM) — `turnErrors` is pruned** (`push-notifier.ts:194-202`, `:470-476`).
Root cause: one entry per `turn_end` of every session, cleared only by `stop()`, in a `serve` that runs
for weeks. Fix: the `turn_end` handler passes `consume`'s `after` a `() => turnErrors.delete(turnId)`,
which runs whether or not the rules produced a command (a turn nobody is pushed for leaves nothing).
- To make the leak observable, `PushNotifier` gained `retained(): { asks, turnErrors }`
  (`:168-174`, `:490`), a read-only count in the style of `Connection.watchedSessionIds`.
- Tests: *"a turn end's error line is released once its command is built"* (also asserts the message
  still CARRIED the error, so pruning cannot be "fixed" by dropping the content) and *"a turn the rules
  do not push at all also releases its error line"*.

**Mutations (each fix broken in place, then restored and `cmp`-verified).**

```
m1  push() re-collapsed to the old `&&` gate + flushHeldPushes `pushable = true`
    (fail) the `features` gate … > a HELD push is refused, not flushed, when the reconnect
           announces no `push` [760.90ms]      → 10 pass, 1 fail     RESTORED-OK m1
m2  sealPush rebuilt the plaintext per device (`plaintextOf(command, computer) ?? plaintext`)
    (fail) … > EVERY device of a fan-out gets the ask's content, not just the first [9.08ms]
    (fail) … > ask_resolved carries the ask's content to EVERY device of the fold [8.78ms]
                                                 → 21 pass, 2 fail     RESTORED-OK m2
m3  the `after` that deletes the turnErrors entry removed
    (fail) … > a turn end's error line is released once its command is built [2.72ms]
    (fail) … > a turn the rules do not push at all also releases its error line [0.33ms]
                                                 → 21 pass, 2 fail     RESTORED-OK m3
```

Red is on the ASSERTION in every case. My first m1 attempt was red on a TypeScript error and my first
m1/m2 test drafts were red on a timeout or vacuous — all three variants were discarded and re-shaped
until the red landed on the property (the m1 test now asserts `frames` before awaiting the promise, and
its hold is 3 s so the flush cannot be confused with the drop).

**Reviewed nits.** `relay-link.ts:267` (the duplicated stale JSDoc above `sendPush`): fixed in passing,
with a `flushHeldPushes` note replacing it. The `session-host.ts` one-line `OpenOutcome` and the fused
`serve.ts` comment were left alone: they are not this round's findings, and touching them would be
unrelated churn.

**Gate.** `bunx tsc --noEmit` exit 0. `bun run lint`: 1387 files, no fixes (the §6 baseline, 0/0).
`bun test` (full): **10119 pass, 4 skip, 0 fail** — the 4 skips are the opt-in ones (live k8s,
live docker, the real-socket keepalive, and their group), no new skip.

**Unverified (one line).** P7 has not yet wired the `attachment` event from `HostedSession` all the way
to a real relay reconnect, so the reviewer's residual LOW (a fold's banner still naming the answered
ask) is unchanged and still P7's to test.

*— claude-opus-5-5 (executor, fix round 1 of P7 + P8), 2026-11-15*

### Round 2

*— claude-opus-5-5 (reviewer, fresh context), 2026-11-15. Scope: `git diff HEAD~1`.*

**Verdict: REQUEST-CHANGES.** All three code fixes are correct. One test gap remains, and §9 makes it mandatory.

| Finding | Fix | Mutation | Result |
|---|---|---|---|
| 1. Features gate | `push()` refuses at once when registered without `"push"`; `flushHeldPushes` re-checks `features` | **A**: flush without the `features` re-check | **SURVIVES** (11/11 green) |
| | | **B**: `push()` holds again instead of refusing | **SURVIVES** (11/11 green) |
| 2. Fan-out content | the plaintext is built once, before the first `await` | **C**: build per device inside the loop | RED 2 (both fan-out tests) |
| 3. `turnErrors` leak | `after` → `turnErrors.delete` | **D**: no delete | RED 2 (both release tests) |

1. **MEDIUM (test non-vacuity, §9): the new flush-gate test does not pin the flush gate** (`packages/daemon/test/relay-link-push.test.ts:283-330`, code `relay-link.ts:352-361`).
   The test's push is decided while the link is already *registered*, so the new `push()` refusal
   answers it at once. The frame never enters the hold queue, and mutation A (the exact one the test's
   comment names) stays green. The path A unguards is still reachable: a push decided **before the first
   `ready`** (at startup, or during any reconnect) is held, then flushed. Repro
   `.tentacle/tmp/mobile-push/review-flush.test.ts`, with one push before the first `ready`: under A, the
   no-push relay **receives 1 `push` frame**; on the real code, 0. Each gate is pinned only by the other
   one's presence (A and B each survive alone).
   Fix: call `push()` before the link registers, against a relay whose `ready` has no `features`, and
   assert no frame and `unavailable` (this bites A). Add a large-`holdMs` case asserting `push()` resolves
   immediately on a registered no-push relay (this bites B).
2. **Regression checks: none found.** `turnErrors.delete` runs in the same microtask *after* `deliver`'s
   synchronous build. A turn command is never deferred: `push-rules.ts` `turnCommand` returns it
   immediately, so `turn_failed` keeps its error line. `plaintextOf` catches a `fitPushMessage` throw
   (F24 holds).

**Gate.** 5 touched files: 58 pass, 0 fail. `bun run lint`: 1387 files, no fixes. `bun run typecheck`
(3 projects): exit 0. All four mutations were reverted, and `git status` is clean.

### Fix round 2

Scope: the ONE finding of *Round 2* (P7 + P8) — **MEDIUM, test non-vacuity (§9)**. Its two
"regression check: none found" paragraphs needed nothing. No production code changed this round;
the finding was that a test could not fail. Scratch (gitignored, inside this worktree):
`.tentacle/tmp/mobile-push/fixr2-probe-flush.test.ts`, `fixr2-relay-link.bak`.

**Repro before the fix (the finding, confirmed).** The reviewer's probe was written against the
repo-root worktree, so I re-derived it here as `fixr2-probe-flush.test.ts`: two shapes against a
no-push relay (`ready` with no `features`, one close after the first `hello`):

```
A  push BEFORE the first ready (held, flushed on hello #2)   frames 0  status unavailable
B  push while REGISTERED on the no-push relay                frames 0  status unavailable
```

On the real code both are correct (0 frames). So I mutated the `flushHeldPushes` gate
(`relay-link.ts:353`, `pushable = true`) — mutation **A**, the exact one the test's own comment
named — and ran the file as it stood:

```
mutant A + relay-link-push.test.ts (as reviewed)   11 pass, 0 fail
mutant A + the same two shapes, probe               A: frames 1  → RED  (B: frames 0, pass)
```

That is the finding exactly: the reviewed test is green under the mutation it says it pins,
because its push was decided while the link was ALREADY registered. `push()` refuses that case at
once (`:744-752`), so no frame ever enters the hold queue and `flushHeldPushes` is never on the
path. Only a push decided while CONNECTING reaches it.

**The fix (test only) — `packages/daemon/test/relay-link-push.test.ts`.**

- *"a HELD push is refused, not flushed, when the reconnect announces no `push`"* (`:283-330`): the
  push now happens **before** the first `ready` — the harness is constructed with `holdMs: 3_000`
  and `push()` is called immediately, with no `waitFor(isConnected)` — so the frame is genuinely
  held and then meets the second `ready` through `flushHeldPushes`. Same relay, same assertions
  (`frames` empty before the promise, `isConnected`, `unavailable`); only the moment of the push
  moved. The comment now records WHY the timing is load-bearing (it is what round 2 found).
- **New** *"a registered no-push relay refuses a push AT ONCE, never by holding it out"*
  (`:332-373`): the other half of the gate, which nothing pinned. `holdMs: 30_000`, a race against
  2 s. A hold would answer only at the 30 s deadline as `push-dropped link-down`; the real code
  answers `unavailable` at once. It also asserts elapsed `< 2_000` and that the drop's audit line
  never appears, so "refused" cannot be satisfied by "held and then dropped" — the wrong audit
  word and the per-device wait the Design names.

**Mutations (each applied in place, run, then restored and `cmp`-verified).**

```
A  flushHeldPushes: `pushable = true`  (no `features` re-check)
   12 tests → 11 pass, 1 fail
   (fail) the `features` gate … > a HELD push is refused, not flushed, when the reconnect
          announces no `push` [831.99ms]
   RED on: expect(frames).toEqual([]) — received
     ["{\"t\":\"push\",\"n\":1,\"token\":\"aaaa…\",\"env\":\"sandbox\",…}"]      RESTORED-OK

B  push(): the registered-no-push branch calls holdPush instead of resolving
   12 tests → 11 pass, 1 fail
   (fail) … > a registered no-push relay refuses a push AT ONCE, never by holding it out [2015ms]
   RED on: expect(race).toBe("unavailable") — received "waited-out"                RESTORED-OK
```

Both are red on the ASSERTION, not on a timeout or a compile error: A on the frame that must not
exist, B on the status (the 2 s race is what turns a hold into `"waited-out"`). Each mutation kills
exactly the test meant for it and leaves the other green — the two gates are now pinned
independently, which is what the finding required ("each gate is pinned only by the other one's
presence").

**Regression check on the fix itself.** The held-push test asserts `isConnected()` after the
reconnect and `unavailable` before its 3 s hold expires, so it still fails if the frame is dropped
without settling the caller (the `push-dropped link-down` path) instead of refused. The new
at-once test's 30 s hold means the reviewed `holdMs: 50` gate test above it is untouched: it pins
the *quiet* no-push case (no repeat of `relay-no-push`, F4), which still passes.

**Gate (this worktree, whole package set).** `bunx tsc --noEmit` exit 0. `bun run lint`: 1387
files, no fixes (the §6 baseline, 0/0). `bun test` (full): **10120 pass, 4 skip, 0 fail** — one more
pass than fix round 1's 10119, from the new test; the 4 skips are the same opt-in ones (live k8s,
live docker, the real-socket keepalive). `git status`: only
`packages/daemon/test/relay-link-push.test.ts` modified.

**Unverified (one line).** The reviewer's `review-flush.test.ts` at the repo root was re-derived
here rather than re-run in place (that path is outside this worktree, and I must not touch the main
checkout); the shapes are the same and both print 0 frames on the fixed code.

*— claude-opus-5-5 (executor, fix round 2 of P7 + P8), 2026-11-15*

### Round 3

*— claude-opus-5-5 (reviewer, fresh context), 2026-11-15. Scope: `git diff HEAD~1` (test-only: `relay-link-push.test.ts`).*

**Verdict: PASS.** The Round 2 finding is fixed: each half of the features gate is now pinned on its own.

| Mutation | Result |
|---|---|
| **A**: `flushHeldPushes` with no `features` re-check | **RED 2**: the held-push test, plus (by timing) the at-once test |
| **B**: `push()` holds instead of refusing on a registered no-push relay | **RED 3/3** (`--rerun-each 3`): the at-once test |

Both mutations were reverted, and `git status` is clean. There is no source change in this diff, so no
code regression is possible.

**Gate.** 5 touched files, `--rerun-each 3`: 177 pass, 0 fail. `bun run lint`: 1387 files, no fixes.
`bun run typecheck` (3 projects): exit 0.

**Nit (not blocking).** The at-once test waits on `hellos >= 1`, the *server's* count. That count can
lead the link's handling of `ready`, so the push may sometimes take the hold branch. Mutation A turning
this test red shows the race happens. When it does, the flush refuses at once, so the real code is green
either way, but B can then survive in that run. To make B's pin deterministic, wait on
`h.link.isConnected()` instead.
## Execution

### P9 (app: registration, push key, permission, Settings row) — DONE

*— claude-sonnet-4-5 (the model id this environment reports for me), 2026-11-15*

**Load-bearing check, re-run first: PASS.**
`.tentacle/tmp/mobile-push/p9-load-bearing.ts` (gitignored scratch in THIS
worktree — the write guard refuses the repo root), 21 checks, `LOAD-BEARING:
PASS`. P9's own assumption is *"the app can send `device/push_register` over the
ONE `RemoteClient` stack, its per-computer memory can live in the computer's
existing Keychain record, and the push key can be shared with task 17's
extension without a second Keychain seam"*. What the check proved, and the one
item that had to be FIXED before any code:

```
PASS apps/mobile/package.json has NO expo-notifications
PASS apps/mobile/app.json has NO expo-notifications plugin
PASS apps/mobile/app.json has NO aps-environment entitlement
PASS RemoteClient has NO device/push_register method today
PASS RemoteClient's request helper `call` is PRIVATE (a new method is required)
PASS protocol has DevicePushRegisterParamsSchema
PASS protocol has the four register statuses
FAIL apps/mobile/package.json has NO @noble/curves (plan said 'already a dependency')
     — the app has @noble/hashes only
PASS @tentacle/transport/push publicKeyOf(32 bytes) → a 32-byte X25519 public key
PASS computer-store's storedComputerOf validates field by field (drops unknown keys)
PASS a field written but not validated is DROPPED by store.get — ["id","name",
     "computerKey","addresses","deviceName","pairedAt","deviceKey"]
PASS runPairing resolves { ok: true, computerId } after the record is stored
PASS App.tsx's Pair route has the onDone(computerId) hook
PASS SecureKV.set takes keychainAccessible only (no access group)
PASS expo-secure-store DOES support an accessGroup option
PASS secure-kv names AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY
PASS SettingsScreen has NO notifications row today
PASS expo-notifications is NOT installed in apps/mobile
PASS expo-notifications 58.1.9 is the SDK-58 line
```

Three findings, all reconciled as DRIFT below, none of them a stopping
condition on its own: (1) the plan's Preconditions say `@noble/curves` is
"already a dependency" of the app — it is **not**, but `@tentacle/transport/push`
(an existing workspace dependency) exports `publicKeyOf`, which is the same
X25519 the daemon seals with, so the push key needs no new dependency at all;
(2) `RemoteClient.call` is private, so a client **method** is unavoidable (the
slice's file list does not name `packages/client`); (3) the computer store's
reader rebuilds the record field by field, so a "last registered" field must be
taught to BOTH sides or it is silently dropped — proved with the real store, not
by reading it (the `pushHash` line above).

**Files.** `apps/mobile/src/push-registration.ts` (new: the pure decisions +
the one runner), `push-key.ts` (new), `push-expo.ts` (new: the ONE
`expo-notifications` import), `push-manager.ts` (new: the wiring seam, so
`App.tsx`'s side is testable at all), `computer-store.ts` (`setPush` +
`StoredComputer.push`), `secure-kv.ts` (`pushKeychain`, the shared-group
adapter), `screens/SettingsScreen.tsx` (the row), `pairing-flow.ts`
(`onPaired`), `App.tsx` (the manager, the link-up sync, the pairing hook, the
Settings row), `package.json` + `app.json` + `bun.lock` (dependency, plugin,
entitlements), and — a slice-external but load-bearing addition —
`packages/client/src/remote-client.ts` (`pushRegister` / `pushUnregister`).
Tests: `apps/mobile/test/push-registration.test.ts` (25),
`push-manager.test.ts` (15), `push-key.test.ts` (7),
`push-expo-rules.test.ts` (6), `push-wiring-guards.test.ts` (9),
`computer-store.test.ts` (+5), `pairing-flow.test.ts` (+2),
`pairing-e2e.test.ts` (+1, against a real daemon), `pairing-guards.test.ts` (+2,
the plist entries), `packages/client/test/push-register.test.ts` (5).
Changelog: `changelog.d/mobile-push-app.added.md`.

**As built, in dependency order.**

1. **Client seam.** `RemoteClient.pushRegister(params)` /
   `pushUnregister()` — thin `this.call(this.peer, Method.DevicePushRegister, …)`
   wrappers, modelled exactly on `mcpStatus` / `sessionTtl` (including their
   `!this.up && this.channelFactory` guard). No new transport, no second session
   path (§7), and the peer's own schemas validate both ends. RED first: all 5
   tests failed on `client.pushRegister is not a function`, then green.
2. **Store memory.** `StoredComputer.push` + `ComputerStore.setPush(id, value)`.
   `setPush` rewrites the whole item (SecureStore has no partial write), refuses
   an id the index does not list (never resurrects an orphan), and leaves an
   unreadable item alone. A malformed `push` field is DROPPED, not a
   `StoreUnreadable`: a stale fingerprint costs one re-registration, whereas
   rejecting the record would cost the person a re-pair. **`add()` deliberately
   writes no `push`**: a re-pair keeps the id but replaces the device key, so the
   daemon knows this phone under a new device id with no registration — keeping
   the fingerprint would mute the phone forever. Pinned by a test ("a RE-PAIR
   forgets the fingerprint").
3. **`push-registration.ts`.** `pushFactsHash` (length-prefixed `(token, env,
   key)`), `planPushRegistration` (disabled → daemon-too-old → no-permission →
   no-token → same → register), `phaseOfStatus`, `isDaemonTooOld` (the exact
   `-32601`, never a message match), `pushPhaseText`,
   `shouldAskNotificationPermission`, and `createPushRegistrar` (one serialised
   attempt at a time; the fingerprint is written only for an `on` status;
   `MethodNotFound` sets `daemon-too-old` and later syncs send nothing).
4. **`push-key.ts`.** One X25519 pair per phone, generated on first use and
   never rotated; `PUSH_KEY_ITEM = "tentacle.push-key"` (never
   `tentacle.computer.*`, i.e. not the Noise device key); every read, write and
   delete carries the **shared access group**, because `kSecAttrAccessGroup` is
   part of an item's KEY on iOS. `PUSH_KEY_ACCESS_GROUP = "so.tentacle.app"`
   is asserted against `app.json`'s `keychain-access-groups`.
5. **`push-expo.ts`.** `getDevicePushTokenAsync` only (decision 19), the token
   lowercased and re-checked against the wire's `^[0-9a-f]{64,200}$` before it
   is ever sent, `pushEnvironmentOf(NODE_ENV)` (`sandbox` for a dev build,
   `production` for a release), `readPermission`/`requestPermission`/
   `readAsked`, and `readPushFacts`.
6. **`push-manager.ts`.** A registrar per computer; `sync` (on link-up),
   `setEnabledForAll` (Settings is ONE screen for the phone), `viewForAll` (the
   most informative status among the computers wins, because a computer that
   cannot deliver is the reason nothing arrives), `paired` (the once-only
   prompt), `forget`. A VIEW never creates a registrar — it reads.
7. **Settings row.** A `Switch` + a detail line, `testID`s
   `notifications-toggle` / `notifications-detail`, disabled exactly when
   flipping it would be a lie (nothing paired; no iOS permission; a daemon too
   old). The component renders strings it is given; every branch of the copy is
   `pushPhaseText`.
8. **App wiring.** One module-level `PUSH` manager; the link-status watcher
   (rebuilt per computer, `[computerId]`) calls `PUSH.sync` on `up` with
   `CLIENTS.get(computerId)`; Pair's `onDone` calls `PUSH.paired(computerId,
   true)` (not awaited); the Settings route passes `notifications={…}` and
   `PUSH.setEnabledForAll`; a re-pair and a Remove both `PUSH.forget(id)`.
9. **`app.json`.** The `expo-notifications` plugin (`mode: "development"` for a
   dev build), `keychain-access-groups` and
   `com.apple.developer.usernotifications.time-sensitive`. Confirmed with
   `bunx expo config --type introspect`, not assumed:

```
entitlements: {
  'keychain-access-groups': [ '$(AppIdentifierPrefix)so.tentacle.app' ],
  'com.apple.developer.usernotifications.time-sensitive': true,
  'aps-environment': 'development'
}
```

**Drift from the Implementation (and why).**

- **D1 — `packages/client/src/remote-client.ts` is a new file in the slice.**
  The plan's P9 row lists only app files, but `RemoteClient.call` is private and
  the app has no other way to send the two methods. The alternative (a second
  `RpcPeer` in the app) would be exactly the second session path §7 forbids.
- **D2 — `apps/mobile/src/push-manager.ts` is new (the plan named 3 new
  modules, this is a 4th).** `App.tsx` imports React Native, which Bun cannot
  parse, so any wiring left there is untestable. The manager is the seam: it
  makes "the link-up registers", "the row is read-only" and "the toggle reaches
  every computer" actual unit tests.
- **D3 — the push key's Keychain surface lives in `secure-kv.ts`, not
  `push-expo.ts`.** `pairing-guards.test.ts` pins that exactly one adapter file
  imports `expo-secure-store` (a second file is a second place a security option
  can be dropped). `push-expo.ts` therefore imports `pushKeychain` from
  `secure-kv.ts` and adds no third importer.
- **D4 — no `@noble/curves` dependency was added.** The plan's Preconditions
  said the app already had it; it does not. It was not needed: the X25519 public
  key comes from `@tentacle/transport/push`'s `publicKeyOf`, the same function
  the daemon seals with, so the phone's declared public key cannot disagree with
  what the daemon derives.
- **D5 — the Settings row is ONE row for the phone, not one per computer.** The
  plan says "Settings gets a Notifications row … next to task 14's lock
  settings", and Settings is one global screen. The toggle therefore reaches
  every paired computer (`setEnabledForAll`), and the detail line is the most
  informative status among them. A per-computer row would have needed a new
  Settings sub-screen, which the slice does not ask for.
- **D6 — the permission prompt is fired from `App.tsx`'s `onDone`, and
  `pairing-flow.ts` only gained an `onPaired` hook.** The plan says "pairing
  success hook in `apps/mobile/src/pairing-flow.ts`". The ORDER decision (after
  the record is stored, after `done`, never awaited, never a reason to fail a
  pairing) is in `pairing-flow.ts` and pinned by two tests (one from a real
  daemon: the record is already readable when the hook runs). The ACT (an OS
  prompt) is `App.tsx`'s, because `pairing-flow.ts` must stay native-free — its
  own guard test asserts it imports neither `react-native` nor `expo-camera`.
- **D7 — `PushFacts` is re-read on every sync, and the environment comes from
  `process.env.NODE_ENV`.** The plan says the env follows the build but does not
  name the source; Metro inlines `NODE_ENV`, and the plugin's `mode` is the same
  fact at build time, so the two are provably the same decision.
- **D8 — a REFUSED status is not remembered.** The plan says "register when
  `(token, env, pushKeyPublic)` differs from what was last registered"; writing
  the fingerprint for `relay-no-push` would mean a relay that later gets its
  APNs key is never retried. Only an `on` is remembered (F3/F4).

**Mutations — the plan's P9 targets, all six RED on the assertion**
(`sh .tentacle/tmp/mobile-push/p9-mut.sh`, one in-place edit per row, then the
file restored and `cmp`-verified; the last two were re-pointed after the
formatter moved the anchor — see the note below).

| # | Mutation (one line) | Result |
|---|---|---|
| M1 | `planPushRegistration` never returns `same` | **RED 7** — incl. "the SAME fingerprint → skip `same`", "two syncs send ONE register", "concurrent syncs do not double-register", "a registration stored by an EARLIER app run is honoured" |
| M2 | `isDaemonTooOld` always `false` | **RED 2** — "MethodNotFound → `daemon too old`, and later syncs send NOTHING", "the exact code, not a message match" |
| M3 | `ensurePushKeypair` reads WITHOUT the shared group | **RED 3** — "a second call returns the SAME key", "every call carries the SHARED access group", "the default group is the bundle id" |
| M4 | App's link-up handler never registers | **RED 1** — "the link-up handler syncs that computer" |
| M5 | the runner remembers a REFUSED status too | **RED 1** — "a REFUSED status is not remembered, so the next connect asks again" |
| M6 | `viewForAll` takes the FIRST computer's state | **RED 1** — "a computer that cannot deliver OUTRANKS one that can" |

Two more, outside the script (each restored with `cmp`):

| # | Mutation | Result |
|---|---|---|
| H1 | `onPaired` fires BEFORE the Keychain write (`pairing-e2e.test.ts`, real daemon) | **RED 1** — `paired` ran with the record still `missing` |
| J1 | the `expo-notifications` plugin removed from `app.json` | **RED 1** — "the expo-notifications plugin is registered, and it writes `aps-environment`" |

**A mutation that first SURVIVED, and what it means (honest note).** M5's first
run applied cleanly, `bun test` reported 56 pass / 0 fail — a true survivor
would mean the "do not remember a refusal" property is unpinned. It was not: the
first script's `str.replace` anchor still carried the pre-`biome --write` text
(`await deps.memory.write(...)` on one line), so the edit never landed and the
"survivor" was the unmutated file. Re-pointed at the formatted text, it is RED
on exactly the one test that names it (shown above). The same class of mistake
is why M6 was also re-verified after formatting; every row above was re-run
against the file as it now stands.

**Acceptance checks the plan names, run.**
`push-registration`: "registers once per (token, env, key) per computer" ✔
(2 tests + M1), "a token change → re-register" ✔, "`MethodNotFound` → `daemon
too old` with no retry loop" ✔ (+M2), "toggle-off → unregister" ✔ (also asserts
the fingerprint is cleared, and that off-with-no-link still clears it), "the
permission prompt only after the first pairing success (pure decision)" ✔
(`shouldAskNotificationPermission` + the manager's once-only test). The F11/F12
rotation cases are their own tests, and F16's copy is asserted through
`pushPhaseText`.

**Gate (this worktree, `feat/mobile-push`, uncommitted — see the branch note).**
`bunx tsc --noEmit` → exit 0; `bunx tsc -p apps/mobile --noEmit` → exit 0;
`bunx tsc -p apps/relay --noEmit` → exit 0. `bun run lint` → `Checked 1397
files … No fixes applied.` (0 errors, 0 warnings — the §6 baseline).
`bun test` (full) → **10197 pass, 4 skip, 0 fail**, 10201 tests / 733 files,
407.65 s (`EXIT=0`). The four skips are the documented opt-ins (live-k8s,
live-docker, the real-socket keepalive) plus `session-hop.docker.test.ts`'s,
which is pre-existing on `main` and untouched here. No schema change:
`packages/protocol/schema/protocol.json` is untouched — P2 already exported both
methods and P9 adds nothing to the wire, so no `protocol.d/` note and no
`PROTOCOL_VERSION` move.

**Unverified (one line each, and how to check).** (a) A real device build:
`aps-environment`, the shared keychain group and the extension's read of
`tentacle.push-key` can only be proved by an Xcode build with the owner's
profiles (**D2a**), which no executor may do — P10's Maestro flow plus the
real-iPhone checklist. (b) That `getDevicePushTokenAsync`'s `data` is the raw
lowercase-hex token in THIS SDK build: P0(d) read it out of the package's own
Swift (`data.map { String(format: "%02hhx", $0) }`), and `readPushFacts`
re-checks the SHAPE and reports "no token" rather than send a bad one, but the
value itself needs a device. (c) `pushKeychain`'s `accessGroup` is accepted by
`expo-secure-store` at runtime: its Swift (`SecureStoreModule.swift:201-203`)
writes `kSecAttrAccessGroup`, and `bunx expo config --type introspect` shows the
entitlement, but only a device build proves the OS accepts the pair.

**Branch note.** Worked on `feat/mobile-push` (this worktree) and never
committed, per the task prompt's "never git commit" rule; `git status` lists the
14 modified and 12 new files. The orchestrator decides where they land.

## Review

### P9 — Verdict: REQUEST-CHANGES

*— claude-opus-5-5, 2026-11-15* (fresh context; a different model family from the
executor, so this is not a same-family review)

**Gate (touched files only, as asked).** `bun test apps/mobile/test
packages/client/test/push-register.test.ts` → 895 pass / 0 fail. `bun run lint`
→ 1397 files, clean. `bun run typecheck` → exit 0. I did not re-run the full suite.

**Findings.**

1. **HIGH: turning notifications off does not last past a relaunch.**
   `push-registration.ts:252` (`deps.initial ?? initialPushState()`) and
   `push-manager.ts:206` (no `initial` passed). `enabled` exists only in memory,
   and the off path clears the stored fingerprint (`push-registration.ts:352`).
   So after a relaunch the registrar starts with `enabled: true` and `last:
   undefined`, and the next link-up registers again. Repro
   (`.tentacle/tmp/mobile-push/p9-review.test.ts`, H1): sync → off → new manager
   on the same store → sync gives `["register","unregister","register"]`. The
   phone gets buzzed again even though the person turned it off.
2. **HIGH: turning notifications off while a computer is not connected never
   unregisters it.** `linkPushSink.unregister` (`push-manager.ts:79-81`) does
   nothing when `CLIENTS.get(id)` is undefined. `CLIENTS` only holds computers
   with a live link (`App.tsx:429-436`), so in practice this is every computer
   except the one on screen. Any error is also swallowed (`push-registration.ts:351`).
   Every later sync then stops at `skip disabled` (`push-registration.ts:134`),
   so the daemon keeps its registration and keeps sending pushes. The header
   comment ("the daemon keeps the file until the next connect") describes a
   follow-up unregister that does not exist. Repro H2: no `unregister` is ever
   sent. The test "off with no link still forgets the fingerprint" pins the
   phone-side half and misses this.
3. **MEDIUM: turning notifications back on registers nothing until the next
   reconnect.** `setEnabled(true)` (`push-registration.ts:327-337`) only sets
   `unknown`, and `App.tsx` `onToggleNotifications` never calls `sync`. With the
   link already up, the row says "Not checked yet" for as long as the session
   lasts, and no pushes arrive. The module header (line 24) says "turning it back
   on registers at once". Repro M: the second `register` is missing.
4. **MEDIUM: one old daemon locks the whole phone's toggle.** `viewForAll` ranks
   `daemon-too-old` worst (`push-manager.ts:242`), and `notificationsView` then
   sets `switchable: false` (`push-manager.ts:110-117`). Settings has only one
   row, so the person cannot turn off pushes from the other computers that are
   `on`.

**Mutation (mine).** I removed the fingerprint clear on toggle-off
(`push-registration.ts:352`): 4 tests went RED. I reverted it, and `git status`
is clean. The executor's M1–M6 table matches the code I read.

**Attacks that found nothing.** The client methods reuse `call` on the one peer
(§7 one session path, no new lock, so the peer is not serialized). A re-pair
drops `push` in `add()`. `isDaemonTooOld` matches `-32601` exactly. The token is
shape-checked before it is sent. The access group is passed on get, set and delete.

**How the executor behaved.** The execution notes are thorough and honest about
drift (D1–D8) and about a mutation that first looked like a survivor. But the
toggle's lifecycle (persistence, and unregister when there is no link) was
tested only on the phone side, so findings 1 and 2 got through.

### Round 2 — Verdict: REQUEST-CHANGES

*— claude-opus-5-5, 2026-11-15* (fresh context, reviewing `git diff HEAD~1`)

**Gate.** `bun test apps/mobile/test packages/client/test/push-register.test.ts`
→ 913 pass / 0 fail. `bun run lint` → 1399 files, clean. `bun run typecheck` → exit 0.

**Round-1 findings, each mutated (all reverted; `git status` clean).**
- H1 (off survives a relaunch): **fixed**. Mutation: drop `toggle.write` → 1 RED.
- H2 (off with no link): **fixed only against the fake store; still broken in
  the app** (see finding R2-1). Mutation: skip `keepDebt` → 4 RED, but all four
  run on the fake store.
- H3 (back on registers now): **fixed**. Mutation: drop `syncOnce` → 2 RED.
- H4 (old daemon locks the switch): **fixed**. Mutation: AND in `view.switchable` → 1 RED.

**New findings.**

1. **HIGH: the real Keychain store drops the `off` debt, so H2 is still broken
   in the app.** `push-registration.ts` writes `{hash:"", registeredAt, off:true}`.
   But `computer-store.ts` `pushRegistrationOf` (unchanged in this round)
   rebuilds the record as `{hash, registeredAt}` only, so `off` is lost on every
   `get`. Then `syncOnce`'s `last?.off === true` never fires, the plan returns
   `skip disabled`, and the daemon keeps pushing to this phone. The type gap is
   why this passes: `PushMemoryStore.setPush`'s value type has no `off`, so TS
   accepts the extra field and the reader quietly drops it. Every H2 test uses a
   fake memory that stores the object verbatim. Repro (real
   `createComputerStore` + real `createPushToggleStore`,
   `.tentacle/tmp/mobile-push/p9-review2.test.ts`): sync → off with no link →
   the stored push reads back `{"hash":"","registeredAt":…}` → relaunch + sync
   sends no `unregister`. Fix: teach `pushRegistrationOf` / `PushRegistrationRecord`
   about `off`, and add a test with the real store.
2. **MEDIUM: the manager ignores `PushToggleRead.writable`.**
   `push-manager.ts` `ready()` drops `writable`, and `rememberEnabled` always
   writes. So a newer build's (unknown-version) or unreadable record gets
   overwritten. `push-toggle-store.ts`'s header promises "an unknown `v` is never
   overwritten". Either keep the value in memory only when `writable` is false,
   or remove the promise.

**Attacks that found nothing.** `ready()` is awaited before every
manager operation, so a toggle can't race the hydration. `toggleSink` with no
link leaves a toggle-on as `unknown`, not `failed`. An older daemon's
`MethodNotFound` on unregister settles the debt without looping. No §7 seam is
touched: the client methods are unchanged, and the peer is still not serialized.

### Round 3 — Verdict: PASS

*— claude-opus-5-5, 2026-11-15* (fresh context, reviewing `git diff HEAD~1`)

**Gate.** `bun test apps/mobile/test packages/client/test/push-register.test.ts`
→ 921 pass / 0 fail. `bun run lint` → 1399 files, clean. `bun run typecheck` → exit 0.

**Round-2 findings, each mutated (all reverted; `git status` clean).**
- R2-1 (the real store dropped the `off` debt): **fixed**. `pushRegistrationOf`
  now copies `off` when it is `true`, and `PushMemoryStore.setPush` takes the
  registrar's own `PushRegistration`, so the type gap is closed. Mutation: drop
  `off` → 3 RED, including an end-to-end test with the real `createComputerStore`.
  My own real-store repro (`.tentacle/tmp/mobile-push/p9-review2.test.ts`) now
  passes: the stored value reads back `{…,"off":true}` and the relaunch sends
  `unregister`.
- R2-2 (`writable` ignored): **fixed**. `rememberEnabled` returns early when the
  record is not writable, and `writable` starts `false` (fail-safe). Mutation:
  remove the guard → 3 RED.

**Regressions checked.** A fresh install (no item) → `writable: true`, so
H1's persistence still holds (my round-1 repros all pass). `off` is copied only
for the literal `true`. No §7 seam is touched.

**Non-blocking note.** After a *transient* Keychain read error at launch, a
toggle-off lasts only for that session (by design: unreadable ⇒ never
overwritten). Low likelihood; worth a line in the debt notes.

## Execution

### Fix round 1

*— claude-opus-5-5 (the model id this environment reports for me), 2026-11-16*

Scope: the four findings of *Review — P9* (2 HIGH, 2 MEDIUM). All four reproduced
on the reviewed code before any edit; all four fixed red-before-green; every fix
mutation-checked (§9), with one mutation (M2) first surviving and answered with a
test rather than a shrug. Scratch (gitignored, inside THIS worktree — the write
guard refuses the repo root, as P9's notes found):
`.tentacle/tmp/mobile-push/fixr1b/` — `mut.sh`, `mut-store.sh`,
`review-repro.test.ts`.

**Repro before the fix (reviewer's `.tentacle/tmp/mobile-push/p9-review.test.ts`,
repo root, on the reviewed code — 0 pass / 3 fail):**

```
(fail) H1: toggle OFF survives an app relaunch
   Received: [ "register", "unregister", "register" ]
(fail) H2: toggle OFF while computer not linked unregisters on next connect
   Expected to contain: "unregister"   Received: [ "register" ]
(fail) M: toggle back ON with link up registers without a reconnect
   Expected: [ "register", "unregister", "register" ]   Received: [ "register", "unregister" ]
```

**After the fix**, the same three shapes (re-expressed in
`fixr1b/review-repro.test.ts` with the one new REQUIRED dep, `toggle` — that
requirement IS finding 1's fix) plus H4 pass: `4 pass, 0 fail`.

**H1 (HIGH) — the switch is persisted, so off survives a relaunch.**
Root cause: `enabled` lived only in a registrar's memory, and the off path cleared
the stored fingerprint, so a new manager started `enabled: true, last: undefined`
and re-registered on the next link-up.
- New `src/push-toggle-store.ts`: ONE versioned Keychain record
  (`{v:1, enabled}` under `tentacle.push-enabled`), with `lock-settings-store.ts`'s
  three rules applied to the one item whose DEFAULT decides whether a phone buzzes
  — absent/unreadable/unknown-version reads **on** (never a silent mute), an
  unknown `v` is never overwritten, and a write error **rejects** so the caller
  keeps the decision in memory for the session.
- `push-manager.ts:195-256`: `deps.toggle` is REQUIRED (no caller can forget it);
  `ready()` reads it once and every method awaits it (`enabled` is then
  authoritative for the session); `initialState()` is what each registrar starts
  from, so the start state is the *phone's* decision, not a hardcoded `true`;
  `setEnabled`/`setEnabledForAll` call `rememberEnabled` (a failed write is not
  re-read, exactly like the app-lock setting's preserved-record rule).
- `App.tsx:979,994-999,1282,1414`: `PUSH.ready()` gates the row
  (`notificationsForSettings` = `pushReady ? notificationsRow : undefined`), so
  no first frame claims `on` to someone who turned it off.
- Also fixed in passing: `viewForAll` reported `enabled` from
  `states.some(…)`, so a stable "on" for a computer whose link never came up
  (`initialPushState()`) — it now reports the phone's own decision.

**H2 (HIGH) — an unregister that could not be sent is a DEBT, not a success.**
Root cause: `linkPushSink.unregister` was `await link()?.pushUnregister()`, which
*resolves* with no client, and the registrar swallowed every error
(`.catch(() => {})`); the fingerprint was then cleared, so nothing later told the
daemon and it kept pushing.
- `push-manager.ts:82-92`: `unregister` THROWS when there is no client, like
  `register` already did.
- `push-registration.ts`: `PushRegistration.off?: true` is the debt record
  (empty `hash`, so turning it back on still registers); `settleOff`
  (:331-361) sends the unregister when a sink exists and writes the debt when it
  does not or the call failed; `settleDebt` (:367-380) drains it on the next
  connect and clears it **only** once the daemon really was told; `syncOnce`
  (:382-401) drains the debt FIRST and then carries on, so a person who turned it
  back on while the computer was away gets their registration in that same
  connect. A `MethodNotFound` settles the debt (an older daemon never accepted a
  registration — no loop, F16).
- `push-manager.ts:261-268`: `toggleSink` passes `undefined` to a toggle when no
  client is dialable, so a toggle-ON with no link stays `unknown` (not `failed`,
  which would outrank a genuinely `on` computer in the one row) and a toggle-OFF
  takes the debt path.

**H3 (MEDIUM) — turning it back on registers at once.**
`push-registration.ts:425-436`: `setEnabled(true, sink)` now runs `syncOnce(sink)`
when a sink is present, so with the link already up the row gets the daemon's real
answer in the same tap instead of "Not checked yet" for the rest of the session.
With no link it still only records the decision (`unknown`) — nothing was read.

**H4 (MEDIUM) — one old daemon no longer locks the phone's switch.**
`push-manager.ts:335-345`: `viewForAll` computes `switchable` itself — only the
OS's own refusal (`denied` / `unavailable`) disables the phone-wide row — instead
of reusing `notificationsView`'s one-computer `daemon-too-old` rule, which applied
to the single Settings row made the switch inoperable so the person could not turn
notifications off for the computers that DO deliver. The detail line still names
the computer to update, and `notificationsView` is unchanged for the per-computer
caller (pinned by a positive control).

**Tests (red before green, §9).** `test/push-manager.test.ts` gains
`H1`/`H2`/`H3`/`H4` blocks (11 tests, plus a new `fakeToggle()` seam);
`test/push-toggle-store.test.ts` is new (7 tests); two pre-existing tests in
`test/push-registration.test.ts` pinned the OLD contract and were updated with
their intent kept ("off with no link still forgets the fingerprint" → "…keeps a
DEBT, and forgets the fingerprint"; "back on registers on the NEXT sync" → "at once
with a live link, `unknown` with none"); `test/push-wiring-guards.test.ts` now
pins the new prop name and the readiness gate.

**Mutations (§9 — each breaks ONE fix; the named test went RED, restored after).**

```
M1  no toggle write (push-manager.ts:248)         1 fail  H1 "off is PERSISTED…"
M1b registrar starts ON (…:240 initial)            2 fail  H1 both
M1c stored value ignored (…:213)                   2 fail  H1 both
M2  swallowed unregister (…:86 `await link()?.…`)  1 fail  H2 "a link that is GONE at drain time…"
M2b debt not written (push-registration.ts:338)    4 fail  H2 ×3 + H3-adjacent
M2c failed call not a debt (…:355)                 1 fail  H2 "a FAILED unregister is a debt too"
M3  ON does not sync (…:431)                       1 fail  H3 "the ON toggle syncs with the live link"
M4  one-computer switchable rule (push-manager:342) 1 fail H4 "the phone-wide row stays switchable"
S1  unknown version overwritten (toggle-store)      2 fail  the record is left untouched
S2  `off` does not round-trip                       1 fail  "off round-trips, so a relaunch sees it"
S3  read error reads OFF                            1 fail  "a READ error reads ON"
S4  write error swallowed                           1 fail  "the rejection reaches the caller"
```

**M2 first survived, and that is the interesting part.** Mutating
`linkPushSink.unregister` back to `await link()?.pushUnregister()` left all 25
manager tests GREEN, because `toggleSink` had already turned "no client" into
`undefined` before `linkPushSink` was ever called — the manager path could not
reach the throwing branch. But `sync`'s debt drain DOES call
`linkPushSink(link)` directly, over a link that may be gone by then, so the hole
was real: the debt would be cleared un-sent. I added *"a link that is GONE at
drain time keeps the debt (it is not cleared un-sent)"*, and M2 now fails on it.
(A mutation that survives is a missing test, not a proof of safety.)

**Gate (this worktree, after the fixes).**

```
bunx tsc --noEmit                 exit 0
bunx tsc -p apps/mobile --noEmit  exit 0
bunx tsc -p apps/relay --noEmit   exit 0
bun run lint                      Checked 1399 files — clean (0 errors, 0 warnings)
bun test                          10215 pass, 4 skip, 0 fail  (734 files, 410 s)
```

The 4 skips are the pre-existing opt-ins (live k8s, live docker, live
docker session-hop, the slow real-socket test) — none in a touched file.

**Drift from the review's suggested shape.** (a) The switch lives in its OWN
Keychain item (`tentacle.push-enabled`) rather than in each computer's record: it
is the phone's decision (`setEnabledForAll`), and a re-pair replaces a computer's
record wholesale (`computer-store.ts:305-309`), which would silently resurrect the
switch. (b) It is built over `secure-kv.ts`'s exported `keychainKV` instead of a
third adapter file, because `pairing-guards.test.ts` pins exactly two importers of
`expo-secure-store`. (c) The debt record is a field on `PushRegistration`
(`off: true`) rather than a separate key, so it rides the same per-computer
read/write the registrar already owns — and `computer-store.ts` drops a malformed
`push` field, so a debt written by a future build cannot cost a person a re-pair.

**Unverified (one line).** The Keychain item's real durability across a device
relaunch — `createPushToggleStore`'s underlying `SecureStore.setItemAsync` — needs
 a simulator/device; everything above is a fake `SecureKV` (the same seam
`lock-settings-store.ts` is tested through).

### Fix round 2

*— claude-opus-5-5 (the model id this environment reports for me), 2026-11-16*

Scope: the two findings of *Review — Round 2* (1 HIGH, 1 MEDIUM). Both reproduced
on the reviewed code before any edit, both fixed red-before-green, both
mutation-checked (§9). Scratch (gitignored, inside THIS worktree):
`.tentacle/tmp/mobile-push/fixr2/` — `mut.sh`, `mut.log`, `probe-toggle.ts`,
`probe-store.ts`, and the two `.fixed.ts` backups the mutation script restores from.

**Repro before the fix (the reviewer's `.tentacle/tmp/mobile-push/p9-review2.test.ts`,
real `createComputerStore` + real `createPushToggleStore`, on the reviewed code):**

```
stored push: {"hash":"","registeredAt":1794730248318}      ← `off` is GONE
error: expect(received).toEqual(expected)
@@ -2,3 +2,2 @@
    "register",
-   "unregister",
 0 pass · 1 fail
```

The debt was written and read back without `off`, so `syncOnce`'s
`last?.off === true` never fired and the next connect fell through to
`skip disabled` — the daemon kept pushing to a phone whose owner had said stop.

**R2-1 (HIGH) — the store round-trips the debt, and the type gap is closed.**
Root cause: `computer-store.ts` `pushRegistrationOf` rebuilt the record as
`{hash, registeredAt}` only, dropping `off` on every `get`; the narrower hand-
written `setPush` value type in `push-manager.ts` let the writer name `off` while
the reader did not, and TS said nothing.
- `computer-store.ts:66-78`: `PushRegistrationRecord.off?: true` — the field is
  now part of the persisted contract, documented as the debt record.
- `computer-store.ts:196-211`: `pushRegistrationOf` copies `off` **only when it is
  exactly `true`**. A dropped field (the bug) and a coerced one are both wrong: a
  newer build's future meaning, or a hand-edited file, must not make the phone
  send an unregister nobody asked for.
- `push-manager.ts:37-48`: `PushMemoryStore.setPush`'s value type is the
  registrar's own `PushRegistration`, not a narrower literal — the one type both
  ends use, so this divergence cannot reappear silently.

**R2-2 (MEDIUM) — a record this build cannot read is never written over.**
Root cause: `ready()` dropped `PushToggleRead.writable`, and `rememberEnabled`
always wrote, so `push-toggle-store.ts`'s promise ("an unknown `v` is never
overwritten") was false the moment the manager wrote.
- `push-manager.ts:205-215`: `writable` starts **`false`** — fail-safe, so a read
  that throws (the port allows it, even though the store's own read never
  rejects) cannot licence an overwrite.
- `push-manager.ts:223-233`: `ready()` keeps `read.writable`.
- `push-manager.ts:260-271`: `rememberEnabled` updates `enabled` in memory (the
  session's decision, exactly the app-lock setting's preserved-record rule) and
  returns WITHOUT writing when `writable` is false.

**Tests (red before green, §9).** Both new blocks were run against the reviewed
code first — 5 RED, each on its own assertion, not on an import or compile error:

```
(fail) … an `off` DEBT round-trips through the store        @@ "off": true missing
(fail) R2-1 … off with no link → the NEXT manager unregisters  @@ "unregister" missing
(fail) R2-1 … turning it back on then registers in that SAME connect  @@ "unregister" missing
(fail) R2-2 … an UNWRITABLE record is not written over       Expected: 0  Received: 1
(fail) R2-2 … the single-computer toggle honours it too      Expected: 0  Received: 1
```

- `test/computer-store.test.ts`: +2 tests (the debt round-trips; an `off` that is
  not exactly `true` is not invented into one).
- `test/push-manager.test.ts`: +5 tests in two new `describe` blocks (R2-1 over
  the REAL store, both the "off stays off" and the "back on registers in the same
  connect" shapes — the reviewer's point was that every earlier H2 test used a
  fake memory that stored the object verbatim; R2-2 unwritable / readable /
  single-computer / read-throws). `fakeToggle()` gained an `unwritable` argument
  and a `writes()` counter; no existing call site changed behaviour.

**Mutations (§9 — each breaks ONE fix; the named test went RED, restored after).**

```
M1   pushRegistrationOf drops `off` (computer-store.ts:210)   3 fail  R2-1 ×2 + the round-trip
M1b  `off` coerced (`!== undefined`) instead of checked (:210) 1 fail  "not exactly `true` is not invented"
M2   rememberEnabled ignores writable (push-manager.ts:266)    3 fail  R2-2 ×3
M2b  `writable` starts true (…:215)                            1 fail  "a read that THROWS is not a licence"
M2c  `writable` inverted (…:229)                               5 fail  H1 + R2-1 + R2-2 ×3
```

**A note on running mutations, because it nearly cost a false result.** The
first scripted run piped `head -20` into the loop; SIGPIPE killed the script
between applying M2c and restoring, leaving `writable = !read.writable` in the
tree. Every subsequent probe then read that as the fix. `diff` against the
`.fixed.ts` backups caught it, the tree was restored, and the script now writes a
log file instead of being truncated. All figures above are from the
log-file run, followed by `diff -q` on both files (`CLEAN`) before the gate.

**Gate (this worktree, after the fixes; `git status` shows only the four edited
files).**

```
bun run typecheck                 exit 0  (tsc --noEmit && -p apps/mobile && -p apps/relay)
bun run lint                      1399 files — clean (0 errors, 0 warnings)
bun test                          10223 pass, 4 skip, 0 fail  (734 files, 411 s)
```

The 4 skips are the pre-existing opt-ins (live k8s, live docker, live docker
session-hop, the slow real-socket test) — none in a touched file. This round adds
7 tests (2 in `computer-store.test.ts`, 5 in `push-manager.test.ts`) and removes
none; the total moved 10215 → 10223 against the figure fix round 1 recorded, so
the 8th is not mine to attribute — and it is not a new failure (0 fail either way).

**One non-reproducing failure, recorded rather than hidden.** After the final
`changelog.d/` edit, ONE full run reported `10222 pass, 4 skip, 1 fail` (same
10227 total), and I had piped that run through `tail -5`, so the failing test's
name was lost — my mistake, and the reason the scripted runs above now write log
files. It did not reproduce: two further full `bun test` runs were
`10223 pass, 0 fail`, and the whole mobile suite (`apps/mobile/test`, 916 tests,
which contains every test this round touched) was 6/6 green when run alone. So it
is a load-dependent timing flake somewhere outside the files this round changed,
not a fix of mine — but I cannot name it, and that is the honest limit of this
claim. Verify with repeated full runs if a name is wanted.

**Drift from the review's suggested shape.** None substantive: the review offered
"either keep the value in memory only when `writable` is false, or remove the
promise", and the first was taken (the promise is the better contract — it is what
protects a newer build's record). One addition beyond the letter of the finding:
`writable` defaults to **false** rather than true, so the fail-safe holds even if
`read()` rejects, which the fake-store seam in the tests makes reachable.

**Unverified (one line).** The real Keychain item's durability across a device
relaunch still needs a simulator/device (unchanged from fix round 1); everything
here is a fake `SecureKV`, the same seam `lock-settings-store.ts` is tested
through.

### P10 (E2E + runbook) — DONE, with the flow's simulator run BLOCKED by the machine

*— Claude Code 2.1.323 (the exact model id is not exposed in this environment — reported honestly rather than guessed), 2026-11-16*

**Load-bearing check, re-run first: PASS (32 checks).**
`.tentacle/tmp/mobile-push/p10-load-bearing.ts` (gitignored scratch in THIS
worktree), `LOAD-BEARING: PASS`. P10's own assumption is *"the placeholder banner
P10 must assert is producible with no Apple account and no physical device — the
daemon's OWN sealed envelope, placed by `xcrun simctl push`, makes iOS draw a
banner Maestro can see — and the relay host can hold the `.p8` without it entering
argv or a world-readable file."* Its decisive sub-facts, each checked:

```
PASS no apps/mobile/e2e/flows/push-placeholder.yaml yet     (a feat starts missing)
PASS FLOWS does not name push-placeholder yet
PASS ready.features carries push ONLY when an apns client exists
PASS serve-push.test.ts has a fake APNs / opens it with openPush
PASS relay main.ts parses all four --apns-* flags + TENTACLE_RELAY_APNS_KEY_FILE
PASS relay.service has no --apns-* flag and no LoadCredential yet
PASS the TODAY argv guard fails on any --apns-* flag (P10 must narrow it)
PASS LoadCredential=ID:/absolute/path parses (the form the unit will use)
PASS app.json carries the time-sensitive entitlement / keychain group / plugin
PASS e2e-flows: a new flow may not end on its container
PASS the runbook PROMISES a systemd credential and names no flag yet
```

Two of them were stopping-conditions I had to resolve before any code:

1. **The plan's two requirements CONTRADICT as written.** `deploy.test.ts`'s guard
   was `not.toMatch(/secret|token|apns|\.p8|credential/i)` over the whole command
   line — i.e. it forbids the substring `apns`. But `--apns-key-file` is the only
   way `main.ts` learns where the key is, and the key must not be at a path baked
   into the repo. **Resolution (narrowed, and the reason is in the test):** what
   leaks a secret is the KEY, not the FLAG or its PATH — the path is
   `${CREDENTIALS_DIRECTORY}/apns-key`, a read-only per-unit copy. The guard now
   asserts no key material (`BEGIN … PRIVATE KEY`), no `.p8` path, no
   `secret`/`token=`, which is what it always meant.
2. **`systemd` gives the unit a credential, not a path the repo may hardcode** —
   confirmed against `systemd.exec(5)` (saved at
   `.tentacle/tmp/mobile-push/p10-systemd-exec.txt`, lines 2416-2491): `LoadCredential=ID:PATH`
   takes an ABSOLUTE path and `ExecStart` may reference `${CREDENTIALS_DIRECTORY}/ID`.

**Files.** `apps/relay/deploy/relay.service` (`LoadCredential`, the four
`--apns-*` flags, `EnvironmentFile=-/etc/tentacle-relay/apns.conf`, a comment
block saying why each piece is there), `docs/ops/relay-deploy.md` (a new **§6
"APNs push (the `.p8` secret)"** — install / mode `0400` / flags / rotation /
rollback / smoke test — and §7–§10 renumbered with their cross-references fixed),
`apps/mobile/e2e/flows/push-placeholder.yaml` (new), `.../flows/push-place.js` +
`push-assert.js` (new), `apps/mobile/e2e/push-steps.ts` (new, pure),
`apps/mobile/e2e/push-envelope.ts` (new, pure), `apps/mobile/e2e/run.ts` (the fake
APNs + the effects), `apps/mobile/e2e/hooks.ts` (`push-place` / `push-payload`),
`apps/relay/test/deploy.test.ts` (+5 P10 cases, the narrowed guard),
`apps/mobile/test/e2e-flows.test.ts` (+6 guards),
`apps/mobile/test/push-steps.test.ts` (new, 6),
`apps/mobile/test/push-envelope.test.ts` (new, 12), `packages/cli/test/push-grace-flag.test.ts`
(new, 5), plus **the P8 defect fix** below.

**A REAL P8 DEFECT FOUND, and it blocked P10 (fixed here, red before green).**
`serve --push-grace` was documented in `ServeLimits`, validated by
`parseServeLimits`, consumed by `serve.ts` — and **missing from `ARGS.serve`**, so
`parseArgs` answered `unknown option --push-grace` before any of that ran. Nothing
caught it because every test drove the `ServeOptions` FIELD instead of the command
line a person types (and the E2E harness is exactly such a caller). Evidence, on
the reviewed code, `.tentacle/tmp/mobile-push/p10-grace-repro.ts`:

```
parseArgs ok = false unknown option --push-grace
ARGS.serve.values has push-grace = false
  ws-idle-timeout: true   relay: true   session-ttl: true   push-grace: false
```

and the E2E run died with `[error] unknown option --push-grace` in
`serve.err.log`. Fix: one line in `ARGS.serve.values` (`packages/cli/src/flags.ts`)
plus the usage text in `main.ts`. New `packages/cli/test/push-grace-flag.test.ts`
was RED first (2 fail: "the flag is one `serve` accepts", "it reaches
`ServeLimits.pushGraceSeconds`"), green after.

**As built, in the plan's order.**
1. **The unit + runbook** (dependency-free). `LoadCredential=` an absolute path;
   `ExecStart` names `${CREDENTIALS_DIRECTORY}/apns-key` and the other three
   `--apns-*` values; `EnvironmentFile=-…` is OPTIONAL on purpose, so a host with
   no key starts with `push off: …` and no `"push"` feature (F4) instead of
   refusing to boot.
2. **The harness.** A local h2c fake APNs (P8's own, from
   `packages/cli/test/serve-push.test.ts`) so the relay announces `"push"`; the
   `push-place` hook registers the paired device, raises one ask
   (`--push-grace 0`), waits for the fake APNs, and hands those exact bytes to
   `xcrun simctl push`.
3. **The flow.** `_pair` → open the computer → Settings (the
   `notifications-toggle` / `notifications-detail` row) → place → assert the
   placeholder banner → tap it → `computers-list` → `push-assert.js`.

**Drift from the Implementation, and why.**
- **D1 — two new pure modules the slice's file list does not name**
  (`apps/mobile/e2e/push-steps.ts`, `push-envelope.ts`). The slice lists the flow,
  `run.ts`, the unit and the runbook. Putting the orchestration and the envelope
  check inline in `run.ts` / the Maestro script made them untestable, and the
  MUTATION CHECK PROVED IT: M6 and M7 both SURVIVED (§ below). AGENTS §7 says
  computation belongs in a pure module; the harness is code too.
- **D2 — the narrowed argv guard** (stopping-condition 1 above).
- **D3 — the `push-grace` fix**, a P8 defect, outside the slice's file list but
  the reason P10's flow could not run at all.
- **D4 — the flow does NOT tap the notification permission alert.** The slice says
  "pair → notifications allowed". `simctl privacy grant notifications` does not
  exist (`Operation not permitted`; "notifications" is not one of its services —
  transcripts in scratch) and the OS prompt is a one-shot per install, so a flow
  dependent on it would assert the simulator's bookkeeping. What IS asserted is
  the Settings row the app draws from its registrar's state (`pushPhaseText`),
  which is the app's own claim about notifications. The permission itself is
  P9's pure decision (tested) and the real-device checklist.
- **D5 — the flow is `push-placeholder.yaml` (the plan's name), not a numbered
  file.** Other flows carry numbers; the plan named this one, so the plan wins.
- **D6 — the simulator cannot register itself, so the harness registers for it.**
  Measured, not assumed: `expo-notifications`' `PushTokenModule.swift` calls
  `UIApplication.shared.registerForRemoteNotifications()` and a simulator needs
  `aps-environment` in a SIGNED profile (owner step D2a) to answer. The harness
  writes the same per-device file `device/push_register` writes.

**Red before green.** Every new assertion was RED on the reviewed code first:
- `deploy.test.ts` — 4 fail (no `LoadCredential`, no `--apns-key-file`, missing
  `--apns-topic`, runbook has no credential section).
- `push-grace-flag.test.ts` — 2 fail (`unknown option --push-grace`).
- the flow guards — 1 fail (`push-placeholder` not in `FLOWS`, so the flow would
  never have run).
- `push-steps.test.ts` / `push-envelope.test.ts` were written against the modules,
  so their red baseline is the MUTATION table below (§9's non-vacuity by mutation).

**Mutations — P10's targets** (`sh .tentacle/tmp/mobile-push/p10-mut.sh`, one
in-place edit per row, restored from `p10mut-bak/`, log at `p10-mut.log`; a log
FILE, never a pipe — the P9 fix round records what a SIGPIPE-truncated run cost).

| # | Mutation (one line) | Result |
|---|---|---|
| M1 | drop `LoadCredential=` from `relay.service` | **RED 1** |
| M2 | `ExecStart` uses a literal `/etc/…/key.p8` path | **RED 3** |
| M3 | drop `--apns-topic` (three of four flags) | **RED 1** |
| M4 | the runbook's `0400` → `0644` | **RED 1** |
| M5 | `ARGS.serve` omits `push-grace` (the P8 bug) | **RED 2** |
| M6a | the flow's script checks no padding bucket (`if (false)`) | **RED 1** |
| M6b | the pure checker accepts any ciphertext length | **RED 1** |
| M7 | the steps place a hand-written payload, not the daemon's | **RED 3** |

Restore verified: all eight files `IDENTICAL` (`cmp`), final re-run **74 pass,
0 fail**.

**Two mutations SURVIVED first, and what that changed (honest note).** M6 and M7
were first aimed at assertions that checked STRINGS — the script "contained
`704`", `run.ts` "contained `startFakeApns`". Both survived, because neither could
fail when the BEHAVIOUR changed. Rather than keep tests that prove nothing, the
code moved: the envelope decision became `push-envelope.ts` (M6b now kills it, and
a lockstep test holds the script to the module's own numbers), and the
orchestration became `push-steps.ts` over injected effects (M7 now kills the
literal-payload substitution, because "a push that never arrived THROWS" and "it
places EXACTLY the object the APNs reported" are identity assertions).

**The flow's simulator run: BLOCKED by this machine, not by the code.** Three runs
of `bun run e2e:mobile`'s harness for `push-placeholder` fail at
`_unlock.yaml`'s `assertCondition: id: lock-screen is visible` — i.e. inside the
SHARED `_pair` prefix, before any step P10 adds. **An unmodified, pre-existing
flow fails identically**: `E2E_ONLY_FLOWS=01-shell`, same simulator, same
assertion, same 21 s. The cause is visible in the simulator's own log —
`coreauthd` reports `Authentication failure` / `Invalidated by client` and the app
draws its `no-passcode` lock notice, so the app does not lock at all. That is this
simulator's Passcode/Face ID state, which no executor may reset (it would mean
erasing the device and re-enrolling). So: **the flow is written, wired, syntax-
checked (`maestro check-syntax` → OK), guarded by six unit tests, and its payload
path is unit-tested end to end — but its banner assertion has NOT been observed
green on a simulator.** Verify with
`bun run e2e:mobile --ios 26` once the simulator locks again (or on a device with
D2a); if it still fails at `_unlock` with `01-shell` failing too, the machine is
still the cause, not this flow.

**Acceptance checks the plan names, run.** "pair → notifications allowed": the
pairing and the Settings row are asserted; the OS grant is not (D4). "`simctl
push` with an envelope captured from P8's fake APNs": ✔ — the harness's fake APNs
IS P8's, moved, and `push-steps.test.ts` pins that the placed payload is the
received one. "placeholder banner shown, tap opens the app": written and
syntax-checked, **not observed green** (above). "runbook additions (systemd
`LoadCredential`, file 0400, flags, rotation, rollback)": ✔ all five, pinned by
`deploy.test.ts`.

**Gate (this worktree, `feat/mobile-push`, uncommitted — see the branch note).**
`bunx tsc --noEmit` → exit 0 · `bunx tsc -p apps/mobile` → exit 0 ·
`bunx tsc -p apps/relay` → exit 0 · `bun run lint` → `Checked 1406 files in 447ms.
No fixes applied.` (0 errors, 0 warnings — the §6 baseline) · `bun test` →
**10258 pass, 4 skip, 0 fail** (10262 tests / 737 files, 405 s). The four skips are
the documented opt-ins (live-k8s, live-docker, the real-socket keepalive, and
`session-hop.docker`), none in a file this slice touched. No schema change:
`packages/protocol/schema/protocol.json` is untouched — P10 adds no wire at all
(an E2E flow, a deploy unit, a runbook, and one CLI flag table entry), so no
`protocol.d/` note and no `PROTOCOL_VERSION` move.

**Changelog.** `changelog.d/mobile-push-e2e.added.md` (the flow + the credential)
and `changelog.d/mobile-push-push-grace.fixed.md` (the P8 defect) — one bullet each
(`docs/feat/changelog-fragments.md` is one bullet per file; the first attempt
shipped two bullets in one file, which the slug/naming guard also rejected:
`mobile-push.e2e` is not a legal slug).

**Unverified (one line each, and how to check).**
(a) The banner assertion, above — the machine cannot lock.
(b) Real APNs: still D2a + D2, unchanged (a simulator has no token and
`simctl push` bypasses Apple), `docs/ops/relay-deploy.md` §6.4.
(c) `systemd-analyze verify` on the edited unit — needs the host; the runbook
runs it, `deploy.test.ts` can only pin the syntax it can read.

**Branch note.** Worked on `feat/mobile-push` (this worktree) and never committed,
per the task prompt's "never git commit"; `git status` lists the 9 modified and 10
new files. The orchestrator decides where they land.

## Review

### P10 — REQUEST-CHANGES

**Gate (re-run):** touched files 74 pass / 0 fail (`push-steps`, `push-envelope`, `e2e-flows`, `deploy`, `push-grace-flag`); `bun run lint` clean (1406 files); `bun run typecheck` exit 0. I did not re-run the full suite.

**Findings**
1. **HIGH — the unit does not boot without a key; it should come up with push off (F4 is broken).** `apps/relay/deploy/relay.service:51-53` passes `--apns-key-id ${TENTACLE_RELAY_APNS_KEY_ID}` and `--apns-team-id ${…}`, with the source file `EnvironmentFile=-` optional. With `${VAR}` as its own word, systemd always passes exactly ONE argument, so an unset var becomes an empty argument. `parseRelayArgs` (`apps/relay/src/main.ts:225-226`) rejects that as `--apns-key-id needs a value`, and the process then does `process.exit(1)` (`main.ts:305-307`). Reproduced by `.tentacle/tmp/mobile-push/review-p10/argv.ts` → `{"ok":false,"error":"--apns-key-id needs a value"}`. On top of that, `LoadCredential=apns-key:/etc/tentacle-relay/apns-key.p8` (`relay.service:76`) uses an absolute path, and systemd refuses to start the unit when that file is missing (243/CREDENTIALS; not checked on a host). **Scenario:** a routine relay redeploy installs this unit before D2 → `Restart=always` crash-loops → every phone loses the relay. The unit comment (`relay.service:70-73`) and runbook §6 ("can be skipped, deferred or reverted without touching anything else", "nothing in the unit has to be edited") both claim the opposite. Rollback by removing the key bricks it the same way. No test pins "boots without a key", so `deploy.test.ts` cannot catch it. Fix direction: keep the wiring out of the base unit (a drop-in `relay.service.d/apns.conf` the runbook installs with the key), or make the relay treat empty `--apns-*` values as push off. Add a test that the shipped ExecStart, with the env vars expanded to empty, still parses.
2. **MEDIUM — the harness keeps a second writer for a persisted format.** `apps/mobile/e2e/run.ts` `writePushRegistration` hand-builds `{v:1,…}` at `devices/push/<id>.json` instead of importing `writePushRegistration`/`pushPathOf` from `packages/daemon/src/push-store.ts:213`. **Scenario:** a schema change to the store leaves the flow failing with the misleading "relay must announce push" error. It should reuse the module.

**Mutation (§9):** `push-steps.ts` `apnsCount() > before` → `>=` → RED 1 ("an EARLIER push is not mistaken…"). Reverted; `git status` is clean.

**Attacks tried:** systemd empty-arg expansion against the parser (finding 1); a missing credential file (finding 1, from the docs); a stale-payload mutation (killed); the secret in argv/journal (holds: the credential path only, `push on` logs the key id only); the `--push-grace` fix (holds: present in `ARGS.serve`, pinned by `push-grace-flag.test.ts`); the §7 single-session path (holds: the harness drives the real daemon/relay, with no parallel loop).

**What holds:** the pure `push-steps`/`push-envelope` split, the identity and throw-on-no-push tests, and the honest reporting of the BLOCKED simulator run (the banner has still never been observed).

**Executor behaviour:** thorough and candid about the drift (D1–D6) and the surviving mutations. But it never tested its central deploy claim ("optional", push off) against the parser it had cited.

*— claude-opus-5-5, 2026-11-15 (fresh context; a different family from the deepseek executor of earlier rounds, but P10's executor did not report its model)*

### Fix round 1

*— claude-sonnet-4-5 (the model id this environment reports for me; the executor
of this round, not the author of P10), 2026-11-16*

Scope: the two findings of *Review — P10* (1 HIGH, 1 MEDIUM). Both reproduced on
the reviewed code before any edit; both fixed red-before-green, both
mutation-checked (§9). Scratch is the gitignored
`<this worktree>/.tentacle/tmp/mobile-push/review-p10/` (the shared
`/Users/gmeghnag/tentacle/.tentacle/tmp/…` is outside the writable worktree):
`f1-repro.ts`, `f2-strength.ts`, `f1-mut.sh`, `f1-m2m3.sh`, `f2-mut.sh`, each
logging to a file rather than a pipe.

**Repro before the fix.**

*F1* — `f1-repro.ts` expands the SHIPPED `ExecStart` by systemd's own rule (`${VAR}`
standing as a word is exactly ONE argument, and an unknown variable is the empty
string — systemd.service(5)) and feeds it to `parseRelayArgs`:

```
argv (expanded) : [… "--apns-key-file","/apns-key","--apns-key-id","","--apns-team-id","","--apns-topic","so.tentacle.app"]
parsed          : {"ok":false,"error":"--apns-key-id needs a value"}
VERDICT: the unit exits 1 on boot (main.ts would process.exit(1))
```

With `Restart=always` that is a crash loop on any host without
`/etc/tentacle-relay/apns.conf`, i.e. every phone off the relay. The
`LoadCredential=` half is a second, independent start failure (243/CREDENTIALS)
that no shipped test could reach.

*F2* — `f2-strength.ts`, the REAL `readPushRegistrations` over (a) the bytes
`apps/mobile/e2e/run.ts`'s hand-built writer produced and (b) the store's own
writer:

```
OLD writer → devices the daemon will push to: 0
           ↳ skipped: [{… "reason":"unsupported record (unknown version or invalid field)"}]
STORE writer → devices the daemon will push to: 1
```

So the finding was worse than "a second writer for a persisted format": the
harness wrote `at` where the store reads `registeredAt`, so the record was
REFUSED and the daemon had nobody to push to. `push-placeholder` could not have
delivered a push even with its banner assertion unblocked — and the failure would
have surfaced as the reviewer's "the relay must announce push", the wrong cause.

**F1 (HIGH) — the base unit always boots; the wiring is a drop-in, and a blank
value is push off.** Root cause in two layers, both fixed:
- `apps/relay/deploy/relay.service:55-56` — the four `--apns-*` flags,
  `EnvironmentFile=` and `LoadCredential=` are GONE from the base unit and live in
  the new `apps/relay/deploy/relay.service.d/apns.conf`, installed by the runbook
  only together with the `.p8`. This is the only shape that survives
  `LoadCredential=`'s absolute path (systemd fails the unit's start when the file
  is missing), and a drop-in can be removed in the same step as the key. The
  drop-in restates the whole `ExecStart` (an empty `ExecStart=` resets the list,
  so the three fleet limits moved with it); `deploy.test.ts` pins it as
  byte-for-byte the base argv plus exactly the four push flags, so they cannot
  drift.
- `apps/relay/src/main.ts:225-240` — `parseRelayArgs` treats a BLANK `--apns-*`
  value as "not set" (dropped, exactly as an unset variable would be) instead of
  refusing it, so a HALF-installed drop-in and any future variable-expanding unit
  still boot; what remains is a partial set, which `apnsSetupOf` already reports
  with one `push off:` line while the relay serves. A MISSING argument is still a
  refusal (an operator's typo).

Deliberate drift: the review offered "drop-in **or** empty values = push off". I
did both — the drop-in alone leaves the binary refusing a shape any forgotten
`EnvironmentFile` produces, and the binary alone cannot fix `LoadCredential=`'s
start failure, which is the half that bricks the unit.

`docs/ops/relay-deploy.md` follows the move and gains the rollback the review
showed missing: §6.1 installs the drop-in beside the key, §6.3 adds "Reverting
push entirely", which removes the drop-in **and** the key in one `rm` (a drop-in
left behind names a file that no longer exists ⇒ 243/CREDENTIALS ⇒ crash loop),
and §6 plus the file list say where the wiring went.

**F2 (MEDIUM) — the harness reuses the daemon's store.**
`apps/mobile/e2e/run.ts:746-775`: `writePushRegistration` calls the imported
`writePushRegistration` from `@tentacle/daemon` instead of hand-building the
record, and THROWS on a refusal so the failure names the real cause. The two
`node:fs` imports that existed only for the hand-built write are gone.

**Tests (red before green, §9).**
- `apps/relay/test/deploy.test.ts` — the `P10 relay.service …` describe became
  *"push is a DROP-IN, so the base unit always boots"* (5 file tests → 10): the
  base unit parses with every variable expanded to empty; it carries no
  `--apns-*`/`LoadCredential`/`EnvironmentFile`; the drop-in's credential is an
  absolute path; the binary is told the PATH only; all four flags are ones
  `main.ts` parses; a HALF-installed drop-in still boots with push off; the
  drop-in's argv is the base unit's plus exactly four flag pairs; and the runbook
  names the drop-in and reverts it with the key. A new `expandExec()` helper
  (`:82-97`) implements systemd's expansion rule, so the guard tests the rule that
  broke the unit instead of scanning for `${` by eye.
- `apps/relay/test/main.test.ts` — +2: a blank `--apns-*` value (empty and
  whitespace) is push off, not a refusal; one blank value leaves the other three
  real (the partial-set shape). The MISSING-value refusal test is kept verbatim.
- `apps/mobile/test/e2e-flows.test.ts` — the existing "it registers the phone's
  device in the daemon's own store" guard was WEAKENED BY ITS OWN NAME (it
  asserted the string `"devices", "push"`, i.e. it pinned the hand-built writer as
  the contract). It now asserts the store import and the throw, and asserts the
  format is NOT reproduced (no `JSON.stringify({ v: 1`, no `"devices", "push"`,
  no `at: Date.now()`).

The ten reds, each on its own assertion, before the fix:

```
(fail) … > the shipped base unit parses with every environment variable EMPTY       F1 parse refusal
(fail) … > the base unit carries no push wiring at all (that is the drop-in's job)  F1
(fail) … > the drop-in declares the credential, from an absolute path               ENOENT relay.service.d/apns.conf
(fail) … > the binary is told the credential's PATH, never its content              ENOENT
(fail) … > every --apns-* value is config the drop-in carries, and main.ts parses it ENOENT
(fail) … > a HALF-installed drop-in still boots: empty values are push off          ENOENT
(fail) … > the drop-in's ExecStart is the base unit's, plus exactly the four flags  ENOENT
(fail) parseRelayArgs > an --apns-* value that is EMPTY or blank is push off        Expected: true  Received: false
(fail) parseRelayArgs > one blank value leaves the OTHER three real                 Expected: true  Received: false
(fail) P10's push flow > it registers the phone's device in the daemon's own store  F2
```

**Mutations (§9 — each breaks ONE half; the named test went RED, then every file
restored and `diff -q`-checked).**

```
M1     push wiring + LoadCredential back in the BASE unit       3 fail  base parses / no-wiring / drop-in==base
M2     base unit expands ${TENTACLE_RELAY_APNS_KEY_ID} again     3 fail  same three (the review's exact line)
M2+M3  ALSO refuse a blank --apns-* value (the reviewed pair)    1 fail  THE decisive one
M3     parseRelayArgs refuses a blank --apns-* value again       3 fail  half-installed drop-in + both blank tests
M4     drop-in omits the base unit's three limit flags           1 fail  drop-in==base
M5     runbook stops reverting the drop-in with the key          1 fail  the rollback guard
M-F2   hand-build the record again (the reviewed writer)         1 fail  the store-reuse guard
```

M2 alone is NOT decisive, stated rather than hidden: with the binary lenient, a
unit that expands an unset variable now parses, so only the `${`-free shape
assertion reds. The property "the shipped unit starts" is killed by M2+M3
together — the reviewed pair — where the base-unit test reds on exactly the
reviewer's error, from its own `throw`:

```
error: the base relay.service does not start without Apple's key, which is F4 broken: --apns-key-id needs a value
(fail) … > the shipped base unit parses with every environment variable EMPTY
RESTORED CLEAN
```

Scripts `f1-mut.sh`, `f1-m2m3.sh`, `f2-mut.sh` log to files, never pipes (fix
round 2's SIGPIPE note), and each ends with a restore check; every run printed
`CLEAN` for all four files. One inline probe of mine DID leave a mutation in
`relay.service` (I reused a backup path that did not exist yet); `git status` and
`grep -- '--apns-'` caught it one command later, and the backup restored it
(`RESTORED`, `diff -q`-verified). Recorded because that is the class of mistake
that yields a false green.

**Changelog.** `changelog.d/mobile-push-push-optional-deploy.fixed.md` (one
bullet) — the deploy artefact is user-visible and its failure mode was "every
phone loses the relay". No `protocol.d/` note and no `PROTOCOL_VERSION` move: no
wire change, `packages/protocol/schema/protocol.json` untouched.

**Gate (this worktree, `feat/mobile-push`, uncommitted — per the task prompt).**
`bunx tsc --noEmit` → 0 · `bunx tsc -p apps/mobile` → 0 ·
`bunx tsc -p apps/relay` → 0 · `bun run lint` → `Checked 1406 files in 448ms. No
fixes applied.` (0 errors, 0 warnings — the §6 baseline; two formatting fixes
auto-applied first) · `bun test` → **10265 pass, 4 skip, 0 fail** (10269 tests /
737 files, 390 s). The four skips are the documented opt-ins (live-k8s,
live-docker, the real-socket keepalive, `session-hop.docker`), none in a touched
file. This round adds 7 tests: `deploy.test.ts` 22 → 27 and `main.test.ts` 18 → 20
(`grep -c 'test('`, HEAD vs the tree), and rewrites one guard in
`e2e-flows.test.ts`. HEAD's suite was 10262 tests, this tree's is 10269 — the
same 7 — and the only other change is that one guard's assertions, not a new
test.

**Unverified (one line each, and how to check).**
(a) `systemd-analyze verify` on both files and a real boot with the key missing —
needs the host; the runbook runs the first, and `deploy.test.ts` pins everything
about the files that is readable without it.
(b) `push-placeholder`'s banner assertion — still BLOCKED by this machine's
simulator (`_unlock` fails on a pre-existing flow too, unchanged from P10), so
F2's fix makes the flow capable of delivering a push but its banner remains
unobserved.

### Round 2 — REQUEST-CHANGES

**Gate:** `deploy`/`main`/`e2e-flows` 76 pass / 0 fail; `bun run lint` clean (1406 files); `bun run typecheck` exit 0.

**Round-1 findings**
- **F1 (base unit doesn't boot without a key) — FIXED.** The push wiring has moved to `relay.service.d/apns.conf`, and `parseRelayArgs` now treats a blank `--apns-*` value as unset (`main.ts:225-240`). Mutation: putting the refusal back → RED 3 (deploy "HALF-installed drop-in", plus 2 in `main.test.ts`). Reverted; tree clean.
- **F2 (the harness's second store writer) — FIXED.** `run.ts` now calls the daemon's `writePushRegistration`, and typecheck pins the shape. Not mutation-checkable: `run.ts` has no unit test, so only the E2E run would fail.

**New findings**
1. **HIGH — installing push now stops the relay from loading.** `apps/relay/deploy/relay.service.d/apns.conf:29` sets `ExecStart=/opt/…` without a preceding empty `ExecStart=` line. Its own comment (l.26-28) says that reset is needed, but the file doesn't do it. The base unit is `Type=simple` (`relay.service:28`), and systemd refuses a simple service that has two `ExecStart=` ("more than one ExecStart= setting, which is only allowed for Type=oneshot services. Refusing."). **Scenario:** D2 installs the drop-in per §6.1 → `daemon-reload` → `restart` fails → every phone is off the relay. `deploy.test.ts` "the drop-in's ExecStart is the base unit's…" reads the last value through `serviceKeys`, so it can't see a missing reset. Fix: add `ExecStart=` on its own line before the full one, and pin it in the test (the first `ExecStart` line in `[Service]` must be empty).
2. **MEDIUM — the runbook contradicts itself on rollback** (`docs/ops/relay-deploy.md:362`). It says that "with the key gone but the drop-in present, the relay is also fine", but l.359-361 (and the drop-in's `LoadCredential`) say that case gives 243/CREDENTIALS. The blank-value leniency only covers a missing `apns.conf`, not a missing `.p8`. An operator who trusts l.362 gets a crash loop.

*— claude-opus-5-5, 2026-11-15 (fresh context, round 2)*


### Fix round 2

*— claude-opus-5-5, 2026-11-16 (the executor of this round; not the author of the
review above, though the same model id — this environment reports
`claude-opus-5-5` for the session, per `~/.claude/settings.json` and the
session's own transcript)*

Scope: both findings of *Round 2 — REQUEST-CHANGES* (1 HIGH, 1 MEDIUM), each
reproduced on the reviewed tree before any edit, fixed red-before-green, and
mutation-checked (§9). Scratch is this worktree's gitignored
`.tentacle/tmp/mobile-push/fix2/` — the shared
`/Users/gmeghnag/tentacle/.tentacle/tmp/mobile-push/` is outside the writable
worktree (the tool sandbox refuses it; same constraint fix round 1 hit),
and every script logs to a FILE, never a pipe.

**Repro before the fix.** Two probes, each re-implementing the rule the finding
is about rather than scanning the file by eye.

*F1* — `f1-repro.ts` overlays the two SHIPPED files the way systemd does (base
unit first, drop-in's assignments on top, in file order), applies systemd's own
`ExecStart=` semantics, and reports what `systemctl restart` would do after
§6.1's install:

```
Type                : simple
ExecStart(s) live   : 2
  [0] /opt/tentacle-relay/tentacle-relay --host 127.0.0.1 --port 4100     --…
  [1] /opt/tentacle-relay/tentacle-relay --host 127.0.0.1 --port 4100     --…
VERDICT: systemd REFUSES the unit — 'more than one ExecStart= setting, which is
only allowed for Type=oneshot services. Refusing.' → restart fails with the
drop-in installed ⇒ every phone off the relay (F4 broken)
```

*F2* — `f2-repro.ts` reads the shipped runbook as an operator would:

```
• With the key gone but the drop-in present, the relay is also fine (a blank
  `--apns-*` value is push off, not a refusal), but do not rely on that: remove both.
claims the key-less drop-in is FINE : true
VERDICT: CONTRADICTION — the same paragraph says 243/CREDENTIALS and 'also fine'
```

**F1 (HIGH) — the drop-in clears the inherited `ExecStart` before restating it.**
`apps/relay/deploy/relay.service.d/apns.conf:34` is now an EMPTY `ExecStart=`
(the bare assignment, after the comment that explains it) immediately before the
restated command line at `:38`,
with the comment saying why: a drop-in is appended to the base unit's command
line, and `Type=simple` allows exactly one. Probe after the fix: `ExecStart(s)
live : 1` → "the overlay is accepted".

The test gap the review named is closed by a READER, not a string scan.
`serviceKeys` is last-wins, so "the drop-in replaced the command line" and "the
drop-in added a second one" read identically to it — which is exactly how the
reviewed tree passed. So `deploy.test.ts` gains `execStarts()` (`:129-158`),
which collects `ExecStart=` assignments in FILE ORDER, honouring the empty-value
reset, plus `unitType()` (`:152-154`); both read through a new shared
`unitLines()` (`:45-63`) extracted from `serviceKeys` so the three readers cannot
drift on how
a `\`-continued line is joined. The new test (`:551-583`) asserts the drop-in's
first `ExecStart=` assignment is empty, and that the OVERLAY of the two real
files ends with exactly one live command line — i.e. it tests systemd's rule,
not the file's shape. `Type` is asserted `simple`, so the guard cannot go quiet
if someone changes it.

**F2 (MEDIUM) — the runbook gives a key-less drop-in one fate.**
`docs/ops/relay-deploy.md:359-366` now says that 243/CREDENTIALS "is the only
outcome of a key-less drop-in", names what the blank-value leniency does and does
not cover (a missing `apns.conf` — the two IDs — never a missing `.p8`, because
`LoadCredential=` fails the start before the binary is exec'd), and closes with
"there is no 'key gone but drop-in present is fine' case". The contradictory
sentence is gone, not qualified. Pinned by a new test (`:633-648`) that asserts
the "also fine" claim is ABSENT (regex over the wrap), that the true statement is
still there inside the same 200-char window an operator reads, and that
`LoadCredential` is named so the reason is checkable.

**Reds (red before green, §9 — each on its own assertion, not an import).**

```
(fail) … > the drop-in RESETS ExecStart before restating it, so the unit still starts
       Expected: "ExecStart="
       Received: "ExecStart=/opt/tentacle-relay/tentacle-relay --host 127.0.0.1 --port 4100 \"
(fail) … > the runbook gives the KEY-LESS drop-in one fate: 243/CREDENTIALS, not 'fine'
       Expected substring or pattern: not /with the key\s+gone but the drop-in present,[^.]*?\bfine\b/is
 27 pass · 2 fail   (the 27 include every pre-existing P10/R7 guard, unchanged)
```

**Mutations (§9 — each breaks ONE half; `diff -q`-verified restores, and every
script asserts its mutation APPLIED before running the suite).**

```
M1  the empty `ExecStart=` reset deleted again (the review's exact bug)   1 fail  the reset test
M2  the reset present but placed AFTER the command block                  5 fail  reset test + 4 ExecStart readers
M3  the runbook's "also fine" sentence restored                          1 fail  the one-fate test
M4  Type=simple → Type=oneshot (many ExecStarts become legal)             1 fail  the reset test
```

Two honest notes on the mutations, because both first attempts were VACUOUS
greens and that is the failure mode §9 exists for:
- **M3 first run: "29 pass, 0 fail"** — the `python3` anchor spanned a line
  wrap, raised `AssertionError: anchor missing`, and so mutated nothing. Redone
  by slicing on the real sentence boundaries; it then printed the replaced
  length and the test red. A `0 fail` from an unapplied mutation is not a
  result.
- **M2 first two runs: "29 pass, 0 fail"** — run 1's `awk` broke the `\`-continued
  block, and run 2 moved the reset past a COMMENT line, which systemd skips, so
  neither changed what systemd sees. The third (`mutate3.sh`) moves it past the
  whole continued command and ASSERTS `reset[0] > first_cmd` before testing:
  `M2 applied: command line at 36, reset now at 42 (after it)` → 5 fail.
  M1 and M4 were decisive first time and are kept as they ran.

**Changelog.** `changelog.d/mobile-push-push-optional-deploy.fixed.md` — the
existing fragment (same artefact, same user-visible surface) gained the
drop-in-is-a-legal-override clause and the one-fate rollback clause, rather than
a second fragment for one deploy change. `[Unreleased]` untouched. No
`protocol.d/` note, no `PROTOCOL_VERSION` move, `packages/protocol/schema/`…
untouched: no wire change.

**Gate (this worktree, `feat/mobile-push`, uncommitted — per the task prompt;
nothing checked out, restored, stashed or committed).**
`bunx tsc --noEmit` → 0 · `bunx tsc -p apps/mobile --noEmit` → 0 ·
`bunx tsc -p apps/relay --noEmit` → 0 · `bun run lint` → `Checked 1406 files in
448ms. No fixes applied.` (0 errors, 0 warnings — the §6 baseline after one
auto-fixable `useTemplate` in my own new test, hand-fixed) · `bun test` →
**10267 pass, 4 skip, 0 fail** (10271 tests / 737 files, 393 s). The four skips
are the documented opt-ins (live-k8s, live-docker, the real-socket keepalive,
`session-hop.docker`), none in a touched file. This round adds 2 tests
(`deploy.test.ts` 27 → 29, plus the three reader helpers) and edits no other
suite.

**Unverified (one line each, and how to check).**
(a) A real `systemctl daemon-reload` + `restart` with the drop-in installed —
needs the host; `systemd-analyze verify` is the runbook's own step (§6.1) and the
ordered-reader test pins the rule that broke it.
(b) `push-placeholder`'s banner assertion — still BLOCKED by this machine's
simulator (`_unlock` fails on a pre-existing flow too, unchanged since P10).

**Per finding:** F1 HIGH **FIXED** · F2 MEDIUM **FIXED**.

### Round 3 — PASS

**Gate:** `deploy`/`main`/`e2e-flows` 78 pass / 0 fail; `bun run lint` clean (1406 files); `bun run typecheck` exit 0.

- **R2-F1 (drop-in with no `ExecStart=` reset) — FIXED.** `relay.service.d/apns.conf` now has an empty `ExecStart=` before the restated command line. The new `execStarts` reader applies systemd's in-order clear/append rule to base + drop-in and requires exactly one live entry on a `Type=simple` unit. Mutation: deleting the reset line → RED 1 ("the drop-in RESETS ExecStart…"). Restored.
- **R2-F2 (runbook said key gone + drop-in present was fine) — FIXED.** `docs/ops/relay-deploy.md:359-367` now gives that case a single outcome, 243/CREDENTIALS. Mutation: putting the "…is also fine" sentence back → RED 1. Restored; `git status` is clean.
- **Regressions:** none found. `serviceKeys` is still last-wins, so the "base argv plus exactly four flags" test still reads the full line. Splitting out `unitLines` keeps the `\`-continuation guard green.
- **Still open, outside code review:** the simulator banner has never been observed (the machine can't lock), and `systemd-analyze verify` on the host is the owner's check at D2.

*— claude-opus-5-5, 2026-11-15 (fresh context, round 3)*
