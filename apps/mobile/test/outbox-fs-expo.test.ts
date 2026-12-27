/**
 * The Expo `OutboxFs` adapter over a `File` with expo-file-system 58's real
 * semantics: `write` and `move` are `AsyncFunction`s (the native work lands
 * LATER, and a failure rejects). Review — S5 (second reviewer), finding 1: the
 * adapter dropped both promises, so `save()` answered `true` before anything
 * was on disk — and also when the write failed.
 *
 * Mutations, each applied once and seen red (Execution — S5 second-review
 * round 2): drop the `await` on `write` → "write resolves after the native
 * write landed" + "a failed native write rejects"; drop it on `move` → the
 * rename pair.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import type { OutboxFs } from "../src/outbox-store.ts";

/** The device's files, as the fake native side sees them. */
const disk = new Map<string, string>();
/** Paths whose next native write / move fails (a full disk, a locked file). */
const failing = new Set<string>();
const later = () => new Promise<void>((r) => setTimeout(r, 2));

class FakeFile {
  constructor(readonly uri: string) {}
  get exists(): boolean {
    return disk.has(this.uri);
  }
  async text(): Promise<string> {
    const t = disk.get(this.uri);
    if (t === undefined) throw new Error("missing");
    return t;
  }
  create(): void {
    if (failing.has(`create:${this.uri}`)) throw new Error("create failed");
    disk.set(this.uri, "");
  }
  async write(text: string): Promise<void> {
    await later();
    if (failing.has(`write:${this.uri}`)) throw new Error("write failed");
    disk.set(this.uri, text);
  }
  async move(to: FakeFile): Promise<void> {
    await later();
    if (failing.has(`move:${this.uri}`)) throw new Error("move failed");
    const t = disk.get(this.uri);
    if (t === undefined) throw new Error("missing");
    disk.delete(to.uri);
    disk.delete(this.uri);
    disk.set(to.uri, t);
  }
  delete(): void {
    disk.delete(this.uri);
  }
}

let fs: OutboxFs;
let store: typeof import("../src/sensor-outbox-store.ts");

beforeAll(async () => {
  mock.module("expo-file-system", () => ({
    File: FakeFile,
    Directory: class {
      constructor(readonly uri: string) {}
      get exists() {
        return true;
      }
      list() {
        return [];
      }
    },
    Paths: { document: "file:///doc" },
  }));
  fs = (await import("../src/outbox-fs-expo.ts")).createExpoOutboxFs();
  store = await import("../src/sensor-outbox-store.ts");
});

describe("outbox-fs-expo over an async native File", () => {
  test("write resolves after the native write landed", async () => {
    disk.clear();
    await fs.write("file:///doc/a.tmp", "hello");
    expect(disk.get("file:///doc/a.tmp")).toBe("hello");
  });

  test("a failed native write rejects", async () => {
    disk.clear();
    failing.add("write:file:///doc/b.tmp");
    try {
      await expect(fs.write("file:///doc/b.tmp", "x")).rejects.toThrow("write failed");
    } finally {
      failing.clear();
    }
  });

  test("rename resolves after the native move landed", async () => {
    disk.clear();
    disk.set("file:///doc/c.tmp", "v");
    await fs.rename("file:///doc/c.tmp", "file:///doc/c");
    expect(disk.get("file:///doc/c")).toBe("v");
    expect(disk.has("file:///doc/c.tmp")).toBe(false);
  });

  test("a failed native move rejects", async () => {
    disk.clear();
    disk.set("file:///doc/d.tmp", "v");
    failing.add("move:file:///doc/d.tmp");
    try {
      await expect(fs.rename("file:///doc/d.tmp", "file:///doc/d")).rejects.toThrow("move failed");
    } finally {
      failing.clear();
    }
  });

  test("the sensor store over it: a failed write answers false, a good one is on disk first", async () => {
    disk.clear();
    const { createSensorOutboxStore, sensorOutboxPaths } = store;
    const { emptyOutbox } = await import("@tentacle/core");
    const paths = sensorOutboxPaths("file:///doc");
    const protectedAt: (string | undefined)[] = [];
    const s = createSensorOutboxStore(fs, "file:///doc", {
      afterWrite: async (path) => {
        // `protect` must see the moved file, never a missing path.
        protectedAt.push(disk.get(path));
      },
    });
    failing.add(`write:${paths.state}.tmp`);
    expect(await s.save(emptyOutbox())).toBe(false);
    failing.clear();
    expect(disk.has(paths.state)).toBe(false);
    expect(await s.save(emptyOutbox())).toBe(true);
    expect(disk.get(paths.state)).toContain('"schemaVersion"');
    expect(protectedAt).toHaveLength(1);
    expect(protectedAt[0]).toContain('"schemaVersion"');
  });
});
