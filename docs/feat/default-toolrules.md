# feat/default-toolrules — pi's two tool rules in the default system prompt

> **Status:** implementation APPROVED (orchestrator decisions delegated by the owner) · execution next
> **Branch:** `feat/default-toolrules`
> **Size:** S · **Blast:** cross-module (every session on the default prompt) · **Suited:** DeepSeek executes, Sonnet reviews
> **Changelog:** `changelog.d/default-toolrules.changed.md`

## Context

*— claude-sonnet-5-5, 2026-11-30*

Owner (2026-11-29): merge if the rules are better or equal on DeepSeek too. The
TODO item records DeepSeek EQUAL (42/42 PASS) and Haiku BETTER (105/105 PASS,
−20% turns, −31% tokens in), and the merge is approved on that. The task: make
the default equal to what was benched, verified and pinned by tests.

**Benched bytes** (the private bench `variants/tentacle-ab-toolrules.md`, matched
whole-file, `\A…\z`, on 2026-11-30): today's `DEFAULT_SYSTEM_PROMPT`
(`packages/config/src/defaults.ts:175-183`), then exactly

```

<rules>
- Use shell for file operations like ls, rg, find
- Use fs_read to examine files instead of cat or sed.
</rules>
```

ending in one `\n`. (No final period on the first rule, a period on the second.
Keep it.) The first part is byte-identical to the current constant: the same
whole-file match holds on the bench's arm-A `.conf/tentacle/PROMPT.md`.

**Bench path vs built-in default: no difference in composition.**

- The variant ran as `systemPromptFile` (the private bench `airgap/run-one.sh:49-54`,
  `lib/env.sh:25-31`). That replaces only the *identity*
  (`packages/config/src/resolve.ts:681`); the one composition adds AGENTS.md and
  the skills catalog after any identity (`resolve.ts:614-628`).
- The `<cwd>`/`<platform>` appendix is added per request whatever the identity's
  source (`packages/agent/src/agent.ts:1182-1194`, on unless
  `systemPromptEnvironment: false`, `resolve.ts:692`,
  `packages/cli/src/wiring.ts:965-967`). The bench config does not set that key,
  so both arms had it.
- Bench conditions only (not a code difference): AGENTS.md, skills and
  sub-agents were off, as were `visuals` and `schedule`
  (`.conf/tentacle/config.jsonc:10-16`). In normal use AGENTS.md and the catalog
  follow `</rules>`.

**A constant-only change misses existing installs.** First start writes the
default into `PROMPT.md` (`packages/config/src/load.ts:799-800`), and the file
wins over the constant (`resolve.ts:681`). Every install that already started
once, the owner's included, would keep the old text.

**Repro** (`.tentacle/tmp/default-toolrules/repro.ts`, run from the worktree
root on `eeb0fc33`, 2026-11-30):

```ts
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const { DEFAULT_SYSTEM_PROMPT, loadConfig } = await import(`${root}/packages/config/src/index.ts`);

const dir = await mkdtemp(join(tmpdir(), "toolrules-"));
const env = { HOME: dir, TENTACLE_NO_SKILLS: "1" };
const fresh = await loadConfig({ env, configDir: join(dir, "new"), cwd: dir });
console.log("new install has <rules>:", fresh.systemPrompt.includes("<rules>"));
console.log("default bytes:", Buffer.byteLength(DEFAULT_SYSTEM_PROMPT));

// An existing install: the PROMPT.md an earlier start scaffolded.
const old = join(dir, "old");
await mkdir(old, { recursive: true });
await writeFile(join(old, "PROMPT.md"), DEFAULT_SYSTEM_PROMPT);
const existing = await loadConfig({ env, configDir: old, cwd: dir });
console.log("existing install prompt source:", existing.sources.systemPrompt);
await rm(dir, { recursive: true, force: true });
```

```
new install has <rules>: false
default bytes: 549
existing install prompt source: file
```

## Implementation

*— claude-sonnet-5-5, 2026-11-30* — **APPROVED** (details delegated by the owner;
no choice below touches an AGENTS §7 trust rule).

#### Orchestrator decisions

1. **Existing installs. Chosen: (b).**
   - (a) Change the constant only: new installs only; no effect for the owner.
   - **(b) Recommended:** a *defaulted* prompt file whose content is exactly an
     earlier built-in default counts as no file, so the current default applies.
     In memory only; the file is not written. An edited file is kept. To keep the
     old text on purpose, set `systemPromptFile`.
   - (c) Rewrite the user's `PROMPT.md`: writes a user file for no extra effect.
2. **Tool names vs the registry. Chosen: static text, pinned by a test** (allowed
   by the TODO item). Building or filtering the text from the live tool set would
   add prompt rewriting in the agent loop and variants that were never benched.
   The cost is the user-disabled-tool case under *Failure modes*.
3. **Sub-agents: unchanged.** They send their type's own prompt
   (`packages/agent/src/subagent.ts:613`); only the default prompt was benched.

### Load-bearing assumption

Both ways of building the identity pass through `readPromptFile`
(`load.ts:376-384`): start-up (`load.ts:836`) and context reset (`load.ts:480`,
default at `load.ts:482`). Returning `undefined` there for an untouched old
default gives the current constant on both, with source `default`
(`resolve.ts:681`, `pick` at `resolve.ts:436-448`).

### Preconditions

- `required` is true exactly when `systemPromptFile` is set (`load.ts:835`), so an
  explicit file, as in the bench, is never reinterpreted.
- `shell` and `fs_read` are registered built-ins
  (`packages/tools/src/builtins.ts:135`, `:604`, `:660-668`;
  `packages/cli/src/wiring.ts:983`).
- One earlier default exists: `git log -G` on the prompt's lines in
  `packages/config/src` finds only the initial commit `eea965d4`, whose text
  equals today's.
- Existing config tests compare against the constant, not a literal
  (`packages/config/test/load.test.ts:39,43,264`, `resolve.test.ts:35`,
  `session-refresh.test.ts:154,183`), so they follow it. No test was found that
  hard-codes the prompt text.

### Design

`packages/config/src/defaults.ts`:

- Append the block above to `DEFAULT_SYSTEM_PROMPT`. Nothing else in it changes.
- Add `export const FORMER_DEFAULT_SYSTEM_PROMPTS: readonly string[]` holding the
  old text verbatim (a literal, **not** derived from the new constant). Comment:
  whoever changes the default appends the text being replaced.

`packages/config/src/load.ts`, `readPromptFile`:

```ts
if (await pathExists(promptPath)) {
  const text = await readFile(promptPath, "utf8");
  // An untouched scaffold of an earlier default is not the user's prompt.
  return !required && FORMER_DEFAULT_SYSTEM_PROMPTS.includes(text) ? undefined : text;
}
```

Update its doc comment. Matching is exact: no trimming or newline normalising.
The scaffold at `load.ts:799-800` stays (new installs get the new text).

`packages/config/src/key-docs.ts:502`: add to `systemPromptFile`'s `details`:
"A `PROMPT.md` left exactly as an earlier version wrote it counts as the built-in
default."

### Files

1. `packages/config/src/defaults.ts`
2. `packages/config/src/load.ts`
3. `packages/config/src/key-docs.ts`
4. `packages/config/test/default-prompt.test.ts` (new)
5. `packages/cli/test/default-tool-rules.test.ts` (new)
6. `changelog.d/default-toolrules.changed.md` (new), one bullet: the default
   prompt now tells the model to use `shell` for ls/rg/find and `fs_read` instead
   of cat/sed; an unedited `PROMPT.md` picks it up (the file is not rewritten); an
   edited one is unchanged.

### Failure modes

- **Edited `PROMPT.md`** (any byte, CRLF conversion included): kept, source
  `file`; the user gets no rules. Intended.
- **Untouched old file:** the file on disk still shows the old text while the new
  default is sent. Stated in the changelog and key docs; opt out with
  `systemPromptFile`.
- **Explicit `systemPromptFile`** (top level or profile): unchanged, and a missing
  one still throws (`load.ts:380-382`).
- **`TENTACLE_SYSTEM_PROMPT`:** still wins (`resolve.ts:681`, `load.ts:482`).
- **Older binary, newer scaffold:** it reads the new text as an ordinary file.
- **A later default change** that forgets the former list: T1's literal pin fails
  and its comment says what to do.
- **Existing history:** a session built from messages keeps its stored system head
  (`packages/agent/src/session.ts:143-146`) until the agent is replaced
  (`session.ts:159-165`) or the context is reset. No migration.
- **User turns `shell` or `fs_read` off:** the rule still names it (accepted,
  decision 2). The tool is not run; a call gets "`<name>` is turned off for this
  session" (`agent.ts:1302-1303`).
- **Prompt cache:** one miss after upgrading; the text stays static, and the
  environment appendix still comes last.

### Tests

Red first, on the assertions. The tests write both prompt texts as **literals**
and do not import `FORMER_DEFAULT_SYSTEM_PROMPTS` (an import error is not red).
Config env: `{ HOME: dir, TENTACLE_NO_SKILLS: "1" }`, temp `configDir` and `cwd`.

**T1/T2, `packages/config/test/default-prompt.test.ts`:**

| # | Property | On old code |
|---|----------|-------------|
| 1 | `DEFAULT_SYSTEM_PROMPT` equals the full benched literal | red |
| 2 | Fresh config dir: `systemPrompt` and the written `PROMPT.md` equal it | red |
| 3 | `PROMPT.md` = old literal: `systemPrompt` is the new one, source `default`, file bytes unchanged | red |
| 4 | Same dir, `refreshSessionContext`: the new one | red |
| 5 | `PROMPT.md` = old literal + one line: kept verbatim, source `file` | guard |
| 6 | `systemPromptFile: "PROMPT.md"` with the old literal: kept, at load and refresh | guard |

Mutations for the guards (then revert): `includes` → a `startsWith` match fails 5;
dropping `!required` fails 6.

**T3, `packages/cli/test/default-tool-rules.test.ts`** (real `loadConfig` +
`buildAgent` with a recording model, the pattern of
`packages/cli/test/system-prompt-environment.test.ts:15-75`):

- Extract the `<rules>` block from the sent system head; the names matched by
  `/^- Use (\S+)/gm` equal `["shell", "fs_read"]`.
- Each is in the request's `tools` names (`packages/core/src/model.ts:288`) under
  the default config.
- The head contains `</rules>\n\n<cwd>`.

Red on old code (no block). Mutation: `"tools": { "enabled": { "shell": false } }`
in the test's config makes the offered-tools assertion fail.

### Validation

`bun test packages/config packages/cli/test/default-tool-rules.test.ts`, then
`bun run check`. A failure elsewhere from the longer prompt (e.g. a token count)
is to be examined and reported, not blindly re-pinned.

### Notes / debt

- Conditional rules for switched-off tools: not done (decision 2).
- The benched conditions did not include sub-agents, skills or AGENTS.md; native
  Windows was not part of the plan's verification.

## Execution

*— deepseek-v4.1-flash (tentacle), 2026-11-30*

**Load-bearing check, on `eeb0fc33` + the plan commit, before any edit:** the
Context Repro (`.tentacle/tmp/default-toolrules/repro.ts`) reproduced exactly —
`new install has <rules>: false`, `default bytes: 549`,
`existing install prompt source: file`. The assumption holds as cited:
`readPromptFile` is the only reader of the prompt file, called at start-up
(`load.ts:836`) and at a context reset (`load.ts:480`), and `resolve.ts:681`
picks env > file > constant (`pick`, `resolve.ts:436-448`).

**As built, in plan order**

1. `packages/config/src/defaults.ts:183-187` — the `<rules>` block appended to
   `DEFAULT_SYSTEM_PROMPT` exactly as benched (blank line, no final period on
   rule 1, one on rule 2, ending in one `\n`); constant now 671 bytes
   (549 + 122).
2. `packages/config/src/defaults.ts:189-207` — `FORMER_DEFAULT_SYSTEM_PROMPTS:
   readonly string[]`, one literal entry (the old text, written verbatim — not
   derived from the new constant), with the "append the text being replaced"
   comment.
3. `packages/config/src/load.ts:373-388` — `readPromptFile` maps an exact match
   of a former default to `undefined` when `required` is false; doc comment
   updated (exact match, never rewritten, explicit file always the user's). The
   scaffold at `load.ts:808` is unchanged. `FORMER_DEFAULT_SYSTEM_PROMPTS`
   imported at `load.ts:17`.
4. `packages/config/src/key-docs.ts:502` — `systemPromptFile.details` gained the
   sentence about an untouched earlier `PROMPT.md`.
5. Tests: `packages/config/test/default-prompt.test.ts` (the table's T1/T2 block,
   one case per row R1–R6, both texts as literals, no import of the former
   list) and
   `packages/cli/test/default-tool-rules.test.ts` (T3, real `loadConfig` +
   `buildAgent` with a recording model).
6. `changelog.d/default-toolrules.changed.md` — one bullet.

**Red before green.** On the unchanged code the new config test was `2 pass /
4 fail`: red on R1 (`toBe(BENCHED)`), R2 (fresh dir has no `<rules>`), R3 (the
old file sent verbatim, source `file`), R4 (same at refresh); the two guards
R5/R6 were green as designed. After step 3 all six were green.

**Drift from the Implementation (one, a test assertion I had added):** I first
also asserted `sources.systemPrompt === "default"` on R2 (a fresh config dir).
That is not what the plan asks and not what the code does: the scaffold writes
the *current* default into `PROMPT.md` before it is read, so a fresh install has
always reported source `file`. Only a *former* default maps to `default`. The
extra assertion was wrong, not the code; it was removed (R2 now asserts the
sent prompt and the written file, as the plan's table says).
`refreshSessionContext` is exercised in R4 and in guards R5/R6 (load **and**
reset), as the plan's table asks of rows 4 and 6.

**Mutation checks (each run, then reverted; all four killed the intended
assertion)**

- `<rules>` block deleted from the constant → T3 red on both assertions (`rule
  names` → `[]`, and `</rules>\n\n<cwd>` missing from the head).
- `includes(text)` → `some((f) => text.startsWith(f))` → R5 (guard: edited file
  kept) red.
- `!required && …` → `…` (drop `!required`) → R6 (guard: explicit
  `systemPromptFile` kept) red.
- T3's config set to `{"tools":{"enabled":{"shell":false}}}` → the offered-tools
  assertion red (`shell` no longer in `request.tools`, as decision 2 accepts).

**Post-change repro** (same script, extended): `new install has <rules>: true`,
`default bytes: 671`, `existing install prompt source: default`,
`existing install has <rules>: true`, `existing PROMPT.md bytes untouched: true`,
`edited install prompt source: file`.

**Verification run:** `bun test packages/config` → 538 pass / 0 fail;
`bun test packages/config/test/{default-prompt,key-docs,readme-config-table}.test.ts
packages/cli/test/{default-tool-rules,system-prompt-environment,explain,config-effective}.test.ts`
→ all pass. `bunx biome check` on the five changed files → clean. Narrow
`tsc -p packages/config` → clean. The config guide's table renders `summary`,
not `details`, so `docs:config` regeneration is not needed
(`key-docs.ts:1959-1981`). The full gate is the orchestrator's.

**Unverified here:** the whole-repo gate (`bun run check`), including the root
`tsc --noEmit`; no test outside `packages/config`/`packages/cli` hard-codes the
prompt text (`rg "capable, precise software engineering agent"` finds only
`defaults.ts` and the new test), so no other suite is expected to move.

## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; a different family from the DeepSeek executor)

**Verdict: APPROVE.** No HIGH or MEDIUM findings.

- **Gate:** `bun run typecheck` clean; `bun run lint` clean (2885 files); `bun run test`
  22240 pass / 5 skip (opt-in) / 0 fail; touched tests (`packages/config` + T3) 540 pass.
- **Premises:** `readPromptFile` is the only reader of the prompt file (start-up `load.ts:845`,
  reset `load.ts:489`): TRUE. `required` = `systemPromptFile !== undefined`, computed after the
  profile is folded in (`load.ts:818-844`), so a profile's file is also never reinterpreted: TRUE.
  The `FORMER` literal equals main's constant (the diff removes no line from it): TRUE.
- **Mutations (each reverted, `git status` clean afterwards):** dropping `!required` fails R6;
  a `startsWith` prefix match fails R5; a broken former literal fails R3 and R4. The tests are not vacuous.
- **Attacks that found nothing:** a profile-level `systemPromptFile`; a CRLF or edited file
  (kept, as intended); `TENTACLE_SYSTEM_PROMPT` still wins (`load.ts:491`, `resolve.ts:681`); the
  scaffold still writes the new text; no §7 invariant touched (no wire, persistence or trust path).
- **Executor:** followed the plan exactly, with literals in the tests as required. No drift.
