/**
 * The CORE USER JOURNEY of docs/feat/generic-ask-wire.md (AGENTS §8/§9): a tool
 * asks to share a risky container → the phone sees it, the lock screen and
 * auto-accept cannot answer it → the person confirms on the phone BY ID → the
 * tool runs; the terminal's prompt closes.
 *
 * Real principals at their real boundaries: a real `SessionHost` + `Connection`
 * per client; the phone a real `RemoteClient` whose principal is built by the
 * real `principalOf(authority.authorize(…))` (as
 * `auto-accept-news-device-journey.test.ts`), the terminal a token
 * `RemoteClient`, both with their real `initialize`. A raw observer reads the
 * wire update the clients got, and the lock-screen / push projections are the
 * notifiers' own (`liveActivityAskOptions`, `pushAskOptions`).
 *
 * The asking tool is test-only: it raises `kind: "container_share"` with the
 * parent design's D9 option set (docs/feat/generic-ask.md), built later.
 * Cross-cutting rules crossed: blocking-update fallback (class unchanged),
 * permission routing / single broker, auto-accept.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  DISMISSED,
  type ModelProvider,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
  type StreamEvent,
} from "@tentacle/core";
import {
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { RemoteClient } from "../../client/src/remote-client.ts";
import { until } from "../../client/test/support/fakes.ts";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { principalOf } from "../src/device-accept.ts";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity } from "../src/device-store.ts";
import * as askMap from "../src/permission-map.ts";
import { SessionHost } from "../src/session-host.ts";

const PROJECT = { key: "proj-genericask01", cwd: "/u/proj" };
const SESSION = "S";
const key = (fill: number) => new Uint8Array(32).fill(fill);

/** The parent's D9 set: no quick allow, a reply, and one danger allow. */
const RISKY_SHARE: PermissionRequest = {
  kind: "container_share",
  tool: "container_share",
  level: "ask",
  title: "Put container web port 80/tcp on the INTERNET behind a secret link?",
  input: {},
  options: [
    { id: "deny", role: "deny", label: "Don't share", quick: true, response: { allowed: false } },
    {
      id: "talk",
      role: "reply",
      label: "No, let's talk about it",
      response: { allowed: false },
    },
    {
      id: "link-risky",
      role: "allow",
      label: "Share anyway with a secret link…",
      danger: { risk: "This container is privileged", confirm: "Hold to share anyway" },
      response: { allowed: true, scope: "once" },
    },
  ],
};

const connections: Connection[] = [];
const scratchDirs: string[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
  for (const d of scratchDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function rig(request: PermissionRequest) {
  /** Every answer the asking tool's gate received, in order. */
  const answers: PermissionResponse[] = [];
  let calls = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      // Turn 1 only creates the session; turn 2 calls the asking tool.
      if (calls++ === 1) {
        yield { type: "tool_call", toolCall: { id: "c1", name: "share", arguments: "{}" } };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const server = new SessionHost({
    defaultCwd: "/tmp/generic-ask-journey",
    sharedAutoAccept: true,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register({
        name: "share",
        description: "asks like a risky container share",
        inputSchema: z.object({}),
        permission: "none",
        execute: async (_input, ctx) => {
          answers.push(
            await permissions.request(request, {
              toolCallId: ctx.toolCallId ?? "c1",
              origin: "call",
              signal: ctx.signal,
            }),
          );
          return { content: "done" };
        },
      });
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
  const link =
    (options: { readonly principal?: ConnectionPrincipal; readonly peerName?: string }) =>
    async (): Promise<DuplexChannel> => {
      const [daemonSide, clientSide] = createChannelPair();
      connections.push(new Connection(daemonSide, server, undefined, options));
      return clientSide;
    };
  return { server, answers, link };
}

/** A device principal for «iPhone», by the real authority over a scratch config dir. */
function phonePrincipal(): { principal: ConnectionPrincipal; computer: string } {
  const scratch = join(import.meta.dir, "../../../.tentacle/tmp/generic-ask-journey");
  mkdirSync(scratch, { recursive: true });
  const configDir = mkdtempSync(join(scratch, "journey-"));
  scratchDirs.push(configDir);
  const created = loadOrCreateIdentity(configDir, {
    name: "MacBook",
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
  const authority = new DeviceAuthority({ project: PROJECT, configDir });
  const verdict = authority.authorize(key(2), key(3));
  if (verdict === false) throw new Error("the phone's key was refused");
  const principal = principalOf(verdict);
  if (principal === undefined) throw new Error("no device principal");
  const computer = authority.computerName();
  if (computer === undefined) throw new Error("no computer name");
  return { principal, computer };
}

/** A raw observer of the session's updates (what every client received). */
async function observe(factory: () => Promise<DuplexChannel>) {
  const updates: KnownSessionUpdateParams[] = [];
  const peer = new RpcPeer(await factory(), {
    onNotification: (method, params) => {
      if (method === "session/update") updates.push(params as KnownSessionUpdateParams);
    },
    onRequest: async (method) => {
      throw new Error(`unexpected request ${method}`);
    },
  });
  await peer.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
  });
  await peer.request("session/open", { sessionId: SESSION });
  const ask = (): PermissionRequestUpdate | undefined =>
    updates.flatMap((u) =>
      u.update.type === "permission_request" ? [u.update as PermissionRequestUpdate] : [],
    )[0];
  const resolved = (): boolean => updates.some((u) => u.update.type === "permission_resolved");
  return { ask, resolved };
}

describe("journey: a danger option is answered only by id, on the phone", () => {
  test("lock screen and auto-accept cannot answer; the phone's explicit id runs the tool; the terminal's prompt closes", async () => {
    const { answers, link } = rig(RISKY_SHARE);
    const { principal, computer } = phonePrincipal();
    const phoneFactory = link({ principal });
    const tuiFactory = link({ peerName: computer });

    // The phone's broker: shows the ask, answers it when the person taps.
    let phoneAsked: PermissionRequest | undefined;
    let phoneAnswer: ((response: PermissionResponse) => void) | undefined;
    const phoneBroker = new PermissionBroker(
      (req, options) =>
        new Promise((resolve) => {
          phoneAsked = req;
          phoneAnswer = resolve;
          options?.signal?.addEventListener("abort", () => resolve(DISMISSED), { once: true });
        }),
    );
    // The terminal's broker: holds its prompt until it is withdrawn.
    let tuiAsked = false;
    let tuiWithdrawn = false;
    const tuiBroker = new PermissionBroker(
      (_req, options) =>
        new Promise((resolve) => {
          tuiAsked = true;
          options?.signal?.addEventListener(
            "abort",
            () => {
              tuiWithdrawn = true;
              resolve(DISMISSED);
            },
            { once: true },
          );
        }),
    );
    const tui = new RemoteClient(await tuiFactory(), tuiBroker, undefined, {
      channelFactory: tuiFactory,
      random: () => 0,
      sharedAutoAccept: true,
      hostLabel: () => "mac-hostname",
      clientInfo: { name: "tentacle", version: "1.0.0" },
    });
    const phone = new RemoteClient(await phoneFactory(), phoneBroker, undefined, {
      channelFactory: phoneFactory,
      random: () => 0,
      sharedAutoAccept: true,
      hostLabel: () => "MacBook",
      clientInfo: { name: "tentacle-mobile", version: "1.0.0" },
    });
    try {
      await tui.initialize();
      await phone.initialize();
      const tuiSession = tui.newSession(undefined, SESSION);
      for await (const _event of tuiSession.send("hi")) {
        // drain: the terminal's own cover of the session
      }
      const phoneSession = phone.newSession(undefined, SESSION, undefined, { attach: {} });
      await phoneSession.open();
      const wire = await observe(tuiFactory);
      // Session auto-accept ON (step 3's precondition), set from the phone.
      await until(() => tuiSession.autoAccept.shared() && phoneSession.autoAccept.shared());
      await phoneSession.autoAccept.set("on");
      await until(() => tuiSession.autoAccept.current() === "on");

      // The turn runs until the tool's ask is answered.
      const turn = (async () => {
        for await (const _event of tuiSession.send("share it")) {
          // drain
        }
      })().catch(() => {
        // the link closes under a failing assertion: step 5 reads the answer
      });

      // 1. Both clients receive the ask; it is `human`; nothing answers it itself.
      await until(() => wire.ask() !== undefined && phoneAsked !== undefined && tuiAsked);
      const update = wire.ask();
      if (update === undefined) throw new Error("no ask on the wire");
      expect(update.human).toBe(true);
      expect(update.kind).toBe("container_share");
      expect(update.autoAnswer).toBeUndefined();
      expect(update.options.map((o) => [o.optionId, o.role])).toEqual([
        ["deny", "deny"],
        ["talk", "reply"],
        ["link-risky", "allow"],
      ]);

      // 2. The lock screen and the push carry no allow option at all.
      expect(askMap.liveActivityAskOptions(update.options)).toEqual([
        { optionId: "deny", role: "deny", quick: true },
      ]);
      expect(askMap.pushAskOptions(update.options).map((o) => [o.optionId, o.role])).toEqual([
        ["deny", "deny"],
      ]);

      // 3. Auto-accept is ON and does not answer (a host's own answer lands in
      // the tick it streams the ask, docs/fix/ask-flash.md): still pending.
      expect(phoneSession.autoAccept.current()).toBe("on");
      expect(wire.resolved()).toBe(false);
      expect(answers).toEqual([]);

      // 4. The person confirms the danger option on the phone, by its id.
      if (phoneAnswer === undefined) throw new Error("the phone was never asked");
      phoneAnswer({ allowed: true, scope: "once", optionId: "link-risky" });

      // 5. The tool receives exactly the declared response.
      await until(() => answers.length === 1);
      expect(answers[0]).toEqual({ allowed: true, scope: "once" });
      await turn;

      // 6. The terminal's prompt was withdrawn and it holds nothing.
      await until(() => tuiWithdrawn);
      expect(tui.pendingPermissionsOf(SESSION)).toEqual([]);
      expect(phone.pendingPermissionsOf(SESSION)).toEqual([]);
    } finally {
      phone.close();
      tui.close();
    }
  });
});
