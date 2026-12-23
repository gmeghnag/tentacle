/**
 * docs/fix/browser-tools-need-extension.md: the browser group is offered only
 * where its native host is set up. Availability is derived from the BUILT
 * agent's registry (D3), never from the port alone, and `session/tools` says
 * why a group is missing — including the daemon-derived line for a session
 * built before `tentacle browser setup` ran.
 *
 * Each test names the mutation that turns it red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import { JsonRpcErrorCode } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcError } from "@tentacle/transport";
import { z } from "zod";
import type { Attachment } from "../src/hosted-session.ts";
import { BROWSER_SET_UP_LATER } from "../src/mapping.ts";
import { type BrowserHostPort, SessionHost } from "../src/session-host.ts";

const CWD = "/tmp/browser-unavailable";
const env = {} as ExecutionEnvironment;

/** A model that answers with one short turn: nothing here needs a real round. */
class Quiet implements ModelProvider {
  readonly id = "quiet";
  async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "text", delta: "ok" };
    yield { type: "done" };
  }
}

/** A no-op tool named like a browser group member (`groupOfTool` reads the NAME). */
function browserish(): Tool {
  return {
    name: "browser_click",
    description: "click",
    inputSchema: z.object({}).passthrough(),
    permission: "none",
    async execute() {
      return { content: "ok" };
    },
  };
}

const PORT: BrowserHostPort = {
  status: async () => ({ available: true, tabs: [] }),
  retitle: () => {},
};

function rig(opts: {
  /** The agent registers a `browser` group tool (a build made while offered). */
  readonly browserTools?: boolean;
  /** The port: the HOST has the user's Chrome (a pod has none). */
  readonly port?: boolean;
  /** The host's live list of groups it cannot offer. */
  readonly unavailable?: readonly { readonly group: string; readonly reason: string }[];
}) {
  const host = new SessionHost({
    defaultCwd: CWD,
    ...(opts.port === false ? {} : { browser: PORT }),
    ...(opts.unavailable ? { unavailableGroups: () => opts.unavailable ?? [] } : {}),
    createAgent: () => {
      const permissions = new PermissionBroker();
      const registry = new ToolRegistry();
      if (opts.browserTools === true) registry.register(browserish());
      const agent = new Agent({
        model: new Quiet(),
        tools: registry,
        env,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  const frames: unknown[] = [];
  const attachment: Attachment = { send: (u) => frames.push(u) };
  const { hosted } = host.open({ create: true }, attachment);
  return { host, hosted, frames };
}

const CLEAR = { kind: "browser" as const, name: "clear", enabled: true };

describe("the browser's availability is the built registry (D3)", () => {
  test("a port with NO browser tools: no `browser` on the wire, the op refused", () => {
    // Mutation: project from the port alone (`browserPort !== undefined`) → present.
    const { hosted } = rig({ browserTools: false });
    expect(hosted.capabilities().browser).toBeUndefined();
    expect(() => hosted.setCapability(CLEAR)).toThrow(RpcError);
    try {
      hosted.setCapability(CLEAR);
    } catch (error) {
      expect((error as RpcError).code).toBe(JsonRpcErrorCode.InvalidParams);
    }
  });

  test("a port WITH the group: `browser` present, the op accepted", () => {
    // Mutation: never set `browserRegistered` from the agent → absent.
    const { hosted } = rig({ browserTools: true });
    expect(hosted.capabilities().browser?.secrets).toBe("masked");
    expect(hosted.setCapability(CLEAR).capabilities.browser?.secrets).toBe("clear");
  });

  test("a group ON but registered: nothing is reported missing", () => {
    const { hosted } = rig({
      browserTools: true,
      unavailable: [{ group: "browser", reason: "extension not installed" }],
    });
    expect(hosted.tools().unavailable).toBeUndefined();
  });
});

describe("why a group is missing (`session/tools.unavailable`)", () => {
  test("built before setup, the host list now empty → the daemon-derived line", () => {
    // Mutation: drop the derived line → `unavailable` absent, the session says nothing.
    const { hosted } = rig({ browserTools: false, unavailable: [] });
    expect(hosted.tools().unavailable).toEqual([
      { group: "browser", reason: BROWSER_SET_UP_LATER },
    ]);
  });

  test("the host's own reason wins when it has one (never overwritten)", () => {
    const reason = "extension not installed — run tentacle browser setup";
    const { hosted } = rig({ browserTools: false, unavailable: [{ group: "browser", reason }] });
    expect(hosted.tools().unavailable).toEqual([{ group: "browser", reason }]);
  });

  test("a host with no browser never reads the agent's tool registry", () => {
    // Mutation: derive `browserRegistered` in the constructor (or on every
    // swap) → this agent (`tools: {}` — a session rig with no registry) throws
    // and `session/open` fails with `internal error`.
    const host = new SessionHost({
      defaultCwd: CWD,
      createAgent: () => ({
        agent: new Agent({ model: new Quiet(), tools: {} as never, env }),
        permissions: new PermissionBroker(),
      }),
    });
    const { hosted } = host.open({ create: true }, { send: () => {} });
    expect(hosted.capabilities().browser).toBeUndefined();
    const next = new Agent({ model: new Quiet(), tools: {} as never, env });
    hosted.swapAgent(next, { settingsReport: { carried: {}, overridden: {} }, id: "S" });
    expect(hosted.capabilities().browser).toBeUndefined();
  });

  test("a pod-style host (no port, no list) reports no `unavailable` at all", () => {
    // Mutation: add the derived line without a port → a pod invents a reason.
    const { hosted } = rig({ browserTools: false, port: false });
    expect(hosted.tools().unavailable).toBeUndefined();
  });
});

describe("a settings rebuild follows the new build", () => {
  test("a swap to an agent WITH the group tells every client the switch exists", () => {
    // Mutation: skip the changed-registration emit → the phone keeps no browser switch.
    const { hosted, frames } = rig({ browserTools: false });
    expect(hosted.capabilities().browser).toBeUndefined();
    const permissions = new PermissionBroker();
    const registry = new ToolRegistry();
    registry.register(browserish());
    const next = new Agent({
      model: new Quiet(),
      tools: registry,
      env,
      requestPermission: (req, options) => permissions.request(req, options),
    });
    hosted.swapAgent(next, { settingsReport: { carried: {}, overridden: {} }, id: "S" });
    const caps = (frames as { update: { type: string } }[])
      .map((f) => f.update)
      .filter((u) => u.type === "capabilities");
    expect(caps.length).toBe(1);
    expect(hosted.capabilities().browser?.secrets).toBe("masked");
  });
});
