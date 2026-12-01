/**
 * The win32 token handshake (docs/feat/windows-local-ipc.md): a peer is accepted
 * only after proving it holds the secret, and nothing of the protocol is parsed
 * before that. Real `node:net` sockets on a unix socket in a temp dir — the auth
 * is forced, so this runs on every host, not just on a Windows one.
 *
 * Red first: on the branch base there is no handshake at all, so the spy tests
 * (`onRequest` never runs for a bad peer) and the "only the nonce was sent" test
 * fail on the property. Non-vacuity by mutation is recorded in Execution.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { type Server, type Socket, createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTH_MAX_LINE_BYTES, type Authed, acceptAuth, requestAuth } from "../src/local-auth.ts";
import { proof } from "../src/local-endpoint.ts";

const TOKEN = "aa".repeat(32);

function sockPath(): string {
  return join(mkdtempSync(join(tmpdir(), "auth-")), "s.sock");
}

function listen(path: string, onConn: (socket: Socket) => void): Promise<Server> {
  const server = createServer(onConn);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve(server));
  });
}

function connect(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = createConnection(path);
    s.once("error", reject);
    s.once("connect", () => resolve(s));
  });
}

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The server end, wired as `serveControl` will wire it: auth, then the stream. */
function serving(
  path: string,
  options: { token: string; kind: "control" | "hub"; timeoutMs?: number },
  onStream: (text: string) => void,
): Promise<{ server: Server; accepted: () => number }> {
  let accepted = 0;
  return listen(path, (socket) => {
    void acceptAuth(socket, options).then((authed: Authed | null) => {
      if (authed === null) return;
      accepted += 1;
      authed.attach((chunk) => onStream(Buffer.from(chunk).toString("utf8")));
    });
  }).then((server) => ({ server, accepted: () => accepted }));
}

describe("local-auth: a good pair connects, and the protocol starts after it", () => {
  test("mutual proof, then the request flows through `attach`", async () => {
    const path = sockPath();
    let text = "";
    const { server, accepted } = await serving(path, { token: TOKEN, kind: "control" }, (chunk) => {
      text += chunk;
    });
    const socket = await connect(path);
    const authed = await requestAuth(socket, { token: TOKEN, kind: "control" });
    expect(authed).not.toBeNull();
    await until(() => accepted() === 1);
    socket.write('{"op":"commit"}\n');
    await until(() => text.includes('{"op":"commit"}'));
    expect(text).toBe('{"op":"commit"}\n');
    socket.destroy();
    server.close();
  });
});

describe("local-auth: a peer without the token never reaches the protocol", () => {
  test("a dialler that sends a bare request is refused and the socket closed", async () => {
    const path = sockPath();
    let text = "";
    const { server, accepted } = await serving(path, { token: TOKEN, kind: "control" }, (chunk) => {
      text += chunk;
    });
    const socket = await connect(path);
    socket.on("error", () => {});
    // Mutation: skip the server's proof check → this frame reaches `onStream`.
    socket.write('{"schemaVersion":1,"op":"commit"}\n');
    let closed = false;
    socket.on("close", () => {
      closed = true;
    });
    await until(() => closed);
    expect(accepted()).toBe(0);
    expect(text).toBe("");
    server.close();
  });

  test("a wrong token is refused on both ends, and the handler never runs", async () => {
    const path = sockPath();
    let text = "";
    const { server, accepted } = await serving(path, { token: TOKEN, kind: "control" }, (chunk) => {
      text += chunk;
    });
    const socket = await connect(path);
    expect(await requestAuth(socket, { token: "bb".repeat(32), kind: "control" })).toBeNull();
    expect(accepted()).toBe(0);
    expect(text).toBe("");
    server.close();
  });

  test("a fake server cannot make the client prove itself: only the nonce is sent", async () => {
    // Mutation: drop the client's check of the server proof → the client sends
    // its proof to a stranger (which is what a squatter needs to become the hub).
    const path = sockPath();
    let received = "";
    let closed = false;
    const server = await listen(path, (socket) => {
      socket.on("data", (d: Uint8Array) => {
        received += Buffer.from(d).toString("utf8");
        if (received.includes("\n")) {
          socket.write(`${JSON.stringify({ auth: 1, nonce: "sn", proof: "00".repeat(32) })}\n`);
        }
      });
      socket.on("close", () => {
        closed = true;
      });
    });
    const socket = await connect(path);
    expect(await requestAuth(socket, { token: TOKEN, kind: "control" })).toBeNull();
    await until(() => closed);
    const lines = received.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toEqual({ auth: 1, nonce: expect.any(String) });
    expect(received).not.toContain("proof");
    server.close();
  });
});

describe("local-auth: a proof proves one thing only", () => {
  test("a replayed client proof is refused (fresh nonces per connection)", async () => {
    const path = sockPath();
    let text = "";
    const { server, accepted } = await serving(path, { token: TOKEN, kind: "control" }, (chunk) => {
      text += chunk;
    });
    // One honest handshake, by hand, so the exact proof bytes can be replayed.
    const first = await connect(path);
    first.on("error", () => {});
    first.write(`${JSON.stringify({ auth: 1, nonce: "cn-1" })}\n`);
    let hello = "";
    first.on("data", (d: Uint8Array) => {
      hello += Buffer.from(d).toString("utf8");
    });
    await until(() => hello.includes("\n"));
    const sn = String(JSON.parse(hello.trim()).nonce);
    const captured = proof(TOKEN, "client", "control", "cn-1", sn);
    first.write(`${JSON.stringify({ proof: captured })}\n`);
    await until(() => accepted() === 1);
    first.destroy();
    // The same proof on a new connection: it is bound to the OLD client nonce.
    const second = await connect(path);
    second.on("error", () => {});
    let closed = false;
    second.on("close", () => {
      closed = true;
    });
    second.write(`${JSON.stringify({ auth: 1, nonce: "cn-2" })}\n`);
    let hello2 = "";
    second.on("data", (d: Uint8Array) => {
      hello2 += Buffer.from(d).toString("utf8");
    });
    await until(() => hello2.includes("\n"));
    second.write(`${JSON.stringify({ proof: captured })}\n`);
    await until(() => closed);
    expect(accepted()).toBe(1);
    expect(text).toBe("");
    server.close();
  });

  test("a hub token cannot open a control pipe (the kind is in the MAC)", async () => {
    const path = sockPath();
    let text = "";
    const { server, accepted } = await serving(path, { token: TOKEN, kind: "control" }, (chunk) => {
      text += chunk;
    });
    const socket = await connect(path);
    expect(await requestAuth(socket, { token: TOKEN, kind: "hub" })).toBeNull();
    expect(accepted()).toBe(0);
    expect(text).toBe("");
    server.close();
  });
});

describe("local-auth: a slow or noisy dialler is cut off", () => {
  test("past the deadline the server destroys the socket", async () => {
    const path = sockPath();
    const { server, accepted } = await serving(
      path,
      { token: TOKEN, kind: "control", timeoutMs: 60 },
      () => {},
    );
    const socket = await connect(path);
    socket.on("error", () => {});
    let closed = false;
    socket.on("close", () => {
      closed = true;
    });
    await until(() => closed, 3000);
    expect(accepted()).toBe(0);
    server.close();
  });

  test("a line past the cap is destroyed, not buffered", async () => {
    const path = sockPath();
    const { server, accepted } = await serving(
      path,
      { token: TOKEN, kind: "control", timeoutMs: 3000 },
      () => {},
    );
    const socket = await connect(path);
    socket.on("error", () => {});
    let closed = false;
    socket.on("close", () => {
      closed = true;
    });
    // No newline: the cap is on the unterminated buffer, so nothing is parsed.
    socket.write(`{"auth":1,"nonce":"${"a".repeat(AUTH_MAX_LINE_BYTES)}`);
    await until(() => closed);
    expect(accepted()).toBe(0);
    server.close();
  });
});

describe("local-auth: a coalesced proof + first request is never lost", () => {
  test("the bytes past the proof line reach `attach` first, intact", async () => {
    const path = sockPath();
    const chunks: string[] = [];
    const { server, accepted } = await serving(path, { token: TOKEN, kind: "hub" }, (chunk) => {
      chunks.push(chunk);
    });
    const socket = await connect(path);
    socket.on("error", () => {});
    let hello = "";
    socket.on("data", (d: Uint8Array) => {
      hello += Buffer.from(d).toString("utf8");
    });
    socket.write(`${JSON.stringify({ auth: 1, nonce: "cn" })}\n`);
    await until(() => hello.includes("\n"));
    const sn = String(JSON.parse(hello.trim()).nonce);
    const request = `${JSON.stringify({ id: 7, op: "tabs", sessionUid: "u" })}\n`;
    // One write: the proof line and the first request arrive in ONE chunk.
    socket.write(
      `${JSON.stringify({ proof: proof(TOKEN, "client", "hub", "cn", sn) })}\n${request}`,
    );
    await until(() => chunks.join("").includes("tabs"));
    expect(accepted()).toBe(1);
    expect(chunks[0]).toBe(request);
    socket.destroy();
    server.close();
  });
});
