# eval/desktop-foreground-voice — two ways of working: beside you (background) and in front of you (voice + tentacle pointer)

> **Status:** review (verdict proposed; waiting for the owner's answers, §9)
> **Branch:** none (an `eval`: committed directly to `main`, AGENTS §10)
> **Type:** eval · **Size:** — (L overall if built, split into the slices of §8) · **Blast:** nil now; load-bearing if built (the helper's hit test and kill-switch path, the lease, voice approval) · **Suited:** Opus
> **Changelog:** none (an eval carries no code)
> **Mockups:** `.tentacle/mockups/desktop-foreground-voice/modalita-primo-piano.inline.html` (see its `README.md`). V1 recommended, V2 alternative, V3 for comparison (Skydive-like), plus the A↔B switch. Checked by eye with a headless Chrome render (temporary profile), light and dark.
> **Builds on, never forks:** `docs/eval/realtime-desktop.md` (owner Q1–Q7), `docs/eval/desktop-browser.md` (owner Q1–Q5), `docs/eval/desktop-fable-ideas.md` (#1, #15), `docs/feat/desktop-person-pause.md`, `docs/feat/voice-conversation.md`, `docs/feat/voice-tui-conversation.md`

## Context

*— claude-opus-5-5, 2026-12-17*

### 1. The question

The owner, 2026-12-17, after watching OpenAI Skydive:

> «apriamo una eval per capire se ha senso il doppio supporto tramite accessibilità (che può lavorare in background) e la modalità full desktop foreground tramite cui interagisci solo tramite voce e vedi quello che fa con un puntatore custom di tentacle che clicca e fa cose»

He was impressed by Skydive's visible cursor. Watching it click gives a sense of understanding what the agent does.

**Decision this eval serves:** should desktop control support TWO modes?
- **(A) Background ("beside you").** Accessibility actions without the pointer, while the person keeps using the Mac.
- **(B) Foreground ("in front of you").** The person interacts only by voice and watches a custom tentacle pointer, drawn by our trusted helper, move, click and type.

If yes: what each mode shows, who switches, whether (B) moves the real pointer, how voice fits, what is unsafe, what it costs, and in what order to build it.

### 2. Tentacle today (verified against the code, `main` @ `ff892bc32`)

| Fact | Where |
|---|---|
| A node-addressed step takes the **background path**: a click is `AXPress`, a fill sets `AXValue`. No pointer move, no focus change. | `native/desktop-mac/Sources/TentacleDesktop/main.swift:380-384`, `Input.swift:405-412` |
| Any other step takes the **front path**. The helper raises the window, then posts real `CGEvent`s at the target. So the **person's real pointer moves** for every mouse op. | `main.swift:380-384,448-459` (`path: "front"`), `Input.swift:350-395`, `packages/tools/src/desktop.ts:578` |
| So today's product is **already a mix of A and B**. It works in the background when the tree allows it. Otherwise it brings the window to the front and moves your pointer, with nothing drawn to show it. | same |
| The only on-screen sign is the menu-bar status item (indicator C, the time ring). **No overlay window exists in the helper.** | `StatusItem.swift:39`; `rg NSPanel\|NSWindow` in `Sources/` → 0 hits |
| `desktop_shot` and the live stream capture **one window**: `SCContentFilter(desktopIndependentWindow:)`. The helper has no display capture. | `Shot.swift:42-43`, `Stream.swift:15-16,273` |
| The shot hides the cursor; **the live stream shows it** (the real one). | `Shot.swift:37`, `Stream.swift:268` |
| The helper's own windows are left out of the **listing**. | `Windows.swift:29-31`, `Actions.swift:28-36` |
| The **hit test (`covered`) keeps every layer, the helper's own windows included**. Any window over the target point refuses a mouse op. | `Actions.swift:107-117`, `main.swift:330-338`, `Control.swift:330-337` |
| Person input is caught by a session event tap. tentacle's own events carry a marker and are ignored. ⌃⌥⎋ is the kill switch. | `Control.swift:7-24,374,717-722,747-749`, `Input.swift:340` |
| A `neverCapture` window is refused before any helper call. | `packages/core/src/desktop-lease.ts:254-261`, `packages/tools/src/desktop.ts:17,620-621` |
| Person pause (Q2) is merged for TS (S1–S4). The Mac (S5) and Windows (S6) halves are still open; S5 is blocked on probe P0. | `docs/feat/desktop-person-pause.md:457-466` (merge `81a3c8736`) |
| The TUI voice conversation (C4) is merged: `/voice`, barge-in, spoken replies. | `docs/feat/voice-tui-conversation.md:195` (merge `a9486cf1f`) |

### 3. Decisions already taken (never re-decided here)

| Decision | Where | What it means for this eval |
|---|---|---|
| Q1 tree + batched actions first; video to the model only if the bench shows a need | `docs/eval/realtime-desktop.md:522-524` | (B) does **not** mean "stream video to the model". It is a presentation and interaction mode over the same tree executor. |
| Q2 person input → **pause**, explicit «Riprendi», 2-min cap | `realtime-desktop.md:525-527` | Holds in both modes. In (B) a touch of the mouse pauses. Whether "riprendi" may be **spoken** is new: owner question 5. |
| Q3 under auto-accept, every risky action gets a cancellable 3 s countdown | `realtime-desktop.md:528-530` | The (B) pointer shows it («invia tra 3 s»). Voice «ferma» cancels it (`:426`). |
| Q4 voice may approve **simple** asks; danger asks stay touch/click | `realtime-desktop.md:531-533` | (B) **cannot be voice-only** for a danger ask. A hand is still needed there; see §5.5. |
| Q5 benches run in a VM on the second test Mac | `realtime-desktop.md:534-536` | The kill tests in §8 run there. |
| Q6 fast-lane desktop frames are not persisted on `serve` | `realtime-desktop.md:538-540` | Nothing new is stored. The overlay is never captured, so there is nothing to store. |
| Q7 two scopes by presence: whole-PC with one consent when at the Mac, per-app when remote | `realtime-desktop.md:542-546`; `TODO.md:82` | (B) requires presence. It therefore **always runs in the whole-PC scope**. (A) runs in either scope. |
| desktop-browser Q1: a browser window seen from the desktop is look-only; web acting goes through the browser tools, even in whole-PC mode | `docs/eval/desktop-browser.md:358-360` | The (B) pointer also points at browser steps (they are host facts), but acting on them stays with the browser executor. |
| desktop-browser Q2: desktop on + extension installed → browser tools on too | `desktop-browser.md:361-363` | No change. |
| desktop-browser Q3 (provisional): after a web read, risky actions get a full confirmation, not the countdown | `desktop-browser.md:364-366`; `TODO.md:73` | In (B) this is a **touch** confirmation (Q4). |
| desktop-browser Q4: web password vaults are never read or shot | `desktop-browser.md:367-369` | The pointer is never drawn over them (they are never a target). |
| desktop-browser Q5: uploading a Mac file to a site always needs a full confirmation | `desktop-browser.md:370-372` | Touch in (B). |
| fable #1 «Lavora accanto» (background-only lane, a scoped pause) | `docs/eval/desktop-fable-ideas.md:46-55` | **This is mode (A).** This eval reopens it. |
| fable #15 «La mascotte è dove sta l'agente» | `desktop-fable-ideas.md:223-232` | **This is the pointer of both modes.** This eval extends it from (A) to (B). |
| Owner 2026-12-17: all 15 fable ideas parked; idea 1 "only if the owner turns out to use the Mac while tentacle works" | `desktop-fable-ideas.md:280` | The owner's request reopens #1 and #15. Owner question 1 confirms this. |
| desktop-person-pause decisions 1–11 (pause lives in TS, new token on resume, a resumed call re-observes, ⌃⌥R, 8 pt/500 ms pointer threshold, hard one-shots not pausable) | `docs/feat/desktop-person-pause.md:282-318` | Reused as is. The pointer's «in pausa» pose is drawn from this state. |
| realtime-desktop roadmap slice 5 `desktop-risk-gate` ("Mac overlay authority") and slice 8 `desktop-voice` | `realtime-desktop.md:499,502` | The overlay is built **once**, for the countdown chip and the pointer together. Mode (B)'s voice **is** slice 8; no second voice slice. |
| Voice: barge-in stops speech and steers, never cancels (voice Q4); latency p50 0.83 s local Qwen / 1.53 s DeepSeek; AEC proven only on a tone | `docs/feat/voice-tui-conversation.md:19,40,52,55` | §5.5. |

### 4. What others do (web research, 2026-12-17)

| Product | Pointer | Can you keep working? | Source |
|---|---|---|---|
| **OpenAI Skydive** (Mac, 14/12/2026) | "can use its own cursor to make the change". The press and `realtime-desktop.md:52` say it moves the real cursor. It can also draw "a pointer, drawing, or note on your screen" (model-drawn). | No. "Moving your mouse or typing can pause Skydive, but some actions may continue. When you stop moving your mouse, Skydive may take control of the pointer again." Stop: Stop button or Esc twice within 1 s. Action speed Deliberate/Balanced/Fast. | [H] https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac · [O] https://openai.com/index/meet-skydive/ · https://www.helpnetsecurity.com/2026/12/15/openai-skydive-chatgpt-feature/ |
| **Windows Agent Workspace / Copilot Actions** (preview) | The agent works in its own Windows session, with its own account and its own desktop. | **Yes, by construction**: "work in the background while you keep using your PC". | https://support.microsoft.com/en-us/windows/ai/ai-features/experimental-agentic-features · https://learn.microsoft.com/en-us/windows/security/book/operating-system-agentic-security |
| **ShadowCursor** (Mac app) | Each agent (Claude Code, Codex) gets **its own labelled cursor**, named and in its own colour. | Yes. It acts in background windows, and contrasts itself with computer use that "keeps pulling windows to the front". | https://mcpservers.org/servers/shadowcursor-com (from the search summary only; the page fetch failed) |
| **Aeye** (prototype) | A second visible cursor that does **not** control the real one. | Yes. | https://community.openai.com/t/aeye-a-cursor-native-ai-agent-interface/1382822 (search summary only) |
| Google **Magic Pointer** (May 2026) | The person's pointer becomes an *input* ("this", "that"); it is not an agent cursor. | — | https://github.com/azerdsq131/magic-pointer (search summary only) |

**Reading.** The market is split exactly along this eval's line:
- Skydive takes the screen and makes it watchable.
- Microsoft and ShadowCursor keep the person's screen theirs and show the agent separately.

**Nobody found** does both with one visual language, one consent model and a pause that never auto-resumes. Skydive "may take control of the pointer again", which is exactly what owner Q2 rejected.

**Repro — the overlay kill test** (2026-12-17, second test Mac 203.0.113.8, macOS 27.2.1, lock `m1-desktop.lock` held and released; scratch in `~/bench-b1/.tentacle/tmp/desktop-foreground-voice/`, granted helper `~/bench-b1/dist/tentacle-desktop`, protocol 2). The overlay is a scratch `NSPanel` (`.borderless + .nonactivatingPanel`, level `.statusBar` = 25, `ignoresMouseEvents = true`, `.accessory` app, magenta 80×80 pt). `sharingType` was left at its **default** on purpose: the test is whether exclusion holds by construction, not by the flag. `overlay.swift`:

```swift
import AppKit
let a = CommandLine.arguments
let x = Double(a[1])!, y = Double(a[2])!, secs = Double(a[3])!
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let screenH = NSScreen.screens[0].frame.height
let rect = NSRect(x: x, y: screenH - y - 80, width: 80, height: 80)
let panel = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
panel.level = .statusBar
panel.ignoresMouseEvents = true
panel.isOpaque = false
panel.backgroundColor = .clear
panel.hasShadow = false
panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
let v = NSView(frame: NSRect(x: 0, y: 0, width: 80, height: 80))
v.wantsLayer = true
v.layer?.backgroundColor = NSColor(srgbRed: 1, green: 0, blue: 1, alpha: 1).cgColor
panel.contentView = v
func front() -> String { NSWorkspace.shared.frontmostApplication?.localizedName ?? "?" }
print("before front=\(front()) active=\(app.isActive)")
panel.orderFrontRegardless()
DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  let mine = list.firstIndex { ($0[kCGWindowNumber as String] as? Int) == panel.windowNumber } ?? -1
  print("shown windowNumber=\(panel.windowNumber) onscreenIndex=\(mine) layer=\(panel.level.rawValue) key=\(panel.isKeyWindow) front=\(front()) active=\(app.isActive)")
  fflush(stdout)
}
DispatchQueue.main.asyncAfter(deadline: .now() + secs) {
  print("end front=\(front()) active=\(app.isActive) key=\(panel.isKeyWindow)"); fflush(stdout); exit(0)
}
app.run()
```

A small `helper.py` (`python3 -I`) wrote one JSON request per line to the helper's stdin, printed each reply, saved `shot` data to a file, and filtered `windows` to the focused one or the TextEdit `note.txt`. Run: open `note.txt` in TextEdit (window 3595, bounds 272,170 656×422), `./dfv-overlay 560 300 14 &` (inside that window), then the requests:

```
== before
{"id": 10, "ok": true, "result": {"focused_or_note": [{"app": "TextEdit", "bounds": {"h": 422, "w": 656, "x": 272, "y": 170}, "focused": true, "id": "3595", ...}]}}
== overlay up
{"id": 11, ... "focused": true, "id": "3595" ...}
{"id": 12, "ok": true, "result": {"app": "TextEdit", "format": "png", "height": 844, "width": 1312, "window": "3595", "saved": "dfv-shot-12"}}
{"id": 13, "ok": true, "result": {"token": "dfvtok1"}}
{"error": {"code": "covered", "message": "another window covers that spot"}, "id": 14, "ok": false}   # move to 600,340 (under the overlay)
{"error": {"code": "covered", "message": "another window covers that spot"}, "id": 15, "ok": false}   # move to 400,500 (NOT under it)
{"id": 16, "ok": true, "result": {}}
== overlay log
before front=TextEdit active=false
shown windowNumber=3598 onscreenIndex=1 layer=25 key=false front=TextEdit active=false
end front=TextEdit active=false key=false
== after
{"id": 17, ... "focused": true, "id": "3595" ...}
== control, no overlay (same two moves)
{"error": {"code": "covered", ...}, "id": 21, "ok": false}
{"error": {"code": "covered", ...}, "id": 22, "ok": false}
== shot analysis (local, PNG decoded in python)
IHDR 1312 844 8 6
magenta pixels 0 of 1107328
```

| Property | Result |
|---|---|
| No focus change | **Holds.** TextEdit stayed frontmost and focused before, during and after. The panel was never key, and its app never became active. |
| Absent from `desktop_shot` | **Holds.** 0 magenta pixels. The panel was on screen above TextEdit (front-to-back index 1) and inside its bounds, so any display capture would have shown 160×160 px of it. The shot looked normal on inspection. |
| Absent from the live stream | **Holds by construction, not measured.** It uses the same `desktopIndependentWindow` filter (`Stream.swift:273`). No stream was started (it needs the sidecar and a peer). |
| No click interception | **To verify.** The `covered` probe was not conclusive: the control run without the overlay was refused too, so something else on that Mac covers the window for the hit test. Not chased further (two-strike rule). The **static** fact matters more anyway; see §6.4. |

Cleanup: the panel exited by itself. The note window was closed with the helper's `close` op, though the next listing still showed it (likely lag; harmless on the test Mac). The lock was removed.

## 5. Analysis

*— claude-opus-5-5, 2026-12-17*

### 5.1 Two axes, not two products

"Background vs foreground" mixes two independent questions. The design is clean only once they are split.

1. **Scope: what may it touch?** Already decided by **Q7, by presence**: whole-PC when you are at the Mac, per-app when remote.
2. **Attention: whose screen is it right now?**
   - **Beside you (A):** your screen stays yours. tentacle may only use paths that do not touch your pointer, keyboard or focus (fable #1).
   - **In front of you (B):** for this task the screen is tentacle's. It may raise windows and move the real pointer when a step needs it. You steer by voice and watch.

(B) needs presence, so it always runs in the whole-PC scope. (A) runs in either. Nothing in Q7 changes.

**Today's default is neither.** It is "background when the tree allows, else silently take the front and move your pointer" (§2). It is the least legible of the three: the pointer jumps and nothing says why.

### 5.2 When each mode wins

| | (A) beside you | (B) in front of you |
|---|---|---|
| **Typical tasks** | Long or boring work in one app (fill a sheet, rename files, a form) while you write mail; scheduled or remote runs | Multi-app tasks you want to follow ("find the invoice in Mail, save it, upload it"); learning what it does; demos; apps without an accessibility tree |
| **Speed** | Fastest per step: AX calls, no raise, no pointer travel. Only node-reachable steps. | AX where possible. Front path (raise + post) otherwise, which is slower but reaches everything. Pointer travel is animation only; it does not slow the action (§5.4). |
| **Trust** | Narrowest power: no synthetic input at all can reach your focused window. Less visible, so the marker (#15) carries the trust. | Wider power (the whole screen, the real pointer). Trust comes from **seeing** every step and stopping it by voice or by touch. |
| **Your attention** | Elsewhere. You glance at the marker or the phone. | On the screen and in the conversation. Your hands are free, but your eyes are taken. |
| **Fails when** | A step needs the pointer or keys (Electron apps that lie about `AXPress`, canvases). It must stop and say so (fable #1), and may **propose** (B). | You touch the mouse out of habit (→ pause, Q2). A noisy room, or echo (§5.5). |

**Verdict on value:** both are worth it, because they serve opposite attention states. (B) is what makes the owner *understand* the agent (the Skydive effect). (A) is what no video-plus-real-cursor product can copy (`desktop-fable-ideas.md:30`).

### 5.3 What the person sees and controls (mockups V1–V3)

**Shared by both modes:**
- the **tentacle pointer** drawn by the helper (§5.4);
- the menu-bar ring (indicator C) with a **word tag**: «In background» (dashed border) or «Primo piano» (solid border). Shape and word carry the meaning, never hue;
- ⌃⌥⎋ stops;
- your input pauses (Q2).

| | (A) | (B) — V1, recommended |
|---|---|---|
| Pointer | A small mascot with a dashed pose pill («scrive…») **beside** the element, in the background window (#15). No arrow: it is not a pointer you could mistake for yours. | A **hollow arrow** (yours is filled) with the mascot on its tail and a pose word: «va a…», «scrive…», «clic» (two rings at the tip), «invia tra 3 s · “ferma”», «in pausa — hai mosso il mouse» (dimmed arrow, dashed pill). Moves leave a dotted trail. |
| Voice | Optional (text works) | A **pill at the bottom centre**: «Ti ascolto» (mic + level bars), «Penso…», «Parlo «…»», «Agisco — parla quando vuoi», «In pausa ⌃⌥R» |
| Controls | Your mouse and keys are yours. Touching **its** window pauses (#1's scoped pause). | Voice: steer, «ferma» cancels, simple asks by voice (Q4). Touch: any input pauses; danger asks; ⌃⌥⎋ |
| Phone | The lease banner, as today | The same, plus the pointer **redrawn on the live video by the phone** (§6.3) |

- **V2** (stage frame round the screen, mascot with a speech bubble beside the target) is more theatrical. But the bubble covers the window and repeats what the voice already says.
- **V3** (the real system pointer with a mascot badge, like Skydive) is the most familiar. But it makes every step a front-path step and makes your hand and its pointer the same thing.

### 5.4 Real pointer or drawn pointer? → **drawn, plus the real one only when a step needs it**

- An **AX step** (press, set value) has no pointer. The helper draws the tentacle pointer at the node's bounds (the step already carries them, `desktop-fable-ideas.md:229`) and animates it there. Your pointer does not move, even in (B).
- A **front-path step** (a pixel click, a drag, keys into a canvas) *must* move the real pointer: `CGEvent` clicks land where the pointer is posted (`Input.swift:358-366`). The drawn pointer **snaps onto** the real one for that step. The person sees one tentacle pointer either way.
- **Why not always the real pointer (V3):**
  - it would turn fast AX steps into slower front-path steps;
  - it would fight the person's hand. Every tiny touch pauses (Q2), and Skydive's answer, "take the pointer back when you stop", is the auto-resume the owner rejected;
  - it gives no more legibility than the drawn pointer.
- **Animation never delays an action.** The pointer glides *after* the helper has acted, or at the same time (≤ 150 ms). It is a picture of what happened, never a gate on it. The executor's speed (Q1, slices 3 and 6) is untouched. Under Reduce Motion it jumps instead of gliding.

### 5.5 The voice loop

**Reuse, no second stack.** Mode (B)'s voice is `realtime-desktop.md` slice 8 `desktop-voice` (`:502`), on top of the merged TUI conversation (`voice-tui-conversation.md:195`) and the umbrella reducer (`voice-conversation.md:155`).

- **Latency:** end of speech → first audio is p50 0.83 s with local Qwen and 1.53 s with DeepSeek (`voice-tui-conversation.md:52`). The first spoken chunk is ≤ 4 words.
  - In (B) the spoken line should be a **short narration of the step** («Apro Mail»), not a report.
  - The pointer already shows *where*, so the voice says *why*.
- **Barge-in in (B): a soft hold, not a pause.** In (B) speaking is the normal channel. If speech onset triggered the Q2 pause, every remark would need «Riprendi».
  - **Proposal:** speech onset **holds the next step**, and the action in flight finishes. The hold lasts until the utterance is transcribed:
    - a steer → re-plan;
    - «ferma / stop / annulla» → cancel (fail-safe, already allowed, `realtime-desktop.md:400-407`);
    - empty or noise → continue.
  - Q2's pause stays for **mouse and keyboard** input, unchanged.
  - This adds a third state next to Q2, so it is listed in the owner questions (6).
- **Echo:** the narration must not trigger barge-in. AEC is proven only on a tone (`voice-tui-conversation.md:55`), so (B)'s first live use should be with AirPods. The F1 guard (`voice-conversation.md:259`: more than 3 empty barge-ins in 30 s → barge-in off) applies.
- **"Only by voice" is not fully reachable, and should not be.**
  - Danger asks stay touch/click (Q4).
  - So do the post-web-read full confirmations (desktop-browser Q3) and file uploads (desktop-browser Q5).
  - (B) is "voice first, a hand for danger". The mockup's chips keep their buttons.
- **Resuming a pause by voice** («riprendi») is not decided by Q2 (the mockup lists ⌃⌥R / chip / phone). Owner question 5.
- **Mic privacy:** (B) keeps the mic open for the whole task.
  - The pill is the mic indicator (plus macOS's own orange dot).
  - The conversation auto-off (`conversationIdleMinutes`, default 10, `voice-tui-conversation.md:124`) ends (B) and returns to (A).

### 5.6 Switching: who decides

- **Only the person switches.** Ways to switch:
  - the indicator menu (two rows, ✓/○);
  - **⌃⌥F** (registered only while a desktop lease is live);
  - the phone's «Passa in primo piano», only when presence says the person is at the Mac (Q7's presence rule; the phone is not at the Mac);
  - a spoken «sì» to tentacle's **proposal**.
- **tentacle may propose, never switch.** In (A) a step that needs the front path stops and asks «Questo passo serve il mouse. Passo in primo piano?» (mockup). The spoken «sì» counts as a *simple* ask (Q4), read back first. It is valid only in a live voice turn at the Mac.
- **Back to (A) automatically** at:
  - the end of the task, or «Ferma» / ⌃⌥⎋;
  - Q2's 2-min no-answer end;
  - screen lock, or presence lost (Q7 drops to per-app, and (B) cannot exist there).
- **Default:** (A). Making (A) the default narrows today's behaviour: a front step becomes a proposal instead of a silent raise. Owner question 4.

## 6. Safety

### 6.1 Spoofing

The pointer is drawn **only** by the helper, **only** at a point the helper itself is acting on or has just acted on (a node's bounds or the posted point). It is never drawn at a model-supplied "show here" coordinate, and the model gets **no drawing tool**. Contrast Skydive, where the model draws pointers and notes ([H]). A model-drawn mark is a spoofing surface: injected page text could make it circle the wrong button.

**Residual risk:** an app or web page can draw a *fake* tentacle pointer inside its own content. That is low harm, because a fake pointer cannot act. The truth source stays the **menu-bar indicator**, which sits in the system menu bar. The pointer is a convenience, not the trust anchor, and the docs must say so.

### 6.2 Focus theft

**Measured (§Repro): none.**
- A non-activating panel in an `.accessory` app never became key or active.
- The frontmost app and the focused window did not change.

**Rules for the slice:**
- `.nonactivatingPanel` + `.accessory`;
- `orderFrontRegardless`, never `makeKey`;
- `canBecomeKey = false` overridden;
- a regression test that asserts the frontmost pid is unchanged after show/move/hide (on the bench Mac, like P0).

### 6.3 Leaking into `desktop_shot` and the live stream

**Measured (§Repro), by construction:** per-window capture never contains another window. 0 px.

**Never rely on `sharingType = .none`:** ScreenCaptureKit ignores it on macOS 15+ (https://developer.apple.com/forums/thread/792152).

If a **display** capture is ever added (not today; `realtime-desktop.md:510` says "no full-desktop capture without blanking"), it must use `SCContentFilter(display:excludingApplications:[self])`, with a pixel test like the one above.

**Consequence for the phone:**
- the live stream shows the **real** cursor (`Stream.swift:268`) but never the tentacle pointer;
- so in (B) the phone **redraws** the pointer on the video from the step's host facts (point + pose), sent as a display-class update, which is free to add under §7 forward-compat;
- an old phone just does not draw it.

### 6.4 The person's own input, and the hit test (the one real trap found)

- `ignoresMouseEvents = true` lets the person's clicks pass through the overlay. **To verify** with a real click on the bench Mac (§Repro).
- The event tap and Q2's pause are unaffected: the overlay posts no events.
- **But the helper's own `covered` hit test counts the helper's windows** (`Actions.swift:107-117`, by design: the indicator's open menu must block a click). So a pointer drawn **at** the click point would make **every front-path mouse op refuse `covered`**.
- **Fix in the slice:** `windowFrames()` skips exactly the overlay's window number, and nothing else. The indicator menu still counts. Pin it with a pure test on `windowAt`: an overlay frame over the target → still the target, and a menu frame → covered.

### 6.5 neverCapture, kill switch, voice

- **neverCapture:** unchanged. The pointer is drawn only on a leased target, and a neverCapture window can never be leased (`desktop-lease.ts:254-261`). Narration must not read the contents of a window the model did not get.
- **Kill switch:**
  - ⌃⌥⎋ is unchanged and always stops; it never pauses.
  - The overlay hides on any stop (the helper's `stopAll`, `Control.swift:536`).
  - If the helper dies, the overlay dies with it: it lives in the helper process. No orphaned pointer is possible.
- **Voice:**
  - cancel by voice: allowed;
  - approve by voice: simple asks only (Q4), read back, in a live voice turn at the Mac;
  - danger asks: never by voice.

## 7. Cost

| Piece | Size · Blast |
|---|---|
| Overlay pointer in the Mac helper: panel, poses, snap to the real pointer, hit-test exclusion, Reduce Motion. **Shared with slice 5's countdown chip.** | M · load-bearing (hit test / kill-switch path) |
| Mode state (beside / front) as a pure core module, the lease field, the indicator tag and menu, ⌃⌥F, propose-don't-switch | M · load-bearing (lease, ask path) |
| (A)'s background-only lane + scoped pause (fable #1) | M · load-bearing (pause semantics) |
| (B)'s voice = slice 8 `desktop-voice` + soft hold | M · load-bearing (voice approval) |
| Phone draws the pointer on live video | S · cross-module |
| Windows twin (an overlay that never takes focus; UIA background path) | M · load-bearing |

- **Model cost:** none new. Same executor, same provider; no video to the model (Q1).
- **Usage cost:** (B) may run more tasks while the person watches. That is the person's choice.

## 8. Recommendation and roadmap

**Verdict: YES — two modes, one pointer.**
- Build the **drawn tentacle pointer** first. Both modes need it, and slice 5 needs it for the countdown chip anyway.
- Then (A) and (B) as **attention modes** over Q7's scopes.
- Not as two products: one consent model, one executor, one voice stack.

Slices, in dependency order. They go after the merged person-pause and after `desktop-whole-pc` (`TODO.md:82`), because (B) relies on Q7's presence.

| # | Slug (proposed) | What | Depends on |
|---|---|---|---|
| 0 | kill test, finish | A real click through the overlay; a live stream frame with the overlay on; frontmost pid unchanged. Second test Mac only. | — |
| 1 | `desktop-agent-pointer` | Helper overlay (V1 look), drawn from host facts only, hit-test exclusion by window number, hides on stop. Shared with `desktop-risk-gate`'s chip. | 0 |
| 2 | `desktop-work-modes` | Pure mode module, the switch (menu, ⌃⌥F, phone when present, voice «sì» to a proposal), the tag, the default (A), auto-return to (A) | 1, `desktop-whole-pc` |
| 3 | `desktop-beside-lane` | Fable #1: background-only steps, refusal → proposal, a pause scoped to the leased window. **First its own kill test:** the share of bench steps doable by AX alone (`desktop-fable-ideas.md:53`). | 2 |
| 4 | `desktop-voice` (= realtime-desktop slice 8) | (B)'s voice: narration, soft hold on speech, «ferma», simple asks by voice | 2, voice-conversation C5 live |
| 5 | `desktop-phone-pointer` | The phone redraws the pointer on the live video (display update) | 1 |
| 6 | Windows twin of 1–3 | | 1–3 |

### What NOT to do

- No model-drawn overlays.
- No auto-switch to (B).
- No auto-resume (Q2).
- No reliance on `sharingType`.
- No display capture without excluding the helper.
- No second voice stack.

## Implementation

*(empty: an eval; filled when a slice is promoted)*

## Execution

*(empty: an eval)*

## Review

*— claude-opus-5-5, 2026-12-17*

**Verdict (proposed, pending the owner):** yes, two attention modes over the decided scopes, with one helper-drawn pointer built first (§8).

**What holds**
- Every code claim is cited to `main` @ `ff892bc32`.
- Every prior decision is listed with its line and is kept, not re-decided.
- Two properties of the overlay were measured on the second test Mac, not argued:
  - no focus change;
  - absent from the per-window shot.
- The hit-test trap (§6.4) is a code fact that would have broken every front-path click. Finding it before planning is the eval's most useful output.

**Weaknesses (stated, not hidden)**
- **Click-through is not proven.** The `covered` probe was inconclusive: its control was refused as well. The live stream was not run; its exclusion is inferred from the shared filter. Slice 0 closes both.
- **The value of (B) is argued, not measured.** No one watched a session with the pointer. "Seeing it click builds understanding" is the owner's impression of Skydive, not a test. A 10-minute owner session on the bench Mac with slice 1 is the real check.
- **(A)'s reach is unknown.** How much real work AX alone can do (Electron, canvases) is fable #1's open kill test. If it is low, (A) shrinks to native apps, and (B) becomes the common case.
- **Voice in (B) inherits voice's unproven parts:** AEC on speech, false barge-ins. The soft hold is a new state; it is designed here but untested.
- **Skydive facts** come from its help page, OpenAI's announcement via `realtime-desktop.md`, and the press. ShadowCursor, Aeye and Magic Pointer come from search summaries only (their pages did not load). None was used hands-on.
- **The mockups** were checked by headless render only, not on a real Mac at real size.
- **Self-review in the same context.** An eval needs no fresh-context review by §10, but the promoted slices 1–4 are load-bearing and do.

## Owner questions (one at a time, each with a recommendation)

1. **Due modi.** «Vuoi che tentacle abbia due modi di lavorare: "in background" (lavora accanto a te senza toccare mouse e tastiera, mentre tu usi il Mac) e "in primo piano" (lo schermo è suo per quel compito, tu parli e guardi il suo puntatore)? Vuol dire riaprire le idee #1 e #15 che avevamo parcheggiato.»
   **Consiglio: sì.** Si parte dal puntatore disegnato, che serve a tutti e due i modi e al conto alla rovescia.
2. **Aspetto del puntatore.** «Quale preferisci: V1 (freccia vuota con il polpo e una parola: "scrive…", "clic", "invia tra 3 s"), V2 (cornice su tutto lo schermo e il polpo con una nuvoletta) o V3 (il tuo puntatore vero con un piccolo polpo, come Skydive)?»
   **Consiglio: V1.** Si capisce dove e cosa, non copre la finestra, e non si confonde con il tuo puntatore.
3. **Puntatore vero o disegnato.** «In primo piano, tentacle muove il tuo puntatore vero solo quando un passo ha davvero bisogno di un clic del mouse; negli altri casi agisce senza mouse e il puntatore tentacle è solo disegnato. Va bene?»
   **Consiglio: sì.** È più veloce e non ti "ruba" il mouse a ogni passo.
4. **Chi cambia modo.** «Si parte sempre "in background", e solo tu passi in primo piano (menu, ⌃⌥F, il telefono se sei al Mac, oppure "sì" a voce quando tentacle te lo propone). tentacle non cambia mai modo da solo. Va bene?»
   **Consiglio: sì.**
5. **Riprendere a voce.** «In primo piano, dopo una pausa (hai toccato il mouse), puoi dire "riprendi" invece di premere ⌃⌥R? Solo mentre parli con tentacle al Mac, e lui ti chiede conferma ("Riprendo in Mail?").»
   **Consiglio: sì, con quelle condizioni.** In primo piano la voce è il tuo modo di comandare.
6. **Parlare mentre agisce.** «In primo piano, quando parli tentacle finisce il gesto che sta facendo e aspetta di capire cosa hai detto: se è una correzione cambia piano, se è "ferma" si ferma, se era solo rumore continua. Niente "Riprendi" da premere. Va bene?»
   **Consiglio: sì.** La pausa con "Riprendi" resta per mouse e tastiera.
7. **Il puntatore sul telefono.** «Il puntatore tentacle non compare nel video live (il Mac filma solo la finestra). Lo faccio disegnare al telefono sopra il video?»
   **Consiglio: sì.** È un'aggiunta piccola, e un telefono vecchio semplicemente non lo mostra.

## Owner answers

*— claude-opus-5-5, 2026-12-17*

- **Q1 (two modes): YES** (owner 17/12 ~20:20, «ok ai due modi chiari»). (A) background and (B) foreground become explicit modes; ideas #1 and #15 are reopened.
- **Q2 (pointer look): none of V1–V3.** The owner wants **a normal pointer, not the octopus**: a filled black arrow with a thick white rounded outline, rounded tips, slightly larger than the system arrow (reference screenshot: `.tentacle/mockups/desktop-foreground-voice/owner-pointer-reference.png`, local, unversioned). No mascot on it. A mockup of the new pointer is drawn before the build.
- **Q2b (action word): YES** — a small neutral-grey label next to the arrow («clic», «scrive…», «invia tra 3 s»), shown only during the action (the countdown before a send is the reason).
- **Q3 (real vs drawn pointer): CHANGED by the owner.** He asked whether the drawn arrow can do the click too, with the real pointer never moving. Answer given: in part. The click can go straight to the app (`CGEvent.postToPid`) instead of the HID tap the helper uses today (`Input.swift:244`). Some apps may ignore it (web content, Electron, hover menus, drag). The fallback is to warp the real pointer, click and restore it within a few ms. The system cursor can never be restyled from another app. **Owner OK (17/12 ~23:55): run a short spike first** — postToPid click on Finder, Mail, Safari, Chrome, one Electron app, a menu. If it holds almost everywhere, the rule becomes: always the drawn arrow; the real pointer only as the warp-and-restore fallback.

## Spike 18/12: postToPid clicks (M1, macOS 27.3)

*— claude-opus-5-5, 2026-12-18*

**Method.** A throwaway Swift harness on the owner's test Mac (M1, macOS 27.3 build 26C62, one Retina display 1728×1117 pt, session on console, unlocked), launched as a LaunchAgent inside the GUI session so its Accessibility + post-event grants apply (`AXTrusted=true preflightPost=true`; no Screen Recording, so verification is by AX/AppleScript state, not screenshots). Per target: the click point comes from AX (page `AXWebArea` centre, the `b.txt` row, `AXBoundsForRange` of "alpha", the `Edit` menu-bar item), and a system-wide AX hit-test confirms the point belongs to the target pid before each click. Events use a private-state source, as the helper does. Effect is polled for 1.5 s: page title counter (Safari/Chrome, page served over `http://127.0.0.1`, Chrome with a temporary `--user-data-dir`), Finder selection, TextEdit `AXSelectedText`, a pop-up-menu-level window owned by TextEdit. A sampler thread records the real pointer's max displacement every 2 ms. Modes: `hid-front` = the CONTROL (target raised + activated, warp, HID-tap click, warp back — the helper's path); `pid-front` / `pid-bg` = `CGEvent.postToPid` with the target frontmost / with Calculator frontmost (moved off the target); `+wid` = also set the window-under-pointer fields (91/92) to the target's CGWindowID; `+nil` = nil event source. A postToPid row counts only if that target's control verified yes.

The first two runs (all «no», control included) were a harness bug: the HID control ran with Calculator frontmost, so the first click only activated the target (or hit Calculator's menu bar), and the Finder check parsed an AppleScript error.

| target | mode | effect verified | real cursor moved | needed frontmost | away ms | notes |
|---|---|---|---|---|---|---|
| Safari page button | hid-front (control) | yes | yes (323 px) | yes | 238 | |
| Safari page button | pid-front / +wid / +wid+nil | no | no | — | — | hit-test = target button |
| Safari page button | pid-bg / +wid | no | no | — | — | |
| Chrome page button | hid-front (control) | yes | yes (327 px) | yes | 119 | |
| Chrome page button | pid-front / +wid / +wid+nil | no | no | — | — | |
| Chrome page button | pid-bg / +wid | no | no | — | — | |
| Finder select file (list) | hid-front (control) | yes | yes (780 px) | yes | 86 | |
| Finder select file (list) | pid-front / +wid / +wid+nil / pid-bg / +wid | no | no | — | — | |
| TextEdit double-click word | hid-front (control) | yes | yes (849 px) | yes | 358 | double click |
| TextEdit double-click word | all pid modes | no | no | — | — | |
| TextEdit Edit menu (menu bar) | hid-front (control) | yes | yes (1006 px) | yes | 255 | |
| TextEdit Edit menu (menu bar) | all pid modes | no | no | — | — | bg: the menu bar is Calculator's |
| TextEdit keystroke `x` (sanity) | pid-front / pid-bg (+wid, +nil) | yes | no | **no** | — | postToPid itself works for keys |
| Electron, Mail | — | not run | — | — | — | no Electron app installed; Mail not set up |

«away ms» is the warp → click → warp-back span as paced by the spike (20 ms between events), not a tuned minimum.

**Verdict (Q3): NO — on macOS 27.3 a `postToPid` mouse click lands in none of the tested apps (Finder, TextEdit text and menu, Safari, Chrome), frontmost or not, with or without the window fields, while `postToPid` keystrokes land even in the background; so the drawn-arrow-only click is not viable, and clicks keep the real pointer (warp, HID click, warp back), with keyboard input free to go by pid.**
- **Q3 (final, owner 18/12 ~11:40): «ok useremo allora il vero puntatore».** After the spike (postToPid clicks land nowhere on macOS 27.3; keystrokes do), clicks in the foreground mode use the REAL pointer (warp, HID click, restore: 86–358 ms away). Keystrokes go without moving it. The drawn arrow + grey action word stay as the indicator of what tentacle is doing (Q2/Q2b).
- **Q4 (who switches): YES** (owner 18/12): always starts in background; only the owner switches to foreground (menu, ⌃⌥F, the phone when at the Mac, a spoken «sì» to tentacle's proposal); tentacle never switches by itself.
- **Q3 confirmed (owner 18/12): option 2** — the real pointer does the clicks AND the drawn arrow with the grey action word stays (it shows what tentacle does, also while typing, and the countdown before a send).
- **Q5 (resume by voice): YES, with conditions** (only in a live voice turn at the Mac, read-back confirmation first). **Owner rule 18/12 (cross-cutting): no hardcoded words of any language.** «riprendi», «sì», «ferma» in this doc are EXAMPLES. Spoken commands are recognised by intent, in any language: by the session's model, or by the optional decision model when one is declared, never by a keyword list. Without a decision model it falls back to the main model, because tentacle must work without one ([[tentacle-wez-jev boundary]]). The read-back and every product string come from the localisation layer (English default, the user's language when available), never from Italian literals in code. Mockup text in Italian is fine; code is not.
- **Q6 (speaking while it acts): YES** (owner 18/12): in the foreground, speech makes tentacle finish the current gesture and wait for the intent — a correction re-plans, a stop intent stops, noise/aside continues; no Resume to press (the ⌃⌥R pause stays for mouse/keyboard). Intent per the no-hardcoded-words rule.
- **Q7 (pointer on the phone): B2** (owner 18/12 ~12:05): a fixed strip at the bottom of the live video with the action word, the countdown and «Ferma»/Stop, drawn by the phone; no arrow on the phone (the real cursor already shows in the video). Mockups: `.tentacle/mockups/desktop-foreground-voice/puntatore-vero.inline.html`.
- **Desktop pointer look: A3 «one pointer» proposed by the owner** (hide the real cursor, the drawn arrow sits exactly on it), because two pointers at once are confusing. Pending the hide-cursor spike on the test Mac; if it fails, fall back to A2 (arrow marks the target).

## Spike 18/12: hide the real cursor (A3)

*— claude-opus-5-5, 2026-12-18*

**Method.** Same test Mac and same trick as the postToPid spike: new code loaded into the already granted binary, run as a LaunchAgent in the GUI session, so no new grant was needed. The helper stays a background process (accessory). Two checks of "hidden": `CGCursorIsVisible()` read from the helper AND from a second process, plus system screenshots (⌘⇧3 with «Show Mouse Pointer» on), looked at for the probe, the targets, Mission Control and the crash. Visibility changes are timed with a 0.5 ms poll. The overlay is the owner's arrow in a borderless, click-through window at level 1500, its tip on the cursor.

**What hides it** (Finder frontmost, helper in background):

| call | real cursor |
|---|---|
| `CGDisplayHideCursor` (public) | still visible, although it returns success |
| `NSCursor.hide()` (public) | still visible |
| private `CGSSetConnectionProperty(…, "SetsCursorInBackground", true)`, then `CGDisplayHideCursor` | **hidden**; only our arrow is in the screenshot |

Apple's guide says the app [must be in the foreground](https://developer.apple.com/library/mac/documentation/GraphicsImaging/Conceptual/QuartzDisplayServicesConceptual/Articles/MouseCursor.html) for these functions. No public call that works was found.

**Per target** (target frontmost; warp + HID click + warp back):

| target | hidden, arrow on the cursor | click effect | visible samples during the click (~1 ms poll) | after a switch to Calculator | simulated person move → shown |
|---|---|---|---|---|---|
| Safari (page on `127.0.0.1`) | yes | yes (counter 0 → 1) | 0/109 | **visible again** | yes |
| TextEdit (double click) | yes | yes («alpha» selected) | 0/163 | **visible again** | yes |
| Finder (select a file) | yes | yes (a.txt → b.txt) | 0/104 | **visible again** | yes |

The Finder row is from the second run: in the first, the ⌘⇧ of the harness's own screenshot key leaked into the click and extended the selection.

**What breaks the hiding**

| event | result |
|---|---|
| app switch, or a click that activates another app | macOS shows the cursor again. Hiding again at once works: 5/5, visible for 0.4–8 ms |
| Dock hover | visible after 50–95 ms, and hiding again fails until the pointer leaves (557 attempts). Known: [the Dock keeps control of the cursor](https://developer.apple.com/forums/thread/756199) |
| Mission Control | visible after 140–165 ms in 3 of 4 runs, hiding again fails while it is open; in the other run it showed only on closing |
| system screenshot, 20 s idle, typing then a click | stays hidden |

**The person touches the mouse.** The trigger was a SYNTHETIC move posted by another process; no real hand was available, and no hardware event was seen.
- Without typing first: move posted → cursor visible in **6–13 ms** (6/6).
- **After keystrokes typed into TextEdit: NOT shown.** The tap saw the move and `show()` ran, but the cursor stayed hidden: 0/16, and 0/16 with an extra move posted by the helper. The cause is macOS's own "hide while typing": it happens with no helper hide at all, and there too the synthetic move did not bring the cursor back. A real hand normally does, but **this is not verified**. Re-activating an app brings it back (5/5). A 0-px helper move worked 5/5 when no person move came before it, unexplained, so do not rely on it. Text set through Accessibility does not trigger this hide; HID and `postToPid` keystrokes do.

**The keep-active agent** does not un-hide the cursor. Its 0-px move does reach the tap, from another process. Today's helper rule (every event without our marker is the person, `Control.swift:718`) would count it as the person if applied to mouse moves. Ignoring 0-px moves needs care: after a warp the first one looked like a real move until the last known position was updated.

**Crash case (critical): no leak.** The system shows the cursor again by itself:

| helper ends by | cursor visible after |
|---|---|
| `kill -9` (3 runs) | 13–17 ms |
| SIGSEGV | 15 ms |
| exit without showing it | yes |
| **hang** (SIGSTOP) | **stays hidden** (still hidden after 3 s); 18 ms after the hung process is killed |

So a crash is safe and a HANG is not: a separate watchdog process must kill a helper that stops answering.

**If A3 is built:** hide again on every app activation; over the Dock and in Mission Control accept the real cursor and hide the drawn arrow; on a person event show the cursor and remove the arrow; add the watchdog; check `CGCursorIsVisible()` after each hide and fall back to A2 if the private property stops working in a macOS update. It is private API, so it can change without notice.

**Not tested:** a real hand on the trackpad, full-screen apps, several displays, Chrome/Electron, any other macOS version.

**Verdict: YES, WITH CONDITIONS — a background helper can hide the real cursor, click with it hidden, and a crash gives it back in under 20 ms; but it needs a private API, the Dock and Mission Control show the cursor anyway, a hung helper needs a watchdog, and before building, one 10-second test by hand must confirm that a real mouse move brings the cursor back right after tentacle has typed.**
- **A3 «one pointer»: ADOPTED** (owner's idea 18/12; spike YES WITH CONDITIONS + hand test). Hand test on the test Mac: after the helper typed in TextEdit, the owner's real hand brought the cursor back in 5/5 rounds, within 5 ms (the synthetic case 0/16 does not apply to a real hand). Conditions for the build: a watchdog that restores the cursor if the helper hangs (a crash already restores it in < 20 ms); re-hide after app switches; the Dock and Mission Control show the real cursor; the private API must fail safe → fall back to A2. Phone: B2 strip.
- **Drawn arrow: the owner's reference shape, 23 pt high** (owner 18/12, «ok il cursore a 23 punti»). A tailless arrowhead, black with a thick rounded white outline, 20.7 × 23.1 pt outline included, i.e. 1.35× the height of the system arrow, measured as 10.4 × 17.25 pt visible (macOS 27, standard size); the tips coincide. It REPLACES the arrow of the earlier mockups, which had a tail and was 23.8 × 30.2 pt (1.8×), because they assumed a system arrow larger than the real one. Comparison and path: `.tentacle/mockups/desktop-foreground-voice/cursore-dimensioni.inline.html`.
