/**
 * The phone's scene3d poster service (docs/feat/scene3d-phone-viewer.md): which
 * poster the ONE hidden renderer is asked for, when, and what its answer may
 * change. Pure — the WebView is a port (`inject`, `reload`), the persistent copy
 * is a port, the clock is a port; `Scene3dPosterRenderer.tsx` and
 * `scene3d-render-expo.ts` supply them. The diagram service's pattern.
 *
 * Rules (each pinned by `test/scene3d-render-service.test.ts`):
 * - one poster in flight (serial queue); the next is injected after an answer;
 * - an answer counts only through `parseScene3dReply` with the in-flight id;
 * - memory cache, then the file (named by the page's build stamp, so known only
 *   once the page is attached), then the renderer; a poster is written back, and
 *   a failed write still shows the poster (its data uri);
 * - no answer in time (20 s) fails the key RETRYABLE and reloads the page;
 * - a `webgl` failure (the page's context is lost for good) does the same;
 * - the page's content process killed: reload and requeue that poster ONCE, then
 *   fail it;
 * - the page asset unavailable: every pending poster fails (never an endless
 *   loader), and so does every request until a page attaches;
 * - pages STACK (docs/feat/scene3d-gallery.md): the last attached is asked; a
 *   page that leaves (detach, timeout, `webgl`, killed) hands its in-flight job
 *   and the queue to the page below. A timeout or `webgl` reloads the page that
 *   was asked, wherever it sits in the stack.
 */
import { scene3dRequestScript } from "@tentacle/core";
import { parseScene3dMessage } from "./scene3d-bridge.ts";
import { type Scene3dCache, scene3dPosterPath } from "./scene3d-cache.ts";

export const SCENE3D_RENDER_TIMEOUT_MS = 20_000;

export type Scene3dPosterState =
  | { readonly status: "rendering" }
  | { readonly status: "done"; readonly uri: string }
  | { readonly status: "failed"; readonly retry: boolean };

export interface Scene3dPosterJob {
  /** `scene3dPosterKey(...)`. */
  readonly key: string;
  /** The canonical scene JSON. */
  readonly canonical: string;
  readonly variant: number | null;
  readonly width: number;
  readonly height: number;
  readonly background: string;
}

export interface Scene3dRendererPort {
  inject(script: string): void;
  /** Throw the page away and load it again; it attaches anew when loaded. */
  reload(): void;
}

/** The persistent copy, by path relative to the cache root; both answer a uri. */
export interface Scene3dFileStore {
  read(path: string): Promise<string | null>;
  write(path: string, png: Uint8Array): Promise<string>;
}

export interface Scene3dTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface Scene3dRenderServiceOptions {
  readonly cache: Scene3dCache;
  readonly files?: Scene3dFileStore;
  readonly timers?: Scene3dTimers;
  readonly timeoutMs?: number;
}

export interface Scene3dRenderService {
  state(key: string): Scene3dPosterState | undefined;
  /** Ask for a poster (idempotent while rendering or done; retries a retryable failure). */
  request(job: Scene3dPosterJob): void;
  subscribe(key: string, listener: () => void): () => void;
  /** The page loaded (`stamp` = its build): it may be asked. Returns the detach. */
  attach(port: Scene3dRendererPort, stamp: string): () => void;
  /** The renderer's `onMessage` data, verbatim (untrusted). */
  receive(data: string): void;
  /** The page's content process was killed (iOS memory pressure). */
  terminated(): void;
  /** The page asset could not be loaded. */
  unavailable(): void;
}

/** One attached page and its build stamp. */
interface Entry {
  readonly port: Scene3dRendererPort;
  readonly stamp: string;
}

const realTimers: Scene3dTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createScene3dRenderService(
  options: Scene3dRenderServiceOptions,
): Scene3dRenderService {
  const { cache, files } = options;
  const timers = options.timers ?? realTimers;
  const timeoutMs = options.timeoutMs ?? SCENE3D_RENDER_TIMEOUT_MS;
  const states = new Map<string, Scene3dPosterState>();
  const listeners = new Map<string, Set<() => void>>();
  /** Waiting for a page (and its stamp) before the file lookup. */
  let waiting: Scene3dPosterJob[] = [];
  const queue: Scene3dPosterJob[] = [];
  const requeued = new Set<string>();
  /**
   * Attached pages, the last one active: the gallery's renderer goes over the
   * session screen's and, when it leaves, the queue goes back down
   * (docs/feat/scene3d-gallery.md, design 4).
   */
  const ports: Entry[] = [];
  let down = false;
  let inFlight: { id: string; job: Scene3dPosterJob; timer: unknown; entry: Entry } | null = null;
  let seq = 0;

  const active = (): Entry | null => ports[ports.length - 1] ?? null;

  /** Take a page off the stack; a job in flight on it goes back to the queue's head. */
  const drop = (entry: Entry) => {
    const at = ports.indexOf(entry);
    if (at < 0) return;
    ports.splice(at, 1);
    if (inFlight !== null && inFlight.entry === entry) {
      timers.clear(inFlight.timer);
      queue.unshift(inFlight.job);
      inFlight = null;
    }
  };

  /** The active page may have changed: what waited for a page is looked up, the queue moves. */
  const activate = () => {
    const top = active();
    if (top === null) return;
    const pending = waiting;
    waiting = [];
    for (const job of pending) lookup(job, top.stamp);
    pump();
  };

  const set = (key: string, state: Scene3dPosterState) => {
    states.set(key, state);
    for (const listener of listeners.get(key) ?? []) listener();
  };

  const done = (key: string, uri: string) => {
    cache.put(key, uri);
    set(key, { status: "done", uri });
  };

  const pump = () => {
    const entry = active();
    if (entry === null || inFlight !== null) return;
    const job = queue.shift();
    if (job === undefined) return;
    seq += 1;
    const id = `s${seq}-${Math.random().toString(36).slice(2, 10)}`;
    const timer = timers.set(() => {
      if (inFlight?.id !== id) return;
      inFlight = null;
      set(job.key, { status: "failed", retry: true });
      // The page that did not answer is the one asked, wherever it now is.
      drop(entry);
      entry.port.reload();
      activate();
    }, timeoutMs);
    inFlight = { id, job, timer, entry };
    entry.port.inject(
      scene3dRequestScript({
        op: "poster",
        id,
        scene: job.canonical,
        variant: job.variant,
        width: job.width,
        height: job.height,
        background: job.background,
      }),
    );
  };

  const lookup = (job: Scene3dPosterJob, pageStamp: string) => {
    if (files === undefined) {
      queue.push(job);
      pump();
      return;
    }
    files
      .read(scene3dPosterPath(pageStamp, job.key))
      .catch(() => null)
      .then((uri) => {
        if (states.get(job.key)?.status !== "rendering") return;
        if (uri !== null) done(job.key, uri);
        else {
          queue.push(job);
          pump();
        }
      });
  };

  const failAll = () => {
    const keys = [...waiting, ...queue].map((j) => j.key);
    if (inFlight !== null) {
      timers.clear(inFlight.timer);
      keys.push(inFlight.job.key);
      inFlight = null;
    }
    waiting = [];
    queue.length = 0;
    for (const key of keys) set(key, { status: "failed", retry: true });
  };

  return {
    state: (key) => states.get(key),

    request(job) {
      const current = states.get(job.key);
      if (current !== undefined && !(current.status === "failed" && current.retry)) return;
      const hit = cache.get(job.key);
      if (hit !== undefined) {
        set(job.key, { status: "done", uri: hit });
        return;
      }
      if (down) {
        set(job.key, { status: "failed", retry: true });
        return;
      }
      set(job.key, { status: "rendering" });
      const top = active();
      if (top !== null) lookup(job, top.stamp);
      else waiting.push(job);
    },

    subscribe(key, listener) {
      const group = listeners.get(key) ?? new Set<() => void>();
      group.add(listener);
      listeners.set(key, group);
      return () => {
        group.delete(listener);
        if (group.size === 0) listeners.delete(key);
      };
    },

    attach(next, pageStamp) {
      const entry: Entry = { port: next, stamp: pageStamp };
      ports.push(entry);
      down = false;
      activate();
      return () => {
        // A stale detach (the entry already dropped) finds nothing.
        drop(entry);
        activate();
      };
    },

    receive(data) {
      if (inFlight === null) return;
      const reply = parseScene3dMessage(data, new Set([inFlight.id]));
      if (reply === null || reply.t === "ready") return;
      const { job, timer, entry } = inFlight;
      timers.clear(timer);
      inFlight = null;
      if (reply.t === "failed") {
        set(job.key, { status: "failed", retry: reply.code === "webgl" });
        if (reply.code === "webgl") {
          // The page's lost context never comes back: reload it (as on a
          // timeout); the queue goes to the page below, or waits for the fresh
          // page's attach.
          drop(entry);
          entry.port.reload();
          activate();
          return;
        }
      } else if (files === undefined) {
        done(job.key, reply.png);
      } else {
        const fallback = reply.png;
        files
          .write(scene3dPosterPath(entry.stamp, job.key), reply.bytes)
          .catch(() => fallback)
          .then((uri) => done(job.key, uri));
      }
      pump();
    },

    terminated() {
      const lost = active();
      if (inFlight !== null) {
        const { job, timer } = inFlight;
        timers.clear(timer);
        inFlight = null;
        if (requeued.has(job.key)) set(job.key, { status: "failed", retry: true });
        else {
          requeued.add(job.key);
          queue.unshift(job);
        }
      }
      if (lost === null) return;
      drop(lost);
      lost.port.reload();
      activate();
    },

    unavailable() {
      down = true;
      ports.length = 0;
      failAll();
    },
  };
}
