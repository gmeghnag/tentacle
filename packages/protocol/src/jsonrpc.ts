/**
 * JSON-RPC 2.0 envelopes.
 *
 * This is the transport framing for every message exchanged over the WebSocket
 * control channel. The *semantics* (method names and payloads) are defined in
 * the other modules and modelled on ACP; this file is purely the generic
 * request/response/notification machinery.
 *
 * @see https://www.jsonrpc.org/specification
 */
import { z } from "zod";

export const JSONRPC_VERSION = "2.0" as const;

/** Standard JSON-RPC error codes (reserved range). */
export const JsonRpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
} as const;

/**
 * Custom, application-level error codes (outside JSON-RPC's reserved range).
 * Part of the wire contract (a non-TS client branches on them), so they live
 * here; `@tentacle/transport` re-exports them.
 */
export const DomainErrorCode = {
  Unauthorized: -32001,
  /** `initialize` refused; `data` is a `VersionMismatchData` (absent from a daemon older than it). */
  VersionMismatch: -32002,
  UnknownSession: -32003,
  TurnInProgress: -32004,
  NotInitialized: -32005,
  TooManySessions: -32006,
  AlreadyInitialized: -32007,
  NoTurnRunning: -32008,
  CompactInProgress: -32009,
  Cancelled: -32010,
  /** A `session/snapshot` cursor from an older epoch (the history was replaced): restart paging. */
  StaleCursor: -32011,
  /** A turn that a `serve` restart interrupted (the cached end of a retried `session/prompt`). */
  DaemonRestarted: -32012,
  /** A `session/resolve_permission` for a request that is not pending (answered, cancelled, unknown). */
  PermissionNotPending: -32013,
  /** A `session/open` of an archived session without `reopen` (it was ended; never revived by itself). */
  SessionArchived: -32014,
  /** A `session/open` of an id removed by `session/delete` (the daemon keeps a tombstone): never recreate it. */
  SessionDeleted: -32015,
  /**
   * An upload (`blob/open`, or a `blob/have` error) the store will not take:
   * `data.reason` is `AttachmentRefusedReason` (`too_large` | `store_full` |
   * `hash_mismatch` | `bad_chunk` | `busy`, docs/feat/blob-upload.md). A
   * `hash_mismatch` drops the partial, so the client may resend from 0.
   */
  AttachmentRefused: -32016,
  /**
   * A `device/pair` the daemon will not complete: `data.reason` is a
   * `PairingRefusedReason` (`invalid_code` | `used` | `declined` | `timeout` |
   * `too_many_attempts` | `already_paired`, docs/feat/device-pairing.md). An
   * unknown reason reads as a generic refusal, so adding one is additive.
   */
  PairingRefused: -32017,
  /**
   * A `session/watch_next` / `session/unwatch` for a watch this daemon no longer
   * holds (its connection went away, the session closed, or the client stopped
   * polling for `WATCH_IDLE_DROP_MS`, docs/feat/logs-cmd.md sub-task 2).
   */
  UnknownWatch: -32018,
  /**
   * A `device/push_register` whose record could not be stored (a full disk, an
   * unwritable `devices/`), docs/feat/mobile-push.md F25. The app reports
   * "could not enable notifications" and retries on the next connect; nothing
   * is half-written (the store writes through a temp file).
   */
  PushStoreFailed: -32019,
  /**
   * An `artifact/read` this session's store cannot answer: `data.reason` is an
   * `ArtifactUnavailableReason` (`unknown` | `evicted` | `store_failed`,
   * docs/feat/model-artifacts.md). The gallery reports it as "no longer
   * available — ask to present it again"; an unknown reason reads as a generic
   * failure, so adding one is additive.
   */
  ArtifactUnavailable: -32020,
  /**
   * A `session/preview_connect` for a preview that is no longer served (it was
   * removed, or its container went away, stopped or no longer qualifies,
   * docs/feat/container-apps-devices.md). The row is gone: ask again.
   */
  PreviewGone: -32021,
  /**
   * A `session/preview_connect` that failed but KEPT the preview (the port is
   * not answering, the engine is unreachable, or a limit was hit): the message
   * says why, and a later connect may work.
   */
  PreviewUnavailable: -32022,
  /**
   * A `session/release` the daemon refused, because releasing would destroy
   * something live (docs/feat/remote-access-u0c.md D6): `data.reason` is a
   * `ReleaseRefusedReason` (`turn` | `queued` | `attached` | `children` |
   * `jobs` | `schedules`). Nothing changed on disk: the session stays live, so
   * the caller shows one line per reason and may retry once it is idle. An
   * unknown reason reads as a generic refusal, so adding one is additive.
   */
  ReleaseRefused: -32023,
  /**
   * A request this connection's NEGOTIATED protocol cannot carry
   * (docs/feat/protocol-n-minus-1.md D4): the client speaks an older version
   * the daemon still serves, and the path needs both ends on the same build
   * (hand-over: `session/open{adopt}`, `session/hold`, `session/record_guard`).
   * `data.reason` is a `ProtocolSkewReason`; an older client shows the message.
   */
  ProtocolSkew: -32024,
} as const;

/** Why a request was refused with `ProtocolSkew` (its `data.reason`). */
export type ProtocolSkewReason = "same_build_only";

/**
 * Request / response correlation id. We emit string UUIDs by convention, but
 * the spec also permits integers, so both are accepted when parsing.
 */
export const RequestIdSchema = z.union([z.string().min(1), z.number().int()]);
export type RequestId = z.infer<typeof RequestIdSchema>;

/** A method call that expects a matching response. */
export const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal(JSONRPC_VERSION),
  id: RequestIdSchema,
  method: z.string().min(1),
  params: z.unknown().optional(),
});
export type JsonRpcRequest = z.infer<typeof JsonRpcRequestSchema>;

/** A fire-and-forget message — a request without an id, never answered. */
export const JsonRpcNotificationSchema = z.object({
  jsonrpc: z.literal(JSONRPC_VERSION),
  method: z.string().min(1),
  params: z.unknown().optional(),
});
export type JsonRpcNotification = z.infer<typeof JsonRpcNotificationSchema>;

/** The error payload carried by a failed response. */
export const JsonRpcErrorSchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});
export type JsonRpcError = z.infer<typeof JsonRpcErrorSchema>;

/** A successful response: carries `result`, never `error`. */
export const JsonRpcSuccessResponseSchema = z.object({
  jsonrpc: z.literal(JSONRPC_VERSION),
  id: RequestIdSchema,
  result: z.unknown(),
});
export type JsonRpcSuccessResponse = z.infer<typeof JsonRpcSuccessResponseSchema>;

/**
 * A failed response: carries `error`, never `result`. `id` may be null when the
 * request could not be parsed well enough to recover its id.
 */
export const JsonRpcErrorResponseSchema = z.object({
  jsonrpc: z.literal(JSONRPC_VERSION),
  id: RequestIdSchema.nullable(),
  error: JsonRpcErrorSchema,
});
export type JsonRpcErrorResponse = z.infer<typeof JsonRpcErrorResponseSchema>;

export const JsonRpcResponseSchema = z.union([
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema,
]);
export type JsonRpcResponse = z.infer<typeof JsonRpcResponseSchema>;

/** Any single frame that can arrive on the wire (the shape; parse with `parseJsonRpcMessage`). */
export const JsonRpcMessageSchema = z.union([
  JsonRpcRequestSchema,
  JsonRpcNotificationSchema,
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema,
]);
export type JsonRpcMessage = z.infer<typeof JsonRpcMessageSchema>;

const NOT_A_FRAME = z.never();

/**
 * Parse one wire frame, classified by the members PRESENT
 * (docs/feat/protocol-v10-forward-compat.md). JSON-RPC 2.0 gives each kind
 * exactly one classifying member — `method` (a request when it also has an
 * `id`, else a notification), `result` (success), `error` (failure) — so a
 * frame with exactly one of them is unambiguous; none or several is invalid.
 * Any other member is unknown and stripped (a newer peer's envelope extension
 * never breaks this one); the members of the chosen kind keep their full
 * validation.
 */
export function parseJsonRpcMessage(raw: unknown): z.SafeParseReturnType<unknown, JsonRpcMessage> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return NOT_A_FRAME.safeParse(raw);
  }
  const has = (key: string): boolean => Object.hasOwn(raw, key);
  const classes = ["method", "result", "error"].filter(has);
  if (classes.length !== 1) {
    return NOT_A_FRAME.safeParse(raw);
  }
  if (has("method")) {
    return has("id")
      ? JsonRpcRequestSchema.safeParse(raw)
      : JsonRpcNotificationSchema.safeParse(raw);
  }
  return has("error")
    ? JsonRpcErrorResponseSchema.safeParse(raw)
    : JsonRpcSuccessResponseSchema.safeParse(raw);
}
