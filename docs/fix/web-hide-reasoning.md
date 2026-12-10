# fix/web-hide-reasoning — The web transcript must not show the model's reasoning text

> **Status:** implementation (APPROVED, delegated by the owner 10/12)
> **Branch:** `fix/web-hide-reasoning`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model executes; standard in-context Review
> **Changelog:** `changelog.d/web-hide-reasoning.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-10*

Owner bug 10/12 11:58 (web.tentacle.so, bundle 927eeeaa): the transcript shows the model's reasoning as visible text («User's question: "Tell me about Dante." … No tools needed.»). The session log holds it correctly as a separate reasoning part (`reasoning.body.field = reasoning_content`, plus `thought.ms`), so the leak is a client projection.

**Which client leaks: the web only.**
- Web: `apps/web/src/screens/Session.tsx:163-169` renders every non-empty `reasoning` row as `<Prose muted parsed={…row.text}>` — the reasoning body, inline, in grey. (The web reuses the phone's row model, `block-lane.ts:10`.) A live stream fills `row.text` (`apps/mobile/src/transcript.ts:692-720`), so it shows; only a reload (text `""`) hides it.
- Phone: `ReasoningRowView` (`apps/mobile/src/screens/transcript/TranscriptRow.tsx:677-733`) never draws the body: a collapsed, non-expandable `Thought · 12 s` node (`thoughtRowView`, `apps/mobile/src/tool-steps.ts:1094-1115`; docs/fix/thought-placeholder.md).
- TUI: only a `reasoning` flag drives the spinner («thinking»), no text (`packages/tui/src/spinner-slot.ts:26,57`; `app-layout.ts:335`). No fix needed.

**Repro:** feed the web row model a `reasoning` delta, project the row as `Session.tsx` does: the text reaches `Prose`. Pinned by the red test below.

## Implementation

*— claude-sonnet-5-5, 2026-12-10* — **APPROVED** (owner delegated the details; no §7 trust rule is touched: pure client rendering).

### Load-bearing assumption

The web `reasoning` case must never pass `row.text` to a renderer. Proof of the current leak: `Session.tsx:163-169`. The phone's rule is the target: body never shown, only the duration (`tool-steps.ts:1090-1115`).

### Preconditions

- `ReasoningRow` has `text`, `ms?` (`transcript-rows.ts:89-103`); `ms` is the stored `thought.ms` on reload and the live duration after the next input (`transcript.ts:387-391`).
- `thoughtRowView({ms})` is pure and React-free, depends on `liveElapsed`/`spokenDuration` only (`tool-steps.ts:1094`), and the web already imports mobile modules (`block-lane.ts:9-10`).
- Lane for `reasoning` stays `per-block` in `rowLane` (`block-lane.ts:35`); the new row uses the prose lane like a notice.

### Design

Decision (recommended option, chosen): a **neutral muted one-line row «∴ Thought · 12 s»**, same as the phone (not fully hidden), never the text. Rejected: hide entirely (loses the "it is thinking" cue the phone gives); an expandable body (the body is not stored, thought-placeholder decision).

New pure module `apps/web/src/thought-view.ts`: `reasoningRowView(row: ReasoningRow): { label: string; a11yLabel: string }` = `"∴ Thought"` + (`thoughtRowView({ms: row.ms}).subtitle`, joined with a space when non-empty). It reads only `ms`, never `text`. `Session.tsx` `reasoning` case renders `<div className="row lane-prose muted thought">{label}</div>` (aria-label = `a11yLabel`) — no `Prose`, no markdown cache for reasoning. Row visibility: always one row per reasoning row (phone parity; the transcript already creates none for whitespace-only reasoning, `transcript.ts:708-712`).

### Files

1. `apps/web/src/thought-view.ts` (new, pure).
2. `apps/web/src/screens/Session.tsx` — the `reasoning` case (~l.163) uses it.
3. `apps/web/test/thought-view.test.ts` (new).
4. `changelog.d/web-hide-reasoning.fixed.md`: `- **The web chat no longer shows the model's reasoning.** It appears as a collapsed «Thought · 12 s» line, like in the phone app.`

### Failure modes

- Reasoning still streaming (`ms` undefined): label `∴ Thought`, no duration; updates when `ms` is set.
- Reload (`text ""`, `ms` stored): `∴ Thought · 4 s` — now shown where web showed nothing (parity with phone).
- No `ms` and no text: `∴ Thought` only; never throws.
- Sub-second: `· <1 s` (reused).
- Reasoning containing markup/HTML: never rendered at all.
- Wire/protocol/persistence: untouched.

### Tests

`apps/web/test/thought-view.test.ts`, red before green (module absent → red; also a «Session leak» guard):
1. Row with `text` = the owner's sample and `ms: 12000` → label `∴ Thought · 12 s`; `expect(label + a11yLabel).not.toContain("Dante")`.
2. Live row (`ms` undefined, long text) → label exactly `∴ Thought`.
3. `ms: 400` → contains `<1 s`.
4. Source guard: read `Session.tsx` and assert the `reasoning` case contains no `row.text` (mutation: restore the old `Prose muted` branch → red).
Run `bun test apps/web/test/thought-view.test.ts`; before done `bun run check`.

## Execution

*— (executor)*

## Review

*— (reviewer)*
