# feat/pod-laptop-only-notice — One line: which of the laptop's setup does not apply in a pod

> **Status:** implementation (APPROVED, owner delegated the details)
> **Branch:** `feat/pod-laptop-only-notice`
> **Type:** feat · **Size:** S · **Blast:** contained · **Suited:** a weaker model executes; standard in-context Review
> **Changelog:** `changelog.d/pod-laptop-only-notice.added.md`

## Context

*— claude-sonnet-5-5, 2026-12-18*

When a session runs in a pod or container (`run`/`attach`), the pod daemon reads ITS OWN config
(`docs/container-config-sources.md` §2, "Pod daemon"). Since `feat/config-carry` the laptop carries
a fixed table of keys per session (`packages/cli/src/carried-settings.ts:44`, `CARRIED`).
Four things the user may have configured on the laptop are not in that table, so they silently
do nothing in the pod (`container-config-sources.md` §3 points 1 and 3, which names this task as
the follow-up): user `hooks`, `mcpServers`, `PROMPT.md` (the system-prompt identity), `agents/`.
Today the only notice is the packages line (`packages/cli/src/main.ts:2016-2025`).

**Need still exists (checked on this branch = main):**
- `CARRIED` keys (`carried-settings.ts:45-260`) hold `loadAgentsMd`, `loadSkills`, context, tools,
  subagent settings; none for `hooks`, `mcpServers`, `systemPrompt`/identity, or agent types.
  The only recompose (`carried-settings.ts:~375-398`) touches `agentsMdEnabled`/`skillsEnabled`, with
  `next.promptIdentity` left as the pod's.
- Agent types load from the pod's own configDir (`wiring.ts:177-200`); in `run`/`attach` the laptop
  block that reports them is skipped (`main.ts:1990`).
- The `else` at `main.ts:2016` (mode `run`/`attach`) prints only the packages count. No test pins it
  (`rg "not loaded in a pod"` finds `main.ts` only).

Not out of date: project hooks (`.agents/hooks.json`) ARE found by the pod in its own workspace
and trust is asked on the laptop (`container-config-sources.md:35`, `:167-176`), so they are NOT
listed. Packages stay on their existing line.

**Repro:** `tentacle run` (any engine) with `hooks` or `mcpServers` in `config.jsonc` → the only
config line is the packages one, or nothing. (Executor: capture the actual stderr in Execution.)

## Implementation

*— claude-sonnet-5-5, 2026-12-18*

#### Orchestrator decisions

Picked (recommended): **one extra `config.diagnostic` info line, next to the packages line, naming
only the categories configured AND not carried; silent when none.** Alternatives not taken: merging
into the packages line (loses "say nothing when empty" per item); a per-item count (more words, no
use). No change to what is carried (out of scope), so no §7 trust rule is touched: the line prints
fixed words only, never a value, secret or path.

### Load-bearing assumption

The notice must say "configured" only if the laptop really has it, else it is a false line.
Basis: the laptop config exposes `hooks` (`load.ts:447`), `mcpServers` (`load.ts:449`, a record,
`resolve.ts:392`), `promptIdentity` (`load.ts:316`, from `PROMPT.md`/`systemPromptFile`/env,
`resolve.ts:791`; default is `DEFAULT_SYSTEM_PROMPT`, `defaults.ts:205`), `packageAgentDirs`/`configDir`
for `agents/` (`wiring.ts:177`). The executor MUST first show, per item, that "configured" is
detected without false positives (see Failure modes).

### Preconditions

- `else` of `if (mode !== "run" && mode !== "attach")` runs exactly for run/attach (`main.ts:1990`,
  `2016`); `daemon` (host) is not a pod and is untouched.
- Not carried: `CARRIED` table above; `session/open.settings` is the only carry channel
  (`container-config-sources.md:67`).
- `err(say.info("config.diagnostic", …))` is the established pre-Ink channel (`main.ts:2019-2023`), so
  AGENTS §7 "never write raw while Ink owns it" holds (runs before the TUI mounts).

### Design

New pure module `packages/cli/src/pod-laptop-only.ts` (pattern: `attach-notice.ts`):
`podLaptopOnlyNotice(input: { hooks: boolean; mcpServers: boolean; prompt: boolean; agents: boolean }): string | null`
→ `null` when all false, else
`"Not applied in a pod session (the pod uses its own): hooks, mcpServers, PROMPT.md, agents/"` listing only
the true ones, in that fixed order. A small adapter in the same module derives the flags from
`TentacleConfig`:
- `hooks`: any entry of `config.hooks` WITHOUT a package `source` tag (package hooks are the packages line's);
- `mcpServers`: any key of `config.mcpServers` not contributed by a package (same rule; executor
  verifies at `load.ts:1371` how contributions merge — if untaggable, derive from the file config instead);
- `prompt`: `config.promptIdentity !== DEFAULT_SYSTEM_PROMPT`;
- `agents`: `loadUserAgentTypes(config.configDir).types.length > 0` (user dir only, no package dirs).

`main.ts` else-branch: after the packages `if`, one `const line = podLaptopOnlyNotice(...)` and
`if (line) err(say.info("config.diagnostic", line))`. Once per process start by construction (not per session).

### Files

1. `packages/cli/src/pod-laptop-only.ts` (new)
2. `packages/cli/src/main.ts` (≈ +6 lines at `:2016-2025`)
3. `packages/cli/test/pod-laptop-only.test.ts` (new)
4. `changelog.d/pod-laptop-only-notice.added.md` — `- **The laptop says which of its setup a pod session does not use.** …`
5. `docs/container-config-sources.md`: mark §3 points 1/3 "notice: done" (Markdown rides this branch).

### Failure modes

- Nothing configured → `null`, no line (tested).
- Only package-contributed hooks/MCP → no false item (packages line already speaks).
- Project hooks → never listed (the pod finds its own, trust on the laptop).
- Malformed/unreadable `agents/` → `loadUserAgentTypes` skips it; not counted ⇒ no false claim.
- `PROMPT.md` set to text equal to the default → treated as not configured (harmless).
- Order/wording stable; no value, path or count printed (no secrets, no new paths).
- `daemon`/local modes: branch not reached ⇒ unchanged.

### Tests

`packages/cli/test/pod-laptop-only.test.ts`, written RED first (module missing, then wrong output):
1. all false → `null`; 2. each single flag → line names only it; 3. all true → fixed order and exact string;
4. adapter: a config with a user hook / mcp server / custom `promptIdentity` / one `agents/x.md` in a
   temp configDir → the flags; default config → `null`; package-only hook → `hooks` false;
5. boundary: run `main` in `run` mode with the existing fake engine seam (as `config-run.test.ts`/`attach-run.test.ts`
   do) and assert the stderr line appears once and not at all with an empty config. Mutation: drop the
   `if (line)` wiring ⇒ test 5 fails.

No journey test: one principal (the laptop terminal), no wire change.

## Execution

*— (executor)*

## Review

*— (reviewer)*
