/**
 * The e2e gate's remote half (docs/feat/e2e-remote-host.md): the pure decisions,
 * and the remote shell scripts run in a REAL local `sh`. No network, no ssh.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import {
  INIT_SCRIPT,
  LOCK_SCRIPT,
  RUN_SCRIPT,
  type RemoteConfig,
  flowTimeoutOf,
  gitSshCommand,
  lockOwner,
  parseRemote,
  preflightArgs,
  pushArgv,
  rebaseResults,
  remoteAppDir,
  remoteChildCode,
  remoteCommand,
  remoteShardOf,
  rsyncArgv,
  shardRunArgs,
  shellQuote,
  sshArgv,
  sshOptions,
} from "../e2e/remote-plan.ts";
import { fetchShard, snapshotCommit } from "../e2e/remote.ts";

const temps: string[] = [];
const procs: ChildProcess[] = [];

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "e2e-remote-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const proc of procs.splice(0)) {
    proc.kill("SIGKILL");
  }
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

// These tests spawn real `sh` and `bun` processes. Under load (a parallel gate
// next to an iOS e2e run, coverage instrumentation, an endpoint scanner on every
// spawn) one spawn can take seconds: on 01/12 a 4 s wait failed three merges and
// a release. Every wait below polls the very condition, so a generous deadline
// costs nothing when it passes and only bounds a real hang.
setDefaultTimeout(60_000);

/** Poll a condition, throwing after a timeout (never a fixed sleep). */
async function until(what: string, condition: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await Bun.sleep(10);
  }
}

/** A script in a real `sh`, stdin piped and left open. */
function sh(script: string, args: readonly string[], env: Record<string, string>, shell = "sh") {
  const proc = spawn(shell, ["-c", script, "sh", ...args], {
    env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });
  procs.push(proc);
  const state = { out: "", code: undefined as number | null | undefined };
  proc.stdout?.on("data", (chunk) => {
    state.out += String(chunk);
  });
  proc.stderr?.on("data", (chunk) => {
    state.out += String(chunk);
  });
  // `close`, not `exit`: the output pipes must end too, as an ssh session's do.
  proc.on("close", (code) => {
    state.code = code;
  });
  return { proc, state };
}

const HOST = "me@mac.local";
const LOCAL = ["--udid", "AAAA-1111"];
const ENV = { E2E_REMOTE_HOST: HOST, E2E_REMOTE_SIM_UDID: "BBBB-2222" };
const CONFIG: RemoteConfig = {
  host: HOST,
  udids: ["BBBB-2222"],
  sshKey: "/home/u/.ssh/key",
  dir: "tentacle-e2e",
  slowdown: 1,
};

describe("parseRemote", () => {
  test("no host means no remote, whatever else is set", () => {
    const env = { E2E_REMOTE_SIM_UDID: "B", E2E_REMOTE_DIR: "/bad", E2E_REMOTE_SLOWDOWN: "x" };
    expect(parseRemote(LOCAL, env, "/home/u")).toBeUndefined();
  });

  test("defaults", () => {
    expect(parseRemote(LOCAL, ENV, "/home/u")).toEqual({
      host: HOST,
      udids: ["BBBB-2222"],
      dir: "tentacle-e2e",
      slowdown: 1,
    });
  });

  test("a flag beats the env; the key's ~/ is expanded", () => {
    const argv = [...LOCAL, "--remote-host", "a@b", "--remote-udid", "C1,D2"];
    const env = {
      ...ENV,
      E2E_REMOTE_SSH_KEY: "~/.ssh/k",
      E2E_REMOTE_DIR: "x/y",
      E2E_REMOTE_SLOWDOWN: "1.5",
    };
    expect(parseRemote(argv, env, "/home/u")).toEqual({
      host: "a@b",
      udids: ["C1", "D2"],
      sshKey: join("/home/u", ".ssh/k"),
      dir: "x/y",
      slowdown: 1.5,
    });
  });

  test("the local udids may come from E2E_SIM_UDID", () => {
    expect(parseRemote([], { ...ENV, E2E_SIM_UDID: "AAAA" }, "/h")?.host).toBe(HOST);
  });

  test("a shard child never gets a remote (it inherits the env)", () => {
    expect(parseRemote([...LOCAL, "--shard-of", "/p/1"], ENV, "/h")).toBeUndefined();
  });

  const bad: [string, string[], Record<string, string>, string][] = [
    ["--remote-udid without a host", [...LOCAL, "--remote-udid", "B"], {}, "needs a remote host"],
    ["a host without a udid", LOCAL, { E2E_REMOTE_HOST: HOST }, "needs a remote simulator"],
    ["--remote-host without a value", [...LOCAL, "--remote-host"], ENV, "needs a value"],
    ["--remote-udid without a value", [...LOCAL, "--remote-udid"], ENV, "needs a value"],
    ["--hold", [...LOCAL, "--hold"], ENV, "--hold"],
    ["E2E_HOLD", LOCAL, { ...ENV, E2E_HOLD: "1" }, "--hold"],
    ["no local udid", [], ENV, "local simulator"],
    ["a udid in both lists", ["--udid", "BBBB-2222"], ENV, "same label"],
    ["two with one label", ["--udid", "BBBB2222-9"], ENV, "same label"],
    ["a host starting with -", LOCAL, { ...ENV, E2E_REMOTE_HOST: "-oProxy=x" }, "host"],
    ["a host with a space", LOCAL, { ...ENV, E2E_REMOTE_HOST: "a b" }, "host"],
    ["a host with ;", LOCAL, { ...ENV, E2E_REMOTE_HOST: "a@b;id" }, "host"],
    ["a udid with $", LOCAL, { ...ENV, E2E_REMOTE_SIM_UDID: "$(id)" }, "udid"],
    ["a udid starting with -", LOCAL, { ...ENV, E2E_REMOTE_SIM_UDID: "-x" }, "udid"],
    ["an absolute dir", LOCAL, { ...ENV, E2E_REMOTE_DIR: "/etc" }, "E2E_REMOTE_DIR"],
    ["a dir with ..", LOCAL, { ...ENV, E2E_REMOTE_DIR: "a/../.." }, "E2E_REMOTE_DIR"],
    ["the home dir itself", LOCAL, { ...ENV, E2E_REMOTE_DIR: "." }, "E2E_REMOTE_DIR"],
    ["a dir with a space", LOCAL, { ...ENV, E2E_REMOTE_DIR: "a b" }, "E2E_REMOTE_DIR"],
    ["a key with a space", LOCAL, { ...ENV, E2E_REMOTE_SSH_KEY: "/a b" }, "E2E_REMOTE_SSH_KEY"],
    ["slowdown 0", LOCAL, { ...ENV, E2E_REMOTE_SLOWDOWN: "0" }, "E2E_REMOTE_SLOWDOWN"],
    ["slowdown text", LOCAL, { ...ENV, E2E_REMOTE_SLOWDOWN: "x" }, "E2E_REMOTE_SLOWDOWN"],
  ];
  for (const [name, argv, env, message] of bad) {
    test(`refuses ${name}`, () => {
      expect(() => parseRemote(argv, env, "/home/u")).toThrow(message);
    });
  }
});

describe("argv and paths", () => {
  posixOnly("bin")("shellQuote round-trips through a real sh", () => {
    for (const value of ["a b", "it's", '"q"', "$HOME `id`", "a;b|c&d", "", "-n", "x\ny"]) {
      const out = spawnSync("sh", ["-c", `printf %s ${shellQuote(value)}`]);
      expect(out.stdout.toString()).toBe(value);
    }
  });

  posixOnly("bin")("remoteCommand hands the script and its args over intact", () => {
    const command = remoteCommand('printf "[%s]" "$@"', ["a b", "$x;"]);
    expect(spawnSync("sh", ["-c", command]).stdout.toString()).toBe("[a b][$x;]");
  });

  test("ssh options, with and without a key", () => {
    const base = [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=4",
    ];
    expect(sshOptions({ ...CONFIG, sshKey: undefined })).toEqual(base);
    expect(sshOptions(CONFIG)).toEqual([
      ...base,
      "-i",
      "/home/u/.ssh/key",
      "-o",
      "IdentitiesOnly=yes",
    ]);
    expect(sshArgv(CONFIG, "echo", ["a"])).toEqual([
      "ssh",
      ...sshOptions(CONFIG),
      HOST,
      remoteCommand("echo", ["a"]),
    ]);
  });

  test("push and rsync use the same ssh options", () => {
    expect(pushArgv(CONFIG, "abc")).toEqual([
      "git",
      "push",
      "-f",
      `${HOST}:tentacle-e2e`,
      "abc:refs/e2e/snapshot",
    ]);
    expect(gitSshCommand(CONFIG)).toContain("'BatchMode=yes'");
    expect(gitSshCommand(CONFIG)).toContain("'/home/u/.ssh/key'");
    expect(rsyncArgv(CONFIG, "/a/", `${HOST}:/b/`, ["--delete"])).toEqual([
      "rsync",
      "-a",
      "--delete",
      "-e",
      ["ssh", ...sshOptions(CONFIG)].join(" "),
      "/a/",
      `${HOST}:/b/`,
    ]);
  });

  test("a shard's argv has absolute paths, --prebuilt and the timeout", () => {
    const args = shardRunArgs({
      dir: "/Users/r/tentacle-e2e",
      udid: "B",
      app: remoteAppDir("/Users/r/tentacle-e2e"),
      flows: ["01-shell", "02-x"],
      runId: 7,
      flowTimeoutS: 600,
    });
    expect(args).toEqual([
      "/Users/r/tentacle-e2e",
      "--udid",
      "B",
      "--app",
      "/Users/r/tentacle-e2e/.tentacle/tmp/e2e-remote/tentacle.app",
      "--only",
      "01-shell,02-x",
      "--shard-of",
      "/Users/r/tentacle-e2e/.tentacle/tmp/e2e-mobile/7",
      "--prebuilt",
      "--flow-timeout",
      "600",
    ]);
    expect(remoteShardOf("/d", 7)).toBe("/d/.tentacle/tmp/e2e-mobile/7");
  });

  test("the preflight argv", () => {
    expect(preflightArgs("/d", ["A", "B"], 26)).toEqual([
      "/d",
      "--preflight-only",
      "--prebuilt",
      "--udid",
      "A,B",
      "--ios",
      "26",
    ]);
  });

  test("the flow timeout: the flag, else the env (it does not cross ssh)", () => {
    expect(flowTimeoutOf(5, { E2E_FLOW_TIMEOUT_S: "9" })).toBe(5);
    expect(flowTimeoutOf(undefined, { E2E_FLOW_TIMEOUT_S: "9" })).toBe(9);
    expect(flowTimeoutOf(undefined, {})).toBeUndefined();
    expect(flowTimeoutOf(undefined, { E2E_FLOW_TIMEOUT_S: "x" })).toBeUndefined();
  });

  test("rebaseResults moves outDir under the local dir, only under the prefix", () => {
    const row = { status: "fail", seconds: 1, attempts: 1, tags: [] } as const;
    const rows = rebaseResults(
      [
        { ...row, name: "a", outDir: "/r/sim-B/a" },
        { ...row, name: "b", outDir: "/r/sim-BB/b" },
        { ...row, name: "c" },
      ],
      "/r/sim-B",
      "/l/sim-B",
    );
    expect(rows.map((r) => r.outDir)).toEqual(["/l/sim-B/a", "/r/sim-BB/b", undefined]);
  });

  test("remoteChildCode: a lost connection is a red, a failed fetch is never green", () => {
    expect(remoteChildCode(255, true)).toBe(1);
    expect(remoteChildCode(255, false)).toBe(1);
    expect(remoteChildCode(0, true)).toBe(0);
    expect(remoteChildCode(0, false)).toBe(1);
    expect(remoteChildCode(2, false)).toBe(2);
    expect(remoteChildCode(65, true)).toBe(65);
    expect(remoteChildCode(null, true)).toBeNull();
  });
});

describe("the lock script (real sh, temp HOME)", () => {
  const owner = lockOwner({ hostname: "m4", pid: 42, runId: 7, at: new Date(0) });

  posixOnly("bin")("one holder at a time; closing stdin releases it", async () => {
    const home = temp();
    const lock = join(home, ".tentacle-e2e", "sim.lock");
    const first = sh(LOCK_SCRIPT, [owner], { HOME: home });
    await until("locked", () => first.state.out.includes("locked\n"));
    expect(readFileSync(join(lock, "owner"), "utf8")).toContain("host=m4 pid=42 run=7");

    const second = sh(LOCK_SCRIPT, ["host=other"], { HOME: home });
    await until("refusal", () => second.state.code !== undefined);
    expect(second.state.code).not.toBe(0);
    expect(second.state.out).toContain("busy: host=m4 pid=42 run=7");
    expect(second.state.out).not.toContain("locked\n");
    // The refused one must not have removed the holder's lock.
    expect(existsSync(lock)).toBe(true);

    first.proc.stdin?.end();
    await until("release", () => first.state.code !== undefined);
    expect(existsSync(lock)).toBe(false);

    const third = sh(LOCK_SCRIPT, [owner], { HOME: home });
    await until("locked again", () => third.state.out.includes("locked\n"));
    third.proc.kill("SIGTERM");
    await until("TERM", () => third.state.code !== undefined);
    expect(existsSync(lock)).toBe(false);
  });
});

describe("the run wrapper (real sh, fake run.ts)", () => {
  /**
   * A deadline for the CHILD to START, never a speed assertion: the wrapper
   * spawns `bun` itself, and on a loaded Mac (the serial gate ran beside an iOS
   * e2e suite) that start was measured past 4 s — all six tests below failed on
   * a 4 s poll while the wrapper was healthy. Generous on purpose: a real hang
   * still fails, just later.
   */
  const WAIT_MS = 30_000;
  const TEST_MS = 120_000;
  // `bash`: the remote is a Mac, whose `sh` is bash. Linux's dash has no job
  // control without a tty.
  const wrapper = (args: readonly string[], vars: Record<string, string>) =>
    sh(RUN_SCRIPT, args, vars, "bash");
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  /** A run with a `serve`-like child and NO signal handler: between attempts. */
  function repoWithChild(childScript: string, after = "await child.exited;"): string {
    const argv = JSON.stringify(["bash", "-c", childScript]);
    return fakeRepo(
      [`const child = Bun.spawn(${argv}, { stdio: ["ignore", "ignore", "ignore"] });`, after].join(
        "\n",
      ),
    );
  }
  async function childPid(dir: string, ms = WAIT_MS): Promise<number> {
    const file = join(dir, "pid");
    await until(
      "the child",
      () => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"),
      ms,
    );
    return Number(readFileSync(file, "utf8"));
  }
  /** The child must be gone; a failing test never leaves it behind either. */
  async function expectGone(pid: number): Promise<void> {
    try {
      await until("the child to die", () => !alive(pid), WAIT_MS);
    } finally {
      if (alive(pid)) {
        process.kill(pid, "SIGKILL");
      }
    }
  }
  function fakeRepo(body: string): string {
    const dir = temp();
    mkdirSync(join(dir, "apps", "mobile", "e2e"), { recursive: true });
    writeFileSync(join(dir, "apps", "mobile", "e2e", "run.ts"), body);
    return dir;
  }
  const env = () => ({ HOME: temp(), PATH: `${join(process.execPath, "..")}:/usr/bin:/bin` });

  posixOnly("bin")(
    "passes args and the exit code through, and ends while stdin is open",
    async () => {
      const dir = fakeRepo("console.log(process.argv.slice(2).join('|')); process.exit(7);");
      const run = wrapper([dir, "--udid", "a b"], env());
      await until("the exit", () => run.state.code !== undefined, WAIT_MS);
      expect(run.state.code).toBe(7);
      expect(run.state.out).toContain("--udid|a b");
    },
    TEST_MS,
  );

  posixOnly("bin")(
    "closing stdin TERMs the run",
    async () => {
      const dir = fakeRepo(
        [
          "import { writeFileSync } from 'node:fs';",
          "process.on('SIGTERM', () => { writeFileSync('termed', '1'); process.exit(143); });",
          "console.log('ready');",
          "setInterval(() => {}, 1000);",
          "setTimeout(() => process.exit(0), 20000);",
        ].join("\n"),
      );
      const run = wrapper([dir], env());
      await until("ready", () => run.state.out.includes("ready"), WAIT_MS);
      run.proc.stdin?.end();
      await until("the exit", () => run.state.code !== undefined, WAIT_MS);
      expect(run.state.code).toBe(143);
      expect(existsSync(join(dir, "termed"))).toBe(true);
    },
    TEST_MS,
  );

  posixOnly("bin")(
    "sources the host's env.sh",
    async () => {
      const dir = fakeRepo("console.log(`v=${process.env.FROM_HOST}`);");
      const base = env();
      mkdirSync(join(base.HOME, ".tentacle-e2e"));
      writeFileSync(join(base.HOME, ".tentacle-e2e", "env.sh"), "export FROM_HOST=yes\n");
      const run = wrapper([dir], base);
      await until("the exit", () => run.state.code !== undefined, WAIT_MS);
      expect(run.state.out).toContain("v=yes");
    },
    TEST_MS,
  );

  posixOnly("bin")(
    "closing stdin takes the run's children too, with no handler in the run",
    async () => {
      const dir = repoWithChild("echo $$ > pid; exec sleep 30");
      const run = wrapper([dir], env());
      const pid = await childPid(dir);
      run.proc.stdin?.end();
      await until("the exit", () => run.state.code !== undefined, WAIT_MS);
      expect(run.state.code).toBe(143);
      await expectGone(pid);
    },
    TEST_MS,
  );

  posixOnly("bin")(
    "a child that ignores TERM is KILLed before the wrapper ends",
    async () => {
      const dir = repoWithChild("trap '' TERM; echo $$ > pid; exec sleep 30");
      const run = wrapper([dir], env());
      const pid = await childPid(dir);
      run.proc.stdin?.end();
      await until("the exit", () => run.state.code !== undefined, WAIT_MS);
      await expectGone(pid);
    },
    TEST_MS,
  );

  posixOnly("bin")(
    "a run that dies by itself leaves no child behind; its code stands",
    async () => {
      const dir = repoWithChild(
        "echo $$ > pid; exec sleep 30",
        "while (!(await Bun.file('pid').text().catch(() => '')).endsWith('\\n')) await Bun.sleep(10); process.exit(5);",
      );
      const run = wrapper([dir], env());
      const pid = await childPid(dir);
      await until("the exit", () => run.state.code !== undefined, WAIT_MS);
      expect(run.state.code).toBe(5);
      await expectGone(pid);
    },
    TEST_MS,
  );
});

describe("the init script (real sh, temp HOME)", () => {
  const init = (home: string, dir: string) =>
    spawnSync("sh", ["-c", INIT_SCRIPT, "sh", dir], {
      env: { HOME: home, PATH: process.env.PATH ?? "" } as unknown as NodeJS.ProcessEnv,
    });

  posixOnly("bin")(
    "creates a marked checkout, prints its absolute path, and accepts it again",
    () => {
      const home = temp();
      const first = init(home, "tentacle-e2e");
      expect(first.status).toBe(0);
      expect(first.stdout.toString().trim().endsWith("/tentacle-e2e")).toBe(true);
      expect(first.stdout.toString().startsWith("/")).toBe(true);
      expect(existsSync(join(home, "tentacle-e2e", ".git", "tentacle-e2e"))).toBe(true);
      expect(init(home, "tentacle-e2e").status).toBe(0);
    },
  );

  posixOnly("bin")("refuses an existing dir without the marker, untouched", () => {
    const home = temp();
    mkdirSync(join(home, "tentacle"));
    writeFileSync(join(home, "tentacle", "mine"), "keep");
    const out = init(home, "tentacle");
    expect(out.status).not.toBe(0);
    expect(out.stderr.toString()).toContain("not a tentacle-e2e checkout");
    expect(existsSync(join(home, "tentacle", ".git"))).toBe(false);
    expect(readFileSync(join(home, "tentacle", "mine"), "utf8")).toBe("keep");
  });
});

describe("snapshotCommit (temp repo)", () => {
  test("is the dirty tree; the local index, HEAD and refs do not move", async () => {
    const repo = temp();
    const git = (...args: string[]) =>
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: repo,
      }).stdout.toString();
    git("init", "-q");
    writeFileSync(join(repo, ".gitignore"), "ignored\nscratch/\n");
    writeFileSync(join(repo, "modified"), "old");
    writeFileSync(join(repo, "deleted"), "bye");
    git("add", "-A");
    git("commit", "-qm", "base");
    writeFileSync(join(repo, "modified"), "new");
    writeFileSync(join(repo, "untracked"), "u");
    writeFileSync(join(repo, "ignored"), "i");
    rmSync(join(repo, "deleted"));
    mkdirSync(join(repo, "scratch"));
    const state = () => [
      git("rev-parse", "HEAD"),
      git("for-each-ref"),
      git("status", "--porcelain"),
      readFileSync(join(repo, ".git", "index")).toString("base64"),
    ];
    const head = git("rev-parse", "HEAD").trim();
    const before = state();
    const sha = await snapshotCommit(repo, join(repo, "scratch", "index"));
    expect(state()).toEqual(before);
    expect(git("ls-tree", "-r", "--name-only", sha).trim().split("\n")).toEqual([
      ".gitignore",
      "modified",
      "untracked",
    ]);
    expect(git("show", `${sha}:modified`)).toBe("new");
    expect(git("rev-parse", `${sha}^`).trim()).toBe(head);
  });
});

describe("fetchShard (fake ssh and rsync on PATH)", () => {
  /** What reached `ssh` when a shard whose child ended with `code` is fetched. */
  async function sshCalls(code: number | null, rsyncExit = 0) {
    const bin = temp();
    const log = join(bin, "ssh.log");
    writeFileSync(join(bin, "ssh"), `#!/bin/sh\necho "$@" >> '${log}'\n`, { mode: 0o755 });
    writeFileSync(join(bin, "rsync"), `#!/bin/sh\nexit ${rsyncExit}\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const fetched = await fetchShard(CONFIG, "/r/run/shard", join(temp(), "shard"), code);
      return { fetched, ssh: existsSync(log) ? readFileSync(log, "utf8") : "" };
    } finally {
      process.env.PATH = path;
    }
  }

  posixOnly("bin")("a child that ended normally: the remote dir is removed", async () => {
    for (const code of [0, 1, 2]) {
      const got = await sshCalls(code);
      expect(got.fetched).toBe(true);
      expect(got.ssh).toContain("rm -rf");
      expect(got.ssh).toContain("/r/run/shard");
    }
  });

  posixOnly("bin")(
    "a lost, killed or interrupted child: fetched, but the remote dir stays",
    async () => {
      for (const code of [255, null, 143, 130]) {
        const got = await sshCalls(code);
        expect({ code, ...got }).toEqual({ code, fetched: true, ssh: "" });
      }
    },
  );

  test("a failed fetch keeps the remote dir", async () => {
    expect(await sshCalls(0, 23)).toEqual({ fetched: false, ssh: "" });
  });
});
