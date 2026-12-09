/**
 * The relay mailbox's shared truth (docs/feat/web-relay-mailbox.md §1): the URL
 * builders (wss→https, loopback ws→http, refusals), the sealed size computed
 * here rather than trusted from a constant's comment, and the message schema's
 * caps — notably that only `wss:` RELAY addresses ever reach a browser.
 */
import { describe, expect, test } from "bun:test";
import {
  WEB_MAILBOX_PADDED_BYTES,
  WEB_MAILBOX_SEALED_BYTES,
  WEB_MAILBOX_SEALED_CHARS,
  encodeBase64Url,
  isWebRendezvous,
  parseWebMailboxMessage,
  webMailboxUrls,
} from "../src/index.ts";

const accepts = (value: unknown): boolean => parseWebMailboxMessage(value) !== undefined;
const RV = "A".repeat(22);
const KEY = "B".repeat(43);
const RELAY = `wss://relay.example.com/d/${"C".repeat(22)}/e2e`;

const granted = {
  t: "granted",
  computerKey: KEY,
  computerPqId: KEY,
  relays: [RELAY],
  sessionId: "s-1",
  scope: "chat",
  expiresAt: 1,
  computerName: "Mac",
};

describe("web mailbox URLs", () => {
  test("wss → https, ws → http on loopback, trailing slash dropped", () => {
    expect(webMailboxUrls("wss://relay.tentacle.so/", RV)).toEqual({
      receive: `wss://relay.tentacle.so/w/${RV}`,
      deposit: `https://relay.tentacle.so/w/${RV}`,
    });
    expect(webMailboxUrls("ws://127.0.0.1:4100", RV)).toEqual({
      receive: `ws://127.0.0.1:4100/w/${RV}`,
      deposit: `http://127.0.0.1:4100/w/${RV}`,
    });
  });

  test("a non-relay URL or a bad rv is a caller bug", () => {
    for (const url of [
      "ws://relay.example.com",
      "https://relay.tentacle.so",
      "wss://u:p@x.y",
      "",
    ]) {
      expect(() => webMailboxUrls(url, RV)).toThrow();
    }
    for (const rv of ["A".repeat(21), "A".repeat(23), `${"A".repeat(21)}=`, "../x"]) {
      expect(() => webMailboxUrls("wss://relay.tentacle.so", rv)).toThrow();
      expect(isWebRendezvous(rv)).toBe(false);
    }
    expect(isWebRendezvous(encodeBase64Url(new Uint8Array(16)))).toBe(true);
  });
});

describe("web mailbox sizes", () => {
  test("the sealed chars are the unpadded base64url of the sealed bytes", () => {
    expect(WEB_MAILBOX_SEALED_BYTES).toBe(32 + WEB_MAILBOX_PADDED_BYTES + 16);
    expect(encodeBase64Url(new Uint8Array(WEB_MAILBOX_SEALED_BYTES)).length).toBe(
      WEB_MAILBOX_SEALED_CHARS,
    );
  });
});

describe("web mailbox messages", () => {
  test("card, granted and refused parse; unknown fields are stripped", () => {
    const card = parseWebMailboxMessage({
      t: "card",
      computerKey: KEY,
      computerPqId: KEY,
      extra: 1,
    });
    expect(card).toEqual({ t: "card", computerKey: KEY, computerPqId: KEY });
    expect(accepts(granted)).toBe(true);
    expect(accepts({ ...granted, projectLabel: "tentacle" })).toBe(true);
    expect(accepts({ t: "refused", reason: "cancelled" })).toBe(true);
  });

  test("relays: wss relay addresses only, 1-2, each ≤ 512", () => {
    const bad: unknown[] = [
      [],
      [RELAY, RELAY, RELAY],
      [`ws://127.0.0.1/d/${"C".repeat(22)}/e2e`],
      ["wss://203.0.113.10:4001/e2e"],
      [`wss://relay.example.com/${"x".repeat(500)}/d/${"C".repeat(22)}/e2e`],
    ];
    for (const relays of bad) {
      expect(accepts({ ...granted, relays })).toBe(false);
    }
    expect(accepts({ ...granted, relays: [RELAY, RELAY] })).toBe(true);
  });

  test("caps: names, session, scope, reason, keys", () => {
    const bad: Record<string, unknown>[] = [
      { computerName: "x".repeat(65) },
      { computerName: "a\nb" },
      { projectLabel: "x".repeat(121) },
      { sessionId: "x".repeat(201) },
      { scope: "admin" },
      { expiresAt: -1 },
      { computerKey: "B".repeat(42) },
    ];
    for (const patch of bad) {
      expect(accepts({ ...granted, ...patch })).toBe(false);
    }
    expect(accepts({ t: "refused", reason: "x".repeat(41) })).toBe(false);
    expect(accepts({ t: "other" })).toBe(false);
  });
});
