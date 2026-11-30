/**
 * Desktop control as the daemon reaches it (docs/feat/desktop-control-d4.md): a
 * port over the toolset that holds the leases. Passed by `serve` alone — the
 * worker and a pod daemon pass none, so nothing about a lease leaves them.
 */
import type { PersonOrigin } from "@tentacle/core";
import type {
  DesktopLeaseExtendResult,
  DesktopLeaseState,
  DesktopThumbnailResult,
} from "@tentacle/protocol";

export interface DesktopPort {
  /** The session's live lease (time left measured NOW), or why the last ended. */
  leaseView(sessionId: string): DesktopLeaseState;
  /** Lease changes, any session. Returns the unsubscribe. */
  watch(listener: (sessionId: string) => void): () => void;
  /** `false`: the session holds no lease with that id. */
  stop(sessionId: string, leaseId: string): boolean;
  /** +10 min by a person; once per `seen` (O4). */
  extend(
    sessionId: string,
    leaseId: string,
    by: PersonOrigin,
    seen: number,
  ): DesktopLeaseExtendResult;
  /** The leased window, small: the caller names a lease, never a window. */
  thumbnail(sessionId: string, leaseId: string, have?: string): Promise<DesktopThumbnailResult>;
}
