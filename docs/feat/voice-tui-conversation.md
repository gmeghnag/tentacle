# feat/voice-tui-conversation — Hands-free voice conversation in the Mac TUI (slice C4)

> **Status:** implementation (APPROVED 2026-12-16, details delegated by the owner) · execution next
> **Branch:** `feat/voice-tui-conversation`
> **Size:** L · **Blast:** cross-module · **Suited:** a strong model executes (L); mandatory fresh-context Opus review. (Re-sized from the TODO's M: the merged helper has no knob for 5 of the 9 config keys, so this slice also touches the Swift helper and three additive rules in the core reducer. See Orchestrator decisions 1–2.)
> **Changelog:** `changelog.d/voice-tui-conversation.added.md`
> **Umbrella plan:** `docs/feat/voice-conversation.md` (APPROVED 2026-11-15). This doc pairs only with slice **C4 Mac TUI wiring** (`:247`, `:344`, `:367`). The design (§1 mode table `:123-135`, §3 core `:146-156`, §4 profile `:158-175`), the failure modes F1–F15 (`:253-273`) and the C1 findings (`:695-806`) live there and are not restated. The base is `feat/voice-mac-engine` (merged `58fb66997`).

> **Superseded in part by** [`fix/voice-listen-language`](../fix/voice-listen-language.md): helper protocol **4**; `listen` carries the language; `turn`/`turnp` are gone, and silence (`voice.conversationSilenceMs`, default 1500) ends a turn.

## Context

*— claude-opus-5-5, 2026-12-16*

Owner 2026-12-16: «Sì, riparti col Mac». C2 (the shared core reducer), C3 (the per-turn `voice:{reasoning}` profile on prompt/enqueue) and C1b (the helper, protocol v2) are merged. Nothing in the TUI drives them yet:
- the helper speaks `listen`/`speak`/`hush` (`native/voice-mac/Sources/TentacleVoice/Protocol.swift:21-26`), but the TUI's command type has only V1's `start/turn/stop/cancel` (`packages/tui/src/voice-protocol.ts:37-41`), and its message type has none of `utter/speaking/spoken/bargein/route` (`:44-64`);
- the core reducer `conversationReducer` (`packages/core/src/voice/conversation.ts:321`) has no caller in `packages/tui`;
- the config `voice` block has none of the conversation keys (`packages/config/src/schema.ts:903-937`, `.strict()`);
- the TUI's `SessionController.send` options carry no `voice` (`packages/tui/src/app-types.ts:131-142`), although `RemoteSession.send` accepts it (`packages/client/src/remote-session.ts:2386-2390`). The driver's steer passes `undefined` for it (`packages/tui/src/useTurnDriver.ts:980-985`).

Owner constraints (umbrella plan): auto-send in conversation mode only (Q3); barge-in **stops speech and steers, never cancels the turn** (Q4); system voice (Q5); only the originating edge speaks a turn (Q7); Mac activation **B**: `/voice` or **Ctrl+R twice**, and the input row becomes the voice bar (Q8, `voice-conversation.md:431`). This task adds: AirPods as input and output, and the Mac mic with AirPods output, must both work.

**Repro (capability missing, 2026-12-16, on this branch = `main` `d0c56e89d`):**
```
$ rg -n 'conversation|"/voice"|reasoningOff|"listen"' \
    packages/tui/src/voice-protocol.ts packages/tui/src/keys/layer-voice.ts \
    packages/tui/src/commands/registry.ts packages/config/src/schema.ts
(no matches)
```

## Implementation

*— claude-opus-5-5, 2026-12-16*

**APPROVED** (the owner delegated the details, 2026-12-16). No choice below weakens an AGENTS §7 trust rule. The helper is a laptop-local child. Asks are spoken from the laptop broker's own request. Speech never approves. No wire field is added (C3's `voice` is already wired). Nothing new is persisted.

### Load-bearing assumption

**Every way the helper's playback ends reaches the reducer as an event that empties `speech.inFlight`.** Otherwise the mode sticks in `speaking`: `utter` is then ignored and idle-off fires while the person talks (the Round 4 edge contract, `voice-conversation.md:1311-1317`). Checked against the merged helper:

| Playback ends by | Helper reports | Reducer clears `inFlight`? |
|---|---|---|
| chunk played, `tts_failed`, `voice_missing`, `speak` with no open listen | `spoken{seq}` (`TentacleVoice.swift:345-348`; `voice-mac-engine.md:126`) | yes, `conversation.ts:360-374` |
| a `hush` the reducer itself sent | nothing (by design) | yes: every reducer `hush` path resets `speech` (`:417`, `:460`, `:595`, `:714`, `:912`, `:950`) |
| the helper's own barge-in gate | `bargein{seq,ms}` AFTER it hushed itself (`TentacleVoice.swift:87-91`) | only while `model.bargeIn` is true (`conversation.ts:347`); **with barge-in off it is a no-op and `inFlight` sticks** |
| a route change (AirPods in/out) | `route{reason:"config_change"}`, playback dropped with hush semantics (`TentacleVoice.swift:264-268`) | **no: the reducer has no route input** |
| Esc ("stop speech", §1 `:130`) | — | **no: the reducer has no user stop-speech intent** (events `:174-209`) |

So the assumption holds only with the three gaps closed. Decision 2 closes them: a core `stopSpeech` event, plus adapter rules that feed it. Execution re-proves the table with one adapter test per row (T10-c).

### Preconditions

- **One mic owner, one child.** `useVoice` keeps ONE helper child (`packages/tui/src/useVoice.ts:102`) and spawns it with the V1 flags (`:147-156`, including `--input builtin` → the Mac mic). The helper runs a dictation `start` and a continuous `listen` as the same session type, so they exclude each other (`TentacleVoice.swift:334-338,365-393`). `stop{id}` of a `listen` cuts the take to a `final` and keeps the mic open (`voice-mac-engine.md:127`).
- **Duplex follows the route in the helper** (`TentacleVoice.swift:272-276`): with `auto` (`:725`, the default since fix round 1, `voice-mac-engine.md:142`), speakers run half-duplex and a Bluetooth headset runs full-duplex behind the speech gate. A Bluetooth input runs with VP off (`voice-mac-engine.md:140`). AirPods in+out and Mac mic + AirPods out are therefore helper-handled. The TUI only passes `voice.input` and reports the route.
- **Handshake is exact-version** (`voice-protocol.ts:253-262`; the helper side is `Protocol.swift:10`): bumping both constants is the honest pre-public change, with no shim.
- **Endpointing is the TUI's pure fold**, a thin adapter over core (`packages/tui/src/voice-endpoint.ts:3-7` → `packages/core/src/voice/endpoint.ts:96`). The helper's `vad`/`turnp` lines feed it (`TentacleVoice.swift:294-306,395-401`).
- **The send path takes `voice`:** `RemoteSession.send(opts.voice)` (`remote-session.ts:2386-2390`) and `enqueue(text, id, voice)` (`:2308-2326`). The TUI `enqueue?` already has the parameter (`app-types.ts:215-220`); only `send`'s options lack it (`:131-142`).
- **The turn feed has a tap point.** `streamTurn` knows `own`/`foreign` (`useTurnDriver.ts:652-660`) and already hands every event to a host tap (`hopTurn?.event(event, own)`, `:680`). Events used: `text{delta}`, `tool_start{name}` (`packages/agent/src/agent.ts:564-572`).
- **Ask source = the laptop broker's pending request**, the one the dialog renders (`snap.permission.pending`, read by `keys/layer-voice.ts:41`). It is never a daemon string (§7 "a pod is not trusted"; umbrella F7 `:265`).
- **Link state:** `LinkFeed.onLinkStatus` (`packages/tui/src/link-status.ts:21-23`, states `up | reconnecting | stopped`, `:10-18`).
- **Raw key bytes are reachable.** Ink emits each raw stdin chunk on `internal_eventEmitter` `'input'` (`ink/build/components/App.js:135-137`) and exposes the emitter in its stdin context (`:56`). The App's ONE `useInput` parses that same chunk (`keys/contract.ts:4-10`). A coalesced `\x12\x12` reaches `useInput` as ONE `ctrl+r` (C1, `voice-conversation.md:770`).
- **Availability is shared:** `voiceAvailability` (disabled / SSH → `remote` / platform, `packages/tui/src/voice-session.ts:188-218`, SSH `:197`) and `unavailableNotice` (`:242`), as the off-by-default rule requires (`voice-conversation.md:118`).
- **Core reducer facts this slice leans on:** the idle-off minutes are a constant (`conversation.ts:37`, used `:1009`; the notice hardcodes "10 minutes", `:1018`). `turnOn` does not reset `lastSpeechAtMs` (`:562-574`), and the core tests drive the clock from 0 at `toggle` (`packages/core/test/voice/conversation.test.ts:401-404`). So a second mode-on fed a continuing clock turns off at its first `tick`. A steer resets nothing in `speech` (`:635-645`).

### Orchestrator decisions

Each is the recommended option, decided under the owner's delegation.

1. **Honour every listed config key, so none is a silent no-op.** The helper has no TTS voice, rate, earcon, threshold or runtime duplex knob (`TentacleVoice.swift:21-27`; flags `:709-735`), so this slice adds them to the helper. The alternative, schema-only keys, would accept settings that do nothing.
   - **Spawn flags:** `--tts-voice <AVSpeechSynthesisVoice identifier>`, `--tts-rate <multiplier>`, `--bargein-floor <dBFS>`, `--earcon on|off`.
   - **Runtime command** `{"t":"duplex","mode":"auto"|"half"}`. `half` is what barge-in off means: the mic is gated while speaking and no `bargein` is raised.
   - **New field** `duplex:"half"|"full"` (the effective one) on `listening` and `route`, so the voice bar shows "talk to interrupt" only when that is true.
   - **Protocol v3:** both constants move together (`Protocol.swift:10`, `voice-protocol.ts:17`). A v2 helper gets the existing `version_mismatch` notice.
   - `tts:"off"` is TUI-side: nothing is sent to the helper, and each `speak{seq}` is answered at once by a local `spoken{seq}`.
2. **Three additive core rules, in `conversation.ts`, not edge workarounds.** The phone (P3) needs them too. They are in core because they are reducer state.
   - (a) **`stopSpeech{source:"user"|"edge"}`:**
     - while the mode is on, it empties `inFlight`;
     - it silences the rest of the CURRENT reply: the pipeline keeps `turnId`, with `capped` and `restNoticed` set;
     - it moves `speaking` → `listening` (an ask keeps `askPending`);
     - it emits `hush` only for `user`;
     - it never counts toward F1 and never cancels.
   - (b) A **steer re-opens speech:** the `enqueue` branch resets the pipeline and keeps `inFlight`, so the steered continuation of a stopped reply is spoken.
   - (c) **`toggle{atMs?}`** sets `lastSpeechAtMs` at turn-on, and **`conversationStart({idleOffMinutes})`** makes F15 a setting; the notice uses the number.
   - Not changed: the `bargein` guard at `:347` (reviewed in C2 rounds 1–4).
3. **Barge-in bookkeeping on the Mac is adapter state.**
   - A helper `bargein` feeds `stopSpeech{edge}` at once. The helper has already stopped the audio; this keeps new deltas from being spoken over the person.
   - It is held as `pendingBargeAt`. The reducer's `bargein{atMs, transcriptEmpty}` is fed just BEFORE the next `final`, with `transcriptEmpty = text.trim()===""`. A barge-in with no `utter` within 3 s resolves as empty at the next `tick`.
   - With the adapter's own last-sent barge-in flag off (an in-flight race after `duplex{half}`), the `bargein` is fed only as `stopSpeech{edge}`.
   - A helper `route{reason:"config_change"}` feeds `stopSpeech{edge}`. A pulled AirPod stops the speech and listening continues, the P-F2 convention.
4. **Ctrl+R twice uses "upgrade", not "defer".**
   - Dictation still starts on the first press, so V1 latency is unchanged.
   - A second press within **400 ms** cancels that dictation (`cancel{id}`; nothing was transcribed) and turns the mode on.
   - Presses are counted from the RAW chunk by a read-only `prependListener('input')` on Ink's emitter, so it runs before `useInput`. Two `0x12` bytes in one chunk = a double press. `ESC[114;5u` (iTerm2 CSI u) counts as one press.
   - While the mode is on, ONE press turns it off, and dictation is unreachable (single mic owner, §1 `:134`).
   - `voice.conversationKey` (`ctrl+<letter>`, optional) is a direct toggle for terminals that coalesce.
5. **Voice bar (Q8 B), per the approved mockup** (`.tentacle/mockups/voice-conversation/index.html`, Mac B rows):
   - while the mode is on and the field is empty, the input row renders `◉ voice · <state> <meter>` plus hints;
   - typing shows the field again, and the bar's state stays visible in the strip row;
   - the state is in words, not only hue (owner colour-blind);
   - hints: listening `speak · type to write · ctrl+r ×2 off`; thinking `talk to steer · esc stop`; speaking `esc stop speech`, preceded by `talk to interrupt ·` only when `duplex === "full"` and barge-in is on; ask `answer on screen`.
6. **`/voice`** toggles the mode. Disabled / SSH / non-macOS → `unavailableNotice(reason)`, unchanged text (L9). `/settings` (show) gets one local line, `voice: reasoning off for spoken replies (voice.reasoningOff)` or `… on`, only when `voice.enabled`. It is not a session setting and is never synced.
7. **Own vs foreign turn** = started by THIS TUI's driver (typed or spoken) vs `streamTurn({foreign:true})`. A turn id for the reducer is synthesised per `streamTurn` run; a steer stays in the same run.

### Design

Pure modules own the decisions (§7); `useVoice` and `App` only execute.

- **Swift helper (v3).**
  - `Protocol.swift`: `duplex{mode}` command; `duplex` field on `listening`/`route`.
  - `TentacleVoice.swift`: parse the four flags; `duplex` sets the requested mode at runtime (`RoutePolicy.fullDuplex` reads it); the earcon (~80 ms, about −20 dBFS) is played on the player node at `stop{id}` of a continuous listen when `--earcon on`.
  - `Speaker.swift`: voice by identifier when its language matches `speak.lang`, else the language default, plus one `error{voice_missing}` (F8); rate = default × multiplier, clamped.
  - `BargeInGate`/`RoutePolicy`: the floor override.
- **Core** (`conversation.ts`): decisions 2a–c.
- **Config** (`schema.ts` voice block, `key-docs.ts:1840-1960`; defaults in `VOICE_DEFAULTS`, `voice-session.ts:41-54`):

  | Key | Type | Default |
  |---|---|---|
  | `reasoningOff` | boolean | true |
  | `conversationKey` | `ctrl+<letter>` | absent |
  | `tts` | `system`, `off` | `system` |
  | `ttsVoice` | string | absent |
  | `ttsRate` | 0.5–2.0 | 1.0 |
  | `bargeIn` | boolean | true |
  | `bargeInThreshold` | integer dBFS, −70…−20 | absent (helper route floor −48 / −55) |
  | `earcon` | boolean | true |
  | `conversationIdleMinutes` | integer, 1–120 | 10 |
  | `conversationSilenceMs` (added by [`fix/voice-listen-language`](../fix/voice-listen-language.md)) | integer, 300–10000 | 1500 |

  All keys are laptop-only and never carried to a pod.
- **`voice-protocol.ts`:** the v2/v3 commands and messages, typed builders, and parsing of the new messages. An unknown message stays tolerated.
- **`voice-conversation.ts` (new, pure): the adapter.** It is a fold `(AdapterState, Input) → {state, effects}`.
  - **Inputs:** helper messages for the listen id; intents (`toggle{atMs}`, `stopSpeech`); turn feed (`turnStarted{own}`, `text`, `tool_start`, `turnEnded`); ask pending/cleared; link up/down; `tick{atMs}`.
  - **What it holds:**
    - the core model;
    - the endpoint fold over `vad`/`turnp` after `utter`, which emits `stop{id}` and the `turn{id}` asks;
    - `pendingBargeAt`;
    - the last barge-in flag sent;
    - the effective duplex;
    - the listen id.
  - **Effects:**
    - `helper(cmd)`;
    - `send{text, voice}` / `steer{text, voice}`;
    - `fieldInsert`;
    - `notice`;
    - a local `spoken` (`tts:"off"`).
  - **Command mapping:**
    - `listen` → `listen{id}`;
    - `unlisten` → `unlisten{id}`;
    - `bargeIn{enabled}` → `duplex{enabled ? "auto" : "half"}`;
    - `speak{seq,text}` → `speak{seq,text,lang}`, with lang from the model.
- **`voice-press.ts` (new, pure):** `(PressState, {presses, atMs, phase, conversationOn}) → dictationToggle | conversationToggle | upgrade | conversationOff | none` (decision 4).
- **`voice-session.ts`:** the V1 reducer keeps child lifecycle ownership (spawn, `ready`, the F13 3-in-60 s rule). It gains a `conversation` phase, during which dictation inputs are ignored and helper lines for the listen id are routed to the adapter. A child exit while on → mode off + notice; the turn is untouched.
- **`useVoice.ts`:** executes adapter effects; spawn args gain the four flags; `dispose` sends `hush` + `unlisten` before the kill; a 1 s `tick` runs only while the mode is on.
- **`voice-view.ts` + `components/VoiceStrip.tsx`:** `conversationBarView(model, {columns, duplex, fieldEmpty, bargeIn})` (decision 5); the component only renders.
- **Keys:** `keys/layer-voice.ts` (same position, `layers.ts:48-57`):
  - Esc while the mode speaks → `voiceStopSpeech`, consumed; otherwise pass, so a second Esc reaches `escAbort` (L5);
  - the press fold's verdicts → `voiceToggle` / `voiceConversation` / `voiceUpgrade`;
  - behind a dialog, palette or panel → pass (`:41`).

  New `KeyEffect` kinds are executed in `execute.ts`.
- **Send path:**
  - add `voice?: VoiceTurn` to `SessionController.send` opts (`app-types.ts:131-142`);
  - `useTurnDriver` gets a `sendVoice(text, voice)` beside `submit`, through the same row and stream code, plus `enqueue(…, voice)`;
  - the voice tap sits beside `hopTurn` (`:680`);
  - `local-session.ts:43` forwards `voice`.
- **`/voice`:** `commands/voice.ts` + a `registry.ts` entry; a `/settings` line (decision 6).

### Files

In dependency order:
1. `native/voice-mac/Sources/TentacleVoice/{Protocol,TentacleVoice,Speaker,BargeInGate,RoutePolicy}.swift`, plus `Tests/TentacleVoiceTests/{ProtocolV3Tests,SpeakerTests,RoutePolicyTests}.swift`.
2. `packages/core/src/voice/conversation.ts`, plus `packages/core/test/voice/conversation.test.ts`.
3. `packages/config/src/schema.ts` and `key-docs.ts`, plus the config test.
4. TUI pure modules:
   - `packages/tui/src/voice-protocol.ts`;
   - `voice-conversation.ts` (new);
   - `voice-press.ts` (new);
   - `voice-session.ts`;
   - `voice-view.ts`.
5. TUI wiring:
   - `packages/tui/src/useVoice.ts`;
   - `app-types.ts`;
   - `useTurnDriver.ts`;
   - `local-session.ts`;
   - `keys/layer-voice.ts` and `keys/effects.ts` / `execute.ts`;
   - `commands/voice.ts` (new) and `commands/registry.ts`;
   - the `/settings` show site;
   - `components/VoiceStrip.tsx`;
   - `App.tsx`: wiring only.
6. Tests:
   - `packages/tui/test/voice-conversation.test.ts` (new);
   - `voice-press.test.ts` (new);
   - `voice-protocol.test.ts`;
   - `voice-app.test.tsx`;
   - `keys-route.test.ts`;
   - the v2 → v3 fixture bumps in `voice-session.test.ts`.
7. `changelog.d/voice-tui-conversation.added.md`:
   > - **Voice conversation in the terminal (macOS).** With `voice.enabled`, `/voice` or Ctrl+R twice turns on a hands-free mode: speak and the turn is sent (a steer while one runs), replies are spoken in the system voice, Esc stops the speech and a second Esc stops the turn, and talking over the reply (on a headset) stops it and steers without cancelling. Works with AirPods as mic and speakers, or the Mac mic with AirPods out. Settings: `voice.reasoningOff`, `tts`, `ttsVoice`, `ttsRate`, `bargeIn`, `bargeInThreshold`, `earcon`, `conversationIdleMinutes`, `conversationKey`. The voice helper moves to protocol 3.
8. `README.md`: Voice conversation (Mac), a short section. The umbrella's C5 README item covers the Mac half here.
9. This doc.

### Failure modes

| Mode | Converges how |
|---|---|
| Helper crashes mid-mode (F13) | V1's 3-in-60 s rule; the mode goes off + notice; the turn keeps running daemon-side; the next `/voice` respawns (unless the helper is `off` for the session). |
| v2 helper with a v3 TUI | `version_mismatch` at `ready`; the notice says to update the helper (`tentacle voice setup` / reinstall); the mode stays off. |
| `mic_denied` / `no_input` on `listen` | mode off + the V1 notice text. |
| AirPods connect/disconnect while speaking | `route{config_change}` → `stopSpeech{edge}`; listening continues; the bar shows the new output; `route_lost` → mode off + notice. |
| AirPods as input (VP off, full-duplex) | `listening.duplex = "full"`, so the "talk to interrupt" hint shows; the speech gate is the helper's; the echo rule F1 is resolved via decision 3. |
| Echo loop (F1) | the reducer trips → `bargeIn{false}` → `duplex{half}`; a `bargein` already in the pipe → `stopSpeech{edge}` only. |
| `tts_failed` / `voice_missing` | `spoken{seq}` arrives (helper contract); one notice per code per mode. |
| `tts:"off"` | no `speak` reaches the helper; local `spoken{seq}`; the mode still auto-sends. |
| Esc while speaking, then Esc | first: `stopSpeech{user}` → `hush`, the rest of the reply is silent, no abort; second: passes to `escAbort` (L5). |
| Spoken "yes" with an ask up (F6) | never sent: `fieldInsert` + "answer the approval first"; the ask is spoken from the broker's request; a key answers (L4). |
| Link drop (F4; `connect`, pods) | `linkDown` → hush + "connection lost" + paused; `up` → listening, no re-speak. |
| Coalesced double press (busy loop) | the raw chunk carries two `0x12` → still a double; a press split across >400 ms → dictation then finish, the V1 behaviour (documented in key-docs). |
| CSI u terminals | `ESC[114;5u` counted as Ctrl+R. |
| Second mode-on after a long gap | `toggle{atMs}` resets the idle clock (decision 2c), so no instant off. |
| Typed prompt while the mode is on | an own turn → spoken (Q7: this edge started it). |
| Another client's turn on the same session (F14) | foreign → shown, silent. |
| Voice prompt rejected by the daemon | the driver's existing error row; the mode stays listening. |
| `/quit` / unmount mid-speech | `hush` + `unlisten` before the kill (mic dot off). |
| Pod `run`/`attach` (L6) | the helper is spawned only by the laptop TUI; `voice` travels on the RemoteSession frame; the ask comes from the laptop broker. |
| SSH / disabled / non-macOS (L9) | `/voice` and the double press → `unavailableNotice(reason)`; nothing is spawned. |

### Tests

Each test is red first: on the missing symbol's PROPERTY, never an import error. Each named mutation must turn it red.

- **Core (decision 2):**
  - `stopSpeech{user}` while speaking → `[hush]`, `inFlight` empty, `listening`, and the next delta of that turn is not spoken; `{edge}` → no `hush`;
  - a steer after `stopSpeech` → the continuation is spoken;
  - `stopSpeech` never trips F1;
  - `toggle{atMs: T}` then `tick{T + 9 min}` → still on (with `idleOffMinutes: 10`);
  - `conversationStart({idleOffMinutes: 2})` → off at 2 min, and the notice says 2.
  - *Mutations:* `stopSpeech` keeps `inFlight` → red; the steer does not reset → red; ignore `atMs` → red.
- **Swift** (`bun run voice:test`):
  - `duplex{half}` → `RoutePolicy.fullDuplex` false on a headset route;
  - `listening`/`route` carry `duplex`; `ready.v == 3`;
  - flags parsed;
  - `Speaker` with an unknown `ttsVoice` → default voice + one `voice_missing` + `spoken`;
  - the rate is clamped;
  - the earcon is scheduled once at a continuous `stop` and not at a dictation `stop`.
  - *Mutation:* `duplex` ignored → red.
- **T10-a `voice-protocol`:** v3 accepted, v2 refused; every new message parses; the builders encode the exact helper lines (golden strings from `Protocol.swift:223-230`).
- **T10-b `voice-press`:**
  - one byte → dictation;
  - two bytes in one chunk → conversation;
  - a second press at 399 ms → upgrade, at 401 ms → finish;
  - a press while on → off;
  - CSI u → a press.
  - *Mutation:* window 0 → red.
- **T10-c `voice-conversation` adapter (the load-bearing table, one test per row):**
  - `final` → `send{voice:{reasoning:"off"}}`, and `"keep"` with `reasoningOff:false`;
  - while a turn runs → `steer{voice}`;
  - deltas → ordered `speak{seq}`;
  - `bargein` → `stopSpeech{edge}` then, at `final`, `bargein{transcriptEmpty}` before the send; four empty ones in 30 s → `duplex{half}` once;
  - `route{config_change}` → `inFlight` empty;
  - `tts:"off"` → no helper `speak`, mode back to `listening`;
  - a foreign turn → no `speak`;
  - an ask → no send.
  - *Mutations:* drop the route rule → stuck `speaking` → red; feed `bargein` with `transcriptEmpty:false` → the echo test red.
- **T10-d App** (`ink-testing-library`, fake spawner, `voice-app.test.tsx` pattern):
  - `/voice` → the helper receives `listen`;
  - the fake helper's `utter` + `vad` + `final` → the fake session's `send` receives `opts.voice = {reasoning:"off"}`;
  - streamed `text` → `speak` lines in order;
  - Esc while speaking → `hush`, the session's abort NOT called; Esc again → abort called;
  - the frame shows the voice bar row while the field is empty;
  - disabled → the notice and no spawn.
- **`keys-route.test.ts`:** Esc precedence (voice before `escUpload`/`escAbort`); the toggle behind a permission dialog → pass.
- **Journey (one client principal + the daemon):** "the person speaks in the TUI → the daemon's turn carries `voice:{reasoning:"off"}` → the reply is spoken".
  - Driven: App over the REAL `RemoteSession` ↔ in-process daemon stack (the existing local-runtime test harness; locate it with `rg -l createLocalRuntime packages/*/test`) with a fake model and the fake helper; the assertion is the request the fake model received (`reasoning:"off"` + the transient line, C3) and the `speak` lines.
  - Cross-cutting rules it crosses: the single broker (the ask in the journey is the laptop broker's) and forward-compat (`voice` is a strip field).
  - If no harness reaches the daemon from App, Execution says so and the journey test stops at `RemoteSession` with a fake `Connection`.

## Execution

*— claude-sonnet-5-5, 2026-12-16* (in progress; slices below are appended as they land)

**Load-bearing check (re-run):** holds as the plan says — the reducer's `bargein` is a no-op with barge-in off (`conversation.ts` `case "bargein"`), and it has no route input and no stop-speech event before this slice. Closed by decision 2 (below) plus the adapter rules.

**Slice 2 — core (DONE).** `conversation.ts`: `stopSpeech{source}` event + `stopSpeech()` (keeps `turnId`, sets `capped`/`restNoticed`, empties `inFlight`, `speaking`→`listening`, `hush` only for `user`); the `enqueue` branch of `finalTranscript` now resets the pipeline (keeps `inFlight`); `toggle{atMs}` sets `lastSpeechAtMs` at turn-on; `conversationStart({idleOffMinutes})`, `model.idleOffMinutes`, the notice uses the number. Tests: `packages/core/test/voice/conversation-stop-speech.test.ts` (a sibling file, not appended to `conversation.test.ts`: the shell here refuses heredoc appends) — 7 tests, whole `core/test/voice` 168 pass. **Mutations (each turned the named test red, then reverted):** `stopSpeech` keeps `inFlight` → 2 fail (user + edge); ignore `atMs` → `toggle{atMs} re-arms` red; steer does not reset → `a steer after stopSpeech` red.

**Slice 3 — config (DONE).** `schema.ts` voice block + `key-docs.ts` (9 keys; `bargeInThreshold`/`ttsVoice`/`conversationKey` without a default), `docs/guide/configuration.md` regenerated with `bun run docs:config`, `key-docs.test.ts` T2b list updated, new `voice-conversation-config.test.ts` (range/strict). `packages/config` 708+3 pass.

**Slice 4a — `voice-protocol.ts` v3 (DONE).** `VOICE_PROTOCOL_VERSION = 3`; commands `listen/unlisten/speak/hush/duplex` with builders and helper-side decode; messages `utter/speaking/spoken/bargein/route`, `duplex?` on `listening`; error codes `tts_failed`/`voice_missing`. `voice-session.ts` message union gains the new members and ignores them (the dictation reducer never sees them as its own). Fixtures bumped v2→v3 (`voice-protocol.test.ts`, `voice-session.test.ts`, `voice-app.test.tsx`); new `voice-protocol-v3.test.ts` (golden lines, round trip, malformed, optional `duplex`). The three v2-accepting tests were red on the bump (shown), green after the fixture change.

**Slice 4b — `voice-press.ts` + `voice-conversation.ts` (DONE, pure).** `voice-press.ts`: `countPresses(chunk, letter)` (control byte + CSI u), `foldPress` (`dictationToggle | conversationToggle | upgrade | conversationOff | none`, window 400 ms, `<=`). `voice-conversation.ts`: the adapter `foldConversation(state, input, fatalNotice?) → {state, effects}`, effects `helper | send | steer | fieldInsert | notice`; owns the listen id, the endpoint fold (`ENDPOINT_EDGE_DEFAULTS.mac`, window ms = delta of the cumulative `vad.ms`), `pendingBargeAt` (+3 s tick resolve), the last barge-in flag sent, the effective duplex, one notice per `tts_failed`/`voice_missing`, `tts:"off"` local `spoken`. Tests: `voice-press.test.ts` (10), `voice-conversation.test.ts` (18, one per table row). **Mutations (red, reverted):** press window 0 → 2 red (399 ms upgrade + the 400 pin); drop the `route{config_change}` rule → `route…inFlight empty` red; `bargein{transcriptEmpty:false}` always → the echo test red.

**Slice 5a — `useVoice.ts` + `VoiceConfig` (DONE, not yet used by App).** `VoiceConfig`/`VOICE_DEFAULTS` gain the nine conversation keys. `useVoice` gains `options.conversation {send, steer}`, handle members `conversation` (adapter state), `toggleConversation()`, `stopSpeech()`, `feed(input)`; spawn args `--tts-voice/--tts-rate/--bargein-floor/--earcon off` (only when non-default); helper lines other than `ready` go to the adapter while the mode is on; a child exit while on feeds a toggle (mode off, turn untouched); `hush`+`unlisten{id}` before the kill on unmount/`dispose`; the V1 1 s clock is off while the mode is on (it would otherwise kill the child at its 10-min dictation idle rule); a toggle with no ready child spawns it and turns the mode on at `ready` (`pendingOnRef`). `voice-app` + `voice-session` suites still green (62 pass).

**HANDOFF — remaining work, in this order** (a fresh executor continues here; commit nothing, gate is the script's):
1. **Send path:** `app-types.ts:131-142` add `voice?: VoiceTurn` to `SessionController.send` opts; `useTurnDriver.ts` add `sendVoice(text, voice)` beside `submit` (same row/stream code) and pass `voice` to the steer at `:980-985` (`enqueue(…, voice)`); a turn tap beside `hopTurn?.event` (`:680`) feeding `feed({kind:"turnStarted"|"text"|"toolStart"|"turnEnded"})` with a synthesised turn id per `streamTurn` run (`own` = not `foreign`); `local-session.ts:43` forward `voice`.
2. **App wiring:** `App.tsx:1082` pass `conversation: {send: sendVoice, steer: enqueueVoice}` to `useVoice`; feed `askPending/askCleared` from `snap.permission.pending` and `link` from `LinkFeed.onLinkStatus`; raw-chunk press counting via `prependListener("input")` on Ink's `internal_eventEmitter` (`countPresses(chunk, letterOf(config.key))` → `foldPress`), executing `upgrade` = `voice.cancel()` + `toggleConversation()`; `voice.conversationKey` direct toggle.
3. **Keys:** `keys/layer-voice.ts` Esc while `voice.conversation.model.state === "speaking"` → `voiceStopSpeech` (consumed, else pass → `escAbort`); new `KeyEffect` kinds in `keys/effects.ts`/`execute.ts`; `keys-route.test.ts` (Esc precedence before `escUpload`/`escAbort`; behind a dialog → pass).
4. **View:** `voice-view.ts` `conversationBarView(model, {columns, duplex, fieldEmpty, bargeIn})` (decision 5, state in words) + `components/VoiceStrip.tsx` renders it; `/voice` (`commands/voice.ts` + `registry.ts`; disabled/SSH/non-macOS → `unavailableNotice`); `/settings` line (decision 6).
5. **Swift helper v3** (`native/voice-mac`): `VOICE_PROTOCOL_VERSION = 3`; `duplex{mode}` command (decode + `encodeCommandForTest`); `duplex` field on `listening`/`route`; flags `--tts-voice --tts-rate --bargein-floor --earcon`; `RoutePolicy.fullDuplex` honours the requested mode; earcon at a continuous `stop`; `Speaker` voice-by-identifier with `voice_missing`, rate clamp; tests per the plan; `bun run voice:test`.
6. **Tests:** `voice-app.test.tsx` T10-d (`/voice` → `listen`; `utter`+`final` → `send` with `opts.voice`; text → `speak`s; Esc → `hush` without abort, Esc again → abort; bar row; disabled → notice, no spawn), the journey over the real `RemoteSession` (`rg -l createLocalRuntime packages/*/test`), README section, mutation pastes.

**Drift so far:** (1) the V1 reducer is NOT given a `conversation` phase: `useVoice` routes helper lines of the listen id to the adapter while the mode is on and feeds the V1 reducer only `ready`/exit/spawn events (same effect — dictation inputs are unreachable while on, the F13 rule still owns the child lifecycle — with no change to `VoicePhase` consumers). (2) New tests live in sibling files (`conversation-stop-speech.test.ts`, `voice-protocol-v3.test.ts`) because the shell refuses heredoc appends here. **Not yet done:** Swift helper v3 (flags, `duplex`, earcon, voice, rate), `useVoice`/App wiring, send path (`voice` on `SessionController.send`, driver tap), keys layer, `/voice`, `/settings` line, voice bar, README, changelog, journey + App tests.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-16*

- **Review 1 (HIGH, protocol skew) — FIXED.** The Swift helper is now v3: `VOICE_PROTOCOL_VERSION = 3` (`Protocol.swift`), `duplex{mode: auto|half}` command (decode + `encodeCommandForTest`; `full` is refused), a `duplex` field on `listening` and `route` (the effective mode, `RoutePolicy.fullDuplex`), a `route{reason:"duplex"}` after a change. `swift test --filter "ProtocolV2Tests|ProtocolTests|RoutePolicyTests|SpeakerTests"` → 36 tests, 0 failures (new `testV3DuplexCommandAndFields`; the two "v":2 fixtures bumped).
- **Review 2 (HIGH, spawn flags) — FIXED.** `main` strips `--tts-voice --tts-rate --bargein-floor --earcon` before the mode switch. Evidence: `tentacle-voice --tts-voice x --tts-rate 1.2 --bargein-floor -50 --earcon off --version` prints `tentacle-voice protocol 3` (Review 1 showed the pre-fix `unknown mode` exit). Applied: voice by identifier for its language (`voice_missing` after `ready` when not installed), rate clamped 0.5…2, barge-in floor override. **PARTIAL:** `--earcon` is parsed but the stop cue is not played yet.
- **Review 3 (MEDIUM, unreachable settings) — FIXED.** `App.tsx` passes `conversation {send, steer}` to `useVoice` (through `runRef`, → `run(text, {voice[, steer]})` → `session.send` opts / `session.enqueue(…, voice)`; `local-session.ts` forwards the voice mark), feeds the turn tap (`voice-tap.ts`, pure; `streamTurn` → `voiceTap`), `askPending/askCleared` from `permission.pending`, `link` from `onLinkStatus`, and the press fold (a prepended Ink stdin listener counts presses per raw chunk; `foldPress` decides dictation / conversation / upgrade / off). New: `/voice` (`commands/voice.ts`, unavailable → `unavailableNotice` every time), `voice.conversationKey` direct key (`voiceConversationToggle` effect), Esc-while-speaking (`voiceStopSpeech`, `voiceSpeaking?()` on the snapshot), the bar (`conversationBarView`, state in words). **PARTIAL:** the `/settings` line (decision 6) is not added; the bar has no `fieldEmpty` input.
- **Review 4 (MEDIUM, tests) — PARTIAL.** Added `voice-conversation-app.test.tsx` (T10-d: `/voice` → `listen`; utter+final → one turn; reply → `speak`; Esc → `hush`; Ctrl+R twice in one chunk → conversation, one press → `unlisten`; disabled → notice, no spawn) and `voice-layer-conversation.test.ts` (Esc precedence before `escAbort`; pass behind a panel; no member → never). The old V1 test `voice-app` "second Ctrl+R stops" now waits past `DOUBLE_PRESS_MS` (a faster press is the upgrade, by design). Registry/help tests list `/voice`. **Not done:** the journey test over the real `RemoteSession` (§8), the README section.
- **Mutations (each red, reverted):** `voiceSpeaking` branch off → `speaking: Esc is voiceStopSpeech` red; `send` a no-op → 2 T10-d red; `voiceTap` a no-op → 2 T10-d red; `presses: 1` instead of the chunk count → the Ctrl+R-twice test red.
- **Gate (touched files only):** `bun test` on voice-conversation-app, voice-app, voice-layer(+conversation), voice-conversation, voice-session, commands-registry, app-commands, app → green after the voice-app fix; `bunx biome check packages/tui native` clean. Whole-repo `typecheck`/full suite NOT run (the script's): `tsc -p packages/tui` alone cannot resolve workspace packages here.

### Fix round 1 — closed state (verification + the three PARTIALs)

*— claude-code 2.1.332 (Claude), 2026-12-16*

Verified the four review-1 findings on the branch before editing: **(1)** both ends at 3 (`Protocol.swift:10`, `voice-protocol.ts:17`); **(2)** the flag strip is in `main`; **(3)** `/voice`, the keys, the bar and the send path are wired. Four items were still open:

- **Review 2 PARTIAL (`--earcon` parsed but silent) → FIXED.** New `Earcon.swift`: `earconDue(continuous:enabled:)` (pure), `Earcon.stopped` (one play per stop event, spy seam) and `SystemCue` (system sound 1104 — off the speech queue and the capture graph). `TentacleVoice.swift` plays it at a CONTINUOUS `.stop` only, gated by `op.earcon`; `EarconTests` (4 tests).
- **Review 3 PARTIAL (no `/settings` line, decision 6) → FIXED.** `voiceSettingsLine(config)` in `voice-view.ts` (pure; `null` while voice is off), `CommandContext.voiceSettingsLine`, the `/settings` show branch appends it, App supplies it from `voiceConfig` (in the callback's deps). Local only: a sync sends the session's settings, never this line (`app-commands` asserts `synced == ["sync"]`).
- **Review 4 PARTIAL (no journey test) → FIXED.** `packages/tui/test/voice-journey.test.tsx`: the real App over `createLocalRuntime` → `RemoteClient` ↔ `Connection` → `SessionHost`, fake model + fake helper; `/voice` → `listen`; `utter`+`final` → the model's request carries `reasoning:"off"` AND `VOICE_SPOKEN_LINE`; the reply → `speak`.
- **Plan item 8 (README) → added** `## Voice conversation (Mac)`.

**Mutations (each red, reverted):** App's `conversation.send` drops the voice profile → the journey test red at `expect(call?.reasoning).toBe("off")` (`undefined`); App's `voiceSettingsLine` returns `undefined` → the `/settings` test red; `earconDue` ignores `continuous` → 2 of 4 `EarconTests` red.

**Gate (touched files only):** `bun test` on voice-journey, voice-view, app-commands, voice-conversation-app, voice-app, voice-layer-conversation, commands-registry → 88 pass / 0 fail; `swift test --package-path native/voice-mac --filter "EarconTests|ProtocolV2Tests|RoutePolicyTests|SpeakerTests"` → 29 tests / 0 failures; `bunx biome check` on the touched files → clean. Whole-repo suite / typecheck: the orchestrator's script.

### Live check — the owner's, at the Mac (umbrella C5, `voice-conversation.md:387-396`)

Precondition: the helper rebuilt at v3, and `voice: { "enabled": true }`. The task stays in **execution** until every line below is ticked, with date and result.

- [ ] **L1** — ten turns in Italian and English with the local model, then ten with DeepSeek: each spoken turn is sent by itself and its reply is spoken.
- [ ] **L2** — five barge-ins on AirPods: the speech stops, your sentence steers, and the turn is **not** cancelled (the transcript continues).
- [ ] **L3** — 5 min of the assistant speaking with nobody talking, with no false barge-in, on each route:
  - (a) built-in speakers + mic (half-duplex: Esc stops speech);
  - (b) **AirPods as mic and speakers**;
  - (c) **Mac mic + AirPods output** (`voice.input: "builtin"`).

  Also, on (b) and (c), one 3-turn conversation each.
- [ ] **L4** — trigger a shell approval: the ask is spoken verbatim, a spoken "yes" is NOT sent (the text lands in the field with "answer the approval first"), and a key answers.
- [ ] **L5** — while a reply is spoken: Esc stops the speech only, and a second Esc stops the turn.
- [ ] **L6** — a `tentacle run` pod session in voice mode works, with no helper in the pod.
- [ ] **L7** — Wi-Fi off, local model: a voice turn works offline.
- [ ] **L8** — after a session: no audio file under the config dir or the project, and no "The user is listening…" line in the session's `<uid>.jsonl`.
- [ ] **L9** — `ssh localhost`, then `tentacle`, then `/voice` (and Ctrl+R twice): one notice, no mic.

Also check: connect/disconnect AirPods mid-reply (the speech stops, listening continues), and Ctrl+R twice from Terminal.app and iTerm2.

### Fix round 2

*— claude-sonnet-4-5, 2026-12-17*

Both MEDIUMs of Review round 2 were **test coverage**, so each fix is a test shown red by mutation, plus the smallest production extraction the first one needs.

- **MEDIUM 1 (Swift flag strip untested) → FIXED.** The inline parse in `TentacleVoice.swift:main` is now the pure `VoiceArguments.parse` (same file, just above `CaptureOptions`); `main` only publishes the result to the globals (`CaptureOptions.current.*`, `SystemSynth.*`). New `native/voice-mac/Tests/TentacleVoiceTests/VoiceArgumentsTests.swift` (4 tests): every flag is taken out of `rest`, the four v3 flags alone leave no mode, the defaults, and both `--yes` spellings + an unparsable `--tts-rate`.
  - **RED before green:** the same test against `parse` with the four `--tts-voice/--tts-rate/--bargein-floor/--earcon` lines removed (the pre-R1-2 inline behaviour) → 12 assertion failures, e.g. `XCTAssertEqual failed: ("["--tts-voice", "x", …]") is not equal to ("[]")` and `("nil") is not equal to ("Optional("x")")`. Green after restoring: 88 executed, 0 failures, 1 skipped (hardware).
  - **Empirical (what R1-2 could not run):** the built helper with all four v3 flags + `--version` → `tentacle-voice protocol 3`, exit 0 (previously `--tts-voice` would have been `args.first` → `unknown mode`, exit 2).
- **MEDIUM 2 (Ctrl+R twice unpinned at App level) → FIXED** (with one correction to the finding). The reviewer's cited mutation was re-run: forcing `presses: 1` in `App.tsx` (`foldPress`'s input) makes the existing one-chunk test red (`voice-conversation-app.test.tsx:153`, 3 pass / 1 fail) — that case was already non-vacuous. The real gap was the *other* half of decision 4: two separate presses inside the window, where App must execute `cancel` **then** `toggleConversation`. New test in `packages/tui/test/voice-conversation-app.test.tsx` ("a second Ctrl+R inside the window upgrades the dictation"): first press → `start` id 1, second press inside `DOUBLE_PRESS_MS` → `cancel` id 1 **and** `listen … mode:"continuous"`, no `stop`, no second `start`.
  - **Mutation:** the upgrade branch calls `voice.toggle()` (a finish) instead of `voice.cancel(); voice.toggleConversation()` → red at the `cancel` assertion (4 pass / 1 fail); reverted, tree clean.
- **Gate (touched files only):** `bun run voice:test` → 88 executed / 0 failures / 1 opt-in skip; `bun test packages/tui/test/voice-conversation-app.test.tsx` → 5 pass / 0 fail; `bunx biome check` on the touched TS files → clean. Whole-repo `bun run check` is the orchestrator script's. Live check L1–L9 still owed by the owner.

## Review

*— claude-opus-5-5, 2026-12-16* (fresh context; same family as the planner, different from the executors)

**Verdict: REQUEST-CHANGES.** The branch is a partial Execution (its own HANDOFF lists steps 1–6 as not done), and merging it now would break the dictation feature that already shipped.

1. **HIGH: protocol skew breaks V1 dictation.** `packages/tui/src/voice-protocol.ts:17` is `3`, but the helper source is still `2` (`native/voice-mac/Sources/TentacleVoice/Protocol.swift:10`). Every Ctrl+R then gets `version_mismatch` at `ready`, even with a freshly rebuilt helper. Fix: land the Swift v3 work (HANDOFF 5) on this branch, or keep both ends at 2 until it lands.
2. **HIGH: new spawn flags kill the helper.** `packages/tui/src/useVoice.ts:191-196` passes `--tts-voice/--tts-rate/--bargein-floor/--earcon`. The helper does not strip them (`TentacleVoice.swift:705-738`), so `args.first` is the flag, which hits `unknown mode` and exits. Any non-default value of one of those keys therefore breaks dictation through the F13 retries.
3. **MEDIUM: settings and changelog for a feature that can't be reached.** `App.tsx:1082` does not pass `conversation`. There is no `/voice`, no keys, no bar, and the send path carries no `voice`. Yet the nine `voice.*` keys are accepted (`packages/config/src/schema.ts`) and do nothing, which breaks decision 1 ("none is a silent no-op"). `changelog.d/voice-tui-conversation.added.md` also announces the feature.
4. **MEDIUM: required tests are missing.** The plan's T10-d App tests, the `keys-route` cases and the journey test (§8) are not there.

**What holds:** core decisions 2a–c read correctly. After a steer, the pipeline reset with `turnId: null` lets the next delta rebuild it (`conversation.ts:799-805`). The pure adapter and press fold match the plan.

**Gate:** the touched suites (core voice, config, tui voice-*) give 994 pass / 0 fail; `bun run lint` is clean; `bun run typecheck` is clean. The full `bun run test` was not run.

**Mutation:** my mutation of `stopSpeech` was refused by the sandbox (permission). The mutations listed in Execution are unverified by this review.

**Executor behaviour:** the doc is honest about the partial state and the drift. But the version bump on the TUI side shipped ahead of its peer.

### Fix round 2 (gate)

*— deepseek-v4.1-flash 2026-12-17*

- **Gate: App's effect list moved (8 structure tests red).** The three inline feed effects (`askPending/askCleared`, the `link` subscription, the raw-chunk press listener) left `App.tsx` for a new executor hook `packages/tui/src/useVoiceWiring.ts`, called where they sat, so App still declares the frozen 24 effects in the same order and no decision moved (the wires only call `voice.feed` / `countPresses`).
- **Gate: `tentacle/SKILL.md` stale.** `bun run skills:gen` adds the `/voice` line; the file crossed the 12 000-char cap, so three hand-written sentences were tightened (description 187 chars, file 11 985). `builtin-skills.test.ts` green.
- Touched tests: the 8 structure files + quit/clear + voice-app/voice-conversation-app/voice-layer/voice-view/app-commands/app-frames/keys-route/voice-journey/voice-conversation/voice-press → 0 fail. `biome check` on the changed files clean.

### Round 2

*— claude-opus-5-5, 2026-12-17* (fresh-context reviewer; diff `3546d19bb..HEAD`)

**Verdict: REQUEST-CHANGES** (no HIGH left; two MEDIUM test gaps — AGENTS §4 requires every fix to ship a regression test, and R1-2 has none).

- R1-1 (protocol skew) **fixed**: `Protocol.swift:10` is `3`, `duplex` command + field wired; `bun run voice:test` 84 executed, 0 fail.
- R1-2 (flags kill helper) **fixed by reading**: `TentacleVoice.swift` main strips `--tts-voice/--tts-rate/--bargein-floor/--earcon` before the mode switch. Running the binary was refused by the sandbox, so not shown empirically.
- R1-3/4 (unwired, tests missing) **fixed**: send/steer carry `voice`, `/voice`, Esc layer, bar, tap, journey test. Mutations (reverted, tree clean): drop `voice` from `useTurnDriver` send opts → journey red; Esc rule off in `layer-voice.ts` → T10-c layer + T10-d App red.
- **MEDIUM 1:** no test pins the Swift flag stripping (the R1-2 fix): flags are parsed inline in `main` (`TentacleVoice.swift` ~`:753-770`); a regression reintroduces the `unknown mode` exit silently. Extract a pure `parseFlags(args)` + one Swift test.
- **MEDIUM 2:** Ctrl+R twice (decision 4) is unpinned at App level: `useVoiceWiring.ts` raw-chunk count → `App.tsx:2959-2973` `foldPress` has no test feeding `\x12\x12` (only the pure `voice-press` fold is tested); forcing `chunkPressesRef` to 1 would stay green.
- Gate: touched suites (tui voice*/app-commands/registry/keys-route, core voice, config) 1130 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not run. Live check L1–L9 still owed by the owner.

### Round 3

*— claude-opus-5-5, 2026-12-17* (fresh-context reviewer; diff `HEAD~1`)

**Verdict: APPROVE.** Both round-2 MEDIUMs are closed; no new finding.

- R2-1 **fixed**: argv parsing is a pure `VoiceArguments.parse` (`TentacleVoice.swift:41-91`) + `VoiceArgumentsTests.swift`. Mutation: drop the `--earcon` `takeValue` → `voice:test` 4 failures; reverted → 88 executed, 0 fail. The refactor keeps the old defaults (`input "default"`, VP on, rate untouched when absent) and flag order.
- R2-2 **fixed**: mutation `presses: 1` in `App.tsx` (`foldPress` input) → "Ctrl+R twice in one chunk opens the conversation" red; the new upgrade test pins cancel → listen. Reverted; tree byte-identical.
- Gate: touched suites 1112 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not run here. Live check L1–L9 still owed by the owner (task stays in execution until ticked).
