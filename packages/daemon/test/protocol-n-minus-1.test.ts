/**
 * docs/feat/protocol-n-minus-1.md — the daemon side, unit by unit (J1 is the
 * journey): the `initialize` window (T1), the same-build-only refusals below N
 * (T5), the neutralized ON and its lookup (D4a, round 4 nit 1), and the 0.16
 * `auto-accept-link` against the frame orders D4a can produce (T3b). Each test
 * names the mutation that turns it red (AGENTS §9).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { PermissionBroker } from "@tentacle/core";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  MIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { createChannelPair } from "@tentacle/transport";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { SessionHost } from "../src/session-host.ts";
import { releaseRefusedText } from "../src/session-release.ts";

type Any = Record<string, unknown>;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 1));

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

/** An agent no test here runs a turn on. */
function noTurnAgent() {
  const permissions = new PermissionBroker();
  const agent = new Agent({
    model: {
      id: "none",
      async *stream() {
        yield { type: "done" as const };
      },
    },
    tools: new ToolRegistry(),
    env: {
      id: "noop",
      exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      readFile: async () => "",
      writeFile: async () => {},
    },
    requestPermission: (req, options) => permissions.request(req, options),
  });
  return { agent, permissions };
}

function host(): SessionHost {
  return new SessionHost({
    defaultCwd: "/tmp/protocol-n-minus-1",
    sharedAutoAccept: true,
    answersAutoAccept: true,
    // A guard client exists, so the session may be `guarded`.
    guard: () => ({ endpoint: "0123456789ab", check: () => new Promise(() => {}) }),
    createAgent: noTurnAgent,
  });
}

/**
 * A raw client at the wire: it sends exactly the JSON the test writes (an old
 * client's shapes) and validates nothing, so the frames the daemon sends are
 * asserted as they are. Every received frame is recorded, in order.
 */
function rawClient(h: SessionHost, principal?: ConnectionPrincipal) {
  const [daemonSide, clientSide] = createChannelPair();
  connections.push(new Connection(daemonSide, h, undefined, principal ? { principal } : undefined));
  const received: Any[] = [];
  const waiting = new Map<string, (frame: Any) => void>();
  clientSide.setOnMessage((data) => {
    const frame = JSON.parse(data) as Any;
    received.push(frame);
    if (frame.id !== undefined && frame.method === undefined)
      waiting.get(String(frame.id))?.(frame);
  });
  let next = 1;
  const call = (method: string, params: unknown) =>
    new Promise<{ result: unknown; error?: { code: number; message: string; data?: unknown } }>(
      (resolve) => {
        const id = String(next++);
        waiting.set(id, (frame) =>
          resolve(
            frame.error !== undefined
              ? { result: undefined, error: frame.error as { code: number; message: string } }
              : { result: frame.result },
          ),
        );
        clientSide.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      },
    );
  return { received, call };
}

const init = (protocolVersion: number) => ({ protocolVersion, clientCapabilities: {} });

describe("T1: initialize accepts [MIN_PROTOCOL_VERSION, PROTOCOL_VERSION]", () => {
  test("MIN and N are accepted and answered with the client's own number", async () => {
    // Mutation: answer `PROTOCOL_VERSION` always → the MIN answer reads N (red).
    for (const v of [MIN_PROTOCOL_VERSION, PROTOCOL_VERSION]) {
      const c = rawClient(host());
      const { result } = await c.call("initialize", init(v));
      expect((result as { protocolVersion: number }).protocolVersion).toBe(v);
    }
  });

  test("MIN-1 and N+1 are refused with the window in data.daemon.min; a refusal can be retried on the same socket", async () => {
    // Mutation: drop `min` from the refusal → `data.daemon.min` absent (red).
    for (const v of [MIN_PROTOCOL_VERSION - 1, PROTOCOL_VERSION + 1]) {
      const c = rawClient(host());
      const { error } = await c.call("initialize", init(v));
      expect(error?.code).toBe(DomainErrorCode.VersionMismatch);
      expect((error?.data as { daemon: Any }).daemon).toMatchObject({
        protocol: PROTOCOL_VERSION,
        min: MIN_PROTOCOL_VERSION,
      });
      const again = await c.call("initialize", init(MIN_PROTOCOL_VERSION));
      expect((again.result as { protocolVersion: number }).protocolVersion).toBe(
        MIN_PROTOCOL_VERSION,
      );
    }
  });
});

const OLD = PROTOCOL_VERSION - 1;

describe("T5: same-build-only paths are refused below N, never translated", () => {
  test("hold / record_guard / open{adopt} → ProtocolSkew same_build_only; release → ReleaseRefused protocol_skew", async () => {
    // Mutation: drop the refusal from the step → `session/hold` reaches its
    // handler and answers UnknownSession (red).
    const c = rawClient(host());
    await c.call("initialize", init(OLD));
    const hold = await c.call("session/hold", { sessionId: "S", on: true });
    expect(hold.error).toMatchObject({
      code: DomainErrorCode.ProtocolSkew,
      data: { reason: "same_build_only" },
    });
    const record = await c.call("session/record_guard", {
      sessionId: "S",
      entry: { kind: "tool", tool: "x", verdict: "allow", cause: "model", latencyMs: 1 },
    });
    expect(record.error).toMatchObject({
      code: DomainErrorCode.ProtocolSkew,
      data: { reason: "same_build_only" },
    });
    const adopt = await c.call("session/open", { sessionId: "S", adopt: true });
    expect(adopt.error).toMatchObject({
      code: DomainErrorCode.ProtocolSkew,
      data: { reason: "same_build_only" },
    });
    const release = await c.call("session/release", { sessionId: "S" });
    expect(release.error).toMatchObject({
      code: DomainErrorCode.ReleaseRefused,
      data: { reason: "protocol_skew" },
    });
  });

  test("a native client is untouched: hold reaches its handler", async () => {
    const c = rawClient(host());
    await c.call("initialize", init(PROTOCOL_VERSION));
    const hold = await c.call("session/hold", { sessionId: "S", on: true });
    expect(hold.error?.code).toBe(DomainErrorCode.UnknownSession);
  });
});

describe("D4a: a 44 client's ON while guarded is neutralized", () => {
  async function opened(h: SessionHost) {
    const c = rawClient(h);
    await c.call("initialize", init(OLD));
    const open = await c.call("session/open", { sessionId: "S", create: true });
    expect(open.error).toBeUndefined();
    const hosted = h.get("S");
    if (hosted === undefined) throw new Error("no session");
    return { c, hosted };
  }

  test("the corrective `auto_accept {on:false}` precedes the success `{on:false}`; the mode stays guarded; every client sees the true value", async () => {
    // Mutation: refuse instead (a Refusal) → an error, no update (red).
    const h = host();
    const { c, hosted } = await opened(h);
    const other: unknown[] = [];
    hosted.attach({ send: (u) => other.push(u.update) });
    hosted.setAutoAccept("guarded", "mac");
    await tick();
    const mark = c.received.length;
    const { result, error } = await c.call("session/set_auto_accept", { sessionId: "S", on: true });
    expect(error).toBeUndefined();
    expect(result).toEqual({ on: false });
    expect(hosted.autoAccept).toBe("guarded");
    const after = c.received.slice(mark);
    const updateAt = after.findIndex(
      (f) => f.method === "session/update" && (f.params as Any).update !== undefined,
    );
    const resultAt = after.findIndex((f) => f.result !== undefined);
    expect(updateAt).toBeGreaterThanOrEqual(0);
    expect(updateAt).toBeLessThan(resultAt);
    expect((after[updateAt]?.params as Any).update).toEqual({ type: "auto_accept", on: false });
    // A real `seq`, one past the guarded emit: no client's order breaks.
    expect(typeof (after[updateAt]?.params as Any).seq).toBe("number");
    // A 45 client sees the value the session already has (nothing moves).
    expect(other.at(-1)).toEqual({ type: "auto_accept", mode: "guarded" });
  });

  test("ON while off, and OFF while guarded, are applied as usual", async () => {
    const h = host();
    const { c, hosted } = await opened(h);
    expect((await c.call("session/set_auto_accept", { sessionId: "S", on: true })).result).toEqual({
      on: true,
    });
    expect(hosted.autoAccept).toBe("on");
    hosted.setAutoAccept("guarded", "mac");
    expect((await c.call("session/set_auto_accept", { sessionId: "S", on: false })).result).toEqual(
      { on: false },
    );
    expect(hosted.autoAccept).toBe("off");
  });

  test("round 4 nit 1: on a session NOT open on this connection → UnknownSession, never neutralized", async () => {
    // Mutation: read the mode by id from the host (`host.get(id)?.autoAccept`)
    // AND publish the neutralized call's update the same way → a success that
    // reveals the session is guarded (red). Either alone stays green: the
    // publish's own `lookup` refuses too (defence in depth).
    const h = host();
    const { hosted } = await opened(h);
    hosted.setAutoAccept("guarded", "mac");
    const stranger = rawClient(h);
    await stranger.call("initialize", init(OLD));
    const { error } = await stranger.call("session/set_auto_accept", { sessionId: "S", on: true });
    expect(error?.code).toBe(DomainErrorCode.UnknownSession);
    expect(hosted.autoAccept).toBe("guarded");
  });

  test("review F2: the caller's checks run first — a read-only web 44 connection gets Unauthorized, and nobody sees an update", async () => {
    // Mutation: answer the neutralized ON in the peer, before `onRequest`
    // (the pre-fix shape) → `{on: false}` success and a re-announce (red).
    const h = host();
    const { c: owner, hosted } = await opened(h);
    hosted.setAutoAccept("guarded", "mac");
    const web = rawClient(h, { kind: "web", grantId: "g1", sessionId: "S", scope: "read" });
    await web.call("initialize", init(OLD));
    expect((await web.call("session/open", { sessionId: "S" })).error).toBeUndefined();
    await tick();
    const mark = owner.received.length;
    const webMark = web.received.length;
    const on = await web.call("session/set_auto_accept", { sessionId: "S", on: true });
    expect(on.error?.code).toBe(DomainErrorCode.Unauthorized);
    // The same answer as OFF, which never reached the step.
    const off = await web.call("session/set_auto_accept", { sessionId: "S", on: false });
    expect(off.error?.code).toBe(DomainErrorCode.Unauthorized);
    await tick();
    expect(hosted.autoAccept).toBe("guarded");
    const updates = (frames: Any[]) => frames.filter((f) => f.method === "session/update");
    expect(updates(owner.received.slice(mark))).toEqual([]);
    expect(updates(web.received.slice(webMark))).toEqual([]);
  });

  test("a 44 connection's frame is validated as 44: a 45 shape is refused (InvalidParams)", async () => {
    const h = host();
    const { c } = await opened(h);
    const { error } = await c.call("session/set_auto_accept", { sessionId: "S", mode: "on" });
    expect(error?.code).toBe(JsonRpcErrorCode.InvalidParams);
  });
});

// --- T3b: the vendored 0.16 auto-accept-link against D4a's frame orders ----
interface Handle016 {
  readonly link: { current(): boolean; set(on: boolean): Promise<{ on: boolean }> | undefined };
  receive(on: boolean, by?: string): void;
  sync(snapshot: boolean): void;
  dropped(): void;
  recovered(): void;
}
const AUTO_ACCEPT_LINK: string = "./compat/v0.16.0/packages/client/src/auto-accept-link.ts";
const { createAutoAcceptHandle } = (await import(AUTO_ACCEPT_LINK)) as {
  createAutoAcceptHandle: (o: {
    shared: boolean;
    initial: boolean;
    send: (on: boolean) => Promise<{ on: boolean }>;
  }) => Handle016;
};

function link016() {
  const sends: {
    on: boolean;
    resolve: (r: { on: boolean }) => void;
    reject: (e: Error) => void;
  }[] = [];
  const handle = createAutoAcceptHandle({
    shared: true,
    initial: false,
    send: (on) =>
      new Promise((resolve, reject) => {
        sends.push({ on, resolve, reject });
      }),
  });
  handle.sync(false); // the first open confirmed: the link shares
  return { handle, sends };
}

describe("T3b: the 0.16 link ends OFF in every order D4a can produce", () => {
  test("update then result: off, nothing left to re-send", async () => {
    // Mutation: no corrective update (result only) → `current()` stays true (red).
    const { handle, sends } = link016();
    void handle.link.set(true)?.catch(() => {});
    expect(handle.link.current()).toBe(true);
    handle.receive(false);
    sends[0]?.resolve({ on: false });
    await tick();
    expect(handle.link.current()).toBe(false);
    handle.recovered();
    expect(sends).toHaveLength(1);
  });

  test("result then update: off, nothing left to re-send", async () => {
    const { handle, sends } = link016();
    void handle.link.set(true)?.catch(() => {});
    sends[0]?.resolve({ on: false });
    await tick();
    handle.receive(false);
    expect(handle.link.current()).toBe(false);
    handle.recovered();
    expect(sends).toHaveLength(1);
  });

  test("a drop between the update and the result: off, and residual (iii) — ON re-sent once at reconnect", async () => {
    const { handle, sends } = link016();
    void handle.link.set(true)?.catch(() => {});
    handle.receive(false);
    handle.dropped();
    sends[0]?.reject(new Error("connection closed"));
    await tick();
    expect(handle.link.current()).toBe(false);
    handle.recovered();
    // Re-sent (neutralized again if still guarded; applied if a 45 client moved
    // it to off meanwhile — the person's own last tap, D4a residual iii).
    expect(sends.map((s) => s.on)).toEqual([true, true]);
  });

  test("a refusal instead (the rev-1 design) leaves the link ON with a pending re-send", async () => {
    // The reason D4a exists: pinned so a future «just refuse it» is red here.
    const { handle, sends } = link016();
    void handle.link.set(true)?.catch(() => {});
    sends[0]?.reject(new Error("refused"));
    await tick();
    expect(handle.link.current()).toBe(true);
    handle.recovered();
    expect(sends).toHaveLength(2);
  });

  test("round 4 nit 3 (residual i, wider): ON tapped BEFORE the first open is confirmed stays ON until the open's sync sends it and the correction lands", async () => {
    const sends: { on: boolean; resolve: (r: { on: boolean }) => void }[] = [];
    const handle = createAutoAcceptHandle({
      shared: true,
      initial: false,
      send: (on) => new Promise((resolve) => sends.push({ on, resolve })),
    });
    // Tapped while the first open is in flight: kept pending, nothing sent yet.
    expect(handle.link.set(true)).toBeUndefined();
    expect(sends).toHaveLength(0);
    // The window: the asks the attach re-offers arrive while this is true, and
    // the 0.16 phone answers the eligible ones itself (a person's tap, allow_once).
    expect(handle.link.current()).toBe(true);
    handle.sync(false); // OpenResult: guarded projects to false; ours wins and is sent
    expect(sends.map((s) => s.on)).toEqual([true]);
    handle.receive(false);
    sends[0]?.resolve({ on: false });
    await tick();
    expect(handle.link.current()).toBe(false);
    handle.recovered();
    expect(sends).toHaveLength(1);
  });
});

// --- T7: the words an older TUI shows for a refused cross-version hand-over ---
const SESSION_016: string = "./compat/v0.16.0/packages/protocol/src/session.ts";
const { isReleaseRefusedReason: isReason016 } = (await import(SESSION_016)) as {
  isReleaseRefusedReason: (value: unknown) => boolean;
};

describe("T7: a refused release reads truthfully on both builds", () => {
  test("0.16 does not know `protocol_skew`, so its ReleaseRefused branch shows the generic «could not let go»", () => {
    // v0.16.0 `session-hop.ts` 641-647: `ReleaseRefused` + `isReleaseRefusedReason`
    // false → "the daemon could not let go of this session" (true, generic);
    // any OTHER code is read as a link error → «did not answer … retry» (false).
    // So the code must be ReleaseRefused (T5) and the reason one 0.16 lacks.
    // (The 0.16 `session-hop` itself is not vendored: its closure drags the
    // 0.16 TUI and its npm deps — the branch is pinned here by its inputs.)
    expect(isReason016("protocol_skew")).toBe(false);
    expect(isReason016("turn")).toBe(true);
  });

  test("this build words `protocol_skew` as a same-version requirement", () => {
    expect(releaseRefusedText("protocol_skew")).toBe(
      "hand-over needs the same tentacle version on both ends",
    );
  });
});

// --- T2 (live corpus): a `session/log` page carrying a `guard` entry -------
const LOG_016: string = "./compat/v0.16.0/packages/protocol/src/session-log.ts";
const { LogResultSchema: LogResult016 } = (await import(LOG_016)) as {
  LogResultSchema: { safeParse(v: unknown): { success: boolean } };
};

describe("T2: a 45 session/log page with a `guard` entry is read by a 44 client", () => {
  test("the envelope parses under 44 and the entry is skippable (critical: false)", async () => {
    // The worker shape records a laptop's verdict (decision-guard R5.1).
    const h = new SessionHost({
      defaultCwd: "/tmp/protocol-n-minus-1",
      sharedAutoAccept: true,
      createAgent: noTurnAgent,
    });
    const seed = { send: () => {} };
    const { hosted } = h.open({ sessionId: "S", create: true }, seed);
    hosted.recordGuard({
      kind: "tool",
      tool: "shell",
      verdict: "allow",
      cause: "model",
      latencyMs: 3,
    });
    const page = hosted.logRead() as { entries: { type: string; critical?: boolean }[] };
    const guard = page.entries.find((e) => e.type === "guard");
    expect(guard?.critical).toBe(false);
    // No step touches `session/log`: identity on the wire.
    expect(LogResult016.safeParse(page).success).toBe(true);
  });
});
