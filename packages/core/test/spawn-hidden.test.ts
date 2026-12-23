import { describe, expect, test } from "bun:test";
import { type SpawnCall, recordBunSpawn } from "../../../scripts/test/support/fake-bun-spawn.ts";
import { runOwnGit } from "../src/git.ts";
import { withHiddenWindow } from "../src/spawn.ts";

// A daemon started without a console (Windows `detached`) gives every console
// child a NEW VISIBLE console unless the spawn says `windowsHide`. These pin
// the options each daemon-reachable spawn site hands `Bun.spawn`.

describe("withHiddenWindow", () => {
  test("adds windowsHide and leaves the input untouched", () => {
    const options = { stdin: "pipe", stdout: "pipe" };
    expect(withHiddenWindow(options)).toEqual({
      stdin: "pipe",
      stdout: "pipe",
      windowsHide: true,
    });
    expect(options).toEqual({ stdin: "pipe", stdout: "pipe" });
  });
});

describe("git spawn", () => {
  test("runOwnGit's git carries windowsHide", async () => {
    const calls: SpawnCall[] = [];
    const restore = recordBunSpawn(calls);
    try {
      await runOwnGit(["status"], {
        cwd: "/tmp",
        apart: { gitDir: "/tmp/git-dir", workTree: "/tmp/work-tree" },
      });
    } finally {
      restore();
    }
    expect(calls.length).toBe(1);
    expect(calls[0]?.options).toMatchObject({ windowsHide: true });
  });
});
