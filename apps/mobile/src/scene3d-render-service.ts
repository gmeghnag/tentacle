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
 *   loader), and so does every request until a page attaches.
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
  let port: Scene3dRendererPort | null = null;
  let stamp: string | null = null;
  let down = false;
  let inFlight: { id: string; job: Scene3dPosterJob; timer: unknown } | null = null;
  let seq = 0;

  const set = (key: string, state: Scene3dPosterState) => {
    states.set(key, state);
    for (const listener of listeners.get(key) ?? []) listener();
  };

  const done = (key: string, uri: string) => {
    cache.put(key, uri);
    set(key, { status: "done", uri });
  };

  const pump = () => {
    if (port === null || inFlight !== null) return;
    const job = queue.shift();
    if (job === undefined) return;
    seq += 1;
    const id = `s${seq}-${Math.random().toString(36).slice(2, 10)}`;
    const timer = timers.set(() => {
      if (inFlight?.id !== id) return;
      inFlight = null;
      set(job.key, { status: "failed", retry: true });
      const stuck = port;
      port = null;
      stuck?.reload();
    }, timeoutMs);
    inFlight = { id, job, timer };
    port.inject(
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
      if (port !== null && stamp !== null) lookup(job, stamp);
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
      port = next;
      stamp = pageStamp;
      down = false;
      const pending = waiting;
      waiting = [];
      for (const job of pending) lookup(job, pageStamp);
      pump();
      return () => {
        if (port !== next) return;
        port = null;
        if (inFlight !== null) {
          timers.clear(inFlight.timer);
          queue.unshift(inFlight.job);
          inFlight = null;
        }
      };
    },

    receive(data) {
      if (inFlight === null) return;
      const reply = parseScene3dMessage(data, new Set([inFlight.id]));
      // `ready`/`moved` belong to a shown page, never to a poster job.
      if (reply === null || reply.t === "ready" || reply.t === "moved") return;
      const { job, timer } = inFlight;
      timers.clear(timer);
      inFlight = null;
      if (reply.t === "failed") {
        set(job.key, { status: "failed", retry: reply.code === "webgl" });
        if (reply.code === "webgl") {
          // The page's lost context never comes back: reload it (as on a
          // timeout); the queue waits for the fresh page's attach.
          const dead = port;
          port = null;
          dead?.reload();
          return;
        }
      } else if (files === undefined || stamp === null) {
        done(job.key, reply.png);
      } else {
        const fallback = reply.png;
        files
          .write(scene3dPosterPath(stamp, job.key), reply.bytes)
          .catch(() => fallback)
          .then((uri) => done(job.key, uri));
      }
      pump();
    },

    terminated() {
      const lost = port;
      port = null;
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
      lost?.reload();
    },

    unavailable() {
      down = true;
      port = null;
      failAll();
    },
  };
}
