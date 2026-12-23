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
  const on = new Map<string, string[]>();
  for (const group of DEFAULT_OFF_GROUPS) {
    const names = (TOOL_GROUPS[group] ?? []).filter(
      (name) => isRegistered(name) && !isToolDisabled(name, caps),
    );
    if (names.length > 0) {
      on.set(group, names);
    }
  }
  for (const [group, names] of on) {
    const label = group.charAt(0).toUpperCase() + group.slice(1);
    lines.push(`${label} tools are on (built in, not MCP): ${names.join(", ")}${routingOf(group)}`);
  }
  return lines.join("\n");
}

/**
 * Where a group's tools act. The browser tools are for web pages; the desktop
 * line names no browser rule: for the desktop a browser is an ordinary app
 * (docs/feat/browser-asks-simplify.md D7, AGENTS §7 separate scopes).
 */
function routingOf(group: string): string {
  return group === "browser" ? " Act on web pages with these." : "";
}
