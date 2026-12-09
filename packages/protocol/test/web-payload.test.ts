/**
 * The browser card codec (docs/feat/web-grant-pairing.md §1): what a browser
 * prints is exactly what the phone reads back; a pairing QR, a wrong version,
 * a bad key/rendezvous length or a control character is refused with its
 * reason; only the exact official origin reads as official.
 */
import { describe, expect, test } from "bun:test";
import {
  WEB_OFFICIAL_ORIGIN,
  encodeBase64Url,
  formatWebPayload,
  parseWebPayload,
  webOriginVerdict,
} from "../src/index.ts";

const card = {
  key: new Uint8Array(32).fill(1),
  pqId: new Uint8Array(32).fill(2),
  rendezvous: new Uint8Array(16).fill(3),
  secret: new Uint8Array(32).fill(4),
  origin: WEB_OFFICIAL_ORIGIN,
  label: "Firefox · the Windows test PC",
};

function withParam(name: string, value: string): string {
  const text = formatWebPayload(card);
  const params = new URLSearchParams(text.slice("tentacle://web?".length));
  params.set(name, value);
  return `tentacle://web?${params.toString()}`;
}

describe("web payload", () => {
  test("round trip, unknown params ignored", () => {
    const parsed = parseWebPayload(`${formatWebPayload(card)}&z=later`);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.payload.key).toEqual(card.key);
      expect(parsed.payload.pqId).toEqual(card.pqId);
      expect(parsed.payload.rendezvous).toEqual(card.rendezvous);
      expect(parsed.payload.secret).toEqual(card.secret);
      expect(parsed.payload.origin).toBe(card.origin);
      expect(parsed.payload.label).toBe(card.label);
    }
  });

  test("refusals carry their reason", () => {
    const cases: [string, string][] = [
      ["tentacle://pair?v=3&k=x", "pairing-qr"],
      ["https://evil.example/?k=1", "prefix"],
      [withParam("v", "2"), "version"],
      [withParam("k", encodeBase64Url(new Uint8Array(31))), "key"],
      [withParam("k", encodeBase64Url(new Uint8Array(33))), "key"],
      [withParam("q", "A".repeat(42)), "key"],
      [withParam("r", encodeBase64Url(new Uint8Array(15))), "rendezvous"],
      [withParam("s", encodeBase64Url(new Uint8Array(31))), "secret"],
      [withParam("s", "A".repeat(44)), "secret"],
      [withParam("s", ""), "secret"],
      [withParam("n", "a\u0000b"), "label"],
      [withParam("n", "x".repeat(65)), "label"],
      [withParam("o", `https://${"a".repeat(193)}`), "origin"],
      [withParam("o", "https://a\nb"), "origin"],
    ];
    for (const [text, reason] of cases) {
      const parsed = parseWebPayload(text);
      expect(parsed.ok ? "ok" : parsed.reason).toBe(reason);
    }
  });

  test("a card without `s` (an S3-era QR) is refused with reason secret", () => {
    const params = new URLSearchParams(formatWebPayload(card).slice("tentacle://web?".length));
    params.delete("s");
    const parsed = parseWebPayload(`tentacle://web?${params.toString()}`);
    expect(parsed.ok ? "ok" : parsed.reason).toBe("secret");
  });

  test("formatWebPayload refuses a bad key length (caller bug)", () => {
    expect(() => formatWebPayload({ ...card, key: new Uint8Array(31) })).toThrow();
    expect(() => formatWebPayload({ ...card, secret: new Uint8Array(16) })).toThrow();
  });

  test("only the exact official origin is official", () => {
    expect(webOriginVerdict("https://app.tentacle.so")).toBe("official");
    for (const o of [
      "https://app.tentacle.so.evil.com",
      "http://app.tentacle.so",
      "https://app.tentacle.so:8443",
      "https://app.tentacle.so/",
      "https://app.tentacle.so/x",
      "https://APP.tentacle.so",
      "https://user@app.tentacle.so",
    ]) {
      expect(webOriginVerdict(o)).toBe("foreign");
    }
    for (const o of ["javascript:alert(1)", "not a url", "file:///etc/passwd", ""]) {
      expect(webOriginVerdict(o)).toBe("invalid");
    }
  });
});
