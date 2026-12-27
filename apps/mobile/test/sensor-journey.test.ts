/**
 * THE CORE USER JOURNEY of S5 (docs/feat/mobile-sensors.md, Implementation —
 * S5, Tests): *the phone records a run → `serve` holds it → the model's
 * `sensor_read` answers from it.*
 *
 * At the real boundaries: a real daemon (`SessionHost` with a `SensorStore`,
 * the `/e2e` device route, THIS phone registered), the phone's real
 * `openComputer` over Noise (through `openSensorLink`), driven by the real
 * `sensor-recorder` with `FakeSensorPort` replaying a 3-minute HR + RR series
 * and a memory `OutboxFs`; then the real `sensor_read` tool over that store.
 *
 * Cross-cutting rules asserted: the device principal; NO ATTACHMENT (the main
 * link attaches a session, both links are suspended, the session's push
 * audience excludes the phone while sensor pushes keep landing — the
 * load-bearing property); persistence ownership (the daemon writes no sensor
 * file); forward-compat (a host without a store ⇒ `unsupported`, outbox kept).
 *
 * Mutations, each applied once and seen red (Execution — S5):
 * - take the hold on the MAIN link's gate instead of the sensor link's →
 *   "the load-bearing property";
 * - `resync` drops instead of re-sequencing → "the computer changes";
 * - drop persist-before-push and kill the phone after a send → "the phone
 *   killed after a send never reuses a seq";
 * - a recorder that never pushes (the pre-S5 state) → "the load-bearing property".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import { RemoteClient } from "@tentacle/client";
import { type ModelProvider, PermissionBroker } from "@tentacle/core";
import {
  Connection,
  DeviceAuthority,
  SensorStore,
  SessionHost,
  addDevice,
  deviceIdOf,
  loadOrCreateIdentity,
  removeDevices,
  startWsServer,
} from "@tentacle/daemon";
import type { SessionPushObserver } from "@tentacle/daemon";
import { DomainErrorCode, encodeBase64Url as encode } from "@tentacle/protocol";
import { ToolRegistry, createSensorTools } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { publicKeyOf } from "@tentacle/transport/noise";
import { bunPq } from "@tentacle/transport/pq-bun";
import { poll, until } from "../../../packages/client/test/support/fakes.ts";
import type { StoredComputer } from "../src/computers.ts";
import { type ComputerLink, type OpenComputerDeps, openComputer } from "../src/connection.ts";
import type { RNWebSocketCtor } from "../src/rn-websocket.ts";
import { openSensorLink } from "../src/sensor-link.ts";
import type { NativeBatch, SensorSnapshot } from "../src/sensor-native.ts";
import { createSensorOutboxStore, sensorOutboxPaths } from "../src/sensor-outbox-store.ts";
import { type SensorRecorder, createSensorRecorder } from "../src/sensor-recorder.ts";
import { FakeSensorPort, SNAPSHOT, STRAP, batches } from "./fake-sensor-port.ts";
import { memoryFs } from "./sensor-memory-fs.ts";
import {
  TEST_PHONE_PQ_ID,
  TEST_PQ_KEY,
  TEST_SIGNERS,
  computerPqIdFor,
} from "./support/phone-pq.ts";

const TEST_PROJECT = { key: "proj-0123456789ab", cwd: "/u/proj" };
const IOS_ORIGIN = "http://203.0.113.8:4001";
const key = (fill: number) => new Uint8Array(32).fill(fill);
const PHONE_KEY = key(7);
const SID = "22222222-2222-4222-8222-222222222222";

const env = {
  id: "e",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};
class Echo implements ModelProvider {
  readonly id = "echo";
  async *stream(): AsyncIterable<{ type: "text"; delta: string } | { type: "done" }> {
    yield { type: "text", delta: "ok" };
    yield { type: "done" };
  }
}

// ── Taps ─────────────────────────────────────────────────────────────────────
// Every frame a client sends, by the client that owns the peer: the plaintext
// side of the Noise channel, so "only these three methods" is a fact, not a hope.
const peerOwner = new WeakMap<object, object>();
const sent: { owner: object | undefined; method: string }[] = [];
type Proto = Record<string, (...args: unknown[]) => unknown>;
const clientProto = RemoteClient.prototype as unknown as Proto;
const peerProto = RpcPeer.prototype as unknown as Proto;
const origMakePeer = clientProto.makePeer;
const origRequest = peerProto.request;
const origNotify = peerProto.notify;
if (origMakePeer === undefined || origRequest === undefined || origNotify === undefined) {
  throw new Error("tap seams moved");
}
clientProto.makePeer = function (this: object, ...args: unknown[]) {
  const peer = origMakePeer.apply(this, args) as object;
  peerOwner.set(peer, this);
  return peer;
};
peerProto.request = function (this: object, ...args: unknown[]) {
  sent.push({ owner: peerOwner.get(this), method: String(args[0]) });
  return origRequest.apply(this, args);
};
peerProto.notify = function (this: object, ...args: unknown[]) {
  sent.push({ owner: peerOwner.get(this), method: String(args[0]) });
  return origNotify.apply(this, args);
};

/** RN's WebSocket shape with iOS's Origin; counts dials and keeps the sockets to kill. */
function trackedWebSocket() {
  const sockets: WebSocket[] = [];
  let dials = 0;
  const Ctor = class {
    readonly #ws: WebSocket;
    constructor(url: string, protocols?: string | string[], options?: unknown) {
      dials++;
      const { headers } = (options ?? {}) as { headers?: Record<string, string> };
      this.#ws = new WebSocket(url, {
        protocols,
        headers: { Origin: IOS_ORIGIN, ...headers },
      } as never);
      sockets.push(this.#ws);
    }
    addEventListener(type: string, listener: (event: unknown) => void): void {
      this.#ws.addEventListener(type, listener as never);
    }
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      this.#ws.removeEventListener(type, listener as never);
    }
    send(data: string): void {
      this.#ws.send(data);
    }
    close(code?: number, reason?: string): void {
      this.#ws.close(code, reason);
    }
  } as unknown as RNWebSocketCtor;
  return {
    Ctor,
    dials: () => dials,
    kill: () => sockets.at(-1)?.close(),
  };
}

// ── The daemon ───────────────────────────────────────────────────────────────

interface Daemon {
  readonly computer: StoredComputer;
  readonly host: SessionHost;
  readonly configDir: string;
  readonly deviceId: string;
  /** The store behind the host (swappable: a `serve` restart's fresh window). */
  store: SensorStore;
  /** Per session, the push audience at every attach/detach. */
  readonly audience: Map<string, { clients: number; devices: readonly string[] }>;
  stop(): void;
}

const daemons: Daemon[] = [];
afterEach(() => {
  for (const d of daemons.splice(0)) d.stop();
});

async function daemon(
  options: { readonly sensors?: boolean; readonly seed?: number } = {},
): Promise<Daemon> {
  const seed = options.seed ?? 9;
  const configDir = mkdtempSync(join(tmpdir(), "sensor-journey-"));
  const created = loadOrCreateIdentity(configDir, {
    name: "mac",
    now: 1_000,
    random: () => key(seed),
  });
  if (!created.ok) throw new Error(created.reason);
  const added = addDevice(configDir, {
    project: TEST_PROJECT,
    publicKey: publicKeyOf(PHONE_KEY),
    pqId: TEST_PHONE_PQ_ID,
    name: "iPhone",
    now: 2_000,
  });
  if (!added.ok) throw new Error(added.reason);
  const audience = new Map<string, { clients: number; devices: readonly string[] }>();
  const observer: SessionPushObserver = {
    onPushEvent(sessionId, event, attached) {
      if (event.type === "attachment") audience.set(sessionId, attached);
    },
  };
  const d: Daemon = {
    computer: undefined as never,
    host: undefined as never,
    configDir,
    deviceId: added.device.id,
    store: new SensorStore(),
    audience,
    stop: () => {},
  };
  // The host reads `sensors` per call: a proxy lets a test swap the window (restart).
  const proxy = new Proxy({} as SensorStore, {
    get: (_t, prop) => {
      const value = (d.store as unknown as Record<string | symbol, unknown>)[prop];
      return typeof value === "function" ? value.bind(d.store) : value;
    },
  });
  const host = new SessionHost({
    defaultCwd: tmpdir(),
    ...(options.sensors === false ? {} : { sensors: proxy }),
    push: { observer, storeDir: join(configDir, "push"), graceSeconds: 30, status: () => "on" },
    createAgent: () => ({
      agent: new Agent({ model: new Echo(), tools: new ToolRegistry(), env: env as never }),
      permissions: new PermissionBroker(),
    }),
  });
  const authority = new DeviceAuthority({ project: TEST_PROJECT, configDir, pollIntervalMs: 10 });
  const server = startWsServer({
    host: "127.0.0.1",
    port: 0,
    sessionHost: host,
    devices: { authority, pairingCheckMs: 20 },
    token: "journey-token",
  });
  Object.assign(d, {
    host,
    computer: {
      id: deviceIdOf(created.identity.publicKey),
      name: created.identity.name,
      computerKey: encode(created.identity.publicKey),
      addresses: [`${server.url}/e2e`],
      deviceName: "iPhone",
      pairedAt: 2_000,
      deviceKey: encode(PHONE_KEY),
      computerPqId: await computerPqIdFor(key(seed)),
      pqKey: TEST_PQ_KEY,
    } satisfies StoredComputer,
    stop: () => {
      server.stop();
      authority.stop();
      rmSync(configDir, { recursive: true, force: true });
    },
  });
  daemons.push(d);
  return d;
}

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const deps = (WebSocket: RNWebSocketCtor): Omit<OpenComputerDeps, "diagnosis"> => ({
  WebSocket,
  random,
  kem: bunPq,
  signers: TEST_SIGNERS,
});

// ── The phone ────────────────────────────────────────────────────────────────

const PAIRED: SensorSnapshot = {
  ...SNAPSHOT,
  background: true,
  paired: [
    {
      sensor: STRAP,
      driver: "hrs",
      name: "Strap",
      channels: ["hr", "rr"],
      link: { kind: "streaming", channels: ["hr", "rr"] },
    },
  ],
};

/** A 3-minute 1 Hz HR series + RR, as the native batcher emits it (10 s flushes). */
function run(startAt: number, seconds: number, from = 0): NativeBatch[] {
  const out: NativeBatch[] = [];
  for (let s = from; s < from + seconds; s += 10) {
    const n = Math.min(10, from + seconds - s);
    const dt = Array.from({ length: n }, (_, i) => i * 1_000);
    out.push({
      sensor: STRAP,
      channel: "hr",
      t0: startAt + s * 1_000,
      dt,
      v: dt.map((_, i) => hrAt(s + i)),
    });
    out.push({ sensor: STRAP, channel: "rr", t0: startAt + s * 1_000, dt, v: dt.map(() => 420) });
  }
  return out;
}
const hrAt = (s: number) => 140 + (s % 7);

interface Phone {
  readonly port: FakeSensorPort;
  readonly recorder: SensorRecorder;
  readonly ws: ReturnType<typeof trackedWebSocket>;
  /** The sensor link's clients, in dial order (the tap's owners). */
  readonly clients: object[];
  /** Hook: runs right after a push call is SENT (before its answer). */
  afterPushSent: (() => void) | null;
}

function phone(
  computers: Map<string, StoredComputer>,
  active = true,
  fs: ReturnType<typeof memoryFs> = memoryFs(),
): Phone {
  const port = new FakeSensorPort([], PAIRED);
  const ws = trackedWebSocket();
  const clients: object[] = [];
  const p: Phone = {
    port,
    ws,
    clients,
    afterPushSent: null,
    recorder: createSensorRecorder({
      port,
      store: createSensorOutboxStore(fs, "file:///doc", {
        afterWrite: (u) => port.protect(u, { createDirectory: false }).then(() => {}),
      }),
      dir: sensorOutboxPaths("file:///doc").dir,
      active,
      openLink: async (id, options) => {
        const computer = computers.get(id);
        if (computer === undefined) throw new Error("unknown computer");
        return openSensorLink(computer, deps(ws.Ctor), {
          ...options,
          open: async (c, d) => {
            const opened = await openComputer(c, d);
            clients.push(opened.client);
            const push = opened.client.sensorPush.bind(opened.client);
            opened.client.sensorPush = (params) => {
              const answer = push(params);
              const hook = p.afterPushSent;
              if (hook !== null) {
                p.afterPushSent = null;
                hook();
              }
              return answer;
            };
            return opened;
          },
        });
      },
    }),
  };
  return p;
}

const sensorMethods = (p: Phone) =>
  [
    ...new Set(
      sent.filter((f) => f.owner !== undefined && p.clients.includes(f.owner)).map((f) => f.method),
    ),
  ].sort();

const hwOf = (d: Daemon, channel = "hr"): number =>
  d.store.state(d.deviceId).acks.find((a) => a.sensor === STRAP && a.channel === channel)?.seq ??
  -1;

const heldValues = (d: Daemon, channel = "hr"): number[] =>
  d.store.batches(d.deviceId, STRAP, channel).flatMap((b) => [...b.batch.v]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

async function readHr(d: Daemon, minutes = 3): Promise<string> {
  const tool = createSensorTools(d.store).find((t) => t.name === "sensor_read");
  if (tool === undefined) throw new Error("no sensor_read");
  const out = await tool.execute({ channel: "hr", minutes } as never, {} as never);
  return String((out as { content: unknown }).content);
}

// ── The journey ──────────────────────────────────────────────────────────────

describe("S5 journey: the phone records a run → serve holds it → sensor_read answers", () => {
  test("the load-bearing property: no attachment while held, pushes keep landing, sensor_read answers", async () => {
    const d = await daemon();
    const before = files(d.configDir);
    const computers = new Map([[d.computer.id, d.computer]]);
    // 1. The phone's MAIN link attaches a session (the app's own stack). A
    //    background/foreground round trip makes it RE-attach through the
    //    ordinary attach path, which the push observer hears.
    const main: ComputerLink = await openComputer(d.computer, deps(trackedWebSocket().Ctor));
    // A first message creates the session (an open without one is lazy).
    for await (const _ of main.client.newSession(undefined, SID).send("start my run")) {
      // drain the turn
    }
    main.suspend();
    main.resume();
    await until(() => (d.audience.get(SID)?.devices ?? []).includes(d.deviceId), 5_000);
    expect(d.audience.get(SID)?.clients).toBe(1);

    // 2. Recording starts; the sensor link takes its hold.
    const p = phone(computers);
    await p.recorder.start();
    p.recorder.setTarget(d.computer.id);
    p.recorder.setRecording(true);
    const startAt = Date.now() - 180_000;
    p.port.push(batches(run(startAt, 90)));
    p.port.run();
    await until(() => hwOf(d) >= 8, 5_000);

    // 3. The app goes to the background: both links are suspended, as App does.
    main.suspend();
    const sensorDials = p.ws.dials();
    p.recorder.setActive(false);

    // 4. The session's audience: nobody attached, and NOT the phone.
    await until(() => (d.audience.get(SID)?.clients ?? -1) === 0, 5_000);
    expect(d.audience.get(SID)?.devices).not.toContain(d.deviceId);

    // 5. …while sensor pushes keep landing (the held socket survived).
    const hwAtSuspend = hwOf(d);
    p.port.push(batches(run(startAt, 90, 90)));
    p.port.run();
    p.recorder.setFast(true); // the background cadence would be 60 s
    await until(() => hwOf(d) > hwAtSuspend, 15_000);
    await until(() => heldValues(d).length === 180, 15_000);
    expect(d.audience.get(SID)?.clients).toBe(0);
    // …over the SAME socket: the background dialled nothing (Review — S5,
    // nit 4 — without it a gate that closes anyway, redialled at once, passes).
    expect(p.ws.dials()).toBe(sensorDials);

    // The model's read.
    const text = await readHr(d);
    const expected =
      Array.from({ length: 180 }, (_, s) => hrAt(s)).reduce((a, b) => a + b, 0) / 180;
    const avg = Number(/avg (\d+) bpm/.exec(text)?.[1]);
    expect(Math.abs(avg - expected)).toBeLessThanOrEqual(1);
    expect(text).toMatch(/coverage \d+ of \d+ s/);

    // Only these three methods ever left the sensor link.
    expect(sensorMethods(p)).toEqual(["initialize", "sensor/push", "sensor/state"]);
    // Persistence ownership: the daemon wrote no sensor file.
    // (The device route's own `devices/seen/<id>` marker is not sensor data:
    // every new file is checked for the strap id and a sample instead.)
    const added = files(d.configDir).filter((f) => !before.includes(f));
    for (const f of added) {
      const text = readFileSync(f, "utf8");
      expect(text).not.toContain(STRAP);
      expect(text).not.toContain("sensor");
    }
    expect(added.filter((f) => !f.startsWith(join(d.configDir, "devices")))).toEqual([]);

    await p.recorder.dispose();
    await main.close();
  }, 30_000);

  test("the device principal: a token connection's sensor/push is refused", async () => {
    const d = await daemon();
    const [a, b] = createChannelPair();
    new Connection(a, d.host);
    const client = new RemoteClient(b, new PermissionBroker());
    await client.initialize();
    const code = await client.sensorPush({ sentAt: 1, sources: [], batches: [] }).then(
      () => 0,
      (e: unknown) => (e as { code?: number }).code,
    );
    expect(code).toBe(DomainErrorCode.Unauthorized);
    client.close();
  });

  test("forward-compat: a host without a store ⇒ unsupported, and the outbox is kept", async () => {
    const d = await daemon({ sensors: false });
    const p = phone(new Map([[d.computer.id, d.computer]]));
    await p.recorder.start();
    p.recorder.setTarget(d.computer.id);
    p.recorder.setRecording(true);
    p.port.push(batches(run(Date.now() - 30_000, 30)));
    p.port.run();
    await until(() => p.recorder.view().phase === "unsupported", 5_000);
    expect(p.recorder.view().queued).toBe(6);
    await p.recorder.dispose();
  }, 15_000);

  test("killed mid-push ⇒ after the redial the daemon holds each sample exactly once", async () => {
    const d = await daemon();
    const p = phone(new Map([[d.computer.id, d.computer]]));
    await p.recorder.start();
    p.recorder.setTarget(d.computer.id);
    p.recorder.setRecording(true);
    p.afterPushSent = () => p.ws.kill();
    p.port.push(batches(run(Date.now() - 60_000, 60)));
    p.port.run();
    await until(() => heldValues(d).length >= 60 && p.recorder.view().queued === 0, 20_000);
    expect(heldValues(d)).toEqual(Array.from({ length: 60 }, (_, s) => hrAt(s)));
    const seqs = d.store.batches(d.deviceId, STRAP, "hr").map((b) => b.batch.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(p.ws.dials()).toBeGreaterThan(1);
    await p.recorder.dispose();
  }, 30_000);

  test("the phone killed after a send never reuses a seq: what comes next is held", async () => {
    // F-S5-3 + persist-before-push: a write that fails sends nothing, so a kill
    // and a reload of the older file cannot hand new data a seq the daemon holds.
    const d = await daemon();
    const computers = new Map([[d.computer.id, d.computer]]);
    const fs = memoryFs();
    const first = phone(computers, true, fs);
    await first.recorder.start();
    first.recorder.setTarget(d.computer.id);
    first.recorder.setRecording(true);
    // A file naming THIS target exists (the resync's write landed): the case
    // where a stale counter on disk would be trusted on the next launch.
    await until(() => fs.files.has(sensorOutboxPaths("file:///doc").state), 5_000);
    fs.failWrite = true;
    first.port.push(batches(run(Date.now() - 120_000, 30)));
    first.port.run();
    // Either a write was tried (and failed) or a push landed — whichever this
    // build does first; then what it sends meanwhile (polled, not slept).
    const writes = () => fs.ops.filter((o) => o.startsWith("write")).length;
    const landedWrites = writes();
    await until(() => writes() > landedWrites || heldValues(d).length > 0, 5_000);
    await poll(() => heldValues(d).length > 0, 300);
    await first.recorder.dispose(); // killed: no answer is ever applied
    fs.failWrite = false;
    const second = phone(computers, true, fs);
    await second.recorder.start();
    second.recorder.setTarget(d.computer.id);
    second.recorder.setRecording(true);
    second.port.push(batches(run(Date.now() - 60_000, 30, 100)));
    second.port.run();
    await until(
      () => second.recorder.view().queued === 0 && second.recorder.view().phase === "ok",
      10_000,
    );
    const held = heldValues(d);
    expect(held.slice(-30)).toEqual(Array.from({ length: 30 }, (_, s) => hrAt(100 + s)));
    await second.recorder.dispose();
  }, 30_000);

  test("a daemon restart (a fresh SensorStore) ⇒ the unacked tail is resent", async () => {
    const d = await daemon();
    const p = phone(new Map([[d.computer.id, d.computer]]));
    await p.recorder.start();
    p.recorder.setTarget(d.computer.id);
    p.recorder.setRecording(true);
    p.port.push(batches(run(Date.now() - 60_000, 30)));
    p.port.run();
    await until(() => heldValues(d).length === 30 && p.recorder.view().queued === 0, 10_000);
    // The restart: a fresh window, and the socket goes with it — while a push is in flight.
    p.afterPushSent = () => {
      d.store = new SensorStore();
      p.ws.kill();
    };
    p.port.push(batches(run(Date.now() - 60_000, 30, 30)));
    p.port.run();
    await until(() => heldValues(d).length === 30 && p.recorder.view().queued === 0, 20_000);
    expect(heldValues(d)).toEqual(Array.from({ length: 30 }, (_, s) => hrAt(30 + s)));
    await p.recorder.dispose();
  }, 30_000);

  test("the computer changes to a second daemon ⇒ the queue lands there, none lost (even above its hw)", async () => {
    const d1 = await daemon({ seed: 9 });
    const d2 = await daemon({ seed: 11 });
    // d2 already holds older data of this phone, at higher seqs (another run).
    d2.store.push(
      d2.deviceId,
      {
        sentAt: Date.now(),
        sources: [],
        batches: [
          { sensor: STRAP, channel: "hr", seq: 500, t0: Date.now() - 3_600_000, dt: [0], v: [60] },
        ],
      },
      Date.now(),
    );
    const p = phone(
      new Map([
        [d1.computer.id, d1.computer],
        [d2.computer.id, d2.computer],
      ]),
    );
    await p.recorder.start();
    p.recorder.setTarget(d1.computer.id);
    p.recorder.setRecording(true);
    const startAt = Date.now() - 60_000;
    p.port.push(batches(run(startAt, 20)));
    p.port.run();
    await until(() => heldValues(d1).length === 20 && p.recorder.view().queued === 0, 10_000);
    // d1 goes away; the rest of the run is queued, then the target changes.
    d1.stop();
    p.ws.kill();
    p.port.push(batches(run(startAt, 40, 20)));
    p.port.run();
    p.recorder.setTarget(d2.computer.id);
    await until(() => p.recorder.view().queued === 0, 20_000);
    expect(heldValues(d2).slice(1)).toEqual(Array.from({ length: 40 }, (_, s) => hrAt(20 + s)));
    expect(hwOf(d2)).toBeGreaterThan(500);
    await p.recorder.dispose();
  }, 30_000);

  test("revoked mid-run ⇒ phase revoked, and no dial after the first denied handshake", async () => {
    const d = await daemon();
    const p = phone(new Map([[d.computer.id, d.computer]]));
    await p.recorder.start();
    p.recorder.setTarget(d.computer.id);
    p.recorder.setRecording(true);
    p.port.push(batches(run(Date.now() - 30_000, 10)));
    p.port.run();
    await until(() => heldValues(d).length === 10, 10_000);
    const removed = removeDevices(d.configDir, [d.deviceId]);
    expect(removed.ok).toBe(true);
    await until(() => p.recorder.view().phase === "revoked", 15_000);
    const dials = p.ws.dials();
    p.port.push(batches(run(Date.now() - 20_000, 10, 10)));
    p.port.run();
    // A stray redial would show within this window (polled, never a fixed sleep).
    expect(await poll(() => p.ws.dials() > dials, 300)).toBe(false);
    expect(p.recorder.view().queued).toBeGreaterThan(0); // recording continues locally
    await p.recorder.dispose();
  }, 30_000);
});
