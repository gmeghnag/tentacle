/**
 * docs/fix/guard-unavailable-notice.md: a `serve` daemon's guard failing says why
 * once, in the daemon's own log (`onAudit`) — the daemon has no TUI to tell.
 * The phone's client sets the session `guarded` and sends a prompt; the model asks
 * for a shell command; the endpoint answers 404.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RemoteClient, webSocketChannelFactory } from "@tentacle/client";
import { PermissionBroker } from "@tentacle/core";
import { until } from "../../client/test/support/fakes.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { startDaemon } from "../src/serve.ts";

let server: ReturnType<typeof Bun.serve>;
let dir: string;
let config: TentacleConfig;
let decideCalls = 0;

function modelReply(body: {
  tools?: unknown;
  messages: readonly { role: string }[];
}): string {
  const asked = body.tools !== undefined && !body.messages.some((m) => m.role === "assistant");
  const delta = asked
    ? {
        tool_calls: [
          {
            index: 0,
            id: "call_1",
            type: "function",
            function: { name: "shell", arguments: JSON.stringify({ command: "echo hello" }) },
          },
        ],
      }
    : { content: "done" };
  return [{ delta }, { delta: {}, finish_reason: asked ? "tool_calls" : "stop" }]
    .map((choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`)
    .concat("data: [DONE]\n\n")
    .join("");
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-sgu-"));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/chat/completions")) {
        return new Response(modelReply((await req.json()) as never), {
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (path === "/decide") {
        decideCalls += 1;
        return new Response("model not found", { status: 404 });
      }
      return new Response("", { status: 404 });
    },
  });
  const cwd = join(dir, "project");
  await mkdir(cwd, { recursive: true });
  config = {
    ...(await loadConfig({ cwd })),
    configDir: join(dir, "config"),
    provider: "openai",
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    model: "fake",
    apiKey: "k",
    decision: {
      url: `http://127.0.0.1:${server.port}/decide`,
      timeoutMs: 2000,
      allowAt: 0.9,
      maxConcurrent: 4,
    },
  };
});

afterAll(async () => {
  server?.stop(true);
  await rm(dir, { recursive: true, force: true });
});

test("serve: a guard answered 404 is said once in the daemon's log, never twice", async () => {
  const audit: string[] = [];
  const handle = await startDaemon(config, {
    host: "127.0.0.1",
    port: 0,
    onAudit: (line) => audit.push(line),
  });
  const phone = new RemoteClient(
    await webSocketChannelFactory(handle.url, {})(),
    new PermissionBroker(() => new Promise(() => {})),
    undefined,
    {
      sharedAutoAccept: true,
      daemonWakes: true,
      hostDesktop: true,
      clientInfo: { name: "tentacle-app", version: "0" },
      channelFactory: webSocketChannelFactory(handle.url, {}),
    },
  );
  try {
    await phone.initialize();
    await phone.openSession(config.cwd, undefined, "S-unavailable");
    const session = phone.newSession(undefined, "S-unavailable", undefined, { attach: {} });
    await session.open();
    session.autoAccept.set("guarded");
    await until(() => session.autoAccept.current() === "guarded", 5_000);
    void (async () => {
      for await (const _event of session.send("run the echo")) {
        // The ask is held for the person; nobody answers it.
      }
    })().catch(() => {});
    await until(() => decideCalls > 0, 10_000);
    await until(() => audit.some((l) => l.includes("Guardrail unavailable")), 5_000).catch(() => {
      throw new Error(`the daemon never said why:\n${audit.join("\n")}`);
    });
    const said = audit.filter((l) => l.includes("Guardrail unavailable"));
    expect(said.length).toBe(1);
    expect(said[0]).toContain("404");
    expect(said[0]).toContain("decision.model is not set");
    expect(said[0]).not.toContain("127.0.0.1");
  } finally {
    phone.close();
    await handle.stop();
  }
}, 30_000);
