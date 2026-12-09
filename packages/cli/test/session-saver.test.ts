import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionRecord } from "@tentacle/agent";
import { info, noticePlainText } from "@tentacle/core";
import { LogSessionStore } from "@tentacle/daemon";
import { createVoice } from "../src/say.ts";
import { SessionSaver, nextSaveState } from "../src/session-saver.ts";
import { recordWrite } from "./session-fixture.ts";
import { plain } from "./support/notice-plain.ts";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tentacle-saver-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const rec = (id: string, updatedAt: number): SessionRecord => ({
  id,
  cwd: "/w",
  model: "m",
  createdAt: 1,
  updatedAt,
  title: id,
  messages: [{ role: "user", content: "hi" }],
});

/** A real store whose writes fail while `failing` holds the error. */
function flakyStore(sub: string) {
  const control: { failing: Error | null } = { failing: null };
  const store = new LogSessionStore(join(dir, sub), {
    io: {
      append: async (path, data) => {
        if (control.failing) {
          throw control.failing;
        }
        await appendFile(path, data);
      },
      writeDurable: async (path, data) => {
        if (control.failing) {
          throw control.failing;
        }
        await writeFile(path, data);
      },
    },
  });
  return { store, control };
}

describe("nextSaveState", () => {
  test("only the ok→failing and failing→ok transitions produce a notice", () => {
    const ok = { failing: false } as const;
    const first = nextSaveState(ok, "abcdef0123456789", { ok: false, error: "ENOSPC" });
    expect(first.state).toEqual({ failing: true, error: "ENOSPC" });
    expect(plain(first.notice)).toContain(
      "Warning · Session not saved — ENOSPC · the conversation continues · tentacle retries after the next turn",
    );
    const again = nextSaveState(first.state, "abcdef0123456789", { ok: false, error: "EIO" });
    expect(again).toEqual({ state: { failing: true, error: "EIO" }, notice: null });
    const back = nextSaveState(again.state, "abcdef0123456789", { ok: true });
    expect(back).toEqual({
      state: { failing: false },
      notice: info("Session saved again"),
    });
    expect(nextSaveState(ok, "x", { ok: true })).toEqual({ state: ok, notice: null });
  });
});

describe("SessionSaver", () => {
  test("a failing store is reported once, recovers loudly, and never leaks an unhandled rejection", async () => {
    // Mutation: make `write` a bare `void this.store.write(update)` → the spy fires.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const { store, control } = flakyStore("flaky");
      const notices: string[] = [];
      const saver = new SessionSaver(store, (t) => notices.push(noticePlainText(t)));
      control.failing = new Error("EACCES: permission denied");
      saver.write(recordWrite(rec("s1", 1)));
      expect(await saver.drain()).toEqual([
        `Warning · Session s1 not saved\n  ⎿ couldn't write ${join(dir, "flaky", "s1.jsonl")}: EACCES: permission denied · the file on disk is from an earlier save\n`,
      ]);
      saver.write(recordWrite(rec("s1", 2))); // still failing: silent
      await saver.drain();
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain(
        `Warning · Session not saved — couldn't write ${join(dir, "flaky", "s1.jsonl")}: EACCES: permission denied · the conversation continues · tentacle retries after the next turn`,
      );
      expect(notices[0]).toContain("s1.jsonl: EACCES: permission denied");

      control.failing = null;
      saver.write(recordWrite(rec("s1", 3)));
      expect(await saver.drain()).toEqual([]);
      expect(notices[1]).toBe("Session saved again");
      const loaded = await store.load("s1");
      // The recovering save landed (a log's updatedAt is its mtime, Q4).
      expect(loaded.status === "ok" ? loaded.record.messages : null).toEqual(rec("s1", 3).messages);
      await Bun.sleep(5);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("failure state is per uid: another session's success is not reported as a recovery", async () => {
    const { store, control } = flakyStore("per-uid");
    const notices: string[] = [];
    const saver = new SessionSaver(store, (t) => notices.push(noticePlainText(t)));
    control.failing = new Error("ENOSPC");
    saver.write(recordWrite(rec("old", 1)));
    await saver.drain();
    control.failing = null;
    saver.write(recordWrite(rec("new", 2)));
    const lines = await saver.drain();
    expect(notices).toHaveLength(1);
    expect(lines).toEqual([
      `Warning · Session old not saved\n  ⎿ couldn't write ${join(dir, "per-uid", "old.jsonl")}: ENOSPC · the file on disk is from an earlier save\n`,
    ]);
  });

  test("drain waits for a save submitted just before it (no sleep needed)", async () => {
    const { store } = flakyStore("drain");
    const saver = new SessionSaver(store, () => {});
    saver.write(recordWrite(rec("d", 7)));
    await saver.drain();
    const loaded = await store.load("d");
    expect(loaded.status === "ok" ? loaded.record.messages : null).toEqual(rec("d", 7).messages);
  });

  test("drain waits for save's own outcome, whatever the store does internally", async () => {
    // Pins the saver's own pending set: a target with no `drain` at all, whose
    // write fails late. Mutation: return before waiting → no line.
    const saver = new SessionSaver(
      {
        write: () => Bun.sleep(20).then(() => Promise.reject(new Error("late EIO"))),
        remove: async () => {},
      },
      () => {},
    );
    saver.write(recordWrite(rec("late", 1)));
    expect(await saver.drain()).toEqual([
      "Warning · Session late not saved\n  ⎿ late EIO · the file on disk is from an earlier save\n",
    ]);
  });

  test("drain renders in the caller's voice (docs/feat/cli-voice.md)", async () => {
    // Mutation: ignore `voice` → no bold-yellow word.
    const saver = new SessionSaver(
      { write: () => Promise.reject(new Error("EIO")), remove: async () => {} },
      () => {},
    );
    saver.write(recordWrite(rec("late", 1)));
    const [line] = await saver.drain({ voice: createVoice({ colour: true }) });
    expect(line).toStartWith("\x1b[1;33mWarning\x1b[22;39m · Session late not saved\n");
  });

  test("a hung save: drain says it is waiting, then gives up and reports it — never hangs", async () => {
    const saver = new SessionSaver(
      {
        write: () => new Promise<void>(() => {}),
        remove: async () => {},
      },
      () => {},
    );
    saver.write(recordWrite(rec("hung", 1)));
    const slow: string[][] = [];
    const started = Date.now();
    const lines = await saver.drain({
      timeoutMs: 60,
      slowMs: 10,
      onSlow: (ids) => slow.push([...ids]),
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(slow).toEqual([["hung"]]);
    expect(lines).toEqual([
      "Warning · Session hung not saved\n  ⎿ gave up waiting after 0s · the file on disk is from an earlier save\n",
    ]);
  });

  test("a fast drain neither calls onSlow nor waits for the timeout", async () => {
    const saver = new SessionSaver({ write: async () => {}, remove: async () => {} }, () => {});
    saver.write(recordWrite(rec("fast", 1)));
    let slowCalls = 0;
    const started = Date.now();
    expect(await saver.drain({ timeoutMs: 5_000, slowMs: 50, onSlow: () => slowCalls++ })).toEqual(
      [],
    );
    expect(Date.now() - started).toBeLessThan(1000);
    await Bun.sleep(80);
    expect(slowCalls).toBe(0);
  });

  test("a throwing notice listener does not turn a handled failure into a crash", async () => {
    const { store, control } = flakyStore("bad-listener");
    const saver = new SessionSaver(store, () => {
      throw new Error("listener broke");
    });
    control.failing = new Error("EROFS");
    saver.write(recordWrite(rec("b", 1)));
    expect(await saver.drain()).toHaveLength(1);
  });

  test("failed(): a save that never reached the store is reported like a failed write (notice + drain)", async () => {
    const notices: string[] = [];
    const saver = new SessionSaver(new LogSessionStore(join(dir, "failed")), (n) =>
      notices.push(noticePlainText(n)),
    );
    saver.failed("abcdef0123", "could not read the history back: connection closed");
    saver.failed("abcdef0123", "again"); // still failing: no second notice
    expect(plain(notices)).toEqual([
      "Warning · Session not saved — could not read the history back: connection closed · the conversation continues · tentacle retries after the next turn",
    ]);
    expect(await saver.drain()).toEqual([
      "Warning · Session abcdef not saved\n  ⎿ again · the file on disk is from an earlier save\n",
    ]);
    saver.write(recordWrite(rec("abcdef0123", 2)));
    expect(await saver.drain()).toEqual([]);
    expect(notices.at(-1)).toBe("Session saved again");
  });

  test("remove (a session deleted elsewhere): after a save in flight, never written back, nothing left to report", async () => {
    // Mutations: `save` ignores `removed` → the late save writes the file again;
    // `settle` ignores it → the failing in-flight save is reported.
    const { store, control } = flakyStore("removed");
    const notices: string[] = [];
    const saver = new SessionSaver(store, (t) => notices.push(noticePlainText(t)));
    saver.write(recordWrite(rec("gone", 1)));
    saver.remove("gone");
    saver.write(recordWrite(rec("gone", 2))); // a turn's late save
    expect(await saver.drain()).toEqual([]);
    expect((await store.load("gone")).status).toBe("absent");
    saver.write(recordWrite(rec("late", 1)));
    saver.remove("late");
    control.failing = new Error("EIO"); // the save in flight fails after the remove
    saver.failed("late", "could not read the history back"); // the deleted session's read
    expect(await saver.drain()).toEqual([]);
    expect(notices).toEqual([]);
    // A failed removal is one notice, never thrown.
    const broken = new SessionSaver(
      {
        write: async () => {},
        remove: () => Promise.reject(new Error("EACCES")),
      },
      (t) => notices.push(noticePlainText(t)),
    );
    broken.remove("abcdef0123");
    expect(await broken.drain()).toEqual([]);
    expect(plain(notices)).toEqual([
      "Warning · Couldn't remove the local copy of the session — EACCES",
    ]);
  });
});

describe("image blobs (docs/feat/attachments-durable.md T6)", () => {
  const png = new TextEncoder().encode("a png");
  const ID = createHash("sha256").update(png).digest("hex");

  test("putBlob lands beside the log; readBlob/blobBytes read it back; drain waits for it", async () => {
    const where = join(dir, "blobs-1");
    const saver = new SessionSaver(new LogSessionStore(where), () => {});
    const landing = saver.putBlob("S", ID, png);
    expect(await saver.drain()).toEqual([]);
    await landing;
    expect(await readdir(join(where, "S.attachments"))).toEqual([ID]);
    const got = await saver.readBlob("S", ID);
    expect(got !== null && Buffer.compare(got, png) === 0).toBe(true);
    expect(saver.blobIndex("S")).toEqual(new Map([[ID, png.length]]));
    expect(await saver.readBlob("S", "f".repeat(64))).toBeNull();
  });

  test("skipped once the uid was removed", async () => {
    const where = join(dir, "blobs-2");
    const saver = new SessionSaver(new LogSessionStore(where), () => {});
    saver.remove("S");
    await saver.putBlob("S", ID, png);
    await saver.drain();
    expect(await readdir(where).catch(() => [])).not.toContain("S.attachments");
  });

  test("a write queued before a remove: the remove follows it — no orphan dir", async () => {
    const where = join(dir, "blobs-3");
    const saver = new SessionSaver(new LogSessionStore(where), () => {});
    const landing = saver.putBlob("S", ID, png);
    saver.remove("S");
    await landing;
    await saver.drain();
    expect(await readdir(where).catch(() => [])).not.toContain("S.attachments");
  });

  test("a failing write rejects (the caller says so); no save state is touched", async () => {
    const notices: string[] = [];
    const saver = new SessionSaver(
      {
        write: async () => {},
        remove: async () => {},
        putBlob: async () => {
          throw new Error("ENOSPC");
        },
      },
      (t) => notices.push(noticePlainText(t)),
    );
    await expect(saver.putBlob("S", ID, png)).rejects.toThrow("ENOSPC");
    expect(await saver.drain()).toEqual([]);
    expect(notices).toEqual([]);
  });
});
