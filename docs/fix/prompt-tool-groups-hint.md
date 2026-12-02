# fix/prompt-tool-groups-hint — tell the model which optional tool groups are on

> **Status:** implementation APPROVED (orchestrator decisions delegated by the owner) · execution next
> **Branch:** `fix/prompt-tool-groups-hint`
> **Size:** S · **Blast:** contained (one request-only line in the system head; no protocol, persistence or wire change) · **Suited:** a weaker model executes, standard Review
> **Changelog:** `changelog.d/prompt-tool-groups-hint.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-02*

Owner, night of 01/12: a local Qwen session had the `browser` group ON
(`/tools` showed it) yet answered «I don't have browser_open/browser_tabs» and
went looking for MCP config files. Asked to «call browser_tabs» it worked at
once. The tools WERE in the request's tool list; the model just did not connect
them to «built in». Cause: nothing in the prompt names an optional group, and
weak models under-use a tool list for groups that are off by default.

**Repro** (to run by the executor, `.tentacle/tmp/prompt-tool-groups-hint/`):
build an `Agent` with `browser_*` tools registered and enabled, send one turn
with a fake model, print the system message of the request. Observed expectation
today: no mention of `browser_` anywhere in it (the red test below is this repro).

**Prior art:** `docs/feat/default-toolrules.md` (static rules in the default
prompt) and `docs/feat/system-prompt-cwd.md` (the request-only environment block).
A static line cannot work here: the group changes mid-session, so the line must
be recomputed per request, like the skills catalog and remote agents.

## Implementation

*— claude-sonnet-5-5, 2026-12-02*

**Status: APPROVED** (details delegated by the owner; no §7 trust rule is weakened:
the line is request-only text, grants no permission, and every call still goes
through the same classifier/broker).

#### Orchestrator decisions

1. **Where:** the per-request projection, not the stored `DEFAULT_SYSTEM_PROMPT`
   constant. Recommended: a pure `renderToolGroupsHint` appended to the environment
   block in `Agent.projectedHistory`. Rejected: a static line in the constant (cannot
   follow a toggle; would also need a `FORMER_DEFAULT_SYSTEM_PROMPTS` entry and
   miss installs whose `PROMPT.md` is on disk).
2. **Which prompts:** every identity (default or a custom `PROMPT.md`), since it is a
   fact about the session like `<cwd>`; **gated by the same switch**, i.e. only when
   `config.environment` is defined (`systemPromptEnvironment: false` opts out).
3. **Which groups:** the default-off groups, `browser` and `desktop` (the members of
   `isDefaultOffTool`, `packages/core/src/tool-groups.ts:75-77`). Others are on by
   default and the model sees them used; no line.
4. **"On":** the member is REGISTERED in the agent's registry and NOT in
   `caps.disabledTools`. The line lists exactly those members (a partly-on group
   lists the on ones; none on → no line for that group). A host that did not register
   the group (pod daemon, desktop helper not `ok`) → no line.
5. **Wording:** one line per group, e.g.
   `Browser tools are on (built in, not MCP): browser_tabs, browser_open, browser_read, …`
   and `Desktop tools are on (built in, not MCP): desktop_windows, …`. Label =
   capitalised group name. No other text.

### Load-bearing assumption

The request's system head is rebuilt from the CURRENT capabilities on every request,
so a toggle shows on the next turn without any new plumbing. Proven:
`projectedHistory(messages, caps)` builds the head from `caps`
(`packages/agent/src/agent.ts:1190-1203`) and is reached by `requestHistory`
(`agent.ts:1217`) at each call site with `this.capabilities()` (e.g. `agent.ts:2169`,
`1155`); the stored history is never touched (doc comment `agent.ts:1182-1189`).

### Preconditions

- Group table is the one truth: `TOOL_GROUPS.browser` / `.desktop`
  (`packages/core/src/tool-groups.ts:26-62`); default-off notion `isDefaultOffTool`
  (`tool-groups.ts:75-77`). The test pins names to this table.
- Off tools stay REGISTERED and are filtered per request by `caps.disabledTools`
  (`capabilities.ts:52-54`, `153-160`; defaults merged in `wiring.ts:1569-1575`), so
  `config.tools.get(name)` (`agent.ts:1173`) tells registered, `isToolDisabled` tells on.
- Block is request-only and cache-stable per state: `environment-prompt.ts:1-8`;
  `withEnvironment` leaves bytes identical for an empty block (`environment-prompt.ts:98-100`).
  The line changes bytes only when a switch flips (like the skills catalog), so the
  provider prompt cache holds otherwise.
- `@tentacle/agent` already depends on `@tentacle/core` (imports at `capabilities.ts:22-26`).

### Design

- New pure module `packages/agent/src/tool-groups-hint.ts`:
  `renderToolGroupsHint(isRegistered: (n: string) => boolean, caps: SessionCapabilities): string`
  — for each of `["browser","desktop"]` (a const exported from core, next to
  `isDefaultOffTool`, so there is ONE list: `DEFAULT_OFF_GROUPS`), members from
  `TOOL_GROUPS[g]` filtered by `isRegistered(n) && !isToolDisabled(n, caps)`; empty →
  skip; join lines with `\n`; `""` when none. Table order kept.
- `Agent.projectedHistory`: `block = [spawnBlock, hint].filter(nonEmpty).join("\n")`,
  hint only when `config.environment !== undefined`. Everything else unchanged.
- No protocol, TUI or persistence change; mobile/daemon unaffected.

### Files

1. `packages/core/src/tool-groups.ts` — export `DEFAULT_OFF_GROUPS` (`["browser","desktop"]`),
   and make `isDefaultOffTool` use it (one list).
2. `packages/agent/src/tool-groups-hint.ts` — new, pure.
3. `packages/agent/src/agent.ts` (~1197-1201) — append the hint.
4. `packages/agent/test/tool-groups-hint.test.ts` — new.
5. `changelog.d/prompt-tool-groups-hint.fixed.md`.

### Failure modes

- Group not registered (pod, helper not ok): no line (decision 4).
- Mid-session toggle off→on / on→off: next request recomputes from `caps`; the stored
  head is not changed, so a `session/set_capability` needs no resync.
- Partly-on group (single `browser_tabs` on): lists only that tool.
- Sub-agent: has its own registry/caps; hint reflects what IT has, never the parent's.
- `systemPromptEnvironment: false` or no system head: nothing (documented opt-out).
- Tool rename: tests derive names from `TOOL_GROUPS`, so a rename updates the line and a
  group/registration mismatch fails the registered-names test.
- Prompt injection: only static names from the table, never user/MCP text.

### Tests

`packages/agent/test/tool-groups-hint.test.ts` (fake model + `ToolRegistry`, pattern of
`environment-prompt-loop.test.ts:73-97`); each RED on current code, on the assertion:

1. Pure: with all browser members registered and none disabled the output contains one
   line starting `Browser tools are on` and every name of `TOOL_GROUPS.browser`; same for
   desktop; both → two lines.
2. Pure: group off (all members in `disabledTools`) or not registered → `""`; partly on →
   only the on names.
3. Agent loop: request 1 (browser on) system head contains the line; apply a capability
   toggle off → request 2 has no `browser_` text; toggle on → line is back (iff + update).
4. Names match registration: the registered real `builtinTools`/browser tool names equal
   `TOOL_GROUPS.browser` (fails if a tool is renamed in `packages/tools/src/browser.ts` but
   not in the table, or vice versa).
5. `environment` undefined → no line; stored history's system message unchanged (copy only).
6. Non-vacuity by mutation: make the renderer return `""`; tests 1 and 3 fail; revert.

## Execution

*— claude-sonnet-5-5, 2026-12-02*

Load-bearing check re-run: `projectedHistory` builds the head from `caps` per request
(`agent.ts` projectedHistory, reached via `requestHistory`) — holds.

As built, in order:
1. `packages/core/src/tool-groups.ts`: `DEFAULT_OFF_GROUPS` exported; `isDefaultOffTool` uses it.
2. `packages/agent/src/tool-groups-hint.ts`: pure `renderToolGroupsHint(isRegistered, caps)`.
   Wording `<Group> tools are on (built in, not MCP): a, b, …`.
3. `packages/agent/src/agent.ts` `projectedHistory`: `[base, hint]` joined by `\n` into
   `withEnvironment`; hint only when `config.environment !== undefined`; registered =
   `config.tools.get(name) !== undefined`.
4. `packages/agent/test/tool-groups-hint.test.ts` (6 tests: plan tests 1, 2, 3, 4, 5, plus 5b
   stored head never holds the line).
5. `changelog.d/prompt-tool-groups-hint.fixed.md`.

RED first (renderer stub returning `""`): tests 1, 2, 3 and 5b failed on their assertions
(`Expected to contain "browser_tabs"`, `Received ""`; head had only the cwd/platform block).
GREEN after implementing; `environment-prompt-loop` and `environment-prompt` tests still pass (48 pass).

Mutations: (a) renderer returns `""` → 1, 2, 3, 5b fail (the red run above). (b) drop the
`environment === undefined` gate → test 5 fails; reverted, 6 pass.

Drift: none. Test 6 of the plan is the mutation record above, not a test file.
Biome clean on the touched files. Full gate left to the script.

## Review

*— (empty until reviewed)*

### Review round 1

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

Gate: touched files + core: 1548 pass / 0 fail; lint clean; typecheck clean. (Full `bun run check` not re-run.)
Mutation: renderer returns `""` → tests 1, 2, 3, 5b fail; reverted, tree clean.
Premises: `projectedHistory` rebuilds the head per request from caps; registry `get` + `isToolDisabled` give registered/on; `withEnvironment` is byte-identical for an empty block — TRUE.
Attacks: (1) `environment` undefined → no hint, stored head untouched (test 5) — holds. (2) Toggle off/on → bytes return to the original (test 3) — holds. (3) Spawn-disabled `localEnvironmentBlock` + hint join — holds. (4) Injection: names come only from the static table — holds.
Nit (low): test 4 pins the browser names only; desktop names are not compared with `DESKTOP_TOOL_NAMES`.

*— claude-opus-5-5, 2026-12-02*
