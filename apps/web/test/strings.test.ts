/**
 * docs/feat/web-app-chat.md §6: every user-visible string is English (no
 * Italian mockup leftovers), and meaning is never carried by hue alone: every
 * tool tone and link state has a word AND a glyph.
 */
import { describe, expect, test } from "bun:test";
import type { LinkStatus } from "@tentacle/client";
import type { WebPqRefusal } from "@tentacle/transport/pq-webcrypto";
import { browserLabel } from "../src/browser-label.ts";
import { expiryLabel, renewsIn } from "../src/expiry.ts";
import type { EndedWhy } from "../src/page.ts";
import {
  S,
  TONE_WORDS,
  compareLine,
  endedLines,
  headerLine,
  linkWords,
  unsupportedReason,
} from "../src/strings.ts";

const ITALIAN =
  /\b(scadenza|telefono|Collega|In attesa|Chiedi|Approva|Annulla|Invia|sessione|Ricomincia)\b/i;
const REFUSALS: WebPqRefusal[] = [
  "no-webcrypto",
  "no-ml-kem",
  "no-ml-dsa",
  "context-ignored",
  "key-extractable",
];
const WHYS: EndedWhy[] = [
  "expired-or-revoked",
  "session-gone",
  "relay-unreachable",
  "version-mismatch",
  "disconnected",
];
const LINKS: LinkStatus[] = [
  { state: "up" },
  { state: "reconnecting", attempt: 1, nextAtMs: 0 },
  { state: "stopped", reason: "x" },
];

function every(): string[] {
  return [
    ...Object.values(S),
    ...REFUSALS.map(unsupportedReason),
    ...WHYS.flatMap((w) => Object.values(endedLines(w))),
    ...LINKS.map(linkWords),
    ...Object.values(TONE_WORDS).flatMap((t) => [t.glyph, t.word]),
    headerLine("Fix the build", "the test computer", 3_600_000, 0),
    compareLine("482 913"),
  ];
}

describe("strings", () => {
  test("the owner's words, verbatim", () => {
    expect(S.landingTitle).toBe("Continue in tentacle from this browser");
    expect(S.approvalsBanner).toBe("Approvals happen on your phone.");
    expect(S.askWaiting).toBe("Waiting for approval on your phone");
    expect(S.questionWaiting).toBe("Waiting for your answer on the phone");
    expect(S.paperclip).toBe(
      "Attachments from the browser are coming in the next update — use the phone for now.",
    );
    expect(endedLines("expired-or-revoked").title).toBe("Access ended");
    expect(compareLine("482 913")).toBe("Check the code on your phone: 482 913");
  });

  test("every string is non-empty English", () => {
    for (const text of every()) {
      expect(text.trim()).not.toBe("");
      expect(ITALIAN.test(text) ? text : "").toBe("");
    }
  });

  test("each refusal and each end has its own line", () => {
    expect(new Set(REFUSALS.map(unsupportedReason)).size).toBe(REFUSALS.length);
    expect(new Set(WHYS.map((w) => endedLines(w).body)).size).toBe(WHYS.length);
  });

  test("tones and link states: a glyph AND a word each, all distinct (never hue alone)", () => {
    const glyphs = Object.values(TONE_WORDS).map((t) => t.glyph);
    const words = Object.values(TONE_WORDS).map((t) => t.word);
    expect(new Set(glyphs).size).toBe(4);
    expect(new Set(words).size).toBe(4);
    expect(new Set(LINKS.map(linkWords)).size).toBe(3);
    expect(linkWords(LINKS[1] as LinkStatus)).toBe("Reconnecting…");
  });

  test("expiry and renew labels", () => {
    const H = 3_600_000;
    const M = 60_000;
    expect(expiryLabel(7 * H + 58 * M + 30_000, 0)).toBe("expires in 7 h 58 min");
    expect(expiryLabel(2 * H, 0)).toBe("expires in 2 h");
    expect(expiryLabel(5 * M, 0)).toBe("expires in 5 min");
    expect(expiryLabel(30_000, 0)).toBe("expires in less than a minute");
    expect(expiryLabel(0, 0)).toBe("expired");
    expect(headerLine("Fix the build", "Mac", 2 * H, 0)).toBe(
      "Fix the build · on Mac · expires in 2 h",
    );
    expect(renewsIn(0, 18_000)).toBe("The code renews in 0:42");
    expect(renewsIn(0, 999_999)).toBe("The code renews in 0:00");
  });

  test("the browser label names the browser and the OS (no version, one line)", () => {
    const mac =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    const edge =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    expect(browserLabel(mac)).toBe("Chrome on macOS");
    expect(browserLabel(edge)).toBe("Edge on Windows");
    expect(browserLabel("")).toBe("A browser");
  });
});
