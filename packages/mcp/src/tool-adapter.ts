/**
 * Adapt an MCP tool into the harness `Tool` contract.
 *
 * The model-facing schema is the server's own JSON Schema (carried verbatim via
 * `jsonSchema`); `inputSchema` stays a permissive runtime guard since the MCP
 * server validates arguments itself. Tool names are namespaced
 * `mcp__<server>__<tool>` so servers can't collide with each other or the
 * built-ins. MCP tools default to `permission: "ask"` (they run external code
 * or hit the network).
 */
import type { Tool } from "@tentacle/core";
import { z } from "zod";
import type { McpClient } from "./client.ts";
import type { McpCallResult, McpReadOnlyTools, McpToolDef } from "./types.ts";
import { presentMcpImages, presentMcpVisualSpec } from "./visual-result.ts";

const EMPTY_OBJECT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {},
  additionalProperties: true,
};

/**
 * Flatten an MCP tool result's content blocks into plain text. `imageLines` are
 * what `presentMcpImages` told the model about the result's images
 * (docs/feat/visual-api.md V3): they follow the text, and the images they cover
 * are no longer listed as dropped content.
 */
export function flattenMcpResult(
  result: McpCallResult,
  imageLines: readonly string[] = [],
): string {
  const blocks = result.content ?? [];
  const text = blocks
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("\n")
    .trim();
  if (text !== "") {
    return [text, ...imageLines].join("\n");
  }
  const otherKinds = [
    ...new Set(
      blocks
        .map((b) => b.type)
        .filter((t) => t !== "text" && !(t === "image" && imageLines.length > 0)),
    ),
  ];
  const lines = [
    ...imageLines,
    ...(otherKinds.length > 0 ? [`[non-text MCP content: ${otherKinds.join(", ")}]`] : []),
  ];
  return lines.length > 0 ? lines.join("\n") : "(no output)";
}

export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}

/** Whether `readOnlyTools` lets `def` run as a read (docs/feat/parallel-tools.md). */
function isReadOnly(def: McpToolDef, readOnlyTools: McpReadOnlyTools): boolean {
  if (readOnlyTools === "none") {
    return false;
  }
  if (readOnlyTools === "hint") {
    const annotations: unknown = def.annotations;
    return (
      typeof annotations === "object" &&
      annotations !== null &&
      (annotations as { readOnlyHint?: unknown }).readOnlyHint === true
    );
  }
  return readOnlyTools.includes(def.name);
}

/**
 * `readOnlyTools` (default `"hint"`) decides the tool's concurrency: a
 * read-only tool reads `mcp:<server>` (it may run beside other reads; a hint
 * is untrusted, but every call stays ask-gated and the worst case is a
 * reordering within that server), any other is exclusive.
 */
export function mcpToolToTool(
  server: string,
  client: McpClient,
  def: McpToolDef,
  readOnlyTools: McpReadOnlyTools = "hint",
): Tool {
  const schema = def.inputSchema ?? EMPTY_OBJECT_SCHEMA;
  const readKeys = [{ mode: "read", resource: `mcp:${server}` }] as const;
  const tool: Tool<Record<string, unknown>> = {
    name: mcpToolName(server, def.name),
    description: def.description ?? `MCP tool \`${def.name}\` from server \`${server}\`.`,
    inputSchema: z.record(z.unknown()),
    jsonSchema: schema,
    // The server, tagged for a session's per-server switch: never parsed from
    // the name, since a server name may itself contain `__`.
    mcpServer: server,
    permission: "ask",
    ...(isReadOnly(def, readOnlyTools) ? { concurrency: () => readKeys } : {}),
    async execute(input, ctx) {
      try {
        // Thread the turn's abort signal so a cancelled turn (or a wedged
        // server hitting the client timeout) doesn't hang on this call.
        const result = await client.callTool(def.name, input, { signal: ctx.signal });
        // Images reach the user as artifacts, through `present`'s own sink (V3).
        const { lines, shown } = await presentMcpImages(result.content ?? [], tool.name, ctx);
        // A tentacle visual spec in `_meta`, re-validated by OUR validator (V4).
        const spec = await presentMcpVisualSpec(result._meta, tool.name, ctx);
        if (spec !== undefined) {
          lines.push(spec.line);
          if (spec.shown !== undefined) shown.push(spec.shown);
        }
        // The row's card comes ONLY from `details` (`daemon/src/mapping.ts`), as
        // for `present`: one card per row, the LAST presented (a resumed join
        // keeps one meta per call id too); every one is in the gallery.
        const card = shown.at(-1);
        return {
          content: flattenMcpResult(result, lines),
          isError: Boolean(result.isError),
          ...(card !== undefined ? { details: { kind: "artifact" as const, artifact: card } } : {}),
        };
      } catch (error) {
        return { content: `MCP call failed: ${String(error)}`, isError: true };
      }
    },
  };
  return tool as unknown as Tool;
}
