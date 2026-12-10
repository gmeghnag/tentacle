/**
 * The phone's scene3d poster service (docs/feat/scene3d-phone-viewer.md): which
 * poster the ONE hidden renderer is asked for, when, and what its answer may
 * change. Pure — the renderer page is a port (`send`, `reload`), the persistent copy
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
 * - renderers STACK (docs/feat/scene3d-gallery.md): each mounted renderer
 *   opens a SLOT, in mount order; the topmost slot with a loaded page is asked.
 *   A page that goes away (timeout, `webgl`, killed, unavailable, unmount) hands
 *   its in-flight job and the queue to the page below. A reloaded page attaches
 *   again in its OWN slot (never over a later renderer), and a kill or an
 *   unavailable page is reported by the slot of the page it happened to.
 */
import type { Scene3dRequest } from "@tentacle/core";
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
  /** Hand the page one request (the phone injects a script, the web posts a message). */
  send(req: Scene3dRequest): void;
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
  /** A renderer mounted: its slot, over every slot opened before it. */
  open(): Scene3dRendererSlot;
  /** `open()` + `attach` of one page; the returned detach closes the slot. */
  attach(port: Scene3dRendererPort, stamp: string): () => void;
  /** The renderer's `onMessage` data, verbatim (untrusted). */
  receive(data: string): void;
}

/** One renderer's place in the stack; it outlives its page's reloads. */
export interface Scene3dRendererSlot {
  /** Its page loaded (`stamp` = its build): it may be asked — again after a reload, in the same place. */
  attach(port: Scene3dRendererPort, stamp: string): void;
  /** Its page's content process was killed (iOS memory pressure). */
  terminated(): void;
  /** Its page asset could not be loaded. */
  unavailable(): void;
  /** The renderer unmounted: the slot leaves the stack (idempotent). */
  close(): void;
}

/** A slot: its loaded page (null while loading, reloading or unavailable). */
interface Entry {
  port: Scene3dRendererPort | null;
  stamp: string;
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
   * Renderer slots in mount order, the topmost LOADED one active: the gallery's
   * renderer goes over the session screen's and, when its page is away, the
   * queue goes back down (docs/feat/scene3d-gallery.md, design 4).
   */
  const slots: Entry[] = [];
  let down = false;
  let inFlight: {
    id: string;
    job: Scene3dPosterJob;
    timer: unknown;
    entry: Entry;
    port: Scene3dRendererPort;
    stamp: string;
  } | null = null;
  let seq = 0;

  const active = (): Entry | null => {
    for (let i = slots.length - 1; i >= 0; i -= 1) {
      const entry = slots[i];
      if (entry !== undefined && entry.port !== null) return entry;
    }
    return null;
  };

  /** A slot's page goes away (the slot keeps its place); a job in flight on it goes back to the queue's head. */
  const unload = (entry: Entry) => {
    entry.port = null;
    if (inFlight !== null && inFlight.entry === entry) {
      timers.clear(inFlight.timer);
      queue.unshift(inFlight.job);
      inFlight = null;
    }
  };

  /** The page that failed is reloaded; it attaches again in its own slot. */
  const reload = (entry: Entry, port: Scene3dRendererPort) => {
    unload(entry);
    port.reload();
    activate();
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
    if (entry === null || entry.port === null || inFlight !== null) return;
    const { port, stamp } = entry;
    const job = queue.shift();
    if (job === undefined) return;
    seq += 1;
    const id = `s${seq}-${Math.random().toString(36).slice(2, 10)}`;
    const timer = timers.set(() => {
      if (inFlight?.id !== id) return;
      inFlight = null;
      set(job.key, { status: "failed", retry: true });
      // The page that did not answer is the one asked, wherever it now is.
      reload(entry, port);
    }, timeoutMs);
    inFlight = { id, job, timer, entry, port, stamp };
    port.send({
      op: "poster",
      id,
      scene: job.canonical,
      variant: job.variant,
      width: job.width,
      height: job.height,
      background: job.background,
    });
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

    open,

    attach(port, pageStamp) {
      const slot = open();
      slot.attach(port, pageStamp);
      return slot.close;
    },

    receive(data) {
      if (inFlight === null) return;
      const reply = parseScene3dMessage(data, new Set([inFlight.id]));
      // `ready`/`moved` belong to a shown page, never to a poster job.
      if (reply === null || reply.t === "ready" || reply.t === "moved" || reply.t === "physics")
        return;
      const { job, timer, entry, port, stamp } = inFlight;
      timers.clear(timer);
      inFlight = null;
      if (reply.t === "failed") {
        set(job.key, { status: "failed", retry: reply.code === "webgl" });
        if (reply.code === "webgl") {
          // The page's lost context never comes back: reload it (as on a
          // timeout); the queue goes to the page below, or waits for the fresh
          // page's attach.
          reload(entry, port);
          return;
        }
      } else if (files === undefined) {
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
  };

  function open(): Scene3dRendererSlot {
    const entry: Entry = { port: null, stamp: "" };
    slots.push(entry);
    return {
      attach(port, pageStamp) {
        if (!slots.includes(entry)) return; // a page loaded after its renderer left
        entry.port = port;
        entry.stamp = pageStamp;
        down = false;
        activate();
      },

      terminated() {
        if (inFlight !== null && inFlight.entry === entry) {
          const { job, timer } = inFlight;
          timers.clear(timer);
          inFlight = null;
          if (requeued.has(job.key)) set(job.key, { status: "failed", retry: true });
          else {
            requeued.add(job.key);
            queue.unshift(job);
          }
        }
        const port = entry.port;
        if (port !== null) reload(entry, port);
      },

      unavailable() {
        if (!slots.includes(entry)) return;
        unload(entry);
        if (active() !== null) {
          activate();
          return;
        }
        down = true;
        failAll();
      },

      close() {
        const at = slots.indexOf(entry);
        if (at < 0) return;
        unload(entry);
        slots.splice(at, 1);
        activate();
      },
    };
  }
}
