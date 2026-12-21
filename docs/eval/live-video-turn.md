# eval/live-video-turn — the live window view fails on mobile data (4G)

> **Status:** context (eval — verdict to the owner)
> **Branch:** none — an `eval` is committed directly to `main` (AGENTS §10)
> **Size:** S–M if built (slices below; none is L) · **Blast:** cross-module (relay ops + mobile + sidecar; no §7 invariant moves) · **Suited:** Opus plans; Sonnet may execute slices 1–3; fresh-context Review for slice 4 (IPv6 touches what the Mac exposes)
> **Changelog:** decided per slice (slice 2 is user-visible: `changelog.d/live-video-turn.fixed.md`)

## Context

*— claude-opus-5-5, 2026-12-21*

**Symptom (owner, 2026-12-21 00:45, from the daemon log of his assistant `serve`).** The live view of a Mac
window ("Watch a window", `docs/feat/desktop-live-view-phone.md`) works when the phone is on Wi-Fi and
fails on 4G:

```
live summary session=… reason=ice-failed after=9.0s connected=no
```

The owner wants it on mobile data, soon («lavoriamoci subito»).

**The brief's premise is out of date: TURN is already in the code.** `feat/live-lv4`
(`docs/feat/live-lv4.md`, merged `7be86143`, 2026-12-05) built exactly the design this eval was asked to
propose, and the manual view reuses it:

| Piece | Where |
|---|---|
| Relay mints short-lived TURN REST credentials (`<expiry>:<relayId>`, HMAC-SHA1, TTL 600 s) only for a daemon whose control socket completed `hello` | `apps/relay/src/turn-credentials.ts:14,60-80`; `apps/relay/src/relay-core.ts:923-968`; `apps/relay/src/server.ts:872-897` |
| Feature-gated: no `"turn"` in `ready.features` unless the relay started with a TURN host + readable secret | `apps/relay/src/server.ts:355-364`; `apps/relay/src/main.ts:388-414` (`turn off: …` lines) |
| Per-id limits: 6 mints/min, 50 GB/UTC day reserved at mint (= 14 mints/day) | `apps/relay/src/relay-core.ts:116-124`; `docs/feat/live-lv4.md` Design |
| Secret is a systemd credential on the relay host, never in argv/repo | `apps/relay/deploy/relay.service.d/turn.conf` |
| Daemon asks the relay (`RelayLink.turn`), remembers one grant per lease/view while ≥ 60 s left | `packages/daemon/src/relay-link.ts:1076-1077`; `packages/tools/src/desktop.ts:2046-2105` |
| Device-only RPC `session/desktop_live_ice` | `packages/protocol/src/methods.ts:498,736`; `packages/daemon/src/connection.ts:913-918` |
| The manual view goes through the same `liveTarget` → same ICE path | `docs/feat/desktop-live-view-phone.md:71`; `packages/tools/src/desktop.ts:2063-2066` |
| Phone: asks ICE first (3 s bound), then `RTCPeerConnection({iceServers, iceTransportPolicy:"all"})`, gather 4 s, ICE bound 8 s with servers (2 s / 5 s without) | `apps/mobile/src/desktop-live-attempt.ts:14-18,232-262,400-410`; `apps/mobile/src/desktop-live-page.ts:12,17,183-187,252` |
| Mac sidecar: only our UDP URLs, `Configuration{ICEServers}`, UDP4 only, mDNS off; on a relayed pair HD falls back to the 6 Mbit/s ceiling | `native/media-sidecar/framing.go:155-185`; `native/media-sidecar/session.go:611-622,779-786` |
| Server side (coturn + Caddy layer4 on 443) | drafted as infra-repo scripts in the gitignored `.tentacle/tmp/live-lv4/infra-out/` (README + rollback); applying them was the orchestrator's step. **Whether they are applied and working today is not knowable from this repo.** |

So the question is no longer "how do we add TURN" but **"why does the TURN path we built not carry
the 4G case, and what do we add so the next failure explains itself"**.

**What the evidence does and does not say.** `after=9.0s` is measured from the daemon's stream start
(`packages/tools/src/desktop.ts:2200` `startedAt`) to the phone's stop. With servers the phone waits
8 s after the answer (`LIVE_ICE_TURN_MS`); without, 5 s (`LIVE_ICE_MS`) — but the answer itself can
take 0–4 s (sidecar gather ≤ 2 s, `session.go:36`, plus capture start), so 9.0 s is consistent with
both "no TURN offered" and "TURN offered but no pair worked". **It does not decide.** And no tracked
log line says which: the daemon logs nothing on `liveIce` (`turnStatus()` at `relay-link.ts:1076` has
no caller), the phone's report carries no candidate types (`desktop-live-page.ts:195-230`). Only the
sidecar writes `offer ice=<n> schemes=…` and `selected-pair local=… remote=…` to the helper's log
(`native/media-sidecar/diag.go:55-77`, `session.go:489`; `<configDir>/desktop/helper.log`,
`packages/cli/src/desktop-link.ts:294`).

**Candidate causes, in the order the cheapest checks eliminate them:**

1. **TURN not offered** — the relay was not started with TURN (scripts never applied, secret missing →
   `turn off: …`), or the daemon's relay link was down / not configured, or the day's budget was spent
   (`budget` would have said «relay limit reached» on the phone, so unlikely).
2. **TURN offered, server unreachable or misconfigured** — coturn down, DNS for the TURN name missing,
   UDP 3478 / the relay range closed at the host firewall, or Caddy's layer4 route to coturn broken
   (then TLS-443 fails too), or coturn's realm/secret not matching the relay's.
3. **TURN reachable, ICE still fails** — e.g. coturn denying the peer address, a credential/quota
   refusal (`486`, `docs/feat/live-lv4.md` Review round 2 nit), or the 8 s bound too short on a slow
   4G TLS allocation.

**Decision this eval serves:** what to do *now* (diagnose and fix the deployed path, plus a clear
message) and what to add (IPv6, a cellular bitrate cap), with the owner's server-side steps listed
— none performed here.

**Repro:** not reproducible from the agent's seat (needs the owner's phone on 4G and his deployed
relay). No spike was run: every question above that code can answer is answered by a `file:line`;
the rest needs the owner's logs (Owner step 0). A deterministic stand-in is proposed as a test
(slice 3).

## Implementation

*— claude-opus-5-5, 2026-12-21* — **proposal**, not approved (eval).

### Load-bearing assumption

**The LV4 code path is correct and the failure is in deployment or in an edge the code does not log.**
Supported, not proven: LV4's mint, gating, filtering and per-hop passthrough are unit-tested with
mutations (`docs/feat/live-lv4.md` Execution + two review rounds), and the manual view uses the same
`liveIce`/`liveStart` (above). Never proven: a relayed stream end to end — the LV4 owner check of
2026-12-06 hit `fix/desktop-window-bounds` (live video never started at all,
`docs/fix/desktop-window-bounds.md:12-37`), and the manual view's cellular check (step 9 of
`desktop-live-view-phone.md` *Live use*) is still open. **Owner step 0 decides it in ten minutes.**
If it shows `offer ice=1 schemes=stun,turn/udp` and a working server, the assumption is wrong and
slice 3 (relay-only loopback test) becomes the first code step.

### Preconditions

- **Media is end-to-end.** SDP, and so the DTLS fingerprints, ride the Noise-authenticated
  `session/desktop_live_start` (`packages/protocol/src/desktop.ts`, LV4 Preconditions); TURN forwards
  SRTP it cannot decrypt. TURN over TLS adds a TLS layer to the server only (Caddy terminates it), not
  to the media: the media is still DTLS-SRTP inside.
- **Only a paired device gets a credential**, through `requireDesktopDevice`
  (`connection.ts:913-918`); the relay mints only for a registered id (`relay-core.ts:923-946`).
  Credentials are short-lived (600 s) and derived, never stored; the long-lived secret exists only on
  the relay host. Nothing long-lived is in the app or the repo.
- **Live video exists only in `serve`** (never a pod/worker; `docs/feat/live-lv4.md` Preconditions),
  so no credential ever reaches a pod. §7 unaffected.
- **Additive wire.** Report payloads are strip schemas; a new optional field in the phone's
  `desktop_live_report` is dropped by an older daemon (§7 forward compatibility, `desktop.ts:449`
  pattern). No `PROTOCOL_VERSION` note needed for anything below.

### Design

**Answers to the brief, each against the code:**

| Question | Answer |
|---|---|
| Where ICE servers are configured | Phone: `desktop-live-page.ts:183-187` (only what the daemon returned; none ⇒ `iceServers: []`). Mac: `session.go:622` `Configuration{ICEServers: s.iceServers}`, filled from the ctrl `offer.ice` (`framing.go:158`) via Swift `HelperRequest.ice` (`Protocol.swift:108,232`). |
| How servers + credentials reach them | Already: relay `turn`/`turn-result` frames on the daemon's control socket → `session/desktop_live_ice` to the phone → `stream_start.ice` (UDP-only) to the helper. Additive, built. |
| Short-lived credentials | Already: TURN REST (`use-auth-secret`), 600 s, per paired id, for one view (grant keyed by lease/view id, `desktop.ts:2046-2056`). |
| Where TURN runs | Already chosen: **coturn** on the project's web host beside the relay; UDP 3478 + a 256-port relay range; **TURN over TLS on 443** through Caddy's layer4 listener wrapper (SNI → coturn on loopback; every other name falls through to the sites). Keep it: carriers and hotel Wi-Fi that block UDP still pass 443. **Not** pion/turn: `apps/relay` is Bun/TypeScript, so "embedded" would be a second Go daemon to build, secure and operate, for no gain over a packaged coturn. |
| Bandwidth / cost | A relayed stream is capped at **6 Mbit/s** (HD falls back on a relay pair, `session.go:779-786`; coturn `max-bps` 10 Mbit/s per allocation): ≤ **2.7 GB/h** each way at the ceiling; screen content (text, little motion) is usually far below it. The server pays it twice (in from the Mac, out to the phone); typical VPS plans bill only egress, with a large monthly allowance — **the binding cost is the phone's data plan**, hence slice 5. |
| Abuse limits | Built: 6 mints/min and 50 GB reserved/day per id (relay), `user-quota` 3, `max-bps`, `max-allocate-lifetime` 300 s, `total-quota` 64, `bps-capacity` 100 Mbit/s, `no-tcp-relay`, private/loopback peers denied (coturn, infra draft). Max session: a relayed stream ends ≤ ~15 min after its mint; the phone's one automatic restart re-mints (`desktop-live-view-phone.md:153`). **"Relay only to the two peers"** cannot be enforced per credential in coturn: a credential holder can relay UDP to any public address for ≤ 15 min at ≤ 10 Mbit/s. Accepted: the holder is a paired device of the owner, and the caps bound the worst case. |
| Privacy | The TURN server cannot see the picture (DTLS-SRTP keys never leave the two ends). It sees: both public IPs (the carrier's and the home's — the relay already sees both), times, byte counts, and the username (expiry + relay id, which the relay already knows). TLS-443 hides from the carrier that it is TURN. No third-party STUN/TURN anywhere (LV1 OD6 intent). |
| IPv6 | **Helps, cheaply, but is not the fix.** The sidecar gathers UDP4 only (`session.go:611`; deferred in `docs/feat/live-lv1b.md:197`). Mobile networks commonly give the phone a global IPv6 address and many home lines do too; with both, a direct v6 pair often works through stateful firewalls (both ends send, so the pinhole opens) — no TURN bytes, lower latency. **Not "tried first" as a separate step:** ICE already checks every pair in parallel and prefers host/direct pairs by priority, so adding UDP6 candidates is enough; TURN stays the guarantee when v6 is missing or filtered (unverified per carrier/router: measured in slice 4's live check). Privacy cost: the Mac's global v6 address reaches the paired phone over Noise (as its LAN v4 address already does); macOS uses temporary addresses. |

**Slices (in order):**

| # | Slice | Size · Blast | What |
|---|---|---|---|
| 0 | **Owner diagnosis (no code)** | — | The three checks under *Owner steps*. Classifies the failure into cause 1 / 2 / 3 above. |
| 1 | **Say which path was tried** | S · contained | Daemon: one line per ICE ask, `live ice session=<s8> turn=<on\|off\|budget\|throttled\|unavailable> servers=<n>` (pure builder in `desktop-live-log.ts`, closed vocabulary, never a URL/user/credential), and `relay turn=<on\|relay-no-turn>` once per relay `ready` (`turnStatus()` finally has a caller). Phone: the page's `diag` adds `lpair`/`rpair` = the nominated pair's candidate types (`host\|srflx\|prflx\|relay`) and `lgather` = which local types were gathered (e.g. `host,srflx,relay`), validated by `parseLiveMessage`, carried in the stop's report so the ONE `live summary` line has them even on failure (today `tick` starts only on `ontrack`, `desktop-live-page.ts:231-234`: the gather facts must be posted at offer time). Strip-schema optional fields. After this, a 4G failure log reads e.g. `turn=on … lgather=host` ⇒ the phone never reached TURN. |
| 2 | **A clear message on the phone** | S · contained | Per the attempt's `iceTurn` (`desktop-live-attempt.ts:207`): `off`/`unavailable` or no `desktopLiveIce` ⇒ «Works only on the same Wi-Fi as the computer for now» (no Retry promise); `on` + failed ⇒ «Couldn't reach the computer through the relay» + Retry; `budget` unchanged. Strings through `desktop-view-copy.ts` (owner rule: localisation table, English default). Interim value even before the server is fixed. |
| 3 | **Prove the relayed path without a network** | S–M · contained | Go test in `native/media-sidecar`: an in-process `pion/turn/v4` server (already in `go.mod:25`, indirect → direct, test-only) with a REST-style auth handler, the sidecar given that server's `turn:` URL, a pion offerer peer forced `ICETransportPolicyRelay` on loopback ⇒ connected + frames, and `selected-pair` says `relay`. Proves our `iceServersFrom` → pion → TURN auth with an `<expiry>:<id>` username works; red with the ice passthrough cut. |
| 4 | **IPv6 host candidates** | S · cross-module | Sidecar `SetNetworkTypes(UDP4, UDP6)`; the phone (WebKit) already gathers v6. Sidecar filter keeps `stun:`/`turn:` hosts as given. Fresh-context Review (what the Mac exposes). Live check: on 4G, `lpair=host` with a v6 pair when the home line has IPv6. |
| 5 | **Cellular bitrate cap** | S · cross-module | The phone knows it is on cellular (`expo-network`/NetInfo type): it asks `auto` capped at e.g. 2 Mbit/s (≈ 0.9 GB/h at the ceiling) and hides HD on cellular unless the owner opts in. Owner decision 4. |
| — | Infra fix (owner) | — | Whatever step 0 finds: apply/repair the drafted scripts on the host (README + rollback in `.tentacle/tmp/live-lv4/infra-out/`). |

ICE restart for streams longer than ~15 min stays debt (the one-shot automatic restart covers it,
`desktop-live-view-phone.md:153`).

### Files

Slice 1: `packages/tools/src/desktop-live-log.ts` (`liveIceLine`, `relayTurnLine`, report keys),
`packages/tools/src/desktop.ts` (`liveIce` logs), `packages/cli/src/serve.ts` (relay `ready` line),
`packages/protocol/src/desktop.ts` (optional `lpair`/`rpair`/`lgather` on the report),
`apps/mobile/src/desktop-live-page.ts` (gather/pair facts), `apps/mobile/src/desktop-live-attempt.ts`.
Slice 2: `apps/mobile/src/desktop-view-copy.ts`, `apps/mobile/src/desktop-live-attempt.ts` (`noPath`),
the view-model's status table. Slice 3: `native/media-sidecar/turn_relay_test.go`, `go.mod`.
Slice 4: `native/media-sidecar/session.go:611`. Slice 5: `apps/mobile/src/desktop-live-attempt.ts`,
the quality control view.

### Failure modes

| Case | Convergence |
|---|---|
| TURN down / not deployed | `turn=off`/`unavailable` logged; phone: «Works only on the same Wi-Fi as the computer for now»; LAN unchanged (host pairs). |
| TURN offered but unreachable (UDP and 443 blocked) | `lgather=host,srflx` (no `relay`) in the summary; «Couldn't reach the computer through the relay». |
| Budget spent | unchanged: «… relay limit reached» until UTC midnight. |
| Credential expires mid-view | ICE fails ≤ ~15 min after mint; one automatic restart re-mints. |
| IPv6 path flaps (4G re-addressing) | ICE `disconnected` → 5 s grace → `lost` → the one restart; TURN still there. |
| Older daemon / older phone | the new report fields are stripped (no line change); message falls back to today's «No direct path». |
| A hostile page value in a report | closed vocabulary validated in the app and the daemon (as today). |

### Tests

- Slice 1: `packages/tools/test/desktop-live-log.test.ts` — the ICE line for each `turn` state; no
  URL/username/credential ever in the line (mutation: log `servers` raw → red). Mobile: page message
  parse accepts only the closed types.
- Slice 2: `apps/mobile/test/desktop-view-model.test.ts` — each `iceTurn` → its text (mutation: map
  `off` to the generic text → red).
- Slice 3: the relay-only loopback Go test (red with `Configuration{}` instead of the servers).
- **Core journey** (AGENTS §8): *the owner, phone on 4G, opens «Watch a window» → picks a window →
  the Mac streams it through our TURN → the picture moves.* Gate part: extend
  `apps/mobile/test/desktop-view-phone-journey.test.ts` with a relay fake announcing `"turn"` and
  granting — assert the page config carries the `turns:`/`turn:` URLs, `stream_start.ice` carries
  only UDP URLs, and the log line says `turn=on`; and the no-TURN variant shows the interim text.
  Network part (cannot be in the gate): slice 3's loopback test plus the owner's live check
  (Wi-Fi off, 20 min, `live summary … connected=yes` with `lpair=relay` or a v6 `host`).
  Cross-cutting rules crossed: forward compatibility (optional report fields), single broker (no new
  ask), persistence (nothing about the view is written).

### Owner steps (none performed by the agent)

**Step 0 — diagnosis, on his own machines (no code):**

1. On the Mac, the sidecar line of the failed stream: `grep -E "sidecar\[[0-9]+\] (offer|selected-pair|ice|state)" <configDir>/desktop/helper.log | tail -20`.
   `offer ice=0 schemes=none` ⇒ TURN was not offered (cause 1). `offer ice=1 schemes=stun,turn/udp` ⇒ it was (cause 2/3).
2. On the project's web host: the relay's log for `turn on` / `turn off: <why>` at its last start and
   any `turn-minted` / `turn-refused` near 00:45; `systemctl status coturn`; coturn's log for that
   minute (`401`, `403`, `486`, `allocation`).
3. From any machine: the TURN name resolves to the host; UDP 3478 answers a STUN binding (any STUN
   client); 443 with that SNI reaches coturn (the infra draft's verify rows T1–T9).

**Decisions:**

1. **Fix the deployed TURN first (step 0 → infra), code second.** *Recommended.* The code exists; the
   likely gap is the server.
2. **Ship slices 1 + 2 now, together** (diagnostics + interim message), before or in parallel with
   the infra fix. *Recommended*: whatever step 0 finds, the next 4G failure must explain itself and
   the phone must say «same Wi-Fi only for now» instead of a bare «No direct path».
3. **Add IPv6 (slice 4).** *Recommended, after 1–2:* cheap, and often a direct path with no TURN bytes;
   accept that the Mac's v6 address reaches the paired phone.
4. **Cellular cap (slice 5): `auto` capped at 2 Mbit/s on cellular, HD hidden there.** *Recommended*
   (protects the phone's data plan; ≤ 0.9 GB/h).
5. **Keep coturn + Caddy layer4 on 443 + UDP 3478**; do not move to an embedded pion/turn.
   *Recommended* (already drafted, packaged, and 443 survives UDP-blocking networks).
6. **Keep the budget (14 mints/day per Mac) or raise it** in the infra env (relay + coturn together).
   *Recommended: keep* until the slice 1 log shows real use.

Server changes, DNS records and opening ports (3478/udp, the relay range/udp; 443 already open) are
the owner's or the orchestrator's, through the infra repo — not this repo.

## Execution

*(empty until the eval is promoted)*

## Review

*(verdict to the owner)*

### Step 0 — results (orchestrator, 2026-12-21 ~01:05, read-only)

- Mac helper log: every recent view offered `offer ice=1 schemes=stun,turn/udp` → TURN **was offered** (cause 1 ruled out). No `selected-pair` line for the failed 4G attempt.
- Project web host: `coturn` **active**, listening on 3478 UDP and TCP on the public address (and loopback); the nftables ruleset mentions the TURN ports (2 matches, not read further). No TLS listener (5349/443) — only `turn/udp` is offered, so a mobile network that blocks UDP 3478 has no fallback.
- coturn wrote nothing for 00:30–00:50 to the journal; its file log is from 2026-12-05 (pid differs from the running one): whether the 4G phone ever reached coturn is **unknown**.
- Next cheapest test (empirical, not more log reading): one real TURN allocation from outside the home network with credentials minted the same way the relay mints them, plus coturn verbose logging for that minute; then the same from the phone on 4G with the new «which path was tried» log line (slice 1).

### Step 0b — a real 4G try with a capture on the TURN host (orchestrator, 2026-12-21 01:07–01:10)

- Owner on 4G, «Watch a window» → Chrome, Retry once: `ice-failed after=9.1s` twice (01:08:49, 01:08:59); helper `offer ice=1 schemes=stun,turn/udp`, `ice state=checking` → `closed`.
- tcpdump on the TURN host for the whole window (`port 3478 or udp 49152-65535`, counts only): **0 packets to or from 3478** — neither the Mac nor the phone sent even one STUN/TURN packet to it. (The 823 high-port UDP packets are other traffic: no 3478 control traffic means no allocation.)
- The host itself works: from the Mac, a plain STUN Binding to `turn.tentacle.so:3478` UDP gets a success reply (0x0101). TCP 3478 is **refused** (nothing reachable there, despite `ss` showing a listener → a firewall rule), and there is no TLS path.
- DNS: `turn.tentacle.so` A → the web host; no AAAA.
- ⇒ The ICE servers are announced (`schemes=…`) but **never used by either peer**: a code bug in how the ICE server list reaches the sidecar's ICE agent and the phone's peer connection (or credentials missing → servers dropped), not an infrastructure outage. The TCP/TLS fallback is a second, separate gap.
