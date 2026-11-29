/**
 * docs/fix/mobile-push-tap-lands-on-computers.md fix round 1: the real wiring and
 * expo adapter over a fake `expo-notifications`.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";

let launched: unknown = null;
const scheduled: { content: { data: Record<string, unknown> } }[] = [];
mock.module("expo-notifications", () => ({
  DEFAULT_ACTION_IDENTIFIER: "expo.default",
  SchedulableTriggerInputTypes: { TIME_INTERVAL: "timeInterval" },
  setNotificationCategoryAsync: async () => {},
  getLastNotificationResponseAsync: async () => launched,
  clearLastNotificationResponseAsync: async () => {},
  addNotificationResponseReceivedListener: () => ({ remove: () => {} }),
  scheduleNotificationAsync: async (request: (typeof scheduled)[number]) => {
    scheduled.push(request);
    return "n1";
  },
  cancelScheduledNotificationAsync: async () => {},
}));

const { startNotifications } = await import("../src/notification-wiring.ts");
const { scheduleFallbackNotice } = await import("../src/notifications-expo.ts");

const response = (data: unknown, trigger: unknown) => ({
  actionIdentifier: "expo.default",
  notification: { request: { content: { data }, trigger } },
});

/** Start the wiring and wait for the launching tap to be handled. */
async function coldStart(): Promise<{
  navigated: unknown[][];
  logged: string[];
  refused: string[];
}> {
  const navigated: unknown[][] = [];
  const logged: string[] = [];
  const refused: string[] = [];
  const started = await startNotifications({
    link: async () => {
      throw new Error("no link");
    },
    computers: async () => [],
    pushKeys: async () => [],
    answered: { has: () => false, add: () => {} },
    authenticate: async () => "success",
    unlockApp: () => {},
    inForeground: () => true,
    computerName: () => "Mac",
    navigate: (...args) => navigated.push(args),
    refuse: (why) => refused.push(why),
    log: (line) => logged.push(line),
    notice: () => {},
  });
  const deadline = Date.now() + 2000;
  while (navigated.length === 0) {
    if (Date.now() > deadline) {
      throw new Error("the launching tap never navigated");
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  started.stop();
  return { navigated, logged, refused };
}

beforeEach(() => {
  launched = null;
  scheduled.length = 0;
});

describe("the cold start through the real wiring", () => {
  test("it is logged `cold`, and the unopened reason reaches the app's navigate", async () => {
    launched = response({}, { type: "push" });
    const r = await coldStart();
    expect(r.logged).toContain("tap default cold");
    expect(r.navigated).toEqual([["computers", { unopened: "no-envelope" }]]);
  });
});

describe("the app's own fallback notice", () => {
  /** What `scheduleFallbackNotice` really sends, as iOS hands it back. */
  const fallbackData = async (): Promise<Record<string, unknown>> => {
    await scheduleFallbackNotice({ sessionId: "s1", title: "t", text: "tap to answer" }, 1000);
    return scheduled[0]?.content.data ?? {};
  };

  test("a tap lands on the list with no error and no refusal", async () => {
    launched = response(await fallbackData(), { type: "timeInterval" });
    const r = await coldStart();
    expect(r.navigated.map(([route, options]) => [route, options])).toEqual([
      ["computers", undefined],
    ]);
    expect(r.refused).toEqual([]);
    expect(r.logged).toContain("open fail no-envelope");
  });

  test("a REMOTE push that copies its hints still says it is unreadable", async () => {
    launched = response(await fallbackData(), { type: "push" });
    const r = await coldStart();
    expect(r.navigated).toEqual([["computers", { unopened: "no-envelope" }]]);
    expect(r.refused).toEqual(["unverified"]);
  });

  test("another local notification without an envelope still says so", async () => {
    launched = response({}, { type: "timeInterval" });
    const r = await coldStart();
    expect(r.refused).toEqual(["unverified"]);
  });
});
