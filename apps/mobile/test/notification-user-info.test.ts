/**
 * docs/fix/mobile-push-envelope-from-trigger.md: where a notification's
 * `userInfo` is, per trigger type. The device shape comes from
 * `expo-notifications` 58.1.9 (a push carries the whole `userInfo` in
 * `trigger.payload`, a local notification carries it in `content.data`).
 */
import { describe, expect, test } from "bun:test";
import { userInfoOf } from "../src/notification-user-info.ts";

const TP = { v: 1, k: "AAAAAAAAAAA", e: "AAAA", c: "AAAA" };
const TN = { v: 1, kind: "ask", computerId: "c1", sessionId: "s1" };

const pushRequest = (payload: unknown, data: unknown = null) => ({
  content: { data },
  trigger: { type: "push", payload },
});

describe("a remote push", () => {
  test("its userInfo is the trigger's payload, without APNs' aps", () => {
    expect(userInfoOf(pushRequest({ aps: { "mutable-content": 1 }, tp: TP, tn: TN }))).toEqual({
      tp: TP,
      tn: TN,
    });
  });

  test("the caller's payload is never mutated", () => {
    const payload = { aps: { "mutable-content": 1 }, tp: TP };
    userInfoOf(pushRequest(payload));
    expect(payload).toEqual({ aps: { "mutable-content": 1 }, tp: TP });
  });

  test("content.data is NOT a fallback when the payload is missing", () => {
    expect(
      userInfoOf({ content: { data: { tp: TP, tn: TN } }, trigger: { type: "push" } }),
    ).toEqual({});
  });

  test("a payload that is not a plain object gives nothing", () => {
    expect(userInfoOf(pushRequest("tp"))).toEqual({});
    expect(userInfoOf(pushRequest([TP]))).toEqual({});
    expect(userInfoOf(pushRequest(null))).toEqual({});
  });

  test("a payload holding only aps is empty, not a-ps-shaped", () => {
    expect(userInfoOf(pushRequest({ aps: {} }))).toEqual({});
  });
});

describe("a local notification (or no trigger at all)", () => {
  test("a timeInterval trigger reads content.data", () => {
    expect(
      userInfoOf({ content: { data: { tn: TN } }, trigger: { type: "timeInterval", seconds: 60 } }),
    ).toEqual({ tn: TN });
  });

  test("a null trigger reads content.data", () => {
    expect(userInfoOf({ content: { data: { tn: TN } }, trigger: null })).toEqual({ tn: TN });
  });

  test("an absent trigger reads content.data", () => {
    expect(userInfoOf({ content: { data: { tn: TN } } })).toEqual({ tn: TN });
  });

  test("null data, or no content, gives nothing", () => {
    expect(userInfoOf({ content: { data: null }, trigger: { type: "timeInterval" } })).toEqual({});
    expect(userInfoOf({ trigger: { type: "timeInterval" } })).toEqual({});
    expect(userInfoOf({ content: { data: "tn" } })).toEqual({});
  });
});

describe("a request that is not a request", () => {
  test("null, undefined, a string and an array all give {}", () => {
    expect(userInfoOf(null)).toEqual({});
    expect(userInfoOf(undefined)).toEqual({});
    expect(userInfoOf("request")).toEqual({});
    expect(userInfoOf([{ content: { data: { tn: TN } } }])).toEqual({});
    expect(userInfoOf(42)).toEqual({});
  });
});
