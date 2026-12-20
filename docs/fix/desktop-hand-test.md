# fix/desktop-hand-test — What the owner's hand test left to mend

> **Status:** review (round 3: the nits of the second review fixed, the close in full screen seen live)
> **Branch:** `fix/desktop-hand-test`
> **Size:** M · **Blast:** load-bearing (what a stop closes; the Mac helper's focus) · **Suited:** strong model + fresh-context Review
> **Changelog:** `changelog.d/desktop-hand-test.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-20*

The whole-computer control (`docs/feat/desktop-whole-pc.md`) passed the owner's hand test on a second Mac: a real trackpad paused it twice, Resume from the menu worked twice, and the real ⌃⌥⎋ stopped it. Four things stayed open. The log of that session is private: only facts about the program are quoted here.

**a. A window of another Space does not come back.** TextEdit had two windows: a guide of ours, full screen in its own Space, and the test document in the desktop's Space. Terminal was full screen. `desktop_focus` on the document failed twice, after 2.3 s each. Then `desktop_tree` said «no such window» for a window that exists. After a pause, in which the person may have opened it, the same focus worked in 0.4 s, twice.

**b. Paragraphs joined, and everything written again.** Newlines at the start of a typed text are left out (`docs/feat/desktop-whole-pc.md`, «Typed text»): Return is a key, and in a chat or a one-line field it sends. The model typed a long text in pieces, found the paragraphs joined, and wrote all twelve again, twice.

**c. and d.** The two LOWs of the last review (`docs/feat/desktop-whole-pc.md`, Findings): a helper that dies soon after each start cuts every browser call, and a traffic recording starts without a question in the turn the person stopped.

**Repro.**

- a: on the second Mac, with the installed helper and windows opened by the script (below, Execution).
- b: the model of the test build, the same request as in the log, a stand-in helper with one TextEdit window, no screen. Of 20 runs, 15 wrote again what was there.
- c: a real child that answers its probe and dies when the browser is used: after the first two reads, every other one failed too, each with a new question and a new child.
- d: `browser_net` `start` and `stop`, in the stopped turn, after a «yes» to a scroll: no question.

## Implementation

*— claude-opus-5-5, 2026-12-20*

### Load-bearing assumption

a: `bringBack` (`Actions.swift`) only activates the APP, and macOS then shows the Space of the window the app used last. Accessibility cannot help with the window itself: `kAXWindows` does not list windows of another Space. Proved live (Execution) before the final code.

### Preconditions

- The helper finds a window that is on no screen in the window server's list (`allWindowFacts`), so it knows its title and its app.
- AppKit gives every app a Window menu with one item for each window, in every Space. Its action, `makeKeyAndOrderFront:`, can be read as the item's `AXIdentifier`, in any language. The menu bar is public accessibility.
- Text that starts with a control character is read as the key, not the text (`textEvents`, `Input.swift`).
- A helper's end reaches the browser through `DesktopLeases.kill`, and the browser starts one again through `browse` → `wake`.

### Design

- **a.** For a window accessibility does not give, press its own item in the app's Window menu, then activate the app (`waysBack`). Only an item with that identifier AND the window's exact title is pressed, never another command. Windows of one title have one item each and nothing tells them apart: each is tried, up to four (2 s each, by the clock), and a pause between two of them refuses the rest. With no item, the app is activated, as before. If the window still does not come, the answer says which window is in front and asks the model to ask the person. A window that exists is never «no such window», in any op (`noAXWindow`).
- **b.** No Return, ever. The words change: the field says to put the blank line at the END of each part; the answer to a long piece that ends without a newline says that the next one goes on the same line; when newlines were left out, it says to correct only that point.
- **c.** After two short lives in a row (30 s) the browser no longer starts the helper, and the next death does not cut a session that was told already.
- **d.** One test, `waits`, for what waits for the person: an action also waits until the stopped turn ends.

### Files

`native/desktop-mac/…/Actions.swift`, `Tree.swift` · `packages/tools/src/`: `desktop-typed.ts`, `desktop-window-view.ts`, `desktop-wire.ts`, `desktop.ts`, `desktop-leases.ts`, `browser.ts` · `packages/cli/src/desktop-link.ts`.

### Failure modes

| What | Then |
|---|---|
| An app with no such menu item (not AppKit, or the title differs) | The app is activated, as before; if the window stays away, the words say what to do |
| The app does not answer accessibility | One read, at most 5 s, then as above |
| The person touches the Mac meanwhile | The pause holds; nothing more is pressed (`stillArmed`) |
| A never-capture app is in front | It is said as «another app», not named |
| A helper that recovers after two short deaths | Any desktop op starts it as before; one long life resets the count |

### Tests

Swift: `SpacesTests`. TypeScript: `desktop.test.ts`, `desktop-wire.test.ts`, `desktop-typed.test.ts`, `desktop-pause-tools.test.ts`, `browser-kill-switch.test.ts`, and a real child in `cli/test/desktop-link.test.ts`.

## Execution

*— claude-opus-5-5, 2026-12-20*

**a, live on the second Mac**, with windows opened by the script: `full` in full screen, `small` in the desktop's Space, and Terminal. Each row: which TextEdit window was used last, then another app comes in front, then `desktop_focus` on the window that was NOT used last, twice.

| Terminal | Used last | Asked for | Helper of before | New helper |
|---|---|---|---|---|
| none (another app in front) | full | small | 0.2 s (the desktop was already shown) | 0.2 s |
| none (another app in front) | small | full | **failed, failed** (6.8 s); the screen shows small | 0.6 s, 0.2 s |
| full screen | full | small (the owner's case) | **failed, failed** (6.5 s); the screen shows full | 0.5 s, 0.04 s |
| full screen | small | full | **failed, failed** (6.6 s); the screen shows small | 0.6 s, 0.3 s |

So the assumption holds: activating an app shows the window it used last, whichever was asked for. Two windows of one title: the first item was the wrong window, the second the right one (2.5 s). A window with unsaved changes came back too (0.6 s). `desktop_tree` on a window away says it is open and how to bring it back.

The core of the script, on the real link and helper:

```ts
for (const term of [false, true]) {
  if (term) await fullScreen("hand-term");
  for (const last of [FULL, SMALL]) {
    open("TextEdit", last);                    // this one is now the last used
    term ? open("Terminal") : openOtherApp();
    const want = last === FULL ? SMALL : FULL;
    for (let i = 0; i < 2; i++) log(await call("desktop_focus", { window: (await find(want)).id }));
  }
}
```

**Drift.** The wait of 2 s counted 80 looks, and took 6.5 s on that Mac, where a look takes about 60 ms. Four windows of one title would have come near the 30 s of an act. It now goes by the clock.

**b, measured** with the model of the test build, the request of the log, and a stand-in TextEdit (no screen):

| | Before | New words, first draft | New words, final |
|---|---|---|---|
| Runs | 20 | 20 | 20 |
| Wrote again (⌘A, or more than 1.3 × the text typed) | 15 | 5 | 3 |
| Pieces that start with a newline | 5 of 194 | 1 of 134 | 0 of 135 |
| Right final text | 18 | 20 | 19 |
| Typed ÷ final text | 1.62 | 1.10 | 1.08 |
| Median time | 69 s | 35 s | 36 s |

The log's cause was wider than the newline at the start: most joined paragraphs had no newline at all between two pieces.

**Not built: newlines through accessibility.** Five runs with a stand-in that inserts them were right, but so are the runs without, because the model no longer starts a piece with a newline. An insertion through accessibility may also overtake key events still in the queue, and would then put the newline in the wrong place in silence. That was not tried live.

**Red on the old code.** a and b: 6 TypeScript tests. c: 3 tests of the store and the one with a real child. d: 2. The new Swift parts are new functions, so they are shown by mutation.

**Mutations:** 9 in TypeScript and 5 in Swift, all red. One was green at first (any `not_focused` got the new words); it has a test now.

**Gate:** `bun run test` 30271 pass, 29 skip, 0 fail; typecheck and lint clean; `swift test` 464 run, 6 skipped, 0 failures. An earlier run, next to the three others, had one timeout in `serve-mcp.test.ts` (T8), a file not touched; alone it passed three times.

## Review

*— claude-opus-5-5, 2026-12-20*

By the author, so not the fresh-context Review this blast asks for: **that is still to do.**

**Holds:** the four points, each with a red proof; a, also live.

**Not verified:** c and d live (tests only). Apps whose Window menu is not AppKit's, or that put another title there: they get the words, not the window.

**Debt.**
- A window in full screen does not close by its own button, but `desktop_close` says «closed» (seen with TextEdit, in tabs). It was so before this task.
- `desktop_do` does not say that the next piece goes on the same line: its steps are decided together, so the words would come too late.
- `desktop-typed.test.ts` has an older test that reads `Input.swift` as text. It was left as it is.

## Review in a fresh context (2026-12-20)

**VERDICT: APPROVE-WITH-NITS.** Scope: `46b22067f..c42799cd4`, one commit. No product file changed by me, nothing live. No HIGH, no MEDIUM, four LOW.

### The questions asked

| Question | Answer |
|---|---|
| Focus brings the right window | Yes. The end is judged by the window's id, so another window of the same title is never taken for it. Only items with AppKit's own «show this window» action and the exact title are pressed. Other windows of that title can come to the front on the way; nothing is typed or clicked in them. |
| Pause and stop hold during the wait | During the wait and between two windows, yes: nothing more is pressed and the window is not raised. Not before the first press, and a touch in another app does not count (findings 1 and 2). |
| No newline sends a message or a form | Yes, for typing: 60,000 random texts, no event begins with a newline, a tab or another control character, and no unit is lost. What such an event does in a web form was measured live earlier (`docs/feat/desktop-whole-pc.md`). The new words are the weak part (finding 3). |
| Nothing of the browser starts after the keys | Yes: 17,426 presses on 13 calls at every microtask, nothing went after the press and everything asked. In the stopped turn, after a «yes» to a scroll, recording `start` and `stop` ask and `list` does not; the next turn has its usual rules. |
| No helper, the browser works | Yes: nothing installed, no new question. With a helper that dies after each start, the real child now gives 4 reads of 6, then no more questions. The keys pressed while such a helper lives still close everything. |
| No question lost or doubled | Yes. A read, the tab list and a recording together: two questions, one for reading and one for the action. |

### Findings

| # | Grade | Where | What |
|---|---|---|---|
| 1 | LOW | `native/desktop-mac/Sources/TentacleDesktop/Actions.swift:218` | The token is not looked at before the FIRST press. Before it the helper now reads the app's menus (`:181`), which takes time, up to 5 s for one read with a slow app. A stop in that time still presses the item and takes the person to another Space. Reproduced on `broughtBack`: stopped before the first way, 1 press. Nothing is typed, and the raise is refused after. Dropping `index > 0` fixes it (0 presses on a copy); the test of the pause between two ways then needs a token that ends after the first. |
| 2 | LOW | `native/desktop-mac/Sources/TentacleDesktop/main.swift:259` | `focus` does not say that it acts (`beginActing`), as `input` does. While the window is away another app is usually in front, and a key typed there is ignored, not a pause. Reproduced on `TouchJudge`: the same key is `pause` during `input` and `ignore` during `focus`. So the row «The person touches the Mac meanwhile: the pause holds» above is true only for a touch in the app being controlled, and the person's typing can end in the window that comes. The rule is older than this task; the wait is now up to 8 s instead of 2. |
| 3 | LOW | `packages/tools/src/desktop-typed.ts:32` | The advice to press `return return` is given after any text with a line break inside, a two-line chat message too («Hi Ann,\nare you free at 3?»). There Return sends. «In a document» is in the words, but the tool does not know whether it is one. Keep the advice for long pieces, or add «in a chat Return sends». |
| 4 | LOW | `packages/tools/src/desktop-leases.ts:1174` | After two short lives the browser never starts the helper again by itself, however much time goes by, so the keys stay unheard in a session that uses only the browser. The person was told once, in the question. Let the count expire after some minutes. |
| 5 | NIT | this doc, Context b | It points to `docs/fix/desktop-typed-text.md`, which does not exist. The measurements are in `docs/feat/desktop-whole-pc.md`. |

### Guards

11 mutations in TypeScript on copies: 8 red. Green, with no test: a session that ended staying among the told ones, a helper started after the link was closed, and the window list failing right after a failed focus. The code is right in all three. The Swift mutations of the author were not repeated.

### Gate

`bun run test` **30271 pass, 29 skip, 0 fail**; typecheck and lint clean; `swift test` 464 run, 6 skipped, 0 failures. All four ran at the same time.

**Not verified:** anything live, the new focus included (the table above is the author's); Windows; the model runs of point b; the gate on the result merged with `main`.

*— claude-opus-5-5, 2026-12-20*

## Round 2: the four LOWs, and a close that did not close (2026-12-20)

*— claude-opus-5-5, 2026-12-20*

| # | Now |
|---|---|
| 1 | `broughtBack` (`Actions.swift`) looks at the token before every press, the first too. |
| 2 | `focus` acts as `input` does (`HelperOp.acts`, read by `perform`): while it waits, a key, a click or a real move of the pointer pauses, in whatever app. |
| 3 | The words name no key: «If a new paragraph comes next, first make the line break with the keys this window uses for one (in a chat or a form Return sends)». |
| 4 | After two quick deaths the browser tries again once every 5 minutes. A try that dies costs no question and cuts no call. |
| 5 | The document named in Context b is now the right one. |
| Guards | The three mutations that stayed green have a test each. |

**Found on the way (4).** A click or a scroll in the browser is watched by the helper, and asking for the watch STARTED one: with a helper that keeps dying, each act was a new start, a new death and a new question. The reviewer's 6 reads did not show it, because a read is not watched. While the helper rests, an act now goes unwatched, as when a watch is refused.

**`desktop_close`.** It said «closed» after the press, whatever happened. Now the helper presses the button ONCE and looks for up to 1.5 s whether the window is gone; if not, the answer is an error: «not closed: … is still open. Its app may be asking something first». A window in full screen leaves it first, and is pressed when it has been back for half a second. One that does not leave at all is pressed as it is; one still on its way is not pressed. ⌘W goes the same way. The helper for Windows does not look yet, so there the words are what they were (debt).

**Live on the second Mac**, with windows of the script. For 1 and 2 a lab build of the helper posted one Shift, not marked as its own, while another app of the script was in front:

| What | Result |
|---|---|
| Shift before the first press | Paused; nothing pressed, the window stayed on its Space |
| Shift right after the press | Paused; the window came, it was not raised, and the call ended with the Stop |
| No touch | Focused |
| Close an ordinary window | «closed», and gone (0.7 s) |
| Close one whose app asks first (Terminal with a running program; a document not saved) | «not closed», and still there |
| Close one in full screen | With the design before the last: «closed», and gone (0.5 s). **The final order is not verified live**, see below |

**Drift: a second press can hang an app.** The first design pressed again after leaving full screen. With two tabs it said «closed» for a tab that stayed, because a window on its way out of full screen is on no Space, as a closed one. Then TextEdit hung for good: its main thread waits inside our press of the close button, for a document activity that never ends (`sample`). So there is one press, never two.

**That TextEdit is still hung on the second Mac.** The lab of 19 December had started it, and its two windows are the script's, but stopping it was not allowed to this session. While it hangs, no window there leaves or enters full screen properly, not even those of a small app of the lab, and the window list fails («did not answer in time») when TextEdit is in front. The second is a weakness of its own, older than this task: one hung app in front stops every desktop tool.

**b, measured again** (same request, same model, 20 runs): wrote again 3 (as before), pieces that start with a newline 0 of 122, right final text 20, typed ÷ final text 1.03, median 34 s.

**Mutations:** 12 in TypeScript and 14 in Swift, all red; among them the old behaviour of each point.

**Gate:** `bun run test` 30276 pass, 29 skip, 0 fail; typecheck and lint clean; `swift test` 471 run, 6 skipped, 0 failures. Two earlier runs on a loaded Mac had failures in files not touched (a refused local connection, a 5 s timeout); alone they pass.

**Not verified:** a close in full screen with the final build; 4 live (a real child process only); Windows; the gate on the result merged with `main`.

## Review of round 2 (2026-12-20)

**VERDICT: APPROVE-WITH-NITS.** Scope: `ff542fecd..3dc7e7b1c`, one commit. No product file changed by me, nothing live. No HIGH, no MEDIUM. The four LOWs are closed.

| Attacked | Result |
|---|---|
| Stop and pause while focus waits | The token is looked at before every press, the first too. A key in any app now pauses. One case is left, finding 1. |
| The helper's restart | No loop. Real child that dies at each watch, 10 scrolls in a row: 3 children in all, 3 questions, then every scroll works with no new question. After that, one try every 5 minutes, also when it never comes up. |
| The words about new lines | They name no key and say that Return sends in a chat or a form. |
| A window that closes late | Gone 1 s after the press: «closed». Gone after 3 s: «not closed», one press only, and the model is told to look before anything else. |
| A window that asks to save | «not closed», one press only. Nothing presses it again. |

### Findings

| # | Grade | Where | What |
|---|---|---|---|
| 1 | LOW | `native/desktop-mac/Sources/TentacleDesktop/Actions.swift` (`broughtBack`, its last line) | The person touches the Mac during the last wait and the window does not come: the helper answers `not_focused`, not `stopped`. Reproduced. `desktop.ts` waits for the pause only on `stopped`, so the model reads «macOS did not bring it back, ask the user» and not that the person paused. Nothing acts: the next call waits. One `try stillArmed()` before that `throw` fixes it. |
| 2 | LOW | `Actions.swift` (`closedWindow`, `guard left == true`), `packages/tools/src/desktop.ts:756` | A window still on its way out of full screen is NOT pressed, but the answer is the same as after a press: «its app may be asking something first … do not close it again». The model then never closes it. Reproduced, also for a window whose frame is the same out of full screen. The reply should say that nothing was pressed and that it may be tried again. |
| 3 | NIT | `Actions.swift` (`closeResult`, `press`) | The close button is read after the last look at the token. With an app slow to answer, a stop in that time still lets the press go. Read the button first, then look. |

### Guards

6 mutations in TypeScript on copies, all red: the rest between two tries, its renewal, its start, the watch that would start a helper, the watch that would be news, «closed» said always. The Swift mutations of the author were not repeated.

### Gate

`tools`, `cli` and `daemon`: 10587 pass, 20 skip, 0 fail. Typecheck and lint clean. `swift test`: 471 run, 6 skipped, 0 failures. The full suite is for the merge.

**Not verified:** anything live, above all a close in full screen with the final build, which the author could not try either; Windows.

*— claude-opus-5-5, 2026-12-20*

## Round 3: the close seen live, and the last three points (2026-12-20)

*— claude-opus-5-5, 2026-12-20*

The hung TextEdit of round 2 was closed with the owner's OK. A close in full screen, not verified in round 2 and in its review, is now verified.

| Point | Now |
|---|---|
| 1. A touch during the last wait, and the window does not come | `broughtBack` looks at the token once more before it fails, so the model hears of the pause and not «macOS did not bring it back». |
| 2. A window still on its way out of full screen | The helper's reply has a new field, `pressed`. When it is `false` the model reads that the button was not pressed, and that it may close the window again if it is still there. A window that gives no button at that moment answers the same. |
| 3. The button read after the last look at the token | The button is read first, then the token, then the press. |

**Live, on the second Mac** (final helper, TextEdit, only windows of the lab, one press each; «gone» is read from the window list, not from the reply):

| Close | Times | Reply | Really |
|---|---|---|---|
| One window in full screen | 2 | «closed», 1.8 to 1.9 s | gone |
| One of two tabs in full screen | 2 | «closed», 0.7 and 1.6 s | gone, the other tab still there |
| The other tab | 2 | «closed», 0.7 and 1.9 s | gone |
| An ordinary window | 1 | «closed», 0.6 s | gone |

No app hung, no modifier key was left down. The new helper and command stay installed there; the previous ones are backed up.

**Mutations:** each point undone, 5 in Swift and 1 in TypeScript, all red.

**Gate:** `tools` and `cli`: 7870 pass, 19 skip, 0 fail. Typecheck and lint clean. `swift test`: 474 run, 6 skipped, 0 failures. The full suite is for the merge.

### Review note of round 3 (by its author, not a fresh context)

- **Is there still a way to press twice?** No: `closedWindow` has one `press()`, with no loop around it. The model may ask for a second close only after `pressed: false`, when there was no first press.
- **Can `pressed: false` be wrong?** Only `.notPressed` gives it, and both its returns are before the press. A window that is gone by then is still told as «closed».
- **An older helper** sends no `pressed`: the words are those of before.
- **What is left:** between the look at the token and the press there is no more reading, but the press itself is one call to the app and cannot be taken back.

**Not verified:** the «not pressed» answer and the three stops live (no window was slow enough; tests only); Windows.
