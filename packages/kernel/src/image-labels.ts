/**
 * How an image ref reads to a person and in a placeholder, and the image
 * bounds the providers apply. Moved from `@tentacle/core` (`attachments.ts`,
 * `image-file.ts`; docs/feat/tentacle-devkit.md S1), which re-exports the
 * functions. The two constants MIRROR `@tentacle/protocol` (the wire's truth,
 * which the kernel must not import): `test/contract.test.ts` pins them equal.
 */

/** The image types a provider may send (= protocol `IMAGE_MIME_TYPES`). */
export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

/** The wire's own bound on one image's raw bytes (= protocol `MAX_IMAGE_BYTES`). */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number];

/** True when `mimeType` is one every provider accepts (= protocol `isKnownImageType`). */
export function isKnownImageType(mimeType: string): mimeType is ImageMimeType {
  return (IMAGE_MIME_TYPES as readonly string[]).includes(mimeType);
}

const LABEL_NAME_MAX_CHARS = 80;

/** Bytes as a person reads them: `15 MB`, `590 KB`, `12 B` (one decimal at most). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb < 10 ? round1(kb) : Math.round(kb)} KB`;
  }
  const mb = kb / 1024;
  return `${mb < 10 ? round1(mb) : Math.round(mb)} MB`;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * How a ref reads to a person and in a placeholder: `name` when it has one
 * (capped, control characters already excluded by the schema), else its MIME
 * type — then the first 12 hex of its sha256, so two images never look alike.
 */
export function attachmentLabel(ref: {
  readonly id: string;
  readonly mimeType: string;
  readonly name?: string;
}): string {
  const base = ref.name !== undefined && ref.name !== "" ? ref.name : ref.mimeType;
  const name =
    base.length > LABEL_NAME_MAX_CHARS ? `${base.slice(0, LABEL_NAME_MAX_CHARS)}…` : base;
  return `${name} sha256:${ref.id.slice(0, 12)}`;
}

/**
 * The ONE sentence an image over the model's byte cap gets — the provider's
 * placeholder (`providers/src/images.ts`) and `fs_read` share it, so the same
 * limit reads the same way in the history and in a tool result.
 */
export function imageOverCapReason(size: number, max: number): string {
  // The MODEL's cap when it is the binding one, named as such so the fix is
  // obvious; `the` when it is the wire's own bound.
  const which = max < MAX_IMAGE_BYTES ? "this model's" : "the";
  return `${formatBytes(size)} is over ${which} ${formatBytes(max)} limit`;
}
