/**
 * fix/desktop-sheet-dialog — the core journeys (AGENTS §8): real daemon
 * `Connection` + `SessionHost` + agent loop, real desktop toolset and lease
 * store over a FAKE helper, a phone at its real `initialize` capabilities.
 *
 * J1 (auto off): the person lends TextEdit for 10 minutes → the agent clicks
 * Delete in its sheet → the phone gets a NEW ask naming «Delete», with «Allow
 * once» and deny only → deny: never pressed; allow: pressed once.
 * J2 (auto on): the app is allowed for the session → the same click lands with no
 * further ask. Crosses: the single broker, auto-accept, quick answers.
 *
 * Mutation: run a discarding choice unasked → J1 red. Ignore `ctx.auto` → J2 red.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { type ModelProvider, PermissionBroker, type StreamEvent, quickOf } from "@tentacle/core";
import {
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  Method,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
} from "@tentacle/protocol";
import {
  DesktopHelperError,
  DesktopLeases,
  ToolRegistry,
  createDesktopToolset,
} from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { until } from "../../client/test/support/fakes.ts";
import { Connection } from "../src/connection.ts";
import type { DesktopPort } from "../src/desktop-port.ts";
import { SessionHost } from "../src/session-host.ts";

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

const bounds = { x: 0, y: 0, w: 800, h: 600 };
const WINDOW = {
  id: "972",
  app: "TextEdit",
  title: "Untitled.rtf",
  bounds,
  focused: true,
  minimized: false,
};
const TREE = {
  window: "972",
  app: "TextEdit",
  pid: 7,
  nodes: [{ i: 1, depth: 1, role: "AXButton", name: "Delete", bounds }],
  truncated: false,
};

/** TextEdit's save sheet, as the Mac helper reports a click on its Delete. */
const DISCARD = { label: "Delete", id: "DontSaveButton", default: false, cancel: false };
const SHEET = { dialog: "save-panel", buttons: 3, presses: [DISCARD] };

/**
 * Type (the act the person lends the window for: a look opens no lease), look,
 * click Delete in the sheet, then say ok.
 */
const CALLS = [
  { name: "desktop_type", arguments: { window: "972", text: "hi" } },
  { name: "desktop_tree", arguments: { window: "972" } },
  { name: "desktop_mouse", arguments: { window: "972", action: "click", node: 1 } },
];

async function journey(auto: boolean) {
  /** The `choice` of each click the helper got, and what it really pressed. */
  const choices: unknown[] = [];
  const pressed: string[] = [];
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
        if (op === "tree") return TREE;
        if (op === "input") {
          const { kind, choice } = args.input as {
            kind: string;
            choice?: { presses: { id: string }[] };
          };
          if (kind !== "mouse") return {};
          choices.push(choice);
          if (choice?.presses[0]?.id !== DISCARD.id) {
            throw new DesktopHelperError("dialog_choice", "", {
              ...SHEET,
              text: "Do you want to keep this new document “Untitled.rtf”?",
            });
          }
          pressed.push("Delete");
        }
        return {};
      },
    },
    neverCapture: [],
    leases,
    actions: true,
    now: () => 10_000,
  });

  const turn = { calls: 0, over: false };
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      const next = CALLS[turn.calls++];
      if (next !== undefined) {
        const toolCall = { id: `c${turn.calls}`, name: next.name };
        yield {
          type: "tool_call",
          toolCall: { ...toolCall, arguments: JSON.stringify(next.arguments) },
        };
      } else {
        turn.over = true;
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/p",
    sharedAutoAccept: true,
    desktop: toolset as unknown as DesktopPort,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      for (const tool of toolset.tools({
        maxEdge: 1568,
        maxImageBytes: 5_000_000,
        // The SINGLE broker: an ask goes to the phone.
        ask: (req, options) => permissions.request(req, options),
        // The daemon's LIVE answer, as `serve` wires it.
        auto: (turnId) => context.desktopAuto?.(turnId) === true,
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
  if (auto) await phone.request("session/set_auto_accept", { sessionId: "S", mode: "on" });
  const asks = (): PermissionRequestUpdate[] =>
    updates.flatMap((u) => (u.update.type === "permission_request" ? [u.update] : []));
  const answer = async (
    i: number,
    pick: (options: PermissionRequestUpdate["options"]) => string | undefined,
  ): Promise<void> => {
    const ask = asks()[i];
    if (ask === undefined) throw new Error(`no ask ${i}`);
    await phone.request(Method.ResolvePermission, {
      sessionId: "S",
      requestId: ask.requestId,
      optionId: pick(ask.options) ?? "",
    });
  };
  void phone.request("session/prompt", {
    sessionId: "S",
    turnId: "t1",
    content: [{ type: "text", text: "close textedit" }],
  });
  await until(() => asks().length === 1);
  return { asks, answer, choices, pressed, leases, turn };
}

/** The person lends the window, and the agent's click reaches the sheet. */
async function lentThenAsked() {
  const j = await journey(false);
  await j.answer(0, (options) => options.find((o) => o.name === "Allow 10 min")?.optionId);
  await until(() => j.asks().length === 2);
  return j;
}

describe("J1: auto off, the window lent for 10 minutes", () => {
  test("the click on Delete is a new ask, with «Allow once» and deny only", async () => {
    const j = await lentThenAsked();
    expect(j.leases.tokenOf("S")).not.toBeNull();
    const ask = j.asks()[1];
    expect(ask?.title).toBe("Choose “Delete” in “TextEdit” · asked every time");
    expect(ask?.options.filter((o) => o.lasting === true)).toEqual([]);
    expect(ask?.options.some((o) => o.name === "Allow 10 min")).toBe(false);
    expect(quickOf(ask?.options ?? [], "allow")).toBeDefined();
    expect(quickOf(ask?.options ?? [], "deny")).toBeDefined();
    expect(j.choices).toEqual([undefined]);
    await j.answer(1, (options) => quickOf(options, "deny")?.optionId);
    await until(() => j.turn.over);
  });

  test("deny from the lock screen: the helper never gets a choice", async () => {
    const j = await lentThenAsked();
    await j.answer(1, (options) => quickOf(options, "deny")?.optionId);
    await until(() => j.turn.over);
    expect(j.choices).toEqual([undefined]);
    expect(j.pressed).toEqual([]);
  });

  test("allow from the lock screen: Delete lands exactly once", async () => {
    const j = await lentThenAsked();
    await j.answer(1, (options) => quickOf(options, "allow")?.optionId);
    await until(() => j.turn.over);
    expect(j.choices).toEqual([undefined, SHEET]);
    expect(j.pressed).toEqual(["Delete"]);
  });
});

describe("J2: auto on, the app allowed for the session", () => {
  test("the same click lands with no further ask", async () => {
    const j = await journey(true);
    await j.answer(0, (options) => options.find((o) => o.lasting === true)?.optionId);
    await until(() => j.turn.over);
    expect(j.pressed).toEqual(["Delete"]);
    expect(j.asks().length).toBe(1);
  });
});
