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

**Correction (round 3): every one of these runs was in LIST view.** The first snapshot of each run has 163 rows (174 for the
move and nested tasks), the file `b.txt` at node 113. The harness never set the view; it was list by luck of the Mac's state.
Column view, which people also use, was not measured here. The live bench on `eb4ca9242` came up in column view (`b.txt`
at node 272) and is not comparable with this table.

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

### Round 1: REQUEST-CHANGES

*— claude-opus-5-5 (fresh context, same model as the executor: shared blind spots are possible), 2026-12-18, on
`57eb8b49c`. No live run: the live facts below come from the executor's own traces.*

One MEDIUM. The rest is LOW. The safety attacks found nothing.

**1 · MEDIUM · The rename recipe the tool now gives fails on a file that is already selected, and can give a
wrong name** (`packages/tools/src/desktop-wire.ts:763`, the new `not_settable` text: «click it, press enter,
desktop_type the new name, press enter»).
- *The click opens the field, Enter closes it.* A click on the name of a selected file is now a real one, and
  Finder answers it by opening the rename field. Trace `after-1707`, `fi-rename` 1: after the clicks at steps 10,
  17 and 22 the file's label is gone from the tree (as after a normal Enter, step 4), and after the Enter at 18
  and 23 it is back, with the old name. Steps 21 to 23 are this very text being obeyed: fill refused, click, Enter,
  field closed. A name typed next goes to the file list, where it can select another file, and the last Enter
  opens the rename of that one. The text is read right when the file is likely selected: the model clicked, then filled.
- *The extension.* A model that types the full name gets `beta.txt.txt`. Every successful agent rename that typed
  `beta.txt` pressed `cmd+a` first (`after-1707` 2, `after-1719` 1 and 2).
- *Small fix:* say both in this text: do not click a file that is already selected, and press `cmd+a` before the
  whole name. Pin both in `desktop-wire.test.ts`. Then correct «Still open» 1: it blames the extension alone, but
  that run was lost because it could not rename again. Listing the open field stays the full fix, as a follow-up.

**2 · LOW · A field drawn in the main window itself counts as a rename field** (`Windows.swift:103`). Nothing
requires `window.id != main.id`, and a frame contains itself. Checked with a throwaway test: `inlineFieldWindow`
answers 7 and `isListed(7)` is false. In an app that names no focused window and hangs its focused text area on the
application, the main window disappears from `desktop_windows`, and a final newline becomes Return, which may send a
chat. No such app was seen. Fix: one more condition and its test.

**3 · LOW · «Scroll it into view» is also said for a node under a sheet** (`main.swift:486`). The sheet passes
`requireUncovered`, the hit test on the node fails, and scrolling cannot help. Before, the tool said «covered».

**4 · LOW · The evidence needs three more sentences.**
- The broker's new allow list is `Keep` and `Archive`. On `main` a new folder stays `untitled folder`, so in
  `before-1728` four runs (`fi-newfolder` 2, `fi-move3` 1, `fi-nested` 1 and 2) were still refused a window on it.
- The scripted cases scroll and retry only when they read «scroll it into view». For a file past the edge `main`
  says «another window covers», so the column double-click could not pass there: that case tests point 4 too.
- The last three rows of the scripted table were written after the fix, and `rename` accepts `beta` or `beta.txt`.

**5 · LOW · The wiring in `inputResult` has no test.** Five mutations survive (below). Only the live run covers it.

**Is 2/12 to 11/12 fair? Yes.** Both versions were run again after the last harness change (17:14), with the same
helper binary as in the round that gave 5. That change decides only tasks that open a subfolder. On the six runs it does not touch
(new folder, rename, duplicate) the result is 2/6 before in both rounds, and 5/6 then 6/6 after. Two runs per
task is a small sample.

**Attacks that found nothing**
- *A real click on another window, or the person's.* `requireUncovered` uses the system's hit test, then the
  node itself must be under the point. The token is read again before each button press, so a pause holds.
- *The dialog rule.* Skipping `pressNode` loses nothing: `postInput` reads the dialog button under the point and
  refuses an unnamed one. A press that is not offered never goes out.
- *The new Return.* It goes through `postChords`, which reads the dialog again before the key. A name
  approved for the text does not match it, so the result is a refusal.
- *Password field, system prompt, other app.* The password and Secure Event Input checks still run on the focused
  element, for text and keys. The field must be in the frontmost app, of the same process, with the application as
  its parent, and a known focused window wins.
- *Written for Finder by name?* No: the code tests actions, roles and frames. An app that **offers** `AXPress`, says
  «success» and does nothing is still believed outside lists, as before.

**Premises.** Order of `inputResult`: TRUE. `keyboardReaches` unchanged: TRUE. `AXMainWindow` is the edited window:
measured by the executor, not re-run. «This blocks no working use» (point 5): true for Finder, not shown for others.

**Mutations** (own worktree, removed). Red, each in its own test: offer ignored, never split, split everywhere,
labels filled, any role, any parent, any process, anywhere, field listed, one covered text. **Survived**, all
wiring: `offersPress` always true, fill check dropped, split always, `aimsAtNode` false, focus fallback dropped.

**Gate.** `swift test` on the touched and dialog suites: 122 run, 1 skipped, 0 failures. `desktop-wire.test.ts`: 36
pass. Typecheck and lint: clean. Full suite not run, as briefed.

**The executor** reported honestly: the 5/12, the thrown-away runs and the open failure are all in the doc. It missed
the second cause of that failure, which its own trace shows.

## Execution, round 2 (review round 1)

*— claude-sonnet-5-5, 2026-12-18. No live run, no contact with the test Mac (another agent uses it).*

**1 · MEDIUM, rename text** (`desktop-wire.ts`, `not_settable`). Now: click once (not if the item is already
selected: a second click opens its name field), press enter if no name field is open, press cmd+a, type the whole
new name without node, press enter. No app name in it. Red first: `desktop-wire.test.ts` failed on «already
selected»; green after. **Left out:** listing the open field with its value in `desktop_tree`. The helper's tree
code is a separate piece and not small; the text covers the two failures, and the model still cannot SEE that the
field is open. «Still open» 1 stays, corrected: the 2 of 5 runs were lost because the model could not rename
again (Enter closed the field), the extension is the second cause.

**2 · field inside the main window** (`Windows.swift`, `inlineFieldWindow`): one more condition, `window.id !=
main.id`. Red: `testAFieldDrawnInTheMainWindowItselfIsNotARenameField` failed before the condition.

**3 · sheet** (`Control.swift`, `main.swift`): new pure `unreachedNodeMessage(receiver:window:)`; «scroll it into
view» only when the leased window itself is at that point, else «another window covers that spot». Red: the stub
that always said «scroll» failed `testANodeUnderASheetIsCoveredNotOutOfView` (2 assertions).

**4 · evidence text**, three facts the round-1 doc missed:
- The broker's allow list `Keep` and `Archive` is new in the harness. On `main` a new folder stays `untitled
  folder`, so four `before-1728` runs (`fi-newfolder` 2, `fi-move3` 1, `fi-nested` 1 and 2) were refused a window
  on it: part of the «before» gap is the harness, not the code.
- The scripted cases scroll and retry only on «scroll it into view». For a file past the edge `main` says «another
  window covers», so the column double-click could not pass there: that case also tests point 4 of the fix.
- The last three rows of the scripted table were written after the fix; `rename` accepts `beta` or `beta.txt`.

**5 · wiring** (`ServiceHostTests.testTheInputPathCallsItsDecisionsWithTheRealFacts`). The input path reads AX and
AppKit, which a unit test cannot drive, so the test reads `main.swift` / `Windows.swift` and requires the call sites
to pass the real facts. It is a guard on the text, not a behaviour test: said plainly. Each mutation, restored from
a `cp` backup, red in that test:

```
offersPress: true                         RED testTheInputPathCallsItsDecisionsWithTheRealFacts
fill check dropped (if false)             RED testTheInputPathCallsItsDecisionsWithTheRealFacts
split everywhere (inNameField: true)      RED testTheInputPathCallsItsDecisionsWithTheRealFacts
aimsAtNode: false                         RED testTheInputPathCallsItsDecisionsWithTheRealFacts
focus fallback dropped (return nil)       RED testTheInputPathCallsItsDecisionsWithTheRealFacts
window.id != main.id dropped              RED testAFieldDrawnInTheMainWindowItselfIsNotARenameField
```

**Gate.** `swift test` on ServiceHost, Control, Background, Input, DialogChoice, SheetReach: 119 run, 0 failures.
`desktop-wire.test.ts`: 36 pass. Typecheck and lint: clean. Full suite not run, as briefed.

**Live bench to run later (rename and move cases).** Needs the test Mac free, the helper rebuilt and pushed:

```
<repo>/.tentacle/tmp/desktop-finder-select/build.sh   # signed helper of this branch, pushes h, kit, src
<repo>/.tentacle/tmp/desktop-finder-select/bench.sh after 3 fi-rename,fi-moveone,fi-move3
```

`bench.sh <before|after> <runs> <tasks>` opens the ssh tunnel to the model and runs the harness on the test Mac.
Cases and what to check in the files on disk, not in the model's words:
1. `fi-rename`, file NOT selected: renamed to `beta.txt` (not `beta.txt.txt`), old name gone.
2. `fi-rename`, file already selected (run it once with the file pre-selected): no second click, no closed field,
   renamed once.
3. `fi-moveone`: file in the target folder, gone from the source.
4. `fi-move3`: three files moved, none pasted as copies (the one 11/12 miss).
5. A trace read: the `not_settable` text is followed, with `cmd+a` before the name.
Compare with the 11/12 table (2 runs per task there; use 3 here). Not run: a sheet over the window, an app other than Finder.

## Review, round 2: APPROVE

*— claude-opus-5-5 (the reviewer of round 1), 2026-12-18. Only the delta `e94752bbb..14b0f7852`. No live run: live
facts come from the bench traces already on disk.*

Round 1's MEDIUM and the LOW findings are fixed. Three LOW remain; none blocks.

**The new rename text, followed literally**

| Start | What happens | Basis |
|---|---|---|
| Not selected, with extension | click, Enter, `cmd+a`, `beta.txt`, Enter → `beta.txt` | trace `after-1719` run 1 |
| Already selected, no click | same from Enter on → right name | reasoned, **not run** |
| Already selected, clicked anyway | The click opens the field. Right only if Enter is skipped; with Enter the field closes (next table) | `after-1707` run 1 |
| No extension (folder) | `cmd+a` selects what was already selected → right name | reasoned, **not run** with `cmd+a` |

**`cmd+a` when the field is not open**

| Step | Effect in the file list | Basis |
|---|---|---|
| `cmd+a` | every file selected («3 of 3 selected») | `before-1728` step 17 |
| the typed name | the list jumps to ONE file | `before-1728` step 18 |
| Enter | the rename field of that file opens; nothing changes on disk | `after-1707` step 11 |

So no file is lost or renamed. What a name that matches no file does was not seen.

1. **LOW · A blind retry can rename another file** (`desktop-wire.ts:763`). After the table above a field is open on
   the file the list jumped to. `cmd+a`, name, Enter once more renames THAT one. The text also says «if no name field is open»,
   which the model is not told how to see. The tree does show it: in list view the file's name is missing from it while its field is open.
   The text could say so, and «press esc and start again» when unsure. Follow-up.
2. **LOW · The text does not say to wait after Enter.** The field takes up to 0.5 s in list view. In one
   `desktop_do` without `wait`, `cmd+a` can arrive first and give the second table.
3. **LOW · The text test is worth keeping, but it is weak.** A wrong argument at a call site, the likely mistake,
   turns it red, and a rename fails with a clear message. It does not prove the result is used: three mutations
   survive (the name check kept but its refusal made dead, the split result ignored, the call to `resolveFocus` dropped).
   The line `resolveFocus(` proves nothing, because the function's own declaration matches it: remove it or name the call.

**Mutations, red as they should be:** own-window condition dropped, always «scroll», `offersPress` true, `aimsAtNode` false.

**The other two fixes hold.** With `window.id != main.id` such an app is treated as on `main`. The sheet text reads
the receiver again only after a failure, so it can change the words, never what is clicked.

**Gate.** `swift test` on the touched suites: 123 run, 0 failures. `desktop-wire.test.ts`: 36 pass. Typecheck and lint: clean.

**The live bench must contain these three.** `bench.sh` alone has none of them: it cannot pre-select a file, and the agent
rarely meets the new text. Add them to `cases.ts`, in icon, list and column view, checking the EXACT name on disk (today's `rename`
case also accepts `beta.txt` for a typed `beta`):
1. **File already selected:** select `b.txt`, wait 1 s, then Enter, `cmd+a`, `beta.txt`, Enter, with no second click → exactly
   `beta.txt`. The same on the folder `Keep`.
2. **The text reached for real:** select `b.txt`, `desktop_type` with its node → refused with the new text and the disk unchanged; then
   let the agent go on from there → exactly `beta.txt`.
3. **Field not open:** `cmd+a`, a name, Enter in the file list → the disk unchanged. Once with a name that matches a file,
   once with one that matches none.

Then `fi-rename` and `fi-moveone`, 3 runs each, as the regression check.

## Execution, round 3 (review round 2, three LOW)

*— claude-sonnet-5-5, 2026-12-18. No live run.*

1. and 2. The rename text now says: press enter if no name field is open **and wait a moment, look: only if a name
   field is open** press cmd+a, type the whole name, press enter (a blind cmd+a and Enter could open and rename
   another file's field). Pinned in `desktop-wire.test.ts` («only if a name field is open», «wait»).
3. The empty `resolveFocus(` line is gone from the call-site test.

Harness `kit/cases.ts` (scratch, not versioned) has three new cases, not run yet: `selected` (a selected file
clicked again, cmd+a, exact name `beta.txt`, no `beta.txt.txt`), `fillrefused` (fill with node refused, then the
recipe renames), `closed` (field opened by the second click, Enter closes it, disk unchanged). Run later:
`bench`-side `bun cases.ts selected,fillrefused,closed list` on the test Mac, after `build.sh`.

### Live bench on `eb4ca9242` (claude-sonnet-5-5, 2026-12-18)

Signed helper of the branch (same Team ID) swapped in, original put back: hash `9c457c81…` checked at the end.
Harness sandbox only; no prompt touched; the Mac was idle (>15 s) when started. Same model as the earlier bench.

**Scripted cases** (no model), list and column view, 2 passes each: `rename` 4/4, `selected` 4/4, `fillrefused` 4/4,
`closed` 4/4. 16/16. No window left open.

**Agent bench** (local Qwen4 35B, 2 runs per task, files on disk decide): `fi-rename` 1/2, `fi-moveone` 1/2,
`fi-move3` 0/2 (total 2/6; the 11/12 bench had 5/6 on the same three tasks).

Why the four misses, from the traces:
- `fi-move3` 1 and 2 (harness): after ⌘⇧N the harness broker declined every look and every typing in the window
  titled «untitled folder» («the user declined: Look at “untitled folder”», «Type into “untitled folder”»); its
  allow list is `Keep` and `Archive` only. The model never reached a rename step. This is the harness' rule, not the code
  under test; not loosened here.
- `fi-rename` 2 (model): a click on `b.txt` answered «out of view» (the tree was truncated); the model then took
  other routes (Get Info, a right click, which the broker declined) and ran out of its 25 rounds. It never asked for
  a fill with a node, so the new rename text was not exercised.
- `fi-moveone` 2 (model): it chose copy and paste (⌘C, ⌘V) five times instead of a move, then tried ⌘⌫, declined by the
  broker. Same kind of miss as the one in the 11/12 table.

Not shown by this bench: the new rename text in an agent run (no run reached `not_settable`).

### Round 3, plan for the next live bench (offline, not run)

The harness now sets the view at the start of every run (`FS_VIEW`: ⌘2 list, ⌘3 column) and `interleave.sh` runs 24:
the branch head and `57eb8b49c`, 6 tasks each, in list and in column view, alternating one task at a time. A run whose
first snapshot does not have the view's row count (163/174 list, about 270 column) is repeated, not counted.

**Column view, `b.txt` «out of view»** (trace of `fi-rename` 2 on `eb4ca9242`): the first click answered «that node is out
of view … scroll it into view»; the model did not scroll (no scroll call in the run), took a screenshot (not available),
clicked the folder's column, pressed «right down», then used Get Info and a right click, and ran out of its 25 rounds.
Later in the same run a right click on the same node at the same place worked, so the node was inside the window: the
message came from the hit test missing the node (`unreachedNodeMessage`: the window itself is at that point), not from
an edge. The text is misleading for that case, and neither the tree nor any tool step brings a row into view.
Small general fix, not built: when the hit test misses a node, the helper calls `AXScrollToVisible` on it, waits a
moment, re-reads the node's frame and tries once more; only if that fails does it answer «out of view».


### Round 3, scroll into view on a missed hit test (built before the bench)

`main.swift` `inputResult` / `scrolledAim`, `Input.swift` `pointAfterScroll`, `settledFrame`. When the hit test misses
a node, the helper checks the token, asks the app to scroll the node into view (`AXScrollToVisible`), waits for the frame
to stop moving (the same frame read twice), aims at the middle of the new frame if it moved and lies inside the window,
then runs the token check, the covered check (the chosen window) and the hit test AGAIN on the new point. The dialog rule
runs on the new point at the post. Anything else answers as before («out of view» or «another window covers»).
**Cause not established offline:** the frame the tree gave is checked against the node right before (`target_changed`), so
it is not stale; a clipped column or an overlay is the likely cause, and the scroll fixes the first. The live bench shows it
by the count of «out of view» answers. Red first: the two decision functions failed as stubs (3 assertions); mutations red in
the call-site guard (post-scroll covered check dropped, new point not used).

### Live bench, round 3: `a2511a2d3` («new») against `57eb8b49c` («old»), claude-sonnet-5-5, 2026-12-18

Each build with its own matching TypeScript side (`src` and `src-old`), both helpers protocol 4, signed. View set at the
start of every run (⌘2 or ⌘3). Alternated old/new per task. One run per task and view (6 tasks), the same local Qwen4 35B.
Installed helper `9c457c81…` put back and checked. Same harness as the 11/12 run. One harness repair first: the first
start gave «no Finder window» for 12 runs, because an alert from my earlier `fi-moveone` run («can't paste an item into
itself») was still open; the harness' own tidy tool did not know a `fi-…` folder name, so I added it (scratch, not versioned) and the alert
was dismissed. Those 12 runs are thrown away.

Correction (round 3, after a second reading of the traces): the first version of this table said «list: old 6/6». That was
a counting error (the old column `duplicate` run, 219 rows, was counted as a list run). Per task, from the traces; the
broker column says which runs the harness broker declined («the user declined: …») so the model never got to try:

| View | Task | New | Old | Broker declined |
|---|---|---|---|---|
| List (163/174 rows) | newfolder | ok | ok | 0 |
| | move3 | fail | fail | 1 and 1 |
| | rename | ok | ok | 0 |
| | duplicate | ok | ok | 0 |
| | moveone | ok | ok | 0 |
| | nested | ok | ok | 0 |
| Column (312/315 rows) | newfolder | fail | fail | 5 and 2 |
| | move3 | fail | fail | 2 and 2 |
| | rename | **fail** | ok | 0 («out of view» 5 and 1) |
| | duplicate | ok | ok (219 rows, view not confirmed) | 0 |
| | moveone | ok | ok | 0 |
| | nested | fail | fail | 2 and 2 |

Totals: list 5/6 against 5/6 (without move3: 5/5 and 5/5). Column 2/6 against 3/6 (without the three tasks the broker
declined, newfolder, move3 and nested, in both builds: new 2/3, old 3/3). The one real difference is `rename` in column
view: new failed with five «out of view» answers, old passed with one.

Differences are inside the noise of one run per cell; the list column is the same except one miss (new, move3, the
same broker decline as old). Nothing is clearly worse after the first 8 runs or at the end.

**Scrolling.** The helper's scroll did not help. «Out of view» answers in column view: new 12 in 6 runs, old 3 in 5
runs. In the new runs the miss is still answered, and the clicks that worked came after the MODEL scrolled with
`desktop_mouse scroll` (at 864,803) and aimed at another node; no run shows a click that succeeded right after a miss. The
trace cannot tell whether `AXScrollToVisible` was refused or did not move the node: the helper does not log it. So
the cause is open, and the code is not shown to help; next step is to log (in the helper's own reply, no app text) whether
the scroll was performed and the frame before and after.

**Other column-view finding.** The harness broker declines the windows titled «untitled folder» (a new folder in column
view makes it the window title), 15 declines in `newfolder`, `move3` and `nested`: those tasks cannot pass in column view
with this broker, for either build.

### Round 3, decision: the scroll retry (`a2511a2d3`) is reverted

Reverted in full (code and tests, `467373102`). Reason: the live bench gave no evidence it helped («out of view» answers in
column view: 12 with it, 3 without; the only differing task, `rename`, failed with it) and the helper does not say whether the
scroll was performed or moved the node. A change that the bench cannot show to help is not shipped. The cause of the miss
stays open; `kit/probe-column.sh` (scratch, not versioned) is a deterministic probe, no model, to read it off the Mac:
for a file row in each column, the node's frame, the hit-tested element's role and frame, the enclosing scroll area's visible
rectangle, and whether the point is inside it, before and after `AXScrollToVisible`.


### Round 3, merge of main and gate (claude-sonnet-5-5, 2026-12-18)

`main` merged into the branch (`01006f665`); one conflict, `Windows.swift`: kept main's owner identity in every window row
(`ownedReply`, `hostReply`) and this branch's `isListed` guard and `Focus`. Gate on the merge: `swift test` 312 run, 5 skipped,
0 failures; typecheck and lint clean; full `bun run test` 28799 pass, 28 skip, 0 fail (no other full suite was running).

Prepared, not run: `probe-column.sh` (scratch): prepares a two-column sandbox window, then a read-only probe (about 40 s, no
model) prints, for each file row of each column, before and after `AXScrollToVisible`: the node's frame, the hit-tested
element (role, frame, whether it is the node), the enclosing scroll area's rectangle and whether the node's centre is inside it.
