# fix/context-window-engines — find the window on Ollama/Strata, map every server refusal

> **Status:** implementation (APPROVED)
> **Branch:** `fix/context-window-engines`
> **Size:** M · **Blast:** load-bearing (agent-loop error mapping + the per-round window probe) · **Suited:** Opus plan/review (fresh context, mandatory), DeepSeek exec
> **Changelog:** `changelog.d/context-window-engines.fixed.md` — `- **Context window on Ollama and Strata; a server's "context full" always recognized.** tentacle now reads the live window of an Ollama model (\`/api/ps\`) and of a Strata server, so a too-long chat is refused up front instead of being silently truncated by Ollama; a server that refuses a prompt as too long is reported as "context full" in its own words, even with the default window, without inventing a size.`

## Context

*— claude-opus-5-5, 2026-11-28*

s2 (`docs/feat/context-exhaustion-s2.md`, merged `030ad98d`) sizes each request
against the server's window and turns a full window into `ContextFullError`.
Checked against five engines on 28/11 (Ollama live; SGLang, TensorRT-LLM,
Basalt, Strata from source in `.tentacle/tmp/context-window-engines/engine-src/`),
it misses three things:

1. **Soft-mode refusal is raw.** With the built-in 128k default and no server
   window (owner Q6: stays soft), `planRequest` returns `undefined`
   (`packages/agent/src/agent.ts:2365-2370`), and the refusal mapping only
   runs when `budget !== undefined` (`agent.ts:1850-1860`). A server that says
   in words "the prompt does not fit" surfaces as today's raw HTTP error. Hits
   TensorRT-LLM (its `ModelCard` has no window: `engine-src/trt-protocol.py:257-261`)
   and Strata/any engine whose probe misses.
2. **The probe misses Ollama and Strata.** `probeServerWindow`
   (`packages/providers/src/openai-provider.ts:261-305`) reads only
   `<root>/props` n_ctx and `/v1/models` `max_model_len`. Ollama (live, 28/11):
   `/props` → 404; `/v1/models` → `{id, object, created, owned_by}` only;
   the runtime window is `GET <root>/api/ps` → `models[].context_length`
   (32768 here; present only while the model is loaded); `/api/show`
   `model_info.<arch>.context_length` is the TRAINED size (40960) and must not
   be used. Ollama overflow → HTTP 200, the prompt silently truncated — so the
   probe is the ONLY protection on Ollama. Strata lists
   `/v1/models` → `data[].meta.n_ctx` (read so by its own bench,
   `engine-src/sb.py:752-755`); llama.cpp's `meta.n_ctx_train` is the trained
   size, not the window.
3. **`CONTEXT_PHRASES` misses wordings** (`packages/core/src/context-budget.ts:193-197`):
   - Strata `/v1/chat/completions` 400: `error` is exactly `{type, message}`
     (`engine-src/strata_overflow.py:84-85`), message «request exceeds the
     context window …» (`strata_overflow.py:73,109`) — no current phrase, no code.
   - SGLang: «Requested token count exceeds the model's maximum context length.»
     (`engine-src/sgl-tm.py:1587`).
   - TensorRT-LLM: «This model's maximum context length is N tokens. However,
     your messages resulted in M tokens.» (`engine-src/trt-utils.py:152-154`);
     its code `context_length_exceeded` (`trt-utils.py:140`) is attachable
     (`trt-protocol.py:414-416`) but the excerpt does not show the chat path
     setting it, so the message must match on its own.
   - Already fine: Basalt (`/props` `default_generation_settings.n_ctx`,
     `engine-src/jesdga95_basalt_main_serve_handler.py:762`; code
     `context_length_exceeded`, `:946`), SGLang window (`ModelCard.max_model_len`,
     `engine-src/sgl-protocol.py:131`).
   - NOT added: «is longer than the maximum allowed length» — in the excerpt it
     is a log line on SGLang's *truncating* path (`sgl-tm.py:1557-1560`), not a
     refusal; the refusal text comes from `get_input_length_error` (imported,
     `sgl-tm.py:150`).
   - **RESOLVED in fix round 1** (sources fetched): `get_input_length_error` lives
     in `python/sglang/srt/managers/utils.py` on main, and its released-line
     refusal (v0.4.6 → v0.5.9, `tokenizer_manager.py`) is «The input (N tokens)
     is longer than the model's context length (M tokens).» — no "maximum", so the
     phrase above missed it. Added: `is longer than the model's context length`
     (main's rewritten body, which says «maximum context length» in
     `get_context_length_sentence`, was already matched). vLLM's current wording
     is «Input length (N) exceeds model's maximum context length (M).»
     (`vllm/entrypoints/serve/utils/api_utils.py` `get_max_tokens`, main) — matched.

**Repro** (28/11, `bun .tentacle/tmp/context-window-engines/repro.ts` from the
worktree root; fake fetch with the live Ollama shapes, the Strata shape of
`sb.py:752-755`, the engines' refusal bodies):

```ts
import { isContextRefusal } from "@tentacle/core";
import { OpenAIProvider } from "@tentacle/providers";
type Route = (url: string) => Response;
function probe(route: Route, model: string) {
  const calls: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(new URL(url).pathname);
    return route(url);
  }) as typeof globalThis.fetch;
  const p = new OpenAIProvider({ baseURL: "http://127.0.0.1:11434/v1", model, fetch });
  return p.serverContextWindow().then((w) => ({ w, calls }));
}
const ollama: Route = (url) => {
  const path = new URL(url).pathname;
  if (path === "/v1/models")
    return Response.json({ object: "list", data: [{ id: "qwen3:0.6b", object: "model", created: 1, owned_by: "library" }] });
  if (path === "/api/ps")
    return Response.json({ models: [{ name: "qwen3:0.6b", model: "qwen3:0.6b", context_length: 32768 }] });
  return new Response("404 page not found", { status: 404 });
};
console.log("ollama probe:", await probe(ollama, "qwen3:0.6b"));
const strata: Route = (url) =>
  new URL(url).pathname === "/v1/models"
    ? Response.json({ data: [{ id: "m", meta: { n_ctx: 65536, n_ctx_train: 131072 } }] })
    : new Response("", { status: 404 });
console.log("strata probe:", await probe(strata, "m"));
class ModelRequestError extends Error {
  override name = "ModelRequestError";
  constructor(readonly status: number, readonly body: string) { super(`HTTP ${status}: ${body}`); }
}
const bodies: Record<string, string> = {
  strata_chat: JSON.stringify({ error: { type: "invalid_request_error", message: "request exceeds the context window (32768): prompt (40000 tokens) ...; requests are never truncated" } }),
  sglang: JSON.stringify({ object: "error", message: "Requested token count exceeds the model's maximum context length. ...", type: "BadRequestError", code: 400 }),
  trt_no_code: JSON.stringify({ object: "error", message: "This model's maximum context length is 4096 tokens. However, your messages resulted in 5000 tokens. Please reduce the length of the messages.", type: "BadRequestError", code: 400 }),
  llamacpp: JSON.stringify({ error: { code: 400, message: "the request exceeds the available context size", type: "exceed_context_size_error" } }),
};
for (const [k, b] of Object.entries(bodies)) console.log("isContextRefusal", k, isContextRefusal(new ModelRequestError(400, b)));
```

```
ollama probe: { w: undefined, calls: [ "/props", "/v1/models" ] }
strata probe: { w: undefined, calls: [ "/props", "/v1/models" ] }
isContextRefusal strata_chat false
isContextRefusal sglang false
isContextRefusal trt_no_code false
isContextRefusal llamacpp true
```

The soft-mode raw refusal (1) is visible in code (`agent.ts:1850-1851`) and
is pinned red by test A1 below.

## Implementation

*— claude-opus-5-5, 2026-11-28*

#### Orchestrator decisions

Owner delegated the details; each recommended option is taken. None weakens an
AGENTS §7 trust rule (the probe GETs the same host, same bearer as today's
`/props`, `openai-provider.ts:262-265,280`; no wire, persistence or pod change).

- **OD1 — unknown-window shape of `ContextFullError`:** `used` and `window`
  become `number | undefined`; `describeContextFull` prints NO numbers when
  `window` is undefined (only `refused` can reach that). Rejected: a new stage
  (`refused_unknown`) — a second name for the same fact.
- **OD2 — Ollama model not loaded at probe time:** a *retryable* miss (below)
  is not memoised; it is re-probed on the next call **after this provider has
  started a `stream()`** (only a request loads the model), at most
  `SERVER_WINDOW_REPROBES = 3` re-probes per instance, then memoised.
  Rejected: re-probe on every call (up to 1.5 s per round, `agent.ts:1700`, on
  a server that never lists the model); memoise forever (Ollama never
  protected for the session).
- **OD3 — phrases:** add `"maximum context length"` (SGLang + TensorRT-LLM;
  also OpenAI's classic wording, which vLLM historically mirrors — unverified)
  and `"exceeds the context window"` (Strata). Not «is longer than the maximum
  allowed length» (a log line, Context 3).
- **OD4 — map refusals always**, also with no `contextBudget` at all: the
  server's own words, not our estimate; the turn fails either way, only the
  message changes.
- **OD5 — Strata row match:** same rule as `max_model_len` (`row.id ===
  model`, `openai-provider.ts:299`); within a row `max_model_len` wins, then
  `meta.n_ctx`; `meta.n_ctx_train` is never read.

### Load-bearing assumption

**A refusal's user-facing text is `ContextFullError.message` alone; nothing
reads `.used`/`.window`.** The message is built in the constructor
(`packages/core/src/truncation.ts:182`); the only constructors are the four
throws in `agent.ts:1763,1854,1915,2177` (grep `ContextFullError\b` outside
tests: those plus `truncation.ts:172-183`). So widening the two fields to
`number | undefined` changes no consumer, and the TUI/phone show whatever the
message says — no number in it ⇒ no made-up 128k.

### Preconditions

- The refusal catch is reached on any provider throw that is not an abort or a
  DSML leak (`agent.ts:1813-1849`); text already streamed is pushed before it
  (`agent.ts:1845-1847`), so mapping earlier/later does not change history.
- `classifyStop({error})` → `server_refused_context` iff `isContextRefusal`
  (`context-budget.ts:152-153`); `isContextRefusal` reads only diagnostic
  fields of a 400 / a `ModelServerError` (`context-budget.ts:205-247`), so a
  body echoing user input cannot trigger it — unchanged.
- The probe is memoised per provider instance (`openai-provider.ts:216,236-239`),
  bounded by `SERVER_WINDOW_PROBE_TIMEOUT_MS` (`:46,242-259`), never rejects
  (`:253`); the agent awaits it once per round (`agent.ts:1700`), at the final
  request (`:2173`) and in `contextUsage` (`:2474`).
- A known server window makes the budget hard even on the 128k default
  (`agent.ts:2367-2371`) — so an Ollama window found by the probe turns its
  silent truncation into a pre-flight `ContextFullError` with no further change.
- `<root>` is `baseURL` minus `/v1` (`openai-provider.ts:280`): Ollama's
  OpenAI endpoint `http://h:11434/v1` → `/api/ps` at `http://h:11434/api/ps`.
- `RetryingModelProvider` forwards `serverContextWindow` to the inner provider
  (`packages/providers/src/retry.ts:188-189`), and every `stream()` reaches
  `OpenAIProvider.stream` (`openai-provider.ts:400`), so a flag set there is
  seen by the probe of the same instance.

### Design

**D1 — probe (`openai-provider.ts`).** `probeServerWindow` returns
`{ window: number | undefined; retry: boolean }`. Order unchanged, one step added:
1. `<root>/props` → nested/top-level `n_ctx` (unchanged).
2. `<baseURL>/models` → the row with `id === model`: `positiveInt(max_model_len)
   ?? positiveInt(meta?.n_ctx)`. Never `n_ctx_train`.
3. NEW `<root>/api/ps` → if the body has a `models` array: the row whose `name`
   or `model` equals the configured model, or `<model>:latest` when the
   configured model has no `:` tag → `positiveInt(context_length)`. A
   `models` array with NO matching row → `{ window: undefined, retry: true }`
   (Ollama, model not loaded). A matching row without `context_length` (older
   Ollama) → `{ undefined, retry: false }`. Never `/api/show`.
Every other outcome (404, garbage, timeout, transport error) → `retry: false`
(memoised, as s2's "failures too").

`serverContextWindow()` keeps the memo, plus two private fields:
`streamedSinceRetry` (set `true` at the top of `stream()`) and `reprobes`
(count). When the memoised result was `retry: true`, the next call re-probes
only if `streamedSinceRetry && reprobes < SERVER_WINDOW_REPROBES`; it then
resets `streamedSinceRetry = false`, `reprobes++`. Otherwise it returns the
memoised `undefined` with no fetch. Concurrent callers share the one in-flight
promise (unchanged `??=` shape). Export `SERVER_WINDOW_REPROBES = 3` next to the
timeout. Update the doc comments (`openai-provider.ts:229-235`,
`core/src/model.ts:334-336`).

**D2 — phrases (`context-budget.ts:193-197`).** Append `"maximum context length"`
and `"exceeds the context window"` with a one-line source comment each.

**D3 — `ContextFullError` (`truncation.ts`).** `used: number | undefined`,
`window: number | undefined` (positional order unchanged). In
`describeContextFull`, when `window === undefined`: `refused` →
`the server refused the prompt as larger than its context window: <words> — not
asking the model to continue. <remedy>` (no `~… of … tokens`); the other two
stages are never thrown without a window, but render the same number-free
clause defensively (`the context window is full`) rather than `0`/`NaN`.

**D4 — agent (`agent.ts:1850-1860`).** Drop `budget !== undefined`; throw
`new ContextFullError("refused", budget?.promptTokens, budget?.window, message)`.
A plan with a known window keeps today's text byte-for-byte.

### Files

1. `packages/core/src/truncation.ts` — D3.
2. `packages/core/src/context-budget.ts` — D2.
3. `packages/core/src/model.ts` — doc comment only.
4. `packages/providers/src/openai-provider.ts` — D1.
5. `packages/agent/src/agent.ts` — D4.
6. Tests: `packages/core/test/context-budget.test.ts`,
   `packages/providers/test/server-window.test.ts`,
   `packages/agent/test/context-full.test.ts`.
7. `changelog.d/context-window-engines.fixed.md` (text in the header).

No protocol, persistence, TUI or mobile change (load-bearing assumption).

### Failure modes

- **Ollama model not loaded at probe** (open / round 1): `retry` miss →
  `undefined`, soft mode, request sent unsized (round 1 unprotected — Ollama
  loads the model on it). Round 2: `streamedSinceRetry` → re-probe → the
  window → hard budget. Converges in one round. Residual (debt): a `--resume`
  of a long session on a cold Ollama can be truncated silently on its first
  round.
- **Ollama never lists the configured name** (alias mismatch): ≤3 re-probes,
  one per request sent, each ≤1.5 s (local: ms), then memoised `undefined` —
  today's behaviour.
- **Model unloaded later / reloaded by another client with another
  `num_ctx`**: the memoised window stays (as s2's one-probe rule); a smaller
  reload is outside what a probe can see (debt).
- **Hung `/api/ps`**: inside the same race bound (`:242-259`) → `undefined`,
  `retry: false`, memoised.
- **Non-Ollama server with no `/api/ps`**: one more 404 inside the bound; result
  unchanged.
- **A 400 that says "maximum context length" because `max_tokens` alone is too
  big** (SGLang `sgl-tm.py:1585-1593`, soft mode with a large configured cap):
  shown as "refused … context window: <server words>" — the words say why;
  accepted (previously a raw error).
- **Refusal with no budget**: message without numbers (D3); never `128k`.
- **Abort during the refusal**: the abort branch runs first (`agent.ts:1817-1821`),
  unchanged.
- **Final (step-limit) request refused**: not mapped today either
  (`agent.ts:2186` stream has no refusal catch) — pre-existing, out of scope
  (debt).

### Tests

Red before green on every new assertion (§9); iterate per file.

`packages/providers/test/server-window.test.ts` (existing `fakeFetch`/`openai`
helpers, `:14-39`):
- P1 Ollama: `/props` 404, `/v1/models` without window, `/api/ps` row
  `{name:"qwen3:0.6b", context_length: 32768}` → `32768`. RED today.
- P2 `qwen3` configured, ps row `qwen3:latest` → match; only another model
  loaded → `undefined`.
- P3 no request ever hits `/api/show` (calls list), even when the route would
  answer `context_length: 40960`.
- P4 convergence: ps `{models: []}` → `undefined`; a 2nd call with no
  `stream()` between → NO new fetch; after one `stream()` (fake
  `/chat/completions` SSE) ps lists the model → `32768`; then memoised.
  Cap: ps always empty, 4 × (stream + call) → exactly 1 + 3 probes.
- P5 Strata: `/v1/models` row `meta:{n_ctx: 65536, n_ctx_train: 131072}` →
  `65536`; row with only `n_ctx_train` → `undefined`; `max_model_len` beats
  `meta.n_ctx`.
- Update `:106-116` "two calls → ONE probe": all-404 now makes 3 calls
  (`/props`, `/models`, `/api/ps`), still once — the memo property unchanged.

`packages/core/test/context-budget.test.ts`:
- C1 `isContextRefusal` true for the Strata chat body (`strata_overflow.py:73,84-85`),
  SGLang (`sgl-tm.py:1587`), TensorRT-LLM with no code (`trt-utils.py:152`)
  — the repro bodies. RED today. Guard: the same phrase only inside a
  non-diagnostic field of a JSON 400 → false.
- C2 `describeContextFull("refused", undefined, undefined, "w")` contains `w`,
  no `k tokens`, no `of`, no digit from us.

`packages/agent/test/context-full.test.ts`, in the "default window the user
never chose" block (`:367`, `implicit` config, no server window):
- A1 a 400 `context_length_exceeded` → `ContextFullError` stage `refused`,
  `window` undefined, message has the server's words and not `128k`. RED today
  (the raw `FakeRequestError`).
- A2 guard: an unrelated 400 → the same error object.
- A3 no `contextBudget` at all → refusal still `ContextFullError("refused")`.
- Existing `:303-315` (known window) stays green, message unchanged.

Non-vacuity by mutation (record in Execution): restore `budget !== undefined`
→ A1 red; drop the `/api/ps` step → P1 red; memoise a retry miss → P4 red;
read `n_ctx_train` → P5 red; drop the new phrases → C1 red.

**Live checks (orchestrator, Review; Ollama `127.0.0.1:11434`, `qwen3:0.6b`),**
from a script in `.tentacle/tmp/context-window-engines/` with the real
`OpenAIProvider` (`baseURL: "http://127.0.0.1:11434/v1"`):
- L1 loaded: `curl -s 127.0.0.1:11434/api/ps` shows `context_length` N →
  `serverContextWindow()` === N (32768), ≠ `/api/show` trained 40960.
- L2 cold: `ollama stop qwen3:0.6b`; `/api/ps` → `{"models":[]}`; fresh
  provider → `undefined`; one real `stream()` (prompt "hi") → next call === N.
  Wrapped fetch: no `/api/show` ever.
- L3 pre-flight on Ollama, soft default (`contextBudget {window:128000,
  implicitWindow:128000}`, model loaded): an `Agent` turn with a ~60k-token
  user message → `ContextFullError` stage `preflight`, `window` === N, message
  `… of 32.8k tokens — it was not sent`; wrapped fetch counts 0 POSTs to
  `/v1/chat/completions` (before: sent and silently truncated).
- L4 TUI: `tentacle` against the Ollama endpoint with default config, paste a
  >N-token prompt → the "context window is full … of 32.8k tokens" line; no
  `128k` on screen.
- Refusal mapping (A1–A3, C1) cannot be exercised live on Ollama (it never
  refuses): unit-only.

## Execution

*— claude (Claude Code 2.1.332; harness `AI_AGENT=claude-code_2-1-332_agent`, model id not
exposed to me), 2026-11-28*

**Load-bearing check, re-run first (holds).** `rg "ContextFullError\b" -g '!*.md'` →
constructors/reads are only `core/src/truncation.ts:172`, agent `agent.ts:1763,1854,1915,2177`,
and tests reading `.stage`/`.message` only (`cli/test/context-window-e2e.test.ts:117-126`,
`agent/test/context-full.test.ts` throughout). Nothing reads `.used`/`.window` off the error,
and the error never leaves the turn as data (no client/daemon/tui reference). So widening both
fields to `number | undefined` changes no consumer — the assumption still stands.

**Repro re-run after the fix** (`bun .tentacle/tmp/context-window-engines/repro.ts`, the doc's
own script; before-values in Context):

```
ollama probe: { w: 32768, calls: [ "/props", "/v1/models", "/api/ps" ] }
strata probe: { w: 65536, calls: [ "/props", "/v1/models" ] }
isContextRefusal strata_chat true
isContextRefusal sglang true
isContextRefusal trt_no_code true
isContextRefusal llamacpp true
describeContextFull(refused, unknown window): the server refused the prompt as larger than its
context window: request exceeds the context window — not asking the model to continue. …
```

**As built, in dependency order** (red before green on every slice):

1. **Core wording — `core/src/truncation.ts:143-175`** (D3). `describeContextFull` takes
   `used: number | undefined, window: number | undefined` (`:145-146`) and builds `fill` only when
   the window is known; `ContextFullError` (`:177-190`) widens both fields, positional order
   unchanged. A known window keeps the previous text byte-for-byte
   (`refused (~113.9k of 115k tokens)`); with none, `refused` prints the server's words and no
   size, `length`/`preflight` render `the context window is full` with no numbers.
2. **Core phrases — `core/src/context-budget.ts:193-202`** (D2). `"maximum context length"`
   (SGLang, TensorRT-LLM, OpenAI's classic wording) and `"exceeds the context window"` (Strata)
   appended, one source comment each. The existing guard test (a phrase only in a non-diagnostic
   JSON field → not a refusal) still passes unchanged, and the same shape was not weakened.
3. **`core/src/model.ts:333-341`** — the `serverContextWindow?()` doc comment names
   Strata/`meta.n_ctx`, Ollama `/api/ps`, and the bounded re-probe (comment only).
4. **Provider probe — `providers/src/openai-provider.ts`** (D1):
   `SERVER_WINDOW_REPROBES = 3` (`:52`), `ServerWindowProbe {window, retry}` + `PROBE_MISS`
   (`:55-61`), fields `serverWindow`/`serverWindowRetry`/`streamedSinceRetry`/`reprobes`
   (`:231-237`), `serverContextWindow()` re-probes only when the memo was a retryable miss AND a
   request was sent since AND `reprobes < 3`, else returns the memo (`:262-276`),
   `boundedServerWindow` records `retry` on resolve (`:278-297`), `probeServerWindow` adds the
   `/api/ps` step and Strata's `meta.n_ctx` (`:299-379`), and `stream()` sets
   `streamedSinceRetry = true` at its top (`:471-473`). `/api/show` is never asked.
5. **Agent — `agent/src/agent.ts:1849-1858`** (D4). The `budget !== undefined` guard is gone
   (the throw is at `:1853`);
   `new ContextFullError("refused", budget?.promptTokens, budget?.window, …)`.
6. **Tests**: `core/test/context-budget.test.ts` (3 refusal bodies + the two number-free rendering
   tests), `providers/test/server-window.test.ts` (P1, P1b, P2, P3, P4, P4b, P4c, P5, P5b; the
   existing "two calls → ONE probe" now expects 3 calls), `agent/test/context-full.test.ts`
   (refusal with no known window, unrelated-400 guard, refusal with no `contextBudget` at all).
7. **Changelog**: `changelog.d/context-window-engines.fixed.md` (the header's bullet). No
   `protocol.d/` note: no schema change, `packages/protocol/schema/protocol.json` untouched.

**Drift from the Implementation (three, all inside the Design):**

- `serverContextWindow()` memoises the `{window, retry}` probe, not the number, and derives the
  number in a `.then` — OD2 needs the memo's `retry` flag synchronously, and a promise cannot be
  inspected. The `??=` sharing of one in-flight probe is unchanged.
- A `/v1/models` row that MATCHES the model but carries no window now falls THROUGH to `/api/ps`
  instead of returning `undefined` (the old code returned on the first matching row). This is what
  P1 needs: Ollama's row is `{id, object, created, owned_by}` and only `/api/ps` knows the window.
- Extra tests beyond the plan's list: P1b (`/api/ps` at the server root, so a `/v1`-stripping
  regression is caught), P4c (a matching `ps` row without `context_length` is memoised, not
  re-probed), and both `length`/`preflight` number-free renderings.

**Non-vacuity by mutation (each applied, run, reverted):**

| Mutation | File | Result |
| --- | --- | --- |
| restore `budget !== undefined &&` | `agent.ts` | 2 fail (`context-full.test.ts`: no-window refusal, no-budget refusal) |
| drop the `/api/ps` step | `openai-provider.ts` | 8 fail (`server-window.test.ts`) |
| memoise the retryable miss (`return PROBE_MISS`) | `openai-provider.ts` | 2 fail (P4, P4b) |
| read `meta.n_ctx_train` | `openai-provider.ts` | 1 fail (P5) |
| drop the two new phrases | `context-budget.ts` | 3 fail (`context-budget.test.ts`) |

**Tests run** (foreground, per file): `packages/core/test/context-budget.test.ts` 84 pass,
`packages/providers/test/server-window.test.ts` 20 pass, `packages/agent/test/context-full.test.ts`
26 pass, plus the neighbouring suites that touch the same seams —
`cli/test/context-window-e2e.test.ts`, `providers/test/reasoning-echo-openai.test.ts`,
`daemon/test/session-context-window.test.ts`, `cli/test/model-switch-window.test.ts` — all green.
`bunx biome check` clean on the 8 touched files.

**Unverified here (left to the orchestrator):** the live Ollama checks L1–L4 (no Ollama was
driven from this branch; the probe paths are covered by the fake-fetch tests in the live shapes),
and the Review's two wording checks (vLLM's current refusal text, SGLang's
`get_input_length_error` body). The gate (`bun run check`) is run by the orchestrator, not here.

### Fix round 1

*— claude (Claude Code 2.1.332; harness `AI_AGENT=claude-code_2-1-332_agent`, model id not
exposed to me), 2026-11-28*

Round 1's single MEDIUM was the open SGLang wording check. **It was a real miss.** Sources
fetched and read this round (they were denied at plan time), only for the two engines the
Review named:

- `python/sglang/srt/managers/tokenizer_manager.py` @ `v0.5.9` (the released line) and
  `v0.4.6` — the refusal is «The input (N tokens) is longer than the model's context length
  (M tokens).» raised as a `ValueError` on the `input_token_num >= context_len` guard.
- `python/sglang/srt/managers/utils.py` @ `main` — `get_input_length_error` now returns «Input
  length (N tokens) exceeds the maximum allowed length (M tokens). This model's maximum
  context length is M tokens on this server. …», i.e. main is matched by `maximum context
  length`; the **released** wording is not, since it carries no "maximum".
- `vllm/entrypoints/serve/utils/api_utils.py` @ `main`, `get_max_tokens` — «Input length (N)
  exceeds model's maximum context length (M).» → matched. vLLM needs no change; the old
  «This model's maximum context length is N tokens. However, you requested …» is matched too.

Changes:

1. `packages/core/src/context-budget.ts:196` — new phrase `is longer than the model's context
   length`, and the `maximum context length` comment no longer attributes that phrase to
   SGLang's `get_input_length_error` (it is main's *rewritten* body, plus OpenAI/TensorRT-LLM/
   vLLM).
2. `packages/core/test/context-budget.test.ts:320` — a C1 row with the released SGLang 400 body.
3. `changelog.d/context-window-engines.fixed.md` — "a server's … **always** recognized" →
   "recognized": no phrase list can be exhaustive, and the sentence was the overclaim the
   Review flagged.
4. D2 above — the two open wording items marked RESOLVED with the source citations.

**RED before GREEN** (`bun test packages/core/test/context-budget.test.ts`):
- before the phrase, with the new row: `(fail) isContextRefusal > SGLang longer than the
  model's context length is a refusal` — `84 pass / 1 fail`.
- after: `85 pass / 0 fail` (130 expect calls).

**Mutation:** deleting only `"is longer than the model's context length",` from
`CONTEXT_PHRASES` (comment left in place) → the same row fails again, `84 pass / 1 fail`;
restored, `85 pass / 0 fail`.

**Tests run** (foreground, per file): `core/test/context-budget.test.ts` 85 pass,
`agent/test/context-full.test.ts` 26 pass. `bunx biome check` on the two touched source files:
clean. The gate (`bun run check`) is the orchestrator's after this round.

**Not done, deliberately:** Review's LOW (b) — two overlapping server-window re-probes can
have the older one overwrite `serverWindowRetry` (`openai-provider.ts:292`); not filed as a
finding, the re-probe cap bounds it. Untouched.

## Review

Checks the Review must state explicitly: vLLM's current refusal wording (still
matched by `maximum context length`?) and SGLang's `get_input_length_error` text —
both unverified at plan time (fetch denied); if either uses another phrase,
add it in this branch.

### Round 1 — fresh-context adversarial review

**Verdict: REQUEST-CHANGES** (one MEDIUM, a gate the plan itself set; code otherwise sound).

**Findings**
1. **MEDIUM — the mandated SGLang wording check is still open, and the likely answer is a miss.**
   `packages/core/src/context-budget.ts:197` matches `sgl-tm.py:1587` only, which is the
   *input + max_tokens* path. SGLang's main *prompt-too-long* refusal is
   `get_input_length_error` (`sgl-tm.py:1551-1556`, raised as `ValueError` when auto-truncate
   is off). Its body is not in `engine-src/`. As far as the reviewer remembers (not
   verified: the web fetch was denied here too), SGLang's historical text is «The input (N
   tokens) is longer than the model's context length (M tokens)». No phrase in
   `CONTEXT_PHRASES` matches that. If so, the common SGLang overflow still comes out as a raw
   error, and the changelog's "always recognized" overclaims. Fix: fetch
   `sglang/python/sglang/srt/utils/common.py` `get_input_length_error`, add its phrase plus a
   C1 row, or narrow the changelog. vLLM: its frontend `_validate_input` text «This model's
   maximum context length is …» is matched by `maximum context length` (from memory, also
   unverified live).

**Gate:** touched files 130 pass / 0 fail (`context-budget`, `server-window`, `context-full`).
`bun run lint` is clean (2847 files). `bun run typecheck` is clean (all four tsc). The full
`bun run test` was not run by the reviewer.

**Mutations** (each one reverted, and the tree checked by grep afterwards):
- Restoring the `budget !== undefined` guard turns A1 and A3 red.
- Setting `serverWindowRetry = false` (a retry miss memoised for good) turns P4 and P4b red.

**Premises:** load-bearing assumption TRUE. The only `ContextFullError` sites are
`agent.ts:1763,1854,1915,2177` and `truncation.ts:177`, and nothing in src reads
`.used`/`.window`. The probe still awaits before the steering drain (`agent.ts:1700`), so the
synchronous drain is unchanged. `<root>` comes from stripping `/v1` (`openai-provider.ts:318`).
A known server window still makes the budget hard (`agent.ts:2367-2371`).

**Attacks tried**
- (a) Bearer token sent to a new path: `/api/ps` is on the same host that already gets
  `/props` with the bearer. No new exposure, and §7's model-on-laptop rule is untouched.
  Holds.
- (b) Overlapping re-probes (a `contextUsage` call during a stream). An older probe resolving
  late can overwrite `serverWindowRetry` (`openai-provider.ts:292`). This can only happen once
  two re-probes overlap, and the cap still bounds it. LOW, not filed.
- (c) Refusals with no budget feeding some compaction or retry path: none exists (grep).
  Holds.
- (d) False positive from `maximum context length` on a max_tokens-only 400: the plan
  accepts it, and the message carries the server's words. Holds.

**Executor:** followed the plan closely. Its Execution says honestly that L1–L4 and the
wording checks were left undone.

Reviewer: claude-opus-5-5, the same model as the plan author. The executor was a different
model (DeepSeek).

*— claude-opus-5-5, 2026-11-28*

### Round 2

**Verdict: PASS.**

- **R1 finding 1 is resolved.** `context-budget.ts:206` adds the phrase "is longer than the
  model's context length" (SGLang's released wording), with a C1 row in
  `context-budget.test.ts`. The changelog no longer says "always".
- **Mutation:** with the new phrase removed, the new C1 row fails (1 fail out of 85). After
  the revert, `git diff` is empty.
- **Regression check:** the new phrase is read through the same diagnostic-field-only path
  (`isContextRefusal`), so a body that echoes user input still can't trigger it. The three
  touched test files pass (131 / 0). `bun run lint` is clean (2847 files) and `bun run
  typecheck` is clean (all four tsc runs).
- **Still unverified:** the exact SGLang and vLLM wording on `main`. Both the executor and
  the reviewer took it from memory or from the cited file names; neither fetched it live.
  This is LOW: both phrases are covered.
- **Doc fix:** the executor's commit had dropped the `## Review` heading (the Round 1 heading
  sat directly under Execution). The reviewer put the heading back. No other edits.

*— claude-opus-5-5, 2026-11-28*

### Orchestrator: merge fix + live verification

*— claude-opus-5-5, 2026-11-28*

- **Main gate RED at the first merge (reverted by the chain):** `packages/cli/test/output-streams.test.ts` failed deterministically on the branch and passed on main. Cause: the test's fake server answered EVERY request and alternated tool/answer turns on a request counter. The probe's GETs counted too. Main's probe makes 2 GETs, an even number, so the turns lined up by coincidence. The new `/api/ps` GET makes 3, and the first chat request then got the answer turn. Not a product defect. Fix 67bc10a2: the fake server counts only chat POSTs and answers 404 to the GETs. Branch gate: 21855 pass / 0 fail. Merged f9e0d2af; main gate: 21855 pass / 0 fail.
- **Live on Ollama** (127.0.0.1:11434, qwen3:0.6b, `.tentacle/tmp/context-window-engines/live.ts`):
  - **L2 cold:** `/api/ps` → `{"models":[]}`, and a fresh provider → `undefined`. After one real request it returns 32768. `/api/show` is never called.
  - **L1 loaded:** `context_length` 32768. A fresh provider → 32768: the runtime window, not the trained 40960.
  - **L3 soft default** (128k implicit), with a ~101.6k-token message: `ContextFullError` at stage `preflight`, window 32768. The message reads «…needs ~101.6k of 32.8k tokens — it was not sent». 0 POSTs to the chat endpoint. Before this fix the request was sent and Ollama truncated it silently.
  - **L4 (TUI) not run live.** It is covered by the unit and e2e tests of the message.
