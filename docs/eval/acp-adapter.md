# eval/acp-adapter — Make tentacle usable from ACP editors (Zed) via a `tentacle acp` adapter

> **Status:** APPROVED by the owner 2026-12-15 («completiamo anche il lavoro su acp v1 e acp v2»): Option B, v1 (v1a+v1b) and v2 (v2a–v2e); D1–D5 = the recommendations (D1 a, D2 a, D3 a, D4 yes, D5 yes) unless the owner says otherwise. Spike B (the real Zed capture, owner steps in `.tentacle/tmp/acp-adapter/OWNER-STEPS.md`) still gates v1a's permission design. v3 (pod place) and `--connect` are NOT approved. Slices run as their own feat branches: acp-adapter-daemon (v1a) → acp-sessions-resume (v1b) → acp-in-process (v2a) → acp-diffs (v2b) → acp-images (v2c) → acp-subagents (v2d) → acp-load-modes (v2e); this doc stays their shared design source.
> **Branch:** none — an `eval` is committed directly to `main` (AGENTS §10)
> **Type:** eval · **Size:** v1 = M, split v1a M + v1b S · **Blast:** load-bearing (the single broker and the permission path, stdout-is-the-channel, a new runtime dependency) · **Suited:** a strong model executes; fresh-context Review is mandatory.

## Context

*— claude-opus-5-5, 2026-12-05*

**The question being decided:** should tentacle speak the Agent Client Protocol
(ACP) so editors like Zed can drive it as an external agent? If yes, *how*:
change the internal wire to ACP, or put an ACP adapter in front of the existing
runtime? What does it cost, and where can it break? The owner asked this
refresh to: verify what was claimed, decide whether the design must be
reshaped, and say how to close the eval.

### Why

Zed launches an external agent as a subprocess and speaks JSON-RPC 2.0 over
stdio, one JSON object per line. Today the only way to use tentacle in Zed is
the TUI in Zed's terminal. That gives no agent panel, no follow-along, no
native permission prompts and no diff review.

### Refresh 2026-12-05

Basis: `main` at `448a60ca` (protocol **36**; the previous refresh was
`a4ddda0`, protocol 14). ACP facts come from the schema shipped in
`@agentclientprotocol/sdk@2.12.1` (`schema/v1/schema.json`, 203 definitions,
`PROTOCOL_VERSION = 1`) and from the public ACP and Zed docs, fetched today.
Zed installed on the test Mac: **1.24.4**. Spikes ran in
`<repo>/.tentacle/tmp/acp-adapter/` (gitignored; the essentials are pasted
below).

What changed, in one list:

1. **The adapter now has two proven places to run, both through
   `createLocalRuntime`.**
   - *In-process*: the one-shot path already drives a full session with no
     worker and no Ink (`cli/src/oneshot-session.ts:70-121`).
   - *The project's `serve` daemon*: `/remote-control`'s hop builds exactly
     that client (`cli/src/hop-targets.ts:314-414`: shared broker,
     `persist: false`, `pickDaemon({cwd})`).
   - Spike A ran **both** with the SDK and a fake model. The design question
     is no longer "can it", only "which place first" (D3).
2. **ACP grew into most of what we have.** Stable v1 (SDK default entrypoint,
   `dist/v1/stable/methods.d.ts`) now includes:
   - `session/list`, `session/resume` (no replay), `session/close`,
     `session/delete`, `logout`, `session/set_config_option`;
   - `$/cancel_request`, `elicitation/*`;
   - the updates `subagent_update`, `notice`, `usage_update`,
     `session_info_update`, `plan_update`/`plan_removed`;
   - a tool-call content `{type:"session"}` that points at a sub-agent session;
   - client capabilities `subagents`, `plan`, `session.notices`,
     `auth.terminal`.

   The daemon-backed v1b (list/resume/close) is therefore a near 1:1 mapping.
3. **Risk 2 is half solved.** `toolCallId` now reaches the broker: it is
   display-only, from `permission-call-attribution`
   (`core/src/permission.ts:328-335`; passed at
   `client/src/remote-client.ts:5722`). `sessionId` still does not.
4. **The silent auto-approve fallback is gone.** There is no in-process
   fallback any more (`cli/src/main.ts:2236,3090`): `startWorkerRuntime`
   throws `WorkerStartError` (`cli/src/local-runtime.ts:1917,2020,2090`).
   `createLocalRuntime` takes `interactive` (`:1357-1361`), so D2's code
   already exists.
5. **Images are no longer blocked.** `session/prompt` takes `image` and
   `attachment` blocks (`protocol/src/content.ts:99-105`, protocol 23), and
   the daemon maps an attachment to a ref (`daemon/src/mapping.ts:200-212`).
   An ACP image needs a blob upload, then a ref: an adapter task (v2c).
6. **New ordering bug, found by Spike A.** The ACP permission request can
   reach the client **before** its `tool_call`. The loop yields `tool_start`
   before it authorizes (`agent/src/agent.ts:2690` vs `:2702`). The adapter's
   event pump and the broker's requester race, and both orders were observed
   across the two runs. The adapter must order its outbound frames (failure
   mode F1).
7. **The SDK churns but did not break.** Thirteen releases since 2.1.0
   (2.12.1 on 2026-12-03); the schema moved 1.27→1.35 in five weeks, with no
   breaking change after 2.0.0. The peer dependency is still
   `zod ^3.25.76 || ^4`, plus a new **optional** peer,
   `@modelcontextprotocol/server` (only for the experimental MCP-over-ACP
   entrypoints).
8. **zod.** Today's binary bundles **only** zod 3.23.8:
   `@modelcontextprotocol/client` is a cli **devDependency**
   (`cli/package.json:31-33`). So the SDK adds a second copy (4.6.7, already in
   `bun.lock`). The dep-audit (`.tentacle/tmp/dep-audit/REPORT.md` §A1) puts
   the zod 3→4 move in its own L eval and fixes GHSA-mrhx-c7xc-m3w5 with a
   pre-zod length guard on zod 3. D1 below accounts for this.
9. **Startup cost to watch.** In the spike, importing the stack took
   2.3–2.6 s, from source and compiled alike. The real v0.13.0 binary does
   `--version` in 174 ms warm. The cause was not isolated (two measurements,
   stopped per §0). The mitigation is cheap: answer `initialize` before
   loading the stack (F7).

### Claims of the 2026-10-30 eval, re-verified on `main` today

Status: **held** (true at the same place) · **moved** (true, new citation) ·
**false** (no longer true) · **changed** (partly true; see note).

| # | 2026-10-30 claim | Status | Today |
|---|---|---|---|
| 1 | The wire carries `toolCallId` (`protocol/src/permission.ts:57`) | moved | `:85`; `permission_request` `:83`; `resolve_permission` `:144` |
| 2 | Set at `daemon/src/hosted-session.ts:509-512`; `"pending"` when absent (`:512`) | moved | `:1774` (`toAskUpdate(…, toolCallId ?? "pending", …)`), `:1959` |
| 3 | The client drops `toolCallId` before the broker (`permission-router.ts:62-71,218-233`, `remote-client.ts:1869-1874`) | **false** | Passed through: `remote-client.ts:5717-5730`; field `core/src/permission.ts:335`. `sessionId` is still absent from `PermissionRequestOptions` (`:296-365`) |
| 4 | `core/src/permission.ts:79` is the gate → requester field | moved | `PermissionRequestOptions` `:296` |
| 5 | Pointing Zed at `serve --stdio` fails the version check (`daemon/src/connection.ts:321`) | moved | `:1089-1104` (ACP `1` vs `36`) |
| 6 | `session/new` replaced by `session/open` (`protocol/src/session.ts:425`) | moved | `OpenParamsSchema` `:2007`; method name `methods.ts:185` |
| 7 | Permission = session events, first answer wins, no timeout (`permission.ts:54,87`; ADR-004 `ARCHITECTURE.md:70-74`) | moved | `permission.ts:7-8,83,144`; ADR-004 `ARCHITECTURE.md:85-92` |
| 8 | Wire schemas are strip, not strict | held | §7 forward-compat rule; unchanged |
| 9 | SDK 2.x removed `AgentSideConnection` | held | Changelog: 2.0.0 is the only breaking release; API `agent()`/`onRequest`/`connect(stream)` (`dist/v1/stable/bindings.d.ts:524-610`) |
| 10 | SDK peer `zod ^3.25.76 \|\| ^4`, imports `zod/v4`; repo pins 3.23.8 in 9 packages | changed | Peer unchanged, plus optional `@modelcontextprotocol/server`. The pin is now in **11** workspaces (dep-audit `bun audit`) |
| 11 | The worker is a thread (`cli/src/local-runtime.ts:438`) | moved | `new Worker(…)` `:2006`; `startWorkerRuntime` `:1966` |
| 12 | First-run scaffold writes files only (`config/src/load.ts:417-425`) | moved | `scaffold` option `load.ts:123,853`. The adapter passes `scaffold: false` (the spike did) |
| 13 | A unified patch + path ride `tool_call_update` (`daemon/src/mapping.ts:182-188`) | moved | `toolResultContent` `:268-284` (`resource`, `text/x-diff`) |
| 14 | The daemon refuses non-text (`mapping.ts:128`); `ChatMessage.content` is a string (`session.ts:34`) | **false** | Image and attachment blocks accepted (`content.ts:99-105`, `mapping.ts:200-212`); `content` string `session.ts:120` plus `attachments` `:236` |
| 15 | `tentacle acp` is a one-shot prompt with the word "acp" (`cli/src/flags.ts:522-546`) | moved | Still true: `SUBCOMMANDS` (`flags.ts:791`) has no `acp` |
| 16 | `initialize` shapes (`session.ts:53-103,152`) | moved | `:380-385`, `:434-460`; version 36 |
| 17 | `session/prompt` acks at once, the end is `turn_end` (`session.ts:168,218`) | moved | `PromptResultSchema` `:561`, `TurnEndSchema` `:542` |
| 18 | `RemoteSession.send` hides the ack (`remote-session.ts:1206-1224`) | moved | `send` `:2251-2275` |
| 19 | stopReason `… max_iterations \| error` (`session.ts:182`) | changed | `:524-531`, plus **`max_token_budget`** |
| 20 | The client folds `max_tokens` → `end_turn` (`client/src/mapping.ts:71-82`) | moved | `stopReasonFromProtocol` `:109-121` |
| 21 | `type` discriminant (`updates.ts:213`); `tool_call` (`:40`) | moved | union `:559`; `tool_call` `:55` |
| 22 | The adapter consumes `SessionEvent` (`client/src/mapping.ts:29`) | moved | `:39-75` (`AgentEvent` `agent/src/agent.ts:499`) |
| 23 | `PlanSchema` exists, never emitted (`eventToUpdate`, `daemon/src/mapping.ts:209`) | held/moved | `updates.ts:92`; `eventToUpdate` `:304`; still no `plan` in the daemon mapping |
| 24 | `session/cancel` with optional `turnId` (`session.ts:226`); `AbortSignal` (`remote-session.ts:745-749`) | moved | `:569-578`; `remote-session.ts:2140-2145` |
| 25 | `/name` → `send(…, {skill})` (`remote-session.ts:517`) | moved | `PromptParams.skill` `session.ts:518`; `send` opts `remote-session.ts:2255` |
| 26 | list/open/snapshot/close/delete (`session.ts:425,466,508,667`) | moved | `methods.ts:185-217`; schemas `:2007` (open), `:678` (snapshot), `:2298` (close), `:2340` (delete), `:2657` (list) |
| 27 | Router `abort` (`permission-router.ts:116-118`) | moved | `:101`, `:286` |
| 28 | `createLocalRuntime` (`local-runtime.ts:293`) | moved | `:1373` |
| 29 | `persistingController` (`local-runtime.ts:136`) | moved | `:613` |
| 30 | Dispatch next to `connect`/`update` (`main.ts:331,374`), before `loadConfig` (`:402`); config error to stdout (`:408`) | changed | `main.ts` restructured: `connect` is an `ARGS` command (`flags.ts:111`); `loadConfig` `main.ts:1383`. Output split by docs/fix/cli-output-streams.md: `io.out` is data only (`main.ts:862`), pinned by the stray-stdout check (`cli/test/main.test.ts:79-83`) |
| 31 | `streamChannel` (`transport/src/stream-channel.ts:28`) | moved | `:44` |
| 32 | `holdUntilSet` (`core/src/permission.ts:124-127`) | moved | `:388-397,412-414` |
| 33 | The daemon-side broker is always replaced (`hosted-session.ts:425`) | moved | `setRequester` `:1575` |
| 34 | Silent approve via worker fallback (`local-runtime.ts:418-422`, `wiring.ts:461` `allowAll`) | **false** | No fallback (`main.ts:2236,3090`); `WorkerStartError`; `allowAll` absent from `wiring.ts` |
| 35 | Separate daemon-side spy test (`engine-runtime.test.ts:214`) | moved | `SpyBroker` `:254` |
| 36 | `permissionOptions` (`daemon/src/permission-map.ts:20`) | moved | `:30` |
| 37 | One prompt at a time (`permission-router.ts:8`) | held | `:8`, `:48` |
| 38 | Outcome `cancelled` → `DISMISSED` sends nothing (`permission-router.ts:131`) | moved | Router rule `:15`; `DISMISSED` `core/src/permission.ts:379` |
| 39 | No timeout (`protocol/src/permission.ts:8`) | held | `:7-8` |
| 40 | The prompt's `input` is `{}` on the client (`permission-router.ts:68`) | moved | `:226` (question `:180`) |
| 41 | stdout writers on the `acp` path (`main.ts:282,324,408,953`; MCP failures `local-runtime.ts:458`) | changed | Superseded by the stdout/stderr split (row 30). The daemon place builds no MCP or agent in the adapter |
| 42 | Hooks log to a file (`worker.ts:114`) | moved | The worker has no hook log. In-process: `buildAgent`'s `log`/`notice` → the caller's stderr (`oneshot-session.ts:81-88`) |
| 43 | Shell children get `stdin: "ignore"` (`exec/src/host-execution.ts:162`) | moved | `:472` (bytes or `"ignore"`) |
| 44 | `apiKeyCommand` is piped (`config/src/load.ts:382`) | moved | `defaultRunner` `:620-630` |
| 45 | `RemoteClient.prompt` takes a string (`remote-client.ts:804-814`) | moved | `:3776`. Not used: the adapter drives `SessionController.send` |
| 46 | The peer dispatches concurrently (`transport/src/peer.ts:322`) | held | `:325` |
| 47 | A prompt during a turn → `TurnInProgress` (`hosted-session.ts:999`) | moved | `:4566` |
| 48 | Hooks trust `kind: "hooks_trust"` (`hooks-trust.ts:49-63,185-195`); `interactive: true` hard-coded (`local-runtime.ts:300`) | changed | `:187`; `interactive` is now a dep, default true (`local-runtime.ts:1357-1361,1380`) |
| 49 | The seed is one-shot (`local-runtime.ts:329-333`) | **false** | `attachTo`/open take a record per call (`:130-150`) |
| 50 | MCP connects once per worker (`worker.ts:75`) | moved | `worker.ts:11-15`. In-process, MCP is read per agent build (`oneshot-session.ts:80-91`) |
| 51 | Pod setup confirmations need a TTY (`main.ts:758`) | moved | `isTTY` seam `main.ts:733` (not re-proved) |
| 52 | `dispose` closes sessions (`local-runtime.ts:376-383`); `FLUSH_ON_EXIT_TIMEOUT_MS` 3 s | moved | `dispose` `:1676`; constant `:333` |
| 53 | `untrustedText` | moved | `cli/src/untrusted-text.ts:12` |

Score: 53 claims. **4 false** (3, 14, 34, 49), and each one makes the adapter
cheaper. **6 changed**. **43 held or moved**, the moves mostly from file
growth (`remote-client.ts` is now 5 792 lines).

### ACP and Zed today, against what the adapter needs

| ACP v1 (SDK 2.12.1, stable) | tentacle | Adapter consequence |
|---|---|---|
| `initialize`: agent caps `loadSession`, `promptCapabilities{image,audio,embeddedContext}`, `mcpCapabilities{http,sse}`, `sessionCapabilities{list,resume,close,delete,…}`, `auth{logout}` | — | The adapter answers itself, **before** loading the stack (F7) |
| `session/new {cwd, mcpServers, additionalDirectories?, systemPrompt?}` → `{sessionId, modes?, configOptions?}` | Daemon place: `pickDaemon({cwd})` (`serve-pick.ts:66`); the daemon ignores a client `cwd` (`session-host.ts:5-7`) | A `cwd` that is not the daemon's project is a loud error (F10) |
| `session/prompt` → `{stopReason: end_turn\|max_tokens\|max_turn_requests\|refusal\|cancelled}` | `send` generator; ours adds `max_iterations`, `max_token_budget`, `error` | `max_iterations`→`max_turn_requests`; `max_token_budget`→`max_tokens`; `error` → JSON-RPC error |
| `session/request_permission {sessionId, toolCall: ToolCallUpdate, options[{optionId,name,kind: allow_once\|allow_always\|reject_once\|reject_always}]}` → `cancelled \| selected` | Broker requester; `toolCallId` present, `sessionId` absent | Add `sessionId` (F2). The ask carries the full `ToolCallUpdate` (F1). "Always" = scope `session`, remembered daemon-side (the agent owns it, as ACP says) |
| `ToolCall {toolCallId,title,name?,kind,status,content[content\|diff\|terminal\|session],locations,rawInput,rawOutput}` | `tool_start`/`tool_phase`/`tool_result`; diff as `text/x-diff` | `kind`/`locations` derived from name + args (pure). Diff rebuilt from hunks (v2b). `terminal` not used: shells run where the code is |
| `subagent_update` + content `{type:"session"}`, client cap `subagents` | `agent_task` + `subagent_*` events, background `sa-N` | v1: one `tool_call` per `agent_task`, child labels as updates. v2d: ACP sub-agent sessions if the client declares `subagents` |
| `notice {severity,title,description?}`, **only if** the client declared `session.notices` | job exits, wake turns, context notices | `notice` when declared, else an agent message (the spec's fallback). Never dropped silently (F12) |
| `available_commands_update`, `session_info_update`, `usage_update{used,size}` | `session/skills`, `session_title`, `agent_usage` | v1 |
| `session/list`, `session/resume` (MUST NOT replay), `session/close`, `session/load` (MUST replay) | `session/list`, `attachTo`, close/detach, snapshot | v1b: list/resume/close. `load` (replay from snapshot) is v2e |
| `mcpServers` (stdio MUST be supported; http/sse by capability) | Daemon: its own MCP. In-process: per-build MCP (`oneshot-session.ts:80-91`) | **Known spec gap in the daemon place**: say so in the session, never silently. Honoured in the in-process place (v2a) |
| `authMethods`: `agent` (via `authenticate`) or `terminal` (the client runs the agent binary in a terminal) | Config + key commands | v1: `[]`. Later: a `terminal` method that runs first-run setup |
| `$/cancel_request` (answer with a valid result or `-32800`) | Router `abort` when answered elsewhere | Withdraw Zed's dialog when the phone or TUI answered (F4) |
| `session/set_mode`, `session/set_config_option` | Auto-accept, model switch | v2 (modes = auto-accept; config option = model) |
| `fs/*`, `terminal/*` | Host filesystem and shells | Unchanged (risk 6): out of scope |

Zed (docs, fetched today): the settings key is `"agent_servers"` →
`{ "<Name>": { "type": "custom", "command", "args", "env" } }`; every example
carries `"type": "custom"`. ACP logs are under `dev: open acp logs`, and
`zed: acp registry` lists agents. The docs do **not** say whether Zed runs one
process per thread or per project, nor whether it uses list/resume, sub-agents,
notices, or caches "always allow". Spike B answers those.

### Option A: make the internal wire ACP (rejected, unchanged)

ACP moved toward us (list/resume, sub-agents, notices), but its core stays
single-connection. A permission is a request bound to the one client that
received it. There is still no `model/stream` (the pod reverse tunnel, §7),
no multi-client attach and no `seq` replay. Adopting it would undo ADR-004's
"a permission is session state", or leave ACP plus our extensions after a
full migration.

### Option B (updated): an ACP frontend over `SessionController`

```
Zed ──ACP/stdio──▶ tentacle acp ─ acp-map (pure) ─▶ SessionController ─▶ RemoteClient ──RPC──▶ place
                     │  ordered outbound queue                                         ├─ v1: the project's `serve` daemon (WS, persist:false)
                     └─ ONE PermissionBroker(holdUntilSet) ◀── requester = ACP request_permission
                                                                                       └─ v2a: in-process SessionHost (oneshot shape, laptop persists)
```

- **One session path (§7).** The adapter is one more `createLocalRuntime`
  consumer, like the TUI, the one-shot and the hop. No agent loop and no
  `send` logic are copied.
- **Logic in pure modules (§7).** `acp-map.ts` is React-free and
  table-tested. It covers updates, `kind`/`locations`, stop reasons, prompt
  flattening, permission options and outcomes, and the notice-or-message
  rule. `acp.ts` only wires: the SDK, stdin/stdout, the session map, the
  queue.
- **Single broker (§7).** Exactly one `PermissionBroker(undefined,
  {holdUntilSet: true})` per process, given to every runtime it creates. Its
  requester routes by `options.sessionId` to that ACP session. A missing
  requester hangs; it never approves.
- **Persistence (§7).** In the daemon place the adapter writes **nothing**:
  the daemon owns the session file, as with the hop (`persist: false`,
  `hop-targets.ts:401-402`). Closing Zed **detaches**; it never closes or
  archives (`hop-targets.ts:311-312`). In-process (v2a) is the one-shot's
  laptop log, `<uid>.jsonl`, under the lock.
- **stdout is the channel.** `acp` is dispatched before anything can print.
  Diagnostics go to stderr only. `initialize` is answered by a light entry,
  and the stack is imported at the first `session/new` (F7).

**The load-bearing assumption.** An ACP frontend can be a
`SessionController` consumer built by `createLocalRuntime`, with exactly one
held broker whose requester is ACP `session/request_permission`, in either
place, with **no daemon, protocol or agent-loop change** (so no
`PROTOCOL_VERSION` note). Proof:

- In-process: Spike A below, a compiled binary, a full permission round-trip.
  Precedent: `oneshot-session.ts:70-121`.
- Daemon: Spike A, daemon variant, from source against a throwaway
  `tentacle daemon --no-relay`. Precedent: `hop-targets.ts:392-414`.
- Not yet proven: the daemon variant **inside the compiled binary**. That is
  Implementation step 1, through `scripts/build.ts`.

### Spike A (re-run 2026-12-05): PASS, both places

Setup: Bun 1.4.3, macOS arm64, `@agentclientprotocol/sdk@2.12.1` + `zod@4.6.7`
(exact) in `spike/node_modules`. The workspace packages resolve zod 3.23.8
(checked with `Bun.resolveSync`). `spike/acp-real.ts` is the SDK agent with the
oneshot-shaped session factory, and `ACP_PLACE=daemon` switches it to the
hop's daemon dial. `driver.ts` is a raw-JSON ACP client with no SDK, plus a
fake OpenAI-compatible SSE model (the `cli/test/main.test.ts:46-71` fixtures:
`fs_write out.txt`, then text). `build-spike.ts` compiles with **the same
options as the real binary** (`buildBinary`: yoga-wasm embed, version
`define`s, minify; `pod-binary-build.ts:102-171`) and re-signs.

The core of the wiring, which Implementation reuses (the spike, condensed):

```ts
const broker = new PermissionBroker(undefined, { holdUntilSet: true });
broker.setRequester(async (req, options) => {
  const r = await conn.client.request("session/request_permission", {
    sessionId: current, // ← v1 needs options.sessionId (F2)
    toolCall: { toolCallId: options?.toolCallId ?? "pending", title: req.title },
    options: [/* allow_once, allow_always (scope session), reject_once */],
  }, { signal: options?.signal });
  if (r.outcome.outcome !== "selected") return { allowed: false, dismissed: true };
  return r.outcome.optionId === "deny" ? { allowed: false }
    : { allowed: true, scope: r.outcome.optionId === "session" ? "session" : "once" };
});
// session/new, in-process: loadConfig({cwd: params.cwd, scaffold:false}); SessionHost + Connection
// over createChannelPair; createLocalRuntime({permissions: broker, interactive:false, …}).createSession()
// session/new, daemon: pickDaemon({records, cwd}) → webSocketChannelFactory(url) →
// createLocalRuntime({persist:false, daemonKind:"serve", permissions: broker, …}).createSession()
```

Results (paths shortened to `<repo>`, ids cut):

```
# compiled binary, in-process place
-> initialize {protocolVersion:1, clientCapabilities:{…, zedFuture:1}}
<- result {protocolVersion:1, agentCapabilities:{loadSession:false, promptCapabilities:{embeddedContext:true}}, authMethods:[]}
-> session/new {cwd:"<repo>/.tentacle/tmp/acp-adapter/ws-bin", mcpServers:[]}
<- result {sessionId:"ef4c…"}
-> session/prompt {prompt:[{type:"text", text:"write out.txt"}]}
<- session/request_permission {toolCall:{toolCallId:"call_write", title:"Write a file"}, options:[…]}   ← BEFORE the tool_call
-> result {outcome:{outcome:"selected", optionId:"once"}}
<- session/update tool_call {toolCallId:"call_write", title:"fs_write", kind:"edit", status:"pending", rawInput:{path:"out.txt",…}}
<- session/update tool_call_update {status:"completed", content:[… "wrote 16 bytes to out.txt (+1 -0)"]}
<- session/update agent_message_chunk "Done. File written."
<- result {stopReason:"end_turn"}
-> session/nope  <- error -32601
{"ok":true,"exit":0,"nonJson":0,"modelCalls":2,"outTxt":"hello from agent",
 "stderr":["up, bun 1.4.3, imports evaluated at 2600 ms…","session … cwd=<ws-bin> (launch cwd $TMPDIR)","stdin closed, sessions disposed, exit 0"]}

# from source, daemon place (throwaway `tentacle daemon --no-relay`, temp config dir)
<- session/update tool_call {toolCallId:"call_write", …}                     ← this time BEFORE the ask
<- session/request_permission {toolCall:{toolCallId:"call_write", …}}
… tool_call_update completed, agent_message_chunk, result {stopReason:"end_turn"}
{"ok":true,"exit":0,"nonJson":0,"modelCalls":3,"outTxt":"hello from agent",
 "stderr":["… imports evaluated at 2324 ms …","daemon session … via ws://127.0.0.1:<port>", "… exit 0"]}
daemon log: listening → connection-open → connection-close
```

What Spike A shows:

- The SDK (zod 4) and the stack (zod 3) coexist in one compiled binary.
- The launch `cwd` ($TMPDIR) differs from `session/new.cwd`, and the session
  ran in `session/new.cwd`: risk 8 is handled by loading the config per
  `session/new`.
- No non-JSON line ever reached stdout.
- EOF disposes cleanly. In the daemon place, the daemon sees a detach, not a
  close.
- The ask-before-announce order is a **race** (F1): both orders appeared.
- The first compiled build, with a plain `bun build --compile`, died with
  `Cannot find module './yoga.wasm'`. The stack pulls Ink in through `cli`
  imports, so `tentacle acp` must be built by `scripts/build.ts`. It is: it
  lives in `main.ts`.

Limits:
- The daemon place was not run compiled.
- `modelCalls: 3` in the daemon place is the daemon's own auto-title call
  (its config). It was not investigated further.
- The 2.3–2.6 s import time is unexplained (row 9 of the refresh).

### Failure modes (v1, daemon place unless noted), and how each converges

- **F1 — permission before `tool_call`.** The pump and the requester race. An
  orphan ask may render without context, or not at all; that is Spike B
  `orphan`. Fix:
  - one ordered outbound queue;
  - the requester first waits until the pump has emitted the `tool_call` for
    `options.toolCallId`, or the turn's stream has ended;
  - the ask then carries the full `ToolCallUpdate` (`title`, `kind`,
    `rawInput`) from that announce, so it is self-contained either way
    (Spike B `inline`).

  Test: a deterministic reorder through a fake.
- **F2 — two Zed threads.** Without `sessionId` in `PermissionRequestOptions`
  an ask can be routed to the wrong thread. Fix: carry `sessionId` from
  `RouterAction` into the options (`remote-client.ts:5718` plus the field in
  `core/src/permission.ts:296`, display-only like `toolCallId`). Test: two
  sessions, each ask on its own thread.
- **F3 — `cancelled` outcome without `session/cancel`.** `DISMISSED` sends
  nothing, and the daemon has no timeout, so the turn would stay suspended
  forever. Fix: on a `cancelled` outcome the adapter cancels that turn
  (`session/cancel{turnId}`). Test: the turn ends `cancelled`.
- **F4 — answered elsewhere** (phone, TUI, another Zed). The router aborts the
  prompt's signal, the SDK sends `$/cancel_request`, and Zed should close the
  dialog (Spike B `withdraw`). If Zed ignores it, its later answer finds the
  request settled: harmless, nothing is sent.
- **F5 — a second broker.** A wiring mistake hangs (`holdUntilSet`); it never
  approves. Test: a daemon-side `SpyBroker` (`engine-runtime.test.ts:254`
  pattern), mutation-checked.
- **F6 — stdout pollution.** A stray write corrupts the frame stream. Fix:
  dispatch `acp` before any output and keep `io.out` unused. Test: "stdout
  carries only valid ACP frames" across startup, bad flags, a bad config, no
  daemon, a refused daemon and a version skew (`main.test.ts:79-83` pattern).
- **F7 — slow `initialize`.** 2.3–2.6 s in the spike. Fix: a light `acp`
  entry answers `initialize`, then dynamic-imports the stack at the first
  `session/new`. Test: the compiled binary answers `initialize` in under
  300 ms.
- **F8 — no daemon, a refused daemon, version skew or a token refusal.** Each
  is a JSON-RPC error on `session/new`, worded as the hop words it
  (`hop-targets.ts:335-345,378-385`, `explainVersionMismatch`). Never stdout
  text, never a hang. Whether a missing daemon is started is D3.
- **F9 — the daemon link drops mid-turn.** The redial is the same
  `channelFactory` as the hop's. The turn keeps running daemon-side, so the
  session survives. If the redial fails, the pending `session/prompt` gets a
  JSON-RPC error, and v1b can resume the session later.
- **F10 — `cwd` mismatch.** `session/new.cwd` is not the daemon's project (the
  daemon ignores a client `cwd`). Loud error, never a session in the wrong
  folder.
- **F11 — a prompt during a turn.** `TurnInProgress` (`hosted-session.ts:4566`)
  → JSON-RPC error. Whether Zed queues or cancels first is Spike B `slow`.
  Steering is v2.
- **F12 — updates outside a prompt.** Wake turns, background exits, and turns
  another device started on the same daemon session. ACP has no unsolicited
  turn. Rule: a `notice` if the client declared `session.notices`, else an
  `agent_message_chunk`. Spike B `background` shows whether Zed renders it.
  Never dropped silently.
- **F13 — Zed quits or EOF.** Dispose **detaches**, never closes (daemon
  place). In-process (v2a): flush for at most `FLUSH_ON_EXIT_TIMEOUT_MS`.
- **F14 — content we cannot take** (audio, images in v1). `InvalidParams`,
  never dropped; advertise `image: false` until v2c.
- **F15 — "Allow always".** It maps to scope `session`, kept daemon-side.
  Whether Zed also caches it on its own side is Spike B `match` ×3.
- **F16 — editor `mcpServers` in the daemon place.** They cannot be attached
  (the daemon owns MCP). Tell the user once per session (F12 rule); honour
  them in v2a. This is a known ACP spec deviation ("stdio MUST be
  supported"), documented.
- **F17 — `hooks_trust` asks.** Declined with a visible message: run the TUI
  once to trust (D2).
- **F18 — SDK churn.** Pin exact, import the stable entrypoint only, and keep
  the SDK behind `acp.ts`. A Renovate-style bump is a reviewed change.

### Proposed phasing and v1 size

| Phase | Scope | Size · Blast |
|---|---|---|
| **v1a** | `tentacle acp` on the project daemon. `acp-map.ts` (pure) + `acp.ts`; `initialize` before the import; new/prompt/cancel; updates (`text`, `thought`, `tool_call`/`_update` with `kind`/`locations`, `agent_task` as a tool call, commands from skills, title, usage); permission reshape; the F1 queue; `sessionId` in the broker options (F2); F3/F4; the daemon dial **extracted** from `daemonTarget` into one shared function (the hop and `acp` both use it); `acp` in `ARGS`/`SUBCOMMANDS`; SDK 2.12.1 exact in `packages/cli` | **M · load-bearing** |
| **v1b** | `sessionCapabilities{list,resume,close}`: `session/list` → `RemoteClient.sessionList` (`remote-client.ts:1478`); `resume` → `attachTo` (no replay, as ACP requires); `close` → detach. This **is** "remote-control sessions in Zed": a session started in the TUI or on the phone opens in Zed | **S · cross-module** |
| v2a | In-process place (`tentacle acp --local`, no background service): the one-shot factory generalised. Laptop persistence. Editor `mcpServers` honoured per session | M · load-bearing |
| v2b | Diffs: rebuild `oldText`/`newText` from the hunks of `text/x-diff` | S · contained |
| v2c | Images: ACP `image` → blob upload → `attachment` ref (protocol 23 path) | S–M · cross-module |
| v2d | Sub-agents as ACP sessions (`subagent_update`, content `session`) when the client declares `subagents` | S · contained |
| v2e | `session/load` (replay from snapshot); modes = auto-accept; config option = model | M · cross-module |
| v3 | Pod place (`run`/`attach`): `untrustedText` on every pod string, TTY-free setup | M · load-bearing |
| later | `--connect <paired computer>` over the relay (PQ E2E channel): a channel factory swap | S–M · load-bearing |

**v1 = v1a (M) + v1b (S): M overall, split into two branches so neither is
L.** Estimate: `acp-map.ts` about 350 lines, `acp.ts` about 300, the daemon-dial
extraction about 60 moved, `client`/`core` about 5, plus about 600 lines of
tests. Nothing changes in the agent loop, the daemon or `@tentacle/protocol`.
That is an estimate from code reading plus the spike, not a measurement.

Windows: the stdio path is the same. `Bun.stdin.stream()` framing on Windows
has not been run. Run the compiled-binary handshake test on the Windows test
PC before shipping v1a.

### Tests v1 needs (for Implementation)

- Table tests for `acp-map`, both directions, with fixtures from the Spike B
  capture, unknown ACP fields included.
- End-to-end over a fake stdio pair and a fake daemon (`SessionHost` + scripted
  agent): initialize → new → prompt streaming → tool call → permission → 
  `end_turn`. Plus: cancel → `cancelled`; a `cancelled` outcome → the turn
  ends (F3); a turn error → a JSON-RPC error.
- F1 reorder, F2 two sessions, F4 answered elsewhere → `$/cancel_request`.
- F5 single broker with a separate daemon-side spy, mutation-checked.
- F6 stdout-only-frames; F7 `initialize` latency on the real
  `scripts/build.ts` output; F8/F10 refusals as JSON-RPC errors.
- v1b: list/resume/close against the fake daemon; resume never replays.

### Spike B — the real Zed exchange (prepared, not run)

No Zed setting was edited and Zed was not launched. Files are in
`<repo>/.tentacle/tmp/acp-adapter/`:

- `capture-agent.ts`: dependency-free; logs every frame with timestamps, argv
  and the launch `cwd` to `zed-capture.jsonl`.
- `zed-settings-snippet.jsonc`, `OWNER-STEPS.md`.
- `spike/smoke-capture.ts`: the smoke test without Zed.

It advertises `loadSession`, `image`, `embeddedContext`, `mcp.http` and
`sessionCapabilities{list,resume,close}`, so the log shows which ones Zed
actually uses. Smoke test without Zed: **all 20 scenarios end as scripted,
and every agent→client frame validates against the SDK 2.12.1 zod schemas**
(`invalid: []`). The smoke log was deleted, so the owner starts from an empty
file.

Settings snippet (paste inside Zed's `settings.json`, remove afterwards):

```jsonc
"agent_servers": {
  "Tentacle capture": {
    "type": "custom",
    "command": "<absolute path to bun>",
    "args": ["run", "<repo>/.tentacle/tmp/acp-adapter/capture-agent.ts"],
    "env": {}
  }
}
```

Owner steps (in `OWNER-STEPS.md`):

1. Zed → `zed: open settings`, paste `zed-settings-snippet.jsonc` (this folder), save.
2. Open a throwaway project (NOT tentacle). Agent panel → new thread → "Tentacle capture".
3. Send, one per message: hello · match (Allow once, then match again with Allow always, then match a third time) · orphan · inline · parent · subagent · trust · withdraw (wait 10 s).
4. Then: diff · plan · usage · title · notice · fail · refuse · maxturn · fswrite · background (wait 5 s).
5. `@`-mention a file + "hello"; paste an image + "hello"; type `/` and look for capture-check.
6. Send `slow`, press Stop; send `slow` again and type a new prompt while it streams.
7. Open a 2nd thread, then a 2nd Zed window on another project; `hello` in each. Look for a thread list / history (resume).
8. `dev: open acp logs` → note anything red. Close the threads, quit Zed.
9. Remove the snippet. Note per step what you SAW (rendered? prompt? error?) + Zed version (1.24.4 here).
10. Hand back `zed-capture.jsonl` (this folder) + your notes. It holds what you typed: use a throwaway project.

What each scenario decides:

| Scenario | Decides |
|---|---|
| `orphan` / `inline` | F1: is an ask for an unannounced id shown, and does a self-contained `ToolCallUpdate` render? |
| `match` ×3 | F15: is the ask bound to the call? Does Zed cache "always" on its own side? |
| `parent` / `subagent` | Sub-agent asks; whether Zed renders `subagent_update` and content `session` (v2d) |
| `withdraw` | F4: does `$/cancel_request` close the dialog? |
| `notice` / `background` | F12: does Zed declare `session.notices`? Does a chunk after `end_turn` render? |
| `slow` + Stop / + a new prompt | F11: cancel-then-prompt, a queue, or a concurrent prompt? |
| `diff` / `plan` / `usage` / `title` | Rendering of the v1 and v2 updates |
| `fswrite`, `@`-mention, image | Client capabilities and prompt block shapes (`resource` vs `resource_link`) |
| 2 threads / 2 windows | One process per thread, per window, or per Zed? Launch `cwd` vs `session/new.cwd` (F10, D3) |
| history / resume | Does Zed call `session/list`/`resume`/`load` (v1b vs v2e)? |

## Implementation

*(empty until promoted to `feat/acp-adapter-v1a`)*

## Execution

*(empty until promoted)*

## Review — refresh 2026-12-05

*— claude-opus-5-5, 2026-12-05*

Not independent: the same agent wrote the refresh. A real fresh-context Review
stays mandatory before promotion (§10, load-bearing).

**Verdict (proposed, owner decides): go-after-Spike-B.** Reject Option A.
Promote Option B v1a (M) once the capture is back and D1–D5 are decided, as
the next free code-task slot (§10). v1b (S) follows on its own branch. It is a
**no-go** only if Spike B shows that Zed loses or mis-renders asks for
announced calls (`match`) and also ignores self-contained ones (`inline`); in
that case permissions cannot be made reliable without Zed changes.

**What holds:**
- Option B's shape. It got cheaper: a precedent for each place
  (`oneshot-session.ts`, `daemonTarget`); `toolCallId` and `interactive`
  already plumbed; no fallback to guard; images possible.
- No daemon, wire or agent-loop change for v1.
- The SDK in a binary built the real way.

**What did not hold:**
- 4 of 53 claims are false and 6 are partly wrong (table).
- "In-house ACP is viable": the schema now moves about every week (203
  definitions).
- D1(b) no longer fixes anything (the GHSA has no 3.x fix).
- The 2026-10-30 Spike A missed the ask/announce race and the yoga-wasm build
  requirement.

**How the work behaved (self-report):**
- The spikes found the race and the build trap that reading had missed.
- One wrong lead was caught and fixed: "the binary already ships zod 4" was
  disproved by `cli/package.json:31-33` before it reached a decision.
- Two throwaway daemons were orphaned by a driver crash and stopped by a
  targeted script; none is left running.

**Still unverified, and how:**
- All Zed behaviour: the Spike B table.
- The daemon place inside the compiled binary: Implementation step 1.
- The cause of the 2.3–2.6 s import time: measure `tentacle acp` `initialize`
  on the real build (F7 test).
- SDK + zod 4 inside *our* workspace (`bun add` in `packages/cli`, then
  `bun run check` and the compile). So far only proven in a side folder that
  imports the workspace sources.
- Windows stdio: the handshake test on the Windows test PC.
- The v1 size: an estimate.

### Owner decisions

- **D1 — how to take the SDK.**
  - (a) SDK 2.12.1 exact in `packages/cli`, with zod 4.6.7. That is the
    patched version, already in `bun.lock`. It makes a second zod copy in the
    binary (+~0.3 MiB measured 2026-10-30); the 11 workspaces stay untouched.
  - (b) Bump the workspaces to 3.25.76: struck. It does not fix
    GHSA-mrhx-c7xc-m3w5 (dep-audit §A1).
  - (c) In-house on `RpcPeer`: we would own a schema that changes almost
    every week.

  **Recommendation: (a).** The dep-audit keeps zod 3 plus a pre-zod guard and
  puts zod 4 in its own L eval. If that eval lands, the two copies collapse to
  one with no adapter change. The SDK parses only what the local editor sends,
  and it does so with the patched zod.
- **D2 — project hooks asked in Zed.**
  - (a) Decline with a visible message (trust once in the TUI).
  - (b) Ask through a synthetic tool call.

  **Recommendation: (a).** The `interactive: false` path already exists
  (`local-runtime.ts:1357-1361`). Revisit with Spike B `trust`.
- **D3 (reshaped) — which place v1 drives.**
  - (a) The project's `serve` daemon, **started local-only** (`--no-relay`)
    if none runs. The person configuring `tentacle acp` in Zed is the
    consent; Zed is told in the first session.
  - (b) The daemon, but refuse with "start one: tentacle daemon" if none
    runs.
  - (c) In-process first (zero setup, laptop persistence, editor MCP
    honoured).

  **Recommendation: (a).** It is the smallest adapter: it writes nothing,
  builds no agent and wires no MCP or hooks, and every §7 persistence rule is
  the daemon's, unchanged. Sessions outlive Zed and are visible on the phone
  and in the TUI. v1b (list/resume/close) becomes almost free. (c) follows as
  v2a for people without a background service.
- **D4 — order.** The detach series has landed. **Recommendation:** run
  Spike B now (it touches no code). Promote v1a as the next code task when
  the slot frees, with an Opus executor and a fresh-context Opus review
  (load-bearing). v1b goes right after it.
- **D5 (reshaped) — remote-control sessions in Zed (v1b) in the first
  release?** **Recommendation: yes.** It is S, it is the feature that makes
  Zed more than a panel, and it needs only stable ACP methods.
