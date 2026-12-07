/**
 * The `sensors` tools (docs/feat/mobile-sensors-tools.md D5): `sensor_status`
 * and `sensor_read`, read-only answers about the paired phone's sensors.
 *
 * They exist only where `serve` builds an agent with its sensor window, they are
 * OFF by default (`tools.enabled.sensors`), and they are offered only once a
 * source was seen (`Tool.offered`, D2) — so a pod, a child and a host that never
 * paired a phone never see them. Output is a compact typed summary: no raw
 * arrays (token cost), never NaN.
 */
import type { SensorReader, SensorSourceView, Tool } from "@tentacle/core";
import {
  CHANNEL_BOUNDS,
  SKEW_REPORT_MS,
  coverageOf,
  genericSummary,
  hrSummary,
  hrvSummary,
  movementSummary,
  windowSamples,
} from "@tentacle/core";
import { z } from "zod";

export const SENSOR_STATUS_TOOL_NAME = "sensor_status";
export const SENSOR_READ_TOOL_NAME = "sensor_read";

/** The `sensors` group's tools (docs/feat/mobile-sensors-tools.md D1). */
export const SENSOR_TOOL_NAMES: readonly string[] = [
  SENSOR_STATUS_TOOL_NAME,
  SENSOR_READ_TOOL_NAME,
];

/**
 * The privacy notice (owner Q8, docs/feat/mobile-sensors-tools.md §8): fixed
 * wording, naming the provider `sensorsNoticeFor` returned. A switch to another
 * warned provider is a new text, so it is shown once more.
 */
export const sensorsNoticeText = (provider: string): string =>
  `Sensor data (heart rate, HRV) from your phone goes to the model of the \`${provider}\` provider when the agent reads it. Turn the sensors tools off in /tools to stop it.`;

/** `sensor_status` with no source (also a revoked phone's, or a fresh daemon's). */
export const NO_SENSOR_DATA =
  "No sensor data on this computer. Pair a sensor in the tentacle app (Settings → Sensors) and start recording.";

/** ECG is a raw waveform: S7 reads it on request; this build only says so. */
export const ECG_NOT_YET = "ECG is read on request (not in this version).";

const MAX_MINUTES = 12 * 60;

const StatusInput = z.object({});

const ReadInput = z.object({
  /** A `sensor` id (`polar:H10`); default: the most recently active source holding the channel. */
  sensor: z.string().min(1).max(100).optional(),
  /** `hr`, `rr`, `acc`, `ecg`, `contact`, `battery`, …; an unknown channel is summarised and labelled. */
  channel: z.string().min(1).max(24),
  minutes: z.number().int().min(1).max(MAX_MINUTES).optional(),
});

const seconds = (ms: number): string => {
  if (ms < 1_000) return "less than a second";
  const s = Math.round(ms / 1_000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest === 0 ? `${m} min` : `${m} min ${rest} s`;
};

const clock = (ms: number): string => {
  const date = new Date(ms);
  return date.toISOString().slice(11, 19);
};

/** `phone d1` — the device id shortened, never the raw principal. */
const shortDevice = (deviceId: string): string => `phone ${deviceId.slice(-6)}`;

/** Most recently active source first (the default `sensor_read` target, T2). */
function byActivity(sources: readonly SensorSourceView[]): SensorSourceView[] {
  const activity = (source: SensorSourceView): number =>
    source.channels.reduce((max, channel) => Math.max(max, channel.lastSampleAt ?? 0), 0);
  return [...sources].sort((a, b) => activity(b) - activity(a) || a.sensor.localeCompare(b.sensor));
}

/** The scalar value of a channel's newest stored sample, without a whole fold. */
function lastValue(
  reader: SensorReader,
  source: SensorSourceView,
  channel: string,
): number | undefined {
  const batches = reader.batches(source.deviceId, source.sensor, channel);
  const last = batches[batches.length - 1];
  if (last === undefined) return undefined;
  const dim = last.batch.dim ?? 1;
  if (dim !== 1) return undefined;
  return last.batch.v[last.batch.v.length - 1];
}

/** The span the window holds for one channel, in phone time. */
function span(
  reader: SensorReader,
  source: SensorSourceView,
  channel: string,
): { fromMs: number; toMs: number } | undefined {
  const batches = reader.batches(source.deviceId, source.sensor, channel);
  const first = batches[0];
  const last = batches[batches.length - 1];
  if (first === undefined || last === undefined) return undefined;
  return { fromMs: first.batch.t0, toMs: last.endAt };
}

function statusOf(reader: SensorReader, nowMs: number): string {
  const sources = byActivity(reader.sources());
  if (sources.length === 0) return NO_SENSOR_DATA;
  const blocks: string[] = [];
  for (const source of sources) {
    const offset = source.offsetMs ?? 0;
    const phoneNow = nowMs - offset;
    const name = source.info?.name ?? source.sensor;
    const driver = source.info?.driver ?? source.sensor.split(":")[0] ?? "sensor";
    const head: string[] = [`${name} · ${driver} · ${shortDevice(source.deviceId)}`];
    if (source.skewMs !== undefined && source.skewMs > SKEW_REPORT_MS) {
      head.push(`phone clock off by ${Math.round(source.skewMs / 1000)} s`);
    }
    const lines: string[] = [head.join(" · ")];
    const contact = lastValue(reader, source, "contact");
    const battery = lastValue(reader, source, "battery");
    for (const channel of source.channels) {
      const parts: string[] = [channel.channel];
      if (channel.lastSampleAt === undefined) {
        parts.push("no samples");
      } else {
        parts.push(`${seconds(Math.max(0, phoneNow - channel.lastSampleAt))} ago`);
        const held = span(reader, source, channel.channel);
        if (held !== undefined) {
          parts.push(`${seconds(held.toMs - held.fromMs)} held`);
        }
      }
      if (channel.channel === "hr" && contact !== undefined) {
        parts.push(`skin contact: ${contact > 0 ? "yes" : "no"}`);
      }
      if (channel.channel === "battery" && battery !== undefined) {
        parts.push(`battery ${Math.round(battery)} %`);
      }
      if (channel.rejectedCount > 0) parts.push(`${channel.rejectedCount} rejected batches`);
      if (channel.droppedValues > 0) parts.push(`${channel.droppedValues} out-of-range values`);
      if (channel.evictedByCap > 0) {
        parts.push(`older data dropped: memory cap (${channel.evictedByCap} values)`);
      }
      lines.push(`  ${parts.join(" · ")}`);
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

function targetOf(
  reader: SensorReader,
  input: { sensor?: string | undefined; channel: string },
): SensorSourceView | undefined {
  const sources = byActivity(reader.sources());
  if (input.sensor !== undefined) {
    return sources.find((s) => s.sensor === input.sensor || s.deviceId === input.sensor);
  }
  return sources.find((s) => s.channels.some((c) => c.channel === input.channel));
}

const zoneLine = (zones: readonly number[] | undefined): string =>
  zones === undefined
    ? "zones: set your max HR in the app"
    : `zones: ${zones.map((s, i) => `z${i + 1} ${s} s`).join(" · ")}`;

function gapLine(gaps: readonly { fromMs: number; toMs: number }[]): string | undefined {
  if (gaps.length === 0) return undefined;
  const shown = gaps.slice(0, 3).map((g) => `${clock(g.fromMs)}–${clock(g.toMs)}`);
  const more = gaps.length > 3 ? ` (+${gaps.length - 3} more)` : "";
  return `gaps (UTC, phone time): ${shown.join(", ")}${more}`;
}

function readOf(
  reader: SensorReader,
  nowMs: number,
  input: { sensor?: string | undefined; channel: string; minutes: number },
): string {
  const source = targetOf(reader, input);
  if (source === undefined) {
    return input.sensor === undefined
      ? `No sensor source holds ${input.channel} data.`
      : `No sensor source ${input.sensor} is known.`;
  }
  const name = source.info?.name ?? source.sensor;
  // The window is evaluated on PHONE time (umbrella §4: `now − offset`).
  const toMs = nowMs - (source.offsetMs ?? 0);
  const fromMs = toMs - input.minutes * 60_000;
  const head = `${name} (${shortDevice(source.deviceId)}) · ${input.channel} · last ${input.minutes} min`;
  if (input.channel === "ecg") return [head, ECG_NOT_YET].join("\n");

  const batches = reader.batches(source.deviceId, source.sensor, input.channel);
  const channelView = source.channels.find((c) => c.channel === input.channel);
  const window = windowSamples(batches, input.channel, fromMs, toMs);
  const counters: string[] = [];
  if (window.dropped > 0) counters.push(`${window.dropped} out-of-range values dropped`);
  if ((channelView?.rejectedCount ?? 0) > 0) {
    counters.push(`${channelView?.rejectedCount} rejected batches`);
  }
  const tail = counters.length === 0 ? [] : [counters.join(" · ")];
  const coverage = coverageOf(window.samples, fromMs, toMs, window.gapAt);
  const coverageLine = (noContactS = 0): string =>
    `coverage ${coverage.coveredS} of ${coverage.windowS} s${noContactS > 0 ? `; ${noContactS} s no skin contact` : ""}`;

  if (window.samples.length === 0) {
    // A BLE flap or a stopped recording is a normal answer, never an error (F6).
    const last = channelView?.lastSampleAt;
    const why =
      last !== undefined && last < fromMs
        ? `No data since ${clock(last)} UTC (phone time).`
        : `No valid ${input.channel} samples in the last ${input.minutes} min.`;
    return [head, coverageLine(), why, ...tail].join("\n");
  }

  if (input.channel === "hr") {
    // Contact is read from the whole window held, so a state set before the
    // window still applies to its first samples.
    const contact = windowSamples(
      reader.batches(source.deviceId, source.sensor, "contact"),
      "contact",
      Number.NEGATIVE_INFINITY,
      toMs,
    );
    const hr = hrSummary(
      window.samples,
      contact.samples,
      fromMs,
      toMs,
      source.info?.maxHr,
      window.dropped,
      window.gapAt,
    );
    const lines = [
      head,
      `coverage ${hr.coverage.coveredS} of ${hr.coverage.windowS} s${hr.coverage.noContactS > 0 ? `; ${hr.coverage.noContactS} s no skin contact` : ""}`,
    ];
    if (hr.avgBpm === undefined) {
      lines.push("No heart-rate samples with skin contact in the window.");
    } else {
      lines.push(
        `avg ${Math.round(hr.avgBpm)} bpm · min ${hr.minBpm} · max ${hr.maxBpm}`,
        zoneLine(hr.zones),
      );
    }
    const gaps = gapLine(hr.coverage.gaps);
    if (gaps !== undefined) lines.push(gaps);
    return [...lines, ...tail].join("\n");
  }

  if (input.channel === "rr") {
    const hrv = hrvSummary(window.samples, fromMs, toMs, window.dropped);
    const body =
      hrv === undefined
        ? ["Not enough beats to measure HRV."]
        : [
            `HRV: RMSSD ${Math.round(hrv.rmssdMs)} ms · SDNN ${Math.round(hrv.sdnnMs)} ms`,
            `beats ${hrv.beats} · artefacts ${Math.round(hrv.artefactPct)} %`,
            "indicative, not a medical measurement",
          ];
    return [head, coverageLine(), ...body, ...tail].join("\n");
  }

  if (input.channel === "acc") {
    const movement = movementSummary(window.samples, fromMs, toMs, window.dropped, window.gapAt);
    return [
      head,
      coverageLine(),
      `movement: mean ${Math.round(movement.meanDeviationMg)} mG from 1 g`,
      ...tail,
    ].join("\n");
  }

  const generic = genericSummary(window.samples);
  // Known = the channels this build bounds (the protocol's SENSOR_KNOWN_CHANNELS).
  const label = Object.hasOwn(CHANNEL_BOUNDS, input.channel) ? "" : " (unknown channel)";
  const body =
    generic === undefined
      ? []
      : [
          `n ${generic.n} · min ${generic.min} · max ${generic.max} · avg ${Number(generic.avg.toFixed(2))} · last ${generic.last}`,
        ];
  return [`${head}${label}`, coverageLine(), ...body, ...tail].join("\n");
}

/**
 * Both sensor tools over `reader`. `now` is injected (phone time is derived from
 * it), and `offerNotice` supplies the provider-specific privacy text (the
 * agent shows it once per text, D5).
 */
export function createSensorTools(
  reader: SensorReader,
  now: () => number = Date.now,
  offerNotice?: () => string | undefined,
): Tool[] {
  const offered = (): boolean => reader.hasSources();
  const notice = offerNotice === undefined ? {} : { offerNotice };
  return [
    {
      name: SENSOR_STATUS_TOOL_NAME,
      description:
        "List the paired phone's sensor sources: per channel the last sample's age, the span held, skin contact and battery, plus dropped/rejected counts. Read-only.",
      inputSchema: StatusInput,
      permission: "none",
      offered,
      ...notice,
      async execute() {
        return { content: statusOf(reader, now()) };
      },
    },
    {
      name: SENSOR_READ_TOOL_NAME,
      description:
        "Summarise one sensor channel (hr, rr, acc, ecg, contact, battery, …) over the last minutes: heart-rate avg/min/max with zones and coverage, HRV (RMSSD/SDNN), movement, or a generic n/min/max/avg/last. Read-only.",
      inputSchema: ReadInput,
      permission: "none",
      offered,
      ...notice,
      async execute(input: z.infer<typeof ReadInput>) {
        return {
          content: readOf(reader, now(), {
            ...(input.sensor === undefined ? {} : { sensor: input.sensor }),
            channel: input.channel,
            minutes: input.minutes ?? 5,
          }),
        };
      },
    },
  ];
}
