/**
 * Desktop control as the daemon reaches it (docs/feat/desktop-control-d4.md): a
 * port over the toolset that holds the leases. Passed by the two daemons that run
 * the laptop's own code, `serve` and the worker; a pod daemon passes none, so
 * nothing about a lease leaves it.
 */
import type { PersonOrigin } from "@tentacle/core";
import type {
  DesktopLeaseExtendResult,
  DesktopLeaseState,
  DesktopLiveIceResult,
  DesktopLiveReport,
  DesktopLiveStartResult,
  DesktopLiveStopReason,
  DesktopPauseAnswerResult,
  DesktopThumbnailResult,
  DesktopViewOpenResult,
  DesktopWindowsResult,
} from "@tentacle/protocol";

export interface DesktopPort {
  /** The session's live lease (time left measured NOW), or why the last ended. */
  leaseView(sessionId: string): DesktopLeaseState;
  /**
   * The session's auto-accept went off (feat/desktop-whole-pc D5): its whole-PC
   * consent ends now. Optional: the toolset also sees it at the next action.
   */
  autoOff?(sessionId: string): void;
  /**
   * The session begins: ⌃⌥⎋ pressed before it was not about it, pressed from here on
   * it is, whether or not the session used the desktop. Optional: a port that is not
   * told asks, after the keys, for every session it first hears of.
   */
  sessionOpened?(sessionId: string): void;
  /**
   * The session ENDED (close, idle reap, detached-cap eviction, delete,
   * archive): its whole-PC consent and timers end with it. A client that only
   * detaches, or a lost connection, never calls this.
   */
  sessionEnded?(sessionId: string): void;
  /**
   * The session's running turn changed: `remote` = one runs that was not started at
   * this computer. Only what the whole-PC consent SHOWS between two actions; each
   * action still reads `AgentContext.desktopLocal`.
   */
  turnOrigin?(sessionId: string, remote: boolean): void;
  /** Lease changes, any session. Returns the unsubscribe. */
  watch(listener: (sessionId: string) => void): () => void;
  /** `false`: the session holds no lease with that id. */
  stop(sessionId: string, leaseId: string): boolean;
  /**
   * The person's chosen minutes, once per `seen` (O4); absent = the default 10
   * (docs/feat/desktop-control-d4c.md).
   */
  extend(
    sessionId: string,
    leaseId: string,
    by: PersonOrigin,
    seen: number,
    minutes?: number,
  ): DesktopLeaseExtendResult;
  /** The leased window, small: the caller names a lease, never a window. */
  thumbnail(sessionId: string, leaseId: string, have?: string): Promise<DesktopThumbnailResult>;
  /**
   * Live video of the leased window (docs/feat/live-lv1c.md): the caller names
   * a lease, never a window. `owner` is an opaque per-connection id; the latest
   * start wins. `device` is the SOCKET's paired device, never a frame's claim: a
   * picture kept with the model stopped is that device's across its reconnects.
   */
  liveStart(
    sessionId: string,
    leaseId: string,
    offer: string,
    owner: string,
    quality?: "auto" | "hd",
    device?: string,
  ): Promise<DesktopLiveStartResult>;
  /** Stops the stream only while `owner` still owns it. `report` = the player's last numbers. */
  liveStop(
    sessionId: string,
    leaseId: string,
    owner: string,
    reason?: DesktopLiveStopReason | "detached",
    report?: DesktopLiveReport,
  ): boolean;
  /**
   * The phone's playback report on `owner`'s own stream, for the daemon's log
   * (docs/fix/live-video-diagnostics.md). `false`: nothing logged.
   */
  liveReport?(
    sessionId: string,
    leaseId: string,
    owner: string,
    report: DesktopLiveReport,
  ): boolean;
  /**
   * The live view's ICE servers for a lease (docs/feat/live-lv4.md), asked
   * before the offer. Optional: a port without it gives the phone no servers.
   */
  liveIce?(sessionId: string, leaseId: string): Promise<DesktopLiveIceResult>;
  /**
   * feat/desktop-person-pause: answer the pause the client saw. `by` is the
   * caller's SOCKET device (`null` for a token principal: it may only stop).
   * Optional: a port without it has no pause to answer (`stale`).
   */
  answerPause?(
    sessionId: string,
    pauseId: string,
    answer: "resume" | "stop",
    by: PersonOrigin | null,
  ): Promise<DesktopPauseAnswerResult>;
  /**
   * feat/desktop-live-view-manual: the windows a paired PERSON may watch (never a
   * tool's list). Optional: a port without it answers `unsupported`.
   */
  windowsForPerson?(sessionId: string): Promise<DesktopWindowsResult>;
  /**
   * Open a person's VIEW-ONLY live view (the daemon re-checks the id, the app and
   * `neverCapture`). `device` is the SOCKET's device; `owner` the connection.
   */
  viewOpen?(
    sessionId: string,
    windowId: string,
    app: string,
    device: { readonly id: string; readonly name?: string },
    owner: string,
  ): Promise<DesktopViewOpenResult>;
  /** The connection `owner` closed: every view it opened ends (`detached`). */
  viewClose?(owner: string, reason: string): void;
  /**
   * The session closed: its lease, its live video, its view and the picture a lease
   * left on end now (docs/fix/live-video-encoder.md). Optional, as `viewOpen`.
   */
  sessionClosed?(sessionId: string): void;
}
