# feat/live-lv4 — live video off the home LAN (our own STUN/TURN beside the relay)

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated 2026-12-05)
> **Branch:** `feat/live-lv4`
> Type: feat · **Size:** M · **Blast:** cross-module · **Suited:** Opus plan/exec, fresh-context review (red-team: secret confinement, paired-only minting, no third-party ICE server)
> **Changelog:** none — experimental flag stays OFF, the owner tests first (owner decision, `docs/eval/desktop-live-video.md:603`).

## Context

*— claude-opus-5-5, 2026-12-05*

LV4 of `docs/eval/desktop-live-video.md` (§8 slices, `:562`): «TURN beside the relay:
relay-minted ephemeral credentials for registered ids, per-id byte budget, TLS 443». The owner
wants to watch the leased window from the phone **off the home LAN** (mobile data, another
Wi-Fi). Today that cannot work by construction: LV1 decided **OD6 «ICE host candidates only, no
public STUN, no mDNS; off-LAN → thumbnail with "no direct path" until LV4»**
(`docs/feat/live-lv1.md:291`), and the code does exactly that:

- the phone's receiver page builds `new RTCPeerConnection({ iceServers: [] })`
  (`apps/mobile/src/desktop-live-page.ts:111`);
- the pion sidecar builds `webrtc.Configuration{}`, UDP4 only, mDNS disabled
  (`native/media-sidecar/session.go:502-513`);
- the relay has no TURN and no UDP: features are only `["push", "liveactivity"]`
  (`packages/protocol/src/relay.ts:170`; eval fact `desktop-live-video.md:38`).

Off-LAN the phone therefore shows `⚠ No direct path` after the 5 s ICE bound and falls back to the
thumbnail poll (`apps/mobile/src/desktop-lease-view.ts:261,371-377`; `live-lv1d.md:99`).

Constraints (owner, 2026-12-05 brief + eval): the TURN server runs on **the relay host** (now
dedicated to tentacle), UDP 3478 + a relay port range, and **TURN over TLS on 443 through Caddy
layer4** (SNI routing; every other name unchanged; the Caddy build keeps its Hetzner DNS module). The
relay mints **short-lived** credentials only for **paired, registered** ids, with a **per-id byte
budget** in the relay's abuse-limit style; **the secret never leaves the relay host and never
reaches a pod**. Only OUR STUN/TURN ever (OD6's no-third-party intent holds), no mDNS from our side.
The «No direct path» thumbnail fallback stays for when TURN is unreachable. Flag OFF, no changelog.
Server changes are scripts in the private infra repo, applied by the orchestrator after review.

**Repro** (2026-12-05, this worktree, `feat/live-lv4` = `main` 20b6343a) — the capability is absent:

```
$ rg -n "iceServers|RELAY_FEATURES = |Configuration\{\}" apps/mobile/src/desktop-live-page.ts packages/protocol/src/relay.ts native/media-sidecar/session.go
native/media-sidecar/session.go:513:	pc, err := api.NewPeerConnection(webrtc.Configuration{})
packages/protocol/src/relay.ts:170:export const RELAY_FEATURES = ["push", "liveactivity"] as const;
apps/mobile/src/desktop-live-page.ts:111:  pc = new RTCPeerConnection({ iceServers: [] });
$ rg -n "stun:|turn:" -g '!**/node_modules/**' -g '!docs/**' -g '!*.md' .   # no ICE server URL anywhere in code
(only unrelated identifiers: pairing-flow "turn", tokens.css "-turn", PushTurn)
```

## Implementation

*— claude-opus-5-5, 2026-12-05* — **APPROVED** (orchestrator decisions, owner delegated; no choice weakens an AGENTS §7 trust rule — see the last paragraph of Preconditions).

### Load-bearing assumption

**The relay can mint for a registered id over the daemon's existing control socket, exactly as it
admits `push` today, without authenticating anyone.** A daemon's control socket is bound to the
self-certifying id after `hello` (`apps/relay/src/relay-core.ts:12-17`), the relay already answers
a `push` frame only from a socket that completed `hello` — «only a REGISTERED id may push»
(`relay-core.ts:695-703`), feature-gated in `ready.features` so an older relay never sees an unknown
frame (`packages/protocol/src/relay.ts:318-327,436-454`; announced in `apps/relay/src/server.ts:305-307`),
correlated by `n` and answered with a result frame, never a close (`relay.ts:315-318,422-430`). The
daemon side has the same pattern: refuse without a frame when the feature is absent, hold briefly
while reconnecting, never reject (`packages/daemon/src/relay-link.ts:181-197,281-299`). A `turn`
request/result pair is the same shape. **"Paired"** is enforced where pairing lives: the phone gets
the credential only from its daemon over the Noise session, through a device-only method
(`packages/daemon/src/connection.ts:701-707` `requireDesktopDevice`).

### Preconditions

- **Desktop live runs only in the host daemon, never a pod.** The desktop link and `liveVideo` are
  wired in `serve` only (`packages/cli/src/serve.ts:733`); a session without a desktop port (pod,
  worker) answers `gone` (`packages/daemon/src/hosted-session.ts:4950-4964`). The relay link also
  exists only in `serve` (`serve.ts:1384-1407`). So a TURN credential can only be requested by the
  user's own `serve`, handed to a paired device and to the helper/sidecar on the same Mac — never to
  a pod. The TURN **secret** never leaves the relay host at all (the relay mints; infra script
  generates it on the host).
- **Media stays end-to-end.** SDP (hence DTLS fingerprints) rides the Noise-authenticated
  `session/desktop_live_start` (`packages/protocol/src/desktop.ts:140-151`); TURN only forwards
  SRTP it cannot decrypt (eval verdict `desktop-live-video.md:436-441`).
- **The phone is the offerer and builds its offer before it talks to the daemon**: the page
  creates the PC, gathers (bound `LIVE_GATHER_MS` = 2 s), then posts the offer
  (`apps/mobile/src/desktop-live-page.ts:12,111,127-138`); the WebView HTML is built once per mount
  (`apps/mobile/src/screens/DesktopLiveView.tsx:29`). ⇒ ICE servers must reach the phone **before**
  the WebView mounts: a separate request precedes the offer.
- **The offer reaches pion through three hops** — TS `stream_start {token, offer}`
  (`packages/tools/src/desktop.ts:649-670`) → Swift `streamOffer` / `LiveStreams.start` /
  `Sidecar.start` writes ctrl `{"t":"offer","sdp"}` (`native/desktop-mac/Sources/TentacleDesktop/main.swift:191-197`,
  `Protocol.swift:47-56,81-82`, `Sidecar.swift:326-333`) → Go `ctrlIn{T,SDP}` with unknown members
  ignored (`native/media-sidecar/framing.go:128-133`). Each hop gains one optional `ice` member.
- **Answer timing budget.** Sidecar gathering is bounded at 2 s (`session.go:36,409-416`), Swift
  waits 6 s (`LiveStreams.swift:50-52`), TS 8 s (`packages/tools/src/desktop.ts:249`). Kept: the
  sidecar gets UDP-only servers (STUN + TURN/UDP to our host answer in ~1–2 RTT); no Mac-side
  timeout changes.
- **The relay's limit style**: one `RELAY_LIMITS` table, flag-overridable, fixed windows, bounded
  tracking maps whose eviction is a fairness reset, never a bypass (`relay-core.ts:38-104,1115-1130`);
  operator settings arrive as flags or `TENTACLE_RELAY_*` env, lenient (a bad value → the feature off
  with one line, never a crash loop) (`apps/relay/src/main.ts:151-200`; drop-in rationale
  `apps/relay/deploy/relay.service.d/apns.conf`).
- **Protocol**: payloads are strip schemas, new relay frames go in the three unions
  (`relay.ts:436-470`), new session methods in `methods.ts` (`:395,591-592` pattern).
- **§7 check (why no owner question).** Pod-not-trusted: unaffected (no pod path, above). Single
  broker: no new permission; the live view stays behind the person-granted lease. Model-on-laptop:
  untouched. Relay authorises nobody: minting is keyed by the self-certifying id like `push`; the
  relay still learns nothing it did not (it already sees both IPs). No choice here weakens a §7 rule.

### Design

**Server (infra repo, scripts in `.tentacle/tmp/live-lv4/infra-out/`, applied by the orchestrator).**
coturn (EPEL package) on the relay host: STUN + TURN on UDP 3478, relay range 49152–49407/udp,
`use-auth-secret` (REST HMAC), `no-tls`/`no-dtls`/`no-tcp-relay`/`no-cli`, private and loopback
peers denied (the relay listens on loopback), `user-quota` per credential, `max-bps` per allocation,
`max-allocate-lifetime=300`. Caddy rebuilt with the Hetzner DNS module **and** caddy-l4, used as a
**listener wrapper** in front of `tls` on the :443 server: a ClientHello for the TURN name is
terminated with Caddy's own certificate and proxied as TCP to coturn on loopback; every other
connection falls through on the same socket to the HTTP sites (so `{remote_host}`, and the relay's
per-client `X-Forwarded-For`, are unchanged). 3478/tcp stays closed publicly. The secret is generated
on the host, 0400 root, given to the relay as a systemd credential (tracked drop-in
`apps/relay/deploy/relay.service.d/turn.conf`: `LoadCredential=` + `Environment=…_SECRET_FILE=%d/turn-secret`
+ `EnvironmentFile=-/etc/tentacle-relay/turn.env`; **no `ExecStart=` change**, so it composes with
`apns.conf`). Every TURN number lives once in the infra repo's `env.turn.sh`, which writes both
coturn's config and the relay's `turn.env`, so the relay's reservation matches what coturn enforces.

**Relay (`apps/relay`).** Configured by `TENTACLE_RELAY_TURN_HOST`, `…_SECRET_FILE` (+ numbers;
flags `--turn-*` mirror them). Missing/invalid → `turn off: <why>` one line, feature not announced;
valid → `turn on`, `ready.features` gains `"turn"`. On a `{t:"turn", n}` frame:
`RelayCore.turn({socket, n})` decides — socket not registered → `rejected`; feature off →
`unavailable`; per-id `turnMintsPerMinutePerId` (6) → `throttled`; per-id UTC-day byte budget
`turnBytesPerDayPerId` (50 GB) minus a **reservation per mint** of
`(ttl + maxAllocateLifetime) × maxBps × userQuota` (600+300 s × 1.25 MB/s × 3 ≈ 3.4 GB) → `budget`
when it would exceed. The reservation is a worst-case ceiling, not a measurement: coturn's
`user-quota` and `max-bps` make it impossible for one credential to move more. Tracking map bounded
(`maxTrackedTurnIds` 4096, eviction = fresh window, as push ids). Accepted → `server.ts` mints with a
pure `turn-credentials.ts`: `username = "<unix expiry>:<relayId>"`,
`credential = base64(HMAC-SHA1(secret, username))`, `ttl` 600 s, `urls` built from the configured
host: `stun:<h>:3478`, `turn:<h>:3478?transport=udp`, `turns:<h>:443?transport=tcp`. Reply
`{t:"turn-result", n, status:"ok"|…, username?, credential?, ttl?, urls?}`. A refusal is a result,
never a close.

**Daemon.** `RelayLink.turn(): Promise<RelayTurnGrant | {refused: reason}>`, same contract as
`push`: no frame without `"turn"` in `ready.features` (`relay-no-turn`), held ≤ hold while
connecting, 5 s answer timeout → `unavailable`, never rejects; the result is validated
(`urls` only `stun:`/`turn:`/`turns:` schemes, ≤ 4, bounded strings, `ttl` 60–3600). `serve` passes
`turn: () => relayLink?.turn()` into the desktop toolset (a late-bound closure: the desktop link is
built before the relay link, `serve.ts:733` vs `:1384`). `packages/tools/src/desktop.ts` gains
`liveIce(sessionId, leaseId)`: flag off → `disabled`; no live lease → `gone`; no `turn` hook or a
refusal → `{ok:true, servers:[], turn:<reason>}`; a grant → remembered per session for that lease and
returned as `servers`. `liveStart` passes `ice` (the remembered grant, **UDP-only URLs**, if it has
≥ 60 s left) to `stream_start`. A grant is reused by every later `liveIce` on the same lease while it
has ≥ 60 s left, and a collapse (`liveStop`) keeps it (fix round 1): one mint per lease per ~9 min of
viewing, not per expand. Budget arithmetic, stated: 50 GB / 3.375 GB ⇒ **14 mints per id per UTC
day**; the phone asks on every expand (home LAN too), so this reuse is what keeps home use from
spending the off-LAN allowance.

**Wire (session).** New device-only method `session/desktop_live_ice {sessionId, leaseId}` →
`{ok, servers?: [{urls: string[], username?, credential?}], turn?: "on"|"off"|"budget"|"throttled"|"unavailable", reason?}`.
`connection.ts` gates it with `requireDesktopDevice` like `DesktopLiveStart`. Additive (an older
daemon → `MethodNotFound`, handled as no servers). Per the task rule «any wire change → protocol.d
note», `protocol.d/live-lv4.md` records the new method and the relay `turn`/`turn-result` frames
(the relay frames are feature-gated and need no `RELAY_PROTOCOL_VERSION` change).

**Helper + sidecar.** Swift `HelperRequest.ice` (array of `{urls, username, credential}`, ≤ 4,
strings ≤ 512 B; malformed → `bad_request`), forwarded by `LiveStreams.start(token:offer:ice:)` →
`Sidecar.start(offer:ice:)`; the ctrl frame carries `"ice"` **only when non-empty**, so the LV1 frame
is byte-identical without TURN. Go: `ctrlIn.Ice`, a pure `iceServersFrom([]iceIn) []webrtc.ICEServer`
that keeps only `stun:`/`turn:` URLs without `transport=tcp`, ≤ 4; `webrtc.Configuration{ICEServers: …}`.
UDP4-only and `MulticastDNSModeDisabled` unchanged (no mDNS from our side; OD6).

**Phone.** `desktop-lease-view.ts`: on entering `starting`, the attempt first calls
`desktopLiveIce(leaseId)` (`iceState: fetching → ready`), bounded 3 s; error, timeout, `MethodNotFound`
or `{ok:false}` ⇒ `servers: []` (exactly LV1 behaviour). `mount` becomes true only when `ready`;
`view.live.iceServers` carries them (validated by a pure `iceServersOf`: same scheme filter, never a
default). `liveReceiverHtml(iceServers)` embeds them as JSON (`<` escaped) in
`new RTCPeerConnection({ iceServers, iceTransportPolicy: "all" })` — host candidates keep the highest
ICE priority, so at home the pair stays host-host and TURN carries nothing; srflx/relay are used only
when host pairs fail. With servers present the page's gather bound is `LIVE_GATHER_TURN_MS` 4 s and
the ICE bound `LIVE_ICE_TURN_MS` 8 s (empty list: 2 s / 5 s, unchanged). Failure text unchanged
(`⚠ No direct path`); when the ice result said `budget` it reads `⚠ No direct path · relay limit
reached` (a refusal is never silent). No public STUN anywhere: the only URLs ever used are the ones
our relay returned.

#### Orchestrator decisions

| # | Decision (recommended option taken) | Why |
|---|---|---|
| OD4-1 | Mint on the **daemon's control socket** (`turn`/`turn-result`, feature `"turn"`), not a new HTTP endpoint | reuses the registered-id binding and push's refusal/hold/timeout contract; no new unauthenticated surface |
| OD4-2 | "Paired" = the phone gets credentials only from its daemon via a device-only `session/desktop_live_ice` | pairing is the daemon's knowledge; the relay never authenticates phones |
| OD4-3 | Separate ICE request **before** the offer (not a field on `desktop_live_start`) | the phone is the offerer and needs servers to gather (`desktop-live-page.ts:111-138`) |
| OD4-4 | Per-id byte budget = **worst-case reservation at mint**, enforced by coturn `user-quota` + `max-bps` + `max-allocate-lifetime` | real per-user byte counters from coturn are not verified; the ceiling is honest and needs no coturn→relay feedback |
| OD4-5 | TTL 600 s; `max-allocate-lifetime` 300 s; a relayed stream ends ≤ ~15 min after its mint («Connection lost», re-expand mints again) | matches the ≤ 10 min lease; ICE restart is debt |
| OD4-6 | Both ends get servers; phone: UDP + TLS-443; sidecar: UDP only | phone may sit behind a UDP-blocking Wi-Fi; the Mac is at home; relay↔relay covers CGNAT homes |
| OD4-7 | TLS termination in Caddy l4 **listener wrapper**, proxy to coturn TCP on loopback | keeps one Caddy cert path and the HTTP sites' real client IPs; coturn needs no cert |
| OD4-8 | No TURN-hostname check on the daemon (any `stun:`/`turn:`/`turns:` URL from our relay accepted) | the relay is ours and already sees both IPs; a host allowlist would hard-code infra names in tracked code |
| OD4-9 | `protocol.d/live-lv4.md` written (task rule), though the change is additive | brief: «any wire change → protocol.d note» |
| OD4-10 | Flag OFF, no changelog fragment | owner tests first |

### Files

Dependency order.

1. `packages/protocol/src/relay.ts` — `"turn"` in `RELAY_FEATURES`; `turnFrame {t:"turn", n}`,
   `turnResultFrame {t:"turn-result", n, status, username?, credential?, ttl?, urls?}`; added to the
   three unions. `packages/protocol/src/desktop.ts` — `DesktopLiveIce{Params,Result}Schema`,
   `DesktopIceServerSchema`. `packages/protocol/src/methods.ts` — `DesktopLiveIce: "session/desktop_live_ice"` + table row.
   `protocol.d/live-lv4.md` — the note.
2. `apps/relay/src/turn-credentials.ts` (NEW, pure) — username/credential/urls.
   `apps/relay/src/relay-core.ts` — `RELAY_LIMITS` + `turnMintsPerMinutePerId: 6`,
   `turnBytesPerDayPerId: 50e9`, `maxTrackedTurnIds: 4096`; `turn()` decision.
   `apps/relay/src/server.ts` — `turn` option, feature announce, `onTurn`.
   `apps/relay/src/main.ts` — `TENTACLE_RELAY_TURN_*` / `--turn-*` parse, secret file read, `turn on|off` line.
   `apps/relay/src/relay-counters.ts` — `turnMinted`, `turnRefused`.
   `apps/relay/deploy/relay.service.d/turn.conf` (NEW) + `apps/relay/test/deploy.test.ts` pin (no `ExecStart=`).
3. `packages/daemon/src/relay-link.ts` — `turn()`, `turnStatus()`.
   `packages/daemon/src/desktop-port.ts` — `liveIce`. `packages/daemon/src/hosted-session.ts` —
   `desktopLiveIce`. `packages/daemon/src/connection.ts` — the method case.
4. `packages/tools/src/desktop.ts` — `turn` option, `liveIce`, grant memo, `ice` on `stream_start`, `sidecarServers` (UDP-only filter).
5. `native/desktop-mac/Sources/TentacleDesktop/{Protocol,main,LiveStreams,Sidecar}.swift` — `ice` passthrough.
   `native/media-sidecar/{framing,session}.go` — `ctrlIn.Ice`, `iceServersFrom`, `Configuration{ICEServers}`.
6. `packages/client/src/{remote-client,remote-session}.ts` — `desktopLiveIce`.
7. `packages/cli/src/serve.ts` — `turn` closure into the desktop toolset.
8. `apps/mobile/src/desktop-lease-view.ts` (ice step, `iceServersOf`, TURN bounds, budget text),
   `apps/mobile/src/desktop-live-page.ts` (`liveReceiverHtml(iceServers)`, gather bound),
   `apps/mobile/src/screens/DesktopLiveView.tsx` (memo key = attempt, passes servers),
   `apps/mobile/src/session-screen-controller.ts` (`desktopLiveIce` in the method list).
9. Infra repo (NOT in this repo): `env.turn.sh` (new), `caddy/Caddyfile`, `scripts/02-caddy.sh`,
   `scripts/03-relay.sh`, `scripts/10-turn.sh` (new), `scripts/06-verify.sh`, `README-live-lv4.md`
   (apply order + ROLLBACK) — drafted in `.tentacle/tmp/live-lv4/infra-out/` (gitignored).

### Failure modes

| Case | Convergence |
|---|---|
| Relay without TURN configured / older relay | no `"turn"` in `ready` → `turn()` refuses without a frame → `servers: []` → LV1 behaviour (host only; off-LAN «No direct path») |
| Relay link down / reconnecting | held ≤ hold, then `unavailable` → `servers: []`; never blocks `liveStart` |
| Mint refused: throttled / budget | result frame, socket stays; phone gets `servers: []` + `turn` reason; budget → «No direct path · relay limit reached» |
| `turn-result` lost or malformed | 5 s timeout → `unavailable`; malformed result → dropped for that `n` (a bad VALUE is one refused mint, not a control close — as `push-result`'s loose status, `relay.ts:404-421`) |
| Older daemon (no `desktop_live_ice`) | phone sees `MethodNotFound` → `servers: []` |
| ICE fetch slow | 3 s bound on the phone → host-only attempt |
| TURN unreachable (UDP and 443 blocked, coturn down) | relay candidates absent; ICE 8 s → «No direct path», stop, thumbnail poll (unchanged fallback) |
| Credential expires mid-stream | coturn refuses the refresh; allocation dies ≤ 300 s later; ICE `failed` → «Connection lost»; a re-expand mints anew. ICE restart = debt |
| A grant held for a lease that ended | memo keyed by lease id and cleared with the stream/lease; `liveStart` for another lease never reuses it |
| Hostile/garbled URL in a grant | scheme filter at daemon, Swift bounds, Go filter, phone filter; never a default URL substituted |
| Relay restart | budget windows reset (in-memory, as every relay limit: a restart loses state by design, `relay-core.ts:383-386`); bounded by coturn's server-wide `total-quota`/`bps-capacity` |
| Many ids (abuse) | ids are self-certifying + `registeredPerIp`; per-id mint rate; coturn `total-quota` 64 and `bps-capacity` 100 Mbit/s cap the box |
| SSRF through TURN | coturn denies loopback/private/multicast peers; `no-tcp-relay` |
| Caddy l4 swallows HTTP | verify rows 1–6 must stay green after `02` (HTTP sites, relay `/healthz`, `/nope` 404); rollback = `Caddyfile.prev` + `caddy.prev` |
| Missing secret but drop-in present | `03-relay.sh` installs the drop-in only when the secret exists (absolute `LoadCredential` would fail the unit start) |

### Tests

Red first on `main` (each assertion on the property, not an import error), then green; mutations noted.

1. `apps/relay/test/turn-credentials.test.ts` — username `"<now+ttl>:<id>"`; credential equals a
   **fixed vector computed with `openssl dgst -sha1 -hmac <secret> -binary | base64`** and pasted
   into the test (never recomputed with the implementation's own call); urls exactly the three for
   the configured host, and **no URL outside it** (no `stun.l.google`, no default list).
2. `apps/relay/test/relay-core.test.ts` (existing `RelayCore` + injected `now`) — turn before `hello`
   → `rejected`; feature off → `unavailable`; 7th mint in a minute → `throttled`, next minute ok;
   reservation: with a budget of 2 reservations the 3rd mint → `budget`, next UTC day ok; tracking
   map eviction resets a window and never lets an id exceed (re-checked per mint). Mutation: drop the
   registered check → test 1 fails.
3. `apps/relay/test/server-turn.test.ts` (as `server-push.test.ts`) — `ready.features` has `"turn"`
   only when configured; a `turn` frame gets `turn-result` with the same `n`; refusal keeps the socket
   open; without TURN configured a `turn` frame is answered `unavailable` (never a close).
   `apps/relay/test/main.test.ts` — env parse: missing host or unreadable/short secret → `turn off`
   line, no crash. `deploy.test.ts` — `turn.conf` has `LoadCredential`, the `%d` env, no `ExecStart=`.
4. `packages/daemon/test/relay-link-turn.test.ts` (fake relay of `relay-link-push.test.ts`) — no
   frame without the feature; `n` correlation; timeout → `unavailable`; malformed urls dropped;
   teardown settles pending.
5. `packages/tools/test/desktop-live.test.ts` — `liveIce` returns the grant's servers; flag off →
   `disabled`; no hook → `servers: []`; `liveStart` sends `stream_start.ice` with **UDP URLs only**
   (no `turns:`), omits `ice` when no grant or < 60 s left; one mint per lease while ≥ 60 s left,
   kept across `liveStop` (fix round 1).
   `packages/daemon/test/desktop-live-rpc.test.ts` — `desktop_live_ice` refused for a non-device
   connection.
6. `native/media-sidecar/session_test.go` — `iceServersFrom` filter table (tcp/turns dropped, > 4
   truncated, non-stun/turn dropped); `parseCtrl` reads `ice`; existing loopback tests unchanged with
   no `ice`. `native/desktop-mac/Tests/*/{ProtocolTests,SidecarTests}.swift` — `ice` decoded/bounded;
   frame without `ice` byte-identical to LV1 when empty.
7. `apps/mobile/test/desktop-live-page.test.ts` — the page's PC config contains exactly the given
   servers; empty list → `iceServers: []` (LV1); a `</script>` inside a credential is escaped; gather
   bound 4 s only with servers. `apps/mobile/test/desktop-lease-view.test.ts` — ice fetched before
   `mount`; `MethodNotFound`/timeout/`ok:false` → mounts with `[]`; with servers the ICE timer is 8 s
   (fake `schedule`) and expiry → «No direct path» + one `desktopLiveStop` + thumbnail poll (the
   fallback); `budget` → «No direct path · relay limit reached»; stale attempt's ice result ignored.
   Mutation: mount before ice ready → the ordering test fails.
8. A repo-wide guard test (in `apps/mobile/test/desktop-live-page.test.ts`): no source file under
   `apps/mobile/src`, `packages/tools/src`, `native/media-sidecar` contains a `stun:`/`turn:` literal
   with a host (only our relay's runtime list is ever used).

**Live check the owner must do (ONE):** iPhone with Wi-Fi **off** (mobile data), the home Mac on the
home LAN, flag on: lease a window, expand → «● Live» within ~8 s and the picture moves. (Then at home
on Wi-Fi it still goes live — host path.) Optional evidence: Web Inspector → `getStats()` nominated
pair `candidateType` `relay`/`srflx`.

**Server-side verify (orchestrator, from the infra repo):** `DRY_RUN=1` on `02`, `03`, `10` first;
then `scripts/06-verify.sh` — HTTP rows unchanged + T1 (TLS SNI cert for the TURN name), T2 (no HTTP
answer for it), T3 (3478/tcp closed), T4 coturn active, T5 TURN/UDP allocate + relay and T6
TURN/TLS-443 through Caddy (`turnutils_uclient -W` with the host-held secret), T7 bad credential
refused, T8 relay logged `turn on`, T9 no SELinux denials.

## Execution

*— claude-opus-5-5, 2026-12-05*

**Load-bearing check (re-run, holds):** `RelayCore.push` refuses an unregistered socket via
`idOfControl` (`apps/relay/src/relay-core.ts`, push decision) and the daemon's `push()` refuses
without a frame when `ready.features` lacks the name, holds while connecting, times out to
`unavailable` (`packages/daemon/src/relay-link.ts` `push`/`sendFrameOf`/`holdPush`). `turn` reuses
that exact shape.

**As built (in order):**
1. Protocol — `relay.ts`: `"turn"` feature, `turn`/`turn-result` frames in the three unions,
   `RELAY_TURN_*` bounds. `desktop.ts`: `DesktopIceServerSchema`, `DesktopLiveIce{Params,Result}Schema`,
   `DESKTOP_LIVE_TURN_STATES`. `methods.ts`: `DesktopLiveIce`. `protocol.d/live-lv4.md`.
   `schema/protocol.json` regenerated (`bun run schema:export`). Test `protocol/test/desktop-live-ice.test.ts`
   + json-schema fixtures.
2. Relay — `turn-credentials.ts` (pure, `node:crypto` HMAC-SHA1), `RelayCore.turn()` + limits
   (`turnMintsPerMinutePerId` 6, `turnBytesPerDayPerId` 50e9, `maxTrackedTurnIds` 4096),
   `server.ts` `turn` option / feature / `onTurn` (+ limit flags `--max-turn-mints-per-minute`,
   `--max-turn-gb-per-day`), `main.ts` `--turn-*` / `TENTACLE_RELAY_TURN_*` + lenient `turnSetupOf`,
   counters `turnMinted`/`turnRefused`, `deploy/relay.service.d/turn.conf` (no `ExecStart=`).
3. Daemon — `RelayLink.turn()`/`turnStatus()` + pure `turnOutcomeOf`; hold 2 s, timeout 5 s;
   `DesktopPort.liveIce?` (optional), `HostedSession.desktopLiveIce`, `Connection` case gated by
   `requireDesktopDevice`.

4. Tools — `createDesktopToolset({turn})`, `liveIce` (grant memo per session+lease, reuse 120 s,
   cleared on lease change / `liveStop` / helper exit — superseded by fix round 1: reuse while ≥ 60 s
   left, kept across `liveStop`), `stream_start.ice` only with a grant having
   ≥ 60 s left, UDP-only via pure `sidecarIceUrls`. Test `packages/tools/test/desktop-live-ice.test.ts`.
6. Client — `RemoteClient.desktopLiveIce` / `RemoteSession.desktopLiveIce` (MethodNotFound → the
   existing `DESKTOP_OLD_DAEMON` refusal).
7. CLI — `desktopToolsetOf(..., {turn})` passthrough (`desktop-link.ts`, not listed in Files: the
   conduit between serve and the toolset) and a `relayLinkRef` in `startDaemon`, set from the
   `listen` handle's existing `relay` field (the link is built inside `listen`, a different scope
   than the toolset — so the plan's "closure over `relayLink`" is a ref filled after `listen`).

5. Helper + sidecar — Swift: `IceServer`, `HelperRequest.ice` + `iceServers(_:)` decode,
   `streamIce` bounds (≤ 4 servers/URLs, strings ≤ 512 B, malformed → `bad_request`),
   `LiveStreams.start(token:offer:ice:)`, `LiveStreamHandle.start(offer:ice:)` (protocol extension
   default forwards to `start(offer:)`, so test fakes are untouched), `Sidecar.start(offer:ice:)` via
   pure `offerCtrlMessage` (`ice` only when non-empty). Test `Tests/…/IceTests.swift` (2 pass;
   full `swift test` 179 pass, 1 pre-existing skip). Go: `ctrlIn.Ice`, pure `iceServersFrom`
   (UDP-only, ≤ 4), `session.iceServers` written once after the one-offer CAS,
   `Configuration{ICEServers: s.iceServers}`. Test `native/media-sidecar/ice_test.go`.
8. Mobile — `desktop-live-page.ts`: `liveConfigScript` (JSON with `< > &` U+2028/9 escaped) set
   before `LIVE_PAGE_SCRIPT`, which reads `window.__liveConfig` (so the script stays one constant),
   `LIVE_GATHER_TURN_MS` 4 s with servers; `desktop-lease-view.ts`: `fetchIce` on entering
   `starting` (bound `LIVE_ICE_FETCH_MS` 3 s), `mount` only when ready, `iceServers` on the view,
   `LIVE_ICE_TURN_MS` 8 s with servers, `noPath()` → «No direct path · relay limit reached» on
   `budget`, pure `iceServersOf`; `DesktopLiveView.tsx` memo keyed by the attempt's `iceServers`
   array; `session-screen-controller.ts` picks `desktopLiveIce`. Tests
   `apps/mobile/test/desktop-live-ice.test.ts`, `desktop-live-page.test.ts` (+ the repo-wide guard,
   test 8). `DesktopBannerSession.desktopLiveIce` is optional (an older client → host-only at once).

**Not done:** slice 9 (infra scripts in `.tentacle/tmp/live-lv4/infra-out/`) was not drafted in this
run — the orchestrator's server step still needs them (`env.turn.sh`, Caddyfile l4 wrapper,
`02/03/06/10` scripts, README + rollback).

**Unverified here (sandbox refused the commands):** `go test ./...` in `native/media-sidecar`
(the new `ice_test.go` + the existing loopback suite) and the `openssl` re-check of the HMAC
vector. Run: `go -C native/media-sidecar test ./...`. Mobile tests were run with
`bun test --tsconfig-override=tsconfig.json` (this worktree has no `node_modules`; the mobile
tsconfig maps only `@tentacle/protocol`); `tsc -p apps/mobile` was not run (gate).

**Changelog:** none, per OD4-10 (owner: flag OFF, owner tests first) — this deliberately overrides
the executor template's "write one fragment"; the orchestrator may add one if it disagrees.

**Tests run (narrow, all green):** protocol + relay (all `apps/relay/test`) + daemon
(`relay-link-turn`, `desktop-live-rpc`, `relay-link-push`) + tools (`desktop-live-ice`,
`desktop-live`) + cli `serve-live-activity`: 455 pass / 0 fail; mobile (4 files): 73 pass / 0 fail;
Swift `IceTests` 2/2. Red-on-main: every new test asserts an LV4 property absent on `main`
(method/feature/`ice`/servers), verified by the mutations below rather than a separate run on main.

**Drift:**
- Unregistered `turn` → `rejected` **and a 1008 close**, exactly as an unregistered `push`
  (consistency with the relay's pre-registration rule); every other refusal is a result, no close.
- HMAC test vector: `openssl` was not runnable in this sandbox (approval refused). The vector was
  computed out of band with `node:crypto` in `.tentacle/tmp/live-lv4/vec.ts` (output
  `jNkgJQijszeu/Ebpbd/ed8EDZ/g=` for key `test-turn-secret-0123456789abcdef`, text
  `1700000600:abcdefghijklmnopqrstuv`), and the HMAC itself is pinned with RFC 2202 case 2
  (`effcdf6a…7c79`, verified against the RFC's published hex). Orchestrator may re-confirm with
  `openssl dgst -sha1 -hmac … -binary | base64`.
- `DesktopPort.liveIce` is optional (existing port fakes stay valid; a port without it → no servers).
- The daemon's TURN hold is its own 2 s (push's is 60 s — far beyond the phone's 3 s ICE bound).

**Mutations (each failed its test, then reverted):**
- relay-core: unregistered check disabled → `a socket that never said hello…` FAIL (1 fail / 45).
- relay-link: `features` gate bypassed in `turn()` → `no frame to a relay without turn` FAIL (1/7).
- connection: `requireDesktopDevice` removed from `DesktopLiveIce` → `a token socket is refused` FAIL (1/9).
- tools: sidecar URLs unfiltered (`[...grant.urls]`) → `stream_start carries UDP URLs only` FAIL (1/9).
- mobile: `mount: mounted` (before ICE ready) → `fetching ⇒ not mounted…` and `a stale attempt's
  answer…` FAIL (2/10).

### Fix round 1

*— claude-opus-5-5, 2026-12-05*

**Finding 1 (MEDIUM, budget: 14 expands/day) — FIXED (tools side).** `packages/tools/src/desktop.ts`:
`liveStop` no longer drops the TURN grant; `liveIce` reuses the lease's grant while it has
≥ `DESKTOP_ICE_MIN_LEFT_MS` (60 s) of validity left — the same `usable()` predicate `sidecarIceOf`
uses — replacing the 120 s window (`DESKTOP_ICE_REUSE_MS` removed; no other reference). The grant is
still dropped on lease change/end (`watch`) and helper exit. Net: one mint covers every
expand/collapse of a lease for ~9 min of the 600 s TTL. Why this stays inside the reservation: the
reservation is per CREDENTIAL (`(ttl + maxAllocateLifetime) × maxBps × userQuota`), and reuse never
extends a credential's life or its concurrent allocations beyond what coturn enforces.

Budget default NOT changed: 50 GB / 3.375 GB = 14 mints per id per UTC day is now stated in the
Design; the deployed number lives in the infra repo's `env.turn.sh` (outside this repo), so raising it
is an infra decision, not this branch's.

Residual (unverified, live only): a re-expand reuses the username, so the phone's + the Mac's new
allocations count against coturn's `user-quota` (3) together with any allocation from the previous
expand that was not released on close. libwebrtc and pion both send a lifetime-0 Refresh on close, so
this should not bite; verify off-LAN by expanding/collapsing 3× quickly and watching for `486
Allocation Quota Reached` in coturn's log.

Red (before the fix), `bun test packages/tools/test/desktop-live-ice.test.ts`:
```
(fail) liveIce > one mint per lease while the grant has ≥ 60 s left; a new mint after   Expected: 1 Received: 2
(fail) liveIce > a collapse (liveStop) keeps the grant: expand/collapse on one lease mints once   Expected: 1 Received: 5
 8 pass  2 fail
```
Green: `desktop-live-ice` + `desktop-live` + `daemon/desktop-live-rpc` 31 pass / 0 fail; biome clean
on both touched files.

Mutations (each FAILED, reverted):
- `ices.delete(sessionId)` restored in `liveStop` → `a collapse (liveStop) keeps the grant…` FAIL (1/10).
- reuse predicate back to `now() - held.at < 120_000` → both new tests FAIL (2/10).

## Review

*— claude-opus-5-5, 2026-12-05* (fresh context; SAME model as plan/review author, different from the DeepSeek executor — shared blind spots with the plan possible)

**Verdict: REQUEST-CHANGES** (1 MEDIUM, no HIGH).

**Gate:** `bun run test` 24809 pass / 16 skip / 0 fail (no skip added by the diff: grep of the diff for `skip|only` empty); `bun run lint` clean (3204 files); `bun run typecheck` clean. Touched files: 226 pass / 0 fail (14 files). Swift `IceTests` 2/2 pass. Go `ice_test.go` NOT run (the `go` command was not permitted in this session) — verify with `go -C native/media-sidecar test ./...`. Mobile e2e gate not run (the flag is OFF, no flow mounts the live page).

**Findings**

1. **MEDIUM — the daily budget allows 14 expands per Mac, home use included, and the 120 s reuse is effectively dead.**
   `apps/relay/src/relay-core.ts:943-946` charges `(600+300)×1.25 MB/s×3 = 3.375 GB` per mint against 50 GB ⇒ the 15th mint of a UTC day is `budget` (probe `.tentacle/tmp/live-lv4/review-budget.ts`: `granted before refusal: 14`, `mint #15 refused: budget`). The phone asks on EVERY expand, on the home LAN too (`apps/mobile/src/desktop-lease-view.ts:404`), and `liveStop` drops the memo (`packages/tools/src/desktop.ts:813`) — collapse always sends a stop once the start was `done` (`desktop-lease-view.ts:371-373`) — so `DESKTOP_ICE_REUSE_MS` only helps an attempt that never started. Scenario: the owner expands/collapses ~15× at home in the morning (TURN carries nothing), then goes off-LAN ⇒ «No direct path · relay limit reached» until UTC midnight — the one live check fails for a bookkeeping reason. The plan never states the 14/day consequence. Fix (executor's choice, state it in the doc): keep the grant across `liveStop` for the same lease within the reuse/TTL window, and/or a default budget/reservation sized for realistic use (e.g. budget ≥ N expands/day stated explicitly), mirrored in `env.turn.sh`.

**Premises checked (TRUE):** relay mint keyed by the registered control socket (`relay-core.ts` `idOfControl` → `rejected`+close); `requireDesktopDevice` gates `desktop_live_ice` (`connection.ts:714`); relay link and desktop toolset exist only in `startDaemon` (`serve.ts:733,1393`, pod/worker → `gone` via `hosted-session.ts:4980`); secret read once, only the HMAC leaves (`main.ts` `turnSetupOf`, `server.ts` `onTurn` logs an id prefix only); no ICE URL literal outside the relay's runtime list.

**Mutations (each test FAILED, reverted, `git status` clean):** drop the registered check in `RelayCore.turn` → relay-core «never said hello» fails; drop `requireDesktopDevice` → desktop-live-rpc «token socket is refused» fails; drop the scheme filter in `turnOutcomeOf` → relay-link-turn «malformed URLs dropped» fails; drop both `<`/`>` escapes in `liveConfigScript` → page «`</script>` escaped» fails (dropping `<` alone does not, correctly: `</script>` cannot close the tag).

**Attacks tried:** (a) `turn` on an accept leg / before hello → close 1008, no mint (holds). (b) credential leak to logs: no request/frame logging in `desktop-link.ts` or the Swift helper; relay logs `turn-minted <prefix>` only (holds). (c) unconfigured relay with `features:["turn"]` passed in → filtered out unless `turn` config (`server.ts:315-319`) (holds). (d) hostile relay URLs → filtered at daemon, tools, Swift bounds, Go filter, phone (holds). (e) privacy grep of the diff for IPs/user/host/key paths: only `127.0.0.1` in tests (holds). (f) budget arithmetic → finding 1.

**Executor behaviour:** the diff matches the plan file-for-file; tests are red-first per Execution and non-vacuous on the four properties I mutated; no scope creep.

### Round 2

*— claude-opus-5-5, 2026-12-05* (fresh context; same model as round 1)

**Verdict: PASS** (APPROVE-WITH-NITS). Diff reviewed: `git diff HEAD~1` (36c3562e).

**Finding 1 (MEDIUM, budget) — FIXED.** `packages/tools/src/desktop.ts:823` `liveStop` keeps the grant; `liveIce` reuses it via the shared `usable()` predicate (≥ 60 s left, `:763`). The grant is still dropped on a lease change (`watch`) and on helper exit. `DESKTOP_ICE_REUSE_MS` has no remaining reference. The 14 mints/day figure is now stated in the Design.
Mutations (each FAILED, reverted, `git status` clean): `ices.delete(sessionId)` restored in `liveStop` → «a collapse (liveStop) keeps the grant…» fails; reuse without `usable(held)` → «one mint per lease while the grant has ≥ 60 s left» fails.

**Checks:** `bun test packages/tools/test/` + `daemon/desktop-live-rpc` + mobile `desktop-lease-view`/`desktop-live-ice` → 1034 pass / 0 fail; `bun run lint` clean (3204 files); `bun run typecheck` clean.

**Nits (LOW, not blocking; for the owner's live check):**
- Reusing a username means a re-expand's allocations share coturn's `user-quota` 3 with any allocation the previous expand did not release. One expand already uses up to 3 (phone UDP + phone TLS-443, plus the Mac's UDP). So a lingering allocation would give `486` and «No direct path» off-LAN. The executor documented this honestly as residual. Include «expand/collapse/expand off-LAN» in the owner's live check.
- A re-expand late in the grant's life (≥ 60 s left) gets a relayed stream that ends about 1–6 min later («Connection lost»). This stays inside OD4-5 («ends ≤ ~15 min after its mint»), and ICE restart is already debt.
