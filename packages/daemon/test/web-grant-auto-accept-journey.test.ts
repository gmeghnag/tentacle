/**
 * The CORE USER JOURNEY of docs/feat/web-grant-auto-accept.md (AGENTS §8/§9):
 * a phone approves a browser WITH the auto-accept flag → the browser starts a
 * turn → a shell ask is answered as the computer and the tool runs, with no
 * phone touch. The same journey without the flag: the ask reaches the phone and
 * runs only after its `allow_once`.
 *
 * Real principals at their real boundaries: a `serve`-shaped `DeviceAuthority`
 * + `WebGrantStore` behind the phone's `Connection` (which mints), the phone as
 * a `device` principal and the browser as a `web` principal on their own real
 * `Connection`s with their real `initialize` capabilities (the browser declares
 * no blocking kind). Cross-cutting rules it crosses: permission routing to the
 * phone, the session's shared auto-accept (daemon-answered), the blocking-update
 * fallback and the ask-flash mark. RED on `main`: the flagged case waits.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import {
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
  type SessionUpdate,
  encodeBase64Url,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity } from "../src/device-store.ts";
import type { Attachment } from "../src/hosted-session.ts";
import { SessionHost } from "../src/session-host.ts";
import { WebGrantStore } from "../src/web-grants.ts";
const tick = (ms = 1): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${String(cond)}`);
    await tick();
  }
}
async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) await tick();
}

const PROJECT = { key: "proj-journey0123", cwd: "/u/proj" };
const SESSION = "S";
const key = (fill: number) => new Uint8Array(32).fill(fill);
const done: StreamEvent = { type: "done" };
const text = (delta: string): StreamEvent => ({ type: "text", delta });
const call = (id: string): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name: "askme", arguments: "{}" },
});
const go = [{ type: "text" as const, text: "go" }];

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(): AsyncIterable<StreamEvent> {
    for (const event of this.script[this.turn++] ?? [done]) yield event;
  }
}

const env = {} as ExecutionEnvironment;

function askme(runs: string[]): Tool {
  return {
    name: "askme",
    description: "askme",
    inputSchema: z.object({}).passthrough(),
    permission: "ask",
    async execute() {
      runs.push("askme");
      return { content: "askme ok" };
    },
  };
}

type Req = Extract<SessionUpdate, { type: "permission_request" }>;
const markOf = (u: PermissionRequestUpdate): unknown => (u as { autoAnswer?: unknown }).autoAnswer;

/** One in-process client: sees every update this session emits. */
function client() {
  const frames: KnownSessionUpdateParams[] = [];
  const attachment: Attachment = { send: (u) => frames.push(u) };
  const of = <T extends SessionUpdate["type"]>(type: T) =>
    frames
      .map((u) => u.update)
      .filter((u): u is Extract<SessionUpdate, { type: T }> => u.type === type);
  const pending = (): PermissionRequestUpdate[] => {
    const resolved = new Set(of("permission_resolved").map((u) => u.requestId));
    return of("permission_request").filter((u) => !resolved.has(u.requestId));
  };
  return {
    attachment,
    of,
    get asks() {
      return pending();
    },
  };
}

/** A real `Connection` with `principal`, initialized and attached to `SESSION`. */
async function dial(
  host: SessionHost,
  principal: ConnectionPrincipal,
  options: { readonly webGrants?: DeviceAuthority } = {},
) {
  const [d, ch] = createChannelPair();
  new Connection(d, host, undefined, {
    principal,
    ...(options.webGrants ? { webGrants: options.webGrants } : {}),
  });
  const frames: KnownSessionUpdateParams[] = [];
  const peer = new RpcPeer(ch, {
    onNotification: (method, params) => {
      if (method === "session/update") frames.push(params as KnownSessionUpdateParams);
    },
    onRequest: async (method) => {
      throw new Error(`unexpected request ${method}`);
    },
  });
  await peer.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true },
    clientInfo: { name: "journey", version: "1.0.0" },
  });
  await peer.request("session/open", { sessionId: SESSION });
  const of = <T extends SessionUpdate["type"]>(type: T) =>
    frames
      .map((u) => u.update)
      .filter((u): u is Extract<SessionUpdate, { type: T }> => u.type === type);
  return { peer, frames, of, hangUp: () => ch.close() };
}

describe("journey: the phone approves a browser, the browser's ask runs as the computer", () => {
  test("flag ON → auto-answered, tool runs, no phone touch; flag OFF → the phone answers", async () => {
    const runs: string[] = [];
    let authority: DeviceAuthority | undefined;
    const model = new Scripted([
      [call("c1"), done],
      [text("end"), done],
      [call("c2"), done],
      [text("end"), done],
    ]);
    const host = new SessionHost({
      defaultCwd: "/tmp/web-grant-auto-accept-journey",
      sharedAutoAccept: true,
      answersAutoAccept: true,
      webGrantAutoAccept: (grantId) => authority?.webGrantAutoAccept(grantId) === true,
      createAgent: () => {
        const permissions = new PermissionBroker();
        const registry = new ToolRegistry().register(askme(runs));
        const agent = new Agent({
          model,
          tools: registry,
          env,
          requestPermission: (req, opts) => permissions.request(req, opts),
        });
        return { agent, permissions };
      },
    });

    // The live session (a TUI on the computer opened it): a grant attaches only
    // to a live daemon-hosted session.
    const [td, tc] = createChannelPair();
    new Connection(td, host);
    const tui = new RpcPeer(tc);
    await tui.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
    await tui.request("session/open", { sessionId: SESSION, create: true });

    const scratch = join(import.meta.dir, "../../../.tentacle/tmp/web-grant-auto-accept");
    mkdirSync(scratch, { recursive: true });
    const configDir = mkdtempSync(join(scratch, "journey-"));
    try {
      const created = loadOrCreateIdentity(configDir, {
        name: "mac",
        now: 1_000,
        random: () => key(1),
      });
      if (!created.ok) throw new Error(created.reason);
      const added = addDevice(configDir, {
        project: PROJECT,
        publicKey: key(2),
        pqId: key(3),
        name: "iPhone",
        now: 2_000,
      });
      if (!added.ok) throw new Error(added.reason);
      const grants = new WebGrantStore();
      authority = new DeviceAuthority({
        project: PROJECT,
        configDir,
        webGrants: grants,
      });
      const live = authority;

      // The phone: a real Connection that may mint (it is the issuer).
      const phone = await dial(host, { kind: "device", id: added.device.id }, { webGrants: live });
      const phoneClient = client();
      const { hosted } = host.open({ sessionId: SESSION }, phoneClient.attachment);
      // The session's own auto-accept switch (the person turned it on).
      hosted.setAutoAccept(true, "phone");

      const mint = async (fill: number, autoAccept: boolean) =>
        (await phone.peer.request("device/web_grant", {
          browserKey: encodeBase64Url(key(fill)),
          browserPqId: encodeBase64Url(key(fill + 1)),
          label: "Firefox",
          origin: "https://web.tentacle.so",
          sessionId: SESSION,
          scope: "chat",
          ttlMs: 3_600_000,
          ...(autoAccept ? { autoAccept: true } : {}),
        })) as { status: string; grantId?: string; autoAccept?: boolean };

      // 1) The phone approves WITH the flag: the daemon echoes the stored flag.
      const flagged = await mint(9, true);
      expect(flagged).toMatchObject({ status: "granted", autoAccept: true });
      const grantId = flagged.grantId ?? "";
      expect(live.webGrantAutoAccept(grantId)).toBe(true);

      // 2) The browser starts a turn: its shell ask is answered as the computer.
      const browser = await dial(host, {
        kind: "web",
        grantId,
        sessionId: SESSION,
        scope: "chat",
      });
      await browser.peer.request("session/prompt", {
        sessionId: SESSION,
        turnId: "t1",
        content: go,
      });
      await until(() => runs.length === 1);
      await settle();
      expect(runs).toEqual(["askme"]);
      // The ask was SHOWN to the browser marked and resolved in that same tick
      // (ask-flash), and never waited for the phone.
      const asked = browser.of("permission_request");
      expect(asked.map(markOf)).toEqual(["autoAccept"]);
      expect(browser.of("permission_resolved")).toHaveLength(1);
      expect(phoneClient.asks).toEqual([]);

      // 3) A second grant, WITHOUT the flag: the ask reaches the phone, and the
      //    tool runs only after its answer.
      const plain = await mint(11, false);
      expect(plain).toMatchObject({ status: "granted" });
      expect(plain.autoAccept).toBeUndefined();
      const other = await dial(host, {
        kind: "web",
        grantId: plain.grantId ?? "",
        sessionId: SESSION,
        scope: "chat",
      });
      await other.peer.request("session/prompt", {
        sessionId: SESSION,
        turnId: "t2",
        content: go,
      });
      await until(() => phoneClient.asks.length === 1);
      await settle();
      expect(runs).toEqual(["askme"]);
      expect(other.frames.some((f) => f.update.type === "permission_resolved")).toBe(false);
      expect(asked.map(markOf)).toEqual(["autoAccept"]);
      const pending = phoneClient.asks[0];
      if (pending === undefined) throw new Error("no ask reached the phone");
      expect(markOf(pending)).toBeUndefined();
      host.get(SESSION)?.resolvePermission(pending.requestId, "allow_once");
      await until(() => runs.length === 2);
      await settle();
      expect(runs).toEqual(["askme", "askme"]);
      expect(other.of("permission_resolved")).toHaveLength(1);
    } finally {
      authority?.stop();
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});
