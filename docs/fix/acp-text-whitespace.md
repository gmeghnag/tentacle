# fix/acp-text-whitespace — ACP streamed text keeps its whitespace

> **Status:** implementation (APPROVED)
> **Branch:** `fix/acp-text-whitespace`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet executes, standard in-context Review
> **Changelog:** `changelog.d/acp-text-whitespace.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-16*

The owner's first live Zed test (16/12): Zed showed «Eccocosavedonella workingdirectory (…),unrepo gitconnote/comandiOpenShift», while the daemon's session log holds «Ecco cosa vedo nella working directory (…), un repo git con note/comandi OpenShift:\n\n**Cartelle:**…». Words glued, newlines lost, markdown broken.

Root cause: `packages/cli/src/acp-map.ts:582` `textBlock = (text) => ({ type: "text", text: untrustedText(text) })`. `untrustedText` (`packages/cli/src/untrusted-text.ts:13-16`) calls `oneLine` (`packages/tui/src/commands.ts:58-66`), which collapses every whitespace run (newlines included) to one space, trims, and then caps at 1000 chars. `textBlock` runs on every streamed delta: `eventToUpdates` "text" `:738`, "reasoning" `:742`, `context_note` `:886`, history replay of the user message `:938`, so each chunk loses its leading/trailing space and its newlines.

**Repro:** feed `eventToUpdates` the deltas `["Ecco", " cosa", " vedo\n\n", "**Cartelle:**"]`; concatenating the emitted `agent_message_chunk` texts gives `"Eccocosavedo**Cartelle:**"` (expected: the original). To be pasted by the executor, with its output, from `.tentacle/tmp/acp-text-whitespace/`.

## Implementation

*— claude-sonnet-5-5, 2026-12-16*

**APPROVED** (owner delegated the details; nothing here weakens an AGENTS §7 trust rule: the hazard characters are still stripped, only the one-line/trim/cap shaping goes for model prose).

### Load-bearing assumption

Per-delta shaping is what glues the words: `textBlock` (`acp-map.ts:582`) is the only transform between `event.delta` and the wire for `text`/`reasoning` (`:735-742`), and it calls `oneLine` (`commands.ts:58-66`: `\s+` → `" "`, `.trim()`). The first red test (the four deltas above) proves it.

### Preconditions

- Single-line untrusted text is still needed elsewhere (`untrustedText`: errors, stderr, titles, labels; `acp-map.ts:218-244, 357-397, 595, 661, 702, 805-806, 1024`). Those stay as is.
- `eventToUpdates` is also what `historyUpdates` uses for assistant history (`:925-930`), so fixing it fixes the replay of assistant messages; the user message goes through `textBlock` directly (`:938`) and needs its own change.
- No protocol, persistence or wire change: ACP `text` blocks are free strings.

### Design

1. `untrusted-text.ts`: add `streamText(text)` — verbatim except: remove C0/C1 control characters other than `\n` and `\t` (this includes `\r`, ESC, DEL; `\u0000-\u0008\u000b-\u001f\u007f-\u009f`), and remove the same bidi/zero-width set `oneLine` drops (`​-‏‪-‮⁠-⁩﻿`). No trim, no collapse, no cap. Add `streamBlock(text)` = `{ type: "text", text: streamText(text) }` there or in `acp-map.ts`. (Known trade-off, same as `oneLine`: stripping U+200D breaks ZWJ emoji sequences; accepted for one shared hazard set.)
2. `acp-map.ts`: rename the existing `textBlock` to `lineBlock` (says: one line, capped) and keep it for: `outOfTurn` (`:595`), `subagent_end`/`endSummary` (`:704, :836`), tool-result text (`:785`; multi-line tool output stays one capped line, out of scope), subagent labels (`:826`), `context_note` (`:886`, a daemon notice). Use `streamBlock` for: `text` delta (`:738`), `reasoning` delta (`:742`), and the replayed user message (`:938`, the user's own multi-line prompt; history assistant text arrives via `eventToUpdates`).
3. Update the header comment (`:8-10`) to say model prose is sanitised, not flattened.

### Files

- `packages/cli/src/untrusted-text.ts` (add `streamText`)
- `packages/cli/src/acp-map.ts` (rename + route call sites)
- `packages/cli/test/acp-map.test.ts`, `packages/cli/test/acp-journey.test.ts` (tests)
- `changelog.d/acp-text-whitespace.fixed.md`: `- **ACP editors keep the model's spacing and line breaks.** Streamed answers and reasoning in Zed no longer lose spaces between words or newlines.`

### Failure modes

- Empty delta: still `[]` (`:735-737`, unchanged).
- A delta that becomes empty after stripping (only a bidi char): emit nothing rather than an empty text block (check `streamText(delta) === ""` → `[]`).
- Hazard split across deltas: each char is stripped independently, so no split can reassemble one.
- Huge delta: no cap; bounded by the model stream chunk, and was never a trust matter (the editor renders prose, control and bidi stay removed).
- Error/stderr/title text: unchanged path, still one line and capped.

### Tests

Red before green (run against the old code first; assert on the text, not on an import error). In `acp-map.test.ts`:

- deltas `["Ecco", " cosa", " vedo\n\n", "**Cartelle:**"]` through `eventToUpdates`: the concatenated chunk texts equal exactly `"Ecco cosa vedo\n\n**Cartelle:**"`.
- same for `reasoning` → `agent_thought_chunk`.
- a delta with `‮`, `​`, `\u001b`, `\u0085` inside: removed; `\n` and `\t` kept.
- a delta of only a bidi char → no update; a 5000-char delta → emitted whole.
- `historyUpdates` (assistant and user messages with `\n`) keeps newlines.
- an error/`outOfTurn`/`endSummary` message with newlines and 2000 chars is still one line and ≤ 1000 chars.
- **Mutation check:** put `untrustedText` back in `streamBlock` (and, separately, drop the control strip) and confirm the matching test fails; revert.

Journey: run `acp-journey.test.ts` (and `acp-local`, `acp-sessions`, `acp-main`); add one assertion there that a streamed multi-delta turn reaches the fake editor client byte-exact. Then `bun run check` against the clean lint baseline. Live check afterwards by the owner in Zed (orchestrator rebuilds the binary).

#### Orchestrator decisions

- Recommended and chosen: model prose and the user's replayed prompt are verbatim-minus-hazards; tool output and notices stay one capped line. Alternative (also verbatim tool output) rejected: tool output may be pod-supplied and large; a separate task if wanted.

## Execution

*— claude-sonnet-5-5, 2026-12-16*

- Load-bearing check held: with the 5 new tests added first, the old code failed 4 in `acp-map.test.ts` (words glued, newlines lost, control chars, 5000-char delta capped) — red on the property, not on an import error. The sixth (one-line/capped for `outOfTurn`/`context_note`) passes on both, as intended (guards the unchanged path).
- As built: `streamText` in `untrusted-text.ts`; `acp-map.ts` `textBlock`→`lineBlock` (outOfTurn, end summaries, tool result, subagent label, context_note) and new `streamBlock` for `text`/`reasoning` deltas and the replayed user message; empty-after-strip delta → `[]`; header comment updated; changelog fragment added.
- Journey: `acp-journey.test.ts` multi-delta turn reaches the editor intact (the rig first emits a cwd notice chunk, so the assertion is `endsWith` + no "Eccocosa"); red on old code (mutation 1 below).
- Mutations: (1) `streamBlock` → `untrustedText`: 5 fail (4 unit + journey). (2) control-strip class emptied: 1 fail (control/bidi test). Both reverted; final: acp-map, acp-journey, acp-local, acp-sessions, acp-main = 100 pass / 0 fail; biome clean on the 4 touched files.
- Drift: none in design. Note: the second regex in `streamText` may be stored as literal zero-width characters rather than `\u` escapes (the editing tools normalise them); behaviour identical, pinned by the test.
- Full gate not run (orchestrator's script). Live Zed check pending (owner).

## Review

*— (reviewer)*

## Review

**Verdict: APPROVE** (no HIGH/MEDIUM findings).

- Gate (touched): acp-map + acp-journey 66 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full suite not re-run.
- Mutation: `streamBlock` reverted to `untrustedText` → 5 new tests FAIL; restored, tree clean.
- Attacks: (1) hazard set of `streamText` vs TUI `oneLine`: same ranges, no loss of protection; (2) out-of-turn/notice/tool output still `lineBlock` (one capped line), tested; (3) other `untrustedText` callers untouched; (4) privacy: no IP/host/key paths in diff.
- Low (not blocking): a lone `\r` is deleted rather than spaced (`a\rb` → `ab`); the bidi/zero-width ranges are raw invisible characters in the regex source (fragile to editors; `\u` escapes would be safer).

*— claude-opus-5-5, 2026-12-16*
