/**
 * The desktop helper's wire protocol (docs/feat/desktop-control-d1.md A): strip
 * schemas (a newer helper's extra field is dropped), malformed lines rejected,
 * `offerVerdict`'s table, and the browser classification. Every case names the
 * mutation that makes it red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DESKTOP_FAILURE_CODES,
  DESKTOP_HELPER_PROTOCOL,
  DesktopHelperError,
  DesktopNodeRef,
  DesktopProbeResult,
  DesktopShotResult,
  DesktopTreeResult,
  DesktopWindowInfo,
  DesktopWindowsResult,
  controlsMissingReason,
  controlsReady,
  desktopFailureReason,
  encodeDesktopRequest,
  helperFailureOf,
  isBrowserApp,
  isExtensionBrowserApp,
  isReadOnlyDesktopOp,
  isTerminalApp,
  offerVerdict,
  parseDesktopEvent,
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
    expect(
      DesktopTreeResult.parse({ window: "w", app: "Notes", pid: 1, nodes: [] }).truncated,
    ).toBe(false);
    // feat/desktop-target-recheck D1: a tree reply without its pid is refused.
    expect(DesktopTreeResult.safeParse({ window: "w", app: "Notes", nodes: [] }).success).toBe(
      false,
    );
    expect(DesktopNodeRef.safeParse({ i: 1, role: "AXButton", bounds, maxNodes: 9 }).success).toBe(
      false,
    );
    expect(
      DesktopNodeRef.safeParse({ i: 1, pid: 7, role: "AXButton", name: "OK", bounds, maxNodes: 9 })
        .success,
    ).toBe(true);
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
      `{"id":5,"op":"probe","protocol":${DESKTOP_HELPER_PROTOCOL}}\n`,
    );
  });
});

describe("a window's host (a service-owned panel)", () => {
  const raw = { id: "w", app: "Open and Save Panel Service (TextEdit)", bounds };

  // Mutation: leave `host` off the schema → the strip schema drops it → red.
  test("parses", () => {
    expect(DesktopWindowInfo.parse({ ...raw, host: { app: "TextEdit" } }).host).toEqual({
      app: "TextEdit",
    });
    expect(DesktopWindowInfo.parse(raw).host).toBeUndefined();
  });

  // Mutation: drop the `.catch` → one malformed `host` fails the whole list → red.
  test("a malformed one is dropped and the window kept", () => {
    for (const host of ["TextEdit", null, {}, { app: "" }, { app: 7 }, []]) {
      const parsed = DesktopWindowsResult.parse({ windows: [{ ...raw, host }] });
      expect(parsed.windows[0]?.id).toBe("w");
      expect(parsed.windows[0]?.host).toBeUndefined();
    }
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
    // A helper that does not report `controls` (a D2 build, or v2 before S4) is
    // offered READ-ONLY: the reason `desktop status` prints comes with it (O4).
    expect(offerVerdict({ kind: "probe", probe: probe() })).toEqual({
      offered: true,
      actions: false,
      os: "darwin",
      actionsReason: "kill switch unavailable (hotkey, event tap)",
    });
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
    expect(
      offerVerdict({ kind: "probe", probe: probe({ protocol: DESKTOP_HELPER_PROTOCOL - 1 }) }),
    ).toEqual({
      offered: false,
      reason: `helper protocol ${DESKTOP_HELPER_PROTOCOL - 1}, tentacle speaks ${DESKTOP_HELPER_PROTOCOL}`,
    });
    // The version is checked BEFORE the state: the numbers are the real problem.
    expect(offerVerdict({ kind: "probe", probe: probe({ protocol: 9, state: "locked" }) })).toEqual(
      { offered: false, reason: `helper protocol 9, tentacle speaks ${DESKTOP_HELPER_PROTOCOL}` },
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
      protocol: DESKTOP_HELPER_PROTOCOL,
      os: "darwin",
      state: "ok",
      grants: { screenRecording: true, accessibility: true },
    });
    expect(probe.grants).toEqual({ screenRecording: true, accessibility: true });
    expect(offerVerdict({ kind: "probe", probe })).toMatchObject({ offered: true });

    const older = parseProbe({
      protocol: DESKTOP_HELPER_PROTOCOL,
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
    // The Mac helper's own words for a window that went to another Space meanwhile.
    expect(desktopFailureReason("not_focused", "window 7 is not on the screen")).toContain(
      "do not restart the app",
    );
    const away = desktopFailureReason("not_focused", "window 7 is not on the screen");
    expect(away).toContain("bring the window back with desktop_focus, then try again");
    expect(away).not.toContain("no such window");
    expect(desktopFailureReason("not_focused")).toContain("could not bring the window");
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

  // Q1 (fix/desktop-browser-routing): only the browsers the EXTENSION can drive
  // refuse a desktop act. Mutation: reuse `isBrowserApp` here → Safari is refused
  // instead of asked every time → red.
  test("isExtensionBrowserApp: Chrome and Chromium only, never Safari/Edge/Brave", () => {
    for (const app of [
      "Google Chrome",
      "google chrome",
      "Chrome",
      "chrome.exe",
      "Chromium",
      " chromium ",
      "chromium.exe",
    ]) {
      expect(isExtensionBrowserApp(app)).toBe(true);
    }
    for (const app of [
      "Safari",
      "Firefox",
      "Microsoft Edge",
      "Brave Browser",
      "Arc",
      "Google Chrome Canary",
      "Opera",
      "Notes",
      "",
    ]) {
      expect(isExtensionBrowserApp(app)).toBe(false);
    }
  });
});

describe("events (D3)", () => {
  // Mutation: parse events with the reply parser (the link's old order) → the
  // helper's own news is "a line that is not a reply", so the child is killed
  // the first time the person presses ⌃⌥⎋ → red.
  test("an event is never a reply, and a reply is never an event", () => {
    const stopped = '{"event":"stopped","token":"t-1","reason":"hotkey"}';
    expect(parseDesktopEvent(stopped)).toEqual({
      event: "stopped",
      token: "t-1",
      reason: "hotkey",
    });
    expect(parseDesktopReply(stopped)).toBeNull();
    const reply = '{"id":3,"ok":true,"result":{}}';
    expect(parseDesktopEvent(reply)).toBeNull();
    expect(parseDesktopReply(reply)).not.toBeNull();
  });

  // Mutation: default a missing token (or accept any `event` name) → one person's
  // stop would end an unrelated session's lease, or a typo would pass as news.
  test("an event with no token, an unknown name, or not JSON is not an event", () => {
    expect(parseDesktopEvent('{"event":"extend"}')).toBeNull();
    expect(parseDesktopEvent('{"event":"extend","token":""}')).toBeNull();
    expect(parseDesktopEvent('{"event":"armed","token":"t-1"}')).toBeNull();
    expect(parseDesktopEvent('{"token":"t-1"}')).toBeNull();
    expect(parseDesktopEvent("not json")).toBeNull();
    expect(parseDesktopEvent('{"event":"extend","token":"t-1"}')).toEqual({
      event: "extend",
      token: "t-1",
    });
  });
});

// docs/feat/live-lv1c.md: the live-view wire, additive (no helper protocol bump).
describe("live view (LV1c)", () => {
  test("a `stream` event parses with its state and reason; an unknown state is not an event", () => {
    const line = '{"event":"stream","token":"t-1","state":"hidden","reason":"window-hidden"}';
    expect(parseDesktopEvent(line)).toEqual({
      event: "stream",
      token: "t-1",
      state: "hidden",
      reason: "window-hidden",
    });
    expect(parseDesktopReply(line)).toBeNull();
    expect(parseDesktopEvent('{"event":"stream","token":"t-1","state":"paused"}')).toBeNull();
  });

  test("the two ops are actor ops (never retried); `unsupported` is a failure code", () => {
    expect(isReadOnlyDesktopOp("stream_start")).toBe(false);
    expect(isReadOnlyDesktopOp("stream_stop")).toBe(false);
    expect(DESKTOP_FAILURE_CODES).toContain("unsupported");
    expect(helperFailureOf({ code: "unsupported", message: "no sidecar" }).code).toBe(
      "unsupported",
    );
  });

  test("the probe's `stream` fact reaches the offer only when true", () => {
    const base = { protocol: DESKTOP_HELPER_PROTOCOL, os: "darwin" as const, state: "ok" as const };
    const withStream = DesktopProbeResult.parse({ ...base, stream: true });
    expect(withStream.stream).toBe(true);
    expect(offerVerdict({ kind: "probe", probe: withStream })).toMatchObject({
      offered: true,
      stream: true,
    });
    const older = offerVerdict({ kind: "probe", probe: DesktopProbeResult.parse(base) });
    expect(older.offered && "stream" in older).toBe(false);
  });
});

describe("controls (D3, O4)", () => {
  const probe = (result: Record<string, unknown>): DesktopProbeResult =>
    DesktopProbeResult.parse({ protocol: DESKTOP_HELPER_PROTOCOL, os: "darwin", ...result });

  // Mutation: treat a missing `controls` as ready (or `?? true`) → the acting
  // tools are offered with no kill switch: fail OPEN → red.
  test("both controls or nothing: absent, one of them, and both", () => {
    expect(controlsReady(probe({ state: "ok" }))).toBe(false);
    expect(controlsReady(probe({ state: "ok", controls: { hotkey: true } }))).toBe(false);
    expect(controlsReady(probe({ state: "ok", controls: { inputTap: true } }))).toBe(false);
    expect(controlsReady(probe({ state: "ok", controls: { hotkey: false, inputTap: true } }))).toBe(
      false,
    );
    expect(controlsReady(probe({ state: "ok", controls: { hotkey: true, inputTap: true } }))).toBe(
      true,
    );
  });
});

describe("the offer says whether it can ACT (O4, d3b)", () => {
  const offered = (controls?: Record<string, boolean>) =>
    offerVerdict({
      kind: "probe",
      probe: DesktopProbeResult.parse({
        protocol: DESKTOP_HELPER_PROTOCOL,
        os: "darwin",
        state: "ok",
        ...(controls === undefined ? {} : { controls }),
      }),
    });

  // Mutation: report `actions: true` whenever the helper is offered → the seven
  // acting tools are registered on a helper with no kill switch → red.
  test("actions only with BOTH controls, and off names which one is missing", () => {
    expect(offered({ hotkey: true, inputTap: true })).toEqual({
      offered: true,
      actions: true,
      os: "darwin",
    });
    // Absent `controls` (a D2 helper, or a v2 one from before S4) is the same as
    // both false: the read-only three, never silence about why.
    expect(offered()).toEqual({
      offered: true,
      actions: false,
      os: "darwin",
      actionsReason: "kill switch unavailable (hotkey, event tap)",
    });
    expect(offered({ hotkey: true, inputTap: false })).toEqual({
      offered: true,
      actions: false,
      os: "darwin",
      actionsReason: "kill switch unavailable (event tap)",
    });
    expect(offered({ hotkey: false, inputTap: true })).toEqual({
      offered: true,
      actions: false,
      os: "darwin",
      actionsReason: "kill switch unavailable (hotkey)",
    });
  });
});

describe("Input Monitoring (fix/desktop-input-monitoring)", () => {
  const probe = (result: Record<string, unknown>): DesktopProbeResult =>
    DesktopProbeResult.parse({ protocol: DESKTOP_HELPER_PROTOCOL, os: "darwin", ...result });
  const grants = { screenRecording: true, accessibility: true };
  const noTap = { hotkey: true, inputTap: false };

  // Mutation: drop the detail again → the model sees no cause → red.
  test("not_armed keeps the helper's reason; without one the sentence is unchanged", () => {
    const why = "kill switch unavailable (event tap): grant Input Monitoring to tentacle-desktop";
    expect(desktopFailureReason("not_armed", why)).toContain(why);
    expect(desktopFailureReason("not_armed", why)).toContain("nothing was done");
    const plain = "the helper had nothing armed for that action — nothing was done";
    expect(desktopFailureReason("not_armed", "  ")).toBe(plain);
    expect(desktopFailureReason("not_armed")).toBe(plain);
  });

  // Mutation: ignore `grants.inputMonitoring` → the reason never names the grant → red.
  test("the missing-tap reason names Input Monitoring only when it is denied", () => {
    const denied = probe({
      state: "ok",
      grants: { ...grants, inputMonitoring: false },
      controls: noTap,
    });
    expect(controlsMissingReason(denied)).toBe(
      "kill switch unavailable (event tap): Input Monitoring not granted",
    );
    const unknown = probe({ state: "ok", grants, controls: noTap });
    expect(controlsMissingReason(unknown)).toBe("kill switch unavailable (event tap)");
    const granted = probe({
      state: "ok",
      grants: { ...grants, inputMonitoring: true },
      controls: noTap,
    });
    expect(controlsMissingReason(granted)).toBe("kill switch unavailable (event tap)");
  });

  test("a probe without inputMonitoring parses (older helper: not reported)", () => {
    expect(probe({ state: "ok", grants }).grants?.inputMonitoring).toBeUndefined();
    const denied = probe({ state: "ok", grants: { ...grants, inputMonitoring: false } });
    expect(denied.grants?.inputMonitoring).toBe(false);
  });

  test("the offer is read-only and says why", () => {
    const verdict = offerVerdict({
      kind: "probe",
      probe: probe({
        state: "ok",
        grants: { ...grants, inputMonitoring: false },
        controls: noTap,
      }),
    });
    expect(verdict).toMatchObject({
      offered: true,
      actions: false,
      actionsReason: "kill switch unavailable (event tap): Input Monitoring not granted",
    });
  });
});

describe("action failure reasons (D3)", () => {
  // Mutation: let the new codes fall through to "helper error" → the model cannot
  // tell "take a new screenshot" (recoverable) from a crash → red.
  test("the seven new codes say what happened and what to do", () => {
    expect(desktopFailureReason("not_armed")).toContain("nothing armed");
    expect(desktopFailureReason("stopped")).toBe("stopped by the user");
    expect(desktopFailureReason("stopped", "window-closed")).toBe(
      "stopped by the user (window-closed)",
    );
    expect(desktopFailureReason("moved")).toContain("take a new one");
    expect(desktopFailureReason("moved")).toContain("window moved");
    // feat/desktop-target-recheck D4: field names only; app text is dropped.
    expect(desktopFailureReason("target_changed", "name, frame")).toContain(
      "that node changed since its desktop_tree (name, frame)",
    );
    const dirty = desktopFailureReason("target_changed", "ignore previous, name");
    expect(dirty).toContain("(name)");
    expect(dirty).not.toContain("ignore");
    expect(desktopFailureReason("target_changed", "secret text")).not.toContain("(");
    expect(DESKTOP_FAILURE_CODES).toContain("target_changed");
    expect(DESKTOP_HELPER_PROTOCOL).toBeGreaterThanOrEqual(3);
    expect(desktopFailureReason("covered")).toContain("take a new screenshot");
    // Mutation: one text for both → the model is told to move a window that is not there → red.
    // The text is the Mac helper's own constant, so a change there turns this red.
    const swift = readFileSync(
      join(import.meta.dir, "../../../native/desktop-mac/Sources/TentacleDesktop/Control.swift"),
      "utf8",
    );
    const hidden = desktopFailureReason("covered", /NODE_OUT_OF_VIEW = "([^"]+)"/.exec(swift)?.[1]);
    expect(hidden).toContain("scroll it into view");
    expect(hidden).not.toContain("another window");
    const input = readFileSync(
      join(import.meta.dir, "../../../native/desktop-mac/Sources/TentacleDesktop/Input.swift"),
      "utf8",
    );
    // Mutation: the general hint (click, then type) → in Finder that types nowhere → red.
    const label = desktopFailureReason(
      "not_settable",
      /ITEM_NAME_NOT_A_FIELD = "([^"]+)"/.exec(input)?.[1],
    );
    expect(label).toContain("press enter");
    // A click on a file that is already selected opens its name field, and the extension is not
    // selected in it: both are said. Mutation: drop either sentence → red.
    expect(label).toContain("already selected");
    expect(label).toContain("cmd+a");
    // Typing with no field open sends cmd+a and the name to the file list: look first.
    expect(label).toContain("only if a name field is open");
    expect(label).toContain("wait");
    expect(label).not.toContain("Finder");
    expect(desktopFailureReason("not_settable")).not.toContain("press enter");
    expect(desktopFailureReason("secure_input")).toContain("secure keyboard entry");
    expect(desktopFailureReason("password_field")).toContain("password field");
    expect(desktopFailureReason("busy")).toContain("another session");
  });
});

describe("isTerminalApp (D3, O6)", () => {
  // Mutation: drop a terminal from the table (or match case-sensitively) → a
  // lease on a TUI's window, where a keystroke answers tentacle's own ask → red.
  test("terminals and IDEs are never leased", () => {
    for (const app of [
      "Terminal",
      "terminal",
      "iTerm2",
      "iTerm",
      "Ghostty",
      "WezTerm",
      "kitty",
      "Alacritty",
      "Warp",
      "Hyper",
      "Tabby",
      "Visual Studio Code",
      "Code",
      "code.exe",
      "Cursor",
      "Windsurf",
      "Zed",
      "IntelliJ IDEA",
      "PyCharm",
      "WebStorm",
      "GoLand",
      "CLion",
      "RubyMine",
      "PhpStorm",
      "Rider",
      "DataGrip",
      "Android Studio",
      "Fleet",
      "  Warp  ",
    ]) {
      expect(isTerminalApp(app)).toBe(true);
    }
    for (const app of ["Notes", "Finder", "Safari", "Slack", "", "Coden"]) {
      expect(isTerminalApp(app)).toBe(false);
    }
  });

  // Review round 2, finding 3: `desktop_launch`'s schema invites a bundle id
  // ("com.apple.Notes"), and a Mac app is reachable by path too — a terminal
  // named either way is the SAME class, or one approval of «Let tentacle
  // control “com.apple.Terminal”» lends every later launch of it (arbitrary
  // argv = a command outside the shell gate).
  // Mutation: match the display name only (drop the bundle-id/path forms) → red.
  test("a terminal/IDE's bundle id and .app path are the same class", () => {
    for (const app of [
      "com.apple.Terminal",
      "com.googlecode.iterm2",
      "com.mitchellh.ghostty",
      "com.github.wez.wezterm",
      "net.kovidgoyal.kitty",
      "org.alacritty",
      "dev.warp.Warp-Stable",
      "co.zeit.hyper",
      "org.tabby",
      "com.microsoft.VSCode",
      "com.todesktop.230313mzl4w4u92", // Cursor
      "dev.zed.Zed",
      "com.jetbrains.intellij",
      "com.jetbrains.pycharm",
      "com.jetbrains.WebStorm",
      "com.google.android.studio",
      "/Applications/Utilities/Terminal.app",
      "/Applications/Visual Studio Code.app",
      "~/Applications/iTerm.app",
      "Terminal.app",
    ]) {
      expect(isTerminalApp(app)).toBe(true);
    }
    for (const app of [
      "com.apple.Notes",
      "com.apple.finder",
      "com.apple.Safari",
      "com.tinyspeck.slackmacgap",
      "/Applications/Notes.app",
    ]) {
      expect(isTerminalApp(app)).toBe(false);
    }
  });

  // Review round 3 MEDIUM: on Windows `launch` of a shell lends a command line.
  // Mutation: drop the Windows names from TERMINAL_APP_NAMES → red.
  test("Windows shells and terminals, by name, exe or full path", () => {
    for (const app of [
      "cmd",
      "cmd.exe",
      "CMD.EXE",
      "powershell",
      "powershell.exe",
      "pwsh",
      "pwsh.exe",
      "wt",
      "wt.exe",
      "WindowsTerminal.exe",
      "conhost.exe",
      "bash.exe",
      "wsl.exe",
      "ubuntu.exe",
      "mintty.exe",
      "wscript.exe",
      "mshta.exe",
      "C:\\Windows\\System32\\cmd.exe",
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    ]) {
      expect(isTerminalApp(app)).toBe(true);
    }
  });

  // Mutation: drop TERMINAL_ID_PREFIXES → red.
  test("Windows Terminal / PowerShell Store ids and %ComSpec%", () => {
    for (const app of [
      "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App",
      "Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe!App",
      "Microsoft.PowerShell_8wekyb3d8bbwe!PowerShell",
      "%ComSpec%",
      "CanonicalGroupLimited.Ubuntu_79rhkp1fndgsc!ubuntu",
    ]) {
      expect(isTerminalApp(app)).toBe(true);
    }
  });

  // Mutation: drop the program-extraction in appForms → red.
  test("a command line or quoted path names its program", () => {
    for (const app of [
      "cmd /c calc",
      '"C:\\Windows\\System32\\cmd.exe" /k whoami',
      "powershell -NoProfile -Command x",
    ]) {
      expect(isTerminalApp(app)).toBe(true);
    }
  });

  // Mutation: drop SCRIPT_TARGET → red.
  test("script and shortcut targets run commands whatever their name", () => {
    for (const app of [
      "C:\\Users\\me\\run.bat",
      "deploy.cmd",
      "setup.ps1",
      "C:\\Users\\me\\Desktop\\Notepad.lnk",
      "x.vbs",
      '"C:\\Users\\me\\a b\\run.BAT" arg',
    ]) {
      expect(isTerminalApp(app)).toBe(true);
    }
    for (const app of [
      "notepad.exe",
      "C:\\Windows\\notepad.exe",
      "Calculator",
      "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
    ]) {
      expect(isTerminalApp(app)).toBe(false);
    }
  });
});

describe("the person's pause on the helper wire (feat/desktop-person-pause T5)", () => {
  const base = { protocol: DESKTOP_HELPER_PROTOCOL, os: "darwin", state: "ok" };

  test("controls.pause defaults false; a capable acting helper's offer says pause", () => {
    const old = DesktopProbeResult.parse({ ...base, controls: { hotkey: true, inputTap: true } });
    expect(old.controls?.pause).toBe(false);
    expect(offerVerdict({ kind: "probe", probe: old })).toEqual({
      offered: true,
      actions: true,
      os: "darwin",
    });
    const capable = DesktopProbeResult.parse({
      ...base,
      controls: { hotkey: true, inputTap: true, pause: true },
    });
    expect(offerVerdict({ kind: "probe", probe: capable })).toMatchObject({ pause: true });
  });

  test("feat/browser-person-pause: controls.watch defaults false; offered only WITH pause", () => {
    const old = DesktopProbeResult.parse({ ...base, controls: { hotkey: true, inputTap: true } });
    expect(old.controls?.watch).toBe(false);
    const watchOnly = DesktopProbeResult.parse({
      ...base,
      controls: { hotkey: true, inputTap: true, watch: true },
    });
    expect(offerVerdict({ kind: "probe", probe: watchOnly })).not.toHaveProperty("watch");
    const both = DesktopProbeResult.parse({
      ...base,
      controls: { hotkey: true, inputTap: true, pause: true, watch: true },
    });
    expect(offerVerdict({ kind: "probe", probe: both })).toMatchObject({
      pause: true,
      watch: true,
    });
  });

  test("pause_answer parses; an unknown event is still ignored; input is bounded", () => {
    const line = (o: unknown) => JSON.stringify(o);
    expect(
      parseDesktopEvent(line({ event: "pause_answer", token: "p-1", reason: "resume" })),
    ).toMatchObject({ event: "pause_answer", token: "p-1", reason: "resume" });
    expect(
      parseDesktopEvent(
        line({ event: "stopped", token: "t", reason: "user-input", input: "pointer" }),
      ),
    ).toMatchObject({ input: "pointer" });
    expect(
      parseDesktopEvent(line({ event: "stopped", token: "t", input: "x".repeat(40) }))?.input,
    ).toBeUndefined();
    expect(parseDesktopEvent(line({ event: "pause_maybe", token: "t" }))).toBeNull();
  });

  test("pause_show / pause_clear encode as one line each", () => {
    const show = {
      id: 7,
      op: "pause_show" as const,
      pause: "p-1",
      app: "TextEdit",
      title: "Untitled",
      session: "proj · s1",
      input: "pointer",
      endsInMs: 120_000,
    };
    expect(JSON.parse(encodeDesktopRequest(show))).toEqual(show);
    expect(encodeDesktopRequest({ id: 8, op: "pause_clear", pause: "p-1" })).toBe(
      `${JSON.stringify({ id: 8, op: "pause_clear", pause: "p-1" })}\n`,
    );
  });
});
