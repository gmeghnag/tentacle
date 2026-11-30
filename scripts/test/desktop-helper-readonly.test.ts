import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// The desktop helper is READ-ONLY by construction (docs/feat/desktop-control-d2.md,
// decision 7 of the plan and D1's promise): it reports facts about this Mac and
// never acts on it. Input — synthetic keystrokes, clicks, scrolls, clipboard
// writes, AppleScript, app quit/hide — is D3's, behind the lease and the asks.
// The pin is on the SOURCE, so an input op cannot arrive by accident in a patch
// that looks like "just a helper fix".

const SOURCES = join(import.meta.dir, "..", "..", "native", "desktop-mac", "Sources");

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

function sources(dir: string = SOURCES): { path: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return path.endsWith(".swift") ? [{ path, text: readFileSync(path, "utf8") }] : [];
  });
}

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
  test("no input API appears in native/desktop-mac/Sources", () => {
    const files = sources();
    // Non-vacuity: the walk must actually see the helper's files.
    expect(files.length).toBeGreaterThanOrEqual(8);
    const hits: string[] = [];
    for (const file of files) {
      const text = stripped(file.text);
      for (const rule of FORBIDDEN) {
        const match = rule.pattern.exec(text);
        if (match !== null) {
          hits.push(`${file.path.slice(SOURCES.length + 1)}: ${rule.what} — ${match[0]}`);
        }
      }
    }
    // Mutation: add `CGEventPost(...)` to Shot.swift → this list is non-empty.
    expect(hits).toEqual([]);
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
});
