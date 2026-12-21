# fix/live-video-mobile-data — the live window view fails on 4G: coturn refuses every IPv4 peer

> **Status:** done (server fix applied; live 4G use confirmed)
> **Branch:** `fix/live-video-mobile-data`
> **Size:** S · **Blast:** contained (sidecar diagnostics only; no wire/persistence change) · **Suited:** any model executes; standard Review
> **Changelog:** none — the code change is a diagnostic line in the helper's log; the user-visible fix is a server config change (infra repo), not this repo

## Context

*— claude-opus-5-5, 2026-12-21*

**Symptom (owner, 2026-12-21 00:45).** The phone's live view of a Mac window works on Wi-Fi and fails
on 4G: daemon log `live summary … reason=ice-failed after=9.0s connected=no`. Background and the
code map: `docs/eval/live-video-turn.md` (and its «Step 0 — results»), `docs/feat/desktop-live-view-phone.md`.
Known before this task: the Mac sidecar offered `offer ice=1 schemes=stun,turn/udp` (TURN was
offered); coturn on the project's web host is up on 3478; no `selected-pair` line for the failed view.

**Repro (empirical, 2026-12-21 ~01:05–01:15).** A throwaway Go probe
(`.tentacle/tmp/live-video-mobile-data/main.go`, pion/turn v4.1.1 = the sidecar's version) mints a
credential EXACTLY as the relay does (`apps/relay/src/turn-credentials.ts:63-73`: username
`<unix expiry>:<id>`, credential `base64(HMAC-SHA1(secret, username))`, TTL 600 s; the secret read
over ssh into a shell variable, never printed or written), then allocates on the project's TURN name,
and relays to a peer. Peer = a plain UDP socket at its server-reflexive (public) address, which first
opens its NAT toward the relayed address — what a phone or a Mac behind NAT looks like. Run from two
outside networks (the owner's Mac on its home line; the review computer, a public server). Client
addresses masked by the probe.

```
# home line (Mac)
[udp 3478] A allocated relay=<turn-host>:49280 mapped=<home>:<port>
[udp 3478] RESULT allocation=ok peer=public-srflx relayed packets 0/5 permErr="CreatePermission error response (error 403: )"
[tls 443]  A allocated relay=<turn-host>:49306 mapped=<none>
[tls 443]  RESULT allocation=ok peer=public-srflx relayed packets 0/5 permErr="CreatePermission error response (error 403: )"
[tcp] RESULT connect failed: dial tcp <turn-host>:3478: connect: connection refused
# relay-to-relay (two allocations, home line)
[udp 3478] write err CreatePermission error response (error 403: )
# negative control: a wrong credential
[udp] RESULT allocate A failed: Allocate error response (error 401: )
# review computer (second outside network)
[udp 3478] RESULT allocation=ok peer=public-srflx relayed packets 0/5 permErr="CreatePermission error response (error 403: )"
[tls 443]  RESULT allocation=ok peer=public-srflx relayed packets 0/5 permErr="CreatePermission error response (error 403: )"
[tcp] RESULT connect failed: dial tcp <turn-host>:3478: connect: no route to host
```

| Path | Allocation | CreatePermission → public IPv4 peer | Packets through |
|---|---|---|---|
| UDP 3478, home line | ok (credential scheme correct: a bad one gets 401) | **403 Forbidden** | 0/5 |
| TLS 443 (Caddy layer4 → coturn), home line | ok | **403** | 0/5 |
| UDP 3478, review computer | ok | **403** | 0/5 |
| TLS 443, review computer | ok | **403** | 0/5 |
| TCP 3478 (not offered anyway) | refused / no route (host firewall) | — | — |

**Root cause.** coturn's config on the web host has
`denied-peer-ip=::-::ffff:ffff:ffff:ffff` (from the LV4 infra draft, `scripts/10-turn.sh:70`). In
coturn's `ioa_addr_in_range` (`src/client/ns_turn_ioaddr.c`, the same in 4.6.2 and master) a range
whose MIN is the all-zero address is treated as "any" (`addr_any(&range->min)` short-circuits), and
`addr_less_eq` of an IPv4 address against an IPv6 max compares the families (`AF_INET < AF_INET6` ⇒
true). So every IPv4 peer is "in" that range and denied: every CreatePermission gets 403, no relayed
packet is ever forwarded, and any pair needing TURN fails. On Wi-Fi the host pair works without
TURN, which is exactly the observed split. (The relay, the credentials, DNS, UDP 3478 and TLS 443 all
work: allocation succeeds on both.)

**Phone side (step 2 of the brief), checked and not the cause:** the page builds
`RTCPeerConnection({ iceServers: servers, iceTransportPolicy: "all" })` from the daemon's
`desktop_live_ice` result (`apps/mobile/src/desktop-live-page.ts:183-187`, fed by
`desktop-live-attempt.ts:246,354`); the daemon passes the grant's URLs, username and credential
through (`packages/tools/src/desktop.ts:2067-2093`). A relay-only loopback test was not written: the
server refuses the permission for ANY client, so it would not change the conclusion.

**Secondary finding (not the cause, worth knowing):** the phone and the Mac use the SAME grant
(one username per view), and coturn's `user-quota=3`. The phone can hold two allocations (UDP and
TLS URLs), the Mac one: a retry while the first allocations are still alive (`max-allocate-lifetime`
300 s) gets **486 Allocation Quota Reached** — seen by the probe after repeated runs. Watch for it in
the next 4G log; not changed here.

## Implementation

*— claude-opus-5-5, 2026-12-21*

### Load-bearing assumption

The 403 is coturn's own peer policy, not the credentials or the network: proven by allocation
succeeding with the same credential (and 401 with a wrong one) on both transports from two networks,
and by the coturn source above. The server fix itself cannot be proven from here (the host is
read-only for this task); it is the owner's step below.

### Preconditions

- The sidecar logs only types, protocols, counts and enums to the helper's log, never an address,
  credential or SDP (`native/media-sidecar/diag.go:1-5`, `TestOfferFieldsCarryNoSecrets`).
- The phone gathers before it offers (`desktop-live-attempt.ts`, 4 s gather), so its offer SDP lists
  every candidate it had: reading `typ` from the offer says whether the phone got a relay candidate.
- One sidecar process per view (`run` → `end` lines bracket it).

### Design

Slice 1 of `docs/eval/live-video-turn.md`, Mac side only: ONE `ice-summary` line per view in the
helper's log, written at the first ICE outcome (`connected` / `failed` / `closed`) or, failing that,
at the end of the stream (`ice=unfinished`); nothing when no offer arrived.

```
sidecar[…] ice-summary ice=failed gathered=host,srflx,relay offered=host,srflx,relay pair=none
sidecar[…] ice-summary ice=connected gathered=host,srflx offered=host pair=local:host/udp,remote:host/udp
```

`gathered` = this side's candidate types (`OnICECandidate`); `offered` = the types in the phone's
offer; `pair` = the selected pair's types/protocols (from the pair-change callback, or asked from the
ICE transport at `connected`, since the callback may not have run yet), else `none`. With the server
broken, a 4G try reads `… relay … relay … pair=none` (both sides reached TURN, nothing went through ⇒
server peer policy); with it fixed, `pair=local:relay/udp,…` or `remote:relay/udp`.

### Files

`native/media-sidecar/diag.go` (pure: `iceTypes`, `candidateTypesInSDP`, `iceSummaryFields`),
`native/media-sidecar/session.go` (record + `logIceSummary` once),
`native/media-sidecar/ice_summary_test.go`.

### Failure modes

- ICE never reaches an outcome (phone stops first): the `end` path writes it with `ice=unfinished`.
- Process killed without a clean end: no line (as for `end` today).
- No offer (helper dies early): no line, by design (pinned by a test).
- Pair callback races `connected`: the summary asks the transport directly (the first green-try was
  red on exactly this: `pair=none` at `connected`).

### Tests

`TestSessionLogsOneIceSummaryPerView` (loopback sidecar ↔ pion phone: exactly one line,
`gathered=host offered=host pair=local:host/udp,remote:host/udp`, no address/ufrag/fingerprint),
`TestSessionWithoutAnOfferLogsNoIceSummary`, `TestIceSummaryFieldsWithoutAPair` (failed shape,
fixed order, unknown types dropped, no leak).

## Execution

*— claude-opus-5-5, 2026-12-21*

1. Probe (above) built in `.tentacle/tmp/live-video-mobile-data/`; run from the Mac and from the
   review computer (binary copied to its `/tmp`, run, deleted — nothing installed or changed there;
   the web host was only read: config, firewall rules, listening sockets, the secret into a variable).
2. Red: `TestSessionLogsOneIceSummaryPerView` failed on the unchanged sidecar
   (`timed out waiting for an ice-summary line`). First implementation: still red
   (`pair=none` at `connected`, callback race) → ask the ICE transport. Green ×3.
3. Mutation: not recording gathered types → red (`gathered=none … lacks " gathered=host "`);
   restored → green. `go -C native/media-sidecar test ./...` green.

**Owner steps (not done — need the owner's OK, infra repo + web host):**

1. In coturn's config (and the infra repo's `scripts/10-turn.sh`), replace
   `denied-peer-ip=::-::ffff:ffff:ffff:ffff` with `denied-peer-ip=::1-::ffff:ffff:ffff:ffff` (same
   intent; a MIN that is not all-zero is no longer "any", and an IPv4 peer then compares out of an
   IPv6 range). Restart coturn. Re-run the probe: expect `relayed packets 5/5` on UDP and TLS.
2. Rebuild/redeploy the helper's sidecar from this branch so the `ice-summary` line exists, then try
   the live view once on 4G and read `grep ice-summary <configDir>/desktop/helper.log | tail -3`.

Live use on 4G: see below.

**Server fix and live use (2026-12-21).** The orchestrator applied the coturn change on the web host with the owner's OK; the infra repo's script change is commit `715fd10` (not pushed). Owner's live result on 4G, 2026-12-21 about 01:30: «Ora funziona».

## Review

**Verdict: APPROVE** (the code: commit `d31cc7621`). Reviewer: claude-sonnet-5-5, fresh context.

- **Correct:** one line per view (`sync.Once`), none without an offer. Shared state is under `iceMu`; `go test -race` is clean.
- **No leak:** the line holds the ICE state, candidate types and `type/protocol` of the pair, all from enums. Types read from the phone's offer are filtered through the fixed list, so offer text cannot reach the log. No address, port, ufrag, TURN username or password.
- **Red before green, re-checked:** with `session.go` from `main`, `TestSessionLogsOneIceSummaryPerView` fails (`timed out waiting for an ice-summary line`).
- **Gate:** `go test ./...` in `native/media-sidecar` green; `gofmt` and `go vet` clean.
- **Limits:** the line reports the FIRST outcome, so a view that connects and later fails reads `ice=connected` (the `ice state=` lines show the rest). A killed sidecar writes no line, as for `end`.
- **Not verified here:** the coturn change itself and the probe re-run (infra, outside this repo); the owner's live result is the evidence. The `ice-summary` line in a real 4G log was not read.

*— claude-sonnet-5-5, 2026-12-21*
