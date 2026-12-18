# fix/desktop-finder-input — Desktop control can click, select and rename in Finder

> **Status:** merged · live check 2026-12-18: RC2 fixed; RC3 fixed in icon view only; **RC1 NOT fixed** (P2 says the plan's fallback cannot work) · follow-up needed
> **Branch:** `fix/desktop-finder-input`
> **Type:** fix · **Size:** M · **Blast:** load-bearing (the `covered` check of every pointer action) · **Suited:** Opus exec, mandatory fresh-context Review
> **Changelog:** `changelog.d/desktop-finder-input.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-17 (revised after step 0)*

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

**Repro:** `.tentacle/tmp/desktop-finder-failures/repro.ts`, pasted in full with its output in the eval
(«Evidence 2»). E4 and E5 show RC2, E1, E2 and E6 show RC1, E4 shows RC3.

### When the full-display windows appear

| Window | On screen when | Evidence |
|---|---|---|
| Notification Centre, layer 23 | a notification is drawn, including an alert that never times out | Two permission alerts were up during the whole bench; a system alert was up after the reboot (step 0) |
| Dock, layer 20 | seen with the Dock visible (27.2.1); absent in a full-screen space (27.3) | Step 0 |

**Still open: why the main Mac lists neither.** No notification on screen would explain the first. For the
Dock, step 0 suggests a full-screen space, but that is a guess, and the owner's check with System Settings
in front does not fit it well. The macOS version is another candidate. `MenuBarAgent` is in the main Mac's
list and in the second Mac's list on 27.3, but not in the second Mac's list on 27.2.1. Step 0's «same macOS
on both Macs» has no recorded check behind it. Step 1 separates the two on the second Mac.

**The fix does not depend on the answer.** It never asks which windows exist, only which one takes the
click.

## Implementation

*— claude-opus-5-5, 2026-12-17 (revised after step 0)*

**APPROVED** under the owner's delegation of 2026-12-17. No choice below weakens an AGENTS §7 trust rule.

### Load-bearing assumption

**`NSWindow.windowNumber(at:belowWindowWithWindowNumber: 0)` names the window that would receive the
click: the leased window under a transparent system window, the cover under a real one.**

**Measured in step 0 (P1), all 13 rows as expected.**
- Leased window returned: under the Notification Centre and Dock windows, beside a banner, and under a
  panel with `ignoresMouseEvents = true`.
- Cover returned: on a banner, the visible Dock, another app's window and a floating panel.
- An open menu returned a number that is *not in the on-screen list*. So any number other than the leased
  one must mean covered.

**Not measured:** an open/save panel owned by a system service, where the host app has a window with the
same frame (`keyboardReaches`, `Windows.swift:165-177`). Step 1 measures it.

### Preconditions

- The current check: `requireUncovered` (`main.swift:335-340`) calls `windowFrames()`
  (`Actions.swift:112-117`, every layer) and `windowAt` (`Control.swift:335-337`, first frame that
  contains the point). It has one call site (`main.swift:434`), after `ensureFocus` and before any post.
- A drag is checked at both ends (`mouseReach`, `Control.swift:342-346`). This stays.
- `MainActor.run` from a request is already used (`Actions.swift:285`, `:292`).
- `focusedWindowID()` (`Windows.swift:52-64`) reads only `kAXFocusedWindowAttribute` of the frontmost
  app. `keyboardReachesNow` (`main.swift:285-297`) and the `windows` listing (`Windows.swift:22`) use it.
- `pressElement` (`Input.swift:407-409`) trusts the `.success` result. If it returns false, the click
  falls through to the front path (`main.swift:422-428`).
- AX actions, AX writes and `CGEvent` may appear only in `Actions.swift`, `Control.swift` and
  `Input.swift` (`scripts/test/desktop-helper-readonly.test.ts:20`).
- **A rebuilt helper loses its macOS grants** (`BuildVersion.swift:8-9`). On the second Mac the owner
  granted each build by hand (`docs/feat/desktop-target-recheck.md:251`). `probe.swift` needs no grant.
- The Windows helper asks for the receiving window already (`WindowFromPoint`,
  `native/desktop-win/src/actions.rs:208-221`), so it does not have RC2. No change there.

### Step 1 — measurements that need no new grant (before slice 1)

On the second Mac, holding `.tentacle/tmp/m1-desktop.lock`. Use `probe.swift` and the helper already
granted in `~/bench-b2`. Do not rebuild it.

1. **Service panel.** Open TextEdit's ⌘O panel with the helper's `keys`. Record `windowNumber(at:)` at
   its centre, the window id the helper lists for it, and the rows that contain the point.
   - It returns the listed panel: go on.
   - It returns anything else: clicks there would be refused. **Stop, return to the planner.**
2. **Dock on 27.3.** In an ordinary desktop space with the Dock visible, list the windows. Repeat with
   auto-hide on, then restore the setting. A Dock row means the version is not the reason the main Mac
   lists none. Record only; it does not gate.
3. **List view roles (P3).** With the helper's `tree`, record the role of a row and of its ancestors in
   Finder's list view and column view. Slice 3 uses these names.

### Design

**Slice 1: RC2 (lands first, as its own commit).** Replace «first frame that contains the point» with
«the window that would receive the click».

- `Control.swift`, pure: `uncovered(_ points: [CGPoint], window: String, receiver: (CGPoint) -> Int?) -> Bool`.
  It is true only if every point's receiver is the leased window. `nil`, 0 and any other number mean
  covered, so the check fails closed.
- `Control.swift`, pure: `appKitPoint(_ point: CGPoint, primaryHeight: CGFloat) -> CGPoint`, with
  `y = primaryHeight - point.y`, the conversion `displaysJSON` uses (`Windows.swift:83-97`).
- `Actions.swift`: `clickReceiver(_:)`, on the main actor, calls `windowNumber(at:)`. With no screen it
  returns `nil`.
- `main.swift`: `requireUncovered` becomes `async` and checks all points inside one `MainActor.run`. Its
  position after `ensureFocus`, its error code and its message do not change.
- Remove `windowFrames`, `windowFrame(fromRow:)`, `WindowFrame` and `windowAt`, which have no other
  production caller, and the comments that describe them (`Actions.swift:30`, `main.swift:330-334`).

No window is skipped by app name, layer, size or alpha. A list such as «ignore Notification Centre and
the Dock» would let a click land on a real banner or on the Dock itself.

**The helper's own windows.** A future pointer overlay must set `ignoresMouseEvents = true`; it is then
not a receiver and does not block. The open status menu does take clicks, so it still blocks.

**Slice 2: RC1.** If `AXFocusedWindow` gives no window number, `focusedWindowID()` uses the window of the
frontmost app's `AXFocusedUIElement` (`AXWindow`, then `AXTopLevelUIElement`).

- The choice is a pure function in `Windows.swift`:
  `resolveFocus(window: CGWindowID?, element: () -> CGWindowID?) -> CGWindowID?`. A known focused window
  wins, so focus in another window is never overridden.
- `keyboardReaches` does not change. The `windows` listing becomes correct during a rename too.
- The password and Secure Event Input checks still run before typing (`main.swift:436-449`).

**Slice 3: RC3 (needs slice 1's working front click).** A pure function in `Input.swift`,
`pressesInBackground(role:ancestorRoles:)`, returns false for a content item (`AXImage`, `AXStaticText`,
`AXCell`, `AXRow`, `AXGroup`) inside an `AXList`, `AXTable`, `AXOutline`, `AXBrowser` or `AXGrid`: there a
click means «select».

- False sends the click down the front path, with the `covered` check.
- Buttons and other controls inside a list keep the background press.
- Anything under an `AXWebArea` keeps it too: a web page's list is layout, not a selection.
- If the ancestors cannot be read, use the front path.
- An element without `AXPress` needs no rule: the press fails and already falls through.

**Slice 4: W.** In `packages/tools/src/desktop.ts:2453`, replace the `"wait"` clause with:
`any step may carry "wait": milliseconds to let the app react before it, e.g. {"do":"keys","keys":"enter","wait":500}; there is no "wait" step`.

### Live check — one visit by the owner

Every rebuild needs new grants, so build once, after all four slices pass their unit tests. Use a new
worktree on the second Mac, `~/bench-b3`, so the granted «before» helpers stay intact. Build two binaries:

- **the helper:** Screen Recording, Accessibility and Input Monitoring;
- **a focus probe:** Accessibility only. It is a scratch copy of the helper source, so it keeps the code
  that gives it its own identity over ssh (`Disclaim.swift:4-13`), plus one dump. It is never committed.

The executor then stops with `needs: owner` for the grants. It never edits the TCC database. After them:

1. **RC2 first.** Repeat the P1 rows against the helper: a click beside a banner lands; a click on it is
   `covered`; a click through a panel with `ignoresMouseEvents = true` reaches Finder.
2. **P2, the rename field.** After ⌘⇧N, dump Finder's `AXFocusedWindow` (result code, window number), its
   `AXFocusedUIElement` (role, frame), and the numbers of that element's `AXWindow` and
   `AXTopLevelUIElement`. Then act on the result:

| P2 shows | Action |
|---|---|
| No focused window; the element leads to the target | Slice 2 is right as designed |
| Another number that is not an on-screen layer-0 window; the element leads to the target | Let the element win in that case only; add the test; rebuild |
| The element does not lead to the target | Stop RC1 and return to the planner. The other slices can land |

3. **E1 to E7**, then the journey runs under Tests.

#### Orchestrator decisions

Recommended options, chosen under the owner's delegation.

1. **Ask the system who receives the click**, rather than keep a list of windows to ignore.
2. **No second gate on the window list.** The eval suggested one for layers that draw. P1 shows a real
   banner is already a receiver, so the gate would only bring the guess back.
3. **«The helper's own windows» means its click-through windows.** Excluding every own window would let
   a click land on the open status menu, which holds the person's stop control.
4. **A click on a list item may now bring its window to the front** and move the pointer. Today the same
   click does nothing and reports success. Background selection through `AXSelectedChildren` is left out.
5. **RC2 may merge before the owner's visit** on P1, step 1 and its tests. RC1 may not: its fix rests on P2.

### Files

1. `native/desktop-mac/Sources/TentacleDesktop/Control.swift`: slice 1 pure functions; remove the old ones.
2. `native/desktop-mac/Sources/TentacleDesktop/Actions.swift`: `clickReceiver`; remove the frame list.
3. `native/desktop-mac/Sources/TentacleDesktop/main.swift`: `requireUncovered`; the press decision.
4. `native/desktop-mac/Sources/TentacleDesktop/Windows.swift`: `resolveFocus` and its use.
5. `native/desktop-mac/Sources/TentacleDesktop/Input.swift`: `pressesInBackground`.
6. `native/desktop-mac/Tests/TentacleDesktopTests/`: `ControlTests`, `WindowRowsTests`, `ServiceHostTests`,
   `BackgroundTests`, and a new `ClickReceiverTests`.
7. `packages/tools/src/desktop.ts` and `packages/tools/test/desktop-do.test.ts`.
8. `changelog.d/desktop-finder-input.fixed.md`.

No protocol change: no field, error code or method is added.

### Failure modes

| Case | Result |
|---|---|
| The API returns 0, or there is no screen | `covered`; nothing is posted |
| The receiver is not in the on-screen list (an open menu) | `covered` |
| A banner appears before the check | `covered` |
| A banner appears between the check and the post | The click can land on it. This gap exists today; the new check does not close it |
| A drag starts clear and ends on a cover | `covered` before the button goes down |
| The status menu is open | `covered` on the menu; elsewhere the check passes |
| A second display, left of or above the primary | Handled by `appKitPoint`, with negative coordinates tested |
| The person stops while the check waits for the main actor | `postMouse` checks the token again before it posts |
| Focus is in another window of the same app | The known focused window wins, so the helper raises the target as today |
| Neither focus attribute gives a window | `nil`, so the helper raises the window as today |

### Tests

Each is shown red on the old behaviour first. For slices 1 to 3, extract the seam with the old logic
inside, see the assertion fail, then change the logic.

**RC2, the real system call (`ClickReceiverTests`, new).** The test opens its own windows and calls
`clickReceiver`, so it catches a return to the frame list. No grant is needed.
- Transparent window with one opaque square over a normal window, the shape of Notification Centre:
  beside the square → the lower window (red with the frame list); on the square → the upper one.
- Panel with `ignoresMouseEvents = true` → the lower window (red with the frame list); `false` → the panel.
- It opens windows, so it is opt-in: `TENTACLE_DESKTOP_WINDOW_TESTS=1`, skipped otherwise. Run it on the
  second Mac over ssh, never on the main Mac. Poll for the window order; no fixed sleep.

**RC2, our decision (`ControlTests`, replacing the `windowAt` test at `:237-259`)**
- Receiver is the leased window: not covered.
- Receiver is a banner, another app's panel, the Dock or the helper's own menu: covered.
- Receiver is `nil`, 0 or an unlisted number: covered.
- A drag whose end point has another receiver: covered.
- `appKitPoint`: primary display, a display above, a display to the left.
- Mutations that must turn a test red: always return true; accept `nil`; check only the first point;
  drop the vertical flip; go back to the frame list.
- `WindowRowsTests` loses the cases for the removed `windowFrame(fromRow:)` (`:35-50`).

**RC1 (`ServiceHostTests`)**
- No focused window, focused element in the target: reached, and `focusOutcome` never raises.
- Focused window is another window, element in the target: not reached.
- Neither known: not reached.

**RC3 (`BackgroundTests`)**
- `AXImage` in `AXList`: front path. Red today.
- `AXButton` in `AXTable`: background.
- `AXGroup` in `AXList` under `AXWebArea`: background.
- Unreadable ancestors: front path.

**W (`desktop-do.test.ts`)**
- The description contains «there is no "wait" step», and a step `{"do":"wait"}` is still refused.

**Core journey (one client: the agent acting on the Mac).** *The person asks for a Finder change; the
agent clicks, selects and types; the files change on disk.* It needs a real Finder, so it is a live run,
not a gate test. From `~/bench-b3`, with the eval's harness, model, text shim and no screenshots:

`bun .tentacle/tmp/desktop-early-done/early.ts --mode=agent --runs=2 --label=finder-after --tasks=fi-newfolder,fi-move3,fi-rename,fi-duplicate,fi-moveone,fi-nested`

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

**Raw output and `probe.swift`:** in the appendix.

**Conclusion for the planner.** Slice 1 (RC2) is cleared to start: the API answered «who receives the
click» correctly under NC, the Dock, banners, panels, click-through panels and menus. Slices 2 and 3
remain gated on P2/P3, which need an AX-trusted probe (option a or b above). Add to the plan: the receiver
number can be a window that is not in the on-screen list (the menu case), and the fail-closed rule already
covers it, so keep «any other number ⇒ covered» exactly. The lock had already been removed by another
party by the time this run released it (19:41).

### Step 1 not run; slices 2 and 4 in code; slices 1 and 3 not started

*— claude-opus-5-5, 2026-12-17*

**Step 1 and the re-run of the load-bearing check: BLOCKED, not failed.** Both run on the second Mac over
ssh. The executor's permission mode refused the ssh command twice (a compound one, then a plain
`sw_vers`). No other route was tried, no lock was taken and nothing ran on that Mac. The last evidence for
the assumption is still step 0's P1 table.

| Slice | State | Why |
|---|---|---|
| 1 (RC2) | not started | Step 1.1 (service panel) gates it, with a stop rule that returns it to the planner |
| 2 (RC1) | code and unit tests done | It does not depend on step 1. Still rests on P2, so it must not merge before the owner's visit |
| 3 (RC3) | not started | Needs slice 1's front click and the role names from step 1.3 |
| 4 (W) | done | It does not depend on step 1 |

**Drift: order.** Slices 2 and 4 were written before slice 1, which the plan lands first as its own commit.
They share no file with slice 1, so slice 1 can still be committed and merged first.

**Slice 2, as built.** `focusedWindowID()` calls `resolveFocus(window:element:)` (`Windows.swift`), which
returns the focused window, else the window of the focused element (`AXWindow`, then
`AXTopLevelUIElement`). The AX reads of the fallback use the helper's messaging timeout. They have no
unit test: only the choice is pure. P2 is their first real check.

- Red, with the seam holding the old logic: `testAFocusedElementInTheWindowIsReachedWithoutARaise`,
  `("notFocused") is not equal to ("already")` and `("1") is not equal to ("0")` raises.
- Green: `ServiceHostTests` 15 tests, 0 failures.
- Mutation «ignore the element» is the red run above. Mutation «the element wins»:
  `testAKnownFocusedWindowWinsOverTheElement`, `("already") is not equal to ("notFocused")`.

**Slice 4, as built.** The `desktop_do` description has the plan's wording. The new test also checks that
the schema refuses `{"do":"wait"}` and accepts `wait` on a `keys` step.

- Red on the old wording: `Expected to contain: "there is no \"wait\" step"`. The schema assertions follow
  it and were already true: they pin existing behaviour.
- Green: `desktop-do.test.ts` 19 pass.

**Tests run.** `swift test` on the five suites the plan names (`ServiceHost`, `Background`, `WindowRows`,
`Control`, `Input`): 66 tests, 0 failures. `desktop-helper-readonly.test.ts` and
`packages/tools/test/desktop*`: 293 pass, 0 fail. Biome is clean on both TypeScript files. The full gate
was not run here.

**Not written: the changelog fragment.** It would say that Finder clicks and renames work, which is not
true until slices 1 and 3 are in and P2 has passed. It goes in with slice 1.

**Next:** someone lets the executor run ssh to the second Mac (or runs step 1 and pastes the output here).
Then slice 1, slice 3, and the live check.

### Fix round 1

*— claude-opus-5-5, 2026-12-17*

| Review finding | State | What is left |
|---|---|---|
| 1. RC2 (HIGH) | PARTIAL: slice 1 is in code | Step 1.1, `ClickReceiverTests` on the second Mac, the live check |
| 2. RC3 (HIGH) | PARTIAL: slice 3 is in code | Step 1.3 (role names), the live check |
| 3. RC1 (MEDIUM) | PARTIAL: no change | P2, which needs the owner's grant |
| 4. Who ran Execution (MEDIUM) | Not fixable here | The orchestrator knows which model it started. This round was run by `claude-opus-5-5` |

**Drift: slices 1 and 3 were written before step 1.** The plan puts step 1 first. One `sw_vers` over ssh was
refused by the permission mode again, and no other route was tried. The round's brief asked for every HIGH
to be fixed, and the plan specifies both slices in full, so the code was written and the gate moved to the
merge. **Step 1's stop rule still holds:** if `windowNumber(at:)` does not name the listed service panel,
slice 1 goes back to the planner. Until then the risk is a refusal: clicks in such a panel would be
`covered`.

**Slice 1, as built.** `uncovered` and `appKitPoint` (`Control.swift`), `clickReceiver` (`Actions.swift`),
`requireUncovered` now `async` with every point read in one `MainActor.run` (`main.swift`). The frame list
(`windowFrames`, `windowFrame(fromRow:)`, `WindowFrame`, `windowAt`) and its tests are gone.

**Slice 3, as built.** `pressesInBackground` and `ancestorRoles` (`Input.swift`), used by the node click in
`main.swift` before the last `requireStillArmed`. The walk stops at the window, the application or an
`AXWebArea`. One reading of the plan to check: «unreadable ancestors → front path» applies to content items
only. For a button the ancestors decide nothing, so they are not read and the press stays.

**Red before green.**
- RC2: the old `windowAt` fed with the window list of P1 (Notification Centre, Dock, Finder), through the
  new decision: `testTemporaryRedOldRuleUnderNotificationCentre`, `XCTAssertTrue failed`. That test was
  removed with `windowAt`.
- RC3: with the old «always press» in the seam, `testAContentItemInsideAListIsClickedForReal` and
  `testAContentItemWithUnreadableAncestorsIsClickedForReal`, `XCTAssertFalse failed`.

**Mutations (each restored from the saved file).**

```
always clear: RED testADragThatEndsOnAnotherReceiverIsCovered, testAnyOtherReceiverIsCovered
nil is clear: RED testNoReceiverIsCovered
0 not refused: RED testNoReceiverIsCovered
first point only: RED testADragThatEndsOnAnotherReceiverIsCovered
no flip: RED testAWirePointIsFlippedAroundThePrimaryDisplay
always press: RED testAContentItemInsideAListIsClickedForReal, testAContentItemWithUnreadableAncestorsIsClickedForReal
controls not exempt: RED testAControlInsideAListKeepsTheBackgroundPress
no web exception: RED testAWebPagesListKeepsTheBackgroundPress
unreadable presses: RED testAContentItemWithUnreadableAncestorsIsClickedForReal
element ignored (RC1): RED testAFocusedElementInTheWindowIsReachedWithoutARaise
element wins (RC1): RED testAKnownFocusedWindowWinsOverTheElement
```

**Not covered by a run.**
- «Go back to the frame list» inside `clickReceiver` can only be caught by `ClickReceiverTests`. Its two
  tests compile and are skipped here: they open windows, so they run only on the second Mac, with
  `TENTACLE_DESKTOP_WINDOW_TESTS=1`. They have never run, red or green.
- `ancestorRoles` reads real AX elements, so it has no unit test. The live check is its first run.
- If Finder's list view exposes names as `AXTextField` and they accept a press, slice 3 does not cover
  them. Step 1.3 answers this.

**Tests run.** Six Swift suites (the five above and `ClickReceiver`): 76 tests, 2 skipped, 0 failures.
`desktop-helper-readonly` and `desktop-do`: 22 pass, 0 fail. No TypeScript file changed.

**Changelog.** The fragment is written. It leaves out renaming, which rests on P2: add it once P2 passes.

### Fix round 2

*— claude-opus-5-5, 2026-12-18*

| Review round 2 finding | State | What is left |
|---|---|---|
| 1. A list item out of view clicks something else (MEDIUM) | FIXED in code | The live check: a row scrolled under the toolbar must be refused |
| 2. `ClickReceiverTests` never ran (MEDIUM) | PARTIAL: not run | A run on the second Mac with the mutation; not reachable from here |
| LOW: braces in `WindowRowsTests.swift` | FIXED | — |
| LOW: no test of the `main.swift` wiring | Not fixed | The live check (unchanged from round 2) |
| Round 1 #4: who ran Execution | Not fixable here | The orchestrator. This round was run by `claude-opus-5-5` |

**Finding 1, as built.** `clickReachesNode` (pure) and `pointReachesElement` (its AX form:
`AXUIElementCopyElementAtPosition` on the system-wide element, then `kAXParent`) in `Input.swift`. In
`inputResult` (`main.swift`), after `requireUncovered`, a node-addressed mouse op is refused `covered`
("scroll it into view first") unless the element at its point is the node or lies inside it. It holds
for every node mouse op on the front path (click, double, right, scroll), not only list items: a node
without `AXPress` had the same gap. The node's ancestors (the list itself) do not count, nor does no
answer or a parent chain longer than `MAX_ANCESTORS`. Of the review's two options this is the hit test,
not the scroll-area frame: a row under a list's column header is inside the scroll area's frame.
No wire change, no new failure code.

**Unverified.** Whether Finder's hit test at a row's centre answers an element inside the node the tree
lists (row, cell or text). If it answers an element beside it, every front click on that node is now
refused `covered`: safe, but a regression to check in the live check (Finder list and icon views).

**Red before green.** With `clickReachesNode` as a stub that returns `true` (the old «no check»):
`testARowUnderTheToolbarIsNotReached`, `testTheListAroundTheNodeIsNotTheNode`,
`testNoHitAndABrokenChainAreNotReached`: 5 × `XCTAssertFalse failed`. Green after.

**Mutations (each restored from the saved file, `cmp` identical).**

```
any hit reaches:            4 failures in BackgroundTests
no hit reads as reached:    1 failure  (testNoHitAndABrokenChainAreNotReached)
first hit not the node's child reaches: 3 failures
```

**Tests run.** The whole Swift package: 230 tests, 4 skipped, 0 failures. `desktop-helper-readonly` and
`desktop-do`: 22 pass, 0 fail. No TypeScript file changed.

### Step 1, P2 and the live check

*— claude-opus-5-5, 2026-12-18*

Second test Mac, macOS 27.3, helper built from `feat/desktop-whole-pc` (it contains this fix), signed, at the already granted path. Only Finder windows of throwaway folders. Notification Centre (layer 23) and the Dock (layer 20) had their full-display windows on screen throughout.

| Check | Result |
|---|---|
| `ClickReceiverTests` with windows | PASS, 3 of 3. Back to the frame list: 5 failures in 2 tests |
| Step 1.1, TextEdit's ⌘O panel | PASS: the receiver at a free point of the panel is the window the helper lists. Its centre was under a system prompt, and the receiver named the prompt |
| RC2: front click, double click, scroll | PASS: they land. ⌘D then duplicates the clicked file; the double click opens the folder |
| RC2: a panel with `ignoresMouseEvents = true` / `false` over the icon | PASS: lands / `covered` |
| RC2: beside and on a real system prompt | PASS: `a.txt`, inside its frame but beside what it draws, lands; `b.txt` and `c.txt` under it are `covered` |
| Icon view, click by node | PASS: selects. A real cover aside, never wrongly refused |
| A row scrolled under the toolbar (icon view) | PASS: refused, `scroll it into view first` |
| RC3 in **list** and **column** view, click by node | **FAIL**: answers «click … (in the background)», selects nothing |
| RC1: typing a name after ⌘⇧N | **FAIL**: the window is raised again, the field closes, the name is lost |

**Step 1.3, the names slice 3 lacks.** List: `AXTextField` < `AXCell` < `AXRow` < `AXOutline`. Column: `AXTextField` < `AXGroup` < `AXList` < `AXScrollArea` < `AXBrowser`. The name is a text field that accepts a press, and `pressesInBackground` has no `AXTextField`.

**P2: row 3 of the table, so RC1 stops here.** With the rename field open, in both views:

```
AXFocusedWindow     -25212 (no value)
AXFocusedUIElement  AXTextField "untitled folder", own window 1561, parent AXApplication
  its AXWindow / AXTopLevelUIElement   -25212 / -25212
target window       1560
```

The element does not lead to the target: the field lives in a small window of its own, attached to the application. Right after ⌘⇧N there is a moment when the old focus still answers; a second later it is as above. A new plan must tie that window to the target (same process, its frame inside the target's), not just accept it.

**Bench**, `--runs=2`, the local Qwen4 35B (the «before» used another model, so this is not a clean comparison):

| Measure | Before | After |
|---|---|---|
| Finder runs passed | 0/12 | 2/12 (duplicate 2/2) |
| TextEdit tasks (8, once) | 32/32 | 8/8 |
| `covered` refusals | 18/18 front-path actions | 16 in the Finder runs |

- newfolder and rename fail on RC1, as does the first step of move3. The target (newfolder, move3, rename, duplicate) is **not met**.
- moveone and nested: not classified.
- Two system permission prompts, raised by this run's own launch jobs, were over the middle of the screen. They explain refusals under them; the 16 were not traced one by one.

**Not run:** a real notification banner (needs a notification sent from a session that may not raise prompts), Dock auto-hide.

**Left for a follow-up, with its own plan and review:** `AXTextField` as a content item in slice 3, and RC1 as above. The changelog fragment claimed rows too; it now names icon view only.

## Review

### Round 1

*— claude-opus-5-5, 2026-12-17* (fresh context; same model as the plan's author)

**Verdict: REQUEST-CHANGES.** Slices 2 and 4 are sound as written. The task is not done: two of its three
defects are still in the code, and the third fix is unmeasured.

1. **HIGH: RC2 is not fixed** (`main.swift:335-340`, `Actions.swift:112`, `Control.swift:335`).
   `requireUncovered` still takes the first frame that contains the point. With the Dock or a notification
   on screen, every front-path click, scroll and drag is still refused `covered`. `ClickReceiverTests`,
   the new `ControlTests` cases and the changelog fragment do not exist.
2. **HIGH: RC3 is not fixed** (`main.swift:420-424`). A node click on a Finder icon still ends at
   `pressElement`, which reports success and selects nothing. The agent's next ⌘D or Enter then acts on
   the wrong selection or on none.
3. **MEDIUM: RC1 rests on an unmeasured fact** (`Windows.swift:55-58`). If Finder names another window
   number during a rename (row 2 of the P2 table), `window ?? element()` never asks the element. The helper
   raises the window and the typed name is lost, as before. No test covers the AX reads. By decision 5,
   slice 2 must not merge before P2.
4. **MEDIUM: the executor's identity is contradictory.** Execution is signed `claude-opus-5-5`; its commit
   `bebd6f134` says `exec (deepseek)`. The task is load-bearing and routed to Opus. The orchestrator must
   confirm who ran it and correct the wrong one.

**Gate (partial).** `desktop-do` and `desktop-helper-readonly`: 22 pass, 0 fail. Five Swift suites: 66
pass, 0 fail. Lint and typecheck are clean. The full `bun run check` was not run.

**Mutations (all reverted, tree clean).** «The element wins»: red. «Ignore the element»: red. «Drop the
no-wait-step clause»: red.

**Attacks that found nothing.**
- Focus in another window of the app: the known window wins, so the raise still happens.
- Password and secure-input checks: still between `ensureFocus` and the post.
- An AX failure in the fallback: `nil`, so the helper raises as before.
- Privacy: no owner address, user name, host name or key path in the added lines. The two evals now carry
  a documentation address.

**Not checked.** Nothing was run on the second Mac, and the RC2 repro was not repeated: both need it. The
core journey has no «after» result.

**Executor.** It stopped at the refused ssh, tried no other route, and reported the gaps plainly.

### Round 2

*— claude-opus-5-5, 2026-12-17* (same session as round 1; diff `4c56704d5`)

**Verdict: REQUEST-CHANGES.** Slices 1 and 3 are now in code and match the design. One new defect needs a
fix, and the branch still cannot merge before step 1 and P2.

| Round 1 finding | Now |
|---|---|
| 1. RC2 | In code. Open: step 1.1 (service panel), and `ClickReceiverTests` has never run |
| 2. RC3 | In code. Open: step 1.3 (role names), and finding 1 below |
| 3. RC1 | Unchanged: P2 is not measured |
| 4. Who ran Execution | Open. `4c56704d5` also says `(deepseek)`, and its section is signed `claude-opus-5-5` |

1. **MEDIUM, new: a list item scrolled out of view can click something else** (`main.swift:425-431`,
   `desktop.ts:1820`). The tree lists children without checking that they are visible (`Tree.swift:171`),
   and the click goes to the centre of the node's frame. For a row scrolled just under the toolbar or the
   path bar, that point is another control of the *same* window, so `uncovered` passes and the reply is a
   success. The gap existed for nodes with no `AXPress`; slice 3 extends it to every content item in a
   list. Before the front click, refuse or scroll when the point is outside the visible frame of an
   enclosing scroll area, or when the element at the point is not the node or one of its descendants.
   Found by reading the code; not reproduced live.
2. **MEDIUM: the RC2 regression test has never run, red or green.** Only `ClickReceiverTests` can catch a
   return to the frame list inside `clickReceiver`. Run it on the second Mac, with the mutation, before merge.

**LOW.** No test covers the wiring in `main.swift`: «`covered` never refuses» and «ignore the press
decision» both leave the five suites green. The live check must cover both. `WindowRowsTests.swift:36,39`
have a closing brace joined to the previous line.

**Gate (partial).** The whole Swift package: 226 tests, 4 skipped, 0 failures. `desktop-do` and
`desktop-helper-readonly`: 22 pass, 0 fail. Typecheck and lint are clean. The full `bun run check` was
not run.

**Mutations (all restored, tree clean).** Seven on the pure functions, all red: `nil` is clear, any
receiver is clear, first point only, no flip, always press, no web exception, unreadable presses.

**Attacks that found nothing.**
- An open menu, 0 or no screen: `covered`.
- A stop during the ancestor walk: `requireStillArmed` still runs after it.
- A stop while waiting for the main actor: `postMouse` still gets the token latch.
- Leftover callers of the removed frame list: none.
- Privacy: nothing in the added lines.

**Executor.** It declared writing slices 1 and 3 before step 1 as drift, and kept step 1's stop rule as a
merge gate.

### Round 3

*— claude-opus-5-5, 2026-12-18* (same session as rounds 1 and 2; diff `5612dedcf`)

**Verdict: PASS on the code. Merge stays blocked** until the live gates the plan already names have run on
the second Mac: step 1, `ClickReceiverTests` with its mutation, P2, and the live check. No HIGH or MEDIUM
finding in this diff.

| Round 2 finding | Now |
|---|---|
| 1. A row scrolled out of view | Fixed. A node mouse op on the front path is refused `covered` unless the AX element at its point is the node or lies inside it (`main.swift:444-451`, `Input.swift:447-486`) |
| 2. `ClickReceiverTests` never ran | Open. Needs the second Mac |
| LOW: braces | Fixed |
| LOW: no test of the `main.swift` wiring | Open. Removing the new check also leaves the suites green |
| Round 1 #3, P2 | Open |
| Round 1 #4, who ran it | Open. `5612dedcf` says `(deepseek)`; the section is signed `claude-opus-5-5` |

**Mutations (restored, tree clean).**
- Red: «any hit reaches», «no hit reaches», «the node's ancestors count».
- Survived:
  - «walk at most one parent»: the deepest test hit is one level below the node (LOW, see below).
  - «check removed in `main.swift`»: wiring, as above.

**Attacks.**
- The list or the window around the node: not reached. Tested.
- No hit, an AX timeout or a parent cycle: refused, never reached.
- Order: the check runs after `ensureFocus` and `requireUncovered`, and before the secure-input checks and
  the post. A refusal posts nothing.
- A node scroll or drag: only the point where it starts is checked. The hit there is inside the scroll
  area, so it passes.
- **LOW:** if an app's hit test answers a sibling of the node, the click is refused (fail-closed). Two
  examples: the name label beside a Finder icon, or a web label drawn over its checkbox. The message
  then says «scroll it into view», which is wrong, but the model can still click by `at`. The live check
  must cover Finder's icon and list views.
- **LOW:** no test hit is deeper than one level below the node. A real hit inside a cell can be two or
  three levels down.

**Gate (partial).** The whole Swift package: 230 tests, 4 skipped, 0 failures. `desktop-do` and
`desktop-helper-readonly`: 22 pass, 0 fail. Typecheck and lint are clean. The full `bun run check` was
not run.

## Appendix — history

### Step 0: raw output and probe script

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
