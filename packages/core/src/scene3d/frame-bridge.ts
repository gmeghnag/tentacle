/**
 * The scene3d page's host bridge (docs/feat/web-scene3d-view.md OD3). Pure — the
 * driver calls it with `window`, tests with fake windows.
 *
 * The page has three hosts: the phone (a `ReactNativeWebView` bridge), the web
 * app (an opaque-origin sandboxed `srcdoc` iframe: `parent.postMessage`), and
 * the TUI's browser tab (standalone, no host: nothing is posted).
 */

/** Something a JSON string can be posted to. */
export type Scene3dPostTarget = { postMessage(data: string, targetOrigin: string): void };

/** The slice of `window` the bridge reads. */
export type Scene3dFrameWindow = {
  readonly parent: unknown;
  readonly ReactNativeWebView?: { postMessage(data: string): void };
};

/** How the page sends a reply: the phone bridge, else the framing parent, else nothing. */
export function frameOutbound(win: Scene3dFrameWindow): ((json: string) => void) | null {
  const phone = win.ReactNativeWebView;
  if (phone !== undefined) return (json) => phone.postMessage(json);
  const parent = framingParent(win);
  // "*": an opaque (sandboxed) frame cannot name its parent's origin. Only scene
  // data and posters cross, and the user already sees both.
  return parent === null ? null : (json) => parent.postMessage(json, "*");
}

/**
 * An inbound `message` event → the parsed request, or null. Only a string from
 * the framing parent is accepted (any other window, a non-string, bad JSON → null).
 */
export function frameInbound(
  e: { readonly source: unknown; readonly data: unknown },
  win: Scene3dFrameWindow,
): unknown {
  const parent = framingParent(win);
  if (parent === null || e.source !== parent || typeof e.data !== "string") return null;
  try {
    return JSON.parse(e.data) as unknown;
  } catch {
    return null;
  }
}

/** The window that frames this page, or null on a top-level page. */
function framingParent(win: Scene3dFrameWindow): Scene3dPostTarget | null {
  const p = win.parent;
  if (p === win || typeof p !== "object" || p === null) return null;
  const post = (p as { postMessage?: unknown }).postMessage;
  return typeof post === "function" ? (p as Scene3dPostTarget) : null;
}
