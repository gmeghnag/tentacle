/**
 * docs/feat/desktop-control-d3.md (decision O6): the PURE key-chord classifier.
 * Every row is a safety property — a chord the OS acts on posted at a person's
 * window is exactly what this must refuse — so the table is exhaustive over the
 * classes and names the mutation that makes each block red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import { decideDesktopKeys, spellChord } from "../src/desktop-keys.ts";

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
