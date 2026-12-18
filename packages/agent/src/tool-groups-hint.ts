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
    lines.push(
      `${label} tools are on (built in, not MCP): ${names.join(", ")}${routingOf(group, on.has("browser"))}`,
    );
  }
  return lines.join("\n");
}

/**
 * fix/desktop-browser-routing D5: WHO acts on a web page. The desktop tools may
 * only look at a browser window; the browser tools do the acting. The desktop
 * line promises the browser tools only when that group is on here; otherwise it
 * says what actually happens (an ask every time the extension cannot help).
 */
function routingOf(group: string, browserOn: boolean): string {
  if (group === "browser") {
    return " Act on web pages with these, never with desktop clicks or typing.";
  }
  if (group === "desktop") {
    return browserOn
      ? " Web pages: use the browser tools; the desktop tools may only look at a browser window."
      : " A browser window: look only; acting on its page asks the person every time.";
  }
  return "";
}
