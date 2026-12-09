/**
 * One browser file's journey to a chip (docs/feat/web-attachments.md OD3–OD7),
 * pure and React-free (AGENTS §7): the phone's own decisions, imported — never
 * copied — and the browser's effects INJECTED, so every step is testable with
 * fakes.
 *
 * The type comes from the BYTES (`isPdf`, `sniffImageType` inside
 * `nextPhotoStep`), never from the file's MIME type or extension. A photo is a
 * conversation with `nextPhotoStep`: perform the one effect it names, ask
 * again; each effect happens at most once, so the loop settles.
 */
import { MAX_IMAGE_BYTES, isPdf } from "@tentacle/core";
import type { AttachmentRef } from "@tentacle/protocol";
import type { Chip, Chips, Picked, PickedDocument } from "../../mobile/src/compose-chips.ts";
import { type ComposerAction, type SendSlot, sendSlot } from "../../mobile/src/composer.ts";
import { nextPdfStep } from "../../mobile/src/pdf-input.ts";
import { type PhotoState, nextPhotoStep } from "../../mobile/src/photo-input.ts";
import { type UserRow, imageRowText } from "../../mobile/src/transcript-rows.ts";

/** The browser's image effects (`image-effects.ts`); each returns the NEW bytes. */
export interface ImageEffects {
  /** The pixel size, or null when the browser cannot decode the bytes. */
  measure(bytes: Uint8Array): Promise<{ readonly width: number; readonly height: number } | null>;
  /** Re-encode as JPEG (HEIC). Throws when the browser cannot decode it. */
  convertToJpeg(bytes: Uint8Array): Promise<Uint8Array>;
  /** Resize to exactly `width`×`height`, JPEG at `quality`. */
  resize(bytes: Uint8Array, width: number, height: number, quality: number): Promise<Uint8Array>;
  /** Shrink to fit `maxBytes` (the one over-cap step). */
  downscale(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array>;
}

/** What this session takes now: `null` = on, a string = off with the client's reason. */
export interface AttachModes {
  readonly imagesOff: string | null;
  readonly documentsOff: string | null;
  /** The daemon's per-document cap (`documentsInput().maxBytes`). */
  readonly documentMaxBytes?: number;
}

/** A prepared file: what `addPicks` takes, with the bytes the upload needs. */
export type Prepared =
  | { readonly pick: Picked & { readonly kind: "ready" }; readonly bytes: Uint8Array }
  | { readonly pick: PickedDocument; readonly bytes: Uint8Array }
  | { readonly pick: Picked & { readonly kind: "refused" }; readonly bytes: null };

const refused = (detail: string): Prepared => ({ pick: { kind: "refused", detail }, bytes: null });

const PDF_HEAD = 1024;

/**
 * Decide one file. `handle` is the page-local key its bytes are kept under (the
 * chip's `file`); `taken` how many attachments the message already holds.
 */
export async function prepareFile(
  file: { readonly name: string; readonly bytes: Uint8Array },
  ctx: { readonly handle: string; readonly taken: number; readonly modes: AttachModes },
  fx: ImageEffects,
): Promise<Prepared> {
  const { bytes, name } = file;
  if (bytes.length > 0 && isPdf(bytes.subarray(0, PDF_HEAD))) {
    if (ctx.modes.documentsOff !== null) return refused(ctx.modes.documentsOff);
    const step = nextPdfStep({
      bytes,
      name,
      taken: ctx.taken,
      ...(ctx.modes.documentMaxBytes !== undefined ? { maxBytes: ctx.modes.documentMaxBytes } : {}),
    });
    if (step.kind === "refuse") return refused(step.detail);
    return {
      pick: { kind: "document", file: ctx.handle, name: step.pdf.name, size: step.pdf.size, bytes },
      bytes,
    };
  }
  if (ctx.modes.imagesOff !== null && bytes.length > 0) {
    return refused(ctx.modes.imagesOff);
  }
  return preparePhoto(file, ctx, fx);
}

const why = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function preparePhoto(
  file: { readonly name: string; readonly bytes: Uint8Array },
  ctx: { readonly handle: string; readonly taken: number },
  fx: ImageEffects,
): Promise<Prepared> {
  const dims = async (bytes: Uint8Array) => (await fx.measure(bytes).catch(() => null)) ?? {};
  let state: PhotoState = {
    bytes: file.bytes,
    name: file.name,
    taken: ctx.taken,
    converted: false,
    downscaled: false,
    ...(file.bytes.length > 0 ? await dims(file.bytes) : {}),
  };
  // At most convert + resize + downscale + the answer: never a fifth question.
  for (let asked = 0; asked < 5; asked++) {
    const step = nextPhotoStep(state);
    switch (step.kind) {
      case "ready":
        return {
          pick: {
            kind: "ready",
            file: ctx.handle,
            mimeType: step.photo.mimeType,
            name: step.photo.name ?? "image",
          },
          bytes: state.bytes,
        };
      case "refuse":
        return refused(step.detail);
      case "convert-to-jpeg": {
        // A browser that cannot decode HEIC keeps the HEIC bytes: the next
        // question refuses them with the step's own sentence.
        const next = await fx.convertToJpeg(state.bytes).catch(() => state.bytes);
        state = { ...state, bytes: next, converted: true, ...(await dims(next)) };
        break;
      }
      case "resize":
        try {
          const next = await fx.resize(state.bytes, step.width, step.height, step.quality);
          state = { ...state, bytes: next, resized: true, width: step.width, height: step.height };
        } catch (error) {
          return refused(why(error));
        }
        break;
      case "downscale":
        try {
          state = {
            ...state,
            bytes: await fx.downscale(state.bytes, MAX_IMAGE_BYTES),
            downscaled: true,
          };
        } catch (error) {
          return refused(why(error));
        }
        break;
    }
  }
  return refused("the image could not be prepared");
}

/** A web-only blocker on top of the phone's (OD7): a chip is still uploading. */
export type WebComposerAction =
  | ComposerAction
  | { readonly kind: "none"; readonly why: "uploading" };

/** Send waits while any chip uploads; everything else is `composerAction`'s answer. */
export function attachGate(action: ComposerAction, chips: Chips): WebComposerAction {
  return action.kind === "send" && chips.some((chip) => chip.state === "uploading")
    ? { kind: "none", why: "uploading" }
    : action;
}

/** The slot button's face for a gated action (a blocked send is the dim arrow). */
export function slotOf(action: WebComposerAction): SendSlot {
  return action.kind === "none" ? "up-dim" : sendSlot(action);
}

/** How many chips count as photos for `composerAction` (a refused one goes nowhere). */
export const chipCount = (chips: Chips): number =>
  chips.filter((chip) => chip.state !== "refused").length;

/** One chip's label (OD5): its name, or `Couldn't attach · <why>`. */
export function chipLine(chip: Chip): string {
  return chip.state === "refused" ? `Couldn't attach · ${chip.detail}` : chip.name;
}

/** The ref a ready image chip names in the prompt. */
export function chipRef(chip: Chip): AttachmentRef | null {
  if (chip.state !== "ready" || chip.kind !== "image") return null;
  return {
    id: chip.ref.id,
    mimeType: chip.mimeType,
    size: chip.ref.size,
    ...(chip.name !== "" ? { name: chip.name } : {}),
  };
}

/** A user bubble's attachment lines (OD11): `[image: …]` then `[pdf: …]`. */
export function bubbleLines(row: Pick<UserRow, "images" | "documents">): readonly string[] {
  return [...row.images.map((ref) => imageRowText(ref)), ...(row.documents ?? [])];
}

/** The reason a failed upload shows on its chip (the client's own sentence). */
export const uploadRefusal = why;
