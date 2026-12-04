# feat/live-lv1 — live video of the leased window on the phone (stack (b), premise A)

> **Status:** implementation (APPROVED, orchestrator-delegated 2026-12-04) — this branch executes sub-slice **LV1a** only
> **Branch:** `feat/live-lv1` (LV1a); then `feat/live-lv1b`, `feat/live-lv1c`, `feat/live-lv1d`, one branch per sub-slice, each off `main` after the previous one merged
> Type: feat · **Size:** L (split: LV1a M · LV1b M · LV1c M–L · LV1d M) · **Blast:** load-bearing · **Suited:** Opus plans and executes LV1a–LV1c; LV1d may be Sonnet after this plan; mandatory fresh-context Review on every sub-slice, red-teaming the lease/§7 rules
> **Changelog:** none — owner rule: EXPERIMENTAL flag off by default, nothing announced, no `changelog.d/` fragment until the owner has tested a dev build (`docs/eval/desktop-live-video.md:602`)

## Context

*— claude-opus-5-5, 2026-12-04*

The owner approved slice LV1 of `docs/eval/desktop-live-video.md` after E9
(«Ok», 2026-12-04): while a model holds a desktop-control lease, the phone
sees the **leased window live** instead of D4's thumbnail, which the phone
pulls every 3 s (`apps/mobile/src/desktop-lease-view.ts:17,188-198`;
the daemon side caches one shot per 3 s, `packages/tools/src/desktop.ts:234,597`).

Binding inputs:

- **Stack (b)** (E9, eval `:1281-1282,1447-1456`): the Swift helper keeps the
  Screen Recording grant, SCStream and a native VideoToolbox (VT) low-latency
  encoder; encoded H.264 goes over a Unix socket to a **pion (Go) sidecar**
  that sends WebRTC. libwebrtc-in-Swift lost on p95 (174.5 vs 9.6 / 86.4 ms)
  and recovery (9.3 vs 0.95 / 1.5 s).
- **Premise A** (owner, eval `:603`): stream ONLY while the leased window is
  visible; minimised / hidden / locked → the phone shows «window hidden», and
  the stream resumes by itself. **Never a whole-display capture.** This
  overrides «display-minus-neverCapture» in the old slice row (`:559`).
- **Signalling over the existing Noise E2E channel** (eval Verdict 1,
  `:437-441`): SDP rides JSON-RPC inside Noise, so the DTLS fingerprints are
  authenticated end to end; no new unauthenticated path. **TURN is LV4**
  (`:562`), not this task.
- **The #1 latency item is keyframe size** (`:1407-1431`): E9 measured IDRs of
  133–865 KB on 1080p text at a 6 Mbit/s target (a 865 KB IDR is ≈ 1.15 s of
  link), and VT accepted `DataRateLimits` (`status=0`) but did not honour it
  for keyframes in low-latency mode. Any pacer turns that into seconds of queue.
- **Owner rules:** EXPERIMENTAL flag, off by default; no changelog fragment;
  nothing announced; the owner tests on a dev build before it can ship.
- **AGENTS §7 unchanged:** a stream exists only inside a live lease of THAT
  window; the single broker; a pod never starts a stream; protocol rules.

**Repro** (capability missing; run 2026-12-04 on this branch = `main` + docs):

```
$ rg -c 'stream|liveVideo' native/desktop-mac/Sources/TentacleDesktop/Protocol.swift \
    packages/config/src/schema.ts packages/tools/src/desktop-wire.ts
(no matches)
$ ls native/media-sidecar
(no such directory)
# E9 keyframe sizes (bytes, last column = keyframe flag), arm (b) run 1,
# .tentacle/tmp/live-e9/out/b-1-sender.log, the `F … 1` lines:
F 0    … 803344 1
F 9    … 148427 1
F 309  … 133700 1
F 609  … 543365 1
F 909  … 863354 1
F 1209 … 864072 1
```

## Implementation

*— claude-opus-5-5, 2026-12-04*

**APPROVED** (owner delegated the details, 2026-12-04; no choice below weakens
an AGENTS §7 trust rule — see «Orchestrator decisions»). This branch builds
**LV1a**. LV1b–d each open their own branch and doc
(`docs/feat/live-lv1b.md`, …) at start, copying their section from here as
the Implementation and linking this doc as Context; a contradiction found
there is fixed HERE first (§8 «STOP and fix the plan»).

### Load-bearing assumption

**The stream can be bound to the lease by the helper alone, with no new
grant: the helper already holds, per armed lease token, the one window it may
touch and its own expiry, and every way a lease ends removes that token from
the latch.** So «a stream exists only inside a live lease of THAT window» is
enforced where the pixels are, by checking `latch.lookup(token)` on every
frame, independent of the daemon.

Proof:
- A token carries its window, `kind: "lease"` and a monotonic `expiresAt`
  (`native/desktop-mac/Sources/TentacleDesktop/Control.swift:65-81`).
- `lookup` drops and refuses an expired token (`Control.swift:188-201`);
  the 0.5 s backstop `tick` collects expired tokens and emits `stopped{expired}`
  (`Control.swift:445-448,568-578`); Stop/hotkey/menu go through `stopAll`
  which clears every token (`Control.swift:461-471,547-563`); `disarm` removes
  one (`Control.swift:176`).
- The TS side mints, arms and disarms that token per lease and ends the lease
  on the helper's `stopped` (`packages/tools/src/desktop-leases.ts:158-160,346-362,448-463,537`).
- The thumbnail already follows exactly this rule — the caller names a
  **lease, never a window**, and the shot is of `record.lease.window`
  (`packages/protocol/src/desktop.ts:88-99`; `packages/tools/src/desktop.ts:583-600`).
  Live video is the same rule at a higher frame rate, which is what the eval's
  Verdict 3 says for the leased-window view (`docs/eval/desktop-live-video.md:481-483`).

### Preconditions

- **Pod never starts a stream — structural.** `DesktopPort` is passed by
  `serve` only; the worker and pod daemons pass none
  (`packages/daemon/src/desktop-port.ts:1-4`; `packages/daemon/src/session-host.ts:553-558`;
  `packages/daemon/src/hosted-session.ts:1345,1407-1410`). A new method that
  goes through `this.desktop` is absent on a pod by construction.
- **Device-only, by socket principal.** `requireDesktopDevice` reads the
  CONNECTION's principal, never a frame field
  (`packages/daemon/src/connection.ts:1151-1156`), as thumbnail/extend do
  (`connection.ts:667-679`).
- **Single broker untouched.** No new prompt: the stream lives inside the
  lease the person already granted through the existing desktop ask. No
  `PermissionBroker` wiring changes.
- **Per-connection teardown exists** (`connection.ts:355-371`): the place to
  stop a stream whose requesting device disconnected.
- **Helper wire is additive-friendly:** lenient decode, unknown members
  ignored (`Protocol.swift:9-11,74-105`); unsolicited events carry no `id` and
  are parsed before replies (`Protocol.swift:187-212`;
  `packages/tools/src/desktop-wire.ts:427-449`); `probe` already returns
  capability facts (`native/desktop-mac/Sources/TentacleDesktop/Probe.swift:31,44`).
- **Protocol:** `desktop_lease` is already a `display` update
  (`packages/protocol/src/updates.ts:500,663`) carrying the full
  `DesktopLeaseState` (`packages/protocol/src/desktop.ts:19-44`), reverse-mapped
  in `packages/client/src/mapping.ts:450-452`. Strip schemas: an added optional
  field is dropped by an older client (AGENTS §7 forward compat).
- **Config:** `desktop` is a strict, file-only object
  (`packages/config/src/schema.ts:700-712`); a new key must be added there.
- **Build:** the helper is SwiftPM, no third-party dependency
  (`native/desktop-mac/Package.swift`), tested by `bun run desktop:test`
  (`package.json:32`), built/signed by `scripts/desktop-build.ts:60-90`;
  CI builds the universal helper (`.github/workflows/build.yml:131-168`).
- **Phone:** `react-native-webview` is already a dependency
  (`apps/mobile/package.json`, `"react-native-webview": "14.0.1"`); there is no
  WebRTC package today.

### Design

**Sub-slices (dependency order).**

| # | Branch | What | Size · Blast |
|---|---|---|---|
| **LV1a** | `feat/live-lv1` (this) | Helper `Stream.swift` internals: SCStream on the token's window → VT encoder with **keyframe-size control**; the pure **watchdog** and **keyframe policy** modules; no wire yet | M · contained (native helper only, no wire/protocol) |
| LV1b | `feat/live-lv1b` | Go sidecar `native/media-sidecar/` (pion v4): spawn over an inherited socketpair, framing, H.264 track, NACK (+FlexFEC if negotiated), TWCC+GCC+pacer → bitrate back to VT, `playout-delay` 0/0, PLI/FIR → keyframe request; built by `desktop:build` when `go` exists | M · cross-module (new binary, signing) |
| LV1c | `feat/live-lv1c` | Helper ops `stream_start` / `stream_stop` + events; TS wire; desktop toolset stream bound to the lease; RPC `session/desktop_live_start|stop`; additive `live` field on the lease view; `desktop.liveVideo` flag | M–L · **load-bearing** |
| LV1d | `feat/live-lv1d` | Phone: live view in the lease banner / desktop_action card (WebView receiver), «window hidden», fallback to the thumbnail poll, stop on lease end | M · cross-module |

**LV1a — encoder, keyframe control, watchdog (this branch).**

1. `Stream.swift` (new): `StreamPipeline` owns one `SCStream` on
   `SCContentFilter(desktopIndependentWindow:)` of the **token's** window
   (never a display filter, premise A), `420v`, longest edge ≤ 1440 px,
   30 fps, cursor shown. Frames → one `VTCompressionSession` with E1b's
   settings (`RequireHardwareAcceleratedVideoEncoder`,
   `EnableLowLatencyRateControl`, `RealTime`, `AllowFrameReordering=false`,
   Constrained Baseline, eval `:289-301`). Output: Annex-B access units with
   pts and a keyframe flag, to a sink closure (LV1b plugs the socket in).
   Constant rate: on an `idle` SCStream status the last frame is re-submitted
   (the LG rule, eval `:623`). Before EVERY submit the pipeline calls a
   `stillLeased: () -> Bool` closure (LV1c wires `latch.lookup(token) != nil`);
   `false` stops the pipeline (no frame is encoded after the token dies).
2. **Keyframe policy (pure, `KeyframePolicy.swift`)** — the first work item:
   - **No periodic keyframes:** `MaxKeyFrameInterval` = `Int32.max`-class,
     `MaxKeyFrameIntervalDuration` = 0 (unlimited); IDR only on (a) start,
     (b) a keyframe request (PLI/FIR, from LV1b), (c) resume after `hidden`;
     requests within 500 ms of the last IDR coalesce into one.
   - **Budget:** `idrBudgetBytes = targetBitrate × 0.200 s / 8` (6 Mbit/s →
     150 KB) — the eval's acceptance «IDR ≤ 200 ms of link budget» (`:1485`).
   - **Bounding** (each measured in step 3; `DataRateLimits` is NOT used, E9
     showed it ignored): **(i)** a QP floor for the IDR frame:
     `kVTCompressionPropertyKey_MinAllowedFrameQP` raised just before the
     forced IDR and restored after its output callback, the floor chosen
     from the last IDR's bytes vs budget (a pure step function, unit-tested);
     **(ii)** a lower-resolution IDR (half edge) for start/resume, the next
     ~1 s ramping back to full size (a resolution change is a new SPS, which
     WebRTC receivers accept); **(iii)** fallback when neither meets the
     budget: cap the longest edge to 1280 px for the whole stream.
     Slices are NOT a candidate: they split the bytes, they do not reduce them.
   - The policy is a pure function `(event, lastIdrBytes, targetBitrate, now)
     → (forceIdr, qpFloor?, scale)`, so it is unit-tested without VT.
3. **E10 — keyframe measurement (in-repo test + scratch bench).** A
   `KeyframeBudgetTests` XCTest drives the REAL VT session on the synthetic
   E9 page (1920×1080 text scrolled 4 px/frame, the worst case) for start,
   3 forced IDRs and a resume, and asserts every IDR ≤ `idrBudgetBytes` at
   6 Mbit/s. It `XCTSkip`s when the hardware encoder cannot be created (a
   VM). The step-2 candidate that passes with the least visible loss
   (lowest QP floor) is the shipped default; the numbers for (i)/(ii)/(iii)
   and the candidate dropped go into Execution. A property set that VT
   accepts but does not honour (E9's trap) is caught by this test, because it
   measures bytes out, not `status`.
4. **Watchdog (pure, `StreamWatchdog.swift`)** from E9's `checkHidden`
   (`.tentacle/tmp/live-e9/src/Front.swift:443-449`), as a decision function
   over facts `{msSinceLastFrame, windowOnScreen, screenLocked,
   lastFrameStatus}` → `.visible | .hidden(reason) | .noChange`:
   no frame ≥ 250 ms **and** (window not on screen per
   `CGWindowListCopyWindowInfo` **or** `CGSSessionScreenIsLocked`), **or** a
   `suspended`/`stopped` frame status → `hidden{reason}` with `reason ∈
   {window-hidden, screen-locked}`; the first `complete` frame after → `visible`
   and a policy resume (forced IDR). A static window that is still on screen
   is **never** hidden (it gets the constant-rate repeat instead). While
   hidden nothing is encoded and nothing is sent.
5. **Power:** while a pipeline runs, an `IOPMAssertion` prevents display
   sleep; released on stop (eval `:516-528`).

**LV1b — media sidecar.** `native/media-sidecar/` (Go module, pion/webrtc v4
pinned to the E9 versions, eval `:1561-1569`, Go toolchain pinned in
`go.mod`, no `@latest`). The helper spawns it with `posix_spawn` and ONE
inherited end of a `socketpair(AF_UNIX, SOCK_STREAM)` as fd 3 (no filesystem
socket, nothing to dial); the sidecar exits on EOF of fd 3 (it dies with the
helper) and the helper reaps it. Frames: `[u8 type][u32 BE length][payload]`,
types `AU` (helper → sidecar: pts, keyframe flag, Annex-B), `CTRL` (JSON
both ways: `offer`→`answer`, `keyframe`, `bitrate{bps}`, `state`, `stop`).
Max frame 4 MiB (an oversize frame is a protocol violation: the helper kills
the sidecar and stops the stream). Interceptors: NACK responder, TWCC + GCC
with its pacer (target → `bitrate` → VT `AverageBitRate`), RTCP reports,
`playout-delay` header extension min 0 / max 0 on every packet, FlexFEC
**only if the receiver's SDP offers it** (else NACK only, recorded). ICE:
**host candidates only** (no STUN server, mDNS candidates off) until LV4.
The sidecar never captures and never sees pixels. `desktop:build` builds it
when `go` is on PATH and places it beside the helper, signed with the same
identifier scheme (`scripts/desktop-build.ts:79-90`); CI, the release asset
and `install.sh` are NOT changed in LV1 (owner tests a dev build first).

**LV1c — wire, lease binding, signalling, flag.**
- Helper: new ops `stream_start {token, offer}` → `{answer}` and
  `stream_stop {token}`; `stream_start` needs a live **lease** token
  (`not_armed` otherwise; `kind: "once"` refused); the window is the TOKEN's,
  the request carries none. *(Corrected at LV1c, OD-C5: `stream_stop` needs no
  live token and is idempotent, like `disarm`, so a stop after the lease ended
  answers `{}`.)* New events `stream {token, state: "visible"|"hidden"|"stopped",
  reason?}` beside `stopped`/`extend` (`Protocol.swift:192-206`;
  `desktop-wire.ts:427-432`). `probe` gains `stream: true` when the sidecar is
  present. `HELPER_PROTOCOL_VERSION` is NOT bumped (additive; an old helper
  answers the unknown op `bad_request` and has no `stream` fact, so TS never
  asks it). The latch stops the stream on every token end (the per-frame
  `stillLeased` check + an explicit stop from `stopAll`/`tick`/`disarm`).
  *(Corrected at LV1c, OD-C1: a `stream` event is routed by the toolset and
  NEVER reaches the lease store, whose fall-through treated any non-`stopped`
  event as an extend; the store's extend becomes an explicit `extend` check.)*
- TS: `DesktopHelperOp` gains the two ops as actor ops (never retried,
  `desktop-wire.ts:58-80`); `DesktopHelperEvent` gains `stream`. *(Corrected
  at LV1c, OD-C2: a timed-out or aborted `stream_start` makes the link send
  `stream_stop {token}`, never `disarm`, so a slow sidecar never ends the
  lease.)* The desktop
  toolset (`packages/tools/src/desktop.ts`) gets `liveStart(sessionId,
  leaseId, offer)` / `liveStop(...)`: refuses unless `desktop.liveVideo` is
  on, the lease is live and its id matches (as `thumbnail`, `desktop.ts:589-590`);
  holds `{leaseId, deviceConnection}`; ends the stream when the lease's row
  closes (`desktop-leases.ts:537`) and the latest start wins (one stream per lease).
- Protocol (`packages/protocol/src/desktop.ts`, `methods.ts:380-386,577-580`):
  `session/desktop_live_start {sessionId, leaseId, offer: string ≤ 16 KiB}` →
  `{ok, answer?, reason?}` (`reason ∈ disabled|gone|unsupported|busy|failed`);
  `session/desktop_live_stop {sessionId, leaseId}` → `{ok}`. Lease view gains
  optional `live?: {available: true, state?: "visible"|"hidden",
  reason?: string}` — `available` only when the flag is on and the helper has
  `stream`. New methods + an optional field = free; **no `protocol.d/` note,
  no new update kind, `UPDATE_CLASS` unchanged.**
- Daemon (`connection.ts`): both methods `requireDesktopDevice` (device only,
  socket principal); start passes the connection identity so the teardown at
  `connection.ts:355-371` stops that connection's stream.
- Client: `RemoteClient` / `RemoteSession` methods beside `desktopThumbnail`
  (`packages/client/src/remote-client.ts:1934-1939`,
  `remote-session.ts:1264-1268`).
- Config: `desktop.liveVideo?: boolean` in `schema.ts:706-712`, default off,
  file-only, never carried.
- Helper indicator menu: a text line «Live view on a phone» while a stream runs
  (shape + text, colour-blind safe).

**LV1d — phone.** In `desktop-lease-view.ts` (pure, React-free): when the
lease view says `live.available` and the banner is expanded, the model asks
for a live view instead of starting the thumbnail poll; states `starting →
live → hidden («window hidden») → live …`, `failed(reason) → thumbnail poll`
(the existing path, unchanged). The component renders a `react-native-webview`
with an inline receive-only page: `RTCPeerConnection` with one `recvonly`
video transceiver, H.264 only; the page posts its complete offer (non-trickle,
gathering bounded 2 s) over `postMessage`; the app sends it through
`desktopLiveStart`, returns the answer. ICE not `connected` within 5 s →
`failed("no direct path")`, live stop, thumbnail poll with that text (expected
off the home LAN until LV4). Lease gone / banner collapsed / app background →
`desktopLiveStop` and the WebView is unmounted. The **first step of LV1d is a
spike**: WKWebView receiving the LV1b sender on the LAN; if it cannot play,
LV1d switches to `react-native-webrtc` (Expo config plugin) with the same pure
model — recorded in that sub-slice's doc.

#### Orchestrator decisions

*— claude-opus-5-5, 2026-12-04 (owner delegated the details; recommended option taken each time)*

| # | Decision | Why / §7 check |
|---|---|---|
| OD1 | Split into LV1a–d, one branch each; this branch = LV1a | L, load-bearing: one legible branch each (AGENTS §10) |
| OD2 | Keyframe control first, measured by an in-repo VT test on bytes out; candidates QP floor → half-res IDR → 1280 px cap; no periodic IDRs | E9's #1 item; `DataRateLimits` proven ignored |
| OD3 | No new person grant: the live view rides the existing lease (device-only, names a lease, never a window), exactly as the thumbnail | eval Verdict 3 `:481-483`; the separate `screen view` grant is LV2's (whole-screen/other destinations) — not weakening |
| OD4 | The helper enforces the lease per frame (`stillLeased`), independent of TS | defence where the pixels are; a daemon-side check is UX |
| OD5 | Phone offers, Mac answers, non-trickle, SDP only inside Noise RPC | fingerprints authenticated E2E; no new path |
| OD6 | ICE host candidates only, no public STUN, no mDNS; off-LAN → thumbnail with «no direct path» until LV4 | no third party learns addresses; TURN is LV4 per eval |
| OD7 | Sidecar over an inherited socketpair; exits on EOF | nothing to dial; dies with the helper |
| OD8 | Helper wire additive (`probe.stream`), no `HELPER_PROTOCOL_VERSION` bump | an old helper keeps desktop control working |
| OD9 | Two new RPC methods + optional `live` field; no new update kind, no protocol.d note | additive = free (§7 forward compat) |
| OD10 | One stream per lease; the latest device start wins | all callers are the owner's paired devices |
| OD11 | Flag `desktop.liveVideo`, default off, file-only; sidecar built only by local `desktop:build` and skipped under `CI` (LV1b D2, folded in at LV1c); CI/release/install untouched | owner rules; «build when `go` exists» alone would have built it in CI |
| OD12 | Phone receiver = in-app WebView page (spike first; fallback `react-native-webrtc`) | no new native dependency; same page family as LV5/LV6 |
| OD13 | No audio in LV1 | not needed to watch the leased window; adds TCC/Opus surface |
| OD14 | FlexFEC only when the receiver negotiates it; else NACK only, recorded | receivers may not offer flexfec-03 |

#### Owner question (non-blocking)

The E9 hardware checklist (`.tentacle/tmp/live-e9/owner-checklist.html`) is
still pending. No real-window number would change this plan's shape: a
leased window is usually smaller than the 1080p worst-case page, so it can
only make the keyframe budget easier (then OD2 may end at «no periodic IDRs»),
and a covered-but-on-screen window is handled either way by the watchdog's
static-window rule. The lock run validates `screen-locked`; the owner can run
it any time before testing LV1c.

### Files

LV1a (this branch), in order:
- `native/desktop-mac/Sources/TentacleDesktop/KeyframePolicy.swift` (new, pure)
- `native/desktop-mac/Sources/TentacleDesktop/StreamWatchdog.swift` (new, pure)
- `native/desktop-mac/Sources/TentacleDesktop/Stream.swift` (new: SCStream + VT session + sink; no wire)
- `native/desktop-mac/Tests/TentacleDesktopTests/KeyframePolicyTests.swift`, `StreamWatchdogTests.swift`, `KeyframeBudgetTests.swift` (new)
- `docs/feat/live-lv1.md` (Execution)

LV1b: `native/media-sidecar/{go.mod,go.sum,main.go,framing.go,*_test.go}`;
`native/desktop-mac/Sources/TentacleDesktop/Sidecar.swift` (spawn, framing,
reap) + tests; `scripts/desktop-build.ts` (optional Go step).

LV1c (protocol → daemon → client → tools → helper): `packages/protocol/src/desktop.ts`,
`methods.ts`; `packages/config/src/schema.ts`; `packages/daemon/src/desktop-port.ts`,
`hosted-session.ts`, `connection.ts`; `packages/client/src/remote-client.ts`,
`remote-session.ts`; `packages/tools/src/desktop-wire.ts`, `desktop.ts`,
`desktop-leases.ts`; `native/desktop-mac/Sources/TentacleDesktop/Protocol.swift`,
`main.swift`, `Control.swift`, `Probe.swift`, `StatusModel.swift`; tests beside each.
`bun run protocol:bump` at merge regenerates `protocol.json` (no note).

LV1d: `apps/mobile/src/desktop-lease-view.ts`, a new `apps/mobile/src/desktop-live-page.ts`
(the inline HTML + message contract, pure), `apps/mobile/src/screens/DesktopLeaseBanner.tsx`,
the card in `PermissionSheet.tsx` if it shows the leased window; tests in `apps/mobile/test/`.

### Failure modes

| Case | Convergence |
|---|---|
| Lease ends (expiry, Stop, hotkey, menu, user input, window closed, controls lost) | the helper's next `stillLeased` is false → pipeline stops, sidecar told `stop`; TS closes the stream with the lease row; the phone sees the lease gone → unmounts. Two independent paths; either suffices. |
| Window minimised / other Space / screen locked | watchdog `hidden{reason}` → no encode, no send; lease view `live.state = hidden` → «window hidden»; first frame after → `visible` + resume IDR (premise A). |
| Static window, on screen | never `hidden`; constant-rate repeat keeps the receiver alive (pinned by a test). |
| IDR over budget | policy raises the QP floor next time / half-res IDR / 1280 px cap; `KeyframeBudgetTests` fails the build if the chosen default exceeds the budget. |
| VT property accepted but not honoured | caught by measuring bytes out, never `status` (E9 trap). |
| No hardware encoder (VM, CI) | `VTCompressionSessionCreate` fails → `stream_start` answers `unsupported`; the budget test `XCTSkip`s; the phone stays on thumbnails. |
| Sidecar missing / crashes / oversize frame | `probe.stream` false → `live.available` absent; mid-stream: helper reaps it, stops the pipeline, emits `stream{stopped, failed}` → phone falls back to thumbnails. |
| Helper crashes | the link's `onExit` ends every lease (`desktop-link.ts:208-212`); the sidecar exits on fd-3 EOF. |
| Requesting device disconnects | `Connection` teardown stops its stream (`connection.ts:355-371`). |
| Second device starts | the first stream is stopped (its peer goes `failed`, it falls back), the second gets an answer. |
| ICE fails (off LAN, firewall, Local Network denied) | phone 5 s timeout → `desktopLiveStop`, thumbnail poll with «no direct path»; nothing left running on the Mac (stop is idempotent). |
| Flag off / old daemon / old helper | `live.available` absent (or `MethodNotFound`) → today's thumbnail poll, unchanged. |
| A pod or a token client calls start | pod: no `DesktopPort` → `gone`; token client: `requireDesktopDevice` → `Unauthorized`. |
| Oversized / malformed SDP | schema cap 16 KiB → invalid params; sidecar rejects a bad offer → `failed`. |
| Mac sleeps the display | power assertion while streaming; released on every stop path. |

### Tests

Red before green on every one (shown failing on the unimplemented code — a
missing symbol does not count: write the pure function's stub returning the
wrong value first, then implement).

LV1a:
- `StreamWatchdogTests`: each reason (`window-hidden`, `screen-locked`,
  `suspended`, `stopped` status); the 250 ms boundary (249 → no change, 250 →
  hidden); the **static window still on screen → never hidden**; hidden →
  first `complete` frame → `visible` + resume flag.
- `KeyframePolicyTests`: no IDR without an event (no periodic IDR over a
  simulated hour); PLI coalescing inside 500 ms; resume forces an IDR; budget
  formula at 3/6/10 Mbit/s; QP floor rises after an over-budget IDR and decays
  after under-budget ones; half-res flag on start/resume only.
- `KeyframeBudgetTests` (real VT, synthetic E9 page): every IDR ≤ 150 KB at
  6 Mbit/s with the shipped default; **non-vacuity by mutation**: with the
  control disabled (plain forced IDR) the same test must fail (E9 says
  133–865 KB) — run and pasted in Execution.
- `bun run desktop:test` + `bun run check` (no TS change in LV1a; the gate
  must stay green).

LV1b: Go tests against a fake front over a real socketpair: framing round
trip, oversize frame → close, `keyframe` request on an injected PLI,
`bitrate` messages from GCC, exit on EOF; a pion loopback test (sidecar ↔ a
pion receiver in-test) that the `playout-delay` extension is on every packet.
Swift `SidecarTests`: spawn with a fixture binary, reap on stop, kill on
oversize.

LV1c: Swift `ProtocolTests` for the new ops/events (byte-compared);
`stream_start` with an unarmed / `once` / expired token → `not_armed`, and
the stream stops on `stopAll` and on expiry (injectable latch clock).
TS: wire parse tests; desktop toolset with a fake link — start refused when
the flag is off, the lease id mismatches, after the lease ends; lease end
sends `stream_stop`; latest-start-wins. Daemon: a token principal and a
missing `DesktopPort` are refused; connection close stops the stream (fake
port spy). Protocol: schema round trips, `json-schema.test.ts` drift after
`protocol:bump`. Mutation check: remove the `requireDesktopDevice` call →
the token-principal test fails.

LV1d: `desktop-lease-view.test.ts` — `live.available` → no thumbnail poll;
`hidden` → «window hidden»; ICE timeout → poll resumes with «no direct path»;
lease gone → stop called once; flag absent → today's behaviour byte-for-byte
(the existing tests stay green). Page contract test for the inline HTML's
message shapes.

## Execution

*— claude-opus-5-5, 2026-12-04 (resumed the partial tree of a stopped executor; kept its pure modules and tests, fixed the rest)*

**Load-bearing check re-run:** holds — `ArmedToken.kind`/`expiresAt`
(`Control.swift:73-80`), `disarm` `:176`, `lookup` refuses an expired token
`:190-194`, `stopAll` `:461`, `tick` `:568`.

**Repro (feat: capability missing on the base):** the Context's `rg`/`ls` —
no `stream`/`liveVideo` in the helper wire, config or TS wire; no
`native/media-sidecar`.

**As built (LV1a, native helper only — no wire, no TS, no protocol):**
- `KeyframePolicy.swift` — pure `keyframeDecision(event, state, bitrate, now)`;
  no periodic IDR, 500 ms coalescing, `idrBudgetBytes = bps × 0.2 / 8`, a
  learning QP floor (+4 over budget, −2 under half the budget, clamped 0…51;
  half-res IDRs teach nothing), half-edge IDR on start/resume for 1 s.
  `STREAM_START_QP_FLOOR = 38`.
- `StreamWatchdog.swift` — pure `streamWatchdog(facts)` per Design step 4, plus
  `streamRepeatDue(visibility, msSinceLastSubmit, fps)` (the constant-rate repeat).
- `Stream.swift` — `StreamPipeline` (SCStream on
  `SCContentFilter(desktopIndependentWindow:)` of the given window, 420v, ≤1440 px,
  30 fps, cursor; `stillLeased()` before every step and every submit; one serial
  queue owns all state; a 30 Hz tick; `IOPMAssertion` NoDisplaySleep for the
  pipeline's life), `VideoEncoder` (E1b settings, `MaxKeyFrameInterval` max /
  duration 0, no `DataRateLimits`, Annex-B with SPS/PPS before each IDR),
  `PixelScaler` (VTPixelTransfer for the half-edge frames).
- Tests: `KeyframePolicyTests` (12), `StreamWatchdogTests` (12),
  `KeyframeBudgetTests` (real VT on the synthetic E9 page; sweep opt-in by
  `TENTACLE_KEYFRAME_SWEEP=1`; `XCTSkip` with no hardware encoder).

**E10 — keyframe sizes** (bytes; synthetic 1920×1080 text page scrolled
4 px/frame, stream size 1440×810, 6 Mbit/s, budget 150 000 B; start/resume are
half edge 720×404, the forced ones full size; requests ≥ 0.5 s apart):

```
SWEEP floor=0  over=3 start=118515 forced@30=270964 forced@50=245961 forced@70=223970 resume=87732
SWEEP floor=28 over=2 start=67893  forced@30=205060 forced@50=152677 forced@70=108319 resume=24883
SWEEP floor=34 over=1 start=45181  forced@30=150176 forced@50=103417 forced@70=94470  resume=20575
SWEEP floor=38 over=0 start=30840  forced@30=113743 forced@50=103417 forced@70=94470  resume=20575
SWEEP floor=40 over=0 start=25344  forced@30=97226  forced@50=88515  forced@70=80950  resume=16952
SWEEP floor=44 over=0 start=14670  forced@30=64710  forced@50=72157  forced@70=80950  resume=16952
```

- (ii) half-res IDR alone keeps start/resume under budget (118.5 / 87.7 KB at
  floor 0) but not a full-size forced IDR (224–271 KB).
- (i) QP floor: the lowest that passes everything is **38** → shipped default
  (34 misses by 176 B on the first forced IDR, then learns; dropped).
- (iii) the 1280 px cap is not needed on this page: `STREAM_FALLBACK_MAX_EDGE`
  stays as a defined constant, unused, for LV1c to apply if real windows need it.

**Mutations (each run, then reverted; tree re-verified):**
- `STREAM_START_QP_FLOOR = 0` (control disabled) → `testEveryIdrFitsTheBudgetAtSixMegabits`
  (renamed `testEveryKeyframeFitsTheBudgetAtSixMegabits` in fix round 1, when it
  started asserting every keyframe and both ramp ends)
  red: 3 failures, forced IDRs 270 964 / 245 961 / 223 970 B > 150 000.
- watchdog staleness `>= STREAM_HIDDEN_AFTER_MS` → `>= 0` → red:
  `testFreshFramesOffScreenAreNotHidden`, `testHiddenAfterExactlyTwoHundredFiftyMilliseconds`.
- policy coalescing `< KEYFRAME_COALESCE_SECONDS` → `< 0` → red:
  `testRequestsInsideHalfASecondCoalesce`, `testAnIdrAccessUnitStampsTheCoalescingClock`.
- `streamRepeatDue` stub returning `false` → red on
  `testTheConstantRateRepeatRunsOnlyWhileVisible` (assertions at :125-126), then implemented.

**Gate (narrow):** `swift test --package-path native/desktop-mac` → `Executed 123
tests, with 1 test skipped and 0 failures` (the skip = the opt-in sweep). No TS
file changed.

**Drift from Implementation (and why):**
1. **QP floor restore point.** The plan said «restored after its output
   callback». Measured: `VTSessionSetProperty` on the session from inside its
   own output handler blocks — the IDR's access unit was produced (diagnostic:
   `status=0 … annexB=25344`) and the handler never returned (5 s timeout).
   Now `VideoEncoder.encode(…, qpFloor:)` installs the floor just before a
   forced IDR and removes it before the next ordinary frame; `setQpFloor` is
   private. Same property (the floor lives for the IDR only), no deadlock.
2. **Tick + `streamRepeatDue`.** The partial pipeline encoded only on delivered
   frames with an image buffer, so: an `idle` frame (no buffer) gave no repeat,
   a window that stopped delivering never reached the watchdog, and the
   `noChange` branch encoded even while hidden. Added a 30 Hz tick on the
   pipeline queue, staleness measured from the last `complete` frame, and the
   pure repeat rule (visible only) with its test.
3. **VT output → queue.** Access units hop to the pipeline queue before the
   policy learns from them and before the sink (no cross-thread state; an AU in
   flight when the pipeline stopped is dropped).
4. **One VT session per resolution** (half edge and full): a fresh session is
   the reliable way to change SPS; the plan said only «a new SPS».
5. **Changelog:** none, per this doc's owner rule (header + Context), although
   the executor prompt asked for a fragment — the owner rule is the more
   specific instruction; LV1a has no user-visible effect.

**Unverified:** `StreamPipeline` against a real SCStream (needs the Screen
Recording grant and LV1c's wiring of `stillLeased` to `latch.lookup`), the
power assertion, and the `CGWindowListCopyWindowInfo` / lock facts on a
minimised window — verify in LV1c with a leased window (minimise, lock, Stop).

### Fix round 1

*— claude-opus-5-5, 2026-12-04 (executor of Review round 1)*

All three findings fixed in review order, each regression test shown RED on the
pre-fix code first (or, where a real `SCStream` is required, on the pre-fix
behaviour reproduced as a mutation of the same property).

**1 (HIGH) — the ramp end is a policy event** (`KeyframePolicy.swift`:
`rampEndDue` / `rampEnded`, the `.frame` and `.keyframeRequest` branches). The
first frame after the half-res span is a forced, FLOORED IDR at full size, once —
the ramp state is cleared with that decision, so its full-size bytes teach the QP
floor again. `KeyframeBudgetTests` now records **every** keyframe (not only the
asked ones), drives **both** ramp ends (start at frame 30; resume at 95 → ramp
end 125) and flags a scale change with no IDR. RED on the pre-fix code:

```
XCTAssertEqual failed: ("["start", "forced@50", "forced@70", "resume"]") is not equal to
  ("["start", "ramp@30", "forced@50", "forced@70", "resume", "ramp@125"]")
XCTAssertTrue failed - a resolution change with no IDR: ["frame@125 0.5→1.0"]
XCTAssertLessThanOrEqual failed: ("270964") is greater than ("150000") - ramp@30 at scale 1.0 is 270964 B > budget 150000 B
```

— the two Review symptoms exactly (270 964 B at the start ramp end; a P-frame at
the resume one). After the fix, `TENTACLE_KEYFRAME_SWEEP=1` (the number measured
is the number shipped):

```
SWEEP floor=0  over=4 start=118515 ramp@30=270964 forced@50=245961 forced@70=223970 resume=85142 ramp@125=150964
SWEEP floor=38 over=0 start=30840 ramp@30=113743 forced@50=103417 forced@70=94470 resume=20127 ramp@125=63804
```

113 743 B and 63 804 B at the two ramp ends, both inside 150 000 B; at floor 0
(control disabled) the same test is red 4× over. New pure tests in
`KeyframePolicyTests`: the ramp end owes a floored full-size IDR and exactly one,
both ramp ends, a request that lands on the ramp end IS that IDR, and its bytes
teach the floor. Mutation: drop the `.frame` ramp-end branch → red
(`testTheRampEndIsAForcedFlooredIdrAtFullSize`,
`testBothRampEndsForceTheFullResIdr`: «XCTAssertTrue failed - start/resume ramp
end»); restore → green.

**2 (MEDIUM) — the start/stop handshake sits behind one lock**
(`Stream.swift`, new `StreamLifecycle<Handle>`): the capture handle, the tick
timer, the `NoDisplaySleep` assertion and «stopped» are one locked state.
`start()` arms before the await and adopts capture → timer → assertion through
it, and each adopter refuses once `stop()` won (the caller then stops the capture
it started / cancels the timer it made / releases the assertion it made);
`stop()` marks stopped and takes all three exactly once, so every stop path stays
idempotent and two of them can never both stop a capture. New
`StreamLifecycleTests`. RED (`Stream.swift:adopt` mutated to the pre-fix
unconditional `self.stream = stream`):

```
XCTAssertFalse failed - a capture that finished starting after stop() must not be adopted
XCTAssertNil failed: "…(unknown context at $1076fd940).Handle"
```

restore → 7/7 green, including 64 concurrent `stop()`s with exactly one winner.

**3 (MEDIUM) — a capture that dies stops the pipeline.** `StreamPipeline` now
implements `stream(_:didStopWithError:)` → `captureStopped()` → `stop()`, so no
tick, no repeat-encoding of one frozen frame, and the assertion is released.
RED with the callback removed (the pre-fix code) — the selector assertion:

```
XCTAssertTrue failed - a capture that died must reach the pipeline
```

and RED with `captureStopped()` emptied — the teardown assertion:
`XCTAssertTrue failed` (`testACaptureThatStopsUnderUsStopsThePipeline`).

**Gate (narrow):** `swift test --package-path native/desktop-mac` → `Executed 134
tests, with 1 test skipped and 0 failures` (the skip = the opt-in sweep). No TS
file touched, no changelog fragment (this doc's owner rule).

**Drift from Implementation:** the budget test is renamed
`testEveryIdrFitsTheBudgetAtSixMegabits` → `testEveryKeyframeFitsTheBudgetAtSixMegabits`
(it asserts every keyframe, asked or not); `StreamLifecycle` lives in
`Stream.swift` (no new file for a 120-line class); `StreamPipeline.lifecycle` is
internal so the teardown is unit-tested; `captureStopped()` calls `stop()`
directly instead of hopping to `queue` (stop() is thread-safe now).

**Unverified:** the real start/stop interleaving against a live `SCStream` (needs
capture + the TCC grant) — covered by the seam's tests, to be re-checked in LV1c
when `stop()` is called from the latch thread; a real stream error (grant revoked
mid-stream) is likewise LV1c territory.

### Fix round 2

*— claude-opus-5-5, 2026-12-04 (executor of Review round 2; the harness does not
expose the model id — recorded as this session's Claude model)*

One finding, the MEDIUM left over from #2. Fixed; the rest of Review round 2's
verdict stands unchanged.

**#2 (MEDIUM) — a `stop()` that lands before or during `start()` wins.**
Root cause: `StreamLifecycle` kept ONE bool `stopped = true` for both «never
armed» and «stopped», and `arm()` cleared it unconditionally — and `start()` armed
AFTER its first await (`SCShareableContent`), so a stop landing in that window
was overwritten and capture, the tick timer and `NoDisplaySleep` all started.
Now (`Stream.swift`): a three-state `Stage` (`idle`/`running`/`stopped`);
`arm()` returns `Bool` and refuses unless `idle`; `markStopped()` records the
stop from `idle` too (it used to be dropped); `isStopped` = `stage != .running`,
`isRunning` = handle adopted and still running; the three `adopt(…)` guards test
`stage == .running`. `start()` arms at its ENTRY, before any await, and returns
done if `arm()` is false, plus one early bail right after the await so no capture
or encoder is created for a stop that landed during it. `arm()` is
`@discardableResult` and the pipeline-level test is the only caller that needs
the value.

RED, on the pre-fix code, on the assertions (not imports):

```
StreamLifecycleTests.swift:86: XCTAssertTrue failed - the stop is recorded, not dropped
StreamLifecycleTests.swift:88: XCTAssertTrue failed - a later start() may not arm over a stop
StreamLifecycleTests.swift:89: XCTAssertFalse failed - a later start() adopts nothing
StreamLifecycleTests.swift:90: XCTAssertFalse failed
testAPipelineStoppedBeforeStartNeverStarts: failed: caught error:
  "HelperError(code: "no_permission", message: "Screen Recording")"
   (start() went on to ScreenCaptureKit after a recorded stop — the property)
Executed 2 tests, with 5 failures
```

Green after: `Test Case … testAStopBeforeStartIsRecordedAndRefusesToArm passed`,
`testAPipelineStoppedBeforeStartNeverStarts passed` (the pipeline test now returns
at `start()`'s entry, so it never touches ScreenCaptureKit — 0.001 s).

Mutations (both reverted, tree clean):
- `arm()`'s guard neutered (`stage == .idle || true`) = the pre-fix «arm clears
  the stop» → both new tests red: `:87 XCTAssertFalse failed - a later start()
  may not arm over a stop`, `:90`, and the pipeline test throws `no_permission`.
- `guard lifecycle.arm() else { return }` moved back BELOW the
  `SCShareableContent` await = the pre-fix placement → the pipeline test red with
  `failed: caught error: "HelperError(code: "no_permission")"`, i.e. it pins «arm
  at the entry point», not merely «arm exists».

Tests: `testAStopBeforeStartLeavesTheStageDisarmed` (it pinned the OLD, buggy rule
that a pre-start stop is dropped) is replaced by
`testAStopBeforeStartIsRecordedAndRefusesToArm`, and
`testAPipelineStoppedBeforeStartNeverStarts` covers the `StreamPipeline.start()`
side the old test explicitly could not.

**Gate (narrow):** `swift test` in `native/desktop-mac` → `Executed 135 tests,
with 1 test skipped and 0 failures` (skip = the opt-in QP sweep; 134 before, one
test replaced by two). No TS file touched → no `bun run lint`/`typecheck` surface,
no changelog fragment (owner rule for this doc).

**Unverified:** the same interleaving against a live `SCStream` (LV1c): a real
stop from the latch thread during a real `SCShareableContent` await. The seam now
records the stop, so the only remaining risk is the OS call itself.

## Review

*— claude-opus-5-5, 2026-12-04 (fresh context; SAME model as planner and resuming executor — shared blind spots possible)*

**Verdict: REQUEST-CHANGES**

1. **HIGH — the half→full-res ramp breaks both the budget and decodability**
   (`Stream.swift:312-317,559`; `KeyframePolicy.swift:153-156`). When
   `halfResUntil` passes, the pipeline switches to the full-res VT session with
   no forced IDR and no floor. *Start:* that session's first frame is VT's
   implicit IDR at floor 0 — measured **270 964 B at frame 30 (1.8× the
   150 000 B budget)**. *Resume:* the full-res session already exists, so frame
   120 is a **P-frame** (`key=false`, 18 566 B) referencing a pre-hidden picture
   under a different SPS than the receiver's last IDR → undecodable until a
   PLI round trip. `KeyframeBudgetTests` hides this: its first request sits
   exactly on frame 30 (= the ramp end) and the run stops at frame 100, inside
   the resume ramp (`KeyframeBudgetTests.swift:99-101`), and it only records
   *asked* IDRs (`:141`). Evidence: temporary mutation (request 30→40, 130
   frames, log every AU), reverted, tree clean:
   `MUT frame=30 scale=1.0 asked=false key=true bytes=270964` ·
   `MUT frame=120 scale=1.0 asked=false key=false bytes=18566`.
   Fix direction: the ramp end is a policy event (forced, floored IDR on the
   full session), and the test must cover both ramp ends and record every
   keyframe.
2. **MEDIUM — `stop()` racing `start()` leaks capture + power assertion**
   (`Stream.swift:136-151,156-171`). `stop()` during `await startCapture()`
   sets `stopped`, finds `stream == nil`; `start()` then stores the stream,
   starts the timer and takes `NoDisplaySleep`; every later `stop()` is a
   no-op (`guard !stopped`). Display never sleeps; capture runs until helper
   exit. `stop()` also mutates `stopped`/`stream`/`assertion` off `queue`
   while `step` reads them on it (unsynchronised). LV1c will call `stop()`
   from the latch thread, so this must be settled here.
3. **MEDIUM — an SCStream that dies is streamed as a frozen «live» window**
   (`Stream.swift:37`, no `stream(_:didStopWithError:)`). After an error
   (grant revoked, display reconfig) no frame arrives; `tick` reports `idle`,
   the window is still on screen → watchdog `noChange` → `streamRepeatDue`
   re-encodes the last frame at 30 fps indefinitely, assertion held. Needs a
   delegate stop path (→ `stopped` + `stop()`).

**Gate:** `swift test` 123 executed, 1 skipped (opt-in sweep), 0 failures;
`bun run lint` clean; `bun run typecheck` clean; `bun run test` run 1 = 24 630
pass / 16 skip / 1 fail, two re-runs with no fail line — no TS file in the
diff, so a flake not attributable to this branch. Mobile e2e not run (no mobile
change).

**Attacks tried:** ramp transitions (→ #1); start/stop concurrency (→ #2);
SCStream error path (→ #3); watchdog stale-`complete` resume — holds (`tick`
feeds `idle`, so resume needs a real `complete` frame); hidden-path encoding —
holds (`noChange` returns while hidden, `requestKeyframe` guarded);
`stillLeased` before every submit — holds (`step` and `submit`); privacy grep
of the diff (paths, IPs, names) — clean. Mutations listed in Execution not
re-run except via #1's harness.

**Executor behaviour:** honest drift list (QP-floor restore deadlock is a good
catch); but the budget test's event placement masks the one transition the
policy owns, so the «number measured is the number shipped» claim
(`KeyframeBudgetTests.swift:69-71`) does not hold.

### Round 2

*— claude-opus-5-5, 2026-12-04 (fresh context, same model as round 1; reviewed `git diff HEAD~1` = deb0fa2b)*

**Verdict: REQUEST-CHANGES** (one MEDIUM left over from #2; #1 and #3 fixed)

- **#1 fixed.** The end of the half-size stretch is now a forced IDR at full
  size with the floor installed (`rampEndDue`). Mutation `rampEndDue → false`
  turns 3 policy tests red, and the budget test goes red three ways:
  `ramp@30 … 270964 B > 150000`, `frame@125 0.5→1.0` (a resolution change with
  no IDR), and labels missing `ramp@30`.
- **#3 fixed.** `stream(_:didStopWithError:)` → `captureStopped()` → `stop()`.
  Mutation: an empty `captureStopped` turns
  `testACaptureThatStopsUnderUsStopsThePipeline` red.
- **#2 mostly fixed.** `StreamLifecycle` locks the stopped flag and the
  resources. Mutation: dropping the `!stopped` guard in `adopt(_:)` turns 2
  lifecycle tests red. **Still open (MEDIUM):** `start()` arms the lifecycle at
  `Stream.swift:218`, after its FIRST await (`SCShareableContent`, `:189`).
  A `stop()` that lands during that await finds `stopped == true` (the initial
  state), so `markStopped()` returns false and nothing is recorded. `arm()`
  then sets `stopped = false`, and capture, the tick and `NoDisplaySleep` all
  start. `testAStopBeforeStartLeavesTheStageDisarmed` pins this for
  `StreamLifecycle` alone, but `start()` re-arms regardless. A lease-end
  stop is still caught by `stillLeased` on the first tick. A non-lease stop
  (LV1c `stream_stop`, LV1b sidecar gone) during that await is lost, and the
  stream keeps running until the lease ends. Fix direction: arm at `start()`
  entry, before any await, and bail out (or refuse to adopt) once stopped. Add
  a test where a stop that lands before adopt wins.

**Gate:** `swift test` 134 run, 1 skipped (opt-in sweep), 0 failures;
`bun run lint` clean; `bun run typecheck` clean. All mutations were reverted and
`git status` is clean.

### Round 3

*— claude-opus-5-5, 2026-12-04 (fresh context, same model as rounds 1–2; reviewed `git diff HEAD~1` = 7c5354f4)*

**Verdict: APPROVE**

- **Round-2 MEDIUM fixed.** `StreamLifecycle` now has three stages
  (`idle | running | stopped`). A `stop()` that lands before `start()` is
  recorded, and `arm()` refuses once stopped. `start()` arms at its entry and
  checks again after its first await. `adopt` still refuses anything that is
  not `running`, so a stop at any point during `start()` wins. Mutation:
  making `arm()` unconditional turns 2 tests red (5 failures in all), including
  the new test at pipeline level, `testAPipelineStoppedBeforeStartNeverStarts`.
- **Regressions checked:** a pipeline can no longer start again after a stop
  (one-shot, which suits a lease); a failed `start()` leaves the stage
  `running` with nothing adopted, and a later `stop()` releases nothing. Both
  are harmless.
- **Nits (no change needed):** `start()` returns without throwing when a stop
  already landed, so LV1c must check `isRunning`, not just the absence of an
  error. The test comment's «arm after the first await → red» no longer holds
  under the three-stage design; that is harmless, because the stop is recorded
  whenever it lands.

**Gate:** `swift test` 135 run, 1 skipped (opt-in sweep), 0 failures;
`bun run lint` clean; `bun run typecheck` clean. The mutation was reverted and
`git status` is clean. Every round-1/2 finding is closed. The reviewer is the
same model family as the planner; for this load-bearing sub-slice, LV1c should
get a reviewer from another model family.
