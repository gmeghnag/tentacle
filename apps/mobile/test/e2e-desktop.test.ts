/**
 * Flow 51's harness (docs/feat/desktop-control-d4.md S5): the hooks it calls are
 * served, and the fake helper it installs is found, probed and captured through
 * the REAL desktop link, then gone once removed.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDesktopLink, desktopToolsetOf } from "../../../packages/cli/src/desktop-link.ts";
import { DEFAULT_NEVER_CAPTURE } from "../../../packages/config/src/index.ts";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import {
  desktopEvent,
  desktopOps,
  isDesktopState,
  senderPath,
  setDesktopHelper,
} from "../e2e/desktop-fixture.ts";
import { hookFor, queryOf } from "../e2e/hooks.ts";
import { type Picture, judgePair, readBmp } from "../e2e/live-picture-check.ts";
import { LIVE_WINDOW, colourAt, liveWindowVideo } from "../e2e/live-window-video.ts";
import { FLOWS, harnessConfigText } from "../e2e/run.ts";

const REPO = join(import.meta.dir, "..", "..", "..");

describe("flow 51's harness", () => {
  test("the flow runs and its hooks are served", () => {
    expect(FLOWS).toContain("51-desktop-control");
    expect(FLOWS).toContain("63-desktop-whole-pc");
    expect(FLOWS).toContain("51b-desktop-live-box");
    expect(hookFor("/desktop-helper")).toBe("desktop-helper");
    expect(hookFor("/desktop-ops")).toBe("desktop-ops");
    // The server passes only the keys it names: a dropped `state` is a 500.
    expect(queryOf(new URL("http://h/desktop-helper?state=on"))).toEqual({ state: "on" });
    expect(queryOf(new URL("http://h/desktop-helper?state=live"))).toEqual({ state: "live" });
  });

  test("flow 51c: its states, its event hook and its switch", () => {
    expect(FLOWS).toContain("51c-desktop-view");
    expect(hookFor("/desktop-event")).toBe("desktop-event");
    expect(queryOf(new URL("http://h/desktop-event?name=hotkey"))).toEqual({ name: "hotkey" });
    expect(["view", "view-off"].every(isDesktopState)).toBe(true);
    expect(isDesktopState("views")).toBe(false);
    expect(() => desktopEvent("/nonexistent", "hotkeys")).toThrow("must be one of");
    // Only flow 51c's helper turns the phone's own view on.
    expect(JSON.parse(harnessConfigText()).desktop).toEqual({ liveVideo: true });
    expect(JSON.parse(harnessConfigText(true)).desktop).toEqual({
      liveVideo: true,
      phoneView: true,
    });
  });

  // The fixture installs a `#!/bin/sh` wrapper named `tentacle-desktop`; win32 looks for
  // `tentacle-desktop.exe`, and flow 51 runs on the Mac simulator only.
  posixOnly("bin")(
    "the installed helper probes ok, captures the run's picture and is removable",
    async () => {
      // A space in the path: the wrapper script quotes it.
      const runDir = mkdtempSync(join(tmpdir(), "flow 51 "));
      const configDir = join(runDir, "config");
      const paths = { repo: REPO, runDir, configDir };
      const link = () => createDesktopLink({ configDir, execPath: join(runDir, "bun") });
      try {
        setDesktopHelper(paths, "on");
        const live = link();
        try {
          expect(await live.ready()).toMatchObject({ offered: true, actions: true });
          expect(await live.call("shot", { window: "w-notes", maxEdge: 320 })).toMatchObject({
            app: "Notes",
            width: 320,
            height: 200,
          });
          // Flow 63: the whole computer is offered only with someone at it.
          expect(await live.call("presence", {})).toMatchObject({
            onConsole: true,
            screenLocked: false,
          });
          // Only flow 51b's `live` helper streams: flow 51 keeps its thumbnail.
          expect(await live.call("probe", {})).not.toHaveProperty("stream");
          await live.call("arm", { token: "t1", session: "s1" });
          expect(desktopOps(runDir)).toEqual(["arm t1 s1"]);
        } finally {
          live.dispose();
        }
        setDesktopHelper(paths, "live");
        const streaming = link();
        try {
          expect(await streaming.call("probe", {})).toMatchObject({ stream: true });
        } finally {
          streaming.dispose();
        }
        setDesktopHelper(paths, "off");
        const gone = link();
        expect(await gone.ready()).toEqual({ offered: false, reason: "no helper installed" });
        gone.dispose();
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    },
  );

  posixOnly("bin")("the `view` helper: its own tokens, a sender, a person's acts", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "flow 51c "));
    const configDir = join(runDir, "config");
    setDesktopHelper({ repo: REPO, runDir, configDir }, "view");
    // Stands for the Go sender: one answer line among others, then it waits.
    writeFileSync(
      senderPath(runDir),
      `#!/bin/sh\nread offer\necho "=== RUN"\nprintf '{"answer":"v=0 %s"}\\n' "$(test -s "$TENTACLE_E2E_SENDER" && echo played)"\nexec cat >/dev/null\n`,
    );
    chmodSync(senderPath(runDir), 0o755);
    const link = createDesktopLink({ configDir, execPath: join(runDir, "bun") });
    const events: unknown[] = [];
    link.onEvent((event) => events.push(event));
    const heard = async (n: number) => {
      const deadline = Date.now() + 5_000;
      while (events.length < n) {
        if (Date.now() > deadline) throw new Error(`${events.length} events of ${n}`);
        await Bun.sleep(10);
      }
      return events.at(-1);
    };
    try {
      expect(await link.ready()).toMatchObject({ offered: true, view: true });
      const { windows } = (await link.call("windows", {})) as { windows: { id: string }[] };
      expect(windows.map((w) => w.id)).toContain("w-mail");
      await link.call("arm", { token: "view-1", window: "w-mail", kind: "view", session: "s1" });
      // A view token never acts.
      await expect(
        link.call("input", { token: "view-1", window: "w-mail", input: { kind: "click" } }),
      ).rejects.toThrow();
      expect(await link.call("stream_start", { token: "view-1", offer: "v=0" })).toMatchObject({
        answer: "v=0 played",
      });
      desktopEvent(runDir, "hidden");
      expect(await heard(1)).toMatchObject({ event: "stream", reason: "window-hidden" });
      desktopEvent(runDir, "hotkey");
      expect(await heard(2)).toMatchObject({ event: "stopped", token: "view-1" });
      desktopEvent(runDir, "locked");
      const deadline = Date.now() + 5_000;
      let refused = "";
      while (refused === "" && Date.now() < deadline) {
        await link.call("windows", {}).catch((error: Error) => {
          refused = error.message;
        });
      }
      expect(refused).toContain("locked");
      expect(desktopOps(runDir)).toEqual(["arm-view view-1 w-mail", "stream_start view-1"]);
    } finally {
      link.dispose();
      rmSync(runDir, { recursive: true, force: true });
    }
  });
});

describe("flow 51c's list", () => {
  // docs/fix/desktop-app-identity.md D3: a window whose app the helper does not identify is
  // never shown. The real helper always identifies it; a fake that does not shows the phone
  // fewer windows than the flow picks from. Mutation: drop one window's `identity` → red.
  posixOnly("bin")("the phone is offered every window the flow taps, none withheld", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "flow 51c list "));
    const configDir = join(runDir, "config");
    setDesktopHelper({ repo: REPO, runDir, configDir }, "view");
    const link = createDesktopLink({ configDir, execPath: join(runDir, "bun") });
    // The daemon's own wiring: that is where a missing identity becomes an unreadable one.
    const toolset = desktopToolsetOf(link, DEFAULT_NEVER_CAPTURE, {
      actions: true,
      cwd: runDir,
      os: "darwin",
      liveVideo: true,
      phoneView: { available: true },
    });
    try {
      expect(await link.ready()).toMatchObject({ offered: true, view: true });
      const listed = await toolset.windowsForPerson("S");
      expect(listed).toMatchObject({ ok: true, hiddenCount: 1, notShownCount: 0 });
      expect(listed.ok ? listed.windows.map((w) => w.id) : []).toEqual([
        "w-notes",
        "w-mail",
        "w-mail-2",
        "w-terminal",
      ]);
      expect(await toolset.viewOpen("S", "w-mail", "Mail", { id: "phone" }, "c1")).toMatchObject({
        ok: true,
      });
      expect(desktopOps(runDir)).toEqual([expect.stringMatching(/^arm-view \S+ w-mail$/)]);
    } finally {
      link.dispose();
      rmSync(runDir, { recursive: true, force: true });
    }
  });
});

describe("flow 51c's picture", () => {
  test("the clip: one keyframe with its parameter sets, then P frames, each delimited", () => {
    const clip = liveWindowVideo();
    const types: number[] = [];
    for (let i = 0; i + 3 < clip.length; i++) {
      if (clip[i] === 0 && clip[i + 1] === 0 && clip[i + 2] === 1) {
        types.push((clip[i + 3] ?? 0) & 0x1f);
      }
    }
    expect(types.slice(0, 4)).toEqual([9, 7, 8, 5]);
    const rest = types.slice(4);
    expect(rest.length).toBeGreaterThan(200);
    expect(rest.every((type, i) => type === (i % 2 === 0 ? 9 : 1))).toBe(true);
  });

  /** A phone screen with the drawn window at `left, top`, twice its size. */
  const SCREEN = { width: 900, height: 1200 };
  const screen = (step: number): Picture => ({
    ...SCREEN,
    at: (x, y) => {
      const wx = Math.floor((x - 90) / 2);
      const wy = Math.floor((y - 300) / 2);
      const inside = wx >= 0 && wy >= 0 && wx < LIVE_WINDOW.width && wy < LIVE_WINDOW.height;
      return inside ? colourAt(wx, wy, step) : [28, 28, 30];
    },
  });
  /** The same shot on its side, as a landscape capture may come out. */
  const turned = (picture: Picture): Picture => ({
    width: picture.height,
    height: picture.width,
    at: (x, y) => picture.at(y, picture.height - 1 - x),
  });
  const blank: Picture = { ...SCREEN, at: () => [28, 28, 30] };
  const spinner: Picture = {
    ...SCREEN,
    at: (x, y) => (x > 400 && x < 440 && y > 500 && y < 540 ? [255, 255, 255] : [28, 28, 30]),
  };

  test("both markers and a moved bar pass, either way up", () => {
    expect(judgePair(screen(1), screen(2)).ok).toBe(true);
    expect(judgePair(turned(screen(1)), turned(screen(9))).ok).toBe(true);
  });

  test("a blank pair, a spinner, a frozen pair and a picture that goes away fail", () => {
    expect(judgePair(blank, blank)).toMatchObject({ ok: false });
    expect(judgePair(blank, spinner)).toMatchObject({ ok: false });
    expect(judgePair(screen(3), screen(3))).toMatchObject({
      why: "the picture is frozen (0 points moved)",
    });
    expect(judgePair(screen(1), blank)).toMatchObject({ ok: false });
  });

  test("something moving outside the picture is not the picture moving", () => {
    const clock: Picture = {
      ...SCREEN,
      at: (x, y) => (y < 60 ? [255, 255, 255] : screen(3).at(x, y)),
    };
    expect(judgePair(screen(3), clock)).toMatchObject({ ok: false });
  });

  test("a BMP is read bottom-up, padded rows and all", () => {
    const bytes = new Uint8Array(54 + 16);
    const view = new DataView(bytes.buffer);
    view.setUint32(10, 54, true);
    view.setInt32(18, 2, true);
    view.setInt32(22, 2, true);
    view.setUint16(28, 24, true);
    bytes.set([3, 2, 1], 54 + 8); // the TOP row's first pixel, stored last, as BGR
    expect(readBmp(bytes)?.at(0, 0)).toEqual([1, 2, 3]);
    expect(readBmp(bytes.slice(0, 60))).toBeNull();
  });
});
