/**
 * fix/desktop-ask-buttons — the core journey (AGENTS §8): real daemon
 * `Connection` + `SessionHost` + agent loop, real desktop toolset and lease
 * store over a FAKE helper, a phone at its real `initialize` capabilities.
 *
 * The person approves from the lock screen (the quick option) → that one action
 * runs → the next action on the app asks again → «Allow for this session» in
 * the app (the lasting option) → the third action runs unasked. Crosses: the
 * single broker, auto-accept, quick answers.
 *
 * Mutation: remember on any allowed answer → the second ask never arrives.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ChatRequest,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  quickOf,
} from "@tentacle/core";
import {
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  Method,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
} from "@tentacle/protocol";
import { DesktopLeases, ToolRegistry, createDesktopToolset } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { until } from "../../client/test/support/fakes.ts";
import { Connection } from "../src/connection.ts";
import type { DesktopPort } from "../src/desktop-port.ts";
import { SessionHost } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

const WINDOW = {
  id: "w1",
  app: "Notes",
  title: "Scratch",
  bounds: { x: 0, y: 0, w: 800, h: 600 },
  focused: true,
  minimized: false,
};

async function journey() {
  const typed: string[] = [];
  let n = 0;
  const leases = new DesktopLeases({
    now: () => 10_000,
    arm: async () => {},
    disarm: () => {},
    token: () => `tok-${++n}`,
    schedule: () => 1,
    unschedule: () => {},
  });
  const toolset = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        if (op === "windows") return { windows: [WINDOW], displays: [] };
        if (op === "input") typed.push((args.input as { text: string }).text);
        return {};
      },
    },
    neverCapture: [],
    leases,
    actions: true,
    now: () => 10_000,
  });

  let call = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
      const text = ["one", "two", "three"][call];
      call += 1;
      if (text !== undefined) {
        yield {
          type: "tool_call",
          toolCall: {
            id: `c${call}`,
            name: "desktop_type",
            arguments: JSON.stringify({ window: "w1", text }),
          },
        };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const persister = new SessionPersister({
    store: new SpyDaemonStore(),
    cwd: "/tmp/p",
    model: "m",
    onError: () => {},
  });
  const host = new SessionHost({
    defaultCwd: "/tmp/p",
    persister,
    desktop: toolset as unknown as DesktopPort,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      for (const tool of toolset.tools({
        maxEdge: 1568,
        maxImageBytes: 5_000_000,
        // The SINGLE broker: an ask goes to the phone.
        ask: (req, options) => permissions.request(req, options),
        auto: () => true,
      })) {
        tools.register(tool);
      }
      const agent = new Agent({
        model,
        tools,
        env: {
          id: "noop",
          exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
          readFile: async () => "",
          writeFile: async () => {},
        },
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  const [d, c] = createChannelPair();
  const connection = new Connection(d, host, undefined, {
    principal: { kind: "device", id: "phone" },
  });
  connections.push(connection);
  const updates: KnownSessionUpdateParams[] = [];
  const phone = new RpcPeer(c, {
    onNotification: (method, params) => {
      if (method === "session/update") updates.push(params as KnownSessionUpdateParams);
    },
    onRequest: async (method) => {
      throw new Error(`unexpected request ${method}`);
    },
  });
  await phone.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
  });
  await phone.request("session/open", { sessionId: "S", create: true });
  const asks = (): PermissionRequestUpdate[] =>
    updates.flatMap((u) => (u.update.type === "permission_request" ? [u.update] : []));
  /** Answer the `i`th ask with the option `pick` chooses among those received. */
  const answer = async (
    i: number,
    pick: (options: PermissionRequestUpdate["options"]) => string | undefined,
  ) => {
    const ask = asks()[i];
    if (ask === undefined) throw new Error(`no ask ${i}`);
    await phone.request(Method.ResolvePermission, {
      sessionId: "S",
      requestId: ask.requestId,
      optionId: pick(ask.options) ?? "",
    });
  };
  return { phone, asks, answer, typed, leases };
}

describe("journey: allow once from the lock screen, then allow for the session", () => {
  test("one action, then asked again, then lent", async () => {
    const j = await journey();
    void j.phone.request("session/prompt", {
      sessionId: "S",
      turnId: "t1",
      content: [{ type: "text", text: "type" }],
    });
    await until(() => j.asks().length === 1);
    await j.answer(0, (options) => quickOf(options, "allow")?.optionId);
    // The second action asks again: nothing was lent.
    await until(() => j.asks().length === 2);
    expect(j.typed).toEqual(["one"]);
    expect(j.leases.grantView("S")).toBeUndefined();
    await j.answer(1, (options) => options.find((o) => o.lasting === true)?.optionId);
    await until(() => j.typed.length === 3);
    expect(j.typed).toEqual(["one", "two", "three"]);
    expect(j.asks().length).toBe(2);
  });
});
