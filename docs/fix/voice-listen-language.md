# fix/voice-listen-language — The voice conversation ignores `voice.language`, and waits 3 s

> **Status:** review round 1 answered (re-review and the owner's live use pending)
> **Branch:** `fix/voice-listen-language`
> **Size:** S · **Blast:** cross-module (TUI ↔ Mac helper wire) · **Suited:** Opus + standard Review
> **Changelog:** `changelog.d/voice-listen-language.fixed.md`, `.changed.md`

## Context

*— claude-opus-5-5, 2026-12-18*

`listen` (the hands-free mode, `/voice`) carried no language, and the Mac helper opened it with a
hardcoded `.auto` (`TentacleVoice.swift:409` on `21370657d`). `auto` is not detection: it is the
Mac's own locale (`Transcribe.swift`, `localeId(for:)`). So with `voice.language: "it"` on a Mac
set to English, dictation (`start{lang}`) heard Italian and the conversation heard English. It blocks
the owner's live voice test.

**Repro** (2026-12-18, `main` at `21370657d`, Mac region language English). The tree's real
conversation adapter drives the real helper protocol loop over stdin/stdout: toggle → `listen` →
`utter` → `vad`/`turn` → `stop` → `final` → send. Only the audio source in `Capture` is replaced, by
synthetic macOS `say -v Alice` WAVs fed at real time into the same ring. The microphone is never
opened, and no human recording is used. Phrases: «apri Mail», «chiudi TextEdit senza salvare»,
«no, l'altra finestra», «scorri verso il basso e rileggi l'errore».

```
== before, voice.language=it
-> {"t":"listen","id":1,"mode":"continuous"}
SENT: Agrimail.
   reply spoken in: en
SENT: To detect, study to sense a salvare.
   reply spoken in: en
SENT: No, l'altra finestra.
   reply spoken in: en
SENT: Scu reverse, il basse, il agile, rore.
   reply spoken in: en
== before, voice.language=auto
-> {"t":"listen","id":1,"mode":"continuous"}
SENT: Agrimail.
   reply spoken in: en
SENT: Q detects, study, sense a salvare.
   reply spoken in: en
SENT: No, l'altra finestra.
   reply spoken in: en
SENT: Scu reverse, il baso, il gilerore.
   reply spoken in: en
```

The setting changes nothing, and the replies follow the misheard language.

## Implementation

*— claude-opus-5-5, 2026-12-18*

### Load-bearing assumption

Every recogniser of a conversation takes its language from the one the take was opened with. True:
`Session.language` is set once, at `start`/`listen`; the two live lanes (final and partial) are opened
by one `LiveTranscription.open(language:)`; the reopening after each `stop` and the batch fallback
read `live.language`. So fixing the opening fixes all four.

### Design

- The TUI sends `listen{id, mode, lang}` with the resolved `voice.language` (`auto|it|en`), taken from
  the adapter's settings, on every (re)listen.
- The helper opens the take with it. `Command.take` (pure, tested) is the one place that says what
  `start` and `listen` ask for. `auto` behaves as before.
- **The helper protocol moves 3 → 4, and `lang` is mandatory on `listen`.** With the same number, a
  new TUI with an old helper would have its `lang` ignored and listen in the wrong language, silently.
  With 4, either mismatch is refused at `ready`, before any `listen`. The TUI's notice now also says
  what to do (update both). This number is local to the helper, unrelated to `PROTOCOL_VERSION`, so
  there is no `protocol.d/` note.
- The `voice.language` docs said the recogniser "detects" with `auto`. It does not; corrected.

### The same class elsewhere

| Where | Verdict |
|---|---|
| Final and partial recognisers, reopening after an utterance, batch fallback | one language per take; correct once `listen` is |
| Language a reply is spoken in | the last utterance's, else the setting (`spokenLang`). It was wrong only as a consequence; correct now |
| `auto`, something spoken before the first utterance | English, even on an Italian Mac. Left: `auto` keeps today's behaviour |
| Language change while listening | cannot happen: the config is read once, at launch. A change needs a restart |
| Phone | not affected: dictation passes a locale at each start (`apps/mobile/src/voice-controller.ts`), and the phone has no conversation mode yet. Reported only: read-aloud picks the voice by a closed Italian/English stopword list (`speech-language.ts`) |

### Files

`packages/tui/src/voice-protocol.ts`, `voice-conversation.ts`;
`native/voice-mac/Sources/TentacleVoice/Protocol.swift`, `TentacleVoice.swift`;
`packages/config/src/key-docs.ts`, `schema.ts` (text only); tests.

### Failure modes

| Failure | Convergence |
|---|---|
| Old helper, new TUI; or the reverse | refused at `ready`, child killed, one notice; never a `listen` |
| `listen` without a language, or with an unknown one | `bad_request` on both decoders; the mode goes off with a notice |
| The language's speech asset is not installed | existing path: `models_missing` at the first utterance → notice "run: tentacle voice setup", mode off |
| The config accepts a language the helper does not know | a gate test compares the two sets |

### Tests

- TUI: the adapter sends the configured language on the first and on a second `listen`, for each
  value; through the App, `voice.language: "it"` reaches the helper; `/voice` with a v3 helper shows
  the notice and never sends `listen`; decoders refuse a missing or unknown language.
- Helper: `testAListenOpensItsTakeInTheLanguageItCarries`, malformed `listen`.
- Both: the Swift `Language` cases equal the config's `voice.language` values.

## Execution

*— claude-opus-5-5, 2026-12-18*

- **Red first.** TUI, on the unchanged source: 7 fail, on the missing `lang`. Helper, with `lang`
  decoded and `take` still returning `.auto`: `TakeRequest(… language: .auto …)` is not equal to
  `(… .it …)`. Then green. The set-equality and the v3-helper App tests were added as guards; the
  first was green from the start, the second was written after the version moved.
- **Replay after the fix**, same phrases, same Mac:

```
== after, voice.language=it
-> {"t":"listen","id":1,"mode":"continuous","lang":"it"}
SENT: Apri mail
   reply spoken in: it
SENT: Chiudi text edit senza salvare
   reply spoken in: it
SENT: No, l'altra finestra
   reply spoken in: it
SENT: Scorri verso il basso e rileggi l'errore.
   reply spoken in: it
== after, voice.language=auto
-> {"t":"listen","id":1,"mode":"continuous","lang":"auto"}
SENT: Agrimail.
   reply spoken in: en
SENT: To detect Senza Salvare.
   reply spoken in: en
SENT: No, l'altra finestra.
   reply spoken in: en
SENT: Scu reverse, il basse, il i gile rore.
   reply spoken in: en
== after, voice.language=en
-> {"t":"listen","id":1,"mode":"continuous","lang":"en"}
SENT: Agrimail.
   reply spoken in: en
SENT: QD type studied Sensa Salvare.
   reply spoken in: en
SENT: Noc l'altra finestra.
   reply spoken in: en
SENT: Scu reverse, il baso, il gilerore.
   reply spoken in: en
== new TUI, old helper
REFUSED: version_mismatch - voice helper speaks protocol 3, this TUI speaks 4 — update both: curl -fsSL tentacle.so/install | sh (from source: bun run voice:build)
== old TUI, new helper
REFUSED: version_mismatch - voice helper speaks protocol 4, this TUI speaks 3
```

- `bun run voice:test`: 89 run, 1 skipped (it needs the microphone, opt-in), 0 failures.
- `bun run check`: green: 28 468 pass, 24 skip, 0 fail. A first run, at machine
  load 42, had 3 fails by timeout in files this change does not touch (`harness-permissions`,
  `serve-autowake`, `app-panels-structure`); they pass alone and in the full rerun.
- **Not done:** the owner's live use with his voice and the real microphone, after `tentacle` and
  `tentacle-voice` are rebuilt together.

## The 3 s wait

*— claude-opus-5-5, 2026-12-18. Second fix on the same branch, at the orchestrator's request: one review covers both.*

### Context

Every hands-free turn was sent about 3 s after the person stopped, not at the 500 ms floor the
fold declares. At the floor the TUI asked the helper `turn{id}` ("is this turn complete?"), and the
helper answered `turnp` with `windowSpeechProbability(capture.lastDbfs)`: the speech level of the
last window. At that moment it is silence by construction (0.02, under the 0.5 threshold), so the
answer was always "not finished" and only the 3 s hard stop ended the turn. `voice.autoStop`
dictation went through the same question and waited the same 3 s.

**Repro** (before this section's change, real `listen` path as above; six two-part Italian phrases,
`say -v Alice`, whose one internal pause is cut to N ms as the helper's level gate sees it; `wait` is
wall clock from the last speech window to the send; "cut off" = the phrase was sent in two pieces):

```
pause    0 ms: cut off 0/6, end of speech -> sent: median 3102 ms, max 3115 ms (silence counted: 3008)
pause  400 ms: cut off 0/6, end of speech -> sent: median 3101 ms, max 3129 ms (silence counted: 3008)
pause  800 ms: cut off 0/6, end of speech -> sent: median 3092 ms, max 3120 ms (silence counted: 3008)
pause 1200 ms: cut off 0/6, end of speech -> sent: median 3100 ms, max 3144 ms (silence counted: 3008)
```

### What signal exists

The design (`voice-conversation.md` §3, `voice-dictation.md` §3) specifies Smart Turn for this
probability. It was never shipped: it needs an ONNX runtime in a helper that has no dependencies
(`voice-mac-engine.md`, decision 2). The macOS 27 SDK offers none: the Speech framework has a voice
activity detector and transcribers, no end-of-turn or completeness result. The recogniser's own
signals, measured on the same 24 files with 3.5 s of silence after them:

| Signal | Measured | Use |
|---|---|---|
| Finality of a result (preview recogniser) | first one 2.7–3.4 s after the end of speech (median 3.2 s) on 15 files, not within 3.4 s on 9 | later than any useful wait |
| Finality or any text (final recogniser) | nothing before the end of the input | none |
| Text that stopped growing | results come in 1 s blocks, so the last word shows up to 1 s late | would only add a variable second |
| Closing punctuation | not consistent: «Chiudi text edit senza salvare» has none | not reliable |

So "silence plus finality of the transcript" would keep the 3 s. And V0 measured that Smart Turn
itself rates a half sentence as complete as a whole one (`voice-dictation.md`, the comma table).
What is left, and honest, is the trailing silence.

### Design

- **Silence ends the turn.** No question, no probability. `turn` and `turnp` leave the helper
  protocol (still version 4: it has not shipped). The core fold keeps its `turnModel` branch for an
  edge that has a real model; none does today, and a test pins that no edge default waits for one.
- **The wait is a setting:** `voice.conversationSilenceMs`, 300–10000, default **1500**. It is the
  only wait: a value above 3 s is not cut by the hard stop.
- **Why 1500 and not 500:** with silence as the only signal, the wait is exactly the longest pause
  a person may make. 500 ms sends half of every sentence that holds a 0.8 s pause, and half a
  desktop command is a wrong command («chiudi TextEdit» … «senza salvare»). 1500 keeps a 1.2 s pause
  whole with 300 ms of margin. It is provisional: measured on synthetic speech.
- `voice.autoStop` dictation keeps its 500 ms default, which now really applies. It is opt-in, and
  its text is editable, never sent by itself.

### After

```
== silenceMs 500
pause    0 ms: cut off 0/6, end of speech -> sent: median 568 ms, max 570 ms (silence counted: 512)
pause  400 ms: cut off 0/6, end of speech -> sent: median 575 ms, max 612 ms (silence counted: 512)
pause  800 ms: cut off 6/6, end of speech -> sent: median 551 ms, max 569 ms (silence counted: 512)
pause 1200 ms: cut off 6/6, end of speech -> sent: median 557 ms, max 597 ms (silence counted: 512)
== silenceMs 1000
pause    0 ms: cut off 0/6, end of speech -> sent: median 1087 ms, max 1104 ms (silence counted: 1024)
pause  400 ms: cut off 0/6, end of speech -> sent: median 1109 ms, max 1118 ms (silence counted: 1024)
pause  800 ms: cut off 0/6, end of speech -> sent: median 1084 ms, max 1098 ms (silence counted: 1024)
pause 1200 ms: cut off 6/6, end of speech -> sent: median 1094 ms, max 1103 ms (silence counted: 1024)
== silenceMs 1500
pause    0 ms: cut off 0/6, end of speech -> sent: median 1591 ms, max 1606 ms (silence counted: 1504)
pause  400 ms: cut off 0/6, end of speech -> sent: median 1556 ms, max 1598 ms (silence counted: 1504)
pause  800 ms: cut off 0/6, end of speech -> sent: median 1587 ms, max 1613 ms (silence counted: 1504)
pause 1200 ms: cut off 0/6, end of speech -> sent: median 1568 ms, max 1616 ms (silence counted: 1504)
```

The send follows the setting by 50–110 ms (one poll of the helper, the final transcript).

### Failure modes

| Failure | Convergence |
|---|---|
| A pause longer than the setting | the first part is sent, the rest follows as a steer (F2 of `voice-conversation.md`): split, not lost. This was false for a pause that ended just as the turn closed; see "Review round 1: answers" |
| Room noise above the level gate (−45 dBFS) | the silence never starts and the turn does not close; the same as before. Voice processing lowers the noise; to be measured on real recordings |
| A whisper below the gate | not detected as speech; the same as before |

### Tests

- Adapter: the configured silence closes the take with no helper answer; 0.4, 0.8 and 1.2 s pauses
  never close it with the shipped default (default back to 500 → red); a 4 s setting is not cut at 3 s.
- Dictation: `autoStop` stops at its own silence. Config: range, default, docs. Helper: `turn` is an
  unknown command.
- Red first on the previous commit: 3 fail (the adapter's closing and 4 s tests, the dictation test).

### Execution

- `bun run voice:test`: 89 run, 1 skipped (opt-in, microphone), 0 failures.
- `bun run check`: green on the third run: 28 468 pass, 24 skip, 0 fail. The two before had
  1 and 2 fails, different each time, in code this change does not touch (a provider retry; MCP ping
  timing at 76 ms of 80 and a pairing hook at its 30 s timeout).
- The local voice test set (not tracked) now reports, per condition, the sentences a pause would cut
  and the wait, for several values of the setting, so the owner's recordings can calibrate it.
- **Not done:** the owner's live use, and the calibration on his voice.

## Review

*— claude-opus-5-5, 2026-12-18. Fresh context, same model as the executor: shared blind spots are possible.*

**Verdict: REQUEST-CHANGES** (head `a4f76c448`). Both fixes do what they say. One MEDIUM: the second half
of a split sentence can be dropped, and then sent together with the next command.

### Findings

1. **MEDIUM. Speech that resumes just after the turn closes is never sent; it sticks to the next
   command.** `voice-conversation.ts:251`: `final` sets `endpoint: null` unconditionally. The helper
   writes `utter` from its audio queue while the protocol thread is still finishing the transcript, so the
   order can be `stop` → `utter` (new speech) → `final`. The `final` then wipes the fold that `utter`
   opened, every later `vad` is ignored, and nothing closes the second part.
   - Measured with the Appendix harness (real helper, real adapter, synthetic voice, default 1500):
     6 phrases × 18 pauses from 1440 to 1780 ms. 23 of 108 lost their second half, all with pauses of
     1500–1600 ms. «chiudi TextEdit» … «senza salvare» sends only «Chiudi text edit».
   - With «apri Mail» said 5 s later, what is sent is «Senza salvare. Apri mail».
   - The defect is older: on `main` it happens at pauses of 3020–3060 ms. This branch moves it to 1.5 s,
     where people do pause, and the failure table promises "split, not lost".
   - A trial of `endpoint: s.endpoint?.stopped === false ? s.endpoint : null` sent both halves on all
     13 phrases retried from that band; 7 of those runs had the bad order. Needs an adapter test with the order `stop`, `utter`, `final`,
     speech, silence → a second `stop`.
2. **LOW. Nothing pins that the setting reaches the adapter.** `useVoice.ts:450` with a constant `1500`
   instead of `config.conversationSilenceMs`: 341 of 341 voice tests still pass. `language` is pinned
   through the App; this one is not.
3. **LOW. `voice.autoStopSilenceMs` above 3000 is still cut at 3 s** (`voice-session.ts:609`, the `hardStopMs`
   it passes; `schema.ts:931`, the schema has no maximum). Set to 5000, a dictation stops after 3008 ms. The conversation
   got the `Math.max`, the dictation did not, and the changelog says "as documented". Older than this branch.
4. **LOW, older. A real barge-in longer than about 1.5 s still counts as an empty one**
   (`voice-conversation.ts:189`, `tick`: it resolves after 3 s even when an `utter` came). Four in 30 s turn
   barge-in off with "echo detected". Better than before, when the 3 s wait made every one of them empty.
5. **LOW, older. A noisy room has no maximum turn.** Noise at −40 dBFS for 12 s: the turn closes only
   when the noise ends. The failure table says so; there is no cap and the take keeps growing.
6. **LOW. `voice-tui-conversation.md` still describes v3** (`turn{id}`/`turnp`, the config table without
   `conversationSilenceMs`), and `voice-conversation.md` §3 says the Mac asks Smart Turn. One pointer each.

### Gate

`typecheck` and `lint`: 0. `voice:test`: 89 run, 1 skipped, 0 failures. `bun run test`: 28 468 pass,
24 skip, 0 fail, first run, no other suite running. The earlier red runs: the three files named for the
first one contain no voice code. The other two runs are described only by subject (provider retry, MCP
ping timing, pairing hook), so I could not check their names; none of those subjects is touched here.

### Mutations (the voice, endpoint and voice-config tests, 341 pass at base; tree restored after each)

| Mutation | Result |
|---|---|
| `listen` always `auto` (adapter) / language not wired (`useVoice`) | 2 fail / 1 fail |
| Swift `take` returns `.auto` for `listen` | red |
| Swift `Language` without `it` | 1 fail |
| version mismatch accepted | 4 fail |
| floor ignores the setting / hard stop not raised | 1 fail / 1 fail |
| default 1500 → 500 | 1 fail |
| `turnModel: true`: Mac default / dictation | 2 fail / 1 fail |
| **setting not wired (`useVoice`)** | **0 fail (finding 2)** |

### Premises

| Premise | Verdict |
|---|---|
| `listen` carried no language and opened `.auto` | TRUE: the `main` helper hears «Q detects edit» for «chiudi TextEdit» |
| one language per take, for both live lanes, the reopening and the batch fallback | TRUE (`Session.language`, `.stop`) |
| `auto` is the Mac's locale, else English | TRUE (`Transcribe.swift:70-83`) |
| the level answer made every turn wait 3 s | TRUE |
| a longer pause is "split, not lost" | **FALSE** in the band of finding 1 |

### Attacks that found nothing

- **Languages:** the config accepts `auto`, `it`, `en` only; the helper decodes the same three; the voice
  of the reply follows. The config is read once, so no change while listening.
- **Very short commands:** «stop» and «sì» are heard, closed and sent.
- **Config values:** 299 and 10001 are refused by the schema, so 0, negative and huge are too; 4000 is
  honoured past the hard stop.
- **Mismatched helper:** the TUI's check at `ready` is an equality, the same in the old TUI (read, not run). Ctrl+R and `/voice` with a v3
  helper: no listening, a full notice with the update command (rendered at 100 columns), back to idle.
- **`turnp` leftovers:** none in the TUI or the helper. The branch kept in core is declared and pinned.
- **Strings:** the changed notice sits with the other English literals of `voice-protocol.ts`; the TUI has no i18n
  layer yet.

**Not verified:** the real microphone, real echo, a human voice. The owner's live use is still due.

**Executor:** honest and measured; the repro harness is what made finding 1 cheap to prove. The sweep
stepped from 1200 ms to nothing, so it never tried a pause just over the setting.

## Review round 1: answers

*— claude-opus-5-5, 2026-12-18*

### Finding 1: the rule for a split sentence

Treated as a safety matter: with desktop control, «chiudi TextEdit» … «senza salvare» decides what is done.

**The rule.** Words said after the turn was sent are always their own message, sent when the person
stops: never dropped, never put in front of a later command.

| When the second half is finished | What happens |
|---|---|
| The turn runs | a **steer** of that turn: the model reads it before its next step |
| The turn was sent, but nothing streamed yet (slow model) | a steer too. It was a second prompt, which the daemon refuses (`TurnInProgress`) |
| The turn already ended | a new prompt in the same conversation: the model has the first half in front of it |
| An approval is open | the text goes to the field with a notice, as before (F6): a voice never answers or bypasses an ask |

**What the rule cannot do:** undo. A tool that already ran before the second half arrived has run. The
longer wait (1500 ms, not 500) is what makes that rare; the approval is what stops it where it matters.

Three causes, each proved red first:

1. `final` wiped the take that a newer `utter` had opened (`voice-conversation.ts`, `case "final"`). Now a
   take announced after the `stop` in flight keeps its own end. The helper's clock goes back to the finished
   take's length at a `stop`, and that window counted as seconds of silence; it now counts as nothing.
2. The mode learns that a turn runs at its first event. `App.tsx` now sends with `steer: true`, which the
   turn driver honours only if a turn runs.
3. **Found while checking the rule.** On built-in speakers the helper mutes the microphone while it speaks
   (half-duplex, `Capture.swift:208`). A quick reply to the first half would mute the second one halfway,
   and leave the open rest for the next command. The reply now waits until the take closes, for 15 s at
   most, so a noisy room does not silence it. Proved on the adapter only, not with real sound.

**Sweep**, real helper, real adapter, synthetic voice, default 1500 ms: 6 phrases × 18 pauses
(1440–1780 ms, step 20), then «apri Mail» 5 s later.

| | Runs | Split | Order `stop`, `utter`, `final` | Second half lost | Carried into «apri Mail» |
|---|---|---|---|---|---|
| Before (`376330fa9`) | 108 | 65 | 14 | **14** | **14** |
| After | 108 | 80 | 17 | **0** | **0** |
| After, only the 1520–1600 band, three times | 90 | 82 | 39 | **0** | **0** |

Every second half after the fix was a steer. Before: «Chiudi text edit», then «Senza salvare. Apri mail».
After: «Chiudi text edit», steer «Senza salvare.», then «Apri mail». One thing remains: the cut can fall on
the first sound of the second half (3 runs of 198, all at 1520 ms: «porta Chrome» for «e porta Chrome»).

The race is a matter of milliseconds, so the count on the old code changes from run to run (the reviewer
had 23, this run 14); hence the repeated runs of the band.

### The LOW findings

2. **Fixed.** `voice.conversationSilenceMs` is pinned through the App (a constant 1500 in `useVoice.ts` → red).
3. **Fixed.** `voice.autoStopSilenceMs` above 3000 is honoured. The test that pinned the 3 s cut now pins the setting.
4. **Fixed.** A barge-in whose take is still open waits for its transcript, so a long one is not an "echo".
5. **Not changed.** A cap would send a half sentence, the very thing finding 1 is about. The right number, if
   any, needs the owner's recordings in a real room.
6. **Fixed.** Pointers in `voice-tui-conversation.md` and `voice-conversation.md` §3.

### Gate

`bun run voice:test`: 89 run, 1 skipped (microphone, opt-in), 0 failures; the helper's source did not change.
`bun run check`: green on the second run, 28 477 pass, 24 skip, 0 fail. The first had 1 fail, in
`queue.test.tsx` ("a task typed while running is shown queued"): a typed steer, on a path this change does
not touch. Its fixed delays let the 150 ms turn end before the check, at machine load 32; 6 of 6 alone.

Mutations: setting not wired → 1 fail; keeping the take without a `stop` in flight → 2 fail. Each fix's
test was red on `376330fa9`.

**Not done:** the owner's live use, with his voice, the real microphone and real speakers.

## Review round 2

*— claude-opus-5-5, 2026-12-18. The delta `376330fa9..34a6c8c85`. Fresh context from the executor, same model.*

**Verdict: APPROVE**, with LOW findings only. Finding 1 of round 1 is fixed: the second half is never glued
to a later command.

**Own sweep** (real helper, real adapter, synthetic voice): the 108 files of the Appendix, plus 72 of mine
with pauses of 1505–1615 ms, step 10, run twice. 252 runs, 197 split, 65 with the order `stop`, `utter`,
`final`: 0 lost, 0 carried, every second half a steer.

### Findings (all LOW)

1. **"What the rule cannot do" says too little, and it is the safety part.** It names only a tool that
   *already ran*. A tool the model has already *chosen* runs too, after the steer was accepted. With a real
   `Session` and a scripted model, a steer queued before two tool calls of the same reply gives: steer
   accepted, `quit_app` runs, `press_dont_save` runs, steer read. Steers are read only between rounds
   (`agent.ts:2192`); that is how every steer works, not this branch. So for
   «chiudi TextEdit» … «senza salvare» the order is **likely, not guaranteed**, and with auto-accept on
   nothing stops the first action. Say it here; whether a spoken steer should hold tools not yet started
   is the owner's decision.
2. **"Never dropped" has two exceptions.**
   - The turn ends on the daemon while the TUI still shows it running: the steer is refused, and the text
     goes to the input field with "Message not queued" (`useTurnDriver.ts:1027`; run through
     the App with a session that refuses). Visible, not sent, not glued to the next spoken command. The table promises a new prompt.
   - On built-in speakers, words said while a reply is *already* playing are not heard
     (`Capture.swift:208`, read, not run). The hold only covers a reply that has not started.
3. **A reconnect while the person speaks leaves the mode on "speaking".** `link up` emits `speak` then
   `listen`: the `speak` is held because the take is open, and `listen` empties `held`
   (`voice-conversation.ts`, `mapCommand`). «Reconnected.» is never said and its number stays in
   `inFlight`, so the mode never returns to "listening" after a reply; narration stops and new speech no
   longer refreshes the idle clock. Esc, an approval or off/on clears it. New in this round.
4. **The noisy room is stated honestly only here.** Neither the configuration guide, nor the
   `voice.conversationSilenceMs` details, nor the changelog says that steady noise keeps a turn open with
   no maximum. Leaving the cap out is reasonable; one sentence in the key's details would tell the user.
   The changelog's "the reply waits until you finish" also omits the 15 s limit.
5. **Three mutations survive:** `holdsSpeech` without the `paused` check, `unlisten` without clearing
   `held`, and `stt_failed` without lowering `stopsInFlight`.

### Attacks

| Attack | Result |
|---|---|
| Steer after the turn ended, TUI aware of it | a new prompt |
| Steer in the instant between the daemon's end and the TUI's | finding 2 |
| Turn ends while its reply is held | the second half closes, the held reply is spoken, then a new prompt |
| Constant noise | held for 15 s, then spoken; later chunks of that take do not wait again |
| Barge-in inside that noise | speech stops at once; the echo count waits for the transcript |
| Mode off while a reply is held, then on | nothing spoken late, a clean new `listen` |
| Approval while the person talks | the old reply is dropped, the approval line is spoken when the take closes, the words go to the field; the voice never answers it |
| tentacle's own voice | on speakers the mic is muted while it plays; with echo cancellation it needs a real room: **not verified** |
| Link drop and return while talking | finding 3 |

### Gate

`typecheck` 0, `lint` 0, `voice:test` 89 run, 1 skipped, 0 failures; voice, endpoint and config tests 350
pass, 0 fail. The full suite was not rerun: the request was the touched tests. 13 mutations: 10 red, 3 survive (finding 5).

`queue.test.tsx` is **unrelated**: it types its steer, which goes through `submit`, not `run`, and has no
voice. It waits fixed delays against a 150 ms turn. 4 of 4 here.

**Round 1's LOW findings:** 2, 3, 4 and 6 fixed, 5 left out on purpose (finding 4 above).

**Still due:** the owner's live use, with built-in speakers and a pause just over 1.5 s.

## Appendix — the replay scripts

`build.sh <tree> <out>`, then `bun replay.ts <tree> <helper> <language> <wav>…` (48 kHz mono WAVs).
The outputs above omit the `stop after … ms` lines.

```bash
#!/bin/bash
# build.sh <tree> <out>: the tree's REAL helper, with only Capture's audio source
# replaced: WAV files fed at real time into the same ring. The microphone code is never called.
set -euo pipefail
tree="$1"; out="$2"; rm -rf "$out/Sources"; mkdir -p "$out/Sources/TentacleVoice"
cp "$tree"/native/voice-mac/Sources/TentacleVoice/*.swift "$out/Sources/TentacleVoice/"
cat > "$out/Package.swift" <<'P'
// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "TentacleVoice", platforms: [.macOS("26.0")],
  targets: [.executableTarget(name: "tentacle-voice", path: "Sources/TentacleVoice")])
P
python3 - "$out/Sources/TentacleVoice/Capture.swift" <<'P'
import re,sys
p=sys.argv[1]; s=open(p).read()
def cut(sig, body):
    """replace one function body"""
    global s
    i=s.index(sig); j=s.index("{\n",i); k=s.index("\n    }\n",j)
    s=s[:j]+"{\n"+body+s[k:]
cut("public static func ensureAuthorized()","        return true")
cut("private func startedEngine(","        throw HelperError.noInput")
cut("private func bringUp(","        lock.lock(); nativeRate = 48000; lock.unlock()\n        WavSource.shared.begin(ring)")
s+='''
/// The fake microphone: WAVs (48 kHz mono) one after another, 4 s of silence after each.
final class WavSource: @unchecked Sendable {
    static let shared = WavSource()
    private var timer: DispatchSourceTimer?
    private var samples: [Float] = []
    private var at = 0
    private var started = Date()
    func begin(_ ring: SampleRing) {
        guard timer == nil else { return }
        samples = [Float](repeating: 0, count: 24000)
        for path in (ProcessInfo.processInfo.environment["REPLAY_WAVS"] ?? "").split(separator: ":") {
            let f = try! AVAudioFile(forReading: URL(fileURLWithPath: String(path)))
            let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length))!
            try! f.read(into: b)
            precondition(f.processingFormat.sampleRate == 48000)
            samples += UnsafeBufferPointer(start: b.floatChannelData![0], count: Int(b.frameLength))
            samples += [Float](repeating: 0, count: 192000)
        }
        started = Date()
        let t = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "wav"))
        t.schedule(deadline: .now(), repeating: .milliseconds(10))
        t.setEventHandler { [self] in
            let due = Int(Date().timeIntervalSince(started) * 48000)
            var chunk = [Float](repeating: 0, count: max(0, due - at))
            for i in chunk.indices where at + i < samples.count { chunk[i] = samples[at + i] }
            at = due
            chunk.withUnsafeBufferPointer { if let p = $0.baseAddress { ring.write(p, count: chunk.count) } }
        }
        t.resume(); timer = t
    }
}
'''
open(p,"w").write(s)
P
swift build -c release --package-path "$out" 2>&1 | grep -E "error|Compiling|Complete" | tail -5
```

```ts
// bun replay.ts <tree> <helper> <language> <wav>… — the tree's REAL conversation adapter
// drives the real helper protocol loop: toggle -> listen -> utter -> vad/turn -> stop -> final -> send.
const [tree, helper, language, ...wavs] = process.argv.slice(2);
const a = await import(`${tree}/packages/tui/src/voice-conversation.ts`);
const p = await import(`${tree}/packages/tui/src/voice-protocol.ts`);
const child = Bun.spawn([helper, "--earcon", "off"], {
  stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { ...process.env, REPLAY_WAVS: wavs.join(":") },
});
let state = a.adapterStart({ reasoningOff: true, bargeIn: true, tts: "system", idleOffMinutes: 10, language });
let turns = 0, silent = 0, lastMs = 0;
const queue: unknown[] = [];
function feed(input: unknown) {
  const step = a.foldConversation(state, input);
  state = step.state;
  for (const e of step.effects) {
    if (e.kind === "helper") {
      if (e.command.t === "listen") console.log("->", JSON.stringify(e.command));
      if (e.command.t === "speak") {
        console.log(`   reply spoken in: ${e.command.lang}`);
        queue.push({ kind: "helper", message: { t: "spoken", seq: e.command.seq }, atMs: Date.now() });
        continue; // never sent: no sound
      }
      if (e.command.t === "stop") console.log(`   stop after ${silent} ms below the speech level`);
      child.stdin.write(p.encodeHelperLine(e.command)); child.stdin.flush();
    } else if (e.kind === "send") {
      console.log("SENT:", e.text);
      const turnId = `t${++turns}`;
      queue.push({ kind: "turnStarted", turnId, own: true }, { kind: "text", turnId, text: "Ok. " }, { kind: "turnEnded", turnId });
    } else console.log("NOTICE/OTHER:", JSON.stringify(e));
  }
  while (queue.length > 0) feed(queue.shift());
}
const timer = setTimeout(() => { console.log("TIMEOUT"); child.kill(); }, 60000);
let buf = "";
const dec = new TextDecoder();
out: for await (const c of child.stdout) {
  buf += dec.decode(c, { stream: true });
  const lines = buf.split("\n"); buf = lines.pop() ?? "";
  for (const line of lines) {
    const m = p.parseHelperLine(line);
    if (m === null) continue;
    if (!m.ok) { console.log("REFUSED:", m.error.code, "-", m.error.message); break out; }
    if (m.message.t === "vad") { silent = m.message.p >= 0.5 ? 0 : silent + (m.message.ms - lastMs); lastMs = m.message.ms; }
    if (m.message.t === "ready") feed({ kind: "toggle", atMs: Date.now() });
    else feed({ kind: "helper", message: m.message, atMs: Date.now() });
    if (m.message.t === "final" && turns >= wavs.length) break out;
  }
}
clearTimeout(timer); child.stdin.end(); child.kill();
```

`turnend.ts <tree> <helper> <silenceMs|-> <wav>…`; the WAVs come from `mkwav.py`:

```ts
// bun turnend.ts <tree> <helper> <silenceMs|-> <wav>… — one real helper per WAV, driven by the tree's
// real adapter: how long after the last speech window the turn is SENT, and in how many pieces.
const [tree, helper, silence, ...wavs] = process.argv.slice(2);
const a = await import(`${tree}/packages/tui/src/voice-conversation.ts`);
const p = await import(`${tree}/packages/tui/src/voice-protocol.ts`);
async function one(wav: string) {
  const child = Bun.spawn([helper, "--earcon", "off"], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...process.env, REPLAY_WAVS: wav } });
  let state = a.adapterStart({ reasoningOff: true, bargeIn: false, tts: "off", idleOffMinutes: 10, language: "it", ...(silence === "-" ? {} : { silenceMs: Number(silence) }) });
  const sent: { text: string; wait: number; audio: number }[] = [];
  let lastSpeech = 0, silent = 0, lastMs = 0, wait = 0, quietSince = 0;
  const feed = (input: unknown) => {
    const step = a.foldConversation(state, input);
    state = step.state;
    for (const e of step.effects) {
      if (e.kind === "helper") { if (e.command.t === "stop") wait = silent; child.stdin.write(p.encodeHelperLine(e.command)); child.stdin.flush(); }
      else if (e.kind === "send" || e.kind === "steer") sent.push({ text: e.text, wait: Math.round(performance.now() - lastSpeech), audio: wait });
    }
  };
  let buf = "", over = false; const dec = new TextDecoder();
  const reader = child.stdout.getReader();
  while (!over) {
    const { done, value } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true }); const lines = buf.split("\n"); buf = lines.pop() ?? "";
    for (const line of lines) {
      const m = p.parseHelperLine(line); if (m === null) continue; if (!m.ok) throw new Error(m.error.message);
      const x = m.message;
      if (x.t === "vad") { const d = x.ms >= lastMs ? x.ms - lastMs : x.ms; lastMs = x.ms; if (x.p >= 0.5) { silent = 0; lastSpeech = performance.now(); } else silent += d; quietSince = x.p >= 0.5 ? 0 : quietSince + d; }
      feed(x.t === "ready" ? { kind: "toggle", atMs: Date.now() } : { kind: "helper", message: x, atMs: Date.now() });
      if (sent.length > 0 && quietSince > 3800) over = true;
    }
  }
  child.stdin.end(); child.kill();
  return { wav: wav.split("/").pop(), sent };
}
const out: Awaited<ReturnType<typeof one>>[] = []; const todo = [...wavs];
await Promise.all(Array.from({ length: 6 }, async () => { for (let w = todo.shift(); w; w = todo.shift()) out.push(await one(w)); }));
out.sort((x, y) => (x.wav ?? "").localeCompare(y.wav ?? ""));
for (const pause of ["0", "400", "800", "1200"]) {
  const g = out.filter((o) => o.wav?.endsWith(`-${pause}.wav`)); if (g.length === 0) continue;
  const waits = g.map((o) => o.sent.at(-1)?.wait ?? NaN).sort((x, y) => x - y);
  console.log(`pause ${pause.padStart(4)} ms: cut off ${g.filter((o) => o.sent.length > 1).length}/${g.length}, end of speech -> sent: median ${waits[Math.floor(waits.length / 2)]} ms, max ${waits.at(-1)} ms (silence counted: ${[...new Set(g.map((o) => o.sent.at(-1)?.audio))].join(",")})`);
  if (process.env.V) for (const o of g) console.log(`   ${o.wav}: ${o.sent.map((s) => `«${s.text}»`).join(" | ")}`);
}
```

```python
# mkwav.py: synthetic phrases whose ONE internal pause is exactly N ms as the helper's level gate sees it.
import subprocess,wave,array,math,sys,os
PH=[("a","apri il terminale","e porta Chrome davanti"),("b","chiudi TextEdit","senza salvare"),
    ("c","cerca il file di ieri e","aprilo nel browser"),("d","no, non questa,","l'altra finestra a destra"),
    ("e","vorrei che tu","trovassi l'ultimo errore"),("f","scrivi una mail a","Marco per la riunione di domani")]
R=48000; W=int(R*.032)
def rd(p):
    w=wave.open(p); a=array.array('h',w.readframes(w.getnframes())); return a
def db(x): return 20*math.log10(max(math.sqrt(sum(v*v for v in x)/max(1,len(x)))/32768,1e-8))
def spans(a,H=480):
    return [db(a[i:i+H])>=-45 for i in range(0,len(a)-H,H)]
def trim(a):
    s=spans(a); f=s.index(True); l=len(s)-1-s[::-1].index(True); return a[f*480:(l+1)*480]
def wr(p,a):
    w=wave.open(p,'w'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(R); w.writeframes(a.tobytes()); w.close()
os.makedirs('wav',exist_ok=True)
for k,x,y in PH:
    subprocess.run(['say','-v','Alice','-o','wav/t.wav','--data-format=LEI16@48000',f'{x} [[slnc 1500]] {y}'],check=True)
    a=trim(rd('wav/t.wav')); s=spans(a)
    # longest silent run = the inserted pause
    best=(0,0);i=0
    while i<len(s):
        j=i
        while j<len(s) and not s[j]: j+=1
        if j-i>best[1]-best[0]: best=(i,j)
        i=max(j,i+1)
    h1,h2=a[:best[0]*480],a[best[1]*480:]
    for n in (0,400,800,1200):
        wr(f'wav/{k}-{n}.wav',h1+array.array('h',bytes(2*int(R*n/1000)))+h2)
    print(k,'raw pause',(best[1]-best[0])*10,'ms, halves',len(h1)*1000//R,len(h2)*1000//R)
os.remove('wav/t.wav')
```

The sweep of "Review round 1: answers": `python3 mksweep.py`, then `bun sweep.ts <tree> <helper> 1500 <dir>/sweep`.

```python
# mksweep.py: the phrases of mkwav.py with one pause of 1440..1780 ms (step 20), then 1 s of silence;
# next.wav is the unrelated next command. The harness adds 4 s of silence after each file.
import re,subprocess,array,os
src=open('mkwav.py').read().split("os.makedirs('wav'")[0]; exec(src)
os.makedirs('sweep',exist_ok=True)
for k,x,y in PH:
    subprocess.run(['say','-v','Alice','-o','sweep/t.wav','--data-format=LEI16@48000',f'{x} [[slnc 1500]] {y}'],check=True)
    a=trim(rd('sweep/t.wav')); s=spans(a); best=(0,0); i=0
    while i<len(s):
        j=i
        while j<len(s) and not s[j]: j+=1
        if j-i>best[1]-best[0]: best=(i,j)
        i=max(j,i+1)
    h1,h2=a[:best[0]*480],a[best[1]*480:]
    for n in range(1440,1781,20):
        wr(f'sweep/{k}-{n}.wav',h1+array.array('h',bytes(2*(R*n//1000)))+h2+array.array('h',bytes(2*R)))
subprocess.run(['say','-v','Alice','-o','sweep/t.wav','--data-format=LEI16@48000','apri Mail'],check=True)
wr('sweep/next.wav',trim(rd('sweep/t.wav'))); os.remove('sweep/t.wav')
```

```ts
// bun sweep.ts <tree> <helper> <silenceMs> <dir> — every <phrase>-<pause>.wav, then next.wav («apri Mail») 5 s later,
// through the real helper and the tree's real adapter. A send opens a turn; it ends 4.5 s after the last send.
import { readdirSync, statSync } from "node:fs";
const [tree, helper, silence, dir] = process.argv.slice(2);
const a = await import(`${tree}/packages/tui/src/voice-conversation.ts`);
const p = await import(`${tree}/packages/tui/src/voice-protocol.ts`);
const KEY: Record<string, RegExp> = { a: /chrome|davanti/i, b: /salvare/i, c: /browser/i, d: /destra/i, e: /errore/i, f: /riunione|domani/i };
async function one(name: string) {
  const child = Bun.spawn([helper, "--earcon", "off"], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...process.env, REPLAY_WAVS: `${dir}/${name}:${dir}/next.wav` } });
  let state = a.adapterStart({ reasoningOff: true, bargeIn: false, tts: "off", idleOffMinutes: 10, language: "it", silenceMs: Number(silence) });
  const sent: { kind: string; text: string }[] = []; const order: string[] = [];
  let turn = 0, endTimer: ReturnType<typeof setTimeout> | undefined;
  const feed = (input: unknown) => {
    const step = a.foldConversation(state, input); state = step.state;
    for (const e of step.effects) {
      if (e.kind === "helper") { if (e.command.t === "stop") order.push("stop"); child.stdin.write(p.encodeHelperLine(e.command)); child.stdin.flush(); }
      else if (e.kind === "send" || e.kind === "steer") {
        sent.push({ kind: e.kind, text: e.text });
        if (e.kind === "send") queueMicrotask(() => feed({ kind: "turnStarted", turnId: `t${++turn}`, own: true }));
        clearTimeout(endTimer); endTimer = setTimeout(() => feed({ kind: "turnEnded", turnId: `t${turn}` }), 4500);
      }
    }
  };
  // the audio is played in real time: stop 3.5 s after the next command ends
  const secs = (f: string) => statSync(`${dir}/${f}`).size / 96_000;
  let kill: ReturnType<typeof setTimeout> | undefined;
  let buf = ""; const dec = new TextDecoder(); const reader = child.stdout.getReader();
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true }); const lines = buf.split("\n"); buf = lines.pop() ?? "";
    for (const line of lines) {
      const m = p.parseHelperLine(line); if (m === null || !m.ok) continue; const x = m.message;
      if (x.t === "utter" || x.t === "final") order.push(x.t);
      if (x.t === "listening") kill = setTimeout(() => child.kill(), (0.5 + secs(name) + 4 + secs("next.wav") + 3.5) * 1000);
      feed(x.t === "ready" ? { kind: "toggle", atMs: Date.now() } : { kind: "helper", message: x, atMs: Date.now() });
    }
  }
  clearTimeout(kill); clearTimeout(endTimer); child.stdin.end(); child.kill();
  const key = KEY[name[0] ?? ""] as RegExp; const last = sent.at(-1)?.text ?? "";
  const pieces = sent.slice(0, -1);
  return { name, sent, race: /stop,utter,final/.test(order.join(",")), split: pieces.length > 1, lost: !pieces.some((s) => key.test(s.text)), carried: last.trim().split(/\s+/).length > 2, steer: pieces.length > 1 && pieces.slice(1).every((s) => s.kind === "steer") };
}
const todo = readdirSync(dir as string).filter((f) => /^[a-f]-\d+\.wav$/.test(f)).sort(); const out: Awaited<ReturnType<typeof one>>[] = [];
await Promise.all(Array.from({ length: 6 }, async () => { for (let w = todo.shift(); w; w = todo.shift()) out.push(await one(w)); }));
out.sort((x, y) => x.name.localeCompare(y.name));
const n = (f: (o: (typeof out)[number]) => boolean) => out.filter(f).length;
console.log(`runs ${out.length}: whole ${n((o) => !o.split && !o.lost)}, split ${n((o) => o.split)} (second half a steer in ${n((o) => o.steer)}), lost ${n((o) => o.lost)}, carried into the next command ${n((o) => o.carried)}; order stop-utter-final in ${n((o) => o.race)}`);
const bad = out.filter((o) => o.lost || o.carried); console.log("pauses lost or carried:", [...new Set(bad.map((o) => o.name.slice(2, -4)))].sort().join(",") || "none");
for (const o of process.env.V ? out : bad) console.log(`   ${o.name}: ${o.sent.map((s) => `${s.kind} «${s.text}»`).join(" | ")}`);
```
