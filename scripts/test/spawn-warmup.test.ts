import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { warmSpawnSyncLoop } from "../test-spawn-warmup.ts";

describe("warmSpawnSyncLoop", () => {
  test("on Linux it runs one spawnSync, all stdio ignored", () => {
    const calls: unknown[][] = [];
    expect(warmSpawnSyncLoop("linux", (...args) => calls.push(args))).toBe(true);
    expect(calls).toEqual([[["true"], { stdio: ["ignore", "ignore", "ignore"] }]]);
  });

  test("elsewhere it spawns nothing", () => {
    for (const platform of ["darwin", "win32"] as const) {
      let called = false;
      expect(
        warmSpawnSyncLoop(platform, () => {
          called = true;
        }),
      ).toBe(false);
      expect(called).toBe(false);
    }
  });
});

// The property the fix stands on: under the real preload, spawnSync's isolated epoll
// loop already exists when a test file's own code starts — its first spawnSync opens
// no new epoll fd. Linux only (/proc, epoll); a fresh `bun test` process, so no earlier
// file in this worker can have created the loop already.
describe.if(process.platform === "linux")("the preload creates spawnSync's loop first", () => {
  test("a test file's first spawnSync opens no new eventpoll fd", () => {
    const dir = mkdtempSync(join(tmpdir(), "spawn-warmup-"));
    try {
      writeFileSync(
        join(dir, "probe.test.ts"),
        `import { expect, test } from "bun:test";
import { readdirSync, readlinkSync } from "node:fs";
const epolls = () =>
  readdirSync("/proc/self/fd").filter((fd) => {
    try { return readlinkSync("/proc/self/fd/" + fd) === "anon_inode:[eventpoll]"; } catch { return false; }
  });
test("probe", () => {
  const before = epolls();
  Bun.spawnSync(["true"], { stdio: ["ignore", "ignore", "ignore"] });
  expect(epolls()).toEqual(before);
});
`,
      );
      const preload = resolve(import.meta.dir, "../test-preload.ts");
      const run = Bun.spawnSync(
        [process.execPath, "test", "--preload", preload, "./probe.test.ts"],
        {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const output = run.stderr.toString() + run.stdout.toString();
      // On failure the probe's own output is the diff: the eventpoll fds before and after.
      expect({
        exit: run.exitCode,
        output: output.includes(" 1 pass") ? "1 pass" : output,
      }).toEqual({
        exit: 0,
        output: "1 pass",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
