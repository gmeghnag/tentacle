/**
 * MCP `image` content → artifacts the user sees (docs/eval/visual-api.md V3).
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
  MAX_ARTIFACT_BYTES,
  type ToolContext,
  VISUAL_META_KEY,
  classifyArtifact,
  visualArtifactOf,
} from "@tentacle/core";
import type { McpContentBlock } from "./types.ts";

/** Most images one MCP call presents; the rest are counted in one note. */
export const MCP_IMAGES_PER_CALL = 8;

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
): Promise<string | undefined> {
  if (typeof meta !== "object" || meta === null || !Object.hasOwn(meta, VISUAL_META_KEY)) {
    return undefined;
  }
  const visual = visualArtifactOf((meta as Record<string, unknown>)[VISUAL_META_KEY]);
  if (!visual.ok) {
    return `[visual not shown: ${visual.error.slice(0, 300)}]`;
  }
  if (ctx.artifacts === undefined) {
    return `[${visual.kind} not shown: no artifact store here]`;
  }
  try {
    await ctx.artifacts.present({
      title: visual.title,
      bytes: visual.bytes,
      mimeType: visual.mimeType,
      kind: visual.kind,
      callId: ctx.toolCallId ?? toolName,
    });
    return `[${visual.kind} shown to the user: ${visual.title}]`;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return `[${visual.kind} not shown: ${why}]`;
  }
}

/** A display-only title (no control characters, bounded). */
function titleOf(toolName: string, index: number, count: number): string {
  const base = toolName.replace(/[^A-Za-z0-9 _.-]/g, "_").slice(0, 100) || "mcp";
  return count > 1 ? `${base} image ${index + 1}` : `${base} image`;
}

/**
 * Present the `image` blocks of one MCP result; returns the lines the model
 * reads about them (one per image, plus one for the over-cap rest). No image
 * blocks ⇒ `[]`.
 */
export async function presentMcpImages(
  blocks: readonly McpContentBlock[],
  toolName: string,
  ctx: Pick<ToolContext, "artifacts" | "toolCallId">,
): Promise<string[]> {
  const images = blocks.filter((b) => b.type === "image");
  if (images.length === 0) {
    return [];
  }
  const sink = ctx.artifacts;
  if (sink === undefined) {
    return [`[${images.length} image(s) not shown: no artifact store here]`];
  }
  const shown = images.slice(0, MCP_IMAGES_PER_CALL);
  const lines: string[] = [];
  for (const [i, block] of shown.entries()) {
    const title = titleOf(toolName, i, shown.length);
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
      await sink.present({
        title,
        bytes,
        mimeType: sniffed.mimeType,
        kind: sniffed.kind,
        callId: ctx.toolCallId ?? toolName,
        ...(sniffed.width !== undefined ? { width: sniffed.width } : {}),
        ...(sniffed.height !== undefined ? { height: sniffed.height } : {}),
      });
      lines.push(`[image shown to the user: ${title}]`);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      lines.push(`[image not shown: ${title} (${why})]`);
    }
  }
  const rest = images.length - shown.length;
  if (rest > 0) {
    lines.push(`[${rest} more image(s) not shown: at most ${MCP_IMAGES_PER_CALL} per call]`);
  }
  return lines;
}
