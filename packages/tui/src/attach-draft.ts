/**
 * The input's image draft: chips, the one upload in flight, and what Enter does
 * with them (docs/feat/attachments-tui.md D6).
 *
 * Everything here is a decision, so it is pure and React-free (AGENTS §7): the
 * App only EXECUTES what these functions return — it inserts text, appends a
 * chip, shows a notice, sends with refs, or refuses. Every failure mode of the
 * task doc's table lands in exactly one of those, which is why it is testable
 * without a terminal.
 *
 * The detection itself is 3a's: `attachmentCandidateText` (is this paste only
 * paths?), `decideAttachment` (sniff, caps, refusals — needs the disk, so it
 * stays outside) and `refusalText`. This module never reads a file.
 */
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  type Notice,
  formatBytes,
  info,
  warning,
} from "@tentacle/core";
import { attachmentCandidateText } from "./attach-candidates.ts";
import type { AttachedDocument, AttachedImage } from "./attach-files.ts";
import {
  type AttachRefusal,
  claimsImagePath,
  claimsPdfPath,
  refusalText,
} from "./attach-refusal.ts";
import { DOCUMENT_GLYPH, type DocumentMode, documentChipLabel } from "./pdf-attach.ts";

/**
 * What the input box holds besides its text: the chips (each with the bytes a
 * submit sends) and, while an upload runs, which one and how far it got.
 *
 * `chips` (images) and `documents` (PDFs, docs/feat/pdf-read.md D6) are two
 * lists on ONE draft: both count toward the same per-message cap, both are sent
 * by the same Enter, and both are shown on the same row — a second draft would
 * be a second cap and a second row to keep in sync.
 */
export interface AttachDraft {
  readonly chips: readonly AttachedImage[];
  readonly documents: readonly AttachedDocument[];
  readonly upload: null | {
    /** 0-based chip index, `count` chips in this submit. */
    readonly index: number;
    readonly count: number;
    readonly name: string;
    readonly sent: number;
    readonly size: number;
  };
}

export const EMPTY_DRAFT: AttachDraft = { chips: [], documents: [], upload: null };

/** What this session may do with an image (structurally `ImageInput`; the TUI does not depend on the client). */
export type AttachMode =
  | { readonly kind: "upload" | "laptop"; readonly maxBytes: number }
  | { readonly kind: "off"; readonly reason: string };

/** What the session said it can do, or the reason a session with no seam gives. */
export const NO_IMAGE_SEAM: AttachMode = {
  kind: "off",
  reason: "this session does not take images",
};

/** A decision (`attach-files.ts`'s `AttachmentDecision`), as this module consumes it. */
export type AttachDecision =
  | {
      readonly kind: "attachments";
      readonly images: readonly AttachedImage[];
      /** PDFs the paste attached (docs/feat/pdf-read.md D6). */
      readonly documents: readonly AttachedDocument[];
      readonly refusals: readonly AttachRefusal[];
    }
  | { readonly kind: "text" }
  | { readonly kind: "refused"; readonly refusals: readonly AttachRefusal[] };

/** What a decision does to the input: the draft, text to insert, and what to say. */
export interface RouteResult {
  readonly draft: AttachDraft;
  /** Text to insert at the cursor — only a `text` decision inserts anything. */
  readonly insert?: string;
  /** One line per refusal (or the ONE reason images are off), in the order read. */
  readonly notices: readonly Notice[];
}

/**
 * Apply a decision to the draft. `text` pasted text still becomes text; images
 * become chips (and their refusals notices); with images OFF nothing is
 * attached and nothing is inserted — the user is told WHY (decision 10), and a
 * path never silently becomes prompt text.
 *
 * A PDF needs BOTH gates (docs/feat/pdf-read.md D6): the session must take
 * documents (`documentMode`) and images must not be off — one row, one draft,
 * one Enter, so one refusal decision.
 */
export function routeDecision(
  draft: AttachDraft,
  decision: AttachDecision,
  mode: AttachMode,
  text = "",
  documentMode: DocumentMode = mode,
): RouteResult {
  if (decision.kind === "text") {
    return { draft, ...(text !== "" ? { insert: text } : {}), notices: [] };
  }
  if (decision.kind === "refused") {
    // Nothing attached: the mode's own sentence when images are off (the reason a
    // file was refused may be the mode, not the file), then the refusals.
    return {
      draft,
      notices: [
        ...(mode.kind === "off" ? [offNotice(mode.reason)] : []),
        ...decision.refusals.map((r) => info(refusalText(r))),
      ],
    };
  }
  // Images first: an image the session cannot take is refused WHOLE (today's
  // behaviour), never half attached.
  if (decision.images.length > 0 && mode.kind === "off") {
    return {
      draft,
      notices: [offNotice(mode.reason), ...decision.refusals.map((r) => info(refusalText(r)))],
    };
  }
  const kept = withChips(draft, decision.images).draft;
  // A PDF with the session taking none: the chip is NOT added and the sentence
  // says why (never a chip that could only fail at Enter). With none in the
  // decision — an image paste, a prose paste — no notice at all: a user who
  // pasted a PNG must not be told about PDFs.
  //
  // The two gates are INDEPENDENT on purpose: a session that takes PDFs answers
  // `documentsInput` even when `imageInput` is off (a model without vision still
  // reads a `<file>` block), so a PDF-only paste must not be refused by the
  // image gate.
  const documentsOff = decision.documents.length > 0 && documentMode.kind === "off";
  const reason = documentMode.kind === "off" ? documentMode.reason : "";
  const next = documentsOff ? kept : withDocuments(kept, decision.documents).draft;
  return {
    draft: next,
    notices: [
      ...(documentsOff ? [documentsOffNotice(reason)] : []),
      ...decision.refusals.map((r) => info(refusalText(r))),
    ],
  };
}

/** `_<reason>_`: the italic shape every notice row uses. */
const offNotice = (reason: string): Notice => info("Images are off", reason);

/** The same shape for a PDF: it is refused WHOLE, never half-attached. */
const documentsOffNotice = (reason: string): Notice => info("PDFs are off", reason);

/**
 * Append chips, honouring the per-message cap for the whole MESSAGE (the
 * decision counted it already, so this is a guard against a race between two
 * pastes: the extra ones are reported, never silently dropped).
 */
export function withChips(
  draft: AttachDraft,
  images: readonly AttachedImage[],
): { readonly draft: AttachDraft; readonly overCap: number } {
  const room = Math.max(
    0,
    MAX_ATTACHMENTS_PER_MESSAGE - draft.chips.length - draft.documents.length,
  );
  const kept = images.slice(0, room);
  if (kept.length === 0) {
    return { draft, overCap: images.length };
  }
  return {
    draft: { ...draft, chips: [...draft.chips, ...kept] },
    overCap: images.length - kept.length,
  };
}

/**
 * Append PDFs, against the SAME per-message cap (docs/feat/pdf-read.md D6: the
 * daemon refuses a prompt with more than `MAX_ATTACHMENTS_PER_MESSAGE`
 * documents, and one message may hold images and documents together).
 */
export function withDocuments(
  draft: AttachDraft,
  documents: readonly AttachedDocument[],
): { readonly draft: AttachDraft; readonly overCap: number } {
  const room = Math.max(
    0,
    MAX_ATTACHMENTS_PER_MESSAGE - draft.chips.length - draft.documents.length,
  );
  const kept = documents.slice(0, room);
  if (kept.length === 0) {
    return { draft, overCap: documents.length };
  }
  return {
    draft: { ...draft, documents: [...draft.documents, ...kept] },
    overCap: documents.length - kept.length,
  };
}

/**
 * Backspace on an EMPTY input: the last chip goes (decision 13). Documents go
 * first when there are any — the row shows images then PDFs, so the rightmost
 * chip (the one Backspace is aiming at) is the last document.
 */
export function removeLastChip(draft: AttachDraft): AttachDraft {
  if (draft.documents.length > 0) {
    return { ...draft, documents: draft.documents.slice(0, -1) };
  }
  if (draft.chips.length === 0) {
    return draft;
  }
  return { ...draft, chips: draft.chips.slice(0, -1) };
}

/** The draft as it is while chip `index` of `count` uploads (`sent` of `size` bytes). */
/**
 * Upload progress, for a draft of one kind or the other. `kind` is which list the
 * index counts in — an image upload and a PDF extraction are the SAME row (one at
 * a time, docs/feat/pdf-read.md D6), so the draft holds one in-flight marker.
 */
export function uploadProgress(
  draft: AttachDraft,
  index: number,
  count: number,
  name: string,
  sent: number,
  size: number,
): AttachDraft {
  return { ...draft, upload: { index, count, name, sent, size } };
}

/** No upload in flight (it ended, succeeded or not). */
export function uploadDone(draft: AttachDraft): AttachDraft {
  return draft.upload === null ? draft : { ...draft, upload: null };
}

/** The refs a submit sends, in chip order. */
export function draftRefs(draft: AttachDraft): readonly AttachedImage["ref"][] {
  return draft.chips.map((chip) => chip.ref);
}

/** What Enter does, decided once (never re-derived in the App). */
export type SubmitPlan =
  /** Send this text with these attachments (the text may be `""` when some exist). */
  | {
      readonly kind: "send";
      readonly text: string;
      readonly images: readonly AttachedImage[];
      /** PDFs to attach (docs/feat/pdf-read.md D6): the session turns each into a block. */
      readonly documents: readonly AttachedDocument[];
    }
  /**
   * A turn runs: the message and its attachments are queued as a steer
   * (docs/feat/attachments-mid-turn.md; supersedes attachments-tui.md D7). The
   * upload happens first; if the turn ended meanwhile it goes as a prompt.
   */
  | {
      readonly kind: "steer";
      readonly text: string;
      readonly images: readonly AttachedImage[];
      readonly documents: readonly AttachedDocument[];
    }
  /** The input is only attachment PATHS: become chips, send nothing (decision 5). */
  | { readonly kind: "convert" }
  /** Refused, with the reason: the text and the chips stay where they are. */
  | { readonly kind: "refuse"; readonly notice: Notice }
  /** No chips and not only paths: today's path (queue, command, send). */
  | { readonly kind: "text" };

export interface SubmitInput {
  readonly text: string;
  readonly draft: AttachDraft;
  /** A turn of mine (or another device's) is running. */
  readonly running: boolean;
  /** This TUI's `/compact` is running. */
  readonly compacting: boolean;
  /** The dock targets an open child (its text is the child's). */
  readonly dockOpen: boolean;
  readonly mode: AttachMode;
  /** What the session takes as a PDF (docs/feat/pdf-read.md D6); defaults to `mode`. */
  readonly documentMode?: DocumentMode;
  /** `attachmentCandidateText(text).kind === "paths"` for this text. */
  readonly onlyPaths: boolean;
}

/** Enter while an upload runs: nothing new starts (the upload's own send follows). */
export const UPLOADING_NOTICE = info(
  "An image is still uploading",
  "wait for it to finish, or press Esc to cancel",
);

/**
 * A typed drag whose bytes turned out NOT to be an image: the text goes back to
 * the input and says why, so nothing is silently swallowed — and the next Enter
 * sends it as a message instead of probing the disk again.
 */
export const NOT_AN_IMAGE_NOTICE = info(
  "That is not an image",
  "the text is kept · Enter again sends it as a message",
);

/**
 * Enter's plan. Enter WITH chips while a turn runs is a `steer` carrying them
 * (docs/feat/attachments-mid-turn.md); during a compaction or an open child it is
 * refused and the chips kept — dropping them silently is forbidden. Images OFF with chips is a
 * refusal too: the mode changed under them (a reconnect), and the reason is the
 * honest answer instead of an upload that would fail at the seam.
 *
 * An upload in flight refuses EVERY Enter: the send that follows the upload is
 * already decided, so a second one would upload the same chips again and send
 * the prompt twice (review round 1, finding 2).
 */
export function submitPlan(input: SubmitInput): SubmitPlan {
  const documentMode = input.documentMode ?? input.mode;
  if (input.draft.upload !== null) {
    return { kind: "refuse", notice: UPLOADING_NOTICE };
  }
  if (input.draft.chips.length === 0 && input.draft.documents.length === 0) {
    return input.onlyPaths ? { kind: "convert" } : { kind: "text" };
  }
  // Each gate applies to its OWN kind, never to the other: a session whose model
  // takes no images still reads a `<file>` block (docs/feat/pdf-read.md D6), so a
  // PDF-only message must not be refused by the image gate.
  if (input.draft.chips.length > 0 && input.mode.kind === "off") {
    return { kind: "refuse", notice: offNotice(input.mode.reason) };
  }
  if (input.draft.documents.length > 0 && documentMode.kind === "off") {
    // The mode changed under the chip (a reconnect, a replaced daemon): the
    // honest sentence, and the chip stays — never a send that cannot land.
    return { kind: "refuse", notice: documentsOffNotice(documentMode.reason) };
  }
  if (input.compacting || input.dockOpen) {
    return {
      kind: "refuse",
      notice: info(
        "Can't send an attachment now",
        "the message is kept here · wait for the compaction / close the child first",
      ),
    };
  }
  if (input.running) {
    return {
      kind: "steer",
      text: input.text,
      images: input.draft.chips,
      documents: input.draft.documents,
    };
  }
  return {
    kind: "send",
    text: input.text,
    images: input.draft.chips,
    documents: input.draft.documents,
  };
}

/** The one row the input box shows for the draft, or none. */
export type AttachRow =
  | { readonly kind: "chips"; readonly items: readonly string[]; readonly more: number }
  | { readonly kind: "upload"; readonly text: string };

/** ` +N` marker when more chips exist than fit. */
const MORE = (n: number): string => `+${n}`;

/**
 * Is this text a SLASH COMMAND rather than a dropped path?
 *
 * `/compact` alone is a legal path candidate (`tokenizePaths` cannot know
 * better), and so is the absolute `/tmp/a.png` a terminal just handed over. The
 * rule a user sees, and the one 3a's own refusal rule already rests on: a
 * command's first word does not NAME an image. A dragged file keeps its
 * extension in every terminal's form (macOS, iTerm2/Ghostty, kitty/VS Code), so
 * `/help`, `/deploy-app` and even the mis-typed `/deploy-app/x` stay commands,
 * while `/tmp/a.png` and `/Users/me/Shot 1.png` are paths the bytes decide on.
 */
export function looksLikeCommand(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("/")) {
    return false;
  }
  const [first = "", ...rest] = trimmed.split(/\s+/);
  if (claimsImagePath(first) || claimsPdfPath(first)) {
    return false;
  }
  // A bare word, or a command with arguments: a command. Several words whose
  // first one is itself a nested path (`/Users/me/Shot 1.png`) is a drag.
  return rest.length === 0 || !first.slice(1).includes("/");
}

/**
 * Is this text an unbracketed DRAG that Enter should probe — decision 5's
 * `convert`?
 *
 * Only paths, and at least one of them CLAIMS an attachment by its extension
 * (an image or a PDF, docs/feat/pdf-read.md D6): the same fact
 * `looksLikeCommand` rests on (a dragged file keeps its extension in every
 * terminal's form). Without it a typed `~/notes.md` + Enter would clear the
 * field, probe the disk and say nothing — a sent message silently lost
 * (review round 1, finding 1). A path with no attachment extension keeps
 * today's meaning: text to send.
 */
export function imageDropOnly(text: string, options: { readonly home?: string } = {}): boolean {
  if (looksLikeCommand(text)) {
    return false;
  }
  const candidate = attachmentCandidateText(text, options);
  return (
    candidate.kind === "paths" &&
    candidate.paths.some((path) => claimsImagePath(path) || claimsPdfPath(path))
  );
}

/**
 * Enter's `onlyPaths`, with the ONE fact `imageDropOnly` cannot see: a text that
 * was already probed and came back `text` goes out as a message on the next
 * Enter. `probedText` is that text — `convertToChips` recorded it when it put
 * the text back with `NOT_AN_IMAGE_NOTICE`. Without this the notice lied: one
 * of the paths still claims an image, so Enter converted again, probed again,
 * decided `text` again and restored the text again — the message could never be
 * sent (review round 2, finding R2-1). A different text (`""` included) is
 * probed as usual: editing the drop makes it a new drop.
 */
export function enterConvertsToChips(
  text: string,
  probedText: string | null,
  options: { readonly home?: string } = {},
): boolean {
  if (text === probedText) {
    return false;
  }
  return imageDropOnly(text, options);
}

/**
 * The chip/upload row, in ONE line at most: chips as `name size`, truncated to
 * `width` with `+N` for the rest; while an upload runs its own text. `null`
 * when there is nothing to show — the caller then reserves no row (P8).
 */
export function attachRowView(draft: AttachDraft, width: number): AttachRow | null {
  const { upload } = draft;
  if (upload !== null) {
    const pct =
      upload.size === 0 ? 100 : Math.min(100, Math.floor((upload.sent / upload.size) * 100));
    return {
      kind: "upload",
      text: `uploading ${upload.name} ${pct}% (${upload.index + 1}/${upload.count})`,
    };
  }
  if (draft.chips.length === 0 && draft.documents.length === 0) {
    return null;
  }
  const items = [...draft.chips.map(chipLabel), ...draft.documents.map(documentChip)];
  const shown: string[] = [];
  let used = 0;
  for (const [i, item] of items.entries()) {
    const rest = items.length - i - 1;
    // Room for this chip, its separator, and a `+N` marker for what follows.
    const needed =
      used + item.length + (shown.length === 0 ? 0 : 2) + (rest > 0 ? MORE(rest).length + 1 : 0);
    if (shown.length > 0 && needed > width) {
      break;
    }
    shown.push(item);
    used += item.length + (shown.length === 1 ? 0 : 2);
  }
  return { kind: "chips", items: shown, more: items.length - shown.length };
}

/** `name size`, or the MIME type when the ref has no name. */
export function chipLabel(chip: AttachedImage): string {
  const name =
    chip.ref.name !== undefined && chip.ref.name !== "" ? chip.ref.name : chip.ref.mimeType;
  return `${name} ${formatBytes(chip.ref.size)}`;
}

/**
 * A PDF's chip: `report.pdf · reading…` (docs/feat/pdf-read.md D5) for now — the
 * page count is the DAEMON's fact (it extracts), so the composer never claims
 * one it has not been told. The glyph says which chip is the document (same row
 * as the images, no second row).
 */
export function documentChip(document: AttachedDocument): string {
  return `${DOCUMENT_GLYPH} ${documentChipLabel(document.name)}`;
}

/** How many rows the draft needs (0 or 1): what `inputBoxRows` adds (P8). */
export const attachRowRows = (draft: AttachDraft, width: number): number =>
  attachRowView(draft, width) === null ? 0 : 1;

/**
 * A user row's image line (owner's `[image: name]`, decision 6): the name when
 * the ref has one, else its MIME type. No sha prefix — that is the model's
 * summary (`compact.ts`), not the eye's.
 */
export function imageRowText(ref: {
  readonly mimeType: string;
  readonly name?: string;
}): string {
  const label = ref.name !== undefined && ref.name !== "" ? ref.name : ref.mimeType;
  return `[image: ${label}]`;
}

/** One sentence for an upload/refusal failure (matching by name/code/reason, never by message text). */
export function attachErrorText(error: unknown): Notice {
  if (typeof error !== "object" || error === null) {
    return error === undefined || error === null || error === ""
      ? warning("Couldn't attach the image")
      : warning("Couldn't attach the image", String(error));
  }
  const name = (error as { name?: unknown }).name;
  const code = (error as { code?: unknown }).code;
  const reason = (error as { data?: { reason?: unknown } }).data?.reason;
  const message = (error as { message?: unknown }).message;
  if (name === "UploadAbortedError") {
    return info("Upload cancelled");
  }
  if (code === -32016 /* AttachmentRefused */) {
    if (reason === "not_uploaded") {
      return warning(
        "Couldn't upload the image again",
        "this computer no longer has it · press Enter to upload it again",
      );
    }
    if (reason === "images_off") {
      return info("Images are off here", "nothing was sent");
    }
    return warning(
      "Couldn't attach the image",
      typeof message === "string" ? message : "it was refused",
    );
  }
  if (typeof message === "string" && message !== "") {
    return info(message);
  }
  return warning("Couldn't attach the image");
}

// Re-exported so callers do not reach past this module for the three shapes it owns.
export type { AttachedImage, AttachRefusal };
