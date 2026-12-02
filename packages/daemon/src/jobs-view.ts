/**
 * The wire view of a session's running background SHELL jobs
 * (docs/feat/shell-jobs-panel.md, Design 3): a pure projection of
 * `JobController.list()` into `JobRow`s, one line and a bounded length each.
 *
 * A pod's daemon is not trusted (AGENTS §7), so the command text — a pod's own
 * bytes — is made ONE line and cut here, before it ever reaches the wire, and
 * the schema bounds nothing (the client cuts the labels again, and is the real
 * gate for the output).
 *
 * The rows are NEVER capped here: the frame is the authoritative full state, so
 * the count a relay derives from it (`jobCount`) is true. The client keeps only
 * the first `MAX_JOB_ROWS` of them, which is exactly why it must not compute the
 * count itself.
 */
import type { BackgroundJob } from "@tentacle/core";
import type { JobRow } from "@tentacle/protocol";
import { isSubagentName } from "@tentacle/protocol";
import { wireLine } from "./mapping.ts";

/** One command label's cap: a panel row, never a log line. */
export const JOB_COMMAND_MAX = 200;

/** A job's intent label: the same cap as the command it stands in for. */
export const JOB_DESCRIPTION_MAX = 200;

/** A launching call's id: a handle (`call_…`), never prose. */
export const JOB_CALL_ID_MAX = 128;

/**
 * The launch metadata a frame may carry — ONE function for both carriers (the
 * `jobs` row and the `background_exit`), so they can never drift
 * (docs/feat/job-rows-s1.md). Each label is made one line and bounded HERE, and
 * a key that was absent, or empty after the cut, stays ABSENT: never `""`.
 */
export function jobMetaWire(job: {
  readonly description?: string;
  readonly callId?: string;
  readonly name?: string;
}): { description?: string; callId?: string; name?: string } {
  const description = wireLine(job.description ?? "", JOB_DESCRIPTION_MAX);
  const callId = wireLine(job.callId ?? "", JOB_CALL_ID_MAX);
  // A name is a GRAMMAR, not a length (docs/feat/job-rows-s3.md D4): a pod's
  // text that is not a valid slug is dropped here, and again by every reader.
  const name = job.name !== undefined && isSubagentName(job.name) ? job.name : undefined;
  return {
    ...(description ? { description } : {}),
    ...(callId ? { callId } : {}),
    ...(name !== undefined ? { name } : {}),
  };
}

/** The rows as the wire carries them: running jobs only, one line, bounded. */
export function jobRows(jobs: readonly BackgroundJob[]): JobRow[] {
  return jobs
    .filter((job) => job.status === "running")
    .map((job) => ({
      id: wireLine(job.id, 64),
      command: wireLine(job.command, JOB_COMMAND_MAX),
      startedAt: job.startedAt,
      status: wireLine(job.status, 32),
      ...jobMetaWire(job),
    }));
}

/**
 * How many jobs are running — the frame's `n`, taken BEFORE any cap. It exists
 * beside `jobRows` so the count and the list cannot drift apart if one of them
 * ever gains a cap.
 */
export function jobCount(jobs: readonly BackgroundJob[]): number {
  return jobs.filter((job) => job.status === "running").length;
}

/** The same list, member by member: what makes a frame unnecessary. */
export function sameJobs(a: readonly JobRow[], b: readonly JobRow[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return a.every((row, i) => {
    const other = b[i];
    return (
      other !== undefined &&
      row.id === other.id &&
      row.command === other.command &&
      row.startedAt === other.startedAt &&
      row.status === other.status &&
      row.description === other.description &&
      row.callId === other.callId &&
      row.name === other.name
    );
  });
}
