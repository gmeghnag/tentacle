/**
 * The Activity detail's scroll-on-send (docs/fix/agent-message-below-fold.md),
 * RENDERED: the `.tsx` component is called and the elements walked
 * (`commands-sheet.test.ts`'s pattern), with a refs-preserving hook dispatcher
 * so two renders are the same mounted detail. The scroll itself is the pure
 * `sentScrollOnLayout` rule; this pins that the ScrollViews are wired to it —
 * after layout, and only for a new message.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SubagentRow } from "@tentacle/protocol";
import { Fragment, isValidElement } from "react";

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

const hosts = (tree: readonly Node[]): Node[] =>
  tree.flatMap((node) => [node, ...hosts(node.children)]);
const byId = (tree: readonly Node[], id: string) =>
  hosts(tree).find((node) => node.props.testID === id);

let detail: typeof import("../src/screens/SubagentDetail.tsx");
let pure: typeof import("../src/subagent-detail.ts");
let theme: typeof import("../src/theme.ts");

beforeAll(async () => {
  const { mock } = await import("bun:test");
  mock.module("react-native", () => ({
    ActivityIndicator: "ActivityIndicator",
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 0.5 },
    View: "View",
  }));
  mock.module("expo-clipboard", () => ({ setStringAsync: () => Promise.resolve() }));
  mock.module("../src/ui/Text.tsx", () => ({ Text: "Text", TextInput: "TextInput" }));
  mock.module("../src/ui/Icon.tsx", () => ({ Icon: "Icon" }));
  mock.module("../src/screens/transcript/Markdown.tsx", () => ({ Markdown: "Markdown" }));
  detail = await import("../src/screens/SubagentDetail.tsx");
  pure = await import("../src/subagent-detail.ts");
  theme = await import("../src/theme.ts");
});

afterAll(async () => {
  const { mock } = await import("bun:test");
  mock.restore();
});

const SLOT = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";
const internals = (
  require("react") as unknown as {
    __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown };
  }
).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

/** Refs survive the render calls, as they do across a real component's renders. */
function runtime() {
  const refs: { current: unknown }[] = [];
  let at = 0;
  return {
    begin() {
      at = 0;
    },
    dispatcher: {
      useRef: (initial: unknown) => {
        const i = at;
        at += 1;
        if (refs[i] === undefined) refs[i] = { current: initial };
        return refs[i];
      },
      useContext: (context: { _currentValue?: unknown }) => context._currentValue,
      useState: (initial: unknown) => [
        typeof initial === "function" ? (initial as () => unknown)() : initial,
        () => {},
      ],
      useMemo: (make: () => unknown) => make(),
      useCallback: (fn: unknown) => fn,
      useEffect: () => {},
    },
  };
}

function child(over: Partial<SubagentRow> = {}): SubagentRow {
  return {
    id: "sa-2",
    callId: "call-sa-2",
    agentType: "explore",
    description: "task sa-2",
    state: "running",
    toolUses: 2,
    tokens: 10,
    startedAt: 0,
    tail: ["read x", "edit y"],
    ...over,
  };
}

const FIRST = [{ text: "salta i test", n: 1 }];
const SECOND = [...FIRST, { text: "usa bun", n: 2 }];

function draw(hooks: ReturnType<typeof runtime>, view: ReturnType<typeof pure.detailView>): Node[] {
  const before = internals.H;
  hooks.begin();
  internals.H = hooks.dispatcher;
  try {
    return walk(
      detail.SubagentDetail({
        palette: theme.lightPalette,
        view,
        report: null,
        action: { id: view.id, draft: "", busy: false, notice: null },
        onDraft: () => {},
        onSend: () => {},
        onStop: () => {},
        onLink: () => {},
        onBack: () => {},
      }),
    );
  } finally {
    internals.H = before;
  }
}

/** The laid-out callback of `testID`, with a fake native scroller installed. */
function laidOut(tree: readonly Node[], id: string, calls: unknown[]): void {
  const scroller = byId(tree, id);
  expect(scroller).toBeDefined();
  const ref = scroller?.props.ref as { current: unknown } | undefined;
  expect(typeof ref).toBe("object");
  if (ref !== undefined) {
    ref.current = { scrollToEnd: (options: unknown) => calls.push(options) };
  }
  const changed = scroller?.props.onContentSizeChange;
  expect(typeof changed).toBe("function");
  (changed as (width: number, height: number) => void)(390, 500);
}

describe("the Activity detail scrolls a newly sent message into view", () => {
  test("opening the detail does not scroll, even with messages already there", () => {
    const hooks = runtime();
    const calls: unknown[] = [];
    const tree = draw(
      hooks,
      pure.detailView({ kind: "live", row: child({ userRead: 1 }) }, FIRST, 0),
    );
    laidOut(tree, "activity-steps", calls);
    expect(calls).toEqual([]);
  });

  test("a new echo scrolls once; steps and sent→read marks do not", () => {
    const hooks = runtime();
    const calls: unknown[] = [];
    const open = pure.detailView({ kind: "live", row: child() }, FIRST, 0);
    laidOut(draw(hooks, open), "activity-steps", calls);
    expect(calls).toEqual([]);

    // The echo of the person's new message: the list's raw identity changes.
    const sent = pure.detailView({ kind: "live", row: child() }, SECOND, 0);
    laidOut(draw(hooks, sent), "activity-steps", calls);
    expect(calls).toEqual([{ animated: true }]);

    // A step arrives (same sent list): no move under the finger.
    const step = pure.detailView(
      { kind: "live", row: child({ toolUses: 3, tail: ["read x", "edit y", "run z"] }) },
      SECOND,
      0,
    );
    laidOut(draw(hooks, step), "activity-steps", calls);
    // The child read it: only the mark changes.
    const read = pure.detailView({ kind: "live", row: child({ userRead: 2 }) }, SECOND, 0);
    laidOut(draw(hooks, read), "activity-steps", calls);
    expect(calls).toEqual([{ animated: true }]);
  });

  test("Stop stays above the list: the scroll to a sent message cannot take it away", () => {
    // docs/fix/agent-stop-in-view.md. Mutation: the head back inside the ScrollView → red.
    const tree = draw(runtime(), pure.detailView({ kind: "live", row: child() }, SECOND, 0));
    expect(byId(tree, "activity-stop")).toBeDefined();
    const list = byId(tree, "activity-steps");
    expect(list).toBeDefined();
    expect(byId(list?.children ?? [], "activity-stop")).toBeUndefined();
  });

  test("the Finished half (activity-report) follows the same rule", () => {
    const hooks = runtime();
    const calls: unknown[] = [];
    const finished = (sent: typeof FIRST) =>
      pure.detailView(
        { kind: "finished", child: { row: child(), endedAt: 1 }, report: null },
        sent,
        0,
      );
    laidOut(draw(hooks, finished(FIRST)), "activity-report", calls);
    expect(calls).toEqual([]);
    laidOut(draw(hooks, finished(SECOND)), "activity-report", calls);
    expect(calls).toEqual([{ animated: true }]);
  });
});
