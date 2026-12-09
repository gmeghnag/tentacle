/**
 * The web mailbox seal (docs/feat/web-relay-mailbox.md §2): a round trip; the
 * QR secret, the rendezvous and the browser key each matter (`bad-tag`
 * without them — the "relay cannot forge" property); every message, smallest
 * to worst-case, seals to the ONE size; oversize JSON is thrown, never cut.
 */
import { describe, expect, test } from "bun:test";
import { x25519 } from "@noble/curves/ed25519.js";
import {
  WEB_MAILBOX_SEALED_CHARS,
  type WebMailboxMessage,
  encodeBase64Url,
} from "@tentacle/protocol";
import { openWebMailbox, sealWebMailbox } from "../src/noise-channel.ts";
import { hpkePskSeal } from "../src/push-seal.ts";
import { WEB_MAILBOX_INFO, WEB_MAILBOX_PSK_ID } from "../src/web-mailbox-seal.ts";

const rng = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
const browserPrivate = rng(32);
const browserKey = x25519.getPublicKey(browserPrivate);
const secret = rng(32);
const rv = rng(16);
const sealKey = { browserKey, secret, rv };
const openKey = { browserPrivate, secret, rv };
const KEY = encodeBase64Url(new Uint8Array(32).fill(7));

const card: WebMailboxMessage = { t: "card", computerKey: KEY, computerPqId: KEY };
const worstRelay = (n: number) =>
  `wss://${"r".repeat(512 - 8 - 6 - 22 - 4 - 1)}${n}/d/${"I".repeat(22)}/e2e`;
const worstGranted: WebMailboxMessage = {
  t: "granted",
  computerKey: KEY,
  computerPqId: KEY,
  relays: [worstRelay(1), worstRelay(2)],
  sessionId: "s".repeat(200),
  scope: "chat",
  expiresAt: Number.MAX_SAFE_INTEGER,
  computerName: "\u{1F419}".repeat(32),
  projectLabel: "\u{1F419}".repeat(60),
};

describe("web mailbox seal", () => {
  test("round trip", () => {
    const sealed = sealWebMailbox(card, sealKey, rng);
    expect(openWebMailbox(sealed, openKey)).toEqual({ ok: true, message: card });
  });

  test("wrong secret, rv or browser key → bad-tag", () => {
    const sealed = sealWebMailbox(card, sealKey, rng);
    expect(openWebMailbox(sealed, { ...openKey, secret: rng(32) })).toEqual({
      ok: false,
      reason: "bad-tag",
    });
    expect(openWebMailbox(sealed, { ...openKey, rv: rng(16) })).toEqual({
      ok: false,
      reason: "bad-tag",
    });
    expect(openWebMailbox(sealed, { ...openKey, browserPrivate: rng(32) })).toEqual({
      ok: false,
      reason: "bad-tag",
    });
  });

  test("a relay that knows Bx and rv but not s cannot forge a granted", () => {
    // Everything the relay can see: the browser's public key (in the QR it
    // never sees, but assume the worst) and the rendezvous. No `s`.
    const forged = sealWebMailbox(worstGranted, { ...sealKey, secret: rng(32) }, rng);
    expect(openWebMailbox(forged, openKey)).toEqual({ ok: false, reason: "bad-tag" });
  });

  test("every message seals to exactly WEB_MAILBOX_SEALED_CHARS", () => {
    const worstJson = new TextEncoder().encode(JSON.stringify(worstGranted)).length;
    expect(worstJson).toBeLessThanOrEqual(2046);
    for (const message of [card, worstGranted, { t: "refused", reason: "x" } as const]) {
      const sealed = sealWebMailbox(message, sealKey, rng);
      expect(sealed.length).toBe(WEB_MAILBOX_SEALED_CHARS);
      expect(openWebMailbox(sealed, openKey)).toEqual({ ok: true, message });
    }
  });

  test("JSON over 2046 bytes is thrown, never truncated", () => {
    // An unknown field is stripped by the schema first, so it never counts.
    const padded = { ...card, pad: "x".repeat(4096) } as unknown as WebMailboxMessage;
    expect(sealWebMailbox(padded, sealKey, rng).length).toBe(WEB_MAILBOX_SEALED_CHARS);
    // Schema-valid but over the pad: 512-char relay URLs with a 3-byte-UTF-8
    // host. The phone builds relays from pinned ASCII addresses, so this is a
    // caller bug — thrown (the phone maps a throw to "failed").
    const wide = (n: number) =>
      `wss://${"中".repeat(512 - 8 - 6 - 22 - 4 - 1)}${n}/d/${"I".repeat(22)}/e2e`;
    const tooBig = { ...worstGranted, relays: [wide(1), wide(2)] } as WebMailboxMessage;
    expect(new TextEncoder().encode(JSON.stringify(tooBig)).length).toBeGreaterThan(2046);
    expect(() => sealWebMailbox(tooBig, sealKey, rng)).toThrow("at most 2046 bytes");
  });

  test("malformed deposits: size, encoding, padding, schema", () => {
    const sealed = sealWebMailbox(card, sealKey, rng);
    expect(openWebMailbox(sealed.slice(1), openKey)).toEqual({ ok: false, reason: "size" });
    expect(openWebMailbox(`${sealed.slice(1)}=`, openKey)).toEqual({
      ok: false,
      reason: "encoding",
    });
    const raw = (plaintext: Uint8Array) => {
      const out = hpkePskSeal({
        plaintext,
        aad: rv,
        info: new TextEncoder().encode(WEB_MAILBOX_INFO),
        recipient: { publicKey: browserKey, psk: secret },
        pskId: new TextEncoder().encode(WEB_MAILBOX_PSK_ID),
        rng,
      });
      const bytes = new Uint8Array(32 + out.ciphertext.length);
      bytes.set(out.enc, 0);
      bytes.set(out.ciphertext, 32);
      return encodeBase64Url(bytes);
    };
    const padded = new Uint8Array(2048);
    padded.set([0, 2], 0);
    padded.set(new TextEncoder().encode("{}"), 2);
    expect(openWebMailbox(raw(padded), openKey)).toEqual({ ok: false, reason: "schema" });
    padded[100] = 1;
    expect(openWebMailbox(raw(padded), openKey)).toEqual({ ok: false, reason: "padding" });
    const long = new Uint8Array(2048);
    long.set([0xff, 0xff], 0);
    expect(openWebMailbox(raw(long), openKey)).toEqual({ ok: false, reason: "padding" });
  });
});
