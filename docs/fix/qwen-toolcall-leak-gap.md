# fix/qwen-toolcall-leak-gap — a text-form tool call ending a turn on Qwen: no instance found

> **Status:** closed — no evidence, no code
> **Branch:** `fix/qwen-toolcall-leak-gap`
> **Type:** fix · **Size:** S · **Blast:** cross-module (the loop's leak refusal) · **Suited:** Sonnet exec + Opus review

## Context

*— claude-sonnet-5-5, 2026-12-27*

**Suspicion.** On Qwen, a tool call written as TEXT ended a turn without the
leak refusal + re-ask (`docs/fix/qwen-xml-toolcall-leak.md`,
`docs/fix/deepseek-dsml-leak.md`) catching it.

**Step 1 (AGENTS §1, evidence first) — search, result: NO instance.**

- Bench runs `harness-compare/runs/20261226-*`: 107 runs (qwen-airgap17, `main`
  and `devkit-s2a` arms). Per run, three sources:
  1. the last `req-NNN.json.gz` (full message history): no assistant message
     without `tool_calls` whose text matches `<tool_call>`, `<function=`,
     a JSON `{"name":…,"arguments":…}`, DSML, `<invoke`, or a fenced
     ```` ```json {"name"… ```` block;
  2. `trace.jsonl.gz`: 0 occurrences of `tool_call>` / `function=` in all 107;
  3. `transcript.log` (which carries the FINAL assistant answer — the one a
     leak would have ended the turn with, and which is in no later request):
     no `<tool_call>`, `<function=`, `<parameter`, `<invoke`, DSML or
     `"arguments":` match; no JSON `"name": "<tool>"` match either.
- Owner's local session logs (read-only, last 3 days, 12 files): no
  `</tool_call>` / `<function=` hit.

**Limits of the search (honest).** Patterns are the templates named above; an
unfenced bare-JSON call or a template not in that list would not match, and
runs older than 26/12 were not searched. Absence of evidence here is not proof
of absence in the field — only that nothing in these runs justifies a
detector. The known incident (08/12, `<tool_call>` ending a reply) is already
covered by `findTrailingToolCallMarkup`.

**Decision.** Per the task's own rule: no instance ⇒ record and STOP. No code,
no speculative detector (it would add false-positive risk to prose, fenced
examples and quoted templates for no demonstrated gain). Reopen if a concrete
leaked reply turns up (session log line or bench transcript).

## Implementation

*— claude-sonnet-5-5, 2026-12-27*

Not started, by decision (see Context). If reopened: extend
`packages/core/src/tool-call-leak.ts` narrowly to the observed form, red test
first from the minimal leaked text; negative tests for a fenced example, a
quoted template in prose, and a call followed by further prose; the text is
never executed or parsed into a call; cap stays `MAX_LEAK_REASKS`.

## Execution

*— claude-sonnet-5-5, 2026-12-27*

Search only (scripts under `.tentacle/tmp/qwen-toolcall-leak-gap/`, gitignored).
No source change, no changelog fragment, no bench needed.

## Review

*— not run: no code to review.*
