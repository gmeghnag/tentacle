/**
 * Image BYTES in a devkit message → the kernel's one image path
 * (docs/feat/tentacle-devkit.md S2a, C12): each image becomes an `ImageRef`
 * (`id` = the bytes' lowercase hex sha-256, as the providers verify) on its
 * message, and its bytes live in an in-memory `AttachmentSource` the request
 * carries. No second image wire path. Internal until S3 wraps it.
 */
import type { AttachmentSource, ImageRef } from "./model.ts";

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
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) {
    throw new Error("images need Web Crypto: serve from https or localhost");
  }
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
  let hex = "";
  for (const b of digest) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}
