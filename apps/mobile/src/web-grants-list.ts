/**
 * «Connected browsers» in Settings (docs/feat/web-grant-pairing.md §5): pure —
 * rows across every paired computer, a status WORD (never colour alone: the
 * owner is colour-blind), a Disconnect action with pending/failed states, and
 * an older daemon's notice row. Sorted by expiry (soonest first). The phone
 * stores nothing: this is rebuilt from `device/web_grants` on each refresh.
 */
import type { WebGrantInfo } from "@tentacle/protocol";

/** What one computer answered for `device/web_grants`. */
export type ComputerGrants =
  | { readonly kind: "ok"; readonly grants: readonly WebGrantInfo[] }
  /** `MethodNotFound`: an older daemon. */
  | { readonly kind: "old" }
  /** Not connected, or the call failed: nothing to show for it. */
  | { readonly kind: "offline" };

export interface ListComputer {
  readonly id: string;
  readonly name: string;
  readonly projectLabel?: string;
  readonly grants: ComputerGrants;
}

export type RevokeState = "pending" | "failed";

/**
 * One row's auto-accept switch (docs/feat/web-grant-auto-accept.md): the state
 * is a WORD (the owner is colour-blind), the switch reinforces it. `enabled`
 * holds the rule: ON→OFF on any row (removing power is never a risk), OFF→ON
 * only where the phone may grant it (`mine`, chat scope).
 */
export interface BrowserRowAutoAccept {
  readonly on: boolean;
  readonly enabled: boolean;
  readonly label: string;
}

export type BrowserRow =
  | {
      readonly kind: "grant";
      readonly key: string;
      readonly computerId: string;
      readonly grantId: string;
      readonly title: string;
      readonly detail: string;
      readonly status: "Connected" | "Not connected";
      readonly action: { readonly label: string; readonly enabled: boolean };
      /** Present only when the daemon reported the flag (an older one does not). */
      readonly autoAccept?: BrowserRowAutoAccept;
      readonly failed?: string;
      readonly expiresAt: number;
    }
  | { readonly kind: "notice"; readonly key: string; readonly text: string };

/** `18:40` in the phone's local time (injectable for tests). */
export function localTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function browserRows(
  computers: readonly ListComputer[],
  revokes: ReadonlyMap<string, RevokeState>,
  formatTime: (ms: number) => string = localTime,
  toggles?: ReadonlyMap<string, RevokeState>,
): BrowserRow[] {
  const grants: Extract<BrowserRow, { kind: "grant" }>[] = [];
  const notices: BrowserRow[] = [];
  for (const computer of computers) {
    if (computer.grants.kind === "old") {
      notices.push({
        kind: "notice",
        key: `old:${computer.id}`,
        text: `Update tentacle on ${computer.name} to connect browsers.`,
      });
      continue;
    }
    if (computer.grants.kind !== "ok") continue;
    for (const grant of computer.grants.grants) {
      const key = `${computer.id}:${grant.grantId}`;
      const revoke = revokes.get(key);
      const project = computer.projectLabel ?? computer.name;
      grants.push({
        kind: "grant",
        key,
        computerId: computer.id,
        grantId: grant.grantId,
        title: grant.label,
        detail: [
          grant.label,
          project,
          grant.scope === "chat" ? "Chat" : "Read-only",
          `expires ${formatTime(grant.expiresAt)}`,
        ].join(" · "),
        status: grant.connected ? "Connected" : "Not connected",
        ...(grant.autoAccept === undefined
          ? {}
          : {
              autoAccept: {
                on: grant.autoAccept,
                enabled:
                  toggles?.get(key) !== "pending" &&
                  (grant.autoAccept || (grant.mine && grant.scope === "chat")),
                label: grant.autoAccept ? "Auto-accept on" : "Auto-accept off",
              },
            }),
        action:
          revoke === "pending"
            ? { label: "Disconnecting…", enabled: false }
            : { label: revoke === "failed" ? "Try again" : "Disconnect", enabled: true },
        ...(revoke === "failed"
          ? { failed: "Couldn't disconnect. Check the computer is online." }
          : {}),
        expiresAt: grant.expiresAt,
      });
    }
  }
  grants.sort((a, b) => a.expiresAt - b.expiresAt);
  return [...grants, ...notices];
}
