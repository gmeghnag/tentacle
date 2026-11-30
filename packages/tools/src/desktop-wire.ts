/**
 * The desktop helper's wire protocol (docs/feat/desktop-control-d1.md A, slice
 * D1 of docs/feat/desktop-control.md): JSON lines over the helper's stdio, one
 * request and one response per line, versioned by `DESKTOP_HELPER_PROTOCOL`.
 *
 * PURE — zod schemas and pure functions, no I/O, no clock, no process. The link
 * (`packages/cli/src/desktop-link.ts`) owns the child; the toolset
 * (`desktop.ts`) owns every decision. The helper only reports FACTS about the
 * machine (eval §5: the TS side owns every decision); a fact it invents is
 * re-checked by the tool before anything is stored.
 *
 * Schemas are STRIP (never `.strict()`): a newer helper's extra fields are
 * dropped instead of failing an older `tentacle` (AGENTS §7 forward
 * compatibility). The protocol number is not negotiated — the helper and
 * `tentacle` ship together, so a different number is a clean `version_mismatch`
 * refusal, pre-public.
 */
import { z } from "zod";

/** What this build speaks. A helper answering anything else is not offered. */
export const DESKTOP_HELPER_PROTOCOL = 1;

/**
 * The line cap (32 MiB): a shot of a high-density display is a few MB of
 * base64, and an oversize line kills the child rather than buffering forever.
 */
export const DESKTOP_MAX_LINE_BYTES = 32 * 1024 * 1024;

/** The ops this build sends. `list_windows` (the ASK) is a D0 op, not a helper op. */
export type DesktopHelperOp = "probe" | "windows" | "shot" | "tree";

/** Every `probe` state that is not `ok`, plus the per-op failures. */
export const DESKTOP_STATE_CODES = [
  "no_desktop",
  "locked",
  "secure_desktop",
  "no_permission",
] as const;
export type DesktopStateCode = (typeof DESKTOP_STATE_CODES)[number];

/** The other failures a helper may report. */
export const DESKTOP_FAILURE_CODES = ["no_such_window", "bad_request", "internal"] as const;

/** A rectangle in the desktop's global, scaled coordinate space. */
export const DesktopBounds = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});
export type DesktopBounds = z.infer<typeof DesktopBounds>;

/** One window the helper reports. `browser` is TS's classification, never the helper's. */
export const DesktopWindowInfo = z.object({
  id: z.string().min(1),
  app: z.string(),
  title: z.string().default(""),
  bounds: DesktopBounds,
  focused: z.boolean().default(false),
  minimized: z.boolean().default(false),
  /** The display it sits on; absent when the helper does not say. */
  display: z.string().optional(),
});
export type DesktopWindowInfo = z.infer<typeof DesktopWindowInfo>;

/** One node of a window's accessibility tree. */
export const DesktopNodeInfo = z.object({
  /** The node's index in the tree, as the helper names it. */
  i: z.number().int().nonnegative(),
  depth: z.number().int().nonnegative().default(0),
  role: z.string().default(""),
  name: z.string().default(""),
  /** The field's text — never rendered for a password field (see below). */
  value: z.string().optional(),
  bounds: DesktopBounds.optional(),
  enabled: z.boolean().default(true),
  focused: z.boolean().default(false),
  /** The helper says this is a password field: TS drops its value, whatever it sent. */
  password: z.boolean().optional(),
});
export type DesktopNodeInfo = z.infer<typeof DesktopNodeInfo>;

// ---- results -----------------------------------------------------------------

/** The two TCC grants a helper holds for ITSELF (D2 decision 3). Optional: a D1 fake omits it. */
export const DesktopGrants = z.object({
  screenRecording: z.boolean(),
  accessibility: z.boolean(),
});
export type DesktopGrants = z.infer<typeof DesktopGrants>;

export const DesktopProbeResult = z.object({
  protocol: z.number().int(),
  os: z.enum(["darwin", "win32", "linux"]),
  state: z.enum(["ok", ...DESKTOP_STATE_CODES]),
  /** Which permission is missing, which session, … — a hint for the person. */
  detail: z.string().optional(),
  /**
   * Per-grant detail for `tentacle desktop status` (D2). Additive on a strip
   * schema, so an older helper simply omits it and no protocol bump is due; the
   * offer is still decided by `state` alone (decision 3).
   */
  grants: DesktopGrants.optional(),
});
export type DesktopProbeResult = z.infer<typeof DesktopProbeResult>;

export const DesktopDisplaysResult = z.object({
  id: z.string().min(1),
  bounds: DesktopBounds,
  scale: z.number().positive().default(1),
});

export const DesktopWindowsResult = z.object({
  windows: z.array(DesktopWindowInfo).default([]),
  displays: z.array(DesktopDisplaysResult).default([]),
});
export type DesktopWindowsResult = z.infer<typeof DesktopWindowsResult>;

export const DesktopShotResult = z.object({
  /** The window the picture is OF: the tool re-checks it is the one it asked for. */
  window: z.string().min(1),
  app: z.string(),
  /** base64 PNG or JPEG. */
  data: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type DesktopShotResult = z.infer<typeof DesktopShotResult>;

export const DesktopTreeResult = z.object({
  window: z.string().min(1),
  app: z.string(),
  nodes: z.array(DesktopNodeInfo).default([]),
  /** The helper's tree walked further than `maxNodes`. */
  truncated: z.boolean().default(false),
});
export type DesktopTreeResult = z.infer<typeof DesktopTreeResult>;

// ---- requests ----------------------------------------------------------------

const REQUEST_ID = z.number().int().nonnegative();

export const DesktopProbeRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("probe"),
  protocol: z.number().int(),
});
export const DesktopWindowsRequest = z.object({ id: REQUEST_ID, op: z.literal("windows") });
export const DesktopShotRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("shot"),
  window: z.string().min(1),
  maxEdge: z.number().int().positive(),
});
export const DesktopTreeRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("tree"),
  window: z.string().min(1),
  maxNodes: z.number().int().positive(),
});

export type DesktopRequest =
  | z.infer<typeof DesktopProbeRequest>
  | z.infer<typeof DesktopWindowsRequest>
  | z.infer<typeof DesktopShotRequest>
  | z.infer<typeof DesktopTreeRequest>;

/** One request as the wire takes it: a single line, newline-terminated. */
export function encodeDesktopRequest(request: DesktopRequest): string {
  return `${JSON.stringify(request)}\n`;
}

// ---- replies -----------------------------------------------------------------

export const DesktopHelperErrorBody = z.object({
  code: z.string().min(1),
  message: z.string().default(""),
});
export type DesktopHelperErrorBody = z.infer<typeof DesktopHelperErrorBody>;

const DesktopOkReply = z.object({ id: REQUEST_ID, ok: z.literal(true), result: z.unknown() });
const DesktopErrorReply = z.object({
  id: REQUEST_ID,
  ok: z.literal(false),
  error: DesktopHelperErrorBody,
});

export type DesktopReply =
  | { readonly ok: true; readonly id: number; readonly result: unknown }
  | { readonly ok: false; readonly id: number; readonly error: DesktopHelperErrorBody };

/**
 * One stdout line → a reply, or `null` when it is not one (a malformed line
 * kills the child: an older/newer helper talking past us is not recoverable).
 */
export function parseDesktopReply(line: string): DesktopReply | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const ok = DesktopOkReply.safeParse(raw);
  if (ok.success) {
    return { ok: true, id: ok.data.id, result: ok.data.result };
  }
  const bad = DesktopErrorReply.safeParse(raw);
  if (bad.success) {
    return { ok: false, id: bad.data.id, error: bad.data.error };
  }
  return null;
}

/** A failure the helper reported, carried as an Error by the link (its `code` intact). */
export class DesktopHelperError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message === "" ? code : message);
    this.name = "DesktopHelperError";
    this.code = code;
  }
}

const STATE_REASONS: Readonly<Record<DesktopStateCode, string>> = {
  no_desktop: "no desktop session",
  locked: "screen locked",
  secure_desktop: "secure desktop",
  no_permission: "permission missing",
};

/**
 * A helper failure as one English clause for the model: a state code becomes
 * the same reason `offerVerdict` uses, anything else names the helper.
 */
export function desktopFailureReason(code: string, detail?: string): string {
  const state = STATE_REASONS[code as DesktopStateCode];
  if (state !== undefined) {
    if (code === "no_permission") {
      const which = detail?.trim() ?? "";
      return which === ""
        ? "permission missing: the helper did not say which"
        : `permission missing: ${which}`;
    }
    return state;
  }
  if (code === "no_such_window") {
    return "no such window — list them with desktop_windows";
  }
  return detail !== undefined && detail.trim() !== "" ? `helper error: ${detail}` : "helper error";
}

/** Any thrown value as `{ code, message }` (a non-`DesktopHelperError` is `internal`). */
export function helperFailureOf(error: unknown): { code: string; message: string } {
  if (error instanceof DesktopHelperError) {
    return { code: error.code, message: error.message };
  }
  const code =
    typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof code === "string" && code !== "") {
    return { code, message: error instanceof Error ? error.message : "" };
  }
  return { code: "internal", message: error instanceof Error ? error.message : String(error) };
}

// ---- the offer verdict -------------------------------------------------------

/** What the daemon learned from its start-up probe (D1, orchestrator decision 6). */
export type DesktopProbeOutcome =
  | { readonly kind: "no-helper" }
  | { readonly kind: "timeout" }
  | { readonly kind: "probe"; readonly probe: DesktopProbeResult }
  | { readonly kind: "error"; readonly code: string; readonly message: string };

export type DesktopOffer =
  | { readonly offered: true }
  | { readonly offered: false; readonly reason: string };

/**
 * May this host offer the `desktop` group? `offered` only for a helper that
 * speaks this protocol AND reports a usable desktop; every other answer names
 * WHY in one clause (D2's `tentacle desktop status` shows the same string).
 */
export function offerVerdict(outcome: DesktopProbeOutcome): DesktopOffer {
  switch (outcome.kind) {
    case "no-helper":
      return { offered: false, reason: "no helper installed" };
    case "timeout":
      return { offered: false, reason: "helper did not answer" };
    case "error":
      return { offered: false, reason: desktopFailureReason(outcome.code, outcome.message) };
    case "probe": {
      const { protocol, state, detail } = outcome.probe;
      if (protocol !== DESKTOP_HELPER_PROTOCOL) {
        return {
          offered: false,
          reason: `helper protocol ${protocol}, tentacle speaks ${DESKTOP_HELPER_PROTOCOL}`,
        };
      }
      if (state !== "ok") {
        return { offered: false, reason: desktopFailureReason(state, detail) };
      }
      return { offered: true };
    }
  }
}

// ---- classification ----------------------------------------------------------

/**
 * The apps whose windows the browser tools already cover, so a desktop window
 * of one is a hard ask ("use the browser tools", D0 rule 5). The helper reports
 * facts; THIS classifies (eval §5). Matched on the app name, case-insensitively,
 * with a Windows `.exe` stem accepted (`chrome.exe` → `chrome`).
 */
export const BROWSER_APP_NAMES: readonly string[] = [
  "Google Chrome",
  "Safari",
  "Firefox",
  "Microsoft Edge",
  "Brave Browser",
  "Arc",
  "Chromium",
  "Opera",
  "Vivaldi",
  "Google Chrome Canary",
  "Chrome",
  "msedge",
  "firefox",
  "brave",
  "opera",
  "vivaldi",
];

/** The Windows executable stems that are a browser whatever the spelling. */
const BROWSER_EXE_STEMS: readonly string[] = [
  "chrome",
  "msedge",
  "firefox",
  "brave",
  "opera",
  "vivaldi",
  "chromium",
];

/** `Google Chrome` from `google chrome`, `Chrome.exe`, ` chrome ` — the match form. */
export function desktopAppKey(app: string): string {
  return app
    .trim()
    .toLowerCase()
    .replace(/\.exe$/, "")
    .replace(/\s+/g, " ");
}

/** Is this app's window a browser's (so the browser tools, not these, act on it)? */
export function isBrowserApp(app: string): boolean {
  const key = desktopAppKey(app);
  if (BROWSER_EXE_STEMS.includes(key)) {
    return true;
  }
  return BROWSER_APP_NAMES.some((name) => desktopAppKey(name) === key);
}
