import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertInside, quitApps, resetSandbox } from "../desktop-bench/sandbox.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "bench-sbx-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("assertInside", () => {
  test("accepts a path inside, rejects .., an absolute outside, and a symlink out", () => {
    const root = tmp();
    const outside = tmp();
    mkdirSync(join(root, "tasks"), { recursive: true });
    expect(() => assertInside(root, join(root, "tasks", "a", "new.txt"))).not.toThrow();
    expect(() => assertInside(root, join(root, "tasks", "..", "..", "x"))).toThrow();
    expect(() => assertInside(root, outside)).toThrow();
    symlinkSync(outside, join(root, "tasks", "link"));
    expect(() => assertInside(root, join(root, "tasks", "link", "f.txt"))).toThrow();
  });
});

describe("resetSandbox", () => {
  test("removes an extra file and restores a deleted fixture", () => {
    const root = tmp();
    const fx = tmp();
    writeFileSync(join(fx, "a.txt"), "A");
    const opts = { root, taskId: "t1", fixtureDir: fx, fixtures: ["a.txt"] };
    const dir = resetSandbox(opts);
    writeFileSync(join(dir, "extra.txt"), "x");
    rmSync(join(dir, "a.txt"));
    resetSandbox(opts);
    expect(existsSync(join(dir, "extra.txt"))).toBe(false);
    expect(existsSync(join(dir, "a.txt"))).toBe(true);
  });

  test("a task id that climbs out is refused", () => {
    const root = tmp();
    expect(() => resetSandbox({ root, taskId: "../x", fixtureDir: root, fixtures: [] })).toThrow();
  });
});

describe("quitApps", () => {
  test("touches only declared ids, never kills, and reports a stuck app", async () => {
    const calls: string[] = [];
    let t = 0;
    const exec = async (argv: readonly string[]) => {
      calls.push(argv.join(" "));
      return { code: 0, out: argv.join(" ").includes("is running") ? "true" : "" };
    };
    const dirty = await quitApps({
      bundleIds: ["com.example.one"],
      exec,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      deadlineMs: 1000,
    });
    expect(dirty).toEqual(["com.example.one"]);
    expect(calls.some((c) => c.includes("quit"))).toBe(true);
    expect(calls.every((c) => c.startsWith("osascript") && c.includes("com.example.one"))).toBe(
      true,
    );
    expect(calls.some((c) => /kill/i.test(c))).toBe(false);
  });

  test("an app that quits is not dirty", async () => {
    let running = true;
    const exec = async (argv: readonly string[]) => {
      const s = argv.join(" ");
      if (s.includes("to quit")) running = false;
      return { code: 0, out: s.includes("is running") ? String(running) : "" };
    };
    const dirty = await quitApps({
      bundleIds: ["com.example.one"],
      exec,
      now: () => 0,
      sleep: async () => {},
      deadlineMs: 1000,
    });
    expect(dirty).toEqual([]);
  });
});
