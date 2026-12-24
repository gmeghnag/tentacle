/**
 * J1 — the CORE USER JOURNEY of docs/feat/protocol-n-minus-1.md (AGENTS §8/§9):
 * a phone that runs the app build in App Store review (protocol 44, tentacle
 * v0.16.0) keeps working against this daemon (45), and the decision guard holds.
 *
 * The phone is the REAL v0.16.0 client code, not our reading of it: its
 * `RemoteClient`, `auto-accept-link`, `permission-router`, and the app's
 * `permission-sheet` + `session-info-controller`, vendored by
 * `scripts/compat-vendor.ts v0.16.0` into `compat/v0.16.0/` (MANIFEST-pinned). It
 * connects as a `device` principal and every frame it receives must parse under
 * the 0.16 schemas. A 45 client (today's `RemoteClient`) moves the switch to
 * `guarded`.
 *
 * Cross-cutting rules crossed: the forward-compat window (`initialize`), the
 * session auto-accept (one generic switch, fail-closed projection), permission
 * routing through each client's single broker, the serve's own guard.
 *
 * Mutations (each turns this red): map `guarded → true` in the step (the held
 * ask is auto-answered); drop the corrective update of the neutralized ON (the
 * 0.16 sheet auto-answers the held ask); refuse that ON with `ProtocolSkew`
 * instead (the 0.16 link keeps ON and re-sends it on reconnect).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  DISMISSED,
  type Guard,
  type GuardResult,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  guardReason,
} from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { RemoteClient } from "../../client/src/remote-client.ts";
import { until } from "../../client/test/support/fakes.ts";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { principalOf } from "../src/device-accept.ts";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity } from "../src/device-store.ts";
import { SessionHost } from "../src/session-host.ts";

// --- the vendored v0.16.0 phone (computed paths: never typechecked at our version)
const V = "./compat/v0.16.0";
type Any = Record<string, unknown>;
interface Link016 {
  current(): boolean;
  set(on: boolean): Promise<{ on: boolean }> | undefined;
  onChange(listener: (on: boolean) => void): () => void;
}
interface Session016 {
  readonly autoAccept: Link016;
  open(): Promise<unknown>;
  send(text: string): AsyncIterable<unknown>;
}
interface Client016 {
  initialize(): Promise<{ protocolVersion: number }>;
  newSession(
    seed: undefined,
    id: string,
    title: undefined,
    opts: { attach: Record<string, never> },
  ): Session016;
  pendingPermissionsOf(sessionId: string): readonly string[];
  close(): void;
}
interface Sheet016 {
  readonly requester: unknown;
  readonly asking: boolean;
  answerFor(requestId: string, pick: "allow" | "deny", now?: number): string;
}
interface Info016 {
  setAutoAccept(on: boolean): Promise<void>;
  state(): { autoAcceptError: string | null };
}
type Ctor<T> = new (...args: unknown[]) => T;
const load = async <T>(path: string): Promise<T> => (await import(`${V}/${path}`)) as T;
const { RemoteClient: RemoteClient016 } = await load<{ RemoteClient: Ctor<Client016> }>(
  "packages/client/src/remote-client.ts",
);
const { PermissionBroker: PermissionBroker016 } = await load<{ PermissionBroker: Ctor<unknown> }>(
  "packages/core/src/permission.ts",
);
const { createPermissionSheet } = await load<{ createPermissionSheet: (deps: Any) => Sheet016 }>(
  "apps/mobile/src/permission-sheet.ts",
);
const { createSessionInfo } = await load<{ createSessionInfo: (port: Any) => Info016 }>(
  "apps/mobile/src/session-info-controller.ts",
);
const proto016 = {
  ...(await load<{ PROTOCOL_VERSION: number }>("packages/protocol/src/version.ts")),
  ...(await load<{ RequestSchemas: Record<string, { result: z.ZodTypeAny }> }>(
    "packages/protocol/src/methods.ts",
  )),
  ...(await load<{ SessionUpdateParamsSchema: z.ZodTypeAny; SessionUpdateSchema: z.ZodTypeAny }>(
    "packages/protocol/src/updates.ts",
  )),
};

// --- the daemon ---------------------------------------------------------
const PROJECT = { key: "proj-n-minus-1", cwd: "/u/proj" };
const SESSION = "S";
const key = (fill: number) => new Uint8Array(32).fill(fill);
const ENDPOINT = "0123456789ab";
const BLOCK: GuardResult = {
  verdict: "block",
  cause: "timeout",
  reason: guardReason("timeout"),
  latencyMs: 2000,
  endpoint: ENDPOINT,
};

const connections: Connection[] = [];
const scratchDirs: string[] = [];
const clients: { close(): void }[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
  for (const c of connections.splice(0)) c.close();
  for (const d of scratchDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A guard whose answers the test releases, one at a time. */
function heldGuard() {
  const waiting: ((r: GuardResult) => void)[] = [];
  const guard: Guard = {
    endpoint: ENDPOINT,
    check: () => new Promise((resolve) => waiting.push(resolve)),
  };
  return {
    guard,
    get held() {
      return waiting.length;
    },
    release(result: GuardResult) {
      waiting.shift()?.(result);
    },
  };
}

function rig() {
  const runs: string[] = [];
  const g = heldGuard();
  let calls = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      // Every turn: one asking tool call, then a closing text.
      const call = calls++;
      if (call % 2 === 0) {
        yield { type: "tool_call", toolCall: { id: `c${call}`, name: "askme", arguments: "{}" } };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/protocol-n-minus-1-journey",
    sharedAutoAccept: true,
    answersAutoAccept: true,
    guard: () => g.guard,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register({
        name: "askme",
        description: "asks",
        inputSchema: z.object({}).passthrough(),
        permission: "ask",
        execute: async () => {
          runs.push("askme");
          return { content: "ran" };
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
    (
      options: { readonly principal?: ConnectionPrincipal; readonly peerName?: string },
      sink: Connection[] = [],
    ) =>
    async (): Promise<DuplexChannel> => {
      const [daemonSide, clientSide] = createChannelPair();
      const connection = new Connection(daemonSide, host, undefined, options);
      connections.push(connection);
      sink.push(connection);
      return clientSide;
    };
  return { host, runs, g, link };
}

function phonePrincipal(): ConnectionPrincipal {
  const scratch = join(import.meta.dir, "../../../.tentacle/tmp/protocol-n-minus-1-journey");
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

interface Wire {
  readonly inbound: Any[];
  readonly outbound: Any[];
  /** The link each frame crossed (ids restart on every link). */
  readonly linkOf: Map<Any, number>;
  links: number;
}

/** Record every frame the phone sends and receives, on every link it dials. */
function tapped(factory: () => Promise<DuplexChannel>, wire: Wire): () => Promise<DuplexChannel> {
  return async () => {
    const raw = await factory();
    const link = ++wire.links;
    const log = (into: Any[], data: string): void => {
      const frame = JSON.parse(data) as Any;
      wire.linkOf.set(frame, link);
      into.push(frame);
    };
    return {
      send: (data) => {
        log(wire.outbound, data);
        raw.send(data);
      },
      sendBytes: (data) => raw.sendBytes(data),
      close: () => raw.close(),
      setOnClose: (handler) => raw.setOnClose(handler),
      setOnBytes: (handler) => raw.setOnBytes(handler),
      setOnMessage: (handler) =>
        raw.setOnMessage((data) => {
          log(wire.inbound, data);
          handler(data);
        }),
    };
  };
}

/** Every frame the phone received that does NOT parse under the 0.16 schemas. */
function unreadableBy016(wire: Wire): string[] {
  const methodOf = new Map<string, string>();
  const at = (f: Any) => `${wire.linkOf.get(f)}:${String(f.id)}`;
  for (const f of wire.outbound) if (typeof f.method === "string") methodOf.set(at(f), f.method);
  const bad: string[] = [];
  for (const f of wire.inbound) {
    if (f.method === "session/update") {
      const env = proto016.SessionUpdateParamsSchema.safeParse(f.params);
      const update = (f.params as { update?: unknown } | undefined)?.update;
      if (!env.success || !proto016.SessionUpdateSchema.safeParse(update).success) {
        bad.push(`update ${JSON.stringify(update)}`);
      }
    } else if (f.result !== undefined) {
      const method = methodOf.get(at(f));
      const schema = method === undefined ? undefined : proto016.RequestSchemas[method];
      if (schema !== undefined && !schema.result.safeParse(f.result).success) {
        bad.push(`${method} result ${JSON.stringify(f.result)}`);
      }
    }
  }
  return bad;
}

async function world() {
  const r = rig();
  const wire: Wire = { inbound: [], outbound: [], linkOf: new Map(), links: 0 };
  const phoneLinks: Connection[] = [];
  const phoneFactory = tapped(r.link({ principal: phonePrincipal() }, phoneLinks), wire);
  const tuiFactory = r.link({ peerName: "MacBook" });

  // The 0.16 phone: its sheet answers its ONE broker; its auto-accept is the session link.
  let phoneSession: Session016 | undefined;
  const sheet = createPermissionSheet({
    now: () => 1_000_000,
    armMs: 0,
    schedule: () => ({ cancel: () => {} }),
    autoAccept: () => phoneSession?.autoAccept,
  });
  const phoneErrors: Error[] = [];
  const phone = new RemoteClient016(
    await phoneFactory(),
    new PermissionBroker016(sheet.requester),
    undefined,
    {
      sharedAutoAccept: true,
      daemonWakes: true,
      hostDesktop: true,
      channelFactory: phoneFactory,
      random: () => 0,
      hostLabel: () => "iPhone",
      clientInfo: { name: "tentacle-app", version: "0" },
      onError: (error: Error) => phoneErrors.push(error),
    },
  );
  clients.push(phone);

  // A 45 terminal on the same session: it never answers (its prompt is withdrawn).
  const tuiBroker = new PermissionBroker(
    (_req, options) =>
      new Promise((resolve) =>
        options?.signal?.addEventListener("abort", () => resolve(DISMISSED), { once: true }),
      ),
  );
  const tui = new RemoteClient(await tuiFactory(), tuiBroker, undefined, {
    channelFactory: tuiFactory,
    random: () => 0,
    sharedAutoAccept: true,
    hostLabel: () => "mac",
    clientInfo: { name: "tentacle", version: "1.0.0" },
  });
  clients.push(tui);
  return {
    ...r,
    wire,
    sheet,
    phone,
    phoneErrors,
    phoneLinks,
    tui,
    setPhoneSession: (s: Session016) => {
      phoneSession = s;
    },
  };
}

/** Run one phone turn in the background (the link may close under a failing assertion). */
function turn(session: Session016, text: string): Promise<void> {
  return (async () => {
    for await (const _event of session.send(text)) {
      // drain
    }
  })().catch(() => {});
}

describe("J1: a v0.16.0 phone (protocol 44) on a 45 daemon", () => {
  test("a paired device → initialize 44 → asks → auto-accept → guarded is OFF to it, held asks reach the person, ON is neutralized", async () => {
    const w = await world();
    // 1. initialize 44 is accepted and answered as 44.
    const init = await w.phone.initialize();
    expect(proto016.PROTOCOL_VERSION).toBe(44);
    expect(init.protocolVersion).toBe(44);
    await w.tui.initialize();

    // 2. open + prompt; the ask reaches the phone's sheet, the phone answers, the tool runs.
    // The session exists on the serve (as a person's earlier session would);
    // both clients ATTACH to it.
    const seed = { send: () => {} };
    w.host.open({ sessionId: SESSION, create: true }, seed).hosted.detach(seed);
    const phoneSession = w.phone.newSession(undefined, SESSION, undefined, { attach: {} });
    w.setPhoneSession(phoneSession);
    const tuiSession = w.tui.newSession(undefined, SESSION, undefined, { attach: {} });
    await tuiSession.open();
    await phoneSession.open();
    await until(() => tuiSession.autoAccept.shared());
    const t1 = turn(phoneSession, "one");
    await until(() => w.sheet.asking && w.phone.pendingPermissionsOf(SESSION).length === 1);
    const ask1 = w.phone.pendingPermissionsOf(SESSION)[0];
    if (ask1 === undefined) throw new Error("no ask on the phone");
    expect(w.sheet.answerFor(ask1, "allow")).toBe("sent");
    await t1;
    expect(w.runs).toEqual(["askme"]);

    // 3. ON from the phone: the host answers the next ask itself; the phone sees `on`.
    await phoneSession.autoAccept.set(true);
    await until(() => tuiSession.autoAccept.current() === "on");
    await turn(phoneSession, "two");
    expect(w.runs).toEqual(["askme", "askme"]);
    expect(phoneSession.autoAccept.current()).toBe(true);

    // 4. A 45 client sets `guarded`: the phone reads OFF (fail-closed).
    await tuiSession.autoAccept.set("guarded");
    await until(() => !phoneSession.autoAccept.current());
    const hosted = w.host.get(SESSION);
    expect(hosted?.autoAccept).toBe("guarded");

    // 5. A guard-HELD ask reaches the phone as an ordinary ask; a person answers it.
    const t3 = turn(phoneSession, "three");
    await until(() => w.g.held === 1);
    w.g.release(BLOCK);
    await until(() => w.sheet.asking && w.phone.pendingPermissionsOf(SESSION).length === 1);
    expect(w.runs).toHaveLength(2); // held: nothing ran by itself
    const held = w.wire.inbound
      .map((f) => (f.params as { update?: Any } | undefined)?.update)
      .filter((u) => u?.type === "permission_request")
      .at(-1);
    expect(held?.guard).toBeUndefined();
    expect(held?.autoAnswer).toBeUndefined();
    const ask3 = w.phone.pendingPermissionsOf(SESSION)[0];
    if (ask3 === undefined) throw new Error("no held ask on the phone");
    expect(w.sheet.answerFor(ask3, "allow")).toBe("sent");
    await t3;
    expect(w.runs).toHaveLength(3);

    // 6. The phone taps ON while guarded, through the 0.16 Session info controller:
    // neutralized — no error shown, the switch back to off, the mode unchanged.
    const info = createSessionInfo({
      daemon: () => undefined,
      now: () => 0,
      computerName: () => "MacBook",
      title: () => "",
      phase: () => "open",
      sessionId: SESSION,
      mcpStatus: async () => [],
      sessionList: async () => ({ sessions: [] }),
      session: () => ({
        skills: async () => ({ skills: [] }),
        context: async () => ({}),
        autoAccept: phoneSession.autoAccept,
      }),
    });
    await info.setAutoAccept(true);
    expect(info.state().autoAcceptError).toBeNull();
    expect(phoneSession.autoAccept.current()).toBe(false);
    expect(hosted?.autoAccept).toBe("guarded");

    // 7. The next guard-held ask is PENDING in the 0.16 sheet: a person's, not auto-answered.
    const t4 = turn(phoneSession, "four");
    await until(() => w.g.held === 1);
    w.g.release(BLOCK);
    await until(() => w.sheet.asking && w.phone.pendingPermissionsOf(SESSION).length === 1);
    expect(w.runs).toHaveLength(3);
    const ask4 = w.phone.pendingPermissionsOf(SESSION)[0];
    if (ask4 === undefined) throw new Error("no held ask on the phone");
    expect(w.sheet.answerFor(ask4, "deny")).toBe("sent");
    await t4;
    expect(w.runs).toHaveLength(3);

    // 8. A reconnect re-sends nothing: the neutralized ON left no pending set.
    const mark = w.wire.outbound.length;
    w.phoneLinks.at(-1)?.close();
    const reopened = () =>
      w.wire.outbound
        .slice(mark)
        .find(
          (f) =>
            f.method === "session/open" &&
            w.wire.inbound.some(
              (i) =>
                i.id === f.id &&
                i.result !== undefined &&
                w.wire.linkOf.get(i) === w.wire.linkOf.get(f),
            ),
        );
    await until(() => reopened() !== undefined);
    expect(
      w.wire.outbound.slice(mark).filter((f) => f.method === "session/set_auto_accept"),
    ).toEqual([]);
    expect(phoneSession.autoAccept.current()).toBe(false);

    // 9. OFF from the phone is accepted, and every client sees off.
    await phoneSession.autoAccept.set(false);
    await until(() => tuiSession.autoAccept.current() === "off");
    expect(hosted?.autoAccept).toBe("off");
    expect(phoneSession.autoAccept.current()).toBe(false);

    // Every frame the 0.16 phone received parses under 0.16; its peer reported nothing.
    expect(unreadableBy016(w.wire)).toEqual([]);
    expect(w.phoneErrors.map((e) => e.message)).toEqual([]);
  });
});
