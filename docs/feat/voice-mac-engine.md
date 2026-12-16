# feat/voice-mac-engine — Mac voice helper v2 (slice C1b)

> **Status:** implementation (APPROVED 2026-12-16, delegated by the owner) · execution done except the live hardware run (see Execution)
> **Branch:** `feat/voice-mac-engine`
> **Size:** M · **Blast:** contained · **Suited:** Sonnet executes; standard in-context Review (no §7 invariant touched)
> **Changelog:** none (the helper's v2 verbs are reachable only from the TUI wiring of C4, `feat/voice-tui-conversation`; C4 adds the fragment)
> **Umbrella plan:** `docs/feat/voice-conversation.md` — this doc is only the pairing for slice **C1b** (table `:366`: "§2; Swift tests · `voice:test` green; `trace` matches C1"). The design (§2 helper protocol v2, `:137-146`) and the C1 findings (`### Spike C1 (Mac) — unattended part`, `:695-806`) live there and are not restated; this doc records the as-built plan, Execution and Review of the slice.

## Context

*— claude-sonnet-5-5, 2026-12-16*

Owner 2026-12-16, «Sì, riparti col Mac»: restart the Mac side of `feat/voice-conversation` (plan APPROVED 2026-11-15). C1 measured four things the V1 helper gets wrong for a hands-free conversation (`voice-conversation.md:788-793`, "C1b changes regardless of the outcome"):

1. capture with `AVAudioSinkNode`: with voice processing on, `installTap` delivers fixed 100 ms blocks and ignores `bufferSize`; a sink node delivers 11.6 ms blocks (`:703`). The V1 helper uses the tap (`native/voice-mac/Sources/TentacleVoice/Capture.swift:163`).
2. VP AGC off: lowers the echo residual ≈ 7 dB, the floor ≈ 9 dB (`:722-731`). V1 leaves AGC on (`Capture.swift:151`, no AGC call).
3. warm each voice at helper start (cold first buffer 196 ms it / 335 ms en, `:719`).
4. the V1 barge-in placeholder is wrong: `windowSpeechProbability` thresholds at −45 dBFS on tap buffers (`TentacleVoice.swift:35-39`), measured 44.5 false barge-ins / 5 min on speakers (`:733`).

Also from the owner's 15 Nov partial run (`.tentacle/tmp/voice-conversation/c1/OWNER-RUN-NOTES.md`, gitignored): a mid-run route change (AirPods connected) hung the engine; an AirPods-as-input VP engine fails to initialise (`-10875`) silently; level-only barge-in on a headset fires on sighs. All three are tagged "finding for C1b".

**Duplex default (the §C1 rule, `:785`).** The owner's short run (`owner-run-short.sh`, 4 barge-ins per route) had not produced numbers when this plan was written: the only `out/owner-*.jsonl` are from 15 Nov (an interrupted run), and the short run's `owner-stderr.log` shows it just starting. So the rule's three conditions (0 false in soak, ≥ 90 % detection, engine stop ≤ 60 ms p50) are **unmet → half-duplex is the default**, on every route. The switch stays a one-flag change for the owner's numbers (below).

**Repro (capability missing, 2026-12-16):** `rg -n "speak|hush|AVAudioSinkNode|isVoiceProcessingAGCEnabled|listen" native/voice-mac/Sources` → no match; `tentacle-voice --version` prints `protocol 1`.

## Implementation

*— claude-sonnet-5-5, 2026-12-16*

**APPROVED** (owner delegated the details, 2026-12-16; no choice here weakens an AGENTS §7 trust rule — the helper is a laptop-local child process, no wire/persistence/pod change).

### Load-bearing assumption

**Helper protocol v2 is a strict superset of v1, and every new line is gated behind a new command**, so the one-shot `ready.v` handshake (`packages/tui/src/voice-protocol.ts:16,253-262`: a helper whose `v` differs is refused and killed) is the only place both ends must change together. Proof: v1 messages in `Protocol.swift:19-31` stay byte-identical; the helper emits `utter/speaking/spoken/bargein` only after `listen`/`speak`, which only a v2 TUI sends; an unknown command is already `bad_request` (`Protocol.swift:95-96`). Pre-public (AGENTS §7): bump both constants (`Protocol.swift:11`, `voice-protocol.ts:17`) in this slice, no `--protocol 1` shim.

### Preconditions

- The helper is NOT a `PROTOCOL_VERSION` peer: `ready.v` is helper-local (`voice-conversation.md:137`); no `protocol.d/` note.
- Dictation (V1, Ctrl+R) keeps working unchanged on the new capture path: `Capture.start/stop/drainWindows/nativeSince` keep their signatures (`Capture.swift:68,86,113,239`); the protocol loop `TentacleVoice.swift:191` does not change for dictation.
- The dedicated audio `Thread` + run loop + keep-alive timer is load-bearing (`Capture.swift:5-25`, tap starved on the cooperative pool); the sink node is created on that same thread. **Re-measure** that a busy pool does not starve the sink (the V1 `pool2` probe pattern) — a precondition checked in Execution, not assumed.
- Mic only runs while capturing (orange dot honest): `listen` starts the engine, `unlisten` stops it (`Capture.swift:239` order: engine first).
- Owner's C1 scratch (`c1probe.swift`, `sinkprobe.swift`) is gitignored: Execution pastes what it reuses.

### Orchestrator decisions

1. **Duplex default: half-duplex** (mic gated while speaking; Esc stops speech — C4's key) on all routes until the owner's short-run numbers pass §C1. Helper flag `--duplex half|full` (default `half`); `full` is what the owner flips after the numbers. Recommended over auto-detecting headsets: no owner data supports `full` on AirPods yet, and a wrong default is a self-interrupting assistant.
2. **Barge-in gate (full-duplex only): level pre-filter + minimum duration, behind a `speechProbability` seam.** `BargeInGate`: post-AEC level ≥ −48 dBFS (AGC off, VP on) for ≥ 60 ms, N=3 consecutive 32 ms speech windows, 1 s debounce (C1 `:722-731,788-793`). **Silero is NOT added here** (it needs an `onnxruntime` dependency in a deliberately dependency-free helper, `Package.swift:5-8`, and C1 never ran it on post-AEC audio, `:805`); the gate takes `speechProbability: (Window) -> Double`, today the level map, so Silero is a one-function swap and a follow-up slice. Consequence recorded: on a headset route level-only gating fires on sighs (owner note), another reason `full` stays opt-in.
3. **Route policy:** VP **on** for the built-in route, **off** when the input route is a Bluetooth headset or when VP init fails (`-10875`), reported as a new `route{reason, vp}` message plus the existing `error` codes — never a silent failure, never a hang.
4. **Changelog:** none in this slice.

### Design

**Protocol v2** (`Protocol.swift`): commands `listen{id,mode:"continuous"}`, `unlisten{id}`, `speak{seq,text,lang}`, `hush{}`. Messages `utter{id}` (the fold's utterance start), `speaking{seq}`, `spoken{seq}`, `bargein{seq,ms}`, `route{reason,vp,output}`; error codes `tts_failed`, `voice_missing` (`voice-conversation.md:141`). `encode` keeps hand-built stable key order (`Protocol.swift:101-103`).

**Capture** (`Capture.swift`): replace `installTap` with an `AVAudioSinkNode` receiver on the audio thread. The IO-thread block only copies channel 0 into a **preallocated SPSC ring** (`Synchronization.Atomic` head/tail; no allocation, no lock on the IO thread); a serial queue drains the ring into `native`/`windows` (existing consumers) and into the gate. `windows` are aggregated to ≥ 32 ms so `vad` cadence is unchanged. `input.isVoiceProcessingAGCEnabled = false` right after `setVoiceProcessingEnabled(true)`. Observe `AVAudioEngineConfigurationChange`: rebuild engine + re-arm VP on the audio thread, emit `route`; on `-10875` retry once with VP off and emit `route{vp:false}`; on repeated failure `error{route_lost}`.

**Speech out** (`Speaker.swift`, new): `AVSpeechSynthesizer.write` buffers → one `AVAudioPlayerNode` per language → main mixer → the VP output, so the TTS is the AEC reference (`:98`). **Warm-up at helper start**: one silent `write` per installed voice (it, en), on a background task, before `ready`. `hush`: `player.stop()` + `synthesizer.stopSpeaking` + drop the queued buffers + cancel the in-flight `speak`s, on the control queue (never the IO thread); it emits **nothing further** for hushed seqs (`:1508`, "a hush the edge honours reports nothing further"). Half-duplex: while any seq is playing, the sink's blocks are discarded (a counter, not a flag race) and no `bargein` is raised.

**Barge-in** (`BargeInGate.swift`, pure, no AVFoundation): fold over `(ms, dbfs)` windows + `playing` + `speechProbability` → `none | bargein(ms)`; on `bargein` the speaker hushes **first**, then `bargein{seq,ms}` is written (`:142`).

**Trace** (`trace --bargein <wav>` in `TentacleVoice.swift:449`): replay a WAV through the gate; prints `bargein @<ms>` or `none`. Used to make "trace matches C1" executable.

### Files

1. `native/voice-mac/Sources/TentacleVoice/Protocol.swift` — v2 commands/messages/codes; `VOICE_PROTOCOL_VERSION = 2`.
2. `.../BargeInGate.swift` (new), `.../Speaker.swift` (new), `.../Ring.swift` (new, SPSC ring).
3. `.../Capture.swift` — sink node, AGC off, config-change/`-10875` handling.
4. `.../TentacleVoice.swift` — `--duplex`, v2 commands in the loop, `trace --bargein`, warm-up before `ready`.
5. `native/voice-mac/Tests/TentacleVoiceTests/` — `ProtocolV2Tests.swift`, `BargeInGateTests.swift`, `RingTests.swift`, `SpeakerTests.swift`; `ProtocolTests.swift` updated for `v:2`.
6. `packages/tui/src/voice-protocol.ts:17` — constant `2`; `packages/tui/test/` handshake test updated (v1 helper now refused, v2 accepted).
7. `docs/feat/voice-mac-engine.md` — Execution, Review.

### Failure modes

| Mode | Converges how |
|---|---|
| AirPods connect/disconnect mid-run (config change) | engine rebuilt on the audio thread, `route` emitted; playback queue dropped with `hush` semantics; never a hang (owner note). |
| VP init `-10875` (Bluetooth input) | retry VP off, `route{vp:false}`; second failure → `error{route_lost}`; stderr never the only signal. |
| `hush` with nothing playing / twice | idempotent, no message. |
| `speak` while hushing / `speak` before warm-up done | queued by seq; a cold voice only costs latency, never an error. |
| Voice not installed for `lang` | `error{code:voice_missing}`, no audio, mode continues. |
| TTS buffer error | `error{tts_failed}`; the seq is reported `spoken` once so the reducer's `inFlight` clears (`:1311` constraint). |
| Ring overrun (drain stalled) | oldest frames dropped, counted, reported once as a `route`-class notice; never blocks the IO thread. |
| Full-duplex echo residual | `BargeInGate` threshold −48 dBFS / 60 ms is the measured floor with no margin (`:732`) → that is why half-duplex is the default. |
| Old TUI ↔ v2 helper (or reverse) | `version_mismatch` at `ready`, helper killed (`voice-protocol.ts:253-262`). |
| stdin EOF | engine stops, mic dot off (`TentacleVoice.swift:349`). |

### Tests

Swift (`bun run voice:test`), each **red first** on the missing symbol/behaviour, then green; non-vacuity by mutation:

- `ProtocolV2Tests`: encode/decode round-trip of every v2 verb; `ready` carries `v:2`; v1 lines unchanged byte-for-byte (golden); unknown command → `bad_request`.
- `BargeInGateTests` (the "trace matches C1" pins): synthetic windows at the measured residual (−47 dBFS for 5 min of 32 ms windows, 14 replies) → **0** barge-ins at −48/60 ms; the same trace at the V1 placeholder gate (−45/100 ms) is not asserted green; speech at −40 dBFS ×3 windows while playing → `bargein` at 96 ms; one 40 ms burst → none; debounce 1 s; `playing == false` → never. Mutation: raise `minms` to 0 → false barge-ins → red.
- `RingTests`: SPSC wrap-around, overrun drops oldest + counts, producer never blocks (bounded-time loop).
- `SpeakerTests` (fake synthesizer/player seam): `hush` stops within one buffer and emits no `spoken` for hushed seqs; double `hush` idempotent; warm-up writes one buffer per voice before `ready`; `tts_failed` still reports `spoken` once.
- Capture (needs a mic → one test gated like `LiveTests`' hardware cases): 3 s capture under 16 pool-saturating tasks keeps ≥ 95 % of realtime (the `pool2` precondition).
- TUI: `voice-protocol` handshake accepts `v:2`, refuses `v:1`.

Core journey: not applicable here (single principal, helper-local); C4 owns the TUI↔helper journey.

## Execution

*— claude-sonnet-5-5, 2026-12-16*

**Load-bearing check (re-run first): holds.** `ready.v` mismatch is refused at `voice-protocol.ts:253-262`; an unknown command is `bad_request`; v1 lines are pinned byte-for-byte by a golden test (`ProtocolV2Tests.testV1LinesAreUnchangedByteForByte`).

**As built (dependency order):**
1. `Protocol.swift` — v2 commands `listen/unlisten/speak/hush`, messages `utter/speaking/spoken/bargein/route`, codes `tts_failed/voice_missing`, `VOICE_PROTOCOL_VERSION = 2`. `speak` is keyed by `seq` and `hush` has no id, so they are decoded before the "command without an id" guard.
2. `BargeInGate.swift` (gate + `UtteranceDetector`), `Ring.swift`, `Speaker.swift` (state machine behind `SpeechSynth`/`AudioOut` seams + `SystemSynth` / `PlayerNodeOut`).
3. `Capture.swift` — `AVAudioSinkNode` into the ring; drain queue builds the take + 32 ms windows; AGC off; Bluetooth input or `-10875` ⇒ retry VP off + `route`; `AVAudioEngineConfigurationChange` ⇒ rebuild on the audio thread + `route{config_change}` (speaker hushed); second failure ⇒ `error{route_lost}`; `cut()` for a continuous listen.
4. `TentacleVoice.swift` — `--duplex half|full` (default half), v2 commands in the loop, warm-up before `ready`, `trace --bargein <wav>`.
5. TUI: `voice-protocol.ts:17` = 2; fixtures in `voice-session.test.ts`, `voice-app.test.tsx`, `voice-protocol.test.ts` moved to v2; new test «a v1 helper is refused».

**Red → green.** Swift tests were written before the symbols existed (red = build failure on the missing symbols: `swift test` printed `switch must be exhaustive` / unresolved `BargeInGate`, `SampleRing`, `Speaker`). The TUI test was red on the property: `Expected: false, Received: true` for the v1 `ready` line, green after the constant moved.

**Mutations (each run, red, reverted):**
- gate `minWindows` 3 → 1: `BargeInGateTests` 6 of 8 fail (including the 5-minute residual trace: false barge-ins).
- `Speaker.hush` without `player.stop()`: `testHushStopsAndReportsNothingFurtherForHushedSeqs` fails.
- ring overflow without counting drops: `testProducerNeverBlocksWithoutAConsumer` fails.

**Gates run:** `swift test` — 56 tests, 0 failures, 1 skipped (the hardware test below). `bun test` on the four voice TUI files + `scripts/test/install.test.ts` + `desktop-helper-protocol-pin.test.ts` — all pass; `biome check` on the changed TS files clean.

**Drift from the Implementation (and why):**
- **Ring uses an `os_unfair_lock` around index arithmetic + memcpy, not `Atomic` head/tail.** Drop-oldest needs the producer to advance the consumer's head, which two atomics cannot do safely. The IO thread still never allocates and never waits on the consumer (bounded µs critical section).
- **The plan's "residual −47 dBFS for 5 min → 0 barge-ins" was inconsistent** (−47 ≥ the −48 floor would fire). The C1 table means *isolated* peaks (p99.9 −47.3, max −40.6) never last 60 ms. The test pins exactly that: −79 dBFS floor + an isolated −41 dBFS window every ~0.5 s for 5 min ⇒ 0 barge-ins.
- **`voice_missing` also emits `spoken{seq}`** after the error (like `tts_failed`), so the reducer's `inFlight` cannot stick. `speak` with no open `listen` ⇒ `error{bad_request}` + `spoken` (the player node lives on the capture engine).
- **Continuous-listen semantics (not in the plan):** `stop{id}` of a `listen` session cuts the take (final), keeps the engine and the id open and re-opens the live feed; only `unlisten{id}` stops the mic.
- **Changelog fragment added** (`changelog.d/voice-mac-engine.added.md`) on the orchestrator's instruction, although the Implementation said none.
- The barge-in gate runs on the capture drain queue (not the 50 ms protocol-loop poll), to keep decision latency low.

**Not verified (needs the Mac with a mic / the owner):** (a) the `pool2` precondition test `CaptureHardwareTests` is opt-in (`TENTACLE_VOICE_HW=1`) and the agent sandbox could not run it; (b) no live run of the helper binary (spawn denied here): sink-node delivery, VP-off fallback, route-change rebuild and real TTS playback through the player node are compiled and unit-tested at the seams only. Verify: `TENTACLE_VOICE_HW=1 bun run voice:test`, then a manual `listen`/`speak`/AirPods-connect run. The task stays in `execution` until that run is recorded.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-16*

Source: the owner's live run 16/12 (speakers: a table knock stopped the reply; AirPods: a heavy breath did; AirPods + VP on: engine start `-10875`).

- **(1) Barge-in needs speech — FIXED.** New `VoiceActivity.swift`: an on-device, dependency-free voicing detector (normalised autocorrelation in 80-350 Hz + a brightness check), the `speechProbability` seam; Silero would need `onnxruntime` in a dependency-free helper, so it stays a swap-in. `BargeInGate` now needs level >= floor AND voicing >= 0.5 for 5 windows (160 ms), one missed window tolerated, 1 s debounce. Window audio reaches the gate through `Capture.onWindow(ms, dbfs, speech)`; `trace --bargein` uses the same path. Fixtures (`VoiceFixtures.swift`, synthesised): knock, thud, breath, rumble, cough must not barge in (16/24/48 kHz); formant phrases (it/en-like, male/female f0) must. Synthesised, not recorded: a recorded-fixture pass on the owner's samples (kept private) is the open verification.
- **(2) VP on Bluetooth — FIXED.** `Capture.bringUp` was already VP off on a Bluetooth input and retried VP off on any failure; now `bluetoothRoute` is exposed, and duplex follows the route via `RoutePolicy.fullDuplex`: `full` on a non-headset route without VP degrades to half, never to no voice. Bug recorded in `docs/library-bugs.md`.
- **(3) Route changes — FIXED.** `RouteRebuilder` (pure, injected scheduler): wait 0.4 s for the route to settle, rebuild, retry at +1.0 s and +2.0 s, then `error{route_lost}` once; a burst of notifications coalesces to ONE rebuild; a stop during the wait keeps the mic off.
- **(4) Defaults — FIXED.** `--duplex auto|half|full`, default `auto`: speakers half, Bluetooth full behind the speech gate; the headset level floor is -55 dBFS.
- **Review round 1 MEDIUM 1 (idle config change rebuilds the engine)** and **MEDIUM 2 (TTS stall watchdog)** were already fixed in `d6bf0a5ae` (`routeChangeAction`, `RouteChangeTests`, the Speaker watchdog).

Red: `BargeInGateTests` did not compile (`extra argument 'speech'`) before the gate change; `RoutePolicyTests` / `VoiceActivityTests` first run: 6 failures on the fixture (a chirp artefact in the synthetic vibrato, fixed in the fixture, not the detector).

Mutations (each red, reverted): gate ignoring the speech probability: `BargeInGateTests` 8 of 14 fail; `RouteRebuilder` generation guard removed: `testBurstOfChangesCoalescesIntoOneRebuild` `3 != 1`; detector without the brightness check and with the periodicity floor at 0: `VoiceActivityTests` 7 failures.

Gate: `swift test` 79 run, 1 skipped (hardware opt-in), 0 failures. Not verified: the real helper on the owner's Mac (AirPods VP-off start, a real knock/breath on live audio, the route-change rebuild); the TUI has no `--duplex` flag to pass, so `auto` applies.

## Review

**Verdict: APPROVE-WITH-NITS** (no HIGH; two MEDIUM, both live-run-only and fixable in a follow-up or before the live run).

Gate: `swift test` 56 run, 1 skipped (hardware opt-in), 0 fail; TUI voice tests 79 pass; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not run (diff touches only voice-protocol constant + 3 voice tests).

Findings:
1. MEDIUM `Capture.swift` `routeChanged`: guard is `engine != nil`, but `stop()` never nils `engine`. A config change after `unlisten`/`stop` (AirPods connect while idle) would rebuild AND start the engine, turning the mic dot on with no listen. Guard on `engine?.isRunning` or a `capturing` flag. PLAUSIBLE (depends on whether macOS posts the notification for a stopped engine).
2. MEDIUM `Speaker.swift` `SystemSynth.synthesize`: `current` clears only on a zero-length buffer / error. If `AVSpeechSynthesizer.write` never delivers the terminal buffer (empty/unspeakable text), `current` stays set and every later `speak` queues forever, with no `spoken` (reducer `inFlight` sticks). No watchdog. Unverified without a live run.
3. LOW `Capture.swift` `routeChanged`: after a successful rebuild no `route{vp}` reports the new VP state (`reason: nil`); `config_change` carries the pre-rebuild `vp`. AirPods to built-in flips VP silently.
4. LOW: `drainTimer` is never cancelled after `stop()` (10 ms wakeups while idle); `.cancel` of a continuous listen leaves `continuous`/observer `listenId` set.
5. Privacy: no owner IP, name, host or key path added (only the pre-existing "MacBook Pro Microphone" fixture string, version bumped).

Premise table: v1 messages unchanged (ProtocolV2Tests golden) TRUE; `ready.v` handshake refuses mismatch (`voice-session.test.ts`) TRUE; dictation signatures kept TRUE; single `Thread` creates the engine TRUE; Atomic SPSC ring FALSE (os_unfair_lock, declared as drift in Ring.swift, acceptable).

Mutation: `BargeInGate.minWindows` 3 to 1 gave 6 of 8 gate tests red (reverted). Removing the `live(job)` check in `Speaker.startNext` stays green, an equivalent mutant (hush already clears `pending` on the queue). Tree clean after revert.

Attacks tried: hush/speak ordering and epoch race (holds); deadlock between `currentSeq` (queue.sync) and the drain queue (none found); ring overrun and wrap (covered by RingTests); half-duplex tail-of-playback echo (low, unverified); `tts_failed` double `spoken` (holds, finishes once).

Not verified: hardware test (`TENTACLE_VOICE_HW=1`) and the live run are the executor's open items, so the task stays in `execution`.

Executor: honest about drift and the unverified live part. Reviewer is the same model family as the executor (claude-sonnet-5-5 vs opus), fresh context, so some blind spots are shared.

*— claude-opus-5-5, 2026-12-16*

### Round 2

**Verdict: APPROVE** (no HIGH/MEDIUM). Gate: `swift test` 79 run, 1 skipped (hardware opt-in), 0 fail; `bun run lint` and `bun run typecheck` clean.

- Round 1 MEDIUM 1 (idle config change rebuilds the engine): fixed, `routeChangeAction` requires `capturing`, re-checked inside the delayed attempt. Mutation (`capturing &&` removed): tests red; reverted.
- Round 1 MEDIUM 2 (TTS stall): fixed with the watchdog `stalled`. Mutation (body disabled): 5 SpeakerTests red, incl. `testASynthesisThatNeverFinishesIsReportedOnceAndFreed`; reverted.
- Fix round 1 (speech gate, `RouteRebuilder`, `--duplex auto`): read, no regression found. Tree clean after the reverts.
- LOW (carried): `WindowObserver` rebuilds the gate on a bluetooth flip and loses its debounce state (harmless). `VoiceActivity` is validated only on synthesised fixtures; recorded-audio and live checks (knock, breath, AirPods) stay open, so the task stays in `execution`.

*— claude-opus-5-5, 2026-12-16*
