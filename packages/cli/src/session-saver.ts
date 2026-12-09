/**
 * Fire-and-forget session saves that can neither crash the process nor fail
 * silently. The store's `save` rejects on EACCES/ENOSPC/…; an unhandled
 * rejection would kill the live TUI (and print a raw stack over Ink). Here
 * every save's outcome is handled: the first failure of a uid becomes one
 * in-TUI notice, a later success says so, and whatever is still unsaved at
 * teardown is reported once Ink has unmounted. The teardown wait is bounded: a
 * hung filesystem must not freeze the terminal after the TUI is gone.
 */
import type { SessionRecord, TitleState } from "@tentacle/agent";
import { type ChatMessage, type Notice, info, shortSessionId, warning } from "@tentacle/core";
import type { LogMeta, LogSessionStore, LogWrite } from "@tentacle/daemon";
import type { ArtifactMeta } from "@tentacle/protocol";
import { type Voice, createVoice } from "./say.ts";

/**
 * All the saver needs from a store (the laptop's `LogSessionStore`): `write`
 * (one `session/log` read), its promise settling with the write, and `remove`;
 * `saveAside` when the store can keep a diverged copy.
 */
export type SaveTarget = Pick<LogSessionStore, "write" | "remove"> &
  Partial<
    Pick<
      LogSessionStore,
      | "saveAside"
      | "fork"
      | "putBlob"
      | "readBlob"
      | "blobIndex"
      | "putArtifact"
      | "artifactManifest"
    >
  >;

/** A uid's last save outcome: fine, or failing with the latest error. */
export type SaveState =
  | { readonly failing: false }
  | { readonly failing: true; readonly error: string };

/**
 * The next state of one uid after a save settles, and the notice to show (if
 * any): only the ok→failing and failing→ok transitions speak, so a disk that
 * stays full doesn't print a warning after every turn.
 */
export function nextSaveState(
  previous: SaveState,
  id: string,
  outcome: { readonly ok: true } | { readonly ok: false; readonly error: string },
): { readonly state: SaveState; readonly notice: Notice | null } {
  const short = id.slice(0, 8);
  if (outcome.ok) {
    return {
      state: { failing: false },
      notice: previous.failing ? info("Session saved again") : null,
    };
  }
  return {
    state: { failing: true, error: outcome.error },
    notice: previous.failing
      ? null
      : warning(
          "Session not saved",
          `${outcome.error} · the conversation continues · tentacle retries after the next turn`,
        ),
  };
}

export interface DrainOptions {
  /** Give up waiting after this long (default 10 s); the sessions still pending are reported. */
  readonly timeoutMs?: number;
  /** Call `onSlow` once if saves are still pending after this long (default 1 s). */
  readonly slowMs?: number;
  /** Told which sessions are still being saved, so a slow exit says why it waits. */
  readonly onSlow?: (ids: readonly string[]) => void;
  /** The voice the unsaved-session warnings are rendered in (docs/feat/cli-voice.md). Default: no colour. */
  readonly voice?: Voice;
}

export class SessionSaver {
  private readonly states = new Map<string, SaveState>();
  /**
   * Each save's outcome handler (→ its uid) until it has run: what `drain` waits
   * for. The saver relies only on `save`'s own promise, not on how the store
   * orders its internal settling.
   */
  private readonly pending = new Map<Promise<void>, string>();
  /** Uids whose local copy was removed: a later save of one is dropped (never written back). */
  private readonly removed = new Set<string>();
  private readonly listeners: Array<(saved: { readonly id: string }) => void> = [];

  constructor(
    private readonly target: SaveTarget,
    private readonly notify: (notice: Notice) => void,
  ) {}

  /**
   * Told of every session a save takes (a laptop-side bookkeeping hook, e.g.
   * the kept index's latest session). A listener that throws is ignored.
   */
  observe(listener: (saved: { readonly id: string }) => void): void {
    this.listeners.push(listener);
  }

  /** Save one `session/log` read in the background; the outcome is reported, never thrown. */
  write(update: LogWrite): void {
    this.track(update.id, () => this.target.write(update));
  }

  /**
   * Keep the chat `/clear` is about to drop as a NEW session (docs/feat/clear-fork-history.md),
   * queued in `sourceId`'s store queue so it precedes the save that drops it. The
   * outcome is reported like a save, never thrown. No `observe` listener: a fork
   * is not the "latest session".
   */
  keepFork(sourceId: string, update: LogWrite): void {
    if (!this.target.fork || this.removed.has(sourceId)) {
      return;
    }
    let started: Promise<void>;
    try {
      started = this.target.fork(sourceId, update);
    } catch (error) {
      started = Promise.reject(error);
    }
    const settled = started.then(
      () => this.settle(sourceId, { ok: true }),
      (error: unknown) =>
        this.settle(sourceId, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
    );
    this.pending.set(settled, sourceId);
    void settled.finally(() => this.pending.delete(settled));
  }

  private track(id: string, start: () => Promise<void>): void {
    if (this.removed.has(id)) {
      return;
    }
    for (const listener of this.listeners) {
      try {
        listener({ id });
      } catch {
        // Bookkeeping must never break a save.
      }
    }
    const settled = start().then(
      () => this.settle(id, { ok: true }),
      (error: unknown) =>
        this.settle(id, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
    );
    this.pending.set(settled, id);
    void settled.finally(() => this.pending.delete(settled));
  }

  /**
   * Keep a copy the daemon's history diverged from (docs/feat/session-log.md
   * F1) in its own aside file, and say so in the TUI. Resolves once it is
   * durable; REJECTS when it is not (the caller then keeps the session file as
   * it is, and tries again at the next save) — never a silent loss.
   */
  async saveAside(
    id: string,
    meta: LogMeta,
    messages: readonly ChatMessage[],
    title: TitleState,
  ): Promise<void> {
    if (!this.target.saveAside) {
      throw new Error("this store cannot keep a copy aside");
    }
    const file = await this.target.saveAside(id, meta, messages, title);
    try {
      this.notify(
        warning(
          "Two copies of this session differed",
          `the history diverged (a restart reseeded it) · this copy is kept aside in ${file}`,
        ),
      );
    } catch {
      // A broken listener must not undo a write that landed.
    }
  }

  /**
   * Keep one image this laptop attached to `id` on disk, beside its log
   * (docs/feat/attachments-durable.md D4), in the store's per-uid queue — so a
   * `remove` queued after it leaves no orphan dir. Resolves once durable, or
   * at once when there is nothing to do (the uid was removed, the store keeps
   * no blobs); REJECTS when the write failed (the caller says so once).
   * `drain` waits for it like a save.
   */
  putBlob(id: string, blobId: string, bytes: Uint8Array): Promise<void> {
    if (!this.target.putBlob || this.removed.has(id)) {
      return Promise.resolve();
    }
    let started: Promise<void>;
    try {
      started = this.target.putBlob(id, blobId, bytes);
    } catch (error) {
      started = Promise.reject(error);
    }
    const settled = started.then(
      () => {},
      () => {},
    );
    this.pending.set(settled, id);
    void settled.finally(() => this.pending.delete(settled));
    return started;
  }

  /** One image of `id` on this laptop's disk, or `null` (absent, unreadable, no blob store). */
  async readBlob(id: string, blobId: string): Promise<Uint8Array | null> {
    if (!this.target.readBlob) return null;
    return this.target.readBlob(id, blobId).catch(() => null);
  }

  /** `id`'s images on this laptop's disk, id → size (the per-session cap's used side). */
  blobIndex(id: string): ReadonlyMap<string, number> {
    return this.target.blobIndex ? this.target.blobIndex(id) : new Map();
  }

  /**
   * Keep one artifact version beside `id`'s log (docs/feat/model-artifacts.md
   * D11), in the store's per-uid queue — so a `remove` queued after it leaves no
   * orphan dir. Resolves at once when there is nothing to do (the uid was
   * removed, the store keeps no artifacts); REJECTS when the write failed.
   */
  putArtifact(id: string, meta: ArtifactMeta, bytes: Uint8Array): Promise<void> {
    if (!this.target.putArtifact || this.removed.has(id)) {
      return Promise.resolve();
    }
    return this.target.putArtifact(id, meta, bytes);
  }

  /** The artifact versions already kept for `id`, oldest first (`"refused"`: a newer tentacle's format). */
  artifactManifest(id: string): readonly ArtifactMeta[] | "refused" {
    if (!this.target.artifactManifest || this.removed.has(id)) return [];
    return this.target.artifactManifest(id);
  }

  /** Whether `id`'s local copy was removed (nothing of it is written again). */
  isRemoved(id: string): boolean {
    return this.removed.has(id);
  }

  /**
   * A save that never reached the store (its history could not be read back):
   * reported exactly like a failed write — one notice on the transition, and
   * `drain` lists it until a later save of the uid succeeds.
   */
  failed(id: string, error: string): void {
    this.settle(id, { ok: false, error });
  }

  /**
   * Remove `id`'s local copy for good (the daemon says the session was
   * deleted): queued after any save in flight (the store's per-uid queue), and
   * no later save writes it back. A failure is one notice; `drain` waits for it.
   */
  remove(id: string): void {
    this.removed.add(id);
    this.states.delete(id);
    const settled = this.target.remove(id).then(
      () => {},
      (error: unknown) => {
        try {
          this.notify(
            warning(
              "Couldn't remove the local copy of the session",
              error instanceof Error ? error.message : String(error),
            ),
          );
        } catch {
          // A broken listener must not become an unhandled rejection.
        }
      },
    );
    this.pending.set(settled, id);
    void settled.finally(() => this.pending.delete(settled));
  }

  private settle(
    id: string,
    outcome: { readonly ok: true } | { readonly ok: false; readonly error: string },
  ): void {
    if (this.removed.has(id)) {
      return; // deleted (a save in flight, a failed read): nothing left to save or report
    }
    const { state, notice } = nextSaveState(this.states.get(id) ?? { failing: false }, id, outcome);
    this.states.set(id, state);
    if (notice) {
      try {
        this.notify(notice);
      } catch {
        // A broken listener must not turn a handled save into an unhandled
        // rejection; the state is recorded, so `drain` still reports it.
      }
    }
  }

  /** Synchronous `drain() → []`: no save pending and none whose last one failed (an exit net's check). */
  clean(): boolean {
    return this.pending.size === 0 && ![...this.states.values()].some((state) => state.failing);
  }

  /**
   * The same for ONE uid — what a session hop needs before it opens the
   * session elsewhere (docs/feat/session-hop.md D1 step 3): a failed save of
   * ANOTHER uid (a `/clear` fork, a session of the same store) is not this
   * session's business, so `clean()` would refuse a hop for no reason (review M1).
   */
  cleanFor(id: string): boolean {
    return !this.pendingIds().includes(id) && this.states.get(id)?.failing !== true;
  }

  private pendingIds(): string[] {
    return [...new Set(this.pending.values())];
  }

  /**
   * Wait (bounded) for every pending save, then return one line per session that
   * is not safely on disk — its LAST save failed, or it was still being written
   * when the wait gave up — for the caller to print after the TUI has unmounted.
   */
  async drain(options: DrainOptions = {}): Promise<string[]> {
    const {
      timeoutMs = 10_000,
      slowMs = 1_000,
      onSlow,
      voice = createVoice({ colour: false }),
    } = options;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<true>((resolve) => {
      giveUp = setTimeout(() => resolve(true), timeoutMs);
    });
    const slow = setTimeout(() => {
      if (this.pending.size > 0) {
        onSlow?.(this.pendingIds());
      }
    }, slowMs);
    try {
      while (this.pending.size > 0) {
        const done = Promise.all(this.pending.keys()).then(() => false as const);
        if (await Promise.race([done, timedOut])) {
          break;
        }
      }
    } finally {
      clearTimeout(giveUp);
      clearTimeout(slow);
    }
    // docs/feat/cli-voice.md D6: one warning per session, its short id, the why.
    const unsaved = (id: string, why: string): string =>
      voice.warning("session.not_saved", {
        what: `Session ${shortSessionId(id)} not saved`,
        why: `${why} · the file on disk is from an earlier save`,
      });
    const lines: string[] = [];
    const stillWriting = this.pendingIds();
    for (const id of stillWriting) {
      lines.push(unsaved(id, `gave up waiting after ${Math.round(timeoutMs / 1000)}s`));
    }
    for (const [id, state] of this.states) {
      if (state.failing && !stillWriting.includes(id)) {
        lines.push(unsaved(id, state.error));
      }
    }
    return lines;
  }
}
