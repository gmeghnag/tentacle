import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage } from "@tentacle/core";
import { projectKey, projectRealpath, recordFromSnapshot, sessionTitle } from "../src/index.ts";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-sessions-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const messages = (text: string): ChatMessage[] => [
  { role: "user", content: text },
  { role: "assistant", content: "ok" },
];

describe("sessionTitle", () => {
  test("uses the first user message, collapsed and trimmed", () => {
    expect(sessionTitle([{ role: "user", content: "  hello\n  world  " }])).toBe("hello world");
    expect(sessionTitle([{ role: "assistant", content: "x" }])).toBe("(empty)");
    expect(sessionTitle([{ role: "user", content: "a".repeat(200) }]).length).toBe(80);
  });
});

describe("sessionTitle skips tentacle-written notes (docs/feat/clear-keeps-jobs.md, T4)", () => {
  test("a still-running note at the head is not the title", () => {
    const note: ChatMessage = {
      role: "user",
      content: "Background jobs still running: bg-1",
      note: { kind: "still_running" },
    };
    expect(sessionTitle([note, { role: "user", content: "real question" }])).toBe("real question");
    expect(sessionTitle([note])).toBe("(empty)");
  });
});

describe("recordFromSnapshot", () => {
  test("carries metadata and derives the title; preserves createdAt", () => {
    const rec = recordFromSnapshot(
      { id: "s1", messages: messages("do a thing") },
      { cwd: "/work", model: "qwen3", createdAt: 1000 },
    );
    expect(rec).toMatchObject({ id: "s1", cwd: "/work", model: "qwen3", createdAt: 1000 });
    expect(rec.title).toBe("do a thing");
    expect(rec.updatedAt).toBeGreaterThanOrEqual(1000);
  });
});

describe("projectKey", () => {
  test("<basename>-<12 hex>, stable, distinct for distinct paths, symlinks resolved", async () => {
    // Mutation: hash the unresolved path → the symlink gets another key.
    const { mkdir, symlink } = await import("node:fs/promises");
    const a = join(dir, "proj-a");
    await mkdir(a, { recursive: true });
    const link = join(dir, "proj-link");
    await symlink(a, link);
    expect(projectKey(a)).toMatch(/^proj-a-[0-9a-f]{12}$/);
    expect(projectKey(a)).toBe(projectKey(`${a}/`));
    expect(projectKey(link)).toBe(projectKey(a));
    expect(projectKey(join(dir, "proj-b"))).not.toBe(projectKey(a)); // absent: still keyed
    expect(projectKey("/")).toMatch(/^root-[0-9a-f]{12}$/);
  });

  test("POSIX goldens: the key a store is named after does not move (W2)", () => {
    // The hash covers the HOST's resolved path, so these exact values hold on a
    // POSIX host (the supported platforms); win32 keys are the D3 cases below.
    if (process.platform === "win32") {
      return;
    }
    // Today's values, pinned: `<configDir>/sessions/<key>/`, the daemon store and
    // device scopes all read this. A drift here renames every user's store.
    for (const platform of ["linux", "darwin"]) {
      expect(projectKey("/nonexistent-w2/My Repo", { platform })).toBe("My_Repo-717d92f6b775");
      expect(projectKey("/nonexistent-w2/my repo", { platform })).toBe("my_repo-c5f9c862858b");
    }
  });

  test("win32: one key per directory, whatever the case, separators or existence", () => {
    // `realpath` injected: the pure rule is what is tested (a live Windows dir
    // is the PC run's job). A deleted cwd keeps the resolved path, as on POSIX.
    const gone = (): string => {
      throw new Error("ENOENT");
    };
    const live = (p: string): string => p.replaceAll("/", "\\").toUpperCase();
    const w = { platform: "win32" } as const;
    const a = projectKey("C:\\Repo", { ...w, realpath: live });
    // Mutation: drop the fold (case or separator) → these three split apart.
    expect(projectKey("c:/repo/", { ...w, realpath: live })).toBe(a);
    expect(projectKey("C:\\REPO", { ...w, realpath: gone })).toBe(a);
    expect(a).toMatch(/^repo-[0-9a-f]{12}$/); // lower-cased basename
    expect(projectKey("C:\\Repo2", { ...w, realpath: live })).not.toBe(a); // sibling
    expect(projectKey("C:\\", { ...w, realpath: gone })).toMatch(/^root-[0-9a-f]{12}$/);
  });

  test("the default realpath is the native one on win32, plain on POSIX (D3/U1)", () => {
    // `.native` expands an 8.3 short name to the long one, so `C:\PROGRA~1\x`
    // and `C:\Program Files\x` reach ONE key. A short name resolved by the JS
    // `realpathSync` could give two stores for one directory (U1, the PC check).
    expect(projectRealpath("win32")).toBe(realpathSync.native);
    expect(projectRealpath("linux")).toBe(realpathSync);
    expect(projectRealpath("darwin")).toBe(realpathSync);
  });
});
