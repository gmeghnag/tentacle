/**
 * The CORE USER JOURNEY of docs/feat/generic-ask-quick.md (AGENTS §8/§9): a
 * tool on the computer asks to share a normal container, its options arriving
 * public-first → the phone's lock screen shows ONE Approve, and it is the
 * secret link → the person taps it → the tool shares by link, never publicly;
 * the terminal's prompt closes.
 *
 * Real principals at their real boundaries (as `generic-ask-journey.test.ts`):
 * a real `SessionHost` + `Connection` per client, the phone a real
 * `RemoteClient` with a device principal from the real authority, the terminal
 * a token `RemoteClient`, both with their real `initialize`. The lock screen is
 * the daemon's real `liveActivityAskOptions` → the phone's real `la-render`
 * buttons → the phone's real `live-activity-action` tap decision.
 * Cross-cutting rules crossed: single broker (the answer goes broker → router
 * → `resolve_permission`), auto-accept (step 3), blocking-update class
 * unchanged, lock-screen narrowness (generic-ask D6).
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
  type ActivityContent,
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { renderActivity } from "../../../apps/mobile/src/la-render.ts";
import { decideActivityAction } from "../../../apps/mobile/src/live-activity-action.ts";
import { RemoteClient } from "../../client/src/remote-client.ts";
import { until } from "../../client/test/support/fakes.ts";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { principalOf } from "../src/device-accept.ts";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity } from "../src/device-store.ts";
import { liveActivityAskOptions } from "../src/permission-map.ts";
import { SessionHost } from "../src/session-host.ts";

const PROJECT = { key: "proj-genericquick01", cwd: "/u/proj" };
const SESSION = "S";
const key = (fill: number) => new Uint8Array(32).fill(fill);

/** A NORMAL container share whose options arrive public-first (owner Q5: the link is quick). */
const SHARE_PUBLIC_FIRST: PermissionRequest = {
  kind: "container_share",
  tool: "container_share",
  level: "ask",
  title: "Put container web port 80/tcp on the INTERNET?",
  input: {},
  options: [
    {
      id: "share_public",
      role: "allow",
      label: "Share PUBLICLY",
      response: { allowed: true, scope: "once", choice: "public" },
    },
    {
      id: "share_link",
      role: "allow",
      label: "Share with a secret link",
      quick: true,
      response: { allowed: true, scope: "once" },
    },
    { id: "reject_once", role: "deny", label: "Deny", quick: true, response: { allowed: false } },
  ],
};

const connections: Connection[] = [];
const scratchDirs: string[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
  for (const d of scratchDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function rig(request: PermissionRequest) {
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
    defaultCwd: "/tmp/generic-ask-quick-journey",
    sharedAutoAccept: true,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register({
        name: "share",
        description: "asks like a normal container share",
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
  return { answers, link };
}

/** A device principal for «iPhone», by the real authority over a scratch config dir. */
function phonePrincipal(): { principal: ConnectionPrincipal; computer: string } {
  const scratch = join(import.meta.dir, "../../../.tentacle/tmp/generic-ask-quick-journey");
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
  const resolvedWith = (): string | undefined =>
    updates.flatMap((u) =>
      u.update.type === "permission_resolved" && u.update.outcome.outcome === "selected"
        ? [u.update.outcome.optionId]
        : [],
    )[0];
  const resolved = (): boolean => updates.some((u) => u.update.type === "permission_resolved");
  return { ask, resolved, resolvedWith };
}

describe("journey: the lock screen answers a public-first share with the secret link", () => {
  test("one Approve = share_link; the tap shares by link, never publicly; auto-accept and the terminal do not answer", async () => {
    const { answers, link } = rig(SHARE_PUBLIC_FIRST);
    const { principal, computer } = phonePrincipal();
    const phoneFactory = link({ principal });
    const tuiFactory = link({ peerName: computer });

    // The phone's broker: shows the ask, answers it when the coordinator does.
    let phoneAnswer: ((response: PermissionResponse) => void) | undefined;
    const phoneBroker = new PermissionBroker(
      (_req, options) =>
        new Promise((resolve) => {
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
      // 3 (precondition). Session auto-accept ON, set from the terminal.
      await until(() => tuiSession.autoAccept.shared() && phoneSession.autoAccept.shared());
      await tuiSession.autoAccept.set("on");
      await until(() => phoneSession.autoAccept.current() === "on");

      const turn = (async () => {
        for await (const _event of tuiSession.send("share it")) {
          // drain
        }
      })().catch(() => {
        // the link closes under a failing assertion: step 5 reads the answer
      });

      // 1. Both clients receive the ask; it is `human`; nothing answers it itself.
      await until(() => wire.ask() !== undefined && phoneAnswer !== undefined && tuiAsked);
      const update = wire.ask();
      if (update === undefined) throw new Error("no ask on the wire");
      expect(update.human).toBe(true);
      expect(update.autoAnswer).toBeUndefined();

      // 2. The daemon's lock-screen projection → the phone's widget: ONE Approve, the link.
      const content: ActivityContent = {
        v: 1,
        slot: "00112233445566778899aabb",
        seq: 1,
        at: 1_800_000_000_000,
        kind: "asking",
        computer: "MacBook",
        project: "proj",
        title: "share",
        turnId: SESSION,
        startedAt: 1_799_999_990_000,
        tool: "container_share",
        ask: {
          requestId: update.requestId,
          tool: update.tool,
          preview: update.title,
          options: liveActivityAskOptions(update.options),
        },
      };
      const view = renderActivity(content);
      expect(view.buttons.filter((b) => b.action === "approve")).toEqual([
        { action: "approve", optionId: "share_link" },
      ]);

      // 3. Auto-accept is ON and does not answer: still pending.
      expect(tuiSession.autoAccept.current()).toBe("on");
      expect(wire.resolved()).toBe(false);
      expect(answers).toEqual([]);

      // 4. The person taps Approve on the lock screen: the real tap decision,
      // its coordinator answering through the phone's broker (→ router → wire).
      const outcome = await decideActivityAction(
        { action: "approve", activityId: "activity-1" },
        {
          activities: [
            {
              id: "activity-1",
              attributes: { v: 1, k: "kid", slot: content.slot },
              contentState: { v: 1, e: "e", c: "c" },
              computerId: "computer-1",
            },
          ],
          keys: [
            {
              computerId: "computer-1",
              publicKey: key(4),
              kid: "kid",
              pushKey: key(5),
              psk: key(6),
            },
          ],
          openContent: () => content,
          coordinator: {
            async answer(input) {
              if (phoneAnswer === undefined) throw new Error("the phone was never asked");
              phoneAnswer(input.allowed ? { allowed: true, scope: "once" } : { allowed: false });
              return "sent";
            },
          },
        },
      );
      expect(outcome).toEqual({ do: "answered", allowed: true });
      await until(() => wire.resolvedWith() !== undefined);
      expect(wire.resolvedWith()).toBe("share_link");

      // 5. The tool shares by link: never `choice: "public"`.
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
