import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RENAME_RETRY_BUDGET_MS } from "@tentacle/core";
import { type RenameDeps, renameHold, renameReplacing } from "../src/fs-atomic.ts";

// docs/feat/windows-persistence-fs.md: the effect half of the atomic replace.
// A fake `rename` and a fake clock, so every row is deterministic on any host.

const errno = (code: string): NodeJS.ErrnoException => {
  const error: NodeJS.ErrnoException = new Error(`${code}: rename`);
  error.code = code;
  return error;
};

interface Run {
  /** The calls the helper made, in order. */
  calls: string[];
  /** The sleeps it made, in order. */
  sleeps: number[];
}

/**
 * Drive `renameReplacing` against `failures` (one entry per attempt: an errno
 * code, or `null` to land). The clock advances by each sleep, so the budget is
 * deterministic and no real time passes.
 */
async function drive(
  platform: string,
  failures: readonly (string | null)[],
): Promise<{ run: Run; error: unknown; elapsed: number }> {
  const run: Run = { calls: [], sleeps: [] };
  let elapsed = 0;
  const deps: Partial<RenameDeps> = {
    platform,
    now: () => elapsed,
    sleep: async (ms) => {
      run.sleeps.push(ms);
      elapsed += ms;
    },
    rename: async (from, to) => {
      run.calls.push(`${from}->${to}`);
      const code = failures[run.calls.length - 1] ?? null;
      if (code !== null) throw errno(code);
    },
  };
  let error: unknown = null;
  try {
    await renameReplacing("temp", "final", deps);
  } catch (caught) {
    error = caught;
  }
  return { run, error, elapsed };
}

describe("renameReplacing: retries a win32 sharing violation only", () => {
  test("win32: EPERM ×3 then ok → it lands, 4 calls, 3 sleeps (1, 2, 4 ms)", async () => {
    const { run, error } = await drive("win32", ["EPERM", "EPERM", "EPERM", null]);
    expect(error).toBeNull();
    expect(run.calls).toHaveLength(4);
    expect(run.sleeps).toEqual([1, 2, 4]);
  });

  test("win32: EBUSY is a sharing violation too (libuv's mapping)", async () => {
    const { run, error } = await drive("win32", ["EBUSY", "EACCES", null]);
    expect(error).toBeNull();
    expect(run.calls).toHaveLength(3);
  });

  test("POSIX: one EPERM is the answer, one call and no sleep", async () => {
    const { run, error, elapsed } = await drive("darwin", ["EPERM", null]);
    expect(error).not.toBeNull();
    expect((error as NodeJS.ErrnoException).code).toBe("EPERM");
    expect(run.calls).toHaveLength(1);
    expect(run.sleeps).toEqual([]);
    expect(elapsed).toBe(0);
  });

  test("a non-retryable code is never retried, even on win32", async () => {
    for (const code of ["ENOENT", "EXDEV"]) {
      const { run, error } = await drive("win32", [code, null]);
      expect((error as NodeJS.ErrnoException).code).toBe(code);
      expect(run.calls).toHaveLength(1);
    }
  });

  test("a retry that meets a real error rethrows THAT error at once", async () => {
    const { run, error } = await drive("win32", ["EPERM", "ENOENT", null]);
    expect((error as NodeJS.ErrnoException).code).toBe("ENOENT");
    expect(run.calls).toHaveLength(2);
    expect(run.sleeps).toEqual([1]);
  });

  test("win32 held past the budget: throws the LAST EBUSY, having slept at most the budget", async () => {
    const forever: string[] = Array.from({ length: 200 }, () => "EBUSY");
    const { run, error, elapsed } = await drive("win32", forever);
    expect((error as NodeJS.ErrnoException).code).toBe("EBUSY");
    expect(elapsed).toBeLessThanOrEqual(RENAME_RETRY_BUDGET_MS);
    // It really did keep trying (not one attempt and a give-up).
    expect(run.calls.length).toBeGreaterThan(2);
    expect(run.sleeps.at(-1)).toBe(100);
  });

  test("the real fs: the temp replaces the file, and the old bytes are gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tentacle-fs-atomic-"));
    try {
      const from = join(dir, ".s.jsonl.tmp-1-abcd");
      const to = join(dir, "s.jsonl");
      writeFileSync(to, "old");
      writeFileSync(from, "new");
      await renameReplacing(from, to);
      expect(readFileSync(to, "utf8")).toBe("new");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

/**
 * A clock and a fake `rename` that survive across calls, so two renames of ONE
 * lock hold can be driven (docs/feat/windows-persistence-fs.md F8).
 */
function shared(platform: string, codes: readonly (string | null)[]) {
  const clock = { elapsed: 0 };
  const calls: string[] = [];
  const sleeps: number[] = [];
  const deps: Partial<RenameDeps> = {
    platform,
    now: () => clock.elapsed,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.elapsed += ms;
    },
    rename: async (from, to) => {
      calls.push(`${from}->${to}`);
      const code = codes[calls.length - 1] ?? null;
      if (code !== null) throw errno(code);
    },
  };
  return { clock, calls, sleeps, deps };
}

describe("one lock hold's renames share ONE budget (F8)", () => {
  const forever = (n: number): string[] => Array.from({ length: n }, () => "EBUSY");

  test("two replaces in one hold cost the budget in TOTAL, not twice it", async () => {
    // One lock hold replaces several files (a fork's log and its sidecar, an
    // aside and the rewrite it precedes). Each rename having its own budget
    // stalls the next writer of the same uid for N × budget, past lockWaitMs.
    const run = shared("win32", forever(400));
    const hold = renameHold(() => run.clock.elapsed);
    await expect(renameReplacing("t1", "f1", { ...run.deps, hold })).rejects.toMatchObject({
      code: "EBUSY",
    });
    const afterFirst = run.clock.elapsed;
    await expect(renameReplacing("t2", "f2", { ...run.deps, hold })).rejects.toMatchObject({
      code: "EBUSY",
    });
    expect(afterFirst).toBeGreaterThan(RENAME_RETRY_BUDGET_MS / 2); // it did spend the budget
    expect(run.clock.elapsed).toBeLessThanOrEqual(RENAME_RETRY_BUDGET_MS); // both together, once
  });

  test("a hold whose budget is spent: one attempt, no sleep, the same error", async () => {
    const run = shared("win32", ["EPERM", null]);
    let error: unknown = null;
    try {
      await renameReplacing("t", "f", { ...run.deps, hold: { deadline: 0 } });
    } catch (caught) {
      error = caught;
    }
    expect((error as NodeJS.ErrnoException).code).toBe("EPERM");
    expect(run.calls).toHaveLength(1);
    expect(run.sleeps).toEqual([]);
  });
});

describe("the class stays closed: no persistence module renames by hand", () => {
  const modules = ["session-log-store.ts", "session-blobs.ts", "session-artifacts.ts"] as const;

  for (const name of modules) {
    test(`${name} imports renameReplacing and no bare rename`, () => {
      const source = readFileSync(join(import.meta.dir, "..", "src", name), "utf8");
      const fsImports = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"node:fs\/promises";/g)];
      for (const [, names] of fsImports) {
        const bare = (names ?? "")
          .split(",")
          .map((entry) => entry.trim().split(/\s+as\s+/)[0] ?? "")
          .filter((entry) => entry === "rename");
        expect(bare).toEqual([]);
      }
      expect(source).toContain("renameReplacing");
    });
  }
});
