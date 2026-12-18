# fix/desktop-sheet-dialog — A click inside a sheet lands, and a delete/discard choice is asked

> **Status:** implementation APPROVED (2026-12-18, owner's delegation) · step 0 and slice 1 DONE (2026-12-18) · D4 rewritten without words (owner, provisional) · Windows DONE · live check on the second Mac PASSED (2026-12-18) · round 4 fixed, waiting for its re-review
> **Branch:** `fix/desktop-sheet-dialog`
> **Type:** fix · **Size:** L (TODO said M: both native helpers change) · **Blast:** load-bearing (the desktop ask path, auto-accept semantics, the helper wire) · **Suited:** Opus exec + mandatory fresh-context Review
> **Changelog:** `changelog.d/desktop-sheet-dialog.fixed.md` (the click) and `changelog.d/desktop-sheet-dialog.changed.md` (the ask)

## Context

*— claude-opus-5-5, 2026-12-18*

Owner, 2026-12-18: «ok e ok che tentacle chieda ma in automode deve andare da solo».

Live, on a daemon built from `06e2c7ef8`: «Chiudi textedit» → `cmd+q` on window 972 → TextEdit's sheet
«Do you want to keep this new document "Untitled.rtf"?» (Delete · Cancel · Save) → a click on Delete at
(158,367) in window 972 fails every time with `not_focused` after 561 ms → the model presses escape, then
`cmd+q` again. The loop cost 51 tool calls, 21 of them errors. The model was also about to choose Delete
without anyone being asked.

These facts come from the task brief. The planner could not open the session log (the read needed an
approval), so step 0 re-reads it.

Two defects:

1. **The click is refused.** A sheet is a window of its own in the window server, but the helper accepts
   only the leased window's number, at two gates.
2. **Nothing asks before a destructive choice.** A click inside a lent window runs unasked, whatever it hits.

### Repro

**Part 1: confirmed by reading the code, not reproduced live.** The second Mac was not reachable from this
session (ssh needed an approval), and window tests never run on the owner's main Mac. The same refusal hit
a window-free check of the two gates (`.tentacle/tmp/desktop-sheet-dialog/run.sh` + `gates.swift`), so it
has **never run** either. What the code says, for leased window 972 and its sheet S (S ≠ 972):

| gate | `06e2c7ef8` | this branch (`6c5dcd668`) |
|---|---|---|
| focus: `focused == window` (`Windows.swift:195`), polled for 500 ms after one raise (`Input.swift:81-115`) | S ≠ 972 → `not_focused`. Matches the live 561 ms | Same. `resolveFocus` (`Windows.swift:64`) only adds a fallback when the app names no focused window |
| hit test | first frame at the point is S → `covered` | `uncovered` wants `receiver == window` (`Control.swift:327`); the receiver is S → `covered` |

So `fix/desktop-finder-input` does not fix it: even if the focus gate passed, the second gate refuses.

**Part 2: reproduced** on this branch, 2026-12-18, with `bun .tentacle/tmp/desktop-sheet-dialog/repro.ts`:

```ts
import { decideDesktopAction, grantLease } from "@tentacle/core";
const window = { app: "TextEdit", id: "972", title: "Untitled.rtf" };
const base = { sessionId: "s1", turnId: "t1", now: 1_000, neverCapture: [] };
const first = decideDesktopAction(null, { op: "mouse", window }, base);
const lease = grantLease(first, { op: "mouse", window }, base);
console.log("no lease, click:", JSON.stringify(first));
console.log("live lease, click on Delete:", JSON.stringify(decideDesktopAction(lease, { op: "mouse", window }, base)));
console.log("auto + app allowed, click on Delete:", JSON.stringify(
  decideDesktopAction(null, { op: "mouse", window }, { ...base, auto: true, grants: { apps: ["TextEdit"] } })));
```

```
no lease, click: {"verdict":"ask","hard":false,"reason":"no control lease on this window","grants":true}
live lease, click on Delete: {"verdict":"run"}
auto + app allowed, click on Delete: {"verdict":"grant"}
```

Under a lease the click on Delete runs unasked. The decision has no notion of what the click hits.

## Implementation

*— claude-opus-5-5, 2026-12-18*

**APPROVED** (owner's delegation). No choice below weakens an AGENTS §7 trust rule: every ask goes through
the session's one broker, and the rule only adds asks.

### Load-bearing assumption

**Only the helper, at the moment it acts, knows which button an input presses, and every input goes
through one function in it.** So the helper must refuse first, and the tool layer decides.

- Every click, key and text enters the Mac helper at `inputResult` (`main.swift:387`): the background press
  (`:433`), then the front path (`:443` and the posts after it). On Windows it is the `Input` arm of
  `wire.rs` (press `:292`, hit test `:323`).
- The four callers are all in `desktop.ts` (`:2114`, `:2173`, `:2248`, `:2633`) and all use `act` (`:1691`).
- A tool-layer check alone can be bypassed: for `at` the tool holds only pixels (`locate`, `desktop.ts:1856`),
  and for `keys` it holds only the chord.

**For part 1** (measured in step 0): while a sheet is up, the app's `AXFocusedWindow` is the `AXSheet`, and
its `AXParent` chain leads through sheets only to the leased window. The sheet always has a window number of
its own, but that number is **not** always the window that receives the click (see D1).

### Preconditions

- **P1.** The tree walk starts at the window's element and follows `AXChildren` (`Tree.swift:123`), so a
  sheet's buttons should already be in `desktop_tree`, and a click by `node` presses them in the background
  before either gate. Part 2 must cover that path too.
- **P2.** `ctx.auto` means the session's live auto-accept AND a turn the person started
  (`desktopAuto`, `hosted-session.ts:5202`), and no person's stop in this turn (`decisionCtx`,
  `desktop.ts:671`). An external caller's turn never has it.
- **P3.** `autoApproves` never answers a `desktop_action` (`permission.ts:616`), so an ask that is raised
  reaches a person. `standardOptions` offers only «Allow once» and deny when the ask carries neither
  `desktopLease` nor `desktopSession` (`ask-choices.ts:162`). The generic ask needs no change.
- **P4.** `act` disarms a one-shot token in its `finally` (`desktop.ts:1719`), so a second send needs a new one.
- **P5.** A person who answers in the terminal touches the keyboard, which can stop or pause the armed
  token. So an approved choice is always sent on a fresh one-shot, as hard chords already are
  (`armFor`, `desktop.ts:1601`).
- **P6.** `delete` is already in `ESCALATE_AFTER_WEB` (`turn-taint.ts`, owner 2026-12-17). It stays there; since
  OD2 = B a dialog's button consults it only with auto mode off.
- **P7.** Both helpers and the tool must speak the same number or the tools are not offered
  (`desktop-wire.ts:29`, `:724`; `Protocol.swift:18`; `lib.rs:51`, `protocol.rs:15`).

### Design

**D1 — a window includes its sheets (Mac).** *Rewritten after step 0, approved by the orchestrator 2026-12-18.* The first version
matched window NUMBERS (the AX number, else a row with the same frame). That holds for TextEdit's save sheet,
but not for an `NSAlert` sheet: there the AX number is an off-screen window (822), the click goes to another
one (823), and the frames differ (260×164 against 410×314). So the rule reads the AX chain, not numbers.

New pure `sheetBelongs(element, window)`: go up `AXParent` from the element to the first `AXSheet`, then
through sheets only; true when the next element is the leased window.
- **Focus gate** (`keyboardReaches`): also passes when the window's app (or its host) is frontmost and its
  `AXFocusedWindow` is a sheet for which `sheetBelongs` is true.
- **Hit test** (`uncovered`): a receiver that is not the leased window passes only if BOTH hold: its row is
  on screen, layer 0, of the same process (or a service whose host is that process); and the AX element at
  that point satisfies `sheetBelongs`.
- Both are read only when the plain check fails, so an ordinary click costs nothing more.
- Still refused: another app's window or a banner (wrong process), and an unrelated window of the same app,
  even over the sheet (step 0: the AX element there is that window, with no sheet above it).

**D2 — app-modal dialogs (Mac): out of slice 1.** Step 0: a modal `NSAlert` is on layer 8, its AX number again
differs from its on-screen one, `windows` does not list the on-screen one, and a click on it through the
document window is `covered`. Accepting layer 8, as first planned, would list a window that has no AX element,
so the tree and `node` would still fail. *Recommended:* a follow-up task that lists the alert by its AX number.

**D3 — the helper refuses a dialog choice it was not told about.** Right before each press or post, the
helper computes which buttons the input would press. `nil` means no dialog is involved, and it proceeds as today.

| input | inside a dialog, it presses |
|---|---|
| `click` / `double` (`at` or `node`), and a `drag` from its start | the button at that point or node, if any |
| `enter`, or text with a newline | the default button (Mac; in a save sheet's text field, `OKButton`) / the focused or default button (Windows) |
| `space`, or text typed while a button has focus | the focused button |
| a chord with cmd/ctrl/alt; on Windows also a letter outside a text field (mnemonics) | any button of the dialog |
| `esc`, tab, arrows, other text, `move`, `right`, `scroll` | nothing |

- «Inside a dialog» on the Mac: an ancestor with role `AXSheet` or subrole `AXApplicationDialog` /
  `AXApplicationAlertDialog`, or a window that is `AXModal` or has subrole `AXDialog` / `AXSystemDialog`.
  On Windows: an ancestor with UIA `IsDialog`, a modal `WindowPattern`, or class `#32770`.
- If the dialog is known but the button cannot be read, the answer is every button of the dialog. An empty
  list means «unreadable».
- The refusal and the request carry ONE shape, `DesktopDialogNamed` (`desktop-wire.ts`), for both systems:
  `{ dialog, buttons, presses: [{ label, id, default, cancel }] }`.
  - `dialog`: the dialog's own identifier (Mac `AXIdentifier`: `save-panel`, `open-panel`), else `""`.
  - `buttons`: how many buttons the dialog has (not how many the input may press); 0 when that is not known.
  - `id`: Mac `AXIdentifier`, Windows `AutomationId`. `default` / `cancel`: the dialog's own such button.
- If the request does not carry an `input.choice` equal to what the helper finds (all the facts; only the order
  of `presses` is free), it refuses with the new code `dialog_choice` and does nothing more. The error body's
  `choice` adds `text` (the dialog's static text, only shown) and `done`: how many chords of a `keys` request were
  already posted, because `postChords` checks before EACH chord.
- **The helper judges nothing.** It reports facts, and the rule lives in one TS module for both systems.
- The helper protocol goes 3 → 4 on all three ends. An older helper is then not offered at all, instead of
  silently skipping the rule. The daemon's `PROTOCOL_VERSION` does not move, so no `protocol.d/` note.

**D4 — which button is asked (core, pure): `desktop-dialog.ts`, `asksBeforePressing(choice)`.** *Rewritten
2026-12-18.* The first version was a word list in six languages, and the owner's rule is: no words of any
language. **Owner, 2026-12-18, PROVISIONAL:** «per ora ok, poi con l'utilizzo capirò se è la scelta corretta».
1. **File panel** (`save-panel`, `open-panel`): only the button whose `id` is `DontSaveButton`.
2. **Any other dialog:** every button that is not its Cancel button, the default one included.
3. **A dialog with a single button:** never.
4. **Auto mode:** no ask (D5).

Nothing readable (`presses` empty) is asked. A title and the dialog's text are only shown to the person.

**D5 — the decision (core): `decideDialogChoice(choice, ctx)`** in `desktop-lease.ts`, beside `afterWeb`:
1. `!asksBeforePressing(choice)` → run.
2. `ctx.auto` → run, in a turn that read the web too (OD2 = B). This is the owner's «in automode deve andare da solo».
3. The turn has read the web → `afterWeb("delete", …)`: ask, naming the source.
4. Otherwise ask: `hard: true`, `grants: false`, no `remember`. No lease or session grant covers it.

It is a separate function, not a rule of `decideDesktopAction`, so its `run` can never stand in for the
first decision (never-capture, browser, terminal, first contact), which has already passed.

**D6 — the tool: `sendInput` wraps `act` for all four callers.** On `dialog_choice` it re-reads `decisionCtx`
(the auto-accept switch may have moved), then:
- **run** → sends again with `choice`, on the same token if it is a lease, else on a new one-shot;
- **ask** → the existing `gate`, with `DesktopAction.choice` set. If approved, sends again with `choice` on a
  fresh one-shot. If declined, returns the refusal, and nothing is pressed.
- A `keys` request resumes after `done` chords.
- **One round only.** A second `dialog_choice` means the dialog changed meanwhile: error «the dialog changed —
  nothing more was done, look again». An approval for «Cancel» can therefore never press «Delete».

`desktop_do`: run continues the batch. An ask stops it before that step with «step n presses “Delete” in a
dialog: do it alone with desktop_mouse», the same pattern as `DO_CHORD_ALONE` (`:2308`).

**D7 — what the person sees.** `desktopAskRequest` with a `choice`: title
`Choose “Delete” in “TextEdit” · asked every time`; detail = the dialog's text (one line, 120 characters),
app and window id. The app's text goes through `displayName`. The window preview stays.

#### Orchestrator decisions

- **OD1 — where the check lives:** the helper detects and refuses, the tool layer decides. *Rejected:* the rule
  in each helper (two copies); a check on the tool's cached tree (misses `at` and keys, and is stale).
- **OD2 — DECIDED BY THE OWNER, 2026-12-18: B.** With auto mode on, a dialog's button is pressed without asking
  also in a turn that read the web. He was told the risk (a page could make it confirm a deletion) and that
  keeping the ask was recommended. Only this path changes: `ESCALATE_AFTER_WEB` and every other act after a web
  read (⌘⌫ in Finder, send, pay, publish) ask as before, and with auto mode off the dialog asks.
- **OD3 — scope is dialogs.** Delete in a menu or on a toolbar is not covered here (`feat/desktop-risk-gate`).
- **OD4 — superseded by D4's rewrite:** no language matters any more. The cost is that every confirmation is asked.
- **OD5 — Windows is in scope**, because the owner's rule names no system and the protocol number is shared.

### Files

In this order; each slice is red first.

**0. Measurements, second Mac only, before slice 1.** A fixture app (`SheetFixture`: one window, a sheet with
Delete / Cancel / Save, a modal alert, and a line on stdout for each button pressed). Record: the sheet's
window number and layer; what `AXFocusedWindow` and the AX SPI return with the sheet up; the modal alert's
layer; `AXDefaultButton` on the sheet. Click Delete with the helper from `06e2c7ef8` and from current `main`.
Re-read the session log for the exact error of `desktop_focus 972`: on the Mac that op never returns
`not_focused` (`Actions.swift:132`), so its cause is still unknown. If a measurement contradicts D1, stop and fix this plan.

1. **Mac click (D1):** `Actions.swift`, `Windows.swift`, `Control.swift`, `main.swift` + tests.
2. **Wire and core (D3 wire, D4, D5, D7):** `packages/core/src/desktop-dialog.ts` (new), `desktop-lease.ts`,
   `index.ts`; `packages/tools/src/desktop-wire.ts` (code, `choice`, number 4, `DesktopHelperError.choice`);
   `packages/cli/src/desktop-link.ts:433` (pass `choice` through).
3. **Tool (D6):** `packages/tools/src/desktop.ts`.
4. **Helpers (D3):** Mac `Protocol.swift`, `Input.swift`, `main.swift`, new `DialogChoice.swift`;
   Windows `protocol.rs`, `lib.rs`, `tree.rs`, `input.rs`, `wire.rs`.
5. **Live:** the test below on the second Mac, then one dialog on the Windows test PC. Changelog fragments.

Slices 2–4 merge together: the number moves on all three ends at once.

### Failure modes

- **The dialog changes while the person decides** → the set differs, refused, nothing pressed.
- **The dialog closes meanwhile** → a click lands on the window as any click would. `choice` sent with no
  dialog present must also be refused, so the approved press never hits what was underneath.
- **The person stops, or the turn aborts, during the ask** → `gate` returns a refusal; no new token is armed.
- **Auto-accept is switched off between the two sends** → `decisionCtx` is re-read, so it asks.
- **No one can be asked** → the existing «no one could be asked» error, and nothing is pressed.
- **A dialog that opens between the check and the key** (`enter` sent milliseconds after the key that opens
  it) → not seen. The per-chord check narrows this, but a small race remains. On Windows it was not small:
  narrowed in `docs/fix/desktop-win-window-scope.md`, round 3.
- **An app that does not answer** → refused, nothing pressed (round 4's fix; the table of errors is there).
- **Tab, then Space in one request** → the Tab is waited for while a dialog is up; if the focus does not move, the
  Space is not sent.
- **An app with no accessibility** → the dialog is invisible to the rule; today's behaviour. Debt, stated.
- **Old helper, new tool** → not offered, with the version reason `desktop status` already prints.
- **The helper dies on the second send** → `act` ends the lease as today; nothing is retried.

### Tests

Each is shown red first, then confirmed by the named mutation.

- **T1, Swift, pure** (`ServiceHostTests`, `ControlTests`): sheet focused and sheet receiving → both gates pass.
  Cases: the save sheet, the alert sheet (receiver ≠ AX number), a nested sheet. Another window of the same
  app, also over the sheet, or another app's → still refused. *Mutation: accept any window of the pid.*
- **T2, Swift, real window server** (`ClickReceiverTests`, opt-in, second Mac, no grant): over a real `NSAlert`
  sheet, `clickReceiver` does not return the parent's number. Which number it returns is not asserted: the
  alert's own in an inactive app, another one in an active app. One more reason not to match numbers.
- **T3, the click LANDS** (`desktop-helper-contract.test.ts`, with `TENTACLE_DESKTOP_HELPER`): the real helper
  clicks Delete in `SheetFixture`, and the assertion is that the FIXTURE prints `pressed Delete`. Also by
  `node`. Red with the helpers from `06e2c7ef8` and `main`.
- **T4, core** (`desktop-dialog.test.ts`): the four rules with English, German, Japanese, Arabic and deliberately
  swapped titles; a single button; an empty list. *Mutation: read a title.*
- **T5, core** (`desktop-lease.test.ts`): `decideDialogChoice` — lease → ask; auto → run, also after a web read (OD2 = B); auto off after a web read → ask naming the page; no
  ask ever carries `grants` or `remember`.
- **T6, tool** (`desktop-actions.test.ts`, the fake helper refuses `dialog_choice`): for `at`, `node`, `enter`
  and text with a newline, under a live lease: one ask; declined → no second `input`; approved → exactly one,
  carrying `choice`, on a fresh token. Auto → no ask, one resend. Save → no ask. A second, different choice →
  error. *Mutation: send `choice` without deciding → red.*
- **T7, batch** (`desktop-do.test.ts`): the batch stops before the step; in auto it continues.
- **T8, helpers, pure** (Swift and Rust): the D3 table row by row over an injected tree; a missing or different
  `choice` refuses; `choice` with no dialog refuses; an unreadable button yields every button; a chord list
  stops with the right `done`. *Mutation: skip the check on the background press → red.*

**Core journeys** (`packages/daemon/test/desktop-sheet-dialog-journey.test.ts`, modelled on
`desktop-ask-buttons-journey.test.ts`: real daemon, real toolset and leases, fake helper, a phone with its real
capabilities):
- **J1, auto off:** the person lends TextEdit for 10 minutes → the agent clicks Delete → the phone gets a new
  ask naming «Delete», with «Allow once» and deny only → deny: the helper never receives a `choice`; allow: the press lands once.
- **J2, auto on:** the app is allowed for the session → the same click lands with no further ask.

Rules crossed: single broker, auto-accept, quick answers on the lock screen.

**Gate:** `bun run check`, `swift test`, `cargo test`. T3 and step 0 need the second Mac, and a person at its
screen to grant the rebuilt helper. Until they are done the task stays in `execution`.

## Execution

**State: PARTIAL.** Goal 2 (ask before delete/discard) is built on the TS side and in the Mac helper. Its
Windows half is written but has **never been compiled**. Goal 1 (the click inside a sheet) is **not
written**. Do not merge before the open points below are closed.

**Load-bearing check.** Part 2 (a live lease presses Delete in silence) reproduces with `repro.ts`: the
decision is `run`. All four tool callers reach the helper through one function, and each helper has one
input entry point (by reading). Part 1 (a sheet has its own window number) is **not measured**: step 0 needs
the second Mac, and `ssh` was refused by this session's permissions. The plan gates slice 1 on step 0, so I
stopped that slice.

| Slice | State |
|---|---|
| 0 measurements | NOT DONE: no access to the second Mac |
| 1 Mac click (D1, D2; T1–T3) | NOT DONE: waits for step 0 |
| 2 core + wire (T4, T5) | DONE |
| 3 tool, batch, journeys (T6, T7, J1, J2) | DONE |
| 4 Mac helper (T8) | DONE for the pure rule and its wiring; never run against a real dialog |
| 4 Windows helper (T8) | PARTIAL: written, `cargo test` refused by permissions, so not compiled and no test run |
| 5 live use | NOT DONE |

**Drift from Implementation**
- Protocol 3 → 4 was also pinned in files the plan does not name: `install.sh`, `install.ps1`,
  `desktop-win-build.ts`, `build.yml`, `ci-workflow.test.ts`, `desktop-cmd.test.ts`, `desktop-keys.test.ts`
  and the Windows key fixture.
- T5, T6 and T7 live in their own files (`desktop-dialog-decision.test.ts`, `desktop-dialog-choice.test.ts`).
- Words: «will be lost»-type phrases in the dialog's text also make a plain yes a discard; German labels with
  the verb last are read; «Yes, delete it» is read without its yes.
- Both helpers: title-bar buttons and what is inside a list or table are not choices; a dialog over 400 nodes
  is «unreadable», so it is asked.
- Mac: text with a newline may press the default OR the focused button, so both are reported.
- Windows: `keys` used to post every chord in one batch. It now posts one at a time, 10 ms apart, with the
  dialog check and the latch check between them. An unpostable chord still posts nothing. If UI Automation
  itself is missing, the input is refused.
- J1 starts with typing: «Allow 10 min» on a tree look opens no lease (existing behaviour).
- One changelog fragment (`changed`), about the ask only. The click's `fixed` one belongs to slice 1.

**Red, then green**
- Red before the code: dialog words 11 fail / 2 pass; decision 7 / 2; wire and link 7 / 27; tool 19 / 2.
- Green after: core 93 pass; `desktop-cmd` + `desktop-link` 58; `desktop-dialog-choice` 21; the existing
  desktop tool tests 147; journeys 4; Swift 113 (7 suites). Last TS run, 14 files: 323 pass, 0 fail.
- The Rust tests have not been seen red or green.

**Mutations** (each reverted, green again)

| Mutation | Result |
|---|---|
| resend without deciding | 14 fail |
| decide with the first, stale context | 1 fail |
| a discarding choice always runs | 3 journey tests fail |
| auto inverted and the after-web rule dropped | 12 fail |
| Swift: no check before the background press + the name never spent (run together) | 5 failures in 2 tests |

**Open before merge**
1. Step 0 on the second Mac, then slice 1 with T1–T3.
2. `cargo test --manifest-path native/desktop-win/Cargo.toml` on any host, then a Windows build: the UIA part
   of `tree.rs`, `input.rs`, `wire.rs` and `fail.rs` compiles only there.
3. Live, unmeasured: which buttons a real sheet and a real Windows dialog report, the default button
   (`AXDefaultButton`, the legacy default state), and the cost of the check per chord.
4. Known race: a dialog that opens more than a moment after a chord is missed by the next chord's check
   (Failure modes).
5. ~~For the owner, OD2: with auto mode on, a turn that read the web still asks.~~ Decided: B, it does not.

*— claude-opus-5-5, 2026-12-18*

### Fix round 1

**State: BLOCKED. No code changed.** None of the three Review round 1 findings can be closed from this
session. Each one needs something only the owner can provide:

| Finding | State | What blocks it |
|---|---|---|
| 1 HIGH: part 1 (the click inside a sheet) not built | NOT FIXED | The plan (Load-bearing assumption, D2) gates slice 1 on step 0, which is measured on the second Mac. This session cannot reach it. Writing D1/D2 without step 0 would build on an unmeasured assumption, so I did not write it. |
| 2 HIGH: Windows helper never compiled | NOT FIXED | This host has no Rust toolchain (`which cargo rustc rustup`: none found), and the UIA code compiles only on Windows. Installing a toolchain is outside the approved Implementation. |
| 3 MEDIUM: live use / T3 | NOT FIXED | Needs a real sheet on the second Mac and a real dialog on the Windows test PC. |

No mutations were run, because nothing changed. The tree is the same as the Review round 1 gate.

**What the owner must do, in order:** (a) run step 0 on the second Mac, or give this chain access to it;
(b) run `cargo test --manifest-path native/desktop-win/Cargo.toml` and a Windows build on the Windows test
PC, or give the chain a host with Rust; (c) then a fix round writes slice 1 (T1–T3) and the live use.

*— claude-opus-5-5, 2026-12-18*

### Fix round 2

**State: still BLOCKED. No code changed.** Review round 2 adds no new finding. It confirms that round 1's
three findings wait on the owner. I checked again: `which cargo rustc` still finds nothing on this host,
and nothing new about step 0 has been recorded. So findings 1 (HIGH), 2 (HIGH) and 3 (MEDIUM) are NOT
FIXED, for the reasons in Fix round 1. I ran no mutations and no tests because no code changed. The owner
actions (a)–(c) above are still the next step.

*— claude-opus-5-5, 2026-12-18*

### Step 0 — measured on the second Mac

**State: DONE. Slice 1 is not written:** the measurements contradict D1's number matching and D2 for alerts,
so I stopped, as «Files» step 0 says, and rewrote both. No code changed.

macOS 27.3, inside the GUI session, with the installed helper (protocol 3, not rebuilt, grants intact) driven
over its own wire. A probe in the spike binary that already had the grant read the AX attributes. Scripts:
`.tentacle/tmp/sheet-step0/` on that Mac.

| | parent | dialog's AX number | window that gets the click | layer |
|---|---|---|---|---|
| TextEdit save sheet (⌘W) | 775 | 778 | 778, same frame as the sheet | 0 |
| `NSAlert` sheet (fixture) | 821 | 822, off screen | **823**, 75 pt larger on each side | 0 |
| sheet on a sheet (fixture) | 829 | 836, off screen | **837** | 0 |
| app-modal `NSAlert` (fixture) | window 839 behind it | 840, off screen | **841** | **8** |

- **The live refusal is reproduced.** Sheet up, click on Delete in window 775: `not_focused` after 683 ms. Esc
  gives the same refusal. The check is `keyboardReaches`: the focused window is 778, not 775. By the code, the
  hit test would refuse next (the receiver is 778).
- **The click itself is fine:** the same point sent to window 786 (the sheet's own number after ⌘Q) pressed
  Delete; TextEdit quit without saving.
- **The background press works already:** Cancel by `node` in window 775 closed the sheet. So P1 holds: the
  sheet is in the window's `AXChildren`, and a click by node does not hit the bug.
- **AX chain.** Delete → … → `AXSheet` → window, in both kinds of sheet (nested: sheet → sheet → window).
  `AXFocusedWindow` is the innermost sheet. With another window of the same app over the sheet, the AX element
  at that point is that window.
- `desktop_focus` with a sheet up answered ok here, so the live `desktop_focus 972` failure is still unexplained.
  I did not re-read the live session log.

**Signals for «this button discards» that depend on no language**

| | save sheet | `NSAlert` |
|---|---|---|
| `AXIdentifier` | `DontSaveButton`, `CancelButton`, `OKButton` | `action-button-1…n`: the order only |
| `AXDefaultButton` / `AXCancelButton` | both empty | Save / Cancel; both empty on the nested alert, whose first button is flagged destructive |
| `hasDestructiveAction = true` | not measured (system panel) | no attribute shows it |

The save sheet can be classified without words. An alert says which button cancels and which is the default,
never which one destroys. **D4 as built is a word list in six languages, which conflicts with the owner's rule
«no hardcoded language words».** It needs a decision before merge. *Recommended:* the helper also reports
identifier, default and cancel per button; ask for `DontSaveButton`, and for any alert button that is neither
the default nor the cancel button. Cost: a harmless third button is asked too, and an app that leaves its
destructive button as the default, unflagged, is missed.

**Next:** an OK on the new D1, then slice 1 (T1–T3). The live check then needs the owner to grant the rebuilt
helper again at that Mac's screen.

*— claude-opus-5-5, 2026-12-18*

### Slice 1 — the Mac click (D1)

**State: BUILT, not yet seen working with the rebuilt helper** (it has no grants). D2 and D4 are untouched.

- `SheetReach.swift` (new): `sheetBelongs` (the AX chain), `sheetReceives` (the receiver's process, then the
  chain) and their live readers. `keyboardReaches` and `uncovered` take them as a second chance, read only after
  the plain check says no. `main.swift` wires both; AX is now read off the main thread.
- T1 `SheetReachTests` (12), T2 in `ClickReceiverTests`, T3 in `desktop-helper-contract.test.ts` with
  `fixtures/SheetFixture.swift`: an alert sheet and a sheet on a sheet by point, and the alert sheet by node.

**Drift:** T2 asserts less than planned (see T2). T3's fixture has no modal alert (D2 is out).

**Red, then green**
- T1 with stubs: 4 failures; then `swift test` 260 tests, 0 failures, 5 skipped (opt-in).
- T2 on the second Mac: pass. Its first version, which asserted that the number is not the sheet's own, failed there.
- T3 with the helper installed there (before this fix): both clicks by point fail `not_focused`, the click by node
  passes, as step 0 found. Green waits for the rebuilt helper.
- The chain ends at the same element that `AXWindows` gives (`CFEqual`), measured for both sheet kinds.

**Mutations** (each reverted): no second chance at the hit test 3 failures; no frontmost check 1; any focused
window of the app 4; any receiver of the same process 2; no process check 4; a sheet of any window 1; a plain
window counted as a sheet 1.

**Live check, the owner's step.** At the second Mac, with TextEdit closed, in Terminal:
`bash ~/tentacle/.tentacle/tmp/sheet-step0/live.sh`. It asks for the three grants for
`tentacle-desktop-candidate` (this branch, next to the installed helper, which it does not replace), waits
until they are on, then runs T3 and the TextEdit sheet. Expected: `3 pass` and `LIVE CHECK PASS`. The same script
on the installed helper gives 2 fail and `LIVE CHECK FAIL`.

*— claude-opus-5-5, 2026-12-18*

### D4 without words

**State: DONE for the shared side and the Mac; the Windows half has to adopt the shape** (it still sends
`presses: string[]`, which now reads as malformed: every dialog button is asked, then refused, there).

- Shared shape and rule: commit `c4e9085b5` (`DesktopDialogNamed` in `desktop-wire.ts`, `desktop-dialog.ts`).
  The word list is gone. The second send echoes every fact, so a button that keeps its title but changes
  role, or a dialog that changes meanwhile, is refused.
- Mac helper: reports identifier, default, cancel and the count; compares all of them.
- T3 uses Japanese titles and checks the facts before the press.

**Measured on the second Mac:** an `NSOpenPanel` reports `open-panel`, with `OKButton` and `CancelButton`. The
fixture's Japanese alert reports default and cancel correctly, also on the nested sheet.

**Red, then green.** The rewritten TS tests failed on the word list (the shape changed, so this red is partly
about types; the mutations are the stronger proof), then 92 pass. `swift test`: 264 tests, 0 failures. One full
run in between showed 2 failures whose names I did not capture; 11 runs after it were clean, so it is an
unexplained flake. T3 on the installed helper: 3 fail, as expected.

**Mutations** (each reverted). Rule: ask for everything but `CancelButton` in a file panel 7 fail; match the title
«Delete» 5; drop the single-button rule 5; exempt the default button 6; ask for Cancel too 9; let an unreadable
dialog pass 3; drop `open-panel` 1. Mac facts: cancel read as default 2; no identifier 2; count the presses 3;
compare titles only 3; ignore the dialog and its count 2; accept a half-read button 1.

**Known limits, for the owner's trial**
- ~~A save sheet names no default button, so Enter there is asked.~~ Fixed in «OD2 = B, and Enter in a save
  sheet»: not asked while one of its text fields has the focus.
- Every dialog that is not a file panel counts as a confirmation, also a print or settings dialog with several buttons.
- An alert whose app sets no Cancel button (no Escape key) is asked for every button.
- ~~OD2 still holds.~~ Decided by the owner: B (see the decisions above).

**Live check:** the owner's step above is unchanged; the script and the candidate helper are updated.

*— claude-opus-5-5, 2026-12-18*

### The Windows half — built, tested, used live

**State: DONE on the Windows test PC.** `cargo build --release` passes (x64; arm64 not built). `cargo test` in the
signed-in desktop session: **94 pass, 0 fail**. Over ssh the 5 `wire` tests and the 2 live ones stop with
«run this on a signed-in desktop», as before for `wire`.

The branch compiled at the first try, but the real dialogs showed two ways to press a button **unasked**:

| Bug | Evidence | Fix |
|---|---|---|
| A modal window of a toolkit (measured: WinForms `ShowDialog`) was not seen as a dialog: no `#32770`, `IsDialog` and `IsModal` both false | `alt+d` and `tab, enter` pressed «Delete» with no refusal | `win::blocks_its_owner`: to Win32, modal means the owner is disabled. `tests/live_dialog.rs`, red without it |
| The first UI Automation use in a process fails with `E_FAIL` when two requests start it together, and a failed read counted as «no dialog» | 4 trees at once on 10 new helpers: 29 of 40 failed | `tree::automation` lets the first use finish alone (now 40 of 40), and `live_choice` refuses when a read fails |

**D4 without words, on Windows.** The helper reports `DesktopDialogNamed` (c4e9085b5) and compares every fact;
a request that leaves one out names nothing. There never was a word list on this side. Read off real dialogs of
an Italian Windows:

| Dialog | Button `id` | Cancel |
|---|---|---|
| message box | the control id: 1 OK, 2 Cancel, 6 Yes, 7 No | id 2 |
| task dialog | `CommandButton_` + the same id | `CommandButton_2` |
| XAML (Notepad) | `PrimaryButton`, `SecondaryButton`, `CloseButton` | `CloseButton` |
| WinForms, WPF, anything else | nothing stable | not known, so Cancel is asked too |
| the system's file dialog | — | reported as `save-panel` (save and open): never asked |

- An id counts only with the toolkit that drew the button (`FrameworkId`): a web page can write any id.
- WPF's access key (Esc for `IsCancel`) was tried and dropped: the same button answered Esc in one run and its
  letter in another, and a fact that moves would refuse an approved press.
- «Don't save» has no id of its own on Windows: a message box's Yes / No / Cancel is the same for «Save?» and
  «Delete?». So **Save is asked too** there, as in any confirmation.

**Live** (the real toolset, lease store and link over the real helper; the script answers the asks), 2026-12-18:

| Notepad, unsaved text, tab closed | Asked | Result |
|---|---|---|
| auto off, click «Non salvare», denied | yes | dialog still up, nothing pressed |
| auto off, Enter (on «Salva»), denied | yes | dialog still up |
| auto off, click «Annulla» | no | dialog closed, text kept |
| auto off, click «Non salvare», allowed | yes | closed without saving, file unchanged |
| **auto on**, click «Non salvare» | **no** | closed without saving, file unchanged |

The same on a message box, a WinForms and a WPF modal (click, Enter, Tab + Enter, a letter, Esc; allow, deny, auto):
each pressed exactly the named button, or nothing. A one-button box and Cancel in the file dialogs: never asked.
The check costs 40–200 ms per key. One chord at a time (the `input.rs` change) works, and `done` is right.

**Not covered:** no automatic test for the refusal on a failed read, nor for the file dialog's class. Qt and
browser dialogs were not tried.

**Found, older than this branch, NOT fixed here** (same code on `main`):
1. **HIGH: `desktop_tree` on Windows also returns the windows behind the one asked for**, texts included:
   `descend` follows the root's siblings. So an app on the never-capture list can be read, and a node of another
   app's window passes the fingerprint (it compares the asked window's pid).
2. **`ctrl` + a letter does not work in native apps:** the letter goes out as a Unicode packet, so `ctrl+w` in
   Notepad typed a «w». `keys.rs` says `VkKeyScanW` resolves it; nothing calls it.

*— claude-opus-5-5, 2026-12-18*

### The signed Mac helper, and the owner's one visit

**Signing.** Built from `c1515bd08` in a scratch copy with `desktop:build --signed`: Developer ID, hardened runtime,
secure timestamp, `codesign --verify --strict` passes on the helper and its media sidecar. Two builds (the second
differs only by its version string) have different cdhashes and the **same designated requirement**: identifier
`dev.tentacle.desktop` + team. The old ad-hoc helper's requirement is its cdhash, so every rebuild lost its grants.
- **No entitlement added:** nothing in `native/desktop-mac` sends Apple Events or uses the camera or microphone.
- Under the hardened runtime `--version` and `probe` work. Clicks, the tree and captures need the grants: not seen yet.

**Notarization: submitted, no answer yet.** Apple accepted the upload and still says `In Progress` (first
submissions of this account). `709743d7-a8a5-4f2e-ad49-568c40c7c7d3` is the installed build; `6936bc0b-…` is an
older one, from `9a0d76103`. A bare binary cannot be stapled, so a Mac that checks it needs the network.
The test Mac does not need it: the copy has no quarantine flag and runs.

**Grants are per path (measured).** Two byte-identical copies of the old ad-hoc helper: the one in
`~/tentacle/dist` had all three grants, the one in `~/.config/tentacle/desktop/bin` none.

**The stable path: `~/.config/tentacle/desktop/bin/tentacle-desktop`.** A rebuild of the repo never writes there and
`desktopHelperCandidates` looks there. But it looks **beside the `tentacle` binary first**, and `~/tentacle/dist`
still holds the old protocol 3 helper, which that Mac's current `tentacle` (protocol 3) needs. So when `tentacle` is
updated there, `dist/tentacle-desktop` must go away, or it hides the signed one. The old helper is backed up in the
test folder, and the one in `dist` is untouched.

**For the owner, in Terminal on the second Mac:** `~/tentacle/.tentacle/tmp/sheet-step0/live.sh`. In Screen Recording,
Accessibility and Input Monitoring turn ON the `tentacle-desktop` that is OFF (the one already ON is the old helper:
leave it), then hands off until `DONE`. Expected: `3 pass`, `LIVE CHECK PASS`, `PERSIST PASS`.

**The persistence proof is prepared, NOT run:** the script swaps in the second build at the same path, reads the
three grants, and puts the first one back. Until it has passed, nothing here says that the grants survive a rebuild.
It also tells whether a link to that file from another folder has the grants.

TextEdit is no longer open on that Mac. The one found open earlier was not started by these scripts and was not
closed by them, so whether it held unsaved text is unknown.

*— claude-opus-5-5, 2026-12-18*

### OD2 = B, and Enter in a save sheet

- **OD2 = B** (the owner, 2026-12-18): `decideDialogChoice` reads `ctx.auto` before `afterWeb`. Nothing else moved.
  Tests at the tool: auto on + a page read → no ask and the button is pressed, for a confirmation and for
  `DontSaveButton`, in the four ways; auto off → asks naming the page; auto switched off between the two sends → asks;
  auto on + ⌘⌫ → still asks. Red before. Mutations: web before auto 9 fail; no web wording 3; auto skips
  `afterWeb` everywhere 1.
- **Enter in a Mac save sheet no longer asks** while one of its text fields has the focus. The sheet names no default
  button, but its facts are enough: `save-panel`, the focus on an `AXTextField`, one `OKButton`. Measured on throwaway
  TextEdit documents: Enter saved from the name field and from the tags field. The helper then reports `OKButton`
  alone, which the rule never asks. With the focus anywhere else it still asks. Mutations (panel, focus, id, the rule
  itself): 1, 2, 1, 1 fail. Not yet seen live with this helper: `live.sh` checks it.
- `swift test` 265, 0 fail (5 opt-in skips). `bun run check`: 28504 pass, 28 skip, 0 fail.

*— claude-opus-5-5, 2026-12-18*

### Round 4's fixes, and the live proof

**The owner's visit, 2026-12-18 ~13:05.** He granted the signed helper (`c1515bd08`) on the second Mac. Run 1 failed on
every click with `stopped: user-input`: he was at the machine, and the helper stops for a person. Run 2, hands off:
`3 pass`, `LIVE CHECK PASS`, `PERSIST PASS`. A build with **another cdhash at the same path kept all three grants**, so
the grants survive a rebuild signed with the same identity. A link to that file from another folder has them too.

**1. A failed read is never «no dialog» (Mac).** Every read of the check goes through `AXReads.swift`, which remembers
the first one that failed, and the press is refused: «the app did not answer (…), so nothing was pressed: look again».

| `AXError` | Counts as | Why |
|---|---|---|
| `noValue`, `attributeUnsupported` | an answer: «no such thing» | what ordinary apps say all the time |
| `notImplemented` | an answer | an app without accessibility: usable, as before |
| `failure` (-25200) on the subrole, title, description or value | an answer | measured: Finder says it for a group's subrole and for texts, and answers all the rest |
| `failure` on anything else | a failed read | never seen; it could hide a parent, a sheet or the focus |
| `cannotComplete`, `apiDisabled`, `invalidUIElement`, any other | a failed read | a timeout, a dead process, a refusal, an element that is gone: nothing is known |

- Measured read-only over every app running on the second Mac: no app with a window gave `cannotComplete` or
  `apiDisabled`; only windowless system services did. One element vanished during the walk (`invalidUIElement`).
- A panel that belongs to a service has two processes: one that answers is enough, two failures refuse.
- After the first failure nothing more is read: each read of a hung app costs 5 s.
- **Accepted:** a web page's dialog known only by its subrole is missed if exactly that read answers `failure`.

**2. Space or text with an unknown focus.** If a dialog is up and the app does not say that the focus is inside it, the
answer is all the dialog's buttons, as D3 says. Windows: the same for Space.

**3. `tab, space` in one request (both helpers).** While a dialog is up and a Space is still to come, each Tab is waited
for until the focus has moved, 0.5 s at most. If it does not move, the Space is not sent and the refusal says how many
keys were pressed. An app that moves the focus twice for one Tab could still be read in between.

**4. The wiring has automatic tests (Mac).** The four checks moved from `main.swift` into `postInput` and `pressNode`, which
take the system's accessibility calls as a parameter. `AXReadsTests` runs the real readers and the real post path over a
fake app. Left untested: that `main.swift` calls those two.

**Red first** (12 tests). With failed reads ignored, as before, 6 fail. Other mutations, tests that fail: every error is a
failure 7; `failure` always one 1, never one 2; no pardon for the second process 1; unknown focus = no button 1; no wait
after Tab 2; each of the four checks removed 4, 4, 7, 2; reading on after a failure red. Windows: unknown focus 1.

**Checks.** `swift test` 277, 0 fail, 5 opt-in skips. Windows test PC: `cargo test` in the desktop session 96 pass, 0
fail; release build OK. The Windows Tab wait was not tried on a real dialog. `bun run check`: 28504 pass, 28 skip, 0 fail.

**Live again, signed helper from `064f5bb9f`** at the same stable path, with no new grant and nobody at the machine:
`3 pass`, `LIVE CHECK PASS`, `PERSIST PASS`. New in the script: an ordinary document takes Enter, Tab, Space, a chord and a click;
`tab, space` between two fields of the save sheet goes through. With TextEdit frozen (`SIGSTOP`) under its save sheet,
`cmd+d`, Enter and a click were refused and pressed nothing, also after it woke up. There the older window check refuses
first (`no_such_window`, after 22 s), so the new refusal has been seen only in tests.

The previous signed helper is backed up in the test folder. The new build has not been sent to Apple for notarization.

*— claude-opus-5-5, 2026-12-18*

## Review

**Verdict: REQUEST-CHANGES.** The ask rule (part 2) holds on the TS side and in the Mac helper. The
branch is not mergeable: half of the fix is missing and the Windows code has never been compiled.

**Findings**
1. **HIGH — part 1 (the click inside a sheet) is not built.** `Actions.swift`, `Windows.swift` and
   `Control.swift` are not in the diff, and there is no T1–T3 and no `.fixed` fragment. The symptom in the title still
   happens. Step 0 needs the second Mac (owner).
2. **HIGH — Windows helper never compiled.** `native/desktop-win/src/{wire.rs:257,tree.rs,input.rs,dialog.rs,fail.rs}`
   and `tests/dialog.rs` have not been built (no `cargo` here either). `build.yml:206` now requires
   `protocol 4` from that build. If it does not compile, the Windows helper does not ship. If it compiles but
   is wrong, Windows can press «Delete» unasked. `input.rs` also changes how chords are posted (one per
   10 ms), and nothing has tested that.
3. **MEDIUM — live use / T3 not done** (Execution, open points 1–3): nobody has seen which buttons a real
   sheet reports, or its `AXDefaultButton`. Every Mac test runs on an injected tree.

**Gate (this review):** typecheck OK; lint clean (3811 files); the 9 touched TS files: 159 pass / 0 fail;
`swift test` 247 tests, 0 failures, 4 skipped (opt-in). The full `bun run test` was not run.

**Mutations (both reverted; `git status` clean):** Swift `requireChoice`, changed to accept any name →
5 failures. `sendInput` reuses the lease token whatever the decision (this skips the ask) → 15 fail, J1 included.

**Attacks tried**
- A choice that is named but finds no dialog → `requireChoice` refuses (`nil ≠ []`). Holds.
- A malformed refusal body → an empty choice, so it is asked and never treated as «no dialog». Holds.
- Auto mode plus a web taint → `afterWeb` asks with `grants:false`. Held then; superseded by OD2 = B.
- Two refusals in a row → error, and no second ask. Holds.
- Privacy grep of the diff (IPs, user paths, key files): nothing found.

**Executor:** honest. Execution reports the PARTIAL state and the uncompiled Rust without overclaiming.
The reviewer is the same model family as the planner (`claude-opus-5-5`), in a fresh context.

*— claude-opus-5-5, 2026-12-18*

### Round 2

**Verdict: REQUEST-CHANGES (blocked on the owner).** `git diff HEAD~1` changes only this doc: it adds
«Fix round 1», which says BLOCKED. No code changed, so findings 1–3 of round 1 still stand. Nothing new
was written that a mutation could test, and the round-1 mutations still apply to the code as it is. No
regressions: typecheck OK, lint clean (3811 files). I confirmed the blocker myself: this host has no
`cargo` or `rustc`. Holding back slice 1 until step 0 is measured is the right call: it follows the plan's
gate and does not build on a guess. Next: the owner runs step 0 on the second Mac and `cargo test` plus a
build on Windows.

*— claude-opus-5-5, 2026-12-18*

### Round 3

**Verdict: REQUEST-CHANGES (blocked on the owner).** `git diff HEAD~1` again changes only this doc: it
adds «Fix round 2», which says still BLOCKED. Findings 1–3 of round 1 still stand. There is no code to
mutate. Typecheck OK, lint clean (3811 files). **The chain is not moving:** more fix and review rounds
cannot change this until the owner does step 0 on the second Mac and `cargo test` plus a build on
Windows, or gives the chain a host that can. Stop the loop and hand it to the owner.

*— claude-opus-5-5, 2026-12-18*

### Round 4

**Verdict: REQUEST-CHANGES**, for one MEDIUM. The owner's decisions are built as he took them; the Mac helper still
lets a press through unasked when it cannot read the app.

**Findings**
1. **MEDIUM: on the Mac a FAILED accessibility read counts as «no dialog», so the press goes out unasked (auto off).**
   Every reader in `DialogChoice.swift:329-361` turns an AX error into `nil` or `""`, and `nil` means «nothing to ask»
   (`requireChoice` `:296`). The Windows half had this bug and now refuses (`tree.rs` `live_choice`, `failed`).
   Proven with the real readers and the real `postChords` (poster injected) on a process id with no app
   (every read fails with `-25204`, the code of a timeout too; no hung app was tried live): `enter`, `space` and `cmd+d` were all posted, no refusal. Ways in:
   - `:274-278`, keys. `desktop_keys` with two chords: the first makes the app busy for longer than the read
     deadlines (5 s each) and opens a confirmation; the check before `enter` reads nothing, `enter` is queued and
     presses the default button when the app comes back. The focus gate does not help: it runs once, before the chords.
   - `:281-282`, Space or text. The dialog IS found but the focused element is not readable → `nil`. D3 says the
     opposite («the answer is every button of the dialog»). Proven on the test tree: sheet up, focus unknown → `nil`.
   - `:267`, a click. The button is found, then one `AXParent` or `AXRole` read above it fails → `nil`, also when the
     window is known to have a sheet. For a background press by node nothing else checks this.

   *Fix:* as on Windows, remember a read that failed (not «no value» / «attribute not supported») and refuse, with a
   test for each way in.
2. **LOW: nothing automatic tests the Mac wiring.** With the four checks in `main.swift` (`:445`, `:486`, `:494`, `:497`)
   removed, no `swift test` case fails for it. Only T3 (opt-in, the owner's visit) covers the two click paths; Enter, Space and
   text in a Mac sheet have no test of the real path.
3. **LOW: `tab, space` in one request.** The focus is read 10 ms after Tab. If the app has not moved it yet, a text
   field still has it and Space goes out unasked (`DialogChoice.swift:282`, `dialog.rs` `Press::Space`). Enter and
   chords are safe: they always find a button, and the second send reads again. Not in the known races; add it.
4. **LOW: T5 above still says «auto + web → ask»**, which OD2 = B replaced.

**Earlier findings.** Round 1 #1 (the click): closed in code; the live proof is the owner's visit. #2 (Windows never
compiled): closed by Execution's word (94 pass on the test PC); no `cargo` here, so I only read the Rust. #3 (live use):
done on Windows, pending on the Mac. **That visit stays a condition for merge.**

**Gate** (c3a8941af, own worktree): typecheck OK; lint clean (3811 files); `bun run test` 28504 pass, 28 skip, 0 fail;
`swift test` 265, 0 fail, 5 skipped. The unexplained `swift test` flake is
`SidecarProcessTests.testAStalledSidecarNeverBlocksTheCallerAndIsKilled` (a timeout on a loaded machine): not this branch's.

**Mutations** (each reverted, tree clean). TS, 77 tests: the web read beats auto 9 fail; never ask 26; an unreadable
dialog passes 3; another name on the second send 18; the first, stale context 2. Swift: any dialog passes
`requireChoice` 20; no process check on the receiver 4; a sheet of any window 1; the `main.swift` wiring removed **0**.

**Attacks that found nothing**
- **Another sender of `input`:** `sendInput` is the only one in `packages/*/src`.
- **Titles:** no rule reads one; the decision reads `id`, `cancel`, the count and the panel's identifier only.
- **Auto and the web:** `ESCALATE_AFTER_WEB` and `decideDesktopAction` are unchanged. Auto switched off between the two
  sends is read again, and asks.
- **Version skew:** a helper with another protocol number is not offered; a malformed refusal is asked.
- **Dialog changed or closed during the ask:** refused, and there is no second round.
- **Sheet of another app or window, parent chain going elsewhere:** refused by process, then by the chain. A failed read
  in these two gates refuses. The never-capture decision comes first and has not moved.
- **Entitlements:** none is added, and the signing script passes none.
- **Tracked files:** no identity, key id, IP, user name or key path in the diff or the commits.

**Executor:** careful and honest. It measured before building, fixed the failed-read bug on Windows and wrote it down,
but did not carry it to the Mac twin. Same model as the reviewer, fresh context only: shared blind spots may remain.

*— claude-opus-5-5, 2026-12-18*

### Round 5 (the delta 05a5cce78..7faa4683c)

**Verdict: APPROVE.** Round 4's MEDIUM is closed; what is left is LOW.

**Round 4's findings.** #1 closed: on a click, a node press, Enter, Space, a chord and text, a failed read refuses and
nothing is posted. #2 closed, except that `main.swift` itself is not tested (said in Execution). #3 closed on both systems
(the Windows wait was never tried on a real dialog). #4 closed.

**Can a «normal answer» hide a dialog?** Probe: the real readers and post path over the fake app, a sheet up.

| Read that answers `noValue`, `attributeUnsupported` or `notImplemented` | Result |
|---|---|
| the focused element (Enter, Space, chord) | still found: the window's sheet, so it is asked |
| the sheet's subrole, modal, identifier, default button | still found, all its buttons |
| the clicked button's `AXParent`, or the sheet's `AXRole` | **sent unasked** (LOW 1) |
| `AXWindows`, with the focus outside the sheet | **sent unasked** (LOW 1) |

The same reads with `cannotComplete` are all refused, and so is a failed read of the window's number. An app that answers
late but within 5 s is waited for. No value for the focused WINDOW is refused earlier, by the focus gate.

**Findings, all LOW**
1. An app that says «no parent» for a button of a real sheet, or «no windows», passes unasked (table). No app is known to
   do it, and the measured sheets do not. Cheap hardening: a parent chain that ends before a window → look at the window's
   sheet, as keys do.
2. **The wait after Tab is not «0.5 s at most» when the app hangs.** Each look at the focus starts with fresh reads
   (`liveFocusWatch`, `DialogChoice.swift`), so a hung app is asked 50 times (probe: 50 reads, 5 s each, about 4 minutes).
   Nothing is pressed and the tool gives up after its 30 s, but the message then says Tab moved nothing. Stop at the first
   failed read.
3. Three guards have no test that fails without them: noting a window's number that was not read (`Tree.swift`), and, in
   `DialogChoice.swift`, `inside != nil` for a text with a newline and the refusal in `liveFocusWatch`. All are right as written; the first hides a dialog if it is ever lost.
4. **Not too broad, as far as measured.** Missing attributes, Finder's `-25200` and a panel with one silent process stay
   usable. Execution does not say whether Electron, Java or Qt apps were among those measured, nor whether the read of the
   element under a point was: if one of them answers `-25200` or `-25204` there, every click by point in it is refused. Try
   one such app at the next live session.

**Gate** (7faa4683c, own worktree): typecheck OK; lint clean (3811 files); `swift test` 277, 0 fail, 5 skipped; 10 TS files
(dialog, link, contract, journey, CI) 193 pass, 15 skip, 0 fail. The full suite is the executor's run. No `cargo` here: the
Rust was only read.

**Mutations** (Swift, each reverted; tests that fail): failures ignored 7; `cannotComplete` an answer 6; `invalidUIElement`
an answer 1; `failure` always an answer 2; `noValue` a failure 1; `attributeUnsupported` a failure 7; a missed process
forgotten 4; unknown focus = no button 1; no wait after Tab 2; window number not noted **0**; `inside` dropped for text **0**; `liveFocusWatch` ignores a failed read **0**.

No private data in the new diff or commits. The live check is the executor's report; I did not repeat it. Same model as the
executor, fresh context only.

*— claude-opus-5-5, 2026-12-18*
