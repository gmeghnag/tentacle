/**
 * An attached photo is also a file the model can open
 * (docs/fix/image-attachment-file.md): the agent saves each image the user
 * attached into `.tentacle/attachments/` of the workspace and the MODEL'S copy
 * of that message starts with a line naming the path. The stored message, the
 * session log and every screen stay as they were.
 *
 * `withSavedImageLines` is pure; `saveImages` takes the environment and the
 * byte source as parameters.
 */
import { createHash } from "node:crypto";
import {
  type AttachmentRef,
  type AttachmentSource,
  type ChatMessage,
  type ExecutionEnvironment,
  MAX_IMAGE_BYTES,
  PROJECT_PATHS,
  attachmentFileName,
} from "@tentacle/core";

/**
 * What the agent has decided, for its life. A message is keyed by its
 * `attachments` ARRAY: copies of a message (compaction, context lines) keep it,
 * a newly sent message brings a new one.
 */
export interface SavedImages {
  /** Image id → its saved file name. Successes only: a failure is tried again. */
  readonly files: Map<string, string>;
  /** A handled message → its saved files (maybe none). Its lines never change. */
  readonly messages: WeakMap<readonly AttachmentRef[], readonly string[]>;
}

export function createSavedImages(): SavedImages {
  return { files: new Map(), messages: new WeakMap() };
}

const IGNORE_FILE = `${PROJECT_PATHS.attachments}/.gitignore`;

/** The line the model reads: the path relative to the workspace root. */
export function savedImageLine(file: string): string {
  return `[image saved at ${PROJECT_PATHS.attachments}/${file}]`;
}

/**
 * `history` with, on every user message whose images were saved, the path
 * lines in front of its content (ref order; an empty content gets the lines
 * only). A copy per such message, cached in `copies` so it keeps its identity
 * across requests (the context anchor compares by identity); every other
 * message, and a history with nothing saved, comes back AS ITSELF.
 */
export function withSavedImageLines(
  history: readonly ChatMessage[],
  saved: SavedImages,
  copies: WeakMap<ChatMessage, ChatMessage>,
): readonly ChatMessage[] {
  let out: ChatMessage[] | undefined;
  history.forEach((message, index) => {
    if (message.role !== "user" || message.attachments === undefined) {
      return;
    }
    let copy = copies.get(message);
    if (copy === undefined) {
      const lines = (saved.messages.get(message.attachments) ?? []).map(savedImageLine);
      if (lines.length === 0) {
        return;
      }
      copy = {
        ...message,
        content:
          message.content === "" ? lines.join("\n") : `${lines.join("\n")}\n${message.content}`,
      };
      copies.set(message, copy);
    }
    out ??= [...history];
    out[index] = copy;
  });
  return out ?? history;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Save the images of every user message not decided yet, and decide it. A
 * failure of any kind never throws: that photo just gets no line on that
 * message, and a later message carrying it tries again. An aborted `signal`
 * stops at once and leaves the message in hand undecided, for the next turn.
 */
export async function saveImages(
  messages: readonly ChatMessage[],
  env: ExecutionEnvironment,
  source: AttachmentSource,
  saved: SavedImages,
  signal?: AbortSignal,
): Promise<void> {
  const place = env.placeFile?.bind(env);
  if (place === undefined) {
    return;
  }
  for (const message of messages) {
    const refs = message.role === "user" ? message.attachments : undefined;
    if (refs === undefined || saved.messages.has(refs)) {
      continue;
    }
    const files = new Set<string>();
    for (const ref of refs) {
      let file = saved.files.get(ref.id) ?? null;
      if (file === null) {
        if (signal?.aborted) {
          return;
        }
        file = await saveOne(ref, place, source, signal);
        if (signal?.aborted) {
          return;
        }
      }
      if (file !== null) {
        saved.files.set(ref.id, file);
        files.add(file);
      }
    }
    saved.messages.set(refs, [...files]);
  }
}

async function saveOne(
  ref: AttachmentRef,
  place: NonNullable<ExecutionEnvironment["placeFile"]>,
  source: AttachmentSource,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  const file = attachmentFileName(ref);
  if (file === undefined) {
    return null;
  }
  try {
    const bytes = await source.read(ref, signal);
    if (
      bytes === null ||
      bytes.length === 0 ||
      bytes.length > MAX_IMAGE_BYTES ||
      sha256Hex(bytes) !== ref.id
    ) {
      return null;
    }
    // The folder's own `.gitignore` first: if it cannot be there, no photo is
    // written (it must never become committable). One already there is kept.
    await place(IGNORE_FILE, new TextEncoder().encode("*\n"));
    const result = await place(`${PROJECT_PATHS.attachments}/${file}`, bytes);
    return result === "taken" ? null : file;
  } catch {
    return null;
  }
}
