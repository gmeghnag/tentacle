import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SessionRecord, projectKey } from "@tentacle/agent";
import { info, noticePlainText } from "@tentacle/core";
import { LogSessionStore, encodeOwnerMarker } from "@tentacle/daemon";
import { NoticeHub } from "../src/notice-hub.ts";
import { SessionSaver } from "../src/session-saver.ts";
import {
  type TuiSessionOptions,
  type TuiSessions,
  openTuiSessions,
  readSessionRecord,
  runSessionTui,
} from "../src/tui-sessions.ts";
import { recordWrite, saveFixture } from "./session-fixture.ts";
import { plain } from "./support/notice-plain.ts";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tentacle-tui-sessions-"));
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
  // A chosen title (a string one is derived from the messages in a log).
  title: { text: `title ${id}`, source: "user" },
  messages: [{ role: "user", content: `hello ${id}` }],
});

/** The sessions, or a failed test when `openTuiSessions` said "don't start". */
function opened(result: TuiSessions | { readonly exit: number }): TuiSessions {
  if ("exit" in result) {
    throw new Error(`not started: exit ${result.exit}`);
  }
  return result;
}

/** Subscribe like the TUI does, collecting what reaches it. */
function received(options: TuiSessionOptions): string[] {
  const seen: string[] = [];
  options.notices.onNotice((text) => seen.push(noticePlainText(text)));
  return seen;
}

describe("openTuiSessions", () => {
  test("without --resume: fresh, nothing written", async () => {
    const out: string[] = [];
    const sessions = await openTuiSessions(
      { root: join(dir, "fresh"), cwd: "/w" },
      { wanted: false },
      (l) => out.push(l),
    );
    expect(opened(sessions).resume).toBeNull();
    expect(out).toEqual([]);
  });

  test("`live` (a detached run's session): a uid with no record says nothing; its record still loads", async () => {
    // docs/feat/detached-handover.md. Mutation: ignore `live` → "starting fresh" for a live session.
    const uid = "77777777-7777-4777-8777-777777777777";
    const out: string[] = [];
    const root = join(dir, "live");
    const none = opened(
      await openTuiSessions({ root, cwd: "/w" }, { wanted: true, uid, live: true }, (l) =>
        out.push(l),
      ),
    );
    expect(none.resume).toBeNull();
    expect(out).toEqual([]);
    await saveFixture(new LogSessionStore(join(root, projectKey("/w"))), rec(uid, 5));
    const some = opened(
      await openTuiSessions({ root, cwd: "/w" }, { wanted: true, uid, live: true }, (l) =>
        out.push(l),
      ),
    );
    expect(some.resume?.id).toBe(uid);
    // Round 6: no `[resume] <uid> — <title>` line for a live run's record.
    // Mutation: print it again → `out` is not empty.
    expect(out).toEqual([]);
    // Without `live`, the absent line stands.
    await openTuiSessions(
      { root, cwd: "/w" },
      { wanted: true, uid: "88888888-8888-4888-8888-888888888888" },
      (l) => out.push(l),
    );
    expect(out.join("")).toContain("starting a new one");
  });

  test("`implicit` (the run's own conversation, re-opened for an attach): no line, warnings kept", async () => {
    // docs/feat/detach-small-fixes.md item 5. Mutation: print the line for an
    // implicit uid -> the `[resume] <uid> — <title>` survives exit again.
    const root = join(dir, "implicit");
    const uid = "99999999-9999-4999-8999-999999999999";
    await saveFixture(new LogSessionStore(join(root, projectKey("/w"))), rec(uid, 5));
    const out: string[] = [];
    const sessions = opened(
      await openTuiSessions({ root, cwd: "/w" }, { wanted: true, uid, implicit: true }, (l) =>
        out.push(l),
      ),
    );
    expect(sessions.resume?.id).toBe(uid);
    expect(out).toEqual([]);
    // Its failures are still printed (a warning here needs the LIST branch, which
    // an explicit uid never takes): an unreadable log stays fatal and loud.
    await writeFile(new LogSessionStore(join(root, projectKey("/w"))).file(uid), "{trunc");
    const loud: string[] = [];
    const refused = await openTuiSessions(
      { root, cwd: "/w" },
      { wanted: true, uid, implicit: true },
      (l) => loud.push(l),
    );
    expect(refused).toEqual({ exit: 1 });
    expect(loud).toHaveLength(1);
    expect(loud[0]).toContain(`Error · Couldn't resume session ${uid.slice(0, 6)}\n`);
  });

  test('`implicit` with no record says nothing (like `live`), never "starting fresh"', async () => {
    // Unreachable from `main.ts` (it passes `implicit` only for a record it read),
    // kept honest so the rule is the flag's, not the caller's.
    const out: string[] = [];
    const none = opened(
      await openTuiSessions(
        { root: join(dir, "implicit-none"), cwd: "/w" },
        { wanted: true, uid: "aaaaaaaa-9999-4999-8999-999999999999", implicit: true },
        (l) => out.push(l),
      ),
    );
    expect(none.resume).toBeNull();
    expect(out).toEqual([]);
  });

  test("without `implicit`, the same reopen still announces the session", async () => {
    // The control: the person typed the uid, so its name is the point.
    const root = join(dir, "explicit");
    const uid = "bbbbbbbb-9999-4999-8999-999999999999";
    await saveFixture(new LogSessionStore(join(root, projectKey("/w"))), rec(uid, 5));
    const out: string[] = [];
    await openTuiSessions({ root, cwd: "/w" }, { wanted: true, uid }, (l) => out.push(l));
    expect(out).toEqual([`Resuming ${uid.slice(0, 6)} · title ${uid}\n`]);
  });

  test("a startup notice (model.titleModel without autoTitle) reaches the TUI once, never a raw write", async () => {
    // docs/feat/session-titles.md follow-up 1. Mutation: drop the queueing → the TUI gets nothing.
    const out: string[] = [];
    const notice = "model.titleModel is set but model.autoTitle is false; titles are not generated";
    const open = opened(
      await (openTuiSessions as (...args: unknown[]) => ReturnType<typeof openTuiSessions>)(
        { root: join(dir, "startup"), cwd: "/w" },
        { wanted: false },
        (l: string) => out.push(l),
        undefined,
        [info(notice)],
      ),
    );
    let seen: string[] = [];
    await runSessionTui(open, {
      start: async (options) => {
        seen = received(options);
      },
      teardown: () => {},
      write: (l) => out.push(l),
    });
    expect(seen).toEqual([notice]);
    expect(out).toEqual([]);
  });

  test("--resume with a skipped file: the warning is written pre-mount AND reaches the TUI", async () => {
    // Mutation: drop the `notices.notify` of resume warnings → the TUI gets nothing.
    const d = join(dir, "skipped");
    await saveFixture(new LogSessionStore(join(d, projectKey("/w"))), rec("old", 1));
    await writeFile(join(d, projectKey("/w"), "newer.jsonl"), "{trunc");
    const out: string[] = [];
    const sessions = await openTuiSessions(
      { root: d, cwd: "/w" },
      { wanted: true, latest: true },
      (l) => out.push(l),
    );
    const open = opened(sessions);
    expect(open.resume?.id).toBe("old");
    expect(plain(out[0])).toContain("Skipped 1 unreadable session file(s)");
    expect(out[1]).toBe("Resuming old · title old\n");
    let seen: string[] = [];
    await runSessionTui(open, {
      start: async (options) => {
        seen = received(options);
      },
      teardown: () => {},
      write: () => {},
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("newer.jsonl");
  });

  test("an unreadable requested session: null (don't start), reason written", async () => {
    const d = join(dir, "fatal");
    await saveFixture(new LogSessionStore(join(d, projectKey("/w"))), rec("bad", 1));
    await writeFile(join(d, projectKey("/w"), "bad.jsonl"), "[]\n");
    const out: string[] = [];
    expect(
      await openTuiSessions({ root: d, cwd: "/w" }, { wanted: true, uid: "bad" }, (l) =>
        out.push(l),
      ),
    ).toEqual({ exit: 1 });
    expect(out[0]).toContain("Error · Couldn't resume session bad\n");
  });
});

// `--resume` / `--continue` and the picker (docs/feat/resume-picker.md).
describe("openTuiSessions: choosing the session", () => {
  async function twoSessions(name: string): Promise<string> {
    const d = join(dir, name);
    const store = new LogSessionStore(join(d, projectKey("/w")));
    await saveFixture(store, rec("older", 1000));
    await saveFixture(store, rec("newer", 2000));
    await store.drain();
    return d;
  }

  test("--resume on a terminal: the picked session resumes", async () => {
    const d = await twoSessions("picked");
    const out: string[] = [];
    const sessions = await openTuiSessions(
      { root: d, cwd: "/w" },
      { wanted: true },
      (l) => out.push(l),
      async () => "older",
    );
    expect(opened(sessions).resume?.id).toBe("older");
    expect(out).toEqual(["Resuming older · title older\n"]);
  });

  test("--continue: the newest, silently, even with a picker available", async () => {
    // Mutation: let `latest` fall through to the picker → "older" resumes.
    const d = await twoSessions("continue");
    const out: string[] = [];
    const sessions = await openTuiSessions(
      { root: d, cwd: "/w" },
      { wanted: true, latest: true },
      (l) => out.push(l),
      async () => "older",
    );
    expect(opened(sessions).resume?.id).toBe("newer");
    expect(out).toEqual(["Resuming newer · title newer\n"]);
  });

  test("--resume with no terminal (no picker): the newest, and a line says why", async () => {
    // Mutation: drop the line → a silent fallback to another session than asked.
    const d = await twoSessions("no-tty");
    const out: string[] = [];
    const sessions = await openTuiSessions({ root: d, cwd: "/w" }, { wanted: true }, (l) =>
      out.push(l),
    );
    expect(opened(sessions).resume?.id).toBe("newer");
    expect(out).toEqual([
      "No terminal for the picker · resuming the newest session\n",
      "Resuming newer · title newer\n",
    ]);
  });

  test("cancelled in the picker: don't start, exit 0, silent, nothing saved", async () => {
    // Mutation: return the sessions on cancel → the TUI starts fresh after Esc.
    const d = await twoSessions("cancelled");
    const out: string[] = [];
    const sessions = await openTuiSessions(
      { root: d, cwd: "/w" },
      { wanted: true },
      (l) => out.push(l),
      async () => null,
    );
    expect(sessions).toEqual({ exit: 130 });
    expect(out).toEqual([]);
  });

  test("a picker that throws: don't start, exit 1, the reason written", async () => {
    const d = await twoSessions("picker-throws");
    const out: string[] = [];
    const sessions = await openTuiSessions(
      { root: d, cwd: "/w" },
      { wanted: true },
      (l) => out.push(l),
      async () => {
        throw new Error("no raw mode");
      },
    );
    expect(sessions).toEqual({ exit: 1 });
    expect(out).toEqual(["Error · Couldn't show the session picker\n  ⎿ no raw mode\n"]);
  });
});

describe("runSessionTui", () => {
  test("start gets the notices + resume history; teardown, then the drain, run after it — in order", async () => {
    // Mutation: drop the drain from runSessionTui's finally → no "not saved" line.
    const d = join(dir, "order");
    await saveFixture(new LogSessionStore(join(d, projectKey("/w"))), rec("r", 1));
    const sessions = await openTuiSessions(
      { root: d, cwd: "/w" },
      { wanted: true, uid: "r" },
      () => {},
    );
    if ("exit" in sessions) {
      throw new Error("unreachable");
    }
    const log: string[] = [];
    await runSessionTui(sessions, {
      start: async (options) => {
        log.push(`start resume=${options.resumeMessages?.map((m) => m.content).join("|")}`);
        expect(options.notices).toBe(sessions.notices);
        // A save that fails while the TUI is up (an invalid uid is rejected by the store).
        sessions.saver.write(recordWrite({ ...rec("r", 2), id: "../bad" }));
      },
      teardown: () => {
        log.push("teardown");
      },
      write: (line) => log.push(`write ${line.trim()}`),
    });
    expect(log[0]).toBe("start resume=hello r");
    expect(log[1]).toBe("teardown");
    expect(log[2]).toContain("write Warning · Session ../bad not saved");
    expect(log).toHaveLength(3);
  });

  test("a throwing teardown still drains (and reports) the saves; the error still propagates", async () => {
    // Mutation: put the drain after `await teardown()` without the inner finally → no line.
    const sessions = await openTuiSessions(
      { root: join(dir, "throwing"), cwd: "/w" },
      { wanted: false },
      () => {},
    );
    if ("exit" in sessions) {
      throw new Error("unreachable");
    }
    const out: string[] = [];
    const run = runSessionTui(sessions, {
      start: async () => {
        sessions.saver.write(recordWrite({ ...rec("x", 1), id: "../nope" }));
      },
      teardown: () => {
        throw new Error("dispose blew up");
      },
      write: (line) => out.push(line),
    });
    await expect(run).rejects.toThrow("dispose blew up");
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("Warning · Session ../nop not saved");
  });

  test("a throwing start (TUI crash) still tears down and drains", async () => {
    const d = join(dir, "start-throws");
    const sessions = await openTuiSessions({ root: d, cwd: "/w" }, { wanted: false }, () => {});
    if ("exit" in sessions) {
      throw new Error("unreachable");
    }
    let tornDown = false;
    const run = runSessionTui(sessions, {
      start: async () => {
        sessions.saver.write(recordWrite(rec("kept", 5)));
        throw new Error("ink crashed");
      },
      teardown: () => {
        tornDown = true;
      },
      write: () => {},
    });
    await expect(run).rejects.toThrow("ink crashed");
    expect(tornDown).toBe(true);
    const loaded = await new LogSessionStore(join(d, projectKey("/w"))).load("kept");
    // A log's updatedAt is its mtime (Q4): the property is that the save landed.
    expect(loaded.status === "ok" ? loaded.record.messages : null).toEqual(rec("kept", 5).messages);
  });

  test("a slow drain says it is waiting, after the TUI is gone", async () => {
    const notices = new NoticeHub();
    const sessions = {
      notices,
      saver: new SessionSaver({ write: () => Bun.sleep(50), remove: async () => {} }, (t) =>
        notices.notify(t),
      ),
      resume: null,
      // The store is only a READER's seam for a hop (D1 step 4b): this rig's
      // saver writes a fake target, so the store is never touched.
    } as unknown as TuiSessions;
    const out: string[] = [];
    await runSessionTui(sessions, {
      start: async () => {
        sessions.saver.write(recordWrite(rec("s", 1)));
      },
      teardown: () => {},
      write: (line) => out.push(line),
      drain: { slowMs: 10, timeoutMs: 5_000 },
    });
    expect(out).toEqual(["Saving session s…\n"]);
  });
});

describe("a stale save (docs/fix/detach-live.md Q6 → docs/feat/session-log-laptop-store.md)", () => {
  test("another writer's shorter copy never drops the longer history silently: it goes aside first, the TUI is told", async () => {
    // Two writers (two TUIs' stores) of one session, both saving a whole history.
    // Mutation: skip the containment check in the store's `write` → no aside, no notice.
    const uid = "99999999-9999-4999-8999-999999999999";
    const root = join(dir, "q6");
    const first = opened(await openTuiSessions({ root, cwd: "/w" }, { wanted: false }, () => {}));
    const second = opened(await openTuiSessions({ root, cwd: "/w" }, { wanted: false }, () => {}));
    const seen: string[] = [];
    second.notices.onNotice((text) => seen.push(noticePlainText(text)));
    const long: SessionRecord = {
      ...rec(uid, 1),
      messages: [
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
      ],
    };
    first.saver.write(recordWrite(long));
    await first.saver.drain();
    second.saver.write(recordWrite({ ...long, messages: long.messages.slice(0, 1) }));
    expect(await second.saver.drain()).toEqual([]);
    const text = seen.join("\n");
    expect(text).toMatch(
      /^Warning · Part of this session is kept in .*\.aside — the file held a history this copy does not contain$/,
    );
    expect(text).toContain(uid.slice(0, 8));
    // The longer history is in the aside file (a log too), whole.
    const asidePath = /kept in (\S+\.aside)/.exec(text)?.[1] ?? "";
    const aside = await readFile(asidePath, "utf8");
    expect(aside).toContain('"content":"a"');
    expect(aside).toContain('"content":"b"');
  });
});

describe("readSessionRecord (docs/fix/detach-live.md R8)", () => {
  const uid = "88888888-8888-4888-8888-888888888888";
  test("the file as it is NOW: absent → null, present → the record, unusable → rejects", async () => {
    const root = join(dir, "read-now");
    const where = { root, cwd: "/w" };
    expect(await readSessionRecord(where, uid)).toBeNull();
    const store = new LogSessionStore(join(root, projectKey("/w")));
    await saveFixture(store, rec(uid, 5));
    expect((await readSessionRecord(where, uid))?.updatedAt).toBe(5);
    await writeFile(join(root, projectKey("/w"), `${uid}.jsonl`), "{ not json\n");
    await expect(readSessionRecord(where, uid)).rejects.toThrow(/could not read/);
  });
});

// docs/feat/remote-access-u0b.md design 2: the dir the daemon writes in is the
// laptop's own, so the laptop VIEW is what keeps a daemon session out of
// `--continue`, the picker and `--resume`.
describe("the laptop view of the shared store (docs/feat/remote-access-u0b.md)", () => {
  const hosted = "99999999-9999-4999-8999-999999999999";

  /** One laptop session ("mine", older) beside a DAEMON-owned one (newer: only ownership keeps it out). */
  async function shared(name: string): Promise<string> {
    const d = join(dir, name);
    const store = new LogSessionStore(join(d, projectKey("/w")));
    await saveFixture(store, rec("mine", 1000));
    await saveFixture(store, rec(hosted, 9000));
    await writeFile(
      join(d, projectKey("/w"), `${hosted}.state.json`),
      encodeOwnerMarker({ id: hosted, host: "daemon", logHead: { seq: 1, id: "inc/1" } }),
    );
    await store.drain();
    return d;
  }

  test("--continue takes the laptop's session, never the daemon's newer one", async () => {
    // Mutation: build the store WITHOUT the factory (`new LogSessionStore(dir)`)
    // → the daemon's session is resumed (`owned` proves the filter, not the order).
    const d = await shared("shared-continue");
    const out: string[] = [];
    const sessions = await openTuiSessions(
      { root: d, cwd: "/w" },
      { wanted: true, latest: true },
      (l) => out.push(l),
    );
    expect(opened(sessions).resume?.id).toBe("mine");
    expect(out).toEqual(["Resuming mine · title mine\n"]);
  });

  test("--resume on a daemon-owned uid from `run`/`attach`: refused, naming the way in", async () => {
    // RA6′ D5: a pod is never seeded from a daemon session. Mutation: drop the
    // `hosted` refusal → the `load` filter's fatal line instead (or worse, an open).
    const d = await shared("shared-resume");
    const out: string[] = [];
    const result = await openTuiSessions(
      { root: d, cwd: "/w" },
      { wanted: true, uid: hosted },
      (l) => out.push(l),
    );
    expect(result).toEqual({ exit: 1 });
    expect(out.join("")).toBe(
      `Error · Session ${hosted.slice(0, 6)} is hosted by the daemon\ntentacle --resume ${hosted}\n`,
    );
    await expect(readSessionRecord({ root: d, cwd: "/w" }, hosted)).rejects.toThrow(
      /hosted by tentacle daemon/,
    );
  });

  test("--resume on a daemon-owned uid from the TUI: carried out as `hosted`, nothing loaded or written", async () => {
    // RA6′ D1: the TUI attaches to the daemon instead of starting a copy here.
    // Mutation: return `resume: record` (or load it) → the laptop view refuses.
    const d = await shared("shared-attach");
    const out: string[] = [];
    const sessions = opened(
      await openTuiSessions(
        { root: d, cwd: "/w" },
        { wanted: true, uid: hosted },
        (l) => out.push(l),
        undefined,
        [],
        { hosted: "attach" },
      ),
    );
    expect(sessions.hosted).toBe(hosted);
    expect(sessions.resume).toBeNull();
    expect(out).toEqual([]);
  });
});
