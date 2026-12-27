/**
 * The sensor outbox on disk (docs/feat/mobile-sensors.md, Implementation — S5,
 * Design 5), over a memory `OutboxFs`.
 *
 * Mutations, each applied once and seen red (Execution — S5):
 * - treat a read error as an empty file → "a read error is storage-locked";
 * - write a refused file anyway → "unknown version ⇒ refused, byte-identical";
 * - keep an invalid entry → "an invalid entry is dropped, counted, with a gap".
 */
import { describe, expect, test } from "bun:test";
import { append, emptyOutbox, outboxKey, resync } from "@tentacle/core";
import {
  createSensorOutboxStore,
  sensorOutboxPaths,
  serializeSensorOutbox,
} from "../src/sensor-outbox-store.ts";
import { emptyUploader, stepUploader } from "../src/sensor-uploader.ts";
import { memoryFs } from "./sensor-memory-fs.ts";

const ROOT = "file:///doc";
const P = sensorOutboxPaths(ROOT);
const SENSOR = "hrs:00000000-0000-4000-8000-000000000001";
const hr = (t0: number) => ({ sensor: SENSOR, channel: "hr", t0, dt: [0], v: [140] });

const sample = () => {
  let o = append(emptyOutbox(), hr(1_000), 5).state;
  o = append(o, hr(2_000), 6).state;
  return resync(o, [], "computer-a");
};

describe("sensor outbox store", () => {
  test("round trip through tmp + rename, target included", async () => {
    const fs = memoryFs();
    const store = createSensorOutboxStore(fs, ROOT);
    expect((await store.load()).kind).toBe("absent");
    expect(await store.save(sample())).toBe(true);
    expect(fs.ops.filter((o) => !o.startsWith("read"))).toEqual([
      `write ${P.state}.tmp`,
      `rename ${P.state}.tmp ${P.state}`,
    ]);
    const again = await createSensorOutboxStore(fs, ROOT).load();
    expect(again.kind).toBe("loaded");
    if (again.kind !== "loaded") return;
    expect(again.outbox).toEqual(sample());
    expect(again.outbox.target).toBe("computer-a");
  });

  // Review — S5 (second reviewer), finding 5: the native replace is remove
  // then move. Killed between them, only the complete tmp is left.
  test("killed between the replace's remove and move ⇒ the tmp is recovered, nothing lost", async () => {
    const fs = memoryFs({ [`${P.state}.tmp`]: serializeSensorOutbox(sample()) });
    const loaded = await createSensorOutboxStore(fs, ROOT).load();
    expect(loaded.kind).toBe("loaded");
    if (loaded.kind !== "loaded") return;
    expect(loaded.recovered).toBe(true);
    expect(loaded.outbox).toEqual(sample());
    // The interrupted replace is finished: the state file is back.
    expect(fs.files.get(P.state)).toBe(serializeSensorOutbox(sample()));
    expect(fs.files.has(`${P.state}.tmp`)).toBe(false);
  });

  test("a tmp from a newer build, with no state file ⇒ refused, and left byte-identical", async () => {
    const text = JSON.stringify({ schemaVersion: 99, outbox: {} });
    const fs = memoryFs({ [`${P.state}.tmp`]: text });
    const store = createSensorOutboxStore(fs, ROOT);
    expect((await store.load()).kind).toBe("refused");
    expect(await store.save(sample())).toBe(false);
    expect(fs.files.get(`${P.state}.tmp`)).toBe(text);
  });

  test("a cut first write (an unparsable tmp, no state file) ⇒ absent", async () => {
    const fs = memoryFs({ [`${P.state}.tmp`]: '{"schemaVersion":1,"outb' });
    expect((await createSensorOutboxStore(fs, ROOT).load()).kind).toBe("absent");
  });

  test("a failed write answers false (not-saved) and leaves the previous file", async () => {
    const fs = memoryFs();
    const store = createSensorOutboxStore(fs, ROOT);
    await store.save(sample());
    const before = fs.files.get(P.state) ?? "missing";
    fs.failRename = true;
    expect(await store.save(emptyOutbox())).toBe(false);
    expect(fs.files.get(P.state)).toBe(before);
  });

  test("unknown version ⇒ refused (memory), and the file stays byte-identical", async () => {
    const text = JSON.stringify({ schemaVersion: 99, outbox: { future: true } });
    const fs = memoryFs({ [P.state]: text });
    const store = createSensorOutboxStore(fs, ROOT);
    const loaded = await store.load();
    expect(loaded.kind).toBe("refused");
    expect(loaded.kind === "refused" && loaded.persistence).toBe("memory");
    expect(await store.save(sample())).toBe(false);
    expect(fs.files.get(P.state)).toBe(text);
  });

  test("a refused file stays byte-identical across a whole memory-mode session that pushed", async () => {
    const text = JSON.stringify({ schemaVersion: 2, outbox: {} });
    const fs = memoryFs({ [P.state]: text });
    const store = createSensorOutboxStore(fs, ROOT);
    const loaded = await store.load();
    if (loaded.kind !== "refused") throw new Error(loaded.kind);
    let u = emptyUploader("computer-a");
    const pushes: number[] = [];
    const run = async (event: Parameters<typeof stepUploader>[1], now: number) => {
      const r = stepUploader(u, event, now);
      u = r.state;
      for (const c of r.commands) {
        if (c.type === "persist") await store.save(c.outbox);
        if (c.type === "push") pushes.push(c.params.batches.length);
      }
    };
    await run({ type: "loaded", outbox: loaded.outbox, persistence: loaded.persistence }, 0);
    await run({ type: "appended", inputs: [hr(1_000)] }, 0);
    await run({ type: "linkUp" }, 0);
    await run({ type: "stateOk", gen: u.gen, acks: [] }, 0);
    expect(pushes).toEqual([1]);
    expect(fs.files.get(P.state)).toBe(text);
    expect(fs.ops.some((o) => o.startsWith("write"))).toBe(false);
  });

  test("corrupt ⇒ set aside, then a fresh durable file", async () => {
    const fs = memoryFs({ [P.state]: "{not json" });
    const store = createSensorOutboxStore(fs, ROOT, { now: () => 42 });
    const loaded = await store.load();
    expect(loaded.kind).toBe("corrupt");
    expect(loaded.kind === "corrupt" && loaded.persistence).toBe("durable");
    expect(fs.files.get(`${P.state}.corrupt-42`)).toBe("{not json");
    expect(await store.save(sample())).toBe(true);
    expect(fs.files.get(P.state)).toBe(serializeSensorOutbox(sample()));
  });

  test("a corrupt file that cannot be moved is left alone (memory)", async () => {
    const fs = memoryFs({ [P.state]: "{not json" });
    fs.failRename = true;
    const store = createSensorOutboxStore(fs, ROOT);
    const loaded = await store.load();
    expect(loaded.kind === "corrupt" && loaded.persistence).toBe("memory");
    fs.failRename = false;
    expect(await store.save(sample())).toBe(false);
    expect(fs.files.get(P.state)).toBe("{not json");
  });

  test("an invalid entry is dropped, counted, and its key gets a gap", async () => {
    const good = sample();
    const bad = {
      ...good,
      entries: [
        good.entries[0],
        { batch: { ...good.entries[1]?.batch, hz: 1 }, addedAt: 6 }, // both hz and dt
      ],
    };
    const fs = memoryFs({ [P.state]: JSON.stringify({ schemaVersion: 1, outbox: bad }) });
    const loaded = await createSensorOutboxStore(fs, ROOT).load();
    expect(loaded.kind).toBe("loaded");
    if (loaded.kind !== "loaded") return;
    expect(loaded.invalid).toBe(1);
    expect(loaded.outbox.entries).toHaveLength(1);
    expect(loaded.outbox.pendingGap[outboxKey(SENSOR, "hr")]).toBe(true);
    expect(loaded.outbox.nextSeq).toEqual(good.nextSeq); // the counter still covers it
  });

  test("a read error is storage-locked, never an empty state that gets written", async () => {
    const text = serializeSensorOutbox(sample());
    const fs = memoryFs({ [P.state]: text });
    fs.failRead = true;
    const store = createSensorOutboxStore(fs, ROOT);
    expect((await store.load()).kind).toBe("storage-locked");
    expect(fs.files.get(P.state)).toBe(text);
    fs.failRead = false;
    const later = await store.load();
    expect(later.kind).toBe("loaded");
  });

  test("afterWrite runs after each landed rename (the native protect)", async () => {
    const fs = memoryFs();
    const protectedPaths: string[] = [];
    const store = createSensorOutboxStore(fs, ROOT, {
      afterWrite: async (path) => {
        protectedPaths.push(path);
      },
    });
    await store.save(sample());
    fs.failWrite = true;
    await store.save(sample());
    expect(protectedPaths).toEqual([P.state]);
  });
});
