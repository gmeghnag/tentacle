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

/** Image id → the saved file name, or `null` = decided: no file (so no line), for the agent's life. */
export type SavedImages = Map<string, string | null>;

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
 * message, and a history with nothing saved, comes back AS ITSELF. A message
 * is cached only once every one of its refs is decided.
 */
export function withSavedImageLines(
  history: readonly ChatMessage[],
  saved: ReadonlyMap<string, string | null>,
  copies: WeakMap<ChatMessage, ChatMessage>,
): readonly ChatMessage[] {
  let out: ChatMessage[] | undefined;
  history.forEach((message, index) => {
    const refs = message.role === "user" ? (message.attachments ?? []) : [];
    if (refs.length === 0) {
      return;
    }
    let copy = copies.get(message);
    if (copy === undefined) {
      const lines: string[] = [];
      const seen = new Set<string>();
      let decided = true;
      for (const ref of refs) {
        const file = saved.get(ref.id);
        if (file === undefined) {
          decided = false;
        } else if (file !== null && !seen.has(ref.id)) {
          seen.add(ref.id);
          lines.push(savedImageLine(file));
        }
      }
      if (lines.length === 0) {
        return;
      }
      copy = {
        ...message,
        content:
          message.content === "" ? lines.join("\n") : `${lines.join("\n")}\n${message.content}`,
      };
      if (decided) {
        copies.set(message, copy);
      }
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
 * Save every image of a user message not decided yet. Each outcome is recorded
 * in `saved` (a failure of any kind records `null` and never throws: a photo
 * that cannot be saved just gets no line). An aborted `signal` stops at once
 * and records nothing for the image in hand, so the next turn tries it again.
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
    if (message.role !== "user") {
      continue;
    }
    for (const ref of message.attachments ?? []) {
      if (saved.has(ref.id)) {
        continue;
      }
      if (signal?.aborted) {
        return;
      }
      const outcome = await saveOne(ref, place, source, signal);
      if (signal?.aborted) {
        return;
      }
      saved.set(ref.id, outcome);
    }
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
