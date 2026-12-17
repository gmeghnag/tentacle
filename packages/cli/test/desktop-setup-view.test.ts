/** `tentacle desktop setup` frames, as pure functions (fix/desktop-setup-concise). */
import { describe, expect, test } from "bun:test";
import {
  SETUP_READY_LINE,
  setupFrame,
  setupStep,
  setupTimeoutLines,
} from "../src/desktop-setup-view.ts";

const NOTE = "PICKER";
const NONE = { screenRecording: false, accessibility: false };
const SR = { screenRecording: true, accessibility: false };
const AX = { screenRecording: false, accessibility: true };
const BOTH = { screenRecording: true, accessibility: true };

describe("setupFrame", () => {
  test("both missing: header, two missing lines, one Settings line", () => {
    const lines = setupFrame(NONE);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("tentacle-desktop: waiting for 2 grants");
    expect(lines[1]).toBe("  Screen Recording: missing");
    expect(lines[2]).toBe("  Accessibility: missing");
    expect(lines[3]).toContain("System Settings is open");
    expect(lines[3]).toContain("off and on");
  });

  test("one missing: one line; no glyph, no NOT granted, no next:", () => {
    const lines = setupFrame(SR);
    expect(lines).toEqual([
      "tentacle-desktop: waiting for 1 grant",
      "  Accessibility: missing",
      expect.stringContaining("System Settings is open"),
    ]);
    for (const l of [...lines, ...setupFrame(NONE)]) {
      expect(l).not.toContain("✗");
      expect(l).not.toContain("NOT granted");
      expect(l).not.toContain("next:");
    }
  });
});

describe("setupStep", () => {
  test("first probe prints the frame, with no picker note", () => {
    const lines = setupStep(undefined, NONE, NOTE);
    expect(lines).toEqual(setupFrame(NONE));
    expect(lines).not.toContain(NOTE);
  });

  test("nothing changed → nothing appended", () => {
    expect(setupStep(NONE, NONE, NOTE)).toEqual([]);
    expect(setupStep(SR, SR, NOTE)).toEqual([]);
  });

  test("Screen Recording flips: granted line, picker note once, frame of the rest", () => {
    expect(setupStep(NONE, SR, NOTE)).toEqual([
      "  Screen Recording: granted",
      NOTE,
      ...setupFrame(SR),
    ]);
  });

  test("Accessibility flips: granted line and a new frame, no picker note", () => {
    const lines = setupStep(NONE, AX, NOTE);
    expect(lines).toEqual(["  Accessibility: granted", ...setupFrame(AX)]);
    expect(lines).not.toContain(NOTE);
  });

  test("the last grant: the single ready line (no note when SR was already on)", () => {
    expect(setupStep(SR, BOTH, NOTE)).toEqual([SETUP_READY_LINE]);
    expect(setupStep(AX, BOTH, NOTE)).toEqual([NOTE, SETUP_READY_LINE]);
  });

  test("a grant lost while waiting re-prints the frame once", () => {
    expect(setupStep(SR, NONE, NOTE)).toEqual(setupFrame(NONE));
  });

  test("the picker note never shares a chunk with the first missing list", () => {
    const first = setupStep(undefined, NONE, NOTE);
    const next = setupStep(NONE, SR, NOTE);
    expect(first.includes(NOTE)).toBe(false);
    expect(next.indexOf(NOTE)).toBeLessThan(next.indexOf("tentacle-desktop: waiting for 1 grant"));
  });
});

test("setupTimeoutLines names what is missing and is not the next: row", () => {
  const lines = setupTimeoutLines(SR, 3);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("timed out after 3 min");
  expect(lines[0]).toContain("Accessibility");
  expect(lines[0]).not.toContain("Screen Recording");
  expect(lines[0]).not.toContain("next:");
});

describe("Input Monitoring (fix/desktop-input-monitoring)", () => {
  const NO_IM = { screenRecording: true, accessibility: true, inputMonitoring: false };
  const IM = { screenRecording: true, accessibility: true, inputMonitoring: true };

  // Mutation: ignore `inputMonitoring` in missingNames → no frame line → red.
  test("setupFrame lists it when denied, and nothing when granted or not reported", () => {
    expect(setupFrame(NO_IM)).toEqual([
      "tentacle-desktop: waiting for 1 grant",
      "  Input Monitoring: missing",
      expect.stringContaining("System Settings is open"),
    ]);
    expect(setupFrame({ ...NONE, inputMonitoring: false })).toHaveLength(5);
    expect(setupFrame(IM)).toEqual([SETUP_READY_LINE]);
    expect(setupFrame(BOTH)).toEqual([SETUP_READY_LINE]);
  });

  test("setupStep: the grant edge, then ready; no change → nothing", () => {
    expect(setupStep(undefined, NO_IM, NOTE)).toEqual(setupFrame(NO_IM));
    expect(setupStep(NO_IM, NO_IM, NOTE)).toEqual([]);
    expect(setupStep(NO_IM, IM, NOTE)).toEqual(["  Input Monitoring: granted", SETUP_READY_LINE]);
    // SR still missing: the IM edge is reported with the frame of what is left.
    const lines = setupStep(
      { screenRecording: false, accessibility: true, inputMonitoring: false },
      { screenRecording: false, accessibility: true, inputMonitoring: true },
      NOTE,
    );
    expect(lines[0]).toBe("  Input Monitoring: granted");
    expect(lines).toContain("  Screen Recording: missing");
    // An older helper never reports it: the old edges are unchanged.
    expect(setupStep(SR, BOTH, NOTE)).toEqual([SETUP_READY_LINE]);
  });

  test("setupTimeoutLines names it", () => {
    expect(setupTimeoutLines(NO_IM, 3)[0]).toContain("still missing: Input Monitoring.");
  });
});
