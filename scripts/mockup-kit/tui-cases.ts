/**
 * The canonical TUI cases the kit is generated from AND calibrated against
 * (`sources.ts` renders them into kit-data.json; the gate test
 * `packages/tui/test/mockup-kit-calibration.test.tsx` renders the real Ink
 * components with the same inputs). One list, so the two cannot disagree.
 */
import { BLINK_HALF_MS } from "../../packages/tui/src/blink.ts";
import type { DisplayItem, ToolItem } from "../../packages/tui/src/state.ts";
import type { ShownItem, ToolGroupItem } from "../../packages/tui/src/tool-group-items.ts";

/** The TUI grid the kit's rows are rendered at (cells). */
export const TUI_WIDTH = 60;

const running: DisplayItem = {
  kind: "tool",
  id: "t1",
  name: "shell",
  args: '{"command":"bun test"}',
  status: "running",
};

const groupRead: ToolItem = {
  kind: "tool",
  id: "g1",
  name: "fs_read",
  args: '{"path":"package.json"}',
  status: "ok",
  resultText: "{}",
};
const groupShell: ToolItem = {
  kind: "tool",
  id: "g2",
  name: "shell",
  args: '{"command":"bun test"}',
  status: "error",
  resultText: "exit=1\nfail",
};

function groupOf(o: { open: boolean; expanded?: boolean }): ToolGroupItem {
  const current: ToolItem = o.open
    ? { ...groupShell, status: "running", resultText: "" }
    : groupShell;
  return {
    kind: "group",
    id: "group:g1",
    members: [groupRead, current],
    summary: "Ran 1 tool · 1 command · 1 error",
    open: o.open,
    current,
    doneNote: "",
    expanded: o.expanded === true,
    showBody: false, // open ⇒ the step is running; closed ⇒ no step
  };
}

/**
 * Canonical transcript items, rendered by the TUI's OWN `itemLines` (truecolor
 * SGR) per theme mode: the kit paints these rows (`K.tui.fromAnsi`), it never
 * redraws a row. `toolRunningOff` is the blink's off phase.
 */
export const TUI_ITEMS: Readonly<Record<string, { item: ShownItem; blinkPhase?: number }>> = {
  user: { item: { kind: "user", text: "Why does the build fail on CI?" } as DisplayItem },
  assistant: {
    item: {
      kind: "assistant",
      text: "The lockfile is stale: run `bun install` and commit it.",
    } as DisplayItem,
  },
  toolRunning: { item: running },
  toolRunningOff: { item: running, blinkPhase: BLINK_HALF_MS },
  toolOk: {
    item: {
      kind: "tool",
      id: "t2",
      name: "shell",
      args: '{"command":"ls"}',
      status: "ok",
      resultText: "README.md\npackage.json",
      durationMs: 1200,
    },
  },
  toolError: {
    item: {
      kind: "tool",
      id: "t3",
      name: "shell",
      args: '{"command":"bun run build"}',
      status: "error",
      resultText: "error: lockfile is out of date",
    },
  },
  // A run of calls as ONE row (docs/feat/tool-group.md): open (the current step),
  // closed (the summary), expanded (the `⌄` header; its calls follow as rows).
  groupOpen: { item: groupOf({ open: true }) },
  groupClosed: { item: groupOf({ open: false }) },
  groupExpanded: { item: groupOf({ open: false, expanded: true }) },
};

/** The rows `LineInput` draws (`inputRender`), for an empty box and a draft. */
export const TUI_INPUTS: Readonly<Record<string, { value: string; cursor: number }>> = {
  empty: { value: "", cursor: 0 },
  draft: { value: "fix the flaky test", cursor: 18 },
};

/** The thinking slot's elapsed samples (seconds) the kit carries. */
export const TUI_SLOT_SECONDS: readonly number[] = [0, 3, 65];
