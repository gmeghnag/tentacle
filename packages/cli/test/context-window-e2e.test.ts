/**
 * A fake llama.cpp server that stops at `n_ctx` (docs/feat/context-exhaustion-s2.md
 * Tests 2): a real `OpenAIProvider` (injected `fetch`) driven by a real `Agent`
 * configured at 115000 while the server's window is 8192.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import type { ChatMessage, ExecutionEnvironment } from "@tentacle/core";
import { ContextFullError } from "@tentacle/core";
import { OpenAIProvider } from "@tentacle/providers";
import { ToolRegistry } from "@tentacle/tools";

const N_CTX = 8192;
const MARGIN = Math.ceil(N_CTX / 50);

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

interface Payload {
  readonly messages: readonly { readonly content?: unknown }[];
  readonly max_tokens?: number;
}

/**
 * `tokensPerChar`: how the SERVER counts the prompt (the truth); the agent only
 * estimates. Generation runs until prompt + generated reaches `n_ctx` or
 * `max_tokens`, then stops `length`; a prompt alone ≥ `n_ctx` is a 400.
 */
function llamaServer(tokensPerChar: number) {
  const payloads: Payload[] = [];
  const serverPrompts: number[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/props")) {
      return Response.json({ default_generation_settings: { n_ctx: N_CTX }, total_slots: 1 });
    }
    if (!url.endsWith("/v1/chat/completions")) {
      return new Response("not found", { status: 404 });
    }
    const payload = JSON.parse(String(init?.body)) as Payload;
    payloads.push(payload);
    const chars = payload.messages.reduce(
      (n, m) => n + (typeof m.content === "string" ? m.content.length : 0),
      0,
    );
    const prompt = Math.ceil(chars * tokensPerChar);
    serverPrompts.push(prompt);
    if (prompt >= N_CTX) {
      return Response.json(
        {
          error: {
            code: 400,
            message: "the request exceeds the available context size, try increasing it",
            type: "exceed_context_size_error",
          },
        },
        { status: 400 },
      );
    }
    const cap = payload.max_tokens ?? Number.POSITIVE_INFINITY;
    const generated = Math.min(N_CTX - prompt, cap);
    const chunk = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`;
    const sse = `${
      chunk({ choices: [{ index: 0, delta: { content: "partial answer" } }] }) +
      chunk({ choices: [{ index: 0, delta: {}, finish_reason: "length" }] }) +
      chunk({ choices: [], usage: { prompt_tokens: prompt, completion_tokens: generated } })
    }data: [DONE]\n\n`;
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  return { fetchImpl, payloads, serverPrompts };
}

async function runTurn(tokensPerChar: number, content: string) {
  const server = llamaServer(tokensPerChar);
  const model = new OpenAIProvider({
    baseURL: "http://llama:8080/v1",
    model: "qwen",
    maxTokens: 32_768,
    fetch: server.fetchImpl,
  });
  const agent = new Agent({
    model,
    tools: new ToolRegistry(),
    env: noopEnv,
    contextBudget: { window: 115_000 },
  });
  const messages: ChatMessage[] = [{ role: "user", content }];
  let error: unknown;
  try {
    for await (const _ of agent.runMessages(messages, "s1")) {
      // drain
    }
  } catch (e) {
    error = e;
  }
  return { ...server, error, messages };
}

const sentContinue = (payloads: readonly Payload[]): boolean =>
  payloads.some((p) =>
    p.messages.some((m) => typeof m.content === "string" && /continue/i.test(m.content)),
  );

describe("a fake llama.cpp server with n_ctx 8192 under a 115000 config", () => {
  test("the window fills mid-reply: max_tokens fits the server window, no 'continue', ContextFullError", async () => {
    // The server counts MORE than the agent estimates: the reply runs into n_ctx.
    const { payloads, serverPrompts, error } = await runTurn(0.5, "lorem ipsum ".repeat(500));
    expect(payloads.length).toBe(1);
    const sent = payloads[0]?.max_tokens ?? Number.POSITIVE_INFINITY;
    expect(sent).toBeLessThanOrEqual(N_CTX - MARGIN);
    expect(sent).toBeLessThan(N_CTX - (serverPrompts[0] ?? 0) / 2);
    expect(sentContinue(payloads)).toBe(false);
    expect(error).toBeInstanceOf(ContextFullError);
    expect(error instanceof ContextFullError ? error.stage : undefined).toBe("length");
  });

  test("the prompt alone overflows the server: its 400 → ContextFullError(refused), never re-asked", async () => {
    const { payloads, error } = await runTurn(1, "x".repeat(9_000));
    expect(payloads.length).toBe(1);
    expect(sentContinue(payloads)).toBe(false);
    expect(error instanceof ContextFullError ? error.stage : undefined).toBe("refused");
    expect(error instanceof ContextFullError ? error.message : "").toContain(
      "exceeds the available context size",
    );
  });
});
