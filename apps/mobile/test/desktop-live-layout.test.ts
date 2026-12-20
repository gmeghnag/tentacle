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
  readonly status: Rect | null;
  readonly detail: Rect | null;
  readonly buttons: Rect | null;
  readonly picture: Rect | null;
  readonly close: Rect | null;
  readonly consent: Rect | null;
  readonly consentStop: Rect | null;
}
interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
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
  for (const kind of ["paused", "kept", "keptConsent"]) {
    expect(cases[kind]?.trail, kind).toBe(cases.known?.trail ?? "");
    expect(cases[kind]?.web, kind).toEqual({ width: 354, height: 220 });
    expect(cases[kind]?.inside, kind).toBe(true);
  }
});

// feat/desktop-whole-pc: the consent is the last row of the kept picture's box, with its
// own Stop. Mutation: do not draw it there → no row → red.
test("a kept picture and the consent: two rows, each with its own button", () => {
  const { close, consent, consentStop } = cases.keptConsent ?? {};
  const below = (close?.y ?? 0) + (close?.height ?? 0);
  expect(close?.height ?? 0).toBeGreaterThan(40);
  expect(consentStop?.height ?? 0).toBeGreaterThan(40);
  expect(consentStop?.y ?? 0).toBeGreaterThanOrEqual(below);
  expect(consent?.width ?? 0).toBeGreaterThan(150);
  expect(cases.kept?.consent ?? null).toBeNull();
});

// The review's MEDIUM 1: a long state used to take the whole row, so the time left got no
// width and broke letter by letter. Mutation: drop `flexWrap` from the status row → the
// detail is squeezed to a few points and several lines tall → red.
test("a long state leaves the time left a whole line, and the picture stays where it is", () => {
  const short = cases.shortLive;
  for (const name of ["longIt", "longEn", "shortLive"]) {
    const one = cases[name];
    expect(one?.detail?.height, name).toBe(18);
    expect(one?.status?.height ?? 0, name).toBeLessThanOrEqual(36);
    expect(one?.detail?.width ?? 0, name).toBeGreaterThan(100);
    expect(one?.picture, name).toEqual(short?.picture ?? null);
  }
  // Wrapped under the state, not beside it: the buttons move down one line at most.
  const move = (cases.longIt?.buttons?.y ?? 0) - (short?.buttons?.y ?? 0);
  expect(move).toBeLessThanOrEqual(36 + 8);
});
