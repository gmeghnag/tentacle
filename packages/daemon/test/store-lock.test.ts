/**
 * `acquireStoreLock`'s stale take-over, guarded (docs/feat/remote-access-ra4.md
 * design 5, OD6). RA4 makes this race reachable: two laptops auto-starting the
 * project's daemon after a crash both read the same DEAD `.lock` pid, and an
 * unguarded take-over has each `rmSync` the other's fresh lock — two daemons,
 * one store (AGENTS §7, one writer per session).
 *
 * Each test names the mutation that must turn it red.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type StoreLock, acquireStoreLock } from "../src/session-persister.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "store-lock-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A pid that is certainly not running (`init` on POSIX is 1; never a live stranger here). */
const DEAD_PID = 0x3ffffffe;

describe("RA4 the stale take-over admits exactly ONE starter", () => {
  test("two starters racing on the same dead holder: one wins, the other is refused", () => {
    // Mutation: drop the `.lock.takeover` guard (rmSync then take directly) →
    // BOTH calls return a lock, and the second daemon silently writes the store.
    const lockPath = join(dir, ".lock");
    writeFileSync(lockPath, String(DEAD_PID));
    let nested: { ok: boolean; error?: string } | undefined;
    const first: StoreLock = acquireStoreLock(dir, {
      insideTakeover: () => {
        // The window the guard closes: the other starter read the same dead pid
        // and now tries to take the lock over.
        try {
          const other = acquireStoreLock(dir);
          other.release();
          nested = { ok: true };
        } catch (error) {
          nested = { ok: false, error: (error as Error).message };
        }
      },
    });
    expect(nested?.ok).toBe(false);
    expect(nested?.error ?? "").toContain("is starting for");
    // The winner holds it: the file names THIS process, and the guard is gone.
    expect(readFileSync(lockPath, "utf8").trim()).toBe(String(process.pid));
    expect(existsSync(join(dir, ".lock.takeover"))).toBe(false);
    first.release();
    expect(existsSync(lockPath)).toBe(false);
  });

  test("a starter that read the dead pid before another take-over concluded refuses it", () => {
    // The SEQUENTIAL interleaving, which the nested race above does not reach:
    // B read the dead pid, A took the guard, took `.lock` and released the
    // guard, then B takes the free guard. Mutation: drop the in-guard re-read
    // (`const current = lockHolder(path)` → `undefined`) → B `rmSync`es A's
    // live lock and takes it: two daemons on one store (AGENTS §7).
    const lockPath = join(dir, ".lock");
    writeFileSync(lockPath, String(DEAD_PID));
    // A live pid that is certainly not ours: a parent cannot be dead here, and
    // a different pid is what makes the "lock untouched" assertion mean
    // something (we would re-take it as our own).
    const winner = process.ppid;
    expect(() =>
      acquireStoreLock(dir, {
        // The window: another daemon concluded its take-over between our stale
        // read and our guard. It leaves a LIVE `.lock` behind, as a hand-started
        // daemon would.
        beforeGuard: () => writeFileSync(lockPath, String(winner)),
      }),
    ).toThrow(new RegExp(`another tentacle daemon \\(pid ${winner}\\) owns`));
    // Refused without touching it: the winner's lock is intact, guard cleaned up.
    expect(readFileSync(lockPath, "utf8").trim()).toBe(String(winner));
    expect(existsSync(join(dir, ".lock.takeover"))).toBe(false);
  });

  test("a guard left behind refuses, and names the file to remove", () => {
    // Mutation: treat guard `EEXIST` as "take over anyway" → this locks nothing.
    writeFileSync(join(dir, ".lock"), String(DEAD_PID));
    writeFileSync(join(dir, ".lock.takeover"), String(DEAD_PID));
    expect(() => acquireStoreLock(dir)).toThrow(/is starting for .*\.lock\.takeover/);
    // Nothing was touched: the dead holder's lock is still there for its owner.
    expect(existsSync(join(dir, ".lock"))).toBe(true);
  });

  test("a live holder is still refused, and a free lock is still taken", () => {
    // Mutation: the guard swallowing the live-holder classification → a second
    // daemon starts on this store.
    const held = acquireStoreLock(dir);
    expect(() => acquireStoreLock(dir)).toThrow(
      new RegExp(`another tentacle daemon \\(pid ${process.pid}\\) owns`),
    );
    held.release();
    const again = acquireStoreLock(dir);
    again.release();
  });
});
