/**
 * The `sensors` tools (docs/feat/mobile-sensors-tools.md T2/T3): a fake reader,
 * an injected clock, no daemon, no RPC. A tool answer is a compact summary, so
 * the assertions are on its lines and on the absence of raw arrays.
 */
import { describe, expect, test } from "bun:test";
import type {
  SensorChannelView,
  SensorReader,
  SensorSourceView,
  SensorStoredBatch,
} from "@tentacle/core";

/** The wire batch, as the reader hands it (tools has no runtime protocol dependency). */
type SensorBatch = SensorStoredBatch["batch"];
import {
  ECG_NOT_YET,
  NO_SENSOR_DATA,
  SENSOR_READ_TOOL_NAME,
  SENSOR_STATUS_TOOL_NAME,
  SENSOR_TOOL_NAMES,
  createSensorTools,
  sensorsNoticeText,
} from "../src/sensors.ts";

const S = "polar:H10";
const NOW = 1_000_000;

const batch = (
  sensor: string,
  channel: string,
  t0: number,
  values: readonly number[],
  over: Partial<SensorBatch> = {},
): SensorStoredBatch => {
  const b: SensorBatch = { sensor, channel, seq: 0, t0, hz: 1, v: [...values], ...over };
  return { batch: b, endAt: t0 + (values.length - 1) * 1_000, gapBefore: false };
};

const channelView = (
  channel: string,
  lastSampleAt: number | undefined,
  over: Partial<SensorChannelView> = {},
): SensorChannelView => ({
  channel,
  highWater: 0,
  batches: lastSampleAt === undefined ? 0 : 1,
  values: 0,
  lastSampleAt,
  droppedValues: 0,
  rejectedCount: 0,
  evictedByCap: 0,
  ...over,
});

const source = (
  over: Partial<SensorSourceView> = {},
  channels: readonly SensorChannelView[] = [channelView("hr", NOW - 12_000)],
): SensorSourceView => ({
  deviceId: "device-one",
  sensor: S,
  info: { sensor: S, driver: "polar", name: "H10", channels: ["hr", "contact", "battery"] },
  skewMs: 0,
  offsetMs: 0,
  channels,
  ...over,
});

function readerOf(
  sources: readonly SensorSourceView[],
  batches: readonly SensorStoredBatch[],
): SensorReader {
  return {
    hasSources: () => sources.length > 0,
    sources: () => sources,
    batches: (deviceId, sensor, channel) =>
      batches.filter(
        (b) =>
          sensor === b.batch.sensor && channel === b.batch.channel && deviceId === "device-one",
      ),
  };
}

const tool = (reader: SensorReader, name: string, notice?: () => string | undefined) => {
  const found = createSensorTools(reader, () => NOW, notice).find((t) => t.name === name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  return found;
};

const run = async (t: ReturnType<typeof tool>, input: unknown): Promise<string> => {
  const result = await t.execute(input, {} as never);
  return result.content;
};

describe("registration and offering (T5/F3)", () => {
  test("both names exist, read-only, and are offered only once a source was seen", async () => {
    const empty = readerOf([], []);
    expect(createSensorTools(empty, () => NOW).map((t) => t.name)).toEqual([...SENSOR_TOOL_NAMES]);
    for (const t of createSensorTools(empty, () => NOW)) {
      expect(t.permission).toBe("none");
      expect(t.offered?.()).toBe(false);
    }
    const seen = readerOf([source()], []);
    for (const t of createSensorTools(seen, () => NOW)) expect(t.offered?.()).toBe(true);
  });

  test("the injected notice reaches both tools; absent means none", () => {
    const reader = readerOf([source()], []);
    expect(createSensorTools(reader).every((t) => t.offerNotice === undefined)).toBe(true);
    const notified = createSensorTools(
      reader,
      () => NOW,
      () => "notice",
    );
    expect(notified.every((t) => t.offerNotice?.() === "notice")).toBe(true);
  });
});

describe("sensor_status (T3/F14)", () => {
  test("one block per source: name, driver, phone, age, span, contact, battery, counters", async () => {
    const batches = [
      batch(S, "hr", NOW - 72_000, [80, 90, 100]),
      batch(S, "contact", NOW - 15_000, [0, 1]),
      batch(S, "battery", NOW - 15_000, [80]),
    ];
    const reader = readerOf(
      [
        source({ skewMs: 2_400 }, [
          channelView("hr", NOW - 12_000, { droppedValues: 3, rejectedCount: 2 }),
          channelView("contact", NOW - 14_000),
          channelView("battery", NOW - 14_000, { evictedByCap: 5 }),
        ]),
      ],
      batches,
    );
    const text = await run(tool(reader, SENSOR_STATUS_TOOL_NAME), {});
    expect(text).toContain("H10 · polar · phone ce-one");
    expect(text).toContain("phone clock off by 2 s");
    expect(text).toContain("hr · 12 s ago · 2 s held");
    expect(text).toContain("skin contact: yes");
    expect(text).toContain("battery 80 %");
    expect(text).toContain("2 rejected batches");
    expect(text).toContain("3 out-of-range values");
    expect(text).toContain("older data dropped: memory cap (5 values)");
  });

  test("no source is an explicit line, not an empty answer", async () => {
    expect(await run(tool(readerOf([], []), SENSOR_STATUS_TOOL_NAME), {})).toBe(NO_SENSOR_DATA);
    expect(NO_SENSOR_DATA).toContain("Settings → Sensors");
  });
});

describe("sensor_read (T1/T2)", () => {
  const hrBatches = [
    batch(S, "hr", NOW - 30_000, [120, 130, 140, 150, 300]),
    batch(S, "contact", NOW - 30_000, [1, 1, 1, 1, 1]),
  ];
  const hrSource = source(
    {
      info: { sensor: S, driver: "polar", name: "H10", channels: ["hr", "rr", "acc"], maxHr: 200 },
    },
    [
      channelView("hr", NOW - 26_000),
      channelView("rr", NOW - 26_000),
      channelView("acc", NOW - 26_000),
    ],
  );

  test("heart rate: avg/min/max, zones from maxHr, coverage, dropped values", async () => {
    const reader = readerOf([hrSource], hrBatches);
    const text = await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "hr" });
    expect(text).toContain("H10 (phone ce-one) · hr · last 5 min");
    expect(text).toContain("avg 135 bpm · min 120 · max 150");
    expect(text).toContain("coverage 4 of 300 s");
    expect(text).toContain("zones: z1 0 s · z2 2 s · z3 2 s");
    expect(text).toContain("1 out-of-range values dropped");
    // Never the raw array.
    expect(text).not.toContain("120,130");
  });

  test("no maxHr says where to set it (never an invented zone)", async () => {
    const reader = readerOf(
      [source({}, [channelView("hr", NOW - 26_000)])],
      [batch(S, "hr", NOW - 30_000, [100, 100])],
    );
    expect(await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "hr" })).toContain(
      "zones: set your max HR in the app",
    );
  });

  test("HR with contact = 0 is excluded and counted (F13)", async () => {
    const reader = readerOf(
      [hrSource],
      [batch(S, "hr", NOW - 3_000, [60, 70, 180]), batch(S, "contact", NOW - 3_000, [1, 1, 0])],
    );
    const text = await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "hr" });
    expect(text).toContain("avg 65 bpm");
    expect(text).toContain("1 s no skin contact");
  });

  test("the default source is the most recently active one holding the channel, and is named; sensor= picks another (F15)", async () => {
    const old = source(
      {
        sensor: "garmin:1",
        info: { sensor: "garmin:1", driver: "garmin", name: "Strap", channels: ["hr"] },
      },
      [channelView("hr", NOW - 60_000)],
    );
    const reader = readerOf(
      [old, hrSource],
      [...hrBatches, batch("garmin:1", "hr", NOW - 60_000, [99])],
    );
    expect(await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "hr" })).toContain(
      "H10 (phone",
    );
    expect(
      await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "hr", sensor: "garmin:1" }),
    ).toContain("Strap (phone");
  });

  test("rr without 10 accepted beats says 'not enough beats'; with enough reports RMSSD/SDNN", async () => {
    const short = readerOf(
      [source({}, [channelView("rr", NOW - 2_000)])],
      [batch(S, "rr", NOW - 3_000, [800, 810])],
    );
    expect(await run(tool(short, SENSOR_READ_TOOL_NAME), { channel: "rr" })).toContain(
      "Not enough beats",
    );
    const beats = Array.from({ length: 10 }, () => 800);
    const long = readerOf(
      [source({}, [channelView("rr", NOW - 2_000)])],
      [batch(S, "rr", NOW - 10_000, beats)],
    );
    const text = await run(tool(long, SENSOR_READ_TOOL_NAME), { channel: "rr" });
    expect(text).toContain("HRV: RMSSD 0 ms · SDNN 0 ms");
    expect(text).toContain("beats 10");
  });

  test("movement is a mean deviation from 1 g", async () => {
    const reader = readerOf(
      [source({}, [channelView("acc", NOW - 1_000)])],
      [batch(S, "acc", NOW - 3_000, [1_000, 1_200, 900])],
    );
    expect(await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "acc" })).toContain(
      "mean 100 mG from 1 g",
    );
  });

  test("an unknown channel is summarised and labelled, never refused (F17)", async () => {
    const reader = readerOf(
      [source({}, [channelView("spo2", NOW - 1_000)])],
      [batch(S, "spo2", NOW - 2_000, [97, 99])],
    );
    const text = await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "spo2" });
    expect(text).toContain("(unknown channel)");
    expect(text).toContain("n 2 · min 97 · max 99");
  });

  test("a stopped source says «no data since», as a normal result, never isError (F6/F16)", async () => {
    // NOW − 1 h → 23:16:40 UTC on 1969-12-31 (phone time).
    const reader = readerOf(
      [source({}, [channelView("hr", NOW - 3_600_000)])],
      [batch(S, "hr", NOW - 3_600_000, [120])],
    );
    const result = await tool(reader, SENSOR_READ_TOOL_NAME).execute(
      { channel: "hr" },
      {} as never,
    );
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("coverage 0 of 300 s");
    expect(result.content).toContain("No data since 23:16:40 UTC (phone time).");
  });

  test("a window holding only out-of-range values says so and counts them (F12/F16)", async () => {
    const reader = readerOf([hrSource], [batch(S, "hr", NOW - 3_000, [300, 5])]);
    const text = await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "hr" });
    expect(text).toContain("No valid hr samples in the last 5 min.");
    expect(text).toContain("2 out-of-range values dropped");
    expect(text).not.toContain("NaN");
  });

  test("every answer's first line after the source is its coverage line", async () => {
    const reader = readerOf(
      [
        source({}, [
          channelView("hr", NOW),
          channelView("rr", NOW),
          channelView("acc", NOW),
          channelView("spo2", NOW),
        ]),
      ],
      [
        batch(S, "hr", NOW - 3_000, [60, 61]),
        batch(S, "rr", NOW - 3_000, [800, 810]),
        batch(S, "acc", NOW - 3_000, [1_000]),
        batch(S, "spo2", NOW - 3_000, [97]),
      ],
    );
    for (const channel of ["hr", "rr", "acc", "spo2"]) {
      const lines = (await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel })).split("\n");
      expect(lines[1]).toStartWith("coverage ");
    }
  });

  test("ecg is a placeholder until S7; rr carries the not-medical line", async () => {
    const reader = readerOf(
      [source({}, [channelView("ecg", NOW), channelView("rr", NOW)])],
      [
        batch(
          S,
          "rr",
          NOW - 12_000,
          Array.from({ length: 12 }, () => 800),
        ),
      ],
    );
    expect(await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "ecg" })).toContain(
      ECG_NOT_YET,
    );
    expect(await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "rr" })).toContain(
      "indicative, not a medical measurement",
    );
  });

  test("the channel is required; minutes is 1–720 (an invalid argument is the only error)", () => {
    const schema = tool(readerOf([], []), SENSOR_READ_TOOL_NAME).inputSchema;
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ channel: "hr", minutes: 0 }).success).toBe(false);
    expect(schema.safeParse({ channel: "hr", minutes: 721 }).success).toBe(false);
    expect(schema.safeParse({ channel: "spo2", minutes: 720 }).success).toBe(true);
  });

  test("the notice names the provider, so a switch is a new text", () => {
    expect(sensorsNoticeText("anthropic")).toContain("`anthropic` provider");
    expect(sensorsNoticeText("anthropic")).not.toBe(sensorsNoticeText("openai"));
  });

  test("a 12 h, 1 Hz window answers a handful of lines, not 43 200 values (F18)", async () => {
    const values = Array.from({ length: 43_200 }, (_, i) => 60 + (i % 40));
    const batches: SensorStoredBatch[] = [];
    for (let i = 0; i < values.length; i += 3_600) {
      batches.push(
        batch(S, "hr", NOW - values.length * 1_000 + i * 1_000, values.slice(i, i + 3_600)),
      );
    }
    const reader = readerOf([hrSource], batches);
    const text = await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "hr", minutes: 720 });
    expect(text.split("\n").length).toBeLessThanOrEqual(6);
    expect(text.length).toBeLessThan(600);
    expect(text).toContain("coverage 43200 of 43200 s");
  });

  test("an unknown sensor id is named, never a crash", async () => {
    const reader = readerOf([hrSource], hrBatches);
    expect(
      await run(tool(reader, SENSOR_READ_TOOL_NAME), { channel: "hr", sensor: "nope:1" }),
    ).toBe("No sensor source nope:1 is known.");
  });
});
