/**
 * The live picture's LAYOUT, observed for `desktop-live-layout.test.ts`
 * (docs/fix/live-video-not-rendered.md). It renders the real
 * `DesktopLeaseBanner`, expands it to host elements, and lays them out with Yoga
 * (the engine React Native uses) under the session screen's ancestors.
 *
 * Its own process, like `text-seam-harness.ts`: `mock.module` is process-global.
 * This file only OBSERVES; every expectation lives in the test.
 *
 * It also lays out the person's own window view (`DesktopViewScreen`) at four
 * screen sizes, for `desktop-view-layout.test.ts` (the `VIEW` line).
 */
import { Fragment, createElement, isValidElement } from "react";
import Yoga, { type Node } from "yoga-wasm-web/auto";
import type { DesktopBannerView } from "../src/desktop-lease-view.ts";
import type { DesktopLiveStatusCode } from "../src/desktop-live-attempt.ts";
import type { DesktopWatchView } from "../src/desktop-view-model.ts";

const SCREEN = { width: 402, height: 874 };
/** What `useWindowDimensions` answers now. */
let window = SCREEN;
let insets = { top: 0, right: 0, bottom: 0, left: 0 };

type Style = Record<string, unknown>;
interface Element {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

function flatten(style: unknown): Style {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten));
  return typeof style === "object" && style !== null ? (style as Style) : {};
}

const { mock } = await import("bun:test");
mock.module("react-native", () => ({
  View: "View",
  Text: "Text",
  TextInput: "TextInput",
  Image: "Image",
  Pressable: "Pressable",
  Modal: "Modal",
  // RN's own structure: the scroller's base style, and the content box inside it.
  ScrollView: (props: Record<string, unknown>) =>
    createElement(
      "View",
      { style: [{ flexGrow: 1, flexShrink: 1, overflow: "hidden" }, props.style] },
      createElement("View", { style: props.contentContainerStyle }, props.children as never),
    ),
  useWindowDimensions: () => window,
  StyleSheet: {
    create: (styles: unknown) => styles,
    flatten,
    hairlineWidth: 0.5,
    absoluteFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  },
}));
mock.module("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => insets }));
mock.module("expo-symbols", () => ({ SymbolView: "View" }));
// Only its two modal constants are read here; the chart itself is not under test.
mock.module("../src/ui/chart/ChartFullScreen.tsx", () => ({
  FULL_SCREEN_ORIENTATIONS: ["portrait", "landscape"],
  FULL_SCREEN_PRESENTATION: "overFullScreen",
}));
/**
 * react-native-webview 14.0.1's own structure (`WebView.ios.tsx`, `WebView.styles.ts`):
 * `style` goes to the native view, NOT to the root, and both start from `container`.
 */
const container = { flex: 1, overflow: "hidden" };
mock.module("react-native-webview", () => ({
  WebView: (props: Record<string, unknown>) =>
    createElement(
      "View",
      { style: [container, props.containerStyle] },
      createElement("NativeWebView", { testID: props.testID, style: [container, props.style] }),
    ),
}));

/** React 19's hook dispatcher slot: the hooks this tree calls, for ONE render. */
const SLOT = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";
const internals = (await import("react")) as unknown as Record<string, { H: unknown }>;
const dispatcher = internals[SLOT];
if (dispatcher === undefined) throw new Error("no React hook dispatcher slot");
/** The one `useState` in these trees: the measured height of the picture's box. */
let measured = 0;
dispatcher.H = {
  useState: () => [
    measured,
    (next: number) => {
      measured = next;
    },
  ],
  useContext: (context: { _currentValue?: unknown }) => context._currentValue,
  useRef: (current: unknown) => ({ current }),
  useMemo: (make: () => unknown) => make(),
  useEffect: () => {},
};

const { DesktopLeaseBanner } = await import("../src/screens/DesktopLeaseBanner.tsx");
const { DesktopViewScreen } = await import("../src/screens/DesktopViewScreen.tsx");
const { lightPalette } = await import("../src/theme.ts");

/** Keys with no effect on a box's size or place. Any other unknown key throws. */
const PAINT =
  /^(color|backgroundColor|border.*Color|borderRadius|border.*Width|font.*|lineHeight|letterSpacing|textAlign|transform|opacity)$/;
const FLEX_DIRECTION = { row: Yoga.FLEX_DIRECTION_ROW, column: Yoga.FLEX_DIRECTION_COLUMN };
const ALIGN = { center: Yoga.ALIGN_CENTER };
const JUSTIFY = { center: Yoga.JUSTIFY_CENTER };

function pick<T>(table: Record<string, T>, value: unknown): T {
  const found = table[String(value)];
  if (found === undefined) throw new Error(`a layout value this harness does not map: ${value}`);
  return found;
}

function apply(node: Node, style: Style): void {
  const length = (value: unknown) => value as number | string;
  const setters: Record<string, (value: unknown) => void> = {
    flex: (v) => node.setFlex(Number(v)),
    flexGrow: (v) => node.setFlexGrow(Number(v)),
    flexShrink: (v) => node.setFlexShrink(Number(v)),
    flexWrap: (v) => node.setFlexWrap(pick({ wrap: Yoga.WRAP_WRAP }, v)),
    position: (v) => node.setPositionType(pick({ absolute: Yoga.POSITION_TYPE_ABSOLUTE }, v)),
    top: (v) => node.setPosition(Yoga.EDGE_TOP, length(v)),
    right: (v) => node.setPosition(Yoga.EDGE_RIGHT, length(v)),
    bottom: (v) => node.setPosition(Yoga.EDGE_BOTTOM, length(v)),
    left: (v) => node.setPosition(Yoga.EDGE_LEFT, length(v)),
    maxWidth: (v) => node.setMaxWidth(length(v)),
    maxHeight: (v) => node.setMaxHeight(length(v)),
    columnGap: (v) => void node.setGap(Yoga.GUTTER_COLUMN, Number(v)),
    paddingTop: (v) => node.setPadding(Yoga.EDGE_TOP, length(v)),
    paddingRight: (v) => node.setPadding(Yoga.EDGE_RIGHT, length(v)),
    paddingBottom: (v) => node.setPadding(Yoga.EDGE_BOTTOM, length(v)),
    paddingLeft: (v) => node.setPadding(Yoga.EDGE_LEFT, length(v)),
    flexDirection: (v) => node.setFlexDirection(pick(FLEX_DIRECTION, v)),
    alignItems: (v) => node.setAlignItems(pick(ALIGN, v)),
    justifyContent: (v) => node.setJustifyContent(pick(JUSTIFY, v)),
    width: (v) => node.setWidth(length(v)),
    height: (v) => node.setHeight(length(v)),
    minWidth: (v) => node.setMinWidth(length(v)),
    minHeight: (v) => node.setMinHeight(length(v)),
    gap: (v) => void node.setGap(Yoga.GUTTER_ALL, Number(v)),
    margin: (v) => node.setMargin(Yoga.EDGE_ALL, length(v)),
    marginHorizontal: (v) => node.setMargin(Yoga.EDGE_HORIZONTAL, length(v)),
    marginVertical: (v) => node.setMargin(Yoga.EDGE_VERTICAL, length(v)),
    padding: (v) => node.setPadding(Yoga.EDGE_ALL, length(v)),
    paddingHorizontal: (v) => node.setPadding(Yoga.EDGE_HORIZONTAL, length(v)),
    paddingVertical: (v) => node.setPadding(Yoga.EDGE_VERTICAL, length(v)),
    overflow: (v) => node.setOverflow(pick({ hidden: Yoga.OVERFLOW_HIDDEN }, v)),
  };
  for (const [key, value] of Object.entries(style)) {
    if (value === undefined || PAINT.test(key)) continue;
    const set = setters[key];
    if (set === undefined) throw new Error(`a layout key this harness does not map: ${key}`);
    set(value);
  }
}

interface Box {
  readonly node: Node;
  readonly testID: unknown;
  readonly clips: boolean;
  readonly onLayout: unknown;
  readonly children: readonly Box[];
}

const TEXT = new Set(["Text", "TextInput"]);

/** Function components called, fragments opened: the host elements under `child`. */
function hosts(child: unknown): Element[] {
  if (Array.isArray(child)) return child.flatMap(hosts);
  if (!isValidElement(child)) return [];
  const element = child as unknown as Element;
  if (element.type === Fragment) return hosts(element.props.children);
  if (typeof element.type === "function") return hosts(element.type(element.props));
  if (typeof element.type !== "string") throw new Error("an element this harness does not render");
  return [element];
}

function boxOf(element: Element): Box {
  const style = flatten(element.props.style);
  const node = Yoga.Node.create();
  apply(node, style);
  const text = TEXT.has(String(element.type));
  // A line of text: its real height is not the property under test.
  if (text) {
    const words = element.props.children;
    if (
      (element.props.testID === "desktop-banner-live-status" ||
        element.props.testID === "desktop-banner-status-detail") &&
      typeof words === "string"
    ) {
      // The status line's words: 7 pt a letter, and a line that does not fit breaks BY
      // LETTER when it is the only thing in its box, as React Native does.
      node.setMeasureFunc((available, mode) => {
        const wide = words.length * 7;
        if (mode === Yoga.MEASURE_MODE_UNDEFINED || wide <= available) {
          return { width: wide, height: 18 };
        }
        return { width: available, height: 18 * Math.ceil(wide / Math.max(available, 1)) };
      });
    } else {
      node.setMeasureFunc(() => ({ width: 40, height: 18 }));
    }
  }
  const children = text ? [] : hosts(element.props.children).map(boxOf);
  children.forEach((one, i) => node.insertChild(one.node, i));
  return {
    node,
    testID: element.props.testID,
    clips: style.overflow === "hidden",
    onLayout: element.props.onLayout,
    children,
  };
}

/** What React Native does after a layout: every `onLayout` hears its own box. */
function announce(box: Box): void {
  if (typeof box.onLayout === "function") {
    const { width, height } = box.node.getComputedLayout();
    box.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height } } });
  }
  for (const child of box.children) announce(child);
}

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly right: number;
  readonly bottom: number;
}

/** The visible part of `testID`: its rect cut by every `overflow: hidden` ancestor. */
function visible(box: Box, testID: string, at: { x: number; y: number }, clip: Rect): Rect | null {
  const layout = box.node.getComputedLayout();
  const x = at.x + layout.left;
  const y = at.y + layout.top;
  const own = { x, y, right: x + layout.width, bottom: y + layout.height };
  const cut = {
    x: Math.max(own.x, clip.x),
    y: Math.max(own.y, clip.y),
    right: Math.max(Math.min(own.right, clip.right), Math.max(own.x, clip.x)),
    bottom: Math.max(Math.min(own.bottom, clip.bottom), Math.max(own.y, clip.y)),
  };
  if (box.testID === testID) return cut;
  for (const child of box.children) {
    const found = visible(child, testID, { x, y }, box.clips ? cut : clip);
    if (found !== null) return found;
  }
  return null;
}

/**
 * What React keeps an element by: the types, keys and slots down to `testID`. Two
 * renders with the same trail update the same WebView; another trail remounts it.
 */
function trail(child: unknown, testID: string): string | null {
  if (Array.isArray(child)) {
    for (const [slot, one] of child.entries()) {
      const found = trail(one, testID);
      if (found !== null) return `${slot}/${found}`;
    }
    return null;
  }
  if (!isValidElement(child)) return null;
  const { type, props, key } = child as unknown as Element & { key: string | null };
  const called = typeof type === "function";
  const name = `${called ? type.name : String(type)}#${key}`;
  if (!called && props.testID === testID) return name;
  const found = trail(called ? type(props) : props.children, testID);
  return found === null ? null : `${name}>${found}`;
}

function observe(
  size: { w: number; h: number } | null,
  kind: "live" | "paused" | "kept" | "keptConsent" = "live",
  note: string | null = null,
  statusCode: DesktopLiveStatusCode = "live",
  locale = "en-US",
): Record<string, unknown> {
  const shared = {
    holder: "proj · s1",
    app: "Notes",
    title: "Scratch",
    canStop: true,
    note,
    live: {
      mode: "live",
      mount: true,
      attempt: 1,
      status: { code: statusCode, glyph: "●", text: statusCode },
      answer: null,
      size,
      iceServers: [],
      quality: "auto",
      appliedQuality: "auto",
    },
  } as const;
  const kept = {
    ...shared,
    kind: "kept",
    viewId: "view-1",
    reason: "ended",
    why: "stopped",
    left: "28:00",
  } as const;
  const views: Record<typeof kind, DesktopBannerView> = {
    live: {
      ...shared,
      kind: "live",
      leaseId: "L1",
      seen: 0,
      expanded: true,
      left: "9:00",
      extendMinutes: "10",
      extendLabel: "Add 10 min",
      canExtend: true,
      thumbnail: null,
    },
    paused: {
      ...shared,
      kind: "paused",
      pauseId: "P1",
      input: "you moved the mouse",
      inputCode: "pointer",
      left: "1:52",
      canResume: true,
    },
    kept,
    keptConsent: {
      ...kept,
      wholePc: {
        consentId: "C1",
        glyph: "⏸\uFE0E",
        line: "Whole computer paused · 44 min",
        detail: "Nobody at the PC: every app asks",
        canStop: true,
      },
    },
  };
  const view = views[kind];
  // The banner reads the phone's language from `Intl` when it renders.
  const real = Intl.DateTimeFormat;
  Intl.DateTimeFormat = (() => ({ resolvedOptions: () => ({ locale }) })) as never;
  const banner = createElement(DesktopLeaseBanner, {
    palette: lightPalette,
    view,
    actions: {} as Parameters<typeof DesktopLeaseBanner>[0]["actions"],
  });
  // SessionScreen: the KeyboardAvoidingView (`styles.screen`) holds the header, the
  // banner and the transcript as siblings; HeaderPane adds no view.
  const screen = createElement(
    "View",
    { style: { flex: 1 } },
    createElement("View", { style: { height: 60 } }),
    banner,
    createElement("View", { style: { flex: 1 } }),
  );
  const root = boxOf({ type: "View", props: { style: SCREEN, children: screen } });
  Intl.DateTimeFormat = real;
  root.node.calculateLayout(SCREEN.width, SCREEN.height, Yoga.DIRECTION_LTR);
  const all = { x: 0, y: 0, right: SCREEN.width, bottom: SCREEN.height };
  const rectOf = (id: string) => {
    const found = visible(root, id, { x: 0, y: 0 }, all);
    return found === null
      ? null
      : { x: found.x, y: found.y, width: found.right - found.x, height: found.bottom - found.y };
  };
  const web = visible(root, "desktop-banner-live", { x: 0, y: 0 }, all);
  const box = visible(root, "desktop-banner", { x: 0, y: 0 }, all);
  if (web === null || box === null) throw new Error("the banner did not mount its live view");
  return {
    web: { width: web.right - web.x, height: web.bottom - web.y },
    inside: web.y >= box.y && web.bottom <= box.bottom,
    boxInner: box.right - box.x - 24,
    trail: trail(banner, "desktop-banner-live"),
    status: rectOf("desktop-banner-live-status"),
    detail: rectOf("desktop-banner-status-detail"),
    buttons: rectOf("desktop-banner-resume"),
    close: rectOf("desktop-banner-stop"),
    consent: rectOf("desktop-banner-whole-pc"),
    consentStop: rectOf("desktop-banner-whole-pc-stop"),
    picture: rectOf("desktop-banner-live"),
  };
}

const cases = {
  unknown: observe(null),
  known: observe({ w: 586, h: 488 }),
  wide: observe({ w: 1920, h: 480 }),
  paused: observe({ w: 586, h: 488 }, "paused", "refused"),
  kept: observe({ w: 586, h: 488 }, "kept", "refused"),
  keptConsent: observe({ w: 586, h: 488 }, "keptConsent", "refused"),
  // The longest states, in both languages (the review's MEDIUM 1): the time left must
  // keep a line of its own rather than be squeezed to a few points.
  longIt: observe({ w: 586, h: 488 }, "paused", null, "relay-limit", "it-IT"),
  longEn: observe({ w: 586, h: 488 }, "paused", null, "relay-limit", "en-US"),
  shortLive: observe({ w: 586, h: 488 }, "paused", null, "live", "en-US"),
};
console.log(`LAYOUT ${JSON.stringify(cases)}`);

/** The window view on one screen: the first render, then the one after its layout. */
function observeView(
  size: { width: number; height: number },
  safe: typeof insets,
): Record<string, unknown> {
  window = size;
  insets = safe;
  measured = 0;
  const view: DesktopWatchView = {
    kind: "live",
    title: "Mail — Inbox",
    sub: "View only · 24:10 left",
    closeLabel: "Close",
    extend: { label: "+30 min", enabled: true },
    quality: {
      prefix: "Quality:",
      options: [
        { value: "auto", label: "✓ Automatic", selected: true },
        { value: "hd", label: "High definition", selected: false },
      ],
    },
    agent: { text: "tentacle is working in this window", stopLabel: "Stop tentacle", leaseId: "L" },
    note: null,
    over: null,
    dim: false,
    pictureLabel: "The Mail window, live",
    video: {
      mode: "live",
      mount: true,
      attempt: 1,
      status: null,
      answer: null,
      size: null,
      iceServers: [],
      quality: "auto",
      appliedQuality: "auto",
    },
  };
  const screen = createElement(DesktopViewScreen, {
    palette: lightPalette,
    view,
    visible: true,
    actions: {} as Parameters<typeof DesktopViewScreen>[0]["actions"],
  });
  const all = { x: 0, y: 0, right: size.width, bottom: size.height };
  const rect = (root: Box, testID: string) => {
    const found = visible(root, testID, { x: 0, y: 0 }, all);
    return found === null
      ? null
      : { x: found.x, y: found.y, width: found.right - found.x, height: found.bottom - found.y };
  };
  const pass = () => {
    const modal = hosts(screen)[0];
    const root = boxOf({ type: "View", props: { style: size, children: modal?.props.children } });
    root.node.calculateLayout(size.width, size.height, Yoga.DIRECTION_LTR);
    return root;
  };
  const first = pass();
  const before = rect(first, "desktop-view-live");
  announce(first);
  const root = pass();
  return {
    before,
    web: rect(root, "desktop-view-live"),
    picture: rect(root, "desktop-view-picture"),
    close: rect(root, "desktop-view-close"),
    trail: trail(screen, "desktop-view-live"),
  };
}
const upright = { top: 62, right: 0, bottom: 34, left: 0 };
const onItsSide = { top: 0, right: 62, bottom: 21, left: 62 };
console.log(
  `VIEW ${JSON.stringify({
    "402x874": observeView({ width: 402, height: 874 }, upright),
    "874x402": observeView({ width: 874, height: 402 }, onItsSide),
    "440x956": observeView({ width: 440, height: 956 }, upright),
    "956x440": observeView({ width: 956, height: 440 }, onItsSide),
  })}`,
);
process.exit(0);
