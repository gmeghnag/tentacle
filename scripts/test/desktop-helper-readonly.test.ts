import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

// The desktop helper's FACT files are READ-ONLY by construction
// (docs/feat/desktop-control-d2.md, decision 7 of the plan and D1's promise):
// they report facts about this Mac and never act on it. Input — synthetic
// keystrokes, clicks, scrolls, clipboard writes, AppleScript, app quit/hide —
// landed as D3's `Control.swift` / `Input.swift` / `Actions.swift`
// (docs/feat/desktop-control-d3b.md, S4), reachable only behind the lease and
// the asks. The pin is on the SOURCE, so an input op cannot arrive by accident
// in a patch that looks like "just a helper fix" on a fact file — and the
// acting surface cannot grow by one more file.

const SOURCES = join(import.meta.dir, "..", "..", "native", "desktop-mac", "Sources");

/**
 * D3's input surface: the ONLY files allowed to act on the machine.
 */
const INPUT_SURFACE: readonly string[] = ["Actions.swift", "Control.swift", "Input.swift"];

/**
 * The ONE other file allowed a write (feat/never-capture-origins, owner 2026-12-18, a
 * time-boxed idea): it sets `AXEnhancedUserInterface` on a browser whose tree is
 * nearly empty, so that the browser builds it. No input, no pointer, no other
 * attribute (pinned below). It goes away if the live measurement shows it does not
 * work.
 */
const WAKE_FILE = "Wake.swift";

/**
 * The symbols that would make the helper write to the machine. Each is matched
 * against the source text with its own note, so a red test says WHAT slipped in.
 */
const FORBIDDEN: readonly { readonly pattern: RegExp; readonly what: string }[] = [
  { pattern: /\bCGEvent(Create)?\w*/, what: "a synthetic input event (CGEvent)" },
  { pattern: /\bCGEventPost\b/, what: "posting an event (CGEventPost)" },
  { pattern: /\bCGDisplay\w*Stream\w*/, what: "a display stream (CGDisplayStream)" },
  { pattern: /\bAXUIElementPerformAction\b/, what: "AX action (a press/click)" },
  {
    pattern: /\bAXUIElementSetAttributeValue\b/,
    what: "AX mutation (AXUIElementSetAttributeValue)",
  },
  { pattern: /\bNSPasteboard\b/, what: "the pasteboard (a clipboard read/write)" },
  { pattern: /\bNSAppleScript\b/, what: "AppleScript (NSAppleScript)" },
  { pattern: /\bKill\w*\(\s*(pid|processIdentifier)/, what: "killing a process" },
  {
    pattern: /\bNSRunningApplication\b[\s\S]{0,80}?\b(terminate|forceTerminate|hide)\b/,
    what: "app control (NSRunningApplication)",
  },
  { pattern: /\bCGWarpMouseCursorPosition\b/, what: "moving the pointer" },
  { pattern: /\bIOHIDPostEvent\b/, what: "an HID event (IOHIDPostEvent)" },
];

type SourceFile = { path: string; text: string };

function sources(dir: string = SOURCES): SourceFile[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return path.endsWith(".swift") ? [{ path, text: readFileSync(path, "utf8") }] : [];
  });
}

/** The forbidden API a file calls (its `what` notes, empty when read-only). */
function hitsOf(file: SourceFile): string[] {
  const text = stripped(file.text);
  return FORBIDDEN.filter((rule) => rule.pattern.test(text)).map((rule) => rule.what);
}

const nameOf = (file: SourceFile): string => basename(file.path);
const acts = (file: SourceFile): boolean =>
  INPUT_SURFACE.includes(nameOf(file)) || nameOf(file) === WAKE_FILE;

/** Comments explain the rule; a mention in prose is not a call site. */
function stripped(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("///"))
    .join("\n");
}

describe("the desktop helper is read-only in source", () => {
  test("no input API appears in the helper's fact files", () => {
    const factFiles = sources().filter((file) => !acts(file));
    // Non-vacuity: the pin must still cover the helper's fact-reporting files.
    expect(factFiles.length).toBeGreaterThanOrEqual(8);
    const hits = factFiles.flatMap((file) =>
      hitsOf(file).map((what) => `${nameOf(file)}: ${what}`),
    );
    // Mutation: add `CGEventPost(...)` to Shot.swift or Probe.swift → non-empty.
    expect(hits).toEqual([]);
  });

  test("the input surface is exactly D3's three files", () => {
    const acting = sources()
      .filter((file) => hitsOf(file).length > 0)
      .map(nameOf)
      .sort();
    // Containment both ways: no fourth file acts, and none of the three is
    // exempted without actually being the input surface.
    expect(acting).toEqual([...INPUT_SURFACE, WAKE_FILE].sort());
    // Non-vacuity: the same check reports a call planted in a fact file, which
    // therefore cannot be exempted by adding it to the list above by accident.
    const planted: SourceFile = {
      path: join(SOURCES, "Probe.swift"),
      text: "CGEventPost(.cghidEventTap, event)",
    };
    expect(hitsOf(planted).length).toBeGreaterThan(0);
    expect(acts(planted)).toBe(false);
  });

  test("the pin's own rules bite (a planted line is caught)", () => {
    // Proof the patterns are not decorative: the same text with an input call in
    // it must be reported. (Cheap and local — no file is written.)
    const planted = "import CoreGraphics\nfunc go() { CGEventPost(.cghidEventTap, event) }\n";
    const reported = FORBIDDEN.filter((rule) => rule.pattern.test(stripped(planted)));
    expect(reported.length).toBeGreaterThan(0);
    // And a comment about it is not a hit.
    const commented = "// CGEventPost is D3's, behind the lease\nlet x = 1\n";
    expect(FORBIDDEN.filter((rule) => rule.pattern.test(stripped(commented)))).toEqual([]);
  });

  // The exemption is as narrow as its reason: that file makes ONE kind of write, and
  // sets ONE attribute, named by its LITERAL inside the call (a variable could be
  // pointed elsewhere while the right name sits unused). Mutation: any other forbidden
  // API in it, or the call's attribute not the literal → red (round 8, low 3).
  const setCalls = (text: string): string[] =>
    stripped(text).match(/AXUIElementSetAttributeValue\([^)]*\)\)?/g) ?? [];
  const onlyTheSwitch = (text: string): boolean => {
    const calls = setCalls(text);
    return (
      calls.length === 1 &&
      /^AXUIElementSetAttributeValue\(\s*\w+,\s*"AXEnhancedUserInterface" as CFString,/.test(
        calls[0] ?? "",
      )
    );
  };

  test("the wake file only sets the one accessibility switch", () => {
    const file = sources().find((one) => nameOf(one) === WAKE_FILE);
    expect(file).toBeDefined();
    if (file === undefined) return;
    expect(hitsOf(file)).toEqual(["AX mutation (AXUIElementSetAttributeValue)"]);
    expect(onlyTheSwitch(file.text)).toBe(true);
  });

  test("the pin on the wake call is not vacuous", () => {
    const good =
      'AXUIElementSetAttributeValue(application, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)';
    expect(onlyTheSwitch(good)).toBe(true);
    // The right name left in an unused constant, the call using another key.
    const sneaky = `let name = "AXEnhancedUserInterface" as CFString\nAXUIElementSetAttributeValue(application, key, kCFBooleanTrue)`;
    expect(onlyTheSwitch(sneaky)).toBe(false);
    expect(onlyTheSwitch(`${good}\n${good}`)).toBe(false);
    expect(onlyTheSwitch("")).toBe(false);
  });
});
