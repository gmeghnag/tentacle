/**
 * «◉ iPhone is watching Mail · 24:10 left» (docs/feat/desktop-live-view-phone.md,
 * step C): the text, and the row in the real `App` — the frame keeps its height,
 * the countdown re-renders the row alone, and a link that is down shows none.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { render } from "ink-testing-library";
import { App, type SessionController } from "../src/App.tsx";
import {
  type DesktopWatchNotice,
  desktopWatch,
  desktopWatchText,
} from "../src/desktop-view-row.ts";
import { setGlyphHost } from "../src/glyphs.ts";
import type { LinkStatusView } from "../src/link-status.ts";
import { inertSession } from "./session-stub.ts";

const MIN = 60_000;
const notice = (
  view: { device?: string; app: string; expiresInMs: number } | undefined,
  receivedAt = 1_000,
): DesktopWatchNotice => ({
  receivedAt,
  state: { phoneView: { ...(view === undefined ? {} : { view }) } },
});
const textOf = (n: DesktopWatchNotice, now: number) => {
  const watch = desktopWatch(n);
  return watch === null ? null : desktopWatchText(watch, now);
};

afterEach(() => setGlyphHost(null));

describe("the text", () => {
  const MAIL = { device: "iPhone", app: "Mail", expiresInMs: 30 * MIN };
  test("who, what, and the time left from this client's receipt", () => {
    setGlyphHost({ platform: "darwin", env: {} });
    expect(textOf(notice(MAIL), 1_000 + 5 * MIN + 50_000)).toBe(
      "◉ iPhone is watching Mail · 24:10 left",
    );
    expect(textOf(notice({ ...MAIL, expiresInMs: 90 * MIN }), 1_000)).toContain("1:30:00 left");
    expect(textOf(notice(MAIL), 99 * MIN)).toContain("0:00 left");
  });
  test("the legacy Windows console has an ASCII mark", () => {
    setGlyphHost({ platform: "win32", env: {} });
    expect(textOf(notice(MAIL), 1_000)).toStartWith("(o) iPhone");
  });
  test("no device name: «A phone»", () => {
    expect(textOf(notice({ app: "Mail", expiresInMs: MIN }), 1_000)).toContain(
      "A phone is watching Mail",
    );
  });
  // docs/fix/live-video-encoder.md: the picture the model's lease left on.
  test("a kept picture is watched too; a view a person opened goes first", () => {
    const kept = { app: "Notes", expiresInMs: 28 * MIN };
    expect(textOf({ receivedAt: 1_000, state: { kept } }, 1_000)).toContain(
      "A phone is watching Notes · 28:00 left",
    );
    const both = { ...notice(MAIL).state, kept };
    expect(textOf({ receivedAt: 1_000, state: both }, 1_000)).toContain("iPhone is watching Mail");
  });
  test("nobody watching, no phoneView, no notice: no row", () => {
    expect(desktopWatch(notice(undefined))).toBeNull();
    expect(desktopWatch({ receivedAt: 0, state: {} })).toBeNull();
    expect(desktopWatch(undefined)).toBeNull();
  });
  test("a hostile name is one inert, cut line", () => {
    const text = textOf(
      notice({
        device: `a\n\u001b[31mb\u202e${"x".repeat(200)}`,
        app: "M\u0007ail\r",
        expiresInMs: MIN,
      }),
      1_000,
    );
    // biome-ignore lint/suspicious/noControlCharactersInRegex: proving none is left
    expect(text).not.toMatch(/[\u0000-\u001f\u202e]/);
    expect(text).toContain("…");
    expect(text).toEndWith("is watching M ail · 1:00 left");
  });
});

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(condition: () => boolean, what: () => string): Promise<void> {
  const deadline = Date.now() + 4000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`never held:\n${what()}`);
    await delay(5);
  }
}

function mount() {
  let report: ((n: DesktopWatchNotice) => void) | null = null;
  let status: ((s: LinkStatusView) => void)[] = [];
  let appRenders = 0;
  const session = (): SessionController => ({
    ...inertSession(),
    async *send() {},
    ownsTurn: () => true,
    // Every App render reads the session's id, and nothing on a timer does.
    get sessionId() {
      appRenders += 1;
      return "S";
    },
    onDesktopLease: (listener) => {
      report = listener;
      return () => {
        report = null;
      };
    },
  });
  const app = render(
    <App
      createSession={session}
      permissions={new PermissionBroker()}
      model="m"
      cwd="/tmp/work"
      columns={100}
      link={{
        onLinkStatus: (listener) => {
          status.push(listener);
          return () => {
            status = status.filter((one) => one !== listener);
          };
        },
      }}
    />,
  );
  const frame = () => app.lastFrame() ?? "";
  return {
    app,
    frame,
    height: () => frame().split("\n").length,
    renders: () => appRenders,
    report: (n: DesktopWatchNotice) => report?.(n),
    link: (s: LinkStatusView) => {
      for (const fn of [...status]) fn(s);
    },
    ready: () => report !== null,
  };
}

describe("in the real App", () => {
  const VIEW = { device: "iPhone", app: "Mail", expiresInMs: 30 * MIN };

  // Mutation: leave the row out of `inputBoxRows` → the frame grows → red.
  test("one row; the frame keeps its height; gone with the view", async () => {
    const h = mount();
    await until(h.ready, h.frame);
    await until(() => h.frame().includes("work"), h.frame);
    const before = h.height();
    h.report(notice(VIEW, Date.now()));
    await until(() => h.frame().includes("iPhone is watching Mail"), h.frame);
    expect(h.height()).toBe(before);
    expect(h.frame().split("iPhone is watching").length).toBe(2);
    h.report(notice(undefined, Date.now()));
    await until(() => !h.frame().includes("is watching"), h.frame);
    expect(h.height()).toBe(before);
    h.app.unmount();
  });

  // Mutation: keep the clock in App → its render count moves → red.
  test("the countdown re-renders the row, not the App", async () => {
    const h = mount();
    await until(h.ready, h.frame);
    h.report(notice(VIEW, Date.now()));
    await until(() => /30:00|29:59/.test(h.frame()), h.frame);
    const at = h.renders();
    expect(at).toBeGreaterThan(0);
    await until(() => /29:58/.test(h.frame()), h.frame);
    expect(h.renders()).toBe(at);
    h.app.unmount();
  });

  test("the link down: no row, for nobody here knows; back up: the row again", async () => {
    const h = mount();
    await until(h.ready, h.frame);
    h.report(notice(VIEW, Date.now()));
    await until(() => h.frame().includes("is watching"), h.frame);
    h.link({ state: "reconnecting", attempt: 1, nextAtMs: Date.now() + 60_000 });
    await until(() => !h.frame().includes("is watching"), h.frame);
    h.link({ state: "up" });
    await until(() => h.frame().includes("is watching"), h.frame);
    h.app.unmount();
  });
});
