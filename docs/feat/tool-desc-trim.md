# feat/tool-desc-trim — shorter tool descriptions, same tools

> Type: feat · **Size:** S · **Blast:** cross-module (every model request carries these schemas; no tool, wire or persistence change) · **Suited:** port of reviewed text; fresh-context Review before merge
> **Changelog:** none (internal: request size only; no user-visible behaviour)

## Context

*— claude-opus-5-5, 2026-12-04*

Owner 2026-12-04 «Si grazie», after our Qwen benchmark of `feat/core-loop-slim` stopped (pass rate lower on two tasks; hiding tools not shown to help or to be safe): keep ONLY part 1a of that branch — the trimmed tool descriptions — with every tool still offered exactly as today. Every request carries the tool schemas (≈8.2k chars for 8 tools), so shorter descriptions cut a fixed cost on every turn (≈400 tokens per request, estimated from the schemas). It ships only if the same benchmark says it is not worse (decision rule: pass rate not lower on any task, tokens in lower on ≥ 3 of the 5 core tasks, no task worse by > 10 % unless a documented model path).

## Implementation

*— claude-opus-5-5, 2026-12-04*

- **Load-bearing assumption:** the change is text only — no tool is added, removed or renamed, no schema field changes type, required-ness or default. Verified: the diff touches only `.describe(...)` strings and `description` fields.
- **Design:** take the description text of `feat/core-loop-slim` (reviewed in three Opus rounds) for the three files below, nothing else from that branch (no on-demand tool offer, no stop-rule line).
- **Files:** `packages/tools/src/builtins.ts` (fs_read, fs_read image addendum, fs_multi_edit, shell and its params), `packages/tools/src/background.ts` (shell_output), `packages/tools/src/context-reset.ts` (context_reset).
- **Failure modes:** the model loses guidance it relied on (e.g. foreground vs background, the `sleep` refusal) → kept, moved into `run_in_background`'s own text; measured by the benchmark before merge.
- **Tests:** existing `packages/tools` suite (no test asserts description text); the benchmark is the behavioural test.

## Execution

*— claude-opus-5-5, 2026-12-04*

`git checkout feat/core-loop-slim -- <the three files>` on a branch off main; diff = 3 files, +20 −36, descriptions only. `bun test packages/tools`: 967 pass, 0 fail.

## Review

*— claude-sonnet-5-5, 2026-12-05 (fresh context)*

**1. Text only — holds.** `git diff main...HEAD -- packages/` touches only `.describe(...)` strings and `description`/`DESCRIPTION` values. No tool name, field type, `optional()`/`min`/`int`/`positive`/`nonnegative`, enum (`until`) or default changed; the `MAX_WAIT_S` interpolation is kept.

**2. Lost guidance, sentence by sentence.**
- shell foreground/background rule: moved into `run_in_background` ("for a process that KEEPS running… never for one that ends on its own"); the shell description keeps "blocks until the command exits — larger `timeout`". Kept.
- `sleep` refusal: the "≥ 30 s is refused" warning is gone from the text, but `run_in_background` says "never `sleep`", and the runtime refusal (`builtins.ts:659-661`) states the reason and the alternative itself. Self-correcting; no loss.
- Job-name grammar: it was NEVER schema-enforced (`z.string().optional()` before and after). An invalid name is reported at runtime by `unusedNameText` (`core/src/item-name.ts:55-59`: the grammar, and a fallback to the id). The model now learns the grammar from that message, not upfront: at worst one wasted name, harmless.
- `description` param: "shown to the user above the command", "≤ 8 words" and the example are gone (the shell text still says "Always give `description`"). Minor: the model no longer knows the user sees it, and the length is unbounded. Not blocking; the benchmark showed no regression.
- fs_read, fs_multi_edit, shell_output, context_reset, image addendum: condensed, every fact kept except "prefer fs_multi_edit over several fs_edit" (replaced by "one change is a one-element `edits[]`") and "preferred for large files". Acceptable.
- Other references: no test asserts description text; `packages/config/src/defaults.ts` has no reference to the removed wording; TUI/mobile do not render these strings; the only textual hit is a comment in `core/src/jobs.ts:3`. Nothing to update.

**3. Gate:** `bun run check` — typecheck clean; `biome check`: 3187 files, no fixes/errors; tests: 24708 pass, 16 skip, 0 fail (1696 files, 105 s). Working tree clean after the run.

**4. Private details:** none in the diff or doc.

Non-blocking nit: restore "(≤ 8 words)" on `description` if shell descriptions grow long in practice. The benchmark verdict (MERGE) stands on the pre-registered rule.

VERDICT: PASS
