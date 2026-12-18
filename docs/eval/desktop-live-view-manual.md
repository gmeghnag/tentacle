# eval/desktop-live-view-manual — watch a Mac window live from the phone, without the model

> **Status:** context · review (verdict given, owner questions open)
> **Branch:** none (an `eval`: committed directly to `main`, AGENTS §10)
> Type: eval · **Size:** — (if built: three M slices, §6) · **Blast:** load-bearing if built (a person's grant beside the model's lease, a client that names a window) · **Suited:** Opus plan + mandatory fresh-context review for the helper and daemon slices; Sonnet for the phone slice
> **Changelog:** none (an eval carries no code)

## Context

*— claude-opus-5-5, 2026-12-18*

### The question

Owner, 2026-12-18: «che ne dici di fare in modo che io possa aprire la live video di una app aperta dal pc anche senza interagire con il modello LLM?», then «prima il fix poi l'eval». The fix (`fix/live-video-not-rendered`, merge `f6fcd7910`) gave the phone's live picture its height back.

To decide: the shape of a person-started live view, view-only or with control, who may start it, what the Mac shows, the time cap, and what the phone shows.

### What is already decided (not re-opened here)

`docs/eval/desktop-live-video.md`:

- **Watching is a person's act, not the model's lease** (Verdict point 3): a separate `screen view` grant, requested only by a paired device, never by a tool or a pod, time-boxed, with an always-on Mac indicator and Stop on both sides. This was slice **LV2**. What shipped (LV1c, LV1d, LV4) streams only the model's leased window, so the person's grant is still missing. **This eval is LV2, narrowed to «one window, to the phone».**
- **Premise A** (owner, 2026-12-04): only the window the person granted is captured, only while it is visible; never the whole display.
- **The Mac must be unlocked** (owner, 2026-12-01: accepted).
- **Input from the phone** is out of v1, with its own eval (a recommendation there; no owner answer is recorded).
- `desktop.liveVideo` stays experimental and off by default until the owner has tested it.

`docs/eval/desktop-foreground-voice.md`, owner Q7 = **B2**: a fixed strip at the bottom of the video with the action word, the countdown and Stop, drawn by the phone. Q5's rule also applies: no hardcoded Italian in code, strings go through localisation.

## 1. Is it possible today without a model turn? No

The media path is complete. What is missing is the permission to use it without the model.

| What happens today | Where |
|---|---|
| Every live request names a `leaseId`, «NEVER a window» | `packages/protocol/src/desktop.ts:187-200` |
| The daemon refuses `gone` without a live lease with that id | `packages/tools/src/desktop.ts:829-840`, `startStream` `:1136` |
| A lease is opened only by the model's action plus the person's OK | `gate`, `packages/tools/src/desktop.ts` (`grantable` needs a turn id) |
| The lease dies with its turn, and the stream with it | `packages/tools/src/desktop-leases.ts:552-561`; `desktop.ts:1299` |
| The helper streams only a token armed as a `lease`, on that token's window | `LiveStreams.swift:168`, `:182`; `arm` takes `lease` or `once` only, `main.swift:355` |
| The window list exists only as a model tool that asks every time | `packages/tools/src/desktop.ts:1923-1955` |

The owner's last log shows the effect: `reason=lease-ended after=16.9s`. The video stopped because the model's turn ended, not because he closed it.

So three things are missing:

1. a client request «list the windows»;
2. a grant held by a **person**, with no agent and no turn;
3. a helper token that can stream and can do nothing else.

### Why not a normal lease with no agent

It is the shortest patch, and it is wrong in three ways:

- **It carries control.** Any live token passes `actingToken` (`main.swift:244-250`), so a `lease` token can type and click. View-only would be a promise, not a fact.
- **It blocks the agent.** The latch holds one session at a time: the second gets `busy` (`Control.swift:187,193`), and across processes the `armed` lock does the same. Watching would stop tentacle from working.
- **It dies when anyone touches the Mac.** With a token armed, any human key, click or scroll ends everything (`Control.swift:721`). Right for control, useless for watching.

### Recommended shape: a person's view grant, streamed by the existing requests

**Helper** (`native/desktop-mac`)

- `arm` accepts `kind: "view"`, stored in a **second `ActionLatch` instance**, never in the first. Input, focus, close, launch and clipboard look only in the first, so a view token is refused there **by construction**. The person's typing does not end a view, and the agent is not blocked.
- `stream_start` looks in both latches. Its per-frame `stillLeased` check reads the one that owns the token.
- ⌃⌥⎋, the menu's Stop and expiry clear both latches.
- The probe gains an additive fact (`view: true`), as `stream` did. Without it the daemon never offers the feature.

**Daemon** (`packages/tools`, `packages/daemon`)

- A small view store beside `DesktopLeases`: id, window, device, expiry. No tool reads it, so the model cannot open, extend or see a view.
- `liveRecord` resolves an id to a lease **or** a view. Then `desktop_live_ice`, `_start`, `_stop` and `_report` work unchanged, and so do `desktop_lease_stop` and `desktop_lease_extend`.
- **One real change:** streams and TURN grants are keyed by session today («one stream per session», `desktop.ts:855`). They must be keyed by lease/view id, or a view and the agent's stream in the same session would replace each other.
- The view belongs to the connection that opened it. `Connection.close` already stops that connection's streams (`connection.ts:446-453`); it ends the view too.

**Protocol: two new methods and one optional field**

- `session/desktop_windows` → `{ok, windows: [{id, app, title, width, height, focused}], hiddenCount, reason?}`
- `session/desktop_view_open {windowId, app}` → `{ok, viewId, expiresInMs, reason?}`
- `DesktopLeaseState.view?`: who watches (device name), app, time left, stream state, and `canView`, which tells the phone the feature exists. **No window title**: this state goes to every client attached to the session.

**Versioning (AGENTS §7).** Methods and fields are free: nothing is removed and nothing changes meaning, so no `protocol.d` note is needed. `desktop_lease` is already `display` (`updates.ts:685`), and the daemon never waits on a client here, so nothing is `mandatory` or `blocking`. A separate `desktop_view` update kind was rejected: an older phone would print an «unsupported» line for it, while it silently drops an unknown field.

**Other §7 rules**

- *One session path:* the requests are ordinary session requests through `RemoteSession`. The video uses the existing media plane.
- *Single broker:* nothing goes through it. The broker decides the **agent's** effects; here the person acts directly, as with Stop and Extend. No approval is created or remembered.
- *Pod not trusted:* only `serve` has the desktop port (`desktop-port.ts:1-5`); pods and the worker have none.

**The rule that changes, stated openly.** D4 and LV1 say a client can never point the capture at a window. Here it can. What replaces that rule, all on the Mac side:

- a paired device only;
- an id that a **fresh** list still contains, for the same app;
- `neverCapture` checked again at open;
- the window fixed for the life of the view: changing window is a new open.

## 2. View-only, or control too?

**View-only for v1.** It answers the request, and the second latch makes it a fact the code enforces.

Control from the phone is remote desktop. It would need:

- a person-held **acting** grant, with a rule for when the agent holds the window;
- the Mac's real pointer: pointer clicks sent straight to an app land nowhere on macOS 27.3 (`desktop-foreground-voice.md`, Spike 18/12), so each tap moves the cursor of whoever sits there;
- mapping taps to a window that may have moved since the frame, with the existing `moved` and `covered` refusals;
- a keyboard, scrolling, and an answer for password fields, which the helper refuses today;
- a stronger gate: a stolen unlocked phone could then **act** on the Mac, not only look.

If wanted, it is a separate eval. Nothing in v1 gets in its way.

## 3. Safety and privacy

**Who may start it.** Only a paired device.

- `requireDesktopDevice` refuses every other principal (`connection.ts:1555`). A local `token` client is refused because a shell command, so potentially the model, can reach that socket.
- A browser admitted by a web grant is refused by default: its gate is an allowlist (`web-allowlist.ts:1-9`).
- Revoking a phone closes its socket at the next poll, 1 s by default (`device-authority.ts:15`). That ends the view.

**If the relay is hostile.** It pairs sockets and authenticates nobody (`relay-core.ts:5-11`).

- The requests, the window titles and the WebRTC fingerprints travel inside the Noise channel, so the relay cannot start a view, read a title or put itself in the video.
- A TURN server carries only encrypted media.
- The relay can still refuse service, and see addresses, times and traffic volume.

**Is a «trusted» mark per phone needed?** The device registry has none today: id, name, keys, project (`device-store.ts:205-225`). Two options:

| | What | For | Against |
|---|---|---|---|
| **A (recommended)** | One switch on the Mac, `desktop.phoneView`, off by default, for this project's paired phones | Small; the consent is given at the Mac, once | All paired phones or none |
| B | A mark on each phone, set from the Mac | Right if someone else's phone is paired | New stored state: a registry field may need a version older builds refuse, which **locks out every phone**; it would go in its own file |

A is enough while every paired phone is the owner's. A paired phone can already ask the model to open a window and approve that ask itself, so a per-phone mark would not stop a stolen phone. It would only make this one road longer.

**No approval at the Mac per view.** The owner is usually away, so an approval there would make the feature useless. In its place: the switch, the visible state, the kill switch and the time cap.

**What the Mac shows.** Today, with no lease, it would be **wrong**: the menu says «not controlling anything» and returns before the live-view line (`StatusModel.swift:82-90`). Needed:

- the icon always on the bar while someone watches, with its own shape (an eye or a screen, never only a colour);
- the name in text beside it, for example `◉ iPhone · Finder`;
- menu rows «Watched from <device>», the window, the time left, and **Stop watching**;
- after a stop from the Mac, the phone says so and does **not** reconnect by itself.

**Windows that are never shown**

- `neverCapture` apps (the password managers are always in, `defaults.ts:129`) are left out of the list, refused at open, and counted without a name: «1 finestra non mostrata».
- **The limit:** this works by app. A bank page in Safari, or a password on show in another app, is visible if the owner picks that window. The window is his choice and the picture follows its content.
- Titles and picture are never stored. The daemon log gets the device, the app, the duration and the end reason, **not** the title.

**Time cap.** **30 minutes, +30 with a tap, at most 4 hours ahead** (the lease's own ceiling). A view also ends when the phone closes it, disconnects, or leaves the session. A view with no running stream ends after 2 minutes.

**Screen locked or asleep**

| Case | Behaviour |
|---|---|
| Locked before opening | Refused (`Probe.swift:155`): «Il Mac è bloccato». Nothing can unlock it from the phone. |
| Locked while watching | The video pauses with the reason and resumes on unlock (existing `hidden` state). |
| Display about to sleep | Kept awake while streaming (`Stream.swift:307`). |
| Display already asleep | **Not measured.** To test in the first slice. |
| Window minimised or on another Space | Not streamable: the helper looks only at on-screen windows (`Actions.swift:32`). Counted in the list, not offered. Bringing it forward would be control. |

**Several viewers.** One person's view at a time per Mac; the newest wins, as live streams do today. The phone that loses it reads «Aperta su <device>». The agent's own leased stream is separate and can run together with it.

## 4. What the user sees on the phone

1. **Entry.** Long-press the hub → **«Guarda il Mac»**, plus the same action on the desktop row of the Tools sheet. One entry function serves both. The hub fan is full (`FAN_MAX` 6, `hub-actions.ts:122`), so the entry sits in «More»; while a view runs, its dot badge promotes it into the fan. If unavailable it is dimmed and says why in place: never an empty sheet.
2. **Choice.** A sheet with the visible windows, the front one first. Pull to refresh.
3. **Live.** Full screen, portrait and landscape (the app's `Info.plist` lists both; to check on the device). It reuses the page and the Automatica / Alta definizione choice.
4. **Bottom strip** (owner's B2): `◉ Finder · 28:14`, quality, +30, **Chiudi**. If the agent is working in that window, the strip shows its action word and countdown with **Ferma**. The two buttons must stay distinct: *Chiudi* stops watching, *Ferma* stops the agent.
5. **End.** One line with the reason (closed on the Mac, time over, window closed, connection lost) and «Riapri», except after a stop from the Mac, where he goes back to the list.

### Two mockup ideas

Drawn after the owner's answers, per `docs/MOCKUP-BRIEF.md`, light and dark.

- **Idea A, «Elenco» (recommended).** A plain list grouped by app: app name, window title, a small «in primo piano» label. No pictures. At the bottom, in grey: «3 ridotte o su altri spazi · 1 non mostrata». A tap opens the video. It is instant, and it captures **nothing** until he chooses, which is what premise A says.
- **Idea B, «Miniature».** A two-column grid with a small still of each window, name below, loaded as rows appear. Easier with five windows of the same app. It photographs windows he did not choose and costs one capture per tile (≤ 320 px, the existing `smallShot`, `desktop.ts:771`).

Both end in the same live screen with the B2 strip.

## 5. Cost and failure modes

**Running cost**

- No model tokens.
- On the Mac, measured on the second test Mac (`live-video-hd.md`, E3): about 22 % of one core for the helper plus 9 % for the sidecar in Automatica; 32 % plus 15 % in HD.
- About 5.6 Mbit/s in Automatica on moving text (≈ 2.5 GB/hour), up to about 19.5 in HD. Much less on a still window.

**Away from home there is a limit to measure first.** The TURN credential lasts 600 s plus up to 300 s of allocation, and the daily allowance covers 14 of them (`live-lv4.md`, Design). A relayed view longer than about 15 minutes **may drop**, and the allowance is then at most about 3.5 hours a day. Not tested. If it drops, the phone must renew by restarting the stream.

| Failure | What happens |
|---|---|
| Helper missing, no Screen Recording or Accessibility grant, or an older helper | `canView` is absent: the entry is dimmed, with the reason |
| The agent already holds a lease on that window | No conflict: separate latches, two streams. Two captures of one window together are **not measured** |
| The agent starts on the watched window | Its normal ask. The view stays and the strip gains the action word |
| Window closed between list and open | «Finestra chiusa», the list refreshes |
| Window id reused by another app | The app no longer matches: refused |
| Network lost | The stream stops and the connection's end closes the view; reopening is one tap |
| App in background | The stream stops, as today; on return it restarts if the view is still open |
| Helper or daemon restarts | Views live in memory only: they end, nothing reopens by itself |
| Old app, new daemon | Ignores the field, has no entry. Nothing breaks |
| New app, old daemon | `canView` is absent; a direct call gets `MethodNotFound`, already read as «update tentacle on the computer» (`remote-client.ts:541`) |
| Windows PC | Its helper has no live stream: entry dimmed, «not available» |

**As a test tool for the live video.** Today each try needs a model turn, an approval and a window that stays leased, and ends when the turn does. With this, opening a chosen window takes a few taps, costs no tokens, and lasts long enough to judge picture, quality, rotation and a network change. It also gives a repeatable test without a model, which separates «the video is broken» from «the lease ended».

## 6. If approved: slices

| # | Slice | Size · Blast |
|---|---|---|
| 1 | **Helper:** `view` latch, stream from it, indicator and menu, stop paths. Measure: display asleep, two captures of one window | M · load-bearing |
| 2 | **Daemon + protocol + client:** list, open, view store, streams keyed by id, the switch, log line. Measure: a relayed view over 15 minutes | M · load-bearing |
| 3 | **Phone:** hub entry, picker, full-screen view with the B2 strip. Mockups first | M · cross-module |

**Journey test:** the owner opens Finder from the phone with no turn running → the Mac shows who is watching → he types on the Mac and the video goes on → ⌃⌥⎋ → the phone says it was closed on the Mac and does not reconnect.

**Tests that must fail first:**

- a `view` token is refused by every acting op;
- a view does not make the agent's `arm` busy;
- a `token` or web client is refused;
- a `neverCapture` window is neither listed nor openable;
- a lease stream and a view in one session do not replace each other.

## Implementation

*(empty until promoted, AGENTS §10)*

## Execution

*(empty)*

## Review

*— claude-opus-5-5, 2026-12-18*

**Verdict: build it, view-only, as a person's view grant separate from the model's lease.** It completes the already chosen LV2 for the phone. It costs two methods, one optional field, a second latch in the helper and a screen on the phone, and reuses the whole video path.

- **Solid (read in the code):** it cannot be done today; why a plain lease is wrong; who is refused; the additive protocol.
- **Not proven:** display asleep, two captures of one window, a relayed view over 15 minutes, landscape on the device. The first three are measured in slices 1 and 2.
- **The weakest point** is the Mac's indicator: today it would say «not controlling anything» while a phone watches. It ships in slice 1, not later.
- **Order:** after the owner has seen the fixed live picture on his iPhone. If that still fails, this feature would show the same fault.
- Reviewed in context only: an eval with no code. The helper and daemon slices need a fresh-context review.

### Owner questions (one at a time, each with a recommendation)

1. **Solo guardare, o anche toccare e scrivere dal telefono?** *Consiglio: solo guardare. Il controllo è un'altra funzione, con rischi diversi, da valutare a parte.*
2. **Chi può aprirla?** Un solo interruttore sul Mac, spento di serie, che vale per i telefoni associati a questo progetto, oppure un permesso telefono per telefono? *Consiglio: l'interruttore unico, finché i telefoni associati sono solo tuoi.*
3. **Nessuna conferma sul Mac a ogni apertura?** Il Mac mostra sempre chi guarda e cosa, e ⌃⌥⎋ chiude. *Consiglio: sì, nessuna conferma: di solito non sei davanti al Mac.*
4. **Quanto dura?** *Consiglio: 30 minuti, +30 con un tocco, al massimo 4 ore.*
5. **Come scegli la finestra?** Elenco con i nomi (A) o miniature (B)? *Consiglio: A, perché nessuna finestra viene ripresa prima che tu la scelga. Vedrai comunque i mockup di entrambe.*

## Owner answers

*— claude-opus-5-5, 2026-12-18*

- **Q1: view-only** (owner 18/12 ~12:20, «solo guardare»). Control from the phone is a separate future eval.
- **Q2: one switch on the Mac** (owner 18/12), off by default, valid for every phone paired with this daemon; a per-phone permission only if someone else's phone is ever paired.
- **Q3: no confirmation on the Mac per opening** (owner 18/12); the Mac always shows that someone is watching and what, and ⌃⌥⎋ closes it.
- **Q4: 30 minutes**, +30 with one tap, 4 h maximum (owner 18/12).
- **Q5: list by name (A)** as the starting choice (owner 18/12); mockups of both A and B shown before the build.
- **Mockups: recommended set** (owner 18/12 ~13:00, «ok ai consigliati»): entry 1A (row in the hub's More, badge while a view is open; 1B in Tools as second door; 1C dimmed with the reason), picker 2A (list by name), view 3B (full screen + bottom strip: quality, +30 min, Chiudi; 3C landscape), Mac 4a (✓ row in the menu bar menu + TUI row) + 4b-A (inverted capsule «iPhone · Mail 24:10» + menu «Smetti di far guardare ⌃⌥⎋»), errors 5A/5B/5C. `.tentacle/mockups/desktop-live-view-manual/index.inline.html`. → PROMOTED to feat.
