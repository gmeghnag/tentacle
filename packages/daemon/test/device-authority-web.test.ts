/**
 * `DeviceAuthority` × web grants (docs/feat/web-grant-core.md §2): the `web`
 * verdict, and the poll closing `web:<id>` connections when a grant ends.
 * Same harness as `device-authority.test.ts`: a real temp store, an injected
 * clock and timer.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DeviceAuthority,
  type DeviceClose,
  WEB_MAX_MESSAGE_BYTES,
} from "../src/device-authority.ts";
import {
  addDevice,
  loadOrCreateIdentity,
  removeDevices,
  replaceIdentity,
} from "../src/device-store.ts";
import { WEB_GRANT_IDLE_MS, WebGrantStore } from "../src/web-grants.ts";

const TEST_PROJECT = { key: "proj-0123456789ab", cwd: "/u/proj" };
const dirs: string[] = [];
process.on("exit", () => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const key = (fill: number) => new Uint8Array(32).fill(fill);
const pq = (fill: number) => new Uint8Array(32).fill(fill ^ 0x80);
const HOUR = 60 * 60 * 1000;

function socket(): DeviceClose & { closed: number } {
  const s = {
    closed: 0,
    close: () => {
      s.closed += 1;
    },
  };
  return s;
}

/** A store with an identity, one paired phone (fill 2), a grant store and an authority. */
function setup() {
  const configDir = mkdtempSync(join(tmpdir(), "device-authority-web-"));
  dirs.push(configDir);
  const created = loadOrCreateIdentity(configDir, {
    name: "mac",
    now: 1_000,
    random: () => key(1),
  });
  if (!created.ok) throw new Error(created.reason);
  const added = addDevice(configDir, {
    project: TEST_PROJECT,
    publicKey: key(2),
    pqId: pq(2),
    name: "iPhone",
    now: 5_000,
  });
  if (!added.ok) throw new Error(added.reason);
  let at = 10_000;
  const polls: Array<() => void> = [];
  const audit: string[] = [];
  const grants = new WebGrantStore({ now: () => at });
  const authority = new DeviceAuthority({
    project: TEST_PROJECT,
    configDir,
    now: () => at,
    timers: {
      setInterval(fn: () => void) {
        polls.push(fn);
        return polls.length;
      },
      clearInterval() {},
    },
    onAudit: (line) => audit.push(line),
    webGrants: grants,
  });
  const issue = (browser = 9, over: { ttlMs?: number; issuer?: string } = {}) => {
    const r = grants.issue({
      issuerDeviceId: over.issuer ?? added.device.id,
      browserKey: key(browser),
      browserPqId: pq(browser),
      sessionId: "s1",
      scope: "chat",
      label: "browser",
      ...(over.ttlMs !== undefined ? { ttlMs: over.ttlMs } : {}),
    });
    if (!r.ok) throw new Error(r.reason);
    return r.grant;
  };
  return {
    configDir,
    phone: added.device,
    grants,
    authority,
    audit,
    issue,
    advance: (ms: number) => {
      at += ms;
    },
    tick: () => {
      for (const fn of polls) fn();
    },
  };
}

describe("authorize: a web grant", () => {
  test("a live grant's key is `web`, scoped, with the 1 MiB cap", () => {
    const t = setup();
    try {
      const grant = t.issue();
      expect(t.authority.authorize(key(9), pq(9))).toEqual({
        kind: "web",
        grantId: grant.id,
        sessionId: "s1",
        scope: "chat",
        allow: true,
        maxMessageBytes: WEB_MAX_MESSAGE_BYTES,
      });
      expect(WEB_MAX_MESSAGE_BYTES).toBe(1024 * 1024);
    } finally {
      t.authority.stop();
    }
  });

  test("a registry key wins over a grant naming the same key", () => {
    const t = setup();
    try {
      t.issue(2); // the PHONE's own key, granted as a browser
      expect(t.authority.authorize(key(2), pq(2))).toEqual(
        expect.objectContaining({ kind: "device" }),
      );
    } finally {
      t.authority.stop();
    }
  });

  test("wrong ML-DSA fp is denied, never pairing; one audit line", () => {
    const t = setup();
    try {
      t.issue();
      expect(t.authority.authorize(key(9), pq(10))).toBe(false);
      expect(t.authority.authorize(key(9), pq(10))).toBe(false);
      expect(t.audit.filter((l) => l.startsWith("web-pq-mismatch"))).toHaveLength(1);
    } finally {
      t.authority.stop();
    }
  });

  test("expired, revoked, or an issuer revoked before the tick → denied on the next authorize", () => {
    const t = setup();
    try {
      t.issue(9, { ttlMs: HOUR });
      t.advance(HOUR);
      const g2 = t.issue(10);
      t.issue(11);
      expect(t.authority.authorize(key(9), pq(9))).toBe(false);
      t.grants.revoke(g2.id);
      expect(t.authority.authorize(key(10), pq(10))).toBe(false);
      expect(t.authority.authorize(key(11), pq(11))).not.toBe(false);
      removeDevices(t.configDir, [t.phone.id]); // no tick
      expect(t.authority.authorize(key(11), pq(11))).toBe(false);
    } finally {
      t.authority.stop();
    }
  });

  test("no grant store: a stranger is denied as before", () => {
    const t = setup();
    try {
      expect(t.authority.authorize(key(9), pq(9))).toBe(false);
    } finally {
      t.authority.stop();
    }
  });
});

describe("the poll closes web connections", () => {
  test("a live grant's connection survives ticks (and is not closed as an unknown device)", () => {
    // Mutation: drop the `web:` branch in the poll -> the device rule closes it.
    const t = setup();
    try {
      const grant = t.issue();
      const s = socket();
      t.authority.register(`web:${grant.id}`, s);
      t.tick();
      t.advance(WEB_GRANT_IDLE_MS * 3); // idle never runs while connected
      t.tick();
      expect(s.closed).toBe(0);
      expect(t.authority.liveCount()).toBe(1);
    } finally {
      t.authority.stop();
    }
  });

  test("revoke in the store → closed at the tick, audit names the reason", () => {
    const t = setup();
    try {
      const grant = t.issue();
      const s = socket();
      t.authority.register(`web:${grant.id}`, s);
      t.grants.revoke(grant.id);
      expect(s.closed).toBe(0);
      t.tick();
      expect(s.closed).toBe(1);
      expect(t.audit).toContain(`web-grant-ended ${grant.id.slice(0, 8)} reason=revoked closed=1`);
    } finally {
      t.authority.stop();
    }
  });

  test("revokeWebGrant closes NOW, without a tick", () => {
    const t = setup();
    try {
      const grant = t.issue();
      const s = socket();
      t.authority.register(`web:${grant.id}`, s);
      expect(t.authority.revokeWebGrant(grant.id)).toBe(true);
      expect(s.closed).toBe(1);
      expect(t.authority.authorize(key(9), pq(9))).toBe(false);
    } finally {
      t.authority.stop();
    }
  });

  test("absolute expiry closes at the tick and drops the grant", () => {
    const t = setup();
    try {
      const grant = t.issue(9, { ttlMs: HOUR });
      const s = socket();
      t.authority.register(`web:${grant.id}`, s);
      t.advance(HOUR);
      t.tick();
      expect(s.closed).toBe(1);
      expect(t.audit).toContain(`web-grant-ended ${grant.id.slice(0, 8)} reason=expired closed=1`);
      expect(t.grants.size()).toBe(0);
    } finally {
      t.authority.stop();
    }
  });

  test("idle: 30 min after the last connection left, the grant is dropped and a redial denied", () => {
    const t = setup();
    try {
      const grant = t.issue();
      const s = socket();
      t.authority.register(`web:${grant.id}`, s);
      t.advance(WEB_GRANT_IDLE_MS);
      t.authority.unregister(`web:${grant.id}`, s);
      t.advance(WEB_GRANT_IDLE_MS - 1);
      t.tick();
      expect(t.grants.size()).toBe(1);
      t.advance(1);
      t.tick();
      expect(t.grants.size()).toBe(0);
      expect(t.authority.authorize(key(9), pq(9))).toBe(false);
    } finally {
      t.authority.stop();
    }
  });

  test("the issuing phone's revoke takes its grants and closes their sockets in the same tick", () => {
    const t = setup();
    try {
      const grant = t.issue();
      const s = socket();
      t.authority.register(`web:${grant.id}`, s);
      removeDevices(t.configDir, [t.phone.id]);
      t.tick();
      expect(s.closed).toBe(1);
      expect(t.grants.size()).toBe(0);
    } finally {
      t.authority.stop();
    }
  });

  test("`devices reset` ends every grant", () => {
    const t = setup();
    try {
      const grant = t.issue();
      const s = socket();
      t.authority.register(`web:${grant.id}`, s);
      const replaced = replaceIdentity(t.configDir, {
        name: "mac",
        now: 20_000,
        random: () => key(7),
      });
      expect(replaced.ok).toBe(true);
      t.tick();
      expect(s.closed).toBe(1);
      expect(t.grants.size()).toBe(0);
    } finally {
      t.authority.stop();
    }
  });

  test("a grant whose issuer is not a device here closes as issuer-gone", () => {
    const t = setup();
    try {
      const grant = t.issue(9, { issuer: "not-a-device" });
      expect(t.authority.authorize(key(9), pq(9))).toBe(false);
      const s = socket();
      t.authority.register(`web:${grant.id}`, s);
      t.tick();
      expect(s.closed).toBe(1);
      expect(t.audit).toContain(
        `web-grant-ended ${grant.id.slice(0, 8)} reason=issuer-gone closed=1`,
      );
    } finally {
      t.authority.stop();
    }
  });
});

describe("issueWebGrant / listWebGrants (S3, docs/feat/web-grant-pairing.md §3)", () => {
  const request = (browser: number, over: { ttlMs?: number } = {}) => ({
    browserKey: key(browser),
    browserPqId: pq(browser),
    sessionId: "s1",
    scope: "read" as const,
    label: "Firefox secret-label",
    origin: "https://secret-origin.example",
    ttlMs: over.ttlMs ?? 8 * HOUR,
  });

  test("a registry device key and an adoptable legacy key are refused, nothing recorded", () => {
    const t = setup();
    try {
      const legacy = addDevice(t.configDir, {
        publicKey: key(4),
        pqId: pq(4),
        name: "old phone",
        now: 6_000,
      });
      if (!legacy.ok) throw new Error(legacy.reason);
      expect(t.authority.issueWebGrant(t.phone.id, request(2))).toEqual({
        ok: false,
        reason: "registry-key",
      });
      expect(t.authority.issueWebGrant(t.phone.id, request(4))).toEqual({
        ok: false,
        reason: "registry-key",
      });
      expect(t.grants.size()).toBe(0);
    } finally {
      t.authority.stop();
    }
  });

  test("an issued grant admits its browser as `web`; the audit names ids only", () => {
    const t = setup();
    try {
      const out = t.authority.issueWebGrant(t.phone.id, request(9));
      expect(out.ok).toBe(true);
      if (!out.ok) return;
      expect(out.expiresAt).toBe(10_000 + 8 * HOUR);
      const verdict = t.authority.authorize(key(9), pq(9));
      expect(verdict !== false && verdict.kind).toBe("web");
      const line = t.audit.find((l) => l.startsWith("web-grant "));
      expect(line).toBe(
        `web-grant ${out.grantId.slice(0, 8)} by ${t.phone.id.slice(0, 8)} scope=read ttl=8h`,
      );
      const hex = Buffer.from(key(9)).toString("hex");
      for (const l of t.audit) {
        expect(l.includes("secret")).toBe(false);
        expect(l.includes(hex)).toBe(false);
      }
    } finally {
      t.authority.stop();
    }
  });

  test("store refusals pass through (ttl, duplicate key)", () => {
    const t = setup();
    try {
      expect(t.authority.issueWebGrant(t.phone.id, request(9, { ttlMs: 25 * HOUR }))).toEqual({
        ok: false,
        reason: "ttl",
      });
      expect(t.authority.issueWebGrant(t.phone.id, request(9)).ok).toBe(true);
      expect(t.authority.issueWebGrant(t.phone.id, request(9))).toEqual({
        ok: false,
        reason: "duplicate-key",
      });
    } finally {
      t.authority.stop();
    }
  });

  test("without a store → unavailable; the listing is empty", () => {
    const t = setup();
    t.authority.stop();
    const bare = new DeviceAuthority({
      project: TEST_PROJECT,
      configDir: t.configDir,
      timers: { setInterval: () => 0, clearInterval() {} },
    });
    try {
      expect(bare.issueWebGrant(t.phone.id, request(9))).toEqual({
        ok: false,
        reason: "unavailable",
      });
      expect(bare.listWebGrants(t.phone.id)).toEqual([]);
    } finally {
      bare.stop();
    }
  });

  test("listWebGrants: live rows, `mine` per caller, `connected` from the live count", () => {
    const t = setup();
    try {
      const out = t.authority.issueWebGrant(t.phone.id, request(9));
      if (!out.ok) throw new Error(out.reason);
      expect(t.authority.listWebGrants(t.phone.id)).toEqual([
        {
          grantId: out.grantId,
          label: "Firefox secret-label",
          origin: "https://secret-origin.example",
          sessionId: "s1",
          scope: "read",
          issuedAt: 10_000,
          expiresAt: 10_000 + 8 * HOUR,
          connected: false,
          mine: true,
          autoAccept: false,
        },
      ]);
      expect(t.authority.listWebGrants("someone-else")[0]?.mine).toBe(false);
      const s = socket();
      t.authority.register(`web:${out.grantId}`, s);
      expect(t.authority.listWebGrants(t.phone.id)[0]?.connected).toBe(true);
      expect(t.authority.revokeWebGrant(out.grantId)).toBe(true);
      expect(s.closed).toBe(1);
      expect(t.authority.listWebGrants(t.phone.id)).toEqual([]);
    } finally {
      t.authority.stop();
    }
  });
});

describe("auto-accept per grant (docs/feat/web-grant-auto-accept.md)", () => {
  const chat = (browser: number, autoAccept?: boolean) => ({
    browserKey: key(browser),
    browserPqId: pq(browser),
    sessionId: "s1",
    scope: "chat" as const,
    label: "Firefox",
    origin: "https://web.tentacle.so",
    ttlMs: 8 * HOUR,
    ...(autoAccept === undefined ? {} : { autoAccept }),
  });

  test("issue: absent or false stays off, true is stored and echoed", () => {
    const t = setup();
    try {
      const off = t.authority.issueWebGrant(t.phone.id, chat(11));
      if (!off.ok) throw new Error(off.reason);
      expect(off.autoAccept).toBe(false);
      const explicit = t.authority.issueWebGrant(t.phone.id, chat(12, false));
      if (!explicit.ok) throw new Error(explicit.reason);
      expect(explicit.autoAccept).toBe(false);
      const on = t.authority.issueWebGrant(t.phone.id, chat(13, true));
      if (!on.ok) throw new Error(on.reason);
      expect(on.autoAccept).toBe(true);
      expect(t.authority.listWebGrants(t.phone.id).map((g) => g.autoAccept)).toEqual([
        false,
        false,
        true,
      ]);
      // The ONE read the session makes: live AND flagged.
      expect(t.authority.webGrantAutoAccept(on.grantId)).toBe(true);
      expect(t.authority.webGrantAutoAccept(off.grantId)).toBe(false);
      expect(t.authority.webGrantAutoAccept("never-issued")).toBe(false);
    } finally {
      t.authority.stop();
    }
  });

  test("T4: revoke, then mint WITHOUT the flag → listed off and the lookup says no", () => {
    const t = setup();
    try {
      const on = t.authority.issueWebGrant(t.phone.id, chat(13, true));
      if (!on.ok) throw new Error(on.reason);
      expect(t.authority.webGrantAutoAccept(on.grantId)).toBe(true);
      expect(t.authority.revokeWebGrant(on.grantId)).toBe(true);
      expect(t.authority.webGrantAutoAccept(on.grantId)).toBe(false);
      const again = t.authority.issueWebGrant(t.phone.id, chat(14));
      if (!again.ok) throw new Error(again.reason);
      expect(again.autoAccept).toBe(false);
      expect(t.authority.listWebGrants(t.phone.id).map((g) => g.autoAccept)).toEqual([false]);
      expect(t.authority.webGrantAutoAccept(again.grantId)).toBe(false);
    } finally {
      t.authority.stop();
      rmSync(t.configDir, { recursive: true, force: true });
    }
  });

  test("a read grant never carries it: refused at mint, refused at set", () => {
    const t = setup();
    try {
      expect(
        t.authority.issueWebGrant(t.phone.id, {
          browserKey: key(11),
          browserPqId: pq(11),
          sessionId: "s1",
          scope: "read",
          label: "reader",
          origin: "https://web.tentacle.so",
          ttlMs: 8 * HOUR,
          autoAccept: true,
        }),
      ).toEqual({ ok: false, reason: "auto-accept-scope" });
      expect(t.grants.size()).toBe(0);
      const read = t.authority.issueWebGrant(t.phone.id, {
        browserKey: key(12),
        browserPqId: pq(12),
        sessionId: "s1",
        scope: "read",
        label: "reader",
        origin: "https://web.tentacle.so",
        ttlMs: 8 * HOUR,
      });
      if (!read.ok) throw new Error(read.reason);
      expect(t.authority.setWebGrantAutoAccept(t.phone.id, read.grantId, true)).toBe("scope");
      expect(t.authority.webGrantAutoAccept(read.grantId)).toBe(false);
    } finally {
      t.authority.stop();
    }
  });

  test("set: ON only by the issuer, OFF by any device, unknown when not live", () => {
    const t = setup();
    try {
      const out = t.authority.issueWebGrant(t.phone.id, chat(11));
      if (!out.ok) throw new Error(out.reason);
      const id = out.grantId;
      // Another device of the project may not give this browser its power.
      expect(t.authority.setWebGrantAutoAccept("another-device", id, true)).toBe("not-issuer");
      expect(t.authority.webGrantAutoAccept(id)).toBe(false);
      // The issuer may.
      expect(t.authority.setWebGrantAutoAccept(t.phone.id, id, true)).toBe("ok");
      expect(t.authority.webGrantAutoAccept(id)).toBe(true);
      // OFF only removes power: any device may.
      expect(t.authority.setWebGrantAutoAccept("another-device", id, false)).toBe("ok");
      expect(t.authority.webGrantAutoAccept(id)).toBe(false);
      // A non-issuer's OFF on an already-off grant is still "ok" (idempotent).
      expect(t.authority.setWebGrantAutoAccept("another-device", id, false)).toBe("ok");
      // Unknown: never issued, revoked.
      expect(t.authority.setWebGrantAutoAccept(t.phone.id, "never-issued", true)).toBe("unknown");
      t.authority.revokeWebGrant(id);
      expect(t.authority.setWebGrantAutoAccept(t.phone.id, id, true)).toBe("unknown");
      expect(t.authority.webGrantAutoAccept(id)).toBe(false);
    } finally {
      t.authority.stop();
    }
  });

  test("expiry ends it: the read is false and a set is unknown", () => {
    const t = setup();
    try {
      const out = t.authority.issueWebGrant(t.phone.id, {
        ...chat(11, true),
        ttlMs: 1,
      });
      if (!out.ok) throw new Error(out.reason);
      expect(t.authority.webGrantAutoAccept(out.grantId)).toBe(true);
      t.advance(1);
      expect(t.authority.webGrantAutoAccept(out.grantId)).toBe(false);
      expect(t.authority.setWebGrantAutoAccept(t.phone.id, out.grantId, false)).toBe("unknown");
    } finally {
      t.authority.stop();
    }
  });
});
