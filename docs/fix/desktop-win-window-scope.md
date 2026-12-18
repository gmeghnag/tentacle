# fix/desktop-win-window-scope — A window's tree is that window; ctrl + a letter is a shortcut

> **Status:** execution
> **Branch:** `fix/desktop-win-window-scope`
> **Type:** fix · **Size:** S–M · **Blast:** load-bearing (the never-capture promise, what a lease can press) · **Suited:** Opus + fresh-context Review
> **Changelog:** `changelog.d/desktop-win-window-scope.security.md` (the tree), `changelog.d/desktop-win-window-scope.fixed.md` (the shortcuts)

## Context

*— claude-opus-5-5, 2026-12-18*

Two defects of the Windows helper, found during `fix/desktop-sheet-dialog`. Owner, 2026-12-18: «sì, correggi i
due difetti».

1. **`desktop_tree` also returns the windows behind the one asked for.** `descend` (`tree.rs`) walks an element
   and then its next siblings. It starts at the window itself, and the window's siblings are the desktop's other
   windows, of any app, in front-to-back order. The walk goes on until the node cap (up to 2000).
   - Never-capture is decided in TS on the window ASKED for (`desktop.ts`), so a listed app's texts still left
     the helper, for the model.
   - `node_element` finds a node by the same walk and compares the pid of the window asked for, not of the node.
     So a node of another app passes, and a background click presses it under a lease on the first window.
2. **`ctrl` / `alt` + a letter does nothing useful.** `input::keys` sends the letter as a Unicode packet
   (`KEYEVENTF_UNICODE`), which is text and not a key. `ctrl+w` in Notepad typed a «w».

**Released?** Yes, the first one. The leak is in the helper's first commit (`c8d8ff23e`, 2026-12-01) and shipped,
for x64 and arm64, in every public release from **v0.11.0 to v0.14.0**. It needs the desktop tools on and a
`desktop_tree` call on Windows. The press on another app's node came with `fe7bba236` (2026-12-16) and was
**never released**. The second defect has been in every release since v0.11.0.

### Repro

`native/desktop-win/tests/live_tree.rs` on `b093508ea`, on the Windows test PC. Both windows are the test's own,
`other` right behind `asked`; the cap is 4 nodes, so not even the buggy walk reads anything else:

```
the_tree_of_a_window_never_holds_the_window_behind_it
  left: ["asked", "asked button", "other", "other secret"]
 right: ["asked", "asked button"]
a_node_of_another_window_is_refused: node 3
  left: Ok(())
 right: Err("target_changed")
```

## Implementation

*— claude-opus-5-5, 2026-12-18*

### Load-bearing assumption

Every UI Automation read that returns content goes through `tree::walk`: the `tree` op (`wire.rs:217`) and the
node lookup behind a background click or fill (`wire.rs:268` → `node_element` → `walk`). The only other read,
`focused_is_password`, returns a yes or no and no text. So one rule in the walk covers them all.

### Preconditions

- The Mac helper starts at the window's element and only goes down (`Tree.swift`, `walk`), so a window's tree
  holds its sheets and no other window.
- The wire lists top-level windows only (`windows.rs`, `keep`), so the window asked for is always a root.

### Design

**D1 — the walk ends at the root.** The root's siblings are never read.

**D2 — a node belongs to the window asked for** (`win::within`): its own root HWND is that window, or its chain
of owners reaches it inside the same process. An element with no HWND belongs to its parent; one that cannot
say is left out, with everything below it.
- **Owned dialogs stay in**, as a sheet does on the Mac. UI Automation already shows them inside their owner.
- **An owned window of ANOTHER process is left out.** UI Automation shows that one inside its owner too, but it
  is another app's, and the never-capture list knows it by its own name. It is still listed as a window.
- **An open menu is in the tree:** it is owned by its window. (Until round 4 this doc said the opposite, unmeasured.)
- A child window of another process (a UWP frame, an embedded view) stays in: its root is the window asked for.

**D3 — `ctrl` / `alt` + a character is a key.** `keys::chord_key` (pure) turns the character into a virtual key:
- **a letter or a digit is its own key**, whatever the layout: `VkKeyScanW` would turn `ctrl+1` into
  `ctrl+shift+1` on a French layout and finds no «w» on a Greek one, while apps read the key itself;
- **any other character** is looked up in the layout of the window in front (`VkKeyScanExW`), with shift if the
  layout needs it;
- **one that needs AltGr, that the layout does not have, or that sits on a letter's key** (`'` on a Hebrew
  layout is the W key) **is refused** (`bad_request`) and nothing is posted: it would be a different shortcut
  from the one that was asked.

Plain characters, `shift` + a character and `type` still go out as text. The asks do not change: TS already
treats every `ctrl` / `alt` chord outside its short list of letters as asked every time, punctuation included, so
an added shift cannot skip an ask.

### Files

`sys.rs`, `windows.rs`, `tree.rs`, `keys.rs`, `input.rs`; `tests/live_tree.rs` and `tests/chords.rs` (new), `tests/pure.rs`.

### Failure modes

- The window closes during the walk → its elements cannot answer and are left out, or `no_such_window` as today.
- An index taken from a leaking tree of an old helper → the node is not there any more: `target_changed`.
- A caller counted on `truncated`, which was nearly always true because of the other windows → now it is true
  only when the window itself was cut.
- A chord list with one refused chord → nothing at all is posted, as today.

### Tests

- Real windows (`live_tree.rs`): the window behind; a node of it; an owned dialog stays; an owned window of
  another process (a second copy of the test binary) is left out.
- Pure (`pure.rs`): the chord table over made-up layouts.
- The events built for a chord (`chords.rs`), nothing posted.
- Live: `ctrl+w` closes a Notepad tab.

## Execution

*— claude-opus-5-5, 2026-12-18*

### Part 1 — the tree

Built as designed. `cargo test` on the Windows test PC: 87 pass, 0 fail.

| Mutation (each reverted) | Red test |
|---|---|
| the code before the fix | the window behind; a node of another window |
| no pid check on the owner | `a_window_of_another_process_is_left_out_even_when_owned`: «their secret» appears |
| no owner step | `the_tree_of_a_window_holds_the_dialog_it_owns` |

### Part 2 — the shortcuts

Built as designed. `cargo test` on the Windows test PC: 89 pass, 0 fail.

| Mutation (each reverted) | Red test |
|---|---|
| letters and digits looked up in the layout | `under_ctrl_a_letter_or_a_digit_is_its_own_key_on_every_layout` |
| the high byte ignored (shift, AltGr) | `under_ctrl_any_other_character_is_the_layout_s_and_never_needs_altgr` |

**Live, 2026-12-18**, the Windows test PC, Italian layout, through the raw helper (the tool turns a lone `ctrl+w`
into the `close` op). The Notepad was opened by the script on two files of its own, no other Notepad was open,
and before each input the script checked that this window was in front.

| Input | Helper before | Helper after |
|---|---|---|
| type `è@x` | typed | typed |
| `ctrl+s` | nothing saved | the file holds `è@xtwo` |
| `ctrl+@` | posted as text | `bad_request`: needs AltGr on this keyboard layout |
| `ctrl+w` | the tab stays | the tab closes, the other file shows |

### Not verified

- The tool end to end (`desktop_tree` and `desktop_keys` from a session) on Windows: only the helper was driven.
- A French or Greek layout on a real PC: the tables are in the pure test, not read from Windows there.
- An elevated window.

### Merging with `fix/desktop-sheet-dialog`

Tried on a scratch copy with that branch at `8bf3b5832`. Two conflicts, both small:
- `input.rs`: keep this branch's `chord_events` (the same function, plus `scan`) and that branch's `keys`, which
  then calls `chord_events(chord, win::scan_key)` in both places. `tests/chords.rs` goes red if the block is lost.
- `windows.rs`: keep both new functions, `scan_key` and `blocks_its_owner`.

`tree.rs`, `sys.rs` and `pure.rs` merge cleanly. Resolved this way, the merged helper passes `cargo test` on the
Windows test PC: 101 pass, 0 fail. That branch already treats a chord with ctrl or alt as able to press any button
of a dialog, so `alt` + a letter reaching a button now is covered by its ask.

### Gate

`bun run check` on the Mac: exit 0, 28432 pass, 24 skip, 0 fail. No TypeScript changed.

*— claude-opus-5-5, 2026-12-18*

### Review fixes (2026-12-18)

- **1, fixed.** The events are built in `input::chord_events`, apart from `post`, with the layout lookup passed in.
  `tests/chords.rs` reads them. «One refused chord posts nothing» has no test of its own: it holds because `keys`
  builds every chord before it posts, and a test of it would post real keys when it fails.
- **2, fixed.** The note now says what was sent. An `IsPassword` that cannot be read now counts as a password.
- **3, fixed.** The decision is `win::holds`, with a test.
- **4, fixed.** A character that sits on a letter's key is refused.
- **5, kept.** `ctrl+alt+e` is the same key press as AltGr+e on a real keyboard too, and it is always asked.
- **Correction:** the test counts first written above and in the report (67, 69, 96) were added up wrong. From the
  same logs they are 87, 89 and 101, now in place. The reviewer quotes the old ones.

`cargo test` on the Windows test PC: **92 pass, 0 fail**. Mutations run there, each reverted:

| Mutation | Red test |
|---|---|
| **the walk follows the root's siblings again, membership check kept** | 3 of `live_tree.rs`, the window behind included |
| the same, with no membership check (the walk before the fix) | 4 of `live_tree.rs`: «other secret» appears, and its node is accepted |
| the `chord_key` block off | `under_ctrl_or_alt_a_character_is_pressed_as_a_key_…`: `Text('w')` between ctrl down and up |
| every character pressed as a key | `without_ctrl_or_alt_a_character_is_still_text` |
| a character on a letter's key let through | `under_ctrl_any_other_character_…` |
| an unreadable window handle kept | `an_element_that_cannot_say_where_it_is_is_left_out` |

With such a mutation the walk reaches windows the test did not open, so the tests now print «(not ours)» for any
name they did not give themselves.

### Running `cargo test` on a Windows PC

UI Automation needs the signed-in desktop. Over ssh the live tests refuse to run («run this on a signed-in
desktop»), so a scheduled task runs them there:

1. Copy `native/desktop-win` into a folder of the PC, keeping that path. With `tar`, extract with `-m`: if the clocks differ, cargo misses changes.
2. Put this in `run.ps1` in that folder:
   ```powershell
   cd $PSScriptRoot\native\desktop-win
   cmd /c "cargo test --no-fail-fast 2>&1" | Out-File ..\..\run.out -Encoding utf8
   ```
3. Over ssh, in PowerShell, with `$f` the full path of `run.ps1`:
   ```powershell
   $a = New-ScheduledTaskAction -Execute powershell.exe -Argument "-WindowStyle Hidden -ExecutionPolicy Bypass -File `"$f`""
   $p = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
   Register-ScheduledTask tentacle-cargo-test -Action $a -Principal $p -Force; Start-ScheduledTask tentacle-cargo-test
   ```
4. Read `run.out` when the task is `Ready` again, then `Unregister-ScheduledTask tentacle-cargo-test` and delete
   the folder. The tests open small windows off the screen and press no key.

### Measured: never-capture and Store apps (for the owner to decide)

Windows test PC, Windows in Italian, a Calculator opened by the script; every other window was dropped before any
output. The real helper and the real desktop tools:

| `desktop.neverCapture` entry | Listed | Tree | Picture |
|---|---|---|---|
| none | yes, as `ApplicationFrameHost` | 54 nodes | taken |
| `CalculatorApp` (its process) | **yes** | **54 nodes** | **taken** |
| `Calculator` | **yes** | **54 nodes** | **taken** |
| `Calcolatrice` (its name and title on this PC) | **yes** | **54 nodes** | **taken** |
| `ApplicationFrameHost` | no | refused | refused |

So the reviewer is right: **an entry with the app's own name does nothing for such an app.** Only
`ApplicationFrameHost` works, and it covers every app shown in such a frame. («Taken»: the helper returned the
picture and the tool went on to store it; the script's store then stopped it.) The built-in password managers were
not tested: the ones that run as ordinary programs have their own process and are not touched by this.

How the real app can be told, from the frame's window:

| Source | Open | Minimized |
|---|---|---|
| `Windows.UI.Core.CoreWindow` child's process | `CalculatorApp` | **the child is gone** |
| the window's AppUserModelID (`SHGetPropertyStoreForWindow`) | `Microsoft.WindowsCalculator_8wekyb3d8bbwe!App` | the same |
| that ID's name in `shell:AppsFolder` | `Calcolatrice` | the same ID, so the same name |

**Recommended fix, size S–M, load-bearing, its own task.** For a window of `ApplicationFrameHost` the helper reads
the AppUserModelID and reports the real app: its shown name as `host.app`, which TS already uses for never-capture,
grouping and display (`windowNames`), plus the package name and the child's process as further names for
never-capture only. So `Calcolatrice`, `Microsoft.WindowsCalculator` and `CalculatorApp` all match. The shown name
follows the language of Windows, which is why it cannot be the only one. A frame that cannot be named (no ID yet)
is left out of the list. Size: about 60 lines in the helper, one optional field on the wire (no protocol bump),
one line in `windowNames`, and a test with a fake of each case. It also helps the session's app
grants, which go by app name (`desktop-leases.ts`, `grantView`): from reading, an OK for one such app now covers
them all, as they share one name.

*— claude-opus-5-5, 2026-12-18*

### Merge of `main`, with `fix/desktop-sheet-dialog` (2026-12-18)

- `input.rs`: `chord_events` of this branch, `keys` of `main`. The events of the whole list are now built once,
  before the first is posted, so the layout cannot refuse a chord halfway.
- `windows.rs`: both new functions. The name `desktop_keys` and the PC recipe are corrected (Review, round 2).

**The dialog code did leave the asked window**, in three ways. What it reads goes into the refusal (the dialog's
words, up to 1000 characters, and its buttons), so another app's text could go out with it:

| Way out | Now |
|---|---|
| `Live::children`: UI Automation shows a window owned by the dialog inside it, whoever made it | an element with a handle must pass D2's `win::within` |
| `Live::parent`: from the window up into the one that owns it | the same check |
| `GetFocusedElement` is the whole desktop's: the keyboard may have moved to another app since the window was raised | `keyboard_scope`, before anything is read; replaced by `keyboard_check` in round 3, below |

`live_tree.rs`, on windows of the test and of a second process it starts. Red with the check removed:

| Mutation (each reverted) | Red test |
|---|---|
| children unchecked | `a_dialog_s_facts_never_hold_another_process_s_window`: «their secret» in the dialog's text |
| parent unchecked | `a_dialog_of_another_process_that_owns_the_window_is_not_read` |
| any process accepted | `keys_are_checked_against_…` and `a_key_is_refused_while_another_app_has_the_keyboard` |
| `live_choice` without `keyboard_scope` | `a_key_is_refused_while_another_app_has_the_keyboard` |

`cargo test` on the Windows test PC: **110 pass, 0 fail**. The release build compiles.
On the Mac: typecheck and lint clean, `bun run test` 28571 pass, 28 skip, 0 fail.

The live keys were open here (the PC was locked); they were run in round 3, below. Also seen: with the lock screen in
front the helper's `probe` still said `ok`. Older than this task, not looked into.

*— claude-opus-5-5, 2026-12-18*

### Review fixes, round 3 (2026-12-18)

**1. Three outcomes for the focus, never two.** `tree::keyboard_check` runs before every key and all text:

| Found | Then |
|---|---|
| Focus in the asked window, a dialog it owns, or an open menu of the app | the key is decided on it |
| No focus at all | decided on the dialog in front, as before |
| Focus elsewhere, or no window in front | read again for half a second (windows change over a few moments), then refused |
| Another window in front, or a read that failed | refused at once |

The window in front is read before and after the focus, and must be the same. For a click, an element in another
window is refused with `covered`, and `hit_test` now runs last.

**2. One way out for keys.** `input::press` is the only code that sends keys or text. It needs the window the key was
decided on, and looks that it is still in front right before each send. `keyboard_check` no longer depends on whether
the key can press a button. Between that last look and `SendInput` nothing can be checked: Windows has no such call.

**Stricter than before:** another window of the *same* app in front is now refused too. Before, `ctrl+n` and text in one
list went on into the new window. macOS refuses it only when a request starts (Review, round 4, 6).

**3. Found live, not in the review: Enter pressed «Save» unasked.** `ctrl+w`, `enter` in one list, in a freshly started
Notepad: the dialog came 84–92 ms after `ctrl+w`, the check looked after 10 ms, and the Enter waited in Notepad's queue
until the dialog was there. The file was saved. `docs/fix/desktop-sheet-dialog.md` lists this race as small; here it was
hit on every first dialog. Now a key that can press a button keeps looking until 500 ms after the last key that could
have opened a dialog (`may_open_for`). Keys that only move, and a word typed key by key, do not wait. A dialog
that takes longer than 500 ms is still missed.

**The two LOW.** Store apps in one process: settled by the stricter rule, the process no longer counts. The wrong
reason with no window in front: one message now, «the keyboard is not in that window any more, so nothing more was
sent: look again».

`cargo test` on the Windows test PC: **119 pass, 0 fail**. Each mutation was run there and reverted:

| Mutation | Red test |
|---|---|
| focus elsewhere = no focus (finding 1) | `a_focus_elsewhere_is_refused_…`, `a_click_whose_element_is_in_another_window_is_refused`, `a_tab_is_not_waited_for_in_another_window` |
| a failed read = no focus | `a_focus_elsewhere_is_refused_…` |
| no second look at the window in front | `a_window_that_comes_in_front_during_the_read_stops_the_key`, `a_dialog_the_window_owns_has_its_keys_checked` |
| keys that press no button unchecked (finding 2) | `every_key_is_refused_while_another_window_is_in_front` |
| no look in `input::press` | `no_key_goes_out_once_another_window_is_in_front` (every key name, four modifiers, and text), `a_list_stops_at_the_key_…` |
| menus not known | `an_open_menu_of_the_app_is_not_elsewhere` |
| one look only before each key | `a_dialog_that_opens_late_is_seen_…` |

**Live on the Windows test PC**, unlocked, with the release helper, each time in a Notepad the script had just started.
The script stops unless the window's process is one it started, and the helper says it is in front. Three runs,
three PASS: a letter, Enter in the text, `ctrl+z` and a menu by keys are sent. `ctrl+w enter` in one list, `enter`,
`tab space`, `alt+n` and a letter in the save dialog are all asked, and the file on disk is unchanged.

**Seen, not ours:** that Notepad dialog ignores Esc. The same with `ctrl+w` and Esc from another sender and no read of ours
between them.

**Not verified live:** approving the question and then the named key (unchanged here), and an app whose message box
has no owner (only with the tests' own windows).

On the Mac: typecheck and lint clean, `bun run test` 28571 pass, 28 skip, 0 fail. `main` was not merged again.

*— claude-opus-5-5, 2026-12-18*

### Review fixes, round 4 (2026-12-18)

**Measured first**, in a classic .NET app of ours with two windows on one thread:

| Popup | Owner | In UI Automation | Before this round |
|---|---|---|---|
| menu (`#32768`), .NET drop-down | the window | inside it | in the tree, keys reach it; a click was `covered` |
| list of a combo box (`ComboLBox`) | none | inside the combo box | **missing from the tree**: the regression the review suspected |
| autocomplete (`Auto-Suggest Dropdown`) | none | beside the window | never in the tree; keys reach it (the focus stays in the field) |
| message box opened without an owner | none | beside the window | refused, as it must be |

**1. What a window opened is its own** (`win::belongs`): the owner chain, or one of the two lists above that nothing
owns. The combo box itself says which list is its (`GetComboBoxInfo`), and it must be inside the window. An
autocomplete list must be on the thread whose focus is in the window. «Any menu of the same process» is gone.
Every other window without an owner stays out, also on the same thread, so a toolkit that draws its own popups
without an owner is not covered. The tree shows autocomplete entries last, so no other index moves. A click now
reaches these popups too, if the window list does not show them as windows.

**2. The refusal says the next step**: «the keyboard is now in window N of the same app, so nothing more was sent. Do
not repeat the keys already pressed: look at window N, then send only the rest to it». Only the number, never the
title (it may be a page the person keeps out), and only for the same app. A new window is waited for until it can be
seen, at most half a second.

**3. The LOW.** A list that would wait for dialogs more than 40 times (20 s) is refused before its first key. Both
`desktop_keys` descriptions say «A dialog may open late: look first, then answer it in a separate call», and the
sheet-dialog note says it too. Tab now counts as a key that can open a dialog; the arrows still do not. The claim
about macOS is corrected.

**Tests.** `cargo test` on the Windows test PC: **123 pass, 0 fail**. Each mutation was run there and reverted:

| Mutation | Red test |
|---|---|
| no list without an owner accepted | `an_open_drop_down_is_…`, `an_autocomplete_list_is_…` |
| any combo list of the thread; a combo box known only by its class name (.NET renames it) | `an_open_drop_down_is_its_window_s_and_no_other_window_s` |
| no focus rule; the tree does not ask for the list | `an_autocomplete_list_is_the_window_s_with_the_focus` |
| window not named; another app's named; a window not visible yet refused at once | `the_refusal_names_the_window_…` |
| no limit on the waits | `a_list_that_would_wait_too_long_…` |

**Live on the Windows test PC**, our own app, the process of its windows checked before every key: two full runs of the
final code, PASS. Combo list, autocomplete and menu are each in the tree and chosen by keys; a combo choice and a menu
item also by click. The ownerless message box: `f5 enter` in one list, and the same with the app busy for 90 ms, do
not press it, and the answer names it; Enter in the box itself is asked. `ctrl+n h i` opens one window, names it, and
the text then goes there. The Notepad check of round 3 still passes.

### Still open: a dialog that opens after a LATER step was sent

Not built here: it exists on macOS and on `main` too, and needs its own task for both, if the owner agrees.

- **Across requests.** The wait of round 3 lives in one list. Two `desktop_do` steps (`forwarddelete`, then `enter`; a
  click on «Delete», then `enter`), or two calls right after each other, have one look each. If the dialog is not up
  yet, the second key waits in the app's queue and presses the default button, unasked. `type` never waits.
- **Letters in a menu.** `x n` with a menu open: `x` is Exit and asks «Save?», and `n` answers it. Text after text does
  not wait, and the text `xn` goes out whole.
- **In one list**, a dialog later than 500 ms, or one that an arrow key opened.

**Design without a guessed wait.** The helper keeps, for each window, whether anything was sent since the last look
that found the app at rest: a key, a click, a background press, text. Before an input that can press a button:

1. If nothing was sent since then, one look, as today.
2. Else make sure that the app has handled the earlier input (below), then look.
3. If a dialog is up that the last look did not see, refuse with «a dialog opened: look», with nothing sent. This
   holds in auto mode too, because the key was meant for what was there before.
4. An app that does not answer in 2 s is refused, as a failed read is today.

A menu with the focus makes each letter a key that can open a dialog, so text in a menu goes out letter by letter.

**How to know that the app has handled it** was measured in two runs of 20, a fresh Notepad each time, `ctrl+w` on a changed file:

| After `ctrl+w` | Returned after | «Save» dialog there |
|---|---|---|
| `SendMessageTimeout(WM_NULL)` to the window and to the focus, at once | 0.5–1.0 ms | **0 of 10** |
| the same, 10 ms later | 12–23 ms | **0 of 10** |
| one full UI Automation look | 72–108 ms | 0 of 30 |
| a second look right after it | 97–110 ms | 10 of 10 |
| two bare UI Automation reads, then a look | 65–88 ms, look done at 87–115 ms | 10 of 10 |

So **`WM_NULL` is no use**: a sent message overtakes the input that is still queued, and in Notepad the focus is on
another thread than the window. A UI Automation read does wait for the busy app, and after two the dialog was there
20 times of 20. (In the other run it was first seen 91–124 ms after the key; the looks were not counted.) On Windows the rule would be two reads, then the look. On macOS the same is expected of two accessibility
reads, which the app's main thread answers; not measured.

**What these numbers do not prove:** it is one app, and the reads also take 65–124 ms, so part of it may be time, not
order. The task must repeat this with a fast and a slow app, and on macOS. **No round trip sees** a dialog that the app
opens after work in the background (a server's answer): only step 3, at the next look, catches that.

Gate on the Mac: typecheck and lint clean, the 370 TypeScript desktop tests pass. No full suite in this round.

*— claude-opus-5-5, 2026-12-18*

## Review

### Round 5 — `3252e4376..2a2db636e`

**Verdict: APPROVE.** Only LOW notes. By reading: **no Rust was compiled or run here**, so the PC results are the
executor's. Same reviewer, same model family as the executor. Round 4: finding 2 (combo lists) and the four LOW are
closed. Finding 1 is its own approved task, `fix/desktop-late-dialog`, and «Still open» above states it in full:
across requests, `type`, letters in a menu, later than 500 ms, after an arrow key.

| Attack: can a «belonging» window be… | Result |
|---|---|
| another top-level window or document of the app | only if the asked window owns it, in the same process: D2's rule, unchanged. Without an owner it stays out, also on the same thread |
| another process's, with the ownership set across processes | no: `within` compares the process at each step of the chain, and `open_list_of` adds only two system classes |
| another window's combo list | no: a combo box inside the asked window must name that very list (`GetComboBoxInfo`) |
| another window's autocomplete | no: the focus of the list's thread must be in the asked window |
| a password prompt | the system's is another process: out. The app's own, if owned, is in, as before, and its text is not read |
| the desktop's other windows, through the new `walk` of the lists | no: each list starts with no siblings, and everything below passes `inside` |

| Attack: clicks and messages | Result |
|---|---|
| `hit_test` | still bound: the asked window, or something that belongs to it and that the window list does not show. An owned dialog that is listed is still `covered` |
| A popup with buttons | the dialog rule runs on it (`require_choice`, then `hit_test`): in a dialog it is asked, else it is like a button of the window |
| Never-capture | a popup is of the same process, so of the same app name |
| Does «the keyboard is now in window N» loop | no: it names the next step, says what was already sent, and the toolset does not retry. No title is given |

LOW:

1. `desktop_keys` says «answer it in a separate call», but the description of `desktop_do`, where the open hole is, does
   not. One for `fix/desktop-late-dialog`.
2. Since round 3 every key has a look, also one that only moves. At the 72–108 ms measured here, about 300 `down` in one
   list reach the 30 s limit halfway. `MAX_DIALOG_WAITS` counts only the waits.
3. When the window in front is of the same app but not in the window list, the answer is the old «look again», which does
   not say «do not repeat the keys». The count of keys already sent is there.
4. Store apps share one process, so «window N of the same app» can name another Store app's window (its number only).
   For the Store-app task.
5. A combo box in a child window that another thread made is not found, because only windows of the list's own thread
   are searched. The list is then left out: closed, not open.
6. `may_open_for`: the doc comment has a line of 117 characters.

**Gate:** typecheck 0, lint 0, the desktop and changelog tests 968 pass, 15 skip, 0 fail. Full `bun run test`, with another
`bun test` running on this Mac: 28572 pass, 28 skip, **1 fail**, `packages/cli/test/serve-autowake.test.ts` («"autoWake":
false on the serve host»). It waits a fixed second. Alone it passes 3 times of 3, and this branch touches nothing near
it. 123 `#[test]` in the tree, as reported. The branch merges into `main` without conflicts.

— claude-opus-5-5, 2026-12-18

### Round 4 — `434919f39..862c5f2e9`

**Verdict: REQUEST-CHANGES** — two MEDIUM. Round 3's two findings are closed, and the privacy fix holds. All by
reading: **no Rust was compiled or run here**. Same reviewer, same model family as the executor.

1. **MEDIUM — the wait for a late dialog lives in one list of keys only** (`input.rs`, `sent_at` is local to `keys`).
   Nothing remembers a key or a click of the request before it:
   - `desktop_do` sends each step as its own request, with only one `windows` call between two steps. Steps
     `forwarddelete`, then `enter`, or a click on «Delete», then `enter`: for the first chord `opened` is `None`, so
     there is one look. A dialog that takes 90 ms is missed, and Enter waits in the app's queue and presses its
     default button. A lease covers these keys, so nobody is asked. One `desktop_keys` right after another is the same.
   - `type` never waits, so a text with a newline after such a step slips by too.
   - The case found live, `ctrl+w enter`, cannot come from the tool: `decideDesktopKeys` refuses a list with a close
     chord. The steps above can.
   - **Letters in a menu:** `x n` in one list with a menu open, or `alt+f x n`. `x` is Exit and opens «Save?», and `n`
     answers it 10 ms later, because text after text does not wait. The text `xn` goes out whole.

   **Fix:** keep the moment of the last input that could open a dialog in the helper, for each window, set by clicks,
   background presses, keys and text, and use it for the first key and for text too. Count a letter as an opener while
   a menu has the focus. State what is left. `main` has the same hole, but this round says it is closed.
2. **MEDIUM, to be settled by a test — the open list of a classic combo box is now «another window»**
   (`win::within`; in the tree since round 1, where I missed it). Windows makes that list (`ComboLBox`) a child of the
   desktop, with no owner, and UI Automation shows it inside the combo box with its own handle (Microsoft's own proxy
   says so: `WindowsComboBox.cs`, «the List portion»). `GA_ROOT` of it is itself, so `holds` is false:
   - `desktop_tree` no longer shows the choices of an open drop-down, and they cannot be clicked by node. v0.14.0
     showed them.
   - if the focus is reported on a choice, `alt+down down enter` is refused after half a second. I could not check this.

   Only `#32768` has an exception. **Fix:** accept the list of a combo box that is inside the window
   (`GetComboBoxInfo`, `hwndList`), never by process alone. The test can run off the screen like the others: a
   `COMBOBOX`, `CB_SHOWDROPDOWN`, then the tree and `keyboard_check`.

LOW:

3. **The wait adds up.** Each Enter or Space after a letter, and each letter after an Enter or Space, can wait 500 ms:
   `1 tab 2 enter` repeated costs about 1 s a row. A list has no length limit and the request ends at 30 s, which also
   ends the lease, with the first part already sent. A word, `desktop_type` and keys that only move are not slowed.
4. **The limit is not where the model or the user reads it.** A dialog at 600 ms is missed and the key goes out. This
   doc says so and the changelog hints at it. The tool descriptions do not, and the sheet-dialog note still says «you
   are asked every time». One line in `desktop_keys`: send the answer to a dialog in a call of its own.
5. `tab` and the arrows count as «only moves», but leaving an edited field or record can open a question too.
6. «macOS already refuses it» is true only when a request starts: `postChords` does not look again between keys, so
   `cmd+n` and text in one list still goes into the new window there.

**For the owner, not a defect:** `ctrl+n` and text in one list worked on Windows and is now refused. It is a choice that
blocks a use.

**macOS has the same hole.** `postChords` (`Input.swift:294`) looks once, 10 ms after the key before it. `cmd+w return`
cannot come from the tool in one list, for the same reason as above, but `forwarddelete enter`, or a click and then
`return` in `desktop_do`, can. Older than this task and outside it: it needs its own.

**Checked**

| Attack | Result |
|---|---|
| In one list: `alt+f4`, `ctrl+q`, Delete, Enter or Space on a focused button, then a key that can press | all wait |
| `ctrl+w tab enter` | Tab goes out at once, Enter waits from `ctrl+w` |
| A stop by the person during the wait | `still_armed` runs after it |
| A dialog without an owner, focus before front (round 3, 1) | «elsewhere» is read again, then refused |
| Every key checked (round 3, 2) | yes: `press` is the only way out, and needs the window decided on |
| Pointer | element elsewhere → `covered`; `hit_test` last |
| Owned dialogs, popups and tool windows; IME | accepted, or they never take the focus or the front |
| System menus | accepted for the focus only; no text of them is read |
| The tree and other windows | `descend` and `holds` are unchanged in this delta: root only, then D2 |

119 `#[test]` in the tree, as reported. Gate: typecheck 0, lint 0, 137 TypeScript tests of the touched areas pass.

— claude-opus-5-5, 2026-12-18

### Round 3 — `e243f9a32..34e1df842`

**Verdict: REQUEST-CHANGES** — two MEDIUM. The merge is right and the text leak is closed. All by reading: no Rust
run by me. Same reviewer, same model family as the executor.

1. **MEDIUM — an element outside the window now counts as «no element», so a press can go out unasked**
   (`tree.rs`, `Reader::live` → `Live::inside` gives `None` and sets no `failed`). `dialog_choice` then looks at the
   asked window, finds no dialog there, and `allowed(None, None)` lets the press go. On `main` the same element was
   found in its dialog and refused, so this reopens what `fix/desktop-sheet-dialog` closed.
   - *Keys:* `ctrl+w enter`, in an app that answers with a message box that has no owner. 10 ms after `ctrl+w` the
     asked window is still in front, so `keyboard_scope` says yes. `GetFocusedElement` then waits for the busy app and
     answers from the message box. That is outside the asked window, so it is dropped, and Enter presses its default
     button. The wait falls just when a dialog opens, so this is not only a race of microseconds. Another app's
     dialog that takes the keyboard in that moment goes the same way.
   - *Pointer:* the same between `hit_test` and `ElementFromPoint`.
   - **Fix:** keep «read, but outside» apart from «nothing there». For keys, read the foreground window again after
     the decision and refuse if it changed. For a pointer, refuse when the element is outside, or repeat `hit_test`
     after the read. Refusing every outside focus for keys would be too much: an open menu has its own window, which
     `within` does not accept, while the app stays in front. Needs a test that is red on this code: the decision as
     a function of the foreground before and after, and an outside element for the pointer.
2. **MEDIUM — the key refusal does not cover every key, and this doc says it does.** `live_choice` returns before
   `keyboard_scope` when `press` is `None`, and `press_of_chord` gives `None` for `forwarddelete`, `backspace`, `esc`,
   the arrows, `tab` with no Space after it, and the F-keys. `enter forwarddelete` in a file manager: Enter opens the
   file in another app, and Delete goes to that app. A lease covers both keys. `main` does the same, so it is not a
   regression, but «Another process → refused, nothing read, no key sent» is not true, and the test tries only
   `space`, `enter`, `x` and `alt+x`. **Fix:** check `keyboard_scope` before every chord, in the `Keys` path only (the
   background fill also passes `None` and must not need the keyboard), and add `forwarddelete` and `esc` to the test.

LOW:

3. Store apps share the process of `ApplicationFrameHost`, so for two of them «same process» is true. The words of a
   dialog are still withheld, but with no dialog the key goes to the other app. It belongs to the Store-app task.
4. With no window in front, which happens for a moment while windows change, the key is refused with «another app
   took the keyboard». The refusal is right, the reason may not be.

**Asked of this round**

| Question | Answer |
|---|---|
| A guard lost in the merge | none. `wire.rs` and `dialog.rs` are `main`'s (one constant made public). `keys` keeps the check before each chord, `still_armed`, the Tab wait and the count of keys sent. `chord_key`, `within`, `holds` and the fail-closed password flag are kept |
| Owned modal, message box or file dialog of the asked window | found: same process, the owner chain reaches the window, at any depth and on any thread |
| A dialog of the same process that the window does not own | refused once it is in front. Before that, finding 1 |
| A dialog of another process of the same app | refused once it is in front. Before that, finding 1 |
| A read that fails | refused, as on `main` |
| IME, menus, owned popups, a window just raised | not blocked: the first three do not take the foreground, and the last was checked to have it |
| Did the dialog leak ship | no. `live_choice` came with `dc8c35e5c`, which is in no tag, and v0.11.0, v0.13.0 and v0.14.0 do not have it |
| Changelog | true. It rightly says nothing of the dialog leak, which no release had |

The four new tests go red on the mutations they name, by reading. None of them covers finding 1.

Gate: typecheck 0, lint 0, 137 TypeScript tests of the touched areas pass. The 110 Rust passes are the executor's.

— claude-opus-5-5, 2026-12-18

### Round 2 — `f6fe22fd4..f2cda09c1`

**Verdict: APPROVE.** Only LOW notes. Fresh context in round 1, same reviewer here, same model family as the executor.

| Round 1 | Now, from the code |
|---|---|
| 1 MEDIUM, no test on the shortcut events | closed: `keys` posts only what `chord_events` builds, and `chords.rs` asserts those events. Without the block, `ctrl+w` gives `Text('w')`, so it is red |
| 2 security note | closed: the wording is accurate and plain |
| 3 unreadable handle | closed: `win::holds`, tested; an unreadable `IsPassword` now hides the text |
| 4 a character on a letter's key | closed: refused, tested |
| 5 `ctrl+alt+e` | kept, agreed |

- **Tree mutation:** the reported result fits the code. With the membership check kept, only the root level leaks, so
  the node test stays green and three go red; without it, four.
- **Counts:** the `#[test]` in the tree are 87, 89 and 92 at the three commits, and 94 + 7 = 101 for the merge tried.
  The corrected numbers are right.
- **«One refused chord posts nothing»** has no test, as the doc says. It holds: `keys` builds all before it posts.

LOW:
1. `desktop-win-window-scope.fixed.md` names the tool `desktop_key`. It is `desktop_keys`. Missed in round 1.
2. The PC recipe says the build reads the version from `packages/cli/package.json`. It does not: `build.rs:17` takes
   `TENTACLE_VERSION`, else the crate's version. The copy of that file is not needed.
3. `focused_is_password` (`tree.rs`) still answers «no» when it cannot read. Older than this task.

**For the merge:** `fix/desktop-sheet-dialog` is on `main` now, at `30e2c53a7`, later than the `8bf3b5832` tried here.
The conflicts are still `input.rs` and `windows.rs` only. That version of `tree.rs` also reads elements outside
`walk` (`live_choice`, `focus_watch`), which this doc's load-bearing assumption does not cover and I did not review.
Run `cargo test` on the PC on the merged tree, and check those reads against D2.

Gate: typecheck 0, lint 0, 60 touched TypeScript tests pass. **No Rust run by me**: the PC results are the executor's.

— claude-opus-5-5, 2026-12-18

### Round 1 — `f5506d5f3`

**Verdict: REQUEST-CHANGES** — one MEDIUM (a missing test). The code of both fixes holds on reading.
Reviewed at `f5506d5f3`, fresh context, same model family as the executor (shared blind spots are possible).

### Findings

1. **MEDIUM — nothing automated pins the shortcut fix** (`input.rs:101-107`). The two new pure tests call
   `chord_key` directly; no test reaches `input::keys`. Delete the `if let (Vk::Char(letter), true)` block and no
   test can go red: `ctrl+w` types a «w» again. This is a likely accident, not a theory: that block is exactly
   the conflict with `fix/desktop-sheet-dialog`, whose `chord_events` does not have it, and it must be put back by
   hand. AGENTS §4 asks for a regression test that is red on the old code. **Fix:** build the events apart from
   `post` (as `chord_events` does), with the layout lookup as a parameter, and assert them without posting:
   `ctrl+w` = ctrl down, 0x57 down and up, ctrl up, no `KEYEVENTF_UNICODE`; shift added for an Italian `ctrl+/`;
   `w` and `shift+w` still text; a list with one refused chord gives no events.
2. **LOW — the security note claims too much.** «Password fields were never included»: their names were, and only
   the text was withheld. A field whose `IsPassword` read failed counted as a normal one (`tree.rs:128-130`), and
   a password shown in clear is plain text. Say: «The text of password fields was left out».
3. **LOW — «cannot say → left out» has no test** (`tree.rs:120-123`): `is_ok_and` turned into «keep it on an error»
   stays green. The code is right.
4. **LOW — a punctuation chord can land on a letter key** (`keys.rs:90-93`). From knowledge of the layout, not run:
   on a Hebrew layout `'` is the W key, so `ctrl+'` is `ctrl+w` and closes, while the ask says `ctrl+'`. It is
   always asked and no lease covers it. Refusing a result in A–Z would close it.
5. **LOW — `ctrl+alt+e` on a layout with AltGr is AltGr+e**, so a text field may get «€». The same as on a real
   keyboard, and always asked.

**Older than this task, MEDIUM, for the owner to decide:** never-capture goes by the process of the top window
(`windows.rs`, `describe`). A Store app inside an `ApplicationFrameHost` frame is listed under that name, so its own
name on the list does not match, for the list, the tree and the picture. From reading, not run on Windows. The
diff neither causes nor worsens it, and D2 keeps such children on purpose.

### Attacks tried

| Attack | Result |
|---|---|
| The root's siblings, in the tree and in the node lookup | closed: both go through `walk`, which returns at depth 0 |
| A failed window-handle read taken as «inside» | no: left out, with all below it |
| Closed or reused HWND in `within` | ends in «not inside»; a dead owner never equals the asked id |
| Owner chain A → other process → asked window | stops at the first change of pid |
| An index moved by a left-out node | role, name and bounds are compared: `target_changed` |
| Window id reused between list and tree | TS compares the app and the never-capture list again after the read |
| Pictures | `PrintWindow` of that one HWND: no window behind it |
| A leaking public helper kept with the next tentacle | refused: v0.14.0 speaks protocol 2, this one 3 |
| AltGr, shift, a character not on the layout, `-1` | right; refused before anything is posted |
| Modifiers after a failure | a refusal posts nothing. A partial `SendInput` can leave one down, as before this task |
| Plain typing, `shift` + a character | the code path is unchanged |

### Claims

- **TRUE:** the leak is in `v0.11.0`, `v0.11.1`, `v0.12.0`, `v0.13.0` and `v0.14.0` (read in each tag), and each
  release carries both Windows helpers. `ctrl` + a letter as text is in all five.
- **TRUE:** pressing another app's node never shipped: no tag contains `fe7bba236`, and v0.14.0's helper takes no node.
- **TRUE:** the Mac walk only goes down. `wire.rs:217` and `:268` are the only callers of the walk and the lookup.

### Gate and what was not run

Mac: typecheck 0, lint 0, `bun run test` 28432 pass, 24 skip, 0 fail. It does not build the helper.

**Not run by me: any Rust test or mutation.** This Mac has no cargo, and this doc gives no recipe for the PC, so I
did not use it. The 67 / 69 / 96 passes, the five mutations and the live table are the executor's word. By reading,
the four `live_tree.rs` tests and the two pure tests would go red on the mutations they name. `live_tree.rs` skips
itself on a CI runner without a desktop, so a green CI alone does not prove the privacy fix: read its log for
«SKIPPED».

**Executor:** careful and honest, scope kept, the unverified part stated. The gap is finding 1.

— claude-opus-5-5, 2026-12-18
