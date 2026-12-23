/**
 * The CORE USER JOURNEY of docs/feat/generic-ask-questions.md (AGENTS §8/§9): a
 * remote agent asks the person a question during a session → the phone sees an
 * ordinary ask with «Skip» and «Answer…», the lock-screen projection offers only
 * Skip, auto-accept and an external caller cannot answer → the person types the
 * answer on the phone → the asking child receives the words, and the terminal's
 * prompt closes on `permission_resolved`.
 *
 * The rig is `generic-ask-journey.test.ts`'s: a real `SessionHost` + `Connection`
 * per client, the phone a real `RemoteClient` with its real device principal and
 * `initialize`, the terminal a token `RemoteClient`, a raw observer. The asking
 * child is the agent harness's own `askRemoteQuestion`, through the session's
 * broker. Cross-cutting rules crossed: the blocking fallback (one class now),
 * permission routing / single broker, auto-accept (ON, both the clients' and the
 * daemon's own), the external caller's `owner-only` rule.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Agent, SessionGrants, askRemoteQuestion } from "@tentacle/agent";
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
import { askOf, callerMayAnswer } from "../src/external/asks.ts";
import * as askMap from "../src/permission-map.ts";
import { SessionHost } from "../src/session-host.ts";

const PROJECT = { key: "proj-genericaskq01", cwd: "/u/proj" };
const SESSION = "S";
const key = (fill: number) => new Uint8Array(32).fill(fill);

const connections: Connection[] = [];
const scratchDirs: string[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
  for (const d of scratchDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function rig() {
  /** What the asking child got back from the person, in order. */
  const answers: (string | undefined)[] = [];
  let calls = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      // Turn 1 only creates the session; turn 2 runs the child that asks.
      if (calls++ === 1) {
        yield { type: "tool_call", toolCall: { id: "c1", name: "helper", arguments: "{}" } };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const server = new SessionHost({
    defaultCwd: "/tmp/generic-ask-questions-journey",
    sharedAutoAccept: true,
    answersAutoAccept: true,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register({
        name: "helper",
        description: "a child whose remote agent asks the person",
        inputSchema: z.object({}),
        permission: "none",
        execute: async (_input, ctx) => {
          // As `subagentRequester` attributes it: the asking call, a child.
          const requester = (req: PermissionRequest, options?: object) =>
            permissions.request(req, {
              ...options,
              toolCallId: ctx.toolCallId ?? "c1",
              origin: "subagent",
              agent: { type: "a2a:helper", description: "review" },
            });
          answers.push(
            await askRemoteQuestion(
              { requester, grants: new SessionGrants(), sessionId: SESSION },
              { agent: "a2a:helper", question: "Which branch?", signal: ctx.signal },
            ),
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
  const scratch = join(import.meta.dir, "../../../.tentacle/tmp/generic-ask-questions-journey");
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
  /** The first ask of EITHER blocking type (red on today's `question_request`). */
  const firstAsk = (): { readonly type: string } | undefined =>
    updates
      .map((u) => u.update as { readonly type: string })
      .find((u) => u.type === "permission_request" || u.type === "question_request");
  const resolved = (): boolean => updates.some((u) => u.update.type === "permission_resolved");
  return { firstAsk, resolved };
}

describe("journey: a remote agent's question is an ordinary ask", () => {
  test("phone sees Skip/Answer…; lock screen, auto-accept and a caller cannot answer; the words reach the child; the terminal closes", async () => {
    const { answers, link } = rig();
    const { principal, computer } = phonePrincipal();
    const phoneFactory = link({ principal });
    const tuiFactory = link({ peerName: computer });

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
      // Session auto-accept ON, set from the phone.
      await until(() => tuiSession.autoAccept.shared() && phoneSession.autoAccept.shared());
      await phoneSession.autoAccept.set("on");
      await until(() => tuiSession.autoAccept.current() === "on");

      const turn = (async () => {
        for await (const _event of tuiSession.send("ask the helper")) {
          // drain
        }
      })().catch(() => {
        // the link closes under a failing assertion
      });

      // 1. The question arrives as an ORDINARY ask: kind question, human,
      // Skip (quick deny) + Answer… (reply), the 4000 bound, no allow.
      await until(() => wire.firstAsk() !== undefined);
      expect(wire.firstAsk()?.type).toBe("permission_request");
      const update = wire.firstAsk() as PermissionRequestUpdate;
      expect(update.tool).toBe("a2a_question");
      expect(update.kind).toBe("question");
      expect(update.human).toBe(true);
      expect(update.autoAnswer).toBeUndefined();
      expect(update.options.map((o) => [o.optionId, o.role, o.name, o.quick === true])).toEqual([
        ["skip", "deny", "Skip", true],
        ["answer", "reply", "Answer…", false],
      ]);
      expect(update.reply).toEqual({
        maxChars: 4000,
        placeholder: "Your answer",
        send: "Send answer",
      });
      // Both clients drew it; the laptop floor read kind question from the tool.
      await until(() => phoneAsked !== undefined && tuiAsked);
      expect(phoneAsked?.kind).toBe("question");
      expect(phoneAsked?.human).toBe(true);

      // 2. The lock screen and the push offer only Skip.
      expect(askMap.liveActivityAskOptions(update.options)).toEqual([
        { optionId: "skip", role: "deny", quick: true },
      ]);
      expect(askMap.pushAskOptions(update.options).map((o) => [o.optionId, o.role])).toEqual([
        ["skip", "deny"],
      ]);

      // 3. Auto-accept is ON (clients and daemon) and did not answer it.
      expect(phoneSession.autoAccept.current()).toBe("on");
      expect(wire.resolved()).toBe(false);
      expect(answers).toEqual([]);

      // 4. An external caller in `both` mode may not answer it (owner-only).
      const external = askOf(update, true);
      expect(external.kind).toBe("question");
      expect(callerMayAnswer(external, "both")).toBe(false);

      // 5. The person types the answer on the phone (the sheet's reply option).
      if (phoneAnswer === undefined) throw new Error("the phone was never asked");
      phoneAnswer({ allowed: false, optionId: "answer", message: "release-1" });

      // 6. The asking child receives the words.
      await until(() => answers.length === 1);
      expect(answers).toEqual(["release-1"]);
      await turn;

      // 7. The terminal's prompt was withdrawn on `permission_resolved`.
      await until(() => tuiWithdrawn);
      expect(wire.resolved()).toBe(true);
      expect(tui.pendingPermissionsOf(SESSION)).toEqual([]);
      expect(phone.pendingPermissionsOf(SESSION)).toEqual([]);
    } finally {
      phone.close();
      tui.close();
    }
  });
});
