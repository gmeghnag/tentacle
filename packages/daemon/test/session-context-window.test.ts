/**
 * `session/context` carries the window the session counts against
 * (docs/feat/context-exhaustion-s2.md D6): a live session AND the pre-open path.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { PROTOCOL_VERSION, type SessionContextResult } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection } from "../src/connection.ts";
import { SessionHost } from "../src/session-host.ts";

const noopEnv = {
  id: "noop",
  exec() {
    throw new Error("unused");
  },
} as unknown as ExecutionEnvironment;

const model: ModelProvider = {
  id: "windowed",
  maxOutputTokens: 32_768,
  serverContextWindow: async () => 32_000,
  countTokens: async () => 500,
  // biome-ignore lint/correctness/useYield: never streams here
  async *stream(): AsyncIterable<StreamEvent> {
    throw new Error("must not generate");
  },
};

const WINDOW = { configured: 115_000, server: 32_000, effective: 32_000 };

function host(toolsReady = true): SessionHost {
  return new SessionHost({
    defaultCwd: "/tmp/w",
    toolsReady: () => toolsReady,
    createAgent: () => ({
      agent: new Agent({
        model,
        tools: new ToolRegistry(),
        env: noopEnv,
        systemPrompt: "s",
        contextBudget: { window: 115_000 },
      }),
      permissions: new PermissionBroker(),
    }),
  });
}

describe("session/context window", () => {
  test("a live session over RPC returns configured · server · effective", async () => {
    const [daemonCh, clientCh] = createChannelPair();
    const connection = new Connection(daemonCh, host());
    const client = new RpcPeer(clientCh, {});
    await client.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
    });
    await client.request("session/open", { sessionId: "s1", create: true });
    const got = (await client.request("session/context", {
      sessionId: "s1",
    })) as SessionContextResult;
    expect(got).toEqual({ used: 500, exact: true, window: WINDOW });
    connection.close();
  });

  test("the pre-open path carries it, tools complete or still connecting", async () => {
    expect(await host(true).newSessionContext(null)).toEqual({
      used: 500,
      exact: true,
      window: WINDOW,
    });
    expect(await host(false).newSessionContext(null)).toEqual({
      used: 500,
      exact: false,
      window: WINDOW,
    });
  });
});
