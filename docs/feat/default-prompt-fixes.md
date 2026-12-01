# feat/default-prompt-fixes — Edit rules and "Working efficiently" in the default prompt

Type: feat · Size: S · Blast: contained · Suited: Sonnet, standard Review

> **Status:** implementation (APPROVED)
> **Branch:** `feat/default-prompt-fixes`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet, standard Review
> **Changelog:** `changelog.d/default-prompt-fixes.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-01*

Owner, 01/12 03:20: «Mergiamo il nuovo prompt». The benched "fixes-3011" prompt
becomes tentacle's `DEFAULT_SYSTEM_PROMPT`.

Evidence, as reported in the task brief (Qwen 3.x bench; not re-run or re-checked
by the planner): on a matched sample the fixes arm used 15% fewer turns, 11%
fewer tokens and 12% less time. It had 2 extra losses, caused by the bench's
115k window and not by the prompt: the re-run with a 130k window passed 10/10.

Constraint: only the prompt text changes. The bench arm handled hiding `fs_edit`
and the context-management settings separately; neither is part of this task.

**Repro** (2026-12-01, this branch). The script, run from the repo root with
`bun .tentacle/tmp/default-prompt-fixes/repro.ts`, imports
`packages/config/src/defaults.ts` and compares `DEFAULT_SYSTEM_PROMPT` with the
new text (the "Design" block below, read from the orchestrator's copy):

```
equal: false · curBytes: 671 · nextBytes: 2078 · former: 1 · curInFormer: false
new text: non-ASCII none · CRLF none · ends in one "\n" · 6 backticks, no `${` or backslash
```

`diff -u current new` shows additions only: 4 lines at the end of `<rules>`, then
a blank line and the "Working efficiently:" section (the `+` lines are exactly
those in the "Design" block).

## Implementation

*— claude-sonnet-5-5, 2026-12-01* · **APPROVED** (owner delegated the details)

### Load-bearing assumption

An untouched `PROMPT.md` upgrades only if the text being replaced is in
`FORMER_DEFAULT_SYSTEM_PROMPTS` byte for byte. `readPromptFile` returns
`undefined` when `!required && FORMER_DEFAULT_SYSTEM_PROMPTS.includes(text)`
(`packages/config/src/load.ts:387-391`), with no trimming or normalising. Today's
default is not in the list (Repro: `curInFormer: false`), so changing the
constant without appending it would pin existing installs to it.

### Preconditions

- The constant is at `packages/config/src/defaults.ts:197-210`. The list is at
  `:219-229` and holds one older text. The rule to append the replaced text is at
  `:217`.
- First run writes the constant to `PROMPT.md` only if the file is missing
  (`load.ts:815-816`). An existing file is never rewritten.
- A context reset uses the same reader and falls back to the constant
  (`load.ts:492-494`).
- Precedence is env, then file, then constant
  (`packages/config/src/resolve.ts:712`).
- The key docs already describe the upgrade for any earlier version
  (`packages/config/src/key-docs.ts:503`).
- The tools newly named exist: `fs_multi_edit`, with `edits[].old_string`
  (`packages/tools/src/builtins.ts:516-533`), requires each string to be present,
  and unique unless `replace_all` is set (`:528`). Edits apply in order, each to
  the previous result (`:528`), while the prompt says "match the original file".
  A model that follows the prompt's stricter wording is still valid.
- `default-prompt.test.ts` holds both texts as literals: `FORMER` (`:19-26`) and
  `BENCHED` (`:29-34`, today's default).
- **An existing CLI test pins the old block and will fail.**
  `packages/cli/test/default-tool-rules.test.ts:69` expects the rule tools to be
  `["shell", "fs_read"]`. Its regex matches `^- Use (\S+)` (`:61`). Line `:79`
  expects `</rules>\n\n<cwd>`, but the new section sits between those two.
- No AGENTS §7 invariant or trust rule is touched.

### Design

The new `DEFAULT_SYSTEM_PROMPT`, **verbatim**, with one trailing newline:

```text
You are a capable, precise software engineering agent.

Operating principles:
- Prefer reading the relevant files before editing; make the smallest change that fully solves the task.
- Use the provided tools to inspect and modify the workspace; never invent file contents you have not read.
- When editing, match the surrounding style. Explain what you changed, concisely.
- If a request is ambiguous or risky, state your assumption and proceed, or ask one focused question.
- Report outcomes faithfully: if something failed, say so with the error.

<rules>
- Use shell for file operations like ls, rg, find
- Use fs_read to examine files instead of cat or sed.
- For a throwaway script, create and run it in one `shell` call (heredoc), or send `fs_write` and the `shell` that runs it in the same reply
- Use fs_multi_edit for targeted changes (a single change is a one-element edits[]). Batch changes to one file in a single fs_multi_edit call.
- Each edits[].old_string must exactly and uniquely match the original file. Keep matches short and non-overlapping; merge nearby changes without including large unchanged regions.
- Use fs_write only for new files or complete rewrites.
</rules>

Working efficiently:
- Be concise in your reasoning and your messages: think as much as the problem needs, not more, and do not narrate.
- Your working directory is the project root: use relative paths and do not search the whole filesystem.
- Once you have found the root cause and a fix, stop exploring: do not widen the scope beyond what was asked.
- Batch related edits, and do not re-read a file you already read unless it changed.
- Verify at the lowest level that covers the change: prefer a unit test of the logic you fixed over UI or integration tests, and run only the relevant tests.
- Read a file whole in one call when it is under about 1000 lines; do not read it in small slices.
- When several tool calls do not depend on each other (reads, searches), make them in the same turn.
- Do not re-summarise what you have already established; reason only about the next step.
```

- In `defaults.ts` the text is a template literal, so write each of the 6
  backticks as ``\` ``. The runtime string must equal the block above. The
  line ending "in the same reply" has no final period; keep it that way.
- The orchestrator's source copy is
  `.tentacle/tmp/orchestration/extras/prompt-fixes-3011.prompt.md` in the main
  checkout (gitignored). After editing, compare the exported constant with that
  file using `===` and record the result in Execution. If the file and the block
  above differ, stop.
- Append today's default to the **end** of `FORMER_DEFAULT_SYSTEM_PROMPTS` as its
  own literal, not derived from the new constant. Keep the existing entry.
- `load.ts` does not change.

#### Orchestrator decisions

1. **Update the CLI test, not the text.** Expect
   `["shell", "fs_read", "fs_multi_edit", "fs_write"]` and keep the check that
   each is offered. Replace the `:79` adjacency check with the new tail:
   `reason only about the next step.\n\n<cwd>`. Keep the platform-last
   assertion, and update the test names and header comment to match.
   The two rule lines that don't start with "Use" need no regex change, because
   the tools they name are already in the list or are `edits[]` fields.
2. **No edit to `key-docs.ts`.** Its wording is already version-neutral.
3. **A disabled tool stays named in the prompt** (for example
   `fs_multi_edit: false`). This follows the precedent in
   `docs/feat/default-toolrules.md` (Failure modes). The prompt stays static,
   with no per-tool templating.
4. **`fs_edit` stays offered, and context defaults stay unchanged** (task
   constraint).

### Files

1. `packages/config/test/default-prompt.test.ts` (first, for red)
2. `packages/cli/test/default-tool-rules.test.ts` (also before the source edit)
3. `packages/config/src/defaults.ts`
4. `changelog.d/default-prompt-fixes.changed.md` (new), one bullet:
   `- **<headline>.** …`. Say that the default prompt adds editing and
   throwaway-script rules and a "Working efficiently" section; an unedited
   `PROMPT.md` from an earlier version gets it without the file being rewritten;
   an edited file or explicit `systemPromptFile` is unchanged. Do not mention
   the private bench.

Never cite the private bench repo or its paths in any of these files.

### Failure modes

- **Untouched `PROMPT.md` from either earlier version:** the new default is sent
  with source `default`. The file keeps its old text.
- **Edited file, including a CRLF conversion:** kept verbatim, source `file`.
- **Explicit `systemPromptFile`:** kept verbatim at load and reset, even when it
  holds an old default.
- **`TENTACLE_SYSTEM_PROMPT`:** still wins (`resolve.ts:712`, `load.ts:494`).
- **Older binary reading a new scaffold:** the text is not in its list, so it is
  used as an ordinary file. A downgrade therefore keeps the new prompt.
- **Disabled tool:** the prompt still names it (decision 3).
- **Missing former entry in a later change:** the literal pin on the constant
  fails when the default changes. The untouched-file tests for both old texts
  guard the existing entries.
- **Existing sessions:** this plan adds no migration. Stored history is not
  rewritten (`docs/feat/default-toolrules.md`, Failure modes; not re-verified
  here).

### Tests

Both prompt versions stay **literals** in the test, and it must not import
`FORMER_DEFAULT_SYSTEM_PROMPTS`. In `default-prompt.test.ts`, keep `FORMER`,
rename today's `BENCHED` to `TOOLRULES`, and add the full new text as a literal
`NEXT` (not built from the old constants or read from the extras file). Update
the header comment to cite this doc too.

| # | Property | On old code |
|---|----------|-------------|
| R1 | constant is `NEXT`, byte for byte | red |
| R2 | fresh config dir: loaded and scaffolded text are `NEXT` | red |
| R3 | untouched file, for **each** of `FORMER` and `TOOLRULES`: `NEXT` is sent, source `default`, file untouched | red for both |
| R4 | context reset, for **each** old text: returns `NEXT` | red for both |
| R5 | `TOOLRULES` plus one user line: kept verbatim at load and reset, source `file` | green (guard) |
| R6 | explicit `systemPromptFile`, for each old text: kept verbatim at load and reset | green (guard) |

Use `test.each` or a loop for the two old texts. The CLI test follows decision 1
and is red on old code in both changed assertions.

Order:

1. Edit both tests, then run
   `bun test packages/config/test/default-prompt.test.ts packages/cli/test/default-tool-rules.test.ts`.
   Failures must be on assertions, not imports.
2. Edit the source and run the same command until green.
3. Mutation check: remove the appended `TOOLRULES` entry. R3 and R4 for
   `TOOLRULES` must fail while R1 and R2 pass. Restore it by editing, not with
   `git checkout` or `git restore`.
4. Run `bun test packages/config/test`, then `bun run check`. Other tests found
   by searching for the constant import it, so they follow the new text. Any
   other failure caused by the longer prompt is only visible in the full gate;
   report it.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

**Load-bearing check (before any edit): holds.** `readPromptFile` skips a file
only on an exact `FORMER_DEFAULT_SYSTEM_PROMPTS.includes(text)` match, and the
Repro script printed `equal: false · former: 1 · curInFormer: false ·
curBytes: 671 · nextBytes: 2078`. So the capability was missing.

As-built, in plan order:

1. Tests first. `default-prompt.test.ts`: `BENCHED` is now `TOOLRULES`, `NEXT`
   is a new literal, R3, R4 and R6 use `test.each` over both old texts, and R5
   edits `TOOLRULES`. `default-tool-rules.test.ts` follows decision 1.
   **Red:** 3 pass, 8 fail, every failure on `toBe`, `toEqual` or `toContain`:
   R1, R2, R3 ×2, R4 ×2 and both CLI tests. The 3 passes are R5 and R6 ×2.
2. `defaults.ts`: appended the replaced default as its own literal, then changed
   the constant. **Green:** 11 pass, 0 fail. The Repro script now prints
   `equal: true` (the exported constant `===` the orchestrator's extras file),
   `former: 2`, `curInFormer: false`.
3. **Mutation** (appended `TOOLRULES` entry removed by editing):
   ```
   (fail) … > R3: an untouched TOOLRULES PROMPT.md counts as no file — default sent, file untouched
   (fail) … > R4: a context reset reads the same untouched TOOLRULES file the same way
   7 pass · 2 fail (9 tests, default-prompt.test.ts)
   ```
   R1 and R2 passed. The entry was then restored by editing.
4. Added `changelog.d/default-prompt-fixes.changed.md`.
   `bun test packages/config/test packages/cli/test/default-tool-rules.test.ts`:
   553 pass, 0 fail (41 files). `biome check` on the 3 changed TS files: clean.

**Drift:** step 4's `bun run check` was not run here. The executor's brief leaves
the full gate (suite, typecheck, lint) to the orchestrator's script, so a failure
elsewhere caused by the longer prompt is still unverified. No schema changed.

## Review

**Verdict: PASS (APPROVE).** No HIGH or MEDIUM findings.

*— claude-opus-5-5, 2026-12-01* (signature requested by the spawn brief).
**Correction:** the session that ran this review reports its model as
`claude-sonnet-5-5`. That is the actual reviewer, and the same model as the
planner, so shared blind spots are possible. The exec commit names deepseek.

- **Gate:** `bun run test`: 23261 pass, 15 skip, 0 fail (skips not compared
  with a `main` run; the diff adds none). Lint and typecheck clean. Touched
  tests: 11/11.
- **Premises:** TRUE for the exact-match upgrade, reset precedence, first-run
  scaffold and `fs_multi_edit` semantics. The constant equals the extras file
  (`===`). Both historical values of the constant found in `main`'s history are
  in the former list. Other cited premises and the Repro script were not re-run
  separately.
- **Mutations** (reverted by editing; tree clean before this section):
  - Removing the `TOOLRULES` entry fails only its R3 and R4.
  - Removing the `fs_write` rule fails R1, R2, both R3, both R4 and the CLI
    rule list.
  - Adding a line at the prompt's end fails the CLI tail test.
  - R5 and R6 (unchanged loader guards) were not mutated.
- **Attacks:** a missed former default (none); drift from the source text
  (none); another production consumer of the constant (only `load.ts` and
  `resolve.ts`); a §7 invariant in the diff (none touched: text and tests only).
- **Not verified:** the bench figures in Context.
- **Executor:** the code diff matches the plan's Design and Files.
