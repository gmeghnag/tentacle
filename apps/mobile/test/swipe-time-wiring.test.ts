/**
 * Slice B's component halves (docs/fix/mobile-open-at-end.md): the rules are pure
 * and tested in `row-swipe.test.ts`; `SwipeTime.tsx` imports React Native, so its
 * WIRING is pinned as source (the `field-reveal.test.ts` / follow-wiring pattern).
 *
 * Mutations that must turn these red: drop the terminate spring-back; switch to
 * `onStartShouldSetPanResponder`; `useNativeDriver: false`; put the label inside
 * the row's flow (no `position: "absolute"`); give the component its own
 * `Date`/`Intl` instead of the injected label; stop wrapping `TranscriptRow`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const read = (...parts: string[]): string =>
  readFileSync(join(import.meta.dir, "..", "src", ...parts), "utf8");

describe("SwipeTime: the gesture is the pure module's, the wiring is safe", () => {
  const src = read("screens", "transcript", "SwipeTime.tsx");

  test("claims on MOVE only, through `claimsPan` — never on start", () => {
    expect(src).toMatch(/onMoveShouldSetPanResponder:[\s\S]{0,200}claimsPan\(/);
    expect(src).not.toContain("onStartShouldSetPanResponder");
  });

  test("the offset comes from `revealOffset`, and the row HOLDS the pan once claimed", () => {
    expect(src).toContain("revealOffset(g.dx)");
    // fix/swipe-axis-lock: the old YES existed because a scroll starting first
    // left a row stuck off-axis. The list can no longer scroll while the row
    // holds the lock, so a translation is not ours to hand back; a FORCED
    // termination still fires `onPanResponderTerminate` (settle + fingerUp).
    expect(src).toMatch(/onPanResponderTerminationRequest: \(\) => false/);
  });

  test("the claim is the lock's to grant, and a release records it (fix/swipe-axis-lock)", () => {
    expect(src).toMatch(/claimsPan\([^;]{0,160}rowMayClaim\(/);
    expect(src).toMatch(/[^A-Za-z]dispatch\(\{ type: "rowClaim" \}\)/);
    expect(src).toMatch(/[^A-Za-z]dispatch\(\{ type: "fingerUp" \}\)/);
    // Set on RELEASE only: a forced terminate must not claim it held.
    expect(src).toContain("`row-${row.key}-time-held`");
    expect(src).toMatch(/onPanResponderRelease: \(\) => \{[\s\S]{0,400}setHeld\(true\)/);
  });

  test("BOTH release and terminate spring back (a takeover must never leave a stuck row)", () => {
    expect(src).toMatch(/onPanResponderRelease: \(\) => \{[\s\S]{0,200}settle\(\)/);
    expect(src).toMatch(/onPanResponderTerminate: \(\) => \{[\s\S]{0,200}settle\(\)/);
    expect(src).toMatch(/Animated\.spring\([\s\S]{0,120}useNativeDriver: true/);
  });

  test("the label is ABSOLUTE, INSIDE the frame at its right edge, and fixed to REVEAL's width (Review round 1, HIGH 2)", () => {
    expect(src).toMatch(/position: "absolute"/);
    // `right: 0`, never `-REVEAL`: the cell is FULL WIDTH (styles.list has no
    // horizontal padding), so a label at `-REVEAL` sat OUTSIDE the row — the row
    // slid left to uncover an empty strip while the label itself was past the
    // ScrollView's edge and clipped. It sits in the strip the row gives up.
    expect(src).toMatch(/right: 0/);
    // Scoped to the styles: the doc comment above still NAMES the old geometry.
    expect(src).toMatch(/label: \{[\s\S]*?right: 0,/);
    expect(src).not.toMatch(/label: \{[\s\S]*?right: -REVEAL/);
    expect(src).toMatch(/width: REVEAL/);
    expect(src).toContain('pointerEvents="none"');
  });

  test("the row is OPAQUE and slides OVER the label (a transparent row would show it at rest)", () => {
    // The label is a sibling BEFORE the translating view, so it is underneath —
    // but only an opaque row hides it until the swipe gives it up.
    expect(src).toMatch(
      /Animated\.View\s+style=\{\[\{ backgroundColor: palette\.page \}, \{ transform: \[\{ translateX \}\] \}\]\}/,
    );
  });

  test("no clock here: the label is a prop (the caller computes it)", () => {
    expect(src).not.toMatch(/new Date\(/);
    expect(src).not.toMatch(/Intl\.DateTimeFormat/);
    expect(src).not.toContain("Date.now()");
    expect(src).toMatch(/readonly label: string \| null;/);
  });
});

/** Every `.tsx` under `src` with a sideways `<ScrollView>` / `<FlatList>` of its own. */
function sidewaysScrollers(): string[] {
  const root = join(import.meta.dir, "..", "src");
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx"))
    .filter((file) => {
      const tree = ts.createSourceFile(
        file,
        readFileSync(join(root, file), "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      const visit = (node: ts.Node): boolean =>
        ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
          ["ScrollView", "FlatList"].includes(node.tagName.getText()) &&
          node.attributes.properties.some(
            (a) => ts.isJsxAttribute(a) && a.name.getText() === "horizontal",
          )) ||
        (ts.forEachChild(node, visit) ?? false);
      return visit(tree);
    })
    .sort();
}

describe("a sideways block owns the pan (docs/fix/mobile-hscroll-vs-time-swipe.md)", () => {
  const src = read("screens", "transcript", "SwipeTime.tsx");

  test("`claimsPan` reads the block's report", () => {
    expect(src).toMatch(/claimsPan\([\s\S]{0,240}blockOwns\.current,/);
    expect(src).toMatch(/blockOwns\.current \|\|= owns/);
  });

  test("a new FIRST finger resets the report in the capture phase", () => {
    expect(src).toMatch(
      /onTouchStartCapture=[\s\S]{0,200}touches\.length <= 1[\s\S]{0,80}blockOwns\.current = false/,
    );
  });

  test("the provider wraps the row's children", () => {
    expect(src).toMatch(
      /<HScrollOwnership\.Provider value=\{report\}>\s*\{children\}\s*<\/HScrollOwnership\.Provider>/,
    );
  });

  test("`HScrollBlock` reports `canScrollOn` at touch start", () => {
    const block = read("ui", "HScrollBlock.tsx");
    expect(block).toMatch(/onTouchStart=[\s\S]{0,120}report\(canScrollOn\(metrics\.current\)\)/);
  });

  test("every sideways scroller is `HScrollBlock` (the composer is not in a row)", () => {
    expect(sidewaysScrollers()).toEqual([
      join("screens", "compose", "ComposeBar.tsx"),
      join("ui", "HScrollBlock.tsx"),
    ]);
  });
});

describe("no `Pressable` ANCESTOR of a sideways block (it would stop the native scroll)", () => {
  test("a message's copy press is handed DOWN to the block's content", () => {
    const row = read("screens", "transcript", "TranscriptRow.tsx");
    expect(row).toContain("<HScrollPress.Provider value={press}>");
    const block = read("ui", "HScrollBlock.tsx");
    expect(block).toMatch(/<Pressable \{\.\.\.press\} accessible=\{false\}/);
  });

  test("`FileBody`'s tap targets sit beside and INSIDE its scroller, never around it", () => {
    const body = read("ui", "FileBody.tsx");
    expect(body).toMatch(/return \(\s*<View\s+testID=\{`diff-\$\{callId\}`\}/);
    expect(body).toMatch(/<HScrollBlock[^>]*>\s*<Pressable \{\.\.\.tap\}/);
    expect(body.match(/<Pressable \{\.\.\.tap\}/g)).toHaveLength(3);
  });
});

describe("SessionScreen renders one row per cell, wrapped in SwipeTime", () => {
  const src = read("screens", "SessionScreen.tsx");

  test("`renderItem` wraps TranscriptRow in SwipeTime with the row's own time", () => {
    // Drawn by the memoized cell (docs/fix/mobile-fan-jank-device.md).
    const cell = read("screens", "transcript", "TranscriptCell.tsx");
    expect(src).toMatch(/<TranscriptCell \{\.\.\.cellDataOf\(item, cellEnv, false\)\}/);
    expect(cell).toMatch(/<SwipeTime[\s\S]{0,200}label=\{rowTimeLabel\(row\)\}/);
    expect(cell).toMatch(/<SwipeTime[\s\S]*<TranscriptRow[\s\S]*<\/SwipeTime>/);
  });

  test("the screen formats no time of its own (it asks the pure module)", () => {
    expect(src).not.toMatch(/toLocaleTimeString/);
    expect(src).not.toMatch(/hour: "2-digit"/);
  });

  test("the label is computed by the pure module, not inline", () => {
    expect(src).toContain('import { rowTimeLabel } from "../row-swipe.ts";');
  });
});
