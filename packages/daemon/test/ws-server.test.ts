import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { MAX_BYTES_FRAME, PROTOCOL_VERSION } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { DeviceAuthority } from "../src/device-authority.ts";
import { SessionHost } from "../src/session-host.ts";
import { WebGrantStore } from "../src/web-grants.ts";
import {
  BACKPRESSURE_CLOSE_CODE,
  WsEnd,
  isLoopbackHost,
  originAllowed,
  socketOptions,
  startWsServer,
  tokensMatch,
} from "../src/ws-server.ts";

const dummyHost = new SessionHost({
  defaultCwd: "/tmp",
  createAgent: () => {
    throw new Error("unused");
  },
});

describe("isLoopbackHost", () => {
  test("recognises loopback addresses", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("203.0.113.17")).toBe(false);
  });
});

describe("tokensMatch", () => {
  test("constant-time compare: equal only for identical tokens", () => {
    expect(tokensMatch("s3cret", "s3cret")).toBe(true);
    expect(tokensMatch("s3cret", "s3cre")).toBe(false);
    expect(tokensMatch("s3cret", "x3cret")).toBe(false);
    expect(tokensMatch("", "")).toBe(true);
  });
});

describe("originAllowed", () => {
  test("no allow-list: a headerless native client is allowed, any browser Origin denied", () => {
    expect(originAllowed(null)).toBe(true);
    expect(originAllowed("https://evil.example")).toBe(false);
    expect(originAllowed("http://localhost:3000")).toBe(false);
  });

  test("with an allow-list: only listed Origins pass, headerless is denied", () => {
    const allow = ["https://app.example"];
    expect(originAllowed("https://app.example", allow)).toBe(true);
    expect(originAllowed("https://evil.example", allow)).toBe(false);
    expect(originAllowed(null, allow)).toBe(false);
    expect(originAllowed("", allow)).toBe(false);
  });

  test("an empty allow-list behaves as none (default-deny Origins)", () => {
    expect(originAllowed(null, [])).toBe(true);
    expect(originAllowed("https://evil.example", [])).toBe(false);
  });
});

describe("startWsServer Origin enforcement (CSRF / DNS-rebinding)", () => {
  const statusFor = async (url: string, headers: Record<string, string>): Promise<number> =>
    (await fetch(url, { headers })).status;

  test("loopback default rejects a cross-origin browser upgrade (401 before upgrade)", async () => {
    const server = startWsServer({ host: "127.0.0.1", port: 0, sessionHost: dummyHost });
    const http = `http://127.0.0.1:${server.port}`;
    try {
      // A browser sends Origin → refused at the HTTP upgrade, before the socket.
      expect(await statusFor(http, { Origin: "https://evil.example" })).toBe(401);
      // A native client sends no Origin → passes auth, fails only the WS upgrade.
      expect(await statusFor(http, {})).toBe(426);
    } finally {
      server.stop();
    }
  });

  test("a configured allow-list admits the listed Origin and rejects others", async () => {
    const server = startWsServer({
      host: "127.0.0.1",
      port: 0,
      sessionHost: dummyHost,
      allowedOrigins: ["https://app.example"],
    });
    const http = `http://127.0.0.1:${server.port}`;
    try {
      expect(await statusFor(http, { Origin: "https://app.example" })).toBe(426);
      expect(await statusFor(http, { Origin: "https://evil.example" })).toBe(401);
    } finally {
      server.stop();
    }
  });
});

describe("startWsServer safe bind", () => {
  test("refuses a non-loopback bind without a token", () => {
    expect(() => startWsServer({ host: "0.0.0.0", port: 0, sessionHost: dummyHost })).toThrow(
      /non-loopback/i,
    );
  });

  test("a non-loopback bind WITH a token is allowed", () => {
    const server = startWsServer({
      host: "0.0.0.0",
      port: 0,
      token: "tok",
      sessionHost: dummyHost,
    });
    expect(server.url).toContain("0.0.0.0");
    server.stop();
  });
});

/** One masked client→server text frame (RFC 6455 §5.2), for a raw TCP client. */
function clientFrame(text: string): Uint8Array {
  const payload = new TextEncoder().encode(text);
  const len = payload.length;
  const header = len < 126 ? [0x81, 0x80 | len] : [0x81, 0x80 | 126, (len >> 8) & 0xff, len & 0xff];
  const mask = [1, 2, 3, 4];
  const frame = new Uint8Array(header.length + 4 + len);
  frame.set(header, 0);
  frame.set(mask, header.length);
  payload.forEach((b, i) => {
    frame[header.length + 4 + i] = b ^ (mask[i % 4] ?? 0);
  });
  return frame;
}

describe("startWsServer backpressure (a client that stops reading)", () => {
  // The frozen client opens a session over a raw socket and never reads again;
  // a healthy client prompts it into a big burst. Past the limit the server
  // must CLOSE the frozen socket (→ its Connection detaches) — never keep it
  // open while dropping frames silently — and the healthy client gets it all.
  test("the frozen socket is closed and detached; the healthy client receives every update", async () => {
    const CHUNKS = 400;
    const big = "x".repeat(20_000);
    const host = new SessionHost({
      defaultCwd: "/tmp",
      createAgent: () => {
        const permissions = new PermissionBroker();
        const agent = new Agent({
          model: {
            id: "burst",
            async *stream(_r: ChatRequest): AsyncIterable<StreamEvent> {
              // One chunk per macrotask: a reading client drains between
              // them; the frozen one cannot. (A synchronous burst past the
              // limit would close any socket — hence limit > replay ring.)
              for (let i = 0; i < CHUNKS; i++) {
                await new Promise((r) => setTimeout(r, 0));
                yield { type: "text", delta: big };
              }
              yield { type: "done" };
            },
          },
          tools: new ToolRegistry(),
          env: {
            id: "noop",
            exec: () => Promise.reject(new Error("unused")),
            readFile: () => Promise.reject(new Error("unused")),
            writeFile: () => Promise.reject(new Error("unused")),
          },
        });
        return { agent, permissions };
      },
    });
    const audit: string[] = [];
    const server = startWsServer({
      host: "127.0.0.1",
      port: 0,
      sessionHost: host,
      backpressureLimit: 256 * 1024,
      onAudit: (line) => audit.push(line),
    });
    const sock = connect(server.port, "127.0.0.1");
    const healthy = new WebSocket(server.url);
    const healthyOpen = new Promise<void>((resolve) => {
      healthy.onopen = () => resolve();
    });
    try {
      await new Promise<void>((resolve) => sock.once("connect", () => resolve()));
      sock.pause(); // never read: the kernel buffers fill, then Bun's queue
      sock.write(
        "GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      );
      const init = { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { streaming: true } };
      sock.write(
        clientFrame(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: init })),
      );
      sock.write(
        clientFrame(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "session/open",
            params: { sessionId: "S", create: true },
          }),
        ),
      );
      const until = (cond: () => boolean, ms = 3000): Promise<void> =>
        new Promise((resolve, reject) => {
          const deadline = Date.now() + ms;
          const poll = (): void => {
            if (cond()) resolve();
            else if (Date.now() > deadline) reject(new Error(`timed out: ${String(cond)}`));
            else setTimeout(poll, 5);
          };
          poll();
        });
      await until(() => host.get("S")?.attachedCount === 1);

      const seqs: number[] = [];
      let ended = false;
      const responses = new Map<number, unknown>();
      healthy.onmessage = (event) => {
        const msg = JSON.parse(String(event.data));
        if (msg.method === "session/update") {
          seqs.push(msg.params.seq);
          if (msg.params.update.type === "turn_end") ended = true;
        } else if (typeof msg.id === "number") {
          responses.set(msg.id, msg.result ?? msg.error);
        }
      };
      await healthyOpen;
      const send = (id: number, method: string, params: unknown): void =>
        healthy.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      send(1, "initialize", init);
      await until(() => responses.has(1));
      send(2, "session/open", { sessionId: "S" });
      await until(() => responses.has(2));
      expect(host.get("S")?.attachedCount).toBe(2);
      send(3, "session/prompt", {
        sessionId: "S",
        turnId: "t",
        content: [{ type: "text", text: "go" }],
      });
      await until(() => ended, 10_000);

      // Closed by the server, detached from the session — not silently starved.
      await until(() => host.get("S")?.attachedCount === 1);
      expect(audit.filter((l) => l === "connection-close")).toHaveLength(1);
      // The healthy client missed nothing: contiguous from turn_start to turn_end.
      expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
      expect(seqs.length).toBe(CHUNKS + 2);
    } finally {
      healthy.close();
      sock.destroy();
      server.stop();
    }
  }, 20_000);
});

describe("socketOptions (the keepalive/backpressure contract, always on)", () => {
  test("pings always on, idle timeout 60 s by default, backpressure closes", () => {
    // Mutation: `sendPings: false` or no `idleTimeout` → red here, without the slow test.
    expect(socketOptions({})).toEqual({
      backpressureLimit: 16 * 1024 * 1024,
      closeOnBackpressureLimit: true,
      idleTimeout: 60,
      sendPings: true,
    });
    expect(socketOptions({ idleTimeoutSec: 5, backpressureLimit: 1024 })).toMatchObject({
      idleTimeout: 5,
      backpressureLimit: 1024,
    });
  });
});

// Opt-in (~12 s): set TENTACLE_SLOW_TESTS=1. It proves what `socketOptions`
// cannot — that Bun really behaves that way on this version.
const SLOW = process.env.TENTACLE_SLOW_TESTS === "1";

describe("startWsServer keepalive (opt-in: set TENTACLE_SLOW_TESTS=1)", () => {
  // Bun's timers are native (uWS, 4 s ticks), so this is a real-socket test:
  // with `idleTimeoutSec: 1` a silent peer goes at ~8 s. Mutations: `sendPings:
  // false` → the healthy client is closed too; no `idleTimeout` → Bun's 120 s
  // default keeps the silent peer past the window.
  test.skipIf(!SLOW)(
    "a silent peer is closed and detached (TTL starts); an idle healthy client stays open",
    async () => {
      const host = new SessionHost({
        defaultCwd: "/tmp",
        createAgent: () => {
          const agent = new Agent({
            model: {
              id: "unused",
              async *stream(_r: ChatRequest): AsyncIterable<StreamEvent> {
                yield { type: "done" };
              },
            },
            tools: new ToolRegistry(),
            env: {
              id: "noop",
              exec: () => Promise.reject(new Error("unused")),
              readFile: () => Promise.reject(new Error("unused")),
              writeFile: () => Promise.reject(new Error("unused")),
            },
          });
          return { agent, permissions: new PermissionBroker() };
        },
      });
      const audit: string[] = [];
      const server = startWsServer({
        host: "127.0.0.1",
        port: 0,
        sessionHost: host,
        idleTimeoutSec: 1,
        onAudit: (line) => audit.push(line),
      });
      const until = (cond: () => boolean, ms: number): Promise<void> =>
        new Promise((resolve, reject) => {
          const deadline = Date.now() + ms;
          const poll = (): void => {
            if (cond()) resolve();
            else if (Date.now() > deadline) reject(new Error(`timed out: ${String(cond)}`));
            else setTimeout(poll, 20);
          };
          poll();
        });
      const healthy = new WebSocket(server.url);
      let healthyClosed = false;
      healthy.onclose = () => {
        healthyClosed = true;
      };
      // Silent: completes the upgrade, opens a session, then never answers a ping.
      const healthyOpen = new Promise<void>((resolve) => {
        healthy.onopen = () => resolve();
      });
      const sock = connect(server.port, "127.0.0.1");
      const sockOpen = new Promise<void>((resolve) => sock.once("connect", () => resolve()));
      sock.on("data", () => {});
      try {
        await healthyOpen;
        await sockOpen;
        sock.write(
          "GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
        );
        const init = { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { streaming: true } };
        sock.write(
          clientFrame(
            JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: init }),
          ),
        );
        sock.write(
          clientFrame(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              method: "session/open",
              params: { sessionId: "S", create: true },
            }),
          ),
        );
        await until(() => host.get("S")?.attachedCount === 1, 2000);
        const opened = Date.now();

        await until(() => audit.includes("connection-close"), 12_000);
        expect(Date.now() - opened).toBeLessThan(12_000);
        // Detached by the close → idle, so the reaper's clock is running.
        const liveness = host.get("S")?.liveness();
        expect(liveness).toMatchObject({ attached: 0, busy: false });

        // The healthy client outlives another full ping cycle.
        await new Promise((r) => setTimeout(r, 4500));
        expect(healthyClosed).toBe(false);
        expect(healthy.readyState).toBe(WebSocket.OPEN);
        expect(audit.filter((l) => l === "connection-close")).toHaveLength(1);
      } finally {
        healthy.close();
        sock.destroy();
        server.stop();
      }
    },
    25_000,
  );
});

describe("the plain route's byte frame (BF3 D4/D5)", () => {
  test("sendBytes runs the one sender check and sends one binary frame", () => {
    const sent: (string | Uint8Array)[] = [];
    const end = new WsEnd<string, string>({
      send: (data) => {
        sent.push(data);
        return data.length;
      },
      close: () => {},
    });
    expect(() => end.sendBytes(new Uint8Array(0))).toThrow(RangeError);
    expect(() => end.sendBytes(new Uint8Array(MAX_BYTES_FRAME + 1))).toThrow(RangeError);
    expect(sent).toHaveLength(0); // a refused frame never reaches the socket
    end.sendBytes(Uint8Array.of(1, 2, 3));
    expect(sent).toHaveLength(1);
    expect([...(sent[0] as Uint8Array)]).toEqual([1, 2, 3]);
  });

  test("a binary frame from a client with no bytes owner closes the socket", async () => {
    const server = startWsServer({ host: "127.0.0.1", port: 0, sessionHost: dummyHost });
    const ws = new WebSocket(server.url);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("the socket never opened"));
      });
      const closed = new Promise<string>((resolve) => {
        ws.onclose = () => resolve("closed");
      });
      ws.send(Uint8Array.of(1, 2, 3));
      const outcome = await Promise.race([
        closed,
        new Promise<string>((r) => setTimeout(() => r("still open"), 2_000)),
      ]);
      expect(outcome).toBe("closed");
    } finally {
      ws.close();
      server.stop();
    }
  });
});

// docs/feat/devices-web-grants.md T2: the plain route gets the list/revoke
// admin only on a server that has the device route.
describe("the plain route's browser-grant admin", () => {
  async function listOverPlainRoute(authority: DeviceAuthority | undefined) {
    const server = startWsServer({
      host: "127.0.0.1",
      port: 0,
      sessionHost: dummyHost,
      ...(authority ? { devices: { authority } } : {}),
    });
    const ws = new WebSocket(server.url);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("the socket never opened"));
      });
      const request = (id: number, method: string, params: unknown) =>
        new Promise<{ result?: unknown; error?: { code: number } }>((resolve) => {
          ws.onmessage = (event) => {
            const frame = JSON.parse(String(event.data));
            if (frame.id === id) resolve(frame);
          };
          ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
        });
      await request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      return await request(2, "device/web_grants", {});
    } finally {
      ws.close();
      server.stop();
    }
  }

  test("with the device route, a plain-route client lists the grants", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "ws-server-web-grants-"));
    const authority = new DeviceAuthority({
      project: { key: "proj-0123456789ab", cwd: "/u/proj" },
      configDir,
      webGrants: new WebGrantStore(),
    });
    try {
      expect((await listOverPlainRoute(authority)).result).toEqual({ grants: [] });
    } finally {
      authority.stop();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("without the device route it stays Unauthorized", async () => {
    expect((await listOverPlainRoute(undefined)).error?.code).toBe(-32001);
  });
});

describe("WsEnd closes a socket whose frame Bun dropped (fix/windows-ws-backpressure)", () => {
  function fake(results: number[]) {
    const sent: (string | Uint8Array)[] = [];
    const closes: [number | undefined, string | undefined][] = [];
    let i = 0;
    const end = new WsEnd<string, string>({
      send: (data) => {
        sent.push(data);
        return results[Math.min(i++, results.length - 1)] ?? 20;
      },
      close: (code?: number, reason?: string) => {
        closes.push([code, reason]);
      },
    });
    let onClose = 0;
    end.setOnClose(() => {
      onClose++;
    });
    return { end, sent, closes, onClose: () => onClose };
  }

  test("a dropped frame closes the socket once, with 1013, and nothing follows the gap", async () => {
    const f = fake([20, 0, 20]);
    f.end.send("a");
    f.end.send("b"); // returns 0: dropped
    f.end.send("c"); // after the gap: suppressed
    f.end.sendBytes(Uint8Array.of(1)); // suppressed too
    await Promise.resolve();
    expect(f.sent).toEqual(["a", "b"]);
    expect(f.closes).toEqual([[BACKPRESSURE_CLOSE_CODE, "backpressure"]]);
    expect(BACKPRESSURE_CLOSE_CODE).toBe(1013);
    expect(f.end.isClosed()).toBe(true);
    expect(f.onClose()).toBe(1);
    f.end.send("d");
    expect(f.sent).toHaveLength(2);
  });

  test("the same through sendBytes", async () => {
    const f = fake([20, 0]);
    f.end.sendBytes(Uint8Array.of(1));
    f.end.sendBytes(Uint8Array.of(2));
    f.end.sendBytes(Uint8Array.of(3));
    await Promise.resolve();
    expect(f.sent).toHaveLength(2);
    expect(f.closes).toEqual([[1013, "backpressure"]]);
    expect(f.onClose()).toBe(1);
  });

  test("the close is deferred: not on the stack of the send that dropped", async () => {
    const f = fake([0]);
    f.end.send("a");
    expect(f.closes).toHaveLength(0);
    await Promise.resolve();
    expect(f.closes).toHaveLength(1);
  });

  test("-1 (queued with backpressure) is not a drop: every frame goes, no close", async () => {
    const f = fake([-1]);
    for (let n = 0; n < 5; n++) {
      f.end.send(`f${n}`);
    }
    await Promise.resolve();
    expect(f.sent).toHaveLength(5);
    expect(f.closes).toHaveLength(0);
    expect(f.end.isClosed()).toBe(false);
  });

  test("a send on an already closed end does not schedule a close", async () => {
    const f = fake([0]);
    f.end.fireClose();
    f.end.send("a");
    await Promise.resolve();
    expect(f.sent).toHaveLength(0);
    expect(f.closes).toHaveLength(0);
  });
});

// docs/fix/auto-accept-news-device.md: a token peer ON THIS COMPUTER is named by
// the computer (vouched by the transport), never by the host it declares.
describe("the plain route's auto-accept setter name", () => {
  test("a loopback client declaring another host is named by computerName", async () => {
    // Mutation: ignore `computerName` (today's rule: the declared host) → «spoof».
    const quiet = {
      id: "quiet",
      async *stream() {
        yield { type: "done" as const };
      },
    };
    const host = new SessionHost({
      defaultCwd: "/tmp/ws-setter-name",
      sharedAutoAccept: true,
      createAgent: () => {
        const permissions = new PermissionBroker();
        return {
          agent: new Agent({
            model: quiet,
            tools: new ToolRegistry(),
            env: {} as ExecutionEnvironment,
            requestPermission: (r, o) => permissions.request(r, o),
          }),
          permissions,
        };
      },
    });
    const server = startWsServer({
      host: "127.0.0.1",
      port: 0,
      sessionHost: host,
      computerName: () => "MacBook",
    });
    const ws = new WebSocket(server.url);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("the socket never opened"));
      });
      const updates: { type: string; on?: boolean; by?: string }[] = [];
      const answers = new Map<number, (frame: { id: number }) => void>();
      ws.onmessage = (event) => {
        const frame = JSON.parse(String(event.data));
        if (frame.method === "session/update") {
          updates.push(frame.params.update);
          return;
        }
        answers.get(frame.id)?.(frame);
        answers.delete(frame.id);
      };
      const request = (id: number, method: string, params: unknown) =>
        new Promise<{ id: number }>((resolve) => {
          answers.set(id, resolve);
          ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
        });
      await request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "tentacle", version: "1.0.0", host: "spoof" },
      });
      await request(2, "session/open", { sessionId: "S", create: true });
      await request(3, "session/set_auto_accept", { sessionId: "S", mode: "on" });
      const deadline = Date.now() + 3_000;
      while (!updates.some((u) => u.type === "auto_accept")) {
        if (Date.now() > deadline) throw new Error("no auto_accept update");
        await new Promise((r) => setTimeout(r, 1));
      }
      expect(updates.find((u) => u.type === "auto_accept")?.by).toBe("MacBook");
    } finally {
      ws.close();
      server.stop();
    }
  });
});
