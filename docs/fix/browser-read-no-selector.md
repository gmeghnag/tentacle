# fix/browser-read-no-selector — `browser_read` without a selector says «nothing matches undefined»

> **Status:** implementation (APPROVED, delegated by the owner)
> **Branch:** `fix/browser-read-no-selector`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet, standard Review
> **Changelog:** `changelog.d/browser-read-no-selector.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-11*

Owner live test, 2026-12-11 16:12 (real Chrome, extension 0.3.0 built from
`main` 1e133e78, assistant daemon, local Qwen model): on
`https://www.corriere.it`, freshly opened by `browser_open`, `browser_read`
reported as «without a selector» failed with `nothing matches undefined` in both
text and outline mode, 3 times over some seconds. `selector: "body"` worked.

### What produces the message

`apps/browser-extension/src/page.js:701` prints `nothing matches ${msg.selector}`
whenever `root` is falsy. Two inputs give the exact string (repro below):

- **A:** no selector (`page.js:699`, `root = doc.body`) and `document.body` is null.
- **B:** the selector is the *string* `"undefined"`. `packages/tools/src/browser.ts:570`
  forwards any string the model sends, `packages/browser/src/link-schema.ts:108`
  accepts it, and `page.js:694` finds no `<undefined>` element.

### Root cause

**Named:** the missing-root message interpolates the raw selector, and the tool
passes a placeholder string (`"undefined"`) through as a real CSS selector.

**Leading explanation, not confirmed: B.** It fits every observation with no
unusual page: both modes fail (the root is chosen before the mode,
`page.js:690-701`), it repeats (a model repeats its own habit), and `"body"`
works. A needs `document.body` null while `querySelector("body")` finds one on a
loaded page, and the probe below did not see that. The deciding evidence is the
`browser_read` tool call's input in that session's log (not read by the planner:
it is the owner's data, outside this worktree). The design fixes A and B, so it
does not wait for that answer.

### The other hypotheses

- **Captured body (stale page object):** not possible. `createPage` keeps `doc`
  only (`page.js:82`, `:878`); `doc.body` is read at each call (`:699`).
  Re-injection reuses the same object (`:861`; `ops.js:96`).
- **Overlay code (feat/browser-overlays):** it only reads `doc.body`
  (`page.js:374`, `:401`), after the failing line. The no-selector line predates
  it: `git show 602b91f4:apps/browser-extension/src/page.js` has
  `root = doc.body` at line 463.
- **Site-specific document shape:** not seen in headless Chrome (no extension,
  empty profile, no consent state), so it does not rule out the owner's browser.

**Repro** (2026-12-11, `.tentacle/tmp/browser-read-no-selector/`):

```ts
// repro.ts
await import("../../worktrees/browser-read-no-selector/apps/browser-extension/src/page.js");
const create = (globalThis as any).__tentacleCreatePage;
const found = { tagName: "BODY" };
const doc = (body: unknown) => ({ body, querySelector: (s: string) => (s === "body" ? found : null) });
console.log("A", create(doc(null)).handle({ kind: "read" }));
console.log("B", create(doc(found)).handle({ kind: "read", selector: "undefined" }));
```

```
A { error: "nothing matches undefined" }
B { error: "nothing matches undefined" }
```

Live DOM probe (`probe.ts`: Chrome `--headless=new`, throwaway profile, CDP
`Runtime.evaluate` at t=3 s and t=12 s of `document.body?.tagName`,
`!!document.querySelector("body")`, the root's children and every `body`'s
ancestor path):

```
www.corriere.it    t=3s, t=12s  body=BODY qs=true  HTML>[HEAD,BODY]       text/html, complete
www.repubblica.it  t=3s, t=12s  body=BODY qs=true  HTML>[HEAD,BODY#home]  text/html, complete
example.com        t=3s, t=12s  body=BODY qs=true  HTML>[HEAD,BODY]       text/html, complete
```

## Implementation

*— claude-sonnet-5-5, 2026-12-11* · **APPROVED** (owner delegated the details)

### Load-bearing assumption

A no-selector read reaches `page.js` with no `selector` key unless the model
sent a string: `browser.ts:570` adds the key only when `input.selector` is
defined. So the two paths above are the only ways to this message.

### Preconditions

- `read` is the only place a root is chosen, for all three modes
  (`page.js:689-701`).
- The extension passes the op through unchanged (`ops.js`, `pageOp`:
  `{ target: "tentacle-page", ...msg }`).
- No AGENTS §7 rule is touched: no protocol or schema change, no permission
  change (`browser_read` stays `permission: "none"`, `browser.ts:559`).

### Orchestrator decisions

1. **Placeholder selectors.** In the tool, a trimmed selector that is `""`,
   `"undefined"` or `"null"` means no selector. *Chosen:* normalise there, the
   one place model input enters; no second copy in `page.js`. None of the three
   is a useful CSS selector.
2. **Body lookup.** `doc.body ?? doc.querySelector("body") ??
   (doc.readyState === "loading" ? null : doc.documentElement)`. *Chosen over*
   the unconditional `documentElement` fallback: while the page is still
   parsing, that would answer with an empty or head-only read that looks like
   success.
3. **Messages.** With a selector: `nothing matches <selector>` (unchanged).
   Without: `the page has no body yet — read it again in a moment`.

### Design and files

1. `packages/tools/src/browser.ts` (`createReadTool`, ~:564-571): compute the
   effective selector per decision 1 and spread that into the op.
2. `apps/browser-extension/src/page.js` (:698-701): decisions 2 and 3.
3. `apps/browser-extension/manifest.json:4`: `0.3.0` → `0.3.1`.
4. `changelog.d/browser-read-no-selector.fixed.md`: `- **Reading a browser tab
   without a selector no longer fails with «nothing matches undefined».** …`
   (say that the extension must be reloaded).

### Failure modes

- Page still parsing, no body: explicit error, the model retries.
- Loaded document with no `body` (XML, SVG): reads `documentElement`.
- `documentElement` also null: the «no body yet» error.
- A real selector that matches nothing or is invalid: unchanged
  (`page.js:693-697`, `:701`).
- Version skew: an old extension with the new daemon gets fix B only; a new
  extension with an old daemon gets fix A only, and `"undefined"` still fails.
  Live use needs both updated.

### Tests

Red first, on the assertion.

- `packages/tools/test/browser.test.ts` (`tools()` + `fakeBackend`):
  `browser_read` with `selector` `"undefined"`, `"null"` and `"  "` sends a read
  op with no `selector` key; `"body"` is passed through. Red today.
- `apps/browser-extension/test/page.test.ts` (`docOf`):
  - `doc.body = null`, `querySelector("body")` returns the body: text and
    outline modes read it. Red today.
  - no body, `readyState: "loading"`: the error is the «no body yet» one and does
    not contain `undefined`. Red today.
  - no body, `readyState: "complete"`: reads `documentElement`. Red today.
  - a missing selector still answers `nothing matches .x` (guard, green).

No journey test: no new cross-client path.

## Execution

*— claude-sonnet-5-5, 2026-12-11*

- **Step 0 not done:** the 16:12 session log is the owner's data, outside this
  worktree. Whether A or B happened is still unconfirmed.
- **Load-bearing check: holds.** `browser.ts:570` (before the change) added
  `selector` only when `input.selector !== undefined`; it is the only production
  sender of a `read` op, and `ops.js:451` passes it through.
- **Red first** (reproduces the message; used instead of re-running the Repro
  script): 5 new tests failed, the page ones with `nothing matches undefined`,
  the tool one on `not.toHaveProperty("selector")` (value `"undefined"`). The
  missing-selector guard was green.
- **As built:** the four planned files, per decisions 1–3. No drift in
  production code. No schema change.
- **Test correction after the first green run:** two page tests asserted child
  text, but the fake's text mode reads `innerText`. The assertions now read the
  body's and the document element's `innerText`; mutations M1 and M3 below show
  they still bite.
- **Mutations** (each applied by hand, then reverted):

  | Mutation | Failing tests |
  |---|---|
  | M1 no `querySelector("body")` fallback | null-`body` fallback |
  | M2 no `loading` guard | no body while loading |
  | M3 no `documentElement` fallback | loaded document with no body |
  | M4 old message without selector | while loading; no document element |
  | M5 no `trim()` | placeholder selector |
  | M6 selector not normalised | placeholder selector |

- **Narrow run:** `apps/browser-extension`, `packages/browser`,
  `packages/tools/test/browser*`: 233 pass, 0 fail; biome clean on the changed
  files. Full gate: run by the orchestrator.
- **Live use: not done** (not reachable by the agent), so the task stays in
  execution. Owner: update the daemon and restart it, reload the extension
  (0.3.1), re-run the corriere.it read without a selector in text and outline
  mode.

## Review

*— claude-opus-5-5, 2026-12-11*

**Verdict: APPROVE.** No HIGH or MEDIUM findings, privacy included.

- **Gate:** the two touched test files, 84 pass / 0 fail; `bun run lint` and
  `bun run typecheck` clean. The full suite was not run (review brief).
- **Mutations (all caught, then reverted):** no `querySelector` fallback; no
  loading guard; `""` dropped from the placeholder list; no `trim`.
- **Premises:** the selector is added to the op only when defined: TRUE. The
  extension passes the op through (`ops.js:86`): TRUE.
- **Attacks:** (1) a real selector dropped by the normalisation: only the three
  exact placeholders match. (2) XML root without `innerText`: `textIn` falls back
  to `textContent`. (3) XML with a nested `<body>`: only that element is read
  (checked with a fake document); too narrow a case to count. (4) §7: no wire,
  persistence or permission change.
- **Open:** live use is still pending (Execution), so the task is not `done`.

### Orchestrator note — the deciding evidence (2026-12-11)

*— claude-opus-5-5, 2026-12-11 (orchestrator)*

The owner's session log (assistant daemon, «test overlay 3») shows the three failing calls carried **no `selector` at all**: `{"tab":…,"mode":"text"}`, `{"tab":…}`, `{"mode":"outline","tab":…,"maxChars":2000}`. So it was **A** (`doc.body` null with no selector on corriere.it), not B (a `"undefined"` placeholder). The merged fallback (`doc.body ?? querySelector("body") ?? documentElement` once not loading) covers A; why `document.body` was null on that page stays unexplained until the live re-run.

**Live use (2026-12-11, owner's Chrome, extension 0.3.1, assistant daemon + local Qwen): PASS.** On corriere.it a read with NO selector returns the page (title, overlay block, body text). Probe: `:root > body` reads the same body (so `<body>` is a direct child of `<html>` — not moved), `:root` outline is a normal tree. **Likely cause of the original failure: timing** — `browser_open` does not wait for load (slice E3 of eval/browser-efficiency), so the first reads ran while the heavy page was still parsing, before `<body>` existed; the old message then printed `undefined`. Not proven (the re-run succeeded at once); the new message names the missing body instead.
