# fix/desktop-sheet-dialog — A click inside a sheet lands, and a delete/discard choice is asked

> **Status:** implementation APPROVED (2026-12-18, owner's delegation) · live repro on the second Mac NOT done (step 0) · **do not merge** before step 0 and step 5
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

**For part 1:** the sheet has its own window number and receives the click. This is how AppKit presents
sheets, and it fits the live symptom, but step 0 must measure it before slice 1 is written.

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
- **P6.** `delete` is already in `ESCALATE_AFTER_WEB` (`turn-taint.ts`, owner 2026-12-17).
- **P7.** Both helpers and the tool must speak the same number or the tools are not offered
  (`desktop-wire.ts:29`, `:724`; `Protocol.swift:18`; `lib.rs:51`, `protocol.rs:15`).

### Design

**D1 — a window includes its sheets (Mac).** New `attachedSheets(fact)`: the `AXSheet` descendants reached
from the window's element through sheets only (a sheet can hold a sheet). Each one's number is the one the
AX SPI gives, if it differs from the parent's. Otherwise it is the layer-0 row of the same process (or of a
service whose host is that process) with the same frame, within `closeEnough`. No match means no sheet.
- `keyboardReaches` and `uncovered` take the set of accepted numbers (the window plus its sheets).
- The sheets are read only when the plain check fails, so an ordinary click costs nothing more.
- Another app's window, a banner or an unrelated window of the same app is still refused.

**D2 — app-modal dialogs (Mac), only if step 0 confirms it.** Both lists keep layer 0 only
(`Windows.swift:30`, `Actions.swift:55`). If a modal alert sits on layer 8, it is neither listed nor
actable, and it makes its parent `covered`. Then both filters accept layer 8 as well, and the model acts on
the alert by its own id. If it is on layer 0, drop this point.

**D3 — the helper refuses a dialog choice it was not told about.** Right before each press or post, the
helper computes which buttons the input would press. `nil` means no dialog is involved, and it proceeds as today.

| input | inside a dialog, it presses |
|---|---|
| `click` / `double` (`at` or `node`), and a `drag` from its start | the button at that point or node, if any |
| `enter`, or text with a newline | the default button (Mac) / the focused or default button (Windows) |
| `space`, or text typed while a button has focus | the focused button |
| a chord with cmd/ctrl/alt; on Windows also a letter outside a text field (mnemonics) | any button of the dialog |
| `esc`, tab, arrows, other text, `move`, `right`, `scroll` | nothing |

- «Inside a dialog» on the Mac: an ancestor with role `AXSheet` or subrole `AXApplicationDialog` /
  `AXApplicationAlertDialog`, or a window that is `AXModal` or has subrole `AXDialog` / `AXSystemDialog`.
  On Windows: an ancestor with UIA `IsDialog`, a modal `WindowPattern`, or class `#32770`.
- If the dialog is known but the button cannot be read, the answer is every button of the dialog. An empty
  list means «unreadable».
- If the request does not carry `input.choice.presses` equal to that set, the helper refuses with the new code
  `dialog_choice` and does nothing more. The error body gains an optional `choice`:
  `{ presses: string[], text: string, done?: number }`. `text` is the dialog's static text. `done` is how many
  chords of a `keys` request were already posted, because `postChords` checks before EACH chord.
- **The helper holds no word list.** It reports structure, and the words live in one TS module for both systems.
- The helper protocol goes 3 → 4 on all three ends. An older helper is then not offered at all, instead of
  silently skipping the rule. The daemon's `PROTOCOL_VERSION` does not move, so no `protocol.d/` note.

**D4 — the words (core, pure): `desktop-dialog.ts`.** `discards(choice): boolean`, true when any pressed button:
- starts with a destructive verb: delete, don't save, discard, erase, remove, move to trash/bin, empty,
  replace, overwrite, revert, reset, format, uninstall, clear, close/quit without saving;
- is a generic yes (OK, Yes, Continue, Confirm…) and the dialog's text contains such a verb;
- is «No» and the text speaks of saving («Save changes?» Yes / No);
- is unreadable or empty.

Labels are normalised first (case, curly apostrophe, `…`, `&`). A negation («Don't Delete») does not match.
Languages: English, Italian, French, German, Spanish, Portuguese.

**D5 — the decision (core): `decideDialogChoice(choice, ctx)`** in `desktop-lease.ts`, beside `afterWeb`:
1. `!discards(choice)` → run.
2. The turn has read the web → `afterWeb("delete", …)`: ask, in auto mode too (OD2).
3. `ctx.auto` → run. This is the owner's «in automode deve andare da solo».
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

- **OD1 — where the check lives:** the helper detects and refuses, the tool layer decides. *Rejected:* a word
  list in each helper (two copies); a check on the tool's cached tree (misses `at` and keys, and is stale).
- **OD2 — auto mode in a turn that read the web still asks.** The owner's two decisions meet here: «in automode
  deve andare da solo» (18/12) and `delete` in the after-web list (17/12). This keeps the stricter one, and
  relaxing it is one word in that list. **Tell the owner.**
- **OD3 — scope is dialogs.** Delete in a menu or on a toolbar is not covered here (`feat/desktop-risk-gate`).
- **OD4 — an unknown language is not asked.** Asking on every unknown label would ask inside every ordinary dialog.
- **OD5 — Windows is in scope**, because the owner's rule names no system and the protocol number is shared.

### Files

In this order; each slice is red first.

**0. Measurements, second Mac only, before slice 1.** A fixture app (`SheetFixture`: one window, a sheet with
Delete / Cancel / Save, a modal alert, and a line on stdout for each button pressed). Record: the sheet's
window number and layer; what `AXFocusedWindow` and the AX SPI return with the sheet up; the modal alert's
layer; `AXDefaultButton` on the sheet. Click Delete with the helper from `06e2c7ef8` and from current `main`.
Re-read the session log for the exact error of `desktop_focus 972`: on the Mac that op never returns
`not_focused` (`Actions.swift:132`), so its cause is still unknown. If a measurement contradicts D1, stop and fix this plan.

1. **Mac click (D1, D2):** `Actions.swift`, `Windows.swift`, `Control.swift`, `main.swift` + tests.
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
  it) → not seen. The per-chord check narrows this, but a small race remains.
- **An app with no accessibility** → the dialog is invisible to the rule; today's behaviour. Debt, stated.
- **Old helper, new tool** → not offered, with the version reason `desktop status` already prints.
- **The helper dies on the second send** → `act` ends the lease as today; nothing is retried.

### Tests

Each is shown red first, then confirmed by the named mutation.

- **T1, Swift, pure** (`ServiceHostTests`, `ControlTests`): sheet focused and sheet receiving → both gates pass.
  Another window of the same app, or another app's → still refused. *Mutation: accept any window of the pid.*
- **T2, Swift, real window server** (`ClickReceiverTests`, opt-in, second Mac, no grant): a real sheet has its
  own number, and `clickReceiver` returns it. This pins the assumption.
- **T3, the click LANDS** (`desktop-helper-contract.test.ts`, with `TENTACLE_DESKTOP_HELPER`): the real helper
  clicks Delete in `SheetFixture`, and the assertion is that the FIXTURE prints `pressed Delete`. Also by
  `node`. Red with the helpers from `06e2c7ef8` and `main`.
- **T4, core** (`desktop-dialog.test.ts`): a table per language; «Don't Delete», Cancel and Save are false; OK
  under a «delete» text is true; No under «save changes?» is true; an empty list is true.
- **T5, core** (`desktop-lease.test.ts`): `decideDialogChoice` — lease → ask; auto → run; auto + web → ask; no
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

## Review
