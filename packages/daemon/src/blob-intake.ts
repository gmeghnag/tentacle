/**
 * The daemon's side of a blob upload (docs/feat/blob-upload.md): one
 * connection's open streams (`BlobMux`) and which blob each one feeds.
 *
 * No I/O of its own: the session store, the `blob/have` notification and the
 * channel-closing `violation` are injected by the `Connection`.
 *
 * `accept` is SYNCHRONOUS from the frame to the store's append (AGENTS §7,
 * "don't serialize the RPC peer"): the frame's payload is only valid during the
 * call, and `AttachmentStore.put` copies it before returning. The one promise —
 * a durable `serve` store's last chunk — is followed, never awaited.
 */
import {
  BLOB_ERROR_MESSAGE_MAX,
  type BlobHaveParams,
  type BlobOpenParams,
  type BlobOpenResult,
  DomainErrorCode,
  JsonRpcErrorCode,
  MAX_IMAGE_BYTES,
} from "@tentacle/protocol";
import { BlobMux, RpcError } from "@tentacle/transport";
import type { PutAck, PutChunk } from "./attachment-store.ts";

/** What an intake needs of a session's store. */
export interface BlobStore {
  put(chunk: PutChunk): PutAck | Promise<PutAck>;
}

export interface BlobIntakeDeps {
  /** The session's store; throws the `RpcError` of a session not open on this connection. */
  readonly store: (sessionId: string) => BlobStore;
  readonly notify: (have: BlobHaveParams) => void;
  /** A frame no honest sender produces: the caller closes the channel. */
  readonly violation: (reason: string) => void;
  /** A store failure that is not an `RpcError` (a bug): reported, never silent. */
  readonly onError?: (error: Error) => void;
  /** Send such a failure's real message (a trusted local peer), not "internal error". */
  readonly exposeInternalErrors?: boolean;
}

/** The blob one open stream feeds. */
interface Target {
  readonly sessionId: string;
  readonly id: string;
  readonly size: number;
}

export class BlobIntake {
  private readonly mux = new BlobMux();
  private readonly streams = new Map<number, Target>();

  constructor(private readonly deps: BlobIntakeDeps) {}

  /**
   * `blob/open`: the store probe (it reserves a new blob's size and dedupes a
   * held one), then a stream resuming at the store's `have`. Synchronous up to
   * the stream's allocation, so it exists before the next inbound frame; a
   * promise only for a blob still landing on disk, which gets no stream.
   */
  open(params: BlobOpenParams): BlobOpenResult | Promise<BlobOpenResult> {
    const { sessionId, id, size } = params;
    const ack = this.deps.store(sessionId).put({ id, size, offset: 0 });
    if (ack instanceof Promise) {
      return ack.then(({ have, complete }) => ({ have, complete }));
    }
    if (ack.complete) {
      return { have: ack.have, complete: true };
    }
    const opened = this.mux.open(size, MAX_IMAGE_BYTES, ack.have);
    if ("refused" in opened) {
      const busy = opened.refused === "too-many";
      throw new RpcError(
        DomainErrorCode.AttachmentRefused,
        busy
          ? "too many uploads are open on this connection"
          : `cannot resume ${size} bytes at ${ack.have}`,
        { reason: busy ? "busy" : "bad_chunk" },
      );
    }
    this.streams.set(opened.stream, { sessionId, id, size });
    return { have: ack.have, complete: false, stream: opened.stream };
  }

  /** One inbound byte frame. */
  accept(frame: Uint8Array): void {
    const verdict = this.mux.accept(frame);
    if (verdict.kind === "late") {
      return; // in flight when its stream was retired: dropped, counted by the mux
    }
    if (verdict.kind !== "chunk") {
      // A resend too: a stream never rewinds, so an honest client never sends one.
      this.deps.violation(verdict.kind === "duplicate" ? "duplicate" : verdict.reason);
      return;
    }
    const { stream, offset, payload } = verdict;
    const target = this.streams.get(stream);
    if (target === undefined) {
      return; // unreachable: the mux and the table retire together
    }
    let ack: PutAck | Promise<PutAck>;
    try {
      // Re-resolved per chunk: a session this connection left takes no bytes.
      ack = this.deps.store(target.sessionId).put({
        id: target.id,
        size: target.size,
        offset,
        bytes: payload,
      });
    } catch (error) {
      this.fail(stream, offset, error);
      return;
    }
    if (ack instanceof Promise) {
      void ack.then(
        (landed) => this.answer(stream, offset, landed),
        (error: unknown) => this.fail(stream, offset, error),
      );
      return;
    }
    this.answer(stream, offset, ack);
  }

  /** `blob/close`: idempotent; an unknown or retired id is ignored. */
  close(stream: number): void {
    this.streams.delete(stream);
    this.mux.close(stream);
  }

  /**
   * The connection stopped listening to a session: its streams end here, each
   * with the reason, so an upload still waiting for an ack fails instead of
   * waiting for ever (its later frames are `late`).
   */
  closeSession(sessionId: string): void {
    for (const [stream, target] of [...this.streams]) {
      if (target.sessionId !== sessionId) continue;
      this.fail(
        stream,
        this.mux.have(stream),
        new RpcError(
          DomainErrorCode.UnknownSession,
          `unknown session: ${sessionId} (not open on this connection)`,
        ),
      );
    }
  }

  /** The connection is closing: nobody is left to tell. */
  closeAll(): void {
    this.streams.clear();
    this.mux.closeAll();
  }

  private answer(stream: number, offset: number, ack: PutAck): void {
    if (!this.streams.has(stream)) return; // retired while its blob landed
    this.deps.notify({ stream, offset, have: ack.have, complete: ack.complete });
  }

  /** Retire the stream and tell the sender, as the `RpcError` a request would have got. */
  private fail(stream: number, offset: number, error: unknown): void {
    if (!this.streams.has(stream)) return;
    this.close(stream);
    this.deps.notify({
      stream,
      offset,
      have: offset,
      complete: false,
      error: this.wireError(error),
    });
  }

  private wireError(error: unknown): NonNullable<BlobHaveParams["error"]> {
    if (error instanceof RpcError) {
      const reason = (error.data as { reason?: unknown } | undefined)?.reason;
      return {
        code: error.code,
        message: error.message.slice(0, BLOB_ERROR_MESSAGE_MAX),
        ...(typeof reason === "string" ? { reason } : {}),
      };
    }
    const real = error instanceof Error ? error : new Error(String(error));
    this.deps.onError?.(real);
    return {
      code: JsonRpcErrorCode.InternalError,
      message: this.deps.exposeInternalErrors
        ? real.message.slice(0, BLOB_ERROR_MESSAGE_MAX)
        : "internal error",
    };
  }
}
