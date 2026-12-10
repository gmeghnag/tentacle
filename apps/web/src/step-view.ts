import { thinkingLabel } from "../../mobile/src/thinking-motion.ts";
/**
 * The web transcript as the phone's step rail (docs/feat/web-v2-rail.md), pure.
 * It renders the phone's OWN projection (`stepLayout`, `groupCellView`,
 * `stepRowView`, `thoughtRowView`), never a re-derivation. Reasoning TEXT is never
 * passed on: `stepRowView` gets `null`, a thought carries only its duration
 * (docs/fix/web-hide-reasoning.md).
 */
import {
  type StepRowView,
  type ThreadPos,
  groupCellView,
  groupThoughtCellView,
  isOpen,
  stepLayout,
  stepRowView,
  thoughtRowView,
} from "../../mobile/src/tool-steps.ts";
import { toolSummary } from "../../mobile/src/tool-summary.ts";
import type { ContextRow, Row, ToolRow } from "../../mobile/src/transcript-rows.ts";

type Thought = ReturnType<typeof thoughtRowView>;

export type RailItem =
  /** A row the rail does not own (user, assistant, notice, a block). */
  | { readonly kind: "row"; readonly row: Row }
  | {
      readonly kind: "groupHeader";
      readonly key: string;
      readonly groupKey: string;
      readonly text: string;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "step";
      readonly key: string;
      readonly row: ToolRow;
      readonly view: StepRowView;
      readonly thread: ThreadPos;
      readonly open: boolean;
      /** The status in WORDS (never colour alone): the trailing, else «running» / «queued», else «». */
      readonly word: string;
      /** The body when the view carries a file (the phone's `FileBody` is not ported): the plain result. */
      readonly fileFallback: string | null;
    }
  | {
      readonly kind: "thought";
      readonly key: string;
      readonly label: string;
      readonly a11yLabel: string;
      readonly thread: ThreadPos;
    }
  | {
      readonly kind: "context";
      readonly key: string;
      readonly row: ContextRow;
      readonly thread: ThreadPos;
    };

export interface Rail {
  readonly items: readonly RailItem[];
  /** The live «Thinking» footer, or null. */
  readonly tail: { readonly up: boolean; readonly since: number | undefined } | null;
}

export interface RailOptions {
  readonly rows: readonly Row[];
  readonly running: boolean;
  readonly isBlock: (row: ToolRow) => boolean;
  /** Open group ids (`groupKey`s). */
  readonly openGroups: readonly string[];
  /** Open step bodies (row keys). */
  readonly openSteps: readonly string[];
  readonly askedCallId?: string | undefined;
}

const thoughtLabel = (v: Thought): string =>
  v.subtitle === "" ? "Thought" : `Thought ${v.subtitle}`;

/** A live step has no trailing until it ends: say «running» / «queued» (a clock may follow). */
function statusWord(v: StepRowView): string {
  if (v.trailing !== "") return v.trailing;
  return v.dot === "running" ? "running" : v.dot === "queued" ? "queued" : "";
}

export function railItems(o: RailOptions): Rail {
  const layout = stepLayout(o.rows, o.running, o.isBlock, o.askedCallId);
  const items: RailItem[] = [];
  const stepItem = (row: ToolRow, thread: ThreadPos, waiting: boolean, key = row.key): RailItem => {
    const view = stepRowView(row, null, true, false, false, waiting);
    return {
      kind: "step",
      key,
      row,
      view,
      thread,
      open: isOpen(o.openSteps, row.key),
      word: statusWord(view),
      fileFallback: view.file === undefined ? null : toolSummary(row).output,
    };
  };
  const thoughtItem = (key: string, v: Thought, thread: ThreadPos): RailItem => ({
    kind: "thought",
    key,
    label: thoughtLabel(v),
    a11yLabel: v.a11yLabel,
    thread,
  });
  const waiting = (row: ToolRow): boolean =>
    o.askedCallId !== undefined && row.id === o.askedCallId;
  for (const row of o.rows) {
    const cell = layout.cells.get(row.key);
    if (cell === undefined) {
      items.push({ kind: "row", row });
      continue;
    }
    switch (cell.kind) {
      case "hidden":
        break;
      case "step":
        if (row.kind === "tool") items.push(stepItem(row, cell.thread, cell.waiting === true));
        break;
      case "group": {
        const open = isOpen(o.openGroups, cell.groupKey);
        const v = groupCellView(cell, open);
        if (v.header !== null) {
          items.push({
            kind: "groupHeader",
            key: `${row.key}:head`,
            groupKey: cell.groupKey,
            text: v.header.text,
            expanded: v.header.expanded,
          });
        }
        if (v.lead !== null) {
          items.push(thoughtItem(`${row.key}:lead`, v.lead.view, v.lead.thread));
        }
        if (v.live !== null) {
          items.push(stepItem(v.live, cell.step.thread, waiting(v.live), `${v.live.key}:live`));
        }
        if (v.step !== null && row.kind === "tool") {
          items.push(stepItem(row, v.step.thread, v.step.waiting === true));
        }
        break;
      }
      case "member": {
        const v = groupCellView(cell, isOpen(o.openGroups, cell.groupKey));
        if (v.step !== null && row.kind === "tool") {
          items.push(stepItem(row, v.step.thread, v.step.waiting === true));
        }
        break;
      }
      case "groupThought": {
        const v = groupThoughtCellView(cell, isOpen(o.openGroups, cell.groupKey));
        if (v !== null) items.push(thoughtItem(row.key, v, cell.thread));
        break;
      }
      case "thought":
        items.push(thoughtItem(row.key, thoughtRowView(cell), cell.thread));
        break;
      case "context":
        if (row.kind === "context") {
          items.push({ kind: "context", key: row.key, row, thread: cell.thread });
        }
        break;
    }
  }
  const t = layout.tail;
  return { items, tail: t === null ? null : { up: t.up, since: t.since } };
}

/** The live row's words: «Thinking» and a steady-width clock (empty when no start is known). */
export function thinkingView(
  since: number | undefined,
  now: number,
): { readonly word: string; readonly seconds: string } {
  if (since === undefined) return { word: thinkingLabel(0).word, seconds: "" };
  return thinkingLabel(Math.max(0, now - since));
}
