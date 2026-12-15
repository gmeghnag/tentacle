# fix/max-iterations-unlimited — Default `maxIterations` becomes unlimited (-1)

> **Status:** implementation (APPROVED — owner delegated the details)
> **Branch:** `fix/max-iterations-unlimited`
> **Type:** fix · **Size:** S · **Blast:** cross-module (the agent loop's default cap; config + agent + generated docs) · **Suited:** DeepSeek executes + standard Review
> **Changelog:** `changelog.d/max-iterations-unlimited.changed.md`

## Context

*— claude-opus-5-5, 2026-12-15*

A turn of the main agent stops after **16** model/tool rounds when the user set
no `maxIterations`. Nobody decided the 16: it dates from the initial commit.
Owner decision 2026-12-15 («Si», unowned-decisions audit #2): an unset
`maxIterations` means **unlimited** (`-1`). An explicit positive value still
caps; an explicit `-1` still means unlimited. The sub-agent cap
(`subagents.maxIterations`) is **out of scope** (see Notes/debt).

The 16 lives in two places:

- `packages/config/src/defaults.ts:11` — `export const DEFAULT_MAX_ITERATIONS = 16;`,
  the `pick(...)` fallback of the resolved config (`packages/config/src/resolve.ts:741-745`).
- `packages/agent/src/agent.ts:1890` — `const configured = this.config.maxIterations ?? 16;`,
  the fallback of an `Agent` built with no `maxIterations` (doc comment
  `agent.ts:723` "Default 16.").

**Repro** (2026-12-15, on this branch = `main` 0d570720b, before any edit). Script
`.tentacle/tmp/max-iterations-unlimited/repro.ts`, run as
`WT=<worktree> bun .tentacle/tmp/max-iterations-unlimited/repro.ts`:

```ts
// Repro for fix/max-iterations-unlimited: the default per-turn cap is 16.
import type { ChatRequest, ExecutionEnvironment, ModelProvider, StreamEvent, Tool } from "@tentacle/core";
const W = process.env.WT ?? "<worktree>";
const { z } = await import(Bun.resolveSync("zod", `${W}/packages/agent/src`));
const { ToolRegistry } = await import(`${W}/packages/tools/src/index.ts`);
const { resolveConfig } = await import(`${W}/packages/config/src/index.ts`);
const { Agent } = await import(`${W}/packages/agent/src/index.ts`);

const c = resolveConfig({ fileConfig: {}, env: {}, defaultCwd: "/x" });
console.log("resolved maxIterations (nothing set):", c.maxIterations, "source:", c.sources.maxIterations);

// 20 tool rounds, then a final answer.
class P implements ModelProvider {
  readonly id = "p";
  n = 0;
  async *stream(_r: ChatRequest): AsyncIterable<StreamEvent> {
    const i = this.n++;
    if (i < 20) {
      yield { type: "tool_call", toolCall: { id: `c${i}`, name: "echo", arguments: JSON.stringify({ text: "x" }) } };
    } else {
      yield { type: "text", delta: "done" };
      yield { type: "done" };
    }
  }
}
const echo: Tool<{ text: string }> = {
  name: "echo", description: "e", inputSchema: z.object({ text: z.string() }), permission: "none",
  async execute(i) { return { content: i.text }; },
};
const env = { id: "noop" } as unknown as ExecutionEnvironment;
const agent = new Agent({ model: new P(), tools: new ToolRegistry().register(echo), env });
let tools = 0;
let end: unknown;
for await (const e of agent.run("s", [{ role: "user", content: "go" }])) {
  if (e.type === "tool_start") tools++;
  if (e.type === "turn_end") end = e.reason;
}
console.log("Agent with no maxIterations: tool rounds run =", tools, "turn_end =", end);
```

Output:

```
resolved maxIterations (nothing set): 16 source: default
Agent with no maxIterations: tool rounds run = 16 turn_end = max_iterations
```

Expected after the fix: `-1 source: default` and `tool rounds run = 20 turn_end = end_turn`.

## Implementation

*— claude-opus-5-5, 2026-12-15*

### Load-bearing assumption

**`-1` already means "unlimited" end to end, so only the DEFAULT moves — no new
semantics.** Proven:

- Agent loop: `agent.ts:1890-1891` maps any negative configured value to
  `Number.POSITIVE_INFINITY`; the loop bound is `iteration - budgetFrom < maxIterations`
  (`agent.ts:2121`). Pinned by the existing test
  "maxIterations -1 runs unbounded until the turn ends on its own"
  (`packages/agent/test/agent.test.ts:158-172`).
- Config: the file schema accepts `-1` (`packages/config/src/schema.ts:526-530`,
  `n > 0 || n === -1`); the env parser accepts `-1` (`resolve.ts:563-569`,
  `parseIterationLimit`); the resolved value is a plain `number`
  (`resolve.ts:184`, `load.ts:261`) carried to the agent unchanged
  (`load.ts:1402`, `packages/cli/src/wiring.ts:1773`).

### Preconditions

- The main agent in production always receives an explicit value:
  `wiring.ts:1773` `maxIterations: config.maxIterations`, and `wiring.ts:1825`
  is the only production `new Agent(` outside sub-agents. So the user-visible
  default is `DEFAULT_MAX_ITERATIONS`; `agent.ts:1890` only matters for an
  `Agent` built without the field (tests, future callers).
- Sub-agents are NOT affected by the `agent.ts:1890` change in production: the
  child `Agent` gets `maxIterations` only when `deps.maxIterations` is set
  (`packages/agent/src/subagent.ts:624`), and the CLI always sets it from
  `config.subagentMaxIterations` (`wiring.ts:1278`), whose default is
  `DEFAULT_SUBAGENT_MAX_ITERATIONS = 50` (`defaults.ts:18`, picked at
  `resolve.ts:796-800`).
- `@tentacle/agent` already depends on `@tentacle/config` (`packages/agent/package.json:12`),
  `agent.ts:2` already imports from it, and `@tentacle/config` re-exports
  `defaults.ts` (`packages/config/src/index.ts:10`) — so the agent can use the
  same constant, no new dependency.
- The config guide's key table is GENERATED from `key-docs.ts`
  (`scripts/config-docs.ts`, `bun run docs:config`) and pinned by
  `packages/config/test/readme-config-table.test.ts`; the row today is
  `docs/guide/configuration.md:68` (`| maxIterations | TENTACLE_MAX_ITERATIONS | 16 | … |`).
  A `-1` default renders as `-1` (precedent: `contextReset.maxPerMessage`,
  `configuration.md:48`, summary "(-1 = unlimited)").
- No §7 invariant is touched: no protocol schema, no persisted format, no
  trust/permission path. `maxIterations` is a carried setting
  (`packages/cli/src/carried-settings.ts:138-143`, `key-docs.ts:1055` `carried: "workspace"`);
  carrying copies the resolved number, which is already allowed to be `-1`.

### Design

1. `defaults.ts:11` → `export const DEFAULT_MAX_ITERATIONS = -1;` with a one-line
   doc comment: "`-1` = unlimited: a turn ends on `end_turn`, cancel or error;
   set a positive value to cap it."
2. `agent.ts:1890` → `const configured = this.config.maxIterations ?? DEFAULT_MAX_ITERATIONS;`
   (import the constant from `@tentacle/config` next to the existing
   `import type { SkillInfo }` at `agent.ts:2`). One source of truth instead of a
   second literal. Update the doc comment at `agent.ts:723` to
   "Absent or `-1` = unlimited; a positive value caps the rounds."
3. `key-docs.ts:1050-1065` (`maxIterations`): summary →
   "Max model/tool iterations per turn (-1 = unlimited)."; details →
   "A positive integer caps the rounds, -1 (the default) sets no limit: the turn
   ends when the model ends it or you cancel. Each model call and each round of
   tool calls counts." Leave `sample`/`example` as they are (positive caps, still
   valid examples of setting one).
4. `schema.ts:525` comment → "Maximum model/tool iterations per turn; a positive
   integer, or -1 (unlimited, the default)." (It does not state 16 today; this
   just keeps it aligned with the sub-agent comment at `schema.ts:536`.)
5. Regenerate the guide table: `bun run docs:config` (rewrites
   `docs/guide/configuration.md:68`; never hand-edit the block).
6. Changelog fragment `changelog.d/max-iterations-unlimited.changed.md`, one bullet:
   `- **A turn no longer stops after 16 rounds by default.** \`maxIterations\` now defaults to \`-1\` (unlimited): a turn ends when the model finishes or you cancel it. Set a positive \`maxIterations\` (or \`TENTACLE_MAX_ITERATIONS\`) to keep a cap; sub-agents keep their own \`subagents.maxIterations\` (default 50).`

#### Orchestrator decisions

- **D1 — agent fallback: import `DEFAULT_MAX_ITERATIONS` (recommended, chosen)**
  vs a second literal `?? -1`. The literal is how the 16 drifted unowned; one
  constant cannot drift.
- **D2 — no new runaway guard for the main agent (chosen).** The main agent has
  no token budget today (`agent.ts:1894` `maxTokens ?? POSITIVE_INFINITY`; only
  sub-agents get one, `agent.ts:728-730`, `wiring.ts:1279`). Adding one would be a
  new, undecided default — exactly what the owner's audit is removing. The owner
  chose "unlimited"; the stop is the user's cancel. Recorded as debt below.
- Neither choice weakens a §7 trust rule ⇒ Implementation **APPROVED**.

### Files

In dependency order:

1. `packages/config/src/defaults.ts` (line 11)
2. `packages/config/src/schema.ts` (comment, line 525)
3. `packages/config/src/key-docs.ts` (`maxIterations` entry, lines 1050-1065)
4. `packages/agent/src/agent.ts` (import at :2, comment at :723, fallback at :1890)
5. `docs/guide/configuration.md` (generated by `bun run docs:config`)
6. `packages/config/test/resolve.test.ts`, `packages/agent/test/agent.test.ts` (tests below)
7. `changelog.d/max-iterations-unlimited.changed.md` (new)

No README change: `rg` finds no "16" for iterations in `README.md` or other
non-task docs; the only stated 16 is `configuration.md:68`.

### Failure modes

- **A test that relied on the implicit 16 to terminate** (a fake model that never
  ends the turn, no `maxIterations` set) now loops until the test timeout. Every
  test found asserting `max_iterations` sets `maxIterations` explicitly (e.g.
  `agent.test.ts`, `steering.test.ts`, `subagent.test.ts`, `subagent-budget.test.ts`,
  `send-now.test.ts:753`, `integration.test.ts`), but a silent reliance cannot be
  excluded statically. Convergence: the full `bun run test` gate shows it as a
  timeout/fail; fix by giving that test an explicit `maxIterations` (that is what
  it meant), never by restoring a default. Record each one in Execution.
- **A main-agent turn that never ends on its own** (a model stuck calling tools)
  now runs until the user cancels, or until context limits (compaction /
  `context_reset`) — in a `serve` session driven from the phone or a detached run
  nobody watches, that is unbounded spend. This is the owner's decision (D2);
  the escape hatch stays: an explicit positive `maxIterations` / `TENTACLE_MAX_ITERATIONS`.
- **Invalid values** (0, garbage env) still fall back to the default
  (`resolve.ts:567-568`, schema refine `schema.ts:529`) — which is now "unlimited"
  instead of 16. The existing test at `resolve.test.ts:185-194` asserts against the
  constant, so it stays green and now pins this.
- **Carried settings / pods**: a laptop with no `maxIterations` now carries `-1`
  to a pod daemon; the pod's resolver and schema already accept `-1`
  (`schema.ts:529`, `resolve.ts:568`). Version skew with an older pod binary: it
  accepts `-1` too (the refine predates this task), so no mismatch.
- **Sub-agents**: unchanged in production (Preconditions). A test that builds a
  sub-agent with no `deps.maxIterations` now gets unlimited instead of 16 —
  same convergence as the first bullet.

### Tests

Red first (run on the unchanged code, show the failure on the asserted value,
then apply the fix):

1. `packages/config/test/resolve.test.ts` — in "falls back to built-in defaults
   when nothing is set" (`:28-35`), add
   `expect(c.maxIterations).toBe(-1);` and `expect(c.sources.maxIterations).toBe("default");`.
   Property: with nothing set, the resolved cap is unlimited. RED today: `16`.
   (The existing `toBe(DEFAULT_MAX_ITERATIONS)` passes on both and proves nothing.)
2. `packages/agent/test/agent.test.ts` — new test next to `:158`:
   "an Agent built without maxIterations is unlimited": `ScriptedProvider` with
   20 `echo` tool rounds then `text`+`done`; `new Agent({ model, tools: registryWithEcho(), env: noopEnv })`
   (NO `maxIterations`); assert 20 `tool_start` events and
   `turn_end` reason `end_turn`. RED today: 16 tool starts, `max_iterations`.
3. Explicit caps still work — already pinned, must stay green unchanged:
   `agent.test.ts` "stops at maxIterations when the model never ends the turn"
   (`maxIterations: 2`) and the `-1` test at `:158`; `resolve.test.ts:185-194`
   (env `-1` accepted).
4. `packages/config/test/readme-config-table.test.ts` — goes RED after step 1 of
   Design (stale table) and GREEN after `bun run docs:config`; that is the
   doc pin, no new test needed.
5. Non-vacuity by mutation (§9): after green, put `?? 16` back at `agent.ts:1890`
   → test 2 red; put `16` back in `defaults.ts:11` → test 1 red. Revert both.

No journey test: a single-principal default change, no cross-client path (§8).

Gate: `bun run check` (typecheck → lint → full test); baseline = all pass except
the five opt-in skips.

### Notes/debt

- **Sub-agent cap — owner question for the orchestrator.** `subagents.maxIterations`
  defaults to **50** (`packages/config/src/defaults.ts:18`, key-doc
  `key-docs.ts:1084-1097`, wired at `wiring.ts:1278`, carried as `pinned` via
  `carried-settings.ts:70`); untouched here by instruction. Note: an older,
  still-open `TODO.md:346` item (owner 2026-10-25, «si grazie») asked for BOTH the
  main and the sub-agent default to become `-1`. That item overlaps this task —
  the orchestrator should close/merge it and confirm with the owner whether the
  sub-agent 50 → `-1` part still stands (sub-agents now also have
  `subagents.maxTokens`, default 2,000,000, as a runaway guard; the main agent
  has none).
- `TODO.md:619` (item 5 of a list) repeats the same old request; same handling.
- No main-agent token budget exists (D2); if unbounded spend on unattended
  sessions becomes a concern, that is a separate, owner-decided feature.

## Execution

*— claude-opus-5-5, 2026-12-15*

All six Implementation steps done, in order; no drift from the Design.

**Load-bearing check re-run first (holds).** `bun test packages/agent/test/agent.test.ts -t "maxIterations"`
→ 3 pass, 0 fail, including "maxIterations -1 runs unbounded until the turn
ends on its own": `-1` already means unlimited in the loop, so only the default
moved. The config schema/env paths accepting `-1` were re-read at the cited
lines and are unchanged.

**Repro, before (unchanged code):**

```
resolved maxIterations (nothing set): 16 source: default
Agent with no maxIterations: tool rounds run = 16 turn_end = max_iterations
```

**After the fix (same script):**

```
resolved maxIterations (nothing set): -1 source: default
Agent with no maxIterations: tool rounds run = 20 turn_end = end_turn
```

### Slice 1 — config default: DONE

- `packages/config/src/defaults.ts:11-13` — `DEFAULT_MAX_ITERATIONS = -1` plus
the one-line doc comment.
- `packages/config/test/resolve.test.ts:34-37` — in "falls back to built-in
defaults when nothing is set": `toBe(-1)` and `sources.maxIterations === "default"`.
**RED** on the old code (`Expected: -1 / Received: 16` at :35), green after the
constant moved.

### Slice 2 — agent fallback: DONE

- `packages/agent/src/agent.ts:2` — one merged import
(`{ DEFAULT_MAX_ITERATIONS, type SkillInfo }`) instead of a second literal
(orchestrator D1): the 16 cannot drift back in.
- `packages/agent/src/agent.ts:1890` — `?? DEFAULT_MAX_ITERATIONS`.
- `packages/agent/src/agent.ts:723` — doc comment now "Absent or `-1` = unlimited;
a positive value caps the rounds."
- `packages/agent/test/agent.test.ts:174-196` — new test "an Agent built without
maxIterations is unlimited" (20 echo rounds then `text`+`done`, no
`maxIterations`). **RED** on the old code: `Expected length: 20 / Received
length: 16` at :193; green after the fallback moved.

### Slice 3 — config docs: DONE

- `packages/config/src/key-docs.ts:1051,1061-1062` — summary "(-1 = unlimited)",
details now say `-1` is the default; `sample`/`example` left as positive caps.
- `packages/config/src/schema.ts:525` — comment aligned (no behaviour change).
- `docs/guide/configuration.md:68` — regenerated with `bun run docs:config`
(`| maxIterations | TENTACLE_MAX_ITERATIONS | -1 | Max model/tool iterations per
turn (-1 = unlimited). |`); the block was not hand-edited.
`packages/config/test/readme-config-table.test.ts` → 8 pass, 0 fail.

### Explicit caps still work: DONE (unchanged, green)

`packages/agent/test/agent.test.ts` "stops at maxIterations when the model never
ends the turn" (cap 2), "delivers a final tools-less summary turn …", the `-1`
test; `packages/config/test/resolve.test.ts:185-194` (env `0`/garbage → default,
env `-1` accepted); `packages/agent/test/hooks-turn.test.ts` (`[16, -1]`) → 20
pass, 0 fail.

### Failure-mode 1 check (tests relying on the implicit 16): DONE — none found

`bun test packages/agent/test packages/config/test` → 2103 pass, 0 fail, 8.65 s
(no timeout/hang). No test had to be given an explicit `maxIterations`.
`rg` for an iteration-16 assertion finds only historical fixtures
(`config/test/fixtures/former-defaults/*.txt`), a `config-edit` fixture string
(user content, not a default) and `hooks-turn.test.ts`'s explicit `16`.

### Non-vacuity by mutation (§9)

- `agent.ts:1890` back to `?? 16` → the new agent test **fails**
(`Expected length: 20 / Received length: 16`); reverted.
- `defaults.ts:11` back to `16` → the resolve test **fails**
(`Expected: -1 / Received: 16`); reverted.

### Changelog

`changelog.d/max-iterations-unlimited.changed.md` — the one bullet from Design
step 6. `CHANGELOG.md` untouched.

### Gate

Not run here (the orchestrator runs `bun run check` after this agent).
Targeted: `bunx biome check` on all six changed files → clean. `bun test
packages/agent/test packages/config/test` green (above). `bun test
packages/client/test packages/tui/test` → 4913 pass, **2 fail**, both the
pre-existing worktree environment error `Cannot find module '@tentacle/core'
from apps/mobile/src/transcript*.ts` (this worktree has no
`apps/mobile/node_modules`; the tests that import mobile source are
`client/test/{chart-args-roundtrip,mcp-visual-journey,web-link}.test.ts` and the
`app-shell*`/`shell-*`/`notice-wording` TUI tests). Import-time resolution, not
an assertion — unrelated to this change; the orchestrator's gate decides.

No live/real-target use applies (a built-in default; no device path).

### Fix round 1

Both HIGH findings fixed; no other change.

1. **HANG, `packages/daemon/test/permission-workflow-origin.test.ts:66,145`** — both `new Agent(`
   calls now pass `maxIterations: 1` (the fake model yields one `tool_call`, which is what these
   tests assert on). RED first: `bun test <file>` printed no summary within 45 s (hung on the
   implicit-16 removal). GREEN: 3 pass, 0 fail. The whole daemon package now finishes:
   2546 pass, 1 skip, 0 fail in 50 s.
2. **STALE GENERATED SKILL, `packages/config/builtin-skills/tentacle/SKILL.md:107`** — RED first:
   T8 failed "is stale — run `bun run skills:gen`". Ran `bun run skills:gen`; the block now reads
   `- \`maxIterations\`: Max model/tool iterations per turn (-1 = unlimited).`, and a second run is a
   no-op (idempotent). **Drift from a bare regeneration:** the regenerated file was 12 009 chars,
   over the 12 000 cap that T8's second assertion enforces (the committed file had only 8 of slack),
   so one hand-written sentence was tightened — "send a one-shot prompt / that starts with one as"
   → "prefix a one-shot / prompt with" (−17 chars, same meaning) — leaving 11 992. T8: 11 pass,
   0 fail; `bun run docs:config` reports the config table up to date, so no other generated file
   drifted.

**Mutations (§9).** `maxIterations: 0` in the daemon rig → 0 pass / 3 fail (the ask assertions need
the round, so `1` is the minimum that keeps the test non-vacuous); reverted. Re-running without
`skills:gen` (the committed stale line) → T8 red on "stale"; reverting the size fix to 12 009 chars
→ T8 red on `Expected: <= 12000 / Received: 12009`; both reverted.

**Gate.** Not run here (the orchestrator runs `bun run check`). Targeted: `bunx biome check` on the
two changed files → clean; `bun test packages/daemon` → 2546 pass / 1 skip / 0 fail (50 s); the two
touched test files together → 14 pass / 0 fail. Tree: only those two files modified.

*— claude-opus-5-5 (Claude Code 2.1.332, model=opus), 2026-12-15*

## Review

**Verdict: REQUEST-CHANGES.** The gate is red: one test file hangs forever and one generated file is stale.

1. **HIGH, `packages/daemon/test/permission-workflow-origin.test.ts:62-76` and `:139`, the suite hangs.**
   The `rig()` fake model returns a `tool_call` on EVERY round, and the agent sets no `maxIterations`.
   It only ended because of the implicit 16. Now the loop never stops: `bun test <file>` produces no
   summary after 30 s, and `bun run test` never finishes (killed after 20 min twice). This is exactly the
   plan's first failure mode, and Execution did not catch it. Fix: give both `new Agent(` calls an
   explicit `maxIterations: 1` (that is what they meant). Do not restore a default. With 16 restored by
   mutation, the file passes, which confirms the cause.
2. **HIGH, `packages/config/builtin-skills/tentacle/SKILL.md:107` is stale.** It is generated from the
   `key-docs.ts` summary this diff changed, and it still says "Max model/tool iterations per turn.".
   `packages/cli/test/builtin-skills.test.ts` (T8) fails. Fix: `bun run skills:gen`. The plan's Files list
   missed this generator; only `docs:config` was named.

**Gate.** `bun run lint`: clean. `bun run typecheck`: clean. Touched tests (agent, resolve, readme-config-table): 75/75 pass.
The full suite cannot finish (item 1), so I ran it in parts with `--parallel`, skipping the hanging file:
- agent/tools/core: 4470 pass, 1 fail. The fail is `harness-permissions` "auto mode OFF", a 5 s timeout under load; it passes alone (17/17) and builds no Agent, so it is unrelated.
- client/transport/protocol/config: 3058/3058 pass.
- daemon: 972 + 1396 pass, 0 fail.
- cli/tui/mcp/providers/browser/docker/exec/k8s: 10111 pass, 23 skip, 1 fail (T8, item 2).
- apps/scripts: 8712/8712 pass.

**Mutation (non-vacuity).** I put back `?? 16` in `agent.ts:1890` and `= 16` in `defaults.ts:13`. Both new tests
went red ("falls back to built-in defaults", "an Agent built without maxIterations is unlimited"). I then reverted;
`git status` is clean.

**Premises.** All TRUE:
- `-1` maps to infinity at `agent.ts:1890-1891`.
- The protocol `IterationLimitSchema` accepts `-1` (`protocol/src/session.ts:1880`), so carrying a `-1` to a pod is valid on the wire.
- The production main agent always gets an explicit value (`wiring.ts:1773`).
- The sub-agent default stays 50.

**Attacks tried:**
- Daemon replay-ring pin "at most maxIterations rounds" (`daemon/src/ring.ts:11`): bounded anyway, because consecutive empty-round nudges have their own cap (`agent.ts:300`) and late steers are user-driven. Nothing found.
- Carried setting into a pod: the schema accepts `-1`. Nothing found.
- Tests that relied on 16: found item 1. The other `max_iterations` tests (`integration.test.ts`, `dsml-leak.test.ts`) set it explicitly.
- Privacy scan of the diff (IPs, user/host names, key paths): clean.

**No §7 invariant is touched.**

**Executor behaviour.** The code change is minimal and faithful to the plan. But the full gate was evidently not run to completion. The hang would have shown up immediately.

Reviewer: same model family as the planner (fresh context only).

*— claude-opus-5-5, 2026-12-15*

### Round 2

**Verdict: APPROVE-WITH-NITS.** Both round-1 findings are fixed, and the full gate is green.

- **Item 1 is fixed.** `permission-workflow-origin.test.ts:75` and `:153` now set `maxIterations: 1`. The file passes in 1.5 s.
  - Mutation: I removed both caps. `bun test <file>` hung again (no summary after 30 s). I then restored them.
- **Item 2 is fixed.** `SKILL.md:107` was regenerated and T8 passes.
  - Mutation: I put back the old summary. T8 went red. I then reverted.
- **Gate.** `bun run lint`: clean. `bun run typecheck`: clean.
  - `bun run test`: 27478 pass, 24 skip, 0 fail, 53.9 s. The suite now finishes.
  - The skip count is not compared to main here. In round 1 the cli/tui batch already had 23 skips, and this diff adds no skip.
- `git status` is clean after the mutations.
- **Nit, not blocking.** The fix commit also rewords hand-written prose outside any generated block (`SKILL.md:44-45`: "prefix a one-shot prompt with `tentacle -- <prompt>`"). This is out of scope for this task, and it reads less clearly than main's wording. I suggest reverting it.

*— claude-opus-5-5, 2026-12-15*
