# fix/desktop-finder-input — Desktop control can click, select and rename in Finder

> **Status:** implementation · **NOT APPROVED: step 0 (live probe) has not run**
> **Branch:** `fix/desktop-finder-input`
> **Type:** fix · **Size:** M · **Blast:** load-bearing (the `covered` check of every pointer action) · **Suited:** Opus exec, mandatory fresh-context Review
> **Changelog:** `changelog.d/desktop-finder-input.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-17*

Desktop control failed 12 of 12 Finder runs. `docs/eval/desktop-finder-failures.md` traced this to three
defects in the Mac helper and one wording issue. The owner approved the fix on 2026-12-17 (Q1), starting
from RC2.

- **RC2:** the `covered` check takes the first on-screen window whose *frame* contains the point. On the
  second Mac, Notification Centre (layer 23) and the Dock (layer 20) each own a transparent window as
  large as the display. Every front-path mouse action was refused: 18 of 18 in the bench.
- **RC1:** while Finder's inline rename field is open, the helper finds no focused window, raises the
  window again, and the raise closes the field. The typed name is lost.
- **RC3:** a click by node is an `AXPress`. Finder's icons answer «success» and select nothing.
- **W:** the `desktop_do` description makes `"wait"` read like a step.

**Owner's Q2 result (read-only, main Mac, 1512-px display):** the same window list has 8 windows and no
Notification Centre or Dock window. RC2 does not fire there at the moment, so it depends on state or
configuration.

**Repro:** `.tentacle/tmp/desktop-finder-failures/repro.ts`, pasted in full with its output in the eval
(«Evidence 2»). E4 and E5 show RC2, E1, E2 and E6 show RC1, E4 shows RC3. It was not re-run for this plan.

**Not measured by this plan.** `ssh` to the second Mac was refused by the planner session's permission
mode, so no live check ran. Three facts are therefore open: when the full-display windows appear, what
the proposed API returns under them, and what Finder exposes through accessibility. Step 0 measures them.

## Implementation

*— claude-opus-5-5, 2026-12-17*

### Load-bearing assumption

**`NSWindow.windowNumber(at:belowWindowWithWindowNumber: 0)` returns the leased window when only a
transparent system window lies above it, and returns the cover when a real one does.**

- *Documented:* the macOS 27.2 SDK header (`AppKit/NSWindow.h:634`) says it returns «the number of the
  frontmost window that would be hit by a mouseDown at the screen location», possibly «a window in
  another application». That is the question `covered` has to answer.
- *Not proven:* its result under the Notification Centre and Dock windows, under a banner, and for a
  window with `ignoresMouseEvents`. The header does not mention these cases. Step 0 decides.

### Preconditions

- The current check: `requireUncovered` (`main.swift:335-340`) calls `windowFrames()`
  (`Actions.swift:112-117`, every layer) and `windowAt` (`Control.swift:335-337`, first frame that
  contains the point). It has one call site (`main.swift:434`), which runs after `ensureFocus` and
  before any post.
- A drag is checked at both ends (`mouseReach`, `Control.swift:342-346`). This stays.
- The helper runs an AppKit main loop (`main.swift:81-82`) and handles requests off it
  (`main.swift:135`). `MainActor.run` from a request is already used (`Actions.swift:285`, `:292`).
- The helper's only own window today is the status item with its menu (`StatusItem.swift:16`, `:39`).
  Nothing in `Sources/` sets `ignoresMouseEvents`.
- `focusedWindowID()` (`Windows.swift:52-64`) reads only `kAXFocusedWindowAttribute` of the frontmost
  app. `keyboardReachesNow` (`main.swift:285-297`) and the `windows` listing (`Windows.swift:22`) use it.
- `pressElement` (`Input.swift:407-409`) trusts the `.success` result. If it returns false, the click
  falls through to the front path (`main.swift:422-428`).
- AX actions, AX writes and `CGEvent` may appear only in `Actions.swift`, `Control.swift` and
  `Input.swift` (`scripts/test/desktop-helper-readonly.test.ts:20`).
- The Windows helper already asks for the receiving window (`WindowFromPoint`,
  `native/desktop-win/src/actions.rs:208-221`), so RC2's frame-list defect is not there. No change.

### Step 0 — live probe (gate, before any product code)

On the second Mac only, holding `.tentacle/tmp/m1-desktop.lock`. Scratch code goes in
`.tentacle/tmp/desktop-finder-input/`. Paste the script and its output into Execution.

**P1, the window matrix.** For each state, record two things at the centre of a leased Finder window:
the `CGWindowList` rows that contain the point (owner, layer, frame), and the number `windowNumber(at:)`
returns. This also answers **when** the full-display windows appear.

| State | Expected receiver |
|---|---|
| At rest, no notification | leased window |
| Banner on screen, point beside it | leased window |
| Banner on screen, point on it | the banner's window |
| Notification Centre open, point on its panel | not the leased window |
| Dock shown, and set to auto-hide; point away from it | leased window |
| Point on the visible Dock, over a window that extends under it | the Dock's window |
| Another app's window, or a floating panel, over the point | that window |
| A test panel with `ignoresMouseEvents = true` over the point | leased window |
| The same panel with `ignoresMouseEvents = false` | the panel |
| The helper's status menu open, point on it | the menu's window |
| After logout and login; after `killall NotificationCenter` and `killall Dock` | leased window |

Record the macOS version, display size and Dock settings as well. For the click-through panel, also post
one real click and confirm that Finder receives it.

**P2, the rename field.** After ⌘⇧N, print Finder's `AXFocusedWindow` result code, its
`AXFocusedUIElement` (role), and the window numbers of that element's `AXWindow` and
`AXTopLevelUIElement`.

**P3, the icons.** Print the action names of `AXImage "a.txt"` and the roles of its ancestors up to the
window. Do the same for a row in Finder's list view.

**Stop rules.**
- A P1 row where a real cover returns the leased window: stop. The API is unsafe here.
- A P1 row where a transparent window is returned: stop. Return to the planner with the output; the
  candidate is then `AXUIElementCopyElementAtPosition`, which has not been examined for this purpose.
- P2 gives no path from the focused element to the target window: stop RC1 only. RC2 can still land.

### Design

**Slice 1: RC2 (lands first, on its own).** Replace «first frame that contains the point» with «the
window that would receive the click».

- `Control.swift`, pure: `uncovered(_ points: [CGPoint], window: String, receiver: (CGPoint) -> Int?) -> Bool`.
  It is true only if every point's receiver is the leased window. `nil`, 0 and any other number mean
  covered, so the check fails closed.
- `Control.swift`, pure: `appKitPoint(_ point: CGPoint, primaryHeight: CGFloat) -> CGPoint`. The wire is
  top-left based and AppKit is bottom-left based: `y = primaryHeight - point.y`, the same conversion as
  `displaysJSON` (`Windows.swift:83-97`). It also holds for displays left of or above the primary one.
- `Actions.swift`: `clickReceiver(_:)`, on the main actor, calls `windowNumber(at:)`. With no screen it
  returns `nil`.
- `main.swift`: `requireUncovered` becomes `async` and runs inside one `MainActor.run`. Its position
  after `ensureFocus`, its error code and its message do not change.
- Remove `windowFrames`, `windowFrame(fromRow:)`, `WindowFrame` and `windowAt`, which have no other
  production caller.

No window is skipped by app name, layer, size or alpha. A list such as «ignore Notification Centre and
the Dock» would let a click land on a real banner or on the Dock itself. This way the result does not
depend on knowing when those windows exist.

**The helper's own windows.** A future pointer overlay must set `ignoresMouseEvents = true`; it is then
not a receiver and does not block. The open status menu does take clicks, so it still blocks.

**Slice 2: RC1.** `focusedWindowID()` gets a fallback: if `AXFocusedWindow` gives no window number, use
the window of the frontmost app's `AXFocusedUIElement` (`AXWindow`, then `AXTopLevelUIElement`).

- The choice is a pure function in `Windows.swift`:
  `resolveFocus(window: CGWindowID?, element: () -> CGWindowID?) -> CGWindowID?`. A known focused window
  always wins, so focus in another window is never overridden.
- `keyboardReaches` does not change. The `windows` listing becomes correct during a rename too.
- The password and Secure Event Input checks still run before typing (`main.swift:436-449`).

**Slice 3: RC3 (after slice 1, because it needs a working front click).** Press only where a press means
«activate». A pure function in `Input.swift`, `pressesInBackground(role:actions:ancestorRoles:)`, returns
false when:

- the element does not list `AXPress`; or
- it is a content item (`AXImage`, `AXStaticText`, `AXCell`, `AXRow`, `AXGroup`) inside an `AXList`,
  `AXTable`, `AXOutline`, `AXBrowser` or `AXGrid`, where a click means «select».

False sends the click down the existing front path, with the `covered` check. Buttons and other controls
inside a list keep the background press. P3 confirms the role names before they are coded.

**Slice 4: W.** In `packages/tools/src/desktop.ts:2453`, replace the `"wait"` clause with:
`any step may carry "wait": milliseconds to let the app react before it, e.g. {"do":"keys","keys":"enter","wait":500}; there is no "wait" step`.

#### Orchestrator decisions

Recommended options, chosen under the owner's delegation. They take effect when step 0 passes.

1. **Ask the system who receives the click**, rather than keep a list of windows to ignore.
2. **No second gate on the window list.** The eval suggested keeping one for layers that draw. It would
   bring back the guess about which windows matter, and a real banner is already a receiver (P1 checks).
3. **«The helper's own windows» means its click-through windows.** Excluding every own window would let
   a click land on the open status menu, which holds the person's stop control.
4. **A click on a list item may now bring its window to the front** and move the pointer. Today the same
   click does nothing and reports success. Background selection through `AXSelectedChildren` is left out.

None of these weakens an AGENTS §7 trust rule, so there are no owner questions.

### Files

1. `native/desktop-mac/Sources/TentacleDesktop/Control.swift`: slice 1 pure functions; remove the old ones.
2. `native/desktop-mac/Sources/TentacleDesktop/Actions.swift`: `clickReceiver`; remove the frame list.
3. `native/desktop-mac/Sources/TentacleDesktop/main.swift`: `requireUncovered`; the press decision.
4. `native/desktop-mac/Sources/TentacleDesktop/Windows.swift`: `resolveFocus` and its use.
5. `native/desktop-mac/Sources/TentacleDesktop/Input.swift`: `pressesInBackground`.
6. `native/desktop-mac/Tests/TentacleDesktopTests/`: `ControlTests`, `WindowRowsTests`, `ServiceHostTests`, `BackgroundTests`.
7. `packages/tools/src/desktop.ts` and `packages/tools/test/desktop-do.test.ts`.
8. `changelog.d/desktop-finder-input.fixed.md`.

No protocol change: no field, error code or method is added.

### Failure modes

| Case | Result |
|---|---|
| The API returns 0, or there is no screen | `covered`; nothing is posted |
| A banner appears before the check | `covered` |
| A banner appears between the check and the post | The click can land on it. This gap exists today; the new check does not close it |
| A drag starts clear and ends on a cover | `covered` before the button goes down |
| The status menu is open | `covered` on the menu; elsewhere the check passes, as it does today |
| A second display, left of or above the primary | Handled by `appKitPoint`, with negative coordinates tested |
| The person stops while the check waits for the main actor | `postMouse` checks the token again before it posts |
| Focus is in another window of the same app | The known focused window wins, so the helper raises the target as today |
| Neither focus attribute gives a window | `nil`, so the helper raises the window as today |
| Reading an element's actions or ancestors fails | No background press; the front path and its checks apply |

### Tests

Each is shown red on the old behaviour first. For slices 1 to 3, extract the seam with the old logic
inside, see the assertion fail, then change the logic.

**RC2 (`ControlTests`)**
- Not covered: the window list has full-display Notification Centre and Dock windows on top, and the
  receiver is the leased window. Red with the frame list.
- Covered: the receiver is a banner, another app's panel, the Dock or the helper's own menu.
- Covered: the receiver is `nil` or 0.
- Covered: a drag whose end point has another receiver.
- `appKitPoint`: primary display, a display above, a display to the left.
- Mutations that must turn a test red: always return true; accept `nil`; check only the first point;
  drop the vertical flip.

These tests pin our decision, not the system call. The system call is covered only by P1, which is
repeated against the built helper after slice 1.

**RC1 (`ServiceHostTests`)**
- No focused window, focused element in the target: reached, and `focusOutcome` never raises.
- Focused window is another window, element in the target: not reached.
- Neither known: not reached.

**RC3 (`BackgroundTests`)**
- `AXImage` in `AXList` with `AXPress` listed: front path. Red today.
- `AXButton` in `AXTable` with `AXPress`: background.
- Any role without `AXPress`: front path.

**W (`desktop-do.test.ts`)**
- The description contains «there is no "wait" step», and a step `{"do":"wait"}` is still refused.

**Core journey (one client: the agent acting on the Mac).** *The person asks for a Finder change; the
agent clicks, selects and types; the files change on disk.* It needs a real Finder, so it is a live run,
not a gate test. After each slice, re-run the eval's E1 to E7. At the end, run on the second Mac:

`bun .tentacle/tmp/desktop-early-done/early.ts --mode=agent --runs=2 --label=finder-after --tasks=fi-newfolder,fi-move3,fi-rename,fi-duplicate,fi-moveone,fi-nested`

Same model, text shim and no screenshots, as in the eval.

| Measure | Before (eval) | After |
|---|---|---|
| Finder runs passed | 0/12 | to record |
| Front-path mouse actions refused `covered` | 18/18 (whole bench) | to record; each refusal explained by a real cover |

Target: newfolder, move3, rename and duplicate pass. Classify any other failure as the eval does. Also
run the TextEdit tasks once, since they passed 32/32 before.

## Execution

Not started.

## Review

Not started.
