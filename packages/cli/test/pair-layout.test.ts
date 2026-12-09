import { describe, expect, test } from "bun:test";
import {
  PLAIN_STYLE,
  layoutPairConfirm,
  layoutPairWindow,
  pairStyleFor,
} from "../src/pair-layout.ts";

const hasControl = (s: string) =>
  [...s].some((c) => {
    const n = c.charCodeAt(0);
    return (n < 32 && n !== 10) || n === 127;
  });
const QR = Array.from({ length: 18 }, () => "█".repeat(37)).join("\n");
const view = { qr: QR, label: "assistant", cwd: "/home/me/assistant", minutes: 5 };
const plain = (columns: number | undefined) => ({ colour: false, columns });
const all = (w: { before: string[]; after: string[] }) => [...w.before, ...w.after];

describe("layoutPairWindow", () => {
  for (const columns of [120, 80]) {
    test(`${columns} columns: QR beside the instructions`, () => {
      const w = layoutPairWindow(view, plain(columns));
      const qrRows = w.before.filter((l) => l.startsWith("  █"));
      expect(qrRows.length).toBe(18);
      const row3 = w.before[3] ?? "";
      expect(row3.startsWith("  █")).toBe(true);
      expect(row3).toContain("Pair a phone");
      expect(all(w).join("\n")).toContain("waiting for the phone…");
      for (const l of all(w)) {
        expect([...l].length).toBeLessThanOrEqual(columns);
      }
    });
  }

  for (const columns of [79, 60]) {
    test(`${columns} columns: stacked, blank line between blocks`, () => {
      const w = layoutPairWindow(view, plain(columns));
      const lines = all(w);
      expect(lines.some((l) => l.includes("Pair a phone with assistant"))).toBe(true);
      expect(lines.some((l) => l.includes("Pair a phone") && l.includes("█"))).toBe(false);
      const i = w.before.findIndex((l) => l.includes("Pair a phone"));
      expect(w.before[i - 1]).toBe("");
      expect(w.before[w.before.length - 1]).toBe("");
    });
  }

  test("no QR: stacked and no QR rows", () => {
    const w = layoutPairWindow({ ...view, qr: "" }, plain(120));
    expect(all(w).join("\n")).not.toContain("█");
    expect(w.before.join("\n")).toContain("Pair a phone with assistant");
  });

  test("columns undefined: stacked", () => {
    const w = layoutPairWindow(view, plain(undefined));
    expect(w.before.join("\n")).toContain("Pair a phone with assistant");
    expect(all(w).some((l) => l.includes("Pair a phone") && l.includes("█"))).toBe(false);
  });

  test("a 200-char label and cwd are cut with … and fit", () => {
    for (const columns of [120, 60]) {
      const w = layoutPairWindow(
        { ...view, label: "L".repeat(200), cwd: `/${"d".repeat(200)}` },
        plain(columns),
      );
      for (const l of all(w)) {
        expect([...l].length).toBeLessThanOrEqual(columns);
      }
      expect(all(w).join("\n")).toContain("…");
    }
  });

  test("escape and control bytes in label/cwd never survive; colour off has no ESC", () => {
    const w = layoutPairWindow(
      { ...view, label: "a\x1b[2Jb\x07", cwd: "/x\x1b]0;t\x07y" },
      plain(120),
    );
    expect(hasControl(all(w).join("\n"))).toBe(false);
  });

  test("colour on dims the secondary text", () => {
    const w = layoutPairWindow(view, { colour: true, columns: 120 });
    expect(all(w).join("\n")).toContain("\x1b[2m");
  });
});

describe("layoutPairConfirm", () => {
  test("ALWAYS begins with a blank line (the QR and the question stuck together)", () => {
    for (const columns of [undefined, 30, 60, 120]) {
      expect(
        layoutPairConfirm("iPhone", "842634", "assistant", plain(columns)).startsWith("\n"),
      ).toBe(true);
    }
  });

  test("box with the grouped code and the question under it", () => {
    const text = layoutPairConfirm("iPhone", "842634", "assistant", plain(80));
    expect(text).toContain("┌ 'iPhone' wants to join assistant");
    expect(text).toContain("Check the phone shows   842 634");
    expect(text.endsWith("Add it? [y/N] ")).toBe(true);
    const widths = text
      .split("\n")
      .filter((l) => /[┌│└]/.test(l))
      .map((l) => [...l.trim()].length);
    expect(new Set(widths).size).toBe(1);
  });

  test("colour on: the code is bold; off: no ESC at all", () => {
    expect(layoutPairConfirm("iPhone", "842634", "p", { colour: true, columns: 80 })).toContain(
      "\x1b[1m\x1b[36m842 634\x1b[0m",
    );
    expect(layoutPairConfirm("iPhone", "842634", "p", plain(80))).not.toContain("\x1b");
  });

  test("columns undefined or < 40: plain two lines, no box", () => {
    for (const columns of [undefined, 39]) {
      const text = layoutPairConfirm("iPhone", "842634", "p", plain(columns));
      expect(text).not.toContain("┌");
      expect(text).toContain("Check the phone shows 842 634");
    }
  });

  test("hostile and 500-char names: no control bytes, box fits the terminal", () => {
    const evil = layoutPairConfirm("e\x1b[2Jv\x07il", "123456", "p\x1bq", plain(60));
    expect(hasControl(evil)).toBe(false);
    const long = layoutPairConfirm("N".repeat(500), "123456", "P".repeat(500), plain(60));
    for (const l of long.split("\n")) {
      expect([...l].length).toBeLessThanOrEqual(60);
    }
    expect(long).toContain("…");
  });
});

describe("pairStyleFor: JSON mode never styles (cli-voice-json review 1)", () => {
  const tty = { colour: true, columns: () => 80 };
  test("JSON mode is PLAIN_STYLE even on a colour terminal", () => {
    expect(pairStyleFor(true, tty)).toEqual(PLAIN_STYLE);
  });
  test("text mode reads the terminal", () => {
    expect(pairStyleFor(false, tty)).toEqual({ colour: true, columns: 80 });
  });
});
