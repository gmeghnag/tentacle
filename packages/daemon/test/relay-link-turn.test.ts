/**
 * `RelayLink.turn()` (docs/feat/live-lv4.md tests §4) against a FAKE relay
 * socket, frames by hand (the `relay-link.test.ts` harness): no frame without
 * the `"turn"` feature, `n` correlation, a lost answer times out to
 * `unavailable`, a hostile grant is filtered, a teardown settles pending asks.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELAY_PROTOCOL_VERSION } from "@tentacle/protocol";
import type { CarrierFrame } from "@tentacle/transport";
import { publicKeyOf } from "@tentacle/transport/noise";
import { relayIdOf } from "@tentacle/transport/relay-id";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity } from "../src/device-store.ts";
import { HandshakeLimiter } from "../src/handshake-limit.ts";
import {
  type RelayDialer,
  type RelayLinkTimers,
  type RelayTurnOutcome,
  startRelayLink,
  turnOutcomeOf,
} from "../src/relay-link.ts";
import { SessionHost } from "../src/session-host.ts";
import { TEST_PQ_ID, devicePq } from "./support/pq.ts";

const TEST_PROJECT = { key: "proj-0123456789ab", cwd: "/u/proj" };
const key = (fill: number) => new Uint8Array(32).fill(fill);
const SECRET = new Uint8Array(32).fill(7);
const ID = relayIdOf(SECRET);
const dirs: string[] = [];
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const dummyHost = new SessionHost({
  defaultCwd: "/tmp",
  createAgent: () => {
    throw new Error("unused");
  },
});

interface FakeHost {
  readonly url: string;
  readonly sent: string[];
  onOpen?: () => void;
  onMessage?: (data: CarrierFrame) => void;
  onClose?: (info: { readonly code?: number; readonly reason?: string }) => void;
}

function harness() {
  const configDir = mkdtempSync(join(tmpdir(), "relay-turn-"));
  dirs.push(configDir);
  const created = loadOrCreateIdentity(configDir, {
    name: "mac",
    now: 1_000,
    random: () => key(1),
  });
  if (!created.ok) throw new Error(created.reason);
  const added = addDevice(configDir, {
    pqId: TEST_PQ_ID,
    project: TEST_PROJECT,
    publicKey: publicKeyOf(key(2)),
    name: "iPhone",
    now: 2_000,
  });
  if (!added.ok) throw new Error(added.reason);
  const authority = new DeviceAuthority({ project: TEST_PROJECT, configDir, pollIntervalMs: 10 });
  cleanups.push(() => authority.stop());
  const hosts: FakeHost[] = [];
  const dial: RelayDialer = (url) => {
    const host: FakeHost = { url, sent: [] };
    hosts.push(host);
    return {
      socket: {
        send: (data) => {
          host.sent.push(String(data));
        },
        close: () => {},
      },
      setOnOpen: (handler) => {
        host.onOpen = handler;
      },
      setOnMessage: (handler) => {
        host.onMessage = handler;
      },
      setOnClose: (handler) => {
        host.onClose = handler;
      },
    };
  };
  const pending: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const timers: RelayLinkTimers = {
    setTimeout: (fn, ms) => {
      pending.push({ fn, ms, cleared: false });
      return pending.length - 1;
    },
    clearTimeout: (handle) => {
      const entry = pending[handle as number];
      if (entry) entry.cleared = true;
    },
    setInterval: () => 1,
    clearInterval: () => {},
  };
  const link = startRelayLink({
    url: "ws://127.0.0.1:4100",
    secret: SECRET,
    authority,
    sessionHost: dummyHost,
    limiter: new HandshakeLimiter({ burst: 100 }),
    dial,
    timers,
    seeds: { now: () => 0, random: () => 0.5 },
  });
  cleanups.push(() => link.stop());
  const control = (): FakeHost => {
    const host = [...hosts].reverse().find((s) => s.url.endsWith("/v1/daemon"));
    if (host?.onOpen === undefined || host.onMessage === undefined) {
      throw new Error("no control socket");
    }
    return host;
  };
  const ready = (features: string[]): FakeHost => {
    const host = control();
    host.onOpen?.();
    host.onMessage?.(
      JSON.stringify({ t: "ready", v: RELAY_PROTOCOL_VERSION, id: ID, features }) as CarrierFrame,
    );
    return host;
  };
  const turnFrames = (host: FakeHost) =>
    host.sent
      .map((text) => JSON.parse(text) as { t: string; n?: number })
      .filter((f) => f.t === "turn");
  /** Fire every live timer whose delay is `ms`. */
  const fire = (ms: number) => {
    for (const entry of pending) {
      if (entry.ms === ms && !entry.cleared) {
        entry.cleared = true;
        entry.fn();
      }
    }
  };
  return { link, control, ready, turnFrames, fire };
}

const GRANT = {
  t: "turn-result",
  status: "ok",
  username: "1700000600:x",
  credential: "cred",
  ttl: 600,
  urls: ["stun:h:3478", "turn:h:3478?transport=udp", "turns:h:443?transport=tcp"],
};

describe("RelayLink.turn", () => {
  test("no frame to a relay without `turn`: refused relay-no-turn at once", async () => {
    const { link, ready, turnFrames } = harness();
    const host = ready(["push"]);
    expect(await link.turn()).toEqual({ ok: false, reason: "relay-no-turn" });
    expect(turnFrames(host)).toEqual([]);
    expect(link.turnStatus()).toBe("relay-no-turn");
  });

  test("n correlation: answers out of order settle the right asks", async () => {
    const { link, ready, turnFrames } = harness();
    const host = ready(["turn"]);
    expect(link.turnStatus()).toBe("on");
    const first = link.turn();
    const second = link.turn();
    const [a, b] = turnFrames(host);
    if (a?.n === undefined || b?.n === undefined) throw new Error("two turn frames expected");
    host.onMessage?.(
      JSON.stringify({ t: "turn-result", n: b.n, status: "budget" }) as CarrierFrame,
    );
    host.onMessage?.(JSON.stringify({ ...GRANT, n: a.n }) as CarrierFrame);
    expect(await second).toEqual({ ok: false, reason: "budget" });
    const granted = await first;
    expect(granted.ok).toBe(true);
    if (granted.ok) expect(granted.grant.urls).toEqual(GRANT.urls);
  });

  test("a lost answer times out to unavailable", async () => {
    const { link, ready, fire } = harness();
    ready(["turn"]);
    const asked = link.turn();
    fire(5_000);
    expect(await asked).toEqual({ ok: false, reason: "unavailable" });
  });

  test("held while connecting, sent on ready; dropped to unavailable past the hold", async () => {
    const one = harness();
    const held = one.link.turn();
    const host = one.ready(["turn"]);
    const [frame] = one.turnFrames(host);
    if (frame?.n === undefined) throw new Error("held turn not sent on ready");
    host.onMessage?.(JSON.stringify({ ...GRANT, n: frame.n }) as CarrierFrame);
    expect((await held).ok).toBe(true);

    const two = harness();
    const late = two.link.turn();
    two.fire(2_000);
    expect(await late).toEqual({ ok: false, reason: "unavailable" });
  });

  test("teardown settles a pending ask; stop settles a held one", async () => {
    const { link, ready } = harness();
    const host = ready(["turn"]);
    const pending = link.turn();
    host.onClose?.({ code: 1006 });
    expect(await pending).toEqual({ ok: false, reason: "unavailable" });
    const held = link.turn();
    link.stop();
    expect(await held).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("turnOutcomeOf — the relay is not trusted", () => {
  const outcome = (over: Record<string, unknown>): RelayTurnOutcome =>
    turnOutcomeOf({ ...GRANT, ...over } as Parameters<typeof turnOutcomeOf>[0]);

  test("malformed URLs are dropped, never substituted; at most 4 kept", () => {
    const result = outcome({
      urls: ["https://evil", "stun:a", "javascript:x", "turn:b", "turns:c", "stun:d", "stun:e"],
    });
    expect(result).toEqual({
      ok: true,
      grant: {
        username: GRANT.username,
        credential: GRANT.credential,
        ttl: 600,
        urls: ["stun:a", "turn:b", "turns:c", "stun:d"],
      },
    });
    expect(outcome({ urls: ["http://x"] })).toEqual({ ok: false, reason: "unavailable" });
  });

  test("missing fields, ttl out of 60..3600, unknown status → unavailable", () => {
    expect(outcome({ credential: undefined })).toEqual({ ok: false, reason: "unavailable" });
    expect(outcome({ ttl: 59 })).toEqual({ ok: false, reason: "unavailable" });
    expect(outcome({ ttl: 3_601 })).toEqual({ ok: false, reason: "unavailable" });
    expect(outcome({ status: "newword" })).toEqual({ ok: false, reason: "unavailable" });
    expect(outcome({ status: "throttled" })).toEqual({ ok: false, reason: "throttled" });
  });
});
