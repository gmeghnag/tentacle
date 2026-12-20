# fix/desktop-hand-test — What the owner's hand test left to mend

> **Status:** review (fresh context still to do)
> **Branch:** `fix/desktop-hand-test`
> **Size:** M · **Blast:** load-bearing (what a stop closes; the Mac helper's focus) · **Suited:** strong model + fresh-context Review
> **Changelog:** `changelog.d/desktop-hand-test.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-20*

The whole-computer control (`docs/feat/desktop-whole-pc.md`) passed the owner's hand test on a second Mac: a real trackpad paused it twice, Resume from the menu worked twice, and the real ⌃⌥⎋ stopped it. Four things stayed open. The log of that session is private: only facts about the program are quoted here.

**a. A window of another Space does not come back.** TextEdit had two windows: a guide of ours, full screen in its own Space, and the test document in the desktop's Space. Terminal was full screen. `desktop_focus` on the document failed twice, after 2.3 s each. Then `desktop_tree` said «no such window» for a window that exists. After a pause, in which the person may have opened it, the same focus worked in 0.4 s, twice.

**b. Paragraphs joined, and everything written again.** Newlines at the start of a typed text are left out (`docs/fix/desktop-typed-text.md`): Return is a key, and in a chat or a one-line field it sends. The model typed a long text in pieces, found the paragraphs joined, and wrote all twelve again, twice.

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
