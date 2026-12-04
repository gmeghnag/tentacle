/**
 * The request-only line that names the default-off tool groups that are ON
 * (docs/fix/prompt-tool-groups-hint.md): a weak model given `browser_*` in its
 * tool list did not connect them to «built in» and went looking for MCP config.
 * Pure: recomputed per request from the registry and the current capabilities,
 * so a toggle shows on the next turn. Only static names from `TOOL_GROUPS`.
 */
import { DEFAULT_OFF_GROUPS, type SessionCapabilities, TOOL_GROUPS } from "@tentacle/core";
import { isToolDisabled } from "./capabilities.ts";

export function renderToolGroupsHint(
  isRegistered: (name: string) => boolean,
  caps: SessionCapabilities,
): string {
  const lines: string[] = [];
  for (const group of DEFAULT_OFF_GROUPS) {
    const on = (TOOL_GROUPS[group] ?? []).filter(
      (name) => isRegistered(name) && !isToolDisabled(name, caps),
    );
    if (on.length > 0) {
      const label = group.charAt(0).toUpperCase() + group.slice(1);
      lines.push(`${label} tools are on (built in, not MCP): ${on.join(", ")}`);
    }
  }
  return lines.join("\n");
}
