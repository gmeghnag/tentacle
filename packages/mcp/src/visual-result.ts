/**
 * MCP `image` content → artifacts the user sees (docs/feat/visual-api.md V3).
 *
 * The bytes are presented through the SAME `ArtifactSink` `present` uses, so
 * origin, persistence and the client's sha check are exactly `present`'s (a pod
 * session's sink keeps pod artifacts off the laptop's disk). The TYPE is
 * SNIFFED (`classifyArtifact`), never the server's `mimeType` claim: only a
 * sniffed raster image or SVG is presented (an SVG is an `svg` artifact, never
 * drawn inline); anything else — HTML claimed as PNG, text, an archive — is
 * not presented, and the model is told so. Never throws: a failed present is a
 * note, the tool's text result is unchanged.
 */
import {
  type ArtifactSink,
  MAX_ARTIFACT_BYTES,
  type ToolContext,
  VISUAL_META_KEY,
  classifyArtifact,
  visualArtifactOf,
} from "@tentacle/core";
import type { McpContentBlock } from "./types.ts";

/** Most images one MCP call presents; the rest are counted in one note. */
export const MCP_IMAGES_PER_CALL = 8;

/** What the store answered for one presented artifact (the row's card). */
export type PresentedMeta = Awaited<ReturnType<ArtifactSink["present"]>>;

/**
 * What one MCP result presented: the lines the model reads, and the metas the
 * store answered, IN ORDER. The caller puts the last one on the tool result's
 * `details` — the only place a row's card comes from (`daemon/src/mapping.ts`).
 */
export interface McpPresented {
  readonly lines: string[];
  readonly shown: PresentedMeta[];
}

/**
 * V4: a result's `_meta["so.tentacle/visual"] = {kind, v, spec}` → the
 * canonical artifact of that kind, through OUR validator (`visualArtifactOf`).
 * Returns the line the model reads, or `undefined` when the result carries none.
 * Invalid / unknown kind ⇒ nothing presented, one note. Never throws.
 */
export async function presentMcpVisualSpec(
  meta: unknown,
  toolName: string,
  ctx: Pick<ToolContext, "artifacts" | "toolCallId">,
): Promise<{ readonly line: string; readonly shown?: PresentedMeta } | undefined> {
  if (typeof meta !== "object" || meta === null || !Object.hasOwn(meta, VISUAL_META_KEY)) {
    return undefined;
  }
  const visual = visualArtifactOf((meta as Record<string, unknown>)[VISUAL_META_KEY]);
  if (!visual.ok) {
    return { line: `[visual not shown: ${visual.error.slice(0, 300)}]` };
  }
  if (ctx.artifacts === undefined) {
    return { line: `[${visual.kind} not shown: no artifact store here]` };
  }
  try {
    const shown = await ctx.artifacts.present({
      title: visual.title,
      bytes: visual.bytes,
      mimeType: visual.mimeType,
      kind: visual.kind,
      callId: ctx.toolCallId ?? toolName,
    });
    return { line: `[${visual.kind} shown to the user: ${visual.title}]`, shown };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { line: `[${visual.kind} not shown: ${why}]` };
  }
}

/** A display-only title (no control characters, bounded). */
function titleOf(toolName: string, index: number, count: number): string {
  const base = toolName.replace(/[^A-Za-z0-9 _.-]/g, "_").slice(0, 100) || "mcp";
  return count > 1 ? `${base} image ${index + 1}` : `${base} image`;
}

/**
 * Present the `image` blocks of one MCP result; returns the lines the model
 * reads about them (one per image, plus one for the over-cap rest) and the
 * metas the store answered. No image blocks ⇒ nothing.
 */
export async function presentMcpImages(
  blocks: readonly McpContentBlock[],
  toolName: string,
  ctx: Pick<ToolContext, "artifacts" | "toolCallId">,
): Promise<McpPresented> {
  const images = blocks.filter((b) => b.type === "image");
  if (images.length === 0) {
    return { lines: [], shown: [] };
  }
  const sink = ctx.artifacts;
  if (sink === undefined) {
    return { lines: [`[${images.length} image(s) not shown: no artifact store here]`], shown: [] };
  }
  const capped = images.slice(0, MCP_IMAGES_PER_CALL);
  const lines: string[] = [];
  const shown: PresentedMeta[] = [];
  for (const [i, block] of capped.entries()) {
    const title = titleOf(toolName, i, capped.length);
    const data = typeof block.data === "string" ? block.data : "";
    // Bounded BEFORE decoding: a hostile 2 GiB string is never materialised.
    if (Math.floor((data.length * 3) / 4) > MAX_ARTIFACT_BYTES) {
      lines.push(`[image not shown: ${title} is over the ${MAX_ARTIFACT_BYTES} byte cap]`);
      continue;
    }
    const bytes = new Uint8Array(Buffer.from(data, "base64"));
    if (bytes.length === 0) {
      lines.push(`[image not shown: ${title} is empty]`);
      continue;
    }
    const sniffed = classifyArtifact(bytes, {});
    if (sniffed.kind !== "image" && sniffed.kind !== "svg") {
      lines.push(`[image not shown: ${title} is not an image (${sniffed.mimeType})]`);
      continue;
    }
    try {
      const meta = await sink.present({
        title,
        bytes,
        mimeType: sniffed.mimeType,
        kind: sniffed.kind,
        callId: ctx.toolCallId ?? toolName,
        ...(sniffed.width !== undefined ? { width: sniffed.width } : {}),
        ...(sniffed.height !== undefined ? { height: sniffed.height } : {}),
      });
      shown.push(meta);
      lines.push(`[image shown to the user: ${title}]`);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      lines.push(`[image not shown: ${title} (${why})]`);
    }
  }
  const rest = images.length - capped.length;
  if (rest > 0) {
    lines.push(`[${rest} more image(s) not shown: at most ${MCP_IMAGES_PER_CALL} per call]`);
  }
  return { lines, shown };
}
