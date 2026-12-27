/**
 * The sensor runtime (docs/feat/mobile-sensors.md, Implementation — S5,
 * Design 8): `FakeSensorPort`, a fake link over the REAL foreground gate and
 * the real `openSensorLink`, and a memory fs.
 *
 * Mutations, each applied once and seen red (Execution — S5):
 * - hold regardless of `background` → "background: false ⇒ never held";
 * - skip the release on stop → "stop ⇒ released ⇒ the next background closes the socket".
 */
import { describe, expect, test } from "bun:test";
import type { SensorPushParams, SensorPushResult, SensorStateResult } from "@tentacle/protocol";
import type { DuplexChannel } from "@tentacle/transport";
import { until } from "../../../packages/client/test/support/fakes.ts";
import type { ComputerLink } from "../src/connection.ts";
import { createForegroundGate } from "../src/foreground-gate.ts";
import { openSensorLink } from "../src/sensor-link.ts";
import type { SensorSnapshot } from "../src/sensor-native.ts";
import { createSensorOutboxStore, sensorOutboxPaths } from "../src/sensor-outbox-store.ts";
import { createSensorRecorder } from "../src/sensor-recorder.ts";
import { FakeSensorPort, SNAPSHOT, STRAP, batch, batches } from "./fake-sensor-port.ts";
import { memoryFs } from "./sensor-memory-fs.ts";

const ROOT = "file:///doc";
const PATHS = sensorOutboxPaths(ROOT);

const PAIRED: SensorSnapshot = {
  ...SNAPSHOT,
  paired: [
    {
      sensor: STRAP,
      driver: "hrs",
      name: "Strap",
      channels: ["hr"],
      link: { kind: "streaming", channels: ["hr"] },
    },
  ],
};

function channel(name: string, closed: string[]): DuplexChannel {
  return {
    send: () => {},
    sendBytes: () => {},
    close: () => {
      closed.push(name);
    },
    setOnMessage: () => {},
    setOnBytes: () => {},
    setOnClose: () => {},
  };
}

/** A daemon in memory: high-water per key, every pushed batch kept. */
class FakeDaemon {
  readonly hw = new Map<string, number>();
  readonly pushed: SensorPushParams[] = [];
  async state(): Promise<SensorStateResult> {
    return {
      acks: [...this.hw].map(([k, seq]) => {
        const [sensor = "", ch = ""] = k.split("|");
        return { sensor, channel: ch, seq };
      }),
    };
  }
  async push(p: SensorPushParams): Promise<SensorPushResult> {
    this.pushed.push(p);
    for (const b of p.batches) {
      const k = `${b.sensor}|${b.channel}`;
      this.hw.set(k, Math.max(this.hw.get(k) ?? -1, b.seq));
    }
    return { acks: (await this.state()).acks, rejected: [] };
  }
}

function harness(snapshot: SensorSnapshot = PAIRED, active = true, lockedLoads = 0) {
  const port = new FakeSensorPort([], snapshot);
  const fs = memoryFs();
  const real = createSensorOutboxStore(fs, ROOT, {
    afterWrite: async (path) => {
      await port.protect(path);
    },
  });
  let locked = lockedLoads;
  const loads = { count: 0 };
  // Before the first unlock: the first `lockedLoads` reads are refused.
  const store: typeof real = {
    ...real,
    load: async () => {
      loads.count++;
      if (locked > 0) {
        locked--;
        return { kind: "storage-locked" };
      }
      return real.load();
    },
  };
  const events: string[] = [];
  const log: string[] = [];
  const closed: string[] = [];
  const daemon = new FakeDaemon();
  let dials = 0;
  const recorder = createSensorRecorder({
    port,
    store,
    dir: PATHS.dir,
    active,
    loadRetryMs: 5,
    log: (event, fields) => events.push(`${event} ${JSON.stringify(fields ?? {})}`),
    openLink: (id, options) =>
      openSensorLink({} as never, {} as never, {
        ...options,
        open: async () => {
          const gate = createForegroundGate(async () => channel(`c${dials++}`, closed));
          await gate.dial();
          log.push(`open ${id}`);
          const link = {
            client: {
              sensorState: () => daemon.state(),
              sensorPush: (p: SensorPushParams) => daemon.push(p),
            },
            onStatus: () => () => {},
            holdWhile: () => {
              log.push("hold");
              const r = gate.holdWhile();
              return () => {
                log.push("release");
                r();
              };
            },
            suspend: () => {
              log.push("suspend");
              gate.suspend();
            },
            resume: () => {
              log.push("resume");
              gate.resume();
            },
            close: async () => {
              log.push(`close ${id}`);
            },
          };
          return link as unknown as ComputerLink;
        },
      }),
  });
  return { port, fs, recorder, log, events, loads, closed, daemon, dials: () => dials };
}

describe("sensor recorder", () => {
  test("recording on with background: true ⇒ holdWhile taken", async () => {
    const h = harness();
    await h.recorder.start();
    h.recorder.setTarget("computer-a");
    h.recorder.setRecording(true);
    await until(() => h.log.includes("hold"));
    expect(h.port.calls).toContainEqual({ kind: "setRecording", on: true });
  });

  test("stop ⇒ released ⇒ the next background closes the socket (F-S5-16)", async () => {
    const h = harness();
    await h.recorder.start();
    h.recorder.setTarget("computer-a");
    h.recorder.setRecording(true);
    await until(() => h.log.includes("hold"));
    h.recorder.setActive(false);
    expect(h.closed).toEqual([]); // held: the socket survives the background
    h.recorder.setRecording(false);
    expect(h.log).toContain("release");
    expect(h.closed).toEqual(["c0"]); // suspended with no hold: closed
  });

  test("stop in the foreground, then background ⇒ the socket closes", async () => {
    const h = harness();
    await h.recorder.start();
    h.recorder.setTarget("computer-a");
    h.recorder.setRecording(true);
    await until(() => h.log.includes("hold"));
    h.recorder.setRecording(false);
    h.recorder.setActive(false);
    expect(h.closed).toEqual(["c0"]);
  });

  test("background: false (a bundle without bluetooth-central) ⇒ never held", async () => {
    const h = harness({ ...PAIRED, background: false });
    await h.recorder.start();
    h.recorder.setTarget("computer-a");
    h.recorder.setRecording(true);
    await until(() => h.log.includes("open computer-a"));
    h.recorder.setActive(false);
    expect(h.log).not.toContain("hold");
    expect(h.closed).toEqual(["c0"]); // suspended like any link
  });

  test("a target change releases the hold BEFORE closing the old link", async () => {
    const h = harness();
    await h.recorder.start();
    h.recorder.setTarget("computer-a");
    h.recorder.setRecording(true);
    await until(() => h.log.includes("hold"));
    h.recorder.setTarget("computer-b");
    const release = h.log.indexOf("release");
    const close = h.log.indexOf("close computer-a");
    expect(release).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(release);
    await until(() => h.log.includes("open computer-b"));
  });

  test("no target ⇒ no-target, and the outbox still records", async () => {
    const h = harness();
    await h.recorder.start();
    h.recorder.setRecording(true);
    h.port.push(batches([batch()]));
    h.port.run();
    expect(h.recorder.view().phase).toBe("no-target");
    expect(h.recorder.view().queued).toBe(1);
    expect(h.log).toEqual([]); // no link at all
  });

  test("protect runs on the directory at start and after each landed write", async () => {
    const h = harness();
    await h.recorder.start();
    expect(h.port.calls[0]).toEqual({ kind: "protect", uri: PATHS.dir });
    h.recorder.setTarget("computer-a");
    h.recorder.setRecording(true);
    h.port.push(batches([batch()]));
    h.port.run();
    await until(() => h.daemon.pushed.length > 0);
    expect(h.port.calls).toContainEqual({ kind: "protect", uri: PATHS.state });
    expect(h.fs.files.has(PATHS.state)).toBe(true);
    // Persist before push: the pushed seq was on disk first.
    expect(h.daemon.pushed[0]?.batches.map((b) => b.seq)).toEqual([0]);
    expect(h.daemon.pushed[0]?.sources.map((s) => s.sensor)).toEqual([STRAP]);
  });

  test("a background open with a hold dials once and keeps its first socket", async () => {
    const h = harness(PAIRED, false);
    await h.recorder.start();
    h.recorder.setTarget("computer-a");
    h.recorder.setRecording(true);
    await until(() => h.log.includes("suspend"));
    expect(h.log.slice(0, 3)).toEqual(["open computer-a", "hold", "suspend"]);
    expect(h.dials()).toBe(1);
    expect(h.closed).toEqual([]);
  });

  // Review — S5, finding 2: recording starts on a link that is ALREADY open
  // (the idle window), so only `reconcile` can take the hold.
  test("recording restarted on the open idle link ⇒ held again, and the socket survives the background", async () => {
    const h = harness();
    await h.recorder.start();
    h.recorder.setTarget("computer-a");
    h.recorder.setRecording(true);
    await until(() => h.log.includes("hold"));
    h.recorder.setRecording(false);
    expect(h.log.filter((l) => l === "release")).toHaveLength(1);
    expect(h.closed).toEqual([]); // foreground, idle window: the link stays
    h.recorder.setRecording(true);
    expect(h.log.filter((l) => l === "hold")).toHaveLength(2);
    expect(h.log.filter((l) => l.startsWith("open "))).toHaveLength(1); // the same link
    h.recorder.setActive(false);
    expect(h.closed).toEqual([]);
  });

  // Review — S5, finding 3: a BLE relaunch after a reboot, before the first
  // unlock, and the app is never opened — no `setActive(true)` ever comes.
  test("a storage-locked load is retried in the background until it lands, then the queue uploads", async () => {
    const h = harness(PAIRED, false, 3);
    await h.recorder.start();
    h.recorder.setTarget("computer-a");
    h.recorder.setRecording(true);
    h.port.push(batches([batch()]));
    h.port.run();
    expect(h.recorder.state().uploader.persistence).toBe("loading");
    await until(() => h.daemon.pushed.length > 0);
    expect(h.loads.count).toBe(4);
    expect(h.recorder.state().uploader.persistence).toBe("durable");
    expect(h.daemon.pushed[0]?.batches.map((b) => b.seq)).toEqual([0]);
    // Logged once for the locked spell, then the landed load names the tries.
    expect(h.events.filter((e) => e.startsWith("load ")).length).toBe(2);
    expect(h.events.some((e) => e.includes('"lockedTries":3'))).toBe(true);
  });

  test("dispose releases the hold", async () => {
    const h = harness();
    await h.recorder.start();
    h.recorder.setTarget("computer-a");
    h.recorder.setRecording(true);
    await until(() => h.log.includes("hold"));
    await h.recorder.dispose();
    expect(h.log).toContain("release");
  });
});
