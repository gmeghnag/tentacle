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

Left out on purpose: background selection through `AXSelected`, as in the earlier fix.

### Files

`native/desktop-mac/Sources/TentacleDesktop/`: `Input.swift` (1), `Windows.swift` (2, 3), `Control.swift` and
`main.swift` (4). `packages/tools/src/desktop-wire.ts` (4). No protocol change: same fields, codes and methods.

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

### Tests

Red first, in `BackgroundTests`, `ServiceHostTests`, `ControlTests` and `desktop-wire.test.ts`; the last one
reads the Swift constant, so the two texts cannot drift. **Core journey:** the person asks for a Finder
change; the agent clicks, selects and types; the files change on disk. It needs a real Finder, so it is the
live run below, not a gate test.

## Execution

*— claude-opus-5-5, 2026-12-18*

**Red before green.** The seams went in with the old behaviour: 8 assertions failed in 4 tests; then 1 for
the listing, then 1 in `desktop-wire.test.ts`. All pass with the change.

**Mutations (each restored).**

```
offer ignored:        RED testAnElementThatOffersNoPressIsClickedForReal
any role / any parent / any process / anywhere: RED testAnythingElseInAWindowOfItsOwnIsNotARenameField
field never reaches:  RED testARenameFieldNamesTheMainWindowOnly, testARenameFieldOverTheMainWindowIsReachedWithoutARaise
field listed:         RED testAnOpenRenameFieldIsNotListedAsAWindow
one covered text:     RED testANodePastTheWindowsEdgeIsOutOfViewNotCovered
point counts as node: RED testANodePastTheWindowsEdgeIsOutOfViewNotCovered
```

### Live, scripted cases (signed helper at the granted path)

| Run | Before | After |
|---|---|---|
| 4 cases × icon, list, column, 0.9 s between steps | 3/12 | **12/12** |
| Rename a file with a 124-character name, 3 views | not run | 3/3 |
| Field open in window A, text for window B | not run | 2/2: B is raised, A's file keeps its name |
| The 12 cases with **no** pause between steps | not run | 9/12 |

- The three misses are ⌘⇧N followed at once by the name: the field is not open yet. The `desktop_do`
  description already tells the model to add a `wait`.
- In column view two files were past the edge. They were refused as out of view, and passed after one scroll.
- The rows after the first ran before design point 3, except «field open in window A».

@@BENCH@@
