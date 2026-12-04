# feat/live-lv1b — media sidecar (pion) for the leased-window stream

> **Status:** implementation (APPROVED, orchestrator-delegated 2026-12-04)
> **Branch:** `feat/live-lv1b`
> Type: feat · **Size:** M · **Blast:** cross-module (new Go binary, helper internals, build script) · **Suited:** Opus executes; mandatory fresh-context Review, preferably another model family, red-teaming «no media after the lease ends»
> **Changelog:** none — owner rule: EXPERIMENTAL, flag off, no fragment until the owner has tested a dev build. Nothing in this slice is user-visible.

## Context

*— claude-sonnet-5-5, 2026-12-04*

Sub-slice LV1b of `docs/feat/live-lv1.md` (slice table `:139`, design `:200`).
LV1a (merged, 748b265b) captures and encodes the leased window but hands the
access units to a `sink` closure with no peer. LV1b builds the peer: a pion (Go)
sidecar that sends them as WebRTC, and the helper code that spawns, feeds and
reaps it. Binding inputs: stack (b) and pion v4 from E9
(`docs/eval/desktop-live-video.md:1277`, «What LV1 must build» `:1466`, pinned
module table `:1554-1569`); premise A (stream only while the leased window is
visible); parent decisions OD6, OD7, OD11, OD14 (`docs/feat/live-lv1.md:283-291`).

**Not in this slice:** helper ops, TS wire, RPC, config flag, daemon, client
(LV1c); phone (LV1d); TURN/STUN (LV4). After LV1b nothing in production
constructs a sidecar or a `StreamPipeline`.

**Repro** (capability missing, 2026-12-04, this branch = `main`):

```
$ ls native
desktop-mac  desktop-win  voice-mac            # no media-sidecar
$ grep -rn "StreamPipeline(" native/desktop-mac
native/desktop-mac/Tests/TentacleDesktopTests/StreamLifecycleTests.swift:116: …   # tests only
$ grep -rn posix_spawn native/desktop-mac/Sources   # only Disclaim.swift: no sidecar spawn
```

## Implementation

*— claude-sonnet-5-5, 2026-12-04*

**APPROVED** (owner delegated the details; no choice below weakens an AGENTS §7
trust rule).

### Load-bearing assumption

**The sidecar can only send what the helper writes to it, so ending the writes
and the process ends the stream: the lease stays enforced in the helper.**
The pipeline asks `stillLeased` before every step and submit
(`native/desktop-mac/Sources/TentacleDesktop/Stream.swift:357,413`), drops an
access unit still in flight after a stop (`:433-435`), and reaches the outside
only through `sink` (`:143,443`). The sidecar gets encoded bytes over one
inherited descriptor; it never captures. E9 recorded the same property
(`docs/eval/desktop-live-video.md`, decision-rule table after `:1277`).

What this does NOT give by itself: bytes already queued (helper write queue,
pion pacer) at lease end. The design below discards the first and kills the
process holding the second.

### Preconditions

- Access unit: Annex-B, SPS/PPS before each IDR, keyframe flag, pts
  (`Stream.swift:27-33,774-788`); pts has a 1 ms timescale (`:421`).
- Keyframe request entry point exists and is thread-safe
  (`Stream.swift:292-308`).
- `VideoEncoder.setBitrate` exists (`:675-679`), but `StreamPipeline.targetBitrate`
  is a `let` (`:140`) and there is no pipeline-level setter: LV1b adds it.
- `stop()` is idempotent and callable from any thread (`:274-288`), but nothing
  tells an owner that the pipeline stopped itself (lease end, dead capture):
  LV1b adds that callback.
- The helper's **stdin/stdout are the protocol wire**
  (`main.swift:89-90`; `Protocol.swift:220`). A child must inherit neither.
- `SIGPIPE` is ignored only in the disclaim wrapper, after it spawned the
  serving child (`Disclaim.swift:79,88`). In the serving process a write to a
  dead socket would kill the helper unless the socket opts out.
- The helper exits when its parent dies (`Disclaim.swift:102`, `main.swift:63`),
  which closes its end of the socket.
- Build: `desktop-build.ts` skips non-macOS (`:31`), copies to `dist/` (`:74`),
  ad-hoc signs with an identifier (`:83`); `dist/` is ignored (`.gitignore:5`).
  CI runs the same script with `--universal` (`.github/workflows/build.yml:136-149`)
  on a macOS runner image that may carry `go`.
- Gate: `bun run check` runs neither Swift nor Go (`package.json:31-34` are
  separate scripts).
- Toolchain: Go 1.23 at `/usr/local/go/bin/go`; E9 built pion webrtc v4.1.6,
  interceptor v0.1.41 with 1.23.12; `@latest` needs Go ≥ 1.24 and silently
  fetched another toolchain (eval, «Disclosure» after `:1563`).

**Not verified by the planner** (Go and web fetch were not permitted in the
planning session): any pion API beyond what E9's sender used
(`.tentacle/tmp/live-e9/gob/main.go`: `gcc.NewSendSideBWE`,
`cc.NewInterceptor`, `ConfigureTWCCHeaderExtensionSender`,
`RegisterDefaultInterceptors`, `RegisterHeaderExtension`, a
`BindLocalStream` playout-delay interceptor, `TrackLocalStaticSample`).
**FlexFEC in the pinned versions is unverified** → step 0.

### Design

**Step 0 — FlexFEC spike (before any other code).** With the pinned modules,
read the module cache and write a loopback test: pion offerer registering
`video/flexfec-03`, our answerer. Keep FlexFEC only if all hold: no version
bump, no Go ≥ 1.24, only public pion APIs, FEC packets observed at the receiver
when offered, and none (and a working stream) when not offered. Otherwise ship
**NACK only**, `answer.fec=false`, and record the reason in Execution (OD14).
No hand-written FEC.

**A. Go module `native/media-sidecar/`** (`go 1.23`, no `toolchain` line, module
versions = E9's `go.mod`/`go.sum`, h1 sums match the eval table; every `go`
call with `GOTOOLCHAIN=local GOFLAGS=-mod=readonly`).

- `framing.go` (pure): `[u8 type][u32 BE length][payload]`. `AU=1`:
  `[u64 BE pts µs][u8 flags, bit0 = keyframe][Annex-B]`. `CTRL=2`: JSON
  `{"t":…}`. Payload ≤ 4 MiB (CTRL ≤ 64 KiB), checked **before** allocating;
  unknown type, short AU or bad JSON = violation → exit non-zero. Unknown `t`
  or member = ignored.
- CTRL, helper → sidecar: `offer{sdp}` (once), `stop{}`. Sidecar → helper:
  `hello{v:1}` (first frame), `answer{sdp,fec,playoutDelay}`, `keyframe{}`,
  `bitrate{bps}`, `state{state:"connected"|"failed"|"closed",reason?}`.
  `reason` is a fixed token (`bad-offer`, `no-h264`, `ice`, `internal`), never
  error text.
- `session.go`: the phone offers, the sidecar **answers**, non-trickle (answer
  sent after gathering completes, bounded 2 s). H.264 Constrained Baseline
  `packetization-mode=1;profile-level-id=42e01f`, `sendonly`; RTCP feedback and
  interceptors as E9 (b2): NACK, RTCP reports, TWCC + GCC with its default
  pacer (initial 6, min 1, max 6 Mbit/s), plus `playout-delay` min 0 / max 0 on
  every packet **when the offer negotiates the extension** (reported in
  `answer.playoutDelay`). Offer > 16 KiB, unparsable, or with no H.264 video →
  `state failed`, exit.
- ICE: `ICEServers` empty, mDNS disabled, UDP4 only (as E9). Loopback
  candidates only through a test-only constructor option, not a flag or env.
- Keyframe: PLI or FIR → `keyframe`; **also one on reaching `connected`** (a
  start IDR encoded before DTLS was up is lost). Coalescing stays in the
  helper's `KeyframePolicy`.
- Bitrate (pure `bitrate.go`): sample GCC every 100 ms, clamp to [1, 6]
  Mbit/s, send only on a change ≥ 5 % from the last sent.
- Sample duration = pts delta to the previous AU (as E9), clamped to
  [1 ms, 1 s]; the first is 33 ms.
- Lifetime (`main.go`): fd 3 only; no flags, env, files or listeners besides
  ICE UDP. EOF or error on fd 3, `stop`, or PeerConnection `failed`/`closed`
  → close the peer (bounded 200 ms, no pacer drain) and exit. The fd-3 read
  loop never waits on pion, so EOF is always seen. Nothing is logged: no SDP,
  candidate or address reaches stdio.

**B. Helper `Sidecar.swift`** (new).

- Pure part: frame codec (same golden bytes as Go,
  `native/media-sidecar/testdata/frames.hex`), CTRL decode, and
  `SidecarBacklog`: pending AUs ≤ 2 MiB; overflow → drop all pending AUs, drop
  non-keyframes until the next keyframe, ask the pipeline for one. CTRL is
  never dropped. A single AU or inbound frame over its cap = violation.
- Spawn: `socketpair(AF_UNIX, SOCK_STREAM)`, both ends `FD_CLOEXEC`,
  `SO_NOSIGPIPE` on the helper's end; `posix_spawn` with
  `POSIX_SPAWN_CLOEXEC_DEFAULT`, `/dev/null` on fd 0/1/2, child end `dup2`ed to
  fd 3 (if it already is 3, move it up first). Path = `tentacle-media-sidecar`
  beside the helper's own executable; **no PATH or env lookup**. Tests inject
  executable + arguments.
- Writes on their own queue: a stalled sidecar never blocks the pipeline queue
  (where `stillLeased` runs). No write progress for 2 s → violation. No `hello`
  within 3 s, or `v ≠ 1` → violation.
- Reap: ONE waiter thread calls `waitpid`; `kill` only under the same lock and
  only while not yet reaped (no pid reuse).
- `stop()` (idempotent, any thread, never blocks): discard the backlog, queue no
  more AUs, best-effort non-blocking `stop`, `shutdown` the socket, `SIGKILL`
  after 500 ms if still alive.
- `onEnd(reason)` fires exactly once: `stopped` (we asked) or `failed`
  (violation, EOF, unexpected exit, `state failed/closed`, spawn failure).
- `SidecarBridge`: binds a `Sidecar` to a small `LiveEncoder` protocol
  (`requestKeyframe`, `setTargetBitrate`, `stop`) that `StreamPipeline`
  conforms to: AU → `send`; `keyframe`/`bitrate` → pipeline; sidecar end →
  pipeline stop; pipeline stop → sidecar stop. LV1c only constructs it and
  should start capture on `state connected`.

**C. `Stream.swift` additions.** `setTargetBitrate(bps)`: on `queue`, clamp,
store, apply `setBitrate(bitrate(for:))` to every live encoder; the IDR budget
follows (it reads `targetBitrate`). `onStop` closure called once, by whichever
`stop()` wins `markStopped()` (including a stop before `start()`).

**D. Build.** `scripts/desktop-sidecar.ts` (pure plan + runner):
`sidecarBuildPlan({ci, goPath, universal})` → `build` | `skip(reason)`. Skip
when `CI` is set (OD11: release unchanged, even though the runner may have go)
or no `go` on PATH. A skip prints why and removes a stale
`dist/tentacle-media-sidecar`. Build: `CGO_ENABLED=0`, `-trimpath` (no build
paths in the binary), `-ldflags=-s -w`, `GOTOOLCHAIN=local`; `--universal` =
arm64 + amd64 + `lipo`; sign like the helper, identifier
`dev.tentacle.desktop.media`. A failed build fails `desktop:build` loudly.
`package.json`: `media:test` = `go -C native/media-sidecar test ./...`.
`build.yml`, release assets and `install.sh` unchanged.

#### Orchestrator decisions

*— claude-sonnet-5-5, 2026-12-04 (owner delegated; recommended option taken)*

| # | Decision | Why |
|---|---|---|
| D1 | FlexFEC by spike with a hard rule; fallback NACK only | pinned versions beat features; API unverified |
| D2 | Sidecar skipped under `CI` | parent says CI unchanged, but «build when go exists» alone would run it there. Executor reports this to be folded into the parent at LV1c |
| D3 | Child gets `/dev/null` on 0/1/2; diagnostics only as fixed tokens over CTRL | protects the helper wire; no addresses in logs |
| D4 | Lease end = discard + shutdown + SIGKILL after 500 ms; no graceful drain | no queued pixels leave after the lease |
| D5 | Sibling path only, no override | the helper holds the Screen Recording grant; it must not spawn an arbitrary binary |
| D6 | `hello{v:1}` version check, no helper protocol bump | stale sidecar fails cleanly |
| D7 | UDP4 host candidates only; IPv6 deferred | E9-measured shape; LV4 revisits ICE |
| D8 | Bridge lives here, wired by LV1c | testable now with a fake encoder |

### Files

In order:
1. `native/media-sidecar/{go.mod,go.sum,framing.go,bitrate.go,session.go,playout.go,main.go,*_test.go,testdata/frames.hex}` (new; `flexfec.go` only if step 0 passes)
2. `native/desktop-mac/Sources/TentacleDesktop/Sidecar.swift` (new)
3. `native/desktop-mac/Sources/TentacleDesktop/Stream.swift` (`setTargetBitrate`, `onStop`, `LiveEncoder`)
4. `native/desktop-mac/Tests/TentacleDesktopTests/SidecarTests.swift` (new), `StreamLifecycleTests.swift` (extend)
5. `scripts/desktop-sidecar.ts` (new), `scripts/desktop-build.ts`, `package.json`, `scripts/test/desktop-sidecar.test.ts` (new)
6. this doc (Execution)

No protocol, daemon, client, tools, config or mobile file. No `protocol.d/` note.

### Failure modes

| Case | Convergence |
|---|---|
| Lease ends / Stop | `stillLeased` false → pipeline stops → `onStop` → sidecar `stop`, backlog discarded, kill ≤ 500 ms |
| Window hidden | no AUs; sidecar and ICE stay up; resume IDR on return. No idle timeout in the sidecar |
| Sidecar crashes / exits | EOF (no SIGPIPE) → `onEnd(failed)` → pipeline stop; reaped |
| Sidecar stalls | backlog bounded; 2 s without progress → kill, `failed` |
| Sidecar ignores `stop` and EOF | SIGKILL, reaped |
| Helper crashes or is killed | socket closes → sidecar exits on EOF; needs no other holder of the helper end (CLOEXEC) |
| Missing binary / spawn error | `failed` at start; no pipeline left running |
| Oversize / garbage frame, either direction | that side ends the stream; no allocation from the claimed length |
| Bad offer, no H.264 | `state failed{reason}`, exit |
| ICE never connects | pion `failed` → exit → `failed`. The 5 s phone timeout is LV1d |
| `playout-delay` / TWCC not offered | stream still works; without TWCC the target stays at 6 Mbit/s |
| Backlog overflow | whole GOP tail dropped, keyframe requested; never an orphan P-frame |
| `stop()` before or during spawn | recorded; the spawned child is killed, nothing adopted |
| No `go`, or `CI` | skip with a message, stale binary removed; LV1c's `probe` will not claim `stream` |

### Tests

Red before green, on the assertion (stub returning the wrong value first; a
missing symbol does not count). No fixed sleeps as sync; wait on the condition
with a timeout that fails.

- Go `framing_test`: golden bytes round trip; split reads; 4 MiB accepted,
  4 MiB + 1 rejected without allocating; unknown type; short AU.
- Go `session_test`, over a real `syscall.Socketpair` with a fake front and an
  in-process pion receiver (loopback): `hello` first; answer; `connected` →
  `keyframe`; injected PLI and FIR → `keyframe`; AU bytes arrive as H.264 with
  SPS/PPS; `playout-delay` bytes 0,0,0 on **every** received packet when
  offered, `playoutDelay=false` and still streaming when not; NACK negotiated;
  FlexFEC per step 0, both directions; bad offer / no H.264 → `failed`;
  answer carries host candidates only, none `.local`.
- Go `bitrate_test`: clamp, 5 % threshold. A GCC target change reaches the front
  as `bitrate` (injected estimator).
- Go `main_test`: the built binary with the socket as `ExtraFiles[0]` exits on
  EOF, on `stop`, and on EOF while negotiating.
- Swift `SidecarTests`, fixtures via `/bin/sh -c` on fd 3: golden bytes; backlog
  overflow rule; child sees no leaked descriptor and writes nothing to the
  parent's stdout; exited child → one `onEnd(failed)`, process survives (no
  SIGPIPE); oversize inbound → killed; stalled reader → killed while the
  caller's `send` returned at once; `trap`-ing child → SIGKILL, `waitpid` reports
  `ECHILD`; after `stop()` no AU reaches the child; missing path → `failed`.
  Bridge with a fake encoder: keyframe, bitrate, end → encoder stop, encoder
  stop → sidecar stop.
- `StreamLifecycleTests`: `onStop` exactly once under two stops and for a stop
  before `start()`; `setTargetBitrate` changes the target used by the policy.
- `desktop-sidecar.test.ts`: `CI` → skip; no go → skip and stale file removed;
  universal → two arches + lipo; env carries `GOTOOLCHAIN=local`; args carry
  `-trimpath`.
- Mutations to run and revert: drop `SO_NOSIGPIPE`; drop
  `POSIX_SPAWN_CLOEXEC_DEFAULT`; don't discard the backlog in `stop`; drop the
  playout interceptor.
- Gate: `bun run media:test`, `bun run desktop:test`, `bun run desktop:build`
  (check sidecar size, signature, `--universal` once), `bun run check`.
  No tracked file may carry a real address, host or user name
  (`scripts/test/no-personal-details.test.ts`).

### Notes / unverified until later slices

- A real phone receiver: WKWebView playing this sender, its mDNS-only offer
  connecting by peer-reflexive candidates, 1440 px H.264 under a level-3.1
  `profile-level-id`, and whether it offers `playout-delay` / FlexFEC (LV1d spike).
- macOS Local Network permission for the sidecar's UDP, expected to attribute to
  the helper (LV1c, on the dev build).
- Below 6 Mbit/s the QP floor only learns from over-budget IDRs;
  `KeyframeBudgetTests` measures 6 Mbit/s only (revisit in LV1c with real GCC).
- RTP timestamps lag one frame after a hidden gap (E9's duration rule).

## Execution

*— claude-sonnet-5-5, 2026-12-04* (resumed from a stopped DeepSeek run, which
wrote the partial Go files; nothing committed)

**Not complete: the Go slice (files 1) is unverified and has known defects.** In
this session `go` commands were refused («requires approval»), so no Go test,
build, spike or mutation was run.

**Load-bearing check: holds** (read in `Stream.swift` before editing):
`stillLeased` precedes the keyframe path, every step and every submit; `deliver`
drops a unit after a stop; encoded bytes leave only through `sink`.

| Slice | State |
|---|---|
| Step 0 FlexFEC spike | NOT DONE: `session.go` hard-codes `fec=false`, no spike or reason recorded |
| A Go module | PARTIAL, unverified |
| B `Sidecar.swift` + tests | DONE |
| C `Stream.swift` additions + tests | DONE |
| D build script, `package.json`, tests | DONE (a real sidecar build was never run) |

**Go: found by reading, to fix with `go` available**
- `newPlayoutDelayFactory` is never added to the registry in
  `newPeerConnection`: no packet is stamped, while `answer.playoutDelay` is
  taken from the offer and says `true`.
- No GCC estimator or pacer: `targetBitrate()` is a constant. The comment there
  says registering `cc` stopped all packets; not re-checked (E9's sender used
  `cc` + `ConfigureTWCCHeaderExtensionSender`). Plan A is not met.
- `startPeer` runs on the fd-3 read loop and waits up to 2 s for gathering, so
  EOF is not seen meanwhile (against «the read loop never waits on pion»);
  `WriteSample` runs there too.
- `main_test.go` is missing. FIR feedback is not declared on the codec.
- `go.mod`: `go 1.23`, no toolchain line, pion versions equal E9's (`ice/v4`
  is now direct). `go.sum` was not compared.
- Removed a stray built binary `native/media-sidecar/media-sidecar` (untracked,
  not built by the planned script).

**As built (Swift, scripts), drift from Implementation**
- Backlog: one unit into an EMPTY backlog is taken even above 2 MiB (≤ 4 MiB
  frame cap), else a large IDR could never leave; a keyframe that overflows
  replaces the pending tail; a keyframe is re-requested on every unit dropped
  while waiting, because `KeyframePolicy` may coalesce away a single request.
- `onStop` is a `StreamPipeline` init parameter. LV1c wiring: build the bridge,
  then the pipeline with `sink: bridge.send`, `onStop: bridge.encoderStopped`,
  then `bridge.bind(pipeline)`.
- The child gets an empty environment. The waiter uses `waitid(WNOWAIT)` and
  reaps under the lock; after an exit the reader has 100 ms to drain.
- `ownSidecarPath()` uses `_NSGetExecutablePath`, not `argv[0]`.
- Residual at lease end: bytes already in the kernel socket buffer can still be
  read by the sidecar before EOF; the kill after 500 ms bounds it.
- Test fact: a shutdown that lands before a shell fixture's own `hello` write
  kills it with SIGPIPE, so the stop tests first wait for a «ready» file.
- No changelog fragment: this doc's header (owner rule, experimental) says none;
  the spawn prompt asked for one.
- D2 (sidecar skipped under `CI`) still has to be folded into the parent at LV1c.

**Red before green** (stubs first): `StreamLifecycleTests` `onStop` 0 ≠ 1 (two
tests), target 6000000 ≠ 2500000 and ≠ 1000000; `SidecarTests` failing on
assertions/timeouts; `desktop-sidecar.test.ts` 0 pass / 7 fail, then 7 / 0.

**Mutations (each reverted)**

| Mutation | Result |
|---|---|
| drop `SO_NOSIGPIPE` | red: the `xctest` process dies |
| drop `POSIX_SPAWN_CLOEXEC_DEFAULT` | red: `testTheChildInheritsNoDescriptorAndNotOurStdout` reads `leak` |
| keep the backlog in `finish` | red: `("900042") is not equal to ("0") - nothing is queued after stop()` |
| drop the playout interceptor | NOT RUN (Go; it is not registered today) |

**Gate (narrow):** `bun run desktop:test` 158 tests, 1 skipped, 0 failures;
`bun test` on `desktop-sidecar`, `no-personal-details`, `task-doc-signatures`
23 pass / 0 fail; `biome check` on the changed TS/JSON clean.
`CI=1 bun run desktop:build`: helper built, sidecar skipped with its message
(`BuildVersion.swift`, rewritten by that script, was restored by hand).
`media:test`, the sidecar's size/signature and `--universal`: not run.

### Fix round 2

*— claude-opus-5-5, 2026-12-04*

Round-2 findings 1 and 2, both HIGH/MEDIUM, both red first. (Note for §10's
different-model check: this fix round runs as the same id as the round-2
reviewer, so that check is unreadable for this round.)

1. **`transport-cc` / `ccm fir` declared** (`session.go:132-152`,
   `newPeerConnection` `session.go:453`). Root cause: our registered codec carried
   no `RTCPFeedback`, and the answer's `rtcp-fb` lines are the intersection of the
   offer's list with ours (pion `rtptransceiver.go:88` for the answer path) — so
   `ConfigureTWCCHeaderExtensionSender` added the extmap but never the feedback,
   and a receiver was never asked for the feedback GCC runs on. New
   `h264SenderCodec()` returns the H.264 parameters plus `transport-cc` and
   `ccm fir` (NACK/NACK-PLI still come from `ConfigureNack`); the answer now says
   `a=rtcp-fb:102 transport-cc` and `a=rtcp-fb:102 ccm fir` when the offer asks for
   them, and only then. Test: the test phone now offers what a browser offers (its
   codec carries the same four feedback entries), and
   `TestSessionStreamsAnAccessUnit` asserts both answer lines.
2. **No orphan P-frame after a drop** (`session.go:220-252`). Root cause:
   `awaitingKeyframe` was only a request-dedup flag: once the queue had room again,
   the next P-frames were enqueued although the unit they reference was dropped.
   `enqueueAU` now drops every non-keyframe while a keyframe is outstanding and
   re-asks on each one (the helper's `KeyframePolicy` may coalesce a single request
   away); a keyframe clears the flag and goes through; a full queue sets the flag
   and asks unconditionally (was: once, via `CompareAndSwap`). Tests:
   `TestDroppedNonKeyframesKeepAsking` (unit: one request per drop, nothing queued)
   and `TestSessionNeverSendsAnOrphanPFrame` (end to end: after the queue drains, a
   P-frame never reaches the track, the keyframe does).

**Mutations (each reverted, file byte-identical to the pre-mutation copy)**

| Mutation | Result |
|---|---|
| register `h264Codec()` instead of `h264SenderCodec()` | red: `answer does not declare "a=rtcp-fb:102 transport-cc"` |
| `else if false && s.awaitingKeyframe.Load()` (enqueue orphans) | red: `sample 9 is the orphan P-frame 00000001419a02` |
| drop the orphan but `return` without re-asking | red: `timed out waiting for a control frame` |

**Gate (narrow):** `go -C native/media-sidecar test ./...` ok (all 13 session/
bitrate/framing/main tests) and `go test -race ./...` ok; `gofmt -l` empty,
`go vet ./...` clean; `bun test` on `task-doc-signatures` + `no-personal-details`
16 pass / 0 fail. Not run here: the full `bun run check` (the orchestrator's
script runs it after this round), Swift and the `--universal` build (neither
touches this change).

### Fix round 4

Review round 3 MEDIUM: `TestSessionNeverSendsAnOrphanPFrame` was flaky (48/600
on unchanged code, 269/600 passing with the fix disabled). Root cause: it opened
the gate on a sleep-poll (`len(sess.aus)==0`) while the read loop could still be
enqueueing IDRs, so late IDRs cleared `awaitingKeyframe` and the P-frames were
legitimately queued; and it never waited for the P-frames to be processed.

Fix (test only, `session_test.go`): no timing as synchronisation. (1) send one
IDR and wait until the writer has taken it (queue empty), so the drop count is
exactly `overflow = 3`; (2) send `auQueueDepth+3` IDRs and read the 3 `keyframe`
requests (the sequential read loop has then enqueued everything) before opening
the gate; (3) wait for exactly `1+auQueueDepth` samples written; (4) send 2
P-frames and read 2 more `keyframe` requests — one per dropped P-frame, so the
drop itself is the barrier (with the drop disabled none arrive and the test
fails instead of racing).

**Proof** (`go test -run TestSessionNeverSendsAnOrphanPFrame -count=600`):
fixed code 600/600 pass, 0 failures; fix disabled (`else if false && …`, plus
`testTimeout` temporarily 300 ms so a failing run is quick) 0/600 pass, 600/600
fail; both reverted (diff is `session_test.go` only). `go test -race -count=1`
for the package ok. Gate: `bun run media:test` ok, `typecheck` and `lint`
clean, full `bun run test` 24638 pass / 16 skip / 0 fail.

*— claude-sonnet-5-5, 2026-12-04*

## Review

*— claude-opus-5-5, 2026-12-04*

**REQUEST-CHANGES.** The Swift half and the build planner hold up; the Go
sidecar is incomplete and its own suite is red. Paths below are under
`native/media-sidecar/`.

1. **HIGH: playout-delay is never applied, and the answer says it is.**
   `session.go:305` builds the registry without `newPlayoutDelayFactory`
   (`playout.go:74`); `session.go:288` reports `playoutDelay:true` from the
   offer. A phone that offers it gets unstamped packets. `bun run media:test`
   FAILS: `session_test.go:421: packet 0 carries no header extension`. Adding
   the one `registry.Add` turns the Go suite green (temporary, reverted).
2. **HIGH: no GCC, TWCC sender extension or pacer.** `session.go:315,418`:
   `targetBitrate()` is a constant, so `bitrate` is never sent. On a LAN link
   below 6 Mbit/s the encoder never backs off: loss, PLI, more IDRs. The
   comment cites a measurement «see Execution»; Execution says «not re-checked».
   `bitrate_test` uses a fake estimator, so it passes without any real one.
3. **MEDIUM: the sidecar cannot end itself on peer `failed`/`closed`.**
   `session.go:391`: `front.Close()` does not interrupt the blocked read of a
   blocking descriptor (`session.go:102`). Probe: closing the sidecar end while
   `run` was reading left `run` running after 15 s. Only the helper's reaction
   to `state` ends the process; if that frame is not delivered or acted on, it
   stays. No test covers it.
4. **MEDIUM: the fd-3 read loop waits on pion** (`session.go:126,263`, and
   `WriteSample` at `:163`). Helper EOF or `stop` during gathering is unseen for
   up to 2 s; AUs sent then back up towards the helper's 2 s write stall.
   `s.sampler` (`:279`, read at `:386` from a pion-callback goroutine) is also
   unsynchronised.
5. **MEDIUM: planned work missing.** Step 0 FlexFEC spike not done, no reason
   recorded (`session.go:287` points at one; OD14). `main_test.go` absent: the
   built binary's exit on EOF, `stop`, EOF while negotiating is unpinned. The
   real sidecar build, size, signature and `--universal` were never run.

**Gate.** `bun run check`: 24638 pass, 16 skip, 0 fail (typecheck, lint clean).
`bun run desktop:test`: 158, 1 skip, 0 failures. `bun run media:test`: **FAIL**
(finding 1).

**Mutations (reverted, tree clean before this section).** Not stopping the
encoder on sidecar end: `testKeyframeBitrateAndSidecarEndReachTheEncoder` red.
Keeping the backlog in `finish`:
`testStopDiscardsTheBacklogAndNoAccessUnitReachesTheChildAfterwards` red.

**Attacks on «no media after the lease ends» (by reading).** `stop()` calls
`onStop` synchronously (`Stream.swift:296`) → `finish` discards and shuts down
under the lock the writer uses: holds. Stop during spawn: child killed, not
adopted: holds. Bind after end: encoder stopped: holds. Bytes already in the
kernel buffer: documented residual, bounded by the 500 ms kill. Privacy: no
owner detail found in the added lines; `no-personal-details` passes.

**Not verified:** Go race detector, a real sidecar build, a real phone.
Premise table and Repro-on-`main` not re-run.

**Executor.** Swift slice careful and honestly reported. Go slice committed with
a red test and code comments claiming results that Execution disowns.

### Fix round 1

*— claude-code-2-1-332, 2026-12-04* (executor of Review round 1; the harness does
not expose this session's model id, so the agent build string is given. Paths
below are under `native/media-sidecar/`.)

Every finding is addressed; no file outside the approved Implementation changed
(no Swift, no TS, no protocol, no wire, no `go.mod`). The one production-code
claim the Review disowned — the comment saying registering `cc` stopped all
packets — was wrong and is deleted: `ConfigureTWCCSender` only adds the TWCC
*generator*, never an estimator or a pacer.

1. **HIGH — playout-delay applied: FIXED.** `session.go:464` registers
   `newPlayoutDelayFactory(s.playout)`; the extension is stamped on every packet
   when the offer negotiates it, and untouched when it does not (**mutation M1**).
   `answer.playoutDelay` is now read from the ANSWER SDP (`:423`) instead of the
   offer, so the field reports what was agreed rather than what was asked.
2. **HIGH — real GCC: FIXED.** `session.go:445-460` registers pion's `cc`
   interceptor around a real `gcc.NewSendSideBWE` (initial 6 / min 1 / max
   6 Mbit/s) and captures the estimator through `OnNewPeerConnection`;
   `targetBitrate` (`:608`) returns `GetTargetBitrate()` clamped, and the initial
   target when there is no estimate (no TWCC, or before the first feedback), so
   the stream never depends on feedback. `ConfigureTWCCSender` is replaced by
   `ConfigureTWCCHeaderExtensionSender` plus our own factory. **The measured
   "no packet is ever sent" did not reproduce**: with the factory registered, the
   existing loopback test still carries SPS/PPS/IDR through the pacer and the
   suite is green, so the pacer is kept. Pinned by
   `TestTargetBitrateComesFromTheEstimator` (real estimator installed, sampler
   reads it, 5 % rule) — **M2a/M2b**.
3. **MEDIUM — the sidecar can end itself on peer `failed`/`closed`: FIXED.**
   `teardown` now calls `shutdownFront` (`session.go:564`) before `Close`:
   `shutdown(SHUT_RDWR)` on the socket wakes the blocked read at once, where
   `Close` alone does not (the Review's 15 s probe). Pinned by
   `TestSessionEndsWhenThePeerCloses`, which closes the pion peer and requires
   `run` to return — **M3**.
4. **MEDIUM — the fd-3 read loop never waits on pion: FIXED.**
   `beginPeer` (`:307`) answers on its own goroutine, so `startPeer` (and its
   bounded gathering) never runs on the read loop; AUs go through one writer
   goroutine over a bounded 8-deep queue (`enqueueAU:220`,
   `startSampleWriter:242`), whose overflow drops the unit and asks for exactly
   one keyframe; `track`, `sampler` and `estimator` are mutex-guarded (the suite
   is `-race` clean). `stop` during a stalled media write is now seen at once —
   **M4**. Honest limit: the answer-side promptness (EOF *while gathering*) is
   not observable on loopback, because gathering completes in milliseconds, so
   **M6** (startPeer back on the read loop) stays green: that half is structural
   per the plan, and only the sample path is pinned by a failing test.
5. **MEDIUM — planned work: FIXED.**
   - **Step 0, FlexFEC-03 → NACK only, `answer.fec=false` (OD14), reason
     recorded.** Spike at `.tentacle/tmp/live-lv1b/fec` (pinned modules only,
     `go 1.23`, no version bump): `webrtc.ConfigureFlexFEC03` is public API in
     webrtc v4.1.6 + interceptor v0.1.41 (`pkg/flexfec`), and with an offer that
     carries `il-03` the answer negotiates it and the sender emits **16 FEC
     packets per 40 media packets**, 0 when the offer omits it (counted by an
     interceptor registered innermost, since a FEC packet injected by the FEC
     interceptor bypasses outer ones). But the pinned module has an FEC
     **encoder only** (no decoder interceptor, and the FEC SSRC is not signalled
     in the answer), so a pion receiver sees no FEC track at all — 0 of 16
     observed. The plan's condition «FEC packets observed at the receiver» is
     therefore not met with public APIs, and the real phone (WebKit) is LV1d.
     NACK only, as the rule requires. The measuring seam, in the scratch module
     (`.tentacle/tmp/live-lv1b/fec`, gitignored, so it will not survive — this is
     the whole of it):

     ```go
     // Our sender: cc + TWCC as in session.go, plus FlexFEC-03. The counter MUST be
     // registered FIRST: a FEC packet injected by the FEC interceptor goes
     // downstream and bypasses any interceptor registered after it.
     sent := &counter{} // add(&rtp.Packet{Header: *header}) keyed by PayloadType
     ir.Add(&countFactory{sent: sent})
     err = webrtc.ConfigureFlexFEC03(fecPT, me, ir) // 120
     // ... NACK, RTCP reports, ConfigureTWCCHeaderExtensionSender
     // phone: recvonly H264 + (when testing) a registered il-03 codec, then read
     // every OnTrack packet and count PT 120 vs PT 102.
     ```

     ```
     $ GOFLAGS=-mod=readonly go run .     # pinned modules, go1.23.12
     sender wrote: media=40 fec=16
     offered=true  media= 40 fec=  0 answerHasFEC=true  tracks=[video/H264]
       sender wrote: media=40 fec=0
     offered=false media= 40 fec=  0 answerHasFEC=false tracks=[video/H264]
     ```
   - **`main_test.go` added**: builds the binary in `TestMain` and runs it with
     the socket as `ExtraFiles[0]` — exits 0 on EOF, on `stop`, and on EOF while
     negotiating a real offer (**M5** pins the exit-code assertion).
   - **Real build run**: `buildSidecar({universal:true})` → Mach-O universal
     (x86_64 + arm64), 16.3 MB, ad-hoc signed, identifier
     `dev.tentacle.desktop.media`. Size, signature and `--universal` are now
     verified rather than assumed.

**Red before green.** Findings 1–2 were red on the pre-fix tree (the Review's
`media:test` failure at `session_test.go:421`, re-shown by M1/M2). Findings 3–4
required the new seam (`newSession`/`run` split, `s.track` behind an interface),
so a pre-fix tree cannot even compile those tests: their non-vacuity is shown by
mutation instead, and the Review's own 15 s probe was the pre-fix observable for
finding 3.

**Mutations (each applied, run, reverted; tree clean before and after)**

| # | Mutation | Result |
|---|---|---|
| M1 | drop `registry.Add(newPlayoutDelayFactory)` | red: `packet 0 playout-delay = , want 000000` |
| M2a | drop `registry.Add(ccFactory)` | red: `the peer connection installed no GCC estimator` |
| M2b | `targetBitrate` returns the constant 6 Mbit/s | red: `targetBitrate = 6000000, want the estimator's 2500000` |
| M3 | no `shutdown(SHUT_RDWR)` before `Close` | red: `run kept running after the peer closed` (3 s) |
| M4 | AU queue send blocks the read loop | red: no control frame reaches the helper (timeout) |
| M5 | exit non-zero on a clean EOF | red: `exited with exit status 1, want 0` |
| M6 | `startPeer` back on the read loop | **green** — see finding 4's honest limit |

**Gate (narrow, this round — the full gate is the orchestrator's).** `bun run
media:test` (`go test ./...`): ok; `go test -race ./...`: ok, no report;
`buildSidecar({universal:true})`: as above. Not run here: Swift
(`desktop:test`) and the TS/JSON lint, because this round touched neither.

**Still unverified:** a real phone (LV1d), macOS Local Network permission for the
sidecar's UDP (LV1c), and whether WebKit accepts this answer's FEC-free profile.

### Round 2

*— claude-opus-5-5, 2026-12-04*

**REQUEST-CHANGES** on `95a4d5cc`. Paths are under `native/media-sidecar/`.

1. **HIGH: the answer does not negotiate `transport-cc`, so round-1 finding 2 is
   only half fixed.** The codec (`session.go:429`) declares no RTCP feedback and
   `ConfigureTWCCHeaderExtensionSender` adds none. Probe (phone offering as a
   browser does): offer has `a=rtcp-fb:102 transport-cc`, answer has only `nack`
   and `nack pli` (plus the extmap). A receiver is not asked for the feedback
   GCC runs on, so the target can stay at 6 Mbit/s and `bitrate` never be sent.
   The plan requires E9's feedback; E9's sender declared `transport-cc` (and
   `ccm fir`, still missing) on its codec. The new test injects a fake
   estimator and the test phone generates no TWCC, so nothing covers this. Fix:
   declare the feedback; assert it in the answer SDP.
2. **MEDIUM: AU queue overflow sends orphan P-frames** (`session.go:220-240`).
   After a drop, later non-keyframes are enqueued as soon as there is room:
   `awaitingKeyframe` only dedupes the request. The plan's overflow rule is
   «never an orphan P-frame». The single request can also be coalesced away by
   `KeyframePolicy` (the reason Swift re-asks on every drop), and then none
   follows. By reading; the stall test asserts only the request. Fix: drop
   non-keyframes until a keyframe is queued, re-asking meanwhile.

**Round-1 findings.** 1, 3 and 5 fixed; 4 fixed for the sample path and the
`sampler` lock (the gathering half has no failing test, as stated).

**Mutations (applied together, each hit its own test, reverted):** no playout
factory; no `shutdownFront`; blocking AU send; constant `targetBitrate`; exit 1
on clean EOF. All red. A phone without TWCC still streams (probe).

**Gate (narrow).** `media:test` ok, `typecheck` and `lint` clean,
`no-personal-details` + `desktop-sidecar` 19 pass / 0 fail. Not re-run: full
`bun run check`, Swift (unchanged), `-race`, the universal build.

### Round 3

*— claude-opus-5-5, 2026-12-04* (same model id as the Fix round 2 executor:
only the context is fresh)

**REQUEST-CHANGES** on `f756fdbc`. Both production fixes hold; one new test does
not.

1. **MEDIUM: `TestSessionNeverSendsAnOrphanPFrame` is flaky and can pass on the
   bug** (`native/media-sidecar/session_test.go:818-860`). `-count=200
   -cpu 1,2,8`, unchanged code: **48 of 600 runs fail** («orphan P-frame»). With
   the orphan-drop branch disabled, a large share of runs PASS (269 of 600 in one
   run). By reading: the wait at `:845` (`len(sess.aus)==0`) can hold while
   overflow IDRs are still unread, and a late one legitimately restarts the
   chain; the wait at `:856` is already true (every earlier sample equals
   `idr.data`), so `stop` can drop the P-frames before they are written.
   `TestDroppedNonKeyframesKeepAsking` cannot cover for it: its queue stays full,
   so it stays green with the branch disabled. Fix: free a queue slot there
   before the non-keyframes and assert nothing is queued (deterministic); give
   the end-to-end test a distinct final keyframe and a real drain barrier, or
   remove it.

**Round-2 findings.** 1 fixed: registering `h264Codec()` turns the answer
assertion red; probe with a feedback-generating pion phone: TWCC packets reach
the sidecar's RTCP reader. 2 fixed in `enqueueAU`; removing the re-ask turns
`TestDroppedNonKeyframesKeepAsking` red; the drop itself is pinned only by
finding 1's test.

**Gate (narrow).** `media:test` ok (single run), `typecheck` and `lint` clean.
Temporary mutations and probes reverted. Not re-run: full `bun run check`,
Swift, `-race`, the universal build, a real phone.

### Round 4

*— claude-sonnet-5-5, 2026-12-04* (the model id this session's harness reports;
rounds 1–3 of this session are signed `claude-opus-5-5`, as its first prompt
asked. Treat the different-model check as unmet for Fix round 4.)

**APPROVE-WITH-NITS** on `71e78b0b`. Round-3's MEDIUM is closed as a MEDIUM; a
much rarer flake remains.

1. **LOW: the orphan test still fails about 1 run in 1000 under stress**
   (`native/media-sidecar/session_test.go:835`). The wait `len(sess.aus)==0` is
   already true before the read loop has enqueued the first unit, so it does not
   show the writer took it. `-count=600`: 600/600 pass. `-cpu 1,2,8`: 1 of 1800
   fails; `-count=2000 -cpu 1,2`: **4 of 4000 fail** (three at `:863`, one at
   `:853`). Both match a writer that starts late (by reading). It fails falsely;
   no false pass was seen. Fix: have `recordTrack.WriteSample` signal on entry
   and wait for that signal. The wait at `:869` is also still already true, so
   this test does not show the final keyframe was written.

**Mutations (reverted).** Orphan-drop branch disabled: 10/10 red (`:863`).
Request sent but P-frame still queued (`return` removed): 200/200 red.

**Gate (narrow).** `media:test` ok, `go test -race -count=1` ok, `typecheck` and
`lint` clean, `no-personal-details` + `task-doc-signatures` 16 pass / 0 fail.
No sleep added as sync; no owner detail in added lines; no changelog fragment;
nothing in the helper's sources constructs a `SidecarBridge` or `StreamPipeline`,
and no `packages/` file changed. Not re-run: full `bun run check`, Swift, the
universal build, a real phone.
