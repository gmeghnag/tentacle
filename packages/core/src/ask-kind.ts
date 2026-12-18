/**
 * Which KIND of ask a tool raises, by its name — one table for every place that
 * rebuilds an ask from the wire (the client's router, the external adapters).
 */
import { APP_PUBLISH_TOOL } from "./apps.ts";
import {
  A2A_ADD_AGENT_TOOL,
  BROWSER_ACTION_TOOL,
  DESKTOP_ACTION_TOOL,
  type PermissionKind,
  REMOTE_QUESTION_TOOL,
  WORKFLOW_APPROVE_TOOL,
} from "./permission.ts";
import { CONTAINER_PREVIEW_TOOL, CONTAINER_SHARE_TOOL } from "./previews.ts";

/** A `Map`, so a tool called `constructor` is not a hit. */
const KINDS: ReadonlyMap<string, PermissionKind> = new Map<string, PermissionKind>([
  [WORKFLOW_APPROVE_TOOL, "workflow_approve"],
  [BROWSER_ACTION_TOOL, "browser_action"],
  [A2A_ADD_AGENT_TOOL, "agent_add"],
  // A remote agent's question (docs/feat/generic-ask-questions.md OD1).
  [REMOTE_QUESTION_TOOL, "question"],
  [APP_PUBLISH_TOOL, "app_publish"],
  [CONTAINER_PREVIEW_TOOL, "container_preview"],
  [CONTAINER_SHARE_TOOL, "container_share"],
  [DESKTOP_ACTION_TOOL, "desktop_action"],
]);

/** The laptop's own floor (generic-ask D5): these tools' asks are always a person's. */
export function kindOfTool(tool: string): PermissionKind | undefined {
  return KINDS.get(tool);
}
