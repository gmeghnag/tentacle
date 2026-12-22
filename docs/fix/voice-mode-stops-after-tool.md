# fix/voice-mode-stops-after-tool — The voice conversation mode stops listening after every tool call

> **Status:** review
> **Branch:** `fix/voice-mode-stops-after-tool`
> **Size:** M · **Blast:** contained · **Suited:** strong model; standard Review (helper-only code change, the TUI/core get tests only)
> **Changelog:** `changelog.d/voice-mode-stops-after-tool.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-22*

Owner live test, 2026-12-22, M1 test Mac (MacBookPro18,1, macOS 27.3; Italian,
Apple engine, desktop work modes, TUI from the `livetest/2112` build, whose voice
code is the same as `main`): «la UX non è buona, dopo ogni tool call smette di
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

- Converter construction fails (an exotic format) → the buffer completes
  unplayed. The seq ends normally and the text stays on screen, with no crash.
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

Not covered by an automated test: the desktop work modes' foreground hand-off.
It does not touch the voice path (the M1 trace shows the helper dying on
`speak`, not on a hand-off). Not reproduced live: the corrected helper has not
run on the M1 yet. To verify, rebuild with `bun run voice:build`, install it on
the M1, run `/voice`, then ask for a tool → the tool line is spoken and the mode
stays `listening`.

## Review

*— pending*
