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

*(pending: Qwen benchmark, then fresh-context review + full gate)*
