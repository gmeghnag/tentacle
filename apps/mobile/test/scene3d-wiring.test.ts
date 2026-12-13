/**
 * docs/feat/scene3d-phone-viewer.md — the scene3d WebViews' isolation and the
 * phone's wiring, pinned from the SOURCE (the `.tsx` are unimportable from Bun),
 * the `diagram-wiring.test.ts` pattern:
 *  - ONE set of props for both WebViews: `htmlViewerProps` with scripts on and
 *    no network (our generated page under the offline CSP);
 *  - each WebView spreads the pure flags and routes navigation through the
 *    artifacts predicate, overriding nothing after the spread;
 *  - both bridges reach only the acceptor (`parseScene3dMessage`) with our id;
 *  - the transcript branches `scene3d` calls; the session screen mounts ONE
 *    hidden poster renderer (at most two WebGL contexts: it + one full screen).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { scene3dViewerProps } from "../src/scene3d-display.ts";

const SRC = join(import.meta.dir, "..", "src");
const code = (path: string) =>
  readFileSync(join(SRC, path), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

function webViews(text: string): string[] {
  const out: string[] = [];
  let at = text.indexOf("<WebView");
  while (at !== -1) {
    const end = text.indexOf("/>", at);
    expect(end).toBeGreaterThan(at);
    out.push(text.slice(at, end));
    at = text.indexOf("<WebView", end);
  }
  return out;
}

const RENDERER = "ui/scene3d/Scene3dPosterRenderer.tsx";
const FULL = "ui/scene3d/Scene3dFullScreen.tsx";
const BLOCK = "ui/scene3d/Scene3dBlock.tsx";
const LIVE = "ui/scene3d/Scene3dLiveView.tsx";

describe("scene3d WebViews", () => {
  test("the viewer props are htmlViewerProps: offline CSP first, scripts on, incognito, no file access", () => {
    const p = scene3dViewerProps("<html>PAGE</html>");
    expect(p.javaScriptEnabled).toBe(true);
    expect(p.incognito).toBe(true);
    expect(p.allowFileAccess).toBe(false);
    const html = p.html ?? "";
    expect(html.endsWith("<html>PAGE</html>")).toBe(true);
    expect(html.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(p.html).toContain("connect-src 'none'");
    // docs/feat/scene3d-physics.md OD2: + 'wasm-unsafe-eval' (Rapier), never 'unsafe-eval'.
    expect(p.html).toContain("script-src 'unsafe-inline' 'wasm-unsafe-eval';");
    expect(p.html).not.toContain("'unsafe-eval'");
    expect(code("scene3d-display.ts")).toContain(
      "return htmlViewerProps({ body: page, network: false, scripts: true, wasm: true });",
    );
    for (const file of [RENDERER, FULL, LIVE])
      expect(code(file)).toContain("scene3dViewerProps(page)");
  });

  test("only the two scene3d viewer callers pass `wasm` (every other policy unchanged)", () => {
    const ROOT = join(import.meta.dir, "..", "..", "..");
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory() && e.name !== "node_modules") walk(p);
        else if (/\.tsx?$/.test(e.name)) {
          const text = readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
          if (/\bwasm:\s*(true|options\.wasm)/.test(text)) hits.push(relative(ROOT, p));
        }
      }
    };
    walk(join(ROOT, "apps/mobile/src"));
    for (const pkg of readdirSync(join(ROOT, "packages"))) {
      const src = join(ROOT, "packages", pkg, "src");
      if (existsSync(src)) walk(src);
    }
    expect(hits.sort()).toEqual([
      "apps/mobile/src/artifact-viewer.ts", // the passthrough
      "apps/mobile/src/scene3d-display.ts",
      "packages/tui/src/scene3d-row.ts",
    ]);
    expect(code("artifact-viewer.ts")).toContain(
      "artifactCsp({ network: options.network, wasm: options.wasm })",
    );
  });

  test("each WebView spreads the flags, uses the predicate, overrides nothing", () => {
    for (const file of [RENDERER, FULL, LIVE]) {
      const sites = webViews(code(file));
      expect(sites.length).toBe(1);
      for (const site of sites) {
        expect(site).toContain("source={source}");
        expect(site).toContain("{...flags}");
        const after = site.slice(site.indexOf("{...flags}") + "{...flags}".length);
        const props = [...after.matchAll(/^\s+([A-Za-z]\w*)\s*(?:=|$)/gm)].map((m) => m[1]);
        expect(props.sort()).toEqual(["onShouldStartLoadWithRequest", "originWhitelist"]);
      }
      expect(code(file)).toContain("navigationPredicate(data)");
      expect(code(file)).not.toMatch(
        /injectedJavaScript|onOpenWindow|Linking|allowingReadAccessToURL/,
      );
    }
  });

  test("both bridges go through the acceptor with our id", () => {
    expect(code(RENDERER)).toContain("scene3dRenderService.receive(event.nativeEvent.data)");
    expect(code("scene3d-render-service.ts")).toContain(
      "parseScene3dMessage(data, new Set([inFlight.id]))",
    );
    expect(code(FULL)).toContain("parseScene3dMessage(event.nativeEvent.data, new Set([id]))");
    expect(code(LIVE)).toContain("parseScene3dMessage(event.nativeEvent.data, new Set([id]))");
    expect(code(BLOCK)).not.toMatch(/<WebView|onMessage|injectJavaScript/);
  });

  test("the phone's renderer port injects the request as the page's one-call script (web-scene3d-view OD5)", () => {
    expect(code("scene3d-render-service.ts")).toContain("port.send({");
    expect(code(RENDERER)).toContain(
      "send: (req) => view.current?.injectJavaScript(scene3dRequestScript(req))",
    );
  });

  test("the live view: one per app, every exit wired (docs/feat/scene3d-phone-live.md)", () => {
    const screen = code("screens/SessionScreen.tsx");
    expect(screen).toContain(
      "scrollEnabled={listScrollEnabled(scene3dLiveState) && listMayScroll(axis.lock)}",
    );
    expect(screen).toContain(
      'scene3dLive.dispatch({ t: "touchScreen", stamp: touchStamp(e.nativeEvent) })',
    );
    expect(screen).toContain('scene3dLive.dispatch({ t: "scrollBegin" });');
    expect(screen).toContain('useEffect(() => () => scene3dLive.dispatch({ t: "reset" }), []);');
    const block = code(BLOCK);
    expect(block).toContain(
      'scene3dLive.dispatch({ t: "touchBlock", id, stamp: touchStamp(e.nativeEvent) })',
    );
    expect(block).toContain(
      'useEffect(() => () => scene3dLive.dispatch({ t: "release", id }), [id]);',
    );
    // A live scene owns its row's sideways pan (Review round 1, MEDIUM 1; flow 57).
    expect(block).toContain("const report = useContext(HScrollOwnership);");
    expect(block).toContain("onTouchStart={() => report(ownsRowPan(scene3dLive.state(), id))}");
    // A theme flip remounts both interactive pages on the new background (OD5).
    expect(block).toContain("key={view.background}");
    expect(code(FULL)).toContain("key={view.background}");
    expect(code(BLOCK).match(/<Scene3dLiveView\b/g)?.length).toBe(1);
  });

  test("the transcript branches scene3d calls; the session screen mounts one renderer", () => {
    const row = code("screens/transcript/TranscriptRow.tsx");
    // One registry dispatch (docs/feat/visual-api.md V2), not a per-tool `if`.
    expect(row).toContain("  scene3d: Scene3dRowView,\n");
    expect(row).toContain("const visual = phoneInlineVisualOf(props.row);");
    expect(row).toContain("const view = scene3dRowView(tool, {");
    const screen = code("screens/SessionScreen.tsx");
    expect(screen.match(/<Scene3dPosterRenderer \/>/g)?.length).toBe(1);
  });
});
