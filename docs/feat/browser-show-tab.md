# feat/browser-show-tab — Bring a tentacle tab to the front on request

> **Status:** execution
> **Branch:** `feat/browser-show-tab`
> **Size:** S · **Blast:** contained · **Suited:** ergo + Opus review
> **Changelog:** `changelog.d/browser-show-tab.added.md`

## Context

*— Ergo, 2026-12-22*

Owner request (2026-12-22): the browser tools open tabs in the background
(`apps/browser-extension/src/ops.js:228`, `chrome.tabs.create({ active: false })`)
so the person is not disturbed. When the person asks to see a page, tentacle
should be able to bring one of its tabs, and that Chrome window, to the front.
Owner rule, verbatim: «i tools vanno sempre approvati, eccetto in auto mode» —
the new action goes through the normal permission ask, approved each time
unless the session's auto-accept answers it; no special bypass, no new lasting
allow, and never an arbitrary tab of the person.

**Repro** (`.tentacle/tmp/browser-show-tab/repro.ts`, 2026-12-22): the extension
answers `unknown op show` and the browser tool group has no `browser_show`:

```console
$ bun .tentacle/tmp/browser-show-tab/repro.ts
extension show: {"ok":false,"error":"unknown op show"}
browser_show offered: false
tool group: browser_tabs, browser_open, browser_read, browser_shot, browser_net, browser_console, browser_click, browser_type, browser_scroll, browser_close
```

## Implementation

*— Ergo, 2026-12-22*

### Load-bearing assumption

Ownership of a tab is already arbitrated in two independent places, so `show`
needs no new ownership machinery and cannot reach a person's arbitrary tab:
the hub refuses any op carrying a `tab` the session does not own
(`refusal`, `packages/cli/src/browser-host.ts:688-699`), and the extension's
session state knows exactly which tabs it opened or was handed
(`sessions`/`tabSession`, `apps/browser-extension/src/ops.js:75-81`, `:138-146`).
Both must agree before a tab is activated.

### Preconditions

- Every browser tool is `permission: "none"` statically and asks through the
  session's ONE broker via `gate` (`packages/tools/src/browser.ts:750-827`);
  a non-`hard` verdict is marked `browserAuto` so the session's auto-accept can
  answer it, and a verdict with no `autoNeed` gets no
  `browser.autoApprove` config mark (`browser.ts:786-805`). No new ask kind,
  no lasting allow.
- `classifyAction` is the one home of action risk (`packages/browser/src/classify.ts:291`);
  `scroll` is the precedent for an early low-risk verdict (`:300`).
- The hub's `HubOp` parse + `refusal` cover every tab op generically
  (`packages/cli/src/browser-host.ts:541-567`, `:688-699`); a new op needs no
  hub branch.
- `BROWSER_TOOL_NAMES` and `TOOL_GROUPS.browser` are pinned equal by tests
  (`packages/tools/test/browser.test.ts:105-108`,
  `packages/tools/test/browser-actions.test.ts:81-87`), and a sub-agent is
  never offered a name in `BROWSER_TOOL_NAMES` (`packages/agent/src/subagent.ts:560`).
- The browser link is versioned separately from `@tentacle/protocol`; adding an
  op is additive and needs no `protocol.d/` note (precedent:
  `docs/feat/browser-act.md`, Files; `packages/browser/src/link-schema.ts:1-5`).

### Design

1. **Pure core** (`@tentacle/browser`):
   - `link-schema.ts`: `HubOp` gains `{ op: "show", sessionUid, tab }`.
   - `classify.ts`: `ActionInput.kind` gains `"show"`; `classifyAction` returns
     `{ ask: true, hard: false, reasons: ["brings the tab and its Chrome window
     to the front"] }` — low risk (never `hard`) but always a real ask, with
     no `autoNeed`, so only the session's auto-accept (not
     `browser.autoApprove` config) may answer it.
2. **Extension** (`apps/browser-extension/src/ops.js`): `show(op)` requires a
   claimed session and a tab in that session's own tab set (opened by
   tentacle, or handed over and still controlled); anything else is refused
   before any Chrome call. Then `chrome.tabs.update(tab, { active: true })`
   and `chrome.windows.update(tab.windowId, { focused: true })`, returning
   `{ tab, windowId, focused: true }`. It never reads the page, so no
   touchable/never-capture check is involved.
3. **Tool** (`packages/tools/src/browser.ts`): `browser_show`, added to
   `BROWSER_TOOL_NAMES` and `TOOL_GROUPS.browser`. Description: bring one of
   this session's tabs to the front with its Chrome window, **use only when
   the person asks to see a page**. `permission: "none"`, concurrency
   `tabKey("write")`. Runs through `act` → `classifyAction({kind:"show"})` →
   `gate` (the ordinary `browser_action` ask) → `unpaused` → the `show` op.
   No reopen: a tab that is closed or not the session's is reported, not
   recreated. An old extension's `unknown op show` maps to the
   `tentacle browser setup` + reload message (the `UNKNOWN_OP` precedent).
4. **No hub change**: `refusal` already checks the tab; `forwardOp` needs no
   special case (the result carries no page content, so no pre/post check).

### Files

1. `packages/browser/src/link-schema.ts` — `show` op.
2. `packages/browser/src/classify.ts` — `kind: "show"`, low-risk ask.
3. `packages/core/src/tool-groups.ts` — `browser_show` in the group.
4. `apps/browser-extension/src/ops.js` — the `show` op (ownership-checked).
5. `packages/tools/src/browser.ts` — the tool, name constant, list entry,
   description, version-skew message.
6. Tests: `apps/browser-extension/test/ops.test.ts`,
   `packages/browser/test/classify.test.ts`,
   `packages/tools/test/browser-actions.test.ts`,
   `packages/tools/test/browser-auto-approve.test.ts`, and the pinned browser
   lists in `packages/client/test/browser-status-view.test.ts` and
   `packages/config/test/tool-groups.test.ts`.
7. `changelog.d/browser-show-tab.added.md`.

### Failure modes

- **Tab of the person (never tentacle's)** → hub `refusal` rejects it; if a
  raw frame reaches the extension, its session-tab check rejects it again;
  no Chrome call. Converges to "not shown", said plainly.
- **Tab of another session** → hub `tab … belongs to another session`;
  extension would also reject (`tabSession` mismatch).
- **Tab closed meanwhile** → hub/extension error, tool says it is not open;
  nothing is recreated (no reopen, unlike read/open).
- **User denies / no asker** → `gate` returns the refusal, no `show` op is sent.
- **Auto-accept on** → the ordinary `browserAuto` mark lets it answer;
  `hard` is false, so no surface treats it as payment/secret; no lasting allow
  is created.
- **Person pause / stop** → `act` waits at the boundary and `unpaused` holds
  the op; a stop means nothing is sent.
- **Old extension** → `unknown op show` → setup/reload message; no crash.
- **Window focus fails after tab activation** → the op reports the failure
  honestly; the tab may already be active (the two Chrome calls cannot be
  atomic), and the message says so.

### Tests

Red first, then implementation; non-vacuity by reverting the implementation
once and seeing the new tests fail.

- `apps/browser-extension/test/ops.test.ts` (existing fake chrome + a
  `windows.update` recorder): `show` activates the session's tab and focuses
  its window; a tab the person owns, an unclaimed session, and another
  session are refused with **no** `tabs.update`/`windows.update` call; a
  handed-over tab is still controlled, so it can be shown. Pins the
  "never an arbitrary tab" property.
- `packages/browser/test/classify.test.ts`: the exact `show` verdict
  (`ask: true`, `hard: false`, no `autoNeed`).
- `packages/tools/test/browser-actions.test.ts`: `browser_show` is in the
  group; one ordinary `browser_action` ask (`browserAuto: true`, no
  `browserHard`, no `browserConfigAuto`), then a HubOp-valid `show`; denial
  sends nothing; the description says "only when the person asks"; old
  extension wording.
- `packages/tools/test/browser-auto-approve.test.ts`: even
  `navigation+forms` never marks `browser_show` `browserConfigAuto`.
- Pinned list updates in the client/config tests.

## Execution

*— Ergo, 2026-12-22*

As built, in order:

1. **Red first.** Added the extension tests (existing fake chrome, extended
   with `tabs.update` active logging and a `windows.update` recorder),
   the classifier verdict test, the tool tests (`browser-actions`,
   `browser-auto-approve`) and the pinned browser lists; ran them before the
   implementation: extension `61 pass / 2 fail` (`unknown op show`), classifier
   `ask:false` vs the expected low-risk ask, tool `68 pass / 6 fail` (no
   `browser_show`). The two CLI count tests (`browser-tools-need-extension`)
   were added after the first full gate exposed them.
2. **Implementation.** `HubOp` gains `show` (`packages/browser/src/link-schema.ts:209`);
   `classifyAction` returns the low-risk ask (`packages/browser/src/classify.ts:306`);
   the extension's `show` refuses an unclaimed session or a tab outside the
   session's own set before any Chrome call, then `tabs.update({active:true})` +
   `windows.update({focused:true})` (`apps/browser-extension/src/ops.js:750`);
   `browser_show` is in `BROWSER_TOOL_NAMES` and `TOOL_GROUPS.browser`, with
   `permission: "none"`, `tabKey("write")`, the ordinary `gate` ask and the
   setup/reload message for an old extension (`packages/tools/src/browser.ts:1691`).
3. **Non-vacuity by reverting once.** Saved the implementation diff, ran
   `git checkout --` on the five source files only, and the four feature test
   files went `129 pass / 8 fail`; `git apply` restored it and they went
   `137 pass / 0 fail`. The tests pin the behaviour, not the imports.
4. **Gate.** `bun run check` (typecheck → lint → parallel test) green:
   `30373 pass, 29 skip, 0 fail, 415201 expect() calls, 2083 files, 99.53 s`.
   One earlier run hit the pre-existing flaky
   `packages/cli/test/desktop-link.test.ts` («helper stopped»), which passes
   alone (`38 pass`) and on the final full run. Lint clean on the changed
   files; the two hardcoded browser counts in
   `packages/cli/test/browser-tools-need-extension.test.ts` (10 → 11) are part
   of this change.

Drift from Implementation: none in design. The tool does not use `onTab`:
a closed tab is reported, never reopened just to be shown (the plan's "no
reopen" line). The CLI count test and the `serve.ts` comment were added after
the first full gate; the `apps/browser-extension` manifest version was not
bumped (the `browser-act` precedent: an additive op, and the tool already
reports an old extension).

Live use on the real target: **not reachable from this agent** (it needs the
owner's Chrome with the tentacle extension and a browser-enabled session).
To verify: `tentacle browser setup`, reload the extension, ask the model to
open a page then «show it to me»; the tab and its window come to the front
after the ordinary approval (or silently in auto-accept), and a request to
show an arbitrary personal tab is refused.

## Review

*— claude-opus-5-5, 2026-12-22 (fresh context)*

**Verdict: APPROVE.** Every claim was checked against git and by re-running
it; there are four nits and none blocks the merge. Live use is still owed,
so the task stays in `execution` until the owner tries it in Chrome.

**Owner rule, checked one point at a time:**

- *Asks every time, except in auto-accept.* `browser_show` runs through
  `gate` (`packages/tools/src/browser.ts:1700`). That is the ordinary
  `kind: "browser_action"` ask on the session's ONE injected asker, with
  allow once or deny and no lasting scope. The tool adds no new ask kind and
  no second broker. Its verdict (`classify.ts:306`) is `ask: true`,
  `hard: false` and has no `autoNeed`, so the ask carries `browserAuto` (the
  session's auto-accept may answer it) and never carries `browserConfigAuto`,
  so `browser.autoApprove` cannot answer it, not even at `navigation+forms`.
  It sets no lasting allow and adds no bypass.
- *Only tabs tentacle opened or controls.* There are two independent gates.
  The hub's `refusal` → `ownership.check` runs for every op that carries a
  `tab` (`packages/cli/src/browser-host.ts:686-699`), so it needs no new
  branch. The extension's `show` then requires a claimed session, a tab in
  `s.tabs` and the matching `tabSession` before it makes any Chrome call
  (`apps/browser-extension/src/ops.js:750-756`). A handed-over tab still
  counts, which is correct: the session controls it.
- *The kill switch and the person's pause.* `stoppable` wraps every tool in
  the list, and `act`/`unpaused` hold the op. As a throwaway check I added
  `browser_show` to `ACTING` in `browser-kill-switch.test.ts`. Every
  stop-related assertion held for it: after a stop it asks unmarked, and
  nothing is sent on a deny. The one red line was the next-turn ask count,
  3 instead of 2, which is expected because `show` always asks. I reverted
  the change.

**Re-run evidence (this worktree, HEAD 69ba2a980):**

- **Red first:** I put the five source files back to `HEAD~1` and ran the
  four feature test files: `129 pass / 8 fail`. Restored: `137 pass / 0 fail`.
  This matches Execution step 3.
- **Mutations** (one at a time, each reverted):

  | Mutation | Result |
  |---|---|
  | Extension ownership check → `if (false)` | red (1) |
  | Classifier `autoNeed: "navigation"` | red (2: classifier, auto-approve) |
  | Classifier `hard: true` | red (3) |
  | Classifier `ask: false` (this is the gate bypass) | red (4, including "denied: nothing is sent") |
  | Extension: drop only `s.tabs.has` | **survives**, see N1 |

- **Gate:** `bun run check` exited 0. Typecheck was clean, and Biome checked
  3923 files with no fixes and no diagnostics. Tests: `30373 pass, 29 skip,
  0 fail, 415199 expect() calls, 2083 files, 90.33 s`. The diff adds no
  skip.
- **Tree:** clean before and after. Neither branch commit has a trailer.
  There is no `protocol.d/` note, which is correct: `HubOp` is the browser
  link, not `@tentacle/protocol`, and a new tool name is free.
- **Lists:** every non-doc file that names `browser_close` was checked. The
  three without `browser_show` are not exhaustive lists of the group: a
  kill-switch sample, a pause case and a persistence fixture.

**Nits (none blocks the merge):**

- **N1.** The comment on the extension test says that dropping `s.tabs.has`
  turns it red. It does not: `tabSession` makes that half redundant. The
  property that matters, that the person's tab is refused before any Chrome
  call, is pinned (the `if (false)` mutation turns it red). Only the
  comment's wording is wrong.
- **N2.** The plan's "another session" refusal has no extension test. It is
  covered by the generic hub `ownership.check` and by the `tabSession`
  mismatch in code.
- **N3.** The "refuses" extension test is already green on the pre-feature
  code, because the old extension answers `unknown op`. It is still not
  vacuous, by mutation (N1).
- **N4.** `browser_show` is not in the kill-switch `ACTING` sample. The
  behaviour holds when checked by hand (above); a later task could add it
  with the "always asks" count.

**How the executor behaved:** the plan was source-verified and the citations
check out. The red, revert and gate numbers it reported are reproducible
(its gate run differs only in expect-call count, 415201 vs 415199, and wall
time). It reported the flaky `desktop-link` run honestly and claimed no live
use. The one overclaim is the N1 mutation comment.