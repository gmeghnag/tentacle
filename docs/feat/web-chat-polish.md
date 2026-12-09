# feat/web-chat-polish — `apps/web`: rich renderers, the agents sidebar, visual fidelity (S5b)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated)
> **Branch:** `feat/web-chat-polish`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** strong model executes (it reuses phone modules across apps); standard Review, fresh context recommended
> **Changelog:** `changelog.d/web-chat-polish.added.md`

## Context

*— claude-opus-5-5, 2026-12-09*

Slice **S5b** of `docs/eval/web-client.md`, exactly as
`docs/feat/web-app-chat.md` «Split (this branch = S5a)» defines it
(`web-app-chat.md:119-130`): rich renderers — syntax highlighting
(`highlight.js` via `code-block.ts`), coloured diff (`diff-view.ts`), markdown
tables, the sidebar «Agents in this session» (only with sub-agents) — and a
visual fidelity pass against the mockup
`.tentacle/mockups/web-client-chat/conversazione.inline.html` (variant B,
English text). S5a (merged `8f807677`) built the page, the dial, the
transcript, the composer and the build hardening; it is reused, not redone.

What S5a left plain, by design (`web-app-chat.md:128-130`):

- a code block is `<pre className="code"><code>{block.text}</code></pre>`
  (`apps/web/src/transcript/Prose.tsx:73-78`) — no highlighting, no Copy;
- a table is cells joined by ` │ ` in a `<pre>`
  (`Prose.tsx:79-84`, comment «rich tables are S5b»);
- a tool row's body is only `summary.output` (`apps/web/src/transcript/Rows.tsx:64`):
  the row's `diff` (`apps/mobile/src/transcript-rows.ts:132-133`, live only)
  is never drawn;
- there is no left column at all: `Session.tsx:25-32` is a header with a grey
  banner «Approvals happen on your phone.» — the mockup's layout **4B** (the
  owner's pick, `web-app-chat.md:29`) has a 300 px column with the grant facts
  and, only with sub-agents, «Agents in this session» (mockup `webSidebar`,
  `conversazione.inline.html:2678-2684`), and its header shows the turn state
  in words instead of the banner (`convHeader`, `:2686-2691`).

Owner constraints carried from S5a: all text in English; the owner is
colour-blind — **no meaning by hue alone** (a diff line carries its `+`/`−`
sign before any colour; «Copied» is a word, not a colour); approvals stay on
the phone; code and build only, nothing deployed.

**Repro** (2026-12-09, this worktree at `8f807677`):

```
$ grep -rnE "highlight|diffView|columnAlign|clipboard|Agents in this session" apps/web/src | wc -l
       0
$ grep -n "S5a\|S5b" apps/web/src/transcript/Prose.tsx
80:      // S5a: a plain monospace block in the wide lane (rich tables are S5b).
```

Environment fact found while planning (not a bug of this task): in a fresh
worktree `apps/mobile` has no `node_modules`, so a runtime import of a phone
module from `apps/web` fails to resolve its deps. Script
`.tentacle/tmp/web-chat-polish/probe.ts` (dynamic `import()` of each module,
print ok/FAIL):

```
FAIL apps/mobile/src/markdown.ts ResolveMessage: Cannot find package 'marked' …
FAIL apps/mobile/src/code-block.ts ResolveMessage: Cannot find package 'highlight.js' imported from …/apps/mobile/src/highlight.ts
ok apps/mobile/src/table-layout.ts columnAlign
ok apps/mobile/src/diff-view.ts DIFF_MAX_CHARS,DIFF_MAX_LINES,countDiff,diffView
FAIL apps/mobile/src/subagent-label.ts ResolveMessage: Cannot find package '@tentacle/core' …
```

and `bun test apps/web/test` on this worktree as checked out = `40 pass, 4
fail` (all four `Cannot find module '@tentacle/core' from …/apps/mobile/src/…`).
The CI gate installs the FULL workspace, mobile included
(`.github/workflows/test.yml:5-8`, `:41`), so the executor runs
`bun install --frozen-lockfile` in the worktree first and re-runs this as the
baseline (expected: all web tests pass).

## Implementation

*— claude-opus-5-5, 2026-12-09*

**APPROVED** (orchestrator, details delegated by the owner). No choice below
touches an AGENTS §7 trust rule: no daemon method, no allowlist entry, no
approval path, no protocol or on-disk change; the CSP is unchanged.

### Load-bearing assumption

**The phone's pure renderers run unchanged in the page and its tests: their
transitive imports are browser-safe, and `highlight.js` resolves for `apps/web`
the same way `marked` already does.** Cited:

- `code-block.ts` → `highlight.ts` imports only `highlight.js/lib/core` + 14
  grammars (`apps/mobile/src/highlight.ts:14-28`); S5a's closure check bundled
  `code-block.ts` and `diff-view.ts` for `target:"browser"` with no
  RN/Expo/Bun/Node import (`web-app-chat.md` Repro 2, lines `code-block.ts ok`,
  `diff-view.ts ok`). `table-layout.ts` has no import at all
  (`apps/mobile/src/table-layout.ts:8-20`); `subagent-label.ts` imports only
  `@tentacle/core` and `@tentacle/protocol` (`subagent-label.ts:4,15`).
- `highlight()` returns `{text, scope}` spans, never HTML to inject
  (`highlight.ts:101-112`, `:137-152`), so rendering stays CSP-clean (no
  `dangerouslySetInnerHTML`, `web-app-chat.md` §10).
- `marked` precedent: the phone's modules import it from `apps/mobile`, and
  the page resolves it once through `resolve.dedupe`
  (`apps/web/vite.config.ts:45-46`) plus its own dependency
  (`apps/web/package.json` `"marked": "12.0.2"`). `highlight.js` is pinned
  `11.12.0` in `apps/mobile/package.json:33` and locked
  (`bun.lock:1269`), and is declared nowhere else — so `apps/web` must declare
  it (same pin) and dedupe it, or `vite build` in an install that filters out
  mobile (`.github/workflows/build.yml:62`) cannot resolve it.
- The forbidden-import plugin already fails the build if any of these pulls
  RN (`apps/web/vite.config.ts:11`, `:30`): split, never shim.

The executor proves it first (Execution, step 0): after `bun install`, a
throwaway `apps/web` test that imports `codeBlockView`, `diffView`,
`columnAlign`, `subagentLabel` and asserts one value each passes, and
`bun run web:build` succeeds with `highlight.js` in the bundle.

### Preconditions

- **Width per block is one decision** (`apps/web/src/block-lane.ts:26-56`):
  `code`, `table` → `wide`; tool rows → `wide`. The new renderers only change
  what is inside a lane, never which lane.
- **Code lines:** `codeBlockView(text, lang)` → `{label, lines[{key, spans}]}`,
  splits spans at newlines, blank line = one space, unknown language = one
  plain span (`code-block.ts:41-64`, `highlight.ts:142-149`); size gate
  `HIGHLIGHT_MAX_CHARS = 20_000` (`highlight.ts:115`).
- **Diff rows:** `diffView(detail)` → hunks of `add|del|ctx` lines with old/new
  numbers, bounded (`DIFF_MAX_LINES = 400`, `DIFF_MAX_CHARS = 200_000`,
  `hidden` count) and **strips the leading sign** (`diff-view.ts:111-131`) —
  so the page must put it back as text. Its counts equal the tool row's
  `+n −m` (`diff-view.ts:5-9`, `:47-59`).
- **Table alignment:** `columnAlign({header, rows})` → `"right"` for a column
  whose non-empty body cells are all numbers (`table-layout.ts:10-20`); cells
  arrive flattened to text (`apps/mobile/src/markdown.ts:181-186`).
- **Sub-agent rows:** `session.onSubagents(rows)` delivers the live
  `SubagentRow[]` (`packages/client/src/remote-session.ts:1394`); S5a reduces
  it to a boolean (`apps/web/src/web-session.ts:255-258`, view field `:118`).
  A row has `id`, `agentType`, `description`, free-string `state`, `toolUses`,
  optional `name` (`packages/protocol/src/session.ts:768-800`); a label goes
  through `subagentLabel`, which drops an invalid or duplicated name
  (`subagent-label.ts:24-38`, `isSubagentName` `session.ts:763-765`).
- **Ask origin:** an ask's origin is `main | subagent | workflow`, with no
  agent id (`packages/client/src/ask-origin.ts:21-29`); S5a's `AskRow` keeps
  only the asker line (`apps/web/src/web-asks.ts:15-22`, `:55-64`).
- **Grant facts for the column** are all in `granted`: `sessionId`, `scope`,
  `expiresAt`, `computerName`, `projectLabel?` (`web-app-chat.md`
  Preconditions, `packages/protocol/src/web-mailbox.ts:106-116`). The phone's
  name is **not** in it, so the column says «on your phone».
- **Turn bracket:** `State.turn: TurnRow | null`, no start time
  (`apps/mobile/src/transcript.ts:151`, `:405-409`) — the page stamps when it
  first sees a turn key.
- **Theme tokens** to copy (values, light/dark) are in the mockup:
  `--c-drawer --c-sec --c-sep` (`conversazione.inline.html:17,24,25` light /
  `:86,93,94` dark), `--c-kw --c-com --c-add-bg --c-add-text --c-del-bg
  --c-del-text` (`:46-53` light / `:115-122` dark); the code-block look
  (`codeBlock` `:2704-2712`, `.ln` `:2624`), table look (`mdTable` `:2714-2716`).

### Design

AGENTS §7 split: every branch/computation in a pure `apps/web/src/*.ts`
(unit-tested, React-free); a `.tsx` maps the view-model to elements and owns
classes/glyphs/spacing only.

**1. Code blocks** (`code-view.ts`, pure). `codeView(text, lang)` = phone's
`codeBlockView` + `tokenClass(scope)`: the hljs scope (`keyword`, `string`,
`comment`, `number`, `literal`, `title.function_`, …) maps to ONE of five fixed
classes — `tok-k` (keyword, built_in, type), `tok-s` (string, regexp),
`tok-c` (comment, quote; italic), `tok-n` (number, literal), `tok-t` (title*)
— or `null` (plain). A scope is model-shaped text, so it never becomes a
class name itself. Output `{label, lines[{no, spans[{text, cls}]}], copyText}`
where `copyText` is the block's raw text (no line numbers). `CodeBlock.tsx`:
head (mono label left, Copy button right), grey line numbers in a
`user-select: none` gutter (mockup `:2704`, `.ln` `:2624`), one non-wrapping
line per row, horizontal scroll.

**2. Copy → Copied** (`copy-state.ts`, pure). `copyButton(state, now)` →
`{word: "Copy" | "Copied" | "Couldn't copy", glyph: "⧉" | "✓" | "!"}`;
`copyStep(state, event)` with events `press`, `ok(now)`, `fail(now)`, `tick(now)`;
`COPIED_MS = 2000` (mockup «Copiato … per 2 s»). The component calls an
injected `writeText` (`navigator.clipboard.writeText` in the page) with
`copyText`; a rejection → «Couldn't copy» (the phone's wording,
`apps/mobile/src/message-copy.ts:78`). The confirmation is the word; colour
is incidental.

**3. Coloured diff** (`diff-rows.ts`, pure). `diffRows(detail)` = phone's
`diffView` + presentation-free fields: each line gets `sign` `"+"` (add),
`"−"` (U+2212, del), `" "` (ctx) and `label` `"added" | "removed" | null` (for
`aria-label`); header `{path, counts: "+3 −1"}`; `hidden > 0` →
`"+N more lines not shown"`; an unparsed huge patch (`hunks: []`, `hidden`) →
only the header and that line. `DiffBody.tsx`: a grid `oldNo | newNo | sign |
text`, the sign a real text column ALWAYS drawn, then the `--c-add-*` /
`--c-del-*` background (mockup `.k-diff-add/.k-diff-del` `:1683-1690`).
`ToolRow` renders `DiffBody` when `row.diff` is present, else today's
`summary.output` `<pre>` (the phone's choice, `TranscriptRow.tsx:937`).

**4. Tables** (`table-view.ts`, pure). `tableView(block)` →
`{header, rows, align: columnAlign(block)}`; rows padded to the header's
width (a short markdown row must not shift columns). `Table.tsx`: a real
`<table>`, semibold header, `--c-sep` border/radius, `text-align` per column,
`font-variant-numeric: tabular-nums` on right-aligned cells, full wide lane;
`overflow-x: auto` wrapper only as a fallback for a table wider than 1040 px.

**5. Left column 4B + «Agents in this session»** (`sidebar-view.ts`, pure).
`sidebarView({granted, subagents, asks, turn, now})` →
- `facts`: Session (title), Computer, Project (`projectLabel`, mono; omitted if
  absent), Permissions (`scope` → "Chat"), Approvals («on your phone», phone
  glyph), Expires («at 18:40 · in 7 h 31 min», reusing S5a's `expiryLabel`);
- `agents`: **`null` when `subagents.length === 0`** (owner: only with
  sub-agents), else `[main, ...children]`: main = «Main agent» with
  «waiting on your phone · N request(s)» (asks whose origin is `main`),
  «working» (turn running) or «idle»; each child = «Sub-agent» +
  `subagentLabel(id, rows)` (mono) + «<state> · N tool use(s)», with a branch
  glyph. State words always; no hue.
- «Disconnect this browser» + footnote «Closing the tab erases the keys.»
`web-session.ts`: keep the `subagents` rows (not only the boolean; the
boolean stays derived for `createWebAsks`); `AskRow` gains
`origin: "main" | "other"` (from `askOrigin(...).kind`).
`Sidebar.tsx` renders it; `Session.tsx` becomes `[300 px column | header +
transcript + composer]`.

**6. Header turn state** (`header-state.ts`, pure). `turnSince(prev, turnKey,
now)` stamps a turn's first sight; `turnWords({turn, asks, since, now})` →
`"Working · 2 min 14 s"` | `"Waiting for your phone"` (a turn is running and
an ask is pending) | `""` (idle). The grey banner goes (the column and the
ask row say it, mockup `:2686`); the link words («Reconnecting…») stay.

**7. Disconnect** (`page.ts`). New event `disconnect` from `session` →
`ended{why: "left"}` with effect `close-session`; strings: title «Browser
disconnected», body «This browser's keys are gone. Scan a new code to
continue.»; «Start again» as for the other `ended` reasons. Honest scope: the
grant stays listed on the phone/TUI until it expires or is revoked (S6); with
the keys gone from memory nothing can use it.

**8. Fidelity pass.** Styles from the mockup's tokens (Preconditions), light
and dark through `prefers-color-scheme` (as today, `styles.css:2-23`). System
font stack kept (Decision 4). Screenshots: a **scratch** preview harness in
`.tentacle/tmp/web-chat-polish/preview/` (not shipped, pasted into Execution):
a fake `WebSession` whose `view()` returns a fixed transcript covering prose,
a highlighted TS block (one in «Copied» state), a tool row with a diff, a
table with a numeric column, an ask with «Asked by», one sub-agent; a scratch
Vite config that extends `apps/web/vite.config.ts` with `root` = the preview
dir and `server.fs.allow` = the repo root. Headless Chrome
`--headless --hide-scrollbars --window-size=W,H --screenshot=…` at 1440×900
and 1280×800; dark via `--force-dark-mode` (executor confirms on the PNG; if
the flag does not flip `prefers-color-scheme`, use a CDP
`Emulation.setEmulatedMedia` one-off and say so). Four PNGs committed under
`docs/feat/web-chat-polish/` and linked from Execution. Fixture text is
generic («Studio Mac», `~/project`) — no owner names, hosts or addresses.
Execution lists every deviation from the mockup it kept.

#### Orchestrator decisions

1. **Build the 4B column in this slice** (recommended): «Agents in this
   session» lives in it and the fidelity pass is against 4B; the grant facts
   are already in `granted`. Alternative (agents block in the header) rejected:
   not the owner's layout.
2. **Drop the grey approvals banner** as the mockup does (`:2686`): the column
   says «Approvals: on your phone» and every ask row says it. UX only; the
   daemon still refuses any approval from the browser (`web-allowlist.ts:34-41`).
3. **Five fixed token classes, mapped from hljs scopes** (not `hljs-*` class
   names passed through): a model-shaped scope never reaches the DOM as a
   class; colours carry no meaning.
4. **System font stack, no Figtree** (mockup uses Figtree, `:2675`): a web
   font is a new asset plus a `font-src` in the CSP (`harden.ts`, Caddy
   snippet). Segoe UI / SF read fine; listed as a kept deviation.
5. **Line numbers on code blocks, not copied** (mockup `:2704`); **Copy only
   on markdown code blocks** (the scope); the shell-step Copy of the mockup
   (`:2699`) is later work.
6. **«Disconnect this browser» = local close** (§7 of Design): no daemon
   revoke (none is on the web allowlist; revoking stays on the phone/TUI).
7. **Shortcuts «?» button omitted** (mockup `:2690`): there is no shortcut
   sheet to open; debt.
8. **Screenshot harness stays scratch**; only the PNGs are committed.

### Files

No protocol, daemon, client or `apps/mobile` change. Order:

1. `apps/web/package.json` — `"highlight.js": "11.12.0"`; `bun.lock` via
   `bun install`.
2. `apps/web/vite.config.ts` — `dedupe` gains `"highlight.js"`.
3. Pure, `apps/web/src/`: `code-view.ts`, `copy-state.ts`, `diff-rows.ts`,
   `table-view.ts`, `sidebar-view.ts`, `header-state.ts`; edits to
   `page.ts` (`disconnect` → `ended{left}`), `strings.ts` (new English words),
   `web-asks.ts` (`origin`), `web-session.ts` (keep sub-agent rows,
   `disconnect()`).
4. Components: new `transcript/CodeBlock.tsx`, `transcript/DiffBody.tsx`,
   `transcript/Table.tsx`, `Sidebar.tsx`; edits `transcript/Prose.tsx`
   (code/table cases), `transcript/Rows.tsx` (`ToolRow` diff),
   `screens/Session.tsx` (layout, header), `screens/Screens.tsx` /
   `App.tsx` (the `left` ended screen, wiring), `styles.css`.
5. Tests: `apps/web/test/{code-view,copy-state,diff-rows,table-view,sidebar-view,header-state}.test.ts`;
   additions to `page.test.ts`, `web-asks.test.ts`, `strings.test.ts`,
   `web-session.test.ts`.
6. `docs/feat/web-chat-polish/*.png` (4 screenshots).
7. `changelog.d/web-chat-polish.added.md` — «- **Richer chat in the
   browser.** Code is highlighted with a Copy button, diffs show +/− signs and
   colour, tables line up their numbers, and a side column shows the grant and,
   when there are sub-agents, the agents in the session.»

### Failure modes

| Case | Convergence |
|---|---|
| Unknown / absent fence language, or > 20 000 chars | one plain span (`highlight.ts:142-149`); no class; still line-numbered. Test. |
| hljs scope never seen before (`title.class_.inherited__`) | `tokenClass` → `null` → plain. Test. |
| Code with `</span>`, `<script>` in it | rendered as React text (spans, not HTML); `harden`'s inline-script check unaffected. Test on `codeView` output being text-only. |
| Clipboard refused (permission, insecure context, no focus) | «Couldn't copy» for 2 s, then «Copy». Test with a rejecting `writeText`. |
| Two presses within 2 s | second press restarts the window; no stuck «Copied». Test. |
| Diff over `DIFF_MAX_LINES` / `DIFF_MAX_CHARS` | header + «+N more lines not shown»; never a silent cut (`hidden`). Test. |
| History row (no `diff`, `transcript-rows.ts:132-137`) | today's output `<pre>`. Test via `ToolRow` choice in a pure helper or by `diffRows` absent. |
| Colour-blind reader | sign column always text (`+`/`−`/space) and `aria-label`; «Copied» a word; agent state in words. Test: every diff line has a non-empty sign or is ctx; `strings.test` glyph+word check extended. |
| Ragged markdown table (short row) / empty body | padded to header width; empty body column → `left` (`table-layout.ts:17-18`). Test. |
| Numeric-looking header-only column | `left` (no body cells). Test. |
| No sub-agents / last sub-agent ends | `agents: null` → no group; returns when rows reappear. Test. |
| Hostile/duplicate sub-agent name from a pod | `subagentLabel` falls back to `unnamedLabel` (`subagent-label.ts:31-37`). Test. |
| Free-string sub-agent `state` from a newer daemon | shown as is (protocol says so, `session.ts:775-776`), as text. |
| Turn ends / new turn | `turnSince` resets on a new turn key; idle → `""`. Test. |
| Disconnect while a turn runs | `close-session` effect closes the client; the daemon keeps the turn (a web turn is never «own», `connection.ts:1771-1779`); page `ended{left}`. Test (page). |
| Web build without mobile installed | `highlight.js` resolves from `apps/web` (declared + deduped). Verified by step 0's `web:build`. |
| React 19 page vs TUI React 18 | unchanged from S5a; full gate proves it. |

### Tests

All in `apps/web/test/`, pure, no DOM. **Red first:** each new module lands as
a stub exporting its names with wrong values (`tokenClass` → always `null`;
`diffRows` sign → always `" "`; `tableView` align → all `left`;
`sidebarView.agents` → always non-null; `copyButton` → always «Copy»;
`turnWords` → `""`), each test shown failing on its **assertion**, then
implemented. Mutation noted per item (§9).

1. `code-view.test.ts` — `ts` block: a keyword span has `tok-k`, a comment
   `tok-c`; unknown language → every span `cls: null`; line numbers 1..N with
   a blank line kept; `copyText === text`; an unseen scope → `null`.
   Mutation: pass the raw scope through as the class → fails.
2. `copy-state.test.ts` — press+ok → «Copied»/✓ until `COPIED_MS`, then
   «Copy»; fail → «Couldn't copy»; re-press restarts.
3. `diff-rows.test.ts` — on one patch: add lines `+`, del lines `−`, ctx
   `" "`, numbers as `diffView`; counts string equals `countDiff`; > 400
   lines → `hidden` line present; huge patch → header only. Mutation: drop the
   sign → fails.
4. `table-view.test.ts` — numeric column (`1,204`, `+12`, `-3.5%`) → `right`,
   text column `left`; ragged row padded.
5. `sidebar-view.test.ts` — no sub-agents → `agents === null` (the owner's
   rule); one sub-agent → `[main, child]` with «running · 7 tool uses»; main
   waiting with 1 main-origin ask → «waiting on your phone · 1 request»;
   duplicate names → unnamed labels; facts omit Project when absent.
   Mutation: show the group always → fails.
6. `header-state.test.ts` — running → «Working · 2 min 14 s» from the stamp;
   running + ask → «Waiting for your phone»; idle → `""`; new turn key resets.
7. `page.test.ts` (+) — `disconnect` in `session` → `ended{left}` +
   `close-session`; «Start again» → `linking`.
8. `web-asks.test.ts` (+) — `origin` is `main` for a plain ask, `other` for a
   sub-agent one.
9. `strings.test.ts` (+) — new words English (denylist unchanged).
10. `web-session.test.ts` (+) — the view carries the sub-agent rows the
    daemon reports; still **zero** `resolve_permission` / `answer_question` /
    `reclaim` frames (S5a's spy).

Visual: the four screenshots (Design §8) are evidence, not a test.

## Execution

*— claude-opus-5-5, 2026-12-09*

**Step 0 (load-bearing check): HOLDS.** After `bun install --frozen-lockfile`,
`bun test apps/web/test` = `56 pass, 0 fail` (the plan's 4 fails were the
missing mobile install). A throwaway `apps/web/test/zz-step0.test.ts`
importing `codeBlockView`, `diffView`, `columnAlign`, `subagentLabel` passed
(`1 pass`; `codeBlockView("const a = 1 // hi","ts")` →
`keyword|plain|number|plain|comment` spans), then was deleted. With the
code in place `bun run web:build` succeeds (`index-*.js 736.91 kB`,
`web build sha256: 1f6703…`); `ignoreIllegals` (hljs) is in the bundle, and
`highlight.js` resolves from `apps/web/node_modules/highlight.js` (none
hoisted at the root), so a build without mobile installed finds it.

**As built** (all in `apps/web`, no protocol/daemon/client/mobile change):

1. `package.json` `"highlight.js": "11.12.0"` (+1 line `bun.lock`);
   `vite.config.ts` dedupe gains `highlight.js`.
2. Pure modules: `src/code-view.ts` (`tokenClass`: the scope's HEAD before
   ` `/`.` → one of `tok-k|s|c|n|t`, else null), `src/copy-state.ts`,
   `src/diff-rows.ts`, `src/table-view.ts`, `src/sidebar-view.ts`
   (+`expiresFact`), `src/header-state.ts`; edits `page.ts` (`EndedWhy`
   `left`, event `disconnect` → `ended{left}` + `close-session`, from
   `connecting` and `session`), `strings.ts`, `web-asks.ts` (`origin`),
   `web-session.ts` (view `subagents: readonly SubagentRow[]`).
3. Components: `transcript/CodeBlock.tsx`, `transcript/DiffBody.tsx`,
   `transcript/Table.tsx`, `Sidebar.tsx`; `Prose.tsx` (code/table cases),
   `Rows.tsx` (`ToolRow` draws `DiffBody` when `row.diff`, else the output
   `<pre>`), `screens/Session.tsx` (`[300 px column | header + transcript +
   composer]`, header = title · turn words · link words), `App.tsx`,
   `styles.css` (mockup tokens light/dark).
4. `changelog.d/web-chat-polish.added.md` (the plan's text).

**Drift from Implementation (and why):**

- `disconnect()` lives on `PageDriver` (`link-driver.ts`), not on
  `WebSession`: the page machine's existing `close-session` effect already
  closes the session there, so a second close path would be redundant.
- `endedLines("left")` splits the plan's body into body «This browser's keys
  are gone.» + hint «Scan a new code to continue.» (the Ended screen draws
  both; `strings.test` requires every field non-empty).
- `S.approvalsBanner` and `headerLine` removed (banner dropped by decision 2;
  `headerLine` had no caller left) — their two `strings.test` pins went with
  them. New words live in `S` (`agentsTitle`, `disconnect`,
  `disconnectFootnote`, `copyLabel`).
- `sidebarView` takes `title` (the Session fact) and `running: boolean`
  instead of the turn row. `turnWords` takes `running` + an ask count.
- Failure-mode example `title.class_.inherited__`: with Design's «`tok-t`
  (title*)» rule it maps to `tok-t`, not null; the «unseen scope → null»
  test uses `made-up-scope`, `constructor`, and a quote-injection string.
- The history-row choice (`row.diff` absent → output `<pre>`) is a one-line
  branch in `ToolRow`, not a pure helper; no test for it.
- Strings/numbers/titles: the mockup has only `--c-kw`/`--c-com`; I added
  `--c-str` and `--c-title` (light/dark) and `tok-n` = tabular digits. Kept
  deviations from the mockup: system font (decision 4), no «?» shortcuts
  (7), no shell-step Copy (5), Approvals fact says «on your phone» without the
  phone's name (not in the grant), facts glyphs are text glyphs (📱 ◷ ⑂ ⏏),
  not the kit's SVG symbols.
- `web-session.test` drives the daemon's `subagents` update through the
  hosted session's private `emit` (cast): a real sub-agent needs the
  `agent_task` runtime, which the S5a test host does not wire.

**Red → green.** Tests were written against the real modules, then each
module was stubbed/mutated to the plan's red value and its test file run
(one `sed` per mutant, restored from a backup copy, `git status` clean of
mutants after; final `bun test apps/web/test` = `88 pass, 0 fail`):

| Mutant (file) | Result |
|---|---|
| `tokenClass` → always null (code-view) | 3 pass, 3 fail |
| raw scope passed through as class (code-view, plan mutation) | 2 pass, 4 fail |
| `copyButton` never «Copied» (copy-state) | 2 pass, 3 fail |
| `tick` ignores the window end (copy-state, re-press) | 3 pass, 2 fail |
| sign dropped → `" "` (diff-rows, plan mutation) | 3 pass, 2 fail |
| `more` always null — silent cut (diff-rows) | 3 pass, 2 fail |
| align missing (table-view) | 1 pass, 2 fail |
| no padding (table-view) | 2 pass, 1 fail |
| agents group always shown (sidebar-view, plan mutation) | 5 pass, 1 fail |
| raw sub-agent name, no `subagentLabel` (sidebar-view) | 5 pass, 1 fail |
| every ask counted as main's (sidebar-view) | 5 pass, 1 fail |
| `turnWords` → `""` (header-state) | 2 pass, 2 fail |
| `turnSince` never resets (header-state) | 3 pass, 1 fail |
| `disconnect` ignored (page) | 8 pass, 1 fail |
| `origin` always main (web-asks) | 5 pass, 1 fail |
| sub-agent rows not kept (web-session) | 4 pass, 1 fail |

**Checks run here:** `bun test apps/web/test
scripts/test/changelog-guard.test.ts scripts/test/changelog.test.ts` =
`109 pass, 0 fail`; `bunx tsc -p apps/web --noEmit` clean; `bunx biome check
apps/web changelog.d` clean; `bun run web:build` ok. Full gate: the
orchestrator's script.

**NOT DONE — screenshots (Design §8).** Launching Chrome
(`/Applications/Google Chrome.app/…`) needs a permission this run does not
have, and the repo has no Playwright/Puppeteer; so no preview harness was run
and no PNG is under `docs/feat/web-chat-polish/`. Visual fidelity is
therefore unverified. To finish: with Chrome allowed, build the scratch
preview of Design §8 and take the four PNGs.

### Fix round 1

*— claude-opus-5-5, 2026-12-09*

**Review finding 1 (MEDIUM, screenshots missing): PARTIAL, blocked on a permission.**
No production code changed in this round.

- **Done:** the scratch preview harness of Design §8 now exists in
  `.tentacle/tmp/web-chat-polish/preview/` (gitignored, so it is described here):
  - `vite.config.ts` uses `mergeConfig` over `apps/web/vite.config.ts`, with
    `root` = the preview dir, `base: "./"`, `react*` aliased to
    `apps/web/node_modules`, and `server.fs.allow` = the repo root.
  - `index.html` plus `main.tsx`: a fake `WebSession` whose fixed `view()` holds
    - a user bubble;
    - an `fs_edit` tool row with a 1+/1− diff;
    - assistant prose with a TS block, a `sh` block and a table with a
      right-aligned numeric column;
    - a permission ask «Asked by: Explore 1» (`origin: "other"`);
    - one running sub-agent;
    - a running turn;
    - a grant with «Studio Mac» and `~/project`.

    It stubs `navigator.clipboard.writeText` and clicks the first Copy button
    300 ms after mount, so the first block shows «Copied» (its window is
    `COPIED_MS` = 2000).
- **Blocked:** in this run, each of these was refused with "requires approval":
  - headless Chrome, even a one-line `--screenshot` probe of a `data:` URL;
  - `vite build` through `apps/web/node_modules/.bin/vite`;
  - `bunx --cwd apps/web vite build`.

  I did not try to get around the refusal (for example by downloading another
  browser). So no PNG exists yet, and the harness has never been built or run.
- **To finish (owner, or a run that has the permissions):**
  1. Build the preview:
     `bunx --cwd apps/web vite build --config <repo>/.tentacle/tmp/web-chat-polish/preview/vite.config.ts`
  2. Take each screenshot:
     `"Google Chrome" --headless --hide-scrollbars --allow-file-access-from-files --virtual-time-budget=1500 --window-size=1440,900 --screenshot=docs/feat/web-chat-polish/light-1440.png file://<preview>/dist/index.html`
     The flag `--allow-file-access-from-files` is needed because a module
     script does not load from `file://` without it.
  3. Repeat step 2 at `1280,800`, and add `--force-dark-mode` for the two dark
     PNGs. Check on the PNG that dark mode actually took effect.

  Alternatively, the owner can waive the PNGs.

### Fix round 2

*— claude-opus-5-5, 2026-12-09*

**Review round 2, finding 1 (MEDIUM, screenshots): PARTIAL, still blocked on the owner.**
No code changed and no tests were touched.

- I re-ran step 1 of "Fix round 1" exactly as written (`bunx --cwd apps/web vite build --config
  …/preview/vite.config.ts`). It was refused again with "requires approval". I did not try
  Chrome after that, because it needs the build output.
- I did not work around the refusal: no other browser, no other bundler.
- **Decision needed (owner):** either allow `vite build` and headless Chrome for one run
  of steps 1–3 in "Fix round 1", or waive the four PNGs. Review round 2 says a waiver
  would make that round PASS.

### Screenshots (orchestrator, 2026-12-09 08:30)

*— claude-opus-5-5, 2026-12-09 (orchestrator: ran Fix round 1 steps 1–3, which the executor could not)*

Built the scratch preview (`bunx --cwd apps/web vite build --config …/preview/vite.config.ts`, 473.73 kB JS) and took the four PNGs with headless Chrome 158. **Deviation from the plan:** `--force-dark-mode` does NOT flip `prefers-color-scheme` here (headless follows the Mac's appearance, so the first «light» pair came out dark); the colour scheme is forced with `--blink-settings=preferredColorScheme=1` (light) / `=0` (dark), checked on each PNG.

- [light 1440×900](web-chat-polish/light-1440.png) · [dark 1440×900](web-chat-polish/dark-1440.png)
- [light 1280×800](web-chat-polish/light-1280.png) · [dark 1280×800](web-chat-polish/dark-1280.png)

Seen on the PNGs: prose in the reading lane, code/table/tool row/ask in the wide lane, user bubble on the right edge; syntax highlighting; «✓ Copied» on the first block; table numeric column right-aligned; «Asked by: Explore 1»; sidebar «Agents in this session» with one sub-agent; disabled paperclip; Stop button while the turn runs. At 1280×800 the ask card is cut by the composer — scroll position of a fixed fixture, not a layout bug (the transcript scrolls).

## Review

*— claude-opus-5-5, 2026-12-09* (fresh context; this is the same model as the Implementation's author, but a different one from the executor (deepseek))

**Verdict: REQUEST-CHANGES**: the code holds, but one planned deliverable is missing.

**Findings**

1. **MEDIUM: the fidelity evidence is missing.** Design §8 / Files 6 require four PNGs under
   `docs/feat/web-chat-polish/`. None exist (Execution "NOT DONE": Chrome was not allowed).
   Nothing has checked the new 4B layout, `styles.css` (+258 lines) or the dark tokens on a
   rendered page. A regression there (an unreadable dark diff, a broken column) would ship
   unseen, because the unit tests strip all presentation. To fix: grant Chrome and take the PNGs,
   or have the orchestrator/owner waive them explicitly.

**Gate (run here):** `bun test apps/web/test` = 88 pass, 0 fail. `bun run lint` is clean.
`bun run typecheck` is clean (it includes `tsc -p apps/web`). `bun run web:build` is OK, with
`highlight.js` bundled, so the load-bearing assumption holds. I did not run the mobile e2e gate:
the diff does not touch `apps/mobile`.

**Mutations** (each one reverted, and `git status` was clean afterwards):
- raw scope used as the class in `code-view.ts`: 4 tests fail.
- agents group always shown in `sidebar-view.ts`: 1 fails.
- diff sign forced to `" "` in `diff-rows.ts`: 2 fail.

**Attacks tried**
- (a) The type change of `subagents` from boolean to array could leave a truthy `[]` in some
  consumer. Only `Session.tsx:40` and `web-session.ts:186` use it, and the latter uses
  `.length > 0`. Nothing found.
- (b) Disconnect → `ended{left}` → `close-session`: `link-driver.ts:135-137` closes and nulls
  the session, and the `ended` state carries no `granted`. No daemon method was added, so the
  §7 trust rules are untouched. Nothing found.
- (c) A hljs scope reaching the DOM as a class: `tokenClass` checks a fixed map with
  `Object.hasOwn`, so it cannot be injected. Nothing found.
- (d) Privacy grep of the diff for IPs, user names, `/Users/` and key paths: clean.

**Executor behaviour:** honest. The missing screenshots and the deviations from the plan are
stated plainly, and the mutation table matches what I reproduced.

### Round 2

*— claude-opus-5-5, 2026-12-09*

**Verdict: REQUEST-CHANGES** (blocked on the owner, not the executor).

**Finding 1 (MEDIUM, screenshots): still open.**
- `git diff HEAD~1` touches only this doc: it adds the "Fix round 1" note.
- `docs/feat/web-chat-polish/` still does not exist, so there is no PNG.
- The preview harness is gitignored and, by the executor's own note, has never been built or run.
- No code changed, so there was nothing to mutate and no regression is possible.

**Checks:** `bun run typecheck` is clean, `bun run lint` is clean, and
`bun test apps/web/test` = 88 pass, 0 fail.

**Resolution:** a person has to act outside this chain. Either the owner allows Chrome (and
`vite build`) for a run that follows the steps in "Fix round 1", or the owner waives the PNGs
explicitly. If the PNGs are waived, I have nothing else open: this round would PASS.

**Executor behaviour:** honest. It did not work around the permission refusal, and it left
precise steps to finish.

### Round 3

*— claude-opus-5-5, 2026-12-09*

**Verdict: PASS** (APPROVE-WITH-NITS).

**Finding 1 (MEDIUM, screenshots): closed.** The orchestrator committed the four PNGs as
`docs/feat/web-chat-polish/{light,dark}-{1440,1280}.png`, and I looked at all four:
- the 4B column has the grant facts and «Agents in this session» (Main agent plus one sub-agent,
  each state in words);
- the code is highlighted, with a gutter of line numbers and «✓ Copied» on the first block, «Copy»
  on the second;
- the table's numeric column is right-aligned with tabular digits;
- the ask row says «Asked by: Explore 1»;
- the header reads «Waiting for your phone», and the grey banner is gone;
- dark mode is really dark, through `preferredColorScheme`. The plan's `--force-dark-mode` did
  not work, and this deviation is stated.

The fixtures are generic («Studio Mac», `~/project`). A `strings` scan of the PNG files finds no
user name, host name or `/Users/` path. `git diff HEAD~1` contains only the PNGs and the doc, so
there was no code to mutate and no regression is possible.

**Nit (not blocking):** the `fs_edit` tool row is collapsed in the fixture, so none of the PNGs
shows the coloured diff body (signs and backgrounds). Its logic is unit-tested, with a mutation
check, in `diff-rows.test.ts`. Its look has not been seen on a rendered page.

**Checks:** `bun run typecheck` is clean, `bun run lint` is clean, and
`bun test apps/web/test` = 88 pass, 0 fail.
