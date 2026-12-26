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

*— claude-opus-5-5, 2026-12-27 (fresh context; different model from the executor)*

**VERDICT: APPROVE**

The executor did NOT build a speculative detector: the diff vs `main` is this
doc only (`git diff --stat main...HEAD`: 1 file, +62). The "no instance" claim
was re-checked independently, not taken on the doc's word.

**Premise / evidence table**

| Claim | Check | Result |
|---|---|---|
| 107 bench runs `20261226-*` | `ls -d runs/20261226-*` | TRUE (107) |
| `trace.jsonl.gz`: 0 `tool_call>` / `<function=` | `gzip -dc` + `grep -c` per run | TRUE (107 × 0) |
| `transcript.log`: no `<tool_call>`, `</tool_call>`, `<function=`, `<parameter=`, `<invoke`, DSML, `"arguments":` | `grep -lE` over 107 | TRUE (0 files) |
| no bare-JSON call in the final answer (broader than the executor: `"name": "fs_…/shell/bash/read/…"`, a line starting `{"name"`) | `grep -lE` over 107 | TRUE (0 files) |
| the known form is caught by `findTrailingToolCallMarkup`, cap `MAX_LEAK_REASKS` | `packages/kernel/src/tool-call-leak.ts:53`, `packages/kernel/src/loop.ts:45` (=1), `:412` | TRUE |

**Gate** (`bun run check`, this worktree after `bun install`): typecheck
clean, Biome `Checked 4117 files`, no diagnostics, tests **30815 pass ·
29 skip · 0 fail**. That is the same as `main` by construction (no code changed).

**Mutation / non-vacuity:** N/A, since there is no new test or code. Byte-identity of
DSML / Qwen-XML handling holds trivially: no source file differs from `main`.

**Attacks tried**
1. Looked for code hidden on the branch (a detector, a fragment, a test). Found
   none (diff stat).
2. Widened the search to unfenced bare-JSON calls naming real tools, which the
   executor listed as a limit. Found nothing.
3. Asked whether "no instance" could hide a final answer missing from the requests. The
   executor already covered this with `transcript.log`, and I re-grepped it. Found nothing.
4. Asked whether stopping is the right outcome. Yes: the rule is evidence first (AGENTS §1), and an
   unproven detector adds false-positive risk to prose and fenced examples.

**Findings (nits, non-blocking)**
1. Implementation cites `packages/core/src/tool-call-leak.ts`. That file is now a
   re-export shim. The code lives in `packages/kernel/src/tool-call-leak.ts`, so a
   reopened task should edit that file.
2. No `TODO.md` entry records this closed-without-code outcome. A one-line index
   note on `main` (docs carve-out) would keep the reopen trigger findable.
3. The search covers only the 26/12 runs (the doc says so). The reopen trigger is
   stated, which is acceptable.

**Executor behaviour:** disciplined. It searched before writing any code, stopped on no
evidence, stated the limits of its search honestly and wrote no speculative code.
