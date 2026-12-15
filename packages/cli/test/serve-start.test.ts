/**
 * RA4 docs/feat/remote-access-ra4.md — `ensureDaemon`: a hop that finds no
 * `tentacle daemon` for this folder starts one (detached, on the daemon-only
 * state dir's log), waits for its RECORD (the readiness signal: it is written
 * after the server listens, `serve.ts:1278-1290`), and hands the hop a
 * `DaemonPick` to dial — or one honest refusal. Nothing here is real except in
 * (g), which spawns a stand-in through the real `spawnDaemonProcess`.
 *
 * Every test names the mutation that must turn it red (AGENTS §9).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DAEMONS_DIR, type DaemonRecord } from "@tentacle/daemon";
import type { TentacleConfig } from "../src/config.ts";
import { DAEMON_TLS_REFUSAL } from "../src/serve-pick.ts";
import {
  AUTO_START_NO_PROGRESS_MS,
  type DaemonChild,
  type EnsureDaemonDeps,
  type SpawnDaemonInput,
  ensureDaemon,
  spawnDaemonProcess,
  startProgressLine,
} from "../src/serve-start.ts";

let root: string;
let config: TentacleConfig;
const cwd = "/work/project";

function configOf(over: Partial<TentacleConfig> = {}): TentacleConfig {
  return {
    cwd,
    configDir: join(root, "config"),
    model: "qwen3",
    ...over,
  } as unknown as TentacleConfig;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "serve-start-"));
  config = configOf();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const RECORD: DaemonRecord = {
  pid: 7777,
  host: "127.0.0.1",
  port: 4100,
  tls: false,
  cwd,
  startedAt: 1_000,
};

/** A fake clock + `sleep`: the wait loop's product sleep is never taken here. */
function clock(): { deps: Pick<EnsureDaemonDeps, "now" | "sleep">; sleeps: () => number } {
  let t = 0;
  let sleeps = 0;
  return {
    deps: {
      now: () => t,
      sleep: async (ms: number) => {
        sleeps += 1;
        t += ms;
      },
    },
    sleeps: () => sleeps,
  };
}

function childOf(pid: number, over: Partial<DaemonChild> = {}): DaemonChild {
  return { pid, exited: () => false, kill: () => {}, ...over };
}

/** The spawn seam: records what it was asked, returns `child`. */
function spawner(child: DaemonChild): {
  spawn: (input: SpawnDaemonInput) => DaemonChild;
  seen: SpawnDaemonInput[];
  kills: () => number;
} {
  const seen: SpawnDaemonInput[] = [];
  let killed = 0;
  const counting: DaemonChild = {
    ...child,
    kill: () => {
      killed += 1;
      child.kill();
    },
  };
  return {
    spawn: (input) => {
      seen.push(input);
      return counting;
    },
    seen,
    kills: () => killed,
  };
}

/** A records seam answering `answers` in order, then repeating the last one. */
function recordsOf(
  ...answers: (readonly DaemonRecord[])[]
): () => Promise<readonly DaemonRecord[]> {
  let i = 0;
  return async () => {
    const answer = answers[Math.min(i, answers.length - 1)] ?? [];
    i += 1;
    return answer;
  };
}

describe("RA4 auto-start finds or starts the project's daemon", () => {
  test("(a) no record twice, then one → started; the argv, the env, and no secret in argv", async () => {
    // Mutation: drop `--port 0` (or pass the token through argv) → the assertions.
    const c = clock();
    const s = spawner(childOf(4242));
    config = configOf({ profile: "work" });
    const result = await ensureDaemon(
      { config },
      {
        ...c.deps,
        records: recordsOf([], [], [RECORD]),
        spawn: s.spawn,
        command: () => ["/opt/tentacle/bin/tentacle"],
        env: { TENTACLE_API_KEY: "sk-a-secret-value" },
        alive: () => true,
      },
    );
    expect(result.kind).toBe("started");
    expect(result.kind === "started" ? result.pid : 0).toBe(RECORD.pid);
    expect(result.kind === "started" ? result.pick.url : "").toBe("ws://127.0.0.1:4100");
    // Exactly ONE spawn, with the daemon's own argv: loopback, an ephemeral
    // port, and the profile/model this laptop runs — never a secret (§7).
    expect(s.seen.length).toBe(1);
    const argv = s.seen[0]?.argv ?? [];
    expect(argv).toEqual([
      "/opt/tentacle/bin/tentacle",
      "daemon",
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--profile",
      "work",
      "--model",
      "qwen3",
    ]);
    expect(argv.some((arg) => arg.includes("sk-a-secret"))).toBe(false);
    // The record must land where THIS laptop reads it (the config dir it knows).
    expect(s.seen[0]?.env.TENTACLE_CONFIG_DIR).toBe(config.configDir);
    // The log lives in the DAEMON-ONLY state dir (OD5), never the session store.
    const logPath = s.seen[0]?.logPath ?? "";
    expect(logPath.startsWith(join(config.configDir, "daemon"))).toBe(true);
    expect(logPath.endsWith("daemon.log")).toBe(true);
    expect(c.sleeps()).toBe(2);
    expect(s.kills()).toBe(0);
  }, 20_000);

  test("(b) never ready → our own child is stopped, once, with the log's tail", async () => {
    // Mutation: no kill at the deadline (or a kill counted twice) → this fails.
    const c = clock();
    const s = spawner(childOf(4242));
    // The tail is read from the log OUR spawn was given: written here, so the
    // test needs no knowledge of the state dir's layout.
    const spawn = (input: SpawnDaemonInput): DaemonChild => {
      mkdirSync(dirname(input.logPath), { recursive: true });
      writeFileSync(input.logPath, "loading config\nbinding 127.0.0.1:0\n");
      return s.spawn(input);
    };
    const result = await ensureDaemon(
      { config },
      {
        ...c.deps,
        records: recordsOf([]),
        spawn,
        command: () => ["/opt/tentacle"],
        noProgressMs: 1_000,
        pollMs: 100,
      },
    );
    expect(s.kills()).toBe(1);
    expect(result.kind).toBe("failed");
    const notice = result.kind === "failed" ? result.notice : "";
    expect(notice).toContain("did not become ready — no progress for 1 s — stopped it");
    expect(notice).toContain("log:");
    // The tail is the reason a person can act on, through `untrustedText`.
    expect(notice).toContain("binding 127.0.0.1:0");
  });

  test("(b′) a child that already exited at the deadline is NOT stopped", async () => {
    // Mutation: kill unconditionally at the deadline → a pid we do not own dies.
    const c = clock();
    const s = spawner(childOf(4242, { exited: () => true }));
    const result = await ensureDaemon(
      { config },
      {
        ...c.deps,
        records: recordsOf([]),
        spawn: s.spawn,
        command: () => ["/opt/tentacle"],
        // Another live daemon is starting, so we keep waiting to the deadline.
        lockHolder: () => 9999,
        alive: () => true,
        noProgressMs: 200,
        pollMs: 100,
      },
    );
    expect(s.kills()).toBe(0);
    expect(result.kind === "failed" ? result.notice : "").toContain("did not start");
  });

  test("(c) another TUI's daemon won: we wait for ITS record and never kill", async () => {
    // Mutation: accept only OUR child's pid (FM 3) → this row times out and fails.
    const c = clock();
    const s = spawner(childOf(4242, { exited: () => true }));
    const winner = { ...RECORD, pid: 9999, port: 4101 };
    const result = await ensureDaemon(
      { config },
      {
        ...c.deps,
        // Ours is gone from round one; the winner's record arrives on round three.
        records: recordsOf([], [], [winner]),
        spawn: s.spawn,
        command: () => ["/opt/tentacle"],
        lockHolder: () => 9999,
        alive: () => true,
      },
    );
    expect(result.kind).toBe("started");
    expect(result.kind === "started" ? result.pid : 0).toBe(9999);
    expect(result.kind === "started" ? result.pick.url : "").toBe("ws://127.0.0.1:4101");
    expect(s.kills()).toBe(0);
  });

  test("(d) our child exited and nobody holds the lock → failed at once, no sleep", async () => {
    // Mutation: keep polling a dead child (the 10 s wait a person cannot explain).
    const c = clock();
    const s = spawner(childOf(4242, { exited: () => true }));
    const result = await ensureDaemon(
      { config },
      {
        ...c.deps,
        records: recordsOf([]),
        spawn: s.spawn,
        command: () => ["/opt/tentacle"],
        lockHolder: () => undefined,
      },
    );
    expect(result.kind).toBe("failed");
    expect(c.sleeps()).toBe(0);
    expect(s.kills()).toBe(0);
  });

  test("(e) TENTACLE_REMOTE_TOKEN set → started; the child inherits it, argv does not", async () => {
    // OD2 reversed (docs/fix/remote-control-start.md): the daemon resolves the
    // token from its environment (`daemon` → `resolveToken`), and the hop's dial
    // presents the same one — so a start is allowed, through env, never argv.
    // Mutation: strip the token from the child's env, or put it in argv → red.
    const c = clock();
    const s = spawner(childOf(4242));
    const result = await ensureDaemon(
      { config },
      {
        ...c.deps,
        records: recordsOf([], [RECORD]),
        spawn: s.spawn,
        command: () => ["/opt/tentacle"],
        env: { TENTACLE_REMOTE_TOKEN: "t0ken" },
        alive: () => true,
      },
    );
    expect(result.kind).toBe("started");
    expect(s.seen.length).toBe(1);
    expect(s.seen[0]?.env.TENTACLE_REMOTE_TOKEN).toBe("t0ken");
    expect((s.seen[0]?.argv ?? []).some((arg) => arg.includes("t0ken"))).toBe(false);
  });

  test("(d) a slow start that keeps logging is waited past 10 s, with a progress line", async () => {
    // OD4 reversed: a cold daemon reloads sessions and builds the MCP hub before
    // it listens, so the wait follows PROGRESS (log growth), not a deadline from
    // spawn. Mutation: reset `lastProgressAt` only at spawn (or keep the old 10 s
    // absolute deadline) → this start is killed and fails.
    const c = clock();
    const now = c.deps.now ?? (() => 0);
    const s = spawner(childOf(4242));
    const statuses: string[] = [];
    const result = await ensureDaemon(
      { config, status: (line) => statuses.push(line) },
      {
        ...c.deps,
        // Its record only after 25 s of (fake) work. A log line every 5 s.
        records: async () => (now() >= 25_000 ? [RECORD] : []),
        logSize: () => Math.floor(now() / 5_000) * 100,
        spawn: s.spawn,
        command: () => ["/opt/tentacle"],
        noProgressMs: 10_000,
        pollMs: 100,
        alive: () => true,
      },
    );
    expect(result.kind).toBe("started");
    expect(s.kills()).toBe(0);
    expect(statuses.some((line) => /starting it \(\d+ s/.test(line))).toBe(true);
  });

  test("(e′) 999 ms is still waiting: the record is taken", async () => {
    // The boundary of the limit (only a no-progress window ends the wait).
    const c = clock();
    const now = c.deps.now ?? (() => 0);
    const s = spawner(childOf(4242));
    const result = await ensureDaemon(
      { config },
      {
        ...c.deps,
        records: async () => (now() >= 999 ? [RECORD] : []),
        spawn: s.spawn,
        command: () => ["/opt/tentacle"],
        noProgressMs: 1_000,
        pollMs: 1,
        alive: () => true,
      },
    );
    expect(result.kind).toBe("started");
  });

  test("(f) a live daemon this hop must not dial → refused, and ours is not killed", async () => {
    // Mutation: dial it anyway (or start a second daemon beside it) → a trust
    // decision the owner did not make (D8).
    const c = clock();
    const s = spawner(childOf(4242));
    const result = await ensureDaemon(
      { config },
      {
        ...c.deps,
        records: recordsOf([{ ...RECORD, tls: true }]),
        spawn: s.spawn,
        command: () => ["/opt/tentacle"],
        alive: () => true,
      },
    );
    expect(result.kind).toBe("failed");
    expect(result.kind === "failed" ? result.notice : "").toBe(`not moved: ${DAEMON_TLS_REFUSAL}`);
    // Ours lost the store lock and exits on its own: stopping it is not our call.
    expect(s.kills()).toBe(0);
  });

  test("(f) the no-progress constant is the 60 s the notice says", () => {
    expect(AUTO_START_NO_PROGRESS_MS).toBe(60_000);
  });
});

describe("startProgressLine (pure): the hop's one status line", () => {
  test("rounds elapsed seconds and appends the log's own words", () => {
    // Mutation: floor instead of round, or no detail → red.
    expect(startProgressLine(12_400, "reloading 40 sessions")).toBe(
      "moving to the daemon — starting it (12 s · reloading 40 sessions)",
    );
    expect(startProgressLine(0)).toBe("moving to the daemon — starting it (0 s)");
    expect(startProgressLine(12_600)).toBe("moving to the daemon — starting it (13 s)");
  });

  test("a control character is stripped and a long line is cut to 60", () => {
    // Mutation: interpolate the log line raw → a control sequence reaches the
    // status row (AGENTS §7).
    expect(startProgressLine(1_000, "a\u0007b\u001b[31m")).toBe(
      "moving to the daemon — starting it (1 s · a b [31m)",
    );
    const long = startProgressLine(1_000, "x".repeat(200));
    const detail = long.slice(long.indexOf("· ") + 2, -1);
    expect(detail.length).toBe(60);
    expect(detail.endsWith("…")).toBe(true);
  });
});

describe("feat/tui-detach D2: a detach's start is LOCAL-ONLY (`--no-relay`)", () => {
  test("(h) `relay: false` adds `--no-relay`; the default (`/remote-control`) does not", async () => {
    // Mutation: `ensureDaemon` ignoring `relay` → the detach's daemon comes up
    // with its relay on, reachable from a phone, which the owner did not ask for.
    const argvOf = async (relay: boolean | undefined): Promise<readonly string[]> => {
      const s = spawner(childOf(4242));
      await ensureDaemon(
        { config, ...(relay === undefined ? {} : { relay }) },
        {
          ...clock().deps,
          records: recordsOf([], [RECORD]),
          spawn: s.spawn,
          command: () => ["/opt/tentacle"],
          env: {},
          alive: () => true,
        },
      );
      return s.seen[0]?.argv ?? [];
    };
    expect(await argvOf(false)).toEqual([
      "/opt/tentacle",
      "daemon",
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--model",
      "qwen3",
      "--no-relay",
    ]);
    expect(await argvOf(true)).not.toContain("--no-relay");
    expect(await argvOf(undefined)).not.toContain("--no-relay");
  });

  test("the daemon is started on the ALIAS, not the server id (model-providers D4)", async () => {
    // Mutation: pass `config.model` → the id would go to the main provider.
    const providers = {
      home: { name: "home" },
    } as unknown as (typeof config)["providers"];
    expect(await modelArg({ ...config, mainEntry: "fast", providers })).toBe("fast");
  });

  test("an OLD-shape `--model <entry>` start passes the id: the daemon refuses an entry name", async () => {
    // Review round 1, 3: `withMainEntry` sets `mainEntry` in an old file too.
    expect(await modelArg({ ...config, mainEntry: "fast", providers: {} })).toBe("qwen3");
  });

  test("TENTACLE_MODEL=<alias> with a limit variable: no --model, the daemon reads the same env (review round 2)", async () => {
    // The label is the server id there (the run is not quite the alias), and
    // `--model <alias>` would clear the limit variables. Mutation: always pass
    // the label → the id goes to the main provider (another server).
    const providers = {
      home: { name: "home" },
    } as unknown as (typeof config)["providers"];
    const started = {
      ...config,
      model: "qwen-id",
      providers,
      models: { qwen: { model: "qwen-id" } },
    } as unknown as typeof config;
    const env = { TENTACLE_MODEL: "qwen", TENTACLE_CONTEXT_WINDOW: "32000" };
    expect(await modelArg(started, env)).toBeUndefined();
    // Another id than the alias's: the id is passed as before.
    expect(await modelArg({ ...started, model: "other" }, env)).toBe("other");
  });

  test("an UNKNOWN model of a new-shape file still names its provider; an old-shape empty one passes nothing (S3-A A1)", async () => {
    // Mutation: put `&& config.model !== ""` back → the daemon starts on the
    // file's main (cloud) model after `tentacle --model home`.
    const providers = {
      home: { name: "home" },
    } as unknown as (typeof config)["providers"];
    const unknown = {
      ...config,
      model: "",
      providers,
      models: {},
      mainProvider: "home",
    } as unknown as typeof config;
    expect(await modelArg(unknown)).toBe("home");
    // Known after the server answered: still the NAME, never the discovered id.
    expect(
      await modelArg({
        ...unknown,
        model: "llama3",
        namedProvider: "home",
        namedByFlag: true,
      } as typeof config),
    ).toBe("home");
    // A file/profile/env choice: nothing; the daemon reads the same (round 2).
    expect(
      await modelArg({ ...unknown, model: "llama3", namedProvider: "home" } as typeof config),
    ).toBeUndefined();
    // `TENTACLE_MODEL` exported: the NAME still goes (`--model` beats the env on
    // the daemon as on the run; review round 1, finding 1).
    expect(await modelArg(unknown, { TENTACLE_MODEL: "my-id" })).toBe("home");
    // An old-shape file with an empty model: no flag, as before.
    expect(await modelArg({ ...config, model: "", providers: {} })).toBeUndefined();
  });

  async function modelArg(
    started: typeof config,
    env: Record<string, string> = {},
  ): Promise<string | undefined> {
    const s = spawner(childOf(4242));
    await ensureDaemon(
      { config: started },
      {
        ...clock().deps,
        records: recordsOf([], [RECORD]),
        spawn: s.spawn,
        command: () => ["/opt/tentacle"],
        env,
        alive: () => true,
      },
    );
    const argv = s.seen[0]?.argv ?? [];
    return argv.includes("--model") ? argv[argv.indexOf("--model") + 1] : undefined;
  }

  // The "an already running daemon is reused as it is" half of D2 is NOT this
  // function's: `ensureDaemon` is only reached when `daemonTarget`'s own
  // `pickDaemon` answered `none` (`hop-targets.ts`), so the rule is asserted
  // there (`session-hop-targets.test.ts`, T3).
});

describe("RA4 the real spawn: detached, the log gets the daemon's stderr, the record is found", () => {
  test("(g) a `bun -e` stand-in daemon, through `spawnDaemonProcess`", async () => {
    // Mutation: stdio `inherit`, or a relative log path, or a missing mkdir →
    // nothing lands in the log and no record is ever found (Ink's screen would
    // be corrupted, AGENTS §7).
    const dir = join(root, "config");
    const script = `
      const { mkdirSync, writeFileSync } = require("node:fs");
      const { join } = require("node:path");
      process.stderr.write("stand-in daemon ready\\n");
      const dir = ${JSON.stringify(join(dir, DAEMONS_DIR))};
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, process.pid + ".json"), JSON.stringify({
        v: 1, pid: process.pid, host: "127.0.0.1", port: 4107, tls: false,
        cwd: ${JSON.stringify(root)}, startedAt: Date.now(),
      }));
      // Self-destruct, so a leaked stand-in cannot outlive the suite.
      setTimeout(() => process.exit(0), 20_000);
      setInterval(() => {}, 1_000);
    `;
    const real = configOf({ cwd: root, configDir: dir, model: "", profile: undefined });
    const result = await ensureDaemon(
      { config: real },
      {
        command: () => [process.execPath, "-e", script],
        noProgressMs: 15_000, // 8 s was not enough under the coverage run + load (release 0.13.0, 04/12)
        pollMs: 50,
      },
    );
    const pid = result.kind === "started" ? result.pid : 0;
    try {
      expect(result.kind).toBe("started");
      expect(pid).toBeGreaterThan(0);
      const logPath = result.kind === "started" ? result.logPath : "";
      expect(existsSync(logPath)).toBe(true);
      expect(readFileSync(logPath, "utf8")).toContain("stand-in daemon ready");
    } finally {
      if (pid > 0) {
        process.kill(pid, "SIGKILL");
      }
    }
  }, 20_000);

  test("a log that cannot be opened is one honest refusal, and nothing spawns", () => {
    // Mutation: spawn with `stdio: inherit` when the fd fails → the daemon's
    // stderr lands on Ink's screen (AGENTS §7).
    // A FILE where the log's directory should be: `mkdirSync` cannot win.
    writeFileSync(join(root, "not-a-dir"), "x");
    expect(() =>
      spawnDaemonProcess({
        argv: ["/opt/tentacle", "daemon"],
        cwd,
        env: {},
        logPath: join(root, "not-a-dir", "daemon.log"),
      }),
    ).toThrow(/cannot open .*daemon\.log/);
  });
});
