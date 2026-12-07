# fix/mcp-startup-timeout — per-server MCP startup timeout

> **Status:** implementation (APPROVED)
> **Branch:** `fix/mcp-startup-timeout`
> **Size:** S · **Blast:** cross-module · **Suited:** Sonnet plan/exec, standard in-context Review
> **Changelog:** `changelog.d/mcp-startup-timeout.added.md`

## Context

*— claude-opus-5-5, 2026-12-07*

The full parallel gate (`bun run test`) is red on every run on a loaded Mac
(EDR active): `packages/cli/test/oneshot-session.test.ts` «10: an MCP tool is
in the first request» fails at exactly 10.0 s. That is
`DEFAULT_CONNECT_TIMEOUT_MS = 10_000` (`packages/mcp/src/connect.ts:53`): the
test spawns a real stdio MCP server (`oneshot-session.test.ts:359`), and under
load the spawn + `initialize` exceeds 10 s. Run alone the test passes in ~3 s.
The test's own bun timeout is already 30 s (`oneshot-session.test.ts:371`); the
MCP connect budget is what trips.

The budget cannot be raised from config: both production callers pass no
options — `connectMcpServers(config.mcpServers)` at
`packages/cli/src/main.ts:3473` and `packages/cli/src/wiring.ts:1764`. The same
limit hurts real users with slow servers (`npx`-installed servers on a cold
cache). Owner approved 2026-12-07 («Ok»); goal: unblock the full gate (and the
v0.14.0 merges behind it).

**Repro:** full `bun run test` on the loaded Mac (2026-12-07): test «10» fails
at 10.0 s with the server's error `MCP server "echo" initialize timed out after
10000ms`, so `mcpServers.echo` is missing from the first request; `bun test
packages/cli/test/oneshot-session.test.ts` alone passes (~3 s). Not
reproducible on an idle machine by construction (it is load-dependent); the
executor's red is the unit test below, which reproduces the missing capability
deterministically.

## Implementation

*— claude-opus-5-5, 2026-12-07*

### Load-bearing assumption

The connect budget is one value, read once per `connectServer` call from
`options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS`
(`packages/mcp/src/connect.ts:107`), and that call already receives the
server's `spec` (`connect.ts:103-106`). So a per-server value read from `spec`
at that one line changes the budget for that server only, with no new
plumbing. Proven by reading: `timeout` is used only at `connect.ts:119`
(`initialize`) and `connect.ts:145` (`tools/list`).

### Preconditions

- The spec reaches `connectServer` unchanged from config: `connectMcpServers`
  passes each `[name, spec]` entry (`connect.ts:204-215`), and the supervisor
  calls `connect(name, spec, options)` for the first connect AND every respawn
  (`packages/mcp/src/supervisor.ts:197`, `:266`), so a respawn honours the
  per-server value too.
- Per-transport-agnostic fields already live on `McpServerSpecBase`
  (`packages/mcp/src/types.ts:11-14`, `readOnlyTools`) — the precedent to copy.
- Config schemas are `.strict()` per transport (`packages/config/src/schema.ts:226-251`),
  so a new key MUST be added to BOTH `McpStdioServerSchema` and
  `McpHttpServerSchema` or it is rejected. Positive-integer precedent:
  `z.number().int().positive().optional()` (`schema.ts:85`).
- Every schema path must have a `KEY_DOCS` entry and nothing else
  (`packages/config/test/key-docs.test.ts:59`, T1); the `mcpServers.*` entries
  sit at `packages/config/src/key-docs.ts:~1880-1905`; integer precedent
  `type: "integer"` (`key-docs.ts:272`). `docs/guide/configuration.md`'s table
  is generated (`bun run docs:config`, `package.json:23`) and pinned by
  `packages/config/test/readme-config-table.test.ts`.
- §7 trust: `mcpServers` is laptop/daemon-host config, `carried: "no"` like its
  siblings; a timeout only bounds how long we wait. No trust rule is touched.

### Design

- `McpServerSpecBase` gains `readonly startupTimeoutMs?: number` — the time
  budget, in ms, for each startup step of THIS server (`initialize`, then
  `tools/list`), exactly the semantics the default already has.
- `connect.ts:107` becomes
  `const timeout = spec.startupTimeoutMs ?? options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;`
  — the user's per-server value wins over the caller-wide option, and the
  default (10 s) is unchanged when neither is set.
- Config: `startupTimeoutMs: z.number().int().positive().optional()` on both
  strict server schemas; `KEY_DOCS["mcpServers.*.startupTimeoutMs"]` (leaf,
  `type: "integer"`, `scope: "both"`, `carried: "no"`, details: default 10000,
  applies per startup step, raise for slow `npx` servers; example `30000`).
  `tentacle config` learns it through `KEY_DOCS`/the schema (config-keys
  resolves `mcpServers.<name>.startupTimeoutMs` to the `*` node,
  `packages/config/src/config-keys.ts:8`).
- The flaky test sets `startupTimeoutMs: 30_000` on its `echo` server
  (`oneshot-session.test.ts:359`) — the same as its own bun timeout.

#### Orchestrator decisions

- **D1 — field location: on `McpServerSpecBase` (both transports).**
  Recommended and taken: an HTTP server behind a slow network needs it as much
  as a stdio one; mirrors `readOnlyTools`. (Alt: stdio only — rejected,
  asymmetric for no gain.)
- **D2 — precedence: spec > `options.timeoutMs` > default.** Taken: the user's
  explicit per-server setting must not be silently overridden by a caller-wide
  value (today only tests pass `timeoutMs`).
- **D3 — per step, not total.** Taken: keep the existing semantics (each of
  `initialize`/`tools/list` gets the full budget, and the legacy respawn's
  `initialize` too, `connect.ts:142`); the docs say «per startup step».
  Changing it to a total budget is out of scope.
- **D4 — no upper bound.** Taken: a user may set a large value deliberately;
  `connectMcpServers` already isolates and awaits servers in parallel
  (`connect.ts:203`), so a slow server delays startup by its own budget only.
- **D5 — changelog category `added`** (new user-visible config key).

No choice weakens an AGENTS §7 trust rule → **APPROVED** (owner delegated the
details, 2026-12-07).

### Files

1. `packages/mcp/src/types.ts` — `startupTimeoutMs?` on `McpServerSpecBase` (+ doc comment).
2. `packages/mcp/src/connect.ts` — line 107 precedence; update the
   `DEFAULT_CONNECT_TIMEOUT_MS` comment to name the override.
3. `packages/config/src/schema.ts` — the field on both server schemas.
4. `packages/config/src/key-docs.ts` — the `mcpServers.*.startupTimeoutMs` entry.
5. `docs/guide/configuration.md` — regenerated with `bun run docs:config` (never hand-edited).
6. `docs/guide/mcp.md` — one row in the key table (`:34-38`): `.startupTimeoutMs`.
7. `packages/cli/test/oneshot-session.test.ts` — `startupTimeoutMs: 30_000` at `:359`.
8. Tests (below). 9. `changelog.d/mcp-startup-timeout.added.md` — one bullet.

### Failure modes

- **Absent** → default 10 s, behaviour byte-identical to today (pinned below).
- **0 / negative / non-integer / string** → config load fails with a schema
  error naming the path (strict schema), never a silent default.
- **Huge value + hung server** → startup waits that long for that server only;
  other servers connect in parallel and are not delayed. User's explicit choice.
- **Respawn** (supervisor) → same spec, same budget (`supervisor.ts:197`).
- **Type drift** between the config schema's inferred type and `McpServers`:
  `main.ts:3473` passes config straight in, so `tsc` catches a mismatch.
- **Version skew / wire:** none — no protocol, persistence or pod path changes.

### Tests

All red before green (§9); run `bun test packages/mcp/test/connect.test.ts
packages/config/test/tool-execution.test.ts packages/config/test/key-docs.test.ts`.

- `packages/mcp/test/connect.test.ts` (reuse `silentTransport`/`okTransport`
  and the `createTransport` seam, cf. `:71-85`):
  1. **per-server value wins:** `{ slow: { command: "y", startupTimeoutMs: 30 } }`
     with `timeoutMs: 400`, silent transport → `errors.slow` contains
     `timed out after 30ms`. Red today (it says `400ms`; also a type error until
     the field exists — red counts only once it compiles, so add the field to
     the type first, then show the assertion red before the `connect.ts` line).
  2. **per-server is per server:** same call with a second silent server
     without the field → its error says `after 400ms` (caller-wide value
     still applies when the spec has none).
  3. **default untouched:** an absent field with no `timeoutMs` would need a
     10 s wait, too slow for a unit test; pin precedence with (2) and keep
     `DEFAULT_CONNECT_TIMEOUT_MS` unchanged in the diff (Review checks it).
- `packages/config/test/tool-execution.test.ts` (next to the `readOnlyTools`
  block, `:49`), or a new `describe` there: `startupTimeoutMs: 30000` accepted
  on stdio, http and a `type`-less (inferred) server; `0`, `-1`, `1.5`,
  `"30000"` rejected.
- `key-docs.test.ts` T1 and `readme-config-table.test.ts` go red until the
  `KEY_DOCS` entry and `bun run docs:config` land — that is their job.
- Gate: full `bun run check` green, with test «10» passing in the parallel run.

## Execution

*— claude-sonnet-5-5, 2026-12-07*

Load-bearing check re-run: `timeout` is read once at `connect.ts:111` (was 107) and used only for `initialize`/`tools/list`; holds. As built, in order:

1. `types.ts`: `startupTimeoutMs?` on `McpServerSpecBase`. Tests added; RED on the assertions (connect: `Received: ... timed out after 400ms`; config: accepted-case `Expected: true, Received: false`).
2. `connect.ts:111`: `spec.startupTimeoutMs ?? options.timeoutMs ?? DEFAULT`; comment at `:52-54`; `DEFAULT_CONNECT_TIMEOUT_MS` unchanged.
3. `schema.ts`: field on both strict schemas; `key-docs.ts`: `mcpServers.*.startupTimeoutMs`; `bun run docs:config` regenerated `configuration.md`; `docs/guide/mcp.md` row.
4. `oneshot-session.test.ts` test «10»: `startupTimeoutMs: 30_000`. Changelog fragment `changelog.d/mcp-startup-timeout.added.md`.

Tests (connect, tool-execution, key-docs, readme-config-table, oneshot-session): 72 pass, 0 fail. Biome on touched files clean.

**Mutation:** reverting the `connect.ts` line to `options.timeoutMs ?? DEFAULT` → connect test fails (8 pass / 1 fail); restored → 9 pass. No `protocol.json` change (no protocol schema touched). No drift. Whole-repo tsc here reports only pre-existing env errors (missing `@noble/hashes`, `BufferSource`, mobile deps); none in `packages/mcp|config|cli`. Full gate left to the orchestrator script.

## Review

*— claude-opus-5-5, 2026-12-07* (fresh context; the same model family wrote the plan, so blind spots it shares with the plan may have survived both)

**Verdict: APPROVE.** No HIGH or MEDIUM findings.

- **Gate (touched files):** connect, tool-execution, key-docs, readme-config-table and oneshot-session: 72 pass, 0 fail. `bun run lint` is clean (3248 files). `bun run typecheck` (all 4 tsc projects): 0 errors. I did not run the full parallel `bun run test`; that is left to the orchestrator's merge gate.
- **Mutation:** I reverted `connect.ts:111` to `options.timeoutMs ?? DEFAULT`, and the connect test failed (1 fail). After restoring the line, `git status` was clean.
- **Premises:** all TRUE.
  - `timeout` is read once and used only for `initialize` and `tools/list`.
  - The spec is passed through unchanged. `main.ts:3473`, `wiring.ts:1764` and `worker.ts:432` (`createMcpHub`) all pass `config.mcpServers` straight in, and the supervisor reuses the same spec when it respawns a server.
  - Both strict schemas carry the new field.
  - `DEFAULT_CONNECT_TIMEOUT_MS` is unchanged.
- **Attacks tried:**
  1. A field-copying normaliser that could drop the key: none found. `readOnlyTools` is read only from `spec`.
  2. A protocol or pod path for `mcpServers`: none, because `mcpServers` is never sent over the wire.
  3. Rejection of invalid values: `0`, `-1`, `1.5` and `"30000"` are rejected on stdio and http (pinned by tests).
  4. A huge value: one above 2^31−1 ms overflows the JS timer (unverified here; standard JS timer behaviour). The step would then time out at once with a misleading message. This is LOW: the only realistic exposure is a deliberate value of more than 24 days.
- **Privacy:** no IP address, user, host name or key path appears in the diff.
- **Executor:** followed the plan with no drift and recorded an honest mutation.
