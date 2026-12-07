/**
 * `session/tools` — the built-in tools of ONE session (docs/feat/tool-toggles.md
 * D6): each REGISTERED built-in with its group, the heuristic token cost of its
 * definition and whether it is switched off, for the TUI's `/tools` panel. MCP
 * tools are not listed (`/mcp` has them). A request, so the client knows when
 * its list is fresh; the daemon never pushes. The daemon may be a pod (not
 * trusted, AGENTS §7): every string is bounded and free of control characters,
 * and the numbers are display only. Additive: an older daemon answers
 * `MethodNotFound`.
 */
import { z } from "zod";
import { SessionIdSchema, SessionSettingsSchema } from "./session.ts";
import { line } from "./text-line.ts";

/** At most this many tools in one `session/tools` result. */
export const MAX_TOOL_LIST = 128;

/** At most this many unavailable groups in one `session/tools` result. */
export const MAX_UNAVAILABLE_GROUPS = 8;

export const ToolListEntrySchema = z.object({
  name: line(128),
  /** The switch group it belongs to (`subagents`, `shell`, `visuals`, …); none = switched alone. */
  group: line(64).optional(),
  /** The heuristic token count of its definition (`~N`), display only. */
  tokens: z.number().int().nonnegative(),
  /** Switched off for the model in THIS session. */
  disabled: z.literal(true).optional(),
  /** Can never be switched off (`skill`). */
  locked: z.literal(true).optional(),
});
export type ToolListEntry = z.infer<typeof ToolListEntrySchema>;

export const SessionToolsParamsSchema = z.object({
  /**
   * A session this connection opened. Absent → the tools a session the daemon
   * creates NOW would have (a client opens its session lazily, at the first
   * prompt).
   */
  sessionId: SessionIdSchema.optional(),
  /** With no `sessionId`: the `session/open` settings that session would be created from. */
  settings: SessionSettingsSchema.optional(),
});
export type SessionToolsParams = z.infer<typeof SessionToolsParamsSchema>;

/**
 * A switch group this host does NOT register at all, and why in words
 * (docs/fix/browser-tools-need-extension.md): display only, never a decision.
 * `group` is a `TOOL_GROUPS` name, `reason` one fixed grey line.
 */
export const ToolGroupUnavailableSchema = z.object({
  group: line(64),
  reason: line(160),
});
export type ToolGroupUnavailable = z.infer<typeof ToolGroupUnavailableSchema>;

export const SessionToolsResultSchema = z.object({
  tools: z.array(ToolListEntrySchema).max(MAX_TOOL_LIST),
  /**
   * Groups the host has no tools for here, with why: so an absent group is
   * explained instead of invisible. Additive and optional — an older client
   * drops it, an older daemon omits it.
   */
  unavailable: z.array(ToolGroupUnavailableSchema).max(MAX_UNAVAILABLE_GROUPS).optional(),
});
export type SessionToolsResult = z.infer<typeof SessionToolsResultSchema>;
