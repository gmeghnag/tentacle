# fix/web-prose-left — the web client's prose starts on the wide lane's left edge

> **Status:** done
> **Branch:** `fix/web-prose-left`
> **Type:** fix · **Size:** S · **Blast:** contained (one generated CSS rule in `apps/web`) · **Suited:** any
> **Changelog:** none — the web client is not released yet.

## Context

*— claude-opus-5-5, 2026-12-09*

Owner 2026-12-09 (screenshot of `docs/feat/web-chat-polish/light-1280.png`): «Testo del llm dovrebbe essere
allineato a sinistra». The prose row (≤ 720 px) was centred inside the transcript, so it started
160 px to the right of the code/table/tool blocks (≤ 1040 px). Variant B, the owner's pick, says
«un solo bordo sinistro per tutto ciò che fa l'agente» (`.tentacle/mockups/web-client-chat/index.html`).

## Implementation

*— claude-opus-5-5, 2026-12-09*

- Cause: `.row { margin: 0 auto }` (`apps/web/src/styles.css:205-207`) centres every row; the prose
  lane only capped its width (`laneCss`, `apps/web/src/block-lane.ts`).
- Fix: in `laneCss` (the one source of the lane numbers), `.row.lane-prose` gets
  `margin-left: max(0px, calc((100% - WIDE_MAX_PX) / 2)); margin-right: auto` — the left edge the
  centred wide column has; `.row.lane-prose` out-specifies `.row` whatever the stylesheet order.
  Below 1040 px of transcript the margin is 0 (both lanes fill the width).
- Test: `apps/web/test/block-lane.test.ts` pins the rule (red on the old CSS: 1 fail; green after).

## Execution

*— claude-opus-5-5, 2026-12-09*

Red 4 pass / 1 fail → green 5/0; `apps/web/test` 89/0. Rendered with the S5b preview harness in
headless Chrome 158 at 1440×900: [after](web-prose-left/after-1440.png) — the prose, the code
block, the table, the tool row and the ask now share x = 350 px. Before: `docs/feat/web-chat-polish/light-1440.png` (prose at x = 510).

## Review

*— claude-opus-5-5, 2026-12-09*

In-context (S, contained). Holds: every prose user is a `.row` (`Prose.tsx:106`, `Rows.tsx:77`,
`Session.tsx:85,96,111,114`); the composer and wide rows are untouched; gate below.
