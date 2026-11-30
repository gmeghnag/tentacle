/**
 * The daemon's ONE desktop helper link (docs/feat/desktop-control-d1.md B): the
 * native helper as a long-lived child, JSON lines over its stdio.
 *
 * Shaped like `browser-link.ts` (one per daemon, ids, a pending map) and
 * `voice-spawn.ts` (argv spawn, EVERY stream piped — AGENTS §7 "never write raw
 * to the terminal while Ink owns it": stderr goes to a LOG FILE, `"inherit"`
 * appears nowhere). The protocol itself is pure (`@tentacle/tools`'
 * `desktop-wire.ts`); this file owns only the child, the framing and the
 * deadlines.
 *
 * Cost when no helper is installed (every user in D1): one `existsSync`, no
 * spawn, `ready()` resolves at once.
 */
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { redactText } from "@tentacle/agent";
import {
  DESKTOP_HELPER_PROTOCOL,
  DESKTOP_MAX_LINE_BYTES,
  DesktopHelperError,
  type DesktopHelperOp,
  type DesktopOffer,
  type DesktopProbeOutcome,
  type DesktopProbeResult,
  DesktopProbeResult as DesktopProbeResultSchema,
  encodeDesktopRequest,
  offerVerdict,
  parseDesktopReply,
} from "@tentacle/tools";
import { type DesktopToolset, createDesktopToolset } from "@tentacle/tools";
import { ByteFramer } from "@tentacle/transport";

/** The helper's file name, beside the running `tentacle` and in the config dir. */
export const DESKTOP_HELPER_BINARY = "tentacle-desktop";

/** How long `ready()` waits for the probe answer before giving up (plan decision 6). */
export const DESKTOP_PROBE_TIMEOUT_MS = 2000;
/** Per-call deadlines: a shot is a few MB over the OS's capture API. */
export const DESKTOP_CALL_TIMEOUT_MS = 5000;
export const DESKTOP_SHOT_TIMEOUT_MS = 10_000;

/**
 * Where the helper is looked for, in order (the voice helper's rule, its own
 * triple): beside the running `tentacle`, then `<configDir>/desktop/bin/`.
 * `desktop.helperPath` (a dev override) is D2's.
 */
export function desktopHelperCandidates(input: {
  readonly execPath: string;
  readonly configDir: string;
}): readonly string[] {
  return [
    resolve(input.execPath, "..", DESKTOP_HELPER_BINARY),
    resolve(input.configDir, "desktop", "bin", DESKTOP_HELPER_BINARY),
  ];
}

/** The log file the helper's stderr is appended to (never the terminal). */
export function desktopHelperLogPath(configDir: string): string {
  return resolve(configDir, "desktop", "helper.log");
}

/**
 * The daemon's ONE desktop toolset over its link (the `browserToolsetOf` shape):
 * the generic `redactText` net runs last on every text the tools return,
 * whatever `tools.redactSecrets` says.
 */
export function desktopToolsetOf(
  link: Pick<DesktopLink, "call">,
  neverCapture: readonly string[],
): DesktopToolset {
  return createDesktopToolset({
    backend: { call: (op, args, signal) => link.call(op, args, signal) },
    neverCapture,
    textNet: (text) => redactText(text),
  });
}

/** What this module needs from a spawned child (Bun's shape, narrowed). */
export interface DesktopChild {
  readonly stdin: { write(chunk: string | Uint8Array): unknown; flush?(): unknown } | null;
  readonly stdout: ReadableStream<Uint8Array> | null;
  readonly exited: Promise<number>;
  kill(signal?: number | NodeJS.Signals): void;
}

/** The spawn seam: `Bun.spawn` in production, a recorder or a fixture in a test. */
export type DesktopSpawner = (
  cmd: readonly string[],
  options: {
    stdin: "pipe";
    stdout: "pipe";
    /** The open log FILE's descriptor, so the child can never paint the screen. */
    stderr: number;
    env: Record<string, string | undefined>;
  },
) => DesktopChild;

export interface DesktopLinkOptions {
  readonly configDir: string;
  /** `process.execPath`: the sibling rule's anchor. */
  readonly execPath: string;
  /** Default `desktopHelperCandidates`; a test names its own fixture. */
  readonly candidates?: (input: {
    readonly execPath: string;
    readonly configDir: string;
  }) => readonly string[];
  /** Default `[helper]`; a test runs the fixture through the interpreter. */
  readonly cmdFor?: (helperPath: string) => readonly string[];
  readonly spawn?: DesktopSpawner;
  readonly env?: Readonly<Record<string, string>>;
  readonly probeTimeoutMs?: number;
  readonly callTimeoutMs?: number;
  readonly shotTimeoutMs?: number;
  /** Default `DESKTOP_MAX_LINE_BYTES`; a test lowers it instead of piping 32 MiB. */
  readonly maxLineBytes?: number;
}

export interface DesktopLink {
  /** Probe ONCE (bounded), spawning only when a helper exists. Idempotent. */
  ready(): Promise<DesktopOffer>;
  /** The verdict `ready()` reached, or `undefined` before it answered. */
  offer(): DesktopOffer | undefined;
  /** One op on the helper; rejects with a `DesktopHelperError` carrying its code. */
  call(op: DesktopHelperOp, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  /** Kill the child and fail everything still pending. */
  dispose(): void;
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly detach: () => void;
}

const MALFORMED = "the desktop helper sent a malformed reply";
const OVERSIZE = "the desktop helper sent an oversized reply";
const STOPPED = "the desktop helper stopped";
const CLOSED = "the desktop link is closed";

export function createDesktopLink(options: DesktopLinkOptions): DesktopLink {
  const spawner: DesktopSpawner =
    options.spawn ??
    ((cmd, spawnOptions) => Bun.spawn(cmd as string[], spawnOptions) as unknown as DesktopChild);
  const candidates = options.candidates ?? desktopHelperCandidates;
  const cmdFor = options.cmdFor ?? ((helperPath: string) => [helperPath]);
  let child: DesktopChild | undefined;
  let verdict: DesktopOffer | undefined;
  let probing: Promise<DesktopOffer> | undefined;
  let disposed = false;
  let nextId = 1;
  const pending = new Map<number, Pending>();

  const failAll = (message: string): void => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.detach();
      p.reject(new Error(message));
    }
    pending.clear();
  };

  /** Open `<configDir>/desktop/helper.log` for append (creating the dir). */
  const openLog = (): number => {
    const path = desktopHelperLogPath(options.configDir);
    try {
      mkdirSync(resolve(path, ".."), { recursive: true });
    } catch {
      // left to `openSync`: an unwritable log is a failed spawn, reported below
    }
    return openSync(path, "a");
  };

  /** Write one request line. A closed stdin is the exit event's business, not a throw here. */
  const send = (id: number, request: Record<string, unknown>): void => {
    const stdin = child?.stdin;
    if (stdin === null || stdin === undefined) return;
    try {
      stdin.write(encodeDesktopRequest({ id, ...request } as never));
      stdin.flush?.();
    } catch {
      // the child died between the decision and the write
    }
  };

  function attach(proc: DesktopChild, logFd: number): void {
    child = proc;
    const framer = new ByteFramer(
      {
        onLine: (line) => {
          const reply = parseDesktopReply(line);
          if (reply === null) {
            // An older/newer helper talking past us is not recoverable: kill it
            // and fail what waited (a half-read stream would desync the ids).
            killChild(MALFORMED);
            return;
          }
          const waiter = pending.get(reply.id);
          if (waiter === undefined) return; // a late reply, or one for an aborted call
          pending.delete(reply.id);
          clearTimeout(waiter.timer);
          waiter.detach();
          if (reply.ok) waiter.resolve(reply.result);
          else waiter.reject(new DesktopHelperError(reply.error.code, reply.error.message));
        },
        // The helper speaks JSON only: a byte frame is a protocol violation.
        onBytes: () => killChild("the desktop helper sent a byte frame"),
        onViolation: () => killChild(OVERSIZE),
      },
      options.maxLineBytes ?? DESKTOP_MAX_LINE_BYTES,
    );
    // A reply already in the pipe must WIN over the exit that follows it: the
    // pendings are failed only once the stream has been drained (a fixture that
    // answers and exits at once is how that race was found).
    let drained: () => void = () => {};
    const finished = new Promise<void>((resolveDrained) => {
      drained = resolveDrained;
    });
    const stdout = proc.stdout;
    if (stdout === null) {
      drained();
    } else {
      const reader = stdout.getReader();
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            framer.push(value);
          }
        } catch {
          // The exit handler reports the death; a read error is its symptom.
        } finally {
          drained();
        }
      })();
    }
    const onExit = (): void => {
      try {
        closeSync(logFd);
      } catch {
        // already closed
      }
      void finished.then(() => {
        if (child !== proc) return; // killed earlier: its pendings are already failed
        child = undefined;
        failAll(STOPPED);
      });
    };
    void proc.exited.then(onExit, onExit);
  }

  function killChild(message: string): void {
    const proc = child;
    child = undefined;
    failAll(message);
    if (proc === undefined) return;
    try {
      proc.kill();
    } catch {
      // already gone
    }
  }

  /** Spawn the helper; `undefined` when the spawn itself fails (reported by the caller). */
  function start(helperPath: string): DesktopChild {
    const logFd = openLog();
    const cmd = cmdFor(helperPath);
    const proc = spawner(cmd, {
      stdin: "pipe",
      stdout: "pipe",
      stderr: logFd,
      env: { ...process.env, ...options.env },
    });
    attach(proc, logFd);
    return proc;
  }

  /** One probe on the (already spawned) child, bounded by `probeTimeoutMs`. */
  function probe(): Promise<DesktopOffer> {
    return new Promise<DesktopOffer>((resolveProbe) => {
      const proc = child;
      if (proc === undefined) {
        resolveProbe({ offered: false, reason: "helper did not answer" });
        return;
      }
      const id = nextId++;
      const outcome: { value?: DesktopProbeOutcome } = {};
      const timer = setTimeout(() => {
        if (outcome.value !== undefined) return;
        pending.delete(id);
        killChild("helper did not answer");
        resolveProbe(offerVerdict({ kind: "timeout" }));
      }, options.probeTimeoutMs ?? DESKTOP_PROBE_TIMEOUT_MS);
      pending.set(id, {
        resolve: (value) => {
          if (outcome.value !== undefined) return;
          outcome.value = probeOutcome(value);
          clearTimeout(timer);
          const decided = offerVerdict(outcome.value);
          // A helper that is not usable is not kept around (a locked screen may
          // be unlocked later: the next call respawns and re-probes).
          if (!decided.offered) killChild(decided.reason);
          resolveProbe(decided);
        },
        reject: (error) => {
          if (outcome.value !== undefined) return;
          outcome.value = {
            kind: "error",
            code: error instanceof DesktopHelperError ? error.code : "internal",
            message: error.message,
          };
          clearTimeout(timer);
          resolveProbe(offerVerdict(outcome.value));
        },
        timer,
        detach: () => {},
      });
      send(id, { op: "probe", protocol: DESKTOP_HELPER_PROTOCOL });
    });
  }

  function probeOutcome(result: unknown): DesktopProbeOutcome {
    const parsed = DesktopProbeResultSchema.safeParse(result);
    if (!parsed.success) {
      return { kind: "error", code: "internal", message: MALFORMED };
    }
    return { kind: "probe", probe: parsed.data as DesktopProbeResult };
  }

  /** The probe once, spawning only when a helper binary exists. */
  function ready(): Promise<DesktopOffer> {
    if (verdict !== undefined) return Promise.resolve(verdict);
    if (probing !== undefined) return probing;
    const attempt = (async (): Promise<DesktopOffer> => {
      if (disposed) return { offered: false, reason: CLOSED };
      const found = candidates({ execPath: options.execPath, configDir: options.configDir }).find(
        (path) => existsSync(path),
      );
      if (found === undefined) return { offered: false, reason: "no helper installed" };
      try {
        start(found);
      } catch {
        return { offered: false, reason: `cannot start the helper at ${found}` };
      }
      return probe();
    })();
    probing = attempt.then((decided) => {
      verdict = decided;
      probing = undefined;
      return decided;
    });
    return probing;
  }

  /**
   * Spawn + probe once more, for a call that found no live child (a crash, or a
   * helper that was never kept). One attempt per call, never a loop.
   */
  async function ensureChild(): Promise<void> {
    if (child !== undefined) return;
    const found = candidates({ execPath: options.execPath, configDir: options.configDir }).find(
      (path) => existsSync(path),
    );
    if (found === undefined) {
      throw new DesktopHelperError("internal", "no helper installed");
    }
    const decided = (() => {
      try {
        start(found);
      } catch {
        return { offered: false, reason: `cannot start the helper at ${found}` } as DesktopOffer;
      }
      return undefined;
    })();
    const offer = decided ?? (await probe());
    verdict = offer;
    if (!offer.offered) throw new DesktopHelperError("internal", offer.reason);
  }

  /** One op on the live child, with its deadline and its abort hook. */
  function once(
    op: DesktopHelperOp,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    const id = nextId++;
    const timeoutMs =
      op === "shot"
        ? (options.shotTimeoutMs ?? DESKTOP_SHOT_TIMEOUT_MS)
        : (options.callTimeoutMs ?? DESKTOP_CALL_TIMEOUT_MS);
    return new Promise<unknown>((resolveCall, rejectCall) => {
      const onAbort = (): void => {
        const waiter = pending.get(id);
        if (waiter === undefined) return;
        pending.delete(id);
        clearTimeout(waiter.timer);
        rejectCall(new Error("the turn was aborted"));
      };
      const detach = (): void => {
        signal?.removeEventListener("abort", onAbort);
      };
      if (signal?.aborted === true) {
        rejectCall(new Error("the turn was aborted"));
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        detach();
        rejectCall(new Error("the desktop helper did not answer in time"));
      }, timeoutMs);
      pending.set(id, { resolve: resolveCall, reject: rejectCall, timer, detach });
      send(id, { op, ...args });
    });
  }

  return {
    ready,
    offer: () => verdict,
    async call(op, args, signal) {
      if (disposed) throw new Error(CLOSED);
      await ensureChild();
      try {
        return await once(op, args, signal);
      } catch (error) {
        // The helper died between our write and its answer (a crash right after
        // the previous reply is the real case): respawn ONCE and retry — every
        // op here is read-only — then let the failure stand.
        if (
          disposed ||
          signal?.aborted === true ||
          !(error instanceof Error) ||
          error.message !== STOPPED
        ) {
          throw error;
        }
        await ensureChild();
        return await once(op, args, signal);
      }
    },
    dispose() {
      disposed = true;
      killChild(CLOSED);
    },
  };
}
