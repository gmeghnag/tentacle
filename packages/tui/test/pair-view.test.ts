/**
 * `/pair`'s view-model (docs/feat/remote-access-pair.md S1.3 tests) — pure, no
 * React and no Ink: the lines, the box they fit in, and which key means what.
 *
 * Each block names the mutation that turns it red.
 */
import { describe, expect, test } from "bun:test";
import type { Key } from "ink";
import {
  PAIR_NO_FEED_LINE,
  PAIR_WAIT_LINE,
  type PairState,
  type PairWindowView,
  pairKey,
  pairLines,
  pairRequestStep,
} from "../src/pair-view.ts";

/** A keypress, as Ink reports it (only the fields the decision reads). */
const keyOf = (patch: Partial<Key> = {}): Key => ({
  upArrow: false,
  downArrow: false,
  leftArrow: false,
  rightArrow: false,
  pageDown: false,
  pageUp: false,
  return: false,
  escape: false,
  ctrl: false,
  shift: false,
  tab: false,
  backspace: false,
  delete: false,
  meta: false,
  ...patch,
});

/** A QR exactly `cols`×`rows`, as `renderUnicodeCompact` would give it. */
const qrOf = (cols: number, rows: number): string =>
  Array.from({ length: rows }, () => "█".repeat(cols)).join("\n");

const NOW = 1_000_000;

const viewOf = (patch: Partial<PairWindowView> = {}): PairWindowView => ({
  payload: "tentacle://pair?v=1&c=ABCDE12345",
  qr: qrOf(71, 36),
  label: "assistant",
  cwd: "/u/assistant",
  expiresAt: NOW + 5 * 60_000,
  ...patch,
});

const showing = (patch: Partial<PairWindowView> = {}): PairState => ({
  kind: "showing",
  view: viewOf(patch),
});

const asking = (
  prompt = "Add 'iPhone' to project assistant? It must show 123 456. [y/N] ",
): PairState => ({
  kind: "asking",
  view: viewOf(),
  prompt,
});

describe("the QR is whole or replaced by the note (OD1)", () => {
  test("71 columns and enough rows: the QR, then the line and the facts", () => {
    // Mutation: paint the QR without asking about the width → 71 cells in a
    // 70-column terminal, and the paste line is pushed off the frame.
    const lines = pairLines(showing(), 71, 36 + 3, NOW);
    expect(lines.slice(0, 36)).toEqual(qrOf(71, 36).split("\n"));
    expect(lines[36]).toBe("tentacle://pair?v=1&c=ABCDE12345");
    expect(lines[37]).toBe("project assistant (/u/assistant) · expires in 5 min");
  });

  test("ONE column short: the note names the size it needs, and no QR cell is shown", () => {
    const lines = pairLines(showing(), 70, 80, NOW);
    expect(lines[0]).toBe(
      "terminal too small for the QR (needs 71×36) — enlarge it, or press c to copy the line",
    );
    expect(lines.join("")).not.toContain("█");
    // The paste line is always reachable.
    expect(lines).toContain("tentacle://pair?v=1&c=ABCDE12345");
  });

  test("ONE row short: the same note, still no cropped code", () => {
    // Mutation: a truncated QR (`slice(0, rows)`) → a code the phone reads half
    // of, which is worse than no code at all. The window needs 36 + 2 rows here.
    const lines = pairLines(showing(), 71, 36 + 1, NOW);
    expect(lines[0]).toContain("terminal too small for the QR");
    expect(lines.join("")).not.toContain("█");
  });

  test("a host that asked for no QR: the line and the facts, and no note", () => {
    const lines = pairLines(showing({ qr: "" }), 40, 20, NOW);
    expect(lines).toEqual([
      "tentacle://pair?v=1&c=ABCDE12345",
      "project assistant (/u/assistant) · expires in 5 min",
    ]);
  });

  test("the offline window names its relay (the daemon must use the same one)", () => {
    const lines = pairLines(showing({ offlineRelay: "wss://relay.example/e2e" }), 120, 60, NOW);
    expect(lines.join("\n")).toContain("through the relay wss://relay.example/e2e");
  });
});

describe("the question is the pair's own words, never reworded", () => {
  test("`asking` prints the prompt verbatim, after the facts", () => {
    const prompt = "Add 'iPhone' to project assistant? It must show 123 456. [y/N] ";
    const lines = pairLines(asking(prompt), 120, 60, NOW);
    expect(lines.at(-1)).toBe(prompt);
  });

  test("`opening` says one thing and no payload yet", () => {
    expect(pairLines({ kind: "opening" }, 80, 20, NOW)).toEqual([
      "[pair] opening a pairing window…",
    ]);
  });

  test("`done` paints nothing: the outcome is a notice", () => {
    expect(pairLines({ kind: "done", code: 0 }, 80, 20, NOW)).toEqual([]);
  });
});

describe("which key means what (OD3)", () => {
  test("`y` answers yes ONLY while the question is up", () => {
    // Mutation: accept `y` in `showing` → a key typed before the claim arrives
    // pairs a phone the human never looked at.
    expect(pairKey(asking(), "y", keyOf())).toBe("yes");
    expect(pairKey(showing(), "y", keyOf())).toBe("swallow");
    expect(pairKey({ kind: "opening" }, "y", keyOf())).toBe("swallow");
  });

  test("`n`, Enter and Esc are all NO while asking", () => {
    expect(pairKey(asking(), "n", keyOf())).toBe("no");
    expect(pairKey(asking(), "", keyOf({ return: true }))).toBe("no");
    expect(pairKey(asking(), "", keyOf({ escape: true }))).toBe("no");
  });

  test("Esc before a claim cancels the window; `c` copies the line", () => {
    expect(pairKey(showing(), "", keyOf({ escape: true }))).toBe("cancel");
    expect(pairKey(showing(), "c", keyOf())).toBe("copy");
  });

  test("Ctrl+C always PASSES, so the TUI's own quit still works", () => {
    // Mutation: consume Ctrl+C while a window is open → the person cannot leave.
    expect(pairKey(asking(), "c", keyOf({ ctrl: true }))).toBe("pass");
    expect(pairKey(showing(), "c", keyOf({ ctrl: true }))).toBe("pass");
    expect(pairKey(null, "c", keyOf({ ctrl: true }))).toBe("pass");
  });

  test("anything else is swallowed: it never reaches the input line", () => {
    expect(pairKey(showing(), "x", keyOf())).toBe("swallow");
    expect(pairKey(asking(), "x", keyOf())).toBe("swallow");
  });
});

describe("what `/pair` does when it is typed (OD2, OD4)", () => {
  test("no feed: the one line naming `tentacle pair` on the hosting computer", () => {
    expect(pairRequestStep({ hasFeed: false, hopBusy: false })).toEqual({
      kind: "line",
      text: PAIR_NO_FEED_LINE,
    });
    expect(PAIR_NO_FEED_LINE).toContain("tentacle pair");
  });

  test("a hop in flight: it waits, so it cannot take the lock the daemon needs (P5)", () => {
    expect(pairRequestStep({ hasFeed: true, hopBusy: true })).toEqual({
      kind: "line",
      text: PAIR_WAIT_LINE,
    });
  });

  test("otherwise it opens the view", () => {
    expect(pairRequestStep({ hasFeed: true, hopBusy: false })).toEqual({ kind: "open" });
  });
});
