/**
 * docs/feat/browser-asks-simplify.md R2-3 (S9): the page gate's non-site job, being
 * THE one way to the desktop helper with a compile-time op table, is the door's.
 */
import { describe, expect, test } from "bun:test";
import { OP_CLASS, createHelperDoor } from "../src/desktop-helper-door.ts";
import { DESKTOP_HELPER_OPS, type DesktopHelperOp } from "../src/desktop-wire.ts";

describe("the helper door", () => {
  // A new helper op does not compile until OP_CLASS says what it is; `page` is gone.
  test("every helper op has a class, and `page` is none of them", () => {
    expect(Object.keys(OP_CLASS).sort()).toEqual([...DESKTOP_HELPER_OPS].sort());
    expect(DESKTOP_HELPER_OPS as readonly string[]).not.toContain("page");
    expect(new Set(Object.values(OP_CLASS))).toEqual(new Set(["list", "look", "act", "plain"]));
  });

  // Mutation: let `plain` send a window op → a look or an act goes round the door → red.
  test("a look or an act names its window; plain refuses a window op", async () => {
    const sent: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
    const door = createHelperDoor(async (op, args) => {
      sent.push({ op, args });
      return op === "windows" ? { windows: [], displays: [] } : {};
    });
    await door.look("shot", "w1", { maxEdge: 10 });
    await door.act("input", "w1", { token: "t" });
    await door.look("stream_start", "w1", { token: "t" });
    await door.plain("probe", {});
    expect(sent).toEqual([
      { op: "shot", args: { maxEdge: 10, window: "w1" } },
      { op: "input", args: { token: "t", window: "w1" } },
      { op: "stream_start", args: { token: "t" } },
      { op: "probe", args: {} },
    ]);
    await expect(door.plain("shot" as never, {})).rejects.toThrow("does not pass the door");
    expect(await door.windows()).toEqual([]);
  });
});
