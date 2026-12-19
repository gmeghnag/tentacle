import { afterEach, describe, expect, test } from "bun:test";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
// `until` THROWS on a timeout: the emptiness below is polled, never slept on.
import { until } from "../../client/test/support/fakes.ts";
import {
  type GroupRef,
  applyGroupMessage,
  isLingering,
  killGroup,
  probeLingering,
  releaseGroup,
  trackGroup,
  trackedGroups,
  untrackGroup,
} from "../src/process-group.ts";

// The net of THIS process kills every unit still tracked at exit, so a fake
// pgid must never be a real group NOR a live process (win32 arms its job on the
// pid): each is checked free (ESRCH, both ways) when drawn. `afterEach` untracks
// every pgid drawn, even when an assertion failed mid-test; win32 refuses a pid
// there, so a test that runs on win32 untracks its own ref in a `finally`.
const drawn: number[] = [];

function isFree(target: number): boolean {
  try {
    process.kill(target, 0);
    return false;
  } catch (error) {
    return (error as { code?: unknown }).code === "ESRCH";
  }
}

function freePgid(): number {
  for (;;) {
    const pgid = 40000 + Math.floor(Math.random() * 50000);
    if (pgid === process.pid || drawn.includes(pgid)) {
      continue;
    }
    if (isFree(-pgid) && isFree(pgid)) {
      drawn.push(pgid);
      return pgid;
    }
  }
}

/** `trackGroup`'s ref: the pgid on POSIX, an opaque one on win32. */
function track(pid: number): GroupRef {
  const ref = trackGroup(pid);
  if (ref === undefined) {
    throw new Error(`trackGroup refused ${pid}`);
  }
  return ref;
}

afterEach(() => {
  for (const pgid of drawn.splice(0)) {
    untrackGroup(pgid);
  }
});

describe("process-group registry (main thread)", () => {
  test("track/untrack round-trips", () => {
    const ref = track(freePgid());
    try {
      expect(trackedGroups()).toContain(ref);
      untrackGroup(ref);
      expect(trackedGroups()).not.toContain(ref);
    } finally {
      untrackGroup(ref);
    }
  });

  posixOnly("os")("trackGroup returns the ref that addresses the unit (POSIX: the pgid)", () => {
    // The kill unit is addressed by this ref, never by the pid a caller happens
    // to hold (docs/feat/windows-shell.md, Review round 1 finding 2). On POSIX
    // the two coincide; on win32 the ref is an opaque, never-reused one.
    const FAKE = freePgid();
    expect(trackGroup(FAKE)).toBe(FAKE);
    untrackGroup(FAKE);
  });

  posixOnly("bin")(
    "installs the exit net (and SIGHUP/SIGTERM) once however many tracks, never SIGINT",
    async () => {
      // A fresh process: in this one the net may already be installed.
      const mod = new URL("../src/process-group.ts", import.meta.url).pathname;
      const fakes = [freePgid(), freePgid(), freePgid(), freePgid(), freePgid()];
      const script = `
      const { trackGroup, untrackGroup } = await import(${JSON.stringify(mod)});
      const events = ["exit", "SIGHUP", "SIGTERM", "SIGINT"];
      const before = events.map((e) => process.listenerCount(e));
      const fakes = ${JSON.stringify(fakes)};
      try {
        for (const p of fakes) trackGroup(p);
        console.log(JSON.stringify(events.map((e, i) => process.listenerCount(e) - before[i])));
      } finally {
        for (const p of fakes) untrackGroup(p);
      }
    `;
      // Default dispositions, so a runner started under `nohup` cannot make the
      // net (rightly) skip SIGHUP and fail this for the wrong reason.
      const proc = Bun.spawn(
        ["/bin/sh", "-c", `trap - HUP TERM; exec "$0" "$@"`, process.execPath, "-e", script],
        { stdout: "pipe" },
      );
      const out = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      expect(JSON.parse(out)).toEqual([1, 1, 1, 0]);
    },
  );

  posixOnly("os")("applyGroupMessage applies a well-formed job-group add/remove", () => {
    const FAKE = freePgid();
    expect(applyGroupMessage({ type: "job-group", op: "add", pgid: FAKE })).toBe(true);
    expect(trackedGroups()).toContain(FAKE);
    expect(applyGroupMessage({ type: "job-group", op: "remove", pgid: FAKE })).toBe(true);
    expect(trackedGroups()).not.toContain(FAKE);
  });

  test("applyGroupMessage drops a malformed job-group, never registering a dangerous pgid", () => {
    const FAKE = freePgid();
    // The registry is process-wide: a serial `bun test` shares it with the files
    // run before this one, so compare with what is already tracked.
    const before = trackedGroups();
    // 0 = our own group, 1 = kill(-1) hits everything, -1 = kill(1) hits init.
    for (const pgid of [0, 1, -1, Number.NaN, 2.5, "123", process.pid, undefined]) {
      expect(applyGroupMessage({ type: "job-group", op: "add", pgid })).toBe(true);
    }
    expect(applyGroupMessage({ type: "job-group", op: "nuke", pgid: FAKE })).toBe(true);
    const tracked = trackedGroups();
    for (const bad of [0, 1, -1, process.pid, FAKE]) {
      expect(tracked).not.toContain(bad);
    }
    // Nothing at all got in: a win32 ref is opaque, so the pids above are not it.
    expect(tracked).toEqual(before);
  });

  test("applyGroupMessage ignores messages that are not job-group (e.g. mcp-errors)", () => {
    expect(applyGroupMessage({ type: "mcp-errors", errors: {} })).toBe(false);
    expect(applyGroupMessage("a string rpc frame")).toBe(false);
    expect(applyGroupMessage(null)).toBe(false);
  });
});

describe("releasing a group (leader exited)", () => {
  test("an empty group is untracked at once", () => {
    const ref = track(freePgid()); // no such group exists → empty
    try {
      expect(trackedGroups()).toContain(ref);
      releaseGroup(ref);
      expect(isLingering(ref)).toBe(false);
      expect(trackedGroups()).not.toContain(ref);
    } finally {
      untrackGroup(ref);
    }
  });

  posixOnly("bin")("a group with members stays tracked until a probe finds it empty", async () => {
    // A real group with a live member stands in for `sh` gone + `cmd &` alive.
    const proc = Bun.spawn(["/bin/sh", "-c", "sleep 30"], {
      stdout: "ignore",
      ...({ detached: true } as object),
    });
    try {
      trackGroup(proc.pid);
      releaseGroup(proc.pid);
      expect(isLingering(proc.pid)).toBe(true);
      expect(trackedGroups()).toContain(proc.pid);
      probeLingering(); // still has members: kept
      expect(trackedGroups()).toContain(proc.pid);

      killGroup(proc.pid, "SIGKILL");
      await proc.exited;
      // SIGKILL reaches every member at once, but a member that is not the
      // leader is reaped by init a moment later (measured on Linux): until it
      // is, `kill(-pgid, 0)` still answers, so the group is honestly still
      // "alive" to the probe. Poll the very condition `probeLingering` tests
      // (its production timer runs every 5 s and converges the same way).
      await until(() => {
        probeLingering();
        return !isLingering(proc.pid);
      });
      expect(isLingering(proc.pid)).toBe(false);
      expect(trackedGroups()).not.toContain(proc.pid);
    } finally {
      killGroup(proc.pid, "SIGKILL");
      untrackGroup(proc.pid);
    }
  });
});

describe("process-group registry (in a Worker)", () => {
  posixOnly("os")("forwards add/remove to the main thread and installs no handler", async () => {
    const worker = new Worker(new URL("./fixtures/group-worker.ts", import.meta.url).href);
    try {
      const report = await new Promise<{
        forwarded: [string, number][];
        tracked: number;
        added: Record<string, number>;
      }>((resolve) => {
        worker.onmessage = (e) => resolve(e.data);
      });
      expect(report.forwarded).toEqual([
        ["add", 54321],
        ["remove", 54321],
      ]);
      expect(report.tracked).toBe(0);
      expect(report.added).toEqual({ exit: 0, SIGHUP: 0, SIGTERM: 0 });
    } finally {
      worker.terminate();
    }
  });
});
