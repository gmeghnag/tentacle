/**
 * `@tentacle/providers/web` — the Web-runtime-clean entry (docs/feat/tentacle-devkit.md S0).
 *
 * Only the modules that run in a browser / worker: the two providers and what
 * they need. Never `connect-timeout`, `select-provider`, `list-models`,
 * `decision-http`, `local-gate` (they reach `node:`/`Bun`). Guarded by
 * `test/web-runtime.test.ts`.
 */
export * from "./sse.ts";
export * from "./tool-call-stream.ts";
export * from "./openai-provider.ts";
export * from "./anthropic-provider.ts";
export * from "./images.ts";
export * from "./retry.ts";
