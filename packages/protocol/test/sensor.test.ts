/**
 * The `sensor/*` wire (docs/feat/mobile-sensors-protocol.md, slice S1): the
 * sample model and the two phone → `serve` methods.
 *
 * Load-bearing property: the two methods are ADDITIVE — a name in `Method` +
 * `RequestSchemas` is enough, and an older peer answers `MethodNotFound`. The
 * rest pins the caps (F12), the strip schema (F-unknown-field) and the open
 * channel kind (F-unknown-channel). Each test names the mutation that breaks it.
 */
import { describe, expect, test } from "bun:test";
import {
  Method,
  RequestSchemas,
  SENSOR_BATCH_MAX_VALUES,
  SENSOR_INFO_MAX_CHANNELS,
  SENSOR_MAX_SEQ,
  SENSOR_PUSH_MAX_BATCHES,
  SENSOR_PUSH_MAX_SOURCES,
  SensorAckSchema,
  SensorBatchSchema,
  SensorIdSchema,
  SensorInfoSchema,
  SensorPushParamsSchema,
  SensorPushResultSchema,
  SensorStateParamsSchema,
  SensorStateResultSchema,
  isMethodName,
} from "../src/index.ts";

const info = (over: Record<string, unknown> = {}) => ({
  sensor: "polar:H10-123456",
  driver: "polar-h10",
  name: "Polar H10",
  channels: ["hr", "ecg", "acc"],
  maxHr: 190,
  ...over,
});

const batch = (over: Record<string, unknown> = {}) => ({
  sensor: "polar:H10-123456",
  channel: "hr",
  seq: 0,
  t0: 1_763_000_000_000,
  hz: 1,
  v: [72],
  ...over,
});

const push = (over: Record<string, unknown> = {}) => ({
  sentAt: 1_763_000_000_000,
  sources: [info()],
  batches: [batch()],
  ...over,
});

const ack = { sensor: "polar:H10-123456", channel: "hr", seq: 3 };

describe("the method names are additive", () => {
  test("both names are in the registry and every name has schemas", () => {
    // Mutation: drop one from `RequestSchemas` → `tsc` fails on the
    // exhaustive Record, and `isMethodName` would answer false.
    expect(Method.SensorPush).toBe("sensor/push");
    expect(Method.SensorState).toBe("sensor/state");
    expect(isMethodName("sensor/push")).toBe(true);
    expect(isMethodName("sensor/state")).toBe(true);
    expect(RequestSchemas[Method.SensorPush].params).toBe(SensorPushParamsSchema);
    expect(RequestSchemas[Method.SensorPush].result).toBe(SensorPushResultSchema);
    expect(RequestSchemas[Method.SensorState].params).toBe(SensorStateParamsSchema);
    expect(RequestSchemas[Method.SensorState].result).toBe(SensorStateResultSchema);
  });
});

describe("a full push parses", () => {
  test("batches in both time modes, an info with an optional model", () => {
    const params = push({
      sources: [info({ model: "H10" })],
      batches: [batch(), batch({ channel: "acc", dim: 3, hz: 200, v: [1, 2, 3, 4, 5, 6] })],
    });
    expect(SensorPushParamsSchema.safeParse(params).success).toBe(true);
  });

  test("the state params/results are the ack shape", () => {
    expect(SensorStateParamsSchema.safeParse({}).success).toBe(true);
    expect(SensorStateResultSchema.safeParse({ acks: [ack] }).success).toBe(true);
    expect(SensorStateResultSchema.safeParse({ acks: [] }).success).toBe(true);
    expect(SensorAckSchema.safeParse(ack).success).toBe(true);
    expect(
      SensorPushResultSchema.safeParse({
        acks: [ack],
        rejected: [{ ...ack, reason: "dt length 3 ≠ v length 2" }],
      }).success,
    ).toBe(true);
  });
});

describe("strip schemas (F-unknown-field)", () => {
  test("an unknown field is dropped on params, batch and info", () => {
    // Mutation: `.strict()` on any of the three → parse fails.
    const withBogus = push({
      bogus: "x",
      sources: [info({ bogus: "x" })],
      batches: [batch({ bogus: "x" })],
    });
    const parsed = SensorPushParamsSchema.parse(withBogus) as Record<string, unknown>;
    expect("bogus" in parsed).toBe(false);
    const source = (parsed.sources as Record<string, unknown>[])[0];
    const parsedBatch = (parsed.batches as Record<string, unknown>[])[0];
    expect(source && "bogus" in source).toBe(false);
    expect(parsedBatch && "bogus" in parsedBatch).toBe(false);
  });
});

describe("caps refuse at MAX+1 (F12)", () => {
  test("batches, values, sources and channels", () => {
    const many = (n: number, make: (i: number) => unknown) =>
      Array.from({ length: n }, (_, i) => make(i));
    expect(
      SensorPushParamsSchema.safeParse(
        push({ batches: many(SENSOR_PUSH_MAX_BATCHES, (i) => batch({ seq: i })) }),
      ).success,
    ).toBe(true);
    expect(
      SensorPushParamsSchema.safeParse(
        push({ batches: many(SENSOR_PUSH_MAX_BATCHES + 1, (i) => batch({ seq: i })) }),
      ).success,
    ).toBe(false);

    const values = many(SENSOR_BATCH_MAX_VALUES, () => 1);
    expect(SensorBatchSchema.safeParse(batch({ v: values })).success).toBe(true);
    expect(SensorBatchSchema.safeParse(batch({ v: [...values, 1] })).success).toBe(false);

    expect(
      SensorPushParamsSchema.safeParse(
        push({ sources: many(SENSOR_PUSH_MAX_SOURCES + 1, () => info()) }),
      ).success,
    ).toBe(false);

    const channels = many(SENSOR_INFO_MAX_CHANNELS + 1, () => "hr");
    expect(SensorInfoSchema.safeParse(info({ channels })).success).toBe(false);
    expect(
      SensorInfoSchema.safeParse(info({ channels: many(SENSOR_INFO_MAX_CHANNELS, () => "hr") }))
        .success,
    ).toBe(true);
  });
});

describe("scalar bounds", () => {
  test("seq must be a non-negative safe integer", () => {
    // Mutation: `z.number()` instead of `int().min(0)` → the first two pass.
    expect(SensorBatchSchema.safeParse(batch({ seq: SENSOR_MAX_SEQ })).success).toBe(true);
    expect(SensorBatchSchema.safeParse(batch({ seq: 1.5 })).success).toBe(false);
    expect(SensorBatchSchema.safeParse(batch({ seq: -1 })).success).toBe(false);
    expect(SensorBatchSchema.safeParse(batch({ seq: SENSOR_MAX_SEQ + 1 })).success).toBe(false);
    expect(SensorAckSchema.safeParse({ ...ack, seq: -1 }).success).toBe(false);
  });

  test("hz, dt, dim and maxHr are bounded", () => {
    expect(SensorBatchSchema.safeParse(batch({ hz: 0 })).success).toBe(false);
    expect(SensorBatchSchema.safeParse(batch({ hz: 1001 })).success).toBe(false);
    // `hz` xor `dt` is a CROSS-FIELD rule, checked in core, not here (O4).
    expect(SensorBatchSchema.safeParse(batch({ hz: undefined, dt: [0, 4] })).success).toBe(true);
    expect(SensorBatchSchema.safeParse(batch({ dim: 0 })).success).toBe(false);
    expect(SensorBatchSchema.safeParse(batch({ dim: 4 })).success).toBe(false);
    expect(SensorInfoSchema.safeParse(info({ maxHr: 99 })).success).toBe(false);
    expect(SensorInfoSchema.safeParse(info({ maxHr: 251 })).success).toBe(false);
  });
});

describe("display text and ids", () => {
  test("a sensor id refuses a space and a control character", () => {
    expect(SensorIdSchema.safeParse("polar:H10-123456").success).toBe(true);
    expect(SensorIdSchema.safeParse("polar:H10 123456").success).toBe(false);
    expect(SensorIdSchema.safeParse("polar:H10\u0007").success).toBe(false);
    expect(SensorIdSchema.safeParse("Polar:H10").success).toBe(false);
    expect(SensorIdSchema.safeParse("polar:").success).toBe(false);
  });

  test("name and model refuse ANSI (line)", () => {
    expect(SensorInfoSchema.safeParse(info({ name: "Bedroom\u001b[31m" })).success).toBe(false);
    expect(SensorInfoSchema.safeParse(info({ model: "\u001b[0m" })).success).toBe(false);
    expect(SensorInfoSchema.safeParse(info({ name: "" })).success).toBe(false);
    expect(SensorInfoSchema.safeParse(info({ name: "x".repeat(65) })).success).toBe(false);
  });
});

describe("the channel kind is open (F-unknown-channel)", () => {
  test("an unknown channel parses on info and batch", () => {
    // Mutation: an enum of the known six → both fail.
    expect(SensorInfoSchema.safeParse(info({ channels: ["spo2"] })).success).toBe(true);
    expect(SensorBatchSchema.safeParse(batch({ channel: "spo2" })).success).toBe(true);
    expect(SensorBatchSchema.safeParse(batch({ channel: "SpO2" })).success).toBe(false);
  });
});

describe("empty is valid (F-empty)", () => {
  test("an empty push is a keep-alive carrier", () => {
    expect(SensorPushParamsSchema.safeParse({ sentAt: 0, sources: [], batches: [] }).success).toBe(
      true,
    );
  });
});
