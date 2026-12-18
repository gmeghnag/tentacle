# fix/desktop-finder-select — Clicks select and names stay in every Finder view

> **Status:** execution · fresh-context Review pending
> **Branch:** `fix/desktop-finder-select`
> **Size:** M · **Blast:** load-bearing (which click is a real one, and which window has the keyboard) · **Suited:** Opus exec, mandatory fresh-context Review
> **Changelog:** `changelog.d/desktop-finder-select.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-18*

`fix/desktop-finder-input` is merged, and its live check found two defects left on the second test Mac
(macOS 27.3): a click on a file in **list** or **column** view selects nothing, and a **name typed into the
rename field is lost** in every view. The Finder agent bench passed 2 of 12. The owner wants the feature kept
and proven to work. The evidence that led here: `docs/eval/desktop-finder-failures.md` and the last Execution
section of `docs/fix/desktop-finder-input.md` (on `feat/desktop-whole-pc`).

**Repro** (2026-12-18, before any edit, helper built from `main`). `cases.ts` opens a throwaway folder in
Finder, sets the view, makes single helper calls 0.9 s apart and checks the **files on disk**. No model.

| Case | Icon | List | Column |
|---|---|---|---|
| click `c.txt`, ⌘D → `c copy.txt` | pass | **fail**: «ok (background)», 0 selected | **fail**: same |
| click `b.txt`, Enter, type, Enter → renamed | **fail** | **fail** | **fail** |
| ⌘⇧N, type, Enter → named folder | **fail**: `untitled folder` stays | **fail** | **fail** |
| double-click `Keep` → opens | pass | pass | **fail**: «another window covers that spot» |

3 of 12. In each rename the step that types answers `ok (front)`: the helper raised the window, and that
closed the field.

### What Finder says (read-only probes, same day)

**The click.** The name is an `AXTextField` in list and column view and an `AXImage` in icon view. Their
action lists are:

```
list, column   AXTextField [AXOpen, AXShowMenu, AXConfirm]
icon           AXImage     [AXOpen, AXShowMenu]
```

**None offers `AXPress`, yet Finder answers `success` to one** and does nothing. Slice 3 of the earlier fix
guessed from roles, and `AXTextField` was not among them.

**The rename field**, in all three views:

```
AXFocusedWindow     -25212 (no value)
AXMainWindow        0 → the target window            <- the link the earlier plan did not have
AXFocusedUIElement  AXTextField, own window 2328, parent AXApplication
window list         #2328 layer 0  606,356 105x23    directly in front of the target, inside its frame
                    #2322 layer 0  404,173 920x436   the target
```

The field opens 0 to 10 ms after the key in icon view, about 0.25 s in column view and up to 0.5 s in list view.
Until then the old focus still answers. No moment with neither was seen (samples 60 to 150 ms apart).

**A fill of the label** (`desktop_type` with a node, which the model also tried): the label says its value is
settable, takes it (`0`), reads back `beta.txt`, and the **disk does not change**, with or without `AXConfirm`.
The agent then reported a rename that had not happened.

**`Archive⏎` as one text**: the newline was typed as a character. Finder says «The name “Archive⏎” can't be
used» in a modal dialog, and every later action on Finder fails.

**Column view** keeps files past the window's right edge in its tree (x = 1334, edge = 1324). Nothing covers
them; the desktop is there.

## Implementation

*— claude-opus-5-5, 2026-12-18*

### Load-bearing assumption

**While an app edits a name in a small window of its own, its `AXMainWindow` is the window being edited.**
Measured in icon, list and column view. With a second Finder window in front, the window whose file is being
renamed was the one reported focused.

### Preconditions

- `inputResult` (`main.swift`) tries the background press first; if that is not chosen, `ensureFocus`, the
  `covered` check and the hit test on the node follow. This order stays.
- `keyboardReaches` (`Windows.swift`) passes when the focused window is the leased one. It does not change.
- The password and Secure Event Input checks run before any text is typed, on the focused element itself.
- `desktop_do` stops when a window of the app that was not in the earlier list appears (`changeSince`,
  `packages/tools/src/desktop.ts`). The rename field is a layer-0 window, so it was one.

### Design

1. **Press only what offers a press.** `offersPress` reads the element's action names; without `AXPress` the
   click is a real one. This holds for any app and any role, so it replaces guessing one more role. The
   earlier rule for content items in lists stays, for an app that offers a press there.
2. **A rename field counts as its main window.** If the app names no focused window and the focused element
   names none either, `inlineFieldWindow` answers the app's main window, only when: the element is a text
   field, its parent is the application, both windows are of the same process, and the field's window lies
   inside the main one. A known focused window still wins.
3. **The field's window is not listed.** It is part of its window. Otherwise a batch «click, Enter, type»
   stops at the type step, and the model sees a second, untitled window.
4. **«Out of view» is not «covered».** For a node outside the window's frame, or under a toolbar, the model
   is told to scroll it into view. The helper already said so for the toolbar, but the tool dropped it.

5. **The name of an item is not a field to fill.** `namesAnItem`: the element offers `AXOpen`. The fill is
   refused (`not_settable`) and the model is told how to rename: click, Enter, type, Enter. This blocks no
   working use: the fill did nothing.
6. **A newline at the end of a name is the Return key**, only while the rename field has the keyboard.
   Elsewhere the text goes as before: in a chat, Return may send.

Left out on purpose: background selection through `AXSelected`, as in the earlier fix.

### Files

`native/desktop-mac/Sources/TentacleDesktop/`: `Input.swift` (1, 5, 6), `Windows.swift` (2, 3), `Control.swift`
(4), `main.swift` (the wiring). `packages/tools/src/desktop-wire.ts` (4, 5). No protocol change: same fields, codes and methods.

### Failure modes

| Case | Result |
|---|---|
| The action names cannot be read | A real click |
| An app does something on a press it does not offer | Now a real click: it works, but brings the window to the front |
| A field is open in window A, the action is for window B | B is raised; A's field closes without the text |
| An icon is being renamed on the desktop | Not inside the main window: raised as before |
| The field reaches past the window's edge | Raised as before, and the name is lost. Not seen: Finder wraps or clips a 124-character name |
| Text is typed before the field has opened | It goes to the file list, as for a person who types too soon |
| The field is a password field | Refused, as before |
| A newline in the middle of a name | Typed as a character, as before; Finder refuses the name |

### Tests

Red first, in `BackgroundTests`, `ServiceHostTests`, `ControlTests` and `desktop-wire.test.ts`; the last one
reads the Swift constant, so the two texts cannot drift. **Core journey:** the person asks for a Finder
change; the agent clicks, selects and types; the files change on disk. It needs a real Finder, so it is the
live run below, not a gate test.

## Execution

*— claude-opus-5-5, 2026-12-18*

**Order.** Points 1, 2 and 4 came from the repro. Point 3 came from reading `changeSince`; 5 and 6 from the
traces of the agent bench.

**Red before green.** Each seam went in with the old behaviour first: 8 assertions failed in 4 tests (1, 2, 4),
then 1 (3), 1 (5), 2 (6), and 2 in `desktop-wire.test.ts` (4, 5). All pass with the change.

**Mutations (each restored).**

```
never split: RED testANewlineAtTheEndOfANameIsTheReturnKey
split everywhere: RED testANewlineAtTheEndOfANameIsTheReturnKey
offer ignored: RED testAnElementThatOffersNoPressIsClickedForReal
labels filled: RED testTheNameOfAnItemIsNotAFieldToFill
every fill refused: RED testTheNameOfAnItemIsNotAFieldToFill
any role: RED testAnythingElseInAWindowOfItsOwnIsNotARenameField
any parent: RED testAnythingElseInAWindowOfItsOwnIsNotARenameField
any process: RED testAnythingElseInAWindowOfItsOwnIsNotARenameField
anywhere: RED testAnythingElseInAWindowOfItsOwnIsNotARenameField
field never reaches: RED testARenameFieldNamesTheMainWindowOnly, testARenameFieldOverTheMainWindowIsReachedWithoutARaise
field listed: RED testAnOpenRenameFieldIsNotListedAsAWindow
one covered text: RED testANodePastTheWindowsEdgeIsOutOfViewNotCovered
point counts as node: RED testANodePastTheWindowsEdgeIsOutOfViewNotCovered
```

**Gate.** `swift test`: 298 run, 5 skipped, 0 failures. Typecheck and lint: clean. Full `bun run test` at
`985196a24`: 28571 pass, 28 skip, 0 fail. The commit after it changes Swift files only. About one full
`swift test` in seven fails in `testAStalledSidecarNeverBlocksTheCallerAndIsKilled` («timed out waiting for
reaped»). The base commit `c91628f46` fails the same way (its 6th run), so it is an older flaky test.

### Live, scripted cases (signed helper at the granted path, no model)

| Case, in icon, list and column view | Before | After |
|---|---|---|
| Click selects | 1/3 | 3/3 |
| Rename | 0/3 | 3/3 |
| New folder with a name | 0/3 | 3/3 |
| Double click opens | 2/3 | 3/3 |
| Name and newline in one text | not run | 3/3 |
| Rename a file with a 124-character name | not run | 3/3 |
| Field open in window A, text for window B: A's file keeps its name | not run | 3/3 |

With **no** pause between steps, 9 of the first 12 passed (measured before points 5 and 6). The three misses are
⌘⇧N followed at once by the name: the field is not open yet. The `desktop_do` description tells the model to
add a `wait`.

### Live, agent bench (the local Qwen4 35B, 2 runs per task, files on disk decide)

Same model, day, Mac and harness for both; «before» is `main`'s code and helper.

| Task | Before | After |
|---|---|---|
| New folder | 0/2 | 2/2 |
| New folder, move 3 files into it | 0/2 | 1/2 |
| Rename | 0/2 | 2/2 |
| Duplicate | 2/2 | 2/2 |
| Move one file into a folder | 0/2 | 2/2 |
| New folder inside a folder | 0/2 | 2/2 |
| **Total** | **2/12** | **11/12** |

The one miss: the model pasted copies (⌘V) instead of moving, and ran out of its 25 rounds while undoing it.

**The harness was changed between runs, for both versions alike**, so earlier totals are not comparable:
- It moved its window clear of a system prompt and closed its own windows and dialogs between runs. Without
  that, one dialog made every later run fail («no Finder window»), and those runs were thrown away.
- Its broker refused ⌘⇧N and ⌘V in windows titled `Keep` and `Archive`, the sandbox's own folders. With that
  refusal still in place the totals were 2/12 before and 5/12 after.
- The model is reached through an ssh tunnel: macOS blocks the local network for a background job.

**Left on the test Mac.** The helper that was installed at the start is back (same hash). The first bench
start raised one system permission prompt, because the harness listed the Documents folders. It was not
answered; it is still on the screen. The harness copy no longer does that.

### Still open

1. **The open rename field is not in `desktop_tree`.** The model cannot see that it is open or what it
   holds. Finder selects the name without its extension, so typing `beta.txt` gives `beta.txt.txt` (2 of 5
   new-code rename runs, both before the last round). The fix is to list the field, with its value, as a focused node.
2. **A newline in `desktop_type` outside a rename field** is still typed as a character. Making it Return
   everywhere could send a chat message: the owner's decision.
3. **After an app's modal dialog opens**, actions on its windows still answer «ok» and do nothing.
4. Not run: the TextEdit tasks with this helper (the harness quits TextEdit, which may hold the owner's
   documents); macOS versions other than 27.3.

## Review

Pending: mandatory fresh-context review (load-bearing).
