import type { ToolGroupUnavailable } from "@tentacle/protocol";
/**
 * The switch groups a laptop host cannot offer at all, with why in words
 * (docs/fix/browser-tools-need-extension.md D5): the browser where its native
 * host is not set up, the desktop where no helper answered the start-time
 * probe. Pure, so the worker and `serve` say the same thing, and every word is
 * FIXED — the desktop link's own reason can carry a helper path, so it is
 * mapped, never forwarded (a pod may show these; display only).
 *
 * A pod host passes no list: it has neither group (AGENTS §7).
 */
import type { DesktopOffer } from "@tentacle/tools";
import { type BrowserOffer, browserUnavailable } from "./browser-status.ts";
import { desktopUnavailable } from "./desktop-link.ts";

export function unavailableGroupsOf(
  browser: BrowserOffer,
  desktop: DesktopOffer | undefined,
  platform: string = process.platform,
): ToolGroupUnavailable[] {
  const out: ToolGroupUnavailable[] = [];
  const b = browserUnavailable(browser);
  if (b !== undefined) out.push(b);
  const d = desktop === undefined ? undefined : desktopUnavailable(desktop, platform);
  if (d !== undefined) out.push(d);
  return out;
}
