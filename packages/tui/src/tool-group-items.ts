/**
 * The render-time projection of consecutive tool calls into ONE group row
 * (docs/feat/tool-group.md). The rule is core's (`tool-run-groups.ts`); this
 * adapter maps `DisplayItem`s to it and keeps object IDENTITY stable, because the
 * row cache is keyed on it: an unchanged group is the same object on every
 * frame, and a group whose drawn content changes is a NEW object.
 *
 * Projection only: `st.items` stays one item per call (no wire, no log).
 */
import {
  type GroupInput,
  type ToolRunGroup,
  doneNote,
  groupSummary,
  toolRunGroups,
  visualDrawTools,
} from "@tentacle/core";
import type { DisplayItem, ToolItem } from "./state.ts";
import { isExpanded } from "./tool-expand.ts";

/** A run of ≥ 1 calls drawn as one row (`render-lines.ts` `groupLines`). */
export interface ToolGroupItem {
  readonly kind: "group";
  /** `group:<first member id>`: the id a click toggles, in the same `expandedIds` set as a call's. */
  readonly id: string;
  readonly members: readonly ToolItem[];
  /** `Ran 7 tools · 2 commands · 1 error` */
  readonly summary: string;
  /** The live tail of a running turn: the row shows the CURRENT step. */
  readonly open: boolean;
  readonly current: ToolItem;
  /** Open + the current step settled: the row draws its body like a lone call (a Read's preview). */
  readonly showBody: boolean;
  /** `· N done`, or "" */
  readonly doneNote: string;
  readonly expanded: boolean;
}

export type ShownItem = DisplayItem | ToolGroupItem;

export interface GroupProjectOptions {
  readonly running: boolean;
  /** The call a pending permission ask is about: it is drawn alone (D3). */
  readonly askedCallId?: string | undefined;
  readonly expandedIds: readonly string[];
  readonly expandAll: boolean;
  readonly now: number;
  /** When each call was first seen running (`stampRunning`). */
  readonly stepSince: ReadonlyMap<string, number>;
}

// Names that draw THEMSELVES in the reply (a block) or own a panel: always a row of their own.
// The visuals come from the ONE table (docs/eval/visual-api.md V1).
const SOLO_NAMES: ReadonlySet<string> = new Set(["agent_task", ...visualDrawTools()]);

function inputOf(item: DisplayItem, askedCallId: string | undefined): GroupInput {
  if (item.kind === "tool") {
    return {
      id: item.id,
      name: item.name,
      status: item.status,
      // A failed call is never folded: it is drawn alone with its error body.
      solo:
        SOLO_NAMES.has(item.name) ||
        item.sub !== undefined ||
        item.id === askedCallId ||
        item.status === "error",
    };
  }
  return item.kind === "assistant" && item.text.trim() === "" ? "transparent" : "gap";
}

// By the group's first member object, one slot per view (collapsed / expanded):
// the idle warm builds the OTHER view's group, which must not evict the shown one.
// An entry dies with the member.
const built = new WeakMap<ToolItem, [ToolGroupItem?, ToolGroupItem?]>();

function sameGroup(a: ToolGroupItem, b: ToolGroupItem): boolean {
  return (
    a.id === b.id &&
    a.summary === b.summary &&
    a.open === b.open &&
    a.current === b.current &&
    a.showBody === b.showBody &&
    a.doneNote === b.doneNote &&
    a.expanded === b.expanded &&
    a.members.length === b.members.length &&
    a.members.every((m, i) => m === b.members[i])
  );
}

function build(
  items: readonly DisplayItem[],
  g: ToolRunGroup,
  opts: GroupProjectOptions,
): ToolGroupItem | null {
  const members: ToolItem[] = [];
  for (const i of g.members) {
    const m = items[i];
    if (m?.kind === "tool") members.push(m);
  }
  const first = members[0];
  const current = items[g.current];
  if (first === undefined || current?.kind !== "tool") return null;
  const id = `group:${first.id}`;
  const live = current.status === "running";
  const next: ToolGroupItem = {
    kind: "group",
    id,
    members,
    summary: groupSummary(g),
    open: g.open,
    current,
    showBody: g.open && current.status !== "running" && current.status !== "queued",
    doneNote: live ? doneNote(g, opts.stepSince.get(current.id), opts.now) : "",
    expanded: opts.expandAll || isExpanded(opts.expandedIds, id),
  };
  const slots = built.get(first) ?? [];
  const slot = next.expanded ? 1 : 0;
  const hit = slots[slot];
  if (hit && sameGroup(hit, next)) return hit;
  slots[slot] = next;
  built.set(first, slots);
  return next;
}

/**
 * The items to DRAW: each run of ≥ 1 calls is one `group` item (collapsed), or
 * a `group` header followed by its calls unchanged (expanded). `items` itself
 * when nothing groups.
 */
export function projectToolGroups(
  items: readonly DisplayItem[],
  opts: GroupProjectOptions,
): readonly ShownItem[] {
  const groups = toolRunGroups(
    items.map((item) => inputOf(item, opts.askedCallId)),
    opts.running,
    { minRun: 1 },
  );
  if (groups.length === 0) return items;
  const head = new Map<number, ToolGroupItem>();
  const hidden = new Set<number>();
  for (const g of groups) {
    const item = build(items, g, opts);
    const first = g.members[0];
    if (item === null || first === undefined) continue;
    head.set(first, item);
    if (!item.expanded) for (const i of g.members.slice(1)) hidden.add(i);
  }
  if (head.size === 0) return items;
  const out: ShownItem[] = [];
  items.forEach((item, i) => {
    const group = head.get(i);
    if (group) {
      out.push(group);
      if (group.expanded) out.push(item);
    } else if (!hidden.has(i)) {
      out.push(item);
    }
  });
  return out;
}

/**
 * `prev` plus a stamp for each call now `running` that has none; calls no
 * longer running are dropped. `prev` itself when nothing changed.
 */
export function stampRunning(
  prev: ReadonlyMap<string, number>,
  items: readonly DisplayItem[],
  now: number,
): ReadonlyMap<string, number> {
  const next = new Map<string, number>();
  let changed = false;
  for (const item of items) {
    if (item.kind !== "tool" || item.status !== "running") continue;
    const since = prev.get(item.id);
    if (since === undefined) changed = true;
    next.set(item.id, since ?? now);
  }
  return changed || next.size !== prev.size ? next : prev;
}
