/**
 * Background-job contract — long-running commands that outlive a single tool
 * call (a dev server, a watcher, `tail -f`).
 *
 * `exec` blocks until the process exits, which is wrong for a process meant to
 * keep running while the agent does other work. A `JobController` instead
 * launches the command in the background, returns a handle immediately, buffers
 * its output for later reads, and fires `onExit` when it ends — the exit
 * "trigger" the agent surfaces back to the model and the frontend.
 *
 * The interface lives in `core` (so tools and the agent depend only on it); the
 * host-backed implementation lives in `@tentacle/exec`.
 */
import type { ExecOptions } from "./execution.ts";

export type JobStatus = "running" | "exited" | "killed";

/**
 * The launch metadata of a background job (docs/feat/job-rows-s1.md): what the
 * launching tool call told the user, so a UI can label the job with its INTENT
 * and join a later read/exit row back to the transcript row that launched it.
 *
 * Display-only labels: never an input to a permission, an allowlist or any other
 * laptop effect (AGENTS §7 — a pod's daemon is not trusted). Both are optional;
 * absent when unknown, never an empty-string placeholder.
 */
export interface JobMeta {
  /** The `description` the model gave the launching call. */
  readonly description?: string;
  /** The launching call's id: the id the transcript shows for that call. */
  readonly callId?: string;
  /**
   * The slug the model asked for (`shell{run_in_background, name}`,
   * docs/feat/job-rows-s3.md): the registry turns it into the job's `name` via
   * `core`'s `assignName`. Display-only, never a key (`bg-N` stays the key).
   */
  readonly requestedName?: string;
}

export interface BackgroundJob {
  readonly id: string;
  readonly command: string;
  readonly pid?: number;
  /** Set from the launch (`JobMeta`); absent when the launcher knew none. */
  readonly description?: string;
  /** The launching call's id; absent outside the agent loop (`toolCallId`). */
  readonly callId?: string;
  /**
   * The job's slug, minted by the registry from `JobMeta.requestedName`
   * (docs/feat/job-rows-s3.md D2): a display label, never a key — `id` stays
   * the handle every method takes. Absent when none was asked for or the ask
   * could not be honoured.
   */
  readonly name?: string;
  readonly startedAt: number;
  readonly status: JobStatus;
  /** Exit code once finished; null while running, or if killed by signal. */
  readonly exitCode: number | null;
  /** Set on a sub-agent's exit event (`id` is its `sa-N`), never on a shell job. */
  readonly agent?: {
    readonly stopReason: string;
    readonly toolUses: number;
    /** Why it failed (`stopReason: "error"` only). */
    readonly error?: string;
  };
}

export interface JobOutput {
  readonly job: BackgroundJob;
  /**
   * Output captured since the previous `read` of this job (incremental), stdout
   * and stderr in ARRIVAL order (owner A, docs/feat/shell-jobs-panel.md): the
   * process's own interleaving, not every stdout line followed by every stderr
   * line. One string, so a reader cannot re-merge it wrongly.
   */
  readonly output: string;
}

/** A job's output tail, as a bounded read a UI may paint. Never moves `read`'s cursor. */
export interface JobTail {
  readonly job: BackgroundJob;
  // Lines, oldest first, EXACTLY as the processes wrote them: raw, never
  // sanitized. Exec owns line-splitting only (the `\n`/`\r` rule); the client
  // is the sanitising gate, because a pod's bytes are untrusted.
  //
  // ONE array, stdout and stderr in ARRIVAL order (owner A): the same stream the
  // model's `shell_output` reads, so the drawer can never show only one half.
  readonly output: readonly string[];
  /** True: output older than the retained buffer (or an over-long line) was dropped. */
  readonly truncated: boolean;
}

/**
 * A command started for a FOREGROUND tool call but OWNED by the job registry
 * (docs/fix/shell-timeout-to-job.md D1): the registry spawns it and drains its
 * streams from the first byte, so a run that outlives the call's limit can be
 * moved to a background job without a restart, a gap or a duplicate.
 *
 * Optional, like the other additions to `JobController`: a controller (or test
 * fake) that omits `startForeground` keeps today's behaviour (the caller falls
 * back to `ExecutionEnvironment.exec`).
 */
export interface ForegroundRun {
  readonly pid?: number;
  /**
   * Exit AND both streams closed (exec's own end condition); stdout/stderr
   * whole and separate, like `ExecResult`; `exitCode` null = killed by signal.
   */
  readonly done: Promise<{ stdout: string; stderr: string; exitCode: number | null }>;
  /**
   * Register it as a background job NOW (`onStart` fires). Returns the job and
   * the output so far (arrival order; the read cursor moves past it), or
   * undefined once `done` has settled or it was killed. Synchronous.
   */
  promote(meta?: JobMeta): { job: BackgroundJob; output: string } | undefined;
  /** Kill the run's whole kill unit (abort path). */
  kill(): boolean;
}

export interface JobController {
  /**
   * Launch a command in the background; returns immediately.
   *
   * `meta` carries the launching call's labels (its `description`, its
   * `callId`) so every `BackgroundJob` this controller hands out can show them.
   * Optional and additive: a caller that has none passes nothing.
   */
  start(command: string, options?: ExecOptions, meta?: JobMeta): BackgroundJob;
  /**
   * Start a command for a FOREGROUND call, already drained by this registry so
   * it can be promoted to a background job later (see `ForegroundRun`).
   * Optional: without it the caller runs the command through
   * `ExecutionEnvironment.exec` and a limit still kills it.
   */
  startForeground?(command: string, options?: ExecOptions, meta?: JobMeta): ForegroundRun;
  /**
   * The job plus any output captured since the previous read (so a caller
   * polling a chatty server sees only what is new). Undefined if `id` is
   * unknown.
   */
  read(id: string): JobOutput | undefined;
  /** Terminate a running job. True if it existed and was running. */
  kill(id: string): boolean;
  list(): readonly BackgroundJob[];
  /** Subscribe to job-start events; returns an unsubscribe function. */
  onStart(listener: (job: BackgroundJob) => void): () => void;
  /** Subscribe to job-exit events; returns an unsubscribe function. */
  onExit(listener: (job: BackgroundJob) => void): () => void;
  /**
   * Subscribe to job-OUTPUT events: the listener gets a job id after output was
   * appended to that job's buffer, which `read` still hands out. Returns an
   * unsubscribe function. Optional: a controller that cannot observe appends
   * omits it, and a caller that wanted to wait (`shell_output{wait_s}`) says so
   * instead of silently blocking for the whole timeout.
   */
  onOutput?(listener: (jobId: string) => void): () => void;
  /**
   * The job's last lines, read WITHOUT moving `read`'s cursor (a UI paints it;
   * the model's `shell_output` still sees everything). Optional: a registry
   * that cannot tail omits it, and a caller answers a typed refusal.
   */
  tail?(
    id: string,
    opts?: { readonly lines?: number; readonly maxChars?: number },
  ): JobTail | undefined;
  /**
   * Terminate every running job (end of the owning session/connection).
   * Idempotent.
   */
  dispose(): void;
}
