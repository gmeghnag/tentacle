# Changelog — @tentacle-so/devkit

All notable changes to `@tentacle-so/devkit` are documented here (the format
is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)). The devkit is
versioned independently of tentacle. It is `0.x`: a minor version may break
the API, and every break is written here. A tag `devkit-v<version>` is
released only when this file has its `## [<version>]` section.

## [0.1.0]

### Added

- `runAgent`: the agent loop as one call — model rounds, tool calls, images,
  streamed `text` / `reasoning` / `tool_start` / `tool_result` / `usage` /
  `turn_end` events, cancellation by `signal` or `break`, an eager start whose
  `result` settles with or without iteration.
- `createOpenAICompatible` and `createAnthropic`, with retry on by default.
- Sampling options on the model and per `runAgent` call: `temperature`,
  `topP`, `topK`, `minP`, `presencePenalty`, `frequencyPenalty`,
  `repetitionPenalty` (Anthropic: the first three; the others are refused).
- `compact: "auto"` on `runAgent`: when the conversation outgrows the context
  window, its head is summarised once per run and the round re-sent; a
  `compaction` event; `ContextWindowFullError` when it cannot fit.
- `contextWindow` on both model factories (the smaller of it and the server's
  window wins); the window is otherwise read from llama.cpp, vLLM, Ollama or
  the Anthropic Models API.
- `defineTool` (JSON Schema) and `zodTool` (`@tentacle-so/devkit/zod`, Zod 4).
- `approve` to allow or deny each tool call.
- JSON-safe `result.messages`: images as base64, the model's reasoning as an
  opaque value sent back only to its provider.
- Typed errors: `ModelRequestError`, `ModelServerError`, `ModelConnectionError`,
  `ModelStreamCutError`, `ToolCallLeakError`, `ImageVerifyUnavailableError`,
  `ContextWindowFullError`, `DevkitUsageError`.
- Tested on Node 20, 22 and 24, Bun 1.4.5 and workerd.
