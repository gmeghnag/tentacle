import { describe, expect, test } from "bun:test";
import { attachmentCandidateText } from "../src/attach-candidates.ts";
import {
  NOTHING_TO_PASTE,
  pastePlan,
  pasteTarget,
  quotePathForPaste,
  stepPaste,
  stripPasteMarkers,
} from "../src/paste.ts";

describe("bracketed paste", () => {
  test("captures a whole paste in one chunk (ESC + markers stripped)", () => {
    const step = stepPaste(null, "\u001b[200~hello world\u001b[201~");
    expect(step.consumed).toBe(true);
    expect(step.text).toBe("hello world");
    expect(step.buffer).toBeNull();
  });

  test("accumulates a paste split across chunks", () => {
    const a = stepPaste(null, "\u001b[200~hel");
    expect(a.consumed).toBe(true);
    expect(a.text).toBeUndefined();
    expect(a.buffer).toBe("hel");
    const b = stepPaste(a.buffer, "lo\u001b[201~");
    expect(b.consumed).toBe(true);
    expect(b.text).toBe("hello");
    expect(b.buffer).toBeNull();
  });

  test("handles markers delivered as separate events", () => {
    const a = stepPaste(null, "[200~");
    expect(a).toMatchObject({ consumed: true, buffer: "" });
    const b = stepPaste(a.buffer, "pasted");
    expect(b).toMatchObject({ consumed: true, buffer: "pasted" });
    const c = stepPaste(b.buffer, "[201~");
    expect(c.text).toBe("pasted");
  });

  test("ignores ordinary input and mouse reports", () => {
    expect(stepPaste(null, "abc").consumed).toBe(false);
    expect(stepPaste(null, "\u001b[<64;10;5M").consumed).toBe(false);
    expect(stepPaste(null, "\r").consumed).toBe(false);
  });

  test("stripPasteMarkers removes stray markers", () => {
    expect(stripPasteMarkers("[200~hi[201~")).toBe("hi");
    expect(stripPasteMarkers("plain")).toBe("plain");
  });

  test("abandons a paste whose closing marker never arrives (size cap)", () => {
    // Start a paste, then keep feeding chunks without ever sending `[201~`.
    const maxBuffer = 16;
    let step = stepPaste(null, "[200~", maxBuffer);
    expect(step).toMatchObject({ consumed: true, buffer: "" });
    // Under the cap: still buffering, no flush yet.
    step = stepPaste(step.buffer, "0123456789", maxBuffer);
    expect(step.consumed).toBe(true);
    expect(step.text).toBeUndefined();
    expect(step.buffer).toBe("0123456789");
    // Crossing the cap: flush what we captured and reset, so input unfreezes.
    step = stepPaste(step.buffer, "abcdefgh", maxBuffer);
    expect(step.buffer).toBeNull();
    expect(step.text).toBe("0123456789abcdefgh");
    // And the machine is back to idle: ordinary input is no longer consumed.
    expect(stepPaste(step.buffer, "x", maxBuffer).consumed).toBe(false);
  });
});

/**
 * S13 (`feat/app-decomp-13-pure-residue`): where a paste lands when it arrives
 * with no key to route it (the bracketed-paste timeout, `App.tsx`). The ORDER is
 * the rule — reply first, then the panel swallows it, then an attachment — so
 * each case is pinned by value.
 */
describe("pasteTarget (the timeout's destination rule)", () => {
  test("an open reply field takes it, never the hidden main field", () => {
    expect(pasteTarget({ clean: "hi", replyOpen: true, panelOpen: false })).toBe("reply");
  });

  test("the reply wins even over an open panel", () => {
    expect(pasteTarget({ clean: "hi", replyOpen: true, panelOpen: true })).toBe("reply");
  });

  test("no reply, a panel open: nothing lands (text must not become an attachment behind it)", () => {
    expect(pasteTarget({ clean: "hi", replyOpen: false, panelOpen: true })).toBeNull();
  });

  test("no reply, no panel: an attachment on the main input", () => {
    expect(pasteTarget({ clean: "hi", replyOpen: false, panelOpen: false })).toBe("attach");
  });

  test("empty text is nothing to place, wherever it would have gone", () => {
    expect(pasteTarget({ clean: "", replyOpen: false, panelOpen: false })).toBeNull();
    expect(pasteTarget({ clean: "", replyOpen: true, panelOpen: false })).toBeNull();
  });
});

/**
 * feat/tui-clipboard-image — the whole paste plan, text and image. An EMPTY
 * bracketed paste is what Windows Terminal sends for an image-only clipboard,
 * so the empty main-input case must be an image attempt, not silence.
 */
describe("pastePlan (text or clipboard image)", () => {
  test("empty text on the main input tries the clipboard image", () => {
    expect(pastePlan({ clean: "", replyOpen: false, panelOpen: false })).toEqual({
      kind: "image",
    });
    expect(NOTHING_TO_PASTE.length).toBeGreaterThan(0);
  });

  test("empty text behind a panel or in a reply reads no image", () => {
    expect(pastePlan({ clean: "", replyOpen: false, panelOpen: true })).toEqual({ kind: "none" });
    expect(pastePlan({ clean: "", replyOpen: true, panelOpen: false })).toEqual({ kind: "none" });
    expect(pastePlan({ clean: "", replyOpen: true, panelOpen: true })).toEqual({ kind: "none" });
  });

  test("non-empty text keeps pasteTarget's destination", () => {
    expect(pastePlan({ clean: "hi", replyOpen: true, panelOpen: false })).toEqual({
      kind: "text",
      target: "reply",
    });
    expect(pastePlan({ clean: "hi", replyOpen: false, panelOpen: false })).toEqual({
      kind: "text",
      target: "attach",
    });
    expect(pastePlan({ clean: "hi", replyOpen: false, panelOpen: true })).toEqual({
      kind: "none",
    });
  });

  test("a generated temp path with spaces is ONE routeAttach candidate", () => {
    // %TEMP% is C:\Users\<name>\… on Windows; a space must not split it.
    expect(quotePathForPaste("C:\\Users\\John Doe\\Temp\\clip-1.png")).toBe(
      '"C:\\\\Users\\\\John Doe\\\\Temp\\\\clip-1.png"',
    );
    expect(quotePathForPaste("/tmp/a b/clip-1.png")).toBe('"/tmp/a b/clip-1.png"');
    // The pair is coupled: routeAttach must get back the exact path.
    const windows = "C:\\Users\\John Doe\\Temp\\clip-1.png";
    expect(attachmentCandidateText(quotePathForPaste(windows), {})).toEqual({
      kind: "paths",
      paths: [windows],
    });
  });
});
