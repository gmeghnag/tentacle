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
import { closeSync, existsSync, mkdirSync, openSync, renameSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { redactText } from "@tentacle/agent";
import type { DesktopKeysOs, TraceSink } from "@tentacle/core";
import type { ToolGroupUnavailable } from "@tentacle/protocol";
import {
  DESKTOP_ABORTED_MESSAGE,
  DESKTOP_ACTION_TIMEOUT_MS,
  DESKTOP_HELPER_PROTOCOL,
  DESKTOP_MAX_LINE_BYTES,
  DESKTOP_STOPPED_MESSAGE,
  DESKTOP_TIMEOUT_MESSAGE,
  DesktopHelperError,
  type DesktopHelperEvent,
  type DesktopHelperOp,
  DesktopLeases,
  type DesktopOffer,
  type DesktopProbeOutcome,
  type DesktopProbeResult,
  DesktopProbeResult as DesktopProbeResultSchema,
  type DesktopToolset,
  type DesktopToolsetOptions,
  createDesktopToolset,
  encodeDesktopRequest,
  isReadOnlyDesktopOp,
  offerVerdict,
  parseDesktopEvent,
  parseDesktopReply,
  withIdentities,
} from "@tentacle/tools";
import { ByteFramer } from "@tentacle/transport";

/** The helper's file name, beside the running `tentacle` and in the config dir. */
export const DESKTOP_HELPER_BINARY = "tentacle-desktop";

/**
 * The helper's binary on this platform (feat d5, OD15): Windows needs the `.exe`
 * suffix, and `Bun.spawn` would not find it without one. macOS (and any other
 * host) keeps the D1 name byte for byte.
 */
export function desktopHelperBinaryName(platform: string = process.platform): string {
  return platform === "win32" ? `${DESKTOP_HELPER_BINARY}.exe` : DESKTOP_HELPER_BINARY;
}

/** How long `ready()` waits for the probe answer before giving up (plan decision 6). */
export const DESKTOP_PROBE_TIMEOUT_MS = 2000;
/** Per-call deadlines: a shot is a few MB over the OS's capture API. */
export const DESKTOP_CALL_TIMEOUT_MS = 5000;
export const DESKTOP_SHOT_TIMEOUT_MS = 10_000;

/**
 * The chord table an OS gets (OD13): the wire names three OSes, the policy has
 * two tables. No linux helper ships; if one ever does, ⌃ is its everyday
 * modifier, so it takes the win32 allowlist — the darwin table would cover ⌃V
 * through a lease (a clipboard read nobody asked for).
 */
export function desktopKeysOsOf(os: DesktopProbeResult["os"]): DesktopKeysOs {
  return os === "darwin" ? "darwin" : "win32";
}

/**
 * The desktop's `session/tools.unavailable` entry, in FIXED words
 * (docs/fix/browser-tools-need-extension.md D5): the link's own reason can carry
 * a helper PATH, so it is mapped here, never forwarded.
 */
export function desktopUnavailable(
  offer: DesktopOffer,
  platform: string = process.platform,
): ToolGroupUnavailable | undefined {
  // No helper ships for this OS and `tentacle desktop setup` refuses there: the
  // browser's own `unsupported` words, never a dead instruction.
  if (platform !== "darwin" && platform !== "win32") {
    return { group: "desktop", reason: "not supported on this system yet" };
  }

  if (offer.offered) return undefined;
  return {
    group: "desktop",
    reason:
      offer.reason === "no helper installed"
        ? "helper not installed — run tentacle desktop setup"
        : "helper not available — run tentacle desktop status",
  };
}

/**
 * The daemon's ONE desktop toolset over its link (the `browserToolsetOf` shape):
 * the generic `redactText` net runs last on every text the tools return,
 * whatever `tools.redactSecrets` says.
 *
 * d3b: it also BUILDS the lease store (one per link, because a lease is one
 * helper's token), subscribes the helper's own news (a stop ends the lease, +10
 * min lengthens it) and its death (every token died with the child). `actions`
 * is `offer.actions` (O4); `cwd` only labels the indicator.
 */
export function desktopToolsetOf(
  link: Pick<DesktopLink, "call" | "onEvent" | "onExit"> &
    Partial<Pick<DesktopLink, "replaceWhenIdle" | "onBack" | "revive">>,
  neverCapture: readonly string[],
  input: {
    readonly actions: boolean;
    readonly cwd: string;
    /**
     * feat/never-capture-origins OD1: the resolved `desktop.neverCaptureOrigins`
     * — the SITES no tool reads or photographs. Absent → the defaults alone,
     * which the toolset applies whatever this says.
     */
    readonly neverCaptureOrigins?: readonly string[];
    /** The resolved `desktop.autoAllowApps` (feat/desktop-whole-pc P4 c). Absent → off. */
    readonly autoAllowApps?: boolean;
    /** The dev latency sink (`TENTACLE_DESKTOP_TRACE=1`); absent → no tracing. */
    readonly trace?: TraceSink;
    /** The probe's OS, as the wire reports it (narrowed by `desktopKeysOsOf`). */
    readonly os: DesktopProbeResult["os"];
    /**
     * Live video (docs/feat/live-lv1c.md): `desktop.liveVideo` AND the probe's
     * `stream` fact, decided by the host. Absent → off.
     */
    readonly liveVideo?: boolean;
    /**
     * `desktop.liveVideo.diagnostics` (owner 2026-12-17): the phone's every-2-s
     * playback report, announced to it at start. Absent → off; the end summary is
     * logged either way.
     */
    readonly liveDiagnostics?: boolean;
    /**
     * feat/desktop-live-view-manual: may a paired phone watch a window without
     * the model (`desktop.phoneView` + live video + the probe's `stream`/`view`)?
     * Absent → the host offers no phone view.
     */
    readonly phoneView?: DesktopToolsetOptions["phoneView"];
    /** The relay's TURN mint (docs/feat/live-lv4.md), late-bound by `serve`. Absent → no servers. */
    readonly turn?: DesktopToolsetOptions["turn"];
    /** Where the live view's log lines go (docs/fix/live-video-diagnostics.md): `serve`'s log. */
    readonly log?: DesktopToolsetOptions["log"];
    /**
     * feat/desktop-person-pause: the probe's `controls.pause` (the offer's
     * `pause`). Absent/false → the person's input stops, as before, and no
     * `pausable`/`pause_*` is ever sent to that helper.
     */
    readonly pause?: boolean;
    /**
     * feat/browser-person-pause D8: the probe's `controls.watch` (the offer's
     * `watch`). Only with `pause` → the browser tools' watch windows; else no
     * `watch`/`unwatch` is ever sent and the browser has no pause.
     */
    readonly watch?: boolean;
    /**
     * feat/desktop-whole-pc P1: the probe's `controls.judge` (the offer's `judge`).
     * Only then is `asking` sent around each desktop question (fire-and-forget).
     */
    readonly judge?: boolean;
    /**
     * Can the browser tools act on a Chrome window right now (Q1,
     * fix/desktop-browser-routing)? Absent → every act on one is a hard ask.
     */
    readonly browserLinked?: () => Promise<boolean>;
    /**
     * The daemon's ONE turn-taint store, the SAME instance the browser toolset
     * got (docs/feat/turn-taint.md D5). Absent → no taint.
     */
    readonly taint?: DesktopToolsetOptions["taint"];
  },
): DesktopToolset {
  const now = (): number => Date.now();
  // One fan-out for the lease store's changes and the live view's (`changed`).
  const fanOut = (sessionId: string): void => {
    for (const listener of watchers) {
      try {
        listener(sessionId);
      } catch {
        // One session's banner never starves another's.
      }
    }
  };
  const leases = new DesktopLeases({
    now,
    arm: (arm) => link.call("arm", { ...arm }),
    //Fire-and-forget: a lease also ends from a timer or the helper's own event.
    disarm: (token) => void link.call("disarm", { token }).catch(() => {}),
    wake: () => link.revive?.(),
    labelOf: (sessionId) => `${basename(input.cwd)} · ${sessionId.slice(0, 8)}`,
    onChange: fanOut,
    // The chip is a view: fire-and-forget, the phone and the cap still end a pause.
    ...(input.pause === true
      ? {
          pause: {
            show: (show) => void link.call("pause_show", { ...show }).catch(() => {}),
            clear: (pause) => void link.call("pause_clear", { pause }).catch(() => {}),
          },
        }
      : {}),
    // A watch is AWAITED (a refusal → the act runs unwatched); its end is fire-and-forget.
    ...(input.pause === true && input.watch === true
      ? {
          watch: {
            on: (watch) => link.call("watch", { ...watch }),
            off: (id) => void link.call("unwatch", { watch: id }).catch(() => {}),
          },
        }
      : {}),
  });
  // D4: each hosted session (and the toolset's thumbnail cache) watches here.
  const watchers = new Set<(sessionId: string) => void>();
  const toolset = createDesktopToolset({
    ...(input.trace ? { trace: input.trace } : {}),
    ...(input.judge === true
      ? { asking: (question) => void link.call("asking", { ...question }).catch(() => {}) }
      : {}),
    watch: (listener) => {
      watchers.add(listener);
      return () => {
        watchers.delete(listener);
      };
    },
    backend: {
      call: async (op, args, signal) => withIdentities(op, await link.call(op, args, signal)),
      replaceWhenIdle: (idle) => link.replaceWhenIdle?.(idle),
    },
    neverCapture,
    ...(input.neverCaptureOrigins === undefined
      ? {}
      : { neverCaptureOrigins: input.neverCaptureOrigins }),
    autoAllowApps: input.autoAllowApps === true,
    textNet: (text) => redactText(text),
    leases,
    actions: input.actions,
    os: desktopKeysOsOf(input.os),
    now,
    liveVideo: input.liveVideo === true,
    liveDiagnostics: input.liveDiagnostics === true,
    ...(input.phoneView === undefined ? {} : { phoneView: input.phoneView }),
    changed: fanOut,
    ...(input.turn === undefined ? {} : { turn: input.turn }),
    ...(input.log === undefined ? {} : { log: input.log }),
    ...(input.browserLinked === undefined ? {} : { browserLinked: input.browserLinked }),
    ...(input.taint === undefined ? {} : { taint: input.taint }),
  });
  link.onEvent((event) => toolset.onHelperEvent(event));
  link.onExit(() => toolset.helperExited());
  link.onBack?.(() => leases.helperBack());
  return toolset;
}

/**
 * feat/desktop-live-view-manual: may a paired phone watch a window without the
 * model? The Mac's switch (`desktop.phoneView`, with `liveVideo`), then the
 * helper's `stream` and `view` facts. PURE.
 */
export function phoneViewGate(
  desktop: { readonly phoneView: boolean; readonly liveVideo: boolean },
  offer: { readonly stream?: true; readonly view?: true },
): { readonly available: boolean; readonly why?: string } {
  if (!desktop.phoneView || !desktop.liveVideo) return { available: false, why: "off" };
  if (offer.stream !== true) return { available: false, why: "no-stream" };
  if (offer.view !== true) return { available: false, why: "old-helper" };
  return { available: true };
}

/**
 * Where the helper is looked for, in order (the voice helper's rule, its own
 * triple): beside the running `tentacle`, then `<configDir>/desktop/bin/`.
 * `desktop.helperPath` (a dev override) is D2's.
 */
export function desktopHelperCandidates(input: {
  readonly execPath: string;
  readonly configDir: string;
  /** Default `process.platform`; a test names the host it means. */
  readonly platform?: string;
}): readonly string[] {
  const binary = desktopHelperBinaryName(input.platform ?? process.platform);
  return [
    resolve(input.execPath, "..", binary),
    resolve(input.configDir, "desktop", "bin", binary),
  ];
}

/** The log file the helper's stderr is appended to (never the terminal). */
export function desktopHelperLogPath(configDir: string): string {
  return resolve(configDir, "desktop", "helper.log");
}

/** Over this size the helper's log is rotated to `helper.log.1` at the next spawn. */
export const DESKTOP_HELPER_LOG_MAX_BYTES = 4 * 1024 * 1024;

/** Keep appending to a helper log of this size, or start a fresh one. PURE. */
export function helperLogRotation(size: number): "keep" | "rotate" {
  return size > DESKTOP_HELPER_LOG_MAX_BYTES ? "rotate" : "keep";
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
  /** Default `DESKTOP_ACTION_TIMEOUT_MS`; an ACTING op may wait on a person. */
  readonly actionTimeoutMs?: number;
  /** Default `DESKTOP_MAX_LINE_BYTES`; a test lowers it instead of piping 32 MiB. */
  readonly maxLineBytes?: number;
  /**
   * Default `DESKTOP_DRAIN_GRACE_MS`: how long an exit waits for the child's
   * stdout to end before it fails what is pending. A test lowers it.
   */
  readonly drainGraceMs?: number;
}

/**
 * A reply already in the pipe wins over the exit that follows it, but the pipe
 * is not trusted to end: on win32 a child that died while a request was being
 * written to it can leave its stdout stream open for good, and a call waiting
 * on that drain would hang to its deadline. A reply not read by now is lost.
 */
export const DESKTOP_DRAIN_GRACE_MS = 250;

export interface DesktopLink {
  /** Probe ONCE (bounded), spawning only when a helper exists. Idempotent. */
  ready(): Promise<DesktopOffer>;
  /** The verdict `ready()` reached, or `undefined` before it answered. */
  offer(): DesktopOffer | undefined;
  /** One op on the helper; rejects with a `DesktopHelperError` carrying its code. */
  call(op: DesktopHelperOp, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  /**
   * The helper's unsolicited news: a person's stop (hotkey, menu, the window
   * gone) or their +10 minutes. Never a reply — those go to `call`.
   */
  onEvent(listener: (event: DesktopHelperEvent) => void): () => void;
  /**
   * The child is gone — crashed, EOF, killed, or its protocol was violated.
   * Every token it held died with it, so every lease over this link ends. One that never
   * answered its probe was never a helper: its end is not news.
   */
  onExit(listener: () => void): () => void;
  /** A child answered the probe: there is a helper again (after an `onExit`). */
  onBack(listener: () => void): () => void;
  /** Start a child if none lives: one attempt, never awaited (`onBack` says it worked). */
  revive(): void;
  /**
   * The next call runs on a fresh child. This one is ended when nothing is in flight
   * and `idle()` (nothing armed on it) says so in the same tick; a «no» drops the
   * request, and the caller asks again at its next end.
   */
  replaceWhenIdle(idle: () => boolean): void;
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
const STOPPED = DESKTOP_STOPPED_MESSAGE;
const CLOSED = "the desktop link is closed";

/** A sink call's late failure (a dead pipe) is the exit event's business, never an unhandled rejection. */
function swallow(result: unknown): void {
  if (result instanceof Promise) result.catch(() => {});
}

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
  const eventListeners = new Set<(event: DesktopHelperEvent) => void>();
  const exitListeners = new Set<() => void>();
  const backListeners = new Set<() => void>();
  /** Did the child answer its probe? Only then do others count on it. */
  let lives = false;

  const tell = (listeners: ReadonlySet<() => void>): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // a listener's failure must not keep the others from hearing it
      }
    }
  };

  /** The child died: every listener hears it once (a lease cannot outlive it). */
  const announceExit = (): void => {
    if (!lives) return;
    lives = false;
    tell(exitListeners);
  };

  let replaceIdle: (() => boolean) | undefined;

  /** A macrotask later: the owner of the answer that just came has recorded it by then. */
  const tryReplace = (): void => {
    if (replaceIdle === undefined) return;
    setTimeout(() => {
      const idle = replaceIdle;
      if (idle === undefined || pending.size > 0) return; // the last answer tries again
      replaceIdle = undefined;
      if (child !== undefined && idle()) killChild("the desktop helper is replaced");
    }, 0);
  };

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
    try {
      if (helperLogRotation(statSync(path).size) === "rotate") renameSync(path, `${path}.1`);
    } catch {
      // no log yet, or it cannot be moved: append to whatever is there
    }
    return openSync(path, "a");
  };

  /** Write one request line. A closed stdin is the exit event's business, not a throw here. */
  const send = (id: number, request: Record<string, unknown>): void => {
    const stdin = child?.stdin;
    if (stdin === null || stdin === undefined) return;
    try {
      // A FileSink reports a dead pipe ASYNCHRONOUSLY (a rejected promise from
      // `write`/`flush`, `EPIPE` on win32); unhandled, it is an unhandled
      // rejection that aborts a running test — the exit event is the news.
      swallow(stdin.write(encodeDesktopRequest({ id, ...request } as never)));
      swallow(stdin.flush?.());
    } catch {
      // the child died between the decision and the write
    }
  };

  function attach(proc: DesktopChild, logFd: number): void {
    child = proc;
    const framer = new ByteFramer(
      {
        onLine: (line) => {
          // An EVENT first (d3b): its line carries no `id` and no `ok`, and the
          // helper sends it unasked — a stop, or a person's +10 minutes. Killing
          // the child over one (which is what a reply-only reader does) would
          // take the indicator down exactly when it mattered.
          const event = parseDesktopEvent(line);
          if (event !== null) {
            for (const listener of [...eventListeners]) {
              try {
                listener(event);
              } catch {
                // a listener's failure is not the helper's
              }
            }
            return;
          }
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
          tryReplace();
          if (reply.ok) waiter.resolve(reply.result);
          else {
            const { code, message, choice, typed, returnLeft } = reply.error;
            waiter.reject(new DesktopHelperError(code, message, choice, typed, returnLeft));
          }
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
    const handleExit = (): void => {
      try {
        closeSync(logFd);
      } catch {
        // already closed
      }
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      const grace = new Promise<void>((resolveGrace) => {
        graceTimer = setTimeout(resolveGrace, options.drainGraceMs ?? DESKTOP_DRAIN_GRACE_MS);
      });
      void Promise.race([finished, grace]).then(() => {
        clearTimeout(graceTimer);
        if (child !== proc) return; // killed earlier: its pendings are already failed
        child = undefined;
        failAll(STOPPED);
        announceExit();
      });
    };
    void proc.exited.then(handleExit, handleExit);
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
    // Every token the child held died with it: say so at once, not when the
    // OS gets round to reaping it (O14 relies on this being the same tick).
    announceExit();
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
          else {
            lives = true;
            tell(backListeners);
          }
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

  /**
   * O14 (d3b): an ACTING call that ends on a deadline or an abort leaves a token
   * armed on the helper — nothing else would take it back (the store's own
   * `close` only forgets it), so disarm it here, fire-and-forget. `arm`/
   * `disarm` themselves carry no token to revoke.
   *
   * A live-video start (docs/feat/live-lv1c.md OD-C2) is the exception: its
   * token is the LEASE's, which the person granted, so a slow sidecar must stop
   * the stream (`stream_stop`), never end the lease. `stream_stop` disowns
   * nothing.
   */
  function disownToken(op: DesktopHelperOp, args: Record<string, unknown>): void {
    if (isReadOnlyDesktopOp(op) || op === "arm" || op === "disarm" || op === "stream_stop") return;
    const token = args.token;
    if (typeof token !== "string" || token === "") return;
    send(nextId++, { op: op === "stream_start" ? "stream_stop" : "disarm", token });
  }

  /** One op on the live child, with its deadline and its abort hook. */
  function once(
    op: DesktopHelperOp,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    const id = nextId++;
    // An ACTING op may wait on a person's own screen (a click that takes time to
    // land), so it gets its own, longer deadline (d3b).
    const timeoutMs = isReadOnlyDesktopOp(op)
      ? op === "shot"
        ? (options.shotTimeoutMs ?? DESKTOP_SHOT_TIMEOUT_MS)
        : (options.callTimeoutMs ?? DESKTOP_CALL_TIMEOUT_MS)
      : (options.actionTimeoutMs ?? DESKTOP_ACTION_TIMEOUT_MS);
    return new Promise<unknown>((resolveCall, rejectCall) => {
      const onAbort = (): void => {
        const waiter = pending.get(id);
        if (waiter === undefined) return;
        pending.delete(id);
        clearTimeout(waiter.timer);
        disownToken(op, args);
        tryReplace();
        rejectCall(new Error(DESKTOP_ABORTED_MESSAGE));
      };
      const detach = (): void => {
        signal?.removeEventListener("abort", onAbort);
      };
      if (signal?.aborted === true) {
        // Nothing was written: the token is the store's to close (it does).
        rejectCall(new Error(DESKTOP_ABORTED_MESSAGE));
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        detach();
        disownToken(op, args);
        tryReplace();
        rejectCall(new Error(DESKTOP_TIMEOUT_MESSAGE));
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
        // the previous reply is the real case): respawn ONCE and retry — but
        // ONLY a READ-ONLY op. An acting op is never retried (d3b): a second
        // `input` types twice into whatever is in front now.
        if (
          disposed ||
          signal?.aborted === true ||
          !(error instanceof Error) ||
          error.message !== STOPPED ||
          !isReadOnlyDesktopOp(op)
        ) {
          throw error;
        }
        await ensureChild();
        return await once(op, args, signal);
      }
    },
    onEvent(listener) {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    onExit(listener) {
      exitListeners.add(listener);
      return () => {
        exitListeners.delete(listener);
      };
    },
    onBack(listener) {
      backListeners.add(listener);
      return () => {
        backListeners.delete(listener);
      };
    },
    revive() {
      if (!disposed) ensureChild().catch(() => {});
    },
    replaceWhenIdle(idle) {
      replaceIdle = idle;
      tryReplace();
    },
    dispose() {
      disposed = true;
      killChild(CLOSED);
    },
  };
}
