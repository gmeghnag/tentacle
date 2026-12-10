/**
 * docs/fix/e2e-local-sim-lock.md — a per-simulator lock for local e2e runs.
 * Temp home, injected pid/hostname/isAlive; no real simulator.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireSimLocks, lockPath, shouldLock } from "../e2e/sim-lock.ts";

const homes: string[] = [];
function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sim-lock-"));
  homes.push(home);
  return home;
}
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const NOW = new Date("2026-12-10T10:00:00Z");
function opts(home: string, over: Partial<{ pid: number; hostname: string; alive: boolean }> = {}) {
  return {
    home,
    pid: over.pid ?? 100,
    hostname: over.hostname ?? "mac-a",
    runId: 1,
    now: () => NOW,
    isAlive: () => over.alive ?? true,
  };
}
function mustOk(r: ReturnType<typeof acquireSimLocks>): { release(): void } {
  if (!r.ok) throw new Error(`expected ok, got: ${r.message}`);
  return r;
}
function mustBusy(r: ReturnType<typeof acquireSimLocks>): string {
  if (r.ok) throw new Error("expected busy");
  return r.message;
}

describe("acquireSimLocks", () => {
  test("1. free udid: dir + owner exist; release removes it", () => {
    const home = tempHome();
    const lock = mustOk(acquireSimLocks(["U1"], opts(home)));
    const dir = lockPath(home, "U1");
    expect(existsSync(dir)).toBe(true);
    expect(readFileSync(join(dir, "owner"), "utf8")).toContain("pid=100");
    lock.release();
    expect(existsSync(dir)).toBe(false);
  });

  test("2. second acquire: busy, names holder, udid and the rm command; first intact", () => {
    const home = tempHome();
    mustOk(acquireSimLocks(["U1"], opts(home)));
    const message = mustBusy(acquireSimLocks(["U1"], opts(home, { pid: 200 })));
    expect(message).toContain("U1");
    expect(message).toContain("pid=100");
    expect(message).toContain(`rm -rf ${lockPath(home, "U1")}`);
    expect(readFileSync(join(lockPath(home, "U1"), "owner"), "utf8")).toContain("pid=100");
  });

  test("3. stale (dead pid, same host): takeover, owner names the new pid", () => {
    const home = tempHome();
    mustOk(acquireSimLocks(["U1"], opts(home)));
    const second = acquireSimLocks(["U1"], opts(home, { pid: 200, alive: false }));
    mustOk(second);
    expect(readFileSync(join(lockPath(home, "U1"), "owner"), "utf8")).toContain("pid=200");
  });

  test("4. alive pid is busy; dead pid on another hostname is busy", () => {
    const home = tempHome();
    mustOk(acquireSimLocks(["U1"], opts(home)));
    mustBusy(acquireSimLocks(["U1"], opts(home, { pid: 200, alive: true })));
    mustBusy(acquireSimLocks(["U1"], opts(home, { pid: 200, alive: false, hostname: "mac-b" })));
    expect(readFileSync(join(lockPath(home, "U1"), "owner"), "utf8")).toContain("pid=100");
  });

  test("5. all-or-nothing: A free, B busy → fails and A's dir is gone", () => {
    const home = tempHome();
    mustOk(acquireSimLocks(["B"], opts(home)));
    mustBusy(acquireSimLocks(["A", "B"], opts(home, { pid: 200 })));
    expect(existsSync(lockPath(home, "A"))).toBe(false);
    expect(existsSync(lockPath(home, "B"))).toBe(true);
  });

  test("6. duplicate udid is taken once", () => {
    const home = tempHome();
    const lock = mustOk(acquireSimLocks(["U1", "U1"], opts(home)));
    expect(existsSync(lockPath(home, "U1"))).toBe(true);
    lock.release();
    expect(existsSync(lockPath(home, "U1"))).toBe(false);
  });

  test("7. release twice is safe; never removes a dir another pid owns", () => {
    const home = tempHome();
    const lock = mustOk(acquireSimLocks(["U1"], opts(home)));
    lock.release();
    lock.release();
    const taken = mustOk(acquireSimLocks(["U1"], opts(home, { pid: 200 })));
    lock.release();
    expect(existsSync(lockPath(home, "U1"))).toBe(true);
    taken.release();
    expect(existsSync(lockPath(home, "U1"))).toBe(false);
  });

  test("8. missing owner file (mid-creation) is busy unknown, not a takeover", () => {
    const home = tempHome();
    mkdirSync(lockPath(home, "U1"), { recursive: true });
    const message = mustBusy(acquireSimLocks(["U1"], opts(home, { alive: false })));
    expect(message).toContain("unknown");
    expect(existsSync(lockPath(home, "U1"))).toBe(true);
  });

  test("10. mkdir failure (not EEXIST) is a message, never unlocked", () => {
    const home = tempHome();
    const blocker = join(home, "file");
    writeFileSync(blocker, "x");
    const message = mustBusy(acquireSimLocks(["U1"], opts(blocker)));
    expect(message).toContain("U1");
  });
});

describe("shouldLock", () => {
  test("9. false for android, shard children, empty udids; true otherwise", () => {
    expect(shouldLock({ android: true, shardOf: undefined, udids: ["U"] })).toBe(false);
    expect(shouldLock({ android: false, shardOf: "/run", udids: ["U"] })).toBe(false);
    expect(shouldLock({ android: false, shardOf: undefined, udids: [] })).toBe(false);
    expect(shouldLock({ android: false, shardOf: undefined, udids: ["U"] })).toBe(true);
  });
});
