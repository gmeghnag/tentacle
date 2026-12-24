/**
 * `RpcPeer` — a symmetric, bidirectional JSON-RPC 2.0 endpoint over a
 * `DuplexChannel`.
 *
 * The same class runs on both ends: each can issue `request`/`notify` and
 * handle inbound requests/notifications. It validates every INBOUND payload
 * against the shared protocol registries (params of a request/notification, and
 * the result of a response to one of our own requests) and correlates responses
 * to pending requests by id. Outbound notifications (the hot `session/update`
 * stream) are trusted and not re-validated; see the project's perf plan.
 */
import {
  type CancelRequestParams,
  JSONRPC_VERSION,
  JsonRpcErrorCode,
  type LocalAnswer,
  Notification,
  NotificationSchemas,
  type ProgressParams,
  type RequestId,
  RequestSchemas,
  type WireCodec,
  isLocalAnswer,
  isMethodName,
  isNotificationName,
  isRefusal,
  parseJsonRpcMessage,
} from "@tentacle/protocol";
import type { DuplexChannel } from "./channel.ts";
import { RpcError } from "./errors.ts";
import {
  MAX_INBOUND_JSON_DEPTH,
  MAX_INBOUND_JSON_VALUES,
  scanFrameEnvelope,
  scanJsonShape,
} from "./json-shape.ts";

/** Context handed to an inbound request handler (additive: existing
 *  `(method, params)` handlers are unaffected). */
export interface RequestContext {
  /**
   * The id of this inbound request, so a responder can frame `$/progress`
   * partials for it (the peer routes them back by this id).
   */
  readonly id: RequestId;
  /** Aborts when the caller sends `$/cancelRequest` for this request. */
  readonly signal: AbortSignal;
}

export type RequestHandler = (
  method: string,
  params: unknown,
  context?: RequestContext,
) => Promise<unknown> | unknown;
export type NotificationHandler = (method: string, params: unknown) => void | Promise<void>;

/** Partial values a responder streams to an outbound request via `$/progress`. */
export type ProgressListener = (value: unknown, seq: number) => void;

export interface RequestOptions {
  /**
   * When aborted, the caller sends `$/cancelRequest` for this request's id and
   * the pending promise rejects with a catchable `cancelled` marker.
   */
  readonly signal?: AbortSignal;
  /** Receives `$/progress` partial values for this request, in `seq` order. */
  readonly onProgress?: ProgressListener;
}

export interface RpcPeerOptions {
  /** Handles an inbound request; return its result, or throw `RpcError`. */
  readonly onRequest?: RequestHandler;
  /** Handles an inbound notification. */
  readonly onNotification?: NotificationHandler;
  /** If set, an outbound `request` rejects after this many ms with no reply. */
  readonly requestTimeoutMs?: number;
  /**
   * If set, an inbound frame larger than this many bytes (UTF-16 code units) is
   * rejected before `JSON.parse`, bounding the parse/allocation a peer can force
   * (an auth-gated DoS surface on the daemon). Unset means no cap.
   */
  readonly maxFrameBytes?: number;
  /**
   * A pod is not trusted; on by default. An inbound frame with more values than
   * this (counted on the text, before `JSON.parse`) is refused and the peer is
   * closed. Default `MAX_INBOUND_JSON_VALUES`.
   */
  readonly maxInboundValues?: number;
  /** As `maxInboundValues`, for nesting. Default `MAX_INBOUND_JSON_DEPTH`. */
  readonly maxInboundDepth?: number;
  /** Non-fatal errors (bad frames, handler throws) are reported here. */
  readonly onError?: (error: Error) => void;
  /**
   * Called once when the peer closes (remote close or local `close()`), after
   * every pending request was rejected. Lets an application end work that no
   * pending request tracks (e.g. a turn whose `session/prompt` already acked).
   */
  readonly onClose?: () => void;
  /**
   * Called (in addition to `onError`) with the raw params of a KNOWN
   * notification that failed its schema, so the application can fail whatever
   * that frame belonged to instead of losing it silently. The peer does not
   * interpret `params`: it is untrusted, unvalidated input.
   */
  readonly onInvalidNotification?: (method: string, params: unknown) => void;
  /**
   * When a request handler throws a NON-`RpcError`, the error response is a
   * generic "internal error" by default (never leak server internals to an
   * untrusted/remote peer). Set this true for a LOCAL, trusted peer (the
   * in-process worker daemon) so the real message + stack cross the wire and the
   * client (TUI) shows the actual cause instead of an opaque "internal error".
   */
  readonly exposeInternalErrors?: boolean;
  /**
   * The N-1 translation of THIS link (docs/feat/protocol-n-minus-1.md D3): the
   * protocol the other end negotiated is older than ours. Usually installed
   * later with `setCodec` (the version is known only after `initialize`).
   */
  readonly codec?: WireCodec;
  /**
   * A codec's `LocalAnswer` (D4a): publish its updates, synchronously, before
   * the peer sends its result. Without it a local answer is an internal error.
   */
  readonly onLocalAnswer?: (answer: LocalAnswer) => void;
}

/** `initialize` is the one frame every version shares: never translated (D3). */
const UNTRANSLATED = "initialize";

interface Pending {
  readonly method: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer?: ReturnType<typeof setTimeout>;
  /** Detached from the signal when the request settles (see `request`). */
  onAbort?: () => void;
  /** `$/progress` receiver for this request (see `RequestOptions`). */
  onProgress?: ProgressListener;
}

/** Bound on `cancelledIds` (late answers to our own cancels). */
const MAX_REMEMBERED_CANCELS = 1024;

/**
 * The abort reason of an inbound handler whose PEER closed. Distinct from a
 * `$/cancelRequest` (no reason): a handler that must outlive the connection
 * (`session/compact`, docs/feat/client-reattach.md) reads it, everything else
 * treats both as "stop working".
 */
export const PEER_CLOSED_ABORT_REASON = "peer closed";

export class RpcPeer {
  private readonly channel: DuplexChannel;
  private readonly opts: RpcPeerOptions;
  private readonly pending = new Map<string, Pending>();
  /** AbortController per INBOUND request id; a `$/cancelRequest` aborts it. */
  private readonly inboundCancel = new Map<string, AbortController>();
  /**
   * Outbound ids WE cancelled whose late response may still arrive: it is
   * discarded silently instead of reported as an unknown id (it is expected,
   * not an error). Bounded (oldest dropped first) so a peer that never answers
   * cannot grow it; cleared on close.
   */
  private readonly cancelledIds = new Set<string>();
  private nextId = 1;
  private closed = false;
  /** This link's N-1 codec; `undefined` = we speak the same protocol (identity, zero cost). */
  private codec: WireCodec | undefined;

  constructor(channel: DuplexChannel, opts: RpcPeerOptions = {}) {
    this.channel = channel;
    this.opts = opts;
    this.codec = opts.codec;
    channel.setOnMessage((data) => this.receive(data));
    channel.setOnClose(() => this.handleClose());
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /**
   * Install (or, with `undefined`, remove) this link's N-1 codec. Every frame
   * after the call goes through it, at the points where the peer validates:
   * an inbound request/notification before its name check and parse, our
   * result before it is sent, an outbound request after our own params check,
   * the peer's result before its parse, an outbound notification as it is sent.
   */
  setCodec(codec: WireCodec | undefined): void {
    this.codec = codec;
  }

  /**
   * Issue a request and resolve with its (schema-validated) result.
   *
   * `options.signal` (abort → `$/cancelRequest` + local cancelled rejection)
   * and `options.onProgress` (receive `$/progress` partials for this request)
   * are additive; omitting them behaves exactly as before.
   */
  request(method: string, params?: unknown, options?: RequestOptions): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new RpcError(JsonRpcErrorCode.InternalError, "peer is closed"));
    }
    // Fail fast on malformed outbound params for a known method.
    if (isMethodName(method)) {
      const parsed = RequestSchemas[method].params.safeParse(params);
      if (!parsed.success) {
        return Promise.reject(
          new RpcError(JsonRpcErrorCode.InvalidParams, `invalid params for ${method}`),
        );
      }
    }
    // N-1: our request in the other end's shape, AFTER our own check (validate
    // as ours, then project). A refusal sends nothing (D7: a hand-over to an
    // older daemon never leaves this process). The pending entry keeps OUR name.
    let wireMethod = method;
    let wireParams = params;
    const codec = this.codec;
    if (codec !== undefined && method !== UNTRANSLATED) {
      let out: ReturnType<WireCodec["outRequest"]>;
      try {
        out = codec.outRequest(method, params);
      } catch (error) {
        return Promise.reject(
          new RpcError(
            JsonRpcErrorCode.InternalError,
            `cannot translate ${method}: ${String(error)}`,
          ),
        );
      }
      if (isRefusal(out)) {
        return Promise.reject(new RpcError(out.code, out.message, out.data));
      }
      wireMethod = out.method;
      wireParams = out.params;
    }
    const id = String(this.nextId++);
    return new Promise<unknown>((resolve, reject) => {
      const pending: Pending = { method, resolve, reject, onProgress: options?.onProgress };
      const settle = (settleFn: () => void): void => this.settlePending(id, pending, settleFn);
      if (this.opts.requestTimeoutMs !== undefined) {
        pending.timer = setTimeout(() => {
          settle(() =>
            reject(new RpcError(JsonRpcErrorCode.InternalError, `request ${method} timed out`)),
          );
        }, this.opts.requestTimeoutMs);
      }
      if (options?.signal) {
        const onAbort = (): void => {
          if (!this.pending.has(id)) {
            return; // already settled — the abort is a no-op
          }
          // Tell the peer to stop working on our request (unknown to it → no-op),
          // then reject locally so the caller's `.then`/`for await` ends now.
          this.notify(Notification.CancelRequest, { id } satisfies CancelRequestParams);
          this.rememberCancelled(id);
          settle(() => reject(cancelledError(id)));
        };
        if (options.signal.aborted) {
          // Aborted before the frame could go out: reject, send nothing (the
          // peer never saw this id, so there is nothing to cancel).
          settle(() => reject(cancelledError(id)));
          return;
        }
        options.signal.addEventListener("abort", onAbort, { once: true });
        pending.onAbort = (): void => options.signal?.removeEventListener("abort", onAbort);
      }
      this.pending.set(id, pending);
      this.sendFrame({
        jsonrpc: JSONRPC_VERSION,
        id,
        method: wireMethod,
        ...(wireParams !== undefined ? { params: wireParams } : {}),
      });
    });
  }

  private rememberCancelled(id: string): void {
    this.cancelledIds.add(id);
    if (this.cancelledIds.size > MAX_REMEMBERED_CANCELS) {
      const oldest = this.cancelledIds.values().next().value;
      if (oldest !== undefined) {
        this.cancelledIds.delete(oldest);
      }
    }
  }

  /**
   * Settle a pending request exactly once: detach its abort listener, clear its
   * timer, remove it from `pending`, then run `settleFn`. Every completion path
   * (timeout, abort, response, close) funnels through here so a listener can
   * never outlive its request.
   */
  private settlePending(id: string, pending: Pending, settleFn: () => void): void {
    pending.onAbort?.();
    pending.onAbort = undefined;
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    this.pending.delete(id);
    settleFn();
  }

  /** Send a fire-and-forget notification (never validated outbound: hot path). */
  notify(method: string, params?: unknown): void {
    if (this.closed) {
      return;
    }
    let wireMethod = method;
    let wireParams = params;
    const codec = this.codec;
    if (codec !== undefined) {
      let out: ReturnType<WireCodec["outNotification"]>;
      try {
        out = codec.outNotification(method, params);
      } catch (error) {
        out = { kind: "refusal", code: JsonRpcErrorCode.InternalError, message: String(error) };
      }
      if (isRefusal(out)) {
        // Never a silent drop (docs/feat/protocol-n-minus-1.md, Failure modes):
        // a frame this older peer cannot be given ends the link, so the client
        // reconnects and resyncs instead of missing it unknowingly.
        this.reportError(
          new Error(`cannot send ${method} to an older peer (${out.message}): connection closed`),
        );
        this.close();
        return;
      }
      wireMethod = out.method;
      wireParams = out.params;
    }
    this.sendFrame({
      jsonrpc: JSONRPC_VERSION,
      method: wireMethod,
      ...(wireParams !== undefined ? { params: wireParams } : {}),
    });
  }

  /** Close the channel and reject all in-flight requests. */
  close(): void {
    if (this.closed) {
      return;
    }
    this.channel.close();
    this.handleClose();
  }

  private handleClose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const [id, pending] of this.pending) {
      this.settlePending(id, pending, () =>
        pending.reject(new RpcError(JsonRpcErrorCode.InternalError, "connection closed")),
      );
    }
    // Nobody can receive an inbound handler's result any more: abort them all
    // so a long responder (a model round on the laptop) stops its work. The
    // reason tells a handler a DROP is not a cancel.
    for (const controller of this.inboundCancel.values()) {
      controller.abort(PEER_CLOSED_ABORT_REASON);
    }
    this.inboundCancel.clear();
    this.cancelledIds.clear();
    // An application hook must not break `close()` or the channel's close path.
    try {
      this.opts.onClose?.();
    } catch (error) {
      this.reportError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private sendFrame(frame: unknown): void {
    this.channel.send(JSON.stringify(frame));
  }

  private reportError(error: Error): void {
    this.opts.onError?.(error);
  }

  private receive(data: string): void {
    const max = this.opts.maxFrameBytes;
    if (max !== undefined && data.length > max) {
      // Never parsed. Read only the top-level id / method key off the text
      // (docs/fix/oversized-frame-pending.md) so the frame settles what it answers.
      const env = scanFrameEnvelope(data);
      const key = env.id !== null ? String(env.id) : undefined;
      const pending = key !== undefined ? this.pending.get(key) : undefined;
      if (key !== undefined && pending && !env.hasMethod) {
        // An oversized RESPONSE: reject the request it answers now, send
        // nothing back (a response is never answered).
        this.settlePending(key, pending, () =>
          pending.reject(
            new RpcError(
              JsonRpcErrorCode.InternalError,
              `response too large for ${pending.method}`,
            ),
          ),
        );
        this.reportError(
          new Error(
            `inbound response of ${data.length} units over the ${max} cap: request ${key} rejected`,
          ),
        );
        return;
      }
      // An oversized REQUEST with a readable id is answered under that id;
      // otherwise the id is unknown: a null-id error.
      this.sendErrorResponse(
        env.hasMethod ? env.id : null,
        JsonRpcErrorCode.InvalidRequest,
        "frame too large",
      );
      this.reportError(
        new Error(`inbound frame of ${data.length} units over the ${max} cap: dropped`),
      );
      return;
    }
    const shape = scanJsonShape(data, {
      maxValues: this.opts.maxInboundValues ?? MAX_INBOUND_JSON_VALUES,
      maxDepth: this.opts.maxInboundDepth ?? MAX_INBOUND_JSON_DEPTH,
    });
    if (!shape.ok) {
      // Never parsed, so its id is unknown: close rather than leave a request
      // whose answer this was pending forever.
      this.sendErrorResponse(null, JsonRpcErrorCode.InvalidRequest, "frame too complex");
      this.reportError(
        new Error(
          `inbound frame over the ${shape.limit} ${shape.reason} cap (at unit ${shape.offset}): connection closed`,
        ),
      );
      this.close();
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      this.sendErrorResponse(null, JsonRpcErrorCode.ParseError, "parse error");
      return;
    }
    const parsed = parseJsonRpcMessage(raw);
    if (!parsed.success) {
      const id = extractId(raw);
      // A response-shaped frame (no `method`) for a request we sent: reject
      // that request now — an unreadable answer must never leave it pending.
      const key = id !== null ? String(id) : undefined;
      const pending = key !== undefined ? this.pending.get(key) : undefined;
      if (key !== undefined && pending && !Object.hasOwn(raw as object, "method")) {
        this.settlePending(key, pending, () =>
          pending.reject(
            new RpcError(JsonRpcErrorCode.InternalError, `invalid response for ${pending.method}`),
          ),
        );
        return;
      }
      this.sendErrorResponse(id, JsonRpcErrorCode.InvalidRequest, "invalid request");
      return;
    }
    // The union is validated; read fields directly to classify the frame
    // without fighting control-flow narrowing across its four members.
    const msg = parsed.data as {
      id?: RequestId | null;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { code?: number; message?: string; data?: unknown };
    };
    if (msg.method !== undefined && msg.id !== undefined && msg.id !== null) {
      void this.handleRequest(msg.id, msg.method, msg.params);
    } else if (msg.method !== undefined) {
      void this.handleNotification(msg.method, msg.params);
    } else if (msg.error !== undefined) {
      this.handleResponse(msg.id ?? null, undefined, msg.error);
    } else {
      this.handleResponse(msg.id ?? null, msg.result, undefined);
    }
  }

  private async handleRequest(
    id: RequestId,
    wireMethod: string,
    wireParams: unknown,
  ): Promise<void> {
    let method = wireMethod;
    let params = wireParams;
    // N-1: BEFORE the name check, so a renamed method is translated, not refused.
    const codec = wireMethod === UNTRANSLATED ? undefined : this.codec;
    if (codec !== undefined) {
      let out: ReturnType<WireCodec["inRequest"]>;
      try {
        out = codec.inRequest(wireMethod, wireParams);
      } catch (error) {
        this.reportError(error instanceof Error ? error : new Error(String(error)));
        this.sendErrorResponse(id, JsonRpcErrorCode.InternalError, "internal error");
        return;
      }
      if (isRefusal(out)) {
        this.sendErrorResponse(id, out.code, out.message, out.data);
        return;
      }
      if (isLocalAnswer(out)) {
        this.answerLocally(id, wireMethod, out);
        return;
      }
      method = out.method;
      params = out.params;
    }
    if (!isMethodName(method)) {
      this.sendErrorResponse(id, JsonRpcErrorCode.MethodNotFound, `unknown method: ${method}`);
      return;
    }
    const schema = RequestSchemas[method];
    const parsedParams = schema.params.safeParse(params);
    if (!parsedParams.success) {
      this.sendErrorResponse(id, JsonRpcErrorCode.InvalidParams, `invalid params for ${method}`);
      return;
    }
    const handler = this.opts.onRequest;
    if (!handler) {
      this.sendErrorResponse(id, JsonRpcErrorCode.InternalError, "no request handler");
      return;
    }
    // A `$/cancelRequest` for this id aborts the handler's context signal.
    const controller = new AbortController();
    this.inboundCancel.set(String(id), controller);
    try {
      const result = await handler(method, parsedParams.data, {
        id,
        signal: controller.signal,
      } satisfies RequestContext);
      const answer = result ?? null;
      this.sendFrame({
        jsonrpc: JSONRPC_VERSION,
        id,
        result: codec !== undefined ? (codec.outResult(method, answer) ?? null) : answer,
      });
    } catch (error) {
      if (error instanceof RpcError) {
        this.sendErrorResponse(id, error.code, error.message, error.data);
      } else {
        const err = error instanceof Error ? error : new Error(String(error));
        this.reportError(err);
        // Default: opaque, so a remote/untrusted peer learns nothing. A trusted
        // local peer (`exposeInternalErrors`) gets the real message + stack, so
        // the error is never silently reduced to "internal error" at the client.
        if (this.opts.exposeInternalErrors) {
          this.sendErrorResponse(
            id,
            JsonRpcErrorCode.InternalError,
            err.message || "internal error",
            {
              stack: err.stack,
            },
          );
        } else {
          this.sendErrorResponse(id, JsonRpcErrorCode.InternalError, "internal error");
        }
      }
    } finally {
      // The handler settled (result or error): drop its cancel controller so it
      // cannot leak and a late `$/cancelRequest` is a clean no-op.
      this.inboundCancel.delete(String(id));
    }
  }

  /**
   * A codec's local answer (D4a): its updates first (through `onLocalAnswer`,
   * synchronously, so they precede the result on this ordered channel), then its
   * result through `outResult`. The handler never runs.
   */
  private answerLocally(id: RequestId, method: string, answer: LocalAnswer): void {
    try {
      if (!this.opts.onLocalAnswer) {
        throw new Error(`no local answer handler for ${method}`);
      }
      this.opts.onLocalAnswer(answer);
      const result = this.codec ? this.codec.outResult(method, answer.result) : answer.result;
      this.sendFrame({ jsonrpc: JSONRPC_VERSION, id, result: result ?? null });
    } catch (error) {
      if (error instanceof RpcError) {
        this.sendErrorResponse(id, error.code, error.message, error.data);
        return;
      }
      this.reportError(error instanceof Error ? error : new Error(String(error)));
      this.sendErrorResponse(id, JsonRpcErrorCode.InternalError, "internal error");
    }
  }

  private async handleNotification(wireMethod: string, wireParams: unknown): Promise<void> {
    let method = wireMethod;
    let params = wireParams;
    const codec = this.codec;
    if (codec !== undefined) {
      let out: ReturnType<WireCodec["inNotification"]>;
      try {
        out = codec.inNotification(wireMethod, wireParams);
      } catch (error) {
        this.reportError(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (isRefusal(out)) {
        this.reportError(new Error(`cannot read ${wireMethod} from an older peer: ${out.message}`));
        return;
      }
      method = out.method;
      params = out.params;
    }
    if (!isNotificationName(method)) {
      this.reportError(new Error(`unknown notification: ${method}`));
      return;
    }
    const parsed = NotificationSchemas[method].safeParse(params);
    if (!parsed.success) {
      this.reportError(new Error(`invalid params for notification ${method}`));
      try {
        this.opts.onInvalidNotification?.(method, params);
      } catch (error) {
        this.reportError(error instanceof Error ? error : new Error(String(error)));
      }
      return;
    }
    // Generic peer primitives, handled here so no application code needs to
    // know about them. Both are synchronous map work (no await, no lock), so
    // dispatch stays concurrent (§7). An old peer lacks them in its registry,
    // so the `isNotificationName` check above already no-ops them (non-fatal).
    if (method === Notification.CancelRequest) {
      const { id } = parsed.data as CancelRequestParams;
      this.inboundCancel.get(id)?.abort();
      return;
    }
    if (method === Notification.Progress) {
      const { id, seq, value } = parsed.data as ProgressParams;
      // Route to the still-pending outbound request's listener; a progress for
      // a settled/unknown id is dropped (non-fatal).
      this.pending.get(id)?.onProgress?.(value, seq);
      return;
    }
    try {
      await this.opts.onNotification?.(method, parsed.data);
    } catch (error) {
      this.reportError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private handleResponse(id: RequestId | null, wireResult: unknown, error: unknown): void {
    if (id === null) {
      this.reportError(new Error("response with no id cannot be correlated"));
      return;
    }
    const key = String(id);
    const pending = this.pending.get(key);
    if (!pending) {
      if (this.cancelledIds.delete(key)) {
        return; // the late answer to a request we cancelled: expected, not an error
      }
      this.reportError(new Error(`response for unknown request id: ${key}`));
      return;
    }
    if (error !== undefined) {
      const e = error as { code?: number; message?: string; data?: unknown };
      this.settlePending(key, pending, () =>
        pending.reject(
          new RpcError(e.code ?? JsonRpcErrorCode.InternalError, e.message ?? "error", e.data),
        ),
      );
      return;
    }
    // N-1: the other end's result in our shape, keyed on OUR method name.
    let result = wireResult;
    if (this.codec !== undefined && pending.method !== UNTRANSLATED) {
      try {
        result = this.codec.inResult(pending.method, result);
      } catch {
        this.settlePending(key, pending, () =>
          pending.reject(
            new RpcError(JsonRpcErrorCode.InternalError, `invalid result for ${pending.method}`),
          ),
        );
        return;
      }
    }
    // Validate the result against the method's schema (inbound validation).
    if (isMethodName(pending.method)) {
      const parsed = RequestSchemas[pending.method].result.safeParse(result);
      if (!parsed.success) {
        this.settlePending(key, pending, () =>
          pending.reject(
            new RpcError(JsonRpcErrorCode.InternalError, `invalid result for ${pending.method}`),
          ),
        );
        return;
      }
      this.settlePending(key, pending, () => pending.resolve(parsed.data));
      return;
    }
    this.settlePending(key, pending, () => pending.resolve(result));
  }

  private sendErrorResponse(
    id: RequestId | null,
    code: number,
    message: string,
    data?: unknown,
  ): void {
    this.sendFrame({
      jsonrpc: JSONRPC_VERSION,
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    });
  }
}

/** Best-effort id recovery from an unparseable frame, for the error response. */
function extractId(raw: unknown): RequestId | null {
  if (raw && typeof raw === "object" && "id" in raw) {
    const id = (raw as { id: unknown }).id;
    if (typeof id === "string" || typeof id === "number") {
      return id;
    }
  }
  return null;
}

/**
 * The local rejection for a request the CALLER cancelled. `name ===
 * "cancelled"` is the catchable marker: a caller that aborts its own request
 * can distinguish "I cancelled it" from a transport error without string
 * matching. It is NOT an `RpcError` from the peer (the peer was merely told to
 * stop), so it carries no wire code.
 */
export function cancelledError(id?: string): Error {
  const error = new Error(
    id === undefined ? "request was cancelled" : `request ${id} was cancelled`,
  );
  error.name = "cancelled";
  return error;
}
