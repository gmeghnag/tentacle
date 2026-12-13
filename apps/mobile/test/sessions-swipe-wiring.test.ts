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
const sessionScreen = readFileSync(join(SRC, "screens", "SessionScreen.tsx"), "utf8");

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

describe("the actions keep the row's top hairline (fix/swipe-axis-lock, finding 1)", () => {
  test("SwipeRow takes `first` and draws the hairline over the actions when it is not first", () => {
    expect(swipeRow).toContain("readonly first?: boolean;");
    expect(swipeRow).toMatch(/first \? null :/);
    expect(swipeRow).toMatch(/position: "absolute",\s*top: 0/);
    expect(swipeRow).toMatch(/height: StyleSheet\.hairlineWidth/);
    // The row sits on the grouped band (`ground`), so the hairline is `sep`.
    expect(swipeRow).toContain("backgroundColor: palette.sep");
  });
  test("SessionsScreen passes its own `first` (no hairline after a band's title)", () => {
    expect(screen).toMatch(/<SwipeRow[\s\S]{0,500}first=\{first\}/);
  });
});

describe("a swipe and a scroll never run together (fix/swipe-axis-lock, finding 2)", () => {
  test("the row holds the pan once claimed, and consults the lock before claiming", () => {
    expect(swipeRow).toMatch(/onPanResponderTerminationRequest: \(\) => false/);
    expect(swipeRow).toMatch(/swipeClaims\([^;]{0,120}rowMayClaim\(/);
    expect(swipeRow).toMatch(/dispatch\(\{ type: "rowClaim" \}\)/);
    expect(swipeRow).toMatch(/dispatch\(\{ type: "fingerUp" \}\)/);
  });
  test("the Sessions list is switched off while a row holds the lock", () => {
    expect(screen).toContain("scrollEnabled={listMayScroll(");
    expect(screen).toMatch(/<AxisLockContext\.Provider/);
  });
  test("a finger-driven scroll locks the list; its end (or a new first touch) frees it", () => {
    expect(screen).toMatch(/onScrollBeginDrag=\{[\s\S]{0,160}listDrag/);
    expect(screen).toMatch(/onScrollEndDrag=\{[\s\S]{0,160}fingerUp/);
    expect(screen).toMatch(/onTouchStart=\{[\s\S]{0,200}touchStart/);
  });
  test("the transcript's list is gated by the SAME lock, next to the scene3d one", () => {
    expect(sessionScreen).toMatch(/scrollEnabled=\{listScrollEnabled\([^}]*listMayScroll\(/);
    expect(sessionScreen).toMatch(/<AxisLockContext\.Provider/);
    expect(sessionScreen).toMatch(/[^A-Za-z]dispatch\(\{ type: "listDrag" \}\)/);
    expect(sessionScreen).toMatch(/[^A-Za-z]dispatch\(\{ type: "fingerUp" \}\)/);
    expect(sessionScreen).toMatch(/onTouchStart=\{[\s\S]{0,420}touchStart/);
  });
});

describe("an open row closes on a REAL scroll only (fix/swipe-axis-lock, F14)", () => {
  test("the begin-drag dismiss is gone; the scroll OFFSET is what decides", () => {
    expect(screen).not.toContain("onScrollBeginDrag={dismissSwipe}");
    expect(screen).toMatch(/type: "scrolled"/);
    expect(screen).toMatch(/contentOffset\.y/);
  });
});
