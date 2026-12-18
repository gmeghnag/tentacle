/**
 * The CORE USER JOURNEY of docs/feat/generic-ask-web.md (AGENTS §8/§9): the
 * agent asks to share a RISKY container → the browser (read + chat grant) shows
 * the options and the daemon's risk sentence, and cannot answer → the phone
 * confirms the danger option → the tool runs and the browser's row closes.
 *
 * Rig of `generic-ask-phone-journey.test.ts`, plus a `web` principal whose
 * broker's requester is the REAL `createWebAsks(...).requester`. Cross-cutting
 * rules crossed: single broker, auto-accept (ON on the phone), the blocking
 * `permission_request` class, the web allowlist (no `session/resolve_permission`).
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
import { Method, PROTOCOL_VERSION } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { createPermissionSheet } from "../../../apps/mobile/src/permission-sheet.ts";
import { createWebAsks } from "../../../apps/web/src/web-asks.ts";
import { RemoteClient } from "../../client/src/remote-client.ts";
import { until } from "../../client/test/support/fakes.ts";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { principalOf } from "../src/device-accept.ts";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity } from "../src/device-store.ts";
import { SessionHost } from "../src/session-host.ts";

const PROJECT = { key: "proj-genericweb", cwd: "/u/proj" };
const SESSION = "S";
const key = (fill: number) => new Uint8Array(32).fill(fill);
const RISK = "This container is privileged";
const DENY_LABEL = "Don't share";
const DANGER_LABEL = "Share anyway with a secret link…";

const RISKY_SHARE: PermissionRequest = {
  kind: "container_share",
  tool: "container_share",
  level: "ask",
  title: "Put container web port 80/tcp on the INTERNET behind a secret link?",
  input: {},
  options: [
    { id: "deny", role: "deny", label: DENY_LABEL, quick: true, response: { allowed: false } },
    { id: "talk", role: "reply", label: "No, let's talk about it", response: { allowed: false } },
    {
      id: "link-risky",
      role: "allow",
      label: DANGER_LABEL,
      danger: { risk: RISK, confirm: "Hold to share anyway" },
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

function rig() {
  const answers: PermissionResponse[] = [];
  let calls = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      // Turn 1 only creates the session; the next calls the asking tool once.
      const call = calls++;
      if (call % 2 === 1) {
        yield { type: "tool_call", toolCall: { id: `c${call}`, name: "share", arguments: "{}" } };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const server = new SessionHost({
    defaultCwd: "/tmp/generic-ask-web-journey",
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
            await permissions.request(RISKY_SHARE, {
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
  const link = (principal: ConnectionPrincipal) => async (): Promise<DuplexChannel> => {
    const [daemonSide, clientSide] = createChannelPair();
    connections.push(new Connection(daemonSide, server, undefined, { principal }));
    return clientSide;
  };
  return { answers, link };
}

function phonePrincipal(): ConnectionPrincipal {
  const scratch = join(import.meta.dir, "../../../.tentacle/tmp/generic-ask-web-journey");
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
  const verdict = new DeviceAuthority({ project: PROJECT, configDir }).authorize(key(2), key(3));
  if (verdict === false) throw new Error("the phone's key was refused");
  const principal = principalOf(verdict);
  if (principal === undefined) throw new Error("no device principal");
  return principal;
}

/** The daemon, a phone (real sheet) and a browser (real web asks, chat grant). */
async function world() {
  const { answers, link } = rig();
  const phoneFactory = link(phonePrincipal());
  const webFactory = link({ kind: "web", grantId: "g1", sessionId: SESSION, scope: "chat" });
  let now = 1_000;
  let phoneSession: ReturnType<RemoteClient["newSession"]> | undefined;
  const sheet = createPermissionSheet({
    now: () => now,
    armMs: 400,
    schedule: () => ({ cancel: () => {} }),
    autoAccept: () => phoneSession?.autoAccept,
  });
  const phone = new RemoteClient(
    await phoneFactory(),
    new PermissionBroker(sheet.requester),
    undefined,
    {
      channelFactory: phoneFactory,
      random: () => 0,
      sharedAutoAccept: true,
      hostLabel: () => "MacBook",
      clientInfo: { name: "tentacle-mobile", version: "1.0.0" },
    },
  );

  const asks = createWebAsks({ hasSubagents: () => false });
  let settled: PermissionResponse | undefined;
  const webBroker = new PermissionBroker(undefined, { holdUntilSet: true });
  webBroker.setRequester((req, options) => {
    const answer = asks.requester(req, options);
    void answer.then((r) => {
      settled = r;
    });
    return answer;
  });
  const web = new RemoteClient(await webFactory(), webBroker, undefined, {
    channelFactory: webFactory,
    random: () => 0,
    clientInfo: { name: "tentacle-web", version: "1.0.0" },
  });
  await phone.initialize();
  await web.initialize();

  // The phone creates the session (turn 1), the browser attaches and starts turn 2.
  phoneSession = phone.newSession(undefined, SESSION);
  for await (const _event of phoneSession.send("hi")) {
    // drain
  }
  await phoneSession.autoAccept.set(true);
  const webSession = web.newSession(undefined, SESSION, undefined, { attach: {} });
  await webSession.open();
  const turn = (async () => {
    for await (const _event of webSession.send("share it")) {
      // drain
    }
  })().catch(() => {
    // the link closes under a failing assertion: the test reads the answers
  });
  return {
    answers,
    sheet,
    phone,
    web,
    asks,
    turn,
    settled: () => settled,
    phoneAutoAccept: () => phoneSession?.autoAccept.current() === true,
    at: (ms: number) => {
      now = ms;
    },
    rawWeb: async () => {
      const ch = await webFactory();
      const peer = new RpcPeer(ch, {
        onNotification: () => {},
        onRequest: async () => {
          throw new Error("unexpected request");
        },
      });
      await peer.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { streaming: true },
        clientInfo: { name: "web", version: "1.0.0" },
      });
      return peer;
    },
    close: () => {
      phone.close();
      web.close();
    },
  };
}

describe("journey: a risky ask is shown in the browser, answered only on the phone", () => {
  test("web shows options + the daemon's risk, never answers; the phone confirms → tool runs, row closes", async () => {
    const w = await world();
    try {
      await until(() => w.sheet.asking && w.asks.rows().length === 1);
      const row = w.asks.rows()[0];
      if (row === undefined) throw new Error("no web row");

      // (a) the browser draws the daemon's words: choices without the danger label, the risk verbatim.
      expect(row.view?.danger).toEqual([{ label: DANGER_LABEL, risk: RISK }]);
      expect(row.view?.choices).toEqual([DENY_LABEL, "No, let's talk about it"]);
      expect(row.view?.choices).not.toContain(DANGER_LABEL);
      expect(row.view?.nothingDrawable).toBe(false);
      expect(row.view?.note).toBeNull();

      // (b) auto-accept is ON on the phone's side and answered nothing.
      expect(w.phoneAutoAccept()).toBe(true);
      expect(w.answers).toEqual([]);

      // (c) the browser cannot answer: its requester is unsettled and the daemon refuses
      // `session/resolve_permission` from the web principal; the ask stays pending.
      const requestId = w.phone.pendingPermissionsOf(SESSION)[0];
      if (requestId === undefined) throw new Error("the phone holds no ask");
      const raw = await w.rawWeb();
      let refusal: unknown;
      try {
        await raw.request(Method.ResolvePermission, {
          sessionId: SESSION,
          requestId,
          optionId: "link-risky",
        });
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeDefined();
      expect(w.settled()).toBeUndefined();
      expect(w.answers).toEqual([]);
      expect(w.phone.pendingPermissionsOf(SESSION)).toEqual([requestId]);
      expect(w.asks.rows()).toHaveLength(1);

      // (d) the phone confirms the danger option in two steps → the tool gets allow-once.
      w.at(2_000);
      expect(w.sheet.openDanger("link-risky")).toBe("opened");
      expect(w.sheet.confirmDanger(2_500, 4_100)).toBe("sent");
      await until(() => w.answers.length === 1);
      expect(w.answers[0]).toEqual({ allowed: true, scope: "once" });

      // (e) the browser's row closes and its requester settles DISMISSED.
      await w.turn;
      await until(() => w.asks.rows().length === 0);
      expect(w.settled()).toEqual(DISMISSED);
    } finally {
      w.close();
    }
  });
});
