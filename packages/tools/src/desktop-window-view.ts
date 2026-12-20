/**
 * What the model is told about the windows, and which names a window carries
 * (docs/fix/desktop-windows-usability.md OD2, OD5–OD7). PURE: the helper reports
 * facts, the toolset lists and asks, this decides what is shown.
 */
import {
  type DesktopAppIdentity,
  type DesktopNodeInfo,
  type DesktopWindowInfo,
  desktopAppKey,
  isBrowserApp,
  isTerminalApp,
} from "./desktop-wire.ts";

/** Smaller than this on either side is a bar, a caret or a placeholder. */
export const DESKTOP_LIST_MIN_EDGE = 100;

export interface DesktopWindowListView {
  readonly lines: readonly string[];
  /** Windows the default filter left out (minimized, other Spaces, tiny). */
  readonly hiddenCount: number;
  /** Why, in the model's words. */
  readonly hidden: string;
  /** Windows on a never list: never shown (by app, or because of the page it shows). */
  readonly neverCount: number;
  /** The windows behind `lines`, same order (OD6's memory is built from them). */
  readonly shown: readonly DesktopWindowInfo[];
}

type Named = Pick<DesktopWindowInfo, "app" | "host" | "identity">;

/** `<package>_<publisher hash>!<app>`: a Store app's id, as Windows writes it. */
const STORE_ID = /^(.+)_([a-z0-9]{13})!(.+)$/i;

/**
 * The names no system language changes: the app's id and file name, the other names it is
 * known by, and for a Store app's id the package and the family (what `Get-AppxPackage` shows).
 */
const identityNames = (identity: DesktopAppIdentity | undefined): readonly string[] => {
  const id = identity?.id ?? "";
  const store = STORE_ID.exec(id);
  return [
    id,
    identity?.file ?? "",
    ...(identity?.names ?? []),
    ...(store === null
      ? []
      : [`${store[1]}_${store[2]}`, store[1] ?? "", `${store[1]}!${store[3]}`]),
  ];
};

/** The frame Windows draws many Store apps in: one process for all of them. */
const FRAME_HOST = "applicationframehost";

/**
 * The helper looked and could not tell what this app is (never: it did not report). A frame of
 * `ApplicationFrameHost` with no id is that too: a helper from before the Store apps were told
 * apart sends it, and its «file» is every Store app.
 */
const unreadable = (identity: DesktopAppIdentity | undefined): boolean =>
  identity !== undefined &&
  identity.id === undefined &&
  (identity.file === undefined || desktopAppKey(identity.file) === FRAME_HOST);

/** The window's app, or the app its panel works for, could not be identified. */
export const isUnidentified = (info: Named): boolean =>
  unreadable(info.identity) || unreadable(info.host?.identity);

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
 * Every name a window carries (OD2): the display name, the helper's host, a
 * parsed «(Host)» suffix, and the id and file name of both apps
 * (docs/fix/desktop-app-identity.md). For CLASSIFICATION only — any of them makes
 * a window stricter; grouping and display use the display names alone.
 */
export function windowNames(info: Named): readonly string[] {
  const names = [
    info.app,
    info.host?.app ?? "",
    ...suffixNames(info.app),
    ...identityNames(info.identity),
    ...identityNames(info.host?.identity),
  ];
  return [...new Set(names.filter((name) => name.trim() !== ""))];
}

/**
 * On the never-capture list by ANY name it carries — or not identified at all:
 * a window that may be a password manager's is treated as one.
 */
export function isNeverCapturedWindow(info: Named, neverCapture: readonly string[]): boolean {
  if (isUnidentified(info)) return true;
  const never = new Set(neverCapture.map(desktopAppKey));
  return windowNames(info).some((name) => never.has(desktopAppKey(name)));
}

export const isTerminalWindow = (info: Named): boolean => windowNames(info).some(isTerminalApp);

/**
 * A browser by any name it carries, or because it DECLARES that it opens web
 * links. A terminal that declares it too (iTerm does) stays a terminal.
 */
export function isBrowserWindow(info: Named): boolean {
  if (windowNames(info).some(isBrowserApp)) return true;
  const declares = info.identity?.web === true || info.host?.identity?.web === true;
  return declares && !isTerminalWindow(info);
}

/**
 * A site installed as an app, by what its bundle declares (never by a name): under
 * the whole-PC consent it asks at its first contact, like a browser, and after the
 * person's answer it is an ordinary app. A terminal stays a terminal.
 */
export const isSiteWindow = (info: Named): boolean =>
  (info.identity?.site === true || info.host?.identity?.site === true) && !isTerminalWindow(info);

/**
 * What a per-session grant of this app is kept under, or `undefined` = its name.
 * EVERYTHING that tells two programs apart must match, the name on screen too:
 * a runtime (Java, Wine) gives every program it runs the same id, so for those
 * the helper also sends the process (`run`), and a second one asks again.
 * One system service draws the panels of EVERY app, so a panel is kept under the
 * app it works for (or, when only its name says which, under that name).
 */
export function grantKeyOf(info: Named): string | undefined {
  const { identity } = info;
  if (identity === undefined || unreadable(identity)) return undefined;
  const name = desktopAppKey(info.app);
  if (info.host !== undefined) {
    const host = grantKeyOf(info.host);
    return host === undefined ? undefined : JSON.stringify([name, host]);
  }
  if (suffixNames(info.app).length > 0) return undefined;
  if (name === "") return undefined;
  const { id = "", file = "", path = "", run = "" } = identity;
  return JSON.stringify([id, file, path, run, name]);
}

/** Did this launch start the very program the lookup named before the ask? */
export function isSameProgram(asked: Named, started: Named): boolean {
  const [a, b] = [asked.identity, started.identity];
  if (a === undefined) return b === undefined;
  if (b === undefined || unreadable(a)) return false;
  // A lookup that gave neither an id nor a path (a typed word, on Windows) says only the file,
  // which the running app may spell in another case or give an id of its own.
  if (a.id === undefined && a.path === undefined) {
    return (
      a.file !== undefined &&
      b.file !== undefined &&
      desktopAppKey(a.file) === desktopAppKey(b.file)
    );
  }
  return a.id === b.id && a.file === b.file && (a.path === undefined || a.path === b.path);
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

/**
 * Why no screen shows a window, in the model's words (feat/desktop-whole-pc, P3). A helper
 * that does not say (Windows) has only `minimized`, which is then the truth.
 */
const OFF_SCREEN_WORDS: Readonly<Record<NonNullable<DesktopWindowInfo["offScreen"]>, string>> = {
  minimized: "minimized",
  hidden: "in a hidden app",
  space: "on another Space",
  unknown: "not on screen",
};

/** Where a window is, when that is known and no screen shows it. */
export function offScreenWords(info: DesktopWindowInfo): string | undefined {
  if (info.offScreen !== undefined) return OFF_SCREEN_WORDS[info.offScreen];
  return info.minimized ? "minimized" : undefined;
}

/**
 * `desktop_focus` could not bring this window (docs/fix/desktop-hand-test.md, a): where it is
 * now, what the screen shows instead, and who can open it. Ids and sizes only, never a title;
 * a never-capture app in front is not named.
 */
export function stillAwayWords(
  info: DesktopWindowInfo,
  listed: readonly DesktopWindowInfo[],
  neverCapture: readonly string[],
): string {
  const now = listed.find((w) => w.id === info.id) ?? info;
  const front = listed.find((w) => w.focused && !w.minimized && w.id !== info.id);
  const app = windowAppName(info);
  const shown =
    front === undefined
      ? ""
      : isNeverCapturedWindow(front, neverCapture)
        ? "; the screen shows another app instead"
        : `; the screen shows window ${front.id} of ${windowAppName(front)} (${sizeOf(front)}) instead`;
  return `window ${info.id} of ${app} is open, but macOS did not bring it back: it is ${
    offScreenWords(now) ?? "not on screen"
  }${shown}. desktop_focus will not do it: do not repeat it, and do not restart the app. Ask the user to open that window (its name is in the Window menu of ${app}), then go on`;
}

/** Screen text never starts a line of its own. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const sizeOf = (info: DesktopWindowInfo): string =>
  `${Math.round(info.bounds.w)}×${Math.round(info.bounds.h)}`;

function listLine(
  info: DesktopWindowInfo,
  redact: (text: string) => string,
  unnamed: string | undefined,
): string {
  const title = oneLine(redact(info.title));
  return [
    info.id,
    oneLine(info.app),
    info.host !== undefined ? `panel of ${oneLine(info.host.app)}` : "",
    unnamed !== undefined ? unnamed : title !== "" ? `«${title}»` : "",
    sizeOf(info),
    info.focused ? "focused" : "",
    offScreenWords(info) ?? "",
  ]
    .filter((part) => part !== "")
    .join(" · ");
}

/**
 * The `desktop_windows` list (OD5). By default: on screen and not tiny, the
 * focused window's app (its panels with it) first. `all`: everything, in the
 * helper's order. A never-capture window is never in either, and neither is one
 * whose id `neverPages` names (feat/never-capture-origins D2 item 5: a browser
 * showing a listed page). `unnamedPages`: browser windows whose page nobody
 * can name, with the note that takes their title's place. They stay, so someone
 * can bring them to the front, but WITHOUT the title: it is the one part of an
 * unknown page a listing would show.
 */
export function windowListView(
  windows: readonly DesktopWindowInfo[],
  options: { readonly app?: string; readonly all?: boolean },
  neverCapture: readonly string[],
  redact: (text: string) => string = (text) => text,
  neverPages: ReadonlySet<string> = new Set<string>(),
  unnamedPages: ReadonlyMap<string, string> = new Map<string, string>(),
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
    lines: shown.map((w) => listLine(w, redact, unnamedPages.get(w.id))),
    hiddenCount: matching.length - shown.length,
    hidden: hiddenWords(matching.filter((w) => !shown.includes(w))),
    neverCount: windows.length - allowed.length,
    shown,
  };
}

/** One app's windows that wait on another Space, in the Dock or behind cmd+H, as ids. */
export function offScreenWindowsOf(
  windows: readonly DesktopWindowInfo[],
  appKey: string,
  neverCapture: readonly string[],
): readonly DesktopWindowInfo[] {
  const key = desktopAppKey(appKey);
  return windows.filter(
    (w) =>
      belongsTo(w, key) &&
      w.offScreen !== undefined &&
      w.offScreen !== "unknown" &&
      isListable({ ...w, minimized: false }) &&
      !isNeverCapturedWindow(w, neverCapture),
  );
}

/** `offScreenWindowsOf` for the model: ids, sizes and where they are, NEVER a title. */
export function offScreenLine(windows: readonly DesktopWindowInfo[]): string {
  return windows.map((w) => `${w.id} · ${sizeOf(w)} · ${offScreenWords(w) ?? ""}`).join("; ");
}

/** What the default list leaves out, counted by reason; a helper that gives none: all at once. */
export function hiddenWords(hidden: readonly DesktopWindowInfo[]): string {
  if (!hidden.some((w) => w.offScreen !== undefined)) return "minimized, other Spaces or tiny";
  const counts = new Map<string, number>();
  for (const w of hidden) {
    const why = offScreenWords(w) ?? "tiny";
    counts.set(why, (counts.get(why) ?? 0) + 1);
  }
  return [...counts].map(([why, count]) => `${count} ${why}`).join(", ");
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

/** What a tab that is not selected is called in a tree. */
export const HIDDEN_TAB_NAME = "(background tab)";

/** The strip that holds the tabs, and a group of tabs in it: on a Mac, on Windows. */
const TAB_STRIP_ROLES: ReadonlySet<string> = new Set(["AXTabGroup", "tab group"]);
const PAGE_ROLES: ReadonlySet<string> = new Set(["AXWebArea", "document"]);

/**
 * The nodes of a browser window's tree that may speak of a tab which is NOT the selected one
 * (feat/never-capture-origins, rounds 10 and 11): nobody checked which site it has, so its
 * title is not given. The tab itself (`true`) keeps its place and role, and can be clicked.
 * Everything else in the tab strip has no name (`false`): what is inside such a tab may say
 * its title again, and the header of a group of tabs lists the titles of all of them.
 *
 * By role. A tab that does not say it is selected counts as not, and what is inside a page is
 * the page's own. On a Mac a tab is a radio button, whose value is 1 when selected.
 */
export function backgroundTabNodes(
  nodes: readonly Pick<DesktopNodeInfo, "i" | "depth" | "role" | "value" | "selected">[],
): ReadonlyMap<number, boolean> {
  const found = new Map<number, boolean>();
  /** What the walk is inside of, outermost first, and whether names are given there. */
  const within: { readonly depth: number; readonly kind: "open" | "strip" | "hidden" }[] = [];
  for (const { i, depth, role, value, selected } of nodes) {
    while ((within.at(-1)?.depth ?? -1) >= depth) within.pop();
    const around = within.at(-1)?.kind;
    if (around === "open") continue;
    const tab = role === "AXRadioButton" || role === "tab";
    const inFront = role === "tab" ? selected === true : value === "1";
    if (around === "hidden") found.set(i, false);
    else if (PAGE_ROLES.has(role) || (tab && inFront)) {
      within.push({ depth, kind: "open" });
    } else if (tab) {
      found.set(i, true);
      within.push({ depth, kind: "hidden" });
    } else if (around === "strip" || TAB_STRIP_ROLES.has(role)) {
      found.set(i, false);
      within.push({ depth, kind: "strip" });
    }
  }
  return found;
}
