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
- **An open popup menu is not in the tree, before or after:** UI Automation does not put it under its window.
- A child window of another process (a UWP frame, an embedded view) stays in: its root is the window asked for.

**D3 — `ctrl` / `alt` + a character is a key.** `keys::chord_key` (pure) turns the character into a virtual key:
- **a letter or a digit is its own key**, whatever the layout: `VkKeyScanW` would turn `ctrl+1` into
  `ctrl+shift+1` on a French layout and finds no «w» on a Greek one, while apps read the key itself;
- **any other character** is looked up in the layout of the window in front (`VkKeyScanExW`), with shift if the
  layout needs it;
- **one that needs AltGr, or that the layout does not have, is refused** (`bad_request`) and nothing is posted:
  AltGr is ctrl+alt, so it would be a different shortcut from the one that was asked.

Plain characters, `shift` + a character and `type` still go out as text. The asks do not change: TS already
treats every `ctrl` / `alt` chord outside its short list of letters as asked every time, punctuation included, so
an added shift cannot skip an ask.

### Files

`sys.rs`, `windows.rs`, `tree.rs`, `keys.rs`, `input.rs`; `tests/live_tree.rs` (new), `tests/pure.rs`.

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
- Live: `ctrl+w` closes a Notepad tab.

## Execution

*— claude-opus-5-5, 2026-12-18*

### Part 1 — the tree

Built as designed. `cargo test` on the Windows test PC: 67 pass, 0 fail.

| Mutation (each reverted) | Red test |
|---|---|
| the code before the fix | the window behind; a node of another window |
| no pid check on the owner | `a_window_of_another_process_is_left_out_even_when_owned`: «their secret» appears |
| no owner step | `the_tree_of_a_window_holds_the_dialog_it_owns` |

### Part 2 — the shortcuts

Built as designed. `cargo test` on the Windows test PC: 69 pass, 0 fail.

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

- The tool end to end (`desktop_tree` and `desktop_key` from a session) on Windows: only the helper was driven.
- A French or Greek layout on a real PC: the tables are in the pure test, not read from Windows there.
- A UWP app's window and an elevated window.

### Merging with `fix/desktop-sheet-dialog`

Tried on a scratch copy with that branch at `8bf3b5832`. Two conflicts, both small:
- `input.rs`, `keys`: take that branch's version, and put this branch's `if let (Vk::Char(letter), true)` block
  into its `chord_events`, before the modifiers (`parsed` and `key` become `mut`).
- `windows.rs`: keep both new functions, `scan_key` and `blocks_its_owner`.

`tree.rs`, `sys.rs` and `pure.rs` merge cleanly. Resolved this way, the merged helper passes `cargo test` on the
Windows test PC: 96 pass, 0 fail. That branch already treats a chord with ctrl or alt as able to press any button
of a dialog, so `alt` + a letter reaching a button now is covered by its ask.

### Gate

`bun run check` on the Mac: exit 0, 28432 pass, 24 skip, 0 fail. No TypeScript changed.

*— claude-opus-5-5, 2026-12-18*

## Review

*— <reviewer>, <date>*
