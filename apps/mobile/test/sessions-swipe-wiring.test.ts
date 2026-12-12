/**
 * The swiped Sessions row keeps its title (docs/fix/sessions-swipe-row-title.md),
 * pinned from the source (the `.tsx` files are Flow-sourced, unimportable).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");
const swipeRow = readFileSync(join(SRC, "ui", "SwipeRow.tsx"), "utf8");
const screen = readFileSync(join(SRC, "screens", "SessionsScreen.tsx"), "utf8");

describe("sessions swipe wiring", () => {
  test("SwipeRow narrows the row (marginRight), it does not translate it", () => {
    expect(swipeRow).not.toContain("translateX");
    expect(swipeRow).toContain("marginRight");
  });
  test("SessionsScreen caps the title and hides the chevron on the open row", () => {
    expect(screen).toContain("titleLines={1}");
    expect(screen).toContain("swipeShowsChevron(");
    expect(screen).not.toMatch(/^\s*chevron\s*$/m);
  });
  test("the meta line can shrink and is addressable", () => {
    expect(screen).toContain("-line`");
    expect(screen).toMatch(
      /numberOfLines=\{1\} style=\{\[typography\.footnote[^\]]*\]\}|flexShrink: 1/,
    );
  });
});
