/**
 * `Row`'s opt-in `titleLines` (docs/fix/sessions-swipe-row-title.md): a caller
 * may cap its title; absent, the title still wraps (a truncated setting name is
 * a bug). Rendered through the mocked-host walker of `row-a11y.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { Fragment, createElement as h, isValidElement } from "react";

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

const hosts = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...hosts(node.children)]);

describe("Row titleLines", () => {
  let row: typeof import("../src/ui/Row.tsx");
  let theme: typeof import("../src/theme.ts");

  beforeAll(async () => {
    mock.module("react-native", () => ({
      ActivityIndicator: "ActivityIndicator",
      Image: "Image",
      Modal: "Modal",
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      Switch: "Switch",
      Text: "Text",
      TextInput: "TextInput",
      RefreshControl: "RefreshControl",
      View: "View",
      LayoutAnimation: { configureNext: () => {}, create: () => ({}), Types: {}, Properties: {} },
      StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 0.5 },
      useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
      AccessibilityInfo: {
        isReduceMotionEnabled: async () => false,
        addEventListener: () => ({ remove: () => {} }),
      },
    }));
    mock.module("../src/ui/Text.tsx", () => ({ Text: "Text", TextInput: "TextInput" }));
    mock.module("react-native-safe-area-context", () => ({
      useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    }));
    mock.module("expo-symbols", () => ({ SymbolView: "SymbolView" }));
    row = await import("../src/ui/Row.tsx");
    theme = await import("../src/theme.ts");
  });

  afterAll(() => {
    mock.restore();
  });

  /** The Text whose child is the title string. */
  const titleNode = (props: Record<string, unknown>): Node | undefined =>
    hosts(walk(h(row.Row, { palette: theme.lightPalette, title: "A long title", ...props }))).find(
      (n) => n.type === "Text" && n.props.children === "A long title",
    );

  test("titleLines: 1 caps the title at one line", () => {
    expect(titleNode({ titleLines: 1 })?.props.numberOfLines).toBe(1);
  });

  test("absent: the title is never capped (other Row users unchanged)", () => {
    const node = titleNode({});
    expect(node).toBeDefined();
    expect(node?.props.numberOfLines).toBeUndefined();
  });

  test("subtitleLines does not cap the title", () => {
    const node = titleNode({ subtitle: "sub", subtitleLines: 2 });
    expect(node).toBeDefined();
    expect(node?.props.numberOfLines).toBeUndefined();
  });
});
