import { createHash } from "node:crypto";
import {
  ATTACHMENT_CHUNK_BYTES,
  type BlobOpenResult,
  Method,
  encodeBlobChunk,
} from "@tentacle/protocol";
import type { RpcPeer } from "@tentacle/transport";

/**
 * Upload `bytes` as a raw client does (docs/feat/blob-upload.md): `blob/open`,
 * every chunk frame from the daemon's `have` (or only the first `limit` bytes),
 * then a second open — answered after the frames, and after a durable store
 * landed the blob (its refusal rejects here).
 */
export async function uploadBlob(
  client: RpcPeer,
  channel: { sendBytes(data: Uint8Array): void },
  sessionId: string,
  bytes: Uint8Array,
  limit: number = bytes.length,
): Promise<BlobOpenResult> {
  const id = createHash("sha256").update(bytes).digest("hex");
  const open = () =>
    client.request(Method.BlobOpen, {
      sessionId,
      id,
      size: bytes.length,
    }) as Promise<BlobOpenResult>;
  const first = await open();
  if (first.stream === undefined) return first;
  for (let at = first.have; at < limit; at += ATTACHMENT_CHUNK_BYTES) {
    const payload = bytes.subarray(at, Math.min(at + ATTACHMENT_CHUNK_BYTES, limit));
    channel.sendBytes(encodeBlobChunk({ stream: first.stream, offset: at, payload }));
  }
  const after = await open();
  // Retire both streams: the helper holds none open.
  client.notify("blob/close", { stream: first.stream });
  if (after.stream !== undefined) client.notify("blob/close", { stream: after.stream });
  return after;
}
