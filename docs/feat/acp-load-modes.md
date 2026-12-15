# feat/acp-load-modes — `session/load` with replay, auto-accept as a mode, the model as a config option (v2e)

> **Status:** implementation (APPROVED, owner delegated 2026-12-15)
> **Branch:** `feat/acp-load-modes`
> **Size:** M · **Blast:** cross-module · **Suited:** a strong executor (the auto-accept check sits in the ACP permission requester, the single-broker path of AGENTS §7) · fresh-context Review that red-teams that requester
> **Changelog:** `changelog.d/acp-load-modes.added.md`

## Context

*— claude-opus-5-5, 2026-12-15*

This is slice v2e of the approved ACP adapter. The design source is `docs/eval/acp-adapter.md`: Option B, phasing row v2e, F1–F18 and D1–D5 taken as the recommendations. The owner approved it on 2026-12-15 («completiamo anche il lavoro su acp v1 e acp v2»). This doc cites the eval and does not edit it.

Today `tentacle acp` cannot do three things an ACP editor offers:

1. **`session/load`.** The adapter advertises `loadSession: false` (`packages/cli/src/acp-map.ts:98-99`, pinned by `packages/cli/test/acp-map.test.ts:37`). It registers no `session/load` handler (`packages/cli/src/acp.ts:650-657`). An editor can only `resume`, and by ACP rule a resume MUST NOT replay the history (`acp.ts:376-379` drops the attach's `history`). So a thread reopened from the editor's history shows an empty transcript, even though the session continues.
2. **Modes.** There is no `session/set_mode` handler and no `modes` field in any response. Auto-accept already exists as a session switch shared by the TUI and the phone (`docs/feat/session-auto-accept.md`), but an ACP editor cannot see it or change it.
3. **A model picker.** There is no `session/set_config_option` handler. The `/model` seams exist on the controller (`packages/cli/src/local-runtime.ts:414,426,428`: `autoAccept`, `models`, `setModel`), but the editor cannot reach them.

The SDK we pin (2.12.1) has all three methods as stable: `methods.agent.session.load`, `.setMode` and `.setConfigOption` (`packages/cli/node_modules/@agentclientprotocol/sdk/dist/v1/stable/methods.d.ts:15-21`). It also has the update kinds `current_mode_update` and `config_option_update` (`…/dist/v1/schema/types.gen.d.ts:2455-2500`).

**Spike B.** `.tentacle/tmp/acp-adapter/zed-capture.jsonl` does not exist. The permission design therefore stays the eval's default: "match", with the full `ToolCallUpdate` inline as a fallback (F1/F15). That is v1a's design, and this slice does not change it. These Zed behaviours are **unverified**:
- whether Zed calls `session/load` or `session/resume` from its history (Spike B scenario `history / resume`);
- whether it renders the `modes` picker or the `configOptions` picker;
- whether it renders `current_mode_update` / `config_option_update` sent outside a prompt.

Windows stdio stays unverified, as the eval says.

**Repro** (the capability is missing; from `packages/cli/src/acp-map.ts`, 2026-12-15):
```
$ rg -n "loadSession|setMode|setConfigOption|set_config_option" packages/cli/src/acp*.ts
packages/cli/src/acp-map.ts:99:      loadSession: false,
```
No handler exists for load, set_mode or set_config_option. An editor calling one gets the SDK's `MethodNotFound`.

## Implementation

*— claude-opus-5-5, 2026-12-15*

### Load-bearing assumption

**On load, the adapter has the session's whole history in hand before it answers `session/load`, and can send it as ordered `session/update` frames ahead of the response.** This holds in both places.

- **Daemon place.**
  - `RemoteClient.attachSession` resolves only once the session is live: "its full history arrives as the listener's first `reset`" (`packages/client/src/remote-client.ts:1840-1843`). It awaits `whenLive` (`:1886-1889`).
  - That reset is raised in one of two forms:
    - a `history` activity when no turn runs (`packages/client/src/remote-session.ts:2927-2936`);
    - a `turn` activity whose queue starts with `history_reset{messages}` when a turn runs at the attach (`:2954-2965`).
  - It is buffered until a watcher binds. `watch()` delivers what was buffered synchronously, in order (`:856-860`).
  - `attachTo` awaits `controller.open()` before it returns (`packages/cli/src/local-runtime.ts:1803-1831`). So when `place.resume` returns, the history is already buffered.
- **Local place.** `resume` reads the laptop record, and `record.messages` is the whole validated history (`packages/cli/src/acp-local.ts:198-206`; `packages/agent/src/session-store.ts:15-30`). The in-process session is seeded lazily and raises no `history` activity (`local-runtime.ts:1568,1733-1734`). So the local place hands the messages over directly.
- **Ordering.** `notify` awaits its turn on the one ordered outbound queue (`acp.ts:225-226`). The SDK writes the handler's response after the handler resolves. So every replay frame precedes the `session/load` response.

The executor proves the daemon half FIRST. A rig test runs `place.resume` and then `watch`, and asserts that the first activity is a `history` (or a `turn` with a leading `history_reset`) carrying the TUI's messages. If that fails, STOP and fix this plan.

### Preconditions

- **One session path (§7).** No daemon, protocol or agent-loop change, so there is no `protocol.d/` note.
  - Load reuses v1b's `place.resume` → `attachTo(id, null, {reopen: true})` (`acp.ts:837-858`).
  - Modes reuse the controller's `autoAccept` link (`local-runtime.ts:414`, `packages/client/src/auto-accept-link.ts:43-67`).
  - The model option reuses `models()` / `setModel()` (`remote-session.ts:1647-1688`).
- **Auto-accept is already a trusted, shared switch on the daemon place.**
  - The daemon dial passes `sharedAutoAccept: true` and `daemonWakes: true` (`packages/cli/src/daemon-dial.ts:203-204`).
  - The `serve` host answers asks itself when the switch is on (`answersAutoAccept`, `packages/cli/src/serve.ts:1119`; `packages/daemon/src/hosted-session.ts:2368-2374`), using the shared rule `autoApproves`.
  - `autoApproves` never auto-answers `hooks_trust`, `workflow_approve`, `browser_action`, `question`, `agent_add`, `app_publish`, `container_*`, `desktop_action`, or a non-`hopAuto` `session_hop` (`packages/core/src/permission.ts:546-577`).
  - So the editor flipping the switch is the same act as the TUI's toggle. It weakens no §7 trust rule, and there is no owner question.
- **The local place has no shared switch.**
  - `createInProcessRuntime` passes neither trust bit (`packages/cli/src/in-process-runtime.ts:82-95`). The link keeps a local in-memory value, and `set` sends nothing (`auto-accept-link.ts:47-51`).
  - The client-side rule is the TUI's own: `ownRequest(turnId, autoAcceptsTurn)` + `autoApproves` → `{allowed: true, scope: "once"}` (`packages/tui/src/permission-ui.ts:796-808`; the relay copies it at `packages/cli/src/relay-policy.ts:65`).
- **Model switching is daemon-place only.** `models` / `setModel` throw `SWITCHING_UNAVAILABLE` unless `daemonWakes` is set or the session is a pod session (`remote-session.ts:130,1651-1653,1667-1669`), and the in-process runtime sets neither.
- **A switch opens a fresh session first.** `setModel` calls `ensureOpen` when there is no id yet (`remote-session.ts:1670-1672`). The shared auto-accept `set` needs an open id (`remote-client.ts:5178-5186`). `openSeeded` is memoized, and the first `send` awaits the same open (`remote-session.ts:975-993`).
- **Single broker (§7).** The auto-accept check goes INSIDE the existing requester (`acp.ts:290-334`). It is not a second broker, and the broker still holds `holdUntilSet`.

### Design

**Pure, in `acp-map.ts` (table-tested):**

- **`agentInfo`.** `loadSession: true` in both places (`acp-map.ts:99`).
- **`historyUpdates(messages, state): SessionUpdate[]`.** The replay. It synthesizes the live `AgentEvent`s and runs them through `eventToUpdates`, so a replayed call looks exactly like a live one (one mapping, `acp-map.ts:565`). Per message:
  - `system`: skipped.
  - `user`: `user_message_chunk` with its text. Attachments add a text marker such as `[1 image]`, because the replay has no bytes.
  - `assistant`:
    - `reasoning` with an openai `text`: `agent_thought_chunk`. An Anthropic block set is not replayed (opaque).
    - `content`: `agent_message_chunk`.
    - Each `toolCalls[i]`: `tool_start{id, name, arguments}`.
  - `tool`: `tool_result{id: toolCallId, name (from the call), result: {content, isError}}`.
  - Replayed calls enter `state.announced`, so a paused ask of the replayed turn stays bound to its call (F1).
- **`modeState(on): SessionModeState`.** `availableModes` = `[{id: "default", name: "Ask"}, {id: "auto-accept", name: "Auto-accept"}]` (OD1). `modeOf(id)` returns `boolean | undefined`.
- **`configOptions(on, models | undefined): SessionConfigOption[]`.**
  - `{id: "mode", category: "mode", type: "select"}` (OD2).
  - `{id: "model", category: "model", type: "select"}`, only when a catalogue exists. Its options come from the catalogue:
    - `default` = the start model;
    - each `entries[].name`;
    - each `groups[]` as a `SessionConfigSelectGroup` with `<provider>/<id>` values.
  - `currentValue` follows `active` / `activeTarget`. An active pick missing from the list is added, never shown as another row.
  - `modelPickOf(value, models)` resolves a value BY LOOKUP in the catalogue, never by splitting the string. The result is `null` / entry name / `{provider, id}`, or `undefined` for a value the catalogue does not list.

**Wiring, in `acp.ts`:**

- **`session/load`.**
  1. `configFor(cwd)`.
  2. A held id gives an InvalidParams error (OD3).
  3. `place.resume(…)` (`missing` gives `sessionNotFound`).
  4. `hold(placed, …, {replay: true})`.
  5. Answer `{modes, configOptions}`.
- **`hold` with `replay`.**
  - The `Session` carries a one-shot `replay` deferred.
  - In `pumpActivity`, the first `history` activity — or the first `history_reset` event of a `turn` activity — while `replay` is pending is sent as `historyUpdates`, and then the deferred is resolved. That turn activity's remaining events keep streaming as today's foreign turn.
  - Local: `PlacedSession.history` (new, optional, set only by `acp-local.ts` resume) is replayed directly.
  - `hold` awaits the replay, bounded by `REPLAY_WAIT_MS` (5000, like `TURN_END_WAIT_MS` at `acp.ts:144`), and only then sends its place line. The transcript comes first.
  - Every later `history` activity is still dropped, as today (Notes/debt).
- **Responses carry state.** `session/new`, `session/resume` and `session/load` answer `modes` + `configOptions`. On a resume, v1b's `{}` becomes this. The model list is taken from `models()` without `wait` (cache, no blocking). Then a background `models({wait: true})` sends one `config_option_update` if its options differ.
- **`session/set_mode`.**
  1. Look up the session (unknown → `-32602`) and `modeOf(modeId)` (unknown → `-32602`).
  2. Daemon place, `opened()` false: `await controller.openSeeded()` first.
  3. `controller.autoAccept.set(on)`, awaiting the promise when one is returned. A rejection gives `-32603` with the daemon's text (`untrustedText`).
  4. Answer `{}`. The editor learns the value through `onChange` (below).
- **`session/set_config_option`.**
  - `configId: "mode"` takes the same path as `set_mode`.
  - `configId: "model"`:
    - A boolean value → `-32602`.
    - `modelPickOf` → `undefined` gives `-32602`.
    - `controller.setModel(pick)`: a rejection gives `-32603` with the daemon's text.
    - Answer `{configOptions}`, rebuilt from a fresh `models()`.
  - Any other id → `-32602`.
- **Live mode changes.** In `hold`, `controller.autoAccept.onChange(on => …)` sends `current_mode_update{currentModeId}` + `config_option_update`. This covers another device's toggle and the link's first confirmation. The unsubscribe joins `dropSession` with `unwatch`.
- **Auto-accept in the requester** (`acp.ts:290`). After the session lookup and before `awaitAnnounce`, it auto-answers when:
  - `controller.autoAccept.current()` is on, AND
  - `autoApproves(request, ownRequest(options?.turnId, (t) => controller.autoAcceptsTurn(t)))` holds.

  The answer is `{allowed: true, scope: "once"}`, and no editor request is sent. On the daemon place the daemon normally answers first, so this is the TUI's same belt-and-braces check. On the local place it is the only one.

#### Orchestrator decisions

- **OD1 — mode ids.** `default` ("Ask") and `auto-accept` ("Auto-accept"). There are only two modes because tentacle has one switch. A plan/read-only mode does not exist, so none is invented.
- **OD2 — modes in both shapes.** Send `modes` (Zed's long-standing picker) AND a `mode` config option, so a client that prefers `configOptions` still shows it. `set_mode` and `set_config_option{mode}` reach the one switch. Recommended because the SDK carries both with no precedence rule in its types. Whether Zed shows two pickers is unverified (Spike B).
- **OD3 — load of a session this process already holds.** It is refused with `-32602` "already open in this editor". The alternative, detaching and re-attaching to replay, adds a race against this editor's own turn for a case Zed is not known to produce. Revisit with Spike B `history / resume`.
- **OD4 — local place, model option.** Not advertised. `set_config_option{model}` gives `-32602` "model switching isn't available with --local". Widening the in-process runtime's trust bits (`daemonWakes`) changes wake-turn semantics, which is out of scope (Notes/debt).
- **OD5 — model list latency.** Answer from the cache and then update. A `wait: true` at `session/new` would block the editor on provider discovery.

### Files

Dependency order:
1. `packages/cli/src/acp-map.ts` — `loadSession: true`; `historyUpdates`, `modeState`, `modeOf`, `configOptions`, `modelPickOf`.
2. `packages/cli/src/acp-local.ts` — `PlacedSession.history?` set by `resume`.
3. `packages/cli/src/acp.ts` — the load handler; `hold({replay})`; the replay in `pumpActivity`; set_mode / set_config_option; `onChange`; state in the new/resume answers; the requester's auto-accept check.
4. `packages/cli/test/acp-rig.ts` — the rig must MIRROR production, or the mode tests are vacuous. The runtime gets `sharedAutoAccept: true`, `daemonWakes: true` and `daemonKind: "serve"` (as `daemon-dial.ts:195-206`). The `SessionHost` gets `answersAutoAccept: true` (as `serve.ts:1119`) and an optional `models` catalogue (`session-host.ts:607`).
5. Tests: `acp-map.test.ts`, `acp-sessions.test.ts`, `acp-journey.test.ts`, `acp-local.test.ts`.
6. `changelog.d/acp-load-modes.added.md`.

### Failure modes

| # | Case | Convergence |
|---|---|---|
| L1 | Load of an unknown, deleted or archived-gone id | `sessionNotFound`, as resume (`acp.ts:479-481`); nothing is held |
| L2 | Load of a held id | `-32602` (OD3); the held session is untouched |
| L3 | Load while another client's turn runs | The leading `history_reset` is replayed. The load answers. The turn keeps streaming under F12 |
| L4 | No history arrives within `REPLAY_WAIT_MS` (link loss mid-attach) | The load still answers. A stderr line plus one out-of-turn line ("the history could not be replayed") reach the editor. Never a hang, never silent |
| L5 | `cwd` of another project | F10, the same `configFor` / place path as resume |
| L6 | A huge history | One frame per chunk, tool output capped as live (`DIFF_TEXT_CAP`, spill already truncated) |
| L7 | EOF during the replay | The SDK closes; the hold's teardown detaches as F13; the daemon keeps the session |
| M1 | Unknown `modeId` / `configId` / session | `-32602`; nothing changes |
| M2 | The shared `set` is rejected (link down) | `-32603` with the reason. The link's value is re-sent as `current_mode_update`, so the editor converges to the truth |
| M3 | Another device toggles | `onChange` → `current_mode_update` + `config_option_update` |
| M4 | Auto-accept and an excluded kind (`hooks_trust`, `app_publish`, `desktop_action`, …) | Still reaches the editor (D2: `hooks_trust` is declined as today) |
| M5 | Local place: a foreign or no-turn ask | `ownRequest` is false, so the ask is asked, never auto-answered |
| M6 | set_mode on a fresh daemon session | `openSeeded` first. The session then exists daemon-side; ACP already promised it at `session/new` |
| C1 | Unknown model value, or a boolean | `-32602`; nothing is sent |
| C2 | Daemon refuses the switch (mid-turn, a refused pick) | `-32603` with its text; the options are unchanged |
| C3 | Discovery fails or stays `asking` | The cached list stands; no update; one stderr line |
| C4 | `--local` | No model option (OD4) |
| V | Version skew | None: no wire change. The SDK methods are stable in 2.12.1 |

### Tests

Red before green: each test below is written first and shown failing on today's code by its assertion, not by an import error. Non-vacuity is shown by mutation where noted.

- **`acp-map.test.ts`.**
  - `loadSession` is `true`. The pin at `:37` flips red first.
  - `historyUpdates` table:
    - user with and without attachments;
    - assistant text + openai reasoning + two tool calls;
    - tool results, ok and `isError` → `failed`;
    - `system` skipped;
    - Anthropic reasoning skipped;
    - replayed ids land in `announced`.
  - `modeState` / `modeOf`.
  - `configOptions`:
    - entries + groups + start;
    - the active discovered pick marked;
    - an active pick not listed is added.
  - `modelPickOf` round-trips every listed value; an unlisted one → `undefined`.
- **`acp-sessions.test.ts`.**
  - **JOURNEY v2e (core):** a session started by `secondClient` (the TUI/phone stand-in) with two turns, one of them a tool call. The editor runs `session/load`. Assert:
    - every replayed update (user chunk, agent chunk, `tool_call`, `tool_call_update` completed) arrives BEFORE the load response, in history order;
    - then a prompt continues the same session.

    Mutation: drop the replay → red.
  - The v1b "resumed without replay" journey (`:68`) stays green. A resume and a load are told apart.
  - L1, L2, L3. L3 reuses the paused-ask pattern (`:269`): the replayed call is announced, and the ask binds to it.
- **`acp-journey.test.ts`.**
  - **JOURNEY modes:** `session/new` answers `modes.currentModeId: "default"`. `set_mode auto-accept`, then a `fs_write` prompt. Assert:
    - no `session/request_permission` reaches the editor;
    - the file is written;
    - `secondClient` sees auto-accept ON.

    Then `set_mode default`, and the next write asks the editor. Two mutations:
    - remove the requester's check AND the rig host's `answersAutoAccept` → red;
    - the rig without `sharedAutoAccept` → red. This proves the rig mirrors production.
  - Another client toggles → `current_mode_update`.
  - M1, M2 (a link failure via the rig's channel close).
  - **Model:** the rig host's `models` catalogue with one entry. `set_config_option{model: <entry>}` → the response's `currentValue` is the entry, and the daemon session's `models().active` equals it. An unknown value → `-32602`, with nothing sent.
- **`acp-local.test.ts`.**
  - Load of a laptop session replays from the file before the response.
  - Auto-accept on the local place answers this editor's own ask with no editor request, and an excluded kind is still asked.
  - No `model` option.
- **Gate.** `bun run check` green against the clean lint baseline.

**Core journey** (AGENTS §8):
- **Who / what:** a person opens a thread from Zed's history that was started in the TUI or on the phone.
- **What they see:** Zed shows the whole conversation. They switch to Auto-accept, and the next edit runs without a dialog; the phone shows auto-accept ON.
- **Cross-cutting rules crossed:**
  - the shared auto-accept and its `autoApproves` exclusions;
  - permission routing through the single broker;
  - persistence: a load only reads, and the daemon place writes nothing.

## Notes/debt

- **A later history replace is not re-sent after a load** (a compaction or `/clear` elsewhere). ACP has no "replace transcript" update. Today's drop stays (`acp.ts:377-379`).
- **Another device's `/model` switch is not pushed live.** The editor sees it at its next set, load or resume.
- **`--local` model switching** needs a trust-bit decision on the in-process runtime (OD4). It would be its own task, if wanted.
- **Unverified until Spike B:** Zed's load vs resume, its pickers, and its out-of-prompt mode updates. Windows stdio is also unverified.

## Execution

*— claude-opus-5-5, 2026-12-15*

As-built, in the plan's dependency order.

### 0. The load-bearing assumption, measured first

Assumption (Implementation): *on the daemon place, the attach's whole history is
already buffered on the controller when `attachTo` resolves*, so the deferred can
be set before `watch()` and the replay then needs no extra RPC.

Repro `.tentacle/tmp/acp-load-modes/probe.ts` (TUI/phone starts a session and runs
one turn on a real in-memory `SessionHost`; a second `createLocalRuntime` with
production's dial bits then `attachTo`s it and reads the first `watch` activity):

```ts
const opened = await runtime.attachTo(uid!, null, { reopen: true });
const controller = runtime.createSession();
const activities: any[] = [];
controller.watch((a) => activities.push(a));
const first = activities[0]; // history | turn | undefined
```

```
$ bun .tentacle/tmp/acp-load-modes/probe.ts
uid: 1a0f… tui messages: (no accessor)
attachTo: { kind: "attached", … }
activities right after watch(): 1
RESULT: history, messages: 2 [["user","first question"],["assistant","hello from the TUI"]]
```

The history is delivered **synchronously into `watch()`**: one activity, the whole
committed transcript. The assumption holds; no `session/snapshot` call was added.

### 1. `acp-map.ts` — the pure layer (DONE)

`loadSession: true`; `modeState` / `modeOf`, `configOptions(autoAccept, models)`,
`modelPickOf`, `historyUpdates(messages, state)` (which replays through the SAME
`eventToUpdates` the live pump uses), and the constants `ACP_MODE_DEFAULT` /
`ACP_MODE_AUTO_ACCEPT`, `MODEL_CONFIG_ID` / `MODE_CONFIG_ID`,
`DEFAULT_MODEL_VALUE`. Pinned by `acp-map.test.ts` (46 tests): the capability pin
was red first (`loadSession` was `false`), then the modes, `configOptions`
(groups, the active pick, an unlisted active value added), `modelPickOf`, and the
replay table (user + attachments, assistant text + reasoning + tool calls, tool
results ok/`isError`, `system` skipped, ids landing in `announced`).

### 2. `session/load` with replay (DONE)

`acp-local.ts`: `PlacedSession.history`, set by `resume` from
`record.messages`. `acp.ts`: a `Session` carries `replay?: Replay`;
`hold(placed, config, mcp, {replay})` installs the deferred **before**
`watchSession`, replays `placed.history` (local, from the file) or bounded-waits
(`REPLAY_WAIT_MS = 5000`) for the attach's own history; a late history is dropped,
a missing one produces one stderr line plus the out-of-turn line
"the history could not be replayed". The load handler refuses a session this
process holds (-32602) and a missing one with `sessionNotFound`.

`acp-sessions.test.ts`: **L1** (the whole transcript, before the answer — the
answer itself carries `{modes, configOptions}` and no `sessionId`), **L2** (a held
id refused, nothing sent), **L3** (a load while another client's turn runs: the
turn's own `history_reset` is the replay), **L4** (a history that never arrives:
one stderr line, one line, then the answer — never a hang).

L3 needed one correction after the first run: with the running turn's FIRST round
still uncommitted, the daemon's cut names no turn and the attach arrives as a
plain `history` activity — so the turn branch was not exercised at all (the
mutation below passed). L3 now lets that turn commit a tool call first (its second
round is the held one), which puts the attach through the turn queue.

Mutations, each shown red (reverted after):

```
# drop the turn branch's history_reset replay
error: timed out waiting for the response to 2 (frames: [initialize, "a turn
started on another client is running"])   (fail) … [5024.03ms]
```

### 3. Auto-accept as a mode (DONE, one proof substituted — see Drift (e))

`session/set_mode` and `set_config_option{id:"mode"}` both land on the ONE switch
(`applyMode`: `openSeeded()` for a lazy daemon session, then `autoAccept.set`, a
rejection → -32603). `watchAutoAccept` turns any change into
`current_mode_update` + `config_option_update`. The adapter's own requester
answers **before** it puts a frame on the wire when the switch is on and
`autoApproves(request, ownRequest(turnId, autoAcceptsTurn))` holds, so the
excluded kinds and another client's turns are still asked.

Tests: **M1** (set_mode on a lazy session opens it daemon-side, and the write that
follows produces NO `session/request_permission` frame), **M2** (an unknown mode
id is -32602 and nothing is opened), **M3** (set_config_option{mode} answers the
new `configOptions`), `acp-local.test.ts` **auto-accept** (this editor's own ask
answered, the file written, no dialog).

Mutations:

```
# drop the requester's autoApproves check
(fail) v2e: auto-accept in --local answers THIS editor's own ask …
frames: [… {"id":0,"method":"session/request_permission", … "fs_write auto.txt"}]
```

```
# answer the load from a per-editor copy of the mode (stateOf -> false)
-     "currentModeId": "auto-accept",
+     "currentModeId": "default",
(fail) v2e J1: …
```

### 4. The model as a config option (PARTIAL)

`configOptions` adds the `model` row only when a catalogue is present;
`set_config_option{id:"model"}` refuses -32602 for a boolean, for a value no list
carries, and for the local place (`model switching isn't available with --local`),
otherwise `setModel(pick)` then a fresh `models()` answers `{configOptions}`.
`refreshModels` (cached read, then `wait:true`, one update if it changed, a
rejection as one stderr line) is never called on the local place.

Covered: the pure mapping (`acp-map.test.ts`), **C1** (a boolean and an unlisted
value: -32602, nothing sent), `acp-local` **no `model` option** (the answer carries
only `mode`, the runtime is never even asked, and setting one is -32602).

**NOT covered:** a successful `set_config_option{model}` against a daemon. The
rig's in-memory `SessionHost` has no model switch, so `setModel` throws
`switchingUnavailable` ("model switching is not available in this session") —
wiring a fake `ModelSwitch` + discovery into `SessionHost` is a rig seam of its
own. The handler's happy path is therefore unit-covered only.

Mutations:

```
# drop the modelPickOf(...) === undefined guard
Received: -32603        (fail) v2e C1: …        # expected -32602
# drop the `place.kind === "local"` guard in refreshModels
Received: "tentacle acp: the model list could not be read (switching isn't
available on this runtime)"   (fail) v2e: --local advertises no `model` option
# drop the local guard in setConfigOption's model path
error: expect(received).toContain(expected)     (fail) the same test
```

### 5. `--local` (DONE)

`acp-local.test.ts`: **load replays the FILE's transcript before the answer**
(mutation: `resume` passing no `record.messages` → the 5 s bound, red);
**auto-accept** (above); **no model option** (above). The existing JOURNEY's
resume assertion was updated to the new answer shape
(`{modes, configOptions}` instead of `{}`).

### 6. The journey and the artefacts (DONE)

**J1** (`acp-journey.test.ts`): the phone starts a session and a turn → the editor
`session/load`s it (the transcript arrives before the answer) → `set_mode
auto-accept` → a write runs with no dialog and the file lands → **a second
`tentacle acp` process (`rig.restart()`) loads the same session and its
`modes.currentModeId` is `auto-accept`**. That last step is the "another device
sees it" proof: the switch is the daemon's, and a fresh attach reads it out of
`OpenResult.autoAccept`.

Writing it exposed a **rig** gap: `SessionHost({answersAutoAccept: true})` alone
does not share the switch (it only lets the daemon auto-answer), so `set_mode` was
local-only and never sent. The rig's fake daemon now passes `sharedAutoAccept:
true`, as production `serve` does (`serve.ts:1113`).

`changelog.d/acp-load-modes.added.md` (one bullet; `CHANGELOG.md` and `TODO.md`
untouched).

### Gate

Per the executor brief, only the touched files were run (the full `bun run check`
is the orchestrator's, on the merge): `bun test packages/cli/test/acp-journey.test.ts
packages/cli/test/acp-sessions.test.ts packages/cli/test/acp-local.test.ts
packages/cli/test/acp-map.test.ts` → **86 pass, 0 fail**;
`bunx biome check` on the 8 touched files → clean;
`bunx tsc --noEmit -p packages/cli | rg acp` → no acp error (only the
pre-existing `tui`/jsx noise of that project file).

### Drift from the Implementation

- **(a) The SDK's `SessionCapabilities` has no `load` member.** There is no
  `sessionCapabilities.load` to declare; `loadSession: true` alone is the v1
  declaration (phase 1 of the capability object). The pin asserts exactly that.
- **(b) The model option with provider groups.** The SDK's select `options` array
  is homogeneous (rows XOR groups), so the flat configured rows cannot sit beside
  provider groups. When groups exist, the configured rows (default, the config's
  entries, an unlisted active value) become a **"Configured" group** in front of
  them.
- **(c) L4's cut, in the rig.** "The rig channel drops the history update" is
  impossible: the history is a paged `session/log` read, not one frame. The rig
  instead drops it at the runtime's controller watch (`dropHistory`), which is the
  honest place for that cut.
- **(d) "An excluded kind is still asked" is not producible through the rig.** No
  tool raises `hooks_trust`, `app_publish` or `desktop_action` from an ACP prompt,
  so M4 is pinned by core's `autoApproves` unit tests instead of here. Not covered
  in this slice's tests.
- **(e) The "another device sees it" assertion is a second adapter, not
  `secondClient`.** The Implementation's journey bullet asserted that the phone's
  client shows auto-accept ON. A `RemoteClient` applies an `auto_accept` update
  only when it declared `sharedAutoAccept`, and even with it the rig's phone never
  surfaced the change (the assertion timed out); rather than widen the phone
  fake, the proof is the second adapter process reading `OpenResult.autoAccept`
  from the daemon (J1).
- **(f) A boolean config value never reaches the handler.** The pinned SDK's own
  params schema rejects `set_config_option{value: true}` as `Invalid params`, so
  the handler's `typeof` guard is the same answer one layer down (C1 asserts the
  code, not the sentence).
- **(g) A rig addition the plan did not name:** `secondClient(host, permissions?)`
  — L3's phone must answer its own write, or the turn pauses on an ask (the
  pending-ask path, not the running-turn one L3 needs).

### Left open (R)

A load or resume **mid-turn while another device's ask is PENDING** re-offers that
ask to the new client, which declines it (the pre-existing F2 path). L3 therefore
uses a running turn, never a paused ask. Gating a foreign ask on the client that
raised it would be its own task.

### Fix round 1

*— claude-opus-5-5, 2026-12-15*

**R1 (HIGH) — the answer now carries the model picker.** `hold` reads the CACHED
catalogue with `await` before it returns (`acp.ts:546-560`), so
`session/new`/`resume`/`load` answer `{modes, configOptions}` with the `model`
row already in it; a failed read is one stderr line and the answer carries no
model row, as before. `refreshModels` (`acp.ts:626`) now takes the state that was
ANSWERED and re-reads only with `wait: true`, comparing the fresh list with that
string — never with the cache — and it is started only when the cached read
succeeded (one stderr line per failure, not two).

**R2 (MEDIUM) — the model path is now covered end to end, and the test found a
second defect.** The rig's fake daemon gains a `ModelSwitch` over its catalogue
(`acp-rig.ts:105,289`); without one a hosted session's `models()`/`set_model` is
`switchingUnavailable`, which is why the success path was untestable. With it,
`v2e C1b` (`acp-sessions.test.ts:728`) drives `set_config_option{model:"qwen"}`
and asserts the answer's `currentValue` **and** `host.models(hosted).active`.
That assertion was RED for a real reason: `currentModelValue` ignored
`models.active` and reported the START (`"default"`) for a session switched to an
entry, contradicting the Design ("`currentValue` follows `active` /
`activeTarget`"). Fixed in `acp-map.ts:193-206` (activeTarget → active →
startTarget → start entry/`default`), pinned at the pure level too
(`acp-map.test.ts:847`).

Red before green, all on the assertion:

```
(fail) v2e C0: … Expected ["mode","model"], Received ["mode"]
(fail) v2e C1b: … Expected "qwen", Received "default"
(fail) currentValue follows the ACTIVE entry: … Expected "fast", Received "acme/m1"
```

Mutations (each reverted; the 4 acp files then 89 pass, 0 fail):

```
# R1: drop the awaited cached read in `hold`
- Expected - 1   + Received + 0          (fail) v2e C0
# R2: restore `const target = models.activeTarget ?? models.startTarget;`
Expected: "fast"  Received: "acme/m1"    (fail) currentValue follows the ACTIVE entry
Expected: "qwen"  Received: "default"    (fail) v2e C1b
```

The `answered`-vs-cache comparison itself has no separate mutation-killer: once
the answer is built from the cached read the two strings agree, so only the
"answer carries it" property is observable — that is what C0 pins.

Gate here: `bun test` on the 4 acp files → 89 pass, 0 fail; `bunx biome check` on
the 5 touched files → clean. The full `bun run check` is the orchestrator's.

## Review

*— claude-opus-5-5, 2026-12-15* (fresh context; same model family as the planner, a different model from the executor)

**Verdict: REQUEST-CHANGES.**

1. **HIGH — the `model` option never reaches the editor.** `hold` starts
   `refreshModels` with `void` as its last step (`packages/cli/src/acp.ts:547`), and
   `newSession`/`resumeSession`/`loadSession` build the answer through `stateOf` right
   after (`acp.ts:706,728,753`). `controller.models()` is an RPC
   (`remote-session.ts:1655`), so `session.models` is still `undefined` when the answer is
   built, and the answer carries only `mode`. `refreshModels` then compares the fresh list
   with the CACHED list (`acp.ts:606-621`), not with what the editor was told. When the two
   are equal (an entries-only config, or any later session once discovery is warm), no
   `config_option_update` is sent, so the editor never gets a model picker. Repro
   (`.tentacle/tmp/acp-load-modes/models.test.ts`, the rig with
   `models: {start, entries:[qwen]}`): the answer's ids were `["mode"]`, and after 1.5 s there
   were `config_option_update count: 0`. Fix: compare against what was ANSWERED (the
   answer had no models), or await the cached read inside `hold` before answering.
2. **MEDIUM — no test covers the model path end to end.** The planned test
   (`set_config_option{model}` → `currentValue`, and the daemon's `models().active`) is
   missing (Execution §4). The rig already accepts `models`, so at least "the answer or the
   first update carries a `model` option" was testable, and it would have caught 1.

**Gate:** the touched files `acp-map`/`acp-sessions`/`acp-journey`/`acp-local` give 86 pass,
0 fail. `bun run lint` is clean. `bun run typecheck` is clean. I did not run the full
`bun run test`.

**Mutations** (each reverted; `git status` is clean afterwards):
- Dropping the history replay in `pumpActivity` turns J1 and L1 red.
- Disabling the requester's auto-accept check turns only the `--local` test red. The
  daemon-place M4 test stays green, because the rig daemon answers first
  (`answersAutoAccept`). Its comment claims it goes red, which is wrong but harmless, since
  `--local` pins the check.

**Attacks that found nothing:**
- The requester check uses the `autoApproves` + `ownRequest` rule (the TUI's rule) inside
  the one requester, so there is no second broker.
- A foreign ask is not auto-answered.
- The rollback on a rejected `set` behaves like the TUI's link.
- There is no `protocol.d/` change, and none is needed.
- The privacy grep of the diff is clean.

**Executor:** reported its PARTIAL areas and its drift honestly, but did not notice that the
model option is never shown.

### Round 2

*— claude-opus-5-5, 2026-12-15*

**Verdict: APPROVE.** I checked commit `4935304e4` (`git diff HEAD~1`).

- **Finding 1 (HIGH) is fixed.** `hold` now reads the cached list before answering
  (`acp.ts:551-560`). `refreshModels` compares the fresh list with what was answered
  (`acp.ts:626-638`). I re-ran my round-1 repro: the answer now lists `["mode","model"]`.
  - Mutation: skip the cached read. C0 goes red.
- **Finding 2 (MEDIUM) is fixed.** The rig gets a `ModelSwitch` (`catalogueSwitch`), and C1b
  covers the switch end to end.
  - Mutation: drop the `models.active` branch of `currentModelValue`. The new `acp-map` test
    goes red.
  - Both mutations were reverted, and `git status` is clean.
- **Regressions:**
  - `hold` now waits on one `models()` call before it answers. A failure is one stderr line,
    and the answer still goes out.
  - `--local` is skipped.
  - The `currentModelValue` order is `activeTarget`, then `active`, then `startTarget`, then
    `start.entry`. That order is sound.
- **Gate:** the touched `acp-*` tests give 89 pass, 0 fail. `bun run lint` and
  `bun run typecheck` are clean. I did not run the full `bun run test`.
