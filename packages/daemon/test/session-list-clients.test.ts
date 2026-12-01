/**
 * `session/list`'s `clients` breakdown (docs/feat/tentacle-ps.md Design 3, T3):
 * who is attached, by each client's OWN declared `initialize.clientInfo.name` —
 * the phone, the CLI, everything else. Display only: a self-declared name
 * decides no permission. The three counts always sum to `attached`.
 *
 * Mutation (proven, see the doc's Execution): count `attachments.size` into
 * `terminal` → the two-attachment case below reads `2 terms` and fails.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import {
  PROTOCOL_VERSION,
  type SessionListResult,
  SessionListResultSchema,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection } from "../src/connection.ts";
import { SessionHost } from "../src/session-host.ts";
import { APP_CLIENT_NAME, TERMINAL_CLIENT_NAME, clientBreakdown } from "../src/session-list.ts";

const CWD = "/tmp/session-list-clients";

class Quiet implements ModelProvider {
  readonly id = "quiet";
  async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "text", delta: "ok" };
    yield { type: "done" };
  }
}

const host = (): SessionHost =>
  new SessionHost({
    defaultCwd: CWD,
    createAgent: () => ({
      agent: new Agent({
        model: new Quiet(),
        tools: new ToolRegistry(),
        env: {} as ExecutionEnvironment,
      }),
      permissions: new PermissionBroker(),
    }),
  });

type Peer = RpcPeer;
type Info = { readonly name: string; readonly version: string };

/** A client on its own connection over a fresh channel pair. */
function client(session: SessionHost): { readonly peer: Peer; readonly connection: Connection } {
  const [daemonCh, clientCh] = createChannelPair();
  const connection = new Connection(daemonCh, session);
  return {
    connection,
    peer: new RpcPeer(clientCh, { onRequest: () => null, onNotification: () => {} }),
  };
}

async function initialize(peer: Peer, clientInfo?: Info): Promise<void> {
  await peer.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true },
    ...(clientInfo !== undefined ? { clientInfo } : {}),
  });
}

async function listed(peer: Peer): Promise<SessionListResult> {
  return SessionListResultSchema.parse(await peer.request("session/list", {}));
}

const PHONE: Info = { name: "tentacle-app", version: "1.0.0" };
const TERM: Info = { name: "tentacle", version: "1.0.0" };

const tick = (ms = 1): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Poll what the next assertion reads (AGENTS §9: never a fixed sleep). THROWS. */
async function untilAsync(pred: () => Promise<boolean>, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the condition");
    await tick();
  }
}

describe("clientBreakdown (pure)", () => {
  test("the phone, the CLI, and everything else — including an attach with no name", () => {
    // Mutation: map an unknown name onto `terminal` → `other` is never counted.
    expect(clientBreakdown(["tentacle-app", "tentacle", undefined, "some-mcp-bridge", ""])).toEqual(
      { app: 1, terminal: 1, other: 3 },
    );
    expect(clientBreakdown([])).toEqual({ app: 0, terminal: 0, other: 0 });
    // The names the two real clients declare (a rename here breaks the counts).
    expect(APP_CLIENT_NAME).toBe("tentacle-app");
    expect(TERMINAL_CLIENT_NAME).toBe("tentacle");
  });
});

describe("session/list over a real connection (the wiring)", () => {
  test("two attachments, phone + CLI ⇒ {app:1, terminal:1, other:0}, summing to attached", async () => {
    // Mutation: never set `Attachment.client` from `clientInfo.name` → both
    // attachments land in `other`.
    const session = host();
    const phone = client(session);
    const term = client(session);
    const lister = client(session);
    await initialize(phone.peer, PHONE);
    await initialize(term.peer, TERM);
    await initialize(lister.peer, TERM);
    const opened = (await phone.peer.request("session/open", {
      sessionId: "s1",
      create: true,
    })) as { sessionId: string };
    expect(opened.sessionId).toBe("s1");
    await term.peer.request("session/open", { sessionId: "s1" });

    const result = await listed(lister.peer);
    const entry = result.sessions.find((s) => s.sessionId === "s1");
    expect(entry?.clients).toEqual({ app: 1, terminal: 1, other: 0 });
    expect(entry?.attached).toBe(2);
    if (entry === undefined) throw new Error("no entry");
    const clients = entry.clients;
    if (clients === undefined) throw new Error("no breakdown");
    expect(clients.app + clients.terminal + clients.other).toBe(entry.attached);
  });

  test("an attach with NO clientInfo counts as `other` (an MCP/A2A attach)", async () => {
    // Mutation: default the name to "tentacle" → an unnamed attach is called a
    // terminal, which is a lie (OD3).
    const session = host();
    const phone = client(session);
    const silent = client(session);
    const lister = client(session);
    await initialize(phone.peer, PHONE);
    await initialize(silent.peer);
    await initialize(lister.peer, TERM);
    await phone.peer.request("session/open", { sessionId: "s2", create: true });
    await silent.peer.request("session/open", { sessionId: "s2" });

    const result = await listed(lister.peer);
    expect(result.sessions.find((s) => s.sessionId === "s2")?.clients).toEqual({
      app: 1,
      terminal: 0,
      other: 1,
    });
  });

  test("no attachment: `clients` is ABSENT, so a reader says `N clients` (never `0 phone`)", async () => {
    // Mutation: emit `{app:0,terminal:0,other:0}` → an older-reader fallback is
    // indistinguishable from "nobody attached".
    const session = host();
    const opener = client(session);
    const lister = client(session);
    await initialize(opener.peer, TERM);
    await initialize(lister.peer, TERM);
    await opener.peer.request("session/open", { sessionId: "s3", create: true });

    // The connection goes away: the session stays, its attachments go to zero.
    opener.connection.close();
    await untilAsync(async () => {
      const entry = (await listed(lister.peer)).sessions.find((s) => s.sessionId === "s3");
      return entry?.attached === 0;
    });
    const result = await listed(lister.peer);
    const entry = result.sessions.find((s) => s.sessionId === "s3");
    expect(entry?.attached).toBe(0);
    expect(entry?.clients).toBeUndefined();
  });
});
