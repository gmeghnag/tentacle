/**
 * `BackgroundJobs` — the host-backed `JobController`.
 *
 * It launches commands via `env.spawnBackground`, continuously drains their
 * output streams into ONE per-job buffer (so output is captured even between
 * reads), tracks status, and fires `onExit` when a job ends. Reads are
 * incremental: each `read` returns only the output appended since the previous
 * read of that job, with the buffer capped to its tail so a chatty server can
 * run indefinitely without unbounded memory.
 *
 * ARRIVAL ORDER (owner A, fix round 1): both pumps append to the SAME buffer, so
 * stdout and stderr interleave the way the process wrote them — the model's
 * `shell_output` and the drawer's tail both see one stream. Two concatenated
 * per-stream buffers (what this did before) is not a merge: it is every stdout
 * line followed by every stderr line, so a stderr-heavy job hid its stdout for
 * good. Known limit (unchanged by this, and true of any pipe): a program that
 * BLOCK-buffers its stdout on a pipe flushes it in bursts, so its lines can
 * still land later than the stderr lines written before them — a terminal shows
 * them earlier because a tty is line-buffered.
 */
import type {
  BackgroundJob,
  ExecOptions,
  ExecutionEnvironment,
  ForegroundRun,
  JobController,
  JobMeta,
  JobOutput,
  JobStatus,
  JobTail,
} from "@tentacle/core";
import { assignName } from "@tentacle/core";

/**
 * Max characters retained for a job (both streams share it now); older output
 * is dropped from the head. 2× the old per-stream cap, so a job whose two
 * streams are both chatty keeps the retention it had.
 */
const MAX_BUFFER = 512 * 1024;

/** A generous default for `tail`: more than any drawer paints. */
const TAIL_LINES = 40;
/** Default window of a tail read; a UI asks for less, never for the whole buffer. */
const TAIL_MAX_CHARS = 8 * 1024;

/** A job's rolling output buffer, tracking absolute offsets so reads stay correct. */
class OutputBuffer {
  private buf = "";
  /** Absolute count of characters ever produced. */
  private total = 0;
  /** Absolute offset of the first character still retained in `buf`. */
  private base = 0;
  /** Absolute offset already handed out by `read`. */
  private cursor = 0;

  append(chunk: string): void {
    this.buf += chunk;
    this.total += chunk.length;
    if (this.buf.length > MAX_BUFFER) {
      const drop = this.buf.length - MAX_BUFFER;
      this.buf = this.buf.slice(drop);
      this.base += drop;
    }
  }

  /** New output since the previous read (clamped to what is still retained). */
  readNew(): string {
    const from = Math.max(this.cursor, this.base);
    const chunk = this.buf.slice(from - this.base);
    this.cursor = this.total;
    return chunk;
  }

  /**
   * The last `lines` lines of the retained window, WITHOUT touching `cursor`.
   *
   * A TERMINAL's rules, not the model's: split on `\n` only, and inside each
   * line keep the text after its last `\r` (a progress bar overwrites what it
   * already drew, so it collapses to its latest frame instead of merging into
   * one huge line). The head partial line is dropped only when a complete line
   * remains — a job that has written one enormous line and no newline still
   * paints a non-empty, cut line rather than an empty drawer.
   *
   * ONE trailing `\r` goes FIRST (fix round 1, review 1): on a CRLF producer the
   * `\r` is part of the line ENDING, not an overwrite — a terminal's `\r` only
   * moves the cursor, it erases nothing — so `"alpha\r\n"` is the line `alpha`,
   * not `""`. Dropping it before the last-`\r` rule keeps both meanings:
   * `"10%\r50%\r90%\r\n"` is still `90%`.
   */
  tail(lines: number, maxChars: number): { lines: string[]; truncated: boolean } {
    if (this.buf === "") {
      return { lines: [], truncated: false };
    }
    let window = this.buf;
    // The window's head is gone if retention dropped it or `maxChars` cut it.
    let headCut = this.base > 0;
    let truncated = headCut;
    if (window.length > maxChars) {
      window = window.slice(window.length - maxChars);
      headCut = true;
      truncated = true;
    }
    const cut = window.split("\n").map((line) => {
      const text = line.endsWith("\r") ? line.slice(0, -1) : line;
      const at = text.lastIndexOf("\r");
      return at >= 0 ? text.slice(at + 1) : text;
    });
    // Nothing after the final newline yet: that is not a line, it is the gap
    // where the next one will start (an interior `""` IS a blank line).
    if (cut.length > 1 && cut[cut.length - 1] === "" && window.endsWith("\n")) {
      cut.pop();
    }
    // A head-cut first element is the remains of a line whose start is gone;
    // drop it only when a complete line survives it, else keep its tail end.
    if (headCut && cut.length > 1) {
      cut.shift();
      truncated = true;
    }
    if (cut.length > lines) {
      return { lines: cut.slice(cut.length - lines), truncated: true };
    }
    return { lines: cut, truncated };
  }
}

class Job {
  readonly startedAt = Date.now();
  status: JobStatus = "running";
  exitCode: number | null = null;
  killed = false;
  /** Both streams, in ARRIVAL order (owner A): one buffer, one cursor, one tail. */
  readonly output = new OutputBuffer();
  /** Minted at launch, or at promotion for a foreground run (never before). */
  id = "";
  /** The slug the registry minted from `meta.requestedName` (D2): display only. */
  name: string | undefined;
  /** True once the job is in the registry's map (a hidden foreground run is not). */
  registered = false;
  /** The one `onExit` this job gets, so a promotion after the leader exited fires it once. */
  exitNotified = false;
  /**
   * A hidden foreground run's separate PER-STREAM accumulators, so a run that
   * ends in the foreground yields exec's exact stdout-then-stderr text (D2,
   * decision 4). Dropped at promotion, where the arrival-order buffer takes over.
   */
  accumulators: { stdout: string; stderr: string } | undefined = { stdout: "", stderr: "" };
  /** Set synchronously when `done` settles: `promote` must then refuse. */
  completed = false;
  /** The launching call's labels; handed to every snapshot, never stored twice. */
  meta: JobMeta | undefined;
  constructor(
    readonly command: string,
    readonly pid?: number,
    meta?: JobMeta,
  ) {
    this.meta = meta;
  }

  snapshot(): BackgroundJob {
    return {
      id: this.id,
      command: this.command,
      ...(this.pid !== undefined ? { pid: this.pid } : {}),
      ...(this.meta?.description ? { description: this.meta.description } : {}),
      ...(this.meta?.callId ? { callId: this.meta.callId } : {}),
      ...(this.name !== undefined ? { name: this.name } : {}),
      startedAt: this.startedAt,
      status: this.status,
      exitCode: this.exitCode,
    };
  }
}

export class BackgroundJobs implements JobController {
  private readonly jobs = new Map<string, Job>();
  /**
   * Every name this registry ever minted (docs/feat/job-rows-s3.md D2): never
   * released, so a later read of an old transcript cannot be relabelled.
   */
  private readonly names = new Set<string>();
  private readonly listeners = new Set<(job: BackgroundJob) => void>();
  private readonly startListeners = new Set<(job: BackgroundJob) => void>();
  /** Output observers (one notification per chunk, either stream, after it landed). */
  private readonly outputListeners = new Set<(jobId: string) => void>();
  /**
   * Kill callbacks, keyed by job id. Kept after the job exits: a child it
   * backgrounded (`cmd &`) can outlive it, and the handle still reaches it.
   */
  private readonly handles = new Map<string, () => boolean>();
  /**
   * Foreground runs started by `startForeground` and not promoted yet: never in
   * `list()`, no observers, killed by `dispose()`. The map holds each run's
   * kill unit (the whole tree, like a job's).
   */
  private readonly hidden = new Map<Job, () => boolean>();
  private seq = 0;
  private disposed = false;

  constructor(private readonly env: ExecutionEnvironment) {}

  start(command: string, options?: ExecOptions, meta?: JobMeta): BackgroundJob {
    if (!this.env.spawnBackground) {
      throw new Error("background execution is not supported by this environment");
    }
    const handle = this.env.spawnBackground(command, options);
    const id = `bg-${++this.seq}`;
    // The name is minted HERE, synchronously with the id, so two concurrent
    // launches can never race for one slug (`core`'s rule, one namespace).
    const name = assignName(meta?.requestedName, this.names);
    const job = new Job(command, handle.pid, meta);
    job.id = id;
    job.name = name;
    job.registered = true;
    // A launched job reads the arrival-order buffer only; exec's exact text is
    // not its contract (`shell_output` is).
    job.accumulators = undefined;
    this.jobs.set(id, job);
    this.handles.set(id, () => handle.kill());

    // Both pumps append through ONE sink, so the interleaving is the process's
    // own (see the module comment) AND an `onOutput` observer sees every chunk
    // of either stream. Each pump keeps its own decoder: a multi-byte character
    // split across chunks of one stream is still reassembled.
    void this.pump(handle.stdout, (s) => this.appendTo(job, s, "stdout"));
    void this.pump(handle.stderr, (s) => this.appendTo(job, s, "stderr"));
    handle.exited.then((code) => this.finish(job, code)).catch(() => this.finish(job, null));

    this.announceStart(job);
    return job.snapshot();
  }

  /**
   * The foreground counterpart of `start` (docs/fix/shell-timeout-to-job.md
   * D1): the SAME spawn and pumps, so the run's bytes live in the job buffer
   * from the first one and `promote` can hand the process over with no gap, no
   * duplicate and no restart. Nothing is registered until that promotion.
   */
  startForeground(command: string, options?: ExecOptions, meta?: JobMeta): ForegroundRun {
    if (!this.env.spawnBackground) {
      throw new Error("background execution is not supported by this environment");
    }
    const handle = this.env.spawnBackground(command, options);
    const run = new Job(command, handle.pid, meta);
    this.hidden.set(run, () => handle.kill());

    const pumps = [
      this.pump(handle.stdout, (s) => this.appendTo(run, s, "stdout")),
      this.pump(handle.stderr, (s) => this.appendTo(run, s, "stderr")),
    ];
    const exited = handle.exited.then(
      (code) => {
        this.finish(run, code);
        return code;
      },
      () => {
        this.finish(run, null);
        return null;
      },
    );

    const done = (async () => {
      const code = await exited;
      // exec's end condition: the leader exited AND both pipes reached EOF.
      await Promise.all(pumps);
      run.completed = true;
      this.hidden.delete(run);
      const accum = run.accumulators;
      return { stdout: accum?.stdout ?? "", stderr: accum?.stderr ?? "", exitCode: code };
    })();

    return {
      ...(run.pid !== undefined ? { pid: run.pid } : {}),
      done,
      promote: (promoteMeta) => this.promote(run, promoteMeta),
      kill: () => {
        if (run.completed) {
          return false;
        }
        run.killed = true;
        return handle.kill();
      },
    };
  }

  read(id: string): JobOutput | undefined {
    const job = this.jobs.get(id);
    if (!job) {
      return undefined;
    }
    return { job: job.snapshot(), output: job.output.readNew() };
  }

  kill(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job) {
      return false;
    }
    if (job.status !== "running") {
      // The job itself is done, but children it left running may not be.
      return this.handles.get(id)?.() ?? false;
    }
    job.killed = true;
    this.handles.get(id)?.();
    return true;
  }

  list(): readonly BackgroundJob[] {
    return [...this.jobs.values()].map((j) => j.snapshot());
  }

  tail(
    id: string,
    opts?: { readonly lines?: number; readonly maxChars?: number },
  ): JobTail | undefined {
    const job = this.jobs.get(id);
    if (!job) {
      return undefined;
    }
    const lines = opts?.lines ?? TAIL_LINES;
    const maxChars = opts?.maxChars ?? TAIL_MAX_CHARS;
    const out = job.output.tail(lines, maxChars);
    return { job: job.snapshot(), output: out.lines, truncated: out.truncated };
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const id of this.jobs.keys()) {
      this.kill(id);
    }
    // A foreground run is still ours: a session ending must not leak it.
    for (const [run, kill] of this.hidden) {
      run.killed = true;
      kill();
    }
  }

  onStart(listener: (job: BackgroundJob) => void): () => void {
    this.startListeners.add(listener);
    return () => {
      this.startListeners.delete(listener);
    };
  }

  onExit(listener: (job: BackgroundJob) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onOutput(listener: (jobId: string) => void): () => void {
    this.outputListeners.add(listener);
    return () => {
      this.outputListeners.delete(listener);
    };
  }

  private appendTo(job: Job, chunk: string, stream: "stdout" | "stderr"): void {
    job.output.append(chunk);
    if (job.accumulators !== undefined) {
      job.accumulators[stream] += chunk;
    }
    // A hidden run has no id, is not in `list()` and never notifies a client.
    if (!job.registered) {
      return;
    }
    for (const listener of this.outputListeners) {
      try {
        listener(job.id);
      } catch {
        // ignored: a broken observer must never stop a pump
      }
    }
  }

  /**
   * Register a foreground run as the next background job (D2): mint id and name,
   * switch it to the shared arrival-order buffer, fire `onStart`, and fire the
   * `onExit` it may already have earned while hidden (a `cmd &` grandchild
   * holding the pipes means the leader can exit before the promotion).
   */
  private promote(run: Job, meta?: JobMeta): { job: BackgroundJob; output: string } | undefined {
    if (run.completed || run.killed || run.registered || this.disposed) {
      return undefined;
    }
    if (meta !== undefined) {
      run.meta = meta;
    }
    const id = `bg-${++this.seq}`;
    run.id = id;
    run.name = assignName(run.meta?.requestedName, this.names);
    run.registered = true;
    // The buffer is the job's stream from now on; the accumulators would
    // duplicate every later byte.
    run.accumulators = undefined;
    this.jobs.set(id, run);
    const kill = this.hidden.get(run);
    if (kill !== undefined) {
      this.handles.set(id, kill);
      this.hidden.delete(run);
    }
    const output = run.output.readNew();
    this.announceStart(run);
    if (run.status !== "running") {
      this.notifyExit(run);
    }
    return { job: run.snapshot(), output };
  }

  /** Fire `onStart` AFTER the job is in the map, so a listener already sees it. */
  private announceStart(job: Job): void {
    // A throwing sink must never fail `shell{run_in_background}`.
    const snapshot = job.snapshot();
    for (const listener of this.startListeners) {
      try {
        listener(snapshot);
      } catch {
        // ignored: a broken observer is not the tool's problem
      }
    }
  }

  private async pump(
    stream: ReadableStream<Uint8Array>,
    sink: (chunk: string) => void,
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          sink(decoder.decode(value, { stream: true }));
        }
      }
    } catch {
      // Stream torn down (process killed); stop draining.
    }
  }

  private finish(job: Job, code: number | null): void {
    if (job.status !== "running") {
      return;
    }
    job.exitCode = code;
    job.status = job.killed ? "killed" : "exited";
    this.notifyExit(job);
  }

  /** A hidden run has no listeners; the first exit after its promotion is the one fired. */
  private notifyExit(job: Job): void {
    if (!job.registered || job.exitNotified) {
      return;
    }
    job.exitNotified = true;
    const snapshot = job.snapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
