/**
 * The axis lock (docs/fix/swipe-axis-lock.md): ONE shared rule for both screens —
 * a row's swipe and the list's scroll never run at the same time; the FIRST
 * claimant wins until the finger lifts. React-free (AGENTS §7); the components
 * only dispatch these events.
 *
 * Mutations that must turn these red: make the last claim win (drop the
 * `lock === "none"` guard → `row`+`listDrag` becomes `list`); make `fingerUp`
 * non-resetting; make `rowMayClaim`/`listMayScroll` ignore the lock.
 */
import { describe, expect, test } from "bun:test";
import {
  type AxisEvent,
  type AxisLock,
  axisReduce,
  listMayScroll,
  rowMayClaim,
} from "../src/axis-lock.ts";

const run = (events: readonly AxisEvent[]): AxisLock =>
  events.reduce<AxisLock>((lock, event) => axisReduce(lock, event), "none");

describe("axisReduce: the first claimant wins", () => {
  test("★ a row claim then the list's drag stays the row's", () => {
    // Mutation: last-wins → "list".
    expect(run([{ type: "rowClaim" }, { type: "listDrag" }])).toBe("row");
  });

  test("★ a list drag then a row claim stays the list's", () => {
    // Mutation: last-wins → "row".
    expect(run([{ type: "listDrag" }, { type: "rowClaim" }])).toBe("list");
  });

  test("either one alone takes the lock", () => {
    expect(run([{ type: "rowClaim" }])).toBe("row");
    expect(run([{ type: "listDrag" }])).toBe("list");
  });

  test("a repeated claim is the same lock (identity, so no re-render)", () => {
    const row = run([{ type: "rowClaim" }]);
    expect(axisReduce(row, { type: "rowClaim" })).toBe(row);
    const list = run([{ type: "listDrag" }]);
    expect(axisReduce(list, { type: "listDrag" })).toBe(list);
    expect(axisReduce("none", { type: "listDrag" })).toBe(axisReduce("none", { type: "listDrag" }));
  });

  test("fingerUp and touchStart both reset, and reset idempotently", () => {
    for (const reset of [{ type: "fingerUp" }, { type: "touchStart" }] as const) {
      expect(run([{ type: "rowClaim" }, reset])).toBe("none");
      expect(run([{ type: "listDrag" }, reset])).toBe("none");
      expect(axisReduce("none", reset)).toBe("none");
    }
  });
});

describe("who may do what", () => {
  test("rowMayClaim: only the list's lock refuses a row", () => {
    expect(rowMayClaim("none")).toBe(true);
    expect(rowMayClaim("row")).toBe(true);
    expect(rowMayClaim("list")).toBe(false);
  });

  test("listMayScroll: only the row's lock stops the list", () => {
    expect(listMayScroll("none")).toBe(true);
    expect(listMayScroll("row")).toBe(false);
    expect(listMayScroll("list")).toBe(true);
  });
});
