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

/**
 * What this build speaks. A helper answering anything else is not offered.
 *
 * 2 since d3b (O11): the Swift helper now speaks the acting wire — the ops
 * `arm` … `clipboard_write`, the unsolicited EVENT lines and `probe.controls`.
 * The number moved in the SAME change on BOTH ends (a bumped number with a
 * helper still at 1 refuses every real helper: the owner's tools vanish). A v2
 * helper that reports no live controls keeps the read-only three (O4).
 *
 * 4 since fix/desktop-sheet-dialog: the helper refuses a dialog button it was not
 * told about (`dialog_choice`). An older one would press «Delete» in silence, so
 * it is not offered at all.
 *
 * 5 since fix/desktop-app-identity: every window, shot, tree and launch target
 * carries an `identity` that does not depend on the system language. An older
 * helper sends only a display name, so on an Italian Mac Terminal («Terminale»)
 * would pass as an ordinary app: it is not offered at all.
 */
export const DESKTOP_HELPER_PROTOCOL = 6;

/** The most text ONE `desktop_type` may type (the ask shows it, capped). */
export const DESKTOP_TYPE_MAX_CHARS = 2000;

/**
 * How long ONE acting op may take (d3b): typing a long text, a launch or a
 * clipboard round trip is not a 5 s screenshot. A deadline here is a DEAD
 * token by the time it expires, so the link disarms it (O14).
 */
export const DESKTOP_ACTION_TIMEOUT_MS = 30_000;

/**
 * The link's own three failures, spelled once: the toolset ends a lease on them
 * (O14), so the two ends cannot drift apart on a string.
 */
export const DESKTOP_STOPPED_MESSAGE = "the desktop helper stopped";
export const DESKTOP_ABORTED_MESSAGE = "the turn was aborted";
export const DESKTOP_TIMEOUT_MESSAGE = "the desktop helper did not answer in time";

/**
 * The line cap (32 MiB): a shot of a high-density display is a few MB of
 * base64, and an oversize line kills the child rather than buffering forever.
 */
export const DESKTOP_MAX_LINE_BYTES = 32 * 1024 * 1024;

/** The read-only ops (D1): a link MAY retry these after a helper crash. */
export const DESKTOP_READ_OPS = [
  "probe",
  "windows",
  "shot",
  "tree",
  "presence",
  "page",
  "resolve",
] as const;

/**
 * The ops that POST something at the OS (D3). Each carries an armed `token`
 * (O3): the helper refuses an op whose token it has not armed (`not_armed`), and
 * a link never RETRIES one (a retried `type` would type twice). `arm`/`disarm`
 * carry the token in their own field, the rest in `token`.
 */
export type DesktopActorOp =
  | "arm"
  | "disarm"
  | "input"
  | "focus"
  | "launch"
  | "close"
  | "clipboard_read"
  | "clipboard_write"
  /**
   * Live video of the token's window (docs/feat/live-lv1c.md). `stream_start`
   * needs a live LEASE token; `stream_stop` is idempotent and needs none.
   */
  | "stream_start"
  | "stream_stop"
  /**
   * The person's pause (feat/desktop-person-pause D5): show / clear the chip and
   * the menu's Resume/Stop. They carry no token: a paused session holds none.
   * Sent only to a helper whose probe said `controls.pause`.
   */
  | "pause_show"
  | "pause_clear"
  /** feat/desktop-whole-pc P1: a question opened / closed. Only with `controls.judge`. */
  | "asking"
  /**
   * feat/browser-person-pause D5: a token-free WATCH window on the same tap (a
   * person's input during it → `stopped{token: <watch id>}`). Carries NO
   * injection authority. Sent only to a helper whose probe said `controls.watch`.
   */
  | "watch"
  | "unwatch";

/** The ops this build sends. `list_windows` (the ASK) is a D0 op, not a helper op. */
export type DesktopHelperOp = (typeof DESKTOP_READ_OPS)[number] | DesktopActorOp;

/** May a link retry this op after the helper crashed? Only the read-only ones. */
export function isReadOnlyDesktopOp(op: DesktopHelperOp): boolean {
  return (DESKTOP_READ_OPS as readonly string[]).includes(op);
}

/** Every `probe` state that is not `ok`, plus the per-op failures. */
export const DESKTOP_STATE_CODES = [
  "no_desktop",
  "locked",
  "secure_desktop",
  "no_permission",
] as const;
export type DesktopStateCode = (typeof DESKTOP_STATE_CODES)[number];

/**
 * The other failures a helper may report. The last six are D3's: the latch
 * (`not_armed`, `stopped`), the re-checks before anything is posted (`moved`,
 * `covered`, `secure_input`, `password_field`) and the one-session rule (`busy`).
 */
export const DESKTOP_FAILURE_CODES = [
  "no_such_window",
  "bad_request",
  "internal",
  "not_armed",
  "stopped",
  "moved",
  /** feat/desktop-target-recheck: the node an input names changed since its tree. */
  "target_changed",
  "covered",
  "secure_input",
  "password_field",
  "busy",
  /** LV1c: this helper cannot stream (no media sidecar beside it). */
  "unsupported",
  /**
   * fix/desktop-background-windows D1: the helper could not bring the window to
   * the front for an op that needs the keyboard or the pointer (never a stop).
   */
  "not_focused",
  /** D2: a `desktop_type` by node whose field takes no value through accessibility. */
  "not_settable",
  /**
   * fix/desktop-sheet-dialog D3: the input would press a button of a dialog and
   * the request did not name exactly that button. Nothing (more) was done.
   */
  "dialog_choice",
] as const;

/** A rectangle in the desktop's global, scaled coordinate space. */
export const DesktopBounds = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});
export type DesktopBounds = z.infer<typeof DesktopBounds>;

/**
 * What an app IS, whatever the system language (docs/fix/desktop-app-identity.md):
 * one shape for both OSes.
 *
 * - `id`: macOS the bundle id; Windows a Store app's AUMID. Absent when the app
 *   has none (a bare executable, a classic Windows program).
 * - `file`: the file it runs from without `.app`/`.exe` (`Terminal`, `chrome`).
 * - `web`: the app declares itself a web browser: it opens `http` and `https`
 *   links AND hands the page it shows to other devices.
 * - `site`: the bundle is a site installed as an app (Chromium's shim, Safari's web
 *   app), by what it declares. macOS only; absent from an older helper, which
 *   means «an ordinary app», as before.
 * - `path`: the full path of that file. Never shown or sent to the model.
 * - `run`: the process, sent only when the file is not the whole story — a runtime
 *   (Java, Wine, Python) given a program to run. Grants only.
 *
 * `{}` means the helper could not tell what the app is, and so does a malformed
 * one: never-capture treats both as a match. ABSENT reaches the toolset only from
 * a test fake: `withIdentities` turns a real helper's missing one into `{}`.
 */
export const DesktopAppIdentity = z.object({
  id: z.string().min(1).optional(),
  file: z.string().min(1).optional(),
  web: z.literal(true).optional().catch(undefined),
  /** A site installed as an app (additive: an older helper never sends it = an ordinary app). */
  site: z.literal(true).optional().catch(undefined),
  path: z.string().min(1).optional(),
  run: z.number().int().optional(),
  /**
   * Other names the app is known by (fix/desktop-win-store-apps): for CLASSIFICATION only, never
   * shown and never part of a grant. A Store app's frame carries `ApplicationFrameHost` here, so an
   * entry written to cover every frame still does. One malformed entry spoils the whole identity.
   */
  names: z.array(z.string().min(1)).optional(),
});
export type DesktopAppIdentity = z.infer<typeof DesktopAppIdentity>;
const IDENTITY = DesktopAppIdentity.optional().catch({});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const identified = (value: unknown): unknown =>
  isObject(value) && value.identity === undefined ? { ...value, identity: {} } : value;

/**
 * A real helper's reply, with every MISSING identity made an unreadable one. This
 * protocol's helper always sends it, so its absence is a fault: falling back to
 * the display name would bring back, in silence, what the field is there to stop.
 */
export function withIdentities(op: DesktopHelperOp, result: unknown): unknown {
  if (!isObject(result)) return result;
  if (op === "shot" || op === "tree") return identified(result);
  if (op === "resolve" && result.app !== undefined) {
    return { ...result, app: identified(result.app) };
  }
  if (op === "windows" && Array.isArray(result.windows)) {
    return {
      ...result,
      windows: result.windows.map((row) =>
        isObject(row) && isObject(row.host)
          ? { ...(identified(row) as object), host: identified(row.host) }
          : identified(row),
      ),
    };
  }
  return result;
}

/** One window the helper reports. `browser` is TS's classification, never the helper's. */
export const DesktopWindowInfo = z.object({
  id: z.string().min(1),
  /** The app's DISPLAY name, in the system language: what a person reads. */
  app: z.string(),
  identity: IDENTITY,
  title: z.string().default(""),
  bounds: DesktopBounds,
  focused: z.boolean().default(false),
  /** No screen shows it: in the Dock, or (a Mac) any other reason, see `offScreen`. */
  minimized: z.boolean().default(false),
  /** A Mac's reason for `minimized`. Additive, no protocol bump; Windows sends none. */
  offScreen: z.enum(["minimized", "hidden", "space", "unknown"]).optional().catch(undefined),
  /** The display it sits on; absent when the helper does not say. */
  display: z.string().optional(),
  /**
   * The app a macOS system service's window works for (an open/save panel).
   * Additive, no protocol bump; a malformed one is dropped, the window kept.
   */
  host: z
    .object({ app: z.string().min(1), identity: IDENTITY })
    .optional()
    .catch(undefined),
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
  /** A tab, on Windows: is it the selected one? (A Mac says it in `value`.) */
  selected: z.boolean().optional(),
  /** The helper says this is a password field: TS drops its value, whatever it sent. */
  password: z.boolean().optional(),
});
export type DesktopNodeInfo = z.infer<typeof DesktopNodeInfo>;

// ---- results -----------------------------------------------------------------

/** The TCC grants a helper holds for ITSELF (D2 decision 3). Optional: a D1 fake omits it. */
export const DesktopGrants = z.object({
  screenRecording: z.boolean(),
  accessibility: z.boolean(),
  /**
   * fix/desktop-input-monitoring (additive): the third grant, which only the
   * ACTING tools need (the event tap). Absent → «not reported», never «denied».
   */
  inputMonitoring: z.boolean().optional(),
});
export type DesktopGrants = z.infer<typeof DesktopGrants>;

/**
 * The two OS controls the ACTING tools need (D3, O4): the global hotkey (the
 * kill switch) and the session event tap ("any input of yours stops it"). A
 * strip schema turns an absent answer into `false`, so a D2 helper offers no
 * acting tools at all (fail closed).
 */
export const DesktopControls = z.object({
  hotkey: z.boolean().default(false),
  inputTap: z.boolean().default(false),
  /**
   * feat/desktop-person-pause D5 (additive): the person's input PAUSES (the
   * helper watches pointer moves for a `pausable` arm, shows `pause_show`'s chip
   * and sends `pause_answer`). Absent → `false`: today's stop.
   */
  pause: z.boolean().default(false),
  /**
   * feat/browser-person-pause D5 (additive): the helper takes token-free
   * `watch`/`unwatch` windows on its tap. Absent → `false`: no watch is sent.
   */
  watch: z.boolean().default(false),
  /**
   * feat/desktop-whole-pc P1 (additive): the helper judges a person's input by the
   * open questions too (`asking`). Absent → `false`: no `asking` is sent.
   */
  judge: z.boolean().default(false),
});
export type DesktopControls = z.infer<typeof DesktopControls>;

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
  /** D3 (additive, no protocol bump): the kill switch and the input tap. Absent → neither exists. */
  controls: DesktopControls.optional(),
  /** LV1c (additive): the helper can stream a leased window (its media sidecar exists). */
  stream: z.boolean().optional(),
  /** feat/desktop-live-view-manual (additive): the helper accepts `arm` kind `view`. */
  view: z.boolean().optional(),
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
  identity: IDENTITY,
  /** base64 PNG or JPEG. */
  data: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type DesktopShotResult = z.infer<typeof DesktopShotResult>;

export const DesktopTreeResult = z.object({
  window: z.string().min(1),
  app: z.string(),
  identity: IDENTITY,
  /** feat/desktop-target-recheck D1: the owner pid the tree was read from. */
  pid: z.number().int().nonnegative(),
  nodes: z.array(DesktopNodeInfo).default([]),
  /** The helper's tree walked further than `maxNodes`. */
  truncated: z.boolean().default(false),
});
export type DesktopTreeResult = z.infer<typeof DesktopTreeResult>;

/**
 * What a browser window shows (feat/never-capture-origins OD6): facts only.
 * `pages` has one address for EVERY page side by side in the window, `""` for one
 * that gives none (a page loading, a covered window on Windows) and for a part
 * of the window the helper could not finish reading. Empty: no page was found.
 * Core's `pagesVerdict` decides.
 *
 * `panel`: the browser's own native panel or dialog (save, open, print), which has
 * no page: `pages` are then those of the window it BELONGS to, as the system tells
 * it (its sheet, its owner), and empty when that is not known.
 */
export const DesktopPageResult = z.object({
  window: z.string().min(1),
  app: z.string(),
  title: z.string().default(""),
  pages: z.array(z.string()).default([]).catch([]),
  panel: z.boolean().default(false).catch(false),
  /**
   * The window has NO web page in it and shows the browser's own controls (toolbar,
   * address field): the browser's own page, e.g. Safari's start page. Decided by
   * structure in the helper, only for a window that is not a panel and whose
   * `pages` are empty; never a title, never a word.
   */
  own: z.boolean().default(false).catch(false),
  /**
   * The window is between two pages: what it draws may still be of the page before the
   * ones named (it has not loaded, or its parts name different pages). No look until it
   * is over. Absent: the helper has no sign of it.
   */
  loading: z.boolean().default(false).catch(false),
  /**
   * A page in it has not loaded, though it was found drawn by its text: the picture may
   * still be of a page much like it. Absent: the helper does not judge by pictures.
   */
  unloaded: z.boolean().default(false).catch(false),
});
export type DesktopPageResult = z.infer<typeof DesktopPageResult>;

/** `clipboard_read`: the pasteboard's text (untrusted: an app put it there). */
export const DesktopClipboardResult = z.object({ text: z.string().default("") });
export type DesktopClipboardResult = z.infer<typeof DesktopClipboardResult>;

/**
 * Is someone at this computer (feat/desktop-whole-pc D4)? Facts only; core's
 * `presence` judges them. `hidIdleMs` is absent when the helper knows no input
 * that was not its own. Additive, so no protocol bump: a helper without the op
 * answers `bad_request`, which reads as «not present».
 */
export const DesktopPresenceResult = z.object({
  onConsole: z.boolean(),
  screenLocked: z.boolean(),
  hidIdleMs: z.number().min(0).optional(),
});
export type DesktopPresenceResult = z.infer<typeof DesktopPresenceResult>;

/**
 * An `input` op's reply (fix/desktop-background-windows D2): which way the
 * helper carried it out — through accessibility with no focus change
 * (`background`) or after bringing the window to the front (`front`). Absent or
 * malformed: the tool says nothing about it. `leftOut`: how many characters at the
 * start of a typed text were not typed (no event may begin with a newline or a tab).
 * `pressedReturn`: a last newline in a name field was pressed as Return.
 */
export const DesktopInputResult = z.object({
  path: z.enum(["background", "front"]).optional().catch(undefined),
  leftOut: z.number().int().nonnegative().optional().catch(undefined),
  pressedReturn: z.boolean().optional().catch(undefined),
});
export type DesktopInputResult = z.infer<typeof DesktopInputResult>;

/**
 * A `close` op's reply: is the window gone? An app may ask to save first. Absent from a helper
 * that does not look (Windows).
 */
export const DesktopCloseResult = z.object({
  closed: z.boolean().optional().catch(undefined),
  /** `false`: nothing was pressed (it was still leaving full screen, or gave no button). */
  pressed: z.boolean().optional().catch(undefined),
});
export type DesktopCloseResult = z.infer<typeof DesktopCloseResult>;

/**
 * A `launch` op's reply (D6): `name` is the RUNNING app's own name (the one its
 * windows are listed under), whatever spelling the model launched it by.
 */
export const DesktopLaunchResult = z.object({
  name: z.string().min(1).optional().catch(undefined),
  /** What that running app is, to carry the grant over to its windows. */
  identity: IDENTITY,
});
export type DesktopLaunchResult = z.infer<typeof DesktopLaunchResult>;

/**
 * A `resolve` op's reply: the app a `launch` of the same string would start,
 * read BEFORE the decision and starting nothing. No `app` = the helper knows
 * none by that string (its `launch` refuses it too).
 */
export const DesktopResolveResult = z.object({
  app: z.object({ name: z.string().default(""), identity: IDENTITY }).optional(),
});
export type DesktopResolveResult = z.infer<typeof DesktopResolveResult>;

// ---- requests ----------------------------------------------------------------

const REQUEST_ID = z.number().int().nonnegative();

export const DesktopProbeRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("probe"),
  protocol: z.number().int(),
});
export const DesktopWindowsRequest = z.object({ id: REQUEST_ID, op: z.literal("windows") });
export const DesktopPresenceRequest = z.object({ id: REQUEST_ID, op: z.literal("presence") });
export const DesktopShotRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("shot"),
  window: z.string().min(1),
  maxEdge: z.number().int().positive(),
});
/** Read-only: what would a `launch` of `app` start? */
export const DesktopResolveRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("resolve"),
  app: z.string().min(1),
});
export const DesktopTreeRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("tree"),
  window: z.string().min(1),
  maxNodes: z.number().int().positive(),
});
export const DesktopPageRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("page"),
  window: z.string().min(1),
});

// ---- D3: the acting requests -------------------------------------------------

/**
 * What one `input` op posts. `chords` are canonical and already classified by TS
 * (`core/src/desktop-keys.ts`): the helper posts exactly these, it decides
 * nothing; mouse coordinates are GLOBAL and computed by the tool from the last
 * shot of that window.
 */
/**
 * A node of the window's last `desktop_tree` (fix/desktop-background-windows
 * D2): the helper re-walks the tree with the same cap, takes node `i`, and
 * acts on it only if its pid, role, name and bounds (within 1) still match —
 * else it refuses `target_changed` (feat/desktop-target-recheck).
 */
export const DesktopNodeRef = z.object({
  i: z.number().int().nonnegative(),
  pid: z.number().int().nonnegative(),
  role: z.string(),
  name: z.string(),
  bounds: DesktopBounds,
  maxNodes: z.number().int().positive(),
});
export type DesktopNodeRef = z.infer<typeof DesktopNodeRef>;

/**
 * One button of a dialog (core's `DesktopDialogButton`). A helper that does not
 * know a fact leaves it out: it then reads as «not known», which is asked about.
 */
export const DesktopDialogButtonFact = z.object({
  label: z.string(),
  /** macOS `AXIdentifier`, Windows `AutomationId`. */
  id: z.string().default(""),
  default: z.boolean().default(false),
  cancel: z.boolean().default(false),
});

/**
 * What a decision about a dialog is made on (fix/desktop-sheet-dialog D3). The
 * SAME shape goes both ways: the `dialog_choice` refusal reports it, and the
 * input sent again names it (`input.choice`). The helper presses only if it finds
 * exactly this again (the order of `presses` aside), and only once.
 */
export const DesktopDialogNamed = z.object({
  /** The dialog's own identifier (macOS: `save-panel`, `open-panel`), else "". */
  dialog: z.string().default(""),
  /** How many buttons the dialog has; 0 when they cannot be read. */
  buttons: z.number().int().nonnegative().default(0),
  /** The buttons the input may press; empty = unreadable. */
  presses: z.array(DesktopDialogButtonFact),
});
export type DesktopDialogNamed = z.infer<typeof DesktopDialogNamed>;
const DesktopChoiceArg = DesktopDialogNamed.optional();

export const DesktopTypeArgs = z.object({
  kind: z.literal("type"),
  choice: DesktopChoiceArg,
  text: z.string().min(1).max(DESKTOP_TYPE_MAX_CHARS),
  /** D2/OD2: SET this field's value through accessibility (replaces it), in the background. */
  node: DesktopNodeRef.optional(),
});
export const DesktopKeysArgs = z.object({
  kind: z.literal("keys"),
  choice: DesktopChoiceArg,
  chords: z.array(z.string().min(1)).min(1),
});
export const DesktopMouseArgs = z.object({
  kind: z.literal("mouse"),
  choice: DesktopChoiceArg,
  action: z.enum(["move", "click", "double", "right", "drag", "scroll"]),
  /** Where the pointer goes first (a drag's start). */
  x: z.number(),
  y: z.number(),
  /** `drag`'s end. */
  toX: z.number().optional(),
  toY: z.number().optional(),
  /** `scroll`'s amount, in lines (positive = up). */
  deltaX: z.number().optional(),
  deltaY: z.number().optional(),
  /**
   * D2: the node `x`,`y` is the centre of. A `click` presses it in the
   * background when it can; otherwise the helper brings the window to the front
   * and clicks `x`,`y`.
   */
  node: DesktopNodeRef.optional(),
});
export const DesktopInputArgs = z.discriminatedUnion("kind", [
  DesktopTypeArgs,
  DesktopKeysArgs,
  DesktopMouseArgs,
]);
export type DesktopInputArgs = z.infer<typeof DesktopInputArgs>;

/**
 * Arm ONE token on the helper (O3): the window it may act on, whose session it
 * is (the indicator's label, and `busy`), and when the helper drops it by
 * itself. The helper never re-arms or extends on its own — only TS decides.
 */
export const DesktopArmRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("arm"),
  token: z.string().min(1),
  /** Absent for `launch`/clipboard: the token is not scoped to a window. */
  window: z.string().optional(),
  app: z.string().default(""),
  title: z.string().default(""),
  /** Whose token this is: the indicator names it, `busy` compares it. */
  session: z.string().default(""),
  /** `view` (feat/desktop-live-view-manual): a person's view-only token (never acts). */
  kind: z.enum(["lease", "once", "view"]),
  expiresInMs: z.number().int().positive(),
  /** feat/desktop-person-pause D5: the person's input on this token pauses (pointer moves count). */
  pausable: z.literal(true).optional(),
});
export const DesktopDisarmRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("disarm"),
  token: z.string().min(1),
});
export const DesktopInputRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("input"),
  token: z.string().min(1),
  window: z.string().min(1),
  /** The frame the caller's coordinates came from: the helper refuses `moved`. */
  expect: DesktopBounds.optional(),
  input: DesktopInputArgs,
});
export const DesktopFocusRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("focus"),
  token: z.string().min(1),
  window: z.string().min(1),
  expect: DesktopBounds.optional(),
});
export const DesktopCloseRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("close"),
  token: z.string().min(1),
  window: z.string().min(1),
});
export const DesktopLaunchRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("launch"),
  token: z.string().min(1),
  app: z.string().min(1),
  /** An argv array, never a shell string. */
  args: z.array(z.string()).default([]),
});
export const DesktopClipboardReadRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("clipboard_read"),
  token: z.string().min(1),
});
export const DesktopClipboardWriteRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("clipboard_write"),
  token: z.string().min(1),
  text: z.string(),
});

/** feat/desktop-person-pause D5: show the pause chip (`pause` = the id the answer names). */
export const DesktopPauseShowRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("pause_show"),
  pause: z.string().min(1),
  app: z.string().default(""),
  title: z.string().default(""),
  session: z.string().default(""),
  input: z.string().default(""),
  endsInMs: z.number().int().nonnegative(),
});
export const DesktopPauseClearRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("pause_clear"),
  pause: z.string().min(1),
});

/** feat/desktop-whole-pc P1: one of the model's questions opened or closed. No token. */
export const DesktopAskingRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("asking"),
  question: z.string().min(1),
  open: z.boolean(),
  expiresInMs: z.number().int().positive().optional(),
});

/** feat/browser-person-pause D5: watch the person's input; no token, no injection. */
export const DesktopWatchRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("watch"),
  watch: z.string().min(1),
  session: z.string().default(""),
  expiresInMs: z.number().int().positive(),
});
export const DesktopUnwatchRequest = z.object({
  id: REQUEST_ID,
  op: z.literal("unwatch"),
  watch: z.string().min(1),
});

export type DesktopRequest =
  | z.infer<typeof DesktopProbeRequest>
  | z.infer<typeof DesktopWindowsRequest>
  | z.infer<typeof DesktopPresenceRequest>
  | z.infer<typeof DesktopShotRequest>
  | z.infer<typeof DesktopTreeRequest>
  | z.infer<typeof DesktopPageRequest>
  | z.infer<typeof DesktopArmRequest>
  | z.infer<typeof DesktopDisarmRequest>
  | z.infer<typeof DesktopInputRequest>
  | z.infer<typeof DesktopFocusRequest>
  | z.infer<typeof DesktopCloseRequest>
  | z.infer<typeof DesktopLaunchRequest>
  | z.infer<typeof DesktopClipboardReadRequest>
  | z.infer<typeof DesktopClipboardWriteRequest>
  | z.infer<typeof DesktopPauseShowRequest>
  | z.infer<typeof DesktopPauseClearRequest>
  | z.infer<typeof DesktopWatchRequest>
  | z.infer<typeof DesktopUnwatchRequest>
  | z.infer<typeof DesktopAskingRequest>;

/** One request as the wire takes it: a single line, newline-terminated. */
export function encodeDesktopRequest(request: DesktopRequest): string {
  return `${JSON.stringify(request)}\n`;
}

// ---- replies -----------------------------------------------------------------

/**
 * `dialog_choice`'s body (fix/desktop-sheet-dialog D3): the dialog and the buttons
 * the input would press, the dialog's own text (shown, never judged), and for
 * `keys` how many chords were already posted.
 */
export const DesktopDialogRefusal = DesktopDialogNamed.extend({
  text: z.string().default(""),
  done: z.number().int().nonnegative().optional(),
});
export type DesktopDialogRefusal = z.infer<typeof DesktopDialogRefusal>;

export const DesktopHelperErrorBody = z.object({
  code: z.string().min(1),
  message: z.string().default(""),
  choice: DesktopDialogRefusal.optional().catch(undefined),
  /** A text cut short: how many of its UTF-16 units are done (sent, or left out). */
  typed: z.number().int().nonnegative().optional().catch(undefined),
  /** A name field's last newline is Return: it was NOT pressed (a Stop fell between). */
  returnLeft: z.boolean().optional().catch(undefined),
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

// ---- unsolicited events (D3) -------------------------------------------------

/**
 * The helper's own news, with no `id` so it can never be mistaken for a reply:
 * - `stopped`: the armed token is gone — the kill switch, the person's own input,
 *   the window closed, or the helper's expiry backstop. `reason` is
 *   `hotkey|menu|user-input|window-closed|expired` (`focus-lost` is no longer
 *   sent: fix/desktop-background-windows D1 — read as a non-person stop), plus
 *   `controls-lost` (d3b, O13): the OS took the event tap away, so no token can
 *   be trusted and the helper cleared them all;
 * - `extend`: a person pressed "+10 min" on the indicator (ONE person's click;
 *   no tool reaches this). TS validates the token and re-arms; the helper never
 *   extends by itself;
 * - `stream` (LV1c, docs/feat/live-lv1c.md): the live view of the token's window
 *   is `visible`, `hidden` (`reason` `window-hidden|screen-locked`) or `stopped`
 *   (`reason` `failed|lease-ended|stopped`). Sent only to a TS that started a
 *   stream; it is NEVER a lease event (the toolset routes it, OD-C1);
 * - `pause_answer` (feat/desktop-person-pause D5): a person answered the pause
 *   chip, menu or chord — `token` is the PAUSE id, `reason` `resume|stop`. A
 *   `stopped{user-input}` may carry `input` (`pointer|key|click|scroll|gesture`);
 * - `presence` (feat/desktop-whole-pc D7, `token` `*`): the `presence` facts may
 *   have changed, read them again. Sent only to a TS that asked for them (an
 *   older one ends the helper over an event it does not know).
 */
export const DesktopHelperEvent = z.object({
  event: z.enum(["stopped", "extend", "stream", "pause_answer", "presence"]),
  token: z.string().min(1),
  /** `format` (live-video-hd): the encoder's real `quality` + `width`/`height`; no visibility change. */
  state: z.enum(["visible", "hidden", "stopped", "format"]).optional(),
  reason: z.string().optional(),
  /** `stopped{user-input}`: which kind of the person's input (validated by `inputKindOf`). */
  input: z.string().max(16).optional().catch(undefined),
  /** `stream` + `stopped{failed}`: what failed, a fixed token for the daemon's log. */
  detail: z
    .string()
    .regex(/^[a-z0-9-]{1,32}$/)
    .optional()
    .catch(undefined),
  quality: z.enum(["auto", "hd"]).optional().catch(undefined),
  width: z.number().int().positive().optional().catch(undefined),
  height: z.number().int().positive().optional().catch(undefined),
});
export type DesktopHelperEvent = z.infer<typeof DesktopHelperEvent>;
/** The `token` of a `stopped` about no one token: the kill switch, a locked screen. */
export const DESKTOP_EVERYTHING = "*";

/**
 * One stdout line → an event, or `null` when it is not one. PURE and disjoint
 * from `parseDesktopReply` (an event carries no `id`): the link tries THIS first,
 * because a line that is not a reply kills the child.
 */
export function parseDesktopEvent(line: string): DesktopHelperEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const parsed = DesktopHelperEvent.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** The one event line the helper writes. */
export function encodeDesktopEvent(event: DesktopHelperEvent): string {
  return `${JSON.stringify(event)}\n`;
}

/** A failure the helper reported, carried as an Error by the link (its `code` intact). */
export class DesktopHelperError extends Error {
  readonly code: string;
  /** `dialog_choice` only: what the refused input would have pressed. */
  readonly choice?: DesktopDialogRefusal;
  /** A text cut short: how many of its UTF-16 units are done. */
  readonly typed?: number;
  /** A name field's Return did not follow the name (a Stop fell between). */
  readonly returnLeft?: boolean;
  constructor(
    code: string,
    message: string,
    choice?: DesktopDialogRefusal,
    typed?: number,
    returnLeft?: boolean,
  ) {
    super(message === "" ? code : message);
    this.name = "DesktopHelperError";
    this.code = code;
    if (choice !== undefined) {
      this.choice = choice;
    }
    if (typed !== undefined) {
      this.typed = typed;
    }
    if (returnLeft !== undefined) {
      this.returnLeft = returnLeft;
    }
  }
}

/**
 * The dialog button(s) a refused input would press, or `undefined` for any other
 * failure. A refusal that does not say (an unreadable dialog, a malformed body)
 * is an EMPTY choice, which `asksBeforePressing` asks about: never «no dialog».
 */
export function dialogChoiceOf(error: unknown): DesktopDialogRefusal | undefined {
  if (!(error instanceof DesktopHelperError) || error.code !== "dialog_choice") {
    return undefined;
  }
  return error.choice ?? { dialog: "", buttons: 0, presses: [], text: "" };
}

const STATE_REASONS: Readonly<Record<DesktopStateCode, string>> = {
  no_desktop: "no desktop session",
  locked: "screen locked",
  secure_desktop: "secure desktop",
  no_permission: "permission missing",
};

/** The Mac helper's own words (`NOT_ON_SCREEN`) for a window that exists and no screen shows. */
export const NOT_ON_SCREEN = "not on the screen";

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
  // D3: the latch, the re-checks and the one-session rule, in the model's words.
  if (code === "stopped") {
    const why = detail?.trim() ?? "";
    return why === "" ? "stopped by the user" : `stopped by the user (${why})`;
  }
  if (code === "not_armed") {
    const why = detail?.trim() ?? "";
    return why === ""
      ? "the helper had nothing armed for that action — nothing was done"
      : `the helper had nothing armed for that action (${why}) — nothing was done`;
  }
  if (code === "moved") {
    return "the window moved or resized since its screenshot — take a new one";
  }
  if (code === "target_changed") {
    // The helper's detail is field names only; keep just the known words, so
    // nothing app-supplied can ride along.
    const known = ["pid", "role", "name", "frame", "gone"];
    const words = (detail ?? "")
      .split(",")
      .map((word) => word.trim())
      .filter((word) => known.includes(word));
    const which = words.length === 0 ? "" : ` (${words.join(", ")})`;
    return `that node changed since its desktop_tree${which} — nothing was done; take a new desktop_tree`;
  }
  if (code === "covered") {
    // The helper's own words (`NODE_OUT_OF_VIEW`); nothing app-supplied rides along.
    if (detail?.includes("scroll it into view") === true) {
      return "that node is out of view in its window — nothing was done; scroll it into view, then take a new desktop_tree";
    }
    return "another window covers that spot — take a new screenshot";
  }
  if (code === "secure_input") {
    return "secure keyboard entry is on, so typing into that window is refused";
  }
  if (code === "password_field") {
    return "that is a password field — tentacle never types into one";
  }
  if (code === "busy") {
    return "another session is controlling the desktop";
  }
  if (code === "not_focused") {
    if (detail?.includes(NOT_ON_SCREEN) === true) {
      return "that window is open but not on the screen (another Space, minimized, or its app is hidden) — nothing was done; do not restart the app: bring the window back with desktop_focus, then try again";
    }
    return "could not bring the window to the front — nothing was done; try again, or act on a node from desktop_tree";
  }
  if (code === "not_settable") {
    // The helper's own words (`ITEM_NAME_NOT_A_FIELD`).
    if (detail?.includes("name of an item") === true) {
      return "that is the name of an item (a file), not a field — nothing was done; to rename it: click it once with desktop_mouse node (not if it is already selected: a second click opens its name field), press enter with desktop_keys if no name field is open and wait a moment, look: only if a name field is open press cmd+a, desktop_type the whole new name without node, press enter";
    }
    return "that field takes no value in the background — click it with desktop_mouse node, then desktop_type without node";
  }
  if (code === "dialog_choice") {
    // The tool decides the first one itself: only a SECOND, different one gets here.
    return "the dialog changed — nothing more was done, look again";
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
  | {
      readonly offered: true;
      /**
       * The host's OS as the helper reported it (feat d5, OD13): it picks the
       * chord table the `desktop_keys` tool decides with. Windows' helper needs
       * no TCC grant, so `grants` is absent there and this is the only OS fact
       * the toolset takes.
       */
      readonly os: DesktopProbeResult["os"];
      /**
       * O4 (d3b): may this host offer the ACTING seven? Only with a live kill
       * switch AND a live input tap; when false the read-only three stay.
       */
      readonly actions: boolean;
      /** Why they are off, in the helper's own terms — `desktop status` prints it. */
      readonly actionsReason?: string;
      /** LV1c: the helper can stream a leased window. Present (true) only then. */
      readonly stream?: true;
      /** feat/desktop-live-view-manual: the helper accepts a person's view-only arm. */
      readonly view?: true;
      /** feat/desktop-person-pause: the acting helper can PAUSE on the person's input. */
      readonly pause?: true;
      /** feat/browser-person-pause: the helper takes `watch` windows (with `pause` only). */
      readonly watch?: true;
      /** feat/desktop-whole-pc P1: the helper judges an input by the open questions too. */
      readonly judge?: true;
    }
  | { readonly offered: false; readonly reason: string };

/**
 * May this host offer the `desktop` group? `offered` only for a helper that
 * speaks this protocol AND reports a usable desktop; every other answer names
 * WHY in one clause (D2's `tentacle desktop status` shows the same string).
 * The ACTING seven are a second question (`actions`, O4): a helper that cannot
 * be stopped is offered, read-only.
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
      const actions = controlsReady(outcome.probe);
      const os = outcome.probe.os;
      const stream = outcome.probe.stream === true ? { stream: true as const } : {};
      const view = outcome.probe.view === true ? { view: true as const } : {};
      const pause = outcome.probe.controls?.pause === true ? { pause: true as const } : {};
      const watch =
        outcome.probe.controls?.pause === true && outcome.probe.controls.watch === true
          ? { watch: true as const }
          : {};
      const judge = outcome.probe.controls?.judge === true ? { judge: true as const } : {};
      return actions
        ? { offered: true, actions, os, ...stream, ...view, ...pause, ...watch, ...judge }
        : {
            offered: true,
            actions,
            os,
            actionsReason: controlsMissingReason(outcome.probe),
            ...stream,
            ...view,
          };
    }
  }
}

/** O4: may this host offer the ACTING tools? Both controls, or none of them. */
export function controlsReady(probe: DesktopProbeResult): boolean {
  return probe.controls?.hotkey === true && probe.controls?.inputTap === true;
}

/** Why the acting tools are off, naming each missing control (`desktop status`). */
export function controlsMissingReason(probe: DesktopProbeResult): string {
  const missing = [
    ...(probe.controls?.hotkey === true ? [] : ["hotkey"]),
    ...(probe.controls?.inputTap === true ? [] : ["event tap"]),
  ];
  if (missing.length === 0) return "";
  const base = `kill switch unavailable (${missing.join(", ")})`;
  // The tap is created but never enabled without Input Monitoring: name the grant.
  return probe.controls?.inputTap !== true && probe.grants?.inputMonitoring === false
    ? `${base}: Input Monitoring not granted`
    : base;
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
  // Names no other app has. A browser with a common word for a name (Dia, Orion,
  // Zen, Comet) is known by its id below, so an unrelated «Dia» is not one.
  "DuckDuckGo",
  "Tor Browser",
  "Zen Browser",
  "ChatGPT Atlas",
];

/**
 * Browsers by bundle id, the channel suffixes included (`com.google.Chrome.beta`).
 * The whole id or one followed by a dot, except `.app.…`: that is ONE web app
 * installed from Chrome, with its own window and no tabs.
 */
const BROWSER_BUNDLE_IDS: readonly string[] = [
  "com.google.chrome",
  "org.chromium.chromium",
  "com.apple.safari",
  "com.apple.safaritechnologypreview",
  "org.mozilla.firefox",
  "org.mozilla.firefoxdeveloperedition",
  "org.mozilla.nightly",
  "org.mozilla.tor",
  "com.microsoft.edgemac",
  "com.brave.browser",
  "company.thebrowser.browser",
  "company.thebrowser.dia",
  "com.operasoftware.opera",
  "com.operasoftware.operagx",
  "com.vivaldi.vivaldi",
  "com.duckduckgo.macos.browser",
  "com.kagi.kagimacos",
  "app.zen-browser.zen",
  "ai.perplexity.comet",
  "com.openai.atlas",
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
  if (
    BROWSER_BUNDLE_IDS.some(
      (id) => key === id || (key.startsWith(`${id}.`) && !key.slice(id.length).includes(".app.")),
    )
  ) {
    return true;
  }
  return BROWSER_APP_NAMES.some((name) => desktopAppKey(name) === key);
}

/**
 * The browsers the CHROME EXTENSION can drive (Q1, fix/desktop-browser-routing):
 * macOS Chrome only, and Chrome + Chromium on Windows
 * (`packages/cli/src/browser-install*.ts`). A window of one of these, with the
 * extension linked, is never acted on by the desktop tools — the browser tools
 * are. Safari, Firefox, Edge, Arc, Brave and Canary are still browsers (never
 * leased), but no extension reaches them: an act there asks EVERY time.
 */
const EXTENSION_BROWSER_APP_NAMES: readonly string[] = ["Google Chrome", "Chrome", "Chromium"];

/** The Windows executable stems of the same (never Canary's `chrome_proxy`). */
const EXTENSION_BROWSER_EXE_STEMS: readonly string[] = ["chrome", "chromium"];

/** Their bundle ids, whole (Canary and Chrome's web apps have longer ones). */
const EXTENSION_BROWSER_BUNDLE_IDS: readonly string[] = [
  "com.google.chrome",
  "org.chromium.chromium",
];

/** Can the browser tools act on this app's browser? (`isBrowserApp` ⊆ is not enough.) */
export function isExtensionBrowserApp(app: string): boolean {
  const key = desktopAppKey(app);
  if (EXTENSION_BROWSER_EXE_STEMS.includes(key) || EXTENSION_BROWSER_BUNDLE_IDS.includes(key)) {
    return true;
  }
  return EXTENSION_BROWSER_APP_NAMES.some((name) => desktopAppKey(name) === key);
}

/**
 * The apps whose window can ANSWER tentacle's own permission prompt: a terminal
 * emulator (a TUI's "y") and an IDE (its own dialog). A window of one is never
 * leased (D0 rule 5b) — a lease on it would let the model approve its own hard
 * ask. `isTerminalApp` below matches these names (case- and punctuation-free,
 * a Windows `.exe` stem accepted) and their bundle ids / `.app` paths.
 */
export const TERMINAL_APP_NAMES: readonly string[] = [
  // Terminal emulators.
  "Terminal",
  "iTerm",
  "iTerm2",
  "Ghostty",
  "WezTerm",
  "kitty",
  "Alacritty",
  "Warp",
  "Hyper",
  "Tabby",
  // IDEs and editors that host a terminal or answer a dialog of their own.
  "Visual Studio Code",
  "Code",
  "Cursor",
  "Windsurf",
  "Zed",
  "IntelliJ IDEA",
  "IntelliJ IDEA Ultimate",
  "PyCharm",
  "WebStorm",
  "GoLand",
  "CLion",
  "RubyMine",
  "PhpStorm",
  "Rider",
  "DataGrip",
  "Android Studio",
  "Fleet",
  // Windows (docs/feat/desktop-auto-accept.md, Review round 3 MEDIUM): a shell or
  // its host IS a terminal — `launch` of one with argv runs commands outside the
  // shell gate, exactly the macOS Terminal class. `.exe` stems; Store/AUMID ids
  // and script targets are matched below.
  "cmd",
  "powershell",
  "powershell_ise",
  "pwsh",
  "wt",
  "WindowsTerminal",
  "conhost",
  "OpenConsole",
  "bash",
  "sh",
  "zsh",
  "wsl",
  "wslhost",
  "ubuntu",
  "debian",
  "kali",
  "mintty",
  "git-bash",
  "cscript",
  "wscript",
  "mshta",
];

/** Windows ids whose app is a shell whatever the tail says (Store AUMIDs: `Microsoft.WindowsTerminal_8wekyb3d8bbwe!App`). */
const TERMINAL_ID_PREFIXES: readonly string[] = [
  "microsoft.windowsterminal",
  "microsoft.powershell",
  "microsoft.windowscommandprompt",
  "canonicalgrouplimited.ubuntu",
  "%comspec%",
  "$env:comspec",
];

/** A launch target that is a script/shortcut: it runs commands (or any app) whatever its name. */
const SCRIPT_TARGET = /\.(bat|cmd|ps1|psm1|vbs|vbe|wsf|wsh|lnk)(\s|"|'|$)/i;

/** A spelling folded to letters and digits: `Visual Studio Code` = `VSCode` = `code.exe`. */
function appToken(form: string): string {
  return form.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Ids whose app is a terminal/IDE whatever the tail says. A prefix only where ONE
 * maker owns it: `com.todesktop.` is a build service's (a calendar, a text editor
 * and Cursor all ship under it), so Cursor is named by its whole id.
 */
const TERMINAL_BUNDLE_IDS: readonly string[] = ["com.todesktop.230313mzl4w4u92"];
const TERMINAL_BUNDLE_PREFIXES: readonly string[] = ["com.jetbrains.", "dev.warp.warp"];
/** JetBrains' apps that are neither an IDE nor a terminal. */
const NOT_TERMINAL_BUNDLE_IDS: readonly string[] = [
  "com.jetbrains.toolbox",
  "com.jetbrains.space.desktop",
];

/** Every token a terminal/IDE is also spelled by: the names, plus what a bundle id's tail says. */
const TERMINAL_APP_TOKENS: ReadonlySet<string> = new Set([
  ...TERMINAL_APP_NAMES.map(appToken),
  "vscode", // com.microsoft.VSCode
  "intellij", // com.jetbrains.intellij
]);

/**
 * Every name `app` may be spelled by: its own form, the stem of a path, one
 * without `.app`/`.exe`, and each tail of a bundle id (`com.microsoft.VSCode`
 * → `VSCode`, `com.google.android.studio` → `androidstudio`).
 */
function appForms(app: string): readonly string[] {
  const forms = new Set<string>([app.trim()]);
  // A quoted path or a command line (`"C:\Windows\System32\cmd.exe" /k`, `cmd /c x`):
  // the program is the quoted run, else the first word.
  const program = /^\s*["']([^"']+)["']/.exec(app)?.[1] ?? app.trim().split(/\s+/)[0];
  if (program !== undefined && program !== "") {
    forms.add(program);
  }
  for (const form of [...forms]) {
    const cut = Math.max(form.lastIndexOf("/"), form.lastIndexOf("\\"));
    if (cut >= 0) {
      forms.add(form.slice(cut + 1));
    }
  }
  for (const form of [...forms]) {
    const stem = form.replace(/\.(app|exe)$/i, "");
    if (stem !== form) {
      forms.add(stem);
    }
  }
  for (const form of [...forms]) {
    if (/\s/.test(form) || !form.includes(".")) {
      continue;
    }
    const parts = form.split(".").filter((part) => part !== "");
    for (let from = 0; from < parts.length; from += 1) {
      forms.add(parts.slice(from).join(""));
    }
  }
  return [...forms];
}

/**
 * Is this app one that can answer tentacle's own prompts? Asked of a window's
 * app name AND of a launch's argument, which may be a bundle id or a `.app`
 * path (`com.apple.Terminal`, `/Applications/Utilities/Terminal.app`) — the
 * same class, or one approval would lend every later launch of it.
 */
export function isTerminalApp(app: string): boolean {
  const id = app.trim().toLowerCase();
  if (NOT_TERMINAL_BUNDLE_IDS.includes(id)) {
    return false;
  }
  if (
    TERMINAL_BUNDLE_IDS.includes(id) ||
    TERMINAL_BUNDLE_PREFIXES.some((prefix) => id.startsWith(prefix)) ||
    TERMINAL_ID_PREFIXES.some((prefix) => id.startsWith(prefix)) ||
    SCRIPT_TARGET.test(id)
  ) {
    return true;
  }
  return appForms(app).some((form) => {
    const token = appToken(form);
    return token !== "" && TERMINAL_APP_TOKENS.has(token);
  });
}
