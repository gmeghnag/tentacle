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

*— claude-opus-4-5, 2026-12-18*

**Repro (before, `.tentacle/tmp/pod-laptop-only-notice/repro.ts`).** `main(["bun","cli","run","--engine","docker","--image","x"])`
with a config holding a user `hook` and one `mcpServers` entry, `DOCKER_HOST` unreachable (the run fails at the engine,
after the diagnostics). stderr:

```
--- exit 1 ---
Creating tentacle-cc2d96d4 (image x) — workspace … (rw)…
Error · Couldn't start the container
```

No config line at all; same with an empty config. After the fix, same command:

```
--- exit 1 ---
Not applied in a pod session (the pod uses its own): hooks, mcpServers
Creating tentacle-da86b0d7 (image x) — …
```

and with an empty config the line is absent (both captured).

**Load-bearing check (`check.ts`, real `loadConfig`).** Empty config → user hooks 0 / `mcpServers` `[]` /
`promptIdentity === DEFAULT_SYSTEM_PROMPT` / 0 agent types. A user `hook` → one hook with NO `source`; an `mcpServers`
entry → its key; a custom `PROMPT.md` → identity ≠ default; `<configDir>/agents/scout.md` → `["scout"]`.
`mergePackageContributions` tags package hooks with `source` and namespaces package servers `p1-fs` — so the two
discriminators (`!("source" in hook)`, key not in `config.packages`' namespaced set) hold against the real merge
(`HookSpecSchema` is `.strict()`, so no user hook can carry `source`).

**Red first.** The test file ran against a stub module returning `null`/all-false: 7 of 10 failed on the assertions
(line contents, flags, and the `main` stderr line), not on imports.

**As built.** `packages/cli/src/pod-laptop-only.ts` (new): `podLaptopOnlyNotice(flags)` (pure, fixed order
`hooks, mcpServers, PROMPT.md, agents/`, `null` for none) and `laptopOnlyFlags(config)` (`main.ts:2029-2032` calls
them in the `run`/`attach` else-branch, right after the packages line, through the existing
`err(say.info("config.diagnostic", …))` pre-Ink channel — once per process start).

**Drift.** (a) MCP servers carry no per-key package tag in `config.mcpServers`, so the flag uses the plan's stated
fallback: a key is the packages' iff it is one of `config.packages`' `<pkg>-<server>` names. Consequence: a user
server deliberately named like a package's namespaced key is not counted — a missed notice, never a false claim.
(b) The boundary test uses `main` with an unreachable docker socket (the `main.test.ts` pattern) instead of a "fake
engine seam": `main` builds no such seam. (c) `laptopOnlyFlags` is the adapter's name.

**Mutations (reverted).** `if (laptopOnly !== null) err(…)` → `void laptopOnly`: boundary test fails (9 pass / 1 fail).
`hooks: config.hooks.length > 0` (ignore the `source` tag): the package-only and mixed hook/MCP adapter tests fail
(8 pass / 2 fail).

**Tests run.** `packages/cli/test/pod-laptop-only.test.ts` 10 pass; `main.test.ts` 141 pass; `output-streams.test.ts`
22 pass; `profile-flag.test.ts` 9 pass; `bunx biome check` on the three changed files clean. Full gate left to the
orchestrator.

**Live use.** Not reachable from the executor's environment (no engine to start a real pod/container): the real
`tentacle run` use is the owner's — put one `hooks` entry in `config.jsonc`, run `tentacle run`; the line must appear
once before the workload starts, and not at all with an empty config.

## Review

*— claude-opus-5-5, 2026-12-18* (fresh context)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate: `pod-laptop-only.test.ts` 10 pass / 0 fail; lint clean; typecheck clean.
- Mutation: wiring disabled in `main.ts` → boundary test fails; `source` filter removed → 2 adapter tests fail. Both reverted, tree clean.
- Premises: package hooks carry `source` (`config/src/packages.ts:49`), package servers are namespaced `<pkg>-<server>` (`:291`). TRUE.
- Attacks: leak of value/path in the line (none, fixed words); project hooks (not in `config.hooks`); run/attach-only branch (daemon untouched). Nothing found.
- Low: a user server whose key equals `<pkg>-<server>` is not listed (false negative only).
- Privacy: no owner IP, name, host or key path in the diff.
