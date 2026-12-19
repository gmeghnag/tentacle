/**
 * docs/feat/desktop-control-d3.md (decision O6): the PURE key-chord classifier.
 * Every row is a safety property — a chord the OS acts on posted at a person's
 * window is exactly what this must refuse — so the table is exhaustive over the
 * classes and names the mutation that makes each block red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DESKTOP_NAMED_KEYS, decideDesktopKeys, spellChord } from "../src/desktop-keys.ts";

const keys = (text: string) => {
  const decision = decideDesktopKeys(text);
  if (decision.verdict !== "keys") throw new Error(`expected keys, got ${decision.verdict}`);
  return decision.keys;
};

const refusal = (text: string): string => {
  const decision = decideDesktopKeys(text);
  if (decision.verdict !== "refuse") throw new Error(`expected a refusal, got ${decision.verdict}`);
  return decision.reason;
};

describe("window chords (posted)", () => {
  // Mutation: treat any multi-chord string as system → red.
  test("a sequence of ordinary chords is posted, canonicalised", () => {
    expect(keys("down down enter")).toBe("down down enter");
    expect(keys("cmd+s")).toBe("cmd+s");
    expect(keys("CONTROL+Option+T")).toBe("ctrl+alt+t");
    expect(keys("a")).toBe("a");
    expect(keys("shift+3")).toBe("shift+3");
    expect(keys("return")).toBe("enter");
    expect(keys("escape")).toBe("esc");
    expect(keys("f5")).toBe("f5");
  });

  // The canonical modifier order is what the helper shows in the indicator and
  // what the fake helper's op log compares against.
  test("modifiers come out in one canonical order", () => {
    expect(keys("shift+cmd+alt+ctrl+t")).toBe("cmd+ctrl+alt+shift+t");
  });
});

describe("close chords (the hard close op, never a keystroke)", () => {
  // Mutation: classify ⌘Q/⌘W as window → they'd be posted unasked inside a lease → red.
  test("cmd+q and cmd+w alone are the close op", () => {
    const cases: readonly [string, string][] = [
      ["cmd+q", "cmd+q"],
      ["cmd+w", "cmd+w"],
      ["command+Q", "cmd+q"],
    ];
    for (const [text, spelled] of cases) {
      const decision = decideDesktopKeys(text);
      expect(decision.verdict).toBe("close");
      if (decision.verdict === "close") expect(spellChord(decision.chord)).toBe(spelled);
    }
  });

  // Mutation: drop the length check → the chords before ⌘W are silently dropped → red.
  test("a sequence containing a close chord is refused, never half-sent", () => {
    expect(refusal("cmd+a cmd+w")).toContain("on its own");
  });
});

describe("lease coverage (O10: an allowlist, never a denylist)", () => {
  const hard = (text: string): boolean => {
    const decision = decideDesktopKeys(text);
    if (decision.verdict !== "keys") throw new Error(`expected keys, got ${decision.verdict}`);
    return decision.hard;
  };

  // Mutation: treat every postable chord as lease-covered → ⌘V pastes the
  // clipboard and ⌥⌘W closes every window of the app, unasked, under a lease → red.
  test("every ⌘ chord outside the allowlist is a HARD ask", () => {
    for (const text of [
      "cmd+v",
      "shift+cmd+v",
      "alt+shift+cmd+v",
      "cmd+c",
      "cmd+x",
      "alt+cmd+w",
      "cmd+h",
      "alt+cmd+h",
      "cmd+m",
      "cmd+p",
      "cmd+n",
      "cmd+t",
    ]) {
      expect([text, hard(text)]).toEqual([text, true]);
    }
  });

  // A ⌃⌥ combo is hard too: it is not typing and not navigation.
  test("a ctrl+alt combo is a HARD ask", () => {
    expect(hard("ctrl+alt+t")).toBe(true);
  });

  // O12 (d3b): an F-key belongs to the machine, not to a window — F11 is Show
  // Desktop, ⌃F7 turns on keyboard navigation — so a lease NEVER covers one.
  // Mutation: drop the F-key check → F11 rides a lease and clears the screen → red.
  test("an F-key is a HARD ask, with any modifiers", () => {
    for (const text of ["f1", "f5", "f11", "f20", "ctrl+f7", "shift+f1", "cmd+f5"]) {
      expect([text, hard(text)]).toEqual([text, true]);
    }
    // A sequence that contains one is hard too (one approval covers it all).
    expect(hard("cmd+a f2")).toBe(true);
  });

  // Mutation: drop a row from the allowlist → ordinary editing needs a prompt per
  // keystroke → red.
  test("plain typing, navigation and the short allowlist stay lease-covered", () => {
    for (const text of [
      "a",
      "shift+3",
      "down down enter",
      "tab",
      "esc",
      "alt+left",
      "shift+home",
      "ctrl+a",
      "cmd+a",
      "cmd+z",
      "shift+cmd+z",
      "cmd+s",
      "cmd+f",
      "cmd+g",
      "shift+cmd+g",
      "cmd+left",
      "alt+up",
      "shift+cmd+down",
      "cmd+home",
      "alt+pageup",
    ]) {
      expect([text, hard(text)]).toEqual([text, false]);
    }
  });

  // One chord outside the allowlist makes the whole sequence a hard ask: the
  // sequence is one approval, so nothing may ride a lease it does not cover.
  test("a sequence is hard if any of its chords is", () => {
    expect(hard("cmd+a cmd+c")).toBe(true);
    expect(hard("cmd+a cmd+s")).toBe(false);
  });
});

describe("system chords (refused, never sent)", () => {
  // Mutation: drop any one of these rows → that chord is posted into the window → red.
  test("every chord the OS itself acts on is refused", () => {
    for (const text of [
      "cmd+tab",
      "cmd+`",
      "cmd+space",
      "ctrl+space",
      "ctrl+f2",
      "ctrl+f3",
      "ctrl+f8",
      "ctrl+up",
      "ctrl+down",
      "ctrl+left",
      "ctrl+right",
      "cmd+alt+esc",
      "ctrl+cmd+q",
      "shift+cmd+q",
      "alt+shift+cmd+q",
      "cmd+alt+d",
      "ctrl+alt+r",
      "fn+f3",
      "globe",
    ]) {
      const decision = decideDesktopKeys(text);
      expect(decision.verdict).toBe("refuse");
    }
  });

  // ⌃F8 and ⌃F2/F3 reach the menu bar — where tentacle's own indicator and its
  // Stop live — so the message says so.
  test("the menu-bar chords say what they would reach", () => {
    expect(refusal("ctrl+f8")).toContain("menu bar");
  });

  // A system chord anywhere in a sequence refuses the WHOLE string: nothing is
  // posted, because a half-sent sequence is a different action.
  test("one system chord refuses the whole sequence", () => {
    expect(decideDesktopKeys("a cmd+tab").verdict).toBe("refuse");
  });
});

/**
 * Windows (feat d5, OD13): the primary modifier is Ctrl, not ⌘ — so the darwin
 * table would let paste/copy ride a lease and refuse word navigation. The win32
 * table restores O10 with its own ALLOWLIST; `cmd` is the Windows key here.
 */
describe("win32 chords (feat d5, OD13)", () => {
  const win = (text: string) => decideDesktopKeys(text, "win32");
  const winKeys = (text: string): { keys: string; hard: boolean } => {
    const decision = win(text);
    if (decision.verdict !== "keys") throw new Error(`expected keys, got ${decision.verdict}`);
    return { keys: decision.keys, hard: decision.hard };
  };

  // Mutation: leave the win32 path on the darwin allowlist → a lease pastes the
  // clipboard with ⌃V, unasked (the exact hole the eval found) → red.
  test("paste/copy/cut are a HARD ask on Windows", () => {
    for (const text of ["ctrl+v", "ctrl+c", "ctrl+x", "ctrl+p", "ctrl+k"]) {
      expect([text, winKeys(text).hard]).toEqual([text, true]);
    }
  });

  // Mutation: keep ⌘Q/⌘W as the close chords on win32 → alt+f4 is posted as a
  // keystroke inside a lease instead of being the asked close op → red.
  test("alt+f4, ctrl+w and ctrl+f4 alone are the close op", () => {
    for (const [text, spelled] of [
      ["alt+f4", "alt+f4"],
      ["ctrl+w", "ctrl+w"],
      ["ctrl+f4", "ctrl+f4"],
    ] as const) {
      const decision = win(text);
      expect(decision.verdict).toBe("close");
      if (decision.verdict === "close") expect(spellChord(decision.chord)).toBe(spelled);
    }
    // Never half a sequence: a close chord must be pressed on its own.
    expect(win("ctrl+a ctrl+w").verdict).toBe("refuse");
  });

  // Mutation: drop a row → that chord is posted at the person's window. `cmd` is
  // the Windows key: Win+L locks the PC, Win+R opens Run, Win+arrow snaps.
  test("every chord Windows itself acts on is refused", () => {
    for (const text of [
      "cmd+l",
      "cmd+r",
      "cmd+d",
      "cmd+left",
      "ctrl+alt+del",
      "ctrl+alt+end",
      "ctrl+alt+home",
      "alt+tab",
      "alt+esc",
      "ctrl+esc",
      "ctrl+shift+esc",
      "fn+f3",
    ]) {
      expect([text, win(text).verdict]).toEqual([text, "refuse"]);
    }
  });

  // Mutation: refuse ⌃+arrow on win32 (the darwin rule) → word navigation needs a
  // prompt per keypress → red.
  test("word/selection navigation stays lease-covered", () => {
    for (const text of [
      "enter",
      "a",
      "down down enter",
      "ctrl+left",
      "ctrl+right",
      "ctrl+shift+right",
      "shift+home",
      "ctrl+a",
      "ctrl+z",
      "ctrl+y",
      "ctrl+shift+z",
      "ctrl+s",
      "ctrl+f",
      "ctrl+g",
      "ctrl+shift+g",
    ]) {
      expect([text, winKeys(text).hard]).toEqual([text, false]);
    }
  });

  // Any alt combo, any ⌃⌥ combo and every F-key is a hard ask (allowlist only).
  test("alt combos, ctrl+alt combos and F-keys are a HARD ask", () => {
    for (const text of ["alt+left", "alt+space", "ctrl+alt+t", "f5", "ctrl+f7", "shift+f1"]) {
      expect([text, winKeys(text).hard]).toEqual([text, true]);
    }
  });

  // The default stays darwin, byte for byte: no argument means the macOS table.
  test("darwin is the default and is unchanged", () => {
    for (const text of ["ctrl+v", "cmd+w", "ctrl+left", "cmd+a", "alt+f4"]) {
      expect(decideDesktopKeys(text, "darwin")).toEqual(decideDesktopKeys(text));
    }
    // The very chords the win32 table flips, to prove the tables are really apart.
    expect(winKeys("ctrl+v").hard).toBe(true);
    expect(decideDesktopKeys("ctrl+left").verdict).toBe("refuse");
  });
});

/**
 * The Windows helper's key table must know every name this table can spell
 * (feat d5, OD2). The fixture is what `cargo test` walks; this pins it to the
 * source, so ADDING a named key here without a VK in `keys.rs` is a red bun test
 * BEFORE it is a red Rust one.
 */
describe("the Windows helper's key fixture (feat d5)", () => {
  const fixture = (): { protocol: number; namedKeys: string[] } =>
    JSON.parse(
      readFileSync(
        new URL("../../../native/desktop-win/tests/fixtures/named-keys.json", import.meta.url),
        "utf8",
      ),
    ) as { protocol: number; namedKeys: string[] };

  // Mutation: add a key to NAMED_KEYS without regenerating the fixture → red.
  test("the fixture names exactly the canonical named keys", () => {
    expect(fixture().namedKeys.toSorted()).toEqual([...DESKTOP_NAMED_KEYS].toSorted());
  });

  // The fixture carries the protocol number so one file holds both halves of
  // "the helper and tentacle agree".
  test("the fixture's protocol number is the helper's", () => {
    expect(fixture().protocol).toBe(6);
  });
});

describe("unknown names (refused, never guessed)", () => {
  // Mutation: fall back to posting the raw name → red.
  test("an unknown key or modifier is refused, naming it", () => {
    expect(refusal("cmd+banana")).toContain("banana");
    expect(refusal("hyper+a")).toContain("hyper");
    expect(refusal("")).toContain("no keys");
    expect(refusal("cmd++")).toBe("“cmd++” is not a key chord");
    expect(refusal("resp")).toContain("resp");
  });

  // Non-printable, non-named keys are unknown too: the helper's keycode table
  // has exactly the named keys plus one printable ASCII char.
  test("a non-ASCII character is not a key name", () => {
    expect(decideDesktopKeys("日本").verdict).toBe("refuse");
  });
});
