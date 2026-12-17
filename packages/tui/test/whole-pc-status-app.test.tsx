/**
 * feat/desktop-whole-pc D7: while the whole-computer consent stands, the status
 * bar says so in the auto-accept slot, with the minutes or that it is paused.
 *
 * Mutations: stop passing `wholePc` to the bar, or never subscribe → red.
 */
import { describe, expect, test } from "bun:test";
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import { render } from "ink-testing-library";
import { until } from "../../client/test/support/fakes.ts";
import { App } from "../src/App.tsx";
import type { SessionController } from "../src/app-types.ts";
import { autoAcceptHint } from "../src/auto-accept-hint.ts";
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
    await shows("auto-accept on (+whole computer · 23 min)");
    feed({ wholePc: { ...CONSENT, suspended: "remote" } });
    await shows("auto-accept on (+whole computer · paused)");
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
    expect(autoAcceptHint({ on: false, desktop: true, wholePc })).toBe(
      "auto-accept off (shift+tab)",
    );
  });
});
