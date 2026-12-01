/**
 * `tentacle ps`'s IO shell (docs/feat/tentacle-ps.md Design 1/5, T4): every
 * daemon asked IN PARALLEL inside ONE bound, and its channel CLOSED on the way
 * out — a hung daemon costs the listing `PS_DAEMON_TIMEOUT_MS` and leaves no
 * socket behind.
 *
 * Both halves are real where it matters: the hung one is a real WebSocket
 * server bound for real on `port: 0` (never a probed-then-reused port, AGENTS
 * §9) that completes the upgrade and then answers nothing — exactly a
 * SIGSTOPped daemon, whose kernel-side handshake still succeeds. The answering
 * one is a hand-written peer over `createChannelPair`, injected through the
 * `dial` seam, and SLOW on purpose: only a parallel ask finishes under the
 * bound.
 *
 * Mutations (proven, see the doc's Execution): drop `release()` on the timeout
 * branch → the server never sees its socket close; ask the daemons serially →
 * the slow one pushes the total past the bound.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webSocketChannelFactory } from "@tentacle/client";
import { PROTOCOL_VERSION, type SessionListEntry } from "@tentacle/protocol";
import { type DuplexChannel, RpcPeer, createChannelPair } from "@tentacle/transport";
import { until } from "../../client/test/support/fakes.ts";
import type { ProcOf } from "../src/pod-resident.ts";
import { PS_DAEMON_TIMEOUT_MS, type PsDial, psSessionsCommand } from "../src/ps-cmd.ts";

const HOME = "/Users/me";
const CWD = "/work";

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cli-ps-cmd-"));
  dirs.push(dir);
  mkdirSync(join(dir, "daemons"), { recursive: true });
  return dir;
}
process.on("exit", () => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A v1 daemon record of `pid` on `port` (what `serve` writes). */
function record(configDir: string, pid: number, port: number, cwd = CWD): void {
  writeFileSync(
    join(configDir, "daemons", `${pid}.json`),
    JSON.stringify({
      v: 1,
      pid,
      host: "127.0.0.1",
      port,
      tls: false,
      cwd,
      startedAt: Date.now() - 1000,
    }),
  );
}

const entry = (over: Partial<SessionListEntry> = {}): SessionListEntry => ({
  sessionId: "beef01aa-1111-4a45-9051-8a957fa31811",
  title: "from the slow daemon",
  cwd: CWD,
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now() - 60_000,
  running: false,
  attached: 0,
  archived: false,
  ...over,
});

const noProc: ProcOf = () => undefined;

function depsOf(
  configDir: string,
  out: string[],
  err: string[],
  over: { readonly dial?: PsDial } = {},
) {
  return {
    configDir,
    out: (text: string) => out.push(text),
    err: (text: string) => err.push(text),
    now: () => Date.now(),
    home: HOME,
    dim: (text: string) => text,
    procOf: noProc,
    alive: () => true,
    ...over,
  };
}

/**
 * A hand-written daemon: answers `initialize` at once, `session/list` late. The
 * dial it injects serves THIS daemon; a URL equal to `realUrl` is dialled for
 * real (the hung server the test bound itself).
 */
function slowDaemon(
  list: SessionListEntry[],
  delayMs: number,
): { readonly dial: PsDial; readonly seen: string[] } {
  const seen: string[] = [];
  const dial: PsDial = (url, options) => {
    if (seenReal.has(url)) {
      // The real server: its own WebSocket factory, so the bound (not a fake)
      // is what ends the wait, and the socket is a real one.
      return webSocketChannelFactory(url, options);
    }
    return () =>
      Promise.resolve(
        (() => {
          const [daemonCh, clientCh] = createChannelPair();
          new RpcPeer(daemonCh, {
            onNotification: () => {},
            onRequest: async (method) => {
              seen.push(method);
              if (method === "initialize") {
                // What a daemon answers (`InitializeResultSchema`): the client
                // validates it, so a shape-less reply is a `failed` row.
                return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} };
              }
              if (method === "session/list") {
                await new Promise((resolve) => setTimeout(resolve, delayMs));
                return { sessions: list };
              }
              throw new Error(`ps asked ${method}`);
            },
          });
          return clientCh as DuplexChannel;
        })(),
      );
  };
  return { dial, seen };
}

/** URLs the injected dial must pass through to the real WebSocket factory. */
const seenReal = new Set<string>();

describe("ps asks every daemon in parallel, each inside one bound", () => {
  test("one daemon that never answers + one SLOW answer: the bound holds, rows are kept", async () => {
    const configDir = scratch();
    // The hung daemon: a REAL WebSocket server that upgrades then says nothing.
    let opened = 0;
    let closed = 0;
    const hung = Bun.serve({
      port: 0,
      fetch: (req, server) => (server.upgrade(req) ? undefined : new Response("nope")),
      websocket: {
        open: () => {
          opened++;
        },
        message: () => {
          // Silence: whatever was asked, no answer is ever written.
        },
        close: () => {
          closed++;
        },
      },
    });
    try {
      record(configDir, 401, hung.port ?? 0);
      record(configDir, 402, 6555);
      seenReal.add(`ws://127.0.0.1:${hung.port ?? 0}`);
      const slow = slowDaemon([entry()], 1000);
      const out: string[] = [];
      const err: string[] = [];
      const started = Date.now();
      const code = await psSessionsCommand({}, depsOf(configDir, out, err, { dial: slow.dial }));
      const elapsed = Date.now() - started;

      expect(code).toBe(0);
      // Parallel, not serial: the slow daemon's 1 s and the bound CANNOT add up.
      expect(elapsed).toBeLessThanOrEqual(PS_DAEMON_TIMEOUT_MS + 500);
      const text = out.join("");
      expect(text).toContain("not responding");
      expect(text).toContain("from the slow daemon");
      // The hung daemon DID take the connection — so this is the bound, not a
      // refused dial — and its socket is not left open behind `ps`.
      expect(opened).toBe(1);
      await until(() => closed === 1, 2000);
      expect(err.join("")).toBe("");
      // Two asks on the answering side, in order: initialize, then the list.
      expect(slow.seen).toEqual(["initialize", "session/list"]);
    } finally {
      hung.stop(true);
    }
  }, 20_000);
});

describe("ps's surface: nothing live, and the two other renderers", () => {
  test("an empty config prints the table header only, exit 0", async () => {
    const configDir = scratch();
    const out: string[] = [];
    const err: string[] = [];
    expect(await psSessionsCommand({}, depsOf(configDir, out, err))).toBe(0);
    expect(out.join("").split("\n")[0]).toBe("ID   SESSION   WHERE   STATE   CLIENTS");
    expect(err).toEqual([]);
  });

  test("`-v` and `-q` print NOTHING when there is no session (never a bare header)", async () => {
    const configDir = scratch();
    const out: string[] = [];
    const err: string[] = [];
    await psSessionsCommand({ verbose: true }, depsOf(configDir, out, err));
    await psSessionsCommand({ quiet: true }, depsOf(configDir, out, err));
    expect(out).toEqual([]);
  });

  test("a broken record is a NOTE on stderr, not a failure (exit stays 0, OD6)", async () => {
    const configDir = scratch();
    writeFileSync(join(configDir, "daemons", "403.json"), "{not json");
    const out: string[] = [];
    const err: string[] = [];
    const code = await psSessionsCommand({}, depsOf(configDir, out, err));
    expect(code).toBe(0);
    expect(err.join("")).toContain("daemon record");
    expect(err.join("")).toContain("not valid JSON — not read");
    expect(out.join("")).toContain("ID");
  });

  test("a TLS record is not dialled: the row says so (and no socket is opened)", async () => {
    const configDir = scratch();
    writeFileSync(
      join(configDir, "daemons", "404.json"),
      JSON.stringify({
        v: 1,
        pid: 404,
        host: "127.0.0.1",
        port: 1,
        tls: true,
        cwd: CWD,
        startedAt: Date.now() - 1000,
      }),
    );
    let dialled = 0;
    const out: string[] = [];
    const err: string[] = [];
    await psSessionsCommand(
      {},
      depsOf(configDir, out, err, {
        dial: () => {
          dialled++;
          return () => Promise.reject(new Error("must not dial"));
        },
      }),
    );
    expect(dialled).toBe(0);
    expect(out.join("")).toContain("TLS — not asked");
  });
});
