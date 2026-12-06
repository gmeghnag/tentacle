/**
 * The WebSocket channel factory over REAL sockets (docs/feat/client-reattach-frontends.md):
 * a rejected upgrade is classified (Q8: Bun shows every non-101 as close 1002,
 * a GET probe tells 401 from the rest), and `connect`'s client re-attaches to a
 * `serve` daemon that went away mid-turn and came back.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { PermissionBroker } from "@tentacle/core";
import { SessionHost, startWsServer } from "@tentacle/daemon";
import { ToolRegistry } from "@tentacle/tools";
import { ChannelError, type LinkStatus } from "../src/link-machine.ts";
import type { SessionEvent } from "../src/mapping.ts";
import { RemoteClient } from "../src/remote-client.ts";
import {
  classifyUpgradeFailure,
  upgradeFailureOf,
  webSocketChannelFactory,
} from "../src/ws-channel.ts";
import { GatedModel, done, t, until } from "./support/fakes.ts";

async function dialError(dial: () => Promise<unknown>): Promise<ChannelError> {
  try {
    await dial();
  } catch (error) {
    if (error instanceof ChannelError) return error;
    throw new Error(`not a ChannelError: ${String(error)}`);
  }
  throw new Error("the dial succeeded");
}

describe("classifyUpgradeFailure (pure)", () => {
  test("1002 + a 401 probe is unauthorized; any other probe answer is rejected; the rest is unreachable", () => {
    expect(classifyUpgradeFailure(1002, 401).kind).toBe("unauthorized");
    expect(classifyUpgradeFailure(1002, 426).kind).toBe("rejected");
    expect(classifyUpgradeFailure(1002, 502).message).toContain("HTTP 502");
    // The probe itself failed: never terminal on a guess.
    expect(classifyUpgradeFailure(1002, null).kind).toBe("rejected");
    expect(classifyUpgradeFailure(1006, null).kind).toBe("unreachable");
    expect(classifyUpgradeFailure(1001, null).kind).toBe("unreachable");
  });

  test("1015 names the TLS handshake (untrusted cert, or no TLS served) and keeps the close code", () => {
    const error = classifyUpgradeFailure(1015, null);
    expect(error.kind).toBe("unreachable");
    expect(error.message).toContain("TLS handshake failed");
    expect(error.closeCode).toBe(1015);
    expect(classifyUpgradeFailure(1006, null).closeCode).toBe(1006);
  });
});

describe("upgradeFailureOf (pure): both Bun event shapes map to one canonical failure", () => {
  // Measured (docs/library-bugs.md, Bun 1.4.5 WebSocket upgrade failure): Bun
  // 1.4.3 closes a refused upgrade 1002 and a TLS failure 1015; Bun 1.4.5
  // closes every pre-open failure 1006 with an empty reason, and only the
  // `error` event's message says why.
  test("Bun 1.4.5: 1006 + `Expected 101 status code: <n>` is a refused upgrade with that status", () => {
    const url = "WebSocket connection to 'ws://127.0.0.1:5/' failed: ";
    expect(upgradeFailureOf(1006, `${url}Expected 101 status code: 401`)).toEqual({
      code: 1002,
      status: 401,
    });
    expect(upgradeFailureOf(1006, `${url}Expected 101 status code: 502`)).toEqual({
      code: 1002,
      status: 502,
    });
  });

  test("Bun 1.4.5: 1006 + `TLS handshake failed: <why>` is a TLS failure that keeps the why", () => {
    expect(
      upgradeFailureOf(
        1006,
        "WebSocket connection to 'wss://localhost:5/' failed: TLS handshake failed: self signed certificate",
      ),
    ).toEqual({ code: 1015, status: null, tlsDetail: "self signed certificate" });
  });

  test("Bun 1.4.3: the codes already say it; the status is unknown (probe it)", () => {
    expect(upgradeFailureOf(1002, "… failed: Expected 101 status code")).toEqual({
      code: 1002,
      status: null,
    });
    expect(upgradeFailureOf(1015, "… failed: TLS handshake failed")).toEqual({
      code: 1015,
      status: null,
    });
  });

  test("a connect failure, or no message at all, stays what the close said", () => {
    expect(upgradeFailureOf(1006, "… failed: Failed to connect")).toEqual({
      code: 1006,
      status: null,
    });
    expect(upgradeFailureOf(1006, undefined)).toEqual({ code: 1006, status: null });
    expect(upgradeFailureOf(1001, "")).toEqual({ code: 1001, status: null });
  });

  test("the TLS detail reaches the error text, which keeps its actionable prefix", () => {
    const error = classifyUpgradeFailure(1015, null, "self signed certificate");
    expect(error.message).toContain("TLS handshake failed: self signed certificate");
    expect(error.closeCode).toBe(1015);
  });
});

/** A socket that fails before `open` the way a given Bun reports it. */
function failingSocket(error: string, close: { code: number; reason: string }) {
  return class {
    private readonly listeners = new Map<string, ((event: unknown) => void)[]>();
    constructor() {
      queueMicrotask(() => {
        this.emit("error", { type: "error", message: error });
        this.emit("close", close);
      });
    }
    addEventListener(type: string, cb: (event: unknown) => void): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), cb]);
    }
    private emit(type: string, event: unknown): void {
      for (const cb of this.listeners.get(type) ?? []) cb(event);
    }
    send(): void {}
    close(): void {}
  };
}

describe("webSocketChannelFactory classifies either Bun's pre-open failure", () => {
  const probes: string[] = [];
  const fetch401 = async (url: string) => {
    probes.push(url);
    return { status: 401 };
  };

  test("1.4.5 shape: a 401 upgrade is unauthorized from the error text, with no probe", async () => {
    probes.length = 0;
    const WebSocket = failingSocket("… failed: Expected 101 status code: 401", {
      code: 1006,
      reason: "",
    });
    const error = await dialError(
      webSocketChannelFactory("ws://h:1", { token: "bad" }, { WebSocket, fetch: fetch401 }),
    );
    expect(error.kind).toBe("unauthorized");
    expect(error.closeCode).toBe(1002);
    expect(probes).toEqual([]);
  });

  test("1.4.5 shape: a 502 upgrade is rejected (retryable), never unreachable", async () => {
    const WebSocket = failingSocket("… failed: Expected 101 status code: 502", {
      code: 1006,
      reason: "",
    });
    const error = await dialError(webSocketChannelFactory("ws://h:1", {}, { WebSocket }));
    expect(error.kind).toBe("rejected");
    expect(error.message).toContain("HTTP 502");
  });

  test("1.4.5 shape: a TLS failure keeps close 1015 (the CLI's --ca-cert hint) and the why", async () => {
    const WebSocket = failingSocket("… failed: TLS handshake failed: self signed certificate", {
      code: 1006,
      reason: "",
    });
    const error = await dialError(webSocketChannelFactory("wss://h:1", {}, { WebSocket }));
    expect(error.kind).toBe("unreachable");
    expect(error.closeCode).toBe(1015);
    expect(error.message).toContain("TLS handshake failed: self signed certificate");
  });

  test("1.4.3 shape: close 1002 still asks the probe, whose 401 is unauthorized", async () => {
    probes.length = 0;
    const WebSocket = failingSocket("… failed: Expected 101 status code", {
      code: 1002,
      reason: "Expected 101 status code",
    });
    const error = await dialError(
      webSocketChannelFactory("ws://h:1", { token: "bad" }, { WebSocket, fetch: fetch401 }),
    );
    expect(error.kind).toBe("unauthorized");
    expect(probes).toHaveLength(1);
  });

  test("a connect failure stays unreachable on 1006", async () => {
    const WebSocket = failingSocket("… failed: Failed to connect", { code: 1006, reason: "" });
    const error = await dialError(webSocketChannelFactory("ws://h:1", {}, { WebSocket }));
    expect(error.kind).toBe("unreachable");
    expect(error.closeCode).toBe(1006);
  });
});

describe("webSocketChannelFactory over a real socket", () => {
  test("bad token → unauthorized, a 502 → rejected, a closed port → unreachable, good token → a channel", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        const auth = req.headers.get("authorization");
        if (url.searchParams.get("token") !== "good" || auth !== "Bearer good") {
          return new Response("unauthorized", { status: 401 });
        }
        if (url.pathname === "/502") return new Response("bad gateway", { status: 502 });
        return srv.upgrade(req) ? undefined : new Response("upgrade", { status: 426 });
      },
      websocket: { message() {} },
    });
    const base = `ws://127.0.0.1:${server.port}`;
    try {
      expect((await dialError(webSocketChannelFactory(base, { token: "bad" }))).kind).toBe(
        "unauthorized",
      );
      expect(
        (await dialError(webSocketChannelFactory(`${base}/502`, { token: "good" }))).kind,
      ).toBe("rejected");
      expect((await dialError(webSocketChannelFactory("ws://127.0.0.1:1"))).kind).toBe(
        "unreachable",
      );
      const channel = await webSocketChannelFactory(base, { token: "good" })();
      channel.close();
    } finally {
      server.stop(true);
    }
  });
});

/**
 * A loopback port OUTSIDE the ephemeral range (macOS 49152–65535, Linux
 * 32768–60999), for a server that must be restarted on the same one: port-0
 * allocation can never hand it out, so a concurrent shard cannot steal the
 * re-bind (an explicit `127.0.0.1:P` bind takes IPv4 traffic from a dual-stack
 * `*:P` port-0 server on macOS — AGENTS §9). It is NOT probed then released:
 * `startOn` binds the candidate for real and retries a new one on `EADDRINUSE`,
 * so two picks of the same number collide loudly, never silently.
 */
function restartPort(): number {
  return 20_000 + Math.floor(Math.random() * 10_000);
}

/** Start the daemon on a port outside the ephemeral range, retrying a taken one. */
function startOn(host: SessionHost) {
  for (let i = 0; i < 50; i++) {
    try {
      return startWsServer({
        host: "127.0.0.1",
        port: restartPort(),
        sessionHost: host,
        token: "good",
      });
    } catch {
      // EADDRINUSE: another test picked this number. Pick again.
    }
  }
  throw new Error("no free port outside the ephemeral range");
}

describe("connect's client re-attaches over a real WebSocket", () => {
  test("the daemon goes away mid-turn and comes back: the turn completes, status reconnecting → up", async () => {
    const model = new GatedModel([[t("a"), { kind: "gate" }, t("b"), done]]);
    const host = new SessionHost({
      defaultCwd: "/tmp",
      createAgent: () => {
        const permissions = new PermissionBroker();
        const agent = new Agent({
          model,
          tools: new ToolRegistry(),
          env: {
            id: "e",
            exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
            readFile: async () => "",
            writeFile: async () => {},
          },
          requestPermission: (r, o) => permissions.request(r, o),
        });
        return { agent, permissions };
      },
    });
    let server = startOn(host);
    const port = server.port;
    const factory = webSocketChannelFactory(server.url, { token: "good" });
    const client = new RemoteClient(await factory(), new PermissionBroker(), undefined, {
      channelFactory: factory,
      random: () => 0, // retry at once
    });
    const statuses: LinkStatus["state"][] = [];
    client.onLinkStatus((s) => statuses.push(s.state));
    try {
      await client.initialize();
      const session = client.newSession(undefined, crypto.randomUUID());
      const events: SessionEvent[] = [];
      const turn = (async () => {
        for await (const e of session.send("hi")) events.push(e);
      })();
      expect(await until(() => model.waiting)).toBe(true);
      server.stop();
      expect(await until(() => statuses.includes("reconnecting"))).toBe(true);
      server = startWsServer({ host: "127.0.0.1", port, sessionHost: host, token: "good" });
      expect(await until(() => statuses.at(-1) === "up", 5000)).toBe(true);
      model.open();
      await turn;
      const text = events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");
      expect(text).toBe("ab");
      expect(events.at(-1)?.type).toBe("turn_end");
      expect(model.calls).toBe(1);
    } finally {
      await client.closeSessions();
      client.close();
      server.stop();
    }
  });
});
