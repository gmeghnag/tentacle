# eval/voice-full-control — everything by voice, with a 3-second stop window before dangerous actions

> **Status:** review (the owner has decided WHAT; this eval designs HOW and waits for the owner's answers at the end)
> **Branch:** none (an `eval`: committed directly to `main`, AGENTS §10)
> **Type:** eval · **Size:** — (L overall if built, split into the slices in §7) · **Blast:** nil now; load-bearing if built (permission answers, the single broker, the pod trust rule, the Mac helper's overlay and cursor path) · **Suited:** Opus plan; a strong model runs the load-bearing slices; fresh-context Review is mandatory
> **Changelog:** none (an eval carries no code)
> **Mockups:** `.tentacle/mockups/voice-full-control/index.inline.html` (Mac arrow, TUI bar, phone strip; at least two variants each, the recommended one marked; light and dark; `?nuovo=1`)
> **Supersedes:** `docs/feat/voice-tui-conversation.md` «Speech never approves» (`:35`), its F6 row (`:215`) and live check L4 (`:341`); the reducer rule F6 (`packages/core/src/voice/conversation.ts:18-19`)
> **Unifies, does not duplicate:** `TODO.md` eval/send-countdown (owner 2026-12-21), feat/desktop-risk-gate (`TODO.md:69`, realtime-desktop slice 5), `docs/eval/realtime-desktop.md` §4.3 (`:409-433`)

## Context

*— claude-opus-5-5, 2026-12-22*

### The decision (made; not re-opened here)

Owner, 2026-12-22, verbatim:

> «facciamo modalità tutto a voce senza limiti con lui che per le azioni pericolose aspetta 3 secondi e mostra il
> countdown vicino alla nostra freccia custom (che deve essere sempre visibile anche quando non sta cliccando nulla)»

In English: a fully voice-driven mode with no limits. For dangerous actions tentacle waits 3 seconds and shows the
countdown next to our custom arrow. The arrow must always be visible, also when it is not clicking anything.

**Why.** On the M1 the owner drove the desktop by voice (Italian, TUI conversation mode, the desktop work modes). Every
permission ask, for example each `desktop_launch`, needed a key press. The reason is a rule that agents set under a
delegation: «Speech never approves» (`docs/feat/voice-tui-conversation.md:35`). The reducer enforces it in F6: with an
ask up, a transcript goes to the input field with the notice «answer the approval first: the text is in the field»
(`packages/core/src/voice/conversation.ts:663-677`). The bar says «● voice · approval pending — answer it with a key»
(`packages/tui/src/voice-view.ts:128`). The owner now overrides that rule.

**This eval answers one question: HOW.** Five parts, as the owner asked:
1. the scope: what a spoken answer can approve, how «yes» is recognised, and what counts as «dangerous»;
2. the countdown;
3. the arrow that is always visible;
4. security, stated plainly;
5. failure modes, slices and the journey test.

**Repro** (the capability is missing; `main` @ `8828573bc`, 2026-12-22):

```
$ bun .tentacle/tmp/voice-full-control/tui-frames.ts      # renders the shipped PermissionPrompt + conversationBarView
╭─ Run a shell command? ─────────────────────────────────────────────────────
 rm -rf dist && git push origin main
 ~/progetti/demo · writes limited to here + allowed dirs
❯ Allow once
  Allow `rm` commands for this session
  Deny
  No, let's talk about it
 ↑↓ choose · enter confirm · y/a/n/t · esc deny
  ● voice · approval pending — answer it with a key
$ rg -n "answer the approval first" packages/core/src/voice/conversation.ts
669:        ? "answer the approval first: the text is in the field"
```

The script (it renders the real `PermissionPrompt` and the real `VoiceStrip` fed by `conversationBarView`, in light and
dark, into `frames.json`) is pasted in the mockups folder's `README.md`. The mockups use these frames.

### Tentacle today (verified against the code, `main` @ `8828573bc`)

| Fact | Where | What it means here |
|---|---|---|
| F6: an ask pending blocks every send; a spoken yes goes to the field | `core/src/voice/conversation.ts:18-19`, `:428-454`, `:663-677` | **The one rule this eval replaces.** The reducer already knows the ask (`model.ask`, `:100-101`). It is fed from the TUI's laptop broker (`tui/src/useVoiceWiring.ts:44-51`). |
| The ask is spoken from the broker's OWN request, by a fixed template, never by a model; never truncated | `core/src/voice/ask-speech.ts:1-17`, `:45-60` | Kept. The spoken line's suffix «Answer on screen» changes to the new answer hint (localised). |
| The reducer is shared by both edges (Mac TUI, phone) | `conversation.ts:12-15` | The new approval rules go in the SAME pure reducer, so the phone gets them when its conversation slices land. |
| The reducer knows when the person starts speaking (`capturing`) | `conversation.ts:58`, `:292`, `:356` | The countdown can freeze on speech **onset**, before any transcript exists (§3.2). |
| Every TUI answer goes through `PermissionController.answer(response)` | `tui/src/permission-ui.ts:307` | A spoken answer calls the SAME function a key calls: one broker, one path. |
| Exactly one `PermissionBroker`, shared by runtime and TUI | `core/src/permission.ts:527`; `cli/src/main.ts:2878`, `:2476` (`runEngineTui`) | The spoken answer never creates a second answer path (§4.4). |
| A `danger` option is reached ONLY by an explicit `optionId` from a surface that draws it | `client/src/permission-router.ts:205-233`; `core/src/ask-choices.ts:57-61`, `:423-424` (a danger option is never quick, lasting or primary) | A spoken yes is a surface that draws nothing. Reaching a danger option needs an explicit rule (§3.1, Q3). |
| The phone's lock screen never answers a danger option | `daemon/src/permission-map.ts:171-177` | Same spirit: what a lesser surface may answer is decided in one place. |
| Risk words already exist, shared by desktop and browser | `core/src/turn-taint.ts:13-28` (`RiskClass`) | «Dangerous» is defined on these classes (§3.3). No second vocabulary. |
| The browser classifier names each action's risk classes | `browser/src/classify.ts:220`, `:265-288` (`actionRisks`) | Reused as is for browser asks. |
| Desktop ops with a hard class | `core/src/desktop-lease.ts:666-678` (`hardRisk`: terminal, launch, clipboard_write, close) | Reused. `launch` is NOT dangerous (it is the owner's example of a needless key press). |
| After a turn has read web content, these classes get a full confirm, «never … the countdown» | `turn-taint.ts:1-4`, `:37-46` (owner Q3 2026-12-17, provisional), `:60-66` | Conflicts with «no limits». It needs an owner answer (Q2). |
| Shell commands are split into simple commands; substitution is refused | `agent/src/shell-prefix.ts:1-15`, `:87` (`splitSimpleCommands`) | The shell risk rule reuses this split (§3.3). |
| The person's pointer movement trips a gate at 8 pt cumulative, reset after 500 ms still | `core/src/desktop-pause.ts:17`, `:20` | The same gate cancels a countdown (§3.2). No new threshold. |
| Half-duplex: the mic is muted while tentacle speaks | `native/voice-mac/Sources/TentacleVoice/Capture.swift:208-216` | Tentacle's own speech cannot be heard as the person's speech on speakers. |
| The echo canceller's reference is **only tentacle's own TTS** | `Speaker.swift:4-6`, `Capture.swift:61` | **Audio from other apps (a video, a call, music) is NOT cancelled.** The core self-approval risk (§4.1). |
| Nothing detects other apps' audio output | `rg "IsRunningOutput\|ProcessObjectList" native` → nothing | New. Spike S0 (§7). |
| The arrow: an `NSPanel` that ignores the mouse, at `assistiveTechHigh`, on every Space; the word only during an action | branch `feat/desktop-agent-pointer`: `docs/feat/desktop-agent-pointer.md:86-93` (D1), `:108-114` (D3); `native/desktop-mac/Sources/*/AgentPointer.swift:18-28` (the owner's shape) | The arrow and its word exist, but only around an action. «Always visible» is new (§3.4). **Not on `main` yet.** |
| OD1 = B: the arrow stays up for the whole turn; OD2: the phone's video shows the same arrow and word | same doc `:298` | Whatever the arrow shows, the countdown included, also reaches the phone's live video for free. |
| The phone's who-acts strip: a band under the video with «■ Ferma», with no countdown by the owner's choice | branch `feat/watch-and-chat`: `docs/feat/watch-and-chat.md:22`, `:114-128`; `apps/mobile/src/watch-strip.ts:20-70` | The countdown goes into this strip (§3.2). The strip's «■ Ferma» stops the agent's lease (`watch-and-chat.md:78`). |
| An update kind needs a class; a display kind is free to add | `protocol/src/updates.ts:663` (`UPDATE_CLASS`); AGENTS §7 | The new countdown update is `display`. No `PROTOCOL_VERSION` bump. |

### Decisions already taken (respected, never re-decided)

- **Owner rule 18/12: no hardcoded words of any language.** Spoken commands are recognised by intent, by a model, never
  by a keyword list. Product strings come from the localisation layer (English default)
  (`docs/eval/desktop-foreground-voice.md:432`).
- **«Solo conto alla rovescia»** (realtime-desktop Q3, `docs/eval/realtime-desktop.md:530`): under auto-accept, every
  risky action gets the cancellable 3 s countdown and no separate confirm step. Payments and deletions included.
- **Cancelling by voice is always allowed** (fail-safe) (`realtime-desktop.md:405`).
- **Q6 (speaking while it acts)** (`desktop-foreground-voice.md:433`): speech makes tentacle finish the current gesture
  and wait for the intent. A stop intent stops.
- **One pointer (A3)**, the owner's arrow, the grey word, OD1 = B, OD2 (`desktop-agent-pointer.md:16-26`, `:298`).
- **Phone B2 strip** with the word, the countdown and «■ Ferma» (`desktop-foreground-voice.md:434`). Watch-and-chat
  built it without the countdown and left the countdown to send-countdown (`watch-and-chat.md:22`).

## 3. Design

*— claude-opus-5-5, 2026-12-22*

### 3.1 Scope: what a spoken answer can approve, and how a «yes» is recognised

**Every ask the laptop's broker shows can be answered by voice while the conversation mode is on.** That covers shell,
files, desktop (`desktop_launch` included), browser, publish, share, sub-agents and workflow approvals. Pod sessions are
included, under the conditions in §4.4. The answer is a **person's answer**, not an automatic one: auto-accept's rules
are untouched.

**How an utterance maps to an option.** It is a pure function in `core` that reuses `optionFor`'s logic
(`permission-router.ts:205-240`):

| Intent | Option chosen |
|---|---|
| `approve` | the ask's **quick allow** (once). With no quick allow but a `danger` allow, that option by its id. The countdown is then mandatory (Q3). With a field (the lease minutes), its default. |
| `deny` | the quick deny |
| `deny` + an instruction («no, use Safari») | the `reply` option, with the whole transcript as its words (`permission-reply.md`) |
| `stop` | the quick deny, plus the turn is told to stop (the same as Esc on the ask) |
| `other` / unsure / empty | nothing is answered. The text goes to the field as today, with a localised notice: «say yes or no, or press a key» |

**Never by voice: a `lasting` option** («Allow `rm` for this session», «keep updated»). For a pod session this is
already AGENTS §7: never a lasting approval for pod-supplied input. For a local session it is recommended (Q4): a
mis-heard «yes» then costs one action, not a session-wide rule.

**How the intent is recognised (no keyword list).** A new pure-ish module, `core/src/voice/voice-intent.ts`:

- **Input:** the person's final transcript and its language. Nothing else: **not the ask's text, not the session
  history.** Pod-supplied or web-supplied text therefore never reaches the classifier's prompt.
- **Call:** one stateless request to the laptop's model provider. The model stays on the laptop (AGENTS §7). It uses
  the session's model, or an optional small «decision model» when one is configured (the 18/12 rule; with none it
  falls back to the main model). The system prompt is fixed and asks for one token of a closed set:
  `approve | deny | deny_with_instruction | stop | other`. The temperature is 0, and the output is capped at a few
  tokens.
- **Parsing:** strict. Anything that is not exactly one of the set is `other`. A model that «argues» cannot approve.
- **Latency:** one short call, about 0.3–1.5 s (the local model and DeepSeek on the M1, to be measured in S2). This is
  acceptable for an approval. It is **not** used for the stop path's first reaction (§3.2).
- **The approval is bound** to the ask that was up when the take STARTED (`askId` captured at `capturing`). It is valid
  only if that same ask is still pending when the intent returns. Otherwise it is dropped, with a notice.

**What the person hears.** The ask is spoken as today (`askSpeech`), with a new localised suffix: «Say yes or no.»
instead of «Answer on screen.» After an approval of a non-dangerous ask, nothing is said: the action simply runs (the
transcript row shows «✓ approved by voice»). After an approval of a dangerous one, a short localised line is said, then
the countdown starts (§3.2).

### 3.2 The countdown

**One primitive, three users.** A pure state machine, `core/src/act-countdown.ts`:
`idle → counting(endsAt) ⇄ frozen(remaining) → done | cancelled(cause)`. It reads no clock (time is an input, as in
`conversation.ts`). It is used by:

1. a **spoken approval of a dangerous ask** (this eval);
2. **desktop-risk-gate** under auto-accept (`realtime-desktop.md:426`);
3. **send-countdown** (`TODO.md:19`): an auto-accepted send, payment or publish with no ask at all.

Recommendation (Q6): send-countdown is folded into this eval and closed; desktop-risk-gate becomes a consumer slice.

**Length: 3 s**, one constant (`COUNTDOWN_MS = 3000`). **When the clock starts:** after the short spoken line («Sending
in three seconds»-style, localised) has finished playing (`spoken{seq}`). On speakers the mic is muted while tentacle
speaks (`Capture.swift:208-216`), so a countdown running during that line could not be stopped by voice. Esc and the
mouse work from the first moment.

**Who holds it.** The client that produced the answer, which is always the laptop for a spoken answer, holds the timer,
**before** it calls `PermissionController.answer` (`permission-ui.ts:307`). Until the countdown ends, the broker's ask
is simply still pending. That gives three properties for free:

- **No new approval path.** At 0 the same `answer()` a key would have sent is sent.
- **Another client can still answer.** A phone's «Nega» / «■ Ferma» on a `serve` session resolves the ask first. The
  TUI sees the ask cleared (`askCleared`) and drops its countdown.
- **A crash or quit during the countdown approves nothing.** The ask stays pending, as today.

This differs from realtime-desktop §4.3, which made the helper's overlay the authority (`realtime-desktop.md:434`).
The reason: a shell or publish ask has no helper. The helper is now a **renderer and a cancel source**. Without it,
the countdown still runs in the TUI.

**What cancels it** (any one; cancelling is always fail-safe):

| Source | How | Latency |
|---|---|---|
| Voice | **Speech onset** (`capturing`) **freezes** the countdown at once. Then the intent decides: `stop` / `deny` / `other` → cancel; an empty take (a cough, a breath) → resume with at least 1 s left; `approve` → resume. | onset: about 100 ms (VAD) |
| A key in the TUI | any key cancels (not only Esc). The ask closes as a deny. | immediate |
| The mouse on the Mac | the person-input gate of `desktop-pause.ts:17-20` (8 pt, reset after 500 ms). Reported by the helper. | immediate |
| ⌃⌥⎋ / the menu «Ferma tutto» | the existing kill path | immediate |
| The phone | `serve` session: the ask sheet's «Nega» or the strip's «■ Ferma» → `session/resolve_permission` deny (existing). Desktop view: the strip's «■ Ferma» stops the lease, and the stop reaches the holder as a desktop stop. | one round trip |

**A cancel is a deny with a fixed reason** («stopped by the person during the countdown», localised for display, a
stable code for the model). The model learns that the action was stopped, not that it failed, and does not retry
blindly. The voice mode says «stopped» and keeps listening.

**Where it is shown** (a pure view-model per surface, one source of truth for the remaining seconds):

- **Mac:** a pill next to the arrow, «Invia tra 3… · muovi il mouse per fermare» (localised). The arrow is at the
  target when the action has one (desktop, browser in the foreground). Otherwise (shell, publish) it is where the arrow
  rests (§3.4). The pill is **not a button**: the panel ignores the mouse (`desktop-agent-pointer.md:86-88`, load-bearing
  for the hit test). Moving the mouse IS the stop gesture, and the pill says so.
- **TUI:** the voice bar and the ask (mockup (b)). The text carries the meaning: «runs in 3 s — any key or “stop”
  cancels». A cell bar shrinks as a second channel. Never colour alone.
- **Phone:** the who-acts strip under the video shows «Invia tra 3… ■ Ferma» with a shrinking bar (mockup (c)). On a
  `serve` session the ask sheet shows it too. It reaches the phone by a new **display** update `ask_countdown{askId,
  endsAt, label, cause?}` (cause on cancel). An older phone shows `unsupported` once and still has its «Nega». On a
  non-`serve` session the phone has no session link, but the arrow, the pill included, is in the live video (OD2).
- **Spoken:** the line before the clock, and «stopped» after a cancel. No spoken digits (they would mute the mic on
  speakers).

### 3.3 What «dangerous» means

**Dangerous = irreversible, destructive, or outward** (it leaves the Mac in the person's name). It is decided by the
host, deterministically, in one pure module, `core/src/act-risk.ts`, which returns a `RiskClass | null`. The model may
**raise** a step to dangerous, never lower it (`realtime-desktop.md:419`).

| Tool / kind | Dangerous when | Source reused |
|---|---|---|
| browser | `actionRisks` gives `pay`, `send`, `delete`, `publish`, `confirm`, `consent` or `submit`; or the `hard` verdict (secret field) | `browser/src/classify.ts:265-288`, `:295` |
| desktop | `terminal`, `close`, and the desktop-risk-gate classes once built (`send`, `pay`, `delete`, `publish` on the target). **Not** `launch`, `clipboard_write` or a plain click/type. | `desktop-lease.ts:666-678`; `turn-taint.ts:13-28` |
| shell | any simple command (split by `splitSimpleCommands`) that **deletes** (`rm`, `rmdir`, `unlink`, `shred`, `truncate`, `find … -delete`, `git clean`, `git reset --hard`, `git checkout --`, `git restore`), **goes outward** (`git push`, `gh … create/merge/release`, `npm|bun|cargo publish`, `docker push`, `kubectl apply|delete`, `terraform apply|destroy`, `curl`/`wget` sending data, `scp`, `rsync` to a host, `ssh`, mail senders), **elevates** (`sudo`), or **cannot be read** (substitution, `eval`, a redirect outside the project) | `agent/src/shell-prefix.ts:87` |
| files | a delete, or a write outside the project root | the tool's own path check |
| `app_publish`, `container_share`, `agent_add`, `workflow_approve` with an outward step | always | `core/src/ask-kind.ts` (the kinds) |
| any ask with a `danger` option chosen | always | `ask-choices.ts:57-61` |

These are **command and verb names, not words of a human language**, so the 18/12 rule is not touched. The shell list
is the one tunable. It lives in one module with a pinned test, like `ESCALATE_AFTER_WEB` (`turn-taint.ts:30-46`).
Everything else (a build, a test run, a read, an edit inside the project, opening an app) runs **at once** after a
spoken yes. That is the «no limits» the owner asked for.

### 3.4 The arrow, always visible

**When it is up:** whenever the conversation mode is on **or** a desktop lease is alive, on a Mac where the desktop
helper runs. With the voice mode on but no desktop helper (not installed, or not a Mac), there is no arrow, and the TUI
and phone show everything.

**Three states, told apart by shape and word first, never by hue** (the owner is colour-blind):

| State | Arrow | Word | Real cursor |
|---|---|---|---|
| **idle** (listening, thinking, a non-desktop tool running) | **hollow**: the white outline with a see-through middle, at about 60% opacity | none; for 2 s after a change, «in ascolto» / «pensa…» (localised) | **visible**: A3 hides it only while acting, so the person's own mouse is never taken away between actions |
| **acting** | filled black, the owner's shape (as built) | the action word (as built) | hidden under the arrow (A3, as built) |
| **countdown** | filled, plus a **ring that empties** around the tip (a shape, not a colour) | the pill «Invia tra 3… · muovi il mouse per fermare» | as in acting when at a target; visible when resting |

**Where it rests (recommended variant A):** where it last acted, so the person's eye stays where the work is. At the
start of a session it rests at the centre of the frontmost window of the display that has the menu bar. Variant B (a
dock under the menu-bar item) and variant C (a companion that follows the real cursor) are in the mockups and in Q7.

**Not covering content:** the panel ignores the mouse (it is never the click target, D1/D2). When the real cursor comes
within about 48 pt of a resting arrow, or the text caret sits under it, the arrow **fades to almost nothing** and comes
back when the cursor leaves. It is never drawn over a `neverCapture` window or a secure-input field: it hides there
(the helper already knows both).

**Multi-monitor:** the arrow belongs to one display at a time: the display of its last action, or of the frontmost
window when resting. It glides between displays only when acting. With Reduce Motion it jumps. When its display goes
away (`didChangeScreenParameters`, D6 of the pointer doc), it moves to the main display's resting place. Full-screen
Spaces: the panel is already on all Spaces (D1).

**Wire:** one new helper op, `presence{state: "idle"|"acting"|"countdown", label?, endsAt?}`, laptop-local. It is
versioned with the helper, and the pointer doc's D9 «the wire does not change» is lifted for this one op. A helper that
does not know it says `unknown op`. The TUI then falls back to today's arrow (only while acting) and the TUI/phone
countdown.

### 3.5 Cross-cutting rules this touches

- **Forward-compat:** `ask_countdown` is `display`. It is not `blocking`: nothing waits on a client's answer to it. The
  existing ask is the blocking thing, unchanged.
- **Permission routing / single broker:** the spoken answer is `PermissionController.answer` on the TUI's own broker.
  No daemon-side approval and no second broker (§4.4).
- **Auto-accept:** unchanged. A spoken yes is not auto-accept. Under auto-accept, the dangerous classes get the same
  countdown (desktop-risk-gate, send-countdown) from the same primitive.
- **Persistence:** nothing new is persisted. The transcript row «approved by voice» is a rendering of the existing
  answer. Whether the log should record «by voice» is Q8 (recommended: yes, as a field on the existing answer fact, for
  audit).

## 4. Security, honestly

*— claude-opus-5-5, 2026-12-22*

«No limits» means **any** ask can be answered by a voice. The danger is a voice that is not the person's. Five
sources, and what closes each one.

### 4.1 The Mac's own audio (the agent opens a page or video that says «yes»)

This is the self-approval loop. The agent can play audio on the Mac: a browser tab, a video, a desktop app. The echo
canceller removes **only tentacle's own TTS** (`Speaker.swift:4-6`).

- **M1 — no approvals while another app plays audio.** The helper reports whether any process **other than tentacle**
  is producing output (CoreAudio's per-process `IsRunningOutput`, macOS 14.2+; **unverified, spike S0**: does it read
  without a new permission, and does it see a muted tab?). While it is true, a spoken `approve` is **refused**. The bar
  says «audio is playing — answer with a key or pause it». **Stops and denies are always accepted.** If S0 fails
  (needs a TCC grant, or misses sources): with the voice mode on and a desktop or browser tool used in this turn,
  approvals need a key. That is a narrower limit, and the owner decides it (Q1).
- **M2 — tentacle's own speech never approves.** A take that overlaps tentacle's playback, even partly, is not an
  approval: the reducer knows `speech.inFlight` and the `spoken{seq}` edges. On speakers the mic is muted anyway
  (`Capture.swift:208-216`). With AirPods (full duplex) the echo residual is real (-7 dB, `Capture.swift:19`), so the
  rule is needed. This closes «the model writes "yes" in its reply → TTS says it → the mic hears it».
- **M3 — freshness.** An approval counts only if the take **started after the ask was raised and after its spoken line
  ended**, and within 30 s of it. An old «yes» in the pipe cannot answer a new ask.

### 4.2 Other people, a TV, a call

There is **no speaker verification** in tentacle, and none is proposed: it is unreliable on-device and a privacy cost.

- **What helps:** M3 (a «yes» must follow the ask), M1 (a call or video on the Mac blocks approvals), the 3 s countdown
  on everything dangerous, and the screen-lock rule: **no voice approvals while the Mac's screen is locked** (the
  helper's lock observer, `Control.swift:554` on the pointer branch). Somebody who walked away and left the TV on can
  approve nothing on a locked Mac.
- **Residual (plain):** someone in the room, or a TV/radio that is not the Mac, who says «yes» right after an ask is
  spoken **can approve a non-dangerous action** (a build, opening an app, an edit inside the project) with no further
  check. A dangerous one still gets the countdown, which a person who is present can stop.

### 4.3 Prompt injection

- The intent classifier sees **only the person's transcript**: never the ask, the history, a page or a tool result
  (§3.1). An injected instruction in a web page cannot reach it except as **sound** (M1, M2).
- The output is a closed enum, parsed strictly. `other` approves nothing.
- The ask's spoken line comes from the broker's request through a fixed template, never from a model
  (`ask-speech.ts:1-17`). A pod or a page can put a misleading command in the title, as today, but it is read
  verbatim or not at all, never summarised.
- **Turn taint** (`turn-taint.ts`): today a turn that read the web gets a full confirm for the escalated classes,
  «never the countdown». Under «no limits» that conflicts. **Recommended (Q2):** in a tainted turn every
  `ESCALATE_AFTER_WEB` class (`launch` and `clipboard_write` included) gets the countdown **plus** the spoken source
  («after reading example.com»). Voice still answers it. The friction moves from a key to 3 s.

### 4.4 The single broker and the pod

- **One broker.** The spoken answer goes through the TUI's `PermissionController.answer` on the ONE broker that
  `runEngineTui` shares (`cli/src/main.ts:2878`). No daemon-side approval, no new RPC that approves, no second
  `PermissionBroker`. The single-broker regression test (a separate daemon-side broker spy) gets a voice case.
- **Pod sessions (`run`/`attach`).** The mic, the helper and the intent call are all on the laptop. The helper is
  spawned only by the laptop TUI (`voice-tui-conversation.md` L6). So the **pod never supplies the audio and never
  sees the decision**. A pod reaches the laptop's ears in only three ways, and each is closed:
  - its text spoken by TTS → M2;
  - a laptop effect it asks for (open a page, play something) → that is an ask on the laptop's broker, and M1 blocks
    approvals while it plays;
  - a misleading ask title → read verbatim, as today.

  **Pod rule (mandatory, AGENTS §7):** in a pod session voice picks **only once-only options**, never a lasting one,
  whatever Q4 decides for local sessions. A pod's `ask_countdown` (if a pod daemon ever sent one) is **display only**:
  the laptop never starts or ends a countdown because a pod said so.
- **Two clients.** Only the client whose helper heard the yes answers. A `serve` session's other clients see the
  `ask_countdown` update and can cancel it by answering the ask. F14 is unchanged: only the edge that originated the
  turn speaks the ask.

### 4.5 Residual risks for the owner (plain)

1. **A person or a non-Mac TV in the room says «yes» right after an ask:** a non-dangerous action runs. Accepted by
   «no limits».
2. **Mis-recognition** («sì» heard in «così»): the classifier works on whole sentences and returns `other` when unsure,
   but it is a model. A wrong approval of a non-dangerous ask cannot be undone by the countdown.
3. **If spike S0 fails,** «audio playing» cannot be detected cleanly, and either a TCC grant or the narrower fallback
   in Q1 is needed.
4. **A dangerous action whose classification misses it** (an unknown shell tool that uploads, a canvas «Send» with no
   accessibility name) runs at once after a spoken yes, with no countdown. The model may raise it; nothing else does.
5. **The countdown is 3 s.** A person who is not looking and not listening will not stop it. That is the owner's choice.

## 5. Failure modes

| Case | What happens | How state converges |
|---|---|---|
| Mis-recognition / unclear speech | `other` → the text goes to the field with «say yes or no, or press a key»; the ask stays | nothing answered |
| A cough or breath during the countdown | onset freezes it; the empty take resumes it with ≥ 1 s left | resumes |
| The person talks about something else during the countdown («aspetta, che ore sono?») | freeze → `other` → **cancel** (fail-safe) | a deny with the stop reason; the model can ask again |
| The person says «yes» during the countdown | resume (it does not skip the wait) | acts at 0 |
| The intent call fails (network, the model down, a timeout of 3 s) | approval path: no answer, notice «couldn't understand: press a key»; countdown path: **cancel** | ask pending / deny |
| Link down (`connect`, pod) during the countdown | the TUI keeps the timer. At 0 it answers through the existing client queue; if the ask was resolved elsewhere meanwhile, `askCleared` wins | as today's answer over a dropped link |
| The ask changes while the person speaks | the take is bound to the old `askId` → dropped, notice | the new ask is spoken |
| Two asks queued | each answer binds one `askId`; the next ask is spoken after the first closes | sequential |
| A countdown while tentacle speaks | the clock starts only after the line ends; Esc and the mouse work during it | — |
| A barge-in that is a «stop» while acting (not in a countdown) | the Q6 rule: finish the gesture, then stop | as decided 18/12 |
| Phone and TUI both attached (`serve`) | the TUI holds the timer, the phone renders `ask_countdown` and can deny | first answer wins (the broker) |
| Phone voice (when its conversation slices land) | the same reducer rules; the phone holds its own countdown for answers it heard | same primitive |
| The helper crashes during a countdown | the countdown continues in the TUI; the arrow and the mouse cancel are lost, the voice and the key stay | as today's helper crash |
| The screen locks during a countdown | cancel | deny |
| A TUI quit or crash during a countdown | nothing approved; the ask stays pending (`serve`) or the session ends | no silent approval |
| Older phone, older helper | `unsupported` once / `unknown op` → the TUI-only countdown | degrades, never approves |
| The arrow's display unplugged while resting | moves to the main display | — |

## 6. Tests and the core journey

**Core journey (one test, RED before the feature):** *the owner, in TUI voice mode on the Mac, asks tentacle to clean
the build and push → the ask `rm -rf dist && git push` is spoken → the owner says «sì» → a countdown starts and the
phone attached to the same `serve` session shows it → the owner says «no, ferma» → the command never runs, and the
model sees «stopped by the person».* It runs on the real daemon, a fake TUI client with its real `initialize`
capabilities, a fake phone client, a fake voice helper (scripted `capturing`/`final` events and `spoken{seq}`) and a
fake intent provider. It also covers:

- the same with «sì» and silence → the command runs at 0;
- a `desktop_launch` ask + «sì» → runs at once, no countdown (the owner's M1 case);
- «sì» while the fake helper reports other audio → not approved;
- «sì» whose take overlaps TTS → not approved;
- a pod session: a lasting option is never chosen.

**Pinned units** (each with mutation, AGENTS §9): the intent mapping table (§3.1); `act-countdown` (freeze/resume/cancel
and every cause); `act-risk` (each row of §3.3, and the shell list both ways); the M1–M3 gates; the single-broker spy
with a spoken answer; `ask_countdown` → the mapping in `client/mapping.ts`.

## 7. Slices (dependency order)

| # | Slice | Size · Blast | Depends on |
|---|---|---|---|
| S0 | **Spike (Mac):** per-process audio output without a new grant; a muted tab; a call; AirPods | S · contained | — |
| S1 | `core`: `act-risk.ts`, `act-countdown.ts`, the voice-approval gates (M2, M3, `askId` binding, option choice) in the conversation reducer, replacing F6 | M · **load-bearing** (permission answers) | — |
| S2 | `core`: `voice-intent.ts` (stateless call, closed set, strict parse, localised notices) + latency measured on the M1 | M · cross-module | S1 |
| S3 | `tui`: the spoken answer through `PermissionController.answer`, the countdown holder, the key cancel, the bar and ask views (mockup b) | M · **load-bearing** (single broker) | S1, S2 |
| S4 | `protocol` → `daemon` → `client` → `mobile`: `ask_countdown` (display), the strip and sheet render it (mockup c) | M · cross-module | S3, watch-and-chat merged |
| S5 | Mac helper: `presence` op, the always-visible arrow (idle/acting/countdown), the mouse cancel report, the M1 audio report, the lock rule | M · **load-bearing** (hit test, cursor lease) | S0, desktop-agent-pointer merged |
| S6 | consumers: desktop-risk-gate and the auto-accept send countdown on the same primitive | M · load-bearing | S1, S5 |

Two invariants decide who executes: S1, S3, S5 and S6 are **load-bearing** → a strong model, fresh-context Review. The
journey test is written in S1 (red) and kept green from S3 on.

## Implementation

*(empty until promoted, AGENTS §10)*

## Execution

*(empty until promoted)*

## Review

*— claude-opus-5-5, 2026-12-22*

**Verdict: buildable as designed, with one open fact (S0) and eight owner choices below.** The design keeps every
AGENTS §7 rule: the model and the decision stay on the laptop, one broker, no lasting approval from a pod, nothing new
persisted, and the new update is display-class. It replaces exactly one rule (F6) and adds one primitive that also
covers send-countdown and desktop-risk-gate, instead of three countdowns. The weakest point is honest: without speaker
verification, a «yes» from someone in the room approves a non-dangerous action (§4.5). The mitigations M1–M3 close the
**self-approval** loops (the Mac's own audio, tentacle's own speech, a stale «yes»), not the person-in-the-room case.
Not done here: S0 is unverified; the intent latency on the M1 is not measured; the pointer and watch-and-chat branches
are not yet on `main` (their cited lines are from their branches).

## Owner questions (one decision each, with a recommendation)

- **Q1 — If the Mac can't tell cleanly that another app is playing audio (spike S0 fails):** (a) ask for the extra
  macOS permission, or (b) require a key for approvals in a turn that used the browser or the desktop. *Recommended:
  (a) if it is a one-time permission; (b) otherwise.*
- **Q2 — In a turn that has read a web page, do the risky actions get the countdown (answerable by voice) instead of
  today's full confirmation?** *Recommended: yes, countdown + the source said aloud.* This relaxes your provisional Q3
  of 17/12.
- **Q3 — An ask whose only «allow» is a danger option (e.g. share a privileged container publicly):** can voice choose
  it? *Recommended: yes, always followed by the countdown.*
- **Q4 — «Allow for this session» options by voice in a local session?** *Recommended: no, voice approves once only*
  (pods: never, by rule).
- **Q5 — During the countdown, the person speaks about something else:** cancel or ignore? *Recommended: cancel* (an
  empty take, like a cough, resumes).
- **Q6 — Close eval/send-countdown as folded into this one?** *Recommended: yes.* desktop-risk-gate stays a feat that
  uses the same primitive.
- **Q7 — Where does the idle arrow rest?** (A) where it last acted, hollow, fading near your cursor; (B) docked under
  the menu-bar icon; (C) following your cursor. *Recommended: A.*
- **Q8 — Record «approved by voice» in the session log** (on the existing answer, for audit)? *Recommended: yes.*

## Owner answers (2026-12-22)

- **Q7 (arrow at rest):** **A** — it rests where it last acted. Owner: «A».
- **Q2 (turns that read the web):** **yes in voice mode** — the 3 s countdown with the site said aloud replaces the full confirmation (this changes the owner's provisional rule of 2026-12-17 for the voice mode). Owner: «per la modalità voce ok i 3 secondi ecc».
- **NEW owner decision — «Trust website» (all clients, interactive mode):** «per la modalità interattiva da mobile come stavo facendo prima alla prima richiesta di approvazione voglio anche un bottone tipo "trust website" in modo che piggiandolo quel sito è sicuro per tutta la sessione (anche dopo compact o context reset) e non devo ricliccare l'approvazione ogni volta che legge contenuto da quel sito». So: the first web-read ask offers «Trust <site>»; once pressed, content read from that site no longer makes the turn ask for actions, for the whole session, surviving compaction and `context_reset` (it must be persisted with the session; whether its log entry is `critical` is the owner's call, per the critical-entries rule). Same on the TUI (phone/Mac parity). Residual risk to state in the design: a trusted site's own pages can steer the agent to type into or submit on that site (including what the agent knows) without an ask; other sites keep their rules.
- **Q3 (danger options by voice):** **yes, always with the countdown** — note: no tool on main emits a `danger` option today (checked 2026-12-22), so this applies to future ones. Owner: «ok».
- **Q4 (allow for the session by voice):** **no** — voice answers «once» only; a lasting allow stays on a key or the phone. Owner: «ok».
- **Q5 (other speech during the countdown):** **cancel** — speech that is neither yes nor no cancels the dangerous action; a cough or a wordless noise does not cancel, the countdown restarts. Owner: «ok».
- **Q6 (eval/send-countdown):** **closed, absorbed** into this eval — one countdown everywhere (Mac arrow, TUI, phone). Owner: «ok».
- **Q8 (log «approved by voice»):** **yes** — every spoken approval is recorded in the session history with the words heard. Whether that log entry is `critical` is still the owner's call (critical-entries rule), asked when it is built. Owner: «ok».
- **Q1 (if the audio spike fails):** **A** — one extra macOS permission, granted once, to know which apps play audio; the mode stays fully voice. Owner: «A».
- **Mockups:** the recommended variants are chosen — Mac countdown label **i**, TUI voice bar **T1**, phone strip **P1** (`.tentacle/mockups/voice-full-control/`). Owner: «ok». → PROMOTED to `docs/feat/voice-full-control.md` (2026-12-22).
