import { describe, expect, test } from "bun:test";
import {
  WEB_GRANTS_PER_ISSUER,
  WEB_GRANT_IDLE_MS,
  WEB_GRANT_MAX_TTL_MS,
  type WebGrantInput,
  WebGrantStore,
} from "../src/web-grants.ts";

const HOUR = 60 * 60 * 1000;

function key(n: number): Uint8Array {
  return new Uint8Array(32).fill(n);
}
function pq(n: number): Uint8Array {
  return new Uint8Array(32).fill(n);
}

function setup() {
  let t = 1_000_000;
  let next = 0;
  const store = new WebGrantStore({ now: () => t, newId: () => `grant${++next}` });
  const input = (over: Partial<WebGrantInput> = {}): WebGrantInput => ({
    issuerDeviceId: "phone-a",
    browserKey: key(1),
    browserPqId: pq(9),
    sessionId: "s1",
    scope: "chat",
    label: "browser",
    ...over,
  });
  return {
    store,
    input,
    advance: (ms: number) => {
      t += ms;
    },
    now: () => t,
  };
}

describe("WebGrantStore", () => {
  test("ttl bounds: 0 and 24 h + 1 ms refused; 1/8/24 h accepted; default 8 h", () => {
    const { store, input, now } = setup();
    expect(store.issue(input({ ttlMs: 0 }))).toEqual({ ok: false, reason: "ttl" });
    expect(store.issue(input({ ttlMs: -1 }))).toEqual({ ok: false, reason: "ttl" });
    expect(store.issue(input({ ttlMs: WEB_GRANT_MAX_TTL_MS + 1 }))).toEqual({
      ok: false,
      reason: "ttl",
    });
    for (const [i, ttl] of [1 * HOUR, 8 * HOUR, 24 * HOUR].entries()) {
      const r = store.issue(input({ browserKey: key(10 + i), ttlMs: ttl }));
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.grant.expiresAt - now()).toBe(ttl);
    }
    const d = store.issue(input({ browserKey: key(20) }));
    expect(d.ok).toBe(true);
    if (d.ok) expect(d.grant.expiresAt - now()).toBe(8 * HOUR);
  });

  test("at most 4 live grants per issuer; another issuer is not counted", () => {
    const { store, input } = setup();
    for (let i = 0; i < WEB_GRANTS_PER_ISSUER; i++) {
      expect(store.issue(input({ browserKey: key(30 + i) })).ok).toBe(true);
    }
    expect(store.issue(input({ browserKey: key(40) }))).toEqual({
      ok: false,
      reason: "issuer-cap",
    });
    expect(store.issue(input({ browserKey: key(41), issuerDeviceId: "phone-b" })).ok).toBe(true);
  });

  test("a duplicate browser key is refused and replaces nothing", () => {
    const { store, input } = setup();
    const first = store.issue(input());
    expect(store.issue(input({ sessionId: "s2" }))).toEqual({ ok: false, reason: "duplicate-key" });
    const m = store.match(key(1), pq(9));
    expect(first.ok && m !== undefined && m !== "pq-mismatch" && m.id === first.grant.id).toBe(
      true,
    );
  });

  test("absolute expiry: live until expiresAt, then not", () => {
    const { store, input, advance } = setup();
    const r = store.issue(input({ ttlMs: 1 * HOUR }));
    if (!r.ok) throw new Error("issue failed");
    store.connected(r.grant.id); // a live connection does not extend the absolute expiry
    advance(1 * HOUR - 1);
    expect(store.status(r.grant.id)).toBe("live");
    advance(1);
    expect(store.status(r.grant.id)).toBe("expired");
    expect(store.match(key(1), pq(9))).toBeUndefined();
    expect(store.expired()).toEqual([r.grant.id]);
  });

  test("idle only while no connection is live", () => {
    const { store, input, advance } = setup();
    const r = store.issue(input());
    if (!r.ok) throw new Error("issue failed");
    const id = r.grant.id;
    advance(WEB_GRANT_IDLE_MS - 1);
    store.connected(id);
    store.connected(id);
    advance(WEB_GRANT_IDLE_MS * 2);
    expect(store.status(id)).toBe("live");
    store.disconnected(id);
    advance(WEB_GRANT_IDLE_MS * 2);
    expect(store.status(id)).toBe("live"); // one still live
    store.disconnected(id);
    advance(WEB_GRANT_IDLE_MS - 1);
    expect(store.status(id)).toBe("live");
    advance(1);
    expect(store.status(id)).toBe("idle");
    expect(store.sweep()).toEqual([id]);
    expect(store.size()).toBe(0);
  });

  test("never connected: idle from the issue", () => {
    const { store, input, advance } = setup();
    const r = store.issue(input());
    if (!r.ok) throw new Error("issue failed");
    advance(WEB_GRANT_IDLE_MS);
    expect(store.status(r.grant.id)).toBe("idle");
  });

  test("revokeIssuer drops only that phone's grants; clear drops all; revoke one", () => {
    const { store, input } = setup();
    const a1 = store.issue(input({ browserKey: key(1) }));
    const a2 = store.issue(input({ browserKey: key(2) }));
    const b = store.issue(input({ browserKey: key(3), issuerDeviceId: "phone-b" }));
    if (!a1.ok || !a2.ok || !b.ok) throw new Error("issue failed");
    expect(store.revokeIssuer("phone-a").sort()).toEqual([a1.grant.id, a2.grant.id].sort());
    expect(store.status(a1.grant.id)).toBe("revoked");
    expect(store.status(b.grant.id)).toBe("live");
    expect(store.revoke(b.grant.id)).toBe(true);
    expect(store.match(key(3), pq(9))).toBeUndefined();
    store.issue(input({ browserKey: key(4) }));
    store.clear();
    expect(store.size()).toBe(0);
  });

  test("a live grant's key with another ML-DSA fingerprint is pq-mismatch", () => {
    const { store, input } = setup();
    store.issue(input());
    expect(store.match(key(1), pq(8))).toBe("pq-mismatch");
    expect(store.match(key(2), pq(9))).toBeUndefined();
  });

  test("list: live grants only, as copies, with the origin (S3)", () => {
    const { store, input, advance } = setup();
    store.issue(input({ ttlMs: 1_000, origin: "https://web.tentacle.so" }));
    store.issue(input({ browserKey: key(2), ttlMs: 60_000 }));
    expect(store.list().map((g) => g.id)).toEqual(["grant1", "grant2"]);
    expect(store.list()[0]?.origin).toBe("https://web.tentacle.so");
    advance(1_000);
    const rows = store.list();
    expect(rows.map((g) => g.id)).toEqual(["grant2"]);
    // A copy: mutating it never reaches the store.
    const row = rows[0];
    if (row) row.browserKey.fill(0);
    expect(store.get("grant2")?.browserKey).toEqual(key(2));
  });

  test("isConnected follows the live connection count", () => {
    const { store, input } = setup();
    store.issue(input());
    expect(store.isConnected("grant1")).toBe(false);
    store.connected("grant1");
    store.connected("grant1");
    store.disconnected("grant1");
    expect(store.isConnected("grant1")).toBe(true);
    store.disconnected("grant1");
    expect(store.isConnected("grant1")).toBe(false);
  });

  // docs/feat/web-grant-auto-accept.md: the flag is memory only, mutable on a
  // LIVE grant, and false unless asked for.
  test("auto-accept defaults off, stores the input, and copies into list()", () => {
    const { store, input } = setup();
    const off = store.issue(input({ browserKey: key(1) }));
    const on = store.issue(input({ browserKey: key(2), autoAccept: true }));
    if (!off.ok || !on.ok) throw new Error("issue failed");
    expect(off.grant.autoAccept).toBe(false);
    expect(on.grant.autoAccept).toBe(true);
    expect(store.get(on.grant.id)?.autoAccept).toBe(true);
    const rows = store.list();
    expect(rows.map((g) => g.autoAccept)).toEqual([false, true]);
  });

  test("setAutoAccept switches a live grant both ways, and only a live one", () => {
    const { store, input, advance } = setup();
    const r = store.issue(input());
    if (!r.ok) throw new Error("issue failed");
    const id = r.grant.id;
    expect(store.setAutoAccept(id, true)).toBe("ok");
    expect(store.get(id)?.autoAccept).toBe(true);
    expect(store.setAutoAccept(id, false)).toBe("ok");
    expect(store.get(id)?.autoAccept).toBe(false);
    // Unknown: never issued, revoked, expired.
    expect(store.setAutoAccept("nope", true)).toBe("unknown");
    expect(store.setAutoAccept("nope", false)).toBe("unknown");
    store.revoke(id);
    expect(store.setAutoAccept(id, true)).toBe("unknown");
    const late = store.issue(input({ browserKey: key(2), ttlMs: 1_000 }));
    if (!late.ok) throw new Error("issue failed");
    advance(1_000);
    expect(store.setAutoAccept(late.grant.id, true)).toBe("unknown");
    expect(store.get(late.grant.id)?.autoAccept).toBe(false);
  });
});
