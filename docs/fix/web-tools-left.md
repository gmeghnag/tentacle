# fix/web-tools-left — Web: tool rows on the assistant side, vector attach icon

> **Status:** implementation (APPROVED)
> **Branch:** `fix/web-tools-left`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model executes; standard in-context Review
> **Changelog:** `changelog.d/web-tools-left.fixed.md`

Type: fix · Size: S · Blast: contained · Suited: weaker model, standard Review

## Context

*— claude-sonnet-5-5, 2026-12-10*

Owner 10/12 20:35 on web.tentacle.so (bundle 1e48c355, modern shell variant B), photo `.tentacle/tmp/web-tools-left/owner-web.jpg`:

1. Tool rows («✓ Read MEMORY.md done 3 ms», «✓ Bash curl …», «✓ Ran 2 tools») appear pushed to the RIGHT. They belong to the assistant side: left edge shared with assistant text and «Thought · <1 s» rows, full width of the assistant column (phone app; mockup `.tentacle/mockups/web-modern/B.inline.html`).
2. The composer's attach button shows a raster/emoji-like 📎 in a tinted circle; it must be a crisp inline-SVG vector icon, `currentColor`, same size/hit area, label «Attach».

**Repro (static, cascade):** `main.tsx:6-8` imports `virtual:lanes.css` BEFORE `./styles.css`. `laneCss()` (`block-lane.ts:~66`) emits `.lane-wide { max-width: 1040px; width: 100% }` (specificity 0,1,0) and `.row.lane-prose {…margin-left: max(0px,(100% - 1040px)/2)}` (0,2,0). The modern-shell block in `styles.css:607-610` adds `.row { width:100%; max-width:760px }` (0,1,0, LATER) which therefore beats `.lane-wide`'s max-width. Result: prose/thought rows start at the left edge of the 1040 px column, while tool rows (`Rows.tsx:77` `row lane-wide`, margin `0 auto` from `styles.css:247`) shrink to 760 px and are centred → their left edge sits (1040−760)/2 = 140 px to the right of the text at ≥1100 px viewports. The executor re-confirms with a frame/CSS-computed check (below) before editing.

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

### Load-bearing assumption

Tool rows and groups are already `align:"start"` (`block-lane.ts:~33` `case "tool"` → wide/start; `Rows.tsx:77` has no `end` class); only the CSS cascade makes them narrower than their lane. Proof: `.row.end` is applied only to `UserBubble`/`PendingRow` (`Rows.tsx:22,44`). The executor proves the CSS side by the red test below.

### Preconditions

- Lane CSS is generated in the pure module `block-lane.ts` (`laneCss`, header comment) and consumed via the vite virtual module (`vite.config.ts:52-59`); components only map a lane to a class (AGENTS §7 pure-module rule holds).
- No other icon set exists in `apps/web/src` (`grep "<svg"` → only `Qr.tsx`); the phone's icons are thin-stroke line icons, so the paperclip uses the same family (24×24 viewBox, `stroke-width` 1.75, round caps/joins, `fill:none`).
- `.composer .paperclip` (`styles.css:664-672`) already sets 40×40, round, `--c-tint` bg, `--c-accent` colour (theme-aware, so `currentColor` works in light and dark). `Composer.tsx:96-108` is the button; its `aria-label` is `S.attachLabel` (`strings.ts:29`: «Attach photos or PDFs»).

### Design

**Orchestrator decisions (recommended option picked, owner delegated):**
- (a) Fix location for the cascade: make the lane rule order-independent by emitting it as `.row.lane-wide` (0,2,0) in `laneCss()` AND delete `max-width:760px` from the modern `.row` rule (keep `width:100%`). Recommended over only deleting the line: the pure module then owns the width regardless of stylesheet order, and is unit-testable.
- (b) Aria label: «Attach» becomes the accessible name (`strings.ts` `attachLabel: "Attach"`); the long «photos or PDFs» text stays only in `title` for the enabled state (tooltip), the disabled reason stays as today. Recommended: matches the owner's wording; screen-reader name stays short.
- (c) Icon is a small component `PaperclipIcon` in `Composer.tsx` (presentation only; no logic).
- None of this touches an AGENTS §7 trust rule.

1. `block-lane.ts` `laneCss()`: second line becomes `.row.lane-wide { max-width: 1040px; width: 100%; }` (plain `.lane-wide` kept for non-`.row` users, e.g. `.composer lane-wide`, `.chips lane-wide`).
2. `styles.css:607-610`: `.row { width: 100%; }`.
3. `Composer.tsx`: replace `📎` with `<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`. Button keeps its class/size/hit area (40×40).
4. `strings.ts:29` `attachLabel: "Attach"`; `Composer.tsx` `title` for the enabled state stays a longer string via a new `S.attachTitle: "Attach photos or PDFs"`.

### Files

`apps/web/src/block-lane.ts`, `apps/web/src/styles.css`, `apps/web/src/Composer.tsx`, `apps/web/src/strings.ts`, tests `apps/web/test/block-lane.test.ts`, `apps/web/test/modern-shell-render.test.ts`. The executor adds `changelog.d/web-tools-left.fixed.md`. No protocol/persistence change.

### Failure modes

- Narrow viewport (800 px): lane is `width:100%` of the transcript, so both prose and tool rows are full width minus the 24 px padding, left edges equal; checked at 800 and 1440, light and dark, by screenshot (executor, see Tests).
- User bubble keeps right alignment (`.row.end` flex-end inside the same 1040 lane) — unchanged; asserted.
- Tool rows wider than prose (up to 1040): intended («full width of the assistant column»).
- Disabled attach (read-only grant): `aria-disabled`, `paperclip-why` tooltip unchanged; the SVG inherits `opacity:.45`.
- Scene3d rows (`Scene3dRow.tsx:91,178`, `row lane-wide`) get the same, now correct, width.

### Tests

Red before green (§9), run `bun test apps/web/test/block-lane.test.ts apps/web/test/modern-shell-render.test.ts`:
1. `block-lane.test.ts`: `laneCss()` contains a `.row.lane-wide` rule with `max-width: 1040px` (red today: only `.lane-wide`). Mutation: change it back → red.
2. `block-lane.test.ts` (CSS-text): read `styles.css`; no rule whose selector is exactly `.row` sets `max-width` (red today: 760px). Mutation: re-add → red.
3. `modern-shell-render.test.ts`: `renderToStaticMarkup(<ToolGroup …/>)` root has classes `row lane-wide` and NOT `end` (tool rows sit in the assistant column, unlike `UserBubble` which has `end`); a ToolGroup and a `Prose` row share the same left-lane class family.
4. `modern-shell-render.test.ts`: render `Composer` markup (props as in `web-attachments.test.ts`): the attach button contains an `<svg` with `stroke="currentColor"`, `aria-label="Attach"`, no `📎` (red today).
5. Manual (unverified by gate; executor attaches screenshots to Execution): 1440 and 800 px × light/dark — tool rows' left edge equals the assistant text's.

Gate before done: `bun test apps/web`, `bun run typecheck`, `bun run lint`, `bun run check`.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

As built, per the plan, no drift except one small addition:
- `block-lane.ts`: `laneCss()` also emits `.row.lane-wide`; plain `.lane-wide` kept.
- `styles.css`: `.row` loses `max-width: 760px` (keeps `width:100%`).
- `Composer.tsx`: `PaperclipIcon` SVG replaces 📎; enabled `title` uses new `S.attachTitle`. **Drift:** the chips `<ul aria-label>` also moved to `S.attachTitle`, so its accessible name does not shrink to «Attach».
- `strings.ts`: `attachLabel: "Attach"`, `attachTitle: "Attach photos or PDFs"`.
- Worktree had no workspace links (`@tentacle/core` unresolved); `bun install --frozen-lockfile` fixed it (node_modules only).

**Red before green** (before the src edits): block-lane 2 fails (`.row.lane-wide` missing; bare `.row` had `max-width: 760px`), modern-shell attach test failed on `aria-label="Attach"` (received the 📎 button). The ToolGroup-start test is green on both (the plan's load-bearing assumption: markup was already start-aligned; the bug is CSS-only).

**Mutations:** `.row.lane-wide` → `.xrow.lane-wide`: test 1 red; re-adding `max-width: 760px` to `.row`: test 2 red; both reverted, 12/12 green.

**Checks:** `bun test` block-lane + modern-shell-render + web-attachments: 19 pass, 0 fail; `tsc --noEmit -p apps/web` clean; biome clean on touched files.
**Unverified:** manual screenshots (1440/800 px, light/dark) not taken here; verify on web.tentacle.so after deploy. Full gate left to the orchestrator script.

## Review

*— claude-opus-5-5, 2026-12-10*

Verdict: PASS. `bun test apps/web`: 181 pass, 0 fail; lint clean; typecheck clean. No IPs, names or paths in the diff. Tool rows are `row lane-wide` (start-aligned). The `.row.lane-wide` rule (0,2,0) plus dropping the bare `.row` max-width removes the cascade bug. Side effect: the user-bubble row is now up to 1040 px wide, but the bubble keeps `max-width:75%` and end alignment (low, intended). No HIGH/MEDIUM findings. I did not re-run the mutations (the executor recorded them). Manual 1440/800 px screenshots are still unverified.
