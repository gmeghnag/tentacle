/**
 * ...and the bar actually paints it (feat/desktop-auto-accept D7): the same
 * indicator, the same slot, one suffix more. A frame diff, not armchair reading
 * (AGENTS §1).
 * Mutation: stop passing `desktopControl` to `autoAcceptHint` → the second frame
 * is the first one → red.
 */
import { describe, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import { createElement } from "react";
import { StatusBar } from "../src/components/StatusBar.tsx";

const frame = (desktopControl: boolean) => {
  const { lastFrame, unmount } = render(
    createElement(StatusBar, {
      columns: 100,
      cwd: "/work/project",
      tokens: null,
      contextTokens: null,
      contextWindow: 128_000,
      autoApprove: true,
      desktopControl,
    }),
  );
  const out = lastFrame() ?? "";
  unmount();
  return out;
};

describe("the right slot", () => {
  test("adds (+desktop) only when the daemon controls this Mac's desktop", () => {
    expect(frame(false)).toContain("auto-accept on");
    expect(frame(false)).not.toContain("(+desktop)");
    expect(frame(true)).toContain("auto-accept on (+desktop)");
  });
});
