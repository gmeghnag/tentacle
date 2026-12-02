/**
 * When a memoized transcript cell may skip a redraw
 * (docs/fix/mobile-fan-jank-device.md): same data → skip, any drawn change →
 * redraw; the per-pass rebuilt cell/look objects compare by content.
 */
import { describe, expect, test } from "bun:test";
import type { StepCell, StepNodeCell } from "../src/tool-steps.ts";
import {
  type CellData,
  type CellEnv,
  cellDataOf,
  sameCellData,
  sameCellProps,
  sameLook,
  sameStepCell,
} from "../src/transcript-cell.ts";
import type { Row, ToolRow } from "../src/transcript-rows.ts";
import { speakButtonOf } from "../src/voice-view.ts";

const row = { kind: "assistant", key: "a1", text: "hi" };
const palette = { page: "#fff" };
const thumbs = { byId: new Map() };

function data(over: Partial<CellData> = {}): CellData {
  return {
    row,
    cell: { kind: "step", thought: null, thoughtFirst: false, thread: { up: false, down: true } },
    look: { glyph: null, joined: false },
    open: false,
    groupOpen: false,
    full: false,
    reduceMotion: false,
    compactShell: false,
    speak: undefined,
    child: null,
    voice: false,
    artifacts: true,
    palette,
    thumbnails: thumbs,
    diagramStyle: "native",
    chartLabels: "inside",
    ...over,
  };
}

describe("sameCellProps (the component's memo comparator)", () => {
  const actions = { current: {} };
  const props = (over: Partial<CellData> = {}, handle: unknown = actions) => ({
    ...data(over),
    actions: handle,
  });

  test("a stable handle and the same data skips the redraw", () => {
    expect(sameCellProps(props(), props())).toBe(true);
  });

  test("a streamed delta redraws the cell even though the handle is unchanged", () => {
    // The handle is ONE ref for the screen's life: if it were allowed to decide
    // alone, this row would freeze on its first delta (Review round 1, MEDIUM 1).
    expect(sameCellProps(props(), props({ row: { ...row, text: "hi there" } }))).toBe(false);
  });

  test("a fresh handle redraws even when the data is identical", () => {
    expect(sameCellProps(props(), props({}, { current: {} }))).toBe(false);
  });
});

describe("sameCellData", () => {
  test("a fresh layout pass (new cell/look objects, same content) skips", () => {
    expect(sameCellData(data(), data())).toBe(true);
  });

  test("every drawn field forces a redraw", () => {
    const changes: Partial<CellData>[] = [
      { row: { ...row, text: "hi there" } },
      {
        cell: {
          kind: "step",
          thought: "x",
          thoughtFirst: false,
          thread: { up: false, down: true },
        },
      },
      {
        cell: {
          kind: "step",
          thought: null,
          thoughtFirst: true,
          thread: { up: false, down: true },
        },
      },
      {
        cell: {
          kind: "step",
          thought: null,
          thoughtFirst: false,
          thread: { up: true, down: true },
        },
      },
      {
        cell: {
          kind: "step",
          thought: null,
          thoughtFirst: false,
          thread: { up: false, down: false },
        },
      },
      { cell: { kind: "thought", ms: 10, thread: { up: false, down: true } } },
      { cell: undefined },
      { look: { glyph: null, joined: true } },
      { look: undefined },
      { open: true },
      { full: true },
      { reduceMotion: true },
      { compactShell: true },
      { speak: "offered" },
      { child: "sub-1" },
      { voice: true },
      { artifacts: false },
      { palette: { page: "#000" } },
      { thumbnails: { byId: new Map() } },
      { diagramStyle: "sketch" },
      { chartLabels: "legend" },
    ];
    for (const change of changes) {
      expect({ change, same: sameCellData(data(), data(change)) }).toEqual({
        change,
        same: false,
      });
    }
  });

  test("a context cell compares its thread", () => {
    const a = { kind: "context", thread: { up: true, down: true } } as const;
    expect(sameStepCell(a, { kind: "context", thread: { up: true, down: true } })).toBe(true);
    expect(sameStepCell(a, { kind: "context", thread: { up: true, down: false } })).toBe(false);
    expect(sameStepCell(a, { kind: "thought", ms: undefined, thread: a.thread })).toBe(false);
  });

  test("a group's phase, a step's waiting flag and a thought's ms all redraw (D2/D4/D5)", () => {
    const current = {
      kind: "tool",
      key: "c1",
      id: "c1",
      name: "shell",
      label: "Bash",
      args: "{}",
      status: "running",
    } as ToolRow;
    const step: StepNodeCell = {
      kind: "step",
      thought: null,
      thoughtFirst: false,
      thread: { up: false, down: false },
    };
    const group = (phase: "tool" | "thinking" | null): StepCell => ({
      kind: "group",
      groupKey: "g",
      summary: "Ran 2 commands",
      phase,
      current,
      step,
    });
    expect(sameStepCell(group("tool"), group("tool"))).toBe(true);
    // The slot swapped in place: «the call» → «Thinking» is a redraw.
    expect(sameStepCell(group("tool"), group("thinking"))).toBe(false);
    expect(sameStepCell(group("tool"), group(null))).toBe(false);
    // The leading thought drawn under the header (review round 1, finding 3).
    const lead = (ms: number | undefined, up = false, down = true) => ({
      ...group("tool"),
      lead: { ms, thread: { up, down } },
    });
    expect(sameStepCell(lead(5), lead(5))).toBe(true);
    expect(sameStepCell(lead(5), lead(6))).toBe(false);
    expect(sameStepCell(lead(5), lead(5, true))).toBe(false);
    expect(sameStepCell(lead(5), lead(5, false, false))).toBe(false);
    // The waiting row (D5) and a group thought's duration (D4).
    expect(sameStepCell({ ...step, waiting: true }, { ...step })).toBe(false);
    expect(sameStepCell({ ...step, waiting: true }, { ...step, waiting: true })).toBe(true);
    const thought: StepCell = { kind: "groupThought", groupKey: "g", ms: 10, thread: step.thread };
    expect(sameStepCell(thought, { ...thought, ms: undefined })).toBe(false);
    expect(sameStepCell(thought, { ...thought })).toBe(true);
  });

  test("a thought cell compares its duration and thread", () => {
    const a = { kind: "thought", ms: 10, thread: { up: true, down: false } } as const;
    expect(sameStepCell(a, { ...a, thread: { up: true, down: false } })).toBe(true);
    expect(sameStepCell(a, { ...a, ms: undefined })).toBe(false);
    expect(sameStepCell({ kind: "hidden" }, { kind: "hidden" })).toBe(true);
    expect(sameStepCell(undefined, undefined)).toBe(true);
    expect(sameLook(undefined, { glyph: null, joined: false })).toBe(false);
  });
});

describe("cellDataOf (docs/feat/mobile-ui-fluidity-s4.md)", () => {
  const userRow: Row = { kind: "user", key: "u", text: "q", images: [] };
  const earlier: Row = { kind: "assistant", key: "a0", text: "answer", version: 6 };
  const toolRow: Row = {
    kind: "tool",
    key: "t1",
    id: "call-1",
    name: "agent",
    label: "Agent",
    args: "{}",
    status: "ok",
  };
  const noticeRow: Row = { kind: "notice", key: "n", text: "note" };
  const reply: Row = { kind: "assistant", key: "a1", text: "writing", version: 7 };
  const env = (over: Partial<CellEnv> = {}): CellEnv => ({
    palette: {} as CellEnv["palette"],
    thumbnails: {} as CellEnv["thumbnails"],
    diagramStyle: "native" as CellEnv["diagramStyle"],
    chartLabels: "inside" as CellEnv["chartLabels"],
    reduceMotion: true,
    compactShell: true,
    voice: true,
    readAloud: { kind: "idle", nextId: 1 },
    speakShown: true,
    artifacts: true,
    activity: {
      subagents: null,
      memory: { finished: [{ row: { id: "child-1", callId: "call-1" } as never, endedAt: 1 }] },
    },
    cells: new Map([["t1", { kind: "context", thread: { up: true, down: false } }]]),
    looks: new Map([
      ["n", { glyph: null, joined: true }],
      ["t1", { glyph: null, joined: false }],
    ]),
    openSteps: ["t1"],
    fullSteps: [],
    ...over,
  });

  test("the props are what the shell built: cell, look (notices only), open, full, child", () => {
    const e = env();
    expect(cellDataOf(toolRow, e, false)).toEqual({
      row: toolRow,
      cell: { kind: "context", thread: { up: true, down: false } },
      look: undefined,
      open: true,
      groupOpen: false,
      full: false,
      reduceMotion: true,
      compactShell: true,
      speak: undefined,
      child: "child-1",
      voice: true,
      artifacts: true,
      palette: e.palette,
      thumbnails: e.thumbnails,
      diagramStyle: e.diagramStyle,
      chartLabels: e.chartLabels,
    });
    expect(cellDataOf(noticeRow, e, false).look).toEqual({ glyph: null, joined: true });
    expect(cellDataOf(userRow, e, false).child).toBeNull();
    expect(cellDataOf(userRow, e, false).open).toBe(false);
  });

  test("groupOpen: the group's key in the open set opens its anchor AND its members", () => {
    const step = {
      kind: "step",
      thought: null,
      thoughtFirst: false,
      thread: { up: false, down: true },
    } as const;
    const cells = new Map<string, StepCell>([
      [
        "t1",
        {
          kind: "group",
          groupKey: "group:t1",
          summary: "Ran 2 commands",
          phase: null,
          current: toolRow,
          step,
        },
      ],
      ["t2", { kind: "member", groupKey: "group:t1", step }],
      [
        "r1",
        { kind: "groupThought", groupKey: "group:t1", ms: 3000, thread: { up: true, down: true } },
      ],
    ]);
    const open = env({ cells, openSteps: ["group:t1"] });
    expect(cellDataOf(toolRow, open, false).groupOpen).toBe(true);
    expect(cellDataOf({ ...toolRow, key: "t2" }, open, false).groupOpen).toBe(true);
    // A group's own thought row follows the same tap (D4).
    expect(
      cellDataOf({ kind: "reasoning", key: "r1", text: "hm", version: 1 } as Row, open, false)
        .groupOpen,
    ).toBe(true);
    expect(cellDataOf(toolRow, env({ cells, openSteps: ["t1"] }), false).groupOpen).toBe(false);
    expect(cellDataOf(userRow, open, false).groupOpen).toBe(false);
  });

  const speaking = (rowKey: string): CellEnv["readAloud"] => ({
    kind: "speaking",
    nextId: 2,
    id: 1,
    rowKey,
    index: 0,
    total: 1,
  });
  const states: [string, CellEnv["readAloud"]][] = [
    ["idle", { kind: "idle", nextId: 1 }],
    ["speaking the earlier row", speaking("a0")],
    ["speaking the live row", speaking("a1")],
    ["no voice state", undefined],
  ];
  const rows = [userRow, earlier, reply];

  for (const [name, readAloud] of states) {
    for (const running of [true, false]) {
      for (const speakShown of [true, false]) {
        test(`speaker = speakButtonOf over the full rows: ${name}, running=${running}, shown=${speakShown}`, () => {
          for (const row of rows) {
            const today = speakButtonOf(
              readAloud === undefined ? null : { readAloud },
              row,
              rows,
              running,
              { readAloudButton: speakShown },
            );
            const data = cellDataOf(row, env({ readAloud, speakShown }), running && row === reply);
            expect([row.key, data.speak]).toEqual([row.key, today]);
          }
        });
      }
    }
  }

  test("non-vacuity: the live row is not offered, the same row settled is", () => {
    expect(cellDataOf(reply, env(), true).speak).toBeUndefined();
    expect(cellDataOf(reply, env(), false).speak).toBe("offered");
  });
});
