/**
 * Image BYTES in a devkit message → the kernel's one image path
 * (docs/feat/tentacle-devkit.md S2a C12, moved here in S3a): each image becomes
 * an `ImageRef` (`id` = the bytes' lowercase hex sha-256, as the providers
 * verify) on its message, and its bytes live in an in-memory
 * `AttachmentSource` the request carries — one per run. No second image wire
 * path.
 */
import { ImageVerifyUnavailableError } from "../errors.ts";
import type { AttachmentSource, ImageRef } from "../model.ts";
import { bytesToBase64 } from "../providers/base64.ts";
import { DevkitUsageError } from "./errors.ts";

/** Holds image bytes by sha-256 for one run. */
export class InlineImages implements AttachmentSource {
  private readonly bytes = new Map<string, Uint8Array>();

  /** Store `data` and return its ref (the same bytes → the same ref). */
  async add(data: Uint8Array, mimeType: string): Promise<ImageRef> {
    const id = await sha256Hex(data);
    this.bytes.set(id, data);
    return { id, mimeType, size: data.byteLength };
  }

  async read(ref: ImageRef): Promise<Uint8Array | null> {
    return this.bytes.get(ref.id) ?? null;
  }

  /** The bytes of a ref this run holds, as base64 (`result.messages` is JSON-safe). */
  base64(ref: ImageRef): string {
    const bytes = this.bytes.get(ref.id);
    if (bytes === undefined) {
      throw new DevkitUsageError(`image ${ref.id} is not held by this run`);
    }
    return bytesToBase64(bytes);
  }
}

/** An image part's `data` as bytes: a `Uint8Array` as is, a string as base64. */
export function imageBytes(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (typeof data !== "string") {
    throw new DevkitUsageError("an image part's data must be a Uint8Array or a base64 string");
  }
  let binary: string;
  try {
    binary = atob(data);
  } catch {
    throw new DevkitUsageError("an image part's data is not valid base64");
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) {
    throw new ImageVerifyUnavailableError();
  }
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
  let hex = "";
  for (const b of digest) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}
