import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type FileHandle, mkdtemp, open, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { currentSegment, parseLogFile } from "../src/session-log-file.ts";
import { LogSessionStore } from "../src/session-log-store.ts";
import { FakeLog, FakeReader, asst, user } from "./support/log-fixture.ts";

// docs/feat/windows-persistence-fs.md, "session-log-store-held": a §7 replace
// while ANOTHER handle holds the target. On POSIX that rename just lands; on
// win32 it fails with EPERM while any handle is open, so the write must retry
// and land once the holder closes (and, past the budget, fail loudly with the
// old bytes untouched). Real fs, real handle: this file is red natively before
// the retry is wired and green after.

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "harness-log-held-"));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});
let n = 0;
const fresh = (): string => join(root, `d${++n}`);

/** Poll `cond` until it holds; a timeout THROWS (§9: never a fixed sleep). */
async function until(what: string, cond: () => boolean | Promise<boolean>, ms = 10_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await cond()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** A temp of the given final file is on disk (`.<name>.tmp-<pid>-<hex>`). */
async function tempSeen(dir: string, file: string): Promise<boolean> {
  const prefix = `.${basename(file)}.tmp-`;
  return (await readdir(dir)).some((name) => name.startsWith(prefix));
}

/** Open the target and keep the handle: on win32 that blocks a rename over it. */
function hold(path: string): Promise<FileHandle> {
  return open(path, "r");
}

/**
 * Run `write` while `target` is held, releasing the holder once the write has
 * staged its temp (the first rename attempt is then behind us) or already
 * settled. Never a fixed sleep, and never a probe of a private field.
 */
async function writeWhileHeld(
  dir: string,
  target: string,
  write: () => Promise<void>,
): Promise<void> {
  const holder = await hold(target);
  let settled = false;
  const running = write().finally(() => {
    settled = true;
  });
  try {
    await until("the write to settle or to stage its temp", async () => {
      return settled || (await tempSeen(dir, target));
    });
  } finally {
    await holder.close();
  }
  await running;
}

describe("a §7 replace over a held target (docs/feat/windows-persistence-fs.md F1/F2)", () => {
  test("(a) the state file, held and released mid-write: it lands with the new bytes", async () => {
    const where = fresh();
    const store = new LogSessionStore(where);
    const log = new FakeLog("D1");
    await store.write(new FakeReader("s").read(log.base([user("a")]), "cold"));
    await store.writeState("s", "state-1");

    await writeWhileHeld(where, store.stateFile("s"), () => store.writeState("s", "state-2"));

    expect(await readFile(store.stateFile("s"), "utf8")).toBe("state-2");
    expect(await tempSeen(where, store.stateFile("s"))).toBe(false);
  });

  test("(b) a log REPLACE (a compaction), held and released mid-write: it lands, the kept segment survives whole", async () => {
    const where = fresh();
    const store = new LogSessionStore(where, { keepSuperseded: true });
    const log = new FakeLog("D1");
    const reader = new FakeReader("s");
    const old = [user("a"), asst("b")];
    await store.write(reader.read(log.base(old), "cold"));
    const before = await readFile(store.file("s"), "utf8");

    await writeWhileHeld(where, store.file("s"), () =>
      store.write(reader.read([log.msg(user("c")), ...log.base([user("summary")], "compact")])),
    );

    const after = await readFile(store.file("s"), "utf8");
    expect(after).not.toBe(before);
    const file = parseLogFile(after, "s");
    if (!file.ok) throw new Error(file.reason);
    // The containment rule held through the retry: kept history is whole (the
    // first segment with the message written on it), and the current segment
    // is the new read's.
    expect(file.segments.map((s) => s.base.reason)).toEqual(["create", "compact"]);
    expect(file.segments[0]?.messages).toEqual([...old, user("c")]);
    expect(currentSegment(file).messages).toEqual([user("summary")]);
    expect(file.torn).toBe(0);
    expect(await tempSeen(where, store.file("s"))).toBe(false);
  });

  test("(c) held PAST the budget: win32 fails loudly with the old bytes and no temp; POSIX lands at once", async () => {
    const where = fresh();
    const store = new LogSessionStore(where);
    const log = new FakeLog("D1");
    await store.write(new FakeReader("s").read(log.base([user("a")]), "cold"));
    await store.writeState("s", "state-1");
    const before = await readFile(store.stateFile("s"), "utf8");
    const holder = await hold(store.stateFile("s"));
    try {
      if (process.platform === "win32") {
        // No handle ever closes: the retry exhausts and the LAST EPERM surfaces.
        await expect(store.writeState("s", "state-2")).rejects.toThrow(/EPERM/);
        expect(await readFile(store.stateFile("s"), "utf8")).toBe(before);
        expect(await tempSeen(where, store.stateFile("s"))).toBe(false);
      } else {
        // POSIX: one rename, no sleep, no failure.
        await store.writeState("s", "state-2");
        expect(await readFile(store.stateFile("s"), "utf8")).toBe("state-2");
      }
    } finally {
      await holder.close();
    }
  }, 30_000);
});
