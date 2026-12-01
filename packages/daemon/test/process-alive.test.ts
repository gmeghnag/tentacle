import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { processAlive } from "../src/process-alive.ts";

// docs/feat/windows-persistence-fs.md (W7): liveness for the persistence path —
// one copy, the same meaning on win32 as on POSIX (proven natively: an exited
// child answers ESRCH, a protected pid EPERM, itself no throw). This file runs
// natively too.

/** A child that stays alive until it is killed; `-e` keeps it platform-neutral. */
function spawnIdle(): Subprocess {
  return Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)"], {
    stdout: "ignore",
    stderr: "ignore",
  });
}

describe("processAlive", () => {
  test("this process is alive", () => {
    expect(processAlive(process.pid)).toBe(true);
  });

  test("a running child is alive", async () => {
    const child = spawnIdle();
    try {
      expect(processAlive(child.pid)).toBe(true);
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
  });

  test("a killed-and-awaited child is dead (ESRCH)", async () => {
    const child = spawnIdle();
    child.kill("SIGKILL");
    await child.exited;
    // Not a fixed sleep: the exit is awaited above, so the pid is already gone.
    expect(processAlive(child.pid)).toBe(false);
  });

  test("an exit already reaped, and a pid that never was, are dead — never a throw", async () => {
    const child = spawnIdle();
    child.kill("SIGKILL");
    await child.exited;
    // A pid far above any kernel's max: `kill` answers ESRCH, so `processAlive`
    // answers dead instead of throwing (the copy semantics it replaced).
    expect(processAlive(2 ** 31 - 1)).toBe(false);
  });
});

describe("one copy: the persistence modules import it, they do not redefine it", () => {
  const modules = [
    "session-log-store.ts",
    "session-persister.ts",
    "session-blobs.ts",
    "device-store.ts",
  ] as const;

  for (const name of modules) {
    test(`${name} does not declare its own processAlive`, () => {
      const source = readFileSync(join(import.meta.dir, "..", "src", name), "utf8");
      expect(source).not.toContain("function processAlive(");
      expect(source).toContain("processAlive");
    });
  }

  test("device-store re-exports it, so its public name is unchanged", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "device-store.ts"), "utf8");
    expect(source).toContain('import { processAlive } from "./process-alive.ts";');
    expect(source).toContain("export { processAlive };");
  });
});
