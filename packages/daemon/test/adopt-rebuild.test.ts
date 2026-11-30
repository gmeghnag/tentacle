import { describe, expect, test } from "bun:test";
import type { KnownLogEntry, LogCursor } from "@tentacle/protocol";
import {
  type OwnerMarker,
  encodeOwnerMarker,
  parseStateFile,
  rebuildFromMarker,
} from "../src/daemon-state-file.ts";
import {
  currentSegment,
  entryLines,
  headerLine,
  parseLogFile,
  tipEntry,
} from "../src/session-log-file.ts";
import { FakeLog, META, asst, user } from "./support/log-fixture.ts";

// docs/feat/remote-access-u0c.md T1: a session the laptop handed over (a
// `host: "daemon"` marker at the log's tip) reloads as the daemon's own, from
// the log alone — and every other shape is refused with a reason, writing
// nothing, so the id stays the laptop's to take back.

const ID = "sv1";
const CWD = "/w";
const NOW = 1700;

function markerOf(head: LogCursor, host: "daemon" | "laptop" = "daemon"): OwnerMarker {
  const parsed = parseStateFile(encodeOwnerMarker({ id: ID, host, logHead: head }), ID);
  if (!parsed.ok) throw new Error(parsed.reason);
  if (parsed.value.kind !== "marker") throw new Error("not a marker");
  return parsed.value.marker;
}

function logOf(entries: readonly KnownLogEntry[], cwd = CWD) {
  const parsed = parseLogFile(headerLine({ id: ID, ...META, cwd }) + entryLines(entries), ID);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed;
}

/** A whole idle session's log: two messages and a hand-set title. */
function idleLog(): { entries: KnownLogEntry[]; parsed: ReturnType<typeof logOf> } {
  const log = new FakeLog("D1");
  const entries = [...log.base([user("hi"), asst("ok")]), log.title("my session")];
  return { entries, parsed: logOf(entries) };
}

describe("rebuildFromMarker (docs/feat/remote-access-u0c.md design 2)", () => {
  test("A1 a tip marker reloads the log's own projection, paired, with the log's title", () => {
    const { parsed } = idleLog();
    const tip = tipEntry(parsed);
    if (tip === undefined) throw new Error("no tip");
    const heads = { seq: tip.seq, id: tip.id };
    const rebuilt = rebuildFromMarker(parsed, markerOf(heads), (c) => c === CWD, NOW);
    if (!rebuilt.ok) throw new Error(rebuilt.reason);
    const segment = currentSegment(parsed);
    expect(rebuilt.value.messages).toEqual(segment.messages);
    expect(rebuilt.value.messages.map((m) => m.content)).toEqual(["hi", "ok"]);
    expect(rebuilt.value.paired).toBe(true);
    expect(rebuilt.value.logHead).toEqual(heads);
    expect(rebuilt.value.title).toEqual({ text: "my session", source: "user" });
    expect(rebuilt.value.lastActiveAt).toBe(NOW);
    expect(rebuilt.value.updatedAt).toBe(NOW);
    // The minimal unit: no turn, no key, no returned entry, no overlay left.
    expect(rebuilt.value.turn).toBeUndefined();
    expect(rebuilt.value.turns).toEqual([]);
    expect(rebuilt.value.enqueueIds).toEqual([]);
    expect(rebuilt.value.returned).toEqual([]);
    // `k` is the whole history and the tail is empty: a re-save writes the same
    // projection, never a doubled one.
    expect(rebuilt.value.logged).toEqual(segment.messages);
  });

  test("A2 a marker whose logHead is NOT the tip is refused (the log holds a write it does not vouch for)", () => {
    const { entries, parsed } = idleLog();
    const middle = entries[1];
    if (middle === undefined) throw new Error("no entry");
    const rebuilt = rebuildFromMarker(
      parsed,
      markerOf({ seq: middle.seq, id: middle.id }),
      (c) => c === CWD,
      NOW,
    );
    expect(rebuilt.ok).toBe(false);
    if (rebuilt.ok) return;
    expect(rebuilt.reason).toContain("is not the log's tip");
  });

  test("A3 a turn still open in the log is refused (a hand-over happens at an idle boundary)", () => {
    const log = new FakeLog("D1");
    const entries = [...log.base([user("hi")]), log.turnStart("t1"), log.msg(asst("ok"))];
    const parsed = logOf(entries);
    const tip = tipEntry(parsed);
    if (tip === undefined) throw new Error("no tip");
    const rebuilt = rebuildFromMarker(
      parsed,
      markerOf({ seq: tip.seq, id: tip.id }),
      (c) => c === CWD,
      NOW,
    );
    expect(rebuilt.ok).toBe(false);
    if (rebuilt.ok) return;
    expect(rebuilt.reason).toContain("turn is still open");
    expect(rebuilt.reason).toContain("t1");
  });

  test("A4 another project's log is refused (the daemon owns one cwd)", () => {
    const { parsed } = idleLog();
    const tip = tipEntry(parsed);
    if (tip === undefined) throw new Error("no tip");
    const rebuilt = rebuildFromMarker(
      parsed,
      markerOf({ seq: tip.seq, id: tip.id }),
      (c) => c === "/elsewhere",
      NOW,
    );
    expect(rebuilt.ok).toBe(false);
    if (rebuilt.ok) return;
    expect(rebuilt.reason).toContain("another project");
  });

  test("A5 a head the log does not hold is refused (a rewrite's rename without its sidecar)", () => {
    const { parsed } = idleLog();
    const rebuilt = rebuildFromMarker(
      parsed,
      markerOf({ seq: 99, id: "gone" }),
      (c) => c === CWD,
      NOW,
    );
    expect(rebuilt.ok).toBe(false);
    if (rebuilt.ok) return;
    expect(rebuilt.reason).toContain("is not the log's tip");
  });

  test("A6 a LAPTOP marker is refused: only the daemon's own hand-over is adopted", () => {
    const { parsed } = idleLog();
    const tip = tipEntry(parsed);
    if (tip === undefined) throw new Error("no tip");
    const rebuilt = rebuildFromMarker(
      parsed,
      markerOf({ seq: tip.seq, id: tip.id }, "laptop"),
      (c) => c === CWD,
      NOW,
    );
    expect(rebuilt.ok).toBe(false);
    if (rebuilt.ok) return;
    expect(rebuilt.reason).toContain("laptop session");
  });
});
