/**
 * Terminal presence (docs/feat/tentacle-ps.md Design 2 / OD2, T5): the ONE
 * laptop record that says "a TUI is on this session now" — written by the TUI's
 * own process, read by `tentacle ps`, display only.
 *
 * Each block names its mutation (AGENTS §9). The record's NAME carries the
 * process identity (pid + start time), so a dead holder is swept at the next
 * read and never becomes a ghost row; an unknown `v` is refused, reported and
 * left byte-for-byte untouched (AGENTS §7).
 */
import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectPosixMode, posixOnly } from "../../../scripts/test/support/posix-only.ts";
import type { ProcOf } from "../src/pod-resident.ts";
import {
  PRESENCE_VERSION,
  type PresenceTracker,
  presenceDir,
  presencePath,
  readPresence,
  trackPresence,
  withPresence,
} from "../src/tui-presence.ts";

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cli-presence-"));
  dirs.push(dir);
  return dir;
}
process.on("exit", () => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const CWD = "/Users/me/tentacle";
/** A pid the OS does not have (macOS's max is far below this). */
const DEAD_PID = 4_194_304;
/** This test process: `holderAlive` really asks the OS about a pid. */
const PID = process.pid;

/** A process table with exactly the entries a test gives it. */
const procTable =
  (entries: Record<number, string>): ProcOf =>
  (pid) => {
    const start = entries[pid];
    return start === undefined ? undefined : { state: "S", start };
  };

let clock = 1_700_000_000_000;
const now = () => clock;

function trackerFor(configDir: string, pid = PID, start = "s1"): PresenceTracker {
  return trackPresence({
    configDir,
    cwd: CWD,
    place: { kind: "local" },
    pid,
    start,
    now,
  });
}

const live = (configDir: string, procOf: ProcOf) => readPresence(configDir, procOf);

describe("write → read round-trip", () => {
  test("what the TUI wrote is what `ps` reads, and it is 0600 in a 0700 dir", () => {
    // Mutation: drop `mode` on the write → the file is world-readable.
    const configDir = scratch();
    trackerFor(configDir).update({ sessionId: "sess-1", title: "fix login bug" });
    const read = live(configDir, procTable({ [PID]: "s1" }));
    expect(read.problems).toEqual([]);
    expect(read.live).toEqual([
      {
        pid: PID,
        sessionId: "sess-1",
        cwd: CWD,
        place: { kind: "local" },
        turn: "idle",
        since: clock,
        title: "fix login bug",
      },
    ]);
    const path = presencePath(configDir, PID, "s1");
    expect(readFileSync(path, "utf8")).toContain(`"v":${PRESENCE_VERSION}`);
  });

  posixOnly("mode")("0600 in a 0700 dir: nobody else reads what this terminal is doing", () => {
    // Mutation: drop the `mode` options → 0644 / 0755.
    const configDir = scratch();
    trackerFor(configDir).update({ sessionId: "s" });
    expectPosixMode(statSync(presenceDir(configDir)).mode, 0o700);
    expectPosixMode(statSync(presencePath(configDir, PID, "s1")).mode, 0o600);
  });

  test("a title is ONE line, cut to 80 characters (it is a table cell)", () => {
    // Mutation: keep the newline → the table gets a row nobody asked for.
    const configDir = scratch();
    trackerFor(configDir).update({ title: `two\nlines\t${"x".repeat(200)}` });
    const title = live(configDir, procTable({ [PID]: "s1" })).live[0]?.title;
    expect(title?.includes("\n")).toBe(false);
    expect(title?.includes("\t")).toBe(false);
    expect(title?.length).toBeLessThanOrEqual(80);
    expect(title?.startsWith("two lines")).toBe(true);
  });

  test("an update REPLACES the record (atomic temp+rename, never a torn file)", () => {
    const configDir = scratch();
    const tracker = trackerFor(configDir);
    tracker.update({ sessionId: "a" });
    tracker.update({ sessionId: "b", place: { kind: "daemon" } });
    const read = live(configDir, procTable({ [PID]: "s1" }));
    expect(read.live.map((p) => [p.sessionId, p.place])).toEqual([["b", { kind: "daemon" }]]);
    // No temp file is left behind.
    expect(existsSync(`${presencePath(configDir, PID, "s1")}.tmp`)).toBe(false);
  });

  test("`since` moves only when the TURN flips (an idle age is not a repaint age)", () => {
    // Mutation: stamp `since` on every write → `idle 0m` forever.
    const configDir = scratch();
    const tracker = trackerFor(configDir);
    clock += 60_000;
    tracker.update({ sessionId: "s" });
    expect(live(configDir, procTable({ [PID]: "s1" })).live[0]?.since).toBe(clock - 60_000);
    clock += 5_000;
    tracker.update({ turn: "running" });
    expect(live(configDir, procTable({ [PID]: "s1" })).live[0]?.since).toBe(clock);
  });
});

describe("withPresence: `send` says running while the turn runs", () => {
  const session = () => {
    let id: string | null = "s1";
    return {
      controller: {
        get sessionId() {
          return id;
        },
        async *send(): AsyncIterable<unknown> {
          yield "update";
        },
      },
      rename(next: string) {
        id = next;
      },
    };
  };

  test("running at the call, idle (with a new since) when the iterable ends", async () => {
    // Mutation: mark only at the end, or not at all → `ps` shows `idle` during a
    // turn, which is the whole point of the record.
    const configDir = scratch();
    const tracker = trackerFor(configDir);
    const { controller } = session();
    const wrapped = withPresence(controller, tracker);
    const iterable = wrapped.send();
    expect(live(configDir, procTable({ [PID]: "s1" })).live[0]?.turn).toBe("running");
    clock += 30_000;
    const seen: unknown[] = [];
    for await (const update of iterable) seen.push(update);
    expect(seen).toEqual(["update"]);
    const after = live(configDir, procTable({ [PID]: "s1" })).live[0];
    expect(after?.turn).toBe("idle");
    expect(after?.since).toBe(clock);
  });

  test("idle again when the iterable THROWS (`/stop`, a transport error)", async () => {
    // Mutation: `try/finally` → `try/catch` that re-throws before marking →
    // the row says `turn running` forever after a failed turn.
    const configDir = scratch();
    const tracker = trackerFor(configDir);
    const wrapped = withPresence(
      {
        sessionId: "s1",
        // biome-ignore lint/correctness/useYield: the throw is the case under test
        async *send(): AsyncIterable<unknown> {
          throw new Error("turn failed");
        },
      },
      tracker,
    );
    await expect(
      (async () => {
        for await (const _ of wrapped.send()) {
          // Nothing arrives.
        }
      })(),
    ).rejects.toThrow("turn failed");
    expect(live(configDir, procTable({ [PID]: "s1" })).live[0]?.turn).toBe("idle");
  });

  test("`sessionId` is a GETTER on the wrapped controller, never a frozen copy", () => {
    // Mutation: spread the controller instead of proxying → the id stays null
    // for the whole session, so no row ever gets an id.
    const configDir = scratch();
    const { controller, rename } = session();
    const wrapped = withPresence(controller, trackerFor(configDir));
    expect(wrapped.sessionId).toBe("s1");
    rename("s2");
    expect(wrapped.sessionId).toBe("s2");
  });
});

describe("readPresence: what is not ours to use", () => {
  test("a dead holder's file is SWEPT (never a ghost row)", () => {
    // Mutation: keep every file → a SIGKILLed TUI stays listed forever.
    const configDir = scratch();
    trackerFor(configDir, DEAD_PID, "s9").update({ sessionId: "gone" });
    const path = presencePath(configDir, DEAD_PID, "s9");
    expect(existsSync(path)).toBe(true);
    const read = live(configDir, procTable({}));
    expect(read).toEqual({ live: [], problems: [] });
    expect(existsSync(path)).toBe(false);
  });

  test("a pid a STRANGER now holds (another start time) is swept too", () => {
    const configDir = scratch();
    trackerFor(configDir, PID, "aaa0").update({ sessionId: "reused" });
    // The same pid, now a different process: the name's start no longer matches.
    expect(live(configDir, procTable({ [PID]: "bbb1" })).live).toEqual([]);
    expect(existsSync(presencePath(configDir, PID, "aaa0"))).toBe(false);
  });

  test("an unknown `v` is REPORTED and left byte-for-byte untouched", () => {
    // Mutation: overwrite or silently skip it → a TUI of a newer build is
    // invisible with no explanation (AGENTS §7).
    const configDir = scratch();
    mkdirSync(presenceDir(configDir), { recursive: true, mode: 0o700 });
    const path = presencePath(configDir, PID, "s1");
    const body = JSON.stringify({ v: PRESENCE_VERSION + 1, pid: PID, something: "new" });
    writeFileSync(path, body);
    const read = live(configDir, procTable({ [PID]: "s1" }));
    expect(read.live).toEqual([]);
    expect(read.problems).toEqual([{ path, reason: `unknown version ${PRESENCE_VERSION + 1}` }]);
    expect(readFileSync(path, "utf8")).toBe(body);
  });

  test("a broken record of a LIVE pid is reported; a foreign file is ignored", () => {
    const configDir = scratch();
    mkdirSync(presenceDir(configDir), { recursive: true, mode: 0o700 });
    writeFileSync(presencePath(configDir, PID, "s1"), "{not json");
    // Not a presence file's name: not our business, never touched.
    writeFileSync(join(presenceDir(configDir), "notes.txt"), "hello");
    const read = live(configDir, procTable({ [PID]: "s1" }));
    expect(read.problems.map((p) => p.reason)).toEqual(["not valid JSON"]);
    expect(existsSync(join(presenceDir(configDir), "notes.txt"))).toBe(true);
  });

  test("a missing directory is an empty read, not an error", () => {
    expect(live(scratch(), procTable({}))).toEqual({ live: [], problems: [] });
  });
});

describe("remove()", () => {
  test("teardown deletes the record; a second remove is a no-op", () => {
    // Mutation: leave the file → a TUI that quit cleanly still shows up.
    const configDir = scratch();
    const tracker = trackerFor(configDir);
    const path = presencePath(configDir, PID, "s1");
    expect(statSync(path).isFile()).toBe(true);
    tracker.remove();
    expect(existsSync(path)).toBe(false);
    expect(() => tracker.remove()).not.toThrow();
  });

  test("a write into an unwritable place never throws (presence is display only)", () => {
    // Mutation: let the fs error escape → a TUI dies because a file could not
    // be written.
    const configDir = scratch();
    const blocked = join(configDir, "blocked");
    writeFileSync(blocked, "not a directory");
    expect(() => trackerFor(blocked).update({ sessionId: "x" })).not.toThrow();
  });
});
