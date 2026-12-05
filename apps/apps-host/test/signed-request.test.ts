import { describe, expect, test } from "bun:test";
import {
  APPS_HEADERS,
  APPS_PQ_KEY_BYTES,
  APPS_PQ_SIGNATURE_BYTES,
  encodeBase64Url,
} from "@tentacle/protocol";
import { MLDSA_PUBLIC_KEY_BYTES, MLDSA_SIGNATURE_BYTES } from "@tentacle/transport/pq-bun";
import {
  NonceGuard,
  checkSignedHeaders,
  claimKeyOf,
  pqSelfTest,
  verifySignedBody,
} from "../src/signed-request.ts";
import { type SignInput, type SignKnobs, createPublisher } from "./support/publisher.ts";

const NOW = 1_790_000_000_000;
const SKEW = 300_000;
const STARTED = NOW - 3_600_000;
const BASE: SignInput = {
  method: "POST",
  path: "/v1/apps",
  domain: "apps.example",
  date: NOW,
  body: new TextEncoder().encode("<p>hi</p>"),
};

const publisher = await createPublisher();

interface Seen {
  method?: string;
  path?: string;
  domain?: string;
  body?: Uint8Array;
}

/** Sign `signed`, then present it as `seen` to the host at `now`. */
async function run(
  options: {
    signed?: Partial<SignInput>;
    seen?: Seen;
    headers?: (h: Record<string, string>) => Record<string, string>;
    guard?: NonceGuard;
    now?: number;
    startedAt?: number;
    sendHeaders?: Record<string, string>;
    knobs?: SignKnobs;
  } = {},
) {
  const input = { ...BASE, ...options.signed };
  const signed = options.sendHeaders ?? (await publisher.headers(input, options.knobs));
  const headers = new Headers(options.headers === undefined ? signed : options.headers(signed));
  const now = options.now ?? NOW;
  const shape = checkSignedHeaders(headers, {
    now,
    startedAt: options.startedAt ?? STARTED,
    skewMs: SKEW,
  });
  if (!shape.ok) {
    return shape;
  }
  return verifySignedBody(shape.request, {
    method: options.seen?.method ?? input.method,
    path: options.seen?.path ?? input.path,
    domain: options.seen?.domain ?? input.domain,
    body: options.seen?.body ?? input.body ?? new Uint8Array(),
    nonces: options.guard ?? new NonceGuard({ max: 10, skewMs: SKEW }),
    now,
  });
}

describe("signed requests", () => {
  test("a valid request is accepted", async () => {
    expect(await run()).toEqual({ ok: true });
  });

  test("the parsed request names the key", async () => {
    const shape = checkSignedHeaders(new Headers(await publisher.headers(BASE)), {
      now: NOW,
      startedAt: STARTED,
      skewMs: SKEW,
    });
    expect(shape.ok && shape.request.key).toBe(publisher.key);
  });

  test("each tampered part → bad_signature", async () => {
    const tampered: Seen[] = [
      { method: "PUT" },
      { path: "/v1/apps/abcdefghijklmnop" },
      { domain: "apps.other" },
      { body: new TextEncoder().encode("<p>ho</p>") },
    ];
    for (const seen of tampered) {
      expect(await run({ seen })).toMatchObject({ ok: false, error: "bad_signature" });
    }
    for (const [name, value] of [
      [APPS_HEADERS.date, String(NOW + 1)],
      [APPS_HEADERS.nonce, "AAAAAAAAAAAAAAAAAAAAAA"],
      [APPS_HEADERS.signature, "A".repeat(4498)],
    ] as const) {
      expect(await run({ headers: (h) => ({ ...h, [name]: value }) })).toMatchObject({
        ok: false,
        error: "bad_signature",
      });
    }
  });

  test("another key (either half) → bad_signature", async () => {
    const other = await createPublisher();
    for (const [name, value] of [
      [APPS_HEADERS.key, other.edKey],
      [APPS_HEADERS.keyPq, other.pqKey],
    ] as const) {
      expect(await run({ headers: (h) => ({ ...h, [name]: value }) })).toMatchObject({
        ok: false,
        error: "bad_signature",
      });
    }
  });

  test("more than 300 s either way → clock_skew with the host's time", async () => {
    for (const date of [NOW - 301_000, NOW + 301_000]) {
      expect(await run({ signed: { date } })).toMatchObject({
        ok: false,
        error: "clock_skew",
        serverTime: NOW,
      });
    }
    for (const date of [NOW - 300_000, NOW + 300_000]) {
      expect(await run({ signed: { date } })).toEqual({ ok: true });
    }
  });

  test("signed before the process started → replay", async () => {
    expect(await run({ signed: { date: NOW - 1000 }, startedAt: NOW })).toMatchObject({
      ok: false,
      error: "replay",
    });
  });

  test("a second use of a nonce → replay; a bad signature burns nothing", async () => {
    const guard = new NonceGuard({ max: 10, skewMs: SKEW });
    const sendHeaders = await publisher.headers(BASE);
    expect(await run({ guard, sendHeaders, seen: { path: "/x" } })).toMatchObject({
      error: "bad_signature",
    });
    expect(guard.size).toBe(0);
    expect(await run({ guard, sendHeaders })).toEqual({ ok: true });
    expect(await run({ guard, sendHeaders })).toMatchObject({ ok: false, error: "replay" });
    // Still refused at the very end of the window in which its date is accepted.
    expect(await run({ guard, sendHeaders, now: NOW + SKEW })).toMatchObject({ error: "replay" });
  });

  test("a full cache → busy (nothing evicted), accepted again after the window", async () => {
    const guard = new NonceGuard({ max: 2, skewMs: SKEW });
    const first = await publisher.headers(BASE);
    expect(await run({ guard, sendHeaders: first })).toEqual({ ok: true });
    expect(await run({ guard })).toEqual({ ok: true });
    expect(await run({ guard })).toMatchObject({ ok: false, error: "busy" });
    // The oldest in-window nonce is still remembered.
    expect(await run({ guard, sendHeaders: first })).toMatchObject({ error: "replay" });
    const later = NOW + SKEW + 1;
    expect(await run({ guard, now: later, signed: { date: later } })).toEqual({ ok: true });
  });

  test("a full cache lets each renewed app add only its reserve, given back later", () => {
    const guard = new NonceGuard({ max: 1, skewMs: SKEW, reservePerApp: 2 });
    const use = (nonce: string, app?: string, now = NOW) => guard.use("k", nonce, now, now, app);
    expect(use("a")).toBe("ok");
    expect(use("b")).toBe("busy");
    expect(use("b", "app1")).toBe("ok");
    expect(use("c", "app1")).toBe("ok");
    expect(use("d", "app1")).toBe("busy");
    expect(use("d", "app2")).toBe("ok");
    // Remembered like any other, with or without the reserve.
    expect(use("b", "app1")).toBe("replay");
    expect(use("b")).toBe("replay");
    const later = NOW + SKEW + 1;
    expect(use("e", undefined, later)).toBe("ok");
    expect(use("f", "app1", later)).toBe("ok");
    expect(use("g", "app1", later)).toBe("ok");
    expect(use("h", "app1", later)).toBe("busy");
    expect(guard.size).toBe(3);
  });

  test("each malformed header → bad_request", async () => {
    const cases: [string, string | undefined][] = [];
    for (const name of Object.values(APPS_HEADERS)) {
      cases.push([name, undefined], [name, ""], [name, "!!!"]);
    }
    cases.push(
      [APPS_HEADERS.key, "A".repeat(42)],
      [APPS_HEADERS.key, "A".repeat(44)],
      // Non-canonical base64url: trailing bits set.
      [APPS_HEADERS.key, `${"A".repeat(42)}B`],
      [APPS_HEADERS.nonce, "A".repeat(21)],
      [APPS_HEADERS.nonce, `${"A".repeat(21)}B`],
      [APPS_HEADERS.signature, "A".repeat(4497)],
      [APPS_HEADERS.signature, "A".repeat(4499)],
      [APPS_HEADERS.keyPq, "A".repeat(2602)],
      [APPS_HEADERS.keyPq, "A".repeat(2604)],
      [APPS_HEADERS.keyPq, "A".repeat(15_000)],
      [APPS_HEADERS.date, "01"],
      [APPS_HEADERS.date, "1.5"],
      [APPS_HEADERS.date, "-1"],
      [APPS_HEADERS.date, "1e12"],
      [APPS_HEADERS.date, "9".repeat(20)],
    );
    for (const [name, value] of cases) {
      const result = await run({
        headers: (h) => {
          const next = { ...h };
          if (value === undefined) {
            delete next[name];
          } else {
            next[name] = value;
          }
          return next;
        },
      });
      expect(result).toMatchObject({ ok: false, error: "bad_request" });
    }
  });
});

describe("the composite signature (Ed25519 ‖ ML-DSA-65)", () => {
  /** `knobs` must be refused with `error`, and burn no nonce: the same nonce then passes. */
  async function refusedWithoutBurning(knobs: SignKnobs, error: string) {
    const guard = new NonceGuard({ max: 10, skewMs: SKEW });
    const nonce = "BBBBBBBBBBBBBBBBBBBBBA";
    expect(await run({ guard, knobs, signed: { nonce } })).toMatchObject({ ok: false, error });
    expect(guard.size).toBe(0);
    expect(await run({ guard, signed: { nonce } })).toEqual({ ok: true });
  }

  test("each half alone is refused, and burns no nonce", async () => {
    await refusedWithoutBurning({ zeroPq: true }, "bad_signature");
    await refusedWithoutBurning({ zeroEd: true }, "bad_signature");
    await refusedWithoutBurning({ edOnly: true }, "bad_request");
  });

  test("swapped halves (same total length) → bad_signature", async () => {
    await refusedWithoutBurning({ swapped: true }, "bad_signature");
  });

  test("the ML-DSA half is bound to the tentacle-apps/2 context", async () => {
    await refusedWithoutBurning({ context: "" }, "bad_signature");
    await refusedWithoutBurning({ context: "tentacle-apps/1" }, "bad_signature");
  });

  test("a v1 payload, signed by both halves → bad_signature", async () => {
    const v1 = (payload: string) => payload.replace(/^tentacle-apps\/2\n/, "tentacle-apps/1\n");
    expect(v1("tentacle-apps/2\nx")).toBe("tentacle-apps/1\nx");
    await refusedWithoutBurning({ payload: v1 }, "bad_signature");
  });

  test("no Tentacle-Key-PQ (an old publisher) → bad_request naming the update", async () => {
    const result = await run({
      headers: (h) => {
        const next = { ...h };
        delete next[APPS_HEADERS.keyPq];
        return next;
      },
    });
    expect(result).toMatchObject({ ok: false, error: "bad_request" });
    expect(!result.ok && result.message).toContain("update tentacle");
  });

  test("a replayed composite request → replay", async () => {
    const guard = new NonceGuard({ max: 10, skewMs: SKEW });
    const sendHeaders = await publisher.headers(BASE);
    expect(await run({ guard, sendHeaders })).toEqual({ ok: true });
    expect(await run({ guard, sendHeaders })).toMatchObject({ ok: false, error: "replay" });
  });

  test("the owner key: a pinned vector, and it changes with either half", async () => {
    const pinned = new Headers({
      [APPS_HEADERS.key]: encodeBase64Url(new Uint8Array(32).fill(1)),
      [APPS_HEADERS.keyPq]: encodeBase64Url(new Uint8Array(APPS_PQ_KEY_BYTES).fill(2)),
    });
    expect(claimKeyOf(pinned)).toBe("AZj6WaSnioiP_mdVcj2Xh03ZWeTskb-HOsdznsji0hA");
    const sameEd = await createPublisher({ ed: publisher });
    const samePq = await createPublisher({ pq: publisher });
    const keys = new Set([publisher.key, sameEd.key, samePq.key]);
    expect(keys.size).toBe(3);
    for (const who of [publisher, sameEd, samePq]) {
      const shape = checkSignedHeaders(new Headers(await who.headers(BASE)), {
        now: NOW,
        startedAt: STARTED,
        skewMs: SKEW,
      });
      expect(shape.ok && shape.request.key).toBe(who.key);
      expect(claimKeyOf(new Headers(await who.headers(BASE)))).toBe(who.key);
    }
  });

  test("the claim key of malformed headers is empty", async () => {
    const good = await publisher.headers(BASE);
    for (const name of [APPS_HEADERS.key, APPS_HEADERS.keyPq]) {
      for (const value of [undefined, "A".repeat(2604), "!!!"]) {
        const next = { ...good };
        if (value === undefined) {
          delete next[name];
        } else {
          next[name] = value;
        }
        expect(claimKeyOf(new Headers(next))).toBe("");
      }
    }
  });

  test("protocol sizes agree with the native seam's", () => {
    expect(APPS_PQ_KEY_BYTES).toBe(MLDSA_PUBLIC_KEY_BYTES);
    expect(APPS_PQ_SIGNATURE_BYTES).toBe(MLDSA_SIGNATURE_BYTES);
  });

  test("the startup self-test passes on this Bun", async () => {
    expect(await pqSelfTest()).toBe(true);
  });
});
