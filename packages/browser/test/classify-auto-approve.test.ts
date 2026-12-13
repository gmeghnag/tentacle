// browser.autoApprove (docs/feat/browser-auto-approve.md D2): the verdict
// states the LEAST config level that covers all of its reasons; the «always
// ask» set (password/payment typing, destructive/payment/consent wording,
// first action on a handed-over tab) never gets one.
import { describe, expect, test } from "bun:test";
import {
  type ActionInput,
  type BrowserAutoApprove,
  autoApproveCovers,
  classifyAction,
} from "../src/index.ts";

const visited = new Set(["example.com"]);
const LEVELS: BrowserAutoApprove[] = ["off", "navigation", "navigation+forms"];

type Want = "navigation" | "forms" | "always" | "none";
// name → input, and the expected autoNeed ("always" = never auto-approvable).
const CASES: Array<[string, ActionInput, Want]> = [
  ["open new domain", { kind: "open", targetUrl: "https://other.org/", visited }, "navigation"],
  ["open visited domain", { kind: "open", targetUrl: "https://www.example.com/", visited }, "none"],
  [
    "link href new domain",
    { kind: "click", facts: { tag: "a", name: "Docs", href: "https://other.org/x" }, visited },
    "navigation",
  ],
  [
    "submit click",
    { kind: "click", facts: { tag: "button", name: "Go", submits: true }, visited },
    "forms",
  ],
  // An Enter-submit fires a submitter the probe cannot name (a «Send» in a
  // composer, a «Delete» under a type-the-name box): it always asks (Review r1).
  [
    "type submit",
    { kind: "type", facts: { tag: "input", type: "search" }, submit: true, visited },
    "always",
  ],
  [
    "Enter-submit in a message composer",
    { kind: "type", facts: { tag: "textarea", name: "Message" }, submit: true, visited },
    "always",
  ],
  [
    "submit to new-domain action",
    {
      kind: "click",
      facts: { tag: "button", name: "Go", submits: true, formAction: "https://evil.net/post" },
      visited,
    },
    "forms",
  ],
  [
    "password typing",
    { kind: "type", facts: { tag: "input", type: "password" }, visited },
    "always",
  ],
  [
    "card typing",
    { kind: "type", facts: { tag: "input", autocomplete: "cc-number" }, visited },
    "always",
  ],
  [
    "cc-* typing",
    { kind: "type", facts: { tag: "input", autocomplete: "cc-exp" }, visited },
    "always",
  ],
  [
    "one-time-code typing",
    { kind: "type", facts: { tag: "input", autocomplete: "one-time-code" }, visited },
    "always",
  ],
  [
    "password typing with submit",
    { kind: "type", facts: { tag: "input", type: "password" }, submit: true, visited },
    "always",
  ],
  [
    "payment word",
    { kind: "click", facts: { tag: "button", name: "Paga ora" }, visited },
    "always",
  ],
  [
    "destructive word",
    { kind: "click", facts: { tag: "button", name: "Delete account" }, visited },
    "always",
  ],
  [
    "consent word",
    { kind: "click", facts: { tag: "button", name: "Accept all" }, visited },
    "always",
  ],
  [
    "submit named Send",
    { kind: "click", facts: { tag: "button", name: "Send", submits: true }, visited },
    "always",
  ],
  [
    "handed-over first action",
    { kind: "click", facts: { tag: "a", name: "Read more" }, visited, firstOnHandedOver: true },
    "always",
  ],
  [
    "new domain on a handed-over tab",
    { kind: "open", targetUrl: "https://other.org/", visited, firstOnHandedOver: true },
    "always",
  ],
  ["scroll", { kind: "scroll", visited, firstOnHandedOver: true }, "none"],
];

function expectedCovered(want: Want, level: BrowserAutoApprove): boolean {
  if (want === "navigation") return level !== "off";
  if (want === "forms") return level === "navigation+forms";
  return false;
}

describe("classifyAction autoNeed", () => {
  for (const [name, input, want] of CASES) {
    test(name, () => {
      const v = classifyAction(input);
      if (want === "none") {
        expect(v.ask).toBe(false);
        expect(v.autoNeed).toBeUndefined();
        return;
      }
      expect(v.ask).toBe(true);
      expect(v.autoNeed ?? "always").toBe(want);
      for (const level of LEVELS) {
        const covered = autoApproveCovers(level, v.autoNeed);
        expect({ name, level, covered }).toEqual({
          name,
          level,
          covered: expectedCovered(want, level),
        });
      }
    });
  }

  test("hard ⇒ no autoNeed, over the whole table", () => {
    let hardSeen = 0;
    for (const [, input] of CASES) {
      const v = classifyAction(input);
      if (v.hard) {
        hardSeen++;
        expect(v.autoNeed).toBeUndefined();
      }
    }
    expect(hardSeen).toBeGreaterThan(0);
  });

  test("autoApproveCovers: off and undefined cover nothing", () => {
    for (const level of LEVELS) expect(autoApproveCovers(level, undefined)).toBe(false);
    expect(autoApproveCovers("off", "navigation")).toBe(false);
    expect(autoApproveCovers("off", "forms")).toBe(false);
    expect(autoApproveCovers("navigation", "navigation")).toBe(true);
    expect(autoApproveCovers("navigation", "forms")).toBe(false);
    expect(autoApproveCovers("navigation+forms", "navigation")).toBe(true);
    expect(autoApproveCovers("navigation+forms", "forms")).toBe(true);
    expect(autoApproveCovers(undefined, "navigation")).toBe(false);
  });
});
