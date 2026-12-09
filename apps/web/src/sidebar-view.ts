/**
 * The left column, layout 4B (docs/feat/web-chat-polish.md §5), pure: the
 * grant's facts, and — ONLY when the session has sub-agents (owner) — «Agents
 * in this session». Every state is a word (no meaning by hue); a sub-agent's
 * name goes through the phone's `subagentLabel` (an invalid or duplicated name
 * from a pod falls back to `agent #N`); its free-string `state` is shown as is.
 */
import type { WebLinkGranted } from "@tentacle/client/web-link";
import type { SubagentRow } from "@tentacle/protocol";
import { subagentLabel } from "../../mobile/src/subagent-label.ts";
import { expiryLabel } from "./expiry.ts";
import type { AskRow } from "./web-asks.ts";

export interface SidebarFact {
  readonly label: string;
  readonly value: string;
  readonly mono: boolean;
}

export interface SidebarAgent {
  readonly key: string;
  readonly kind: "main" | "child";
  readonly role: "Main agent" | "Sub-agent";
  /** The sub-agent's label (mono), null for the main agent. */
  readonly name: string | null;
  readonly status: string;
}

export interface SidebarView {
  readonly facts: readonly SidebarFact[];
  /** null when the session has no sub-agents: the group is not drawn at all. */
  readonly agents: readonly SidebarAgent[] | null;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** «at 18:40 · in 7 h 31 min» (S5a's `expiryLabel` for the countdown). */
export function expiresFact(expiresAt: number, now: number): string {
  const left = expiryLabel(expiresAt, now);
  return left === "expired"
    ? `at ${clock(expiresAt)} · expired`
    : `at ${clock(expiresAt)} · ${left.replace(/^expires /, "")}`;
}

export function sidebarView(input: {
  readonly granted: Pick<WebLinkGranted, "computerName" | "expiresAt" | "projectLabel" | "scope">;
  readonly title: string;
  readonly subagents: readonly SubagentRow[];
  readonly asks: readonly AskRow[];
  readonly running: boolean;
  readonly now: number;
}): SidebarView {
  const { granted } = input;
  const facts: SidebarFact[] = [
    { label: "Session", value: input.title, mono: false },
    { label: "Computer", value: granted.computerName, mono: false },
    ...(granted.projectLabel !== undefined
      ? [{ label: "Project", value: granted.projectLabel, mono: true }]
      : []),
    { label: "Permissions", value: granted.scope === "chat" ? "Chat" : "Read only", mono: false },
    { label: "Approvals", value: "on your phone", mono: false },
    { label: "Expires", value: expiresFact(granted.expiresAt, input.now), mono: false },
  ];
  if (input.subagents.length === 0) {
    return { facts, agents: null };
  }
  const mainAsks = input.asks.filter((a) => a.origin === "main").length;
  const main: SidebarAgent = {
    key: "main",
    kind: "main",
    role: "Main agent",
    name: null,
    status:
      mainAsks > 0
        ? `waiting on your phone · ${plural(mainAsks, "request", "requests")}`
        : input.running
          ? "working"
          : "idle",
  };
  const children = input.subagents.map(
    (row): SidebarAgent => ({
      key: row.id,
      kind: "child",
      role: "Sub-agent",
      name: subagentLabel(row.id, input.subagents),
      status: `${row.state} · ${plural(row.toolUses, "tool use", "tool uses")}`,
    }),
  );
  return { facts, agents: [main, ...children] };
}
