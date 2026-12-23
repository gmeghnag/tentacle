/**
 * The CORE JOURNEYS of docs/feat/browser-asks-simplify.md (AGENTS §8/§9): one
 * person shops on a site through tentacle's browser tools.
 *
 * - J1 (auto-accept ON, `serve`): the session's auto-accept answers every act
 *   but the hard set — the person is asked exactly twice: the login fields of a
 *   form (K2, once for password + one-time code) and the payment click (K3).
 * - J2 (auto-accept OFF): the first act on a site asks with «Allow on <site>
 *   for this session»; the person picks it; every later non-hard act on that
 *   site is answered by the browser scope's own rule (`autoAnswer: "scope"`);
 *   K2 and K3 still ask; another site asks once more.
 * - J2 phone: the same «allow on site» picked on the PHONE (a real
 *   `RemoteClient` answered by the real permission sheet) closes the terminal's
 *   prompt, and the next act on that site asks nobody.
 * - Pin (the load-bearing assumption): the scope's verdict `scopeAllowed` and
 *   the tool's own options never cross the wire, so a peer's raw ask is never
 *   answered by the browser scope's rule.
 *
 * Real `HostedSession` (through `SessionHost`), real browser toolset, fake hub.
 * Mutations (§9): `autoApproves` excluding `browser_action` again → J1 red;
 * dropping `human` on the K3 ask → J1 red (the payment click auto-answered);
 * the tool not recording `choice: "site"` → J2 red.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import type { HubOp } from "@tentacle/browser";
import {
  BROWSER_ACTION_TOOL,
  DISMISSED,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
  type StreamEvent,
} from "@tentacle/core";
import type { KnownSessionUpdateParams, SessionUpdate } from "@tentacle/protocol";
import { ToolRegistry, createBrowserToolset } from "@tentacle/tools";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { createPermissionSheet } from "../../../apps/mobile/src/permission-sheet.ts";
import { toPermissionRequest } from "../../client/src/permission-router.ts";
import { RemoteClient } from "../../client/src/remote-client.ts";
import type { RemoteSession } from "../../client/src/remote-session.ts";
import { until } from "../../client/test/support/fakes.ts";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { principalOf } from "../src/device-accept.ts";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity } from "../src/device-store.ts";
import type { Attachment } from "../src/hosted-session.ts";
import { toPermissionRequestUpdate } from "../src/permission-map.ts";
import { type BrowserHostPort, SessionHost } from "../src/session-host.ts";

const CWD = "/tmp/browser-asks-journey";
const env = {} as ExecutionEnvironment;
const go = [{ type: "text" as const, text: "go" }];
const done: StreamEvent = { type: "done" };
const OK: StreamEvent = { type: "text", delta: "ok" };
const call = (id: string, name: string, args: unknown): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: JSON.stringify(args) },
});

const SHOP = "https://shop.example/";
const NEWS = "https://news.example/";
/** The extension's own document nonce (isolated world: never page-controlled). */
const DOC = "n1";

/** The element each ref names, as the extension's probe reports it. */
const FACTS: Record<string, Record<string, unknown>> = {
  search: {
    tag: "input",
    type: "search",
    name: "Search",
    inForm: true,
    formMethod: "get",
    formAction: "https://shop.example/search",
    form: `${DOC}.0`,
    page: SHOP,
  },
  result: { tag: "a", name: "Red shoes", href: "https://shop.example/p/1", page: SHOP },
  password: {
    tag: "input",
    type: "password",
    autocomplete: "current-password",
    name: "Password",
    inForm: true,
    formMethod: "post",
    formAction: "https://shop.example/login",
    form: `${DOC}.1`,
    page: SHOP,
  },
  otp: {
    tag: "input",
    type: "text",
    autocomplete: "one-time-code",
    name: "Code",
    inForm: true,
    formMethod: "post",
    formAction: "https://shop.example/login",
    form: `${DOC}.1`,
    page: SHOP,
  },
  order: {
    tag: "button",
    name: "Place order",
    submits: true,
    inForm: true,
    formMethod: "post",
    formAction: "https://shop.example/checkout",
    form: `${DOC}.2`,
    page: SHOP,
  },
};

/** A hub that records every op that ACTED (a probe only reports facts). */
function hub() {
  const acted: string[] = [];
  const reply = async (op: HubOp): Promise<unknown> => {
    if (op.op === "claim") return {};
    if (op.op === "open") {
      const url = (op as { url: string }).url;
      acted.push(`open:${url}`);
      return { tab: url === SHOP ? 5 : 6, url, title: "T", loading: false };
    }
    if (op.op === "click" || op.op === "type") {
      const ref = (op as { ref?: string }).ref ?? "";
      const facts = FACTS[ref] ?? {};
      if (op.probe === true) return { facts };
      acted.push(`${op.op}:${ref}`);
      return { facts, typed: "x", outcomes: [{ kind: "none" }] };
    }
    return {};
  };
  return { acted, reply };
}

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(): AsyncIterable<StreamEvent> {
    for (const event of this.script[this.turn++] ?? [OK, done]) yield event;
  }
}

const PORT: BrowserHostPort = {
  status: async () => ({ available: true, tabs: [] }),
  retitle: () => {},
};

/** The shop flow: open, search + Enter, a result, login (password + code), «Place order». */
const SHOP_FLOW: readonly (readonly StreamEvent[])[] = [
  [call("open", "browser_open", { url: SHOP }), done],
  [call("search", "browser_type", { tab: 5, ref: "search", text: "shoes", submit: true }), done],
  [call("result", "browser_click", { tab: 5, ref: "result" }), done],
  [call("password", "browser_type", { tab: 5, ref: "password", text: "hunter2" }), done],
  [call("otp", "browser_type", { tab: 5, ref: "otp", text: "123456" }), done],
  [call("order", "browser_click", { tab: 5, ref: "order" }), done],
];

function rig(
  script: readonly (readonly StreamEvent[])[],
  answersAutoAccept: boolean,
  webGrantAutoAccept?: (grantId: string) => boolean,
) {
  const h = hub();
  const set = createBrowserToolset({ backend: { call: h.reply } });
  const model = new Scripted(script);
  const host = new SessionHost({
    defaultCwd: CWD,
    // As `createBrowserHostPort` wires it: `/clear` reaches the toolset.
    browser: { ...PORT, sessionCleared: (uid) => set.sessionCleared(uid) },
    ...(answersAutoAccept ? { answersAutoAccept: true } : {}),
    ...(webGrantAutoAccept !== undefined ? { webGrantAutoAccept } : {}),
    createAgent: () => {
      const permissions = new PermissionBroker();
      const registry = new ToolRegistry();
      // As `buildAgent` wires it: the session's ONE broker.
      for (const tool of set.tools({
        maxEdge: 1568,
        maxImageBytes: 1_000_000,
        ask: (req, opts) => permissions.request(req, opts),
      })) {
        registry.register(tool);
      }
      const agent = new Agent({
        model,
        tools: registry,
        env,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  return { host, acted: h.acted };
}

function client() {
  const frames: KnownSessionUpdateParams[] = [];
  const attachment: Attachment = { send: (u) => frames.push(u) };
  const of = <T extends SessionUpdate["type"]>(type: T) =>
    frames
      .map((u) => u.update)
      .filter((u): u is Extract<SessionUpdate, { type: T }> => u.type === type);
  const pending = () => {
    const resolved = new Set(of("permission_resolved").map((u) => u.requestId));
    return of("permission_request").filter((u) => !resolved.has(u.requestId));
  };
  return { attachment, of, pending };
}

type Asked = Extract<SessionUpdate, { type: "permission_request" }>;

/**
 * Play the person until the turn ends: every ask NOT marked `autoAnswer` is a
 * person's, answered by `pick` (an option id). Returns those asks, in order.
 */
async function person(
  hosted: { running: boolean; resolvePermission(id: string, option: string): void },
  c: ReturnType<typeof client>,
  pick: (ask: Asked) => string,
): Promise<Asked[]> {
  const asked: Asked[] = [];
  const answered = new Set<string>();
  await until(() => hosted.running);
  while (hosted.running) {
    const open = c.pending().find((u) => u.autoAnswer === undefined && !answered.has(u.requestId));
    if (open !== undefined) {
      answered.add(open.requestId);
      asked.push(open);
      hosted.resolvePermission(open.requestId, pick(open));
    }
    await new Promise((r) => setTimeout(r, 1));
  }
  return asked;
}

const ids = (ask: Asked): string[] => ask.options.map((o) => o.optionId);

describe("journey J1: auto-accept ON covers the browser except K2 and K3", () => {
  test("the person is asked exactly twice: the form's login fields, then «Place order»", async () => {
    const r = rig([...SHOP_FLOW, [OK, done]], true);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setAutoAccept("on");
    hosted.prompt("T1", go);
    const asked = await person(hosted, c, () => "allow_once");

    expect(asked.map((a) => a.title)).toEqual([
      expect.stringContaining("Type into the password fields of this form"),
      expect.stringContaining("Click “Place order”"),
    ]);
    // Both are hard: a person only, allow once or deny.
    for (const a of asked) {
      expect(a.human).toBe(true);
      expect(ids(a)).toEqual(["allow_once", "reject_once"]);
    }
    expect(asked.map((a) => a.browserHard)).toEqual(["secret", "payment"]);
    // Every other ask was answered by the session's auto-accept, in the same tick.
    const auto = c.of("permission_request").filter((u) => u.autoAnswer !== undefined);
    expect(auto.map((u) => u.autoAnswer)).toEqual([
      "autoAccept",
      "autoAccept",
      "autoAccept",
      "autoAccept",
    ]);
    expect(r.acted).toEqual([
      `open:${SHOP}`,
      "type:search",
      "click:result",
      "type:password",
      "type:otp",
      "click:order",
    ]);
  });
});

describe("journey J2: auto-accept OFF, one ask per site per session", () => {
  test("«allow on shop.example» once; later acts there are the scope's; K2, K3 and a new site still ask", async () => {
    const r = rig(
      [...SHOP_FLOW, [call("news", "browser_open", { url: NEWS }), done], [OK, done]],
      false,
    );
    const c = client();
    const other = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    r.host.open({ sessionId: hosted.id }, other.attachment);
    hosted.prompt("T1", go);
    const asked = await person(hosted, c, (a) =>
      a.title.startsWith("Open") && a.title.includes("shop.example") ? "allow_site" : "allow_once",
    );

    expect(asked.map((a) => a.title)).toEqual([
      expect.stringContaining("shop.example"),
      expect.stringContaining("Type into the password fields of this form"),
      expect.stringContaining("Click “Place order”"),
      expect.stringContaining("news.example"),
    ]);
    // A site ask: allow on the site, allow once (Q-D), deny.
    expect(ids(asked[0] as Asked)).toEqual(["allow_site", "allow_once", "reject_once"]);
    expect(ids(asked[3] as Asked)).toEqual(["allow_site", "allow_once", "reject_once"]);
    // The hard asks: once or deny only.
    expect(ids(asked[1] as Asked)).toEqual(["allow_once", "reject_once"]);
    expect(ids(asked[2] as Asked)).toEqual(["allow_once", "reject_once"]);
    // Search, the result and the one-time code: the browser scope's own rule.
    const auto = c.of("permission_request").filter((u) => u.autoAnswer !== undefined);
    expect(auto.map((u) => u.autoAnswer)).toEqual(["scope", "scope", "scope"]);
    expect(r.acted).toContain("click:order");
    expect(r.acted).toContain(`open:${NEWS}`);
    // The second attached client saw the same asks and their answers.
    expect(other.of("permission_request").map((u) => u.requestId)).toEqual(
      c.of("permission_request").map((u) => u.requestId),
    );
    expect(other.pending()).toEqual([]);
  });

  test("/clear forgets the site: the next act there asks again", async () => {
    const r = rig(
      [
        [call("open", "browser_open", { url: SHOP }), done],
        [OK, done],
        [call("result", "browser_click", { tab: 5, ref: "result" }), done],
        [OK, done],
      ],
      false,
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("T1", go);
    expect((await person(hosted, c, () => "allow_site")).length).toBe(1);
    hosted.clear();
    hosted.prompt("T2", go);
    const again = await person(hosted, c, () => "allow_once");
    expect(again.map((a) => a.title)).toEqual([expect.stringContaining("Red shoes")]);
  });

  test("a web-principal turn is never answered by the scope's rule", async () => {
    const r = rig(
      [
        [call("open", "browser_open", { url: SHOP }), done],
        [OK, done],
        [call("result", "browser_click", { tab: 5, ref: "result" }), done],
        [OK, done],
      ],
      false,
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("T1", go);
    expect((await person(hosted, c, () => "allow_site")).length).toBe(1);
    // The same site, now in a web principal's turn: a person must answer.
    hosted.prompt("W1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    const web = await person(hosted, c, () => "reject_once");
    expect(web.map((a) => a.title)).toEqual([expect.stringContaining("Red shoes")]);
    expect(r.acted).not.toContain("click:result");
  });

  test("a web turn whose grant FOLLOWS auto-accept, auto-accept OFF: the allowed site still asks a person", async () => {
    // The grant loop lets a flagged grant through (it may follow the
    // session's auto-accept), so only the WHO term of the scope rule stands
    // between a person's per-site yes and this web principal's act (P1).
    const r = rig(
      [
        [call("open", "browser_open", { url: SHOP }), done],
        [OK, done],
        [call("result", "browser_click", { tab: 5, ref: "result" }), done],
        [OK, done],
      ],
      false,
      (grantId) => grantId === "g1",
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    expect(hosted.autoAccept).toBe("off");
    hosted.prompt("T1", go);
    expect((await person(hosted, c, () => "allow_site")).length).toBe(1);
    hosted.prompt("W1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    const web = await person(hosted, c, () => "reject_once");
    expect(web.map((a) => a.title)).toEqual([expect.stringContaining("Red shoes")]);
    expect(c.of("permission_request").filter((u) => u.autoAnswer !== undefined)).toEqual([]);
    expect(r.acted).not.toContain("click:result");
  });
});

// ---- J2 on the phone: a real RemoteClient answered by the real sheet ---------

const PROJECT = { key: "proj-browserasks", cwd: "/u/proj" };
const SESSION = "S";
const key = (fill: number) => new Uint8Array(32).fill(fill);
const connections: Connection[] = [];
const scratchDirs: string[] = [];
afterEach(() => {
  for (const conn of connections.splice(0)) conn.close();
  for (const d of scratchDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function phonePrincipal(): { principal: ConnectionPrincipal; computer: string } {
  const scratch = join(import.meta.dir, "../../../.tentacle/tmp/browser-asks-journey");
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

describe("journey J2 on the phone", () => {
  test("the phone picks «allow on shop.example»: the terminal's prompt closes, the next act asks nobody", async () => {
    const h = hub();
    const set = createBrowserToolset({ backend: { call: h.reply } });
    const model = new Scripted([
      [OK, done], // the terminal's first turn: only creates the session
      [call("open", "browser_open", { url: SHOP }), done],
      [call("result", "browser_click", { tab: 5, ref: "result" }), done],
      [OK, done],
    ]);
    const server = new SessionHost({
      defaultCwd: CWD,
      browser: PORT,
      sharedAutoAccept: true,
      createAgent: (_cwd, context) => {
        const permissions = context.reuse?.permissions ?? new PermissionBroker();
        const registry = new ToolRegistry();
        for (const tool of set.tools({
          maxEdge: 1568,
          maxImageBytes: 1_000_000,
          ask: (req, opts) => permissions.request(req, opts),
        })) {
          registry.register(tool);
        }
        const agent = new Agent({
          model,
          tools: registry,
          env,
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
    const { principal, computer } = phonePrincipal();
    const phoneFactory = link({ principal });
    const tuiFactory = link({ peerName: computer });
    let phoneSession: RemoteSession | undefined;
    const sheet = createPermissionSheet({
      now: () => 10_000,
      armMs: 0,
      schedule: () => ({ cancel: () => {} }),
      autoAccept: () => phoneSession?.autoAccept,
    });
    const phoneBroker = new PermissionBroker(sheet.requester);
    const tuiPrompts: PermissionRequest[] = [];
    let tuiWithdrawn = 0;
    const tuiBroker = new PermissionBroker(
      (req, options) =>
        new Promise<PermissionResponse>((resolve) => {
          tuiPrompts.push(req);
          options?.signal?.addEventListener(
            "abort",
            () => {
              tuiWithdrawn += 1;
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
      phoneSession = phone.newSession(undefined, SESSION, undefined, { attach: {} });
      await phoneSession.open();
      const turn = (async () => {
        for await (const _event of tuiSession.send("shop")) {
          // drain
        }
      })().catch(() => {});

      // The open asks on both; the phone draws three options and picks the site.
      await until(() => sheet.asking && tuiPrompts.length === 1);
      expect(sheet.answer("allow_site")).toBe("sent");
      // The terminal's prompt closes, and the click on the same site asks nobody.
      await until(() => tuiWithdrawn === 1);
      await turn;
      expect(h.acted).toEqual([`open:${SHOP}`, "click:result"]);
      expect(tuiPrompts).toHaveLength(1);
      expect(sheet.asking).toBe(false);
    } finally {
      phone.close();
      tui.close();
    }
  });
});

// ---- the load-bearing pin ----------------------------------------------------

describe("pin: the browser scope's verdict never crosses the wire", () => {
  test("a request marked `scopeAllowed` maps out without it, and back in without it", () => {
    const req = {
      kind: "browser_action",
      tool: BROWSER_ACTION_TOOL,
      level: "ask",
      title: "Click “Red shoes” on https://shop.example",
      input: {},
      scopeAllowed: true,
    } as PermissionRequest;
    const update = toPermissionRequestUpdate("r1", "c1", req);
    expect(JSON.stringify(update)).not.toContain("scopeAllowed");
    const back = toPermissionRequest(update);
    expect("scopeAllowed" in back).toBe(false);
    // The rebuilt request never carries a requester's own options either.
    expect("options" in back).toBe(false);
  });
});
