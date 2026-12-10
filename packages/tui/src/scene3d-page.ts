/**
 * The committed scene3d viewer page, embedded for the compiled binary
 * (docs/feat/scene3d-tui-browser.md, slice S3): the phone's ONE generated page
 * (`apps/mobile/assets/scene3d/renderer.html`, `SCENE3D_RENDERER_PATH`), inlined
 * by the bundler with `with { type: "text" }` — the precedent is
 * `packages/cli/src/browser-extension-assets.ts`. Nothing is read from `apps/`
 * at run time, and no second renderer exists.
 */
import page from "../../../apps/mobile/assets/scene3d/renderer.html" with { type: "text" };

/**
 * The page's bytes. Bun types an `.html` import as an HTML bundle, so the type
 * is pinned here (and a test pins that it really starts with the page header).
 */
const bundled: unknown = page;

export const SCENE3D_PAGE: string = typeof bundled === "string" ? bundled : String(bundled);
