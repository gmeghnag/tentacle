# fix/desktop-finder-input — Desktop control can click, select and rename in Finder

> **Status:** implementation · **step 0: P1 passed (slice 1 may start); P2/P3 blocked: no AX over ssh**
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

### Step 0: live probes (P1 run; P2 and P3 not run)

*— claude-opus-5-5, 2026-12-17*

Ran on the second test Mac only, 15:45–16:00 (macOS 27.2.1) and again 19:40 (after a reboot onto macOS
27.3), holding `.tentacle/tmp/m1-desktop.lock`. The script is `.tentacle/tmp/desktop-finder-input/probe.swift`,
run over ssh. It needs no TCC grant: it reads `CGWindowListCopyWindowInfo(1|16, 0)` without names and calls
`NSWindow.windowNumber(at:belowWindowWithWindowNumber: 0)`, the plan's API, at a wire (top-left) point
flipped with `primaryHeight - y`. One screenshot per window went through the bench helper's `shot`
(`shot.ts`, Screen Recording grant). Display 1728×1117 pt, single screen; Dock at default settings
(no `autohide`, `orientation` or `tilesize` key), visible at the bottom.

**P1 result: the load-bearing assumption holds in every row that was run. No stop rule fired.**

| State | `windowNumber(at:)` | Old `windowAt` (first frame) | Expected |
|---|---|---|---|
| At rest, Finder centre, NC (layer 23) and Dock (layer 20) full-display windows on top | Finder #2514 | NC #41 | ✓ |
| Empty desktop | 46, not in the on-screen list (the desktop) | NC #41 | ✓ not a leased window |
| Point on the visible Dock | Dock #37 | NC #41 | ✓ |
| Borderless normal window extending under the Dock, point on the Dock | Dock #37 | NC #41 | ✓ |
| Another app's normal window over the Finder centre | that window #5097 | NC #41 | ✓ |
| Floating panel, `ignoresMouseEvents = false` | the panel #5098 | NC #41 | ✓ |
| Floating panel, `ignoresMouseEvents = true` | Finder #2514 | NC #41 | ✓ |
| An open `NSMenu` (stand-in for the helper's status menu), point on its first item | 5103, not in the on-screen list (the listed menu row is #5104) | menu #5104 | ✓ not the leased window, so `covered` (fail-closed rule) |
| Persistent notifications on screen (two Chrome permission alerts), point on them | NC #41 | NC #41 | ✓ |
| Real system banner («updated to macOS 27.3»), point on it | NC #22 | NC #22 | ✓ |
| The same banner, point beside it (over a full-screen Terminal) | Terminal #69 | NC #22 | ✓ |
| After `killall NotificationCenter` (new NC window #5121), Finder centre | Finder #2514 | NC #5121 | ✓ |
| After a reboot (stands in for logout and login), full-screen Terminal centre | Terminal #69 | NC #22 | ✓ |

**Rows not run (as-built gaps, none of them a stop):**
- *Notification Centre panel open.* Opening it needs a click on the menu-bar clock or fn+N, and ssh cannot
  post events. The banner rows show that NC's receiving region is the drawn content, so the open panel
  should behave the same. Unverified.
- *Dock auto-hide shown/hidden* and *`killall Dock`.* Not toggled. After the reboot the screen was in a
  full-screen space with no Dock window at all.
- *A real click through the `ignoresMouseEvents` panel.* The current helper refuses it (old `windowAt` →
  NC #41), and ssh has no event-posting grant. Run it against the built helper after slice 1, as the plan
  already says.
- *The helper's own status menu.* Replaced by an `NSMenu` popped up by the probe; same window type.

**When the full-display windows appear (owner's question).** Same macOS on both Macs (27.2.1 at the time
of the owner's check).
- *Notification Centre (layer 23, full display).* It is on screen while a notification is drawn. At
  15:45 there were two persistent «"Google Chrome for Testing" Notifications» permission alerts
  (screenshot of #41). They never time out, which is why the bench always saw the window. At 19:40 the
  window held the «updated to macOS 27.3» alert. It receives clicks only where a notification is drawn
  (grid below). The main Mac had no notification on screen during the owner's three checks.
- *Dock (layer 20, full display).* It is the Dock itself, on screen whenever the Dock is (screenshot of
  #37). It receives clicks only over the drawn Dock. After the reboot, Terminal was in a full-screen space:
  the list showed `MenuBarAgent`, Window Server, NC and Terminal, and **no Dock window**. That is the
  owner's main-Mac signature («MenuBarAgent / Window Server / Chrome / Terminal only»), so the owner's
  checks were most likely taken in a full-screen space. Not verified on the main Mac (out of scope here):
  one look at whether the Dock was visible during the check would confirm it.
- So RC2 fires on any Mac whenever the Dock is visible, or whenever any notification is on screen. It is
  not specific to the M1.

**P2 and P3: not run. Blocked by access.** Over ssh the process is not AX-trusted: `AXIsProcessTrusted()`
is `false`, and the TCC database records `kTCCServiceAccessibility` for `/usr/libexec/sshd-keygen-wrapper`
as denied (auth 0). The only AX grants are the helper binaries (`~/bench-b1`, `~/bench-b2`, `~/tentacle`
`dist/tentacle-desktop`) and `~/keep-active/nudge`, all pinned by cdhash. The helper's `tree` and
`windows` give role, depth, name and `focused`, but no action names, no `AXFocusedWindow` error code and
no `AXWindow`/`AXTopLevelUIElement` of the focused element. The P2 stop rule therefore neither fired nor
passed: it is unmeasured. Options (planner or owner decision): (a) the owner grants Accessibility once to
a probe binary on the second Mac (ad-hoc, so the grant is pinned to one build); (b) measure P2/P3 through
the built helper after slices 2 and 3, with the slice's own logging as the probe.

**Stray finding.** Of 12 rows after the reboot, `#73 Terminal layer=0 alpha=0.0 frame=(0,33 1728x32)` is
an alpha-0 strip under the menu bar of a full-screen app. `windowNumber(at:)` did not return it at y=72.
A point at y 33–65 was not probed.

**Raw output** (abridged to the probe lines; full files in `.tentacle/tmp/desktop-finder-input/*.out`):

```
--- at rest, 15:45, macOS 27.2.1
macOS Version 27.2.1 (Build 26B131); screens=["(0.0, 0.0, 1728.0, 1117.0)"]; primaryH=1117.0
on-screen rows: 12
  #2 Window Server layer=2147483630 alpha=1.0 frame=(827,489 28x40)
  #6 Window Server layer=24 alpha=1.0 frame=(0,0 1728x33)
  #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
  #37 Dock layer=20 alpha=1.0 frame=(0,0 1728x1117)
  #2514 Finder layer=0 alpha=1.0 frame=(491,260 920x436)
  #2237 Finder layer=0 alpha=1.0 frame=(462,231 920x436)
  #2263 System Settings layer=0 alpha=1.0 frame=(494,33 740x994)
  #2235 Finder layer=0 alpha=1.0 frame=(433,202 920x436)
  #2233 Finder layer=0 alpha=1.0 frame=(404,173 920x436)
  #56 Notification Centre layer=-2147483601 alpha=1.0 frame=(8,221 360x180)
  #55 Notification Centre layer=-2147483601 alpha=1.0 frame=(188,41 180x180)
  #54 Notification Centre layer=-2147483601 alpha=1.0 frame=(8,41 180x180)
macOS Version 27.2.1 (Build 26B131); screens=["(0.0, 0.0, 1728.0, 1117.0)"]; primaryH=1117.0
[rest, centre of front Finder #2514] point=(951,478) windowNumber(at:)=2514 -> #2514 Finder layer=0 alpha=1.0 frame=(491,260 920x436)
   first frame containing (old windowAt): #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
   contains: #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
   contains: #37 Dock layer=20 alpha=1.0 frame=(0,0 1728x1117)
   contains: #2514 Finder layer=0 alpha=1.0 frame=(491,260 920x436)
   contains: #2237 Finder layer=0 alpha=1.0 frame=(462,231 920x436)
   contains: #2263 System Settings layer=0 alpha=1.0 frame=(494,33 740x994)
   contains: #2235 Finder layer=0 alpha=1.0 frame=(433,202 920x436)
   contains: #2233 Finder layer=0 alpha=1.0 frame=(404,173 920x436)
macOS Version 27.2.1 (Build 26B131); screens=["(0.0, 0.0, 1728.0, 1117.0)"]; primaryH=1117.0
[rest, empty desktop (no app window)] point=(100,700) windowNumber(at:)=46 -> not in on-screen list
   first frame containing (old windowAt): #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
   contains: #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
   contains: #37 Dock layer=20 alpha=1.0 frame=(0,0 1728x1117)
macOS Version 27.2.1 (Build 26B131); screens=["(0.0, 0.0, 1728.0, 1117.0)"]; primaryH=1117.0
[rest, on visible Dock] point=(864,1100) windowNumber(at:)=37 -> #37 Dock layer=20 alpha=1.0 frame=(0,0 1728x1117)
   first frame containing (old windowAt): #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
   contains: #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
   contains: #37 Dock layer=20 alpha=1.0 frame=(0,0 1728x1117)
--- panels / other windows
[another app normal window over Finder centre] point=(951,478) windowNumber(at:)=5097 -> #5097 probe layer=0 alpha=1.0 frame=(851,396 200x132)
   first frame containing (old windowAt): #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
[floating panel ignoresMouseEvents=false over Finder centre] point=(951,478) windowNumber(at:)=5098 -> #5098 probe layer=3 alpha=1.0 frame=(851,396 200x132)
   first frame containing (old windowAt): #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
[floating panel ignoresMouseEvents=true over Finder centre] point=(951,478) windowNumber(at:)=2514 -> #2514 Finder layer=0 alpha=1.0 frame=(491,260 920x436)
   first frame containing (old windowAt): #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
[normal window extending under the Dock, point on the Dock] point=(864,1100) windowNumber(at:)=37 -> #37 Dock layer=20 alpha=1.0 frame=(0,0 1728x1117)
   first frame containing (old windowAt): #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
[normal window extending under the Dock, point above the Dock] point=(864,950) windowNumber(at:)=5101 -> #5101 probe layer=0 alpha=1.0 frame=(700,778 330x249)
   first frame containing (old windowAt): #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
--- Dock (borderless window under it), menu, osascript banner (not shown: Script Editor is not a registered
--- notification source over ssh, so the banner rows were taken from the real alerts instead)
[borderless normal window extending under the Dock, point on the Dock] point=(864,1100) windowNumber(at:)=37 -> #37 Dock layer=20 alpha=1.0 frame=(0,0 1728x1117)
   first frame containing (old windowAt): #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
[menu open, point on its first item] point=(991,490) windowNumber(at:)=5103 -> not in on-screen list
   first frame containing (old windowAt): #5104 probe layer=101 alpha=1.0 frame=(876,398 283x232)
menu closed
new rows seen: 0
--- receiver grid at rest, 32-pt cells (N top-left = desktop widgets #54-56, N top-right = NC #41 alerts,
--- D = drawn Dock only)
   16 WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW
   48 ...............SSSSSSSSSSSSSSSSSSSSSSSS....NNNNNNNNNN.
   80 NNNNNNNNNNN....SSSSSSSSSSSSSSSSSSSSSSSS....NNNNNNNNNN.
  112 NNNNNNNNNNN....SSSSSSSSSSSSSSSSSSSSSSSS....NNNNNNNNNN.
  144 NNNNNNNNNNN....SSSSSSSSSSSSSSSSSSSSSSSS....NNNNNNNNNN.
  176 NNNNNNNNNNN.FFFSSSSSSSSSSSSSSSSSSSSSSSSFF..NNNNNNNNNN.
  208 NNNNNNNNNNN.FFFSSSSSSSSSSSSSSSSSSSSSSSSFFF............
  240 NNNNNNNNNNN.FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF...........
  272 NNNNNNNNNNN.FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  304 NNNNNNNNNNN.FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  336 NNNNNNNNNNN.FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  368 NNNNNNNNNNN.FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  400 ............FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  432 ............FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  464 ............FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  496 ............FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  528 ............FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  560 ............FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  592 ............FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  624 .............FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  656 ..............FFFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  688 ...............FFFFFFFFFFFFFFFFFFFFFFFFFFFFF..........
  720 ...............SSSSSSSSSSSSSSSSSSSSSSSS...............
  752 ...............SSSSSSSSSSSSSSSSSSSSSSSS...............
  784 ...............SSSSSSSSSSSSSSSSSSSSSSSS...............
  816 ...............SSSSSSSSSSSSSSSSSSSSSSSS...............
  848 ...............SSSSSSSSSSSSSSSSSSSSSSSS...............
  880 ...............SSSSSSSSSSSSSSSSSSSSSSSS...............
  912 ...............SSSSSSSSSSSSSSSSSSSSSSSS...............
  944 ...............SSSSSSSSSSSSSSSSSSSSSSSS...............
  976 ...............SSSSSSSSSSSSSSSSSSSSSSSS...............
 1008 ...............SSSSSSSSSSSSSSSSSSSSSSSS...............
 1040 .........DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD.........
 1072 .........DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD.........
 1104 .........DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD.........
  #37 Dock layer=20 alpha=1.0 frame=(0,0 1728x1117)
  #2235 Finder layer=0 alpha=1.0 frame=(433,202 920x436)
  #2237 Finder layer=0 alpha=1.0 frame=(462,231 920x436)
  #2233 Finder layer=0 alpha=1.0 frame=(404,173 920x436)
  #2514 Finder layer=0 alpha=1.0 frame=(491,260 920x436)
  #55 Notification Centre layer=-2147483601 alpha=1.0 frame=(188,41 180x180)
  #6 Window Server layer=24 alpha=1.0 frame=(0,0 1728x33)
  #41 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
  #56 Notification Centre layer=-2147483601 alpha=1.0 frame=(8,221 360x180)
  #54 Notification Centre layer=-2147483601 alpha=1.0 frame=(8,41 180x180)
  #2263 System Settings layer=0 alpha=1.0 frame=(494,33 740x994)
--- killall NotificationCenter
  #5121 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
  #5121 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
  #5121 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
[after killall NotificationCenter: Finder centre] point=(951,478) windowNumber(at:)=2514 -> #2514 Finder layer=0 alpha=1.0 frame=(491,260 920x436)
   first frame containing (old windowAt): #5121 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
[after killall NotificationCenter: alert spot] point=(1560,90) windowNumber(at:)=5121 -> #5121 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
   first frame containing (old windowAt): #5121 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
--- after reboot, 19:40, macOS 27.3 (full-screen Terminal; no Dock window)
macOS Version 27.3 (Build 26C62); screens=["(0.0, 0.0, 1728.0, 1117.0)"]; primaryH=1117.0
on-screen rows: 6
  #6 Window Server layer=2147483630 alpha=1.0 frame=(270,373 9x18)
  #81 MenuBarAgent layer=25 alpha=1.0 frame=(0,0 1728x33)
  #78 Window Server layer=24 alpha=1.0 frame=(0,0 1728x33)
  #22 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
  #73 Terminal layer=0 alpha=0.0 frame=(0,33 1728x32)
  #69 Terminal layer=0 alpha=1.0 frame=(0,33 1728x1084)
   24 MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM
   72 TTTTTTTTTTTTTTTTTTTTTTTTTTTTNNNNNNNN
  120 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  168 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  216 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  264 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  312 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  360 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  408 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  456 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  504 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  552 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  600 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  648 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  696 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  744 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  792 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  840 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  888 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  936 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  984 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
 1032 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
 1080 TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT
  #22 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
  #69 Terminal layer=0 alpha=1.0 frame=(0,33 1728x1084)
  #81 MenuBarAgent layer=25 alpha=1.0 frame=(0,0 1728x33)
[system banner on screen, point on it] point=(1540,72) windowNumber(at:)=22 -> #22 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
   first frame containing (old windowAt): #22 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
[system banner on screen, point beside it (Terminal)] point=(1200,72) windowNumber(at:)=69 -> #69 Terminal layer=0 alpha=1.0 frame=(0,33 1728x1084)
   first frame containing (old windowAt): #22 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
[full-screen Terminal centre] point=(864,600) windowNumber(at:)=69 -> #69 Terminal layer=0 alpha=1.0 frame=(0,33 1728x1084)
   first frame containing (old windowAt): #22 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
[full-screen space, bottom edge (no Dock)] point=(864,1100) windowNumber(at:)=69 -> #69 Terminal layer=0 alpha=1.0 frame=(0,33 1728x1084)
   first frame containing (old windowAt): #22 Notification Centre layer=23 alpha=1.0 frame=(0,0 1728x1117)
```

<details><summary><code>probe.swift</code> (as run)</summary>

```swift
// fix/desktop-finder-input step 0, P1 probe. Runs ONLY on the second test Mac (over ssh).
// Needs no TCC grant: CGWindowList without names + NSWindow.windowNumber(at:).
//   probe list                       all on-screen rows (1|16)
//   probe at LABEL X Y [X Y ...]     rows containing each point + windowNumber(at:) there
//   probe window LABEL X Y W H LEVEL IGN SECS PX PY   own window (LEVEL normal|floating, IGN 0|1), probe PX,PY after 0.6 s
//   probe menu X Y SECS              pop up an NSMenu at X,Y and probe its first item while it is open
//   probe banner FX FY SECS          post a notification, then probe each new row's centre and FX,FY
//   probe watch SECS                 print row-set changes every 250 ms
// Coordinates are the wire's: CG global, top-left of the primary display.
import AppKit

let args = Array(CommandLine.arguments.dropFirst())
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

func primaryH() -> CGFloat { NSScreen.screens.first?.frame.height ?? 0 }
func rows() -> [[String: Any]] {
    (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
}
func num(_ r: [String: Any]) -> Int { (r[kCGWindowNumber as String] as? Int) ?? -1 }
func rect(_ r: [String: Any]) -> CGRect {
    guard let b = r[kCGWindowBounds as String] as? NSDictionary, let c = CGRect(dictionaryRepresentation: b) else { return .null }
    return c
}
func desc(_ r: [String: Any]) -> String {
    let o = (r[kCGWindowOwnerName as String] as? String) ?? "?"
    let l = (r[kCGWindowLayer as String] as? Int) ?? -99
    let a = (r[kCGWindowAlpha as String] as? Double) ?? -1
    let b = rect(r)
    return "#\(num(r)) \(o) layer=\(l) alpha=\(a) frame=(\(Int(b.minX)),\(Int(b.minY)) \(Int(b.width))x\(Int(b.height)))"
}
func receiver(_ x: Double, _ y: Double) -> Int {
    NSWindow.windowNumber(at: NSPoint(x: x, y: Double(primaryH()) - y), belowWindowWithWindowNumber: 0)
}
func probe(_ label: String, _ x: Double, _ y: Double) {
    let n = receiver(x, y)
    let all = rows()
    let containing = all.filter { rect($0).contains(CGPoint(x: x, y: y)) }
    let recv = all.first { num($0) == n }
    print("[\(label)] point=(\(Int(x)),\(Int(y))) windowNumber(at:)=\(n) -> \(recv.map(desc) ?? "not in on-screen list")")
    print("   first frame containing (old windowAt): \(containing.first.map(desc) ?? "none")")
    for r in containing { print("   contains: \(desc(r))") }
}
func d(_ i: Int) -> Double { Double(args[i]) ?? 0 }
func later(_ s: Double, _ f: @escaping () -> Void) { DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }

print("macOS \(ProcessInfo.processInfo.operatingSystemVersionString); screens=\(NSScreen.screens.map { "\($0.frame)" }); primaryH=\(primaryH())")
switch args.first ?? "list" {
case "list":
    let all = rows()
    print("on-screen rows: \(all.count)")
    for r in all { print("  \(desc(r))") }
case "at":
    var i = 2
    while i + 1 < args.count { probe(args[1], d(i), d(i + 1)); i += 2 }
case "window":
    let (x, y, w, h) = (d(2), d(3), d(4), d(5))
    let win = NSPanel(contentRect: NSRect(x: x, y: Double(primaryH()) - y - h, width: w, height: h),
                      styleMask: args[6].hasSuffix("-b") ? [.borderless, .nonactivatingPanel] : [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
    win.level = args[6].hasPrefix("floating") ? .floating : .normal
    win.ignoresMouseEvents = args[7] == "1"
    win.backgroundColor = .systemTeal
    win.hidesOnDeactivate = false
    win.orderFrontRegardless()
    later(0.6) {
        print("own window #\(win.windowNumber) level=\(args[6]) ignoresMouseEvents=\(win.ignoresMouseEvents)")
        probe(args[1], d(9), d(10))
    }
    later(d(8)) { exit(0) }
    app.run()
case "menu":
    let menu = NSMenu()
    for t in ["probe item one", "probe item two", "probe item three"] { menu.addItem(withTitle: t, action: nil, keyEquivalent: "") }
    let (x, y) = (d(1), d(2))
    let t = Timer(timeInterval: 0.8, repeats: false) { _ in
        probe("menu open, point on its first item", x + 40, y + 12)
        menu.cancelTracking()
    }
    RunLoop.main.add(t, forMode: .common)
    later(0.1) {
        _ = menu.popUp(positioning: nil, at: NSPoint(x: x, y: Double(primaryH()) - y), in: nil)
        print("menu closed")
        exit(0)
    }
    later(d(3)) { exit(0) }
    app.run()
case "banner":
    let before = Set(rows().map(num))
    let (fx, fy) = (d(1), d(2))
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
    p.arguments = ["-e", "display notification \"step 0 probe\" with title \"desktop-finder-input\""]
    try? p.run()
    var seen = Set<Int>()
    let end = Date().addingTimeInterval(d(3))
    Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
        for r in rows() where !before.contains(num(r)) && !seen.contains(num(r)) {
            seen.insert(num(r))
            let b = rect(r)
            print("new row: \(desc(r))")
            probe("banner: point on it", b.midX, b.midY)
            probe("banner: leased point beside it", fx, fy)
        }
        if Date() > end { print("new rows seen: \(seen.count)"); exit(0) }
    }
    app.run()
case "grid":
    // one char per STEP px cell: receiver's owner initial (N=Notification Centre, D=Dock, F=Finder, S=System Settings, W=Window Server, p=probe), '.' = not in list (desktop)
    let step = Double(args.count > 1 ? args[1] : "48") ?? 48
    let all = rows()
    var legend = [Int: String]()
    var y = step / 2
    while y < Double(primaryH()) {
        var line = ""
        var x = step / 2
        while x < Double(NSScreen.screens.first?.frame.width ?? 0) {
            let n = receiver(x, y)
            if let r = all.first(where: { num($0) == n }) {
                let o = (r[kCGWindowOwnerName as String] as? String) ?? "?"
                line += String(o.first ?? "?")
                legend[n] = desc(r)
            } else { line += "." }
            x += step
        }
        print(String(format: "%5.0f ", y) + line)
        y += step
    }
    for (_, v) in legend { print("  \(v)") }
case "watch":
    var last = Dictionary(uniqueKeysWithValues: rows().map { (num($0), desc($0)) })
    print("start: \(last.count) rows"); for v in last.values.sorted() { print("  \(v)") }
    let end = Date().addingTimeInterval(d(1))
    Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
        let now = Dictionary(uniqueKeysWithValues: rows().map { (num($0), desc($0)) })
        for (k, v) in now where last[k] == nil { print("\(Date()) + \(v)") }
        for (k, v) in last where now[k] == nil { print("\(Date()) - \(v)") }
        last = now
        if Date() > end { exit(0) }
    }
    app.run()
default:
    print("unknown")
}
```

</details>

**Conclusion for the planner.** Slice 1 (RC2) is cleared to start: the API answered «who receives the
click» correctly under NC, the Dock, banners, panels, click-through panels and menus. Slices 2 and 3
remain gated on P2/P3, which need an AX-trusted probe (option a or b above). Add to the plan: the receiver
number can be a window that is not in the on-screen list (the menu case), and the fail-closed rule already
covers it, so keep «any other number ⇒ covered» exactly. The lock had already been removed by another
party by the time this run released it (19:41).

## Review

Not started.
