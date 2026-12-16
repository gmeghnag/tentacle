# eval/desktop-fable-ideas — a fresh-eyes ideation pass on desktop control

> **Status:** review (ideas only; the owner picks what, if anything, becomes an eval or a feat)
> **Branch:** none (an `eval`, committed directly to `main` on the owner's OK)
> **Type:** eval · **Size:** — · **Blast:** — · **Suited:** Fable
> **Changelog:** none.
> **Builds on, never forks:** `docs/eval/realtime-desktop.md` (decided, Q1–Q7), `docs/eval/desktop-browser.md`, `docs/feat/desktop-act-observe.md`, `docs/fix/desktop-background-windows.md`, `docs/feat/desktop-latency-trace.md`, `docs/eval/desktop-live-video.md`, `docs/feat/live-video-hd.md`, `docs/feat/voice-conversation.md`

## Context

*— claude-fable-5-2, 2026-12-16*

**The question (owner, 2026-12-16):** «fai fare un giro anche a Fable, magari gli viene qualche idea geniale». Which ideas for desktop control would a strong engineer-designer *not* reach by iterating on the decided roadmap, and are still buildable on tentacle's real seams?

**How it was done.** Static reading only. No desktop was driven, no browser was used, no code was written, and nothing was measured. Every claim about what an OS API does *in practice* is marked as an assumption with its cheapest test; none was run.

**Ground truth this pass stands on** (all re-read for this doc):

- **Decisions:** tree + batched actions first (`realtime-desktop.md:524`); person input = pause with an explicit «Riprendi», 2-min cap (`:527`); a 3 s cancellable countdown for every risky action under auto-accept (`:530`); voice may approve simple asks, never danger ones, and the slice must design out replayed audio (`:533`); frames not persisted (`:540`); whole-PC when the person is at the Mac, per-app when remote (`:542-546`).
- **Trust:** desktop tools exist on the worker and `serve` only, never a pod or a sub-agent (`realtime-desktop.md:104`); every ask goes through the one broker; the lease decision is a pure function (`packages/core/src/desktop-lease.ts:244`); auto-accept lends only in a turn a person's connection started — a wake's or a sub-agent's call is refused (`packages/daemon/src/hosted-session.ts:5201-5208`); session grants live in memory, never on the wire, never persisted (`desktop-lease.ts:141-145`).
- **Merged mechanics:** `desktop_do` runs up to 10 steps, stops on an unexpected change and returns a tree diff (`desktop-act-observe.md:123-176`, `packages/tools/src/desktop.ts:106-114`); a node click or fill runs **in the background** through AX / UIA, without the pointer and without focus, and the reply says which path ran (`desktop-background-windows.md:137-152`); every result starts with the untrusted frame (`desktop.ts:194-196`); per-phase spans exist (`packages/core/src/latency-trace.ts`, `desktop.ts:252-255`).
- **What the helper does NOT have today** (`rg`, 2026-12-16): no `AXObserver` (no change events), no element-at-point hit test, no overlay window, and the event tap does not watch pointer movement (`native/desktop-mac/Sources/TentacleDesktop/Control.swift:81-82`).
- **The person's plane:** the phone sees the leased window live, HD on request; the model can neither start nor see that stream (`desktop-live-video.md:472-475`), and it streams only while the window is visible (`:603`).
- **The open gap the browser eval found:** a page read through the browser tools can steer a desktop act on another, already-lent app; whole-PC mode lists no terminal exception; the proposed answer is a per-turn taint (`desktop-browser.md:237-254`).

**The observation that drives most of this doc.** Skydive's design is «one cursor, shared, fast»: it moves the real pointer and the person watches. Two things already merged in tentacle point the other way and nobody has named the consequence: **background accessibility actions** (the agent does not need the pointer) and **tree diffs** (the agent does not need pixels to know what happened). Together they mean the agent can be a *second, invisible operator* on the same Mac, and that what it did can be stated as facts instead of video. Most ideas below are consequences of taking that seriously.

## 1. Reframes

**R1 — Two operators, not one cursor passed back and forth.** The decided model is take-over and hand-back (pause, «Riprendi»). But a node action never touches the pointer or the focus (`desktop-background-windows.md:137-143`), so the person typing in window A and the agent pressing nodes in window B are not in conflict at all. The competitor has to take the computer away from you; tentacle can work *beside* you. → Ideas 1, 15.

**R2 — The model should write small programs over the tree, and the host should run them.** A `desktop_do` batch is already a straight-line program with one built-in assertion («nothing unexpected changed»). Add branches and expectations and the model round disappears at exactly the points where batching alone cannot remove it; save a program that worked and the second run needs no model. Speed and memory are the same idea at two time scales. → Ideas 2, 3, 4.

**R3 — Pointing is a prompt.** A person says «this one» with a finger far faster than with words. The phone shows the window live and the Mac has a pointer; neither is used as *input to the agent* today. Pointing is the natural language of GUI work, and it is unusually safe: the person chooses the target, the host resolves it. Taken to its end, the person's own press on the real control is the best approval there is. → Ideas 5, 10.

**R4 — Ask about what cannot be undone and about what the person never said, not about verbs.** The risk gate as decided is a lexicon («Invia», «Elimina»). Two host-checkable facts are sharper: *is it reversible* (the app says so in its own Edit menu) and *where did this recipient / URL / command come from* (the person's words, or an untrusted page). Asking on those two, and only those, makes the agent safer **and** lets it run longer between asks. → Ideas 8, 9, 10, 13.

**R5 — The desktop is also a sensor, and a workspace you can clone.** Everyone frames computer use as acting on the one real desktop. A window can be *watched* for free (no model while waiting), and a desktop with nothing of the person's in it can be handed over whole, the same way a pod is. → Ideas 11, 12.

## 2. Ideas

Each idea: **one sentence** · why non-obvious · what the person sees · seams · riskiest assumption → cheapest kill test · safety · effort.

### Speed

#### 1. «Lavora accanto»: a background-only lane, so the person keeps using the Mac

**One sentence.** A `desktop_do` mode in which every step must take the background path, so the agent works in one window while the person works in another, and person input *elsewhere* is not a take-over.

- **Why non-obvious.** The roadmap optimises how fast the agent drives the shared cursor. This removes the sharing. It is also the one thing a video-plus-real-cursor product structurally cannot copy.
- **What the person sees.** They keep writing in their editor. The menu-bar indicator shows «in background: Numbers». The window being worked on changes by itself; a small marker shows where (idea 15). Clicking *into that window* pauses, as decided.
- **Seams.** The helper already reports `path: "background" | "front"` per step (`desktop-background-windows.md:154-155`). Add `lane: "background"` to `desktop_do`: a step that would need the front path is refused (`not_settable`-style) instead of raising the window. `desktop-person-pause` (slice 4) scopes its pause: person input whose target is not the leased window does not pause a background-lane batch. Pure decision in `desktop-lease.ts`; the per-step check in `desktop.ts`.
- **Riskiest assumption.** Enough real work is reachable by `AXPress` / `AXValue` alone. Electron apps may report success and do nothing (`desktop-background-windows.md:160-163`). **Kill test:** on the second test Mac, run the bench's 12 tasks (`realtime-desktop.md:467-481`) with the front path disabled in a throwaway build; count steps that complete. Under ~50 % → kill, or keep it for native apps only.
- **Safety.** It *narrows* what the agent may do (no synthetic key or pointer events at all, so nothing can land in the person's focused window). The invariant «no input is injected after a person's input until a person says so» (`realtime-desktop.md:398`) holds literally: AX calls on a named element are not injected input. This amends the wording of Q2, so it is the owner's call (see § 4). Kill switches, neverCapture, countdown unchanged.
- **Effort.** M (load-bearing: it touches the pause semantics).

#### 2. Guarded batches: `expect` / `else` in `desktop_do`

**One sentence.** A step may carry the diff it expects and what to do otherwise («after Save, if a sheet "Replace?" appears press Replace; if a sheet "Save" appears fill the name»), so the model pre-commits to the usual forks in one round.

- **Why non-obvious.** Batching removes rounds on straight lines; real GUI work is full of small forks (a dialog, a sheet, a first-run tip), and today each one stops the batch and costs a round (`desktop-act-observe.md:150-155`). The eval forbade speculative *acting* (`realtime-desktop.md:514`); this is not speculation, it is a conditional the model wrote and the host evaluated on facts.
- **What the person sees.** The step list in the ask or the activity row shows the branches indented. Tasks stop «hiccuping» at every save panel.
- **Seams.** `Step` gains `expect?: {added?|changed?|gone?: {role, name?}}` and `else?: Step[]` (depth 1, the total still ≤ `DESKTOP_DO_MAX_STEPS`). The matcher is a pure function over the rows `desktop-tree-diff.ts` already produces. «A new window of the same app» stops being unexpected when a branch names it.
- **Riskiest assumption.** Models write correct guards more often than wrong ones. **Kill test:** from `desktop-trace.jsonl` of bench runs, list every batch that stopped on an unexpected change and ask each model offline, given the tree before, to predict the fork; under ~40 % correct → kill.
- **Safety.** Every step in every branch is validated and shown **before** any act (the D2 rule: a refused batch does nothing). Hard chords, terminals and browsers stay out of batches (OD1). A branch may never contain a risk-class step: that one ends the batch and goes through the gate alone.
- **Effort.** M (contained to tools + the pure matcher).

#### 3. The menu bar as the app's verb table

**One sentence.** Expose an app's menu bar as a flat, searchable list of named commands and let a step invoke one by path (`{do: "menu", path: "File > Export To > PDF…"}`).

- **Why non-obvious.** Agents hunt toolbars and pixels for functions the app already publishes, by name, with a stable hierarchy, in the one part of the UI every Mac app is obliged to have. A menu path is the closest thing a GUI has to an API call: one step instead of three to five, no coordinates, no canvas problem, and the item's own title («Empty Trash…», «Send») is exact input for the risk classifier.
- **What the person sees.** Faster, less «searching» behaviour; asks that read like sentences («File > Export To > PDF…»).
- **Seams.** `desktop_tree` gains `scope: "menu"` (the helper walks the app's `AXMenuBar` instead of the window; `Tree.swift` has no menu code today). A `menu` step resolves the path and presses the item. Same lease, same `targetOf`. Windows: classic menus through UIA; ribbons are ordinary tree nodes already.
- **Riskiest assumption.** Pressing a menu item by AX works without activating the app, and the walk of a big menu bar is fast. **Kill test:** a 30-line Swift probe on the second test Mac against TextEdit, Finder and one Electron app, timed; if it needs activation, the idea survives as a front-path step but loses idea 1.
- **Safety.** The menu bar belongs to the app, so it is inside the per-app grant, never beyond it. Items whose title matches the risk lexicon take the countdown or the ask; the Apple menu and Services are excluded (system-wide effects).
- **Effort.** S–M.

### Learning and memory

#### 4. «Percorsi»: saved programs whose postconditions are the recorded diffs

**One sentence.** When a batch sequence completes a task, the host distils it into a *route* — steps keyed by `(role, name)` plus the tree diff each step produced — stored on the laptop per app; next time the model calls the route by name with arguments and the host replays it with **zero model rounds**, stopping the instant a diff differs from the recorded one.

- **Why non-obvious.** «Macro recording» is old and brittle. What is new is that tentacle already computes, for free, the assertion that makes a macro trustworthy: the diff. A route is self-verifying; an app update that moves a button makes it stop at that step, hand the model the diff, and the fixed sequence replaces the old route. The second half: a **«Riprendi» is a demonstration**. When the person takes over, does the step the agent was fumbling, and resumes, the diff across the pause is exactly the missing step, authored by the person. Store it into the route.
- **What the person sees.** «Esporta fattura in PDF» takes 40 s the first time and 3 s the fifth. `/skills` lists learned routes per app; each can be read, renamed, deleted. After a correction: «imparato: in Numbers, Esporta passa da File > Esporta come».
- **Seams.** Routes are Agent Skills (`docs/feat/skills-core.md`): one Markdown file per route under the laptop's config dir, so discovery, the catalog and hot reload exist. A new acting tool `desktop_route{name, args, window}` compiles to the same step executor as `desktop_do` (reuse, not a second loop — §7). The diff rows come from `desktop-tree-diff.ts`; the across-pause diff from the re-observe slice 4 already does (`realtime-desktop.md:393`).
- **Riskiest assumption.** `(role, name)` paths are stable enough across launches and documents for a route to replay more often than it breaks. **Kill test:** record each bench task once, replay it 10 times from clean snapshots with no model; under ~80 % full replays → routes stay hints for the model (still useful), not an executor.
- **Safety.** A route never widens a grant: every replayed step goes through `targetOf` → `decideDesktopAction` as if the model had sent it, and a risk-class step is never stored as auto-runnable — on replay it takes the countdown or the ask again. Arguments are typed text only; a route cannot name another app. Stored on the laptop / trusted `serve` only, never in a pod. Rows hold roles and names, never values of password fields (the tree never renders them, `desktop-act-observe.md:185`); typed text is stored as a parameter slot, not as content.
- **Effort.** L → split: 4a route file + replay tool (M), 4b distil after success (M), 4c learn from a pause (S, after slice 4).

### The phone

#### 5. «Questo qui»: a tap on the live video is a pointer for the agent

**One sentence.** While watching the live window on the phone, the person taps (or circles) a spot; the host resolves it to the accessibility node under that point and delivers it to the session as a steer: «the person pointed at node 12 · AXButton "Esporta"».

- **Why non-obvious.** The phone was designed as viewer and approver. It is also the best pointing device in the house, and the live stream is already in the right coordinate space. Correcting an agent from the sofa becomes one tap instead of a typed paragraph describing a button.
- **What the person sees.** A tap leaves a ring on the video; the timeline shows «hai indicato: Esporta (pulsante)»; the agent replies or acts on it. Long-press = «non questo».
- **Seams.** The phone page already knows the decoded video size (`live-video-hd.md:33`, `apps/mobile/src/desktop-live-page.ts:154-156`). A new **device-only** method `session/desktop_point{x, y}` (same class as `session/desktop_live_start`, `packages/protocol/src/methods.ts:477`) → the helper's element-at-point hit test (new op) scoped to the leased window → the existing steer / enqueue path. No new update kind: the steer is text. The model still never sees the stream.
- **Riskiest assumption.** Tap accuracy on a scaled video hits the intended node. **Kill test:** on a simulator with a recorded stream, tap 30 labelled targets at the phone's width; under ~85 % → add a «snap to nearest actionable node» with a confirm ring.
- **Safety.** The pointer comes from a paired device over the person's channel, so it is the person's input, not model- or pod-originated. The resolved node is described by the host (role + name), inside the lease, never in a neverCapture window. A point is a reference, not an approval: acting on it still passes the gate.
- **Effort.** M.

#### 6. The phone as the presence key for whole-PC mode

**One sentence.** «The person is at the Mac» is proved by the paired phone being unlocked and near (and optionally by a glance at the live view), not by recent keyboard input; when the phone leaves, the mode drops to per-app by itself.

- **Why non-obvious.** Q7 leaves «at the Mac» to the planner, suggesting recent local input (`realtime-desktop.md:545`). But Q2 says local input *pauses* the agent. So the natural presence signal and the pause signal are the same event: a person who is present and happily watching generates no signal at all, and whole-PC would silently expire or, worse, be kept alive only by interrupting. Presence needs a channel that is not input.
- **What the person sees.** Nothing while they sit there. Walk away with the phone: the indicator changes shape to «per-app» and the next new app asks on the phone, as in remote mode.
- **Seams.** The app already keeps a relay connection and background modes (Live Activities, `docs/feat/mobile-live-activity.md`); proximity can be the LAN path being direct plus a BLE advertisement, which the sensors work already scans for (`docs/feat/mobile-sensors.md`, `packages/core/src/sensors/`). A device-only heartbeat feeds one pure `presence.ts` fold whose output is the `mode` input of the decided `desktop-whole-pc` slice.
- **Riskiest assumption.** iOS lets the app assert «near and unlocked» reliably enough in the background. **Kill test:** a spike on the owner's phone logging the heartbeat for a day against a hand-kept diary of «at desk / away»; any false «present» while away → kill (false «away» is harmless).
- **Safety.** One direction only: the signal can keep or **drop** whole-PC, never grant it (the one consent stays a person's explicit act). Loss of signal = away. A stolen unlocked phone is already inside today's trust model for approvals.
- **Effort.** M.

### Voice

#### 7. «Di' la parola che vedi»: voice approval bound to the screen

**One sentence.** A simple ask shows a short random word next to it (on the Mac chip and on the phone); saying *that word* approves it; the word is never spoken by tentacle.

- **Why non-obvious.** Q4 allows voice approval of simple asks and demands that replayed or background audio be designed out (`realtime-desktop.md:533`). The usual answers (speaker verification, «only in an active voice turn», a read-back) are heavy or leaky: a read-back puts «sì» into the room, and an echoed or overheard «sì» is the exact failure. A word that exists only on the screen proves two things at once — a live human is speaking *and* is looking at the ask — and a video playing in the background cannot know it.
- **What the person sees.** «Consenti a tentacle di usare Anteprima? — di' **ginepro**». They say «ginepro». Anything else, including «sì», does nothing.
- **Seams.** `packages/core/src/voice/ask-speech.ts` already turns an ask into speech; add the challenge to the ask's *view* (client-side, per ask, from the client's own randomness; nothing on the wire but the ordinary `resolve_permission`). The match is a pure function on the transcript in `packages/core/src/voice/`. Danger options are excluded by construction (generic-ask: no binding, `realtime-desktop.md:163-166`).
- **Riskiest assumption.** On-device recognition returns an uncommon word reliably. **Kill test:** the Mac voice helper's `trace` mode on 50 words from a curated Italian/English list, three speakers; pick the list from the ≥ 98 % words, or kill.
- **Safety.** Strictly narrower than the decided Q4 (fewer ways to approve by voice). The single broker is untouched: the voice edge only produces the same answer a tap would.
- **Effort.** S (after voice-conversation C4).

### Trust that buys autonomy

#### 8. Provenance of identifiers: taint the bytes, not the turn

**One sentence.** Before an act, the host extracts the *identifiers* in it — recipient addresses, URLs and hosts, shell-like strings, long numbers, file paths outside the project — and checks where each first appeared: in the person's own words this session, or only in untrusted content; only the second case is escalated, and the ask names the source.

- **Why non-obvious.** Turn taint (`desktop-browser.md:244-252`) is sound but blunt: read one web page and every risky act in the turn loses its countdown, so the agent that researches-then-acts (the common case) is the one that asks the most. The sharper observation: **an injection must smuggle a payload that survives verbatim** — the address to exfiltrate to, the URL, the command, the IBAN. Paraphrase does not help the attacker for those. A deterministic substring check on identifiers catches the payload itself, and lets every act whose identifiers the person supplied run with the normal countdown even in a turn that read the web.
- **What the person sees.** Fewer asks after reading pages. When one comes it explains itself: «l'indirizzo *x@…* viene dalla pagina *example.org*, non da te. Inviare?»
- **Seams.** One pure module (`packages/core/src/provenance.ts`): fold over the session's messages → two sets (person-authored tokens; untrusted-result tokens, recognised by the frames both stacks already prepend, `desktop.ts:194`, `packages/browser/src/net-view.ts:21`). It is an *input* to the one policy module the browser eval proposes (`desktop-browser.md:319`), alongside turn taint, not a replacement.
- **Riskiest assumption.** Attacks that matter need a verbatim identifier, and the extractor's recall on them is high. **Kill test:** take the public injection corpora the browser eval cites plus the bench's task 12; count attacks whose harmful act contains no token from the page. Each one found is a class that must stay under plain turn taint.
- **Safety.** It is used to *relax turn taint only for acts whose every identifier is person-authored*, and to *tighten* everywhere else (an untrusted identifier in a risky act is a hard ask even in an otherwise clean-looking turn, e.g. content read in a previous turn). Terminals and IDEs stay asked every time regardless (`desktop-lease.ts` rule 5b). Laptop-side and deterministic: no model call, nothing a pod can influence.
- **Effort.** M (load-bearing; fresh review).

#### 9. «Piano di volo»: approve a contract, not an app and not each click

**One sentence.** For remote or unattended work the agent proposes a bounded plan — the apps, the *kinds* of elements it will act on, the risk classes it will hit, a step and time budget — the person approves it once on the phone, and the host then runs anything inside the contract without asking and stops at the first step outside it.

- **Why non-obvious.** Today's units of consent are «this action» and «this app for the session». The first is too small to walk away from; the second is too big to give from a train. A contract sits between them and is the only unit that fits how a person actually delegates («rinomina le 40 fatture, non toccare altro»). It makes remote mode *more* autonomous than per-app asks while granting *less* than an app lease.
- **What the person sees.** One card on the phone: «Finder + Anteprima · rinomina e sposta file in ~/Fatture · nessun invio, nessuna eliminazione · max 120 passi / 15 min». Then a Live Activity with a step counter, and one notification at the end or at the first out-of-contract step.
- **Seams.** A new ask shape on the existing `desktop_action` kind (owner-only, `packages/core/src/permission.ts:254`) carrying the contract; approval stores it in the lease store beside the session grants (in memory, never persisted, `desktop-lease.ts:141-145`). `decideDesktopAction` gains one rule: an action matching the live contract → `run`. Budgets reuse the lease clock (`LEASE_CAP_MINUTES`, `desktop-lease.ts:38`).
- **Riskiest assumption.** A contract can be both readable in one phone card and tight enough to mean something. **Kill test:** write the contracts by hand for the bench's 12 tasks; show them to the owner with the task hidden; if he cannot tell what will happen, or two tasks need a contract as wide as «the whole app», kill.
- **Safety.** The contract is checked by the host against facts (app, role, name, class), not against the model's description of its step. The risk classes are host-assigned; a class the contract does not list always asks. It is per session, dies with the lease, and is never remembered across sessions — so it is not a lasting approval. A scheduled or wake turn still cannot *open* one (`hosted-session.ts:5201-5208`): a person approves it from a device.
- **Effort.** M–L (load-bearing).

#### 10. «L'ultimo clic è tuo»: the person's own click is the approval

**One sentence.** For an act that would need a full danger ask (pay, send in a tainted turn, anything hard), the agent prepares everything, marks the final control, and waits; the person presses the real button themselves — at the Mac, or by tapping it on the phone's live view (idea 5) — and the host sees the press in the tree diff and continues.

- **Why non-obvious.** Every design assumes the agent performs the dangerous act and the question is how to authorise it. Turn it round: for the irreversible 1 %, the agent does the 99 % of preparation and never performs the act at all. There is no approval UI to phish, mis-hear or auto-answer, because the approval *is* the act, performed by the person on the real control showing the real amount.
- **What the person sees.** The form is filled; the mascot rests beside «Paga 42,00 €» (idea 15); the chip says «premi tu per confermare». They click. The agent carries on («pagamento inviato, scarico la ricevuta»).
- **Seams.** It composes decided pieces: a person's click is a pause (slice 4); the re-observe after it yields a diff; a pure matcher recognises «the awaited control was pressed» and treats that one event as the «Riprendi» for this wait (the one amendment to Q2, to be asked when this is planned). The waiting state is an ordinary pending ask through the single broker, with a `Salta` option, so a client without the feature still sees a normal ask.
- **Riskiest assumption.** The host can tell the person's press of *that* control from any other click. **Kill test:** in the tree before/after a manual press on 10 app dialogs (bench Mac), does the diff identify the control every time? Where it cannot, fall back to the normal danger ask.
- **Safety.** The strongest in this doc: the agent holds no token while waiting (the pause dropped it), so nothing can be injected; a web page cannot click for the person. On the phone the tap is a device-only RPC and the helper performs a real press on the node under it, after showing its role and name for confirmation. Not a replacement for the Q3 countdown under auto-accept; it replaces the *full ask* where one is still required.
- **Effort.** M (after slices 4 and 5 and idea 5 for the phone half).

#### 11. A disposable desktop: a VM is to GUI work what a pod is to code

**One sentence.** `tentacle run --desktop` starts a macOS or Windows VM with the helper inside, and the agent gets whole-machine control there with no asks at all — because nothing of the person's is in it — including from sub-agents, in parallel.

- **Why non-obvious.** The desktop tools are barred from pods and sub-agents because the desktop is *the person's* (`realtime-desktop.md:278`). That reason does not apply to a machine that has no accounts, no keychain and no files but the ones copied in. The bench already needs exactly this VM (`realtime-desktop.md:461-465`); promoting it from test rig to product gives tentacle's actual users — developers — something no consumer agent offers: «build my app, open it in a clean Mac, click through the onboarding, tell me what breaks», or «try it on Windows» from a Mac.
- **What the person sees.** A session badge «desktop: VM». The phone shows the VM's screen live (it is not their desktop, so whole-screen is fine). No countdowns, no pauses: their own mouse is elsewhere.
- **Seams.** `DesktopBackend` is one method, `call(op, args, signal)` (`desktop.ts:202-204`): the VM helper is the same binary behind a `DuplexChannel` instead of stdio — a new transport plus lifecycle, exactly the §7 shape. The lease decision gets one context bit, `sandbox: true`, set by the **laptop** from what it launched (never claimed by the remote end). Lifecycle follows `EngineHost` (kept by default, `--rm`).
- **Riskiest assumption.** A macOS guest with baked Screen Recording + Accessibility grants boots from a snapshot fast enough to feel like `run` (and within Apple's limit on concurrent macOS guests). **Kill test:** the bench VM work measures it for free: snapshot → helper `probe` OK under ~30 s, or the idea is «Windows and Linux guests only».
- **Safety.** §7 «a pod is not trusted» applies unchanged and is the point: the VM is a workspace; the model key, the broker and history stay on the laptop; what comes out of it (tree text, frames) is untrusted content and taints like a web page. The laptop pushes in only files the person attached; the VM can request nothing. Frames from a VM are still not persisted.
- **Effort.** L → split (transport · lifecycle · sandbox bit · sub-agent offer).

### Beyond acting

#### 12. «Sentinelle»: a window watched for free, a session woken on a fact

**One sentence.** The agent (or the person) sets a watcher on a window — «when the progress bar is gone», «when a row containing *Fallito* appears», «when this value changes» — the host checks the predicate against tree diffs with no model running, and wakes the session only when it fires.

- **Why non-obvious.** Computer use is framed as acting. The cheapest, safest and most frequent desktop need is *waiting*: a render, an export, an upload, a build in a GUI tool, a reply in a chat app. Today that is either a person watching or a model polling screenshots. Tentacle is the only stack that has all three parts: a pixel-free change signal, a daemon that wakes its own session (`docs/feat/serve-autowake.md`, `packages/core/src/auto-wake.ts`), and a phone to notify.
- **What the person sees.** «Ti avviso quando Final Cut ha finito.» Forty minutes later the phone buzzes: «Esportazione completata (41 min). Carico il file?» While waiting, the activity panel shows one row with the predicate, cancellable.
- **Seams.** A new tool `desktop_watch{window, when, timeoutMin}` whose op is `observe` (a lease can cover it, `desktop-lease.ts:67-72`). The host polls `readTree` at a low rate (or, later, the `AXObserver` events of slice 6b) and runs the same pure matcher as idea 2. Firing reuses the scheduled-fire path (`packages/core/src/scheduled-fire.ts`, `docs/feat/cron-tool.md`), so the wake is a normal turn with a visible row.
- **Riskiest assumption.** A low-rate tree walk of a busy app is cheap enough to leave running for an hour. **Kill test:** `TENTACLE_DESKTOP_TRACE=1`, one `helper:tree` every 5 s for 10 min against three apps on the bench Mac; p95 and helper CPU in `desktop-trace.jsonl`. Over ~3 % CPU → events only (wait for 6b).
- **Safety.** Observe-only, one window, inside its grant; neverCapture windows cannot be watched. The fired text is on-screen content → framed as untrusted and tainting. A wake turn is not the person's own, so auto-accept lends nothing in it (`hosted-session.ts:5201-5208`): any act it wants is asked on the phone. This is the property that makes «unattended» honest.
- **Effort.** M.

#### 13. «Scontrino»: a receipt of facts instead of a recording

**One sentence.** Every desktop task ends with a short, host-written receipt — per app, what changed, stated from the tree diffs and from the app's own Edit ▸ Undo title («Annulla Spostamento di 3 elementi») — with what is still undoable marked as such.

- **Why non-obvious.** After an agent used your computer you want to know what it did; the obvious answer is a recording, which Q6 rules out (frames are not kept). The diffs are a better record than video: exact, searchable, tiny, and free of everything else that was on screen. And the Undo menu title is a sentence *the app itself* wrote about the last effect — ground truth the model cannot embellish.
- **What the person sees.** On the phone, at turn end: «Finder: 40 file rinominati, 40 spostati in Fatture/2026 (annullabile) · Mail: 1 bozza creata, niente inviato · 2 conti alla rovescia, 0 annullati».
- **Seams.** A pure fold over the turn's step results (`did N of M steps`, diff rows, `path`) in `packages/tools/`; the Undo title is one menu read (idea 3's walk). Delivered as an ordinary display artifact at turn end (`docs/feat/model-artifacts.md`), so it persists as conversation text, not as frames.
- **Riskiest assumption.** The receipt stays short and true on a long task. **Kill test:** generate it offline from the bench runs' traces; the owner reads 5 and marks any line that is wrong or noise.
- **Safety.** It is written by the host from facts, so a hijacked model cannot make it lie about what was done. It never contains values of password fields (never rendered) and it elides typed text to a count by default. It is also the natural audit input for 13b.
- **Effort.** S–M.

##### 13b. Reversibility as a risk input (a rider on 13, not an idea of its own)

**One sentence.** After a step, the host checks whether the app now offers an Undo for it; a class of acts that has proved undoable in this app may run without a countdown, and an act after which Undo is *absent* is flagged in the receipt and raises the level of the next one like it.

- **Why non-obvious.** The lexicon decides risk before the act from a word. Reversibility is what the person actually cares about, and apps publish it for free. It turns «elimina» from one scary verb into two honest cases: «move to Trash» (undoable — why count down?) and «elimina definitivamente» (not).
- **What the person sees.** Fewer countdowns on harmless things; the countdown chip says why when it appears: «non annullabile».
- **Seams.** Input to the pure classifier of `desktop-risk-gate` (slice 5, `realtime-desktop.md:411-420`): evidence can *lower* a non-send class one level only for app + role + name triples already seen undone-able this session; send / publish / pay are never lowered (nothing un-sends).
- **Riskiest assumption.** The Undo item is a reliable signal across apps. **Kill test:** the 30-line probe of idea 3, extended: after 10 known-reversible and 10 known-irreversible acts in 4 apps, does «Undo enabled + title changed» classify them? Any irreversible act reported undoable → kill the lowering, keep the receipt line.
- **Safety.** It changes a decided rule (Q3: every risky action counts down), so it is a proposal to the owner, not a slice; the conservative half (flagging non-undoable acts, never lowering) needs no decision.
- **Effort.** S (on top of slice 5 and idea 3).

### Delight

#### 14. A whispered commentary you can interrupt with a syllable

**One sentence.** In voice mode during desktop work the agent says one short templated line per *intent*, not per click («apro l'ultima fattura… la esporto in PDF…»), and the 3 s countdown is spoken as the line itself («invio a Marco… adesso»), so cancelling is just making a sound before «adesso».

- **Why non-obvious.** The countdown was designed as a visual chip. For a person looking at something else — the whole point of delegating — sound is the only channel that reaches them, and barge-in is already the pause signal (`realtime-desktop.md:400-405`). No new mechanism: the spoken line *is* the countdown.
- **What the person sees / hears.** A calm, sparse voice, like a colleague muttering while working beside you. A «no» or «aspetta» in the gap pauses.
- **Seams.** `packages/core/src/voice/narration.ts` already narrates a tool call as one templated line with a minimum gap; feed it the batch's intent and the risk gate's countdown state. Speech onset → pause is the decided 4.2.
- **Riskiest assumption.** It is pleasant rather than maddening after ten minutes. **Kill test:** the owner listens to a recorded 5-minute session at three verbosity levels and keeps one, or none.
- **Safety.** Voice only cancels or pauses here (fail-safe). The visual chip and Esc remain the authority (`realtime-desktop.md:434`); a muted Mac loses nothing.
- **Effort.** S (after voice-conversation C4 and slice 5).

#### 15. The mascot is where the agent is

**One sentence.** Because background actions have no cursor, the helper draws the 9×9 octopus (the owner's `art/mascot.svg`, unchanged) beside the element being acted on: it taps on a press, «types» on a fill, holds the button with a shrinking ring during a countdown, sleeps on a pause, and waits next to the control in idea 10.

- **Why non-obvious.** It looks like decoration and is actually the missing half of idea 1: an agent that works without the pointer is *invisible*, which is unnerving and makes the indicator's promise («you can always see what it is doing») weaker than it was with a moving cursor. One small, recognisable shape restores legibility and gives the product a face that no competitor's grey cursor has.
- **What the person sees.** A small octopus hopping between fields in the background window. Meaning is carried by pose and shape, never by colour alone.
- **Seams.** A click-through, non-activating overlay window in the helper (none exists today), positioned from the node bounds the step already carries (`desktop-background-windows.md:137-139`); the same overlay is what the decided countdown «chip at the target» needs (`realtime-desktop.md:438`), so it is built once. The helper's own window is already excluded from listings (`native/desktop-mac/Sources/TentacleDesktop/Windows.swift:29`); it must also be excluded from shots and from the live stream filter.
- **Riskiest assumption.** An always-on-top overlay never steals focus, never intercepts a click and never appears in a capture. **Kill test:** a scratch overlay on the bench Mac + one `desktop_shot` and one live stream: any pixel of it in either, or any focus change → fix before anything else, or kill.
- **Safety.** Purely presentation, drawn by the trusted helper from host facts; the model cannot place it or draw with it (unlike Skydive's model-drawn overlays, which are a spoofing surface).
- **Effort.** S–M.

## 3. Ranking

### Top 3 to build next

1. **Idea 1 «Lavora accanto» (with 15 as its visible half).** It is the only item here that changes what the product *is* against Skydive: not «as fast as them», but «it does not take your computer away». The expensive parts are merged; what remains is a refusal rule, a scoped pause and an overlay the countdown needs anyway. Its kill test is one afternoon on the bench Mac and decides a lot.
2. **Idea 4 «Percorsi» (starting with 4a + 2, the guarded batch).** Compounding value: every task done makes the next one faster, on any model, and most of all on the local one, where rounds are cheap but grounding is weak. It turns the tree diff from an optimisation into an asset the person owns. The replay-rate test rides the bench that slice 2 builds.
3. **Idea 8 provenance of identifiers.** The whole-PC + browser combination is where the product is most exposed (`desktop-browser.md:237-241`) and turn taint, alone, will make the agent ask most exactly when it is most useful. This is a pure module with an offline kill test, and it should be designed *with* `turn-taint`, not after it.

**Next in line:** 12 «Sentinelle» (small, unique, safe, and it gives schedules a reason to touch the desktop) and 10 «L'ultimo clic è tuo» (the cleanest answer to payments this roadmap has).

### Ideas I'd kill (including ones I considered and left out)

- **13b's lowering half.** Trusting an Undo menu to *remove* a countdown fails silently the day one app lies. Keep only the receipt line.
- **Idea 11 for macOS guests as a product**, if the snapshot test is slow: keep it as the bench rig and ship the idea for Windows / Linux guests, where it also answers «test my app on Windows».
- **The countdown on the Dynamic Island.** Tempting, but 3 s is shorter than push delivery is reliable; a cancel that arrives late is worse than no cancel. The phone stays a cancel surface only while the app is open.
- **A hidden second macOS user or a virtual display for the agent.** It would give idea 1 for every app, but it leans on private or fragile OS behaviour and puts the person's logged-in apps where they cannot see them. Idea 15 exists precisely because invisible work is the wrong direction.
- **AppleScript / Apple Events as a fast lane inside the gate.** Powerful and fast, and exactly why `DESKTOP_GUI_ONLY` forbids it in the shell (`desktop.ts:179-180`): one verb can be `do shell script`. The menu bar (idea 3) gets most of the speed with a surface the person can read.
- **Showing the phone's live stream to the model to «save a capture».** It merges the person's plane with the model's, against a standing decision (`desktop-live-video.md:472-475`).
- **Learning routes from watching the person work unprompted.** A recorder that is always on is a keylogger with good intentions. Learning happens only inside a lease, from the agent's own steps and from a pause the person chose (idea 4).

## 4. Owner question

**Una sola domanda, la più importante:**

«Oggi abbiamo deciso che se tocchi mouse o tastiera mentre tentacle lavora, tentacle va in pausa finché non premi "Riprendi". Ma ora tentacle sa agire su una finestra in secondo piano senza usare il tuo mouse né la tua tastiera. Vuoi una modalità "lavora accanto a me": tentacle continua nella sua finestra mentre tu usi il Mac per altro, e va in pausa solo se tocchi *quella* finestra (o premi la scorciatoia di stop)? In questa modalità non può mai muovere il puntatore né scrivere con la tastiera: se un passo lo richiede, si ferma e te lo dice.»

**Recommendation: Sì**, as an explicit mode with its own indicator, after one afternoon of measurement on the second test Mac (the share of bench steps that complete in the background). It is the clearest thing tentacle can do that Skydive cannot, and it restricts the agent rather than loosening it.

## Implementation

*(empty: an eval)*

## Execution

*(empty: an eval)*

## Review

*— claude-fable-5-2, 2026-12-16*

**Verdict:** ideas for the owner to pick from; nothing here is approved or queued.

- **What holds:** every seam named was read in the source or in a merged task doc on 2026-12-16 and is cited. Each idea states which decided rule it keeps and, where it would change one (1 and 10 touch Q2's wording; 13b touches Q3), says so instead of working around it.
- **What does not hold yet:** no kill test was run. The OS-behaviour assumptions (AX press on a menu item or a background window in Electron apps, overlay exclusion from capture, iOS background presence, macOS guest boot time) are unverified and are each idea's first step. Line numbers in docs that cite older code (`realtime-desktop.md` §1.3) have drifted since `desktop-act-observe` merged; this doc cites current lines where it relies on code.
- **Not done on purpose:** no mockups (memory rule: ≥ 2 variants per UI choice — owed for ideas 5, 9, 10, 15 before any of them is planned), no TODO entry, no commit.

**Owner decision (2026-12-17):** all 15 ideas are recorded and parked; none is queued. Work continues on the per-app roadmap of `docs/eval/realtime-desktop.md` (next: slice 4, person pause). The orchestrator's suggested order, if any is reopened: 4 «Percorsi», 12 «Sentinelle», 10 «L'ultimo clic è tuo»; idea 1 only if the owner turns out to use the Mac while tentacle works.
