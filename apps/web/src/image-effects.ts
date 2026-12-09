/**
 * The browser's image effects for `attach-flow.ts` (docs/feat/web-attachments.md
 * OD3/OD4): `createImageBitmap` decodes, an `OffscreenCanvas` re-encodes as
 * JPEG. The ONLY file that touches a canvas; it decides nothing — the sizes and
 * the quality come from the pure steps. Nothing is kept: no object URL, no
 * storage (OD12).
 */
import type { ImageEffects } from "./attach-flow.ts";

/** The JPEG quality of the HEIC conversion and the over-cap downscale (the phone's 0.8). */
const QUALITY = 0.8;

const decode = (bytes: Uint8Array): Promise<ImageBitmap> =>
  createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));

async function encode(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  quality: number,
): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("this browser cannot draw the image");
  context.drawImage(bitmap, 0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
  return new Uint8Array(await blob.arrayBuffer());
}

async function withBitmap<T>(bytes: Uint8Array, use: (b: ImageBitmap) => Promise<T>): Promise<T> {
  const bitmap = await decode(bytes);
  try {
    return await use(bitmap);
  } finally {
    bitmap.close();
  }
}

export const browserImageEffects: ImageEffects = {
  async measure(bytes) {
    try {
      return await withBitmap(bytes, async (b) => ({ width: b.width, height: b.height }));
    } catch {
      return null;
    }
  },
  convertToJpeg: (bytes) => withBitmap(bytes, (b) => encode(b, b.width, b.height, QUALITY)),
  resize: (bytes, width, height, quality) =>
    withBitmap(bytes, (b) => encode(b, width, height, quality)),
  // One step: scale the area by the byte ratio, with a margin, never upscale.
  downscale: (bytes, maxBytes) =>
    withBitmap(bytes, (b) => {
      const scale = Math.min(1, Math.sqrt(maxBytes / Math.max(1, bytes.length)) * 0.9);
      const width = Math.max(1, Math.round(b.width * scale));
      const height = Math.max(1, Math.round(b.height * scale));
      return encode(b, width, height, QUALITY);
    }),
};
