/**
 * `tentacle pair` with NO daemon running (docs/feat/pair-offline.md).
 *
 * The property this file is the proof of, in one sentence: the QR `pair` prints
 * in a folder with no daemon carries the RELAY address of that project's own
 * `relay.json`, the registry entry it writes under the project's store lock is
 * what a daemon started LATER accepts, and the only thing serving the handshake
 * in between is a `pairingOnly` responder — not a daemon's session path.
 *
 * The responder is injected (a spy) throughout, because what THIS level must pin
 * is `pair`'s decisions — the address, the lock, the teardown, the refusals —
 * around it. ONE test at the bottom runs the REAL responder against a real relay
 * instead: the teardown ORDER (the window, then the responder) lives only here,
 * and offline it stole the phone's answer (Review round 1, HIGH).
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { projectKey } from "@tentacle/agent";
import {
  DeviceAuthority as Authority,
  type DeviceAuthority,
  type PairingResponder,
  type PairingResponderOptions,
  acquireStoreLock,
  claimPairing,
  deviceIdOf,
  findPairing,
  loadOrCreateIdentity,
  readRegistry,
  writeDaemonRecord,
} from "@tentacle/daemon";
import {
  DEFAULT_RELAY_URL,
  PROTOCOL_VERSION,
  decodeBase64Url,
  encodeBase64Url,
  relayAddress,
} from "@tentacle/protocol";
import { type ByteCarrier, type CarrierFrame, RpcPeer, carrierFrameOf } from "@tentacle/transport";
import { noiseInitiator, systemRandom } from "@tentacle/transport/noise";
import { bunPq } from "@tentacle/transport/pq-bun";
import { relayIdOf } from "@tentacle/transport/relay-id";
import { startRelay } from "../../../apps/relay/src/server.ts";
import { PQ_CLAIM, TEST_PQ } from "../../daemon/test/support/pq.ts";
import type { InterfaceEntry } from "../src/pair-addresses.ts";
import { PAIR_POLL_MS, pairCommand } from "../src/pair.ts";
import { readRelaySecret } from "../src/relay-secret.ts";
import { createVoice } from "../src/say.ts";
import { relaySectionOf } from "../src/serve-relay.ts";
import { daemonStoreDir } from "../src/serve.ts";

const PROJECT_DIR = "/elsewhere/offline";
const PROJECT_KEY = projectKey(PROJECT_DIR);
const LAN: readonly InterfaceEntry[] = [
  { address: "203.0.113.8", family: "IPv4", internal: false },
];
const key32 = (fill: number): Uint8Array => new Uint8Array(32).fill(fill);

const dirs: string[] = [];
const newDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "pair-offline-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The spy: what `pair` asked for, and whether it stopped it. */
interface ResponderSpy {
  readonly factory: (options: PairingResponderOptions) => PairingResponder;
  readonly started: PairingResponderOptions[];
  stops(): number;
}

const spyResponder = (): ResponderSpy => {
  const started: PairingResponderOptions[] = [];
  let stops = 0;
  return {
    started,
    stops: () => stops,
    factory: (options) => {
      started.push(options);
      return {
        id: relayIdOf(options.secret),
        address: relayAddress(options.relayUrl, relayIdOf(options.secret)),
        isConnected: () => true,
        stop: async () => {
          stops += 1;
        },
      };
    },
  };
};

interface Run {
  readonly code: number;
  readonly out: readonly string[];
  readonly err: readonly string[];
  readonly payload: string;
  readonly addresses: readonly string[];
}

/** Run `pair` offline; `phone` acts on the payload during the first wait. */
async function runOffline(input: {
  readonly configDir: string;
  readonly responder: ResponderSpy;
  readonly storeDir?: string;
  readonly ask?: () => Promise<string>;
  readonly phone?: (payload: string) => void;
  readonly relay?: { readonly enabled?: boolean; readonly url?: string };
  readonly ttlMs?: number;
  readonly extraAddresses?: readonly string[];
  /** Runs INSIDE the window (the first wait): where the lock must already be held. */
  readonly duringWindow?: () => void;
}): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  let claimed = false;
  const code = await pairCommand({
    say: createVoice({ colour: false }),
    configDir: input.configDir,
    projectDir: PROJECT_DIR,
    interfaces: LAN,
    responder: input.responder.factory,
    ...(input.storeDir !== undefined ? { storeDir: input.storeDir } : {}),
    ...(input.relay !== undefined ? { relay: input.relay } : {}),
    ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
    ...(input.extraAddresses !== undefined ? { extraAddresses: input.extraAddresses } : {}),
    ...(input.ask !== undefined ? { ask: input.ask } : {}),
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    pollMs: PAIR_POLL_MS,
    // The only fake: waiting. The first call is the phone's moment, and the
    // window's (the lock is held for its whole duration).
    sleep: async () => {
      if (!claimed) {
        claimed = true;
        input.duringWindow?.();
        input.phone?.(out[0] ?? "");
      }
    },
  });
  const payload = out[0] ?? "";
  return {
    code,
    out,
    err,
    payload,
    addresses: [...payload.matchAll(/[?&]a=([^&]*)/g)].map((m) =>
      decodeURIComponent((m[1] ?? "").trim()),
    ),
  };
}

/** A phone claims the window the payload announced, exactly as the daemon does. */
const claimFromPayload = (
  configDir: string,
  payload: string,
  deviceKey: Uint8Array,
): (() => void) => {
  const code = /[?&]c=([A-Z0-9]{10})/.exec(payload)?.[1] ?? "";
  const session = findPairing(configDir, { code, project: PROJECT_KEY });
  if (session === undefined) throw new Error("no window to claim");
  const claimed = claimPairing(configDir, {
    ...PQ_CLAIM,
    sid: session.sid,
    project: PROJECT_KEY,
    deviceKey,
    name: "iPhone di Gabriel",
  });
  if (!claimed.ok) throw new Error(`the claim did not land: ${claimed.reason}`);
  return () => undefined;
};

const storeOf = (configDir: string): string =>
  daemonStoreDir({ configDir, cwd: resolve(PROJECT_DIR) });

const secretOf = (storeDir: string): Uint8Array => {
  const secret = readRelaySecret(storeDir);
  if (!secret.ok) throw new Error(secret.detail);
  return secret.secret;
};

describe("the offline happy path", () => {
  test("no daemon, relay on: the window pairs, and the entry is the project's", async () => {
    // RED before this feature: `pair` refused first thing with `noServeHint`
    // (exit 1), so nothing was ever opened, written or served.
    const configDir = newDir();
    const responder = spyResponder();
    const deviceKey = key32(7);
    const run = await runOffline({
      configDir,
      responder,
      ask: async () => "y",
      phone: (payload) => claimFromPayload(configDir, payload, deviceKey),
    });
    expect(run.out.join("")).toContain("Paired 'iPhone di Gabriel'");
    expect(run.code).toBe(0);
    // The registry entry names THIS project's key — the key a daemon started
    // later computes from its own `cwd` and admits the phone with.
    const registry = readRegistry(configDir);
    if (!registry.ok) throw new Error(registry.reason);
    const entry = registry.registry.devices.find((d) => d.name === "iPhone di Gabriel");
    expect(entry?.project?.key).toBe(PROJECT_KEY);
    expect(entry?.project?.cwd).toBe(resolve(PROJECT_DIR));
    // The payload's ONE address is the relay's, and it is the id the store's own
    // `relay.json` gives — never a guessed LAN one (OD2).
    const secret = secretOf(storeOf(configDir));
    expect(run.addresses).toEqual([relayAddress(DEFAULT_RELAY_URL, relayIdOf(secret))]);
    // The responder served the window with exactly that id and secret, and it
    // was stopped on the way out (a `pair` leaves no registration behind).
    expect(responder.started).toHaveLength(1);
    expect(responder.started[0]?.project.key).toBe(PROJECT_KEY);
    expect(relayIdOf(responder.started[0]?.secret ?? new Uint8Array())).toBe(relayIdOf(secret));
    expect(responder.stops()).toBe(1);
    // The store lock is free again: a daemon starting now takes it.
    acquireStoreLock(storeOf(configDir)).release();
  });

  test("a daemon started LATER accepts the phone, and reads the same relay id", async () => {
    // The second half of the load-bearing assumption (docs/feat/pair-offline.md
    // Implementation 1–2), through the real `DeviceAuthority` a `serve` builds.
    const configDir = newDir();
    const deviceKey = key32(8);
    const run = await runOffline({
      configDir,
      responder: spyResponder(),
      ask: async () => "y",
      phone: (payload) => claimFromPayload(configDir, payload, deviceKey),
    });
    expect(run.code).toBe(0);
    const authority: DeviceAuthority = new Authority({
      configDir,
      project: { key: PROJECT_KEY, cwd: resolve(PROJECT_DIR) },
    });
    try {
      const verdict = authority.authorize(deviceKey, PQ_CLAIM.devicePqId);
      expect(verdict === false ? false : verdict.kind).toBe("device");
      expect(verdict !== false && verdict.kind === "device" ? verdict.id : "").toBe(
        deviceIdOf(deviceKey),
      );
      // It dials the relay for this device — the window is gone, the entry is what
      // makes a daemon reachable afterwards.
      expect(authority.wantsReachability()).toBe(true);
    } finally {
      authority.stop();
    }
    // `relay.json` was created by `pair` and is REUSED, never re-minted: the
    // address the phone pinned is the address that daemon answers on.
    const again = readRelaySecret(storeOf(configDir));
    if (!again.ok) throw new Error(again.detail);
    expect(again.created).toBe(false);
  });
});

describe("the project's store lock", () => {
  test("a live holder refuses `pair`: no window, no relay.json", async () => {
    const configDir = newDir();
    const storeDir = storeOf(configDir);
    const held = acquireStoreLock(storeDir);
    try {
      const responder = spyResponder();
      const run = await runOffline({ configDir, responder, ask: async () => "y" });
      expect(run.code).toBe(1);
      // The lock's own message names the pid and the file.
      expect(run.err.join("")).toContain(".lock");
      expect(run.out).toEqual([]);
      expect(responder.started).toEqual([]);
      // Nothing written: no window, and no relay identity either.
      expect(pairingFiles(configDir)).toEqual([]);
      expect(existsSync(join(storeDir, "relay.json"))).toBe(false);
    } finally {
      held.release();
    }
  });

  test("during the window it IS held (mutation: release it before the prompt)", async () => {
    const configDir = newDir();
    const storeDir = storeOf(configDir);
    let refusal: string | undefined;
    const run = await runOffline({
      configDir,
      responder: spyResponder(),
      ask: async () => "y",
      phone: (payload) => claimFromPayload(configDir, payload, key32(9)),
      duringWindow: () => {
        try {
          acquireStoreLock(storeDir).release();
          refusal = "taken";
        } catch (error) {
          refusal = error instanceof Error ? error.message : String(error);
        }
      },
    });
    expect(run.code).toBe(0);
    expect(refusal).toContain(".lock");
    expect(refusal).not.toBe("taken");
  });
});

describe("refusals write nothing", () => {
  test("the relay is off: the start hint, no window, no relay.json, no responder", async () => {
    const configDir = newDir();
    const responder = spyResponder();
    const run = await runOffline({ configDir, responder, relay: { enabled: false } });
    expect(run.code).toBe(1);
    expect(run.err.join("")).toContain(
      `No \`tentacle daemon\` is running in ${resolve(PROJECT_DIR)} — start it there first`,
    );
    expect(pairingFiles(configDir)).toEqual([]);
    expect(existsSync(join(storeOf(configDir), "relay.json"))).toBe(false);
    expect(responder.started).toEqual([]);
    expect(run.out).toEqual([]);
  });

  test("a relay URL the secret may not travel over: refused, naming why, nothing written", async () => {
    const configDir = newDir();
    const run = await runOffline({
      configDir,
      responder: spyResponder(),
      relay: { url: "ws://relay.example.com" },
    });
    expect(run.code).toBe(1);
    expect(run.err.join("")).toContain("must be wss://");
    expect(pairingFiles(configDir)).toEqual([]);
    expect(existsSync(join(storeOf(configDir), "relay.json"))).toBe(false);
  });

  test("a relay.json of an unknown version is refused and left byte-for-byte", async () => {
    // AGENTS §7: an unknown on-disk version is never half-loaded, never rewritten.
    const configDir = newDir();
    const storeDir = storeOf(configDir);
    const path = join(storeDir, "relay.json");
    const body = `${JSON.stringify({ v: 2, secret: encodeBase64Url(key32(3)) }, null, 2)}\n`;
    mkdirSync(storeDir, { recursive: true });
    writeFileSync(path, body);
    const run = await runOffline({ configDir, responder: spyResponder() });
    expect(run.code).toBe(1);
    expect(run.err.join("")).toContain("version 2");
    expect(readFileSync(path, "utf8")).toBe(body);
    expect(pairingFiles(configDir)).toEqual([]);
  });
});

/**
 * The owner's decision (2026-12-15): inside a container `pair` behaves exactly
 * as on a PC — no refusal, no warning, the same `[y/N]` gate. The container is
 * faked with `KUBERNETES_SERVICE_HOST`, the only marker an unprivileged test can
 * set (OD3); `/.dockerenv` and `/run/.containerenv` are covered structurally,
 * because after the fix no code reads them.
 */
describe("inside a container, pair behaves as on a PC (owner 2026-12-15)", () => {
  /** Run `body` as a container would. An EMPTY value is "not a pod" (biome: no `delete`). */
  async function asContainer<T>(body: () => Promise<T>): Promise<T> {
    const previous = process.env.KUBERNETES_SERVICE_HOST;
    process.env.KUBERNETES_SERVICE_HOST = "10.0.0.1";
    try {
      return await body();
    } finally {
      process.env.KUBERNETES_SERVICE_HOST = previous === undefined ? "" : previous;
    }
  }

  test("the offline path pairs, and nothing says container or pod", async () => {
    const configDir = newDir();
    const responder = spyResponder();
    const run = await asContainer(() =>
      runOffline({
        configDir,
        responder,
        ask: async () => "y",
        phone: (payload) => claimFromPayload(configDir, payload, key32(21)),
      }),
    );
    expect(run.code).toBe(0);
    expect(run.out.join("")).toContain("Paired 'iPhone di Gabriel'");
    expect(existsSync(join(configDir, "devices"))).toBe(true);
    const registry = readRegistry(configDir);
    if (!registry.ok) throw new Error(registry.reason);
    const entry = registry.registry.devices.find((d) => d.name === "iPhone di Gabriel");
    expect(entry?.project?.key).toBe(PROJECT_KEY);
    expect(responder.started).toHaveLength(1);
    expect(responder.stops()).toBe(1);
    // The owner's "no warning at all": nothing says container or pod.
    expect([...run.out, ...run.err].join("")).not.toMatch(/\b(container|pod)\b/i);
  });

  test("the live path ends exactly as it does on a PC (same code, same stderr)", async () => {
    const live = async (configDir: string, fill: number) => {
      writeDaemonRecord(configDir, {
        pid: process.pid,
        host: "0.0.0.0",
        port: 4000,
        tls: false,
        cwd: PROJECT_DIR,
        startedAt: 1,
      });
      return runOffline({
        configDir,
        responder: spyResponder(),
        ask: async () => "y",
        phone: (payload) => claimFromPayload(configDir, payload, key32(fill)),
      });
    };
    const onPc = await live(newDir(), 22);
    const inContainer = await asContainer(() => live(newDir(), 23));
    expect(onPc.code).toBe(0);
    expect(inContainer.code).toBe(onPc.code);
    expect(inContainer.err).toEqual(onPc.err);
    expect(inContainer.out.join("")).toContain("Paired 'iPhone di Gabriel'");
  });

  test("the decline and the no-terminal refusal are unchanged inside a container", async () => {
    const declinedDir = newDir();
    const declined = await asContainer(() =>
      runOffline({
        configDir: declinedDir,
        responder: spyResponder(),
        ask: async () => "n",
        phone: (payload) => claimFromPayload(declinedDir, payload, key32(24)),
      }),
    );
    expect(declined.code).toBe(130);
    const declinedRegistry = readRegistry(declinedDir);
    if (!declinedRegistry.ok) throw new Error(declinedRegistry.reason);
    expect(declinedRegistry.registry.devices).toEqual([]);

    // No `ask` at all — a container without a TTY: a claim is never auto-accepted.
    const silentDir = newDir();
    const silent = await asContainer(() =>
      runOffline({
        configDir: silentDir,
        responder: spyResponder(),
        phone: (payload) => claimFromPayload(silentDir, payload, key32(25)),
      }),
    );
    expect(silent.code).toBe(1);
    expect(silent.err.join("")).toContain("no terminal to confirm it");
    const silentRegistry = readRegistry(silentDir);
    if (!silentRegistry.ok) throw new Error(silentRegistry.reason);
    expect(silentRegistry.registry.devices).toEqual([]);
  });
});

describe("what leaves the process", () => {
  test("the relay secret never appears in the output (only its id does)", async () => {
    const configDir = newDir();
    const run = await runOffline({
      configDir,
      responder: spyResponder(),
      ask: async () => "y",
      phone: (payload) => claimFromPayload(configDir, payload, key32(11)),
    });
    expect(run.code).toBe(0);
    const secret = secretOf(storeOf(configDir));
    const printed = [...run.out, ...run.err].join("");
    expect(printed).not.toContain(encodeBase64Url(secret));
    expect(printed).toContain(relayIdOf(secret));
  });

  test("a decline, an expiry and a thrown terminal all stop the responder and free the lock", async () => {
    // Three exits, one property (docs/feat/pair-offline.md test 9): nothing a
    // `pair` leaves behind may hold the project's store lock or a registration.
    const declined = newDir();
    const declinedSpy = spyResponder();
    const declinedRun = await runOffline({
      configDir: declined,
      responder: declinedSpy,
      ask: async () => "n",
      phone: (payload) => claimFromPayload(declined, payload, key32(12)),
    });
    expect(declinedRun.code).toBe(130);
    expect(declinedSpy.stops()).toBe(1);
    acquireStoreLock(storeOf(declined)).release();

    const expired = newDir();
    const expiredSpy = spyResponder();
    const expiredRun = await runOffline({
      configDir: expired,
      responder: expiredSpy,
      ask: async () => "y",
      ttlMs: 1,
    });
    expect(expiredRun.code).toBe(1);
    expect(expiredRun.err.join("")).toContain("Error · The code expired");
    expect(expiredSpy.stops()).toBe(1);
    acquireStoreLock(storeOf(expired)).release();

    const thrown = newDir();
    const thrownSpy = spyResponder();
    await expect(
      runOffline({
        configDir: thrown,
        responder: thrownSpy,
        // A terminal that dies mid-prompt: the window's wait rejects.
        ask: async () => {
          throw new Error("tty gone");
        },
        phone: (payload) => claimFromPayload(thrown, payload, key32(13)),
      }),
    ).rejects.toThrow("tty gone");
    expect(thrownSpy.stops()).toBe(1);
    acquireStoreLock(storeOf(thrown)).release();
  });
});

const pairingFiles = (configDir: string): string[] => {
  try {
    return readdirSync(join(configDir, "devices", "pairing")).sort();
  } catch {
    return [];
  }
};

/** Poll until `check` holds, or THROW (`AGENTS` §9: never a fixed sleep as sync). */
async function until(check: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A phone's carrier over a real socket at a relay address (E2E v2: binary frames). */
async function dialRelay(url: string): Promise<{ channel: ByteCarrier; close(): void }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    let onMessage: ((data: CarrierFrame) => void) | undefined;
    let onClose: (() => void) | undefined;
    ws.addEventListener("message", (event) => {
      const frame = carrierFrameOf(event.data);
      if (frame !== null) onMessage?.(frame);
    });
    ws.addEventListener("close", () => onClose?.());
    ws.addEventListener("error", () => reject(new Error(`phone socket error ${url}`)));
    ws.addEventListener("open", () =>
      resolve({
        close: () => ws.close(),
        channel: {
          send: (data) => ws.send(data),
          close: () => ws.close(),
          setOnMessage: (handler) => {
            onMessage = handler;
          },
          setOnClose: (handler) => {
            onClose = handler;
          },
        },
      }),
    );
  });
}

/** The phone's half of the QR: Noise against its `k=`, then `device/pair` on the wire. */
async function pairOverRelay(qr: string, deviceKey: Uint8Array): Promise<unknown> {
  const address = /[?&]a=([^&]*)/.exec(qr)?.[1];
  const key = /[?&]k=([^&]*)/.exec(qr)?.[1];
  const pq = /[?&]q=([^&]*)/.exec(qr)?.[1];
  const code = /[?&]c=([A-Z0-9]{10})/.exec(qr)?.[1];
  if (address === undefined || key === undefined || pq === undefined || code === undefined) {
    throw new Error("the QR is missing its address, key, fingerprint or code");
  }
  const remoteStatic = decodeBase64Url(key);
  const remotePqId = decodeBase64Url(pq);
  if (remoteStatic === undefined || remotePqId === undefined) {
    throw new Error("the QR's key or fingerprint does not decode");
  }
  const raw = await dialRelay(decodeURIComponent(address));
  try {
    const secure = await noiseInitiator(raw.channel, {
      ...TEST_PQ,
      remotePqId,
      kem: bunPq,
      staticKey: deviceKey,
      remoteStatic,
      random: systemRandom,
    });
    const peer = new RpcPeer(secure, {
      onRequest: async () => {
        throw new Error("the responder does not ask");
      },
      onNotification: () => {},
    });
    try {
      await peer.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "phone", version: "0" },
      });
      return await peer.request("device/pair", { perProject: true, code, name: "iPhone" });
    } finally {
      peer.close();
    }
  } finally {
    raw.close();
  }
}

/** The settled outcome, so a regression PRINTS the error instead of hanging. */
async function phonePairs(
  qr: string,
  deviceKey: Uint8Array,
): Promise<{ readonly ok: boolean; readonly value: unknown }> {
  try {
    return { ok: true, value: await pairOverRelay(qr, deviceKey) };
  } catch (error) {
    return { ok: false, value: String(error) };
  }
}

/**
 * The REAL responder, at `pair`'s own level. Everything above injects a spy,
 * because the address, the lock and the refusals are `pair`'s decisions — but
 * `pairCommand`'s `finally` also owns the TEARDOWN ORDER (the window, then the
 * responder), and offline this process IS the responder. Round 1 found the
 * consequence: `pair` printed "Paired" while the phone was told `connection
 * closed` in its poll window, and a phone builds its row only from the result,
 * so it saved nothing (docs/feat/pair-offline.md Review round 1, HIGH).
 */
describe("the REAL responder: `pair`'s teardown and the phone's answer", () => {
  test("the phone gets its result, not `connection closed`", async () => {
    const configDir = newDir();
    const relay = startRelay({ host: "127.0.0.1", port: 0, sweepMs: 10, onLog: () => {} });
    try {
      const out: string[] = [];
      const err: string[] = [];
      let phone: Promise<{ readonly ok: boolean; readonly value: unknown }> | undefined;
      const code = await pairCommand({
        say: createVoice({ colour: false }),
        configDir,
        projectDir: PROJECT_DIR,
        interfaces: LAN,
        relay: { url: relay.url },
        // NO `responder`: the real pairing-only one, exactly as in production.
        ask: async () => "y",
        out: (text) => out.push(text),
        err: (text) => err.push(text),
        pollMs: PAIR_POLL_MS,
        // The phone scans inside the window, and must NOT be awaited here: it is
        // `pair`'s own poll that sees the claim and answers it.
        sleep: async (ms) => {
          if (phone === undefined) {
            await until(() => relay.core.registeredCount > 0, "the responder to register");
            phone = phonePairs(out[0] ?? "", key32(7));
          }
          await Bun.sleep(Math.min(ms, 5));
        },
      });
      expect(code).toBe(0);
      expect(out.join("")).toContain("Paired 'iPhone'");
      const started = phone;
      if (started === undefined) throw new Error("the phone never dialled");
      const answered = await Promise.race([
        started,
        Bun.sleep(5_000).then(() => ({ ok: false, value: "no answer in 5s" })),
      ]);
      expect(answered).toEqual(expect.objectContaining({ ok: true }));
    } finally {
      relay.stop();
    }
  });
});
