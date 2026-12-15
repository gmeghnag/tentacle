# feat/web-relay-mailbox — The relay mailbox `/w/<rv>`, the browser's QR/rotation/SAS logic and the phone's card delivery (web client S4)

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner)
> **Branch:** `feat/web-relay-mailbox`
> **Type:** feat · **Size:** L · **Blast:** cross-module · **Suited:** a strong model executes (relay = public service, a new sealed format); mandatory fresh-context Review that red-teams "the relay is not trusted" and the mailbox's single-use / size / expiry bounds
> **Changelog:** none — nothing a person can use until `apps/web` (S5) exists and the relay is deployed; S5 ships the fragment.

Decision record: `docs/eval/web-client.md` (D4 path B steps 1, 3, 4; D6 slice table, row **S4**; owner Q3 — QRLjacking mitigations: in-app scanner, origin shown/warned, 60 s rotation, least privilege, SAS). Builds on S1 `docs/feat/web-pq-webcrypto.md`, S2 `docs/feat/web-grant-core.md`, S3 `docs/feat/web-grant-pairing.md`, S6 `docs/feat/devices-web-grants.md` (all merged; reused, not redone).

## Context

*— claude-opus-5-5, 2026-12-09*

S3 lets the paired phone scan a browser's QR and mint a grant, but the browser
never learns the answer: there is no channel from the phone to a browser that
has nothing but a QR on screen. Eval D4 step 3 designs it — the phone posts a
**computer card**, sealed to the browser's key, to a relay mailbox `rv` the
browser opened before showing the QR — and step 4 has the browser show the SAS
computed from that card. Today:

- The relay has no such route: `relayRoute` knows `/healthz`, `/v1/daemon`,
  `/v1/accept`, `/d/<id>/e2e` and 404s the rest (`apps/relay/src/server.ts:150-167`);
  Caddy 404s anything outside that list too (`apps/relay/deploy/Caddyfile.relay:35`).
- The QR's `rv` is "parsed and carried, unused" (`packages/protocol/src/web-payload.ts:9-10`).
- The browser side (generate keys + `rv`, render, rotate every 60 s, open the
  card, show the SAS) does not exist anywhere; `webSas` exists (`packages/transport/src/web-sas.ts:24`).

Scope (S4 only): the relay mailbox; the sealed message format both ends share;
the browser-side logic as PURE modules (no `apps/web` UI — that is S5); the
phone's delivery of the card and of the grant's outcome through the mailbox.
**Code only:** the relay is not deployed and the production host is not touched
by this task — deploying is the owner's call (morning report).

**Repro** (capability missing, 2026-12-09, branch at `384a4024`), script
`.tentacle/tmp/web-relay-mailbox/repro.ts`:

```ts
import { relayRoute } from "../../worktrees/web-relay-mailbox/apps/relay/src/server.ts";

const rv = "A".repeat(22);
console.log("route /w/<rv>:", JSON.stringify(relayRoute(`/w/${rv}`)));
console.log("route /d/<id>/e2e:", JSON.stringify(relayRoute(`/d/${rv}/e2e`)));
```

```
route /w/<rv>: {"kind":"notfound"}
route /d/<id>/e2e: {"kind":"phone","id":"AAAAAAAAAAAAAAAAAAAAAA"}
```

A ripgrep for `webMailbox|web-mailbox` over `packages`, `apps/mobile/src`,
`apps/relay/src` → no files.

## Implementation

*— claude-opus-5-5, 2026-12-09* · **APPROVED** (orchestrator decisions below; none weakens an AGENTS §7 trust rule — decision 1 strengthens one)

### Load-bearing assumption

**The relay can carry the card without being able to read or forge it, because
the sealing key material reaches the phone only through the QR (a visual
channel the relay never sees) and the relay only ever handles an opaque,
fixed-size blob addressed by `rv`.** Proof that the pieces exist and hold:

- The relay already forwards data frames opaquely and never interprets them
  (`server.ts:263-269`, `:601-605`); every decision is in a pure core
  (`server.ts:1-6`); "the relay is not trusted … all this service can ever hand
  anyone is a socket" (`server.ts:17-20`).
- HPKE with X25519 / HKDF-SHA256 / ChaCha20-Poly1305 is already implemented and
  pinned by RFC 9180 vectors, with a PSK in the key schedule
  (`packages/transport/src/push-seal.ts:144-150`, `:225-240`, `:351-376`,
  `test/vectors/push-v2.json` modes 2/3). PSK mode (0x01) is the same schedule
  with the single-DH `Encap` — no new primitive.
- The QR parser ignores unknown params and refuses a bad required one
  (`web-payload.ts:76-96`), so the secret is added to `v=1` as a required param
  (pre-public; memory "app unpublished: compat breaks OK").
- What the phone pinned at pairing (`computerKey`, `computerPqId`,
  `addresses`: `apps/mobile/src/computer-store.ts:40-80`) is enough for the card
  and the SAS (`apps/mobile/src/web-grant-sheet.ts:131-137` already computes
  `webSas` from the pinned values).

### Preconditions

- **Relay = plain Bun, pure core + thin server.** Routing is a pure function
  (`server.ts:131-167`); a dial is decided in `open` by the core and refused
  with a close code (`server.ts:575-597`); the sweep tick applies core effects
  (`server.ts:919`); per-IP minute windows exist (`relay-core.ts:385-397`) with
  limits in ONE table (`relay-core.ts:48-122`). `tsc -p apps/relay` covers
  `src`, `test`, `deploy` and maps only `@tentacle/protocol` / `@tentacle/transport`
  (`apps/relay/tsconfig.json`) — the relay may import nothing else.
- **Frame and memory bounds.** Bun caps a WS frame at 96 KiB
  (`server.ts:194-202`); outbound bytes are accounted per leg (`server.ts:425-452`).
  Bun.serve takes `maxRequestBodySize` (bun-types `bun.d.ts:2416`); the relay
  reads no request body today (`server.ts:514-550`), so a small server-wide cap
  costs nothing.
- **Relay addresses** are told apart from direct (LAN) ones by
  `isRelayDeviceAddress` (`packages/protocol/src/relay.ts:142-155`); the official
  relay is `DEFAULT_RELAY_URL = "wss://relay.tentacle.so"` (`relay.ts:47`).
- **The grant RPC does not change.** `DeviceWebGrantParams` carries no `rv`
  (`packages/protocol/src/web-grant.ts:45-55`); the result is
  `{status:"granted", grantId, expiresAt} | {status:"refused", reason}`
  (`web-grant.ts:62-70`). No daemon change, no `PROTOCOL_VERSION` note.
- **Phone wiring seam.** `ConnectBrowserScreen` gets `grant(id, params)` from
  `App.tsx:3919-3940`; the person's computer/session picks live in the screen's
  `choices` (`ConnectBrowserScreen.tsx:46`, `:175-186`); `grantParamsOf` builds the
  wire params (`ConnectBrowserScreen.tsx:98`). Mobile already imports the
  `@tentacle/transport/noise` and `/push` subpaths (`pairing-flow.ts:43`,
  `push-directory-expo.ts:20`), so a re-export from `noise` needs no Metro change.
- **SAS.** `webSas(Cx, fp(C), Bx, fp(Bq))` + `formatPairingSas`, re-exported on
  `noise` (`packages/transport/src/noise-channel.ts:73-77`); the browser's
  fingerprint is `pqIdOf(publicKey)` (`packages/transport/src/pq-identity.ts:35`);
  the browser's ML-DSA key is `webCryptoPq(...).generateIdentity()`
  (`packages/transport/src/pq-webcrypto.ts:33-37`, `:145`).

### Design

**Sequence** (eval D4 steps 1–5, made concrete):

1. Browser: fresh X25519 `Bx`, ML-DSA `Bq`, `rv` (16 B) and secret `s` (32 B,
   new). Opens the receiver leg `wss://<relay>/w/<rv>`; only when it is open
   does it show the QR `tentacle://web?v=1&k&q&r&s&o&n`. Every 60 s with no card
   received: close the leg, new keys + `rv` + `s`, new leg, new QR.
2. Phone (in-app scanner, S3): parses, opens the one sheet (S3), and as soon as
   the sheet has resolved a computer with a pinned key + fp, deposits a sealed
   **card** `{t:"card", computerKey, computerPqId}` — nothing else (decision 3).
   If the person switches computer in the sheet, it deposits a new card.
   Connect stays disabled until the deposit returned `delivered`.
3. Browser: opens the card, stops rotating, shows `webSas(card.computerKey,
   card.computerPqId, Bx, pqIdOf(Bq))`; a later card replaces it.
4. Phone: the person compares and presses Connect → Face ID → `device/web_grant`
   (S3, unchanged) → deposits the **outcome**:
   `{t:"granted", computerKey, computerPqId, relays, sessionId, scope, expiresAt,
   computerName, projectLabel?}` or `{t:"refused", reason}` (Cancel →
   `reason:"cancelled"`, best effort). If the `granted` deposit fails, the phone
   **revokes the grant it just made** (`webRevoke`, S3) and says so — no
   orphan grant (decision 5).
5. Browser: accepts `granted` only if its `computerKey`/`computerPqId` equal
   the card it is showing (else ignored), closes the leg, and hands
   `{computerKey, computerPqId, relays, sessionId, scope, expiresAt}` to S5's
   dialer (the IK responder key is the CARD's key, so a substituted relay
   address cannot MITM).

**1. Protocol — `packages/protocol/src/web-mailbox.ts` (new) + `web-payload.ts`.**
- `web-payload.ts`: `WebPayload.secret` (32 B), param `s` (43 b64url chars),
  required; refusal `"secret"`; `formatWebPayload` takes it. The header comment
  documents `s` ("never sent to the relay").
- Constants: `WEB_MAILBOX_VERSION = 1`; `WEB_QR_ROTATE_MS = 60_000`;
  `WEB_MAILBOX_TTL_MS = 180_000` (a QR's ≤ 60 s + the person's confirm);
  `WEB_MAILBOX_MAX_DEPOSITS = 4` (card, two re-sent cards, outcome);
  `WEB_MAILBOX_PADDED_BYTES = 2048` (u16 length prefix, so ≤ 2046 B of JSON);
  `WEB_MAILBOX_SEALED_BYTES = 32 + 2048 + 16 = 2096`;
  `WEB_MAILBOX_SEALED_CHARS = 2795` (unpadded base64url of 2096 B — computed
  in a test, not trusted from this line); `WEB_MAILBOX_RELAY_URL = DEFAULT_RELAY_URL`;
  close codes `WEB_MAILBOX_CLOSE_TAKEN = 4409`, `WEB_MAILBOX_CLOSE_EXPIRED = 4410`
  (rate/busy reuse `RELAY_CLOSE_REFUSED` 4429; full/done = 1000).
- `webMailboxUrls(relayUrl, rv)` → `{receive: "<wss>/w/<rv>", deposit:
  "<https>/w/<rv>"}` (`wss→https`; `ws→http` only for the loopback hosts
  `isRelayUrl` already admits, `relay.ts:534-560`); throws on a non-relay URL or
  a bad `rv`. `isWebRendezvous(text)` (22 b64url chars).
- `WebMailboxMessageSchema` — strip (never `.strict()`), discriminated on `t`:
  `card` · `granted` (`relays`: 1–2 strings ≤ 512, each `isRelayDeviceAddress`
  with `wss:`; `sessionId` ≤ 200; `scope`; `expiresAt`; `computerName`
  `line(64)`; `projectLabel?` `line(120)`) · `refused` (`reason` `line(40)`).
  Not an RPC type: not in `Method`, not in the JSON-schema export.

**2. Transport — HPKE PSK mode + `web-mailbox-seal.ts` (new).**
- `push-seal.ts`: `keySchedule` takes the mode byte; add `hpkePskSeal` /
  `hpkePskOpen` (mode 0x01, `Encap`/`Decap` single DH). The AuthPSK path keeps
  its vectors byte for byte.
- `web-mailbox-seal.ts`: `sealWebMailbox(message, {browserKey, secret, rv},
  rng)` → base64url text of `enc ‖ ct`, ALWAYS `WEB_MAILBOX_SEALED_CHARS` long;
  `openWebMailbox(text, {browserPrivate, secret, rv})` → message | refusal
  (`size`, `encoding`, `bad-tag`, `padding`, `schema`). `info =
  "tentacle-web-mailbox/1"`, `psk = s`, `psk_id = "tentacle-web-mailbox-psk/1"`,
  `aad = rv`. JSON over 2046 B is THROWN (caller bug), never truncated.
  Re-exported from `noise-channel.ts` beside `webSas`.

**3. Relay — `apps/relay/src/mailbox-core.ts` (new, pure) + thin wiring.**
- `MailboxCore` (injected `now`, `limits`): entries keyed by `rv`
  `{receiver?: socketKey, ip, expiresAt, deposits, spent}`. It takes and
  stores **no payload** — its API has no byte parameter (the plaintext rule is
  structural, then asserted).
  - `open({socket, ip, rv})` → `ok` | refused `rate` (`mailboxOpensPerMinutePerIp: 12`)
    · `busy` (`mailboxesPerIp: 8` live receivers, `mailboxes: 10_000` entries incl.
    tombstones) · `taken` (a live receiver) · `spent` (receiver gone, before expiry).
  - `deposit({ip, rv})` → `{deliver: socket, last: boolean}` | `unknown` ·
    `spent` · `rate` (`mailboxDepositsPerMinutePerIp: 30`). The
    `WEB_MAILBOX_MAX_DEPOSITS`-th delivery is `last` (receiver closed 1000 after
    it, entry spent).
  - `receiverClosed(socket)` → entry spent (one receiver EVER per `rv`).
  - `sweep()` → past `expiresAt`: close the live receiver `4410`, drop the entry.
  - Limits join `RELAY_LIMITS` (`relay-core.ts:48`), incl. `mailboxTtlMs`
    (default `WEB_MAILBOX_TTL_MS`, a test shortens it). The minute window helpers
    (`relay-core.ts:385-397`) are exported and reused; tracked IPs bounded by
    `maxTrackedIps` as the core does.
- `server.ts`: route `{kind:"mailbox", rv}` for exactly `/w/<22 b64url>`;
  `GET`+upgrade → role `mailbox`, decided in `open` (refusals closed with the
  codes above); a frame FROM a receiver → close 1003 (it only listens);
  `close` → `receiverClosed`. `POST` → deposit: `Content-Length` required (411)
  and equal to `WEB_MAILBOX_SEALED_CHARS` (else 413), body read, re-checked
  length + `^[A-Za-z0-9_-]+$` (400), `mailbox.deposit` → the text is sent as ONE
  text frame to the receiver through `relayFrame` (budget-charged) → 204;
  `unknown` 404, `spent` 410, `rate` 429. Other methods 405; GET without
  upgrade 426 (as today). `maxRequestBodySize: 16 KiB`. The sweep tick applies
  `mailbox.sweep()`. Logs `mailbox-open|refused <reason>|deposit|expired` —
  never `rv`, never bytes. Header comment's route list gains `/w/<rv>`.
- `deploy/Caddyfile.relay:35`: `|w/[A-Za-z0-9_-]{22}` in the allowlist regex
  (a repo file; NOT deployed by this task).

**4. Browser logic — `packages/client/src/web-link.ts` (new), subpath
`@tentacle/client/web-link`** (imports only `@tentacle/protocol` and
`@tentacle/transport/noise`, so S5's bundle does not pull the agent/daemon).
- `newWebLinkCode({random, x25519Keypair, identity, origin, label, relayUrl, now})`
  → `{rv, secret, browserKey, browserPrivate, identity, pqId, qr, receiveUrl, createdAt}`
  (pure given its injected randomness; `identity` from S1's `generateIdentity`).
- `webLinkStep(state, event) → {state, effects}`: states `starting` ·
  `showing{code, shownAt}` · `comparing{code, card, sas}` · `linked{code, card,
  granted}` · `refused{reason}` · `expired`; events `code-ready`, `opened`,
  `tick{now}`, `message{text}`, `closed{code}`; effects `new-code`,
  `open-mailbox{url}`, `close-mailbox`. Rules: rotate at `now - shownAt ≥ 60 s`
  in `showing` only; a card → `comparing` (rotation stops); a later card
  replaces it; `granted` for another key → ignored; an unopenable message →
  ignored (counted); leg closed in `showing` → rotate, in `comparing` → `expired`;
  `now - createdAt ≥ WEB_MAILBOX_TTL_MS` in `comparing` → `expired`.
- `browserSasOf(code, card)` → `formatPairingSas(webSas(...))`.

**5. Phone (pure modules decide, the screen renders — AGENTS §7).**
- `apps/mobile/src/web-mailbox-send.ts` (new): `cardMessageOf(computer)`,
  `outcomeMessageOf(computer, params, result)`, `relayAddressesOf(addresses)`
  (relay + `wss:` only), `cardPlan(view, sent)` (send when the resolved
  computer differs from the one last delivered), and
  `depositWebMailbox({fetch, relayUrl, payload, message, rng})` → `delivered` |
  `gone` (404/410) | `full` (429) | `failed` (network/other). The request carries
  `rv` in the path and the sealed text as the body — never `s`.
- `web-grant-sheet.ts`: `SheetComputer.relayAddresses`; `SheetInput.mailbox:
  "sending" | "delivered" | "gone" | "failed"`; Connect disabled, with the
  reason visible (empty-action rule), when the computer has no relay address
  ("<computer> has no relay address, and a browser can only reach it through
  one."), while sending ("Sending the code to the browser…"), on `gone` ("The
  browser's code changed or expired. Scan it again."), on `failed` ("Couldn't
  reach the browser. Check your connection and scan again.").
- `web-grant-flow.ts`: after a `granted` result a `delivering` step; `delivered`
  → `granted`; `undelivered` → `failed` with "The browser didn't get the answer,
  so the access was withdrawn. Scan again." (the screen revokes).
- `ConnectBrowserScreen.tsx`: props `deposit(payload, message)` and
  `revoke(computerId, grantId)`; effects driven by `cardPlan` / the flow.
  `App.tsx`: `deposit` = `depositWebMailbox` with global `fetch` and
  `WEB_MAILBOX_RELAY_URL`; `revoke` = `CLIENTS.get(id)?.webRevoke`;
  `sheetComputers()` fills `relayAddresses`.

#### Orchestrator decisions

Each the recommended option; none weakens a §7 trust rule.
1. **A QR secret `s` keys the seal (HPKE PSK mode), not Base mode.** With Base
   mode anyone who knows `Bx` (it is in the QR) — including the relay, which
   sees every `rv` — could seal a card and a `granted` message, so a relay could
   walk a browser to ITS daemon without any phone. With `s` (never sent to the
   relay) the relay can neither read nor forge; only someone who saw the QR can,
   which is the QRLjacking class the owner accepted (Q3). Alternative (Base mode
   + SAS only): rejected, the browser cannot tell a forged `granted`.
2. **Receiver first, forward only — the relay stores no message.** The browser
   opens `/w/<rv>` before the QR is shown; a deposit is delivered at once to the
   live receiver or refused. "Single-use" = one receiver EVER per `rv`, at most
   `WEB_MAILBOX_MAX_DEPOSITS` deliveries, spent at the receiver's close, gone
   at expiry. Alternative (store-and-fetch): more relay state and a retrievable
   blob for nothing — the browser is always there first. Rejected.
3. **Least privilege in the card.** Before the person confirms, the browser
   gets only `computerKey` + `computerPqId` (what the SAS needs). Relay
   addresses, session, computer name and project label ride the `granted`
   outcome, and only relay addresses ever (no LAN address reaches a browser).
4. **The mailbox is on the official relay** (`WEB_MAILBOX_RELAY_URL`), never on
   a host the QR names: an untrusted page cannot steer the phone's request. A
   self-hosted relay for the web client is later work (a `w=` param would be
   free: unknown params are ignored).
   *Owner 2026-12-15 (unowned-decisions audit #14):* kept as is for now. The web
   client is available only through the official relay; a user on a self-hosted
   relay cannot use it. Not reopened until the owner says so.
5. **A `granted` the browser did not receive is revoked by the phone** — fail
   closed, no orphan grant (it would otherwise live until the 30 min idle expiry).
6. **One padded size for every message** (2048 B plaintext): the relay cannot
   tell a card from an outcome, and the exact-length check is the size cap.
7. **HTTP `POST` for the deposit**, text body: React Native's `fetch` sends a
   string body reliably; the relay checks it without decoding it.

### Files

Dependency order:
1. `packages/protocol/src/web-payload.ts` (`s`), `packages/protocol/src/web-mailbox.ts`
   (new), `packages/protocol/src/index.ts` (exports).
2. `packages/transport/src/push-seal.ts` (PSK mode), `packages/transport/src/web-mailbox-seal.ts`
   (new), `packages/transport/src/noise-channel.ts` (re-export).
3. `apps/relay/src/relay-core.ts` (limits + exported windows),
   `apps/relay/src/mailbox-core.ts` (new), `apps/relay/src/server.ts`,
   `apps/relay/deploy/Caddyfile.relay`.
4. `packages/client/src/web-link.ts` (new), `packages/client/package.json` (subpath).
5. `apps/mobile/src/web-mailbox-send.ts` (new), `apps/mobile/src/web-grant-sheet.ts`,
   `apps/mobile/src/web-grant-flow.ts`, `apps/mobile/src/screens/ConnectBrowserScreen.tsx`,
   `apps/mobile/App.tsx`.
6. Tests below; existing tests that build a fake QR (`formatWebPayload`) gain `secret`.

### Failure modes

| Case | Convergence |
|---|---|
| Second receiver on a live `rv` (replay / second fetch) | Closed `4409 taken`; the first is untouched. Test. |
| Receiver on a spent `rv` (before expiry) | Closed `4409`. Test. |
| Deposit with no live receiver / after its close | `404` / `410`; phone: "scan again", Connect disabled. Test. |
| Deposit past `WEB_MAILBOX_MAX_DEPOSITS` | The last one closes the receiver (1000); any further → `410`. Test. |
| Oversize / undersize / chunked / non-b64url body | `413` / `413` / `411` / `400`; nothing reaches the receiver. Body > 16 KiB stopped by Bun. Test. |
| `rv` expired | Sweep closes the receiver `4410`, entry dropped; a deposit → `404`. Browser in `showing` rotates, in `comparing` → `expired`. Test. |
| A reopened `rv` after expiry | A new, empty mailbox: harmless — everything sealed needs `s` + `Bx`'s private key, rotated with the QR. Documented, tested as "new mailbox". |
| Relay reads / logs plaintext | Impossible by construction (no byte API in the core; opaque forward); asserted on the forwarded bytes, logs and core snapshot. |
| Relay forges a card or `granted` | Fails the AEAD (no `s`); the browser ignores it. Test. |
| QR viewer injects a card (QRLjacking class) | Browser SAS ≠ the phone's pinned SAS → person declines; a `granted` for a key other than the shown card is ignored. Accepted residual (Q3). |
| Person switches computer in the sheet | New card deposited; Connect re-gated on its delivery; browser replaces SAS. |
| Browser tab gone before `granted` lands | Deposit `410` → phone revokes the fresh grant, says so. Test. |
| Revoke itself fails (link dropped) | Sentence says the access may still be listed; the grant dies at its 30 min idle expiry (S2). |
| Relay restart | All legs drop; browsers rotate; the phone's deposit `404` → scan again. |
| Flood of opens / deposits | Per-IP minute windows, per-IP live cap, global cap, bounded tracked IPs → `4429` / `429`; budgets as for any leg. Test. |
| Clock: background tab throttles timers | The 60 s rotation may fire late (harmless); the relay's TTL is the authority. |
| Old phone (S3 build) scans an S4 QR | Parses (ignores `s`), sends no card; the browser rotates. Pre-public. |

### Tests

Red first: the server route test and the mailbox-core tests fail on current
`main` on their assertions (route `notfound`, no deposit path); each
bound below is also confirmed by mutation (§9) and the mutation recorded in
Execution.
- `apps/relay/test/mailbox-core.test.ts` (pure, injected clock): taken / spent /
  unknown / last-delivery / sweep-at-TTL (59 999 ms live, 180 000 ms gone) /
  rate / per-IP cap / global cap / reopen-after-expiry = new mailbox. Mutations:
  drop the spent check → second-receiver test fails; skip the sweep → expiry test fails.
- `apps/relay/test/server-mailbox.test.ts` (real relay on port 0, the
  `server.test.ts:26-48` harness): routing table (`/w/<22>` yes; 21/23 chars,
  `/w/<22>/x` no); happy path with a REAL `sealWebMailbox` card carrying a
  marker in `computerName` of a `granted` message: the receiver's frame ===
  the posted text, the marker is absent from it, from every log line and from
  the core snapshot, and present after `openWebMailbox` with `Bx` + `s`
  (non-vacuity); second receiver `4409`; deposit after close `410`; size cases
  `413/411/400`; expiry with `mailboxTtlMs` shortened (poll with a throwing
  timeout, never a fixed sleep); a receiver's own frame → 1003; `PUT` 405.
  Mutation: forward the length-check-failed body anyway → oversize test fails.
- `apps/relay/test/deploy.test.ts`: the Caddy regex admits `/w/<22>` and 404s
  `/w/<21>`.
- `packages/transport/test/push-seal.test.ts`: PSK-mode RFC 9180 A.2.2 vector
  (X25519 / HKDF-SHA256 / ChaCha20-Poly1305, sequence 0) into
  `test/vectors/`, values copied from the RFC text with the source named;
  existing AuthPSK vectors unchanged. Mutation: mode byte 0x03 → vector fails.
- `packages/transport/test/web-mailbox-seal.test.ts`: round trip; wrong `s` /
  wrong `rv` / wrong `Bx` → `bad-tag`; every message (smallest card, worst-case
  `granted` with 2 × 512-char relays) seals to exactly `WEB_MAILBOX_SEALED_CHARS`;
  2047 B JSON throws.
- `packages/protocol/test/web-mailbox.test.ts` + `web-payload.test.ts`: URL
  builders (`wss→https`, loopback `ws→http`, refusals), schema caps and the
  `relays` filter, `s` parse/format and the `secret` refusal.
- `packages/client/test/web-link.test.ts`: rotation at exactly 60 000 ms
  (fresh `rv`, `s`, keys, QR each time), none in `comparing`; card → SAS equals
  a fixed vector shared with `apps/mobile/test` (`sasOf` over the same inputs —
  the byte-agreement proof); replace-card; foreign-key `granted` ignored; junk
  ignored; close-in-showing rotates, close-in-comparing expires; TTL expiry.
- `apps/mobile/test/web-mailbox-send.test.ts` (injected `fetch`): status
  mapping; URL path carries `rv` only and neither URL nor body contains `s`'s
  base64url; the card has only the two keys; LAN/`ws:` addresses dropped;
  `cardPlan` re-sends on a computer switch only. Sheet tests: the four new
  disabled reasons. Flow tests: `granted` + `undelivered` → `failed` and the
  revoke effect.

Gate before done: `bun run check` (incl. `tsc -p apps/relay`), lint clean.

## Execution

*— claude-opus-5-5, 2026-12-09*

**Load-bearing check (re-run first): holds.** The Repro still prints
`route /w/<rv>: {"kind":"notfound"}`; the relay forwards data frames opaquely
(`server.ts` `relayFrame`/`forward`) and `push-seal.ts`'s key schedule takes a
PSK, so PSK mode needed only the mode byte and the single-DH Encap.

**As built, in the plan's order:**
1. Protocol — `web-payload.ts`: required `s` (32 B, refusal `secret`,
   `WEB_SECRET_BYTES`). `web-mailbox.ts` (new): the constants, `webMailboxUrls`,
   `isWebRendezvous`, the message schema and `parseWebMailboxMessage`.
2. Transport — `push-seal.ts`: `keySchedule(mode, …)`, `hpkePskSeal`/`hpkePskOpen`
   (mode 0x01). `web-mailbox-seal.ts` (new): `sealWebMailbox`/`openWebMailbox`,
   re-exported from `noise-channel.ts`.
3. Relay — `relay-core.ts`: five mailbox limits, `Window`/`chargeWindow`/
   `usedInWindow` exported. `mailbox-core.ts` (new, no byte parameter anywhere).
   `server.ts`: route `mailbox`, receiver role, `POST` deposit (411/413/400/
   404/410/429/204), 405/426, `maxRequestBodySize` 16 KiB, sweep → 4410, logs
   `mailbox-open|refused <reason>|deposit|expired`. `Caddyfile.relay`: `|w/[A-Za-z0-9_-]{22}`.
4. Client — `web-link.ts` (new; `@tentacle/client/web-link`): `newWebLinkCode`,
   `webLinkStart`/`webLinkStep`, `browserSasOf`.
5. Phone — `web-mailbox-send.ts` (new); `web-grant-sheet.ts` (`relayAddresses`,
   `mailbox`, four disabled reasons, `cardComputer`); `web-grant-flow.ts`
   (`delivering`, `outcome`, `revoked`); `ConnectBrowserScreen.tsx` (`deposit`,
   `revoke`; card per computer, outcome per `delivering`, revoke per undelivered
   grant, best-effort `refused`/`cancelled`); `App.tsx` wiring.
6. Fixtures gained `secret`: protocol, mobile flow/sheet, and
   `packages/daemon/test/device-accept-web-grant.test.ts` (the plan's Files list
   missed this one).

**Drift from the Implementation (and why):**
- **RFC 9180 A.2.2 vector not transcribed.** Fetching the RFC was denied in
  this sandbox, and no local copy exists. PSK mode is pinned instead against
  the independent reference `test/support/hpke-reference.ts`, extended to
  mode 1. Its key schedule is already pinned byte for byte by A.2.4, and only
  Encap's single DH is new. Follow-up (needs a person with web access): copy
  A.2.2 into `test/vectors/` and assert it.
- **The mailbox zod schemas are module-private**, and callers use
  `parseWebMailboxMessage`. `json-schema.ts` collects every exported `*Schema`,
  and exporting them broke the drift gate (`unrepresentable ZodEffects`). The
  plan's "not in the JSON-schema export" now holds by construction.
  `protocol.json` is unchanged.
- **The browser machine:** `opened` carries `now`. A leg that closes before it
  opened goes to `expired`, not a rotation, so a refused or unreachable relay
  cannot cause a reconnect loop. S5 offers "start again". `granted` before any
  card is ignored and counted.
- **The flow has a `revoked` event** and `REVOKE_FAILED_TEXT`, for the plan's
  "revoke itself fails" row, which had no step of its own.
- **The sheet exposes `cardComputer`.** It is resolved whatever the mailbox
  state is, because `target` only exists once Connect is enabled, and the
  delivery must run before that. A `full` (429) deposit shows the `failed`
  sentence.
- **Core:** an entry that expired before the next sweep is dropped at
  `open`/`deposit`, and its live receiver is still closed `4410` by the next
  sweep. "59 999 ms live" is read as TTL − 1 ms.
- **Changelog:** the plan said none. The orchestrator's brief asks for one
  fragment, so I wrote `changelog.d/web-relay-mailbox.added.md`.

**Red before green:**
- `apps/relay/test/deploy.test.ts` before the Caddy edit: `1 fail` on
  `Expected: true / Received: false` (`/w/<22>` not routed).
- `apps/relay/test/server-mailbox.test.ts` before the `server.ts` wiring: the
  route test fails `kind: notfound`, deposits get `Expected: 204 / Received: 404`,
  and receivers close `Expected: 4409 / Received: 1006`.

**Mutations** (`.tentacle/tmp/web-relay-mailbox/mutate.ts`: one literal edit,
run, always restore — each `restored`):

| Mutation | Result |
|---|---|
| PSK mode byte 0x01 → 0x03 | `1 fail` (PSK vs reference) |
| core: spent receiver not refused | `1 fail` (second receiver after close) |
| core: sweep drops nothing | `1 fail` (sweep at TTL) |
| server: skip the declared-length check | `1 fail` (size gate) |
| web-link: rotate at `> 60 s` | `1 fail` (exactly 60 000 ms) |
| web-link: foreign-key `granted` accepted | `1 fail` |
| flow: undelivered grant not revoked | `1 fail` |

**Tests run** (narrow, per slice):
- protocol: `packages/protocol/test` (whole dir, incl. the JSON-schema gate).
- transport: `push-seal` and `web-mailbox-seal`.
- client: `web-link`.
- relay: `apps/relay/test` (whole dir).
- daemon: `device-accept-web-grant`.
- Result: `748 pass 0 fail`, plus `apps/relay/test` `347 pass 0 fail`.
- mobile: `web-mailbox-send`, `web-grant-sheet` and `web-grant-flow` →
  `22 pass 0 fail`, run with `--tsconfig-override`. This worktree was installed
  without `@tentacle/mobile`, so `@tentacle/transport/noise` does not resolve
  from `apps/mobile`. The existing `web-grant-sheet.test.ts` fails the same way
  without the override.
- `tsc -p apps/relay` clean. A narrow `tsc` over the changed package and mobile
  `.ts` files is clean.
- Biome clean on every changed file.

**Unverified here:**
- `App.tsx` and `ConnectBrowserScreen.tsx` were not typechecked locally (no
  mobile `node_modules`). The gate's `tsc -p apps/mobile` covers them.
- No mobile e2e flow covers connect-a-browser (only `App.tsx` references it),
  so the simulator gate would not exercise this change. It was not run.
- Until the owner deploys this relay and Caddyfile, a phone built from this
  branch cannot Connect a browser. The live Caddy 404s `/w/<rv>`, so the
  phone shows "The browser's code changed or expired". That is inherent to
  shipping S4 before the deploy, and no released browser uses it yet (S5).

### Fix round 1

*— claude-opus-5-5, 2026-12-09*

**MEDIUM 1 — FIXED.** `packages/client/src/web-link.ts`: `opened` and
`closed` now carry `rv` (the leg's rendezvous). `webLinkStep` drops any
`opened`/`closed` whose `rv` is not the current code's (`currentRv`), before
it dispatches on the state. So the close of a leg that a rotation retired
cannot expire `starting{code}` or rotate away a fresh `showing`. A stale
`opened` cannot show the new QR early either. `message` events are left
unchanged: a retired leg's blob cannot open with the new code's keys, so it
is only counted as `ignored`.
- New tests in `web-link.test.ts`: "the retired leg's close/opened after a
  rotation does not touch the new leg" and "an old leg's close while comparing
  is ignored".
- Red on the old code: `2 fail` (the machine went to `expired`).
- Mutation (guard → `false`): `9 pass 2 fail`, restored.

**MEDIUM 2 — FIXED.** `apps/mobile/src/web-grant-sheet.ts`: `SheetInput.mailbox`
is now `SheetCardDelivery | undefined`, i.e. `{computerId, rv, status}`. The
pure view uses its status only when `computerId` is the resolved computer and
`rv` is the scanned payload's rendezvous. Otherwise, or when it is absent, the
view counts it as `sending`, so Connect stays disabled. A stale `delivered`
(from another computer, or from an earlier scan) can no longer enable Connect
in the render before the effect runs. `ConnectBrowserScreen.tsx` records the
delivery with the computer id and `encodeBase64Url(payload.rendezvous)`.
- New tests in `web-grant-sheet.test.ts`: "delivered for A, sheet resolved to
  B → disabled", with a control where delivered-for-B is enabled. Also
  "delivered for an earlier scan's code → disabled; a gone of another
  computer is not shown", and absent mailbox → `sending`.
- Red on the old code: `3 fail`, on assertions (`Expected: false / Received:
  true`).
- Mutations, each restored:
  - drop the `computerId` match → `10 pass 2 fail`;
  - drop the `rv` match → `11 pass 1 fail`.

**Tests (narrow):**
- `packages/client/test/web-link.test.ts` → `11 pass 0 fail`.
- mobile `web-grant-sheet`, `web-mailbox-send` and `web-grant-flow`
  (`--tsconfig-override`, as before) → `24 pass 0 fail`.
- Biome is clean on the 5 changed files.
- The narrow `tsc` shows no error in the changed files.
- `ConnectBrowserScreen.tsx` is not typechecked locally (no mobile
  `node_modules`); the gate's `tsc -p apps/mobile` covers it.
- No simulator e2e: no flow covers Connect-a-browser.

## Review

*— claude-opus-5-5, 2026-12-09* · fresh-context adversarial pass on `git diff main...HEAD` · **Verdict: REQUEST-CHANGES** (2 MEDIUM, no HIGH)

**Gate (touched files):** 14 test files, 216 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean (incl. `tsc -p apps/relay`). Full `bun run test` not re-run. No simulator e2e: no flow under `apps/mobile/e2e` covers the Connect-browser screen.

**Mutation (§9), each reverted, tree clean afterwards:**
- dropping `entry.spent` in `MailboxCore.deposit` → "the MAX-th delivery is the last" fails ✔
- dropping the foreign-key check in `stepComparing` → "granted for another key → ignored" fails ✔
- dropping the `mailbox === "sending"` gate in the sheet → the disabled-reasons test fails ✔
- dropping the relay's post-read `body.length` check → **survives**. It is defence in depth behind the exact `Content-Length` check, so this is not a finding.

**What holds ("the relay is not trusted"):** `MailboxCore` has no byte parameter. The server forwards the posted text unchanged, logs neither `rv` nor body, and stores nothing. PSK mode keyed by `s` stops the relay from forging (it gets `bad-tag`), and `aad = rv` pins a blob to its mailbox. Single use holds: one receiver ever, spent at close, expired entries closed `4410` by the sweep or lazily in `liveEntry`. Size holds: an exact `Content-Length` plus a 16 KiB `maxRequestBodySize`. Rates and caps hold: per-IP opens and deposits, 8 live receivers per IP, 10 000 entries globally. The receiver leg is pinged (`sendPings`), so the 60 s idle timeout does not spend a mailbox while the person is comparing. Least privilege holds: the card carries only key + fingerprint, and `relayAddressesOf` keeps only `wss:` relay addresses. The privacy scan of the diff found nothing.

**MEDIUM 1 — `packages/client/src/web-link.ts:186-230` (`stepStarting`/`stepShowing`): a `closed` event carries no leg identity, so the close of the leg the machine itself retired is read as the new leg failing.** Scenario: in `showing`, `tick` at 60 s → effects `close-mailbox` (old leg) + `new-code`; `code-ready` → `starting{code}`. The obvious S5 wiring (`ws.onclose = e => dispatch({kind:"closed", code: e.code})`) then delivers the OLD socket's close. In `starting{code}` that becomes `expired`, so every 60 s rotation ends the page. If the new leg opened first, the state is `showing` and `rotate(false)` throws away a fresh QR. This pure module is S5's contract, and its tests pin `closed` without any identity (`web-link.test.ts:195-207`). Fix: carry the leg (`closed{rv}` / `opened{rv}`) and ignore events whose `rv` is not `state.code.rv`, plus a test for an old-leg close after rotation.

**MEDIUM 2 — `apps/mobile/src/screens/ConnectBrowserScreen.tsx:109-141` + `web-grant-sheet.ts:177-180`: the card's delivery state is not keyed to a computer, so a stale `delivered` enables Connect for a computer whose card was never sent.** Scenario: A's card is `delivered`, and the person switches to B. The render with `choices` = B computes `target = B`, enabled, because `mailbox` is still `"delivered"`. `setMailbox("sending")` only runs in the passive effect after that commit. A Connect pressed in that window grants B, and the `granted` for B is posted: the relay answers 204, but the browser (showing A's card) ignores it (`web-link.ts:273-278`). The phone then says "granted", the browser never links, and an orphan grant lives until its idle expiry. This breaks decision 5, and the gate depends on effect timing instead of the pure view (§7 "logic lives in pure modules"). A new scan inherits the previous scan's `"delivered"` the same way. Fix: pass `mailbox: {computerId, status}` (or `deliveredFor`) into `webGrantSheetView`, and enable Connect only when it equals the resolved computer's id. Add a sheet test: delivered for A, view for B → disabled.

**Not raised (noted):** `WEB_MAILBOX_MAX_DEPOSITS = 4` counts cards, so 3 switches make the 4th card the `last` delivery, which closes the receiver. The phone still shows `delivered` and then revokes after the `granted` gets 410. This fails closed with an honest sentence.

**Implementer behaviour:** the plan was followed closely and the trust-relevant bounds are tested with real seals. Both gaps sit where the pure state machines meet their (future or effect-driven) wiring.

### Round 2

*— claude-opus-5-5, 2026-12-09* · on `git diff HEAD~1` (7df1e5d4) · **Verdict: PASS**

- **MEDIUM 1 fixed.** `opened`/`closed` now carry `rv`, and `webLinkStep` ignores an event whose `rv` is not the current code's (`web-link.ts:174-177`, `currentRv`). Mutation: neutralising the guard makes "the retired leg's close/opened after a rotation" and "an old leg's close while comparing is ignored" fail. Reverted.
- **MEDIUM 2 fixed.** The delivery is now `SheetCardDelivery {computerId, rv, status}`, and `webGrantSheetView` counts its status only when both match the resolved computer and the scanned code; otherwise it reads as `sending` (`web-grant-sheet.ts:184-190`). The screen stamps both on every deposit. Mutation: dropping the `computerId`/`rv` match makes both tests in "a delivery counts only for its computer and its scanned code" fail. Reverted.
- **Regressions:** none found. With no code yet, `starting` has no `rv`, so leg events are ignored there, which is correct (no leg exists). The final states are unchanged. The four mobile/client test files touched by this diff: 35 pass / 0 fail. `bun run lint` is clean; `bun run typecheck` is clean. The tree was clean after the reverts.
