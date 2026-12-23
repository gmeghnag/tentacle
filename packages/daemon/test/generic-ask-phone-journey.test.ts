/**
 * The CORE USER JOURNEY of docs/feat/generic-ask-phone.md (AGENTS §8/§9): a tool
 * asks something risky → the person confirms it on the phone in two steps → the
 * tool runs; the terminal's prompt closes.
 *
 * S1's rig (`generic-ask-journey.test.ts`) with the phone's ONE broker answered
 * by the REAL permission sheet, drawn by the real `askCard`. Cross-cutting rules
 * crossed: single broker, auto-accept (ON, set from the phone), the
 * blocking-update class (unchanged), permission routing by explicit id.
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
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import {
  type PermissionSheet,
  createPermissionSheet,
} from "../../../apps/mobile/src/permission-sheet.ts";
import { RemoteClient } from "../../client/src/remote-client.ts";
import type { RemoteSession } from "../../client/src/remote-session.ts";
import { until } from "../../client/test/support/fakes.ts";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { principalOf } from "../src/device-accept.ts";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity } from "../src/device-store.ts";
import { SessionHost } from "../src/session-host.ts";

/** The parts of `askCard`'s "asking" view that the journey reads. */
interface Card {
  readonly kind: "asking";
  readonly actions: readonly { readonly label: string }[];
  readonly danger?: readonly { readonly optionId: string; readonly risk: string }[];
  readonly menu: readonly unknown[];
  readonly dangerStep: object | null;
}

// Loaded by a computed path: `ask-card.ts` reaches `react-native` through a type
// import, and its global types would break the root typecheck of this program.
const ASK_CARD: string = "../../../apps/mobile/src/ask-card.ts";
const { askCard } = (await import(ASK_CARD)) as {
  askCard: (
    state: ReturnType<PermissionSheet["view"]>,
    ctx: object,
  ) => Card | { readonly kind: "returned" } | null;
};

const PROJECT = { key: "proj-genericphone", cwd: "/u/proj" };
const SESSION = "S";
const key = (fill: number) => new Uint8Array(32).fill(fill);
const RISK = "This container is privileged";

/** The parent's D9 set: no quick allow, a reply, and one danger allow. */
const RISKY_SHARE: PermissionRequest = {
  kind: "container_share",
  tool: "container_share",
  level: "ask",
  title: "Put container web port 80/tcp on the INTERNET behind a secret link?",
  input: {},
  options: [
    { id: "deny", role: "deny", label: "Don't share", quick: true, response: { allowed: false } },
    { id: "talk", role: "reply", label: "No, let's talk about it", response: { allowed: false } },
    {
      id: "link-risky",
      role: "allow",
      label: "Share anyway with a secret link…",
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
  /** Every answer the asking tool's gate received, in order. */
  const answers: PermissionResponse[] = [];
  let calls = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      // Turn 1 only creates the session; every later turn calls the asking tool once.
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
    defaultCwd: "/tmp/generic-ask-phone-journey",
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
  const link =
    (options: { readonly principal?: ConnectionPrincipal; readonly peerName?: string }) =>
    async (): Promise<DuplexChannel> => {
      const [daemonSide, clientSide] = createChannelPair();
      connections.push(new Connection(daemonSide, server, undefined, options));
      return clientSide;
    };
  return { answers, link };
}

function phonePrincipal(): { principal: ConnectionPrincipal; computer: string } {
  const scratch = join(import.meta.dir, "../../../.tentacle/tmp/generic-ask-phone-journey");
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

function cardOf(sheet: PermissionSheet): Card {
  const view = askCard(sheet.view(), {
    origin: { kind: "main" },
    othersExist: false,
    cols: 40,
    ageMs: null,
    switches: {
      caps: undefined,
      phase: "unsupported",
      hasAutoAccept: false,
      autoAcceptShared: false,
      autoAcceptOn: false,
      error: null,
    },
  });
  if (view?.kind !== "asking") throw new Error("no ask on the phone's card");
  return view;
}

/** The daemon, a terminal and a phone whose broker is answered by the real sheet. */
async function world() {
  const { answers, link } = rig();
  const { principal, computer } = phonePrincipal();
  const phoneFactory = link({ principal });
  const tuiFactory = link({ peerName: computer });
  let now = 1_000;
  // biome-ignore lint/style/useConst: the sheet's closure reads it before the session exists
  let phoneSession: RemoteSession | undefined;
  const sheet = createPermissionSheet({
    now: () => now,
    armMs: 400,
    schedule: () => ({ cancel: () => {} }),
    autoAccept: () => phoneSession?.autoAccept,
  });
  const phoneBroker = new PermissionBroker(sheet.requester);
  const tuiPrompts: ((response: PermissionResponse) => void)[] = [];
  let tuiWithdrawn = false;
  const tuiBroker = new PermissionBroker(
    (_req, options) =>
      new Promise((resolve) => {
        tuiPrompts.push(resolve);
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
  await tui.initialize();
  await phone.initialize();
  const tuiSession = tui.newSession(undefined, SESSION);
  for await (const _event of tuiSession.send("hi")) {
    // drain: the terminal's own cover of the session
  }
  phoneSession = phone.newSession(undefined, SESSION, undefined, { attach: {} });
  const session = phoneSession;
  await session.open();
  await until(() => tuiSession.autoAccept.shared() && session.autoAccept.shared());
  await session.autoAccept.set("on");
  await until(() => tuiSession.autoAccept.current() === "on");
  const turn = () =>
    (async () => {
      for await (const _event of tuiSession.send("share it")) {
        // drain
      }
    })().catch(() => {
      // the link closes under a failing assertion: the test reads the answers
    });
  return {
    answers,
    sheet,
    tui,
    phone,
    session,
    tuiPrompts,
    withdrawn: () => tuiWithdrawn,
    turn,
    at: (ms: number) => {
      now = ms;
    },
    close: () => {
      phone.close();
      tui.close();
    },
  };
}

describe("journey: a risky ask is confirmed on the phone in two steps", () => {
  test("danger row, step 2, hold → the tool runs and the terminal's prompt closes", async () => {
    const w = await world();
    try {
      const turn = w.turn();
      await until(() => w.sheet.asking && w.tuiPrompts.length === 1);

      // 1. The card: one capsule, the reply in «…», one danger row with the daemon's words.
      const card = cardOf(w.sheet);
      expect(card.danger?.map((d) => [d.optionId, d.risk])).toEqual([["link-risky", RISK]]);
      expect(card.actions.map((a) => a.label)).toEqual(["Don't share"]);
      expect(card.menu).toEqual([
        { kind: "option", optionId: "talk", label: "No, let's talk about it" },
      ]);

      // 2. Auto-accept is ON and answered nothing; no one-tap path reaches it.
      expect(w.session.autoAccept.current()).toBe("on");
      const requestId = w.phone.pendingPermissionsOf(SESSION)[0];
      if (requestId === undefined) throw new Error("the phone holds no ask");
      w.at(2_000);
      expect(w.sheet.answer("link-risky")).toBe("ignored");
      expect(w.sheet.answerFor(requestId, "allow")).toBe("ignored");
      expect(w.answers).toEqual([]);

      // 3. Step 2 opens only after step 1 armed.
      w.at(1_100);
      expect(w.sheet.openDanger("link-risky")).toBe("ignored");
      w.at(2_000);
      expect(w.sheet.openDanger("link-risky")).toBe("opened");
      expect(cardOf(w.sheet).dangerStep).toMatchObject({
        risk: RISK,
        confirm: "Hold to share anyway",
        lines: [
          "Asked every time, never remembered",
          "Never auto-accepted, never from the lock screen",
          "Release to cancel",
        ],
      });

      // 4. A press from before step 2 armed, a short hold, a closed step: nothing.
      expect(w.sheet.confirmDanger(2_100, 4_000)).toBe("ignored");
      expect(w.sheet.confirmDanger(3_000, 4_400)).toBe("ignored");
      w.sheet.park();
      expect(w.sheet.confirmDanger(3_000, 4_600)).toBe("ignored");
      w.sheet.unpark();
      expect(w.sheet.asking).toBe(true);
      expect(w.answers).toEqual([]);
      expect(w.phone.pendingPermissionsOf(SESSION)).toEqual([requestId]);

      // 5. Step 2 again, a full hold: the tool runs, the terminal's prompt closes.
      w.at(5_000);
      expect(w.sheet.openDanger("link-risky")).toBe("opened");
      expect(w.sheet.confirmDanger(5_500, 7_000)).toBe("sent");
      await until(() => w.answers.length === 1);
      expect(w.answers[0]).toEqual({ allowed: true, scope: "once" });
      await turn;
      await until(() => w.withdrawn());
      expect(w.tui.pendingPermissionsOf(SESSION)).toEqual([]);
      expect(w.phone.pendingPermissionsOf(SESSION)).toEqual([]);
    } finally {
      w.close();
    }
  });

  test("answered in the terminal during step 2: the phone sends nothing, and the next ask opens at step 1", async () => {
    const w = await world();
    try {
      const turn = w.turn();
      await until(() => w.sheet.asking && w.tuiPrompts.length === 1);
      w.at(2_000);
      expect(w.sheet.openDanger("link-risky")).toBe("opened");

      w.tuiPrompts[0]?.({ allowed: false, optionId: "deny" });
      await until(() => !w.sheet.asking);
      expect(w.sheet.confirmDanger(3_000, 5_000)).toBe("ignored");
      await until(() => w.answers.length === 1);
      await turn;
      expect(w.answers).toEqual([{ allowed: false }]);

      // The same ask again: nothing of the old step is left.
      const again = w.turn();
      await until(() => w.sheet.asking && w.tuiPrompts.length === 2);
      expect(cardOf(w.sheet).dangerStep).toBeNull();
      expect(w.sheet.confirmDanger(3_000, 5_000)).toBe("ignored");
      w.tuiPrompts[1]?.({ allowed: false, optionId: "deny" });
      await until(() => w.answers.length === 2);
      await again;
      expect(w.answers).toEqual([{ allowed: false }, { allowed: false }]);
    } finally {
      w.close();
    }
  });
});
