# fix/browser-error-page — A Chrome error/warning page must say so, not «the page does not answer»

> **Status:** implementation (APPROVED)
> **Branch:** `fix/browser-error-page`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** a weaker model may execute; standard in-context Review
> **Changelog:** `changelog.d/browser-error-page.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-08*

Owner TUI, 2026-12-08, a self-hosted service with a self-signed certificate: `browser_read tab … mode outline` and `mode text` both returned «the page does not answer: Frame with ID 0 is showing error page». The tab shows Chrome's certificate interstitial (or a network error page). Content scripts cannot run there, and `chrome.scripting.executeScript` rejects with that message. The model then believed it could «pass the interstitial» itself. Nothing in the answer says the tab is not the site, or what the user should do.

Constraint: tentacle must NEVER try to bypass a certificate warning (no proceed-click, no flags, no debugger tricks). The fix is wording only.

Builds on `fix/browser-bad-selector` (merged): `pageOp` injects only on «no receiver».

**Repro:** none yet. The executor writes the red test first (below) and pastes its failure here. Note: the TODO.md index has no entry for this task; the orchestrator adds one.

**Repro (as run):** `bun test apps/browser-extension/test/ops.test.ts` on the unfixed code, with the new tests: `Expected to contain: "Chrome error or warning page" / Received: "the page does not answer: Frame with ID 0 is showing error page"` (full transcript in Execution).

## Implementation

*— claude-sonnet-5-5, 2026-12-08*

### Load-bearing assumption

On an error page, `chrome.tabs.sendMessage` fails with the «no receiver» wording and the inject-retry's `executeScript` then rejects with «Frame with ID 0 is showing error page». Verified in code: the only place that produces «the page does not answer: …» is the retry `catch` at `apps/browser-extension/src/ops.js:90-91`, reached only when `NO_RECEIVER` (`ops.js:17`) matches the first failure (`ops.js:85`). The owner's message has exactly that prefix, so it came through this path. The rejection text itself comes from Chrome (owner evidence, not reproducible here).

### Preconditions

- `touchable` (`ops.js:63-74`) passes the interstitial: `chrome.tabs.get` reports the target `https://` URL and `isTouchable` (`ops.js:9-11`) accepts only http(s). A `chrome-error://` URL is already refused at `ops.js:70-72` with «browser or extension page», so no change is needed there.
- `pageOp` is the single path for read, click, type and scroll (`ops.js:441-447`), so one change covers all four.
- Test seam: `setup()` in `apps/browser-extension/test/ops.test.ts:6-59` with `(s.chrome.scripting as Any).executeScript` and `(s.chrome.tabs as Any).sendMessage` overridden per test (pattern at `ops.test.ts:153-180`).
- The other `executeScript` call (`hookConsole`, `ops.js:137`) swallows errors and is out of scope.
- No AGENTS §7 invariant is touched: extension-local, no protocol, persistence, or laptop-effect change.

### Design

In the retry `catch` of `pageOp` (`ops.js:90-91`), add a module constant next to `NO_RECEIVER`:

`const ERROR_PAGE = /showing error page/i;`

If `ERROR_PAGE` matches the message, return `fail(ERROR_PAGE_MESSAGE)`:

«this tab shows a Chrome error or warning page (e.g. an untrusted certificate or a network error), not the site — tentacle cannot read or act on it; ask the user to open the site in that tab (or trust the certificate) and try again»

Otherwise keep the current «the page does not answer: …».

Also match `ERROR_PAGE` on the FIRST `sendMessage` failure (`ops.js:85`), in case Chrome reports it there. This costs one line and avoids a wrong «page error as-is» reply. Check order: `ERROR_PAGE` first, then `NO_RECEIVER`.

Orchestrator decisions — recommended option taken (details delegated by the owner):
- Pattern match on the Chrome message only; do NOT add extra `chrome.tabs.get` probing (title/status heuristics are unreliable and add calls). Chosen.
- Message is in the extension's `fail` string, same for read/click/type/scroll because they share `pageOp`. Chosen.
- No bypass of any kind. This does not weaken any §7 trust rule, so no owner question.

### Files

1. `apps/browser-extension/src/ops.js`: add the `ERROR_PAGE` regex and message constant; branch in both `catch` blocks of `pageOp`.
2. `apps/browser-extension/test/ops.test.ts`: new tests.
3. `changelog.d/browser-error-page.fixed.md`: one bullet, e.g. `- **Browser tools: a Chrome error or certificate warning page says so.** On a tab showing such a page, \`browser_read\`/click/type/scroll now answer that the tab is not the site and that the user must open it or trust the certificate, instead of «the page does not answer»; tentacle never tries to pass the warning.`

### Failure modes

- Unrelated `executeScript` rejection (e.g. a tab closed mid-call): does not match `ERROR_PAGE`, so the old «the page does not answer: …» is kept (tested).
- `sendMessage` itself reporting the error-page text: handled by the first-catch match.
- Chrome rewording the message: falls back to the old text. This is no regression, but the model could repeat the misbelief. Noted as debt; the regex is one place to update.
- Page's own real error that happens to contain the phrase: negligible; it would get the same safe wording.

### Tests

In `ops.test.ts`, red first on the current code (assert on the message, not an import error):
1. `executeScript` rejects with «Frame with ID 0 is showing error page» after a no-receiver `sendMessage`: for each of read, click, type, scroll the result is `{ ok: false }`, the error contains «Chrome error or warning page» and «trust the certificate», and does not contain «does not answer».
2. `sendMessage` rejects directly with the error-page text: same message, and `executeScript` is never called.
3. A different `executeScript` rejection still gives «does not answer» (guards over-matching). This one is green before and after.
4. Non-bypass: in the error-page case, `executeScript` is called once (the content-script injection) and `chrome.debugger.*` is never called (`calls` has no `attach`/`cmd`).
Non-vacuity by mutation: drop the `ERROR_PAGE` branch and confirm tests 1-2 fail, then revert.

## Execution

*— claude-sonnet-4-5, 2026-12-08*

**Load-bearing check (first):** re-verified — `apps/browser-extension/src/ops.js:91` is the only code producing «the page does not answer»; reachable only via the `NO_RECEIVER` retry (the other occurrences are comments/other packages). Holds.

**Red first.** New tests in `apps/browser-extension/test/ops.test.ts` (after the existing retry test) on the unchanged code:

```
(fail) an error page says so for read, click, type and scroll
  Expected to contain: "Chrome error or warning page"
  Received: "the page does not answer: Frame with ID 0 is showing error page"
(fail) sendMessage itself reporting the error page gets the same wording
  Received: "Frame with ID 0 is showing error page"
 24 pass / 3 fail
```
(The third failure was a test bug, not the property: Bun 1.4.5's `toMatchObject` with `expect.stringContaining` corrupts the matched field — `r.error` became a non-string, so `toContain` threw. The guard test now reads the error into a local string before asserting. Noted, not a product issue.)

**As built.**
- `apps/browser-extension/src/ops.js:18-21`: `ERROR_PAGE = /showing error page/i` + `ERROR_PAGE_MESSAGE` (the «Chrome error or warning page … trust the certificate» wording) next to `NO_RECEIVER`.
- `apps/browser-extension/src/ops.js:86-104` (`pageOp`): message captured once per catch; `ERROR_PAGE` checked before `NO_RECEIVER` in the first catch (returns the new wording, no injection), and again in the injection-retry catch before the old «does not answer» fallback. One change covers read/click/type/scroll (`handle` shares `pageOp`).
- `changelog.d/browser-error-page.fixed.md`: added.

**Tests (green).** `bun test apps/browser-extension/test/ops.test.ts` → 27 pass / 0 fail. Covers: all four ops on the error page (new wording, no «does not answer»); `sendMessage` reporting it directly (no `executeScript`); a different `executeScript` rejection keeps «does not answer» + Chrome's text (over-match guard); non-bypass (exactly one injection, no `debugger.attach`/`sendCommand`).

**Non-vacuity (mutation).** Neutered both `ERROR_PAGE` branches (`false && …`) → 2 fail (the two error-page tests); restored → 27 pass. Guard test 3/4 stay green before and after by design.

**Drift from Implementation:** none in behaviour. Only the test-assertion style differs (Bun 1.4.5 matcher-corruption workaround above). Lint on the two changed files: clean. Full `bun run check` not run (orchestrator gate). No protocol/persisted-format change → no `protocol.bump` needed.

## Review

*— claude-opus-5-5, 2026-12-08*

Verdict: PASS. ops.test.ts 27 pass/0 fail; lint and typecheck clean. Diff reviewed: both pageOp catches match ERROR_PAGE first; no bypass path, no debugger calls, no §7 invariant touched; no private data in the diff. Tests assert wording absent on main, so they fail on the old code. No HIGH/MEDIUM findings. Mutation not re-run; relied on the Execution record.
