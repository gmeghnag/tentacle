import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { BackgroundJobs } from "../src/background.ts";
import { HostExecution } from "../src/host-execution.ts";

// The property every test here pins: after the operation, NO process of the
// command's tree is alive — not merely "kill returned true". `sh -c "sleep N;
// true"` keeps `sh` waiting on a `sleep` grandchild, which is exactly what a
// leader-only kill orphans. Each test uses a unique `sleep` marker.
//
// Cross-platform since docs/feat/windows-shell.md: the kill unit is a process
// group on POSIX and a Job Object on win32, so the probe is `pgrep` there and a
// CIM query here (`sleep.exe" <marker>` is how an MSYS sleep shows up, and the
// leader bash carries the marker on its own command line, exactly as `sh` does).

const SYSTEM_ROOT = process.env.SystemRoot ?? "C:\\Windows";

/**
 * How this host lists a command's tree and kills one process — chosen ONCE,
 * so every test below runs unchanged on both platforms (none is skipped).
 */
interface TreeProbe {
  /** Pids of every live process of the tree marked `m` (its shell and its sleeps). */
  readonly alive: (m: string) => number[];
  /** Kill one pid hard (the cleanup of a stray process). */
  readonly killPid: (pid: number) => void;
  /**
   * Kill the tentacle process itself. win32: `taskkill /F` WITHOUT `/T`, a hard
   * kill no handler sees, so only the job's KILL_ON_JOB_CLOSE can take its tree
   * (D3). POSIX: a SIGKILL is out of any net's reach, so this is SIGTERM — the
   * normal-exit net, as the signal tests pin it.
   */
  readonly killTentacle: (pid: number) => void;
  /** A CIM query costs a PowerShell start, so the win32 poll is coarser. */
  readonly pollMs: number;
  /**
   * The kill's grace window: POSIX sends TERM then escalates to KILL after it,
   * win32's job kill is hard and immediate so there is no window at all (D6).
   */
  readonly graceMs: number;
  /**
   * Whether a stop of an ALREADY-EXITED, empty kill unit answers "nothing was
   * signalled". POSIX: `kill(-pgid)` → `ESRCH`, atomic with the exit. win32: a
   * Job Object can still LIST the leader it just reaped for about a millisecond
   * (measured natively, docs/feat/windows-shell.md Review round 2), so the same
   * stop may answer `true` — the only answer the OS has, and harmless: nothing
   * LIVE is in that job any more.
   */
  readonly emptyKillAnswersFalse: boolean;
}

function sigkill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/** `%SystemRoot%\System32\taskkill.exe /F /PID <pid>` — never `/T`. */
function taskkill(pid: number): void {
  Bun.spawnSync([`${SYSTEM_ROOT}\\System32\\taskkill.exe`, "/F", "/PID", String(pid)], {
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  });
}

const POSIX_PROBE: TreeProbe = {
  alive: (m) => {
    const out = Bun.spawnSync(["pgrep", "-f", `sleep ${m}`])
      .stdout.toString()
      .trim();
    return out === "" ? [] : out.split("\n").map(Number);
  },
  killPid: sigkill,
  killTentacle: (pid) => process.kill(pid, "SIGTERM"),
  pollMs: 50,
  graceMs: 300,
  emptyKillAnswersFalse: true,
};

/** MSYS `sleep.exe` and the leader `bash.exe` both carry the marker, as `sh` does on POSIX. */
const WIN32_PROBE: TreeProbe = {
  alive: (m) => {
    const query = `(@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.Name -like 'sleep*' -or $_.Name -like 'bash*') -and $_.CommandLine -like '*${m}*' } | ForEach-Object { $_.ProcessId }) -join ' ')`;
    const powershell = `${SYSTEM_ROOT}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const out = Bun.spawnSync([powershell, "-NoProfile", "-NonInteractive", "-Command", query], {
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    })
      .stdout.toString()
      .trim();
    return out === "" ? [] : out.split(/\s+/).map(Number);
  },
  killPid: taskkill,
  killTentacle: taskkill,
  pollMs: 250,
  graceMs: 0,
  emptyKillAnswersFalse: false,
};

const HOST = process.platform === "win32" ? WIN32_PROBE : POSIX_PROBE;

const markers: string[] = [];

function marker(): string {
  const m = `3${Math.floor(Math.random() * 900000 + 100000)}`;
  markers.push(m);
  return m;
}

const alive = HOST.alive;

/** Whether one pid is alive (a detached child's own liveness, not a tree's). */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code !== "ESRCH";
  }
}

/** Poll until the tree is gone (or `ms` elapses); returns what is still alive. */
async function gone(m: string, ms = 2000): Promise<number[]> {
  const deadline = Date.now() + ms;
  let left = alive(m);
  while (left.length > 0 && Date.now() < deadline) {
    await Bun.sleep(HOST.pollMs);
    left = alive(m);
  }
  return left;
}

/** Wait until the job's tree is actually running (its shell AND its sleep). */
async function started(m: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (alive(m).length < 2 && Date.now() < deadline) {
    await Bun.sleep(HOST.pollMs);
  }
}

afterEach(() => {
  // A red run must not leak `sleep`s into the machine.
  for (const m of markers.splice(0)) {
    for (const pid of alive(m)) {
      HOST.killPid(pid);
    }
  }
});

describe("process-tree kill", () => {
  test("BackgroundJobs.kill takes down the whole tree, not just sh", async () => {
    const m = marker();
    // Grace ≫ gone()'s 2 s: only a group-wide SIGTERM (not the KILL) can pass.
    const jobs = new BackgroundJobs(new HostExecution({ killGraceMs: 10_000 }));
    const job = jobs.start(`sleep ${m}; true`);
    await started(m);
    expect(jobs.kill(job.id)).toBe(true);
    expect(await gone(m)).toEqual([]);
  });

  test("foreground exec timeout kills the whole tree", async () => {
    const m = marker();
    const r = await new HostExecution({ killGraceMs: 10_000 }).exec(`sleep ${m}; true`, {
      timeoutMs: 200,
    });
    expect(r.exitCode).toBe(124);
    expect(await gone(m)).toEqual([]);
  });

  test("foreground exec abort kills the whole tree", async () => {
    const m = marker();
    const controller = new AbortController();
    const run = new HostExecution({ killGraceMs: 10_000 }).exec(`sleep ${m}; true`, {
      signal: controller.signal,
    });
    await started(m);
    controller.abort();
    const r = await run;
    expect(r.exitCode).toBe(124);
    expect(await gone(m)).toEqual([]);
  });

  test("dispose kills every running job and is idempotent", async () => {
    const a = marker();
    const b = marker();
    const jobs = new BackgroundJobs(new HostExecution({ killGraceMs: 10_000 }));
    jobs.start(`sleep ${a}; true`);
    jobs.start(`sleep ${b}; true`);
    await started(a);
    await started(b);
    let exits = 0;
    const bothExited = new Promise<void>((resolve) => {
      jobs.onExit(() => {
        if (++exits === 2) {
          resolve();
        }
      });
    });
    jobs.dispose();
    jobs.dispose();
    expect(await gone(a)).toEqual([]);
    expect(await gone(b)).toEqual([]);
    await bothExited;
    // Each job exits (and notifies) exactly once, reported as killed.
    expect(exits).toBe(2);
    expect(jobs.list().map((j) => j.status)).toEqual(["killed", "killed"]);
  });

  test("a tree that ignores SIGTERM is SIGKILLed after the grace period", async () => {
    const m = marker();
    const jobs = new BackgroundJobs(new HostExecution({ killGraceMs: HOST.graceMs }));
    const job = jobs.start(`trap '' TERM; sleep ${m}; true`);
    await started(m);
    jobs.kill(job.id);
    if (HOST.graceMs > 0) {
      // Still alive inside the grace window: TERM alone did not do it...
      await Bun.sleep(HOST.graceMs / 2);
      expect(alive(m).length).toBeGreaterThan(0);
    }
    // ...the escalation did (win32: the job kill is hard and immediate, D6, so
    // there is no window to be alive in — the tree dies just the same).
    expect(await gone(m)).toEqual([]);
  });
});

describe("groups that outlive their leader (`cmd &`)", () => {
  /** Wait until `sh` is gone and only the backgrounded sleep remains. */
  async function lingering(m: string): Promise<void> {
    const deadline = Date.now() + 5000;
    while (alive(m).length !== 1 && Date.now() < deadline) {
      await Bun.sleep(HOST.pollMs);
    }
  }

  test("BackgroundJobs.kill reaches a child left running after sh exited", async () => {
    const m = marker();
    const jobs = new BackgroundJobs(new HostExecution());
    const exited = new Promise<void>((resolve) => jobs.onExit(() => resolve()));
    const job = jobs.start(`sleep ${m} >/dev/null 2>&1 &`);
    await lingering(m);
    await exited;
    expect(jobs.list()[0]?.status).toBe("exited");
    expect(alive(m).length).toBe(1);
    expect(jobs.kill(job.id)).toBe(true);
    expect(await gone(m)).toEqual([]);
  });

  test("dispose reaches a child left running after sh exited", async () => {
    const m = marker();
    const jobs = new BackgroundJobs(new HostExecution());
    jobs.start(`sleep ${m} >/dev/null 2>&1 &`);
    await lingering(m);
    await Bun.sleep(50);
    jobs.dispose();
    expect(await gone(m)).toEqual([]);
  });

  test("kill on an exited job whose group is empty signals nothing and returns false", async () => {
    const jobs = new BackgroundJobs(new HostExecution());
    const exited = new Promise<void>((resolve) => jobs.onExit(() => resolve()));
    const job = jobs.start("true");
    await exited;
    if (HOST.emptyKillAnswersFalse) {
      expect(jobs.kill(job.id)).toBe(false);
      return;
    }
    // win32: the first stop may still see the reaped leader, so poll the SAME
    // answer until the job's accounting settles — it must, well inside the
    // timeout, say that it signalled nothing (`TerminateJobObject` on an empty
    // job succeeds, which is the lie `WinJobRegistry.kill` now refuses). The
    // deadline stays far below `LINGER_PROBE_MS` (5 s), so a `false` can only
    // come from the job's own accounting, never from the linger timer
    // untracking the unit. This branch pins the ANSWER, not the registry rule
    // in isolation: it depends on when win32 settles its accounting, so the
    // deterministic pin of that rule is `win-job.test.ts` ("a job the query
    // confirms EMPTY signals nothing").
    let answer = jobs.kill(job.id);
    const deadline = Date.now() + 1000;
    while (answer && Date.now() < deadline) {
      await Bun.sleep(HOST.pollMs);
      answer = jobs.kill(job.id);
    }
    expect(answer).toBe(false);
  });
});

describe("process-exit net (main thread)", () => {
  const fixture = join(import.meta.dir, "fixtures", "exit-net.ts");

  test("tentacle's process.exit kills a running job's tree", async () => {
    const m = marker();
    const child = Bun.spawn([process.execPath, fixture, m, "exit"], { stdout: "ignore" });
    expect(await child.exited).toBe(0);
    expect(await gone(m)).toEqual([]);
  });

  for (const form of ["job-amp", "exec-amp"]) {
    test(`tentacle's process.exit kills a child an \`&\` left behind (${form})`, async () => {
      const m = marker();
      const child = Bun.spawn([process.execPath, fixture, m, "exit", form], { stdout: "ignore" });
      expect(await child.exited).toBe(0);
      expect(await gone(m)).toEqual([]);
    });
  }

  // `nohup` / `trap '' HUP; exec tentacle`: an inherited ignored signal must
  // stay ignored — our listener would otherwise turn it into an exit. POSIX by
  // nature: signal DELIVERY on win32 is a separate slice (W4), and this fixture
  // is `/bin/sh` with `trap`.
  for (const [ignored, other, code] of [
    ["HUP", "SIGTERM", 143],
    ["TERM", "SIGHUP", 129],
  ] as const) {
    posixOnly("os")(`an inherited ignored SIG${ignored} stays ignored (nohup)`, async () => {
      const m = marker();
      const child = Bun.spawn(
        [
          "/bin/sh",
          "-c",
          `trap '' ${ignored}; exec "$0" "$@"`,
          process.execPath,
          fixture,
          m,
          "wait",
        ],
        { stdout: "pipe" },
      );
      const reader = child.stdout.getReader();
      await reader.read(); // "ready"
      reader.releaseLock();
      child.kill(`SIG${ignored}`);
      await Bun.sleep(300);
      expect(child.exitCode).toBeNull(); // still running...
      expect(alive(m).length).toBe(2); // ...and so is its job
      child.kill(other); // the other signal still runs the net
      expect(await child.exited).toBe(code);
      expect(await gone(m)).toEqual([]);
    });
  }

  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const) {
    // The exit CODE is POSIX signal convention; win32 signal delivery is W4's.
    posixOnly("os")(`${signal} to tentacle kills a running job's tree (exit ${code})`, async () => {
      const m = marker();
      const child = Bun.spawn([process.execPath, fixture, m, "wait"], { stdout: "pipe" });
      const reader = child.stdout.getReader();
      await reader.read(); // "ready"
      reader.releaseLock();
      child.kill(signal);
      expect(await child.exited).toBe(code);
      expect(await gone(m)).toEqual([]);
    });
  }
});

describe("the kill unit and what stays out of it (docs/feat/windows-shell.md D3/D4)", () => {
  const fixture = join(import.meta.dir, "fixtures", "exit-net.ts");

  test("a killed tentacle takes its shell tree with it (win32: taskkill /F, no /T)", async () => {
    const m = marker();
    const child = Bun.spawn([process.execPath, fixture, m, "wait"], { stdout: "pipe" });
    const reader = child.stdout.getReader();
    await reader.read(); // "ready" — the job has been started
    reader.releaseLock();
    await started(m);
    expect(alive(m).length).toBeGreaterThan(0);
    // win32: no /T, so no parent-pid walk — only the job's KILL_ON_JOB_CLOSE
    // can take the tree. POSIX: the normal-exit net (see `killTentacle`).
    HOST.killTentacle(child.pid);
    await child.exited;
    expect(await gone(m)).toEqual([]);
  });

  test("a detached child of tentacle is in no job and outlives its whole tree (D4)", async () => {
    const m = marker();
    const child = Bun.spawn([process.execPath, fixture, m, "exit", "job", "detached"], {
      stdout: "pipe",
    });
    const text = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    const survivor = Number(/detached (\d+)/.exec(text)?.[1]);
    expect(survivor).toBeGreaterThan(0);
    // The tracked shell tree died with tentacle...
    expect(await gone(m)).toEqual([]);
    // ...and the child nothing tracked is still running.
    expect(processAlive(survivor)).toBe(true);
    HOST.killPid(survivor);
  });
});
