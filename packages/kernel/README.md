# @tentacle-so/devkit

An embeddable TypeScript agent loop: one call runs a model in rounds, calls
your tools, sends images, and streams what happens. It is the agent core of
[tentacle](https://github.com/gmeghnag/tentacle) — the same round loop,
round executor and providers tentacle runs — packaged as a library.

- **Two APIs**: any OpenAI-compatible `/chat/completions` endpoint (a cloud
  API, llama.cpp, vLLM, Ollama…) and the Anthropic Messages API.
- **Tools** with JSON Schema parameters (Zod 4 optional), run sequentially.
- **Images** in user and tool messages (`Uint8Array` or base64).
- **Streaming events**, cancellation, retries, token usage.
- **No dependencies.** Web-standard APIs only (`fetch`, Web Crypto, streams):
  Node ≥ 20, Bun, Cloudflare Workers (workerd).

## Install

```sh
npm install @tentacle-so/devkit
# optional, for zodTool:
npm install zod
```

ESM only. Types need TypeScript ≥ 5.7.

## Keep API keys on the server

Run the devkit **server-side** (a route, a worker, a job) whenever a key is
involved: anything in a browser bundle is public. In a browser it works only
against an endpoint that allows CORS and needs no secret (e.g. a local model
server), and your tools then run in the page.

## Example: a server route

```ts
import { Hono } from "hono";
import { createAnthropic, createOpenAICompatible, defineTool, runAgent } from "@tentacle-so/devkit";

const model = process.env.ANTHROPIC_API_KEY
  ? createAnthropic({ model: process.env.MODEL ?? "", apiKey: process.env.ANTHROPIC_API_KEY })
  : createOpenAICompatible({ baseURL: "http://localhost:8080/v1", model: process.env.MODEL ?? "" });

const getOrder = defineTool<{ id: string }>({
  name: "get_order",
  description: "Look up an order by id",
  parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  run: async ({ id }) => `order ${id}: shipped`,
});

const app = new Hono();
app.post("/chat", async (c) => {
  const form = await c.req.formData();
  const receipt = form.get("receipt") as File;
  const run = runAgent({
    model,
    system: "You are the shop's support assistant.",
    tools: [getOrder],
    signal: c.req.raw.signal, // the client went away → the run is cancelled
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: String(form.get("question")) },
          { type: "image", data: new Uint8Array(await receipt.arrayBuffer()), mimeType: receipt.type },
        ],
      },
    ],
  });
  const body = new ReadableStream({
    async start(ctrl) {
      for await (const event of run) {
        ctrl.enqueue(`data: ${JSON.stringify(event)}\n\n`);
      }
      ctrl.close();
    },
  });
  return new Response(body.pipeThrough(new TextEncoderStream()), {
    headers: { "content-type": "text/event-stream" },
  });
});
```

## The run

`runAgent(options)` returns an `AgentRun`: iterate it **once** for the events,
and read `run.result` for the outcome.

| Event | |
|---|---|
| `{ type: "text" \| "reasoning", delta }` | streamed text / the model's reasoning |
| `{ type: "tool_start", call }` | a tool call is about to run (`call.arguments` is the model's raw JSON) |
| `{ type: "tool_result", callId, content, isError }` | its result, as the model will read it |
| `{ type: "usage", usage }` | one round's tokens |
| `{ type: "turn_end", stop }` | `end_turn`, `max_rounds` or `cancelled` |

`await run.result` → `{ messages, stop, usage }`: the conversation after the
run (the `system` option excluded), why it stopped, and the summed tokens.

- **The run starts at once**, whether or not you iterate. Events are buffered
  until you read them (text deltas are small; tools never wait for you). If
  you never iterate, `run.result` still settles.
- **Cancel** with `signal`, or by leaving the loop early (`break`): the run
  stops at the next boundary (the in-flight request and the tool see the
  abort) and `result` resolves with `stop: "cancelled"` and the history so far
  — never a half-written assistant message.
- **Errors are thrown**, never a stop reason: the iterator throws and
  `run.result` rejects with the same error.
- `maxRounds` caps the model rounds; at the cap the model gets one last round
  with no tools to give its answer (`stop: "max_rounds"`). Default unlimited.
- The sampling options (`temperature`, `topP`, …) override the model's for
  this call: see [Sampling](#sampling).

## Messages

```ts
type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; reasoning?: Reasoning }
  | { role: "tool"; toolCallId: string; content: string | ContentPart[]; isError?: boolean };
type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; data: Uint8Array | string /* base64 */; mimeType: string };
```

To continue a conversation, pass `result.messages` back with the next user
message (and the same `system`). `result.messages` is **JSON-safe**: images
come back as base64 strings, so you can store it and load it in another
process; the next request is byte-for-byte what continuing in memory would
send.

- A message's text parts are joined with a newline and its images are sent
  after them: interleaving is not kept.
- `reasoning` is opaque: the model's own reasoning (OpenAI-compatible
  `reasoning_content`, Anthropic thinking blocks), sent back only to the
  provider that produced it. Pass it back unchanged; a malformed one is refused.
- The loop's own notes (an empty-round nudge, a re-ask after a reply cut at
  the output limit) come back as plain `user` messages: they are part of what
  the model saw.

## Tools

```ts
defineTool<I>({ name, description, parameters /* JSON Schema */, validate?, run })
```

`run(input, { signal, toolCallId })` returns a string or `{ content, isError }`.
Without `validate`, the input must be a JSON object with the schema's
top-level `required` keys. Every failure — bad JSON, a failed validation, a
throwing `validate` or `run` — becomes an **error result the model reads**,
never a crash. An unknown tool name is one too.

`approve(call)` decides each call before it runs: `true` runs it; `false` or
`{ deny: "reason" }` answers it as an error result without running it; a
throw fails the run (the call never runs). Without `approve`, every call runs.
`approve` gets no signal: one that never settles keeps the run (and
`run.result`) waiting even after a cancel or a `break` — give it its own timeout.

### Zod

```ts
import { z } from "zod"; // zod 4 — or `from "zod/v4"` on zod ≥ 3.25
import { zodTool } from "@tentacle-so/devkit/zod";

const addItem = zodTool({
  name: "add_item",
  description: "Add an item to the cart",
  schema: z.object({ id: z.string(), qty: z.number().int().default(1) }),
  run: async ({ id, qty }) => `added ${qty} × ${id}`,
});
```

Zod 4 schemas only. A classic Zod 3 schema (`import { z } from "zod"` on zod
3) is refused with a `DevkitUsageError` when the tool is defined. The model is
given the schema's input side (a field with a default is optional to it).

## Models

```ts
createOpenAICompatible({ baseURL, model, apiKey?, fetch?, maxTokens?, reasoningEffort?, retry?, ...sampling })
createAnthropic({ model, apiKey, baseURL? /* https://api.anthropic.com/v1 */, fetch?, maxTokens?, retry?,
  temperature?, topP?, topK? })
```

`retry` is on by default (3 attempts) for a connection that drops before any
output and for 429/500/502/503/529 answers (honouring `retry-after`);
`retry: false` turns it off, `onRetry` reports each retry. A `Model` is
opaque: only these factories make one.

### Sampling

Set a sampling parameter on the model (its default) or on one `runAgent`
call: the call's value wins, field by field, and a field set on neither is not
sent at all (the server's own default applies). There is no `seed`.

| Option | Sent as | OpenAI API | Other OpenAI-compatible servers | Anthropic |
|---|---|---|---|---|
| `temperature` | `temperature` | yes | yes | yes |
| `topP` | `top_p` | yes | most | yes |
| `topK` | `top_k` | no | non-standard: llama.cpp, vLLM and others honour it; some ignore it | yes |
| `minP` | `min_p` | no | non-standard, as `topK` | refused |
| `presencePenalty` | `presence_penalty` | yes | most | refused |
| `frequencyPenalty` | `frequency_penalty` | yes | most | refused |
| `repetitionPenalty` | `repetition_penalty` | no | non-standard, as `topK` | refused |

- A server that silently ignores a field gives no signal: check your server's
  documentation before relying on one.
- If a server answers 400 naming `top_p`, or naming the non-standard group
  (`top_k`, `min_p`, `repetition_penalty`, dropped together), the request is
  retried once without it, and that `Model` stops sending it.
- Some recent Claude models refuse `temperature` and `topP` together (a 400
  naming `top_p`): by the rule above the request is retried without `top_p`,
  so only `temperature` applies. Set one of the two on those models.
- A zero is a value: `temperature: 0` on a call overrides the model's.
- On an Anthropic model, a parameter the Messages API does not accept is a
  `DevkitUsageError` before any request — from `createAnthropic` or from the
  `runAgent` call — never silently ignored. A value that is not a finite
  number is one too.

## Long conversations

```ts
const model = createOpenAICompatible({ baseURL, model: "local", contextWindow: 32_768 });
const run = runAgent({ model, messages, tools, compact: "auto" });
```

`compact: "auto"` keeps a run going when the conversation outgrows the
model's context window: the head of the history is summarised by the model
(a separate, tool-free request) and replaced by that summary, the most recent
messages kept verbatim, and the round is sent again.

- **The window** is `contextWindow` on the model, or what the server reports:
  llama.cpp, vLLM and Ollama report theirs, and for Anthropic the Models API's
  `max_input_tokens` is read (else a built-in table of Claude models; a gateway
  or alias id is not in it). With both, the smaller wins: declare a LOWER
  window to compact earlier than the real limit. `compact: "auto"` with no
  window known rejects `run.result` with a `DevkitUsageError` before any
  model request.
- **When:** before a request that would not fit (estimated from the last
  measured prompt plus the messages since, and counted exactly when the
  server can), when the server refuses the prompt as too long, or when a reply
  is cut at a full window.
- **Once per run.** A second fill in the same run, or a summary that fails
  (empty, cut, too large), throws `ContextWindowFullError`; the history is not
  changed by a failed attempt. A cancel during the summary ends the run as
  `cancelled` with the history untouched.
- **What you see:** a `{ type: "compaction", before, after, usage }` event.
  The summary's tokens are added to `result.usage` and are on that event,
  never in a `usage` event (those stay the conversation's own).
- **What you keep:** `result.messages` is the compacted conversation: your
  `role: "system"` messages, one `user` message starting with
  `[devkit: summary of the earlier conversation]`, then the recent messages.
  Images and reasoning in the summarised part are gone (an image is named in
  the summary). A message of yours that starts with that marker is read as a
  summary.
- **Without `compact`**, a declared `contextWindow` still sizes each request
  (`max_tokens` clamped to the room left when the model's output cap is
  known), and a conversation that does not fit throws `ContextWindowFullError`
  instead of sending. With neither option nothing changes: no probe, no
  sizing.

## Errors

`ModelRequestError` (a non-2xx answer: `status`, `body`), `ModelServerError`
(an error inside a 200 stream), `ModelConnectionError` (the connection
dropped), `ModelStreamCutError` (the reply was cut: no stop reason, or a tool
call cut at the output limit), `ToolCallLeakError` (the model wrote a tool
call as text, twice), `ImageVerifyUnavailableError` (images need Web Crypto:
serve a browser page from https or localhost), `ContextWindowFullError` (the
conversation does not fit the window and could not be compacted: `stage`,
`used`, `window`, `usage`, and the summariser's error as `cause`), and
`DevkitUsageError` (misuse:
a `Model` or `Tool` not made by the factories, a second iteration, a malformed
message or base64 image) — thrown before any request.

## Runtimes

Tested on every change against the packed tarball: Node 20, 22 and 24, Bun
1.4.5, and Cloudflare's workerd. Node 20 is end-of-life (2026-04-30) and is
kept as the floor while it costs one CI leg.

## Versioning

`0.x`: a minor version may break the API; every break is in the
[CHANGELOG](https://github.com/gmeghnag/tentacle/blob/main/packages/kernel/CHANGELOG.md).
Only `@tentacle-so/devkit` and `@tentacle-so/devkit/zod` are public; nothing
else in the package is an import path.

### Not yet

Tools that return images, parallel tool calls, a token budget, your own
`Model` implementation, retry or notice events, CommonJS.

## Licence

Apache-2.0. See `LICENSE` and `NOTICE`.
