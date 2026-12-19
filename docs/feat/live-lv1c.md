# feat/live-lv1c — wire, lease binding, signalling, flag (live video LV1c)

> **Status:** implementation (APPROVED, orchestrator-delegated 2026-12-04)
> **Branch:** `feat/live-lv1c`
> Type: feat · **Size:** M–L · **Blast:** load-bearing · **Suited:** Opus executes (`go` = `/usr/local/go/bin/go` 1.23 granted to executor and reviewers); mandatory fresh-context Review, ideally from another model family (LV1a Review round 3), red-teaming the lease binding, the single broker, the pod rule and the signalling channel
> **Changelog:** none: owner rule. `desktop.liveVideo` is EXPERIMENTAL and off by default, and no `changelog.d/` fragment is written until the owner has tested a dev build (`docs/feat/live-lv1.md:6,37-38`)

## Context

*— claude-opus-5-5, 2026-12-04*

LV1c is the third sub-slice of `docs/feat/live-lv1.md` (slice table `:136-141`,
section «LV1c — wire, lease binding, signalling, flag» `:219-254`). LV1a
(748b265b) built the helper's capture + encoder pipeline: `StreamPipeline`,
`KeyframePolicy`, `StreamWatchdog`. LV1b (1e01e188) built the pion sidecar and
`SidecarBridge`. Neither is reachable yet: nothing constructs a `StreamPipeline`
or a `SidecarBridge`, and no wire, RPC or config key names a stream. LV1c
connects them, from the helper up to the RPC a paired phone calls. It builds no
phone UI; that is LV1d.

Binding inputs (owner rules carried from the parent, `live-lv1.md:20-40`):
- **Premise A.** A stream runs only while the leased window is visible. When the
  window is minimised, hidden or behind the lock screen, the phone shows «window
  hidden», and the stream resumes by itself. The helper never captures a whole
  display.
- **AGENTS §7 holds unchanged.** A stream exists only inside a live lease, on
  that lease's window. There is ONE broker, and this slice adds no prompt. A pod
  can never start a stream. SDP travels only over the existing authenticated E2E
  (Noise) device channel.
- **Flag.** `desktop.liveVideo` is off by default. No changelog fragment.

**Repro** (capability missing; 2026-12-04, this branch = `main` at 1e01e188):

```
$ rg -n 'stream_start|stream_stop|liveVideo|desktop_live|SidecarBridge\(|StreamPipeline\(' \
    native/desktop-mac/Sources packages/*/src
native/desktop-mac/Sources/TentacleDesktop/Stream.swift:208:        // `stream_stop`, LV1b's sidecar gone) was lost and capture, the tick and
```

The only hit is a comment. No op, method, flag or constructor call exists.

## Implementation

*— claude-opus-5-5, 2026-12-04*

**APPROVED.** The owner delegated the details, and none of the decisions below
weakens an AGENTS §7 trust rule (see «Orchestrator decisions»). The plan
corrects four statements in the parent's LV1c section (OD-C1, OD-C2, OD-C5,
OD-C6). Per `live-lv1.md:67-69`, the executor writes those corrections into the
parent doc first.

### Load-bearing assumption

**A stream can be tied to one live lease token and its window, inside the
helper.** The binding holds without the daemon's cooperation, and every way a
lease ends stops the stream within one pipeline step.

Proof:
- A token carries `window`, `kind` (`lease`/`once`) and a monotonic `expiresAt`
  (`native/desktop-mac/Sources/TentacleDesktop/Control.swift:65-81`).
  `lookup` returns nil for an unknown or expired token, and drops the expired
  one (`Control.swift:190-201`).
- Every lease end removes the token from the latch:
  - `disarm`: `Control.swift:176-186`. The TS release path sends it,
    `packages/tools/src/desktop-leases.ts:535-538`.
  - `stopAll` (hotkey, menu, user input, controls lost): `Control.swift:461-471`,
    `:547-563`, `:570`.
  - The 0.5 s expiry backstop: `Control.swift:568-578`.
  - A helper crash ends every lease on the TS side
    (`packages/cli/src/desktop-link.ts:127`), and the sidecar exits on fd-3 EOF
    (`docs/feat/live-lv1b.md:134-138`).
- An extend re-arms the SAME token and only replaces its expiry
  (`Control.swift:131-137`; `desktop-leases.ts:300`). The stream rightly
  survives an extend.
- `StreamPipeline` asks `stillLeased()` before every step, every keyframe
  request and every submit, and stops when the answer is false
  (`Stream.swift:301-305,382,438`). It captures only
  `SCContentFilter(desktopIndependentWindow:)` of the window it was given
  (`Stream.swift:15,241`). No display filter exists anywhere in it (premise A).
- So with `stillLeased = { latch.lookup(token)` is a `lease` token on the same
  window `}`, no frame is encoded after the lease dies, whatever TS or the
  daemon does. A daemon-side check is UX only (§7).

### Preconditions

- **A pod can never start a stream (structural).** Only `serve` passes a
  `DesktopPort`: `packages/cli/src/serve.ts:725-733,946` and
  `packages/daemon/src/session-host.ts:553-558`. `HostedSession` holds
  `desktop: DesktopPort | undefined` (`hosted-session.ts:1345,1407-1410`), and
  every desktop method answers `gone` without it (`hosted-session.ts:4932-4955`).
  A pod or worker daemon has no port, so it has no path to the helper.
- **Signalling stays on the authenticated E2E channel.** A `device` principal
  exists only after the Noise responder resolves
  (`packages/daemon/src/device-accept.ts:9-13,243-244`), and the relay is one
  more carrier of the same handshake (`:21-23`). `requireDesktopDevice` reads
  the SOCKET's principal and refuses `token`
  (`packages/daemon/src/connection.ts:1151-1156`), exactly as
  `session/desktop_thumbnail` does (`connection.ts:675-679`). SDP is a param of
  a JSON-RPC request on that connection, so the DTLS fingerprints are
  authenticated end to end. No other path carries SDP.
- **Single broker untouched.** The live view rides the lease the person already
  granted (`live-lv1.md` OD3). This slice adds no `PermissionBroker`, prompt or
  `runEngineTui` wiring.
- **A caller names a lease, never a window.** This is the thumbnail rule
  (`packages/protocol/src/desktop.ts:88-99`; `packages/tools/src/desktop.ts:583-614`:
  `liveRecord`, a `record.id === leaseId` check, a shot of `record.lease.window`).
  The helper is stricter still: the window comes from the token, and the request
  carries none.
- **Helper wire is additive.** `perform` dispatches on `HelperOp`, and an
  unknown op answers `bad_request` (`main.swift:108-125`). Events carry no
  `id` (`Protocol.swift:189-212`). TS parses a line as an event before trying
  it as a reply, and a line that is neither kills the child
  (`packages/tools/src/desktop-wire.ts:434-449`). So the helper must never emit
  a `stream` event to a TS that did not start the stream. An old TS never sends
  `stream_start`, so it never receives one.
- **The link's actor-op timeout disarms the token** (`desktop-link.ts:501-512`),
  and that ENDS THE LEASE. A `stream_start` carries `token`, so as written today
  a timeout would revoke the person's lease (OD-C2).
- **The lease store treats any non-`stopped` helper event as an extend**
  (`desktop-leases.ts:465-470`: `stopped` closes, everything else falls through
  to `this.extend(…, INDICATOR)`). Routed there, a `stream` event would lengthen
  the lease by 10 minutes with no person involved (OD-C1).
- **LV1b bridge contract** (`Sidecar.swift:246-263,585-656`; `live-lv1b.md:163-167,324-326`):
  1. Build the bridge with `SidecarEvents` (`onAnswer`, `onConnected`,
     `onKeyframe`, `onBitrate`, `onEnd`).
  2. Build the pipeline with `sink: bridge.send` and
     `onStop: bridge.encoderStopped`.
  3. Call `bridge.bind(pipeline)`, then `bridge.start(offer:)`.
  4. Start capture on `onConnected`.

  `StreamPipeline.start()` returns without throwing when a stop already landed,
  so the caller checks `isRunning` (`live-lv1.md:748-750`). The sidecar path is
  `ownSidecarPath()` (`Sidecar.swift:239`).
- **`desktop_lease` already carries the full state.** It is a `display` update
  (`protocol/src/updates.ts:500,663`) carrying `DesktopLeaseState`
  (`protocol/src/desktop.ts:19-44`), reverse-mapped in
  `client/src/mapping.ts:450-452`. The hosted session re-sends it on any toolset
  `watch` tick (`hosted-session.ts:1515-1516`). The schemas are strip schemas,
  so an older client drops an added optional `live` field.
- **Config:** `desktop` is a strict, file-only object
  (`config/src/schema.ts:700-712`). It is resolved at `resolve.ts:132-135,1033`
  and documented per key in `key-docs.ts:1317-1330`.

### Design

**Helper (Swift).**
1. `Protocol.swift`:
   - `HelperOp` gains `streamStart = "stream_start"` and
     `streamStop = "stream_stop"`.
   - `HelperRequest` gains `offer: String?`. An offer over 16 384 bytes is
     `bad_request`.
   - `FailureCode` gains `unsupported`, and TS's `DESKTOP_FAILURE_CODES` gains it
     too (`Protocol.swift:167` says a new code goes on both ends).
   - `DesktopEvent` gains the kind `stream` with an optional
     `state: visible|hidden|stopped` and a `reason` drawn from the fixed tokens
     `window-hidden|screen-locked|failed|lease-ended|stopped`.
   - `HELPER_PROTOCOL_VERSION` stays 2 (OD8).
2. `LiveStreams.swift` (new). One registry, keyed by token, of `LiveStream`
   entries (a bridge plus a pipeline). It is built around a `LiveStreamFactory`
   protocol, so tests inject a fake and need no SCStream, VT or sidecar.
   - `start(token:offer:)`:
     1. `actingToken` (unknown or expired → `not_armed`).
     2. `armed.isLease`, and `armed.window` parses as a `CGWindowID`. Otherwise
        `not_armed`; a `once` token is refused.
     3. `windowFact` exists (`no_such_window` otherwise).
     4. `requireUsableDesktop`.
     5. The sidecar exists (`unsupported` otherwise).
     6. Stop any earlier stream on this token (the latest start wins, OD10).
     7. Build the bridge and the pipeline with
        `stillLeased = { latch.lookup(token).map { $0.isLease && $0.window == window } ?? false }`,
        then bind.
     8. Await `onAnswer`, bounded by 6 s. A timeout, or `onEnd` arriving first,
        returns `failed` and stops everything.
     9. On `onConnected`, call `pipeline.start()`. A throw, or `!isRunning`,
        stops the stream and emits `stream{stopped, failed}`.
   - `onVisibility` emits `stream{visible|hidden, reason}`. The end (sidecar
     `onEnd`, or the pipeline's `onStop`) emits ONE `stream{stopped, reason}`.
     A per-entry generation number ensures a superseded stream never emits for
     its replacement.
   - `stop(token)` is idempotent. With no entry, the stop is recorded as a
     tombstone, so a `start` still in flight for that token refuses to adopt its
     pipeline. `stopAll()` stops every entry.
3. `main.swift`:
   - `perform` routes the two new ops to `control.streams`.
   - The `disarm` op also calls `streams.stop(token)`.
   - `stream_stop` needs no live token. Like `disarm`, it is idempotent, so a
     stop after the lease ended answers `{}`.
4. `Control.swift`: `stopAll` and `tick` call `streams.stop(token)` for each
   token they remove. This is the prompt path; the per-frame `stillLeased`
   check is the guarantee.
5. `Probe.swift`: the probe gains `stream: true` iff `ownSidecarPath()` names
   an executable file.
6. `StatusModel.swift`: while a stream runs, the pure `statusMenu` adds a text
   entry «Live view on a phone». It uses a shape plus text, never colour alone.

**TS wire and toolset.**
7. `desktop-wire.ts`:
   - `DesktopActorOp` gains `stream_start` and `stream_stop`. They are never
     retried (`:58-63`).
   - `DesktopHelperEvent.event` gains `stream`, plus `state?`.
   - `DesktopProbeResult` gains `stream?: boolean`, and `DesktopOffer` gains
     `stream: boolean`.
   - `unsupported` joins the failure codes.
8. `desktop-link.ts` `disownToken`: for `stream_start` it sends
   `stream_stop {token}` and never `disarm`. `stream_stop` disowns nothing.
   A timed-out live start must never end the lease (OD-C2).
9. `desktop-leases.ts` `onHelperEvent`: the fall-through becomes an explicit
   `event.event === "extend"`, and any other kind is ignored. This is defence in
   depth for OD-C1.
10. `desktop.ts` (toolset). New options `liveVideo?: boolean` (flag on AND
    `offer.stream`) and `changed?: (sessionId) => void` (the watcher fan-out).
    - `liveStart(sessionId, leaseId, offer, owner)`:
      - Returns `disabled` unless `liveVideo` is on.
      - Returns `gone` unless `liveRecord(sessionId)?.id === leaseId`.
      - Otherwise records `{leaseId, token, owner, state}`, replacing an
        earlier owner (latest wins), and calls
        `backend.call("stream_start", {token, offer}, signal)` with an 8 s abort.
      - Re-checks the lease after the await (as `thumbnail`, `:613`). If the
        lease ended meanwhile, it sends `stream_stop` and returns `gone`.
      - Maps helper codes: `not_armed`/`no_such_window` → `gone`,
        `unsupported` → `unsupported`, `busy` → `busy`, anything else →
        `failed`.
    - `liveStop(sessionId, leaseId, owner)` acts only if `owner` still owns the
      stream. It sends `stream_stop` and forgets the entry.
    - `onHelperEvent` handles `stream` itself: it updates the entry's state,
      forgets the entry on `stopped`, and calls `changed`. It never forwards a
      `stream` event to the leases.
    - The existing `watch` listener (`:578-581`) drops the entry when the lease
      row closes, and `helperExited` clears every entry.
    - `bannerOf` adds `live: {available: true, state?, reason?}` only when
      `liveVideo` is on.
11. `cli/src/desktop-link.ts` `desktopToolsetOf` gains the input
    `liveVideo: boolean` and passes `changed`. `serve.ts:725-733` passes
    `config.desktop.liveVideo === true && desktopOffer.stream`.

**Protocol, daemon, client, config.**
12. `protocol/src/desktop.ts`:
    - `DesktopLeaseViewSchema` gains
      `live: z.object({available: z.literal(true), state: z.enum(["visible","hidden"]).optional(), reason: z.string().max(64).optional()}).optional()`.
    - New `session/desktop_live_start` with params
      `{sessionId, leaseId ≤128, offer: string 1..16384}` and result
      `{ok, answer?: ≤16384, reason?: enum disabled|gone|unsupported|busy|failed}`.
    - New `session/desktop_live_stop` with params `{sessionId, leaseId}` and
      result `{ok}`.
    - `methods.ts` gets `Method.DesktopLiveStart` / `DesktopLiveStop` and their
      schema rows, beside `:385-386,577-580`.
13. `daemon/src/desktop-port.ts` gains `liveStart` / `liveStop`.
    `hosted-session.ts` gains `desktopLiveStart(leaseId, offer, owner)` /
    `desktopLiveStop(leaseId, owner)`, which answer `gone` with no port.
14. `daemon/src/connection.ts`:
    - Both methods call `requireDesktopDevice` first.
    - `owner` is a per-Connection opaque id (`randomUUID()` at construction),
      not the device id, because one device may hold two connections.
    - The Connection remembers each `(sessionId, leaseId)` it started.
      `close()` (`:351-371`) stops each one through `desktopLiveStop(…, owner)`,
      so it never stops a newer device's stream.
15. `client/src/remote-client.ts` / `remote-session.ts`: `desktopLiveStart` and
    `desktopLiveStop`, beside `desktopThumbnail` (`:1934`, `:1264-1268`).
16. `config`:
    - `schema.ts`: `desktop.liveVideo?: boolean`.
    - `resolve.ts`: `DesktopConfig.liveVideo: boolean`, default false.
    - `key-docs.ts`: `desktop.liveVideo`, a leaf, `carried: "no"`, summary
      «EXPERIMENTAL: live video of the leased window on a paired phone».

#### Orchestrator decisions

*— claude-opus-5-5, 2026-12-04 (owner delegated; the recommended option is taken each time; §7 check per row)*

| # | Decision | Why / §7 check |
|---|---|---|
| OD-C1 | `stream` events are routed in the toolset and never reach the lease store; the store's extend becomes explicit | Today any non-`stopped` event extends the lease (`desktop-leases.ts:465-470`). Routing `stream` there would lengthen a lease with no person involved. This **strengthens** the "a person extends" rule. Parent's LV1c does not mention it, so the executor fixes the parent |
| OD-C2 | A timed-out or aborted `stream_start` sends `stream_stop`, never `disarm` | `disownToken` (`desktop-link.ts:507-512`) would otherwise end the lease on a slow sidecar. This does not weaken §7: the helper's per-frame check still holds, and the token stays armed only for its lease, which is what the person granted |
| OD-C3 | Capture starts on sidecar `connected`, not on `answer` | LV1b contract. No pixels are encoded before a peer exists |
| OD-C4 | Helper answer timeout 6 s; TS abort 8 s | spawn + `hello` ≤ 3 s and gathering ≤ 2 s (`live-lv1b.md:117-118,155`). The TS abort exceeds the helper's, so the helper's `failed` wins normally |
| OD-C5 | `stream_stop` is idempotent and needs no live token | The parent said both ops need a live token. A stop after the lease ended must succeed, not answer `not_armed`. Stopping is always safe (as `desktop_lease_stop`, `connection.ts:655-665`) |
| OD-C6 | **No `protocol.d/` note** | Two new methods plus one optional field = free under AGENTS §7 forward compat; an older daemon answers `MethodNotFound` and an older client strips `live`. A note would force a needless `PROTOCOL_VERSION` bump that breaks mixed pairs. The spawn prompt's «protocol change → note» is read as the breaking-change rule; `bun run protocol:bump` at merge still regenerates `protocol.json`. Not a trust question |
| OD-C7 | `owner` = a per-Connection nonce; stop and disconnect are owner-scoped; a start from any device replaces the stream (latest wins) | Parent OD10. All callers are the owner's paired devices; a disconnect never kills another device's stream |
| OD-C8 | `stillLeased` also requires the token's window to be unchanged and its `kind` to be `lease` | binds the stream to THAT window, not just a live token (§7 «on that window») |
| OD-C9 | `live` is exposed only when the flag is on AND the probe reports `stream` | flag off ⇒ the lease view, and therefore the phone, is byte-for-byte today's |
| OD-C10 | The orphan P-frame flake (LV1b r4, `session_test.go:835,869`) is NOT fixed here | LV1c touches no Go file (the spawn rule: fix only if that file is touched); recorded in Notes/debt |
| OD-C11 | Parent D2 («sidecar skipped under `CI`», `live-lv1b.md:192,336`) is folded into `live-lv1.md` OD11 by the executor | a doc fix owed at LV1c |

No owner question: no row weakens a §7 trust rule (OD-C1 and OD-C8 tighten
them).

### Files

In dependency order:
1. `docs/feat/live-lv1.md`: write in the corrections OD-C1, OD-C2, OD-C5 and
   OD-C6, plus the fold-in OD-C11.
2. `packages/protocol/src/desktop.ts`, `packages/protocol/src/methods.ts`
   (+ `packages/protocol/test/desktop-wire-d4.test.ts` or a new
   `desktop-live.test.ts`).
3. `packages/config/src/schema.ts`, `resolve.ts`, `key-docs.ts` (+ their
   tests).
4. `packages/daemon/src/desktop-port.ts`, `hosted-session.ts`, `connection.ts`
   (+ `packages/daemon/test/desktop-live-rpc.test.ts`, new, modelled on
   `desktop-lease-rpc.test.ts`).
5. `packages/client/src/remote-client.ts`, `remote-session.ts` (+ client
   test).
6. `packages/tools/src/desktop-wire.ts`, `desktop-leases.ts`, `desktop.ts`
   (+ `desktop-wire.test.ts`, `desktop-leases-d4.test.ts`, a new
   `desktop-live.test.ts`).
7. `packages/cli/src/desktop-link.ts`, `serve.ts` (+ `desktop-link.test.ts`,
   `desktop-tools-wiring.test.ts`).
8. `native/desktop-mac/Sources/TentacleDesktop/Protocol.swift`,
   `LiveStreams.swift` (new), `main.swift`, `Control.swift`, `Probe.swift`,
   `StatusModel.swift` (+ `ProtocolTests.swift`, `ControlTests.swift`, a new
   `LiveStreamsTests.swift`).
9. This doc (Execution).

No `protocol.d/` note (OD-C6). No changelog fragment. No mobile, Go, CI,
release or `install.sh` file.

### Failure modes

**Changed 2026-12-18 (owner: «ok», fix/live-video-encoder).** A person's input while the model holds a lease with a live picture stops only the MODEL. The helper re-holds the lease's stream as a `view` token (same window, 30 minutes from the input) in the view latch, which no acting op reads, so no action can go out; `stopped{user-input}` still reaches TS, which pauses the lease and does NOT end the stream. The picture then ends with Stop, the session ending, its own deadline, the hotkey, the menu, a locked screen or lost controls; neither the pause's 2-minute cap nor the turn ending while paused ends it (next note). A resume arms a new token for the same lease; the stream keeps its old one. This replaces «user input» in the row below.

**Added 2026-12-19 (owner: «sì, lascia il video acceso fino a 30 minuti»).** When nobody presses Riprendi within the pause's 2 minutes, or the turn ends meanwhile, the model gives up as before, but the picture stays on, with the model stopped, for the manual view's 30 minutes counted from the pause (helper: the kept view's own deadline, `KEPT_PICTURE_SECONDS`; TS: `gaveUpPause` keeps the live entry and the state names it as `kept`, with the lease it continues). A new lease on the same window goes on with the same picture and extends its deadline; no second stream. A kept picture never replaces a person's own view, nor the other way round. No acting op can go out meanwhile (the view latch is never read by one). Stop, the hotkey, a locked screen, lost controls and the end of the session still end it at once (a never-captured app is refused when a view opens; no check of sites exists). Details: `docs/fix/live-video-encoder.md`, Round 1 fixes.

**Corrected 2026-12-19 (round 2).** The Mac helper cannot pause yet (`controls.pause` is S5 of `feat/desktop-person-pause`). With it, the person's input is the model giving up AT ONCE: `stopped{user-input}` closes the lease with no `disarm`, no Resume is offered, and the picture is `kept` for 30 minutes from the input. The two notes above describe a helper that pauses. In both cases a picture that stops for a moment (the phone in Control Center, a lost peer, an interrupted capture) keeps its hold for 2 minutes and only the same phone may start it again, by the lease's id while paused; the 30 minutes do not restart. Details: `docs/fix/live-video-encoder.md`, Round 2 fixes. Since round 3 a closed socket is such a moment too: the held picture belongs to the paired DEVICE (the socket's authenticated principal), not to the connection.

| Case | Convergence |
|---|---|
| Lease ends by expiry, Stop, hotkey, menu or controls lost (**user input is NOT in this row since 2026-12-18**, see below) | The latch drops the token. The pipeline's next `stillLeased` is false, so it stops; `onStop` stops the sidecar, and the helper emits `stream{stopped, lease-ended}`. Prompt path: `stopAll`/`tick`/`disarm` call `streams.stop`. TS: the lease row closes, so the watch drops the entry. Three independent paths |
| Lease extended | Same token, new expiry (`Control.swift:131-137`). The stream continues |
| Token re-armed for another window, or a `once` token | `stillLeased` false (OD-C8); `stream_start` with `once` answers `not_armed` |
| `stream_start` times out or aborts in TS | `stream_stop` is sent; the lease stays (OD-C2). The helper's tombstone refuses a late adopt |
| `stream_stop` lands during `start` | Tombstone → the start refuses to adopt; `StreamLifecycle` records a pre-start stop (`live-lv1.md:737-743`) |
| Window minimised, on another Space, or screen locked | Watchdog → `stream{hidden, reason}` → the lease view's `live.state = hidden`. The first frame after → `visible` |
| Sidecar missing | `probe.stream` false → no `live` in the view; a direct call answers `unsupported` |
| Sidecar crash, bad offer or ICE fail mid-stream | `onEnd(failed)` → pipeline stop → `stream{stopped, failed}` → entry forgotten, `changed` fires |
| No hardware encoder or no Screen Recording grant | `pipeline.start()` throws or never runs → `stream{stopped, failed}` |
| Helper crash | `helperExited` clears entries and every lease (`desktop-link.ts:127`); the sidecar exits on EOF |
| Requesting device disconnects | `Connection.close` → owner-scoped `desktopLiveStop` |
| Second device starts | The first stream is stopped (its peer fails); the second gets an answer |
| Flag off, old daemon, old helper | Flag off → `disabled`, no `live`. Old daemon → `MethodNotFound`. Old helper → no `stream` fact, so TS never asks (and never receives a `stream` event) |
| Pod, or a token client | Pod: no `DesktopPort` → `gone`. Token principal: `Unauthorized` |
| Offer > 16 KiB or empty | Schema → invalid params, before any helper call |
| A `stream` event for an unknown token | Ignored by the toolset; never reaches the lease store (OD-C1) |

### Tests

Red before green on the assertion. A missing symbol does not count: stub first
(wrong value), then implement.

- **Swift `LiveStreamsTests`** (fake factory, injectable latch clock):
  - Start with an unarmed, `once` or expired token → `not_armed`.
  - The window comes from the token.
  - Capture starts only after `connected`.
  - The stream stops when `stopAll` runs, on expiry via `tick`, and on the
    `disarm` op.
  - The `stillLeased` closure is false after the token is re-armed for another
    window.
  - Stop before or during start → nothing adopted.
  - Latest start wins, and the superseded stream emits nothing.
  - Exactly one `stopped` event per stream.
  - Mutation: `stillLeased = { true }` → the expiry test goes red.
- **Swift `ProtocolTests`:** byte-compared `stream` event lines, `stream_start`
  and `stream_stop` decode, offer cap, probe `stream`.
- **TS `desktop-wire.test.ts`:** a `stream` event parses; the op lists; the
  probe's `stream`.
- **`desktop-leases-d4.test.ts` (OD-C1):** a `stream` event for a held token
  does NOT change `expiresAt`. It is red on today's code.
- **`desktop-link.test.ts` (OD-C2):** a `stream_start` timeout sends
  `stream_stop` and no `disarm`. It is red on today's code.
- **Toolset `desktop-live.test.ts`** (fake backend):
  - `disabled` with the flag off.
  - `gone` on a lease-id mismatch and after the lease ended mid-call.
  - Code mapping.
  - Lease close → entry dropped.
  - Owner-scoped stop.
  - `live` absent with the flag off.
- **Daemon `desktop-live-rpc.test.ts`:**
  - A token principal is refused, with the mutation check: remove
    `requireDesktopDevice` → red.
  - No `DesktopPort` → `gone`.
  - Connection close stops only its own stream (spy port).
- **Protocol:** schema round trips, caps, and `json-schema.test.ts` after
  `bun run protocol:bump`.
- **Config:** default false, strictness, key-docs coverage.
- **Gate:** `bun run desktop:test`, `bun run check`, and `bun run media:test`
  (unchanged; must stay green).

### Notes / debt

- **LOW, from LV1b Review round 4: the orphan P-frame test flakes about 0.1% of
  runs under `-cpu` stress** (`native/media-sidecar/session_test.go:835,869`).
  The waits are already true before the writer starts. Fix: `recordTrack`
  should signal on `WriteSample` entry, and the test should wait for that
  signal. LV1c touches no Go file (OD-C10).
- **Unverified until the dev build:**
  - The real SCStream start/stop when the stop comes from the latch thread.
  - macOS Local Network permission for the sidecar's UDP.
  - The watchdog on a real minimised window and on the lock screen.
  - The power assertion.

  Owner checklist on the Mac: lease a window, start from a test receiver,
  minimise it, lock the screen, press Stop.
- No phone UI here (LV1d); TURN/STUN is LV4.

## Execution

*— claude-opus-5-5, 2026-12-04*

**Load-bearing check re-run first: holds.** `ActionLatch.lookup` drops an
expired token and returns nil (`Control.swift:190-201`); `StreamPipeline`
gates on `stillLeased()` at `Stream.swift:305,382,438`; the only filter is
`SCContentFilter(desktopIndependentWindow:)` (`Stream.swift:241`).

**As built, in plan order (all slices DONE):**
1. `docs/feat/live-lv1.md`: OD-C1, OD-C2, OD-C5 written into the LV1c section
   as marked corrections; OD-C11 (LV1b D2, sidecar skipped under `CI`) folded
   into OD11. OD-C6 needed no edit: the parent already says no `protocol.d/` note.
2. Protocol: `DesktopLeaseViewSchema.live?`, `DesktopLiveStart*` /
   `DesktopLiveStop*` schemas + `DESKTOP_LIVE_SDP_MAX` (`protocol/src/desktop.ts`),
   `Method.DesktopLiveStart/Stop` + rows (`methods.ts`); JSON-schema fixtures;
   `protocol.json` regenerated (`bun run protocol:bump`, no notes → schema
   refresh only). Test `protocol/test/desktop-live.test.ts`: red 5/5 on the
   assertions, then green.
3. Config: `desktop.liveVideo` (schema, `DesktopConfig.liveVideo` default false,
   source `desktopLiveVideo`, key-docs leaf); `docs/guide/configuration.md`
   regenerated by `bun run docs:config` (the T4 test pins it). Red 2/2 → green.
4. Daemon: `DesktopPort.liveStart/liveStop`; `HostedSession.desktopLiveStart/
   desktopLiveStop` (`gone` / `{ok:false}` with no port); `Connection`: both
   methods `requireDesktopDevice`, owner = per-connection `randomUUID()`,
   started `(sessionId, leaseId)` remembered and stopped owner-scoped in
   `close()`. New `daemon/test/desktop-live-rpc.test.ts`: red 4/6 → green.
5. Client: `RemoteClient` / `RemoteSession` `desktopLiveStart/Stop` through
   `desktopRequest` / `desktopCall` (MethodNotFound → `DESKTOP_OLD_DAEMON`, an
   untrusted daemon gets nothing). Stubbed first: red 2 → green.
6. Tools: wire (`stream_start`/`stream_stop` actor ops, `stream` event with
   `state`, probe `stream?`, `unsupported` code); lease store's fall-through is
   now an explicit `extend` (OD-C1: red on today's code — `Expected 601000,
   Received 2401000`); toolset `liveStart/liveStop`, `stream` routing,
   watch-drop, `helperExited` clear, banner `live`. New
   `tools/test/desktop-live.test.ts`: stub red 10/12 → green 12/12.
7. CLI: `disownToken` sends `stream_stop` for `stream_start`, nothing for
   `stream_stop` (OD-C2: red on today's code — timed out waiting for
   `stream_stop`, a `disarm` was sent); `desktopToolsetOf` gets `liveVideo` and
   one `fanOut` for `onChange` + `changed`; `serve.ts` passes
   `config.desktop.liveVideo === true && desktopOffer.stream === true`. Fake
   helper fixture gains `stream_start` (+ `hang-stream` mode) / `stream_stop`.
8. Swift: `Protocol.swift` (ops, `offer`, `streamOffer` cap check, `unsupported`,
   `stream` event + `state`, fixed state/reason tokens; protocol stays 2);
   new `LiveStreams.swift` (registry + `LiveStreamFactory` seam + the real
   `SidecarStreamFactory`/`SidecarLiveStream` following the LV1b bridge
   contract); `Control.swift` (`streams`, `disarm(_:)`, `stopAll`/`tick` stop
   streams, menu `liveView`); `main.swift` routes the two ops; `Probe.swift`
   `stream`; `StatusModel.swift` «◉ Live view on a phone». New
   `LiveStreamsTests.swift` (16) + 3 `ProtocolTests`.

**Drift from Implementation (and why):**
- `DesktopOffer.stream` is `stream?: true`, present only when the probe says
  so (plan: `stream: boolean`). A required field would have touched 24 offer
  literals in tests/hosts; the optional form keeps every existing `toEqual` on
  `offerVerdict` unchanged. `desktopToolsetOf`'s `liveVideo` is optional for
  the same reason (only `serve` sets it; the worker has no port).
- The `disarm` op body moved into `DesktopControl.disarm(_:)` and the offer
  check into `streamOffer(_:)` (`Protocol.swift`): `perform` lives in
  `main.swift`, which the tests cannot call, and the plan requires a
  disarm-op test and an offer-cap test.
- `LiveStreams.start` takes a `preflight` closure (`requireUsableDesktop`) and
  the registry takes `windowExists`, both injectable for tests; `DesktopControl`
  gains defaulted `streamFactory` / `windowExists` init params.
- The Swift registry was written before its tests (not stub-red). Its
  non-vacuity is shown by the mutations below instead.
- A start that fails before its answer (timeout, an end first) is SILENT (no
  `stream{stopped}`): TS already got the failure, and an event could make TS
  forget a newer entry on the same token. A start refused at adoption stops
  its never-started handle.
- Tombstone scope: it refuses a start that BEGAN before the `stream_stop`
  (a stop overtaking at adoption, or while awaiting the answer). A
  `stream_stop` processed before the start's task begins is not a tombstone hit
  (requests run as concurrent tasks); TS only sends `stream_stop` after a start
  timed out or answered, so the wire order makes that case unreachable.
- `media:test` not run here (the Go run needed an approval this session did
  not have); no Go file is touched (OD-C10).

**Mutations (each applied, run, reverted with a byte compare):**

| Target | Red test |
|---|---|
| `connection.ts`: drop `requireDesktopDevice` on live start | daemon «a token socket is refused both methods» |
| `connection.ts`: owner = a constant (not per connection) | daemon «stops only its own stream» |
| `desktop.ts`: drop the flag check | tools «flag off → `disabled`» |
| `desktop.ts`: drop the post-await lease re-check | tools «the lease ends while the helper works» |
| `desktop.ts`: forward `stream` to the lease store | tools «update the view's state … never touching the lease» |
| `desktop.ts`: ignore the owner on stop | tools «only the owner stops» |
| `desktop-link.ts`: drop `changed: fanOut` / `liveVideo` | cli wiring «live video: the flag gates it …» (each) |
| `desktop-leases.ts` fall-through (today's code) | tools d4 «a `stream` event … never extends» |
| `desktop-link.ts` `disownToken` (today's code) | cli link «a timed-out or aborted `stream_start` …» |
| `LiveStreams.swift`: `stillLeased = { true }` | expiry/tick, re-armed window, disarm op |
| `LiveStreams.swift`: ignore the tombstone | «a stop during start adopts nothing» |
| `LiveStreams.swift`: superseded not silent | «the latest start wins …» |
| `Control.swift`: no `streams.stop` in `stopAll`/`tick`/`disarm` | stopAll, expiry/tick, disarm op |

**Narrow gate (this session):** 1453 pass / 0 fail over the 13 touched or
covering TS test files plus all of `packages/protocol/test` and
`packages/config/test`; `swift test` (desktop): 177 executed, 0 failures, 1
pre-existing opt-in skip (`TENTACLE_KEYFRAME_SWEEP`). Per-package `tsc -p`
shows no error in any touched file (the per-package configs carry unrelated
pre-existing noise; the root typecheck is the orchestrator's). `biome check`
on the 27 changed TS files: clean. Full `bun run check` is the orchestrator's
gate.

**Changelog:** none, per this doc's header (owner rule: experimental, flag off,
no fragment until the owner tested a dev build); the spawn prompt asked for
one, as at LV1b.

## Review

*— claude-opus-5-5, 2026-12-04* (fresh context; the executor was DeepSeek, so
another model family, as the header asks)

**Verdict: APPROVE-WITH-NITS.** No HIGH or MEDIUM finding.

**Gate (narrow + static):** the 11 touched TS test files pass (140 tests, 0
fail). `bun run desktop:test` passes (177 tests, 1 skipped, 0 fail).
`bun run lint` is clean and `bun run typecheck` is green. The full
`bun run check` is the merge gate.

**Mutations** (each one reverted; `git status` clean afterwards):
- The store extends on any non-`stopped` event → the d4 test fails (OD-C1).
- `disownToken` sends `disarm` for `stream_start` → the link test fails (OD-C2).
- `requireDesktopDevice` removed from live start → the rpc test fails.
- `Connection.close` stops nothing → the "only its own stream" test fails.
- `stillLeased`: `&&` → `||` → the re-arm test fails (OD-C8). `{ true }` →
  the expiry, disarm and re-arm tests fail.

**§7 checks that hold:**
- Pod: only `serve` passes a `DesktopPort`; with no port the answer is `gone`.
- Single broker: no broker or prompt is added.
- Signalling: both methods require the socket's `device` principal.
- Lease binding: the window comes from the token. `stillLeased` checks a
  `lease` token on the same window, and every stop path in the pipeline
  (`StreamPipeline.stop`) calls `onStop`, even before arm, so the sidecar is
  always stopped.
- Privacy: no IP, user, host or key path appears in the added lines.

**LOW / nits (none blocks):**
1. `desktop.ts` `liveStart`: two concurrent starts from two devices on one
   lease can leave the helper running the earlier request's stream while TS has
   forgotten every entry. `liveStop` and `close` then cannot reach it. It still
   ends with the lease, or when its peer's ICE fails, and stays on the leased
   window.
2. `LiveStreams.swift:124`: the per-frame `latch.lookup` drops an expired
   token before `tick` sees it. During a stream, the helper's
   `stopped{expired}` event and `noteStopped` are then usually skipped. This
   was already possible through `live()` and `isArmed`. The TS store expires on
   its own timer.
3. The helper caps the offer at 16 384 BYTES, and the protocol caps it at
   16 384 CHARACTERS. A non-ASCII offer near the cap answers `failed`, not
   invalid params.

**Executor:** followed the plan and the file order, and made the parent-doc
corrections. Its tests pin the exact properties: every planned mutation turns
a test red.
