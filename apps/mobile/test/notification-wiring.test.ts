/**
 * docs/fix/mobile-push-tap-lands-on-computers.md fix round 1: the real wiring and
 * expo adapter over a fake `expo-notifications`.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { encodeBase64Url } from "@tentacle/protocol";
import type { PushMessage } from "@tentacle/protocol";
import { publicKeyOf, sealPush } from "@tentacle/transport/push";
import type * as Notifications from "expo-notifications";

let launched: unknown = null;
const scheduled: { content: { data: Record<string, unknown> } }[] = [];
/** What `getPresentedNotificationsAsync` answers, and what was dismissed. */
let presented: unknown[] = [];
const dismissed: string[] = [];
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
  getPresentedNotificationsAsync: async () => presented,
  dismissNotificationAsync: async (identifier: string) => {
    dismissed.push(identifier);
  },
}));

const { startNotifications } = await import("../src/notification-wiring.ts");
const {
  dismissForRequest,
  presentHere,
  scheduleFallbackNotice,
  setCurrentScreen,
  toNotificationResponse,
} = await import("../src/notifications-expo.ts");

const response = (data: unknown, trigger: unknown) => ({
  actionIdentifier: "expo.default",
  notification: { request: { content: { data }, trigger } },
});

/**
 * What iOS really hands JS for a REMOTE push: expo puts the whole `userInfo` in
 * `trigger.payload` and `content.data` is `userInfo["body"]`, which we never send
 * (`expo-notifications/ios/.../NotificationRecords.swift`).
 */
const pushResponse = (userInfo: Record<string, unknown>) =>
  response(null, { type: "push", payload: userInfo });

const typed = <T>(value: unknown): T => value as T;

/** The plaintext a computer sealed into a push (`notification-dispatch.test.ts`). */
const pushMessage = (over: Partial<PushMessage> = {}): PushMessage => ({
  v: 1,
  id: "0123456789abcdef0123456789abcdef",
  at: 1_800_000_000_000,
  kind: "ask",
  computer: "c1",
  cwd: "/home/me/tentacle",
  sessionId: "s1",
  title: "Fix the failing test",
  ...over,
});

const key = (fill: number): Uint8Array => new Uint8Array(32).fill(fill);
const computerSk = key(7);
const computerPk = publicKeyOf(computerSk);
const phoneSk = key(9);
const phonePk = publicKeyOf(phoneSk);
const psk = key(13);
const computers = [
  { id: "c1", computerKey: encodeBase64Url(computerPk), psk: encodeBase64Url(psk) },
];
const pushKeys = [{ privateKey: encodeBase64Url(phoneSk) }];

/** Our envelope, sealed the way a computer's push notifier seals it. */
function envelope(message: PushMessage): { tp: Record<string, unknown> } {
  const sealed = sealPush(
    new TextEncoder().encode(JSON.stringify(message)),
    computerSk,
    { publicKey: phonePk, psk },
    (n) => new Uint8Array(n).fill(3),
  );
  return {
    tp: {
      v: 1,
      k: sealed.keyId,
      e: encodeBase64Url(sealed.enc),
      c: encodeBase64Url(sealed.ciphertext),
    },
  };
}

/** Start the wiring and wait for the launching tap to be handled. */
async function coldStart(
  rigged: {
    computers?: readonly { id: string; computerKey: string; psk?: string }[];
    pushKeys?: readonly { privateKey: string }[];
  } = {},
): Promise<{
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
    computers: async () => rigged.computers ?? [],
    pushKeys: async () => rigged.pushKeys ?? [],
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
  presented = [];
  dismissed.length = 0;
  setCurrentScreen({ kind: "other" });
});

describe("the cold start through the real wiring", () => {
  test("it is logged `cold`, and the unopened reason reaches the app's navigate", async () => {
    launched = pushResponse({});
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
    launched = pushResponse(await fallbackData());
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

describe("a real remote push (its userInfo is trigger.payload)", () => {
  const HINTS = { v: 1, kind: "ask", computerId: "c1", sessionId: "s1" };

  test("a cold tap opens its session, with nothing refused", async () => {
    launched = pushResponse({
      aps: { "mutable-content": 1 },
      ...envelope(pushMessage()),
      tn: HINTS,
    });
    const r = await coldStart({ computers, pushKeys });
    expect(r.logged).toContain("open ok c1");
    expect(r.navigated.map(([route]) => route)).toEqual([
      { computerId: "c1", sessionId: "s1", title: "Fix the failing test", archived: false },
    ]);
    expect(r.refused).toEqual([]);
  });

  test("toNotificationResponse reads the payload, without aps and without ownNotice", () => {
    const { tp } = envelope(pushMessage());
    const mapped = toNotificationResponse(
      typed<Notifications.NotificationResponse>(
        pushResponse({ aps: { "mutable-content": 1 }, tp, tn: HINTS }),
      ),
    );
    expect(mapped?.userInfo).toEqual({ tp, tn: HINTS });
    expect(mapped?.ownNotice).toBeUndefined();
  });

  test("the foreground handler keeps the banner off only on that very session", () => {
    const request = typed<Notifications.NotificationRequest>(
      pushResponse({ tp: {}, tn: HINTS }).notification.request,
    );
    try {
      setCurrentScreen({ kind: "session", computerId: "c1", sessionId: "s1" });
      expect(presentHere(request)).toBe(false);
      setCurrentScreen({ kind: "session", computerId: "c1", sessionId: "s2" });
      expect(presentHere(request)).toBe(true);
    } finally {
      setCurrentScreen({ kind: "other" });
    }
  });

  test("dismissForRequest dismisses only the banners that name the ask", async () => {
    const banner = (identifier: string, requestId: string) => ({
      request: {
        identifier,
        ...pushResponse({ tn: { v: 1, kind: "ask", requestId, sessionId: "s1" } }).notification
          .request,
      },
    });
    presented = [banner("b1", "req-1"), banner("b2", "req-2")];
    await dismissForRequest((hints) => hints.requestId === "req-1");
    expect(dismissed).toEqual(["b1"]);
  });
});
