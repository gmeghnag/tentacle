import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PROBES,
  type Probe,
  type ProbeContext,
  type ProbeResult,
  exitCodeFor,
  formatResult,
  runProbes,
} from "../windows-probe.ts";

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = join(ROOT, "scripts", "windows-probe.ts");

/** The probe ids of docs/feat/windows-ci.md, in order. */
const EXPECTED_IDS = [
  "realpath",
  "net-pipe",
  "bun-connect-pipe",
  "signal-SIGINT",
  "signal-SIGTERM",
  "signal-SIGHUP",
  "signal-SIGBREAK",
  "kill0-live",
  "kill0-dead",
  "rename-over-open",
  "spawn-detached",
  "ffi-kernel32",
];

function fake(
  id: string,
  run: (ctx: ProbeContext) => Promise<string> | string,
  platforms?: readonly string[],
): Probe {
  return platforms === undefined ? { id, run } : { id, platforms, run };
}

describe("the probe runner: one line per probe, never a crash", () => {
  test("a pass reports its detail", async () => {
    const results = await runProbes([fake("ok", () => "4 bytes echoed")], "darwin", 1000);
    expect(results).toEqual([{ id: "ok", status: "pass", detail: "4 bytes echoed" }]);
  });

  test("a throw is one FAIL, with the message, not an uncaught error", async () => {
    const probe = fake("boom", () => {
      throw new Error("no such pipe");
    });
    const results = await runProbes([probe], "darwin", 1000);
    expect(results).toEqual([{ id: "boom", status: "fail", detail: "no such pipe" }]);
  });

  test("a rejection is a FAIL too", async () => {
    const probe = fake("rejects", () => Promise.reject(new Error("ECONNREFUSED")));
    const results = await runProbes([probe], "darwin", 1000);
    expect(results[0]?.status).toBe("fail");
    expect(results[0]?.detail).toBe("ECONNREFUSED");
  });

  test("a probe that never settles FAILs on the timeout, and its cleanup still runs", async () => {
    let cleaned = false;
    const probe = fake("hang", (ctx) => {
      ctx.defer(() => {
        cleaned = true;
      });
      return new Promise<string>(() => {});
    });
    const results = await runProbes([probe], "darwin", 25);
    expect(results).toEqual([{ id: "hang", status: "fail", detail: "timed out" }]);
    expect(cleaned).toBe(true);
  });

  test("cleanup runs after a pass and after a throw", async () => {
    const order: string[] = [];
    const pass = fake("p", (ctx) => {
      ctx.defer(() => order.push("pass:cleanup"));
      return "ok";
    });
    const boom = fake("b", (ctx) => {
      ctx.defer(() => order.push("boom:cleanup"));
      throw new Error("x");
    });
    await runProbes([pass, boom], "darwin", 1000);
    expect(order).toEqual(["pass:cleanup", "boom:cleanup"]);
  });

  test("a platform mismatch is a SKIP and run is never called", async () => {
    let called = false;
    const probe = fake(
      "win-only",
      () => {
        called = true;
        return "ran";
      },
      ["win32"],
    );
    const results = await runProbes([probe], "darwin", 1000);
    expect(results).toEqual([{ id: "win-only", status: "skip", detail: "win32 only" }]);
    expect(called).toBe(false);
  });

  test("a probe listed for this platform runs on it", async () => {
    const probe = fake("here", () => "ok", ["darwin", "linux"]);
    const results = await runProbes([probe], "darwin", 1000);
    expect(results[0]?.status).toBe("pass");
  });

  test("a probe after a failing one still runs", async () => {
    const boom = fake("first", () => {
      throw new Error("nope");
    });
    const results = await runProbes([boom, fake("second", () => "fine")], "darwin", 1000);
    expect(results.map((r) => r.id)).toEqual(["first", "second"]);
    expect(results.map((r) => r.status)).toEqual(["fail", "pass"]);
  });

  test("a multi-line detail or reason is collapsed to one line", async () => {
    const multiline = fake("ml", () => "line one\n  line two");
    const thrower = fake("mlt", () => {
      throw new Error("first\n  second\n\nthird");
    });
    const results = await runProbes([multiline, thrower], "darwin", 1000);
    expect(results[0]?.detail).toBe("line one line two");
    expect(results[1]?.detail).toBe("first second third");
    for (const result of results) {
      expect(formatResult(result)).not.toContain("\n");
    }
  });

  test("an empty probe list is empty output", async () => {
    expect(await runProbes([], "darwin", 1000)).toEqual([]);
  });
});

describe("output and exit code", () => {
  const result = (id: string, status: ProbeResult["status"], detail: string): ProbeResult => ({
    id,
    status,
    detail,
  });

  test("each status has its one line", () => {
    expect(formatResult(result("net-pipe", "pass", "echoed 4 bytes"))).toBe(
      "PASS net-pipe — echoed 4 bytes",
    );
    expect(formatResult(result("kill0-dead", "fail", "no ESRCH"))).toBe(
      "FAIL kill0-dead — no ESRCH",
    );
    expect(formatResult(result("ffi-kernel32", "skip", "win32 only"))).toBe(
      "SKIP ffi-kernel32 — win32 only",
    );
  });

  test("0 without a FAIL, 1 with one", () => {
    expect(exitCodeFor([])).toBe(0);
    expect(exitCodeFor([result("a", "pass", "x"), result("b", "skip", "win32 only")])).toBe(0);
    expect(exitCodeFor([result("a", "pass", "x"), result("b", "fail", "y")])).toBe(1);
  });
});

describe("PROBES: the documented list, and it passes on this host", () => {
  test("ids are exactly the table's", () => {
    expect(PROBES.map((probe) => probe.id)).toEqual(EXPECTED_IDS);
  });

  test("every probe that applies to this platform PASSes for real", async () => {
    const applicable = PROBES.filter(
      (probe) => probe.platforms === undefined || probe.platforms.includes(process.platform),
    );
    // A fresh ctx per probe, as the script does; a failure prints its detail.
    const results = await runProbes(applicable, process.platform, 30_000);
    expect(results.filter((r) => r.status !== "pass")).toEqual([]);
  }, 60_000);

  // win32-only cases: a plain `if`, never `test.skipIf`, so the gate gains no skip.
  if (process.platform === "win32") {
    test("ffi-kernel32 PASSes on win32", async () => {
      const kernel32 = PROBES.filter((probe) => probe.id === "ffi-kernel32");
      const results = await runProbes(kernel32, "win32", 30_000);
      expect(results.filter((r) => r.status !== "pass")).toEqual([]);
    });
  }
});

describe("the script runs on a bare checkout", () => {
  test("it imports only node: / bun: builtins, so no `bun install` is needed", () => {
    const source = readFileSync(SCRIPT, "utf8");
    const specifiers = [
      ...source.matchAll(/^\s*import\s+(?:[^"']*?from\s+)?["']([^"']+)["'];/gm),
    ].map((match) => match[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    const foreign = specifiers.filter((s) => !(s?.startsWith("node:") || s?.startsWith("bun:")));
    expect(foreign).toEqual([]);
  });

  test("`bun scripts/windows-probe.ts` prints one status line per probe and exits 0 here", async () => {
    const proc = Bun.spawn([process.execPath, SCRIPT], { stdout: "pipe", stderr: "pipe" });
    const stdout = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    const lines = stdout.trimEnd().split("\n");
    expect(exitCode).toBe(0);
    expect(lines.length).toBe(PROBES.length + 1);
    expect(lines[0]).toStartWith("tentacle windows probe");
    const statuses = lines.slice(1).map((line) => line.split(" ")[0]);
    for (const status of statuses) {
      expect(["PASS", "FAIL", "SKIP"]).toContain(status ?? "");
    }
    for (const probe of PROBES) {
      expect(lines.slice(1).filter((line) => line.includes(` ${probe.id} — `))).toHaveLength(1);
    }
  }, 120_000);
});

describe("results stream out: a crash takes nothing already settled", () => {
  test("the reporter sees each result as it settles, before the next probe starts", async () => {
    const seen: string[] = [];
    await runProbes([fake("first", () => "ok"), fake("second", () => "ok")], "darwin", 1000, {
      start: (probe) => seen.push(`start ${probe.id}`),
      result: (result) => seen.push(`result ${result.id}`),
    });
    // Interleaved, never start-start-result-result: the line is out first.
    expect(seen).toEqual(["start first", "result first", "start second", "result second"]);
  });

  test("a SKIP reports a result and no start (nothing ran, so nothing can hang)", async () => {
    const seen: string[] = [];
    const results = await runProbes([fake("win-only", () => "ok", ["win32"])], "darwin", 1000, {
      start: (probe) => seen.push(`start ${probe.id}`),
      result: (result) => seen.push(`result ${result.id}:${result.status}`),
    });
    expect(results.map((result) => result.status)).toEqual(["skip"]);
    expect(seen).toEqual(["result win-only:skip"]);
  });

  // The review's repro (docs/feat/windows-ci.md, round 1): SIGKILL of itself
  // inside a late probe used to lose every earlier line, because the header and
  // the results printed only after `runProbes` returned.
  test("the header and every settled line survive a probe that SIGKILLs the process", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tentacle-probe-crash-"));
    try {
      const source = readFileSync(SCRIPT, "utf8");
      const anchor = "async function probeSpawnDetached(ctx: ProbeContext): Promise<string> {";
      expect(source).toContain(anchor);
      const path = join(dir, "windows-probe-crash.ts");
      writeFileSync(
        path,
        source.replace(anchor, `${anchor}\n  process.kill(process.pid, "SIGKILL");`),
      );
      const proc = Bun.spawn([process.execPath, path], { stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      await proc.exited;
      const lines = stdout.trimEnd().split("\n");
      expect(lines[0]).toStartWith("tentacle windows probe");
      // Every probe BEFORE the one that killed us is on the log already.
      const settled = lines.slice(1).map((line) => line.split(" ")[1]);
      expect(settled).toEqual(EXPECTED_IDS.slice(0, EXPECTED_IDS.indexOf("spawn-detached")));
      // And stderr names the probe that never came back.
      expect(stderr).toContain("start spawn-detached");
      expect(stderr).not.toContain("start ffi-kernel32");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }, 120_000);
});
