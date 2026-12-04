/**
 * The secret shared with one computer (docs/feat/push-psk.md Design 6–8), over a
 * fake Keychain. Each test names the mutation that turns it red.
 */
import { describe, expect, test } from "bun:test";
import { encodeBase64Url } from "@tentacle/protocol";
import { pushKeyId } from "@tentacle/transport/push";
import { PUSH_ACCESS_GROUP } from "../src/push-access-group.ts";
import {
  PushPskError,
  assemblePushFacts,
  deletePushPsk,
  ensurePushPsk,
  parsePushPsk,
  pushPskItem,
  pushPskTag,
} from "../src/push-psk.ts";

const KID = "kid-of-mac-1";
const ITEM = pushPskItem(KID);
const b64 = (fill: number, length = 32): string =>
  encodeBase64Url(new Uint8Array(length).fill(fill));

/** A Keychain that yields on every call (so races are real) and can be made to fail. */
function phone() {
  const items = new Map<string, string>();
  const writes: { key: string; value: string; options: unknown }[] = [];
  const faults = { read: false, drop: false };
  let fill = 1;
  const yields = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const store = {
    get: async (key: string, _options: { accessGroup: string }) => {
      await yields();
      if (faults.read) {
        throw new Error("errSecInteractionNotAllowed");
      }
      return items.get(key) ?? null;
    },
    set: async (key: string, value: string, options: object) => {
      await yields();
      writes.push({ key, value, options });
      items.set(key, faults.drop ? JSON.stringify({ v: 1, psk: b64(99) }) : value);
    },
    delete: async (key: string, _options: { accessGroup: string }) => {
      await yields();
      items.delete(key);
    },
  };
  const deps = {
    store,
    random: (length: number) => new Uint8Array(length).fill(fill++),
    keychainAccessible: 7,
  };
  return { items, writes, faults, deps };
}

/** What a rejected promise rejected with. */
const failure = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

describe("ensurePushPsk", () => {
  test("made once, then the same; saved in the shared group, this device only", async () => {
    const p = phone();
    const first = await ensurePushPsk(KID, p.deps);
    expect(first).toBe(b64(1));
    expect(await ensurePushPsk(KID, p.deps)).toBe(first);
    expect(p.writes).toEqual([
      {
        key: "tentacle.push.psk.kid-of-mac-1",
        value: JSON.stringify({ v: 1, psk: first }),
        options: { keychainAccessible: 7, accessGroup: PUSH_ACCESS_GROUP },
      },
    ]);
  });

  test("two calls at once → one value, one write (mutation: drop the queue → red)", async () => {
    const p = phone();
    const [a, b] = await Promise.all([ensurePushPsk(KID, p.deps), ensurePushPsk(KID, p.deps)]);
    expect(a).toBe(b);
    expect(p.writes).toHaveLength(1);
  });

  test("a failed call does not block the next one on the same computer", async () => {
    const p = phone();
    p.faults.read = true;
    expect(await failure(ensurePushPsk(KID, p.deps))).toBeInstanceOf(Error);
    p.faults.read = false;
    expect(await ensurePushPsk(KID, p.deps)).toBe(b64(1));
  });

  test("a read error throws and writes nothing: locked is not absent", async () => {
    const p = phone();
    p.items.set(ITEM, JSON.stringify({ v: 1, psk: b64(50) }));
    p.faults.read = true;
    expect(await failure(ensurePushPsk(KID, p.deps))).toBeInstanceOf(Error);
    expect(p.writes).toEqual([]);
    p.faults.read = false;
    expect(await ensurePushPsk(KID, p.deps)).toBe(b64(50));
  });

  test("an unknown version throws and its bytes stay", async () => {
    for (const v of [2, 0, "1", null]) {
      const p = phone();
      const raw = JSON.stringify({ v, psk: b64(50) });
      p.items.set(ITEM, raw);
      expect(await failure(ensurePushPsk(KID, p.deps))).toBeInstanceOf(PushPskError);
      expect(p.items.get(ITEM)).toBe(raw);
      expect(p.writes).toEqual([]);
    }
  });

  test("garbage is replaced", async () => {
    const short = JSON.stringify({ v: 1, psk: b64(5, 16) });
    // 43 characters whose last one carries stray bits: the wire refuses it.
    const stray = JSON.stringify({ v: 1, psk: `${"A".repeat(42)}B` });
    for (const raw of ["", "{", "null", "[]", "{}", JSON.stringify({ v: 1 }), short, stray]) {
      const p = phone();
      p.items.set(ITEM, raw);
      expect(parsePushPsk(raw)).toBeUndefined();
      expect(await ensurePushPsk(KID, p.deps)).toBe(b64(1));
      expect(parsePushPsk(p.items.get(ITEM) ?? null)).toBe(b64(1));
    }
  });

  test("what reads back differs → throws", async () => {
    const p = phone();
    p.faults.drop = true;
    expect(await failure(ensurePushPsk(KID, p.deps))).toBeInstanceOf(PushPskError);
  });

  test("short or missing randomness throws before anything is saved", async () => {
    for (const random of [
      () => new Uint8Array(16),
      () => new Uint8Array(0),
      () => undefined as unknown as Uint8Array,
      () => {
        throw new Error("no entropy");
      },
    ]) {
      const p = phone();
      expect(await failure(ensurePushPsk(KID, { ...p.deps, random }))).toBeInstanceOf(Error);
      expect(p.writes).toEqual([]);
    }
  });

  test("two computers, two secrets", async () => {
    const p = phone();
    const [a, b] = await Promise.all([
      ensurePushPsk("kid-a", p.deps),
      ensurePushPsk("kid-b", p.deps),
    ]);
    expect(a).not.toBe(b);
    expect([...p.items.keys()].sort()).toEqual([pushPskItem("kid-a"), pushPskItem("kid-b")]);
  });
});

describe("deletePushPsk", () => {
  test("deletes only when the second look agrees", async () => {
    const p = phone();
    await ensurePushPsk(KID, p.deps);
    await deletePushPsk(KID, p.deps, async () => false);
    expect(p.items.has(ITEM)).toBe(true);
    await deletePushPsk(KID, p.deps, async () => true);
    expect(p.items.has(ITEM)).toBe(false);
  });

  test("a delete and a create together never leave a secret that was handed out but is gone", async () => {
    const p = phone();
    const old = await ensurePushPsk(KID, p.deps);
    // Queued before the create: the create must see the item already gone.
    const [, fresh] = await Promise.all([
      deletePushPsk(KID, p.deps, async () => true),
      ensurePushPsk(KID, p.deps),
    ]);
    expect(fresh).not.toBe(old);
    expect(parsePushPsk(p.items.get(ITEM) ?? null)).toBe(fresh);
  });
});

describe("pushPskTag", () => {
  test("short, stable, different per secret, and never the secret itself", () => {
    expect(pushPskTag(b64(1))).toBe(pushPskTag(b64(1)));
    expect(pushPskTag(b64(1))).not.toBe(pushPskTag(b64(2)));
    expect(pushPskTag(b64(1))).toHaveLength(12);
    expect(b64(1)).not.toContain(pushPskTag(b64(1)));
    expect(() => pushPskTag(b64(1, 31))).toThrow(PushPskError);
  });
});

describe("assemblePushFacts", () => {
  const base = { token: "a".repeat(64), env: "sandbox" as const, key: "k".repeat(43) };

  test("uses the secret of THIS computer's key id", async () => {
    const p = phone();
    const computer = new Uint8Array(32).fill(60);
    const facts = await assemblePushFacts(base, encodeBase64Url(computer), p.deps);
    expect(facts).toEqual({ ...base, psk: b64(1) });
    expect([...p.items.keys()]).toEqual([pushPskItem(pushKeyId(computer))]);
  });

  test("an unreadable computer key makes no secret", async () => {
    const p = phone();
    expect(await failure(assemblePushFacts(base, "!!!", p.deps))).toBeInstanceOf(PushPskError);
    expect(p.writes).toEqual([]);
  });
});
