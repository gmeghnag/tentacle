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
import { createRecord } from "../src/connect-store.ts";
import type { EngineHost, WorkloadFacts } from "../src/engine-host.ts";
import { keptDir, recordKept } from "../src/kept-index.ts";
import type { ProcOf } from "../src/pod-resident.ts";
import {
  PS_DAEMON_TIMEOUT_MS,
  PS_ENGINE_TIMEOUT_MS,
  type PsDeps,
  type PsDial,
  psSessionsCommand,
  ttysOfPids,
} from "../src/ps-cmd.ts";
import { trackPresence } from "../src/tui-presence.ts";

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

/** An engine that must not be asked: any `hostFor` call fails the listing's row. */
const noEngine: PsDeps["workloads"] = {
  hostFor: () => {
    throw new Error("no engine in this test");
  },
  kubeconfig: () => undefined,
};

function depsOf(
  configDir: string,
  out: string[],
  err: string[],
  over: Partial<PsDeps> = {},
): PsDeps {
  return {
    configDir,
    workloads: noEngine,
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
  delay: number | Promise<void>,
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
                await (typeof delay === "number"
                  ? new Promise((resolve) => setTimeout(resolve, delay))
                  : delay);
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
      expect(text).toMatch(/\nwork +daemon +\/work +relay \? +1\n/);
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

const EMPTY =
  "No TUIs, daemons or workloads.\nstart one: tentacle  ·  keep one running for your phone: tentacle daemon --pair\n";

describe("ps's surface: nothing live, and the two other renderers", () => {
  test("an empty config says there is nothing, exit 0", async () => {
    const configDir = scratch();
    const out: string[] = [];
    const err: string[] = [];
    expect(await psSessionsCommand({}, depsOf(configDir, out, err))).toBe(0);
    expect(out.join("")).toBe(EMPTY);
    expect(err).toEqual([]);
  });

  test("a filter prints the bare table: the header only with nothing live (OD3)", async () => {
    const configDir = scratch();
    const out: string[] = [];
    const err: string[] = [];
    await psSessionsCommand({ only: "sessions" }, depsOf(configDir, out, err));
    await psSessionsCommand({ only: "daemons" }, depsOf(configDir, out, err));
    expect(out).toEqual([
      "ID   WHAT   STATE   HOW TO OPEN IT\n",
      "NAME   ENGINE   WHERE   STATE   SESSIONS\n",
    ]);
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
    expect(out.join("")).toBe(EMPTY);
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
    expect(out.join("")).toContain("hidden (TLS)");
  });
});

describe("a daemon that did not list is never silently absent from a session view", () => {
  /** One TLS daemon (never dialled: a fault) and one that lists a session. */
  async function ask(options: Parameters<typeof psSessionsCommand>[0]) {
    const configDir = scratch();
    writeFileSync(
      join(configDir, "daemons", "405.json"),
      JSON.stringify({
        v: 1,
        pid: 405,
        host: "127.0.0.1",
        port: 1,
        tls: true,
        cwd: "/secure",
        startedAt: Date.now() - 1000,
      }),
    );
    record(configDir, 406, 6559);
    const out: string[] = [];
    const err: string[] = [];
    const deps = depsOf(configDir, out, err, { dial: slowDaemon([entry()], 0).dial });
    expect(await psSessionsCommand(options, deps)).toBe(0);
    return { out: out.join(""), err };
  }
  const NOTE = "sessions of daemon /secure (pid 405) not listed: TLS — not asked\n";

  test("`--sessions`, `-q`, `--sessions -q`: one note per unlisted daemon on STDERR", async () => {
    // Mutation: drop the notes → STDERR is empty and the daemon vanishes.
    const table = await ask({ only: "sessions" });
    expect(table.out).toMatch(/^ID +WHAT .*\nbeef01 .*\n$/);
    expect(table.err).toEqual([NOTE]);
    for (const options of [{ quiet: true }, { only: "sessions", quiet: true } as const]) {
      const quiet = await ask(options);
      expect(quiet.out).toBe("beef01\n");
      expect(quiet.err).toEqual([NOTE]);
    }
  });

  test("a view that SHOWS the daemon's fault gets no note: plain, `-v`, `--daemons`", async () => {
    // Mutation: note every view → STDERR repeats what STDOUT already says.
    for (const options of [
      {},
      { verbose: true },
      { only: "sessions", verbose: true } as const,
      { only: "daemons" } as const,
      { only: "daemons", quiet: true } as const,
      { only: "daemons", verbose: true } as const,
    ]) {
      expect((await ask(options)).err).toEqual([]);
    }
  });
});

/** A kept docker workload in this config's index. */
function kept(configDir: string, name: string, ageMs = 60_000): void {
  recordKept(keptDir(configDir), {
    schemaVersion: 1,
    name,
    engine: "docker",
    endpoint: "unix:///var/run/docker.sock",
    model: "m",
    created: new Date(Date.now() - ageMs).toISOString(),
  });
}

const KEPT_LABELS = { "tentacle.managed": "true", "tentacle.kept": "true" };

/** A fake engine: `describe` answers per name; every `hostFor` call is counted. */
function engines(
  describeName: (name: string) => Promise<WorkloadFacts | null>,
  timeoutMs?: number,
) {
  const calls: string[] = [];
  const workloads: PsDeps["workloads"] = {
    hostFor: (e) => {
      calls.push(e.name);
      return { describe: describeName } as unknown as EngineHost;
    },
    kubeconfig: () => undefined,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
  return { workloads, calls };
}

const running: WorkloadFacts = { status: "running", labels: KEPT_LABELS };

describe("plain ps: the workloads, in parallel with the daemons, under a short bound", () => {
  test("parallel: a daemon that answers only AFTER `describe` was asked is still listed", async () => {
    // Mutation: gather the daemons first, then the engines → the daemon times out.
    const configDir = scratch();
    record(configDir, 501, 6556);
    kept(configDir, "box");
    let described: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      described = resolve;
    });
    const daemon = slowDaemon([entry()], gate);
    const engine = engines(async () => {
      described();
      return running;
    });
    const out: string[] = [];
    const err: string[] = [];
    const deps = depsOf(configDir, out, err, {
      dial: daemon.dial,
      workloads: engine.workloads,
      timeoutMs: 500,
    });
    expect(await psSessionsCommand({}, deps)).toBe(0);
    const text = out.join("");
    expect(text).toMatch(/\nwork +daemon +\/work +relay \? +1\n/);
    expect(text).not.toContain("not responding");
    expect(text).toMatch(/^NAME +ENGINE .*\nwork +daemon .*\nbox +docker +— +running +—\n/);
    expect(text).toMatch(/\nopen: tentacle attach \/work · tentacle attach box\n$/);
    expect(err).toEqual([]);
  }, 20_000);

  const hangs: readonly (readonly [string, () => PsDeps["workloads"]])[] = [
    ["`describe`", () => engines(() => new Promise<never>(() => {}), 50).workloads],
    [
      "an async host builder",
      () => ({
        hostFor: () => new Promise<never>(() => {}),
        kubeconfig: () => undefined,
        timeoutMs: 50,
      }),
    ],
  ];
  for (const [what, workloads] of hangs) {
    test(`bound: ${what} that never settles → sessions printed, one note, exit 0`, async () => {
      // Mutation: leave the build outside `bounded` → this never returns.
      const configDir = scratch();
      record(configDir, 502, 6557);
      kept(configDir, "box");
      const out: string[] = [];
      const err: string[] = [];
      const deps = depsOf(configDir, out, err, {
        dial: slowDaemon([entry()], 0).dial,
        workloads: workloads(),
      });
      expect(await psSessionsCommand({}, deps)).toBe(0);
      expect(out.join("")).toMatch(/\nwork +daemon +\/work +relay \? +1\n/);
      expect(out.join("")).toMatch(/\nbox +docker +— +unreachable +—\n/);
      expect(err).toEqual(["docker local: not reachable — no answer within 0.05s\n"]);
    }, 5_000);
  }

  test("a builder that rejects AFTER the bound is already handled: one note, no crash", async () => {
    const configDir = scratch();
    kept(configDir, "box");
    const err: string[] = [];
    let reject: (error: Error) => void = () => {};
    const workloads: PsDeps["workloads"] = {
      hostFor: () =>
        new Promise<never>((_, no) => {
          reject = no;
        }),
      kubeconfig: () => undefined,
      timeoutMs: 20,
    };
    expect(await psSessionsCommand({}, depsOf(configDir, [], err, { workloads }))).toBe(0);
    // An unhandled rejection here would fail this test.
    reject(new Error("too late"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(err).toEqual(["docker local: not reachable — no answer within 0.02s\n"]);
  });

  test("the default bound is PS_ENGINE_TIMEOUT_MS", async () => {
    const configDir = scratch();
    kept(configDir, "box");
    const out: string[] = [];
    const err: string[] = [];
    const engine = engines(() => new Promise<never>(() => {}));
    await psSessionsCommand({}, depsOf(configDir, out, err, { workloads: engine.workloads }));
    expect(PS_ENGINE_TIMEOUT_MS).toBe(1_500);
    expect(err).toEqual(["docker local: not reachable — no answer within 1.5s\n"]);
  }, 10_000);

  test("a `gone` workload is hidden (no row); two entries on one dead place → one note", async () => {
    const configDir = scratch();
    kept(configDir, "vanished");
    const out: string[] = [];
    const err: string[] = [];
    const gone = engines(async () => null);
    await psSessionsCommand({}, depsOf(configDir, out, err, { workloads: gone.workloads }));
    expect(gone.calls).toEqual(["vanished"]);
    expect(out.join("")).toBe(EMPTY);
    kept(configDir, "other", 120_000);
    out.length = 0;
    const dead = engines(async () => {
      throw new Error("connection refused");
    });
    await psSessionsCommand({}, depsOf(configDir, out, err, { workloads: dead.workloads }));
    expect(out.join("")).toMatch(/^NAME .*\nvanished .*\nother .*\n$/);
    expect(err).toEqual(["docker local: not reachable — connection refused\n"]);
  });

  test("engine notes come first, and a broken kept file is reported once", async () => {
    const configDir = scratch();
    kept(configDir, "box");
    writeFileSync(join(keptDir(configDir), "broken.json"), "{not json");
    const err: string[] = [];
    const dead = engines(async () => {
      throw new Error("connection refused");
    });
    await psSessionsCommand({}, depsOf(configDir, [], err, { workloads: dead.workloads }));
    expect(err).toHaveLength(2);
    expect(err[0]).toBe("docker local: not reachable — connection refused\n");
    expect(err[1]).toStartWith("kept index: ");
  });

  test("`-q`, `-v`, `--sessions`, `--daemons` never ask an engine", async () => {
    // Mutation: gather the workloads for every view → `calls` is not empty.
    const configDir = scratch();
    record(configDir, 503, 6558);
    kept(configDir, "box");
    const engine = engines(async () => running);
    const daemon = slowDaemon([entry()], 0);
    const text = async (options: Parameters<typeof psSessionsCommand>[0]) => {
      const out: string[] = [];
      const deps = depsOf(configDir, out, [], { dial: daemon.dial, workloads: engine.workloads });
      expect(await psSessionsCommand(options, deps)).toBe(0);
      return out.join("");
    };
    expect(await text({ quiet: true })).toBe("beef01\n");
    expect(await text({ verbose: true })).toContain(
      "pid 503 · /work\n  name      —\n  port      6558",
    );
    expect(await text({ only: "sessions" })).toMatch(/^ID +WHAT .*\nbeef01 .*\n$/);
    expect(await text({ only: "sessions", quiet: true })).toBe("beef01\n");
    expect(await text({ only: "daemons" })).toMatch(
      /^NAME +ENGINE .*\nwork +daemon +\/work +relay \? +1\n$/,
    );
    expect(await text({ only: "daemons", quiet: true })).toBe("503\n");
    expect(await text({ only: "daemons", verbose: true })).toStartWith("pid 503 · /work\n");
    expect(engine.calls).toEqual([]);
    // `--sessions` and `-q` still ask the daemons: they hold the sessions.
    expect(daemon.seen.filter((m) => m === "session/list")).toHaveLength(7);
  });
});

describe("`ps` gathers the tty and the paired names (T7)", () => {
  const TUI = "6d821d00-0000-4000-8000-000000000003";
  /**
   * The terminal's pid: the runner's OWN, because presence prunes a holder the
   * real process table says is gone (`holderAlive` → `process.kill(pid, 0)`)
   * whatever `procOf` is injected. A made-up pid would be dropped from the
   * listing on any machine that number is free on.
   */
  const TUI_PID = process.pid;

  /** `ps` over a live terminal and a paired local daemon on /work. */
  async function ps(
    over: Partial<PsDeps>,
    options: Parameters<typeof psSessionsCommand>[0] = {},
  ): Promise<string> {
    const configDir = scratch();
    writeFileSync(
      join(configDir, "daemons", "503.json"),
      JSON.stringify({
        v: 1,
        pid: 503,
        host: "127.0.0.1",
        port: 6560,
        tls: false,
        cwd: CWD,
        startedAt: Date.now() - 1000,
        serveId: "SERVE1",
      }),
    );
    createRecord(
      configDir,
      {
        id: "ab".repeat(16),
        computer: "workstation",
        computerKey: Buffer.alloc(32, 7).toString("base64url"),
        computerPqId: Buffer.alloc(32, 8).toString("base64url"),
        deviceId: "0123456789abcdef",
        addresses: ["wss://relay.example/d/SERVE1/e2e"],
        keyStore: "file",
      },
      "blog",
    );
    const procOf: ProcOf = (pid) => (pid === TUI_PID ? { state: "S", start: "1" } : undefined);
    trackPresence({
      configDir,
      cwd: CWD,
      place: { kind: "local" },
      pid: TUI_PID,
      start: "1",
      procOf,
      sessionId: TUI,
    });
    const out: string[] = [];
    const deps = depsOf(configDir, out, [], {
      procOf,
      dial: slowDaemon([entry()], 0).dial,
      ...over,
    });
    expect(await psSessionsCommand(options, deps)).toBe(0);
    return out.join("");
  }

  test("SESSIONS shows the tty of the presence pids; the daemon shows its paired name", async () => {
    // Mutation: gather no `ttys` / no `computers` → `pid` alone / NAME `—`.
    const asked: number[][] = [];
    const text = await ps({
      ttysOf: (pids) => {
        asked.push([...pids]);
        return new Map([[TUI_PID, "ttys007"]]);
      },
    });
    expect(asked).toEqual([[TUI_PID]]);
    expect(text).toMatch(/\n6d821d +tui +\/work +idle now +1 · ttys007\n/);
    expect(text).toMatch(/\nblog +daemon +\/work +relay off +1\n/);
    expect(text).toEndWith("\nopen: tentacle attach blog\n");
  });

  test("a tty read that throws is `pid N`, never a failed listing", async () => {
    // Mutation: drop the try around `ttysOf` → the command rejects.
    const text = await ps({
      ttysOf: () => {
        throw new Error("no ps here");
      },
    });
    expect(text).toContain(`1 · pid ${TUI_PID}`);
  });

  test("`--sessions -q`: the daemon's, then the terminal's short ids", async () => {
    expect(await ps({}, { only: "sessions", quiet: true })).toBe("beef01\n6d821d\n");
  });

  test("the default tty read never throws: no pids, or a pid that is nobody's", () => {
    expect(ttysOfPids([])).toEqual(new Map());
    expect(ttysOfPids([2_147_483_000]).size).toBe(0);
  });
});
