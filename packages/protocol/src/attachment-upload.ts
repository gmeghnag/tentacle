/**
 * `blob/*` — chunked, resumable image/PDF upload into a session's daemon store
 * as opaque BYTE frames (docs/feat/blob-upload.md, which replaced the base64
 * upload request of docs/feat/attachments-upload.md).
 *
 * The history carries image REFS only (`attachment.ts`); the bytes live where
 * the provider is read, which for a `serve`/worker runtime is the daemon. This
 * control protocol moves them there:
 *
 * 1. `blob/open` (request) names the blob and its size and answers `have`, the
 *    contiguous bytes the daemon holds from 0, plus a `stream` id when there is
 *    something left to send. It is also the probe: a re-attached image is
 *    `complete`, with no stream.
 * 2. The client sends blob chunk frames (`blob.ts`) on that stream.
 * 3. The daemon answers each stored chunk with a `blob/have` notification, which
 *    also carries a refusal as an `RpcError` triple.
 * 4. `blob/close` retires the stream (done, failed, or to re-open at the
 *    daemon's offset).
 *
 * A dropped link costs at most one window of resent chunks. Its own module, not
 * `attachment.ts`: that file is imported by `session.ts`, and `blob/open` needs
 * `SessionIdSchema` from there — keeping them apart avoids an import cycle.
 *
 * A breaking change (`protocol.d/blob-upload.md`). No `mimeType`: the store
 * holds bytes by hash; the type belongs to the REF and is checked where it
 * enters.
 */
import { z } from "zod";
import { ATTACHMENT_ID_RE, MAX_IMAGE_BYTES } from "./attachment.ts";
import { BLOB_CHUNK_MAX_BYTES } from "./blob.ts";
import { SessionIdSchema } from "./session.ts";

/**
 * Raw bytes per chunk — the flow-control sweet spot
 * (docs/feat/attachments-upload.md P9), and the same number as a blob frame's
 * payload (`BLOB_CHUNK_MAX_BYTES`): one constant for both.
 */
export const ATTACHMENT_CHUNK_BYTES = BLOB_CHUNK_MAX_BYTES;

/** `ATTACHMENT_CHUNK_BYTES` as base64 (349 528 chars): the cap `artifact/read` still uses. */
export const ATTACHMENT_CHUNK_B64_MAX = Math.ceil(ATTACHMENT_CHUNK_BYTES / 3) * 4;

/** A blob stream id: allocated by the receiver, carried as the frame header's u32. */
export const BlobStreamIdSchema = z.number().int().min(1).max(0xffff_ffff);

/** Open (or probe) one blob upload. */
export const BlobOpenParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /** sha256 of the WHOLE blob, lowercase hex: the store's key and its check. */
  id: z.string().regex(ATTACHMENT_ID_RE),
  /** The blob's declared size; the store reserves it up front (bounded memory). */
  size: z.number().int().positive().max(MAX_IMAGE_BYTES),
});
export type BlobOpenParams = z.infer<typeof BlobOpenParamsSchema>;

/**
 * `have`: contiguous bytes held from 0 (the client resumes there). `complete`:
 * sha256-verified and readable. `stream`: present exactly when `!complete` — the
 * id the chunk frames name.
 */
export const BlobOpenResultSchema = z.object({
  have: z.number().int().nonnegative(),
  complete: z.boolean(),
  stream: BlobStreamIdSchema.optional(),
});
export type BlobOpenResult = z.infer<typeof BlobOpenResultSchema>;

/** The cap on a `blob/have` refusal's `message`. */
export const BLOB_ERROR_MESSAGE_MAX = 1024;

/** The daemon's answer to ONE chunk frame, named by its `offset`. */
export const BlobHaveParamsSchema = z.object({
  stream: BlobStreamIdSchema,
  offset: z.number().int().nonnegative(),
  have: z.number().int().nonnegative(),
  complete: z.boolean(),
  /** A refusal of this upload, as the `RpcError` it would have been; the daemon closed the stream. */
  error: z
    .object({
      code: z.number().int(),
      message: z.string().max(BLOB_ERROR_MESSAGE_MAX),
      reason: z.string().max(64).optional(),
    })
    .optional(),
});
export type BlobHaveParams = z.infer<typeof BlobHaveParamsSchema>;

/** Retire a stream. Idempotent: an unknown or already retired id is ignored. */
export const BlobCloseParamsSchema = z.object({ stream: BlobStreamIdSchema });
export type BlobCloseParams = z.infer<typeof BlobCloseParamsSchema>;

/**
 * Why the daemon refused an upload (`AttachmentRefused`'s `data.reason`) — or a
 * prompt's image ref (docs/feat/attachments-prompt.md D3), so a client branches
 * on a reason and never on text: `images_off` (this session's model takes no
 * images), `invalid_ref` (malformed, over the cap, unsupported type) and
 * `not_uploaded` (the daemon holds no complete blob for that id — upload it
 * again), `store_failed` (a `serve` daemon verified the blob but could not
 * make it durable on disk — retry; docs/feat/attachments-durable.md D2), `busy`
 * (this connection already holds its maximum of open blob streams). A TS type
 * only, so adding a reason is additive on the wire.
 */
export type AttachmentRefusedReason =
  | "too_large"
  | "store_full"
  | "hash_mismatch"
  | "bad_chunk"
  | "images_off"
  | "invalid_ref"
  | "not_uploaded"
  | "store_failed"
  | "busy";
