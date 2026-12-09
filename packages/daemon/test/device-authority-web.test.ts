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
