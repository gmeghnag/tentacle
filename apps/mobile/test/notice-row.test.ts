/**
 * The notice row's RENDER half (docs/feat/mobile-harness-notices.md S1): the
 * screen decides a harness line's look (`notice-group.noticeLooks`) and this row
 * only maps it to a glyph, a colour and some padding. Host stubs are STRING
 * element types (`chart-view.test.ts`'s pattern: a function stub would be called
 * and its result dropped, and every assertion would pass on nothing).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SubagentFailure, subagentFailureResult, subagentReportNote } from "@tentacle/core";
import { Fragment, isValidElement } from "react";
import { historyRows } from "../src/transcript-history.ts";
import { TURN_FAILED_HEADLINE, apply, initialState as foldInitial } from "../src/transcript.ts";

interface Node {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  readonly children: Node[];
}

const walk = (element: unknown, out: Node[] = []): Node[] => {
  if (element === null || element === undefined || typeof element === "boolean") return out;
  if (Array.isArray(element)) {
    for (const child of element) walk(child, out);
    return out;
  }
  if (!isValidElement(element)) return out;
  const { type, props } = element as { type: unknown; props: Record<string, unknown> };
  if (type === Fragment) {
    walk(props.children, out);
    return out;
  }
  if (typeof type === "function") {
    walk((type as (p: Record<string, unknown>) => unknown)(props), out);
    return out;
  }
  const node: Node = { type, props, children: [] };
  out.push(node);
  walk(props.children, node.children);
  return out;
};

const all = (nodes: readonly Node[], type: string, out: Node[] = []): Node[] => {
  for (const node of nodes) {
    if (node.type === type) out.push(node);
    all(node.children, type, out);
  }
  return out;
};

/** Every string drawn under `nodes`, in order. */
const texts = (nodes: readonly Node[]): readonly string[] =>
  all(nodes, "Text").flatMap((node) => {
    const child = node.props.children;
    return typeof child === "string" ? [child] : [];
  });

/** The one `Text` whose payload is `content`, or undefined. */
const textNode = (nodes: readonly Node[], content: string): Node | undefined =>
  all(nodes, "Text").find((node) => node.props.children === content);

let transcript: typeof import("../src/screens/transcript/TranscriptRow.tsx");
let theme: typeof import("../src/theme.ts");
let group: typeof import("../src/notice-group.ts");

beforeAll(async () => {
  const { mock } = await import("bun:test");
  mock.module("react-native", () => ({
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    ActivityIndicator: "ActivityIndicator",
    Image: "Image",
    Modal: "Modal",
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    Switch: "Switch",
    Text: "Text",
    View: "View",
    LayoutAnimation: { configureNext: () => {}, create: () => ({}), Types: {}, Properties: {} },
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 0.5 },
    useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => false,
      addEventListener: () => ({ remove: () => {} }),
    },
    Animated: {
      View: "Animated.View",
      createAnimatedComponent: (c: unknown) => c,
      loop: () => ({ start: () => {}, stop: () => {} }),
      Text: "Animated.Text",
      Value: class {
        interpolate() {
          return this;
        }
        setValue() {}
      },
      timing: () => ({ start: () => {}, stop: () => {} }),
      spring: () => ({ start: () => {}, stop: () => {} }),
      parallel: () => ({ start: () => {}, stop: () => {} }),
    },
    Easing: { bezier: () => (t: number) => t },
    Share: { share: async () => ({}) },
  }));
  // The text seam (docs/feat/mobile-theme-beta.md) reads the app font from a
  // context; this walker calls components without React, so it is stubbed
  // to the same host strings `react-native`'s Text/TextInput are.
  mock.module("../src/ui/Text.tsx", () => ({ Text: "Text", TextInput: "TextInput" }));
  mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  }));
  mock.module("expo-symbols", () => ({ SymbolView: "SymbolView" }));
  mock.module("expo", () => ({
    requireNativeView: () => null,
    requireOptionalNativeModule: () => null,
  }));
  mock.module("expo-file-system", () => ({ File: class {}, Paths: { cache: "" } }));
  mock.module("expo-clipboard", () => ({ setStringAsync: async () => true }));
  mock.module("../src/haptics.ts", () => ({ playHaptic: () => {} }));
  mock.module("react-native-svg", () => ({
    default: "Svg",
    Svg: "Svg",
    Circle: "Circle",
    ClipPath: "ClipPath",
    Defs: "Defs",
    G: "G",
    Line: "Line",
    LinearGradient: "LinearGradient",
    Path: "Path",
    Rect: "Rect",
    Stop: "Stop",
    Text: "SvgText",
  }));
  transcript = await import("../src/screens/transcript/TranscriptRow.tsx");
  theme = await import("../src/theme.ts");
  group = await import("../src/notice-group.ts");
});

afterAll(async () => {
  const { mock } = await import("bun:test");
  mock.restore();
});

/** The row tree for one notice, with the look the screen would hand it. */
function draw(
  notice: Record<string, unknown>,
  look?: { joined: boolean },
  step?: { open: boolean; onToggle: () => void },
): readonly Node[] {
  const row = { kind: "notice", key: "r1", text: "a line", ...notice };
  return walk(
    transcript.TranscriptRow({
      row: row as never,
      palette: theme.lightPalette,
      onLink: () => {},
      thumbnails: {},
      ...(look === undefined ? {} : { look }),
      ...(step === undefined ? {} : { step }),
    } as never),
  );
}

describe("a harness line is left-aligned behind a glyph column", () => {
  test("an info line draws `○` in the secondary grey, its text beside it", () => {
    const nodes = draw({}, { joined: false });
    expect(textNode(nodes, "○")?.props.style).toEqual([
      theme.typography.footnote,
      { width: 12, textAlign: "center" },
      { color: theme.lightPalette.sec },
    ]);
    // Left-aligned, like the TUI: no `textAlign: "center"` on a harness line.
    expect(textNode(nodes, "a line")?.props.style).toEqual([
      theme.typography.footnote,
      { color: theme.lightPalette.sec },
    ]);
    // The row's own testID stays the contract the Maestro flows use.
    expect(nodes[0]?.props.testID).toBe("row-r1");
  });

  test("a warning SAYS «Warning · » in its visible text; amber is only a cue", () => {
    const nodes = draw({ text: "the reply was cut", level: "warn" }, { joined: false });
    expect(texts(nodes)).toEqual(["○", "Warning · the reply was cut"]);
    expect((textNode(nodes, "○")?.props.style as readonly unknown[])[2]).toEqual({
      color: theme.lightPalette.orange,
    });
    // The word is in the text now: no label hack that VoiceOver would hear twice.
    expect(
      textNode(nodes, "Warning · the reply was cut")?.props.accessibilityLabel,
    ).toBeUndefined();
  });

  test("every line keeps its `○`; a joined one only drops its top padding", () => {
    const joined = draw({ text: "second line" }, { joined: true });
    expect(texts(joined)).toEqual(["○", "second line"]);
    expect((joined[0]?.props.style as readonly unknown[])[1]).toEqual({ paddingTop: 0 });
    const alone = draw({ text: "second line" });
    expect(texts(alone)).toEqual(["○", "second line"]);
    expect((alone[0]?.props.style as readonly unknown[])[1]).toBeUndefined();
  });
});

describe("a long INFO line is two lines until tapped (D5)", () => {
  const five = "one\ntwo\nthree\nfour\nfive";

  test("closed: clamped to 2 and pressable; the tap is the cell's own toggle", () => {
    let taps = 0;
    const step = { open: false, onToggle: () => void taps++ };
    const nodes = draw({ text: five }, { joined: false }, step);
    expect(textNode(nodes, five)?.props.numberOfLines).toBe(2);
    const press = all(nodes, "Pressable")[0];
    expect(press?.props.accessibilityState).toEqual({ expanded: false });
    (press?.props.onPress as () => void)();
    expect(taps).toBe(1);
  });

  test("open: the whole text", () => {
    const nodes = draw({ text: five }, { joined: false }, { open: true, onToggle: () => {} });
    expect(textNode(nodes, five)?.props.numberOfLines).toBeUndefined();
    expect(all(nodes, "Pressable")[0]?.props.accessibilityState).toEqual({ expanded: true });
  });

  test("a warning is never clamped; a short info line is not a button", () => {
    const step = { open: false, onToggle: () => {} };
    const warned = draw({ text: five, level: "warn" }, { joined: false }, step);
    expect(textNode(warned, `Warning · ${five}`)?.props.numberOfLines).toBeUndefined();
    expect(all(warned, "Pressable")).toEqual([]);
    expect(all(draw({ text: "chat cleared" }, { joined: false }, step), "Pressable")).toEqual([]);
  });
});

/**
 * The whole drawn shape of a FAILED turn, folded and projected for real: the
 * WORD «Warning», the reason under `⎿`, and the line after it joined to it.
 */
describe("a failed turn is drawn as a warning, not an info footnote", () => {
  test("«Warning · The model returned an error» + `⎿ boom`; the lost line joins it", () => {
    let state = foldInitial;
    for (const event of [
      { type: "turn_started", turnId: "t1", own: true },
      { type: "turn_ended", turnId: "t1", outcome: "failed", message: "boom" },
      { type: "turn_started", turnId: "t2", own: false },
      { type: "turn_ended", turnId: "t2", outcome: "lost" },
    ]) {
      state = apply(state, event as never);
    }
    const looks = group.noticeLooks(state.rows);
    expect(state.rows.map((row) => looks.get(row.key))).toEqual([
      { joined: false },
      { joined: true },
    ]);
    const [failure, lost] = state.rows.map((row) =>
      texts(draw(row as unknown as Record<string, unknown>, looks.get(row.key))),
    );
    expect(failure).toEqual(["○", "Warning · The model returned an error", "⎿ boom"]);
    expect(lost?.[1]?.startsWith("Warning · ")).toBe(true);
  });
});

/**
 * A failed turn's own words (docs/fix/mobile-turn-error.md): the row draws the
 * notice's `detail` under its headline, ALWAYS (unlike `body`, which waits for a
 * tap), wrapping and never truncated — it is the answer to «why did that turn
 * fail?». Mutation: drop the `detail` branch from `NoticeRowView` → red; pass it
 * to `numberOfLines` → the truncation pin goes red.
 */
describe("a notice's detail hangs under its headline", () => {
  const failed = {
    kind: "notice",
    key: "k",
    text: TURN_FAILED_HEADLINE,
    level: "warn",
    detail: "model request failed with status 429: rate limited",
  } as const;

  test("drawn on its own `⎿` line, in full and never truncated", () => {
    const nodes = draw(failed as unknown as Record<string, unknown>);
    const detail = textNode(nodes, "⎿ model request failed with status 429: rate limited");
    expect(detail).toBeDefined();
    // No clamp: a warning is shown whole (D5 — the cap belongs to the fold's text,
    // not to the layout).
    expect(detail?.props.numberOfLines).toBeUndefined();
    expect(detail?.props.ellipsizeMode).toBeUndefined();
    // Under the headline, in that order.
    expect(texts(nodes)).toEqual([
      "○",
      `Warning · ${TURN_FAILED_HEADLINE}`,
      "⎿ model request failed with status 429: rate limited",
    ]);
  });

  test("a notice without a detail draws no `⎿` line", () => {
    expect(texts(draw({ text: "compaction cancelled" })).some((t) => t.startsWith("⎿ "))).toBe(
      false,
    );
  });
});

/**
 * A resumed sub-agent end carries BOTH a reason and the whole report
 * (docs/fix/job-end-parity.md, fix round 1): the reason hangs under the
 * headline, as it did live, and the report follows. Mutation: draw `body`
 * before `detail` in `NoticeRowView` → red.
 */
describe("a resumed sub-agent end draws the reason before the report", () => {
  test("headline, `⎿ why · what`, then the report", () => {
    const failure = new SubagentFailure("HTTP 500", { partialReport: "partial", toolUses: 2 });
    const { report } = subagentFailureResult(failure, 0);
    const note = subagentReportNote({
      agentId: "sa-1",
      callId: "c1",
      agentType: "general",
      description: "review the diff",
      stopReason: "error",
      report,
    } as never);
    const [row] = historyRows([note], () => "r1");
    expect(texts(draw(row as unknown as Record<string, unknown>))).toEqual([
      "○",
      "Warning · agent #1 failed",
      "⎿ HTTP 500 · review the diff",
      report,
    ]);
  });
});

/**
 * The wiring pin (`tool-rows-wiring.test.ts`'s pattern): `SessionScreen` imports
 * React Native, so what it hands the row is asserted as SOURCE. Mutation: drop
 * `layout.cells` from the projection, or the prop from `TranscriptRow` → red.
 */
describe("SessionScreen hands each notice its look", () => {
  const src = readFileSync(
    join(import.meta.dir, "..", "src", "screens", "SessionScreen.tsx"),
    "utf8",
  );

  test("the looks are memoised over the rows AND the visible cells", () => {
    // Derived by the store from the full rows (mobile-ui-fluidity-s4 decision 2),
    // and rebuilt into a Map by the screen.
    const store = readFileSync(join(import.meta.dir, "..", "src", "session-store.ts"), "utf8");
    // Both read the PROJECTED rows (job-rows-s3 D11), still exactly once.
    expect(store).toContain("looks: [...noticeLooks(projected, layout.cells)],");
    expect(src).toMatch(/useMemo\(\(\) => new Map\(rowsSlice\.looks\), \[rowsSlice\.looks\]\)/);
  });

  test("renderItem passes it to a notice row only", () => {
    const cell = readFileSync(join(import.meta.dir, "..", "src", "transcript-cell.ts"), "utf8");
    expect(cell).toContain('look: row.kind === "notice" ? env.looks.get(row.key) : undefined,');
  });

  test("`looks` is in extraData, so a block's head re-renders when a neighbour arrives", () => {
    expect(src).toMatch(/const cellEnv = useMemo<CellEnv>\([\s\S]{0,600}looks,[\s\S]{0,200}\[/);
    // `looks` is a DEPENDENCY of the memo, not merely a member of the object it
    // builds — a mutation that drops it from `[...]` leaves the row un-re-rendered.
    // Asserted as membership: a later switch appends its own entry
    // (`compactShell`, docs/feat/shell-intent-line.md §7), so its position is not
    // this test's business.
    const deps =
      /const cellEnv = useMemo<CellEnv>\(\s*\(\) => \(\{[\s\S]*?\}\s*\),\s*\[([\s\S]*?)\]/.exec(
        src,
      );
    const names = (deps?.[1] ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "");
    expect(names).toContain("looks");
  });
});
