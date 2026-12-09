/**
 * The browser's link machine (docs/feat/web-relay-mailbox.md §4): the QR is
 * shown only once the mailbox is open; it rotates at exactly 60 s with fresh
 * keys, rv and secret, and never while comparing; a card gives the SAS the
 * phone shows (a FIXED vector shared with apps/mobile/test/web-mailbox-send —
 * the byte-agreement proof); a later card replaces it; a `granted` for another
 * computer, or junk, is ignored; closes and the TTL expire it.
 */
import { describe, expect, test } from "bun:test";
import {
  WEB_MAILBOX_TTL_MS,
  WEB_QR_ROTATE_MS,
  type WebMailboxMessage,
  encodeBase64Url,
  parseWebPayload,
} from "@tentacle/protocol";
import { type PqIdentity, publicKeyOf, sealWebMailbox } from "@tentacle/transport/noise";
import {
  type WebLinkCode,
  type WebLinkState,
  type WebLinkStep,
  browserSasOf,
  newWebLinkCode,
  webLinkStart,
  webLinkStep,
} from "../src/web-link.ts";

const fill = (n: number, b: number) => new Uint8Array(n).fill(b);
const random = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
const identity = (byte = 0x44): PqIdentity => ({
  publicKey: fill(1952, byte),
  sign: async () => new Uint8Array(0),
});
const K1 = encodeBase64Url(fill(32, 0x11));
const P1 = encodeBase64Url(fill(32, 0x22));
const K2 = encodeBase64Url(fill(32, 0x55));
const RELAY = `wss://relay.example.com/d/${"I".repeat(22)}/e2e`;

function code(now = 0, byte = 0x44): WebLinkCode {
  return newWebLinkCode({
    random,
    identity: identity(byte),
    origin: "https://app.tentacle.so",
    label: "Firefox",
    now,
    relayUrl: "ws://127.0.0.1:4100",
  });
}

function sealFor(c: WebLinkCode, message: WebMailboxMessage, secret = c.secret): string {
  return sealWebMailbox(message, { browserKey: c.browserKey, secret, rv: c.rvBytes }, random);
}

/** Start → code-ready → opened at `at`: a machine showing `c`. */
function showing(c: WebLinkCode, at = 0): WebLinkState {
  const start = webLinkStart();
  expect(start.effects).toEqual([{ kind: "new-code" }]);
  const ready = webLinkStep(start.state, { kind: "code-ready", code: c });
  expect(ready.effects).toEqual([{ kind: "open-mailbox", url: c.receiveUrl }]);
  // The QR is NOT shown before the leg is open.
  expect(ready.state.kind).toBe("starting");
  const opened = webLinkStep(ready.state, { kind: "opened", rv: c.rv, now: at });
  expect(opened.state.kind).toBe("showing");
  return opened.state;
}

const card = (k = K1, p = P1): WebMailboxMessage => ({
  t: "card",
  computerKey: k,
  computerPqId: p,
});
const granted = (k = K1): WebMailboxMessage => ({
  t: "granted",
  computerKey: k,
  computerPqId: P1,
  relays: [RELAY],
  sessionId: "s1",
  scope: "chat",
  expiresAt: 42,
  computerName: "Mac",
});

function comparing(c: WebLinkCode): WebLinkStep {
  return webLinkStep(showing(c), { kind: "message", text: sealFor(c, card()) });
}

describe("newWebLinkCode", () => {
  test("the QR carries Bx, fp(Bq), rv and s; the receiver is /w/<rv>", () => {
    const c = code();
    const parsed = parseWebPayload(c.qr);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.payload.key).toEqual(c.browserKey);
      expect(parsed.payload.pqId).toEqual(c.pqId);
      expect(parsed.payload.rendezvous).toEqual(c.rvBytes);
      expect(parsed.payload.secret).toEqual(c.secret);
    }
    expect(c.browserKey).toEqual(publicKeyOf(c.browserPrivate));
    expect(c.receiveUrl).toBe(`ws://127.0.0.1:4100/w/${c.rv}`);
  });
});

describe("webLinkStep", () => {
  test("rotation at exactly 60 000 ms in showing, with a fresh rv, s and keys", () => {
    const first = code();
    const state = showing(first, 1_000);
    expect(webLinkStep(state, { kind: "tick", now: 1_000 + WEB_QR_ROTATE_MS - 1 }).effects).toEqual(
      [],
    );
    const rotated = webLinkStep(state, { kind: "tick", now: 1_000 + WEB_QR_ROTATE_MS });
    expect(rotated.effects).toEqual([{ kind: "close-mailbox" }, { kind: "new-code" }]);
    expect(rotated.state).toEqual({ kind: "starting" });
    const second = code(61_000, 0x45);
    expect(second.rv).not.toBe(first.rv);
    expect(second.secret).not.toEqual(first.secret);
    expect(second.browserKey).not.toEqual(first.browserKey);
    expect(second.pqId).not.toEqual(first.pqId);
    expect(second.qr).not.toBe(first.qr);
  });

  test("a card → comparing with the shared SAS vector; no rotation while comparing", () => {
    const c = newWebLinkCode({
      random,
      identity: identity(0x44),
      origin: "https://app.tentacle.so",
      label: "Firefox",
      now: 0,
      x25519Keypair: () => ({ publicKey: fill(32, 0x33), privateKey: fill(32, 0x01) }),
    });
    // The same four inputs as apps/mobile/test/web-mailbox-send.test.ts.
    expect(browserSasOf(c, { t: "card", computerKey: K1, computerPqId: P1 })).toBe("389 514");
    const real = code();
    const step = comparing(real);
    expect(step.state.kind).toBe("comparing");
    if (step.state.kind === "comparing") {
      expect(step.state.sas).toBe(
        browserSasOf(real, { t: "card", computerKey: K1, computerPqId: P1 }),
      );
    }
    expect(webLinkStep(step.state, { kind: "tick", now: WEB_QR_ROTATE_MS * 2 }).effects).toEqual(
      [],
    );
  });

  test("a later card replaces the SAS", () => {
    const c = code();
    const first = comparing(c).state;
    const next = webLinkStep(first, { kind: "message", text: sealFor(c, card(K2)) });
    expect(next.state.kind === "comparing" && next.state.card.computerKey).toBe(K2);
    expect(
      next.state.kind === "comparing" && first.kind === "comparing" && next.state.sas,
    ).not.toBe(first.kind === "comparing" ? first.sas : "");
  });

  test("granted for the shown card → linked; for another key → ignored", () => {
    const c = code();
    const state = comparing(c).state;
    const foreign = webLinkStep(state, { kind: "message", text: sealFor(c, granted(K2)) });
    expect(foreign.state.kind).toBe("comparing");
    expect(foreign.state.kind === "comparing" && foreign.state.ignored).toBe(1);
    const linked = webLinkStep(state, { kind: "message", text: sealFor(c, granted()) });
    expect(linked.effects).toEqual([{ kind: "close-mailbox" }]);
    expect(linked.state.kind === "linked" && linked.state.granted).toEqual({
      computerKey: K1,
      computerPqId: P1,
      relays: [RELAY],
      sessionId: "s1",
      scope: "chat",
      expiresAt: 42,
      computerName: "Mac",
    });
  });

  test("junk, a wrong-secret forgery and a granted before any card are ignored (counted)", () => {
    const c = code();
    let state = showing(c);
    for (const text of ["junk", sealFor(c, card(), random(32)), sealFor(c, granted())]) {
      state = webLinkStep(state, { kind: "message", text }).state;
    }
    expect(state.kind === "showing" && state.ignored).toBe(3);
  });

  test("refused → refused, mailbox closed", () => {
    const c = code();
    const step = webLinkStep(comparing(c).state, {
      kind: "message",
      text: sealFor(c, { t: "refused", reason: "cancelled" }),
    });
    expect(step).toEqual({
      state: { kind: "refused", reason: "cancelled" },
      effects: [{ kind: "close-mailbox" }],
    });
  });

  test("leg closed: in showing → rotate; in comparing → expired; before opening → expired", () => {
    const c = code();
    expect(webLinkStep(showing(c), { kind: "closed", rv: c.rv, code: 4410 })).toEqual({
      state: { kind: "starting" },
      effects: [{ kind: "new-code" }],
    });
    expect(webLinkStep(comparing(c).state, { kind: "closed", rv: c.rv, code: 4410 }).state).toEqual(
      {
        kind: "expired",
      },
    );
    const ready = webLinkStep(webLinkStart().state, { kind: "code-ready", code: c });
    expect(webLinkStep(ready.state, { kind: "closed", rv: c.rv, code: 4429 }).state).toEqual({
      kind: "expired",
    });
  });

  test("the retired leg's close/opened after a rotation does not touch the new leg", () => {
    const first = code();
    const rotated = webLinkStep(showing(first), { kind: "tick", now: WEB_QR_ROTATE_MS });
    expect(rotated.effects).toEqual([{ kind: "close-mailbox" }, { kind: "new-code" }]);
    const second = code(WEB_QR_ROTATE_MS, 0x45);
    const ready = webLinkStep(rotated.state, { kind: "code-ready", code: second });
    // The OLD socket's close lands while the new leg is still opening: not an expiry.
    const oldClose = { kind: "closed", rv: first.rv, code: 1000 } as const;
    const afterOldClose = webLinkStep(ready.state, oldClose);
    expect(afterOldClose).toEqual({ state: ready.state, effects: [] });
    // A stale `opened` of the old leg never shows the new QR early.
    expect(webLinkStep(ready.state, { kind: "opened", rv: first.rv, now: 1 }).state.kind).toBe(
      "starting",
    );
    const shown = webLinkStep(afterOldClose.state, {
      kind: "opened",
      rv: second.rv,
      now: WEB_QR_ROTATE_MS,
    });
    expect(shown.state.kind).toBe("showing");
    // And once the new QR is up, the old close does not throw it away either.
    expect(webLinkStep(shown.state, oldClose)).toEqual({ state: shown.state, effects: [] });
    // The new leg's own close still rotates.
    expect(webLinkStep(shown.state, { kind: "closed", rv: second.rv, code: 4410 }).effects).toEqual(
      [{ kind: "new-code" }],
    );
  });

  test("an old leg's close while comparing is ignored", () => {
    const c = code();
    const state = comparing(c).state;
    expect(webLinkStep(state, { kind: "closed", rv: "x".repeat(22), code: 1000 })).toEqual({
      state,
      effects: [],
    });
  });

  test("TTL in comparing → expired", () => {
    const c = code(5_000);
    const state = comparing(c).state;
    expect(
      webLinkStep(state, { kind: "tick", now: 5_000 + WEB_MAILBOX_TTL_MS - 1 }).state.kind,
    ).toBe("comparing");
    expect(webLinkStep(state, { kind: "tick", now: 5_000 + WEB_MAILBOX_TTL_MS })).toEqual({
      state: { kind: "expired" },
      effects: [{ kind: "close-mailbox" }],
    });
  });
});
