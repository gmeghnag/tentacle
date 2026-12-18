# feat/subagent-unknown-type-note — say so when an unknown sub-agent type ran as the default

> **Status:** implementation (APPROVED, owner-delegated details)
> **Branch:** `feat/subagent-unknown-type-note`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model executes; standard in-context Review
> **Changelog:** `changelog.d/subagent-unknown-type-note.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-18*

Owner 2026-11-08 (rename review Q1): an `agent_task` whose `subagent_type` names no known type runs on the default type (`general`), and the model is never told. After the `general-purpose` → `general` rename an old history's `general-purpose` hits exactly this path silently (`packages/tools/test/task.test.ts:52-64`).

**Need still exists on main (checked 2026-12-18):**
- `resolveType` silently maps an unknown name to `defaultType` (`packages/tools/src/task.ts:374-377`).
- The only unknown-type message is the `a2a:` refusal (`task.ts:451-457`); nothing else mentions the fallback (`grep "ran as\|unknown type" packages/tools` finds no match).
- The existing test only asserts the type passed to the runner (`task.test.ts:44-49`), not any text.

**Repro (feature missing):** `agent_task{subagent_type:"nope"}` with a fake runner returns just the report; no mention of `nope`.

## Implementation

*— claude-sonnet-5-5, 2026-12-18 — APPROVED (owner delegated the details; no §7 trust rule is weakened: the note is a model-visible string built from the model's own argument, no new effect, wire or persistence)*

### Load-bearing assumption

`execute` has ONE exit per result shape and `type`/`args.subagent_type` are both known before any of them: `type` is resolved at `task.ts:450`; the four non-error returns are background start (`:541-547`), moved (`runMovable` `:334-341`), foreground-movable (`:351`, via `:559`) and plain foreground (`:583`). So wrapping `execute` once covers foreground and background.

### Preconditions

- Known = `names.includes(name)` or `options.proposedTypes?.(name) === true` (`task.ts:376`); the note is wanted exactly when `args.subagent_type !== undefined && type !== args.subagent_type`.
- The `a2a:` refusal (`:451-457`) returns before any note logic and stays untouched.
- Omitted type, or the default's own name: `type === requested` or `requested` undefined → no note. A known type → no note.

### Design

Orchestrator decisions (recommended option picked):
- **Placement:** first line of the result, then a blank line (not appended: a long report may be spilled/truncated by `shapeResult`; a prefix cannot be lost). Alternative (suffix, like the `_(sub-agent cancelled)_` notes `:574-581`) rejected for that reason.
- **Wording:** `note: unknown sub-agent type "<q>" — ran as <default>` (em dash, as the a2a message). `<q>` = `JSON.stringify(requested.slice(0, 64))` — quoted (escapes control chars/newlines/quotes, so a hostile name cannot forge extra lines) and cut. 64, not the a2a 128: one line stays short; add `…` inside is unnecessary, the cut is visible from the quote shape. Keep it simple: slice then stringify, like `task.ts:454,469,482`.
- **Seam:** rename the current `execute` body to a local `run1` and make `execute` = `const r = await run1(...)`; if `!r.isError` and the note applies, return `{...r, content: `${note}\n\n${r.content}`}`. Errors (slot refusal `:553`, no-id `:506`, a2a, model errors) started no child, so no "ran as" claim. A thrown child (`failureError`) throws past the wrapper: unchanged.
- Background: the note is in the `started in background…` result; the later `[background]` report is not touched.
- `spawnKind` (`:440`) unchanged.

### Files

1. `packages/tools/src/task.ts` — the wrapper above (≈15 lines, plus a small pure helper `unknownTypeNote(requested, type)` exported or file-local).
2. `packages/tools/test/task.test.ts` and `task-background.test.ts` — tests.
3. `changelog.d/subagent-unknown-type-note.changed.md` — `- **Unknown sub-agent type is reported.** …`

### Failure modes

- Empty string type `""`: unknown → note `""` quoted, ran as default.
- Very long / newline / quote-laden name: cut at 64 then JSON-quoted → one line.
- Type that `proposedTypes` accepts (a2a added this session): known → no note.
- Foreground moved to background mid-run (`movedText`): note rides on the moved result, once.
- Runner throws: no note (no result to prefix), error text unchanged.
- `a2a:` unknown: refusal unchanged, no note.
- Default-type name requested explicitly (`general`): no note.

### Tests

Boundary = the `ToolResult.content` the model reads (fake `TaskRunner`, existing `ctx`/`ctxWith`, `jobsRig`). Write RED first (current code returns the bare report):
1. Foreground, unknown `nope`: content starts with `note: unknown sub-agent type "nope" — ran as general` and still contains the report; runner got `type: "general"`.
2. Known type (`explore`), omitted type, explicit `general`: content equals the report exactly (no note).
3. Odd input: `""`; a 500-char name with `"` and `\n` → note is exactly one line, quoted, ≤ 64 chars of name.
4. `a2a:ghost` unknown: still the existing refusal, `isError`, no "ran as".
5. Background (`background:true` with `jobsRig`): started-in-background content carries the note; unknown-free call does not.
6. Foreground-movable (call id + jobs): result carries the note (and the moved path: use the move helper from `task-detach.test.ts`).
7. Error result (slot refused at cap): no note.
Mutation check: drop the `type !== requested` guard → test 2 fails; drop the `.slice` → test 3 fails.

No cross-client journey (one tool result string, no wire change).

## Execution

*— (executor)*

## Review

*— (reviewer)*
