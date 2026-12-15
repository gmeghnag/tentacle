# feat/acp-subagents — Sub-agents as ACP sessions (v2d)

> **Status:** implementation (APPROVED, owner delegated 2026-12-15)
> **Branch:** `feat/acp-subagents`
> **Size:** S · **Blast:** contained · **Suited:** DeepSeek executes · standard Review (Sonnet)
> **Changelog:** `changelog.d/acp-subagents.added.md`

## Context

*— claude-sonnet-5-5, 2026-12-15*

Slice v2d of the approved ACP adapter (`docs/eval/acp-adapter.md`: Option B, phasing row v2d, F-list, D1–D5 = the recommendations; owner 2026-12-15 «completiamo anche il lavoro su acp v1 e acp v2»). The eval is not edited here.

Today `tentacle acp` shows a sub-agent (`agent_task`) as one tool call whose child progress rides as text updates on the parent call: `subagent_tool` → `tool_call_update` with the label, `subagent_end` → a summary line (`cli/src/acp-map.ts:469-492`; its own comment says "v2d: no `subagent_update`"). `subagent_start` and `subagent_usage` map to nothing (`:521-522`). ACP v1 stable now has a child-session model: `subagent_update` (`SubagentUpdate`, sdk `types.gen.d.ts:3243`), a tool-call content `{type:"session", sessionId}` (`:226`, `SessionReference` `:575`), and the client capability `subagents` (`:3500`). The spec: the agent announces the child with `subagent_update` before any traffic that names it, sends only to a client that declared `subagents`, then sends the child's updates under the child's `sessionId` (bindings.d.ts:455-462).

This slice: when the client declared `subagents`, draw each sub-agent as an ACP child session; otherwise the v1 behaviour, byte for byte.

**Spike B (`zed-capture.jsonl`) does not exist** (`.tentacle/tmp/acp-adapter/`). Everything Zed-dependent is built from the eval's defaults and is **unverified in Zed**: whether Zed declares `subagents`, whether it renders the `session` content, and how it routes an ask. Scenarios `parent` / `subagent` of Spike B decide that.

**Repro** (feature missing; executor re-runs on current `main` from `.tentacle/tmp/acp-subagents/repro.ts`):

```ts
import { eventToUpdates, newMapState } from "../../worktrees/acp-subagents/packages/cli/src/acp-map.ts";
const s = newMapState(false);
for (const e of [
  { type: "tool_start", id: "c1", name: "agent_task", arguments: {} },
  { type: "subagent_start", id: "c1", agentType: "explore", description: "find x" },
  { type: "subagent_tool", id: "c1", label: "fs_read a.ts" },
  { type: "subagent_end", id: "c1", toolUses: 1, stopReason: "end_turn" },
] as const) console.log(e.type, JSON.stringify(eventToUpdates(e as never, s).map((u) => u.sessionUpdate)));
```

Expected today: `subagent_start []`, `subagent_tool ["tool_call_update"]`, `subagent_end ["tool_call_update"]` — no `subagent_update`, no `session` content, no child session id anywhere.

## Implementation

*— claude-sonnet-5-5, 2026-12-15*

### Load-bearing assumption

**The agent events already carry everything the ACP child needs, so the change is a pure mapping with no daemon, protocol or agent change.** `subagent_start{id,agentType,description,modelId?}`, `subagent_tool{id,label}`, `subagent_end{id,toolUses,stopReason,agentId?}` and `background_exit{jobId,agent?{stopReason}}` are in `AgentEvent` (`agent/src/agent.ts:598-640`), keyed by the parent `agent_task` tool-call id; a child that moved to the background ends its call with `agentId` = the `sa-N`, and its later exit arrives as `background_exit{jobId: sa-N}` (`agent.ts:619-632`). Both pumps (own turn `acp.ts:~585-600`, another client's turn `:379-388`) already route every event through `eventToUpdates(event, session.state)`, and `MapState` is per-session with the connection-level capability flag already threaded (`acp-map.ts:49-64`, `acp.ts:424,626`). Nothing from a child's inside (its tool arguments, its text) is on the event stream — only the label — so the child session is a **progress view**, not a transcript. That is stated to the user (below), not hidden.

### Preconditions

- Capability gate mirrors `noticesAdvertised` (`acp-map.ts:168-171`, called at `acp.ts:626` in the `initialize` handler, which runs before any session exists): `subagentsAdvertised(caps) = caps?.subagents != null`.
- Permission asks stay on the **parent** session: the daemon's ask for a child carries `sessionId` = the parent uid, `toolCallId` = the parent `agent_task` call, `origin:"subagent"`, `agent{…}` (`core/src/permission.ts:378-401`; routed by `sessionOf(options.sessionId)`, `acp.ts:245-283`; the announce wait `awaitAnnounce` keys on the `agent_task` call, which `tool_start` has announced). So no router, broker or `PermissionRequestOptions` change: the single-broker invariant (§7) and the "gated on the laptop" rule are untouched — this slice cannot create or weaken an approval, it only changes how progress is drawn.
- A synthetic child id never reaches a daemon table: `sessions.get(childId)` is `undefined` (`acp.ts:466,552`), so a client `prompt`/`resume` of it is the existing `-32602 unknown session` (`acp.ts:466-468`), and `session/cancel` of it is a no-op (`acp.ts:635`, optional chaining).

### Design

Pure module work in `acp-map.ts` (logic stays out of `acp.ts`, §7):

1. `subagentsAdvertised(caps)`; `newMapState(notices, contextWindow?, subagents = false)` — default keeps every existing caller and test unchanged. `MapState` gains `subagents: boolean` and `children: Map<callId, Child>` (`Child = {sessionId, background?: agentId, open: boolean}`) plus `byAgentId: Map<sa-N, callId>`.
2. Child id: `` `${parentUid}.sa.${callId}` `` — deterministic, cannot equal a tentacle uid (uids have no `.sa.`; assert in a test against the uid format), never sent to the daemon.
3. `eventToUpdates` keeps returning the **parent's** updates. With `state.subagents === false` the `subagent_*` cases are exactly today's (diff-tested). With it `true`:
   - `subagent_start` → parent `subagent_update{sessionId: child, title: untrustedText(agentType), description: untrustedText(description), state:{state:"running"}}` then parent `tool_call_update{toolCallId: id, content:[{type:"session", sessionId: child}]}` (the `session` content is only ever sent to a declared client). `capabilities` is omitted: the client gets no cancel/mutation on a child (we cannot honour one — F-list "child mutations").
   - `subagent_tool` → no text spam on the parent (the label goes to the child, below); the parent call still turns `in_progress` (unchanged status update, no content).
   - `subagent_end` → parent `subagent_update{state: idle + stopReason}`; the existing summary line stays on the parent call so nothing the user sees today disappears. If `agentId` is set the child moved to the background: state stays `running`, `byAgentId.set(agentId, id)`, and the parent call ends with the existing line.
   - `background_exit` with `agent` for a known `byAgentId` → parent `subagent_update{state: idle + stopReason}`, and the existing out-of-turn line is kept (F12 rule, never dropped).
4. New pure `childUpdates(event, state): {sessionId, update}[]` — updates addressed to a **child** session: `subagent_tool` → `agent_message_chunk{text: untrustedText(label)+"\n"}` under the child's id; `subagent_end` → the same summary line. The caller sends the parent list first, then the child list, so `subagent_update` always precedes child traffic (spec MUST). `agent_message_chunk` rather than an invented tool_call: we only know a label, never a call id, status or result.
5. Stop reason map `childStopReason(string)`: `end_turn`→`end_turn`, `cancelled`→`cancelled`, `max_iterations`→`max_turn_requests`, `max_token_budget`→`max_tokens`, `error`→`{stopReason:"error"}` (no error body: the child's error text is not on the event), anything else → passed through as the spec's "unrecognized" string via `untrustedText`.
6. `settleChildren(state, stop)`: at the turn's end (`acp.ts:~612`, next to `session.turn = undefined`, and when the foreign pump ends) every child still `open` and not background gets `subagent_update idle` with the turn's stop reason — a cancelled turn or a stream cut without `subagent_end` never leaves a "running" child on screen.
7. `acp.ts`: both pump loops (`:385`, `:594`) call `childUpdates` after the parent list and `notify(childSessionId, update)`; `initialize` sets `subagents` next to `notices`; `newMapState(notices, window, subagents)` at `:424` and the local place's equivalent. `notify` already takes the session id as a parameter (`:361`).
8. Bounds: `children` keeps at most 64 entries; the oldest settled one is evicted (a long session's map never grows without limit).

User-visible note (one session line through the existing `outOfTurn` rule, once, only for a declared client): none — the child's view is labelled by its `title` (`explore`) and `description`, and the parent call's v1 text still carries the summary. The "progress, not transcript" limit is documented in the changelog fragment.

### Files

1. `packages/cli/src/acp-map.ts` — `subagentsAdvertised`, `newMapState` third param, `MapState` fields, the four `subagent_*`/`background_exit` branches, `childUpdates`, `childStopReason`, `settleChildren`, child id helper.
2. `packages/cli/src/acp.ts` — capability read at `initialize`; the two pump loops; `settleChildren` at the turn end; state construction.
3. `packages/cli/src/acp-local.ts` — only if it builds its own `MapState` (grep at execution; same one-line pass-through).
4. Tests: `packages/cli/test/acp-map.test.ts` (table), `packages/cli/test/acp-journey.test.ts` (journey), `acp-rig.ts` (advertise `clientCapabilities.subagents`).
5. `changelog.d/acp-subagents.added.md` (user-visible).

### Failure modes

| Failure | Convergence |
|---|---|
| Client did **not** declare `subagents` | Identical to v1: no `subagent_update`, no `session` content, no child traffic (byte-equal test). A client that declares it later cannot change this mid-connection (the flag is set once at `initialize`). |
| `subagent_start` for a call `tool_start` never announced | Still announced: `subagent_update` + `session` content on that id; the ask path is unchanged. |
| Duplicate `subagent_start` (replay, re-attach) | The existing child entry is reused: a second `subagent_update` with the same id is an upsert by spec; no new id. |
| `subagent_end` / `background_exit` for an unknown id | Parent v1 text only (the summary line); no child update, no throw. |
| Turn cancelled / errors / stream cut with a child open | `settleChildren` sends idle with the turn's stop reason; background children stay `running` until their `background_exit`. |
| Child moved to background, session closed before its exit | `closed`/`dropSession` (`acp.ts:360-366`) forgets the state; the client sees the session end. No stale entry in the daemon (nothing was created there). |
| Client prompts, resumes, closes or cancels a child id | `-32602 unknown session` / no-op (preconditions); `capabilities` omitted so a conforming client never offers it. |
| A child asks for permission | Unchanged v1 path on the parent session and the `agent_task` call (Zed rendering unverified); the ask is never dropped, never auto-approved, and a withdrawn dialog still cancels the turn (F3). |
| Hostile `agentType` / `description` / label (a pod or a model wrote it) | `untrustedText` on every one before the wire. |
| Child map growth | cap 64, oldest settled evicted. |
| Windows stdio | Same `ndJsonStream` path; **unverified on Windows** (run the compiled-binary handshake on the Windows test PC). |

### Tests

Red before green (§9): write them first against `main`; each must fail on the assertion, not on an import. Fakes: the existing `acp-rig.ts` stdio pair + fake daemon.

- `acp-map.test.ts`: (a) flag off → the four events produce exactly today's updates (snapshot from `main`); (b) flag on → start gives `subagent_update{running}` + `session` content, in that order; tool label → child-addressed `agent_message_chunk`, none on the parent; end → `idle`+mapped stop reason for each of the six reasons; end with `agentId` → still `running`, then `background_exit` → `idle`; unknown id, duplicate start, hostile strings (`untrustedText` applied), the 64 cap; child id never equals a uid and never matches `state.announced`.
- `acp-journey.test.ts` (the core journey): a client declaring `subagents` prompts → the scripted agent runs `agent_task` with two child tools → the client sees, in order, parent `tool_call`, `subagent_update(running)`, the `session` content, child-session message chunks, `subagent_update(idle)`, `end_turn`; **a child ask** arrives as a `session/request_permission` on the parent id naming the `agent_task` call, and answering it lets the child finish; then a second connection **without** the capability sees only the v1 shapes for the same script. Also: cancel mid-child → child `idle/cancelled` and `stopReason: cancelled`; prompting the child id → `-32602`.
- Non-vacuity by mutation (§9): drop the "parent list before child list" ordering, drop the `settleChildren` call, and gate on the wrong flag (`notices`) — each must turn a named test red; revert.

Cross-cutting rules the journey crosses: single broker / permission routing (child ask), forward-compat (capability-gated update kinds: the SDK's own "only to a Client that advertised `subagents`"), persistence ownership (none touched: nothing is written).

### Orchestrator decisions

- Asks for a child stay on the parent session (recommended; spec-conformant child-addressed asks need a second routing table and broker work, and Zed's behaviour is unverified — Spike B `subagent` — revisit if the capture shows Zed expects child ids). Not a trust change: same broker, same prompt.
- Child session is a progress view from labels, not a transcript (the events carry no more).
- No `capabilities` on the child (no cancel): the child cannot be stopped from the editor; the turn's stop still works.

## Execution

*— deepseek (tentacle --profile deepseek), 2026-12-15*

**Load-bearing check (repro, on `main` before any edit).** From
`.tentacle/tmp/acp-subagents/repro.ts` (`import { eventToUpdates, newMapState } from
"../../../packages/cli/src/acp-map.ts";`, the four events of Context's Repro):

```
tool_start ["tool_call"]
subagent_start []
subagent_tool ["tool_call_update"]
subagent_end ["tool_call_update"]
```

Confirms the assumption: the events are already on the stream and only the mapping is
missing (`subagent_start` → nothing, no `subagent_update`, no `session` content, no child
id). No daemon, protocol or agent change.

**As built, in order.**

1. RED: `acp-journey.test.ts` (three v2d tests; the rig's `initialize` gained a
   `clientCapabilities` parameter) and `acp-map.test.ts`'s flag-on start test — three
   failing assertions on the old code (`[]` where the child shapes were expected; the
   no-capability test passes as the v1 guard).
2. `packages/cli/src/acp-map.ts` — `ChildSession` (`:49`), `MapState.subagents/children/
   byAgentId/parentUid` (`:57-73`), `newMapState(notices, window?, subagents = false,
   parentUid = "parent")` (`:75`), `subagentsAdvertised` (`:201`), `CHILD_MAP_LIMIT`
   (`:437`), `childSessionId` (`:440`), `openChild`/`evictChild` (`:451-478`),
   `childStopReason` (`:480`), `childUpdates` (`:521`), `settleChildren` (`:546`); the
   four branches at `:628-715` (`subagent_start`, `subagent_tool`, `subagent_end`,
   `background_exit`).
3. `packages/cli/src/acp.ts` — `subagents` flag at `initialize` (`:647`), threaded into
   `newMapState` (`:445`); `pumpUpdates` (parent list, then `childUpdates`, `:228`) used by
   both pumps (`:407`, `:615`); `settle` at both turn ends (`:418`, `:634`).
4. `packages/cli/src/acp-local.ts` — no change: it builds no `MapState` (grep verified;
   only `hold` in `acp.ts` constructs one).
5. GREEN: `bun test packages/cli/test/acp-journey.test.ts packages/cli/test/acp-map.test.ts
   → 53 pass, 0 fail`.

**Drift from Implementation (and why).**

- `MapState` also carries `parentUid` and `newMapState` a fourth optional parameter: the
  plan's child-id formula needs the parent uid, and it was not in the planned fields.
  Default `"parent"` keeps every old caller/test unchanged; `acp.ts` always passes the uid.
- `childUpdates` sends the end summary to the child too (as `agent_message_chunk`), per
  Design §4; the label chunk applies `untrustedText` BEFORE appending `\n` (applying it
  after would trim the newline, so consecutive labels would run together).
- The 64-entry cap evicts the oldest settled child, and — if none is settled — the oldest
  outright (otherwise the bound would not hold under 64 concurrently running children).
- The cancel journey test's scripted tool observes `ctx.signal` and returns: a running tool
  is never abandoned by the agent loop (it is awaited), so the tool itself must stop for
  the turn to report `cancelled`. No production behaviour involved.

**Mutation checks (§9), each reverted after the red run.**

| Mutation | Named test that went red |
|---|---|
| child list before parent list in `pumpUpdates` | `JOURNEY v2d…` — ordering assert (child end chunk after idle), line 483 |
| drop `await settle(...)` in the prompt turn end | `v2d: a cancelled turn settles…` — idle assertion, line 586 |
| gate on `notices` instead of `subagents` | `JOURNEY v2d…` — `subagent_update` absent, line 454 |

**Unverified.** Zed's actual behaviour (it does not declare/ render this — Spike B does
not exist); Windows stdio (same `ndJsonStream` path, compiled-binary handshake on the
Windows test PC). Lint on the touched files: clean (`biome check`, formatted).
Typecheck of `packages/cli` shows no error in a touched file (per-package `tsc` has
pre-existing unrelated `@tentacle/protocol` path noise); full gate is the orchestrator's.

## Review

*— claude-opus-5-5, 2026-12-15*

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM findings.

Gate: acp tests 76 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Privacy grep of the diff (IPs, user/host names, key paths): nothing.

Mutations (each reverted via `git show HEAD:…`; tree clean): dropping `settle` fails 1 test; gating on `notices` fails 1 more; removing the background guard in `settleChildren` fails tests; unsanitised child label fails a test. The "child list before parent list" ordering mutation was NOT run (the harness denied the script), so that non-vacuity is unverified.

Nits: (1) `evictChild` at the 64 cap with no settled child evicts an open one, so its later end is unknown and it stays "running" (only past 64 concurrent calls). (2) The session closing with a backgrounded child leaves no idle sent (the plan accepts this). (3) Live use in a real editor is unverified (Zed).

Attacks tried: capability-flag-off byte parity (holds); permission routing stays on the parent, no broker change (holds); a hostile label/agentType goes through `untrustedText` (holds); a duplicate start is an upsert (holds); a background exit for an unknown id keeps the v1 line (holds).

Executor (deepseek): the plan was followed, no drift found.
