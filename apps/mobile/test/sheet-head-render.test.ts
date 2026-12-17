/**
 * The sheet's header band (docs/feat/mobile-tool-toggles.md OD8/OD9), RENDERED:
 * no renderer, the `.tsx` components are called and the elements walked
 * (`commands-sheet.test.ts`'s pattern). The permission sheet calls hooks, so
 * React 19's dispatcher slot is stubbed for the length of one call only.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as React from "react";
import { Fragment, createElement as h, isValidElement } from "react";

interface Node {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  readonly children: Node[];
}

const walk = (element: unknown, out: Node[] = []): Node[] => {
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

const find = (nodes: readonly Node[], match: (node: Node) => boolean): Node | undefined => {
  for (const node of nodes) {
    if (match(node)) return node;
    const inner = find(node.children, match);
    if (inner !== undefined) return inner;
  }
  return undefined;
};

/** A `style` prop (value, array, nested, pressable function) as one flat object. */
const flat = (style: unknown): Record<string, unknown> => {
  if (typeof style === "function") return flat(style({ pressed: false }));
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flat));
  return typeof style === "object" && style !== null ? (style as Record<string, unknown>) : {};
};

const byId = (nodes: readonly Node[], id: string) =>
  find(nodes, (node) => node.props.testID === id);

const textOf = (nodes: readonly Node[], text: string) =>
  find(nodes, (node) => node.type === "Text" && node.props.children === text);

let sheetModule: typeof import("../src/ui/Sheet.tsx");
let permission: typeof import("../src/screens/PermissionSheet.tsx");
let theme: typeof import("../src/theme.ts");
let toolsSheet: typeof import("../src/screens/ToolsSheet.tsx");
let view: typeof import("../src/tools-view.ts");

beforeAll(async () => {
  const { mock } = await import("bun:test");
  // Serially (bare `bun test`) the registry is shared, and a linked module keeps
  // the export names of the first mock: evict it, so `Keyboard` can exist.
  delete require.cache[Bun.resolveSync("react-native", import.meta.dir)];
  mock.module("react-native", () => ({
    ActivityIndicator: "ActivityIndicator",
    Image: "Image",
    Keyboard: { addListener: () => ({ remove: () => {} }) },
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    Switch: "Switch",
    Text: "Text",
    TextInput: "TextInput",
    View: "View",
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 0.5 },
    useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
  }));
  mock.module("../src/ui/Text.tsx", () => ({ Text: "Text", TextInput: "TextInput" }));
  mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  }));
  mock.module("expo-symbols", () => ({ SymbolView: "SymbolView" }));
  sheetModule = await import("../src/ui/Sheet.tsx");
  permission = await import("../src/screens/PermissionSheet.tsx");
  theme = await import("../src/theme.ts");
  toolsSheet = await import("../src/screens/ToolsSheet.tsx");
  view = await import("../src/tools-view.ts");
});

afterAll(async () => {
  const { mock } = await import("bun:test");
  mock.restore();
});

const SLOT = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";

/** `work` with the three hooks the permission sheet uses answered by plain values. */
function withHooks<T>(work: () => T): T {
  const internals = (React as unknown as Record<string, { H: unknown }>)[SLOT];
  if (internals === undefined) throw new Error("no React hook dispatcher slot");
  const before = internals.H;
  internals.H = {
    useState: (initial: unknown) => [initial, () => {}],
    useRef: (initial: unknown) => ({ current: initial }),
    useEffect: () => {},
    useContext: (context: { _currentValue?: unknown }) => context._currentValue,
  };
  try {
    return work();
  } finally {
    internals.H = before;
  }
}

const drawSheet = (extra: Record<string, unknown> = {}): Node[] =>
  walk(
    sheetModule.Sheet({
      palette: theme.lightPalette,
      title: "Tools",
      subtitle: "What this session offers",
      testID: "tools-sheet",
      closeTestID: "tools-close",
      onClose: () => {},
      scroll: true,
      native: true,
      children: h("Child" as never),
      ...extra,
    }),
  );

describe("the Tools sheet draws the view-model's rows (OD2, OD10)", () => {
  const calls: unknown[] = [];
  const draw = (segment: "skill" | "tool", open: readonly string[] = []): Node[] => {
    calls.length = 0;
    const facts = {
      phase: "open",
      link: "up",
      computerName: "Mac",
      mcp: { state: "ready", value: { servers: [] } },
      skills: {
        state: "ready",
        value: {
          slash: [],
          problems: [],
          moreProblems: 0,
          skills: [
            {
              name: "x",
              description: "A very long description",
              scope: "project",
              user: true,
              model: true,
              location: "/x/SKILL.md",
            },
          ],
        },
      },
      builtins: {
        state: "ready",
        value: { tools: [{ name: "bash", group: "shell", tokens: 600 }] },
      },
      capabilities: {
        phase: "on",
        state: { disabledMcp: [], disabledSkills: [], disabledTools: ["bash"] },
        changedBy: {},
        error: null,
      },
    };
    return walk(
      toolsSheet.ToolsSheet({
        palette: theme.lightPalette,
        view: view.toolsView(facts as never, { segment, query: "", open: new Set(open) }),
        onSwitch: (...args) => calls.push(["switch", ...args]),
        onSegment: () => {},
        onQuery: () => {},
        onToggle: (...args) => calls.push(["toggle", ...args]),
        onRefresh: () => {},
        onClose: () => {},
      }),
    );
  };
  const press = (nodes: readonly Node[], id: string, prop: string, ...args: unknown[]) => {
    const handler = byId(nodes, id)?.props[prop];
    expect(typeof handler).toBe("function");
    (handler as (...a: unknown[]) => void)(...args);
  };

  test("a skill's subtitle is one line, its row expands it, the detail is the description", () => {
    const closed = draw("skill");
    const row = byId(closed, "tools-skill:x");
    const line = textOf(row?.children ?? [], "A very long description");
    expect(line?.props.numberOfLines).toBe(1);
    expect(byId(closed, "tools-skill:x-detail")).toBeUndefined();
    press(closed, "tools-skill:x", "onPress");
    expect(calls).toEqual([["toggle", "skill:x", true]]);
    const open = draw("skill", ["skill:x"]);
    const detail = byId(open, "tools-skill:x-detail");
    expect(textOf(detail?.children ?? [], "A very long description")).toBeDefined();
    press(open, "tools-skill:x", "onPress");
    expect(calls).toEqual([["toggle", "skill:x", false]]);
  });

  test("a built-in row shows its cost, and its switch sends the group", () => {
    const nodes = draw("tool");
    expect(textOf(byId(nodes, "tools-tool:shell")?.children ?? [], "~600")).toBeDefined();
    press(nodes, "tools-tool:shell-switch", "onValueChange", true);
    expect(calls).toEqual([["switch", "tool", "shell", true]]);
    expect(byId(nodes, "tools-segment-tool")).toBeDefined();
  });
});

describe("a titled sheet's head is a band on the other ground (OD8)", () => {
  for (const scroll of [true, false]) {
    test(`${scroll ? "scroll" : "flat"}: a 56 pt band on \`sheet\`, over the \`bg\` ground`, () => {
      const palette = theme.lightPalette;
      const nodes = drawSheet({ scroll });
      const band = byId(nodes, "tools-sheet-band");
      expect(band).toBeDefined();
      expect(flat(band?.props.style).backgroundColor).toBe(palette.sheet);
      expect(flat(band?.props.style).height).toBe(56);
      expect(flat(band?.props.style).paddingTop).toBe(12);
    });
  }

  test("dark: the band is the dark `sheet`", () => {
    const palette = theme.darkPalette;
    const band = byId(drawSheet({ palette }), "tools-sheet-band");
    expect(flat(band?.props.style).backgroundColor).toBe(palette.sheet);
  });

  test("the title is a one-line centred headline, the subtitle a footnote", () => {
    const nodes = drawSheet();
    const title = textOf(nodes, "Tools");
    const style = flat(title?.props.style);
    expect(style.fontSize).toBe(theme.typography.headline.fontSize);
    expect(style.fontWeight).toBe(theme.typography.headline.fontWeight);
    expect(style.textAlign).toBe("center");
    expect(title?.props.numberOfLines).toBe(1);
    expect(title?.props.maxFontSizeMultiplier).toBe(theme.DENSE_FONT_SCALE);
    const sub = textOf(nodes, "What this session offers");
    expect(flat(sub?.props.style).fontSize).toBe(theme.typography.footnote.fontSize);
    // Under the band, never inside it.
    expect(
      textOf(byId(nodes, "tools-sheet-band")?.children ?? [], "What this session offers"),
    ).toBeUndefined();
  });

  test("the × keeps its testID and is a 44×44 target with no hitSlop", () => {
    const close = byId(drawSheet(), "tools-close");
    const style = flat(close?.props.style);
    expect([style.width, style.height]).toEqual([44, 44]);
    expect(close?.props.hitSlop).toBeUndefined();
  });

  test("a hairline `sepSheet` closes the band", () => {
    const line = byId(drawSheet(), "tools-sheet-hairline");
    expect(flat(line?.props.style).backgroundColor).toBe(theme.lightPalette.sepSheet);
    expect(flat(line?.props.style).height).toBe(0.5);
  });

  test("`floating` and untitled sheets keep today's head", () => {
    const floating = drawSheet({ floating: true, scroll: false });
    expect(byId(floating, "tools-sheet-band")).toBeUndefined();
    expect(flat(textOf(floating, "Tools")?.props.style).fontSize).toBe(
      theme.typography.title2.fontSize,
    );
    const untitled = drawSheet({ title: undefined });
    expect(byId(untitled, "tools-sheet-band")).toBeUndefined();
  });
});

describe("the permission sheet's origin row is its header (OD9)", () => {
  const draw = (): Node[] => {
    const sheet = {
      autoAccept: null,
      autoAccepted: null,
      queued: 0,
      answer: () => {},
    };
    const state = {
      kind: "asking",
      armed: true,
      replyOpen: false,
      replyText: "",
      options: { options: [], undrawn: 0 },
      alsoAsked: [],
      request: { kind: "tool", title: "Run a command", detail: "ls" },
      // A sub-agent asks: its line is always shown (docs/feat/ask-asker-line.md).
      origin: { kind: "subagent", type: "explore", task: "find callers" },
    };
    return withHooks(() =>
      walk(
        permission.PermissionSheetView({
          sheet: sheet as never,
          state: state as never,
          palette: theme.lightPalette,
          detent: 1,
          othersExist: false,
        }),
      ),
    );
  };

  test("the asker line sits in a `bg` band on the `sheet` ground, in words", () => {
    const nodes = draw();
    const band = byId(nodes, "perm-band");
    expect(band).toBeDefined();
    expect(flat(band?.props.style).backgroundColor).toBe(theme.lightPalette.bg);
    expect(flat(band?.props.style).height).toBe(56);
    expect(textOf(band?.children ?? [], "Asked by: sub-agent explore")).toBeDefined();
    expect(flat(byId(nodes, "perm-sheet")?.props.style).backgroundColor).toBe(
      theme.lightPalette.sheet,
    );
  });

  test("the band is the only origin row, and there is no × or icon", () => {
    const nodes = draw();
    const all = (list: readonly Node[]): Node[] =>
      list.flatMap((node) => [node, ...all(node.children)]);
    // No glyph carries the asker any more: the words are the line.
    expect(
      all(nodes).filter(
        (node) =>
          node.props.name === "arrow.triangle.branch" ||
          node.props.name === "point.topleft.down.to.point.bottomright.curvepath",
      ),
    ).toHaveLength(0);
    expect(all(nodes).filter((node) => node.props.name === "xmark")).toHaveLength(0);
    expect(find(nodes, (node) => node.props.accessibilityLabel === "Close")).toBeUndefined();
  });

  test("a lone main agent draws no band at all", () => {
    const state = {
      kind: "asking",
      armed: true,
      replyOpen: false,
      replyText: "",
      options: { options: [], undrawn: 0 },
      alsoAsked: [],
      request: { kind: "tool", title: "Run a command", detail: "ls" },
      origin: { kind: "main" },
    };
    const nodes = withHooks(() =>
      walk(
        permission.PermissionSheetView({
          sheet: { autoAccept: null, autoAccepted: null, queued: 0, answer: () => {} } as never,
          state: state as never,
          palette: theme.lightPalette,
          detent: 1,
          othersExist: false,
        }),
      ),
    );
    expect(byId(nodes, "perm-band")).toBeUndefined();
    expect(find(nodes, (node) => node.props.children === "Asked by: main agent")).toBeUndefined();
  });
});

describe("the permission sheet draws the ask's own switch (browser-ask-switch D2)", () => {
  const BROWSER_CAPS = {
    disabledMcp: [],
    disabledSkills: [],
    disabledTools: [],
    browser: { enabled: true, actions: "auto", secrets: "masked" },
  };
  const draw = (kind: "tool" | "browser_action"): Node[] => {
    const sheet = {
      autoAccept: { shared: () => true, current: () => false, set: () => Promise.resolve() },
      browserAuto: {
        caps: BROWSER_CAPS,
        phase: "on",
        error: null,
        set: () => Promise.resolve(),
      },
      autoAccepted: null,
      queued: 0,
      answer: () => {},
    };
    const state = {
      kind: "asking",
      armed: true,
      replyOpen: false,
      replyText: "",
      options: { options: [], undrawn: 0 },
      alsoAsked: [],
      request: {
        kind,
        tool: kind === "browser_action" ? "browser_click" : "shell",
        title: "Read a page",
        detail: "example.com",
      },
      origin: { kind: "main" },
    };
    return withHooks(() =>
      walk(
        permission.PermissionSheetView({
          sheet: sheet as never,
          state: state as never,
          palette: theme.lightPalette,
          detent: 1,
          othersExist: false,
        }),
      ),
    );
  };

  test("a browser ask: the browser switch, never the generic one", () => {
    const nodes = draw("browser_action");
    expect(byId(nodes, "perm-browser-auto")).toBeDefined();
    expect(byId(nodes, "perm-auto-accept")).toBeUndefined();
  });

  test("another ask: the generic row is unchanged", () => {
    const nodes = draw("tool");
    expect(byId(nodes, "perm-auto-accept")).toBeDefined();
    expect(byId(nodes, "perm-browser-auto")).toBeUndefined();
  });
});
