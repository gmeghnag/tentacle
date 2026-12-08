# fix/browser-bad-selector — A non-CSS selector must say so, not «the page does not answer»

> **Status:** implementation (APPROVED)
> **Branch:** `fix/browser-bad-selector`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** a weaker model may execute; standard in-context Review
> **Changelog:** `changelog.d/browser-bad-selector.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-08*

Owner TUI, 2026-12-08: `browser_read main >> nth=0` returned «the page does not answer: Error message from listener couldn't be parsed or was empty.» The model passed a Playwright selector (`>>`, `nth=`); the tool says nothing about the syntax, and the error blames the page, so the model cannot correct itself.

Chain, from source (not yet reproduced, see Repro):
1. `read` does `doc.querySelector(msg.selector)` with no try/catch (`apps/browser-extension/src/page.js:446`). `>>` is not CSS, so it throws a `SyntaxError` DOMException.
2. `handle` is called bare inside the `onMessage` listener (`page.js:604-607`); the throw escapes the listener and Chrome hands the sender the opaque «Error message from listener couldn't be parsed or was empty».
3. `pageOp` treats ANY `sendMessage` failure as «tab opened before the extension» (`apps/browser-extension/src/ops.js:77-87`): it re-injects `src/page.js`, retries, fails again and reports «the page does not answer».
4. `packages/tools/src/browser.ts:548` gives `selector` no description, and the tool text only says «`selector` narrows to one element» (`:544`).

Only `read` takes a `selector` (`rg selector apps/browser-extension/src` → `page.js:411,429,446,447`); click/type use refs, so nothing else to fix there.

**Repro:** to be captured by the executor BEFORE any edit (AGENTS §1): the red tests below are the repro. Expected today: the page test gets a thrown `SyntaxError` out of `handle`; the ops test sees `executeScript` called once and the error «the page does not answer: …».

## Implementation

*— claude-sonnet-5-5, 2026-12-08* — **APPROVED** (owner delegated the details; no §7 trust rule is touched: extension-internal, no wire/protocol/persistence change).

### Load-bearing assumption

A throw inside `handle` is what makes Chrome return the opaque listener error, and `pageOp` then misreads it as «no content script». Proven statically by `page.js:604-607` (no catch) and `ops.js:79-86` (any catch ⇒ inject). Falsified/confirmed by the two red tests.

### Preconditions

- Double injection is already guarded: `page.js:585-586` only installs the log hooks, `__tentaclePage` and the listener `if (!globalThis.__tentaclePage)`. No change needed; the plan only pins it with a test.
- `handle` is reachable in tests via `__tentacleCreatePage` (`page.js:583`; `page.test.ts:163-174`), with the fake doc's `querySelector` at `page.test.ts:158`.
- `ops` tests inject `chrome.tabs.sendMessage` / `scripting.executeScript` fakes (`ops.test.ts:37-47`, overridden at `:330,:346`).
- The extension is plain JS, no pod/laptop boundary involved.

### Design

Orchestrator decisions (recommended option picked):
- **Where to catch:** inside `handle` (one try/catch around the dispatch), not only in the listener, so every op returns `{error}` instead of throwing, and the test reaches it through `createPage`. The listener stays as is.
- **How to detect «no receiver»:** match the message against `/Receiving end does not exist|Could not establish connection/i` (Chrome's text for a tab with no content script). Anything else is the page's real error and is returned unchanged.

Changes:
1. `page.js` `read`: wrap `querySelector` in try/catch; on throw return `{ error: 'not a CSS selector: "<sel>" — Playwright syntax (>>, nth=, text=) is not supported; use CSS, e.g. "main"' }` (the DOMException message is appended for non-Playwright invalid CSS). `handle` gets a generic try/catch → `{ error: String(e?.message ?? e) }`.
2. `ops.js` `pageOp`: in the first `catch (e)`, re-inject only if the message matches the no-receiver pattern; otherwise `return fail(e.message)`. The retry's own failure keeps «the page does not answer: …».
3. `browser.ts`: the `selector` schema gets `.describe("CSS selector (not Playwright: no >>, nth=, text=)")` and the tool description says «CSS `selector`».

### Files

1. `apps/browser-extension/src/page.js`
2. `apps/browser-extension/src/ops.js`
3. `packages/tools/src/browser.ts` (~:544, :548)
4. tests: `apps/browser-extension/test/page.test.ts`, `ops.test.ts`
5. `changelog.d/browser-bad-selector.fixed.md`

### Failure modes

- Invalid CSS (`main >> nth=0`, `a[`): `{error}` in words, model corrects; no re-inject.
- Valid CSS, no match: unchanged («nothing matches …», `page.js:447`).
- Tab genuinely without content script: «Receiving end does not exist» still re-injects once and retries (existing behaviour kept).
- Re-injected twice: guard at `page.js:586` ⇒ one listener.
- Any other throw inside an op: now `{error: message}` instead of an opaque listener error.
- Chrome rewording the no-receiver message: falls into the «real error» branch, i.e. a tab opened before the extension would fail with that message instead of recovering. Mitigation: pattern has two known variants; Review should check the strings in the Chrome docs/source.

### Tests

Red on today's code first (§9), then green; confirm non-vacuity by mutation.
- `page.test.ts`: fake doc whose `querySelector` throws a `SyntaxError` for `main >> nth=0`: `handle({kind:"read", selector})` returns `.error` containing `not a CSS selector` and `CSS` (today it throws). A second test: a throwing op returns `{error}` rather than throwing.
- `ops.test.ts`: `sendMessage` rejects with «Error message from listener couldn't be parsed or was empty.»: result `{ok:false}` whose error contains that text/the real message, `executeScript` NOT called with `src/page.js`. Second: it rejects with «Could not establish connection. Receiving end does not exist.» once, then resolves: `executeScript` called once with `files:["src/page.js"]`, result ok.
- Double-injection guard (optional, `page.test.ts`): only if testable without a new seam; otherwise state it is covered by the existing guard and skipped.
- Gate: `bun test apps/browser-extension`, then `bun run check`.

Changelog fragment `changelog.d/browser-bad-selector.fixed.md`: «**Browser tools: a bad selector says so.** `browser_read` with a non-CSS selector (e.g. Playwright's `>>`) now answers «not a CSS selector» with a hint, instead of «the page does not answer»; the extension no longer re-injects its script on any error but "no receiver".»

### Notes / out of scope

The owner's same turn also had a React `<select>` that `browser_click` did not set. Not addressed here (a `<select>` needs its value set and a native `change`/`input` event dispatch, not a click); candidate follow-up task.

## Execution

*— claude-sonnet-4-5, 2026-12-08*

As-built, in the Implementation's order.

1. **Red first** (§9): added the four planned tests before any source edit.
   `bun test apps/browser-extension/test/{page,ops}.test.ts` → 65 pass, 4 fail:
   the two page `selector` tests and the generic-catch test threw out of
   `handle` (`SyntaxError`/`Error` at `page.js:446`, `:401`), the ops test saw
   `executeScript` called and «the page does not answer». That is the plan's
   load-bearing assumption confirmed: a throw inside `handle` is what produces
   the opaque listener error and the supervisor's misread.
2. `page.js`: `read` wraps `doc.querySelector` in try/catch (`:451-458`); a new
   `selectorError` (`:444-450`) returns `not a CSS selector: "<sel>" — Playwright
   syntax (>>, nth=, text=) is not supported; use CSS, e.g. "main"`, appending
   the DOMException text only for invalid CSS that is not Playwright syntax.
   `handle` got one generic try/catch → `{ error: String(e?.message ?? e) }`
   (`:590-604`), so no op can escape the listener.
3. `ops.js`: `NO_RECEIVER` pattern (`:17`); `pageOp`'s first catch re-injects
   only when the message matches, else `fail(e.message)` (`:82-84`). The retry's
   own failure still says «the page does not answer».
4. `browser.ts`: the `selector` schema got
   `.describe("CSS selector (not Playwright: no >>, nth=, text=)")` and the tool
   description says «A CSS `selector` narrows to one element» (`:544-552`).
5. `changelog.d/browser-bad-selector.fixed.md` written. No protocol/schema
   change, so no `protocol.d/` note and no `protocol.json` regeneration.

Tests added (all red on the old code, green now):
- `page.test.ts` — «a Playwright selector says so instead of throwing out of
  handle»; «invalid CSS keeps the browser's own words in the hint»; «an op that
  throws returns {error} instead of throwing».
- `ops.test.ts` — «a page error is returned as-is, never mistaken for a missing
  script»; «no receiver still injects the content script once and retries»;
  «a retry that still fails says the page does not answer».

Mutation checks (temporary, each reverted; §9 non-vacuity):
- remove the `querySelector` try/catch → 2 page tests fail (`−5/+1` hunk).
- make `handle`'s catch rethrow → «an op that throws …» fails (1).
- drop the `NO_RECEIVER` guard (unconditional re-inject) → the ops «page error
  as-is» test fails (1).

Green: `bun test apps/browser-extension/test/page.test.ts
apps/browser-extension/test/ops.test.ts packages/tools/test/browser.test.ts` →
86 pass, 0 fail; `bunx biome check` on the five changed files → clean (no fixes).
The full gate is the orchestrator's script.

Drift from the Implementation: none in behaviour. Only detail changed: the
comment wording and the Playwright detection being a small regex (also covers
`:has-text(`, `xpath=`), as the plan left the predicate open.

Skipped: the optional double-injection-guard test — it needs a fake
`globalThis`/`chrome` seam the page harness does not have; the guard at
`page.js:585-586` is unchanged, so the plan's optional path applies.

Unverified: the owner's live TUI turn (the real extension + page). Verify by
running `browser_read` with `selector: "main >> nth=0"` on any tab: it must say
«not a CSS selector», and a normal CSS selector must still read.

## Review

**Verdict: APPROVE-WITH-NITS** (no HIGH/MEDIUM)

Gate: `bun test apps/browser-extension packages/tools` 1105 pass / 0 fail; lint clean; typecheck clean. Mutation (drop NO_RECEIVER guard; rethrow in read; rethrow in handle) → 4 tests fail; restored byte-identical to HEAD. No privacy leaks in diff.

Nits: (1) `PLAYWRIGHT` regex `text=` also matches valid CSS like `[data-text=x]`: only drops the DOMException detail, harmless. (2) A mid-navigation "message port closed" error is now returned instead of re-injected: acceptable, honest. (3) `.describe()` precedes `.optional()` in browser.ts; check the description reaches the JSON schema.

Attacks tried: invalid CSS no re-inject (holds); no-receiver retry once (holds); retry failure message (holds); double-injection guard (existing, untouched).

Executor stayed in scope. Same model family as the planner: shared blind spots possible; blast is contained.

*— claude-opus-5-5, 2026-12-08*
