# eval/web-client — chat with tentacle from any browser, phone-approved

> **Status:** context · review (eval — no code)
> **Branch:** none — an `eval` is committed directly to `main` (AGENTS §10)
> **Type:** eval · **Size:** L (to split — S0..S6 below) · **Blast:** load-bearing · **Suited:** opus (every code slice that touches the daemon/protocol: strong model + fresh-context Review)
> **Changelog:** none (an eval ships nothing; each promoted slice names its own fragment)

## Context

*— claude-opus-5-5, 2026-12-08*

### The request

Owner, 2026-12-08 (verbatim): «implementiamo la possibilità di chattare con
tentacle anche da webapp scannerizzando il codice o permettendo al mobile che
aveva già trustato la cartella di fare da autenticatore sul qr esposto dalla
webapp … così dovunque io sia con accesso ad un browser posso continuare a
lavorare sulla mia sessione tentacle».

Two authentication paths are on the table:

- **(A)** the browser enrols like the phone: it scans (or the user pastes) the
  `tentacle pair` QR.
- **(B)** WhatsApp-Web style: the web app shows a QR with its own ephemeral
  public key, the **already-paired** phone scans it, and the browser is
  authorised for that project's daemon.

### The question being decided

Can a browser become a tentacle client without breaking an AGENTS §7 invariant,
and if so: which auth path, what a browser grant may do and for how long,
where its keys live, who serves its JavaScript, how it reaches the daemon, how
much of `apps/mobile` it reuses, and what the smallest useful first slice is.

### What the code says today (verified, 2026-12-08)

**Pairing (path A's machinery).**
- The QR is `tentacle://pair?v=3&k=<computer X25519>&q=<ML-DSA fp>&n=<name>&c=<code>&a=<relay addr>…`
  (`packages/protocol/src/pairing.ts:5`). It is "a LINK, never a credential":
  the one-time code is only half, "the host still confirms" (`pairing.ts:7-9`).
- The host confirmation is a terminal `[y/N]` in `tentacle pair`; with no
  terminal the claim is declined (`packages/cli/src/pair.ts:129`, `:823`). Both
  ends show the 6-digit SAS over both hybrid identities
  (`packages/transport/src/pairing-sas.ts:1-20`, `:43-66`).
- A successful pairing writes a **permanent registry entry**: `PairedDevice`
  is `{id, name, publicKey, pairedAt, pqId, project}` — no scope, no expiry
  (`packages/daemon/src/device-store.ts:204-223`). It opens one project, with
  every method a device has.
- **The registry has ONE writer, the CLI, under a lock**; a `serve` daemon
  writes only `seen/`, a claim and its own record
  (`device-store.ts:8-11`). A daemon cannot add a device.

**The device route and the relay (transport for a browser).**
- The daemon's `/e2e` route needs no token and has **no Origin check**: "the
  Noise handshake authenticates, and an unregistered key gets at most a
  pairing-only connection, so a web page gains nothing by reaching here"
  (`packages/daemon/src/ws-server.ts:66-79`, `:414-417`). The plain route
  default-denies any browser `Origin` (`ws-server.ts:239-251`, the point
  `docs/feat/client-reattach-frontends.md:337` relies on) — the web client
  never uses the plain route.
- The relay's phone leg is `/d/<id>/e2e`, "any Origin: the relay authorises
  nobody"; "the relay is not trusted … all this service can ever hand anyone
  is a socket" (`apps/relay/src/server.ts:11`, `:17-20`). Default relay:
  `wss://relay.tentacle.so` (`packages/protocol/src/relay.ts:47`). The relay
  id is self-certifying (`packages/transport/src/relay-id.ts:1-20`).
- So **a browser `WebSocket` can already reach a daemon** through the relay; the
  missing pieces are an identity and an authorisation, not a transport.

**The E2E channel.**
- One protocol: `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256`
  (`packages/transport/src/noise.ts:1-13`, `:25`). IK: the initiator must know
  the computer's static key **before** dialling. Message 1 carries the
  initiator's ML-DSA-65 public key + a signature over `h1`
  (`noise.ts:33-35`, `packages/transport/src/pq-identity.ts:1-10`), so **a
  browser needs both ML-KEM-768 and ML-DSA-65**.
- The classic half (X25519, ChaCha20-Poly1305, SHA-256, HMAC) is `@noble/*`
  on every end (`noise.ts:11-16`); the static X25519 key is passed as raw
  bytes (`packages/transport/src/noise-channel.ts:155`, `:222-239`).
- The PQ half is a seam with no implementation (`packages/transport/src/pq-native.ts:1-11`);
  backends today: `bun-boringssl | cryptokit | aws-lc | none`
  (`pq-native.ts:69-77`). The phone has **no software fallback — "noble is
  gone, P4"**; an unsupported phone is refused with `update-app`
  (`apps/mobile/src/pq-select.ts:8-13`, `:66-71`).
- The computer's backend `pq-bun.ts` already speaks the **WICG "Modern
  Algorithms" WebCrypto shape**: `generateKey("ML-KEM-768", false,
  ["encapsulateBits","decapsulateBits"])`, `encapsulateBits`,
  `decapsulateBits`, `importKey("raw-seed")`, `getPublicKey`
  (`packages/transport/src/pq-bun.ts:108`, `:130`, `:144`, `:151-176`). Its
  ML-DSA key is **seed-based** (exported `raw-seed`, `pq-bun.ts:151-158`); the
  phone's `PhoneSigner` is the handle-based precedent (`apps/mobile/src/pq-cryptokit.ts:68-88`).

**Authorisation inside the daemon.**
- `DeviceAuthority.authorize(key)` is the responder's gate; it re-stats the
  store on every message 1 (a revoke is honoured on the next handshake) and a
  1 s poll **closes** sockets of revoked devices
  (`packages/daemon/src/device-authority.ts:8-22`). Verdicts: `device` or
  `pairing` (`device-authority.ts:50-67`).
- `ConnectionPrincipal` = `token | device | pairing`
  (`packages/daemon/src/connection.ts:228-232`). The pattern for a restricted
  principal already exists: a `pairing` connection "may do exactly nothing
  else", gated "on the daemon's own side" (`connection.ts:492-501`).
- Asks: a pending ask waits for its **first answer**, from any attached client
  (`packages/daemon/src/hosted-session.ts:389`); `permission_request` is a
  **blocking** update (`packages/protocol/src/updates.ts:656`), sent mandatory
  only to a client that declared it (AGENTS §7).
- **Auto-accept on a `serve` daemon treats every turn of the session as
  "own"** (`hosted-session.ts:2105-2129`). Consequence: if a browser could
  start a turn on a session whose auto-accept is ON, the daemon would approve
  that turn's tool calls by itself — the browser would bypass the phone. Any
  design must close this (D1 below).
- The phone's own link drives the SAME `RemoteClient` ↔ `Connection` stack with
  a `PermissionBroker` built `holdUntilSet` — "never answered by the phone
  without a person, and never `allowAll`" (`apps/mobile/src/connection.ts:1-18`).

**The mobile app.**
- Expo 58, React Native 0.88, React 19 (`apps/mobile/package.json`).
  `react-native-web` is **not** a dependency.
- 252 of the 278 `apps/mobile/src/*.ts` modules import neither `react-native`
  nor any `expo*` package (`grep -L`, 2026-12-08): controllers and view-models
  (transcript, compose, session feed, markdown, …) are already pure — AGENTS
  §7 "logic lives in pure modules" paid off.
- Native coupling (import counts): `expo-secure-store` 10,
  `react-native-webview` 5, `expo-file-system` 9, `expo-notifications` 2,
  `expo-local-authentication`, `expo-screen-capture`, `expo-camera` 1 each,
  plus four in-repo native modules: `tentacle-pq`, `tentacle-speech`,
  `tentacle-preview`, `tentacle-clock` (`apps/mobile/modules/`).

**Browser PQ status (web, checked 2026-12-08).**
- The spec is the WICG "Modern Algorithms in the Web Cryptography API", a
  *Draft Community Group Report, 23 October 2026* — "an unofficial proposal";
  methods `encapsulateKey/encapsulateBits/decapsulateKey/decapsulateBits/getPublicKey/supports`
  ([wicg.github.io/webcrypto-modern-algos](https://wicg.github.io/webcrypto-modern-algos/)).
- **Chrome:** the Chrome 154 beta notes (2 Sep 2026) list ML-KEM-768/1024,
  ML-DSA-44/65/87, ChaCha20-Poly1305 and X-Wing under "Algorithm updates in
  WebCrypto" ([Chrome 154 beta](https://developer.chrome.com/blog/chrome-154-beta));
  an earlier origin trial ran across 151–154 per third-party reports. Whether it
  is on by default in **stable** was NOT verified here — check chromestatus
  before S1.
- **Safari/WebKit:** position "neutral", Apple: "We are looking at
  implementing ML-KEM, ML-DSA, and SHA-3" (8 Apr 2026) — planned, not shipped
  ([WebKit/standards-positions#641](https://github.com/WebKit/standards-positions/issues/641)).
- **Firefox:** no shipping confirmation found.
- Cloudflare Workers ship ML-KEM/ML-DSA behind a flag
  ([changelog](https://developers.cloudflare.com/changelog/post/2026-09-28-webcrypto-modern-algorithms/)) —
  a server runtime, irrelevant to the client but evidence the API shape is settling.

**Repro (capability missing, 2026-12-08):** there is no web frontend
(`ls apps/` → `apps-host mobile relay`), no `web` principal
(`connection.ts:228-232`), and no way for a daemon to admit a key that is not
in the CLI-written registry (`device-store.ts:8-11`, `device-authority.ts:50-67`).

---

### D1 — Threat model and grant scope

A browser on a borrowed or public machine is the **least trusted device**
tentacle will ever talk to: the machine may run a keylogger, a hostile
extension, or be left with the tab open. It is less trusted than the phone
(Secure Enclave, Face ID lock, `apps/mobile/src/secure-kv.ts`) and in the same
class as the pod — "whoever controls it controls it" (AGENTS §7, "a pod is not
trusted"). The rule that follows is the pod rule: **every effect is gated on
the trusted side** — the daemon enforces, the phone approves; the browser is
UX only.

| Axis | Options | Recommendation |
|---|---|---|
| Scope | (a) device-equivalent; (b) **one session, chat**; (c) one session, read-only; (d) whole project | **(b)**, with (c) selectable on the phone. One daemon (= one project, `device-store.ts:194-202`), one session the phone names. |
| Methods | allowlist vs denylist | **Allowlist** on a new `web` principal, enforced in `Connection` like the `pairing` gate (`connection.ts:492-501`). v1 allows: `initialize`, `session/open` (the granted id only — no create, `reopen`, `adopt`), `session/detach`, `session/snapshot`, `session/log`, `session/watch*`, `session/prompt`, `session/enqueue`, `session/unqueue`, `session/send_now`, `session/cancel`. Everything else is `Unauthorized`: `resolve_permission`, `answer_question`, `set_auto_accept`, `set_capability`, `update_settings`, `set_model`, `set_profile`, `hooks/trust`, `workflow_*save/approve`, `schedule_create`, `desktop_*`, `preview_*`, `blob/open`, `artifact/*`, `sensor/*`, `device/*`, `session/close/delete/release/clear/compact/rename/pin`. |
| Approvals | browser may approve / **phone only** | **Phone only** in v1. The web client declares no blocking updates, so asks reach it as display ("In attesa di approvazione sul telefono"); the daemon refuses `resolve_permission` from `web` regardless. |
| Auto-accept | inherit / **never for web turns** | A turn started by a `web` principal is **never "own"** for auto-accept: `autoAnswers` (`hosted-session.ts:2114-2129`) must see the turn's originator. Without this, a stolen tab + a session left on auto-accept = unapproved shell. Load-bearing; red test required. |
| Lifetime | session-only / idle / absolute | **Both:** absolute cap (default 8 h, phone may pick 1 h / 8 h / 24 h; daemon caps at 24 h) **and** idle expiry (30 min with no live connection). Grants live **in daemon memory** — a daemon restart ends them (fail closed, nothing to sweep). |
| Revocation | phone / TUI / CLI | All three, each through the daemon: phone «Browser collegati → Disconnetti», TUI `/devices`, `tentacle devices`. Revoking the issuing phone (`tentacle devices revoke`) revokes its grants. Effect: the authority closes the socket (the existing 1 s poll, `device-authority.ts:15-19`) and denies the next handshake. |

**What a stolen tab can do (residual risk, accepted):** until expiry or
revocation, read the granted session's transcript and send prompts into it.
It **cannot** approve a tool call, change auto-accept or any setting, open
another session or project, read files beyond what the transcript shows,
extend its grant, or mint another. Every tool effect still waits on the phone.
**What it can do that matters:** a prompt is model input — a hostile prompt can
ask the model to propose harmful tool calls, which the user then sees on the
phone. That is the same exposure as a typed prompt, and the phone shows each
ask's command (`apps/mobile/src/permission-sheet.ts`).

### D2 — Key storage and PQ in the browser

Keys the browser needs: an X25519 static key, an ML-DSA-65 signing key (both
pinned by the grant), and per-handshake ML-KEM-768 encapsulation.

| Option | Verdict |
|---|---|
| **W1: WebCrypto native** (Chrome/Edge with "Modern Algorithms") — a `pq-webcrypto` backend that is `pq-bun.ts` almost verbatim (same API shape, `pq-bun.ts:108-176`), with the ML-DSA key generated **non-extractable** (`generateKey(ML-DSA-65, false, …)`) and signed by `CryptoKey` handle — a handle-based `PqSign` like `PhoneSigner`. | **Recommended for v1.** Native crypto first, no noble for PQ. |
| W2: noble (`@noble/post-quantum`) or a WASM aws-lc build, for Safari/Firefox. | **This IS the "strictly necessary" case** — today Safari and Firefox have no WebCrypto ML-KEM/ML-DSA (above). Deferred: an owner decision (Q1), not v1. If chosen, WASM aws-lc is preferred over noble (same implementation as the Android/iOS<26 phone, `pq-native.ts:1-11`). |
| W3: refuse unsupported browsers. | **v1 behaviour**, mirroring `selectPhoneKem`'s `update-app` (`pq-select.ts:8-13`): feature-detect once (`SubtleCrypto.supports` or a trial `generateKey`), refuse before showing a QR. |

**Storage:** v1 keeps every key **in tab memory only** (`CryptoKey` objects,
nothing in IndexedDB or `localStorage`): a reload or a closed tab = re-scan.
That is the right default for a borrowed machine. A later opt-in «Ricorda
questo browser» (S9) would store non-extractable `CryptoKey`s in IndexedDB —
structured-clone keeps them non-extractable — with a 7-day absolute cap.

**Honest limits:** non-extractable stops *exfiltration* of the key, not *use*:
script running in the page can sign as long as the tab lives — the grant's
scope (D1) is the real defence. The X25519 static key is raw bytes in JS today
(`noise-channel.ts:155`, noble `x25519`); making it non-extractable needs a DH
seam over WebCrypto `X25519.deriveBits` — not worth it while keys are
memory-only, listed as debt.

### D3 — The web-E2E problem: who serves the JavaScript

Whoever serves the JS can read every key and every message. Options:

| Option | Trust it adds | Verdict |
|---|---|---|
| **H1: static on a dedicated origin** (`app.tentacle.so`), strict CSP (`default-src 'self'; connect-src wss://relay.tentacle.so; script-src 'self'`; no third-party scripts, no analytics), SRI on every subresource, a reproducible build whose hash is published with each release. | The hosting account + its CDN + the release pipeline. SRI protects subresources, **not** the HTML entry point; a compromised host compromises every future web session. | **Recommended.** The residual trust is bounded by D1: a malicious bundle gets exactly what a stolen tab gets — never an approval, never a second session. |
| H2: served by the user's own daemon through the relay. | The relay terminates TLS for HTTP, so it would see and could rewrite the page — and the relay is explicitly untrusted (`server.ts:17-20`). Serving the bundle *over* the E2E channel needs a trusted bootstrap anyway (back to H1). | Rejected. |
| H3: installable PWA, version pinned by the service worker. | Trust-on-first-use of code; good on one's own machine. | Pointless on the target (a borrowed machine). Later, with S9. |
| H4: `tentacle web` serving the bundle on the laptop's LAN / localhost. | None beyond the laptop. | Only useful when you are AT the laptop — not the request. Out of scope. |

**Does H1 keep AGENTS §7's «gated on the laptop» true?** Yes, *because of D1,
not because of H1*: the gate is the daemon's allowlist + the phone's approval;
the browser and whatever served it are both on the untrusted side, like a pod.
What H1 cannot give is confidentiality of the granted session against a
compromised host — stated, accepted, and the reason a grant is one session and
short-lived.

### D4 — Path B protocol sketch

Path A as literally asked (browser scans `tentacle pair`) **does not serve the
request**: it needs the terminal `[y/N]` at the laptop (`pair.ts:129`, `:823`)
and yields a permanent, unscoped registry entry (`device-store.ts:204-223`) —
wrong presence, wrong scope, wrong lifetime. A laptop without a camera makes it
worse (paste only). **Recommendation: build path B only;** path A stays the
phone's enrolment.

Path B, step by step (the daemon, never the phone alone, issues the grant):

1. **Browser** (feature-detected, D2) generates in memory: X25519 static `Bx`,
   ML-DSA-65 key `Bq`, and a 128-bit rendezvous id `rv`. It opens a mailbox
   leg on the relay, `wss://relay.tentacle.so/w/<rv>` (new route, S4), and shows
   a QR, rotated every 60 s (new `rv`, new keys):
   `tentacle://web?v=1&k=<b64url Bx>&q=<b64url fp(Bq)>&r=<rv>&o=<origin>&n=<"Chrome su macOS">`.
2. **Phone** — only from its own in-app scanner, **never** from an OS deep link
   (a phishing page could otherwise fire the approval with one tap) — parses it
   and shows a confirm sheet (D7) naming: the claimed origin (with a red
   warning if it is not `app.tentacle.so`), the browser label, the project,
   the session it will open, the scope, the duration.
3. **Phone → mailbox:** it posts the *computer card* to `rv`, sealed to `Bx`
   (X25519 + ChaChaPoly, the primitives already in `noise.ts`): relay
   addresses, computer key, computer ML-DSA fp, session id, project label —
   the subset of the pairing payload the phone stored (`pairing.ts:5`), minus
   the code.
4. **SAS:** the browser computes a 6-digit code over (computer key, fp,
   `Bx`, fp(`Bq`)) with a NEW domain separator (`tentacle-web-sas/1`, same
   shape as `pairing-sas.ts`) and shows it; the phone computes it from the
   computer key it *pinned at pairing* and asks «Il browser mostra 482 913?».
   This defeats a relay that substitutes the card (the browser would compute a
   different code); it does **not** defeat QRLjacking (below).
5. **Phone → daemon:** on «Collega», the phone calls `device/web_grant
   {browserKey, browserPqId, label, origin, sessionId, scope, ttl, rv}` over
   its OWN E2E channel. The **daemon** decides: principal is `device`
   (`connection.ts:228-232`), that device's project is this daemon's, the
   session exists and is a daemon-hosted session, `ttl ≤ cap`, active grants
   `≤ 4` per device, `Bx` is not a registry key. It records the grant in
   memory, with the issuer's device id, and answers `{grantId, expiresAt}`.
6. **Browser dials** `/d/<relay id>/e2e` as an ordinary IK initiator with
   `Bx`/`Bq`. `DeviceAuthority.authorize` gains a third verdict, `web`, when
   the static key AND the ML-DSA fp match a live grant; the ML-DSA signature
   over `h1` (`noise.ts:33-35`) proves possession of `Bq`. The connection gets
   `principal: {kind: "web", grantId, sessionId, scope}`.

**Replay / phishing:**
- *Replay of an old QR:* the grant binds `Bx`+fp(`Bq`); only the tab holding
  those keys can use it. A replayed QR yields a grant for keys the attacker
  does not have. `rv` is single-use at the relay.
- *Stolen QR photo:* same — useless without the keys.
- *QRLjacking* (a phishing page relays the attacker's live QR and SAS to the
  victim, who approves the attacker's browser): **not fully preventable
  without proximity**; WhatsApp Web has the same hole. Mitigations, all v1:
  in-app scanner only; origin shown and warned on; 60 s QR rotation; least
  privilege (D1); a push to the phone on every first connect of a grant
  («Un browser si è collegato a ~/tentacle — Disconnetti»); one-tap revoke.
  Owner Q3 asks whether to add a proximity check later.
- *A paired-but-lost phone:* it can mint grants; revoking the phone revokes
  them (D1). The phone's own Face ID lock (`apps/mobile/src/lock-auth.ts`) is
  required before the confirm sheet.

**Protocol class:** `device/web_grant|web_revoke|web_grants` are new methods —
"fields and methods are free" (AGENTS §7 forward compatibility; an old daemon
answers `MethodNotFound`, the phone says «Aggiorna tentacle sul computer»). No
`PROTOCOL_VERSION` bump. The relay mailbox is an additive relay route (relay
protocol, deployed service — S4).

### D5 — Transport from a browser

- **WebSocket to the relay**, `/d/<id>/e2e`, through the existing
  `webSocketCarrierFactory` + `secureChannelFactory` + `RemoteClient` (the
  phone's exact stack, `apps/mobile/src/connection.ts:1-11`, `:19-31`). A
  browser `WebSocket` takes no headers — none are needed (no token on `/e2e`).
  One session path (AGENTS §7): no new client, only a carrier.
- **Origin:** keep the current rules. `/e2e` and the relay leg accept any
  Origin by design (`ws-server.ts:414-417`, `server.ts:11`); an Origin
  allowlist would add nothing (Noise authenticates; a non-browser forges
  Origin anyway). The plain route's default-deny stays (`ws-server.ts:239-251`).
- **Reconnect:** `RemoteClient` redials with a fresh handshake each time
  (`connection.ts:5-11`). Browser specifics: a background tab throttles timers,
  so the 15 s silence watchdog (`client-reattach-frontends.md`, failure table)
  can trip falsely — redial on `visibilitychange`, not in a hot loop. An
  expired/revoked grant answers an authenticated `denied` (`noise.ts:51-57`)
  → «Accesso scaduto» screen, **no** retry loop.
- **Persistence:** none in the browser — like `connect`, the daemon's log is
  the truth (AGENTS §7). Only `serve`-hosted sessions are reachable; a laptop
  TUI session must be handed over first (the session-owner hand-over, AGENTS
  §7), exactly as for the phone.

### D6 — UI reuse and slices

| Option | Verdict |
|---|---|
| U1: Expo web target of `apps/mobile` (`react-native-web` + `.web.ts` shims) | Rejected for v1: adds `react-native-web`, needs web shims for `tentacle-pq`, `expo-secure-store`, `react-native-webview`, notifications, speech, Live Activity, local-auth, and drags web concerns into the phone's build — the phone is the trusted device and should not share a bundle with the least trusted one. |
| **U2: new `apps/web`** (React 19 DOM, Vite), importing the pure modules of `apps/mobile/src` (transcript, session feed, compose state, markdown, tool summary, …) and `@tentacle/client` | **Recommended.** Reuses what is already pure (252/278 modules); DOM components are thin renderers (AGENTS §7). If a module the web needs imports RN, it is split, not shimmed. |

**Smallest useful first slice:** read + chat in ONE session, approvals on the
phone (S1–S5). Slice list:

| Slice | What | Size | Blast |
|---|---|---|---|
| S0 | This eval + an HTML mockup of D7 (`docs/MOCKUP-BRIEF.md`) | S | contained |
| S1 | `pq-webcrypto` backend (handle-based ML-DSA) + browser feature detect; a Chrome repro completing an E2E v4 handshake against a test daemon | M | cross-module (transport seam) |
| S2 | Daemon: in-memory grant store, `web` verdict in `DeviceAuthority`, `web` principal + method allowlist in `Connection`, web-started turns never auto-accepted, socket close on revoke/expiry | M | **load-bearing** |
| S3 | `device/web_grant|web_revoke|web_grants` (protocol + daemon + phone): scanner entry, confirm sheet, «Browser collegati» | M | **load-bearing** |
| S4 | Relay mailbox `/w/<rv>` (single-use, size- and time-capped, sealed card) + browser QR screen + web SAS | M | cross-module (relay deploy) |
| S5 | `apps/web`: one-session transcript + composer, "waiting on the phone" asks, expiry screen; H1 hosting (CSP, SRI, reproducible build) | L | cross-module |
| S6 | TUI `/devices` + `tentacle devices`: list and revoke web grants (via the daemon) | S | cross-module |
| later | S7 approvals in the browser (opt-in, each ask also confirmed on the phone?) · S8 Safari/Firefox PQ (native when shipped, or WASM — Q1) · S9 «Ricorda questo browser» (IndexedDB, PWA) · S10 read-only artifacts/files | — | — |

Order: S1 and S4 can run in parallel with S2 only as evals/spikes; code slices
go one at a time (AGENTS §10). S2 first among code: it is the security core and
testable alone (a fake grant + a fake initiator).

### D7 — What the user sees (Italian, to mock next)

**Browser — landing:** «Continua su tentacle da questo browser» · «Sul
telefono apri tentacle → Impostazioni → Collega un browser, e inquadra questo
codice.» · «Il codice si rinnova tra 0:42» · footer «Nessuna chiave resta su
questo computer quando chiudi la scheda.»

**Browser — unsupported:** «Questo browser non supporta ancora la crittografia
post-quantistica richiesta da tentacle. Usa Chrome o Edge aggiornati.»

**Browser — compare:** «Confronta il codice sul telefono: **482 913**» ·
«In attesa di conferma…»

**Phone — confirm sheet:** title «Collegare questo browser?» · «Indirizzo:
app.tentacle.so» (red if different: «Attenzione: questo codice non viene da
tentacle. Non continuare.») · «Browser: Chrome su macOS» · «Progetto:
~/tentacle» · «Sessione: Refactor del relay» · «Permessi: Chat — le
approvazioni restano sul telefono» (toggle «Solo lettura») · «Durata: 8 ore» ·
«Il browser mostra **482 913**?» · buttons «Collega» / «Annulla».

**Browser — session:** header «Refactor del relay · su MacBook di casa ·
scade tra 7 h 58 min» · banner «Le approvazioni arrivano sul telefono» ·
pending ask row «In attesa di approvazione sul telefono…» · menu
«Disconnetti questo browser».

**Browser — ended:** «Accesso scaduto» / «Questo browser è stato
disconnesso dal telefono.» · «Inquadra di nuovo il codice per continuare.»

**Phone — settings:** «Browser collegati» · row «Chrome su macOS · ~/tentacle
· scade alle 18:40» · «Disconnetti». Push: «Un browser si è collegato a
~/tentacle» with action «Disconnetti».

**TUI `/devices`:** a `browser` row: «browser · Chrome su macOS · via iPhone
di Gabriel · scade 18:40».

## Implementation

*(empty until promoted — AGENTS §10)*

## Execution

*(empty until promoted — AGENTS §10)*

## Review

*— claude-opus-5-5, 2026-12-08*

**Verdict: feasible without breaking an AGENTS §7 invariant, via path B only,
with the browser modelled as an untrusted client (the pod rule) and the
daemon as the only issuer and enforcer.**

What holds:
- Transport is free: the relay leg and the `/e2e` route already admit a
  browser socket and rely on Noise alone (`server.ts:11`, `ws-server.ts:414-417`).
- One session path holds: the browser drives `RemoteClient` over a new carrier
  only.
- The restricted-principal pattern exists (`connection.ts:492-501`), and the
  revoke-closes-socket machinery exists (`device-authority.ts:15-19`).
- `pq-bun.ts` already uses the browser API's shape, so W1 is a small backend.

What does NOT hold today, and must be designed in (not discovered later):
- **Auto-accept bypass:** on a `serve` daemon every turn is "own"
  (`hosted-session.ts:2107-2129`) — a web-started turn must be excluded, or a
  stolen tab runs tools unapproved. S2's mandatory red test.
- **Registry ownership:** a daemon cannot write the registry
  (`device-store.ts:8-11`); browser grants therefore live in a separate,
  daemon-owned, in-memory store — do not "just add a device".
- **Path A is the wrong shape** (terminal confirm, permanent full device).
- **Safari/Firefox** cannot run v1 without the noble/WASM exception (Q1).
- **QRLjacking** is mitigated, not solved (Q3).
- Chrome's stable default-on status for WebCrypto PQ was not verified (only
  the 154 beta notes) — re-check before S1.

Debt left deliberately: X25519 static key as JS bytes (memory-only keys make
it moot in v1); no browser approvals; no file/artifact access.

### Open questions for the owner

- **Q1** Safari/Firefox: wait for native WebCrypto PQ (v1 = Chrome/Edge only), or accept a WASM aws-lc / noble exception now?
- **Q2** Default grant: 8 h absolute + 30 min idle — and «Solo lettura» or «Chat» as the default scope?
- **Q3** QRLjacking: accept the mitigations, or require a proximity check later (e.g. the phone and the browser on the same network)?
- **Q4** May the browser ever approve tool calls (S7), or are approvals phone-only forever?
- **Q5** Hosting: `app.tentacle.so` on which provider, and is publishing a reproducible-build hash per release enough?

### Owner decisions (2026-12-08)

- **Q1 — browsers:** v1 is **Chrome/Edge only**, native WebCrypto ML-KEM/ML-DSA (W1). Safari/Firefox later (S8): WASM aws-lc preferred over noble, or native when shipped. Re-check Chrome stable default-on before S1.
- **Q2 — default grant:** **Chat** (Read-only selectable on the phone), **8 h** absolute (phone choice 1 / 8 / 24 h, daemon cap 24 h) **+ 30 min** idle; grants in daemon memory.
- **Q3 — QRLjacking:** the v1 mitigations are enough (in-app scanner, origin shown and warned, 60 s rotation, least privilege, SAS); a proximity check stays a later idea.
- **Q4 — approvals:** **phone only** in v1; S7 (browser approvals, opt-in) is decided after real use.
- **Q5 — hosting:** **H1 on our own server** (the same host as tentacle.so and the relay, Caddy), strict CSP + SRI + a reproducible-build hash published per release.

Next: S0 — the HTML mockup of D7.

*— claude-opus-5-5, 2026-12-08 (orchestrator, recording the owner's answers)*

### Owner decisions — mockups (2026-12-08, 14:46 and 18:16–18:17)

Mockups: `.tentacle/mockups/web-client` (round 1), `.tentacle/mockups/web-client-chat` (round 2).

- **Round 1:** phone **3A** (the confirm in ONE sheet), browser **4B**.
- **Round 2 — conversation layout:** variant **B** («lettura larga»: prose ≤ 720 px, tool groups / code / diff / tables / asks ≤ 1040 px, user bubbles on the right edge).
- **Asker line:** the same rule on phone, TUI and web — no line without sub-agents; with sub-agents «Asked by: main agent» / «Asked by: sub-agent <name>». Phone + TUI shipped separately as `feat/ask-asker-line` (merged `fc7d88bc`).
- **Language:** the web app is **English**, like the phone and the TUI (the Italian in the mockups was for review only). A full Italian translation, if ever, is its own task across all three.
- **Attachments:** **supported** — a slice of its own right after the first chat slice (photos/files from the browser over the same E2E channel and size caps as the phone; the daemon allows blob upload for a `web` principal). Until it lands the paperclip is visible but disabled, with an inline explanation (UI empty-action rule).
- **Origin renamed (owner 2026-12-09):** the web client lives on **`web.tentacle.so`**, not `app.tentacle.so` (one letter from `apps.tentacle.so`, the untrusted session-apps host — bad for the origin check on the phone sheet). `feat/web-origin-name`; `app.` stays only as a redirect.
- **Sidebar «Agents in this session»:** shown **only when there are sub-agents** (same rule as the asker line); without sub-agents the section is absent. (Owner 2026-12-09.)

*— claude-opus-5-5, 2026-12-09 (orchestrator, recording answers given 2026-12-08 that had not been written down)*
