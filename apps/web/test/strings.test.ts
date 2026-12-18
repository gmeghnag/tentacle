/**
 * docs/feat/web-app-chat.md §6: every user-visible string is English (no
 * Italian mockup leftovers), and meaning is never carried by hue alone: every
 * tool tone and link state has a word AND a glyph.
 */
import { describe, expect, test } from "bun:test";
import type { LinkStatus } from "@tentacle/client";
import type { WasmPqRefusal } from "@tentacle/transport/pq-wasm";
import type { WebPqRefusal } from "@tentacle/transport/pq-webcrypto";
import { browserLabel } from "../src/browser-label.ts";
import { type CopyState, copyButton } from "../src/copy-state.ts";
import { expiryLabel, renewsIn } from "../src/expiry.ts";
import { turnWords } from "../src/header-state.ts";
import type { EndedWhy, PqRefusals } from "../src/page.ts";
import { sidebarView } from "../src/sidebar-view.ts";
import {
  S,
  TONE_WORDS,
  compareLine,
  endedLines,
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
const WASMS: WasmPqRefusal[] = [
  "no-wasm",
  "wasm-blocked",
  "wasm-imports",
  "wasm-failed",
  "wasm-kat",
];
const PAIRS: PqRefusals[] = REFUSALS.flatMap((native) => WASMS.map((wasm) => ({ native, wasm })));
const WHYS: EndedWhy[] = [
  "expired-or-revoked",
  "session-gone",
  "relay-unreachable",
  "version-mismatch",
  "disconnected",
  "left",
];
const LINKS: LinkStatus[] = [
  { state: "up" },
  { state: "reconnecting", attempt: 1, nextAtMs: 0 },
  { state: "stopped", reason: "x" },
];

function every(): string[] {
  return [
    ...Object.values(S),
    ...PAIRS.map(unsupportedReason),
    ...WHYS.flatMap((w) => Object.values(endedLines(w))),
    ...LINKS.map(linkWords),
    ...Object.values(TONE_WORDS).flatMap((t) => [t.glyph, t.word]),
    compareLine("482 913"),
    // S5b's words (docs/feat/web-chat-polish.md): Copy, the header, the column.
    ...COPY_STATES.map((s) => copyButton(s, 0).word),
    turnWords({ running: true, asks: 0, since: { key: "t", at: 0 }, now: 134_000 }),
    turnWords({ running: true, asks: 1, since: null, now: 0 }),
    ...SIDEBAR.facts.flatMap((f) => [f.label, f.value]),
    ...(SIDEBAR.agents ?? []).flatMap((a) => [a.role, a.status]),
  ];
}

const COPY_STATES: CopyState[] = [
  { kind: "idle" },
  { kind: "copied", until: 1 },
  { kind: "failed", until: 1 },
];
const SIDEBAR = sidebarView({
  granted: { computerName: "Studio Mac", expiresAt: 3_600_000, scope: "read" },
  title: "Fix the build",
  subagents: [
    {
      id: "sa-1",
      callId: "c",
      agentType: "explore",
      description: "d",
      state: "running",
      toolUses: 2,
      tokens: 0,
      startedAt: 0,
      tail: [],
    },
  ],
  asks: [{ id: "a", kind: "permission", words: "w", asker: null, origin: "main", view: null }],
  running: true,
  now: 0,
});

describe("strings", () => {
  test("the owner's words, verbatim", () => {
    expect(S.landingTitle).toBe("Continue in tentacle from this browser");
    expect(S.askWaiting).toBe("Waiting for approval on your phone");
    expect(S.questionWaiting).toBe("Waiting for your answer on the phone");
    expect(S.attachReadOnly).toBe("Read-only access — attachments need Chat access");
    expect(Object.values(S).some((s) => s.includes("next update"))).toBe(false);
    expect(endedLines("expired-or-revoked").title).toBe("Access ended");
    expect(compareLine("482 913")).toBe("Check the code on your phone: 482 913");
    expect(S.agentsTitle).toBe("Agents in this session");
    expect(S.disconnect).toBe("Disconnect this browser");
    expect(S.disconnectFootnote).toBe("Closing the tab erases the keys.");
    expect(endedLines("left")).toEqual({
      title: "Browser disconnected",
      body: "This browser's keys are gone.",
      hint: "Scan a new code to continue.",
    });
  });

  test("every string is non-empty English", () => {
    for (const text of every()) {
      expect(text.trim()).not.toBe("");
      expect(ITALIAN.test(text) ? text : "").toBe("");
    }
  });

  test("each refusal and each end has its own line", () => {
    expect(new Set(PAIRS.map(unsupportedReason)).size).toBe(PAIRS.length);
    expect(new Set(WHYS.map((w) => endedLines(w).body)).size).toBe(WHYS.length);
  });

  test("the unsupported line leads with the WebAssembly reason (the last path tried), then the built-in one", () => {
    const line = unsupportedReason({ native: "no-ml-kem", wasm: "wasm-blocked" });
    const blocked = unsupportedReason({ native: "no-ml-kem", wasm: "no-wasm" });
    expect(line).not.toBe(blocked);
    expect(line.toLowerCase()).toContain("webassembly");
    expect(line.indexOf("ML-KEM")).toBeGreaterThan(0);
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
