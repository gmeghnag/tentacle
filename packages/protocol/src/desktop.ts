/**
 * Desktop control as a client sees it (docs/feat/desktop-control-d4.md): the
 * banner's state for a session's live control lease, and the three methods a
 * paired device uses on it. Full state in an update/snapshot, never a delta.
 */
import { z } from "zod";

/**
 * The live video quality the phone chooses (docs/feat/live-video-hd.md): a
 * NAMED profile, never numbers; the helper owns its caps. An unknown value is
 * dropped on parse (`.catch`), so it reads as `auto`.
 */
export const DESKTOP_LIVE_QUALITIES = ["auto", "hd"] as const;
export const DesktopLiveQualitySchema = z.enum(DESKTOP_LIVE_QUALITIES);
export type DesktopLiveQuality = z.infer<typeof DesktopLiveQualitySchema>;

/** A live lease, as the banner shows it. The helper token never leaves the daemon. */
export const DesktopLeaseViewSchema = z.object({
  /** Minted per lease by the daemon; what stop/extend/thumbnail name. */
  leaseId: z.string().min(1).max(128),
  /** Who holds control ("project · the session's title"). */
  holder: z.string(),
  app: z.string(),
  /** The window's own title: untrusted text, a client sanitizes what it shows. */
  title: z.string(),
  windowId: z.string(),
  /**
   * Time left, measured by the daemon at send (O5): a client's deadline is its
   * own receipt time plus this, never the computer's wall clock.
   */
  expiresInMs: z.number().int().min(0),
  /** How many times a person extended it: what an extend echoes back as `seen`. */
  extensions: z.number().int().min(0),
  /**
   * Live video of the leased window (docs/feat/live-lv1c.md): present only when
   * `desktop.liveVideo` is on AND the helper can stream. `state` is the running
   * stream's (absent = none running); `reason` a fixed token (`window-hidden`, …).
   */
  live: z
    .object({
      available: z.literal(true),
      state: z.enum(["visible", "hidden"]).optional(),
      reason: z.string().max(64).optional(),
      /**
       * live-video-hd: what the Mac's encoder ACTUALLY runs (the profile after
       * any step-down, and the encoded size), reported once it has settled.
       * Absent until then (and from an older daemon): a client never claims HD
       * without it. An unknown value reads as absent.
       */
      quality: DesktopLiveQualitySchema.optional().catch(undefined),
      width: z.number().int().positive().optional().catch(undefined),
      height: z.number().int().positive().optional().catch(undefined),
      /**
       * This lease took over a kept picture (`kept.viewId`): the phone streaming
       * THAT one goes on with the same stream, now under this lease's id.
       */
      continues: z.string().min(1).max(128).optional().catch(undefined),
    })
    .optional(),
});
export type DesktopLeaseView = z.infer<typeof DesktopLeaseViewSchema>;

/**
 * feat/desktop-person-pause D4: the person's input PAUSED desktop control and
 * the turn waits for their Resume or Stop. `title` is untrusted (the window's).
 * `input` is `pointer|key|click|scroll|gesture` or `""`; `endsInMs` counts down
 * to the 2-min cap; `leaseId` names the paused lease (absent: a lent one-shot).
 */
export const DesktopPauseViewSchema = z.object({
  pauseId: z.string().min(1).max(128),
  holder: z.string(),
  app: z.string(),
  title: z.string(),
  input: z.string().max(16),
  endsInMs: z.number().int().min(0),
  leaseId: z.string().min(1).max(128).optional(),
});
export type DesktopPauseView = z.infer<typeof DesktopPauseViewSchema>;

/**
 * feat/desktop-whole-pc D7: the person allowed the whole computer until it runs
 * out. `consentId` is what `session/desktop_lease_stop` names to end it;
 * `suspended` (an unknown word reads as absent) = kept, but apps ask again for now.
 */
export const DesktopWholePcViewSchema = z.object({
  consentId: z.string().min(1).max(128),
  expiresInMs: z.number().int().min(0),
  suspended: z.enum(["idle", "remote"]).optional().catch(undefined),
});
export type DesktopWholePcView = z.infer<typeof DesktopWholePcViewSchema>;

/** The running stream of a view (a person's, or a kept picture), as a lease's `live`. */
export const DesktopViewLiveSchema = z.object({
  state: z.enum(["visible", "hidden"]).optional(),
  reason: z.string().max(64).optional(),
  quality: DesktopLiveQualitySchema.optional().catch(undefined),
  width: z.number().int().positive().optional().catch(undefined),
  height: z.number().int().positive().optional().catch(undefined),
});
export type DesktopViewLive = z.infer<typeof DesktopViewLiveSchema>;

/** A person's view as every client of the session sees it (no title). */
export const DesktopPersonViewSchema = z.object({
  /** Minted by the daemon; what live start/stop/ice, lease stop and extend name. */
  viewId: z.string().min(1).max(128),
  /** The watching device's name (absent: the client says «a phone» in its own words). */
  device: z.string().max(64).optional(),
  app: z.string(),
  expiresInMs: z.number().int().min(0),
  extensions: z.number().int().min(0),
  /** The running stream's state, as for a lease's `live` (absent = none running). */
  live: DesktopViewLiveSchema.optional(),
});
export type DesktopPersonView = z.infer<typeof DesktopPersonViewSchema>;

/**
 * `phoneView`: can a paired phone watch now, the view running, and why the last
 * ended. `why` is a fixed token (open: newer daemons): `off` | `no-helper` |
 * `no-stream` | `old-helper`. `ended`: a view end reason (`hotkey`, `menu`,
 * `expired`, `idle`, `detached`, `superseded`, `window-closed`, `closed`, …).
 */
export const DesktopPhoneViewStateSchema = z.object({
  available: z.boolean(),
  why: z.string().max(32).optional(),
  view: DesktopPersonViewSchema.optional(),
  ended: z.string().max(32).optional(),
});
export type DesktopPhoneViewState = z.infer<typeof DesktopPhoneViewStateSchema>;

/**
 * A lease's live picture that goes on after the model gave up
 * (docs/fix/live-video-encoder.md): the person touched the computer and nobody
 * resumed. View only. `leaseId` names the lease whose stream it is: ONLY the phone
 * that was streaming that lease goes on with it, under `viewId`; to anyone else it
 * is another phone's. NEVER a title. `expiresInMs` counts to 30 min from the pause.
 */
export const DesktopKeptPictureSchema = z.object({
  /** What live stop and lease stop name from now on. */
  viewId: z.string().min(1).max(128),
  leaseId: z.string().min(1).max(128),
  app: z.string(),
  expiresInMs: z.number().int().min(0),
  live: DesktopViewLiveSchema.optional(),
});
export type DesktopKeptPicture = z.infer<typeof DesktopKeptPictureSchema>;

/** The banner's whole state: the live lease or none, and why the last one ended. */
/**
 * feat/desktop-whole-pc P1: the last REAL end of a session's control and how long
 * ago: `kill-switch`, `stop`, `controls-lost`, `locked`, `pause-timeout` (nobody
 * answered the pause), `helper-exited` (open: newer daemons add more). A pause itself is never one. Display only.
 */
export const DesktopRealEndSchema = z.object({
  by: z.string().max(32),
  agoMs: z.number().int().min(0),
});
export type DesktopRealEnd = z.infer<typeof DesktopRealEndSchema>;

export const DesktopLeaseStateSchema = z.object({
  /** Display only: with or without a lease (an older client strips it). */
  wholePc: DesktopWholePcViewSchema.optional(),
  lease: DesktopLeaseViewSchema.optional(),
  /** Why the session's last lease ended (a `LeaseEndReason`; open: newer daemons). */
  ended: z.string().optional(),
  /** feat/desktop-person-pause: present while paused (an older client strips it). */
  paused: DesktopPauseViewSchema.optional(),
  /**
   * feat/desktop-live-view-manual: a paired phone watching a Mac window WITHOUT
   * the model (view only). Absent from an older daemon (and stripped by an older
   * client). NEVER a window title: this state reaches every client of the session.
   */
  phoneView: DesktopPhoneViewStateSchema.optional().catch(undefined),
  /** The picture the last lease left on (absent: none; an older client strips it). */
  kept: DesktopKeptPictureSchema.optional().catch(undefined),
  /**
   * The picture the model left on was ended by its SITE, not by anyone's Stop: `never-page`
   * (a site the person listed) or `page-unknown` (a page nobody could name). A word the
   * phone says; an older client strips it. Absent until it happens.
   */
  pictureEnded: z.string().max(32).optional().catch(undefined),
  /**
   * feat/desktop-whole-pc P1: the last REAL end of the session's control and how long
   * ago: `kill-switch`, `stop`, `controls-lost`, `locked` (open: newer daemons add
   * more). A pause is never one. Display only; an older client strips it.
   */
  stopped: DesktopRealEndSchema.optional().catch(undefined),
  /**
   * feat/desktop-whole-pc P4: the person's own config says that under auto-accept no app
   * is asked about (`desktop.autoAllowApps`), and no stop took it back for this session.
   * Display only: nothing can be turned on from here. An older client strips it.
   */
  unasked: z.literal(true).optional().catch(undefined),
});
export type DesktopLeaseState = z.infer<typeof DesktopLeaseStateSchema>;

export const DESKTOP_WINDOWS_REASONS = ["disabled", "unsupported", "locked", "failed"] as const;

/** `session/desktop_windows` (feat/desktop-live-view-manual): DEVICE ONLY. */
export const DesktopWindowsParamsSchema = z.object({ sessionId: z.string().min(1) });
export type DesktopWindowsParams = z.infer<typeof DesktopWindowsParamsSchema>;

/** One window the person may watch. The title goes only to the asking device (E2E). */
export const DesktopWindowRowSchema = z.object({
  id: z.string().min(1).max(64),
  app: z.string().max(256),
  title: z.string().max(1024),
  width: z.number().int().min(0),
  height: z.number().int().min(0),
  focused: z.boolean(),
});
export type DesktopWindowRow = z.infer<typeof DesktopWindowRowSchema>;

export const DesktopWindowsResultSchema = z.object({
  ok: z.boolean(),
  windows: z.array(DesktopWindowRowSchema).optional(),
  /** Minimised / on another Space / off screen: not watchable now. */
  hiddenCount: z.number().int().min(0).optional(),
  /** `neverCapture` (password managers, the person's own list): never listed. */
  notShownCount: z.number().int().min(0).optional(),
  /** One of `DESKTOP_WINDOWS_REASONS`; an open string (newer daemons add more). */
  reason: z.string().max(64).optional(),
});
export type DesktopWindowsResult = z.infer<typeof DesktopWindowsResultSchema>;

/**
 * `session/desktop_view_open` (feat/desktop-live-view-manual): DEVICE ONLY. The
 * ONE place a client names a window — for VIEWING only: the daemon re-checks the
 * id against a fresh list, the same `app` and `neverCapture`, then arms a
 * view-only token no acting op can use.
 */
export const DesktopViewOpenParamsSchema = z.object({
  sessionId: z.string().min(1),
  windowId: z.string().min(1).max(64),
  app: z.string().max(256),
});
export type DesktopViewOpenParams = z.infer<typeof DesktopViewOpenParamsSchema>;

export const DESKTOP_VIEW_OPEN_REASONS = [
  "disabled",
  "unsupported",
  "locked",
  "gone",
  "not-shown",
  // A browser window whose page nobody can name (feat/never-capture-origins).
  "page-unknown",
  "failed",
] as const;

export const DesktopViewOpenResultSchema = z.object({
  ok: z.boolean(),
  viewId: z.string().min(1).max(128).optional(),
  expiresInMs: z.number().int().min(0).optional(),
  /** One of `DESKTOP_VIEW_OPEN_REASONS`; an open string (newer daemons add more). */
  reason: z.string().max(64).optional(),
});
export type DesktopViewOpenResult = z.infer<typeof DesktopViewOpenResultSchema>;

/** `session/desktop_lease_stop`: an owner (a device or a token). */
export const DesktopLeaseStopParamsSchema = z.object({
  sessionId: z.string().min(1),
  leaseId: z.string().min(1).max(128),
});
export type DesktopLeaseStopParams = z.infer<typeof DesktopLeaseStopParamsSchema>;

export const DesktopLeaseStopResultSchema = z.object({
  ok: z.boolean(),
  reason: z.string().optional(),
});
export type DesktopLeaseStopResult = z.infer<typeof DesktopLeaseStopResultSchema>;

/**
 * `session/desktop_lease_extend`: device only — a person's tap (the device is
 * named by the socket, never by a param). `seen` is the extension count the
 * banner showed, so one tap is one extend even on a replayed frame (O4).
 * `minutes` is the person's own duration (1..240; absent = the default 10,
 * docs/feat/desktop-control-d4c.md); the daemon caps the result at 4 h ahead.
 */
export const DesktopLeaseExtendParamsSchema = z.object({
  sessionId: z.string().min(1),
  leaseId: z.string().min(1).max(128),
  seen: z.number().int().min(0),
  minutes: z.number().int().min(1).max(240).optional(),
});
export type DesktopLeaseExtendParams = z.infer<typeof DesktopLeaseExtendParamsSchema>;

export const DesktopLeaseExtendResultSchema = z.object({
  ok: z.boolean(),
  /** `no-lease` | `stale` | `not-live` | `not-a-person` when refused. */
  reason: z.string().optional(),
  /** The lease as it is now (on success, and with `stale`). */
  lease: DesktopLeaseViewSchema.optional(),
});
export type DesktopLeaseExtendResult = z.infer<typeof DesktopLeaseExtendResultSchema>;

/**
 * `session/desktop_pause_answer` (feat/desktop-person-pause D4): `resume` is
 * DEVICE ONLY — a person's tap, the device named by the socket; `stop` is a
 * device or a token. `pauseId` is the pause the banner showed: a replay, a
 * second phone or an answer after the cap is `stale`.
 */
export const DesktopPauseAnswerParamsSchema = z.object({
  sessionId: z.string().min(1),
  pauseId: z.string().min(1).max(128),
  answer: z.enum(["resume", "stop"]),
});
export type DesktopPauseAnswerParams = z.infer<typeof DesktopPauseAnswerParamsSchema>;

export const DesktopPauseAnswerResultSchema = z.object({
  ok: z.boolean(),
  /** `stale` | `not-a-person` | `expired` | `busy` when refused or ended. */
  reason: z.string().optional(),
});
export type DesktopPauseAnswerResult = z.infer<typeof DesktopPauseAnswerResultSchema>;

/** Decoded size ceiling of one thumbnail (O1/O7). */
export const DESKTOP_THUMBNAIL_MAX_BYTES = 256 * 1024;
/** Its longest edge, in pixels. */
export const DESKTOP_THUMBNAIL_MAX_EDGE = 320;

/**
 * `session/desktop_thumbnail`: device only. It names a live lease or a pending
 * ask, NEVER a window: a client cannot point the capture anywhere (O7).
 */
export const DesktopThumbnailParamsSchema = z.object({
  sessionId: z.string().min(1),
  of: z.discriminatedUnion("kind", [
    /** `id` is the live lease's `leaseId`. */
    z.object({ kind: z.literal("lease"), id: z.string().min(1).max(128) }),
    /** `id` is a pending ask's `requestId`. */
    z.object({ kind: z.literal("ask"), id: z.string().min(1).max(256) }),
  ]),
  /** The hash of the frame the client already holds. */
  have: z.string().max(128).optional(),
});
export type DesktopThumbnailParams = z.infer<typeof DesktopThumbnailParamsSchema>;

export const DesktopThumbnailResultSchema = z.object({
  ok: z.boolean(),
  /** The frame is the one named by `have`: no bytes follow. */
  unchanged: z.boolean().optional(),
  mimeType: z.string().max(64).optional(),
  /** Base64 (O1: moves to a byte stream when BF5 lands). */
  data: z
    .string()
    .max(Math.ceil(DESKTOP_THUMBNAIL_MAX_BYTES / 3) * 4)
    .optional(),
  width: z.number().int().min(1).optional(),
  height: z.number().int().min(1).optional(),
  hash: z.string().max(128).optional(),
  /** The computer's clock when the frame was captured (display only). */
  capturedAt: z.number().int().optional(),
  /** `gone` | `window changed` | `busy` | `too large` when refused. */
  reason: z.string().optional(),
});
export type DesktopThumbnailResult = z.infer<typeof DesktopThumbnailResultSchema>;

/** The longest SDP offer / answer a live-view request carries (characters). */
export const DESKTOP_LIVE_SDP_MAX = 16_384;

/**
 * `session/desktop_live_start` (docs/feat/live-lv1c.md): device only. It names
 * a live lease, NEVER a window: the helper streams the lease token's window.
 * `leaseId` is a lease's id OR a person's view id (`phoneView.view.viewId`,
 * feat/desktop-live-view-manual) — likewise for live stop/report/ice and for
 * `desktop_lease_stop` / `desktop_lease_extend`.
 * The SDP rides this E2E-authenticated request, so the DTLS fingerprints are
 * authenticated end to end.
 */
export const DesktopLiveStartParamsSchema = z.object({
  sessionId: z.string().min(1),
  leaseId: z.string().min(1).max(128),
  offer: z.string().min(1).max(DESKTOP_LIVE_SDP_MAX),
  /** Absent or unknown = `auto`. */
  quality: DesktopLiveQualitySchema.optional().catch(undefined),
});
export type DesktopLiveStartParams = z.infer<typeof DesktopLiveStartParamsSchema>;

export const DESKTOP_LIVE_START_REASONS = [
  "disabled",
  "gone",
  "unsupported",
  "busy",
  "failed",
] as const;
export type DesktopLiveStartReason = (typeof DESKTOP_LIVE_START_REASONS)[number];

export const DesktopLiveStartResultSchema = z.object({
  ok: z.boolean(),
  answer: z.string().max(DESKTOP_LIVE_SDP_MAX).optional(),
  /** What the helper ACTUALLY applied; absent (an older daemon or helper) = `auto`. */
  quality: DesktopLiveQualitySchema.optional().catch(undefined),
  /**
   * The daemon's `desktop.liveVideo.diagnostics` (owner 2026-12-17): the phone
   * sends its every-2-s playback reports only when this is `true`. Absent = off.
   */
  diagnostics: z.boolean().optional().catch(undefined),
  reason: z.enum(DESKTOP_LIVE_START_REASONS).optional(),
});
export type DesktopLiveStartResult = z.infer<typeof DesktopLiveStartResultSchema>;

/**
 * `session/desktop_live_report` (docs/fix/live-video-diagnostics.md): what the
 * phone's player sees of the caller's own stream, for the daemon's log only.
 * Numbers and closed enums; a member that does not fit is dropped.
 */
const liveCount = () =>
  z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().catch(undefined);
const liveSize = () => z.number().int().min(0).max(16_384).optional().catch(undefined);
export const DesktopLiveReportSchema = z.object({
  decoded: liveCount(),
  dropped: liveCount(),
  received: liveCount(),
  bytes: liveCount(),
  keyframes: liveCount(),
  freezes: liveCount(),
  pc: z
    .enum(["new", "connecting", "connected", "disconnected", "failed", "closed"])
    .optional()
    .catch(undefined),
  ice: z
    .enum(["new", "checking", "connected", "completed", "disconnected", "failed", "closed"])
    .optional()
    .catch(undefined),
  ready: z.number().int().min(0).max(4).optional().catch(undefined),
  paused: z.boolean().optional().catch(undefined),
  vw: liveSize(),
  vh: liveSize(),
  cw: liveSize(),
  ch: liveSize(),
  vis: z.enum(["visible", "hidden"]).optional().catch(undefined),
});
export type DesktopLiveReport = z.infer<typeof DesktopLiveReportSchema>;

export const DesktopLiveReportParamsSchema = z.object({
  sessionId: z.string().min(1),
  leaseId: z.string().min(1).max(128),
  report: DesktopLiveReportSchema,
});
export type DesktopLiveReportParams = z.infer<typeof DesktopLiveReportParamsSchema>;

export const DesktopLiveReportResultSchema = z.object({ ok: z.boolean() });
export type DesktopLiveReportResult = z.infer<typeof DesktopLiveReportResultSchema>;

/** `session/desktop_live_stop`: device only; stops the caller's own stream. */
export const DesktopLiveStopParamsSchema = z.object({
  sessionId: z.string().min(1),
  leaseId: z.string().min(1).max(128),
  /** Why the phone stops, for the daemon's log only; absent or unknown = `cancelled`. */
  reason: z.enum(["cancelled", "lost", "ice-failed", "page-error"]).optional().catch(undefined),
  /**
   * The player's last numbers, ALWAYS sent with the stop (owner 2026-12-17): the
   * one end summary is complete whether or not diagnostics is on. A malformed
   * report is dropped, never refused: it must not keep a stream alive.
   */
  report: DesktopLiveReportSchema.optional().catch(undefined),
});
export type DesktopLiveStopParams = z.infer<typeof DesktopLiveStopParamsSchema>;
export type DesktopLiveStopReason = NonNullable<DesktopLiveStopParams["reason"]>;

export const DesktopLiveStopResultSchema = z.object({ ok: z.boolean() });
export type DesktopLiveStopResult = z.infer<typeof DesktopLiveStopResultSchema>;

/**
 * One ICE server for the live view (docs/feat/live-lv4.md): the URLs our relay
 * returned with its short-lived TURN credential. Only `stun:`/`turn:`/`turns:`
 * URLs, at most 4, bounded strings — never a default, never a third party.
 */
export const DESKTOP_ICE_URL_MAX = 512;
export const DesktopIceServerSchema = z.object({
  urls: z
    .array(
      z
        .string()
        .min(1)
        .max(DESKTOP_ICE_URL_MAX)
        .regex(/^(stun|turn|turns):[^\s]+$/),
    )
    .min(1)
    .max(4),
  username: z.string().min(1).max(DESKTOP_ICE_URL_MAX).optional(),
  credential: z.string().min(1).max(DESKTOP_ICE_URL_MAX).optional(),
});
export type DesktopIceServer = z.infer<typeof DesktopIceServerSchema>;

/**
 * `session/desktop_live_ice` (docs/feat/live-lv4.md): device only, asked
 * BEFORE the offer (the phone is the offerer and gathers with these servers).
 * An older daemon answers `MethodNotFound`; the phone then uses no servers.
 */
export const DesktopLiveIceParamsSchema = z.object({
  sessionId: z.string().min(1),
  leaseId: z.string().min(1).max(128),
});
export type DesktopLiveIceParams = z.infer<typeof DesktopLiveIceParamsSchema>;

/** Why a live view got no relay servers (or `on` when it did). */
export const DESKTOP_LIVE_TURN_STATES = [
  "on",
  "off",
  "budget",
  "throttled",
  "unavailable",
] as const;
export type DesktopLiveTurnState = (typeof DESKTOP_LIVE_TURN_STATES)[number];

export const DesktopLiveIceResultSchema = z.object({
  ok: z.boolean(),
  servers: z.array(DesktopIceServerSchema).max(4).optional(),
  turn: z.enum(DESKTOP_LIVE_TURN_STATES).optional(),
  reason: z.enum(DESKTOP_LIVE_START_REASONS).optional(),
});
export type DesktopLiveIceResult = z.infer<typeof DesktopLiveIceResultSchema>;
