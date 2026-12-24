/**
 * Release eligibility (docs/feat/remote-access-u0c.md D7): the reasons a
 * `session/release` must refuse, because the daemon's own `close` would
 * otherwise destroy them silently. Pure: the caller (`SessionHost.release`)
 * gathers the six facts off the live session and the requester's attachment,
 * and gets back the ONE reason to answer with, or `null` (it may be released).
 */
import type { ReleaseRefusedReason } from "@tentacle/protocol";

/** What a release would destroy, as read off a live session. */
export interface ReleaseFacts {
  /** The agent loop is mid-round. */
  readonly running: boolean;
  /** A prompt is queued behind the running turn. */
  readonly queued: boolean;
  /** How many OTHER clients are attached (the requester's own attachment does not count, D7c). */
  readonly others: number;
  /** Background sub-agents still running. */
  readonly children: number;
  /** Shell jobs still running. */
  readonly jobs: number;
  /** Schedules still armed. */
  readonly schedules: number;
}

/**
 * The refusal reason, or `null` when the session may be handed back. Ordered
 * from the most immediate loss to the most remote, so the answer names the
 * thing the person would notice first: a running turn, its queue, another
 * person's screen, then the background work.
 */
export function releaseRefusal(facts: ReleaseFacts): ReleaseRefusedReason | null {
  if (facts.running) return "turn";
  if (facts.queued) return "queued";
  if (facts.others > 0) return "attached";
  if (facts.children > 0) return "children";
  if (facts.jobs > 0) return "jobs";
  return null;
}

/** What the person is told for a refused release (one line; the reason is the machine half). */
const REFUSED_TEXT: Record<ReleaseRefusedReason, string> = {
  turn: "a turn is running",
  queued: "a prompt is queued behind the running turn",
  attached: "another client is attached",
  children: "background sub-agents are still running",
  jobs: "shell jobs are still running",
  // docs/feat/protocol-n-minus-1.md D4: a release across protocol versions.
  protocol_skew: "hand-over needs the same tentacle version on both ends",
};

/** The human half of a `ReleaseRefused` (`data.reason` is the machine half). */
export function releaseRefusedText(reason: ReleaseRefusedReason): string {
  return REFUSED_TEXT[reason];
}
