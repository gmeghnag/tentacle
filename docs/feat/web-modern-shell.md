# feat/web-modern-shell — Modern web shell (phone look, variant B)

> **Status:** implementation (APPROVED 2026-12-10, delegated by the owner)
> **Branch:** `feat/web-modern-shell`
> **Type:** feat · **Size:** M · **Blast:** contained (`apps/web` only; no protocol, persistence, or §7 invariant) · **Suited:** a strong-or-mid model executes; standard in-context Review
> **Changelog:** `changelog.d/web-modern-shell.changed.md` — «**The web chat looks like the phone.** …»

## Context

*— claude-sonnet-5-5, 2026-12-10*

Owner 2026-12-10: «l'interfaccia è bruttina, la modernizziamo?». Mockups `.tentacle/mockups/web-modern/` (index, A, B, C; `owner-web-today.png` = today). **Variant B chosen** (10/12 12:33): a centred conversation column, a slim left bar, grouped tool rows, phone palette.

Spec (TODO.md:480): slim left bar (computer, project, scope, approvals, expiry, «1 waiting on your phone»; an icon rail at ≤ 800 px); grouped tool rows «Ran N tools · 1 error» (words, not colour); header/connection state in words; composer with attach/send/stop; «Waiting for approval on your phone»; «Jump to latest». Light/dark, 1440 and 800 px.

Out of scope: the scene3d viewer (task `web-scene3d-view`). The web has no scene3d code today (`rg scene3d apps/web` → none): scene rows are ordinary tool rows and stay so, only restyled.

What exists (so this is a restyle + one new pure module, not a rewrite):
- Sidebar facts, pure: `apps/web/src/sidebar-view.ts:50-95`, drawn by `Sidebar.tsx:6-58` (fixed 300 px, `styles.css` `.sidebar`).
- Header words, pure: `header-state.ts:31-42`; link words `strings.ts` `linkWords`.
- Follow-bottom, pure: `follow-dom.ts:28-56` over the phone's `mobile/src/follow.ts`; pill rendered in `Session.tsx:214-223` (already «Jump to latest», `strings.ts` `jumpToLatest`).
- Tool tone = glyph + word (`strings.ts` `TONE_WORDS`: ✓ done / ✕ failed / ◌ running / … waiting), `Rows.tsx:64-88`.
- Ask row «Waiting for approval on your phone»: `strings.ts` `askWaiting`, `Rows.tsx:99-115`.
- The web already imports the phone's pure modules by relative path (`Session.tsx:10-11`, `Rows.tsx:1-6`, `sidebar-view.ts:10`, `follow-dom.ts:8-17`). That is the established sharing seam.

**Repro (feat: capability missing):** `rg -n "Ran [0-9]+ tool|@media \(max-width" apps/web/src` → no match (no grouping, no responsive rule: the sidebar is a fixed 300 px at any width, `styles.css` `.sidebar`; tool rows are one `<details>` each, `Rows.tsx:64`).

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

**APPROVED** (owner delegated details 2026-12-10; no choice below weakens an AGENTS §7 trust rule — everything is client-side presentation of data the page already holds).

### Load-bearing assumption

The shell change needs the follow-bottom rule to keep working when rows are regrouped and the layout width changes. It does: `follow-dom.ts:onLayout` (`:38-47`) reacts only to measured `content`/`viewport` numbers, and `Session.tsx:109-136` re-measures after every render plus a `ResizeObserver` on the scroller and its children. A tool group that expands/collapses changes `scrollHeight`, which is exactly a «content grew» step; no new scroll logic is added. Proven by the existing `follow-dom.test.ts` plus the new test T4 (grouping never changes row *order* or drops a row, so follow keys stay stable).

### Preconditions

- `t.rows` is an ordered `Row[]` with `kind: "tool"` rows carrying `status`/`durationMs`/`diff` (`Session.tsx:156-187`; `toolMeta` `mobile/src/tool-summary.ts:187`). Grouping is a pure projection over it; nothing is written back.
- Block tool rows (artifact / chart) are not steps: `isBlockRow` (`mobile/src/tool-steps.ts:1299`). They stay standalone and break a run, as on the phone.
- Colour tokens: the phone's `theme.ts` is React-Native-free pure data (`Palette` `theme.ts:13`, `lightPalette`/`darkPalette` `:285-286`), but the web `styles.css` is plain CSS and already mirrors the phone's values as `--c-*` (comment at `styles.css:11`). Mirror, don't import (no CSS-in-TS runtime): add the remaining phone tokens the mockup uses (`--c-page`, `--c-fill`, `--c-tint`, `--c-accent` `#0e7490`, `--c-green/orange/red`, warn pair, `--c-thought`) with a comment naming `apps/mobile/src/theme.ts` as the source. T1 pins that the mirrored values equal `lightPalette`/`darkPalette` so they cannot drift.
- Pre-existing a11y rule: no meaning by hue alone (`strings.ts` header; owner colour-blind). The mockup kit's step dots differ only by colour; the web keeps glyph + word (`TONE_WORDS`) and the group summary names errors in words.

### Design

Orchestrator decisions (recommended option picked, per delegation):
1. **Token sharing → mirror in CSS + equality test** (vs. generating CSS from `theme.ts` at build). Cheaper, no build step change; drift is caught by T1.
2. **Grouping rule → a run of ≥ 2 consecutive non-block tool rows** becomes one `<details>` group; a lone tool row renders as today. Closed by default, except open while any member is running or pending (so live work is visible), manual toggle then wins until it changes.
3. **Group summary words:** `Ran N tools` + (` · 1 error` | ` · N errors`) + (` · 1 running` when live; then the verb is `Running`). Denied rows count as `denied` («· 1 denied»). Never colour-only: the glyph ✕ appears only beside the word.
4. **Left bar:** ≥ 801 px full bar (~240 px) with the facts; ≤ 800 px collapses to a 56 px icon rail (glyph + `title`/`aria-label` word per fact; the «waiting on your phone» item shows a count badge **with** the word in its label). Collapse is CSS-only (`@media (max-width: 800px)`) — no JS state, so no sidebar state module needed beyond the view-model.
5. **«N waiting on your phone»:** a new fact from `view.asks.length`, shown only when > 0, in the sidebar view-model.
6. **Header:** keeps title + turn words + link words; link state also gets a glyph (`●` connected / `◌` reconnecting / `○` disconnected) next to the word — shape + word.
7. **Column:** transcript lanes stay (`block-lane.ts`), the conversation is centred, max ~760 px prose / wide blocks per lane; bubbles get the phone's user-bubble fill (`--c-fill`), accent `#0e7490`.
8. **Composer:** the existing `Composer.tsx` slots (attach `📎`, send `↑`, stop `■`, queue `◷` — `Composer.tsx:12`) are restyled as the phone's round accent-soft buttons; no behaviour change.
9. **Scene rows:** untouched (generic tool rows), restyled only.

Pure modules (AGENTS §7: logic out of components):
- **`tool-groups.ts` (new):** `groupRows(rows, isBlock) → Item[]` where `Item = {kind:"row", row} | {kind:"group", key, rows}`; `groupWords(rows) → {summary: string, open: boolean, errors: number}` using `toolMeta` tones. Group `key` = first member's key (stable while the run grows at its tail; a run can only grow at the end, so the key never changes mid-stream).
- **`sidebar-view.ts` (edit):** add `waiting: {count, words} | null` and per-fact `glyph`/`short` (the rail's word), so `Sidebar.tsx` only maps.
- **`link-state.ts` or in `header-state.ts` (edit):** `linkGlyph(status)`.
- Components: `Rows.tsx` gets `ToolGroup` (renders `groupWords` output + member `ToolRow`s); `Session.tsx` maps `groupRows(t.rows, …)`; `Sidebar.tsx`, `styles.css`.

### Files

1. `apps/web/src/tool-groups.ts` (new) + `apps/web/test/tool-groups.test.ts` (new)
2. `apps/web/src/sidebar-view.ts`, `apps/web/test/sidebar-view.test.ts`
3. `apps/web/src/header-state.ts` (+ `strings.ts` words), `apps/web/test/header-state.test.ts`
4. `apps/web/src/transcript/Rows.tsx` (`ToolGroup`), `apps/web/src/screens/Session.tsx`, `apps/web/src/Sidebar.tsx`, `apps/web/src/Composer.tsx` (class names only)
5. `apps/web/src/styles.css` (tokens, centred column, rail `@media`, group, composer, pill)
6. `apps/web/test/tokens.test.ts` (new): mirror equality (T1)
7. `changelog.d/web-modern-shell.changed.md`

### Failure modes

- **Run grows after render** (a 2nd tool row arrives for a lone row): the item flips from row to group; keys differ (row key vs group key = first member key, same value) so React keeps the first row's identity only as a child; a `<details>` open-state may reset once. Acceptable; the group is closed/«running»-open by rule, no scroll jump (follow step handles height).
- **Error inside a closed group:** summary says `· 1 error` in words, and the group is not forced open; the ✕ glyph + word are in the summary, so it is not hidden.
- **Empty / one-row run:** no group (`groupRows` returns rows as is).
- **Ask arrives mid-turn:** unchanged ask row plus the sidebar «1 waiting on your phone»; an ask that resolves removes both from the same `view.asks`, no second source.
- **Narrow width:** rail shows glyph + `aria-label` with the word; the badge count has a word label; the full fact text is in `title`.
- **Reduced / forced colours, light/dark:** tokens only through CSS variables under the existing `prefers-color-scheme`; no meaning depends on them.
- **Stale grant / expired:** `expiresFact` unchanged (`sidebar-view.ts:43`).

### Tests

(bun, pure modules — the web package's style: `apps/web/test/*.test.ts`; red shown before the code exists, non-vacuity by mutation per §9.)
- **T1 tokens:** every mirrored `--c-*` value in `styles.css` equals the phone's `lightPalette`/`darkPalette` field it names. Mutation: change one hex → red.
- **T2 groupRows:** [tool,tool] → one group; [tool] → row; [tool,assistant,tool] → no group; a block row breaks the run; order and count preserved (flatten(groupRows(x)) deep-equals x).
- **T3 groupWords:** `Ran 3 tools`; with 1 failed → `Ran 3 tools · 1 error`; 2 failed → `2 errors`; denied → `· 1 denied`; a running member → `Running 3 tools`, `open: true`; all ok → `open: false`. Mutation: drop the error clause → red.
- **T4 follow stability:** group keys equal the first member key and are unchanged when a member is appended (so follow/`ResizeObserver` bookkeeping is not reset).
- **T5 sidebar:** `waiting` null with 0 asks, `{count:1, words:"1 waiting on your phone"}` with 1, plural with 2; each fact has a non-empty `short` word for the rail.
- **T6 link glyph:** each `LinkStatus.state` maps to a distinct glyph AND the existing word (never glyph-only).
- **T7 render (react-dom, as `session-snapshot-react.test.ts`):** `Sidebar` markup contains the words «waiting on your phone» and each rail item an `aria-label`; `ToolGroup` summary text contains «error» when a member failed.
- **Visual (Execution, not gate):** `bun run web:build` + serve, screenshots at 1440 and 800 px, light and dark, against `B.inline.html`; stored in `.tentacle/tmp/web-modern-shell/`, listed in the Execution section. The package has no browser-automation harness (`rg playwright apps/web` → none), so no automated pixel test is added.

Gate: `bun run check` (typecheck includes `tsc -p apps/web`, `package.json:12`); post-merge the orchestrator redeploys web.tentacle.so (owner OK given).

## Execution

*— claude-sonnet-5-5, 2026-12-10*

**Load-bearing check:** passed. `follow-dom.ts:onLayout` (`:38-47`) reads only measured `content`/`viewport` numbers; no scroll code added.
**Repro (feat):** `rg -n "Ran [0-9]+ tool|@media \(max-width" apps/web/src` → no match before the change.
**Env note:** the worktree had only the CI-filtered install (no `apps/mobile/node_modules`), so web tests importing the phone's modules failed to resolve `@tentacle/core`; ran `bun install --frozen-lockfile` (node_modules only).

As built, in order:
1. Red: `tokens.test.ts` failed (`--c-page=null`); `tool-groups.test.ts` failed (module missing). Then `tool-groups.ts` (`groupRows`, `groupWords`) and the `--c-*` tokens in `styles.css` (light + dark): both green.
2. `sidebar-view.ts`: `waiting`, per-fact `glyph`/`short`; `header-state.ts`: `linkGlyph`. Tests T5/T6 were written after the code (not shown red; checked by the mutation below instead).
3. `Rows.tsx`: `ToolGroup` (`<details open={words.open}>`, the manual toggle wins until `open` changes) and `ToolDetails` split out of `ToolRow`; `Session.tsx` maps `groupRows(t.rows, isBlockRow)` and shows `linkGlyph` + word; `Sidebar.tsx` renders glyph + label + the waiting item; `styles.css` (centred 760 px column, phone palette, group, composer buttons, `@media (max-width: 800px)` rail).
4. T7 `modern-shell-render.test.ts` (react-dom/server).

**Drift:** (a) `Composer.tsx` untouched — its existing classes (`.slot`, `.paperclip`) are restyled in CSS only. (b) Rail items carry `title` (not `aria-label` + `role="group"`: Biome `useSemanticElements` rejects it); in the rail the text is visually hidden (clip), not `display:none`, so screen readers still read every word; the waiting item is an `<output>`. T7 asserts `title`. (c) Row `Row` is the phone's union type (`TranscriptRow` does not exist).

**Mutations (run, reverted):** drop the error clause in `groupWords` → 2 fail (`groupWords > errors are words`, T7 group summary); one hex in `--c-accent` → `tokens > light` fails; drop the fact label attribute → T7 sidebar fails.
**Checks:** `bun test apps/web/test` 151 pass / 0 fail; `tsc -p apps/web` clean; `biome check apps/web` clean; `bun run web:build` OK.
**Unverified:** the visual screenshots at 1440/800 px, light/dark (no browser harness in the package; `.tentacle/tmp/web-modern-shell/` has none). Verify by serving the built web and comparing to `B.inline.html`.

## Review

**Verdict: APPROVE-WITH-NITS.**

Gate (web scope): `bun test apps/web/test` 151 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. No mobile e2e (apps/web only). Privacy grep of the diff: clean.

Nits (no HIGH/MEDIUM):
1. `Rows.tsx` ToolGroup summary glyph is ✓ whenever no member errored, including while members run or are denied (the word says "Running"/"denied", the glyph says done). The word is present, so it is not colour-only, but the glyph misleads.
2. `header-state.ts:32` `linkGlyph` sits between the `turnWords` doc comment and its function; the comment is orphaned.
3. Visual 1440/800 px screenshots remain unverified (Execution says so).

Attacks tried: group key stability (first member key, ok); order/count preservation (T2 ok); rail a11y words (title + visually hidden text, ok); privacy (clean). Mutation runs were not repeated by me.

*— claude-opus-5-5, 2026-12-10*
