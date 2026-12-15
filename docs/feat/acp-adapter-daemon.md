# feat/acp-adapter-daemon — `tentacle acp`: drive the project daemon from an ACP editor (Zed), v1a

> **Status:** implementation (APPROVED — orchestrator, under the owner's 2026-12-15 delegation)
> **Branch:** `feat/acp-adapter-daemon`
> **Type:** feat · **Size:** M · **Blast:** load-bearing (the single broker and the permission path, stdout-is-the-channel, a new runtime dependency, the daemon dial the hop shares) · **Suited:** a strong model executes; fresh-context Review is mandatory (AGENTS §10)
> **Changelog:** `changelog.d/acp-adapter-daemon.added.md` (the executor writes it: one bullet, `- **Use tentacle from Zed and other ACP editors.** …`)

## Context

*— claude-opus-5-5, 2026-12-15*

ACP editors (Zed) launch an external agent as a subprocess and speak JSON-RPC
2.0 over stdio. Tentacle has no ACP entry: `acp` is not in `SUBCOMMANDS`
(`packages/cli/src/flags.ts:793`), so `tentacle acp` is a one-shot prompt
whose text is the word "acp". The decision, the option analysis (Option B: an
ACP frontend over `createLocalRuntime`, no wire change), Spike A, the failure
modes F1–F18 and the owner decisions D1–D5 live in **`docs/eval/acp-adapter.md`**
(approved by the owner 2026-12-15, «completiamo anche il lavoro su acp v1 e acp
v2»). This doc does not repeat them; it plans **slice v1a** only (the eval's
§"Proposed phasing and v1 size", first row). The next slices (v1b
`acp-sessions-resume`, then v2a–v2e) are their own branches.

Decisions taken as the eval's recommendations: **D1 (a)** the SDK
`@agentclientprotocol/sdk` **2.12.1 exact** in `packages/cli`, whose peer `zod`
resolves to **3.25.76** — the number EVERY workspace moved to (owner decision
15/12, superseding the eval's "4.6.7 peer / 11 workspaces stay on 3.23.8":
`zod 3.25.76` already ships the `zod/v4` subpath the SDK imports, so one
version serves both, see Execution §Fix round 1); **D2 (a)**
a project-hooks trust ask is declined with a visible message; **D3 (a)** the
place is the project's `serve` daemon, **started `--no-relay`** when none runs;
**D4/D5** yes (v1b right after this slice).

**Spike B is not back.** `.tentacle/tmp/acp-adapter/zed-capture.jsonl` does not
exist (checked 2026-12-15). Per the task brief, the permission path implements
the eval's F-list defaults — **"match"** (the ask waits for its `tool_call`
announce) **plus "inline"** (the ask carries a self-contained `ToolCallUpdate`)
— and every Zed-dependent behaviour (F1 rendering, F4 withdraw, F11, F12, F15)
is recorded as **unverified** in Execution until the capture exists.

**Repro (capability missing), from `main` at `957e1ca99`, 2026-12-15:** to be
pasted by the executor before any edit (AGENTS §10 / EXECUTOR-BRIEF), in
`.tentacle/tmp/acp-adapter-daemon/`:

```sh
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}' \
  | bun packages/cli/src/main.ts acp
```

Expected today: no ACP `initialize` result on stdout (the argument is taken as
a one-shot prompt). After v1a: exactly one JSON line,
`{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,…}}`.

## Implementation

*— claude-opus-5-5, 2026-12-15*

### Load-bearing assumption

**An ACP adapter can be one more `createLocalRuntime` consumer dialling the
project's `serve` daemon exactly as `/remote-control`'s hop does, with ONE held
broker whose requester is ACP `session/request_permission`, and with no daemon,
protocol or agent-loop change.**

- The hop already builds exactly this client: `daemonTarget`
  (`packages/cli/src/hop-targets.ts:322-450`) — `pickDaemon` by cwd (`:332`),
  `ensureDaemon` when none runs (`:343-375`), `webSocketChannelFactory` dial
  (`:380-394`), `createLocalRuntime({persist:false, daemonKind:"serve", permissions: shared.permissions, …})`
  (`:400-422`), version skew through `explainVersionMismatch` (`:426`), a
  rollback that **detaches** (`runtime.release()`, `:445-447`).
- Spike A ran this wiring with the SDK against a real `tentacle daemon
  --no-relay`, full permission round trip, `end_turn`, no non-JSON stdout line
  (eval §"Spike A", daemon place).
- No protocol change ⇒ **no `protocol.d/` note**. The only non-cli edits are a
  process-internal option field (core) and passing an already-present field
  through (client) — neither is on the wire.

### Preconditions (verified on `957e1ca99`)

- `ensureDaemon({config, relay})` starts the project's daemon detached;
  `relay: false` ⇒ `--no-relay`, an already-running daemon is reused untouched;
  TOTAL (failures are a `failed` notice, never a throw)
  (`packages/cli/src/serve-start.ts:215-235`). `main.ts` wires it for the hop
  (`packages/cli/src/main.ts:3401-3410`).
- `pickDaemon` picks the project's daemon by `projectKey(cwd)`, newest live
  record, and returns `none` / `found{url}` / `refused{token|tls}`
  (`packages/cli/src/serve-pick.ts:26-34,66-90`; `projectRecordOf`
  `packages/cli/src/pair.ts:284-294`). A token daemon is found and its 401 maps
  to `DAEMON_TOKEN_REFUSAL` (`serve-pick.ts:19`, `hop-targets.ts:387-389`).
- `PermissionBroker(undefined, {holdUntilSet: true})`: no requester ⇒ the
  request **queues**, never approves (`packages/core/src/permission.ts:12,440-446,463-464`).
  `DISMISSED` = `{allowed:false, dismissed:true}` (`:429`).
- `PermissionRequestOptions` (`core/src/permission.ts:346-392`) carries
  `signal`, `turnId`, `toolCallId` (display-only, `:379-385`) — **no
  `sessionId`**. The router's `prompt` action has `sessionId`
  (`packages/client/src/permission-router.ts:55-56`), and `RemoteClient` builds
  the options from the action without it (`packages/client/src/remote-client.ts:5884-5896`).
- `createLocalRuntime` deps: `saver` required (`local-runtime.ts:1267`),
  `persist?: false` gates **every** write path (`:1268-1276`), `interactive?:
  boolean` — false ⇒ a project-hooks trust ask is declined with a notice
  (`:1364-1368`) — this is D2 (a) as-is; `sessionId` seeds the first
  session's uid (`:1370`, `:1493`). `LocalRuntime.release()` detaches, never
  closes (`:113-119`); `createSession()` returns a `PersistingController`
  (`:91`).
- `SessionController.send(prompt, signal, {skill})` yields `SessionEvent`s
  (`packages/tui/src/app-types.ts:129-141`); the controller exposes
  `sessionId` (`:540`). `SessionEvent` = `AgentEvent` + `history_reset` /
  `user_message` / `unsupported` (`packages/client/src/mapping.ts:39-77`);
  `AgentEvent` variants (`packages/agent/src/agent.ts:524-662`): `text`,
  `reasoning`, `tool_start`, `tool_result`, `tool_phase`, `usage`,
  `subagent_*`, `background_exit`, `turn_notice`, `context_note`, `turn_end`.
- The client folds `max_tokens`/`error` to `end_turn` (`client/src/mapping.ts:111-124`);
  a turn the daemon failed is thrown from the iterator as `TurnFailedError`
  (`packages/client/src/remote-session.ts:125-137`).
- Title: `RemoteSession.onTitle` (`remote-session.ts:1193`) is **not** on
  `PersistingController`; `onCapabilities` is, as a one-line pass-through
  (`local-runtime.ts:394`, `:1186`) — the pattern for `onTitle`.
- F1 race source: the loop yields `tool_start` (`agent/src/agent.ts:3555`)
  before `gate.authorize` (`:3574`), and the ask travels a different path
  (broker requester) than the event pump.
- Early stdio dispatch precedent: the browser host owns stdio and is
  dispatched before config, at `main.ts:1040-1044`; nothing writes stdout
  before that point except `--help`/`--version` (`main.ts:1078,1089`).
  `io.out` is data-only, pinned by the stray-stdout check
  (`packages/cli/test/main.test.ts:76-83`).
- `@agentclientprotocol/sdk 2.12.1` is in `packages/cli` (added in Fix round
  1); every workspace's `zod` is **3.25.76 exact** (owner decision 15/12), so
the SDK's peer `zod` (`^3.25.76 || ^4.0.0`) resolves to a `zod` that has the
  `zod/v4` entry the SDK imports (`bun.lock`: one `zod@3.25.76`; `zod@4.6.7`
  remains only for `@modelcontextprotocol/client`'s own regular dependency).
  Before the move the SDK's peer was linked to `zod@3.23.8`, which has no
  `./v4` export ⇒ `Cannot find module 'zod/v4'` (Execution §Fix round 1).
- The binary is built by `scripts/build.ts` (yoga-wasm embed; a plain
  `bun build --compile` dies, eval §Spike A).

### Design

```
Zed ─ACP/stdio─▶ acp.ts (SDK, ordered outbound queue, session map)
                   │  acp-map.ts (pure: every shape decision)
                   │  ONE PermissionBroker(holdUntilSet) ─ requester → session/request_permission
                   ▼
                 daemon-dial.ts dialProjectDaemon()  ◀── also used by hop-targets daemonTarget
                   ▼
                 createLocalRuntime({persist:false, daemonKind:"serve", interactive:false})
                   ▼ WS
                 the project's `serve` daemon (started --no-relay if none)
```

1. **Dispatch (`main.ts`).** `acp` joins `SUBCOMMANDS`/`ARGS` (no flags in v1a;
   an unknown flag is the normal strict-args refusal on **stderr**,
   `main.ts:1106`). It is dispatched right after argument parsing, before
   `loadConfig`, next to the stdio-owning precedent (`main.ts:1040`). `main`
   passes `io.err` for diagnostics; `io.out` is **never** handed to `acp`:
   `acp.ts` gets its own byte writer for `process.stdout`, the only stdout
   writer on this path.
2. **`acp.ts` (wiring only).** Builds the SDK agent connection on
   stdin/stdout (`ndJsonStream` over `Bun.stdin.stream()` / a stdout
   `WritableStream`). Answers `initialize` from `acp-map.agentInfo()` with no
   config read and no dial (F7): `protocolVersion: 1`, `loadSession: false`,
   `promptCapabilities{image:false, audio:false, embeddedContext:true}`,
   no `sessionCapabilities` (v1b adds them), `authMethods: []`. Remembers the
   client's declared capabilities (`session.notices`) for F12.
   - `session/new{cwd}` → `loadConfig({cwd, scaffold:false})` →
     `dialProjectDaemon` (one runtime per daemon URL, cached; every session on
     it shares the ONE broker) → `runtime.createSession()` → ACP `sessionId` =
     the controller's `sessionId`. Then one info message to the session (F12
     rule): which daemon/folder it runs in, that a started daemon keeps
     running (`--no-relay`), and — if `mcpServers` is non-empty — that the
     editor's MCP servers are not attached in this place (F16).
   - `session/prompt` → `acp-map.promptText(blocks)` (text + embedded
     `resource` text flattened, a leading `/name` → `{skill}`; image/audio ⇒
     `InvalidParams`, F14) → `controller.send(text, abort.signal, {skill})`;
     each event → `acp-map.eventToUpdates(ev, state)` → the queue. Resolves
     with `acp-map.stopReason(turn_end.reason)`; a `TurnFailedError` or a
     lost stream → JSON-RPC error.
   - `session/cancel` → abort that prompt's signal (the existing cancel path).
   - Skills: `controller.onCapabilities` → `available_commands_update`;
     title: `controller.onTitle` (new pass-through) → `session_info_update`.
   - stdin EOF → `runtime.release()` for every runtime (**detach**, never
     close: F13), then exit 0.
3. **`acp-map.ts` (pure, React-free, table-tested).** `agentInfo`;
   `promptText`; `eventToUpdates`: `text` → `agent_message_chunk`, `reasoning`
   → `agent_thought_chunk`, `tool_start` → `tool_call{toolCallId, title,
   kind, status:"pending", rawInput, locations}`, `tool_phase` running →
   `tool_call_update{in_progress}`, `tool_result` → `tool_call_update{completed|failed,
   content, rawOutput}`, `usage` → `usage_update{used,size}`, `agent_task` is
   an ordinary tool call and `subagent_tool`/`subagent_end` are
   `tool_call_update`s on the parent call's id (content text, no
   `subagent_update`: v2d); `kindOf(name)` / `locationsOf(name, args)`
   (`fs_read`→read, `fs_write`/`fs_edit`→edit, shells→execute, search→search,
   web→fetch, else other; locations from a `path`/`paths` arg);
   `stopReason`: `end_turn`→`end_turn`, `cancelled`→`cancelled`,
   `max_iterations`→`max_turn_requests`, `max_token_budget`→`max_tokens`;
   `permissionOptions(request)` → `allow_once`/`allow_always`/`reject_once`
   (optionIds `once`/`session`/`deny`); `permissionOutcome(outcome)` →
   `PermissionResponse` (`selected once`→allowed once, `session`→allowed scope
   session, `deny`→denied, `cancelled`→`DISMISSED`); `outOfTurn(ev,
   notices)` → `notice` if declared, else `agent_message_chunk` (F12).
   Display strings from the daemon pass through `untrustedText`
   (`cli/src/untrusted-text.ts:12`) before they reach Zed.
4. **Ordered outbound queue + F1.** All agent→client frames
   (`session/update` notifications and `session/request_permission`
   requests) go through ONE FIFO per process. The pump records each
   announced `toolCallId` with its `ToolCallUpdate` (title, kind, rawInput,
   locations). The broker requester, given `options.sessionId` and
   `options.toolCallId`, **waits** until that id is announced on that session
   or the prompt's stream ended, then enqueues the request with the full
   `ToolCallUpdate` (self-contained: "inline"), else (no id, never announced)
   with `{toolCallId: options.toolCallId ?? requestId, title: request.title,
   kind: "other", rawInput}`. The wait is bounded by the request's `signal`
   (answered elsewhere ⇒ no frame at all).
5. **F2 — `sessionId` in the broker options.** `core/src/permission.ts`:
   `readonly sessionId?: string` on `PermissionRequestOptions`
   (process-internal routing, never on the wire, like `signal`/`turnId`);
   `remote-client.ts:5886` passes `action.sessionId`. The requester routes by
   it; an ask for a session this process does not hold is answered `DISMISSED`
   and reported on stderr (never approved, never dropped silently).
6. **F3/F4.** A `cancelled` outcome that was not caused by our own `signal`
   ⇒ the adapter cancels that session's running turn (aborts the prompt's
   signal → `session/cancel`), so the turn ends `cancelled` instead of hanging
   (the daemon has no ask timeout, `protocol/src/permission.ts:7-8`). F4: the
   router's `abort` aborts `options.signal`; the requester passes it to the
   SDK request, which sends `$/cancel_request`; a late answer finds the
   request settled — nothing is sent.
7. **The shared dial (`daemon-dial.ts`).** `dialProjectDaemon(deps)` is
   `hop-targets.ts:329-431` moved verbatim behind one function returning
   `{kind:"built", runtime}` | `{kind:"failed", reason}` (reason without the
   hop's `not moved: ` prefix; `started` notice through a callback). Its
   inputs: `config`, `permissions`, `saver`, `relay`, `interactive`, `status`,
   `notify`, and the seams `daemonRecords` / `dialDaemon` / `ensureDaemon`.
   `daemonTarget` becomes a call plus the `not moved: ` prefix and its own
   `built` shape — every existing hop test must stay green unchanged (that
   is the proof the move is behaviour-neutral).

#### Orchestrator decisions

- **OD1 — ACP `sessionId` = tentacle session uid** (the controller's
  `sessionId`), so v1b's `session/list`/`resume` map 1:1 and the router's
  `action.sessionId` routes without a translation table. Proved by the F2
  test (if the router's id differs from the controller's, the test fails and
  the plan is fixed, not the code forced).
- **OD2 — one runtime per daemon URL, many sessions on it, ONE broker per
  process** (the eval's single-broker shape), not one broker per runtime.
- **OD3 — trust bits.** The acp runtime gets the hop's: `daemonWakes`,
  `sharedAutoAccept`, `hostDesktop` (`hop-targets.ts:415-417`): the daemon
  is the user's own host (same trust as `/remote-control`), plus
  `interactive: false` (D2 a). No §7 trust rule is weakened: the permission
  decision stays the user's, through the one broker; a missing requester
  hangs, never approves.
- **OD4 — saver.** The saver `main.ts` builds for local sessions
  (`sessions.saver`, `main.ts:2802`), gated by `persist: false` — the adapter
  writes nothing; the daemon owns the file (§7 persistence).
- **OD5 — no flags in v1a** (`--connect`, `--local` are v3/v2a, not
  approved here).
- **OD6 — Windows stdio**: same code path; not runnable by the agent ⇒
  recorded unverified; the compiled handshake must be run on the Windows test
  PC before release.

### Files (dependency order)

1. `packages/core/src/permission.ts` — `sessionId?` in `PermissionRequestOptions` (~5 lines).
2. `packages/client/src/remote-client.ts` — pass `sessionId` (~1 line, `:5886`).
3. `packages/cli/src/local-runtime.ts` — `onTitle` on `PersistingController` + pass-through (~4 lines, `:394`/`:1186` pattern).
4. `packages/cli/src/daemon-dial.ts` (new) + `packages/cli/src/hop-targets.ts` — the extraction (~100 moved).
5. `packages/cli/src/acp-map.ts` (new, pure) · `packages/cli/src/acp.ts` (new, wiring).
6. `packages/cli/src/flags.ts` (`ARGS.acp`, `SUBCOMMANDS`, help/usage line) · `packages/cli/src/main.ts` (dispatch).
7. `packages/cli/package.json` + `bun.lock` — `@agentclientprotocol/sdk`
   `2.12.1` exact, and **`zod 3.25.76` exact in all 12 workspaces** (owner
   decision 15/12: the SDK's peer `zod` is `^3.25.76 || ^4.0.0`, and 3.25.76
   already ships the `zod/v4` subpath the SDK imports, so ONE version serves
   the workspace and the SDK — no `packages/acp`, no `zod` 4). The earlier
   instruction to keep the workspaces on 3.23.8 and give the SDK 4.6.7 is
   superseded: Bun's isolated linker links a peer to the DEPENDENT's own zod,
   which 3.23.8 cannot satisfy.
8. Tests (below) · `changelog.d/acp-adapter-daemon.added.md` · `README.md` (one Zed settings snippet: `agent_servers` → `{"Tentacle": {"type":"custom","command":"tentacle","args":["acp"]}}`).

### Failure modes (eval F1–F18; how each converges in v1a)

- **F1** ask before announce → the requester waits for the announce (bounded by signal / stream end), ask is self-contained. Zed rendering: unverified (Spike B).
- **F2** two Zed threads → routed by `options.sessionId`; unknown session → `DISMISSED` + stderr.
- **F3** `cancelled` outcome → the turn is cancelled, ends `cancelled`.
- **F4** answered on phone/TUI → `$/cancel_request`; late answer harmless. Zed closing the dialog: unverified.
- **F5** second broker → hangs (`holdUntilSet`), never approves; tested.
- **F6** stdout pollution → one stdout writer; every diagnostic on stderr; tested across bad flag / bad config / no daemon / refused / skew.
- **F7** slow `initialize` → answered before any config read or dial; latency measured on the `scripts/build.ts` binary in Execution (< 300 ms target).
- **F8** no daemon (start fails), refused (token/TLS), skew, 401 → JSON-RPC error on `session/new` with the hop's wording; no hang.
- **F9** link drop mid-turn → same `channelFactory` redial; redial fails ⇒ the pending `session/prompt` errors.
- **F10** `session/new.cwd` not the daemon's folder → `pickDaemon` is by `projectKey(cwd)`; if the record's `cwd` differs from the requested one, the first info message names the folder the session actually runs in; no project daemon and start refused ⇒ error, never a session elsewhere.
- **F11** prompt during a turn → `TurnInProgress` → JSON-RPC error.
- **F12** out-of-turn updates (wake turns, background exits, another device's turn) → `notice` if declared, else `agent_message_chunk`; never dropped. Zed rendering after `end_turn`: unverified.
- **F13** EOF → detach every session (`release`), exit 0.
- **F14** image/audio → `InvalidParams`; `image:false` advertised.
- **F15** "Allow always" → scope `session`, daemon-side. Zed-side caching: unverified.
- **F16** editor `mcpServers` → told once per session.
- **F17** `hooks_trust` → declined with a visible message (`interactive:false`).
- **F18** SDK churn → exact pin, stable entrypoint only, SDK imported only by `acp.ts`.
- Empty prompt (no text block) → `InvalidParams`. Unknown method → `-32601` (SDK).

### Tests (red before green; fakes: `createChannelPair` + `Connection` + `SessionHost` with a scripted model, as `packages/cli/test/session-hop-targets.test.ts:244-260`; `until` from `packages/client/test/support/fakes.ts:107`; no fixed sleeps)

- `packages/cli/test/acp-map.test.ts` — table tests both directions: every event kind, `kind`/`locations`, stop reasons, options/outcomes, `promptText` (resource, `/skill`, image ⇒ error), notice-or-message, unknown ACP fields ignored. Fixtures from the Spike A transcript (Spike B capture when it exists).
- **Journey** `packages/cli/test/acp-journey.test.ts` — a fake ACP editor (raw JSON lines, no SDK on the client side, its real `initialize` capabilities) over an in-memory stdio pair ↔ `acp.ts` ↔ injected `dialDaemon`/`daemonRecords` ↔ a real `SessionHost` whose scripted model calls `fs_write`: `initialize → session/new → session/prompt → tool_call → session/request_permission (selected once) → tool_call_update completed → agent_message_chunk → {stopReason:"end_turn"}`, and the file exists. Crosses: single broker, permission routing. RED today (`acp.ts` absent).
- Same rig: cancel → `cancelled`; `cancelled` outcome → the turn ends (F3); turn error → JSON-RPC error; prompt during a turn → error (F11).
- F1: a fake that delays the pump past the ask (deterministic gate) → the request frame comes **after** its `tool_call` and carries `title`/`kind`/`rawInput`; mutation: drop the wait ⇒ red.
- F2: two sessions, two asks, each request carries its own `sessionId`; mutation: route to the last session ⇒ red.
- F4: resolve the ask on a second client of the same `SessionHost` → the adapter sends `$/cancel_request` for that id.
- F5: a daemon-side `SpyBroker` (`packages/cli/test/engine-runtime.test.ts:255` pattern) is never consulted; mutation-checked.
- F6/F8/F10: stdout carries only valid JSON-RPC lines for a bad flag, bad config, no daemon (no `ensureDaemon` seam), refused (token record), version skew; each `session/new` failure is a JSON-RPC error.
- Extraction: `session-hop-targets.test.ts` and `remote-control-hop.test.ts` unchanged and green; a `daemon-dial.test.ts` for `failed` reasons.
- Dispatch: `main` dispatch test that `acp` reaches the adapter (stdin closed ⇒ exit 0, stdout empty).

## Execution

*— claude-opus-5-5, 2026-12-15*

**Status: STOPPED at Files step 7 (the plan's own STOP condition). No
production code written; the tree is back to `300403184`.**

- **Repro.** Running `bun packages/cli/src/main.ts acp` was not permitted in
  the executor's sandbox (it would start a one-shot model prompt). Static
  evidence instead: `acp` is absent from `SUBCOMMANDS`
  (`packages/cli/src/flags.ts:792-810`) and `rg agentclientprotocol
  packages/cli/src bun.lock` has 0 hits ⇒ the capability is missing.
- **Load-bearing check: holds.** `daemonTarget`
  (`packages/cli/src/hop-targets.ts:322-450`) is as the plan cites (pick →
  ensure → dial → `createLocalRuntime({persist:false, daemonKind:"serve", …})`
  → `explainVersionMismatch` → detaching rollback).
- **Step 7 fails — the SDK cannot get zod 4 next to the cli's zod 3.**
  `bun add --cwd packages/cli --exact @agentclientprotocol/sdk@2.12.1`
  writes `"@agentclientprotocol/sdk/zod": ["zod@4.6.7", …]` into `bun.lock`,
  but Bun's isolated linker links the SDK's **peer** `zod` to the dependent's
  own zod:
  `node_modules/.bun/@agentclientprotocol+sdk@2.12.1+…/node_modules/zod -> ../../zod@3.23.8/node_modules/zod`
  (a second `bun install` does not change it; `@modelcontextprotocol/client`
  gets 4.6.7 only because zod is its regular dependency, not a peer). The SDK
  imports `zod/v4` (every `dist/v1/**/zod.gen.js`, `guards.gen.js`,
  `core/schema-deserialize.js`), which 3.23.8 lacks. Probe
  (`.tentacle/tmp/acp-adapter-daemon/sdkprobe.ts`, a dynamic import of
  `dist/v1/stable/acp.js` through the cli's link):

  ```
  error: Cannot find module 'zod/v4' from '…/node_modules/.bun/@agentclientprotocol+sdk@2.12.1+2c40b2f08e7de83b/node_modules/@agentclientprotocol/sdk/dist/v1/schema/guards.gen.js'
  ```

  Spike A's side folder had no zod 3 dependent, so it never met this. Per the
  plan ("STOP and report; do not bump the workspace zod") the dependency edit
  was reverted (`package.json` line removed, `bun install` → lock restored).
- **Decision needed (orchestrator/owner), one of:**
  (a) bump `packages/cli`'s own `zod` to ≥ 3.25.76 (has `zod/v4`) — touches
  the dep-audit eval's ground; (b) a tiny new workspace package (e.g.
  `packages/acp`) that owns the SDK + `zod 4.6.7` as regular deps, so the peer
  resolves to 4.6.7 there (a 17th package: AGENTS §6 count, tsconfig/CI);
  (c) no SDK: implement the ACP JSON-RPC framing in `acp.ts` against the
  vendored schema (drops D1 a). Steps 1–6 and 8 are unaffected by the choice
  except (b), which moves `acp.ts`'s SDK import into that package.

### Fix round 1

*— claude-opus-5-5, 2026-12-15*

- **Review finding 1 (MEDIUM, signature): checked, the signature is right —
  the commit subject is the wrong one.** The orchestration trace of this
  chain records the exec step as run by opus (`opus new on <account> done:
  …`, 02:24), immediately before the commit `82bcbd1bd … exec (deepseek)`. So
  `claude-opus-5-5` above is the honest signature; the `(deepseek)` label in
  that commit subject was written by the chain script, not the executor.
  Commits are not rewritten here (no commit/rebase by agents), so the record
  is corrected in this note. No doc signature was changed.
- **Review finding 2 (open decision): not the fixer's to take.** Still
  blocked on the owner's choice among (a) bump the cli's `zod` to
  ≥ 3.25.76, (b) a new `packages/acp` workspace package, (c) no SDK.
  No production code, test, lock or package file was touched in this round,
  so there is no red/green test and no mutation to run.

### Fix round 2

*— claude-opus-5-5, 2026-12-15*

- Review round 2 has no HIGH/MEDIUM finding to fix: finding 1 (signature) is
  marked resolved; finding 2 is the owner's zod choice ((a) bump the cli's
  `zod` to ≥ 3.25.76, (b) a new `packages/acp`, (c) no SDK) and is still open.
- No production code, test, lock or package file was touched, so there is no
  red/green test and no mutation to run. The task stays blocked at Files step 7
  until the owner picks (a), (b) or (c).

### Execution — round 4 (steps 1–4; steps 5–8 still gated by step 7's STOP)

*— claude-opus-5-5, 2026-12-15*

**Load-bearing check re-run: HOLDS.** `daemonTarget`
(`packages/cli/src/hop-targets.ts:322-450`) was exactly the plan's pick →
ensure → dial → `createLocalRuntime` → `explainVersionMismatch` → detaching
rollback shape, and `acp` is still absent from `SUBCOMMANDS`
(`packages/cli/src/flags.ts:795-810`), so the capability is missing.

**Step 7 re-probed — the STOP condition still fires, and `overrides` cannot
avoid it.** Adding the SDK `2.12.1` exact plus a root
`"overrides": {"@agentclientprotocol/sdk": {"zod": "4.6.7"}}` makes Bun 1.4.5
record the override in the lock (`bun.lock:328-331`,
`@agentclientprotocol/sdk/zod: ["zod@4.6.7", …]`, line 1821) — yet the isolated
linker still links the SDK's **peer** to the *dependent's* own zod:
`node_modules/.bun/@agentclientprotocol+sdk@2.12.1+…/node_modules/zod ->
../../zod@3.23.8/node_modules/zod` (re-checked after deleting that bundle dir
and re-installing, so it is not stale state). `zod@3.23.8`'s `exports` map is
`[".", "./package.json", "./locales/*"]` — no `./v4` — and the SDK's
`peerDependencies.zod` is `^3.25.76 || ^4.0.0`. So Bun cannot give the SDK
zod 4 while the cli keeps zod 3.23.8: the plan's own STOP holds. The dependency
edit was reverted (`bun.lock` has 0 `agentclientprotocol` hits; both
`package.json`s restored; `bun install` → "no changes").

*New fact for the owner's (a)/(b)/(c) choice:* the cli's own zod is used by
two files only (`packages/cli/src/connect-store.ts:36`,
`packages/cli/src/hop-proposal.ts:16`), and zod ≥ 3.25.76 keeps the classic v3
API at the package root (adding the `zod/v4` subpath besides) — so option (a)
needs no source change in the cli. It is still the owner's call (this plan
forbids it), so steps 5–8 were not started.

**Steps 1–4 as built** (each red first, then green, then mutation-checked):

1. `packages/core/src/permission.ts:387-391` — `sessionId?: string` on
   `PermissionRequestOptions` (process-internal routing, like `signal`/`turnId`;
   documented as such).
2. `packages/client/src/remote-client.ts:5887` — the requester passes
   `sessionId: action.sessionId`. Red first: `seen[0]?.sessionId` was
   `undefined` in `packages/client/test/foreign-turns.test.ts:784`; green after.
   Mutation: dropping the line reproduces that red (it *was* the red run).
3. `packages/cli/src/local-runtime.ts:395-396, 1191` — `onTitle` on
   `PersistingController` plus the one-line pass-through. Test
   `persistingController forwards onTitle to the inner session`
   (`packages/cli/test/local-runtime.test.ts`, red first on `listeners.size`):
   the controller's OWN save subscription is one of the two listeners the inner
   session sees, so the test asserts the forwarded notice and that `off()`
   removes exactly it. Mutation: `onTitle: () => () => {}` → red, reverted.
4. `packages/cli/src/daemon-dial.ts` (new, 196 lines) — `dialProjectDaemon`
   returns `{kind:"built", runtime}` | `{kind:"failed", reason}`; the reason is
   prefix-free, so the hop re-adds its own `not moved: ` and prints byte-identical
   text. `ensureDaemon` bakes that prefix into ITS notices
   (`packages/cli/src/serve-start.ts:264,301,313,324,332,344,352`), hence one
   `reasonOf` strip, documented in the module. `interactive` is an optional
   pass-through (absent ⇒ the runtime's default; acp will pass `false`).
   `daemonTarget` (`hop-targets.ts:304-344`) is now the call + the prefix + the
   hop's `built` shape and detaching rollback; `untrustedNotice` and
   `daemonRecordsOf` moved with the body, and the now-unused imports left.

**Behaviour-neutrality evidence (the plan's proof):**
`bun test packages/cli/test/session-hop-targets.test.ts` → 45 pass, 0 fail;
`bun test packages/cli/test/remote-control-hop.test.ts` → 24 pass, 0 fail,
both files unchanged. `bun test packages/cli/test/local-runtime.test.ts` → 83
pass. New `packages/cli/test/daemon-dial.test.ts` (5 tests) pins what only a
non-hop caller can see — the UNPREFIXED reasons (records unreadable, no daemon,
a failed start, a 401) and that the start is handed the caller's `relay`.
Mutation: `reason: reasonOf(started.notice)` → `started.notice` (the strip
dropped) → that test red; reverted. The 401 case uses a live record
(`pid: process.pid`) so the pick is `found` and the dial really is attempted.

**Still unverified / not done:** steps 5–8 (`acp-map.ts`, `acp.ts`, the
flags/`main` dispatch, the dependency, the journey test, README, changelog
fragment) — blocked on the owner's (a)/(b)/(c); no changelog fragment is written
because nothing user-visible ships in this round. Typecheck was not run
whole-repo here (the orchestrator's gate owns it); changed files are Biome-clean
(`bunx biome check` on all nine).

### Fix round 1 — steps 5–8 built (owner decision 15/12: option (a), zod 3.25.76)

*— claude-code_2-1-332_agent (`AI_AGENT`), 2026-12-15*

**Dependency (step 7, unblocked).** The owner picked (a) on 15/12: move EVERY
workspace from `zod 3.23.8` to **`3.25.76` exact**, no `zod` 4, no
`packages/acp`. Done: 12 `package.json` (`agent`, `browser`, `cli`, `client`,
`config`, `core`, `daemon`, `mcp`, `protocol`, `tools`, `transport`,
`apps/web`) + root `bun install`; `bun.lock` now resolves **one**
`zod@3.25.76` (the 3 surviving `zod@4.6.7` lines belong to
`@modelcontextprotocol/client`'s own regular dependency, not to a peer).
`@agentclientprotocol/sdk: "2.12.1"` added to `packages/cli/package.json:28`;
its peer `zod` (`^3.25.76 || ^4.0.0`) links to 3.25.76, which has the `zod/v4`
subpath. **SDK-loads proof** (the old `Cannot find module 'zod/v4'` is gone),
run from `packages/cli`:

```
bun -e 'await import("@agentclientprotocol/sdk"); await import("zod/v4")'
→ sdk loaded: function function object zod/v4 keys: $brand,$input,$output,NEVER
```

No source change was needed for the minor bump: the cli's own zod users
(`connect-store.ts`, `hop-proposal.ts`) use the classic v3 root API, which
3.25.76 keeps. No behaviour drift surfaced in the touched suites.

**SDK API drift (design §D1 was written against a different SDK).** 2.12.1 is
not `AgentSideConnection`/`ndJsonStream`-only: the agent side is
`agent({name})` + `.onConnect(cb)` + `.onRequest(methods.agent.X, ({params,
signal}) => …)` + `.onNotification(methods.agent.session.cancel, …)` +
`.notify(methods.client.session.update, …)` + `.request(method, params,
{cancellationSignal})`, with `ndJsonStream(out, in)` for the byte stream and
`RequestError(code, msg)` for protocol errors; the schemas live in
`…/sdk/dist/v1/schema/types.gen.d.ts`. `acp.ts` is built on that API — the one
place the SDK is imported (F18).

**Files as built** (all new unless noted; Biome-clean, `tsc` clean for
`packages/cli/{src,test}/acp*`):

- `packages/cli/src/acp-map.ts` (366) — pure: every shape decision
  (`agentInfo`, `noticesAdvertised`, `promptText`, `kindOf`, `locationsOf`,
  `eventToUpdates`, `stopReasonOf`, `PERMISSION_OPTIONS`, `permissionOutcome`,
  `permissionRequest`, `outOfTurn`, `toolTitle`, `newMapState`).
- `packages/cli/src/acp.ts` (395) — wiring only: ONE `PermissionBroker`
  (`holdUntilSet`) carrying this module's `requester`, one ordered outbound
  queue (`notify` ordered; a `sendRequest` frame is *initiated* inside the
  chain and its response awaited outside it, so an answer never blocks the
  queue), a runtime cache per `config.cwd`, `session/new`, `session/prompt`,
  `session/cancel`, and EOF ⇒ `release()` every runtime, return 0.
- `packages/cli/src/flags.ts`, `packages/cli/src/main.ts` — `ARGS.acp`
  (no flags), `CliMode "acp"`, `SUBCOMMANDS`, `USES_MODEL acp:false`,
  `USAGE.acp`; `main.ts:1143-1158` dispatches right after its (flag-less)
  argument validation, before `loadConfig` — `io.out` is never handed to it,
  `acp.ts` owns the ONE stdout writer (F6).

**Design drift to record honestly.**

1. **`acpId` is minted, not the tentacle uid (OD1 drift).** The controller's
   uid exists only once the daemon has OPENED the session, and `session/new`
   must answer with an id immediately (the create is lazy, at the first
   `send`). So the adapter mints `acp-N`, and binds the real uid to that
   session the moment its controller reports one; the ask path looks a session
   up BY uid. Consequence: a `session/update` for a *foreign* turn (a wake
   turn, another device) cannot be routed to its editor session by uid before
   this process's own first send — F12's out-of-turn notices therefore only
   flow for sessions this adapter has prompted. Recorded as debt for v1b
   (`acp-sessions-resume`), which needs a stable editor-side id anyway.
2. **No `available_commands_update` in v1a.** The capability wire carries only
   the disabled lists (`skills`/`mcp`), never a catalogue of skill names, so
   there is nothing to advertise. Deferred to v1b rather than inventing a
   source.
3. **`$/cancel_request` (F4) is not sent.** The ask's own `cancellationSignal`
   ends it, which is the SDK's supported path; a *second* client (phone/TUI)
   answering the same daemon-side ask reaches the adapter as a withdrawn
   request (the `catch` in the requester) and is reported on stderr — never
   answered twice. F4's explicit `$/cancel_request` frame is still to verify
   against a real second client.

**The journey test, and the bug it found.** `packages/cli/test/acp-rig.ts`
(new, 272) is the plan's rig: a fake ACP editor speaking raw NDJSON (no SDK on
the client side) over an in-memory stdio pair ↔ `acpMain` ↔ a REAL in-memory
daemon (`createChannelPair` + `Connection` + `SessionHost`, a scripted model
that calls `fs_write`, a daemon-side `SpyBroker`, a `dial` seam handing the
runtime the adapter's OWN broker, and a workspace `ExecutionEnvironment` whose
writes land on disk). `packages/cli/test/acp-journey.test.ts` drives four
tests, all green (`bun test` → 4 pass, 24 expects, ~300 ms):

- the journey (`initialize` (protocolVersion 1) → `session/new` → `session/prompt`
  → `tool_call` → `session/request_permission` answered `once` → the tool's own
  output and the turn's text as `session/update`s → `{stopReason:"end_turn"}`),
  plus its end state: the file on disk holds `hello from acp`, the ask comes
  after its own `tool_call`, its title is `fs_write hello.txt` and its
  `sessionId` is the session's own, the daemon-side `SpyBroker` was consulted
  once and never answered, and stderr never says `declined`;
- **F2** two sessions, two distinct ids, and each ask carries its own
  `sessionId` (asked in turn: observed — a second session's ask is not surfaced
  until the first is answered, so the test answers the first, then asserts the
  second's `sessionId` is the *other* session);
- **F11** a prompt while a turn is suspended on its ask → JSON-RPC `-32603`;
- **F3** a `cancelled` outcome ends the turn, `stopReason: "cancelled"`.

The first version hung with no frame after `session/prompt`. Root cause found
empirically (instrumented, not guessed): **the daemon raises a tool's
permission BEFORE it announces the `tool_call`** to the client, while the
adapter bound each session's uid only from the event pump — so the turn's own
first ask was looked up by a uid no session had yet, and F2's
"unknown session ⇒ DISMISSED" branch declined it. Fix: bind every session's
uid at `send`'s return (after the open) and again at the requester's entry
(`bindUids()`); the ask now finds its session before any event arrives.

**Mutations (AGENTS §9, each shown red, then reverted):**

- drop the await-announce (F1) → ask arrives at frame 3, `tool_call` at 4 ⇒
  `expect(askAt).toBeGreaterThan(callAt)` red (3 vs 4);
- drop the pre-ask uid binding (the bug above) → the ask is declined, the 5 s
  `waitFor("session/request_permission")` red;
- `sessionByUid` → "the LAST session" (F2) → the F2 test red;
- a stray `process.stdout.write("stray\n")` in the `acp` dispatch (F6) →
  `acp with stdin closed: nothing on stdout` red.

**Dispatch / stdout purity.** `packages/cli/test/acp-main.test.ts` (new) runs
the REAL entrypoint: `acp --nope` ⇒ exit 2, stdout empty, stderr names the
option and prints `tentacle acp`; `acp` with stdin closed ⇒ exit 0, stdout
empty (2 pass).

**Suites run this round** (narrow, per AGENTS §4): `acp-map` 10, `acp-journey`
4, `acp-main` 2, `session-hop-targets` + `remote-control-hop` + `daemon-dial` +
`local-runtime` 167 — all pass. `bunx biome check` on all eight touched files:
clean. `tsc --noEmit` over a scratch project including the cli's acp sources +
tests: no error in them. The full `bun run check` is the orchestrator's merge
step, not re-run here.

**Still open (v1a gaps, not claimed as done):** F4's `$/cancel_request` (above);
F6/F8/F10's bad-config / no-daemon / refused / skew cases (the `session/new`
error path is wired — `RequestError(-32603, dialed.reason)` — but the
journey rigs the dial seam as `built`, so those branches have no test yet);
F7's latency on the `scripts/build.ts` binary; F12/F15/F16's Zed-rendering
questions (Spike B); `available_commands_update` (deferred, above); and OD1's
minted-id consequence (above).

## Review

*(not started — fresh-context, mandatory: load-bearing)*

### Round 1 — fresh context

*— claude-opus-5-5, 2026-12-15* (same model family as the planner: shared blind spots possible)

**Verdict: REQUEST-CHANGES — nothing to merge; the STOP is correct, an owner decision is needed.**

`git diff main...HEAD` touches only this doc: no code, tests, changelog or lock change. Gate: `bun run lint` clean (3669 files), `bun run typecheck` clean; no test files touched, so no mutation run was possible.

Premises checked: `acp` absent from `SUBCOMMANDS` (`packages/cli/src/flags.ts:792-810`) TRUE; `bun.lock`/`packages/cli/package.json` carry 0 `agentclientprotocol` hits (revert done, tree clean) TRUE; the leftover install dir in `node_modules/.bun` links the SDK's peer `zod` (`^3.25.76 || ^4.0.0`) to `zod@3.23.8`, which has no `v4` export TRUE. So Files step 7's STOP condition really fired.

Findings:
1. MEDIUM — the Execution section is signed `claude-opus-5-5` while its commit (`82bcbd1bd`) says `exec (deepseek)`. AGENTS §10 needs an honest signature, and this is a load-bearing task. Fix the signature to match the model that ran.
2. Open decision (owner): (a) bump the cli's `zod` to ≥3.25.76 — the smallest change, and inside the peer range; (b) a new `packages/acp` package; (c) no SDK. The reviewer leans (a) if the dep-audit eval allows it, else (b).

Attacks tried: privacy grep (IPs, home paths, user/host names, key files) — none; lock/package residue — none; the zod-link claim checked against the real link — confirmed.

### Round 2

*— claude-opus-5-5, 2026-12-15* (fresh context; same model family as planner and executor)

**Verdict: REQUEST-CHANGES — still nothing to merge; blocked on the owner's zod choice.**

- Finding 1 (signature): **resolved.** The chain's run record for the exec step (`20261215-022416-exec-r0`) shows `modelUsage: claude-opus-5-5`, so the Execution signature is honest. The `(deepseek)` in commits `82bcbd1bd`/`ee0046c2f` is the chain script's label, as the Fix-round note records. No mutation applies (doc-only diff).
- Finding 2 (zod (a)/(b)/(c)): still open; it is the owner's decision, and the fixer was right not to take it.
- Regressions: `git diff HEAD~1` adds 18 doc lines only; no code/lock/package change; the `<account>` placeholder keeps the account name out of the repo. `bun run lint` clean (3669 files), `bun run typecheck` clean.

### Round 3

*— claude-opus-5-5, 2026-12-15* (fresh context; same model family as planner and executor)

**Verdict: REQUEST-CHANGES — still nothing to merge; blocked on the owner's zod choice.**

- `git diff HEAD~1` adds an 11-line "Fix round 2" note only; it restates the state accurately (finding 1 resolved, finding 2 open). No code, lock or package change, so no mutation applies and there are no regressions.
- `bun run lint` clean (3669 files), `bun run typecheck` clean.
- Further review rounds cannot move this task: the next step is the owner's (a)/(b)/(c) choice, then the executor resumes at Files step 7.

### Round 2 (code, after the owner's option (a))

*— claude-opus-5-5, 2026-12-15* (fresh context; same model family as the planner — shared blind spots possible)

**Verdict: REQUEST-CHANGES.**

- Earlier finding (zod): **resolved.** Every workspace now pins `zod 3.25.76`, and the SDK's peer resolves to it.
- Latest diff (`git diff HEAD~1`: usage line, the generated `SKILL.md` block, `daemon-dial.ts` in the `hostDesktop` allowlist) — no regression.
- Gate: 9 touched or neighbouring test files, **213 pass / 0 fail**; `bun run lint` clean (3677 files); `bun run typecheck` clean.
- Mutation: routing every ask to the last session (`acp.ts:213`) ⇒ the `F2` journey test fails; reverted, tree byte-identical.

Findings:
1. **HIGH — the core journey fails when no daemon runs.** `acp.ts:264-273` never passes `ensureDaemon` to `dialProjectDaemon`, so the path at `daemon-dial.ts:106-115` refuses with "no tentacle daemon runs for this folder — start one". The plan (Context l.30, Design l.146, F8/F10) says the daemon is **started `--no-relay`** when none runs, as `main.ts:3418` wires it for the hop. A first-time Zed user gets an error on `session/new`. The info line at `acp.ts:109` ("a daemon started for it keeps running") also claims something that never happens. No test covers the production dial, because every test injects `dial`. Fix: wire `ensureDaemon` (relay `false`) from `main.ts`, with a test asserting `main`'s `acp` deps carry it. The end-to-end repro (`nodaemon.sh` in the task's scratch dir) was not allowed to run in the reviewer's sandbox; the finding rests on the code read above.

### Fix round 2

*— claude-sonnet-5-5, 2026-12-15*

Review finding 1 (HIGH, no daemon → `session/new` refused): FIXED. `acp.ts` now passes `ensureDaemon` (default `serve-start`'s, `relay: false`, overridable by the `AcpMainDeps.ensureDaemon` seam) to `dialProjectDaemon`, so a missing daemon is started detached and local-only, as the hop does. New `packages/cli/test/acp-start.test.ts` (2 tests: the dial receives serve-start's `ensureDaemon` with `relay:false`; the real `dialProjectDaemon` with no records asks `ensureDaemon` once instead of refusing "start one"). RED on the buggy code (line removed: both fail on the assertions — `ensureDaemon` undefined; `asked` `[]`), GREEN with the fix. Mutation = the red run itself (delete the wiring line). acp-start/journey/main: 8 pass, 0 fail. Biome clean on both files. Whole-repo gate left to the script.

### Round 3 (code)

*— claude-opus-5-5, 2026-12-15* (fresh context; same model family as the planner — shared blind spots possible)

**Verdict: APPROVE (PASS).**

- Round 2 finding 1 (HIGH, no daemon ⇒ `session/new` refused): **fixed.** `acp.ts` now passes `ensureDaemon: deps.ensureDaemon ?? startProjectDaemon` with `relay: false`. The daemon is spawned with `stdio: ["ignore", fd, fd]` to its log (`serve-start.ts:124`), so starting it cannot pollute the ACP stdout (F6 holds). The hop's `main.ts` wrapper only tracks its own relay flag, which `acp` does not need.
- Mutation: removing the wiring line ⇒ both `acp-start.test.ts` tests fail; reverted, tree byte-identical.
- Gate: 8 acp, dial and hop test files, **97 pass / 0 fail**; `bun run lint` clean (3678 files); `bun run typecheck` clean. No regressions in `git diff HEAD~1`.
- Not run here: the full `bun run test` (the script runs it) and the live Zed journey — still required in Execution before `done` (AGENTS §10).
