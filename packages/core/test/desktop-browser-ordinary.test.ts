/**
 * docs/feat/browser-asks-simplify.md D7 / R1-7 (S7), AGENTS §7 separate scopes:
 * for the desktop every browser is an ordinary app. An act or a look on a
 * Chrome, Safari, Firefox or Edge window is decided exactly as on any app's
 * window (lease, the session's per-app grant, the whole-PC consent,
 * `desktop.autoAllowApps`), never refused because the browser extension is
 * linked, and never pointed at the browser tools.
 */
import { describe, expect, test } from "bun:test";
import {
  type DesktopAction,
  type DesktopContext,
  type DesktopDecision,
  type DesktopLease,
  type DesktopWindow,
  LEASE_DEFAULT_MS,
  decideDesktopAction,
} from "../src/desktop-lease.ts";

const T0 = 1_000_000;
const ctx = (over: Partial<DesktopContext> = {}): DesktopContext => ({
  sessionId: "s1",
  turnId: "t1",
  now: T0,
  neverCapture: [],
  ...over,
});
const leaseOn = (window: DesktopWindow): DesktopLease => ({
  sessionId: "s1",
  turnId: "t1",
  window,
  grantedAt: T0,
  expiresAt: T0 + LEASE_DEFAULT_MS,
  extensions: [],
});
const win = (app: string, browser: boolean): DesktopWindow => ({
  app,
  id: `w-${app}`,
  title: `${app} window`,
  ...(browser ? { browser: true as const } : {}),
});
const NOTES = win("Notes", false);
const BROWSERS = ["Chrome", "Safari", "Firefox", "Microsoft Edge"].map((app) => win(app, true));

/** What a decision says, with the app's own name taken out of its words. */
const shape = (d: DesktopDecision, app: string) =>
  JSON.stringify(d).split(app).join("<app>").split("Notes").join("<app>");

/** The same situation on Notes and on a browser window. */
function same(
  build: (w: DesktopWindow) => [DesktopLease | null, DesktopAction, DesktopContext],
): void {
  for (const browser of BROWSERS) {
    const plain = decideDesktopAction(...build({ ...NOTES, app: browser.app }));
    const asBrowser = decideDesktopAction(...build(browser));
    expect([browser.app, shape(asBrowser, browser.app)]).toEqual([
      browser.app,
      shape(plain, browser.app),
    ]);
    expect(JSON.stringify(asBrowser)).not.toContain("browser tools");
  }
}

/** What the desktop tool used to set when the extension was linked: ignored now. */
const linked = { browserTools: true } as unknown as Partial<DesktopAction>;

describe("for the desktop every browser is an ordinary app", () => {
  for (const op of ["type", "keys", "mouse", "focus"] as const) {
    test(`${op} inside a live lease on the window: as on any app, also with the extension linked`, () => {
      same((w) => [leaseOn(w), { op, window: w, ...linked }, ctx()]);
      same((w) => [leaseOn(w), { op, window: w }, ctx()]);
    });
  }

  test("a look with no lease: as on any app", () => {
    same((w) => [null, { op: "observe", window: w }, ctx({ own: true })]);
    same((w) => [null, { op: "observe", window: w }, ctx({ auto: true, own: true })]);
  });

  test("a granted app is lent under auto-accept, browsers too", () => {
    same((w) => [
      null,
      { op: "type", window: w },
      ctx({ auto: true, own: true, grants: { apps: [w.app] } }),
    ]);
  });

  test("the whole-PC consent and `desktop.autoAllowApps` cover a browser window", () => {
    same((w) => [null, { op: "mouse", window: w }, ctx({ auto: true, wholePc: true })]);
    same((w) => [null, { op: "type", window: w }, ctx({ auto: true, allApps: true })]);
  });

  test("launching a browser is launching an app", () => {
    for (const app of ["Google Chrome", "Safari"]) {
      const plain = decideDesktopAction(
        null,
        { op: "launch", app },
        ctx({ auto: true, wholePc: true }),
      );
      const browser = decideDesktopAction(
        null,
        { op: "launch", app, ...({ browserApp: true } as object) },
        ctx({ auto: true, wholePc: true }),
      );
      expect(browser).toEqual(plain);
    }
  });
});
