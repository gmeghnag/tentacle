/**
 * The desktop helper's wire protocol (docs/feat/desktop-control-d1.md A): strip
 * schemas (a newer helper's extra field is dropped), malformed lines rejected,
 * `offerVerdict`'s table, and the browser classification. Every case names the
 * mutation that makes it red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import {
  DESKTOP_HELPER_PROTOCOL,
  DesktopHelperError,
  DesktopProbeResult,
  DesktopShotResult,
  DesktopTreeResult,
  DesktopWindowInfo,
  DesktopWindowsResult,
  desktopFailureReason,
  encodeDesktopRequest,
  helperFailureOf,
  isBrowserApp,
  offerVerdict,
  parseDesktopReply,
} from "../src/desktop-wire.ts";

const bounds = { x: 0, y: 0, w: 800, h: 600 };

describe("replies", () => {
  // Mutation: `.strict()` on the reply/result schemas → a newer helper's extra
  // field fails an older tentacle → red.
  test("an unknown field is dropped, the known ones keep full validation", () => {
    const parsed = DesktopWindowsResult.parse({
      windows: [{ id: "w1", app: "Notes", title: "t", bounds, extra: "new" }],
      displays: [{ id: "d1", bounds, scale: 2, hz: 120 }],
      future: true,
    });
    expect(parsed.windows[0]?.app).toBe("Notes");
    expect(parsed.displays[0]?.scale).toBe(2);
    expect(parsed).not.toHaveProperty("future");
    expect(parsed.windows[0]).not.toHaveProperty("extra");
    // Known fields keep full validation.
    expect(DesktopWindowInfo.safeParse({ id: "", app: "x", bounds }).success).toBe(false);
    expect(DesktopWindowInfo.safeParse({ id: "w", app: "x" }).success).toBe(false);
  });

  // Mutation: default `focused`/`truncated` to required → an older helper that
  // omits them fails every call → red.
  test("the optional facts default instead of failing", () => {
    const w = DesktopWindowInfo.parse({ id: "w", app: "Notes", title: "n", bounds });
    expect(w.focused).toBe(false);
    expect(w.minimized).toBe(false);
    expect(DesktopTreeResult.parse({ window: "w", app: "Notes", nodes: [] }).truncated).toBe(false);
  });

  test("a shot reply is validated, its data opaque", () => {
    expect(
      DesktopShotResult.safeParse({ window: "w", app: "Notes", data: "", width: 1, height: 1 })
        .success,
    ).toBe(true);
    expect(
      DesktopShotResult.safeParse({ window: "w", app: "Notes", data: "AA", width: 0, height: 1 })
        .success,
    ).toBe(false);
  });

  // Mutation: read only `ok`/`result` and ignore `id` → a reply meant for another
  // pending call resolves the wrong one → red.
  test("both reply shapes parse, with their id; garbage is null", () => {
    expect(parseDesktopReply('{"id":7,"ok":true,"result":{"a":1}}')).toEqual({
      ok: true,
      id: 7,
      result: { a: 1 },
    });
    expect(
      parseDesktopReply('{"id":8,"ok":false,"error":{"code":"locked","message":"m"}}'),
    ).toEqual({ ok: false, id: 8, error: { code: "locked", message: "m" } });
    expect(parseDesktopReply("not json at all")).toBeNull();
    expect(parseDesktopReply('{"ok":true,"result":1}')).toBeNull();
    expect(parseDesktopReply('{"id":"7","ok":true,"result":1}')).toBeNull();
    expect(parseDesktopReply('{"id":7,"ok":false}')).toBeNull();
  });

  // Mutation: drop the trailing newline → the helper never sees the line end → red.
  test("a request is exactly one newline-terminated JSON line", () => {
    expect(encodeDesktopRequest({ id: 3, op: "windows" })).toBe('{"id":3,"op":"windows"}\n');
    expect(encodeDesktopRequest({ id: 4, op: "shot", window: "w", maxEdge: 768 })).toBe(
      '{"id":4,"op":"shot","window":"w","maxEdge":768}\n',
    );
    expect(encodeDesktopRequest({ id: 5, op: "probe", protocol: DESKTOP_HELPER_PROTOCOL })).toBe(
      `{"id":5,"op":"probe","protocol":1}\n`,
    );
  });
});

describe("offerVerdict", () => {
  const probe = (over: Partial<DesktopProbeResult> = {}): DesktopProbeResult => ({
    protocol: DESKTOP_HELPER_PROTOCOL,
    os: "darwin",
    state: "ok",
    ...over,
  });

  // Mutation: offer on any probe answer → a locked machine or a missing
  // permission would capture nothing and report "helper error" forever → red.
  test("only an ok probe at this protocol is offered", () => {
    expect(offerVerdict({ kind: "probe", probe: probe() })).toEqual({ offered: true });
    expect(offerVerdict({ kind: "probe", probe: probe({ state: "locked" }) })).toEqual({
      offered: false,
      reason: "screen locked",
    });
    expect(offerVerdict({ kind: "probe", probe: probe({ state: "no_desktop" }) })).toEqual({
      offered: false,
      reason: "no desktop session",
    });
    expect(offerVerdict({ kind: "probe", probe: probe({ state: "secure_desktop" }) })).toEqual({
      offered: false,
      reason: "secure desktop",
    });
    expect(
      offerVerdict({
        kind: "probe",
        probe: probe({ state: "no_permission", detail: "Screen Recording" }),
      }),
    ).toEqual({ offered: false, reason: "permission missing: Screen Recording" });
  });

  // Mutation: accept any protocol number → a helper built for another wire is
  // spoken to as if it were ours → red.
  test("a different protocol number names both numbers", () => {
    expect(offerVerdict({ kind: "probe", probe: probe({ protocol: 2 }) })).toEqual({
      offered: false,
      reason: "helper protocol 2, tentacle speaks 1",
    });
    // The version is checked BEFORE the state: the numbers are the real problem.
    expect(offerVerdict({ kind: "probe", probe: probe({ protocol: 9, state: "locked" }) })).toEqual(
      { offered: false, reason: "helper protocol 9, tentacle speaks 1" },
    );
  });

  test("no helper, no answer, and a helper-reported failure each name their reason", () => {
    expect(offerVerdict({ kind: "no-helper" })).toEqual({
      offered: false,
      reason: "no helper installed",
    });
    expect(offerVerdict({ kind: "timeout" })).toEqual({
      offered: false,
      reason: "helper did not answer",
    });
    expect(offerVerdict({ kind: "error", code: "locked", message: "x" })).toEqual({
      offered: false,
      reason: "screen locked",
    });
    expect(offerVerdict({ kind: "error", code: "internal", message: "boom" })).toEqual({
      offered: false,
      reason: "helper error: boom",
    });
  });
});

describe("probe grants (D2 decision 3)", () => {
  const parseProbe = (result: unknown): DesktopProbeResult => {
    const reply = parseDesktopReply(JSON.stringify({ id: 1, ok: true, result }));
    if (reply === null || !reply.ok) {
      throw new Error(`expected an ok reply, got ${JSON.stringify(reply)}`);
    }
    return DesktopProbeResult.parse(reply.result);
  };

  // Mutation: make `grants` a required field (or drop it) → an old fake helper's
  // reply is refused / `status` loses its two lines → red.
  test("grants survive the strip schema when sent, absent when not, and do not change the offer", () => {
    const probe = parseProbe({
      protocol: 1,
      os: "darwin",
      state: "ok",
      grants: { screenRecording: true, accessibility: true },
    });
    expect(probe.grants).toEqual({ screenRecording: true, accessibility: true });
    expect(offerVerdict({ kind: "probe", probe })).toEqual({ offered: true });

    const older = parseProbe({
      protocol: 1,
      os: "darwin",
      state: "no_permission",
      detail: "Accessibility",
    });
    expect(older.grants).toBeUndefined();
    expect(offerVerdict({ kind: "probe", probe: older })).toEqual({
      offered: false,
      reason: "permission missing: Accessibility",
    });
  });
});

describe("failure clauses", () => {
  // Mutation: report the raw code → the model sees "locked" with no meaning → red.
  test("a state code becomes the English reason the ask and the tool share", () => {
    expect(helperFailureOf(new DesktopHelperError("locked", "the screen is locked"))).toEqual({
      code: "locked",
      message: "the screen is locked",
    });
    expect(helperFailureOf({ code: "locked" })).toEqual({ code: "locked", message: "" });
    expect(helperFailureOf(new Error("the desktop helper stopped")).code).toBe("internal");
    expect(desktopFailureReason("no_permission", "Screen Recording")).toBe(
      "permission missing: Screen Recording",
    );
    expect(desktopFailureReason("no_such_window")).toBe(
      "no such window — list them with desktop_windows",
    );
  });

  // Mutation: drop the `.exe` strip → a Windows helper's `chrome.exe` window is
  // not classified as a browser → red (a `desktop_shot` of it would be allowed).
  test("isBrowserApp: the table, the exe stems, case and spaces", () => {
    for (const app of [
      "Google Chrome",
      "google chrome",
      "Safari",
      "Firefox",
      "Microsoft Edge",
      "Brave Browser",
      "Arc",
      "Chromium",
      "Opera",
      "Vivaldi",
      "chrome.exe",
      "msedge.exe",
      "firefox.exe",
      "brave.exe",
      "  Firefox  ",
    ]) {
      expect(isBrowserApp(app)).toBe(true);
    }
    for (const app of ["Notes", "Finder", "Terminal", "Code", "Safari Technology Preview 2", ""]) {
      expect(isBrowserApp(app)).toBe(false);
    }
  });
});
