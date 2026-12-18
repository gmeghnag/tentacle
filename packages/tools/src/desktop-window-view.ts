/**
 * What the model is told about the windows, and which names a window carries
 * (docs/fix/desktop-windows-usability.md OD2, OD5–OD7). PURE: the helper reports
 * facts, the toolset lists and asks, this decides what is shown.
 */
import { type DesktopWindowInfo, desktopAppKey } from "./desktop-wire.ts";

/** Smaller than this on either side is a bar, a caret or a placeholder. */
export const DESKTOP_LIST_MIN_EDGE = 100;

export interface DesktopWindowListView {
  readonly lines: readonly string[];
  /** Windows the default filter left out (minimized, other Spaces, tiny). */
  readonly hiddenCount: number;
  /** Windows on a never list: never shown (by app, or because of the page it shows). */
  readonly neverCount: number;
  /** The windows behind `lines`, same order (OD6's memory is built from them). */
  readonly shown: readonly DesktopWindowInfo[];
}

type Named = Pick<DesktopWindowInfo, "app" | "host">;

/** Every «X» a «Name (X)» can be read as: all of them, so none is missed. */
function suffixNames(app: string): readonly string[] {
  if (!app.endsWith(")")) return [];
  const found: string[] = [];
  for (let at = app.indexOf(" ("); at >= 0; at = app.indexOf(" (", at + 1)) {
    if (app.slice(0, at).trim() !== "") found.push(app.slice(at + 2, -1));
  }
  return found;
}

/**
 * Every name a window carries (OD2): the raw process name, the helper's host and
 * a parsed «(Host)» suffix. For CLASSIFICATION only — any of them makes a window
 * stricter; grouping and display use the helper's `host` alone.
 */
export function windowNames(info: Named): readonly string[] {
  const names = [info.app, info.host?.app ?? "", ...suffixNames(info.app)];
  return [...new Set(names.filter((name) => name.trim() !== ""))];
}

export function isNeverCapturedWindow(info: Named, neverCapture: readonly string[]): boolean {
  const never = new Set(neverCapture.map(desktopAppKey));
  return windowNames(info).some((name) => never.has(desktopAppKey(name)));
}

/** The app a person would say the window belongs to. */
export function windowAppName(info: Named): string {
  return info.host?.app ?? info.app;
}

const belongsTo = (info: Named, appKey: string): boolean =>
  desktopAppKey(info.app) === appKey ||
  (info.host !== undefined && desktopAppKey(info.host.app) === appKey);

const isListable = (info: DesktopWindowInfo): boolean =>
  !info.minimized &&
  info.bounds.w >= DESKTOP_LIST_MIN_EDGE &&
  info.bounds.h >= DESKTOP_LIST_MIN_EDGE;

/** Screen text never starts a line of its own. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const sizeOf = (info: DesktopWindowInfo): string =>
  `${Math.round(info.bounds.w)}×${Math.round(info.bounds.h)}`;

/** In the title's place, for a browser window that gives no address: what to do. */
const PAGE_NOT_KNOWN = "page not known: bring it to the front";

function listLine(
  info: DesktopWindowInfo,
  redact: (text: string) => string,
  unnamed: boolean,
): string {
  const title = oneLine(redact(info.title));
  return [
    info.id,
    oneLine(info.app),
    info.host !== undefined ? `panel of ${oneLine(info.host.app)}` : "",
    unnamed ? PAGE_NOT_KNOWN : title !== "" ? `«${title}»` : "",
    sizeOf(info),
    info.focused ? "focused" : "",
    info.minimized ? "minimized" : "",
  ]
    .filter((part) => part !== "")
    .join(" · ");
}

/**
 * The `desktop_windows` list (OD5). By default: on screen and not tiny, the
 * focused window's app (its panels with it) first. `all`: everything, in the
 * helper's order. A never-capture window is never in either, and neither is one
 * whose id `neverPages` names (feat/never-capture-origins D2 item 5: a browser
 * showing a listed page). `unnamedPages`: browser windows that give no address.
 * They stay, so someone can bring them to the front, but WITHOUT the title: it is
 * the one part of an unknown page a listing would show.
 */
export function windowListView(
  windows: readonly DesktopWindowInfo[],
  options: { readonly app?: string; readonly all?: boolean },
  neverCapture: readonly string[],
  redact: (text: string) => string = (text) => text,
  neverPages: ReadonlySet<string> = new Set<string>(),
  unnamedPages: ReadonlySet<string> = new Set<string>(),
): DesktopWindowListView {
  const allowed = windows
    .filter((w) => !isNeverCapturedWindow(w, neverCapture) && !neverPages.has(w.id))
    .map((w) => (unnamedPages.has(w.id) ? { ...w, title: "" } : w));
  const wanted = options.app === undefined ? undefined : desktopAppKey(options.app);
  const matching = wanted === undefined ? allowed : allowed.filter((w) => belongsTo(w, wanted));
  let shown = matching;
  if (options.all !== true) {
    const focused = allowed.find((w) => w.focused);
    const front = focused === undefined ? undefined : desktopAppKey(windowAppName(focused));
    const inFront = (w: DesktopWindowInfo): number =>
      desktopAppKey(windowAppName(w)) === front ? 0 : 1;
    // A stable sort: the helper's order holds inside each of the two groups.
    shown = matching.filter(isListable).sort((a, b) => inFront(a) - inFront(b));
  }
  return {
    lines: shown.map((w) => listLine(w, redact, unnamedPages.has(w.id))),
    hiddenCount: matching.length - shown.length,
    neverCount: windows.length - allowed.length,
    shown,
  };
}

/** One app's windows a person could see right now, never-capture left out. */
export function onScreenWindowsOf(
  windows: readonly DesktopWindowInfo[],
  appKey: string,
  neverCapture: readonly string[],
): readonly DesktopWindowInfo[] {
  const key = desktopAppKey(appKey);
  return windows.filter(
    (w) => belongsTo(w, key) && isListable(w) && !isNeverCapturedWindow(w, neverCapture),
  );
}

/**
 * OD6: one app's on-screen windows as ids, kinds and sizes — NEVER a title
 * (titles stay behind the list ask). Empty when there is none.
 */
export function appWindowsLine(
  windows: readonly DesktopWindowInfo[],
  appKey: string,
  neverCapture: readonly string[],
): string {
  const key = desktopAppKey(appKey);
  return onScreenWindowsOf(windows, key, neverCapture)
    .map((w) => {
      const kind = desktopAppKey(w.app) === key ? "window" : "panel";
      return `${w.id} · ${kind} · ${sizeOf(w)}`;
    })
    .join("; ");
}

/** OD7: the app's only on-screen window — with none or several, nobody guesses. */
export function soleOnScreenWindow(
  windows: readonly DesktopWindowInfo[],
  appKey: string,
  neverCapture: readonly string[],
): DesktopWindowInfo | undefined {
  const candidates = onScreenWindowsOf(windows, appKey, neverCapture);
  return candidates.length === 1 ? candidates[0] : undefined;
}
