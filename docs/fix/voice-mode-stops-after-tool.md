# fix/voice-mode-stops-after-tool — The voice conversation mode stops listening after every tool call

> **Status:** execution (fix round 1 done; the M1 live run pending)
> **Branch:** `fix/voice-mode-stops-after-tool`
> **Size:** M · **Blast:** contained · **Suited:** strong model; standard Review (helper-only code change, the TUI/core get tests only)
> **Changelog:** `changelog.d/voice-mode-stops-after-tool.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-22*

Owner live test, 2026-12-22, M1 test Mac (MacBookPro18,1, macOS 27.3; Italian,
Apple engine, desktop work modes, TUI from the `livetest/2112` build): «la UX non è buona, dopo ogni tool call smette di
ascoltare e devo battere nuovamente /voice per parlarci». The hands-free
conversation mode must keep listening across a whole agent turn (tool calls,
permission asks, turn end) until the person turns it off.

**Evidence (read-only, from the M1):**

- `~/.config/tentacle/sessions/m1-voice-test-4b83c390b19f/e07637e9-….jsonl`: 4
  spoken turns, each starting with a tool call:
  `turn_start` 10:04:17.98 (first tool call round 10:04:20.6), 10:05:09.0,
  10:07:28.4, 10:08:47.8.
- `~/Library/Logs/DiagnosticReports/tentacle-voice-2026-12-22-{100422,100510,100729,100849}.ips`:
  the helper (parent `tentacle`) **crashed** once per turn, 1–2 s after the
  first tool call. The 10:04 report has `captureTime` 10:04:21.21, 0.6 s after
  the round that issued the call.
- `~/.config/tentacle/voice/helper.log`: four times
  `Terminating app due to uncaught exception 'com.apple.coreaudio.avfaudio',
  reason: 'required condition is false: _outputFormat.channelCount ==
  buffer.format.channelCount'`, stack
  `-[AVAudioPlayerNode scheduleBuffer:…]` ← `PlayerNodeOut.schedule` ←
  `Speaker.onBuffer` ← `Speaker.startNext`.
- The output device is `MacBook Pro Speakers`, Output Channels: 2.
- *(Corrected in the fix round.)* The owner's build is not `main`.
  `git diff --stat main livetest/2112`: `native/voice-mac` is **identical**, so
  the helper crash chain below is the owner's. The TS voice path differs by the
  desktop-work-modes code of `feat/desktop-agent-pointer`: `useVoice.ts` +57,
  `voice-conversation.ts` +22, `voice-hold.ts` (new),
  `core/voice/conversation.ts` +13, `core/voice/intent.ts` (new). The TS guards
  of this task run against `main`'s TS, not that path.

Chain: a tool call → the core reducer narrates it
(`packages/core/src/voice/conversation.ts:860-890`, `toolCall` →
`systemSpeak`) → the TUI sends `speak` → the helper's first TTS buffer (mono,
22.05 kHz) is scheduled on a player node wired to the stereo mixer with
`format: nil` (`native/voice-mac/Sources/TentacleVoice/Capture.swift:336`) →
AVFAudio raises an NSException (uncatchable in Swift) → the helper dies → the
TUI, by design (F13), turns the mode off on a helper crash
(`packages/tui/src/useVoice.ts:378-381`). So the trigger is the first `speak`,
not the tool call itself. The narration is simply the first thing ever said in
a turn. The person never heard a single TTS line.

The TUI/core decision side does not release the mic on a tool call, an ask or
the turn end: the reducer emits `unlisten` only from `turnOff` (the explicit
toggle, `conversation.ts:635-649`) and the idle-off rule (`conversation.ts:1065-1083`).

**Repro (red, 2026-12-22, this branch before the fix):**
`swift test --package-path native/voice-mac --filter PlayerNodeOutTests`
(an offline `AVAudioEngine` with the capture engine's exact player wiring, a
TTS-shaped mono buffer):

```
Speaker.swift:323: error: -[…PlayerNodeOutTests testMonoFloatTTSBufferPlaysOnAStereoMixer] : required condition is false: _outputFormat.channelCount == buffer.format.channelCount (com.apple.coreaudio.avfaudio)
Speaker.swift:323: error: -[…PlayerNodeOutTests testMonoInt16TTSBufferPlaysOnAStereoMixer] : required condition is false: _outputFormat.channelCount == buffer.format.channelCount (com.apple.coreaudio.avfaudio)
Executed 2 tests, with 2 failures (2 unexpected)
```

The same exception text as the M1's helper.log.

## Implementation

*— claude-opus-5-5, 2026-12-22*

### Load-bearing assumption

`AVAudioPlayerNode.scheduleBuffer` needs the buffer in the node's OUTPUT
format, and the node's output format here is the mixer's (stereo), because it
is connected with `format: nil` (`Capture.swift:336`). The red test proves this
on an offline engine with the same wiring.

### Preconditions

- `PlayerNodeOut.schedule` is called only from `Speaker`'s serial queue
  (`Speaker.onBuffer`), so a cached converter needs no lock.
- `Speaker` counts a buffer as played only through the `schedule` completion,
  so a buffer that cannot be converted must still complete, or the seq would
  hang until the stall watchdog.

### Design

In `PlayerNodeOut.schedule`, convert every buffer to
`node.outputFormat(forBus: 0)` with an `AVAudioConverter` (rebuilt only when
the source or target format changes, which covers a route rebuild), and
schedule the converted buffer. A buffer that cannot be converted is completed
at once, unplayed. The one-call `convert(to:error:withInputFrom:)` handles
channel count, sample rate and Int16 → Float in one step. No TUI or core
change: the decision side is already right. It gets regression guards only.

### Files

- `native/voice-mac/Sources/TentacleVoice/Speaker.swift`: `PlayerNodeOut`.
- `native/voice-mac/Tests/TentacleVoiceTests/PlayerNodeOutTests.swift` (new).
- `packages/core/test/voice/conversation-keeps-listening.test.ts` (new).
- `packages/tui/test/voice-journey.test.tsx`: one more journey.

### Failure modes

- Converter construction fails (an exotic format), or yields no frames → the
  buffer is refused (`schedule` returns false, a `tts: buffer not playable: …`
  line in helper.log). The speaker emits ONE `tts_failed` for the seq and still
  ends it with `spoken`. The TUI says the text is on screen. No crash, and no
  silent drop. *(Fix round: it was a silent completion.)*
- Route change mid-reply → the target format changes → the converter is
  rebuilt on the next buffer. The route change already `hush`es the queue.
- A buffer already in the target format → scheduled as is.

### Tests

- Swift `PlayerNodeOutTests` (Float32 and Int16 mono 22.05 kHz on a stereo
  48 kHz offline engine): the conversion lands in the node's format, and the
  render's peak shows the buffer was heard. Red before the fix (the exception),
  and red under mutation (`playable` returns the buffer unconverted).
- Core `conversation-keeps-listening`: on → speak → turn with four narrated
  tool calls, an ask and its answer, text, turn end, spoken → no `unlisten`,
  state neither off nor paused. The next utterance sends with no toggle, and
  the explicit toggle still gives `hush, unlisten`.
- TUI journey: the real App over the real RPC stack, a model making two tool
  calls, the fake helper → `speak` sent, no `unlisten`/`cancel`, one spawn, and
  a second utterance reaches the model as the next user turn without `/voice`.

## Execution

*— claude-opus-5-5, 2026-12-22*

1. Evidence from the M1 (read-only ssh: session log, helper.log, crash
   reports, `system_profiler SPAudioDataType`), as recorded in Context.
2. Swift red test written. Red with the M1's exact exception (output in Context).
3. Fix in `PlayerNodeOut` (`Speaker.swift:318-367`). Green.
   - Drift: the first test version also waited for the `.dataPlayedBack`
     completion, which never fires on an offline engine (no device clock).
     The test now asserts the converted format plus the rendered peak, and
     production keeps `.dataPlayedBack`.
4. Mutation: `playable` returns the buffer unconverted → 2/2 red (the
   exception + the format assertion). Reverted.
5. Core guard test: 3/3 green. Mutation `toolCall` → `turnOff`: 3/3 red. Reverted.
6. TUI journey: green. Mutation: the adapter maps `toolStart` to `toggle` → red. Reverted.
   These two guards are green on the pre-fix code too: the bug was never in
   the TS decision. They pin the owner's requirement (tool calls, ask, turn end
   never release the mic; explicit off does) so a later TS change cannot
   reintroduce the symptom.
7. `bun run voice:test`: 91 tests, 0 failures, 1 skipped (the pre-existing
   opt-in hardware test).
8. Gate `bun run check` (2026-12-22): exit 0. Typecheck clean. Lint:
   `Checked 3923 files`, 0 errors / 0 warnings (baseline clean). Tests: 30364
   pass, 29 skip, 0 fail, across 2083 files (95.1 s). None of the skips is in
   the files this task added.

Not covered by an automated test: the desktop work modes' foreground hand-off
/ voice hold. That code is not on `main` (it lives on `feat/desktop-agent-pointer`),
so this branch cannot test it. The M1 trace shows the helper dying on `speak`,
not on a hand-off, but the owner's TS was that branch's (see Context). Not reproduced live: the corrected helper has not
run on the M1 yet. To verify, rebuild with `bun run voice:build`, install it on
the M1, run `/voice`, then ask for a tool → the tool line is spoken and the mode
stays `listening`.

## Review

*— claude-opus-5-5 (fresh context, SAME model as the executor: shared blind spots possible), 2026-12-22*

**Verdict: REQUEST-CHANGES.** The fix is right and proven. The doc has one
false premise, and one planned convergence is a silent drop. Both are small.

### Findings

1. **MEDIUM. False premise (Context, line 1 of the evidence).** «TUI from the
   `livetest/2112` build, whose voice code is the same as `main`» is false.
   `git diff --stat main livetest/2112`: `native/voice-mac` is identical, so the
   crash chain holds for the owner's build. But the TS voice path differs by 388
   lines: `useVoice.ts` +57, `voice-conversation.ts` +22, `voice-hold.ts` (new),
   `core/voice/conversation.ts` +13, `intent.ts` (new). These are the
   desktop-work-modes D5/D7 changes (`onset`/`takeEnd`/held take, the `say`
   line). The owner ran with the work modes, and the TS guards of this branch
   run against `main`'s TS, not that path. Fix: correct the sentence. State
   that the foreground hand-off / voice hold is not on `main`, so it cannot be
   covered here. Record that `feat/desktop-work-modes` must re-run its voice
   journeys (J3, J4) with this helper fix after its merge (or a TODO item).
2. **MEDIUM. Silent drop (`Speaker.swift:330-333`, `:340-363`).** A buffer the
   converter cannot take (or `out.frameLength == 0`) completes unplayed with no
   log and no event. Before, it was a loud crash. Now the voice says nothing
   and nobody knows why. AGENTS §8: «a silent drop is a bug — surface it». The
   speaker already has the channel: `emit(.error(id: nil, code: .ttsFailed, …))`
   (`Speaker.swift:153,180`). Fix: one `tts_failed` per seq (or a helper.log
   line), plus a test where `playable` returns nil.
3. **NIT. Fixed sleep as a sync point (`voice-journey.test.tsx`, the
   `await delay(100)` before answering the `speak`s).** A `speak` sent after
   that loop stays unanswered (AGENTS §9). Poll a condition instead, e.g. until
   no new `speak` arrives / `inFlight` is empty. The `delay` before the
   absence checks (`unlisten`/`cancel`) is acceptable.
4. **Not a defect, but blocks `done`:** no live use yet (AGENTS §10). The task
   stays in `execution` until the M1 run that Execution describes is recorded.

### Gate (re-run, this tip `9b2789dfa`)

`bun run check` exit 0. Typecheck clean. Lint: `Checked 3923 files`, 0 errors,
0 warnings. Tests: **30364 pass, 29 skip, 0 fail, 30393 tests across 2083
files** (135.7 s). Same as Execution. `bun run voice:test`: 91 tests, 0
failures, 1 skipped (the opt-in hardware test). Double-press fix from `main`
(`voice-app`, `voice-press`, `voice-session` tests): 77 pass, 0 fail.
`git status` clean. No trailers in the 3 commits.

### Premise table

| Premise | Result |
|---|---|
| Context symptom: `main`'s `PlayerNodeOut` + mono TTS buffer → `_outputFormat.channelCount == buffer.format.channelCount` | **TRUE.** Re-run: `main`'s `Speaker.swift` (plus a pass-through `playable` so the test compiles) → 2/2 red with this exact exception, `Speaker.swift:323` |
| Root cause from the M1 traces | **Not re-read by me** (no access to the M1). It is reported as read evidence (helper.log stack, 4 `.ips` 1–2 s after each first tool call), not inferred. The exact exception reproduces offline, and the helper code is identical in the owner's build. Proven, with one hop taken on trust. |
| `Capture.swift:336` connects the player with `format: nil` | TRUE |
| `conversation.ts:860-890` `toolCall` → `systemSpeak` | TRUE (`toolCall` at 863, `systemSpeak` at 882) |
| `useVoice.ts:378-381` helper exit while on → `toggle` (mode off) | TRUE (376-381) |
| `unlisten` only from `turnOff` and idle-off | TRUE (`conversation.ts:648`, `:1081`; no other emitter) |
| «livetest/2112 voice code = `main`» | **FALSE** (finding 1) |
| `Speaker.onBuffer` is the only caller of `schedule`, on the speaker queue | TRUE (`Speaker.swift:187-196`; one `PlayerNodeOut()` at `TentacleVoice.swift:326`) |

### Red/green and mutations (each reverted; `git diff --quiet` after each)

- Swift `PlayerNodeOutTests`: red on `main`'s code (above), green on the tip
  (2/2).
- Mutation `scheduleBuffer(buffer, …)` (convert, but schedule the original):
  2/2 red.
- Mutation `turnEnded` → `turnOff`: core 3/3 red, TUI journey red.
- Mutation `askCleared` → `turnOff`: core 3/3 red.
- As Execution says, the TS guards are green on `main` too. The only test that
  is red on the bug is the Swift one, which is correct for a helper-only
  defect.

### Attacks tried

1. **Is the work-modes hand-off another way to the same symptom?** Yes, it
   could be. The owner's build has voice-hold code that is not on `main`
   (finding 1). It cannot be tested on this branch.
2. **Convergence turns loud into silent?** Yes (finding 2).
3. **Route change between `playable` (reads `outputFormat`) and
   `scheduleBuffer`.** The engine is rebuilt on the audio thread while the
   speaker queue schedules, so a stale format could still raise the same
   NSException. The window is microseconds, the race is pre-existing, and it
   is narrowed, not widened. Noted, not a finding.
4. **Per-chunk SRC with `reset()` + `.endOfStream`.** No crash and no
   leftover state. It may click at chunk boundaries (each chunk is flushed
   separately). Only the M1 live run can judge this: listen for clicks.
5. **Explicit off, several tool calls, an ask, turn end.** All covered in
   core. The TUI journey covers 2 tool calls, turn end and a second turn with
   no `/voice`. A TUI-level ask is not covered (core only). Acceptable.
6. **Changelog fragment:** present, user-facing, correct category.

### What holds

The root cause, the fix's mechanism, the Swift red→green, non-vacuity of all
three tests, the gate numbers, and the scope (helper only, tests elsewhere).

### Executor behaviour

Disciplined. Evidence came before the hypothesis, there was a red repro, the
test drift (`.dataPlayedBack` offline) was disclosed, and the TS guards were
honestly labelled green on `main`. One unverified claim was stated as fact
(finding 1).

### Fix round

*— claude-opus-5-5, 2026-12-22*

1. **Finding 1 (false premise).** The Context is corrected: the helper is
   identical between `main` and `livetest/2112`, and the TS voice path is not.
   That TS is the desktop-work-modes code of `feat/desktop-agent-pointer`,
   which is not on `main`. **Follow-up for the orchestrator:** after this fix is
   merged, `feat/desktop-agent-pointer` (doc `docs/feat/desktop-work-modes.md`)
   must re-run its voice journeys with this helper fix: the foreground hold
   (D5), and a voice turn with tool calls through `voice-hold.ts`. Its pending
   live voice run on the M1 must use a helper built from a tip that contains
   this fix.
2. **Finding 2 (silent drop).** `AudioOut.schedule` now returns `Bool`.
   `PlayerNodeOut` returns false for a buffer it cannot convert (or one that
   yields no frames) and writes `tts: buffer not playable: <src> (<n> frames)
   -> <dst>` to stderr (= helper.log). It no longer calls the completion. In
   `Speaker.onBuffer`, a refused buffer is not counted. It emits ONE
   `error{code: tts_failed, "a speech buffer could not be played"}` per seq
   (the `refused` flag, reset with `announced` at seq start and `hush`).
   `speaking` is announced only for an accepted buffer. The seq still ends with
   `spoken` once synthesis is done.
   - Red first: `SpeakerTests.testRefusedBuffersReportOneTtsFailedPerSeqAndTheSeqEnds`,
     with the protocol already returning `Bool` and the speaker still ignoring
     it. 3 assertion failures: 0 `tts_failed`, last message `speaking` not
     `spoken`, still playing.
   - `PlayerNodeOutTests.testAnEmptyBufferIsRefusedAndNeverCompletes`: a
     0-frame buffer on the real node → `false`, with no completion.
   - Mutations (each reverted): drop the once-per-seq guard → 1 failure (2
     `tts_failed`). Ignore the refusal (`guard accepted || true`) → 3
     failures.
3. **Finding 3 (fixed sleep).** The TUI journey no longer sleeps before
   answering the `speak`s. It polls (`until`), answering each `speak` as it
   arrives, until the closing sentence (`Fatto.`) has itself been answered,
   and asserts ≥ 2 answered (the tool line and the reply). The one `delay`
   kept is before the absence checks (`unlisten`/`cancel`), which the review
   accepted. 3 consecutive runs green. Mutation `toolStart` → `toggle`: red.
4. **Gate** (2026-12-22): `bun run check` exit 0. Typecheck clean. Lint:
   `Checked 3923 files`, 0 errors / 0 warnings. Tests: 30364 pass, 29 skip,
   0 fail, across 2083 files (119.5 s). `bun run voice:test`: 93 tests (+2), 0
   failures, 1 skipped (the opt-in hardware test).


### Review round 2

*— claude-opus-5-5 (fresh context, SAME model as the executor: shared blind spots possible), 2026-12-22*

**Verdict: APPROVE.** The three round-1 findings are fixed and proven. The task
stays in `execution` only for the M1 live run (round-1 item 4, AGENTS §10).

**Round-1 findings:**

1. **False premise: FIXED.** Context now matches the code.
   `git diff --stat main livetest/2112`: `native/voice-mac` is identical, and
   the TS voice path differs by 388 lines (`intent.ts` +227, `voice-hold.ts`
   +70, `useVoice.ts` +57, `voice-conversation.ts` +22, `conversation.ts` +13,
   `index.ts` +1). The follow-up for `feat/desktop-agent-pointer` (re-run its
   voice journeys with this helper) is recorded in the Fix round.
2. **Silent drop: FIXED.** `PlayerNodeOut.schedule` returns `false` and logs
   to stderr (`Speaker.swift:350-357`). `Speaker.onBuffer` emits ONE
   `tts_failed` per seq, and the seq still ends `spoken` (`Speaker.swift:194-213`).
   The TUI treats `tts_failed` as a one-time warning and keeps the mode on
   (`voice-conversation.ts:333-345`), so the fix does not bring the symptom back.
3. **Fixed sleep: FIXED.** The journey answers each `speak` with `until` until
   the reply (`Fatto.`) has been answered. The only `delay` left is before the
   absence checks, which round 1 accepted. 3 consecutive runs: 2 pass, 0 fail.

**Gate (tip `b75864f08`):** `bun run check` exit 0. Typecheck clean. Lint:
`Checked 3923 files`, no fixes applied. Tests: **30364 pass, 29 skip, 0 fail,
30393 tests across 2083 files** (141.15 s). `bun run voice:test`: **93 tests,
0 failures, 1 skipped** (the opt-in hardware test).

**Mutations (each reverted, `git diff --quiet` clean after each):**
- `PlayerNodeOut` back to the silent drop (`completion(); return true`):
  `PlayerNodeOutTests` fails 2 checks (`testAnEmptyBufferIsRefusedAndNeverCompletes`).
- `guard accepted || true`: `SpeakerTests` fails 3 checks (0 `tts_failed`,
  last message `speaking`, still playing).
- No once-per-seq guard (`if true`): fails 1 check (2 `tts_failed`).
- Journey, `toolStart` mapped to `toggle`: the journey fails (1 pass, 1 fail).

**Attacks tried:**
1. *Does `tts_failed` switch the mode off (the same symptom by another path)?*
   No: it is non-fatal in the TUI (above).
2. *Refused buffer, then synthesis stalls.* The stall watchdog
   (`stalled`, `!synthDone`) still ends the seq. A refused buffer never
   increments `outstanding`, so nothing waits forever.
3. *Refused buffer, then an accepted one in the same seq.* `speaking` is sent
   after the `tts_failed` and the seq completes on playback. This is coherent.
4. *Log spam.* NIT, not blocking: the stderr line is per buffer, not per seq.
   A whole reply in an unplayable format writes one line per chunk to
   helper.log.

**Tree / trailers:** `git status` clean before this commit. No
`Co-Authored-By`/`Signed-off-by`/"Generated" trailers in `main..HEAD`.

**Executor behaviour:** Disciplined. Each finding was fixed narrowly, red was
shown first (the `SpeakerTests` case), and the mutations were reported
accurately: my re-runs reproduce the same failure counts.
