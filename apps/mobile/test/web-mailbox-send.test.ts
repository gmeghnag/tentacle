/**
 * The phone's mailbox delivery (docs/feat/web-relay-mailbox.md §5), with an
 * injected `fetch`: HTTP status mapping; the request names `rv` in its path and
 * NEVER carries the QR secret `s` (URL or body); the card carries only the two
 * pinned keys; LAN and `ws:` addresses never reach a browser; `cardPlan`
 * re-sends only on a computer switch; and the phone's SAS equals the browser's
 * fixed vector (packages/client/test/web-link.test.ts) — the byte agreement.
 */
import { describe, expect, test } from "bun:test";
import { type WebPayload, encodeBase64Url } from "@tentacle/protocol";
import { openWebMailbox, pqIdOf, publicKeyOf } from "@tentacle/transport/noise";
import { type SheetComputer, sasOf } from "../src/web-grant-sheet.ts";
import {
  type DepositFetch,
  type DepositOutcome,
  cardMessageOf,
  cardPlan,
  depositWebMailbox,
  outcomeMessageOf,
  relayAddressesOf,
} from "../src/web-mailbox-send.ts";

const fill = (n: number, b: number) => new Uint8Array(n).fill(b);
const rng = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
const RELAY = `wss://relay.example.com/d/${"I".repeat(22)}/e2e`;
const browserPrivate = rng(32);

const payload: WebPayload = {
  v: 1,
  key: publicKeyOf(browserPrivate),
  pqId: fill(32, 0x22),
  rendezvous: rng(16),
  secret: rng(32),
  origin: "https://app.tentacle.so",
  label: "Firefox",
};

const MAC_KEY = encodeBase64Url(fill(32, 0x11));
const MAC_PQ = encodeBase64Url(fill(32, 0x22));
const mac: SheetComputer = {
  id: "mac",
  name: "Mac",
  projectLabel: "tentacle",
  computerKey: MAC_KEY,
  computerPqId: MAC_PQ,
  relayAddresses: [RELAY],
  connected: true,
};

function recorder(status: number | "throw") {
  const calls: { url: string; body: string }[] = [];
  const fetch: DepositFetch = async (url, init) => {
    calls.push({ url, body: init.body });
    if (status === "throw") throw new Error("offline");
    return { status };
  };
  return { calls, fetch };
}

describe("depositWebMailbox", () => {
  test("status mapping: 204 delivered, 404/410 gone, 429 full, other/throw failed", async () => {
    const cases: [number | "throw", DepositOutcome][] = [
      [204, "delivered"],
      [404, "gone"],
      [410, "gone"],
      [429, "full"],
      [500, "failed"],
      ["throw", "failed"],
    ];
    for (const [status, outcome] of cases) {
      const { fetch } = recorder(status);
      const message = cardMessageOf(mac);
      if (message === undefined) throw new Error("no card");
      expect(
        await depositWebMailbox({
          fetch,
          relayUrl: "wss://relay.tentacle.so",
          payload,
          message,
          rng,
        }),
      ).toBe(outcome);
    }
  });

  test("the path carries rv, nothing carries s; the body opens to the card with Bx + s", async () => {
    const { calls, fetch } = recorder(204);
    const message = cardMessageOf(mac);
    if (message === undefined) throw new Error("no card");
    await depositWebMailbox({ fetch, relayUrl: "wss://relay.tentacle.so", payload, message, rng });
    const call = calls[0];
    if (call === undefined) throw new Error("no request");
    expect(call.url).toBe(`https://relay.tentacle.so/w/${encodeBase64Url(payload.rendezvous)}`);
    const s = encodeBase64Url(payload.secret);
    expect(call.url.includes(s)).toBe(false);
    expect(call.body.includes(s)).toBe(false);
    const opened = openWebMailbox(call.body, {
      browserPrivate,
      secret: payload.secret,
      rv: payload.rendezvous,
    });
    // Least privilege: the card is exactly the two pinned keys.
    expect(opened).toEqual({
      ok: true,
      message: { t: "card", computerKey: MAC_KEY, computerPqId: MAC_PQ },
    });
  });
});

describe("messages", () => {
  test("relayAddressesOf keeps wss relay addresses only, at most two", () => {
    const relay2 = `wss://relay2.example.com/d/${"J".repeat(22)}/e2e`;
    expect(
      relayAddressesOf([
        "wss://192.168.1.10:4001/e2e",
        `ws://127.0.0.1:4100/d/${"I".repeat(22)}/e2e`,
        RELAY,
        RELAY,
        relay2,
        `wss://relay3.example.com/d/${"K".repeat(22)}/e2e`,
      ]),
    ).toEqual([RELAY, relay2]);
  });

  test("granted carries relays, session and names; refused carries the reason", () => {
    const params = {
      browserKey: "k".repeat(43),
      browserPqId: "q".repeat(43),
      label: "Firefox",
      origin: "https://app.tentacle.so",
      sessionId: "s1",
      scope: "read" as const,
      ttlMs: 1,
    };
    const lanMac = { ...mac, relayAddresses: ["wss://192.168.1.10:4001/e2e", RELAY] };
    expect(
      outcomeMessageOf(lanMac, params, { status: "granted", grantId: "g", expiresAt: 9 }),
    ).toEqual({
      t: "granted",
      computerKey: MAC_KEY,
      computerPqId: MAC_PQ,
      relays: [RELAY],
      sessionId: "s1",
      scope: "read",
      expiresAt: 9,
      computerName: "Mac",
      projectLabel: "tentacle",
    });
    expect(
      outcomeMessageOf({ ...mac, relayAddresses: [] }, params, {
        status: "granted",
        grantId: "g",
        expiresAt: 9,
      }),
    ).toBeUndefined();
    expect(outcomeMessageOf(mac, params, { status: "refused", reason: "ttl" })).toEqual({
      t: "refused",
      reason: "ttl",
    });
  });

  test("cardPlan sends on the first resolve and on a switch only", () => {
    const pc = { ...mac, id: "pc" };
    expect(cardPlan({ cardComputer: mac }, undefined)).toBe(mac);
    expect(cardPlan({ cardComputer: mac }, "mac")).toBeUndefined();
    expect(cardPlan({ cardComputer: pc }, "mac")).toBe(pc);
    expect(cardPlan({}, "mac")).toBeUndefined();
  });
});

describe("the SAS agrees with the browser byte for byte", () => {
  test("the fixed vector shared with packages/client/test/web-link.test.ts", () => {
    const browser: WebPayload = { ...payload, key: fill(32, 0x33), pqId: pqIdOf(fill(1952, 0x44)) };
    expect(sasOf(mac, browser)).toBe("389 514");
  });
});
