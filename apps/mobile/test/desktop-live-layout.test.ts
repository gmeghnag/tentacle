/**
 * The live picture has an AREA (docs/fix/live-video-not-rendered.md). The stream
 * connected and decoded into a WebView laid out 0 points high: the banner said
 * «Live» over nothing. Every earlier check (connected, decoded, size) is true of
 * such a view, so this one measures the box itself, as the screen lays it out.
 *
 * The observations are taken in a CHILD process (`desktop-live-layout-harness.ts`):
 * a `mock.module` is process-global.
 *
 * Mutations: drop the sized `View` around the WebView, or put `height` back on the
 * WebView → 0 high → red.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";

interface Observed {
  readonly web: { readonly width: number; readonly height: number };
  readonly inside: boolean;
  readonly boxInner: number;
  readonly trail: string;
}

function observe(): Record<string, Observed> {
  const child = Bun.spawnSync({
    cmd: [process.execPath, join(import.meta.dir, "desktop-live-layout-harness.ts")],
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = child.stdout.toString();
  const line = out.split("\n").find((one) => one.startsWith("LAYOUT "));
  if (child.exitCode !== 0 || line === undefined) {
    throw new Error(`the layout harness failed (${child.exitCode}): ${child.stderr.toString()}`);
  }
  return JSON.parse(line.slice("LAYOUT ".length)) as Record<string, Observed>;
}

const cases = observe();

test("before the size is known the picture's box is 220 high and as wide as the banner", () => {
  expect(cases.unknown?.boxInner).toBe(354);
  expect(cases.unknown?.web).toEqual({ width: 354, height: 220 });
  expect(cases.unknown?.inside).toBe(true);
});

test("586×488, the size of the owner's stream, is capped at 220", () => {
  expect(cases.known?.web).toEqual({ width: 354, height: 220 });
  expect(cases.known?.inside).toBe(true);
});

test("a wide window takes its own height", () => {
  expect(cases.wide?.web).toEqual({ width: 354, height: 89 });
});

// The resolution ramp changes the size mid-stream. Mutation: key the view by its
// height → the trails differ (the WebView, and the stream, would start again) → red.
test("a size that changes mid-stream keeps the same WebView mounted", () => {
  const before = cases.unknown?.trail ?? "";
  expect(before).toContain("DesktopLiveView");
  expect(cases.known?.trail).toBe(before);
  expect(cases.wide?.trail).toBe(before);
});

// docs/fix/live-video-encoder.md: the model pauses, then gives up, and the picture goes
// on. Mutation: draw the picture inside a branch's own box → another trail → the WebView
// remounts and the stream restarts → red.
test("live, paused and kept are the same WebView, at the same size", () => {
  for (const kind of ["paused", "kept"]) {
    expect(cases[kind]?.trail, kind).toBe(cases.known?.trail ?? "");
    expect(cases[kind]?.web, kind).toEqual({ width: 354, height: 220 });
    expect(cases[kind]?.inside, kind).toBe(true);
  }
});
