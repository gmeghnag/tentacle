/**
 * feat/desktop-whole-pc D7: while the whole-computer consent stands, the status
 * bar says so in the auto-accept slot, with the minutes or that it is paused.
 *
 * The owner's TUI variant A (D9): minutes, or that it is paused, and how to stop.
 *
 * Mutations: stop passing `wholePc` to the bar, or never subscribe → red.
 */
import { describe, expect, test } from "bun:test";
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import { render } from "ink-testing-library";
import { until } from "../../client/test/support/fakes.ts";
import { App } from "../src/App.tsx";
import type { SessionController } from "../src/app-types.ts";
import { type WholePcHint, autoAcceptHints } from "../src/auto-accept-hint.ts";
import { cellWidth } from "../src/cells.ts";
import { StatusBar } from "../src/components/StatusBar.tsx";
import { setGlyphHost } from "../src/glyphs.ts";
import type { LinkStatusView } from "../src/link-status.ts";
import { pillView } from "../src/status-view.ts";
import { msToNextMinute, wholePcHintOf } from "../src/useWholePc.ts";
import { inertSession } from "./session-stub.ts";

const MIN = 60_000;
const CONSENT = { consentId: "C1", expiresInMs: 23 * MIN };
const SHIFT_TAB = "\u001b[Z";

describe("the consent in the status bar", () => {
  test("the App follows the daemon: granted, paused, ended", async () => {
    let emit: ((notice: SessionDesktopLeaseNotice) => void) | undefined;
    const session: SessionController = {
      ...inertSession(),
      async *send() {},
      onDesktopLease: (listener) => {
        emit = listener;
        return () => {
          emit = undefined;
        };
      },
    };
    const feed = (state: SessionDesktopLeaseNotice["state"]) =>
      emit?.({ sessionId: "S", state, receivedAt: Date.now() });
    const { stdin, lastFrame, unmount } = render(
      <App createSession={() => session} model="m" cwd="/tmp/work" desktopControl />,
    );
    const shows = (text: string) => until(() => (lastFrame() ?? "").includes(text));
    await until(() => emit !== undefined);
    stdin.write(SHIFT_TAB);
    await shows("auto-accept on (+desktop)");
    feed({ wholePc: CONSENT });
    await shows("auto-accept on · ▣ PC 23 min · ⌃⌥⎋ stop");
    feed({ wholePc: { ...CONSENT, suspended: "remote" } });
    await shows("auto-accept on · ⏸ PC paused · Started elsewhere · ⌃⌥⎋ stop");
    feed({ wholePc: { ...CONSENT, suspended: "idle" } });
    await shows("auto-accept on · ⏸ PC paused · Nobody at the PC · ⌃⌥⎋ stop");
    feed({});
    await shows("auto-accept on (+desktop)");
    // feat/desktop-whole-pc P4 c: the person's option, and a stop that takes it back.
    feed({ unasked: true });
    await shows("auto-accept on (+desktop, no app questions)");
    feed({});
    await until(() => !(lastFrame() ?? "").includes("no app questions"));
    expect(lastFrame()).toContain("auto-accept on (+desktop)");
    unmount();
    // Unsubscribed with the App.
    await until(() => emit === undefined);
  });

  // Mutation: the start's word ignored, or kept after the session said otherwise → red.
  test("before a session speaks the bar says what tentacle started with", async () => {
    let emit: ((notice: SessionDesktopLeaseNotice) => void) | undefined;
    const session: SessionController = {
      ...inertSession(),
      async *send() {},
      onDesktopLease: (listener) => {
        emit = listener;
        return () => {};
      },
    };
    const { stdin, lastFrame, unmount } = render(
      <App createSession={() => session} model="m" cwd="/tmp" desktopControl desktopUnasked />,
    );
    const said = () => (lastFrame() ?? "").includes("no app questions");
    await until(() => emit !== undefined);
    expect(said()).toBe(false);
    stdin.write(SHIFT_TAB);
    await until(said);
    emit?.({ sessionId: "S", state: {}, receivedAt: Date.now() });
    await until(() => !said());
    unmount();
  });

  test("the App shows no consent while the link is down", async () => {
    let emit: ((notice: SessionDesktopLeaseNotice) => void) | undefined;
    const session: SessionController = {
      ...inertSession(),
      async *send() {},
      onDesktopLease: (listener) => {
        emit = listener;
        return () => {
          emit = undefined;
        };
      },
    };
    const listeners = new Set<(status: LinkStatusView) => void>();
    const link = {
      onLinkStatus(listener: (status: LinkStatusView) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const { stdin, lastFrame, unmount } = render(
      <App createSession={() => session} model="m" cwd="/tmp/work" desktopControl link={link} />,
    );
    const shows = (text: string) => until(() => (lastFrame() ?? "").includes(text));
    await until(() => emit !== undefined && listeners.size > 0);
    stdin.write(SHIFT_TAB);
    await shows("auto-accept on (+desktop)");
    emit?.({ sessionId: "S", state: { wholePc: CONSENT }, receivedAt: Date.now() });
    await shows("▣ PC 23 min");
    for (const listener of listeners) {
      listener({ state: "reconnecting", attempt: 1, nextAtMs: Date.now() + 1_000 });
    }
    await until(() => !(lastFrame() ?? "").includes("▣ PC"));
    expect(lastFrame()).not.toContain("⏸ PC");
    for (const listener of listeners) listener({ state: "up" });
    await shows("▣ PC 23 min");
    unmount();
    // Unsubscribed with the App.
    await until(() => emit === undefined && listeners.size === 0);
  });

  test("the minutes run on this client's clock and end at the expiry", () => {
    const notice = { sessionId: "S", state: { wholePc: CONSENT }, receivedAt: 1_000 };
    expect(wholePcHintOf(notice, 1_000 + 2 * MIN)).toEqual({ minutes: 21 });
    expect(wholePcHintOf(notice, 1_000 + 23 * MIN)).toBeNull();
    expect(wholePcHintOf(null, 0)).toBeNull();
    // Painted again exactly when the number changes. Mutation: the fixed 10 s → red.
    expect(msToNextMinute(notice, 1_000 + 2 * MIN + 59_000)).toBe(1_000);
    expect(msToNextMinute(notice, 1_000 + 2 * MIN)).toBe(MIN);
    expect(msToNextMinute(notice, 1_000 + 23 * MIN)).toBeNull();
  });

  test("auto-accept off never claims it", () => {
    const wholePc = { minutes: 5 };
    expect(autoAcceptHints({ on: false, desktop: true, wholePc })).toEqual([
      "auto-accept off (shift+tab)",
    ]);
  });

  // A consent this strong is never what a short line drops: everything else goes
  // first, then its minutes, then its keys. Mutations: no strip of the others in
  // `statusLayoutKeeping`, or no last hint → red.
  const LIVE = { minutes: 60 };
  const IDLE = { minutes: 60, paused: "idle" as const };
  const CROWD = {
    capsMarker: "⊘ 3 skills off",
    browser: { text: "browser on", warnings: ["▲ PAGES"] },
    tokens: { prompt: 12_000, completion: 3_000 },
    target: { daemon: true as const },
    pill: pillView({ agents: 2, jobs: 1 } as Parameters<typeof pillView>[0]),
  };
  const barAt = (columns: number, wholePc: WholePcHint | null, more: object = {}) => {
    const { lastFrame, unmount } = render(
      <StatusBar
        cwd="/tmp/work/some/long/project"
        tokens={null}
        contextTokens={128_000}
        contextWindow={128_000}
        columns={columns}
        autoApprove
        wholePc={wholePc}
        {...more}
      />,
    );
    const frame = lastFrame() ?? "";
    unmount();
    expect(frame.split("\n").length).toBe(1);
    // Ink's grid gives `⏸` one cell and `string-width` two (docs/library-bugs.md).
    expect(cellWidth(frame.replace("⏸", "|"))).toBeLessThanOrEqual(columns);
    return frame;
  };

  test.each([
    [80, LIVE, "⏵⏵ auto-accept on · ▣ PC 60 min · ⌃⌥⎋ stop"],
    [60, LIVE, "⏵⏵ ▣ PC 60 min · ⌃⌥⎋ stop"],
    [40, LIVE, "⏵⏵ ▣ PC · ⌃⌥⎋ stop"],
    [30, LIVE, "⏵⏵ ▣ PC"],
    [80, IDLE, "⏵⏵ ⏸ PC paused · Nobody at the PC · ⌃⌥⎋ stop"],
    [60, IDLE, "⏵⏵ ⏸ PC paused · Nobody at the PC"],
    [40, IDLE, "⏵⏵ ⏸ PC paused"],
    [30, IDLE, "⏵⏵ ⏸ PC"],
  ] as const)("%d columns: %j", (columns, wholePc, words) => {
    expect(barAt(columns, wholePc).trimEnd().endsWith(words)).toBe(true);
    const crowded = barAt(columns, wholePc, CROWD);
    expect(crowded).toContain(wholePc === LIVE ? "▣ PC" : "⏸ PC");
  });

  test("at no width, however crowded, is it dropped; a risky browser switch goes after its words", () => {
    for (let columns = 10; columns <= 160; columns += 1) {
      expect(barAt(columns, LIVE, CROWD)).toContain("▣ PC");
      expect(barAt(columns, IDLE, CROWD)).toContain("⏸ PC");
    }
    expect(barAt(60, LIVE, CROWD)).toContain("▲ PAGES");
  });

  // P4 c: that no app is asked about is as strong as a consent. Mutation: one form → red.
  test("the option is said at every width, and never with auto-accept off", () => {
    const facts = { on: true, desktop: true, noAppQuestions: true };
    expect(autoAcceptHints(facts)).toEqual([
      "auto-accept on (+desktop, no app questions)",
      "auto-accept on (no app questions)",
      "no app questions",
    ]);
    expect(autoAcceptHints({ ...facts, on: false })).toEqual(["auto-accept off (shift+tab)"]);
    for (let columns = 24; columns <= 160; columns += 1) {
      expect(
        barAt(columns, null, { desktopControl: true, noAppQuestions: true, ...CROWD }),
      ).toContain("no app questions");
    }
  });

  test("the legacy Windows console gets plain characters", () => {
    setGlyphHost({ platform: "win32", env: {} });
    try {
      expect(autoAcceptHints({ on: true, wholePc: { minutes: 5, paused: "idle" } })[0]).toBe(
        "auto-accept on · || PC paused · Nobody at the PC · ctrl+opt+esc stop",
      );
    } finally {
      setGlyphHost(null);
    }
  });
});
