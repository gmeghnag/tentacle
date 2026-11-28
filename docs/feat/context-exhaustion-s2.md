# feat/context-exhaustion-s2 — clamp `max_tokens` to the room left, call a full window "context full", learn the server's window

> **Status:** implementation (APPROVED — orchestrator decisions below, delegated by the owner)
> **Branch:** `feat/context-exhaustion-s2`
> **Type:** feat · **Size:** L · **Blast:** load-bearing (provider request shape + error mapping + agent loop) · **Suited:** Opus plan / exec / review; Review mandatory fresh-context
> **Changelog:** `changelog.d/context-exhaustion-s2.fixed.md` — one bullet, e.g. `- **A full context window is no longer mistaken for the output limit.** Each request asks for at most the room the window has left; a round that stopped (or was refused) because the context is full ends the turn saying so instead of asking the model to "continue", and \`/context\` shows the window configured · on the server · in use.`

Slice 2 of 5 of `docs/eval/context-exhaustion.md` (pattern point 2, Files row 2;
Owner decisions Q3 + Q3 addendum + Q4). Slice 1 (`packages/core/src/context-budget.ts`)
is merged and is REUSED as-is: `planContextBudget`, `effectiveWindow`,
`classifyStop`, `isContextRefusal`, `isContextFull`. **Out of scope** (later
slices): compaction (s3), the recovery ladder and the warn/ultimatum
instructions (s4), `turn_notice` (s5), the phone's meter display (s2b).

## Context

*— claude-opus-5-5, 2026-11-28*

On 27/11 Qwen on llama.cpp (`n_ctx` 130048, config `contextWindow` 115000,
`maxTokens` 32768) stopped `finish_reason: length` after ~1k tokens because the
WINDOW was full, and tentacle told the user "output limit" and re-asked the
model to "continue" — a doomed round, then empty nudges, then a silent end.
Three facts of today's code make that happen:

1. The agent loop never sizes the request: its `ChatRequest` carries no
   `maxTokens` (`packages/agent/src/agent.ts:1694-1702`), so the provider sends
   the configured cap unconditionally (`packages/providers/src/openai-provider.ts:580-582`),
   whatever the prompt already occupies.
2. Every `length` stop is treated as the output limit and re-asked once
   (`agent.ts:1835-1845`, `:1942-1953`, `MAX_TRUNCATION_REASKS` `:278`); a
   server's refusal of an over-long prompt surfaces as a raw `ModelRequestError`
   / `ModelServerError` (`agent.ts:1755-1789` rethrows).
3. The window used is the config's only (`packages/cli/src/wiring.ts:952`); the
   server's real `n_ctx` is never read. Anthropic's own
   `model_context_window_exceeded` stop maps to `stop` — a completed reply
   (`packages/providers/src/anthropic-provider.ts:66`, `:425-430`).

**Repro** (2026-11-28, current `main` = this branch's base; script in
`<repo root>/.tentacle/tmp/context-exhaustion-s2/repro.ts`, run from the
worktree root as `bun <repo root>/.tentacle/tmp/context-exhaustion-s2/repro.ts`;
the `Agent` import is relative to that folder):

```ts
// The 27/11 shape: window 115000 configured, the round stops `length` after
// ~1k tokens because the prompt already fills the window.
import type { ChatRequest, ModelProvider, StreamEvent } from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { Agent } from "../../worktrees/context-exhaustion-s2/packages/agent/src/index.ts";

const sent: (number | undefined)[] = [];
let round = 0;
const model: ModelProvider = {
  id: "llama-full",
  async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
    sent.push(req.maxTokens);
    round++;
    yield { type: "reasoning", delta: "thinking…" };
    yield { type: "done", stopReason: "length",
      usage: { promptTokens: 113_900 + round, completionTokens: 1_000 } };
  },
};
const agent = new Agent({
  model, tools: new ToolRegistry(),
  env: { id: "n", exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
    readFile: async () => "", writeFile: async () => undefined },
  contextAwareness: { window: 115_000, stepPercent: 1 },
});
const events: string[] = [];
try {
  for await (const e of agent.runMessages([{ role: "user", content: "resettati e vai avanti" }], "s1")) {
    if (["truncated_reply", "context_note", "turn_end", "empty_turn"].includes(e.type)) events.push(JSON.stringify(e));
  }
} catch (error) { events.push(`threw ${(error as Error).name}: ${(error as Error).message}`); }
console.log("max_tokens sent per round:", sent);
console.log(events.join("\n"));
```

Output:

```
max_tokens sent per round: [ undefined, undefined, undefined, undefined ]
{"type":"truncated_reply","reason":"length","retrying":true}
{"type":"context_note","text":"Your previous reply was cut off at the output limit. Continue from exactly where it stopped — no preamble, no repetition of what you already wrote.","reason":"continue"}
{"type":"truncated_reply","reason":"length","retrying":false}
{"type":"context_note","text":"Continue with the task.","reason":"continue"}
{"type":"truncated_reply","reason":"length","retrying":false}
{"type":"truncated_reply","reason":"length","retrying":false}
{"type":"empty_turn"}
{"type":"turn_end","reason":"end_turn"}
```

Four model calls for a window that was full before the first; the user is told
"output limit" four times and the turn ends `end_turn` with nothing. Target
after this slice: ONE call (or zero, pre-flight), no "continue", the turn fails
with a message that says the context is full and what to do.

## Implementation

*— claude-opus-5-5, 2026-11-28* — **APPROVED** (orchestrator, owner-delegated; no choice below weakens an AGENTS §7 trust rule)

### Load-bearing assumption

**`ChatRequest.maxTokens`, set by the agent loop per request, is what every
provider sends as `max_tokens` — including through the pod tunnel — so the
clamp needs NO provider change and NO wire change.** Proven:

- `ChatRequest.maxTokens` exists (`packages/core/src/model.ts:290`) and the
  loop's request does not set it today (`agent.ts:1694-1702`; final request
  `:2051-2061`).
- OpenAI-compatible: `const maxTokens = req.maxTokens ?? defaultMaxTokens`
  (`openai-provider.ts:580-582`). Anthropic: `req.maxTokens ?? defaultMaxTokens
  ?? ANTHROPIC_DEFAULT_MAX_TOKENS` (`anthropic-provider.ts:668`).
- Pod tunnel: `WireChatRequestSchema.maxTokens` (`packages/protocol/src/model.ts:94`,
  positive int), sent by `ProxyModelProvider` (`packages/daemon/src/proxy-model.ts:110`),
  and the laptop serves the request spread as-is (`packages/client/src/remote-client.ts:2888`).
- The repro above shows the agent sends `undefined` today (red baseline).

The second fact the slice leans on — **the loop already knows the prompt size**
— is `estimateUsed(history, tools, anchor, counter)`
(`packages/agent/src/context-awareness.ts:148-161`): the provider's last measured
`promptTokens` (anchored at `agent.ts:2175-2180` from every `done` with usage,
`:1740-1744`) plus a counted delta. `include_usage` is requested
(`openai-provider.ts:565`), so llama.cpp reports `usage` on a `length` stop.

### Preconditions

- Slice 1 API (`packages/core/src/context-budget.ts`): `planContextBudget({window, promptTokens, configuredMaxTokens})`
  `:60-90` (margin 2 %, floor 4096, `level` `full` when room < floor; `maxTokens`
  is 0 when `full`); `effectiveWindow(config, server?)` `:111-116` (min; a larger
  or invalid server value ignored — Q3); `classifyStop` `:151-186`;
  `isContextRefusal` `:205-246` (structural: `ModelRequestError` 400 /
  `ModelServerError`); `isContextFull` `:273-275`. Exported from `@tentacle/core`
  (`packages/core/src/index.ts:31`).
- `AgentConfig.maxTokens` is NOT an output cap: it is the whole-conversation
  token budget (`agent.ts:676-682`). The output cap lives in the PROVIDER's config
  (`openai-provider.ts:50-51`, `anthropic-provider.ts:74-75`, built by
  `packages/cli/src/model-provider.ts:59`, `:77`). Do not reuse the agent field.
- `ModelProvider` already has one optional capability with a forwarding
  pattern: `countTokens?` (`core/src/model.ts:314-327`), forwarded by
  `RetryingModelProvider` (`packages/providers/src/retry.ts:167-180`) and by the
  `/model` switch (`model-provider.ts:116-124`); `ProxyModelProvider` implements
  its own (`proxy-model.ts:210-223`). New optional members follow that pattern.
- The window the agent counts against: `contextAwareness.window` /
  `contextPrune.window` getters on `mainWindow()` (`wiring.ts:952`,
  `:1071-1094`); a sub-agent overrides it with its model's window
  (`packages/agent/src/subagent.ts:593-601`).
- A failed turn's error crosses as its message on the existing path; no
  consumer matches `ModelStreamCutError` by type outside the agent
  (`packages/core/src/truncation.ts:89-118` is the pattern; `rg` shows only
  `agent.ts:38,1814,1824`). The TUI renders a remote failure via
  `modelErrorNotice` (`packages/tui/src/model-error.ts:40-52`, capped, untrusted).
- `session/context` exists, is read-only, bounded, concurrent with everything
  (`packages/protocol/src/session.ts:2216-2246`; daemon `hosted-session.ts:3744-3746`
  → `agent.contextUsage` `agent.ts:2212-2243`; pre-open path
  `daemon/src/session-host.ts:815-816` REBUILDS the result `{used, exact}` — it
  must carry the new field). Payloads are strip schemas: an optional field is
  free (AGENTS §7 forward compat), no `protocol.d/` note.
- The TUI reads it once per session as `ContextOpen` (`packages/tui/src/status-view.ts:18-37`,
  `app-types.ts:292`, `useSessionLink.ts:176`, `App.tsx:710`); the meter's window is
  `contextWindow` from the view model (`App.tsx:697`). Slash commands are
  one-file modules registered in `commands/registry.ts` (`/tokens`:
  `commands/tokens.ts`, `registry.ts:35,68`). There is no `/context` command today.
- llama.cpp exposes server-root endpoints already used by `countTokens`
  (root = `baseURL` minus `/v1`, `openai-provider.ts:220-256`); the eval measured
  `GET /props` → `n_ctx 130048` on the owner's server.
- A 400 is not retried by `RetryingModelProvider` (`retry.ts:126`,
  `retryableStatus`) — executor: confirm `RETRYABLE_STATUSES` excludes 400.

### Design

#### Orchestrator decisions (owner-delegated; recommended option taken)

- **D1 — The clamp is computed in the agent loop and sent as `ChatRequest.maxTokens`.**
  Only the loop knows the prompt size. Rejected: a provider-side clamp (no prompt
  size there; would duplicate the estimate per provider).
- **D2 — The configured cap comes from the provider: new optional
  `ModelProvider.maxOutputTokens?: number`.** OpenAI-compatible:
  `config.maxTokens` (undefined when not configured); Anthropic:
  `config.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS` (it always sends one).
  `max_tokens` is set on the request ONLY when the cap is known: then
  `min(cap, room)` is never above what the user already sends. **Cap unknown
  (no `model.maxTokens` on an OpenAI-compatible endpoint, or a pod's proxy) →
  `maxTokens` is NOT set** (request shape unchanged). Rejected: sending `room`
  when no cap is configured — OpenAI cloud answers 400 for a `max_tokens` above
  the model's output maximum (e.g. 120k on a 128k window).
- **D3 — The server's window is learned by an optional provider probe,
  `ModelProvider.serverContextWindow?(): Promise<number | undefined>`, at most
  once per provider instance** (memoised promise; every outcome memoised —
  "once per connection"). OpenAI-compatible: `GET <root>/props` →
  `default_generation_settings.n_ctx` (fallback top-level `n_ctx`; per-slot on a
  multi-slot server — executor: check a recorded `/props` body); on a non-2xx or
  no number, `GET <baseURL>/models` → the entry whose `id === model` with a
  numeric `max_model_len` (vLLM); otherwise `undefined`. Bounded by
  `SERVER_WINDOW_PROBE_TIMEOUT_MS = 1500`; same `authorization` header as
  `countTokens`; never throws. Anthropic: none in this slice (the configured
  window is the documented one). Pods (`ProxyModelProvider`): none in this slice
  — config window; follow-up s2c. Wrappers forward it (retry, `/model` switch).
- **D4 — A context-full stop ends the turn with a typed `ContextFullError`**
  (core, next to `ModelStreamCutError`), through the existing failed-turn path.
  No re-ask, no `truncated_reply{reason:"length"}` (its words say "output
  limit"), no new update kind (s5 owns `turn_notice`). Text already streamed is
  kept in the history exactly as the existing throw paths do
  (`agent.ts:1785-1787`, `:1811-1813`); a tool call cut this way is never run.
- **D5 — Pre-flight `full`: one bounded exact count, then refuse.** When the plan
  is `full`, ask the provider once (`countTokensBounded`, as `contextUsage` does
  at `agent.ts:2224-2233`) and re-plan; still `full` (or the provider cannot
  count) → the request is NOT sent and `ContextFullError("preflight")` ends the
  turn. This keeps a heuristic over-estimate from refusing a request that fits.
- **D6 — Display without a new update: an optional `window` field on the
  `session/context` result** — `{ configured, server?, effective }` — plus a TUI
  `/context` command, the meter on the effective window, and ONE client-side
  notice per session when `server < configured` (Q3). Phone display: s2b.
- **D7 — The effective window also feeds the model's awareness line and the
  prune threshold** (Q3: "the thresholds and the fill meter use this window"):
  the loop computes `effectiveWindow(configured, server)` per round and uses it
  wherever it used `awareness.window` / `contextPrune.window`.
- **D8 — Anthropic `model_context_window_exceeded` joins
  `TRUNCATING_STOP_REASONS` (→ `length`)**; `classifyStop` then attributes it from
  usage like any `length`.

#### The loop (agent.ts), per round

1. At the TOP of the round, before the steering drain (so the drain → build
   stretch stays synchronous): `server = await model.serverContextWindow?.()`
   (memoised; a resolved promise after the first call). Abort check after it,
   as today.
2. `window = effectiveWindow(this.config.contextBudget.window, server)`; used by
   `maybePrune` and `noteContextUsage` (D7).
3. After the request history is built: `plan = planContextBudget({ window,
   promptTokens: estimateUsed(sentHistory, tools, anchor, counter),
   configuredMaxTokens: model.maxOutputTokens })`. One private helper,
   `planRequest(...)`, used by both the round and the step-limit final request.
4. `plan.level === "full"` → D5. Otherwise, if `maxOutputTokens` is known, set
   `request.maxTokens = plan.maxTokens` (≥ 4096 by construction).
5. On `done`: `stop = classifyStop({ stopReason, usage, budget, produced })`,
   where `budget` is passed only when the cap is known OR usage arrived (so a
   pod with an unknown cap and no usage keeps today's `output_limit`).
   `isContextFull(stop)` → D4 (`stage: "length"`), BEFORE the existing
   `length`+tool-call and `cutByLength` branches. `output_limit` → today's
   behaviour, unchanged.
6. In the `catch`: `classifyStop({ error })` → `server_refused_context` →
   keep streamed text (existing rule), throw `ContextFullError("refused", …)`
   carrying the server's own words (capped). Any other error: unchanged.
7. No `contextBudget` in `AgentConfig` → none of the above (every existing
   test unchanged). `wiring.ts` always passes it (`get window() { return
   mainWindow(); }`); a sub-agent gets its model's window like
   `contextAwareness` (`subagent.ts:593-601`).

`ContextFullError` (`packages/core/src/truncation.ts`): `name =
"ContextFullError"`, fields `stage: "preflight" | "length" | "refused"`,
`used`, `window`, optional `serverMessage`; message from one pure builder, e.g.
`the context window is full (113.9k of 115k tokens): the model stopped for lack
of room, not at its output limit — not asking it to continue. Make room with
/compact or /clear, or use a model with a larger window` (preflight: "…the
next request needs ~N of W — it was not sent…"; refused: "the server refused the
prompt as larger than its context window: <server words>…").

#### `session/context` window + TUI

- `agent.contextUsage` returns `{ used, exact, window? }`, `window =
  { configured, server?, effective }` when `contextBudget` is configured (it
  awaits the memoised probe; still bounded). `session-host.ts:816` carries it.
- Protocol: `SessionContextResultSchema` gains optional
  `window: z.object({ configured: positive int, server: positive int optional,
  effective: positive int })`. Free additive field (no note); regenerate
  `protocol.json` with `bun run protocol:bump` (no notes = schema refresh only).
- TUI pure module `packages/tui/src/context-window-view.ts`:
  `describeContextWindow(info, used)` → `configured 115k · server 130k · in use 115k`
  (+ the fill), `serverWindowNotice(info)` → `Server context is 32k (config says
  115k) · using 32k` only when `server < configured`, else `null`;
  `meterWindow(contextWindow, info)` → `info.effective` when
  `info.configured === contextWindow` (same model), else `contextWindow` (a
  `/model` switch since the read makes it stale).
- `/context` (`commands/context-window.ts`, registered): reads
  `sessionRef.current?.context?.()` fresh, prints `describeContextWindow`; no
  `window` (older daemon) → `in use <contextWindow> (server window unknown)`.
- `ContextOpen` gains `window?`; the hook that sets it pushes
  `serverWindowNotice` once per session id.

### Files

Dependency order (protocol → core → providers → agent → daemon → client → cli → tui):

1. `packages/protocol/src/session.ts` — optional `window` on `SessionContextResultSchema`; `packages/protocol/schema/protocol.json` regenerated.
2. `packages/core/src/model.ts` — `ModelProvider.maxOutputTokens?`, `serverContextWindow?`.
3. `packages/core/src/truncation.ts` — `ContextFullError` + its message builder (exported).
4. `packages/providers/src/openai-provider.ts` — `maxOutputTokens` getter, memoised `serverContextWindow()`.
5. `packages/providers/src/anthropic-provider.ts` — `maxOutputTokens`; `model_context_window_exceeded` → `length`.
6. `packages/providers/src/retry.ts` — forward both members.
7. `packages/agent/src/agent.ts` — `AgentConfig.contextBudget?: { readonly window: number }`, the per-round steps above, final request, `contextUsage` window.
8. `packages/agent/src/subagent.ts` — child `contextBudget` on its window. (`session.ts:299-303` return type widened.)
9. `packages/daemon/src/session-host.ts` — carry `window` at `:816`.
10. `packages/client/src/remote-session.ts` — `context()` return type carries `window` (`:1890`).
11. `packages/cli/src/model-provider.ts` — switch forwards both members (getter on `target`); `packages/cli/src/wiring.ts` — pass `contextBudget`.
12. `packages/tui/src/context-window-view.ts` (new), `status-view.ts` (`ContextOpen.window?`), `commands/context-window.ts` (new) + `commands/registry.ts`, the notice/meter hook-up in `useSessionLink.ts` / `App.tsx` (render-only use of the pure functions).
13. `changelog.d/context-exhaustion-s2.fixed.md`.

### Failure modes

- **Probe fails / 404 / garbage / timeout** → `undefined` → config window (today's). Memoised: a restarted server with a new `n_ctx` is seen only by a new process; the classifier still catches its refusal or `length` honestly.
- **Server window larger than config** → ignored (Q3, `effectiveWindow`). Smaller → used, one TUI notice per session.
- **Estimate too high** (heuristic, no anchor) → D5's exact count decides before refusing. **Too low** → the server cuts (`length`) or refuses (400) → classified `context_full` → honest failure; margin 2 % absorbs small drift.
- **No usage on a `length` stop**: cap known → slice-1 rule 3c (the clamp was hit → `context_full` only if the WINDOW set the cap); cap unknown → budget not passed → `output_limit` (today's re-ask; never worse).
- **Output limit for real** (completion ≥ cap) → `output_limit` → unchanged single re-ask.
- **`length` with a cut tool call at a full window** → `ContextFullError` instead of `cut-tool-call`; the call is not run either way.
- **Refusal in a pod**: the error crosses the tunnel as an RPC error, not a `ModelRequestError`, so `isContextRefusal` is false → raw failure as today (follow-up s2c: structured refusal + window over the tunnel). No new pod capability, no key leaves the laptop.
- **Abort during the probe** → the existing post-await abort check ends the turn `cancelled`.
- **Steering invariant** (`agent.ts:1903-1916`): the only new await is at the round top, before the drain; nothing is added between the late drain and `turn_end`.
- **RPC peer**: `session/context` awaits a bounded, memoised probe; no lock (AGENTS §7 "don't serialize the peer").
- **Version skew**: old TUI ignores `window` (stripped); old daemon → `/context` says "server window unknown", meter unchanged. Pod↔laptop: `maxTokens` was already on the wire; an old laptop honours it.
- **Persistence**: unchanged format. A `ContextFullError` turn persists like a `ModelStreamCutError` one (streamed text kept); the awareness line's stored `window` number becomes the effective one (a value, not a format change).
- **Sub-agent at a full window** → its turn fails with `ContextFullError` through the existing child-failure report.

### Tests

Red on today's code first (§9), each on the property's assertion:

1. `packages/agent/test/context-full.test.ts` (Scripted provider, as `truncated-reply.test.ts:35-46`):
   - the repro shape (window 115000, cap 32768, `length` with prompt 113.9k + completion 1k) → exactly ONE `stream` call, no `truncated_reply`, no `context_note`, throws `ContextFullError` (`stage: "length"`). RED today: 4 calls + "continue".
   - clamp: anchored prompt 100k → `request.maxTokens === 115000 − 100000 − 2300`; small prompt → `32768`; cap unknown → `undefined` (guard).
   - pre-flight: anchored prompt 112k → zero `stream` calls, `stage: "preflight"`; with `countTokens` → 90k, the request IS sent, clamped.
   - refusal: `ModelRequestError(400, '{"error":{"message":"…exceeds the available context size…"}}')` → `ContextFullError("refused")`; an unrelated 400 → the original error (guard).
   - effective window: `serverContextWindow` → 32000 under config 115000 → clamp and awareness line use 32000; → 130048 → 115000 used.
   - real output limit (completion = cap) → today's `truncated_reply retrying:true` + one re-ask (guard, green on both).
   - final (step-limit) request is clamped too.
2. **Fake server that stops at `n_ctx`** (`packages/providers/test/context-window-e2e.test.ts`): a real `OpenAIProvider` with injected `fetch` emulating llama.cpp — `/props` `n_ctx: 8192`; `/chat/completions` streams until prompt + generated ≥ `n_ctx` then `finish_reason: length`, and answers 400 «exceeds the available context size» when the prompt alone ≥ `n_ctx` — driven by an `Agent` configured at 115000: every payload's `max_tokens` ≤ `8192 − prompt − margin`, "continue" is never sent, the turn ends `ContextFullError`. RED today.
3. Providers: `serverContextWindow` — `/props` nested + top-level, vLLM `/models` `max_model_len` for the matching id, both missing → `undefined`, timeout → `undefined`, two calls → ONE fetch; `maxOutputTokens` values; Anthropic `model_context_window_exceeded` → `stopReason: "length"` (RED today: `stop`).
4. Forwarding (mutation-checked: drop the forward → fail): `RetryingModelProvider` and `createModelSwitch` forward both members, the switch to the CURRENT target after `select`.
5. Protocol: result with and without `window` parses; `json-schema.test.ts` green after regeneration.
6. Daemon: `session/context` returns `window` for a live session AND the pre-open path (`newSessionContext`; RED if `:816` drops it).
7. TUI: table tests of `describeContextWindow` / `serverWindowNotice` / `meterWindow`; `/context` prints the line (command-level test with a fake `sessionRef`); the notice fires once per session.

Gate: `bun run check` green vs the clean lint baseline.

## Execution

*— claude-opus-5-5, 2026-11-28*

**Load-bearing check re-run: holds.** `openai-provider.ts` `req.maxTokens ?? defaultMaxTokens`; `anthropic-provider.ts` `payloadMaxTokens`; `WireChatRequestSchema.maxTokens` positive int; `ProxyModelProvider` forwards `maxTokens`; `laptopRequest` spreads the request. `RETRYABLE_STATUSES = {429,500,502,503,529}`, so a 400 is not retried. The repro reproduced on the base (4 calls, `[undefined ×4]`).

**As built, in dependency order:**
1. Protocol: an optional `window {configured, server?, effective}` on `SessionContextResultSchema` (`protocol/src/session.ts`). `bun run protocol:bump` with no notes: only `protocol.json` was refreshed and `PROTOCOL_VERSION` is unchanged. Test: `protocol/test/context-window.test.ts`.
2. Core: `ModelProvider.maxOutputTokens?` and `serverContextWindow?()` (`core/src/model.ts`); `ContextFullError` + `describeContextFull` + `ContextFullStage` (`core/src/truncation.ts`; the server's words are whitespace-collapsed and capped at 300 chars).
3. Providers: OpenAI `maxOutputTokens` getter (the config's, or undefined) and a memoised `serverContextWindow()`. It tries `/props` nested `default_generation_settings.n_ctx`, then top-level `n_ctx`, then `<baseURL>/models` with `max_model_len` for the entry whose id matches. It sends the bearer, is raced against `SERVER_WINDOW_PROBE_TIMEOUT_MS = 1500` and never rejects. Anthropic: `maxOutputTokens` (the config's or `ANTHROPIC_DEFAULT_MAX_TOKENS`), and `model_context_window_exceeded` was added to `TRUNCATING_STOP_REASONS`. `RetryingModelProvider` forwards both members.
4. Agent (`agent.ts`): `AgentConfig.contextBudget?: {window}` and the exported `ContextWindowInfo`.
   - Each round awaits `serverWindow()` at its top, before the steering drain, with an abort check after it. `maybePrune` and `noteContextUsage` take `server` and use `effectiveWindow(configured, server)`.
   - `planRequest()` (estimate; on `full`, one `countTokensBounded` and a re-plan) runs after the build. `full` → `ContextFullError("preflight")`, not sent. Otherwise `maxTokens` is set only when `model.maxOutputTokens` is known.
   - `done` usage is captured. `length` + `isContextFull(classifyStop)` → the streamed text is kept and `ContextFullError("length")` is thrown. This check runs BEFORE the cut-tool-call and re-ask branches. In the catch, `server_refused_context` → `ContextFullError("refused", server message)`.
   - The final request goes through the same plan.
   - `contextUsage` runs the bounded count and `windowInfo()` in parallel and returns `window`.
5. `subagent.ts`: the child's `contextBudget` is its model's window (when one is known), else the parent's. The return type of `session.ts` `contextUsage` is now `ReturnType<Agent["contextUsage"]>`.
6. Daemon `session-host.ts`: the not-yet-ready path is now `{ ...usage, exact: false }`, so `window` is carried.
7. Client `remote-session.ts`: `context()` now returns `SessionContextResult`.
8. CLI: `createModelSwitch` forwards `maxOutputTokens` (a getter on `target`) and `serverContextWindow`. `wiring.ts` builds `contextBudget` (a getter on `mainWindow()`) and passes it to the main agent and the sub-agent deps.
9. TUI:
   - New pure module `context-window-view.ts` (`describeContextWindow`, `serverWindowNotice`, `meterWindow`, `kTokens`). `ContextOpen.window?`.
   - New `commands/context-window.ts` (`/context`), registered after `/tokens`.
   - `CommandContext.contextWindow()` is new.
   - `App.tsx`: `askContext` pushes `serverWindowNotice` once per session (a `WeakSet` of controllers), and the meter's window is `meterWindow(contextWindow, contextOpen?.window)`.

**Drift from the Implementation (and why):**
- The fake-server e2e test lives in `packages/cli/test/context-window-e2e.test.ts`, not in `packages/providers/test/`. It drives an `Agent`, and `providers` must not import `agent`; `cli` depends on both.
- Classifying a `length` stop always passes the plan. With the cap unknown it passes `{ ...budget, clamped: false }` instead of omitting the budget. Without usage this gives the same result (`output_limit`). With usage it is stricter: rule 3c cannot claim the window set a cap that was never sent, and only measured usage (3b) can say "full". Mutation-checked.
- The step-limit final request: on a pre-flight `full` it is not sent. The `ContextFullError` thrown inside its `try` is swallowed by the existing catch, so the turn still ends `max_iterations` (that path's existing contract), not as a context-full failure.
- `pushNoticeRef`'s type was widened to take the `"warn"` level. The notice is pushed as a warning.
- Two existing literal-list tests now include `/context`, because a new command is a decision their comments ask to record: `commands-registry.test.ts`, and `commands.test.ts` (where `/co` matches `/compact`, `/copy`, `/context`).
- The Context's repro script is unchanged by design: it configures only `contextAwareness`, never `contextBudget` (the gate; `wiring.ts` always sets it). The repro shape under a budget is test 1 of `context-full.test.ts`.

**Red before green:**
- `agent/test/context-full.test.ts` against the base `agent.ts` (temporary swap from a scratch copy): **11 fail / 5 pass**. The 5 that pass are the guards, green on both by design: real output limit, cap unknown with no usage, cap unknown → no `max_tokens`, no budget, unrelated 400.
- `cli/test/context-window-e2e.test.ts` against the base agent: **2/2 fail** (`Expected: 1 Received: 2` calls; `Expected "refused" Received undefined`).
- With the change, both are green.

**Mutations (each mutated, the pinning test went red, then restored):**
| Mutation | Failing test |
|---|---|
| drop `model_context_window_exceeded` from `TRUNCATING_STOP_REASONS` | `server-window` › maps to stopReason length |
| `RetryingModelProvider.maxOutputTokens` → `undefined` | `server-window` › RetryingModelProvider forwards |
| `serverWindow ??=` → `=` (no memo) | `server-window` › two calls → ONE probe |
| switch getter reads `start` instead of `target` | `model-switch-window` › start then selected target |
| `session-host` back to `{ used: usage.used, exact: false }` | `session-context-window` › pre-open path |
| `{ ...budget, clamped: false }` → `budget` | `context-full` › cap unknown and no usage → output_limit |
| final request without `maxTokens` | `context-full` › final request is clamped too |

**Tests run (narrow; all green, 200 pass):** the new files (`context-full`, `context-window-e2e`, `model-switch-window`, `session-context-window`, protocol `context-window`, `server-window`, `app-context-window`, `context-window-view`) plus `json-schema`, `truncated-reply`, `dsml-leak`, `prune-loop`, `context-reset-loop`, `hooks-turn`, `anthropic-provider`, `count-tokens`, `session-context`, `model-switch`, `target-badge`, `commands`, `commands-registry`. `biome check` on every changed file: clean.

**Not run (left to the orchestrator's gate):** the full suite, the whole-repo `tsc`, and the whole-repo lint. Per-package `tsc -p` does not resolve the workspace paths here, so the type correctness of the new code is unverified until the gate's `bun run typecheck` runs.

### Fix round 1

*— claude-opus-5-5, 2026-11-28*

**M1 (the default 128k window becomes a hard limit) — FIXED.** The first fix option was taken: the hard gate and the clamp apply only when the window was set explicitly or the server reports one.
- `agent.ts` `AgentConfig.contextBudget` gains `implicitWindow?`: the built-in default the user never chose. `planRequest` returns `undefined` (no clamp, no pre-flight refusal, no `length`/refusal mapping: the `main` request shape) when no positive server window is known and `window === implicitWindow`.
- `wiring.ts`: `implicitWindow: config.contextWindow` is set unless `sources.contextWindow` is `env` or `file`.
- `subagent.ts`: the child's budget is `{ ...deps.contextBudget, window }`, so `implicitWindow` is carried.
- How a window counts as explicit: a `models` entry or a frontmatter window that differs from the default is hard, because only a user can set a different value. Anything that resolves to the default stays soft.
- `changelog.d/context-exhaustion-s2.fixed.md` now states the rule.

**Red before green:** the new `context-full` › "a default window the user never chose" tests failed 3 of 5 on the round-0 code. The failures were on the property itself: max_tokens 12690 sent, a pre-flight `ContextFullError`, and a `ContextFullError` instead of the re-ask. All are green after the fix.

New tests:
- `context-full`: 6 tests, covering the clamp, the pre-flight, the `length` stop, the server-window case, the sub-agent soft/hard case, and a non-default window.
- `wiring.test.ts` › "context budget: default vs explicit window": 2 tests on the real `buildAgent` (main and sub-agent).

**Mutations (each one turned the pinning test red; all restored):**
| Mutation | Failing test |
|---|---|
| `wiring.ts` never sets `implicitWindow` | `wiring` › default: no request is clamped |
| `agent.ts` ignores the server window in the soft check | `context-full` › the server reports a window → hard again |
| `subagent.ts` child budget back to `{ window }` | `context-full` › sub-agent inheriting the default stays soft |
| soft check absent (the round-0 code) | the 3 red tests above |

**Tests run:**
- `context-full`, `wiring`, `context-window-e2e`, `context-awareness-loop`, `session-context-window`, `model-switch-window`: 90 pass, 0 fail.
- `biome check` on the 5 changed source and test files: clean.

**Debt (deliberate):**
- A pod gets the laptop's window as `carried`, which does not record whether the laptop's value was explicit. A pod also has no server probe. So a pod's budget stays soft (the `main` behaviour) unless the pod's own env or file sets the window.
- A window set explicitly to exactly 128000 on a `models` entry, while the main window is left on the default, is also soft. This errs on the safe side.

### Fix round 2

*— claude-opus-5-5, 2026-11-28*

**Round-2 MEDIUM (a default window still caps a server that reports a larger one) — FIXED.**
- `agent.ts`: a new private `budgetWindow(budget, server)`. When the server window is known and `window === implicitWindow`, it returns the server's window. Otherwise it returns `effectiveWindow(window, server)`, so Q3's "config wins" still holds for a window the user set.
- Both `planRequest` (the clamp, the pre-flight refusal, the classifier's window) and `windowInfo` (`/context` `effective`) use it, so what is displayed matches what is sent.
- The awareness and prune paths (`maybePrune`, `noteContextUsage`) are unchanged. They count against `contextAwareness.window`, not the budget, and this finding does not touch them.

**Red before green:** a new `context-full` › "the server reports a LARGER window" test, with an implicit window of 115k, a server window of 262144, and an anchored prompt of 125k. On the round-1 code it was red on the property: `ContextFullError: … needs ~125k of 115k tokens — it was not sent`. After the fix it is green: the request is sent, `maxTokens` = CAP, and `contextUsage().window.effective` = 262144.

**Mutations (each one turned the test red; restored from a scratch copy):**
| Mutation | Failing test |
|---|---|
| `budgetWindow` never takes the implicit branch (the round-1 behaviour) | `context-full` › server reports a LARGER window (pre-flight refusal) |
| `windowInfo` back to `effectiveWindow(configured, server)` | same test: `Expected: 262144 Received: 115000` |

**Tests run:**
- `context-full`, `wiring`, `context-window-e2e`, daemon `session-context-window`, `model-switch-window`: 76 pass, 0 fail.
- `biome check` on both changed files: clean.

## Review

*— claude-opus-5-5, 2026-11-28* (fresh context; same model as the planner, different from the executor (deepseek))

**Verdict: REQUEST-CHANGES** (one MEDIUM, which needs an owner decision or a fix)

**Findings**

1. **MEDIUM — the default 128k window becomes a hard limit for cloud models with bigger windows.**
   `model.contextWindow` falls back to `DEFAULT_CONTEXT_WINDOW = 128000`
   (`packages/config/src/defaults.ts:67`, `resolve.ts:659`) whatever the
   provider is. Before this slice that number only drove the meter and pruning,
   which are soft. Now `wiring.ts:1096-1102` always turns `contextBudget` on, so
   the same number caps every request. On Anthropic `maxOutputTokens` is always
   set (`anthropic-provider.ts:134-136`), so the clamp always applies.
   (a) `agent.ts:1885-1916`: a long reply gets a smaller `max_tokens`, hits it,
   and the turn fails with a false "context window is full".
   (b) `agent.ts:1750-1760`: once the prompt passes about 121k, every request is
   refused before it is sent.
   Both happen on a 200k Claude model (or a 1M GPT model) that has 75k+
   tokens free. The ladder (s3/s4) has not landed yet, so the user's only
   way out is `/compact` or `/clear`.
   Repro (`.tentacle/tmp/context-exhaustion-s2/default-window.ts`, cap 64000,
   config 128000, the 100k prompt measured): `write the big file → ContextFullError
   max_tokens 25426 | the context window is full (125.4k of 128k tokens)…`.
   On `main` the same request is sent with `max_tokens 64000`.
   The Failure modes list does not cover this case, and the changelog does not
   mention it. Q3 ("config wins") assumes the config is set on purpose. A
   default the user never chose is a different case.
   Fix options for the owner:
   - turn the hard gate and clamp on only when the window is set explicitly or
     reported by the server; or
   - give each provider a real default window; or
   - accept the behaviour, and say so in the doc and the changelog.

**Gate:** I did not run the full `bun run test`; the scope I was given was the
touched files. The 14 touched test files: 150 pass, 0 fail.
`bun run lint` is clean. `bun run typecheck` is clean.

**Mutation (all reverted; `git status` clean afterwards):**

| Mutation | Tests that failed |
|---|---|
| `length`→context-full branch off | repro, cut-tool-call, e2e fill |
| clamp dropped | clamp ×2, pre-flight sent, effective window ×2, e2e |
| `session-host` drops `window` | pre-open daemon test |
| refusal mapping off | refused, e2e 400 |
| exact re-count skipped | pre-flight 90k |

None of the new tests is vacuous.

**Premises checked: TRUE**
- An Anthropic 400 is not retried (`retry.ts:123`).
- The OpenAI provider uses `req.maxTokens ?? default` (`openai-provider.ts:674`).
- No `budget_tokens` sits next to `max_tokens` on Anthropic, so the clamp
  cannot undercut a thinking budget.

**Attacks tried**
- **Steering:** the round's only real await comes before the drain.
  `planRequest` waits on a real I/O call only on the `full` path. The
  step-limit path still drains after its try, with no await. Holds.
- **Step-limit preflight:** it is swallowed and the turn ends `max_iterations`,
  as the plan says. Holds.
- **Pod path:** no cap, no probe. Pre-flight still runs on the config window,
  and no key leaves the laptop. Holds.
- **`/model` switch:** the forwarding getters follow the current target. Holds.
- **Default window:** finding 1.

**Executor:** followed the plan closely. Moving the e2e test from `providers` to
`cli` is harmless. The tests are well aimed.

### Round 2

*— claude-opus-5-5, 2026-11-28* (fresh context; reviewed `659a47f8`, the round-1 fix, and `8c9a9298`, the test fixtures)

**Verdict: REQUEST-CHANGES**

**M1 — partly fixed.** With no server window, a default window is now soft:
no clamp, no pre-flight refusal, and the request shape is the same as on
`main`. Mutation checks, each turning its test red, all reverted, `git status`
clean afterwards:

| Mutation | Test that failed |
|---|---|
| `wiring.ts` always explicit | `wiring` › default |
| `agent.ts:2368` drops `!serverKnown` | `context-full` › server reports a window |
| `subagent.ts` back to `{ window }` | `context-full` › sub-agent stays soft |

**Finding**

1. **MEDIUM — a default window still caps a server that reports a larger one.**
   In `agent.ts:2366-2371`, a known server window makes the budget hard. It then
   uses `effectiveWindow(128000, server)`, which is the 128k default the user
   never chose. So vLLM with `max_model_len` 262144, or llama.cpp with `n_ctx`
   200k, and no `contextWindow` set, is refused before it is sent at about 121k.
   That is the round-1 regression, reached through the probe.
   Repro (`.tentacle/tmp/context-exhaustion-s2/implicit-larger-server.ts`,
   implicit 128k, server 262144, anchored 125k):
   `b → ContextFullError | the context window is full: the next request needs ~125k of 128k tokens — it was not sent`.
   Fix: when `window === implicitWindow` and the server is known, use the
   server's window. Q3's "config wins" applies only to a config the user set.
   Add a test with an implicit window under a larger server.

**Regressions in `8c9a9298`:**
- The fake servers answer `GET` (the probe) with 404, so the soft path is taken
  as before.
- `voice-turn.test.ts` now holds the first model call on a gate, so the test no
  longer races a timer. This fixes a test; it is not a product change.

**Gate:**
- The touched files of both commits (9 files): 250 pass, 0 fail.
- `bun run lint`: clean. `bun run typecheck`: clean.
- I did not run the full suite.

**Accepted debt:** a pod (`carried` source) is soft, and so is an explicit 128000
on a `models` entry. Both err on the safe side.

### Round 3

*— claude-opus-5-5, 2026-11-28* (fresh context; reviewed `ee8c10d1`)

**Verdict: APPROVE** (one LOW left, below)

**Round-2 finding — fixed.**
- `agent.ts` `budgetWindow`: a default window under a known server window now
  takes the server's window, in the request plan and in the `session/context`
  `window.effective`.
- The round-2 repro (`implicit-larger-server.ts`) now sends both requests with
  `max_tokens 32000` and no refusal.
- Mutation: forcing `budgetWindow` back to `effectiveWindow` turns
  `context-full` › "the server reports a LARGER window" red. Reverted;
  `git status` clean.

**Regressions:**
- The explicit-window path is unchanged: it still goes through `effectiveWindow`.
- The TUI notice still fires only when the server is smaller. The meter follows
  `effective`.

**Gate:**
- `context-full`, `wiring`, `context-window-e2e`, `session-context-window` and
  `context-window-view`: 83 pass, 0 fail.
- `bun run lint`: clean. `bun run typecheck`: clean.
- I did not run the full suite.

**LOW (not blocking):** `maybePrune` and `noteContextUsage` still use
`effectiveWindow(configured, server)`. So in the implicit-default-plus-larger-server
case, the model's awareness line reports against 128k while requests are
budgeted against the server's window. That is the same as `main`, so it is not a
regression. It should be aligned when s4 adds the 90/95 % thresholds.
