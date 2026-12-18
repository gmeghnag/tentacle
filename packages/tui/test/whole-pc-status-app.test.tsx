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
import { autoAcceptHints } from "../src/auto-accept-hint.ts";
import { StatusBar } from "../src/components/StatusBar.tsx";
import { setGlyphHost } from "../src/glyphs.ts";
import { wholePcHintOf } from "../src/useWholePc.ts";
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
    await shows("auto-accept on · ⏸ PC paused · ⌃⌥⎋ stop");
    feed({});
    await shows("auto-accept on (+desktop)");
    unmount();
    // Unsubscribed with the App.
    await until(() => emit === undefined);
  });

  test("the minutes run on this client's clock and end at the expiry", () => {
    const notice = { sessionId: "S", state: { wholePc: CONSENT }, receivedAt: 1_000 };
    expect(wholePcHintOf(notice, 1_000 + 2 * MIN)).toEqual({ minutes: 21, paused: false });
    expect(wholePcHintOf(notice, 1_000 + 23 * MIN)).toBeNull();
    expect(wholePcHintOf(null, 0)).toBeNull();
  });

  test("auto-accept off never claims it", () => {
    const wholePc = { minutes: 5, paused: false };
    expect(autoAcceptHints({ on: false, desktop: true, wholePc })).toEqual([
      "auto-accept off (shift+tab)",
    ]);
  });

  // A slot that does not fit is not drawn: the longer chip must not be what hides
  // auto-accept. Mutation: only the fullest words → nothing at 60 and 48 → red.
  test("on a narrow terminal it gives up the keys, then the consent, never the slot", () => {
    const barAt = (columns: number) => {
      const { lastFrame, unmount } = render(
        <StatusBar
          cwd="/tmp/work"
          tokens={null}
          contextTokens={41_000}
          contextWindow={128_000}
          columns={columns}
          autoApprove
          wholePc={{ minutes: 23, paused: false }}
        />,
      );
      const frame = lastFrame() ?? "";
      unmount();
      expect(frame.split("\n").length).toBe(1);
      return frame;
    };
    expect(barAt(80)).toContain("auto-accept on · ▣ PC 23 min · ⌃⌥⎋ stop");
    expect(barAt(60)).toContain("auto-accept on · ▣ PC 23 min");
    expect(barAt(60)).not.toContain("stop");
    expect(barAt(48)).toContain("auto-accept on");
    expect(barAt(48)).not.toContain("PC");
  });

  test("the legacy Windows console gets plain characters", () => {
    setGlyphHost({ platform: "win32", env: {} });
    try {
      expect(autoAcceptHints({ on: true, wholePc: { minutes: 5, paused: true } })[0]).toBe(
        "auto-accept on · || PC paused · ctrl+opt+esc stop",
      );
    } finally {
      setGlyphHost(null);
    }
  });
});
