/**
 * The daemon log's lines about a live stream (docs/fix/live-video-diagnostics.md).
 * PURE. Each builder takes only what may be written: never a lease id, a token,
 * an SDP or free text. The session id is cut to 8 characters.
 */

export interface LiveReportFields {
  readonly decoded?: number;
  readonly dropped?: number;
  readonly received?: number;
  readonly bytes?: number;
  readonly keyframes?: number;
  readonly freezes?: number;
  readonly pc?: string;
  readonly ice?: string;
  readonly ready?: number;
  readonly paused?: boolean;
  readonly vw?: number;
  readonly vh?: number;
  readonly cw?: number;
  readonly ch?: number;
  readonly vis?: string;
}

const REPORT_KEYS = [
  "decoded",
  "dropped",
  "received",
  "bytes",
  "keyframes",
  "freezes",
  "pc",
  "ice",
  "ready",
  "paused",
  "vw",
  "vh",
  "cw",
  "ch",
  "vis",
] as const;

/** A closed-vocabulary token: what a reason, detail or state may look like. */
const TOKEN_RE = /^[a-z0-9-]{1,32}$/;

const sessionOf = (sessionId: string): string =>
  `session=${sessionId.slice(0, 8).replace(/[^A-Za-z0-9._-]/g, "?")}`;

/** The playback numbers an end summary carries, in a fixed order (owner 2026-12-17). */
const SUMMARY_KEYS = ["decoded", "received", "dropped", "bytes", "keyframes", "freezes"] as const;

const numbersOf = (stats: LiveReportFields | undefined): string[] => {
  const parts: string[] = [];
  for (const key of SUMMARY_KEYS) {
    const value = stats?.[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
      parts.push(`${key}=${value}`);
    }
  }
  return parts;
};

/**
 * The video element's own state, after a summary's numbers: frames can decode
 * into a box with no area (`ch=0`), and only this tells
 * (docs/fix/live-video-not-rendered.md).
 */
const ELEMENT_KEYS = ["ready", "paused", "vw", "vh", "cw", "ch", "vis"] as const;

/** The named members that are a count, a boolean or a token, in the keys' order. */
const fieldsOf = (keys: readonly (keyof LiveReportFields)[], stats: LiveReportFields): string[] => {
  const parts: string[] = [];
  for (const key of keys) {
    const value: unknown = stats[key];
    if (
      (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) ||
      typeof value === "boolean" ||
      (typeof value === "string" && TOKEN_RE.test(value))
    ) {
      parts.push(`${key}=${value}`);
    }
  }
  return parts;
};

const sizeOf = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;

/** `refused` absent = the helper answered. `detail` says which case a merged reason was. */
export function liveStartLine(
  sessionId: string,
  quality: "auto" | "hd",
  refused?: string,
  detail?: string,
): string {
  const head = `live start ${sessionOf(sessionId)} quality=${quality}`;
  if (refused === undefined) return `${head} result=answered`;
  const which = detail !== undefined && TOKEN_RE.test(detail) ? ` detail=${detail}` : "";
  return `${head} result=refused reason=${TOKEN_RE.test(refused) ? refused : "unknown"}${which}`;
}

export function liveConnectedLine(
  sessionId: string,
  quality: "auto" | "hd",
  width?: number,
  height?: number,
): string {
  const head = `live connected ${sessionOf(sessionId)} quality=${quality}`;
  const w = sizeOf(width);
  const h = sizeOf(height);
  return w === undefined || h === undefined ? head : `${head} size=${w}x${h}`;
}

export function liveStopLine(
  sessionId: string,
  end: {
    reason: string;
    detail?: string;
    afterMs: number;
    connected: boolean;
    stats?: LiveReportFields;
  },
): string {
  const reason = TOKEN_RE.test(end.reason) ? end.reason : "unknown";
  const detail =
    end.detail !== undefined && TOKEN_RE.test(end.detail) ? ` detail=${end.detail}` : "";
  const after = (Math.max(0, end.afterMs) / 1000).toFixed(1);
  const connected = end.connected ? "yes" : "no";
  return [
    `live stop ${sessionOf(sessionId)} reason=${reason}${detail} after=${after}s connected=${connected}`,
    ...numbersOf(end.stats),
  ].join(" ");
}

/**
 * The ONE summary of a stream, at its end (owner 2026-12-17): how long it ran,
 * its playback numbers and the picture's state when the phone reported them, and
 * why it ended.
 */
export function liveSummaryLine(
  sessionId: string,
  end: { reason: string; detail?: string; afterMs: number; connected: boolean },
  stats?: LiveReportFields,
): string {
  const reason = TOKEN_RE.test(end.reason) ? end.reason : "unknown";
  const detail =
    end.detail !== undefined && TOKEN_RE.test(end.detail) ? ` detail=${end.detail}` : "";
  const after = (Math.max(0, end.afterMs) / 1000).toFixed(1);
  const connected = end.connected ? "yes" : "no";
  return [
    `live summary ${sessionOf(sessionId)} reason=${reason}${detail} after=${after}s connected=${connected}`,
    ...numbersOf(stats),
    ...(stats === undefined ? [] : fieldsOf(ELEMENT_KEYS, stats)),
  ].join(" ");
}

export function liveReportLine(sessionId: string, report: LiveReportFields): string {
  return ["live report", sessionOf(sessionId), ...fieldsOf(REPORT_KEYS, report)].join(" ");
}
