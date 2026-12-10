# feat/web-scene3d-view — scene3d rows on the web, in the ONE generated viewer page

> **Status:** implementation (APPROVED — orchestrator decisions below)
> **Branch:** `feat/web-scene3d-view`
> **Size:** M · **Blast:** cross-module · **Suited:** Opus executes (driver + web CSP + phone port touched); Review fresh-context, red-teaming the web CSP and the frame bridge
> **Changelog:** `changelog.d/web-scene3d-view.added.md`

## Context

*— claude-opus-5-5, 2026-12-10*

**Why.** Owner 10/12 (TODO.md item **feat/web-scene3d-view**; mockups
`.tentacle/mockups/web-modern/B.inline.html` scene rows — «the inline 3D viewer
on the web: the phone's row, capped, left-aligned», `--wm-scene: 600px` — and
`.tentacle/mockups/scene3d-labels/B`, the labels variant the owner chose,
`docs/feat/scene3d-labels.md:27`). A `scene3d` call must look on the web as it does
on the phone: caption, poster, click → live (orbit), variant chips, ↺ after a
rotation, ⤢ full window, labels toggle + «Measures» chip, physics controls. It must
use **the same generated page** the phone and the TUI's ^X^O browser page use
(`scripts/gen-scene3d-renderer.ts:1-11`, path `SCENE3D_RENDERER_PATH`,
`packages/core/src/scene3d/page.ts:17`): one generator, one bundle, no network.

**Today.** The web has no scene3d code: `rg scene3d apps/web/src` → nothing. A
scene3d call is a generic tool row (`apps/web/src/screens/Session.tsx:191-192` →
`ToolRow`, `apps/web/src/transcript/Rows.tsx:65-70`). Two or more consecutive
non-block tool rows fold into a closed «Ran N tools» group
(`apps/web/src/tool-groups.ts:1-6`, predicate `isBlockRow`,
`apps/mobile/src/tool-steps.ts:1299-1301`, which does not count scene3d), so a
scene can even be hidden inside a collapsed group.

**The constraint that decides the shape: the web page's CSP.** The page ships
`default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; …`
(`apps/web/build/harden.ts:22-30`), repeated byte-for-byte in the Caddy header
(`apps/web/deploy/Caddyfile.web:13`, pinned by `apps/web/test/harden.test.ts:52-55`).
The generated page is ONE inline `<script>` (the bundle) and ONE inline `<style>`
(`page.ts:131-139`). The page talks to its host only through
`window.ReactNativeWebView` (`packages/core/scene3d-viewer/driver.ts:88-94`) and a
global function the host calls (`driver.ts:840-848`); in a browser tab with no host
it runs standalone (`driver.ts:906-1033`).

**Repro** (2026-12-10, on this branch = main `3cb21d45`): does the generated page run
in a sandboxed `srcdoc` iframe under the web page's CSP? Script
`.tentacle/tmp/web-scene3d-view/csp-srcdoc.ts` (pasted in full below). A Bun server
serves a parent page with the web CSP as a header. The parent creates
`<iframe sandbox="allow-scripts" srcdoc=<renderer.html + a 2-line bridge>>`, then
asks for a poster of `PHYSICS_EXAMPLE`, then `show`, then physics `start`.
Headless Chrome (`--headless=new`, SwiftShader).
Modes: `nohash` = today's CSP. `hash` = today's CSP + `'sha256-…'` of the bundle
and the bridge in `script-src`, and of the page's CSS in `style-src`.

```ts
// Does the generated scene3d page run in a sandboxed srcdoc iframe under the web page's CSP?
// usage: bun csp-srcdoc.ts <nohash|hash|unsafe> — prints the parent's DOM log after Chrome ran it.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PHYSICS_EXAMPLE } from "../../../packages/core/src/scene3d/physics.ts";

const WT = "<repo>/.tentacle/worktrees/web-scene3d-view";
const page = readFileSync(join(WT, "apps/mobile/assets/scene3d/renderer.html"), "utf8");
const mode = process.argv[2] ?? "hash";
const SHIM =
  "window.ReactNativeWebView={postMessage:function(d){parent.postMessage(d,'*')}};" +
  "parent.postMessage(JSON.stringify({t:'shim'}),'*');" +
  "addEventListener('error',function(e){parent.postMessage(JSON.stringify({t:'err',code:String(e.message)}),'*')});" +
  "addEventListener('message',function(e){if(e.source===parent)window.__tentacleScene3d(JSON.parse(e.data))});";
const b64 = (s: string) => createHash("sha256").update(s, "utf8").digest("base64");
const js = page.slice(page.indexOf("<script>") + 8, page.lastIndexOf("</script>"));
const css = page.slice(page.indexOf("<style>") + 7, page.indexOf("</style>"));
const srcdoc = page.replace("<body>", `<body><script>${SHIM}</script>`);
const extra = mode === "hash" ? ` 'sha256-${b64(js)}' 'sha256-${b64(SHIM)}'`
  : mode === "unsafe" ? " 'unsafe-inline'" : "";
const extraStyle = mode === "hash" ? ` 'sha256-${b64(css)}'` : "";
const CSP = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'${extra}; style-src 'self'${extraStyle}; img-src 'self' data:; connect-src wss://relay.example; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
const scene = JSON.stringify(PHYSICS_EXAMPLE);
const app = `
const log=(t)=>{const p=document.createElement('p');p.textContent=t;document.body.appendChild(p)};
const f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts');f.width=400;f.height=300;
f.srcdoc=window.PAGE;document.body.appendChild(f);
addEventListener('message',(e)=>{log('msg src-ok='+(e.source===f.contentWindow)+' '+String(e.data).slice(0,60));if(e.source!==f.contentWindow)return;const m=JSON.parse(e.data);
 log('origin='+e.origin+' reply='+m.t+(m.code?':'+m.code:'')+(m.state?':'+m.state:'')+(m.png?' pnglen='+m.png.length:''));
 if(m.t==='physics'&&m.state==='idle')f.contentWindow.postMessage(JSON.stringify({op:'physics',action:'start'}),'*');
 if(m.t==='poster')f.contentWindow.postMessage(JSON.stringify({op:'show',id:'b',scene:${JSON.stringify(scene)},variant:null,background:'#ffffff',marks:{labels:true,measures:false}}),'*');});
f.addEventListener('load',()=>{log('loaded');f.contentWindow.postMessage(JSON.stringify({op:'poster',id:'a',scene:${JSON.stringify(scene)},variant:null,width:200,height:150,background:'#ffffff'}),'*')});
`;
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const p = new URL(req.url).pathname;
    const h = { "Content-Security-Policy": CSP };
    if (p === "/page.js")
      return new Response(`window.PAGE=${JSON.stringify(srcdoc)};`, { headers: { ...h, "content-type": "text/javascript" } });
    if (p === "/slow.png") return Bun.sleep(9000).then(() => new Response("x", { headers: h })); // holds the load: --dump-dom fires on load
    if (p === "/app.js") return new Response(app, { headers: { ...h, "content-type": "text/javascript" } });
    return new Response(`<!doctype html><html><head><meta charset="utf-8"><script src="/page.js"></script><script src="/app.js" defer></script></head><body><img src="/slow.png"></body></html>`, { headers: { ...h, "content-type": "text/html" } });
  },
});
const chrome = Bun.spawn([
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "--headless=new", "--disable-gpu-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--enable-logging=stderr", "--v=0",
  `--user-data-dir=${import.meta.dir}/chrome-profile-${mode}`, "--timeout=12000", "--dump-dom",
  `http://127.0.0.1:${server.port}/`,
], { stdout: "pipe", stderr: "pipe" });
const dom = await new Response(chrome.stdout).text();
const errText = await new Response(chrome.stderr).text();
server.stop(true);
console.log(`mode=${mode}`);
for (const m of dom.matchAll(/<p>([^<]*)<\/p>/g)) console.log("  " + m[1]);
const err = errText.split("\n").filter((l) => /CONSOLE|Refused|Content Security/i.test(l));
for (const l of err.slice(0, 6)) console.log("  console:", l.slice(0, 300));
```

Output (Chrome's extension-noise lines and GL perf notices trimmed):

```
mode=hash
  msg src-ok=true {"t":"shim"}
  origin=null reply=shim
  loaded
  origin=null reply=poster pnglen=3886
  origin=null reply=ready
  origin=null reply=physics:idle
  origin=null reply=physics:running
mode=nohash
  loaded
  console: "Applying inline style violates the following Content Security Policy directive 'style-src 'self''. … a hash ('sha256-bXwxCpWXT9idy8obhvbM4cn8pNz7njEySln3RqW5mnk=') …"
  console: "Executing inline script violates … 'script-src 'self' 'wasm-unsafe-eval''. … a hash ('sha256-eKa4ZGBdP5KZufr7DpDUb7s5hlc0Tep2pTea4lZN484=') …"   ← the shim
  console: "Executing inline script violates … a hash ('sha256-Skhr2UvFfxBtAdzbJLwwtxqMo4jI5psjs0ODuE4If/o=') …"   ← the bundle
```

And `.tentacle/tmp/web-scene3d-view/hash-from-header.ts` (reads the committed page,
`scene3dPageInfo`, `page.ts:93-96`):

```
header sha256 hex: 4a486bd94bc57f106d01dcdb24bc30b71a8ca388c8e69b23b34383b84e087ffa
as CSP base64:     Skhr2UvFfxBtAdzbJLwwtxqMo4jI5psjs0ODuE4If/o=
page bytes: 2906338 gzip: 1019844
```

What this proves:
- **The `srcdoc` frame inherits the parent's CSP, even when sandboxed.** `nohash`
  refuses both inline scripts and the inline style. So the strict policy holds
  inside the frame too: `default-src 'none'`, no fetch except the relay.
- **Exact hashes are enough.** With them: a poster PNG, `ready`, then
  physics `idle → running`. So Rapier's inlined wasm runs under the inherited
  `'wasm-unsafe-eval'`. `frame-src` (falls back to `default-src 'none'`) does not
  block `srcdoc`. The reply origin is `null` (an opaque sandbox).
- **The bundle's CSP hash IS the page header's sha256**, hex → base64. The build can
  derive it from the committed page, with no second source.
- **Size:** the page is 2.9 MB (1.0 MB gzip). It must not go into the entry chunk.

## Implementation

*— claude-opus-5-5, 2026-12-10*

**APPROVED** (owner delegated details; orchestrator decisions below; none weakens an
AGENTS §7 trust rule — see «Trust check»).

### Load-bearing assumption

**The generated page runs unmodified in an opaque-origin `<iframe sandbox="allow-scripts" srcdoc>`
under the web CSP when, and only when, the CSP lists the exact sha256 of its one
inline script and its one inline style.** Proven empirically above (Repro,
`hash`/`nohash`). The policy and the hash input are cited here: `harden.ts:22-30`,
`page.ts:131-139`, and the header hash is `page.ts:90-96` + `gen-scene3d-renderer.ts:42`
(`sha` = sha256 of exactly the inlined `js`).
Unverified: Safari and Firefox. Both implement CSP inheritance for `srcdoc` (HTML
policy container) and hash-sources. The executor re-runs the repro in Safari before
Review (Execution step 9).

### Preconditions

- **Request/reply contract** is shared and typed: `Scene3dRequest` / `Scene3dReply`
  (`page.ts:33-79`). Every request carries the scene as a JSON string, and the page
  re-validates it (`validateScene` client mode, `page.ts:9-11`). Model input is data.
- **The strict reply acceptor** exists and is portable: `parseScene3dMessage(data, pending)`
  (`apps/mobile/src/scene3d-bridge.ts:76-126`). It does exact-key checks, accepts only
  pending ids, and checks the PNG prefix plus bounded decoded PNG bytes.
- **Phone pure modules are reusable on the web.** The web already imports
  `apps/mobile/src/*` pure modules (e.g. `apps/web/src/web-session.ts:50-56`,
  `Session.tsx:12`), with the React/marked/hljs dedupe in `vite.config.ts:65-66`.
  These are React-free:
  - `scene3d-row.ts`: `scene3dRowView` / `scene3dSceneView`. It re-validates args, so
    forged pod args fall back to the generic row (`:135-205`).
  - `scene3d-render-service.ts`: a serial poster queue with a 20 s timeout, ports for
    renderer/files/timers (`:1-26`, `:49-107`). The `files` store is OPTIONAL (`:68`).
  - `scene3d-cache.ts`: an in-memory LRU of 32.
  - `scene3d-live.ts`: `scene3dLiveChrome` (`:112-152`).
  - `scene3d-display.ts`: words and `scene3dFullStatus` (`:75-105`).
  - `theme.ts`: `lightPalette` / `darkPalette` (`:285-286`), with no imports.
- **Core view helpers** the standalone page already uses: `sceneChips`
  (`view.ts:210`), `markControls` / `toggleMarks` / `sceneMarkCounts` /
  `marksKey` / `SCENE3D_MARKS_DEFAULT` (`labels.ts:19-65`), `physicsControls`
  (`physics-view.ts:29`).
- **The renderer port is a script today:** `Scene3dRendererPort.inject(script)`
  (`scene3d-render-service.ts:49-53`, call `:199-208`). The phone maps it to
  `injectJavaScript` (`ui/scene3d/Scene3dPosterRenderer.tsx:51-55`). The test fake
  already decodes the script back into the request object
  (`apps/mobile/test/scene3d-render-service.test.ts:12-25`).
- **Web no-persist rule:** `apps/web/src` must not name `localStorage`,
  `sessionStorage`, `indexedDB`, `caches.` or `createObjectURL`
  (`apps/web/test/no-persist.test.ts:13-16`). `srcdoc` strings and `data:` posters
  comply.
- **Harden** fails on any inline script/style in `index.html` (`harden.ts:76-83`). That
  stays true: the hashes only admit the frame's two exact elements.
- **Web render tests** use `renderToStaticMarkup`
  (`apps/web/test/modern-shell-render.test.ts:7-13`).

### Orchestrator decisions

- **OD1 Embedding — sandboxed `srcdoc`, `sandbox="allow-scripts"` only (opaque origin). RECOMMENDED, taken.**
  - Rejected: `allow-scripts allow-same-origin`. The frame would share the web app's
    origin, so a driver bug (labels render model text) could reach the session's
    keys and link.
  - Rejected: a same-origin `src=/scene3d.html`. It needs a per-path Caddy CSP and is
    a second page shape.
  - This is the web equivalent of the phone's `scene3dViewerProps`
    (`scene3d-display.ts:17-19`: offline, scripts + wasm on, our page only). The
    inherited CSP does what `artifactCsp` does on the phone.
- **OD2 CSP — add exact hashes, derived at build time from the committed page.
  RECOMMENDED, taken.**
  - Add `'sha256-<bundle>'` to `script-src` and `'sha256-<page css>'` to `style-src`.
  - Never `'unsafe-inline'`.
  - Rejected: splitting the bundle into an external file (a second page shape, breaks
    «one page»).
  - `harden.ts` grows a pure `scene3dCspHashes(page)` that:
    - extracts the single `<script>` and `<style>` (fails on 0 or ≥2 of either);
    - recomputes sha256 of the script and **fails if it ≠ the header sha**;
    - returns the two sources.
  - `CSP` becomes `webCsp(hashes)`. `scripts/web-build.ts` reads the committed page at
    `SCENE3D_RENDERER_PATH`, the same file the frame embeds.
  - The Caddy header is updated by hand. When the page is regenerated,
    `harden.test.ts` fails and prints the expected header line. Rejected: the
    generator rewriting the Caddyfile (keeps the generator web-agnostic).
- **OD3 Frame bridge — in the driver, not a host shim. RECOMMENDED, taken.**
  - One page, one hash. A host-injected shim would mean a second hash and a host that
    edits the page.
  - New pure `packages/core/src/scene3d/frame-bridge.ts`.
  - Outbound: `ReactNativeWebView` first (phone unchanged). Otherwise, when framed
    (`window.parent !== window`), `parent.postMessage(json, "*")`. Otherwise nothing
    (the TUI's standalone tab is unchanged).
  - Inbound: a `message` listener that accepts only `e.source === window.parent` and a
    string `e.data`. It `JSON.parse`s (a throw is ignored) and calls the existing
    dispatcher (`driver.ts:840-848`).
  - `"*"` is required: an opaque frame cannot name the parent's origin, and the parent
    cannot name the frame's. Only scene data and posters cross, and the user already
    sees both.
  - The page is regenerated (`bun scripts/gen-scene3d-renderer.ts`). The phone's
    poster cache invalidates by stamp (`page.ts:98-101`), as on any regeneration.
- **OD4 Loading — lazy chunk. RECOMMENDED, taken.**
  - A `virtual:scene3d-page` Vite plugin (the `pqWasm` pattern, `vite.config.ts:18-29`)
    exports the committed page as a string.
  - It is reached ONLY through `import("virtual:scene3d-page")`, on the first scene
    row's mount. So the entry chunk grows only by the row code.
  - `script-src 'self'` admits the chunk. The frame's inline script is also checked
    by its CSP hash.
- **OD5 Posters — reuse the phone's render service.** One hidden poster frame,
  serial queue, memory cache only (no `files` port: no persistence on the web).
  - Its port becomes typed: `send(req: Scene3dRequest)`.
  - The phone adapter does `injectJavaScript(scene3dRequestScript(req))`.
  - The web adapter does `frame.contentWindow.postMessage(JSON.stringify(req), "*")`.
  - No behaviour change on the phone. The service tests keep every assertion; only
    the fake gets simpler.
- **OD6 Poster size — fixed 600 CSS px wide** (the mockup's `--wm-scene`) ×
  `devicePixelRatio`, clamped by `scene3dSceneView` (`scene3d-row.ts:174-176`, ≤3×,
  ≤2048), 4:3. The box is CSS `width:100%; max-width:600px`. So a window resize never
  re-renders a poster.
- **OD7 Live — one live scene per page.**
  - Click on a poster → that row goes live. Another poster clicked → the first row
    goes back to its poster.
  - ⤢ moves the live view into a full-window overlay (a new frame, the row back to its
    poster). Esc or ✕ closes it.
  - At most 2 WebGL contexts at once (poster frame + one live). Browsers cap contexts
    (~16), and the driver refuses posters on a page that shows a scene
    (`driver.ts:516`).
- **OD8 Words** come from `scene3dUiWords(navigator.language)` (it, else en, the
  phone's rule). The pointer words are web-specific in both languages:
  - «Clicca per ruotare» / «Click to rotate»;
  - «Trascina per ruotare · rotella per lo zoom» / «Drag to rotate · scroll to zoom».
- **OD9 Grouping** — a scene row that draws (`scene3dRowView` ≠ null) is a block on
  the web, never folded into «Ran N tools». This is a web predicate. The phone's
  `isBlockRow` is untouched.
- **OD10 Physics** — the controls come from the phone's chrome (`scene3dLiveChrome`).
  The scene is paused when the tab becomes hidden (`visibilitychange`), the web
  analogue of the phone's AppState pause (`Scene3dLiveView.tsx:128`). It is also
  paused when the row leaves live (the frame is unmounted).
- **OD11 Keys** — in the full-window overlay only: Esc closes, L / M toggle
  labels / measures (`marksKey`, `labels.ts:40`), the TUI page's keys. In a row, keys
  go to the transcript.

### Trust check (AGENTS §7)

The scene args come from the daemon, possibly from a pod, so they are untrusted.
They are re-validated twice: by the row (`scene3d-row.ts:148-158`, forged args →
generic row) and by the page. They are drawn in an opaque-origin frame under a CSP at
least as strict as the app's (inherited). No new pod→laptop capability. No lasting
approval. Nothing persisted. The CSP gains two hashes that admit exactly our committed
bundle and CSS: no `'unsafe-inline'`, no `'unsafe-eval'`, no new `connect-src`.
Nothing weakens a §7 rule, so there are no owner questions.

### Design

**Data flow (web)**
1. `Session.tsx` maps a `tool` row through `scene3dRowView(row, opts)`. The opts are
   the palette chosen by `matchMedia("(prefers-color-scheme: dark)")`, width 600,
   `devicePixelRatio`, `navigator.language`, and the row's `selected`.
   - `null` → the generic `ToolRow`, unchanged.
   - `newer` → caption plus the update line.
   - `scene` → `<Scene3dRow>`.
2. On its first mount, `<Scene3dRow>` asks the page module
   (`loadScene3dPage()`: the dynamic import, memoised).
   - `<Scene3dPosterHost>` is mounted once in `Session` when the first scene row
     appears. It holds one hidden `srcdoc` frame (off-screen, `aria-hidden`,
     `tabIndex=-1`), opens a service slot, and attaches the port on frame `load`
     with stamp `scene3dPageStamp(page)`.
   - The host's `message` listener forwards `e.data` to `service.receive` only when
     `e.source === frame.contentWindow`. A service `reload()` re-keys the frame.
3. The row requests `view.poster`, subscribes to its key, and draws
   `scene3dBlockBody(state)`: loading, failed, or `<img src=data:…>`.
4. Click (or Enter/Space) on the poster makes the row live. A live frame
   (`srcdoc` = the same page) sends `show { id, scene: canonical, variant, background,
   marks }` on `load`. It accepts replies through `parseScene3dMessage(data, {id})`,
   with the same source check.
   - Status follows `scene3dFullStatus`, with a `SCENE3D_FULL_TIMEOUT_MS` timer.
   - The chrome comes from `scene3dLiveChrome({ live, status, moved, failedLast,
     physics, physicsDropped, hasLabels, measures })`.
   - ↺ sends `reset`. A chip sends `variant` and changes `selected` (new poster key).
   - The labels toggle and «Measures» send `marks`. Physics buttons send `physics`.
   - ⤢ opens the overlay (OD7).
   - The poster stays under the frame until `ready` (frame opacity 0), so there is no
     blank flash.
5. Everything with branching is in `apps/web/src/scene3d-web.ts`, pure (AGENTS §7
   «logic in pure modules»). The `.tsx` files only map it to elements:
   - `isSceneBlock(row)`;
   - the page-level live reducer (`{ key, where: "row" | "full" } | null`, with
     events click / other-click / expand / close / unmount);
   - `frameReply(e, frameWindow, pending)`;
   - `webScene3dWords(locale)`;
   - `rowOptions(dark, dpr, locale, selected)`;
   - `overlayKey(key, state)` → `"close" | "labels" | "measures" | null`.

**Shared truth, both ends:**
- The request/reply types are in `page.ts`.
- The driver's frame bridge is in the new `frame-bridge.ts`.
- The host's side is in `scene3d-web.ts` + `parseScene3dMessage`.

### Files

In dependency order:
1. `packages/core/src/scene3d/frame-bridge.ts` (new, pure): `frameOutbound(win)`
   → a post function or null; `frameInbound(e, win)` → the parsed request or null.
   Export it from `packages/core/src/scene3d/index.ts`.
2. `packages/core/scene3d-viewer/driver.ts` — `post()` (`:92-94`) uses
   `frameOutbound`. Install a `message` listener calling `frameInbound`, then the
   dispatcher (`:840`).
3. `apps/mobile/assets/scene3d/renderer.html` — **regenerated** by
   `bun scripts/gen-scene3d-renderer.ts`. Never edited by hand.
4. `apps/mobile/src/scene3d-render-service.ts` — port `send(req: Scene3dRequest)`
   (`:49-53`, `:199-208`). Also `apps/mobile/src/ui/scene3d/Scene3dPosterRenderer.tsx:51-55`
   (the adapter) and `apps/mobile/test/scene3d-render-service.test.ts` (the fake,
   `:12-25`, `:404`).
5. `apps/web/build/harden.ts` — `scene3dCspHashes(page)`, `webCsp(hashes)`, and `harden`
   taking the CSP. Also `scripts/web-build.ts` (reads the page, passes the CSP), and
   `apps/web/deploy/Caddyfile.web:13` (the header with the two hashes).
6. `apps/web/vite.config.ts` (the `virtual:scene3d-page` plugin) and
   `apps/web/src/virtual.d.ts` (its declaration).
7. `apps/web/src/scene3d-web.ts` (new, pure).
8. `apps/web/src/transcript/Scene3dRow.tsx` (new: row, poster host, overlay),
   `apps/web/src/screens/Session.tsx` (predicate + `case "tool"`), and
   `apps/web/src/styles.css`: `.s3-*` classes from the mockup, tokens only, box
   `max-width: 600px`, ↺ ⤢ glass buttons, the overlay. No inline `style=`; React
   style props only for runtime opacity, which is CSSOM and allowed.
9. `changelog.d/web-scene3d-view.added.md` — one bullet, e.g. «**3D scenes in the web
   app.** A scene3d reply shows its poster; click to rotate it, switch variants,
   toggle labels and measures, run physics, or open it full window — the same viewer
   as the phone.»

### Failure modes

How each converges:
- **Renderer chunk fails to load** (offline, or a deploy swapped chunk names under an
  open tab).
  - The import rejects. The poster slot calls `unavailable()`, so every pending
    poster fails (`scene3d-render-service.ts:19-20`) and rows show «Can't show this
    scene».
  - The memoised promise is cleared, so the next mount retries.
  - The tool's text stays reachable: the failed row keeps a «details» disclosure with
    the generic summary.
- **CSP hash ≠ page** (page regenerated, build stale): the frame's script is refused,
  no reply comes, the 20 s timeout fails the poster (retryable) and reloads the frame.
  This is prevented upstream: the build derives the hashes from the same file it
  embeds, and the build fails if the header sha ≠ the script's sha. The Caddy header
  is pinned by the test. `vite dev` has no CSP, so it is unaffected.
- **WebGL unavailable or lost:** the page answers `failed:webgl`. The service reloads
  the frame and the poster fails as retryable (existing rules, `:14-15`). A live
  frame shows the failed pill, and clicking again retries.
- **Forged or foreign messages** (another tab, extension, or frame posting to the
  window): rejected by the source check. Anything malformed or with an unknown id is
  `null` from the strict acceptor. This is the acceptor's contract, not data loss.
- **Forged scene args** (a pod): `scene3dRowView` → `null` → generic tool row. The
  page re-validates as well.
- **A live frame silent past 20 s** → `failed` (`scene3dFullStatus`). The poster stays
  and a click retries.
- **Many scenes in one transcript:** a serial queue and an LRU of 32 posters in
  memory. Re-renders after eviction are cheap. Nothing goes to disk.
- **Theme switch:** a new background → a new poster key → re-render. A live view keeps
  its background until it is reopened (documented, not a bug).
- **Wheel over a live scene** zooms (OrbitControls captures it) instead of scrolling
  the page. Only the clicked scene is live, and posters never capture. The hint says
  «scroll to zoom».
- **Tab hidden** → physics paused (OD10). **Row unmounted** (session switch) → the
  frame is destroyed and the live state cleared (reducer `unmount`).
- **Version skew:** a newer spec → the `newer` row (caption + update line). An older
  page with a newer host cannot happen: one build ships both.
- **A non-framed page** (TUI tab, phone): `frameOutbound` returns the RN bridge or
  nothing. The standalone mode is unchanged (pinned by T1).

### Tests

Red before green. A new module first gets an exported no-op stub, so the red is on
the assertion, never on an import error (AGENTS §4). Non-vacuity is checked by
mutation where noted.
- **T1 `packages/core/test/scene3d-frame-bridge.test.ts`** — fake windows.
  - Outbound picks `ReactNativeWebView` when present (even if framed). Otherwise it
    picks `parent.postMessage(json, "*")` when framed. Otherwise null.
  - Inbound accepts only `source === parent` with string data that is valid JSON.
    Another source, non-string data, or bad JSON → null.
  - Mutation: drop the source check → a test fails.
- **T2 `packages/core/test/scene3d-renderer-page.test.ts`** (existing) stays green
  after regeneration (asset = generator). Add: the page's bundle contains the frame
  bridge (a marker the driver exports, e.g. the listener's `"message"`) — a wiring
  pin.
- **T3 `apps/mobile/test/scene3d-render-service.test.ts`** — the fake records the
  `send(req)` requests. All existing assertions are unchanged and green (no
  behaviour change). `scene3d-wiring.test.ts` adds a source pin: the phone adapter
  maps `send` to `injectJavaScript(scene3dRequestScript(req))`.
- **T4 `apps/web/test/harden.test.ts`**:
  - `scene3dCspHashes(committed page)`: the script hash = base64 of the header sha.
  - A page whose script was altered but whose header was not → throws. Two `<script>`
    → throws. No `<style>` → throws.
  - `webCsp` has both hashes, and still no `'unsafe-inline'`/`'unsafe-eval'`
    (update `:38-49`).
  - The Caddy header = `webCsp(hashes of the committed page)` + `frame-ancestors`
    (update `:52-55`). Red first: today's Caddyfile lacks the hashes.
- **T5 `apps/web/test/scene3d-web.test.ts`** — the pure module.
  - `isSceneBlock`: a done scene3d row with valid args → true. Running, error, denied,
    or forged args → false.
  - `groupRows(…, isSceneBlock-aware predicate)` keeps a scene out of a group.
  - The live reducer: click A → A live; click B → B live, A off; expand → full;
    close → null; unmount of a non-live key → unchanged.
  - `frameReply` source check.
  - `webScene3dWords` it/en.
  - `rowOptions`: width 600, dpr clamp.
  - `overlayKey`: Esc, L, M, and modifier keys ignored.
  - Mutation: make the reducer keep two live keys → a test fails.
- **T6 `apps/web/test/scene3d-render.test.ts`** (`renderToStaticMarkup`):
  - a scene row renders the caption «Title · 3D», a poster button whose
    `aria-label` is the a11y label, and one chip per preset;
  - a forged row renders the generic tool row;
  - no `<iframe>` before activation.
- **T7 wiring pin** (source test): `apps/web/src` reaches the page ONLY through
  `import("virtual:scene3d-page")` (no static import), so the entry stays small.
  `no-persist.test.ts` stays green.
- **Live check (Execution, not gate):** re-run the Repro with the parent page
  replaced by the built `dist/` served with the Caddy CSP header. Expect a poster,
  `ready`, and physics `running`. Do it in Chrome, and in Safari (manually or via
  `safaridriver`). Paste the output.

### Validation

- `bun run check` green against the lint baseline (clean).
- **Web bundle size, before/after.** Run `bun run web:build` on `main` HEAD before
  any edit and again at the end. Report each `dist/assets/*` file (bytes + gzip):
  - the entry chunk (expected: + row code only);
  - the new lazy page chunk (expected ≈ 2.9 MB raw, ≈ 1.0 MB gzip, plus string-escape
    overhead).

  The planner could not run the build in its sandbox, so «before» is the executor's
  first step.
- The `web:build --verify` reproducibility check still passes, with the lazy chunk
  included.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check re-run first** (branch base `82ac6847`, before any edit):
`csp-srcdoc.ts hash` → `poster pnglen=3886`, `ready`, `physics:idle`, `physics:running`;
`nohash` → both inline scripts and the inline style refused. Holds.

**Bundle «before»** (`bun run web:build` on the base, after `bun install
--frozen-lockfile` in the worktree — the build needs `apps/mobile`'s `expo/tsconfig.base`,
an environment step, no code): `index-*.js` 1,310.50 kB (gzip 455.35), `style-*.css`
9.74 kB (2.88).

**As built, in plan order** (red = run on the no-op stub / old code, on assertions):
1. `packages/core/src/scene3d/frame-bridge.ts` (new, exported from `index.ts`):
   `frameOutbound(win)` (RN bridge → framing parent `postMessage(json,"*")` → null) and
   `frameInbound(e, win)`. T1 `scene3d-frame-bridge.test.ts`: red 3 fail / 6 pass on the
   stub → green 9/9.
2. `driver.ts`: `post()` uses `frameOutbound(window)`; the dispatcher is a named
   `dispatch`, assigned to the global AND called from a `message` listener through
   `frameInbound`.
3. Page regenerated (`bun run scripts/gen-scene3d-renderer.ts`, the same script; the bare
   `bun scripts/…` form was refused by the permission prompt). T2 pin
   `addEventListener("message"` added: red on the old page (0 occurrences, and the
   fresh-build check failed) → green 19/19 with T1. New header sha → CSP
   `'sha256-3G1iT961T3zcTFEfRSIwP8lvPalzZOUwe29H8BXOmKU='`; the CSS hash is unchanged
   (`bXwx…mnk=`, as in the Repro).
4. Render service port `send(req: Scene3dRequest)`; phone adapter
   `send: (req) => view.current?.injectJavaScript(scene3dRequestScript(req))`. The fake
   records the request objects; every existing assertion unchanged; T3 pin added to
   `scene3d-wiring.test.ts`. 28/28.
5. `harden.ts`: `scene3dCspHashes(page)` (one bare `<script>`/`<style>` each, header sha
   = script sha else throw), `webCsp(hashes)`, `harden({html, files, csp})`;
   `web-build.ts` reads `SCENE3D_RENDERER_PATH`; Caddy header updated. T4: red 5 fail on
   the stub; then only the Caddy pin red (it prints the line to paste) → green 11/11.
6. `vite.config.ts` `virtual:scene3d-page` plugin + `virtual.d.ts` declaration.
7. `apps/web/src/scene3d-web.ts` (pure). T5 red 14 fail / 3 pass on the stub → green 18/18.
8. `transcript/Scene3dRow.tsx` (`TranscriptTool` → scene row or generic row; `LiveFrame`;
   `FullOverlay`; `Scene3dPosterHost`), `Session.tsx` (`useReducer(webLiveReduce)`, the
   scheme via `matchMedia`, `navigator.language`, `groupRows(…, isWebBlockRow)`, the host
   mounted while a scene row exists), `Rows.tsx` (`ToolDetails` exported), `styles.css`
   `.s3-*` (existing tokens only; frame visibility is `[data-shown]`, no style attribute).
   T6 red 2 fail on the stub (always the generic row) → green; T7 lazy pin green.
9. Changelog fragment `changelog.d/web-scene3d-view.added.md` (changelog tests 21/21).

**Drift from the Implementation (why):**
- `frameInbound` also refuses a TOP-LEVEL page (`parent === self`), not only a foreign
  source: stricter, so the TUI tab and the phone never take a message as a request.
- Reducer events are `click` (another key = the plan's «other-click») / `expand` /
  `close` / `release` / `unmount`. `release` is new: a live frame that FAILED returns
  its row to the poster without closing an overlay; `unmount` clears row or overlay.
- More branching moved out of the `.tsx` into `scene3d-web.ts` than listed (AGENTS §7):
  `frameData` (the poster host's source check), `isWebBlockRow`, `liveUpdates`
  (variant/marks after `show`), `visibilityRequest`, `memoLoad`. `overlayKey(e, has)`
  takes the modifier flags and which mark controls exist (L/M only when the scene has
  them, the TUI page's rule).
- The overlay is a `<dialog open>` (Biome `useSemanticElements` refuses `role="dialog"`
  on a div), rendered by its row.
- English base chip is «Default» (a T6 expectation fixed before green; not a code change).

**Mutations (each reverted, re-run green):**
- T1: drop `e.source !== parent` → `(fail) frameInbound > another source is refused`.
- T3: adapter `injectJavaScript(JSON.stringify(req))` → `(fail) … renderer port injects
  the request as the page's one-call script`.
- T4: skip the header-sha check → `(fail) … a page whose script was altered under an
  unchanged header fails`.
- T5: `click` keeps the previous key (`s ?? {…}`) → `(fail) webLiveReduce … click B → B
  live, A back to its poster`.
- T7: a static `import … from "virtual:scene3d-page"` in `Scene3dRow.tsx` → `(fail) the
  page chunk stays lazy (T7)`.

**Validation:**
- Bundle «after»: `index-*.js` 1,363.69 kB (gzip 474.74; +53 kB / +19.4 kB gzip: the row
  code plus the phone's scene3d modules and core's scene3d view/validate the entry did
  not have), `style-*.css` 12.31 kB (3.42), lazy `_virtual_scene3d-page-*.js` 2,907.99 kB
  (gzip 1,020.16). `dist/index.html` has the hashed CSP meta, no reference to the page
  chunk. `web:build --verify`: two runs `1e48c355…d467`, «reproducible: OK».
- **Live check, Chrome** (`.tentacle/tmp/web-scene3d-view/live-check.ts`): the BUILT
  `dist/assets` served with the Caddyfile's exact CSP header; an external harness module
  imports the real lazy chunk and frames it `sandbox="allow-scripts"` + `srcdoc`, NO shim
  (the driver's own bridge):
  ```
  csp=default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'sha256-3G1iT961T3zcTFEfRSIwP8lvPalzZOUwe29H8BXOmKU='; style-sr…
  chunk=_virtual_scene3d-page-D88zMrW_.js
    loaded
    origin=null reply=poster pnglen=3886
    origin=null reply=ready
    origin=null reply=physics:idle
    origin=null reply=physics:running
  ```
  No CSP violation logged.
- Typecheck (project-scoped): `tsc -p apps/web`, `-p packages/core/scene3d-viewer`,
  `-p apps/mobile`, and a scratch config over the changed root files: clean. Biome on
  every changed file: clean. Narrow tests: web 177/177; core page + bridge + phone
  service + wiring 47/47; adjacent scene3d tests (core/cli/tui/mobile) 139/139.
- **Phone unchanged, on the simulator** (the regenerated page + the new port, iOS 26):
  `scripts/e2e-gate.sh <sim> --only 58-scene3d-physics` → `58-scene3d-physics PASS 75 s`,
  `GATE PASS — 1 passed, 0 failed`. A no-regression check, not a red/green pair (the
  phone's behaviour is not meant to change).

**Not verified / known limits:**
- **Safari / Firefox** not run (no `safaridriver` automation here). Verify: serve the
  harness with `live-check.ts`'s server and open its URL in Safari, expect the same five
  lines.
- The full web app with a live session (poster → click → overlay) was not driven end to
  end; the live check covers the page, chunk, CSP and bridge, the unit/render tests the
  row logic.
- Keys in the overlay: once the user clicks INTO the frame, the (cross-origin) frame has
  keyboard focus, so Esc / L / M reach us only while focus is on the app; ✕ and the chips
  always work.
- A failed lazy chunk (offline) fails every poster; the loader forgets the failure, but
  the service stays `down` until the poster host remounts (session switch, or the last
  scene row leaves). Clicking a failed poster does not by itself retry the chunk.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model family as the planner, a
different model from the executor (DeepSeek), so the planner's blind spots may survive)

**Verdict: APPROVE-WITH-NITS** (no HIGH/MEDIUM).

**Gate (re-run here):** `bun run test` 26,895 pass / 24 skip / 0 fail (the diff adds no
skip); `bun run lint` clean; `bun run typecheck` clean. Touched files: 82/82 pass.
Phone: `scripts/e2e-gate.sh <sim> --only 58-scene3d-physics` → `GATE PASS — 1 passed,
0 failed` (74 s). This shows no regression. It is not a red/green pair: the phone's
behaviour is meant to stay the same.

**Mutations (each reverted; `git status` clean afterwards):**
- `frameInbound` without the source check: T1 fails (1 test).
- `frameData` without the source check: T5 fails (1 test).
- `scene3dCspHashes` without the header-sha check: T4 fails (1 test).

**Premises:**
- TRUE: the strict acceptor, the port seam, the optional `files`, the `check()` memo
  (`scene3d-row.ts:100-115`, so it is cheap to call `isSceneBlock` four times per
  render), and the no-persist rule.
- The CSP hash premise: the page has 0 CR and 0 NUL bytes, so the browser's
  normalisation leaves the hashed text unchanged. It has no `style=`/`innerHTML`;
  `.cssText` is CSSOM, which CSP allows.
- Executor's Chrome live check: poster, `ready`, physics `running` under the Caddy
  header.

**Attacks tried:**
1. A forged or foreign `postMessage`, either way. Refused by the source checks plus the
   strict acceptor with pending ids. Holds.
2. The hash also admits the bundle in the parent app. It needs an HTML injection that
   already exists. The bundle's listener does nothing at top level
   (`framingParent` → null). Negligible.
3. Esc collision with the composer's stop: the composer's Esc applies only to the
   focused textarea, and clicking ⤢ moves focus. Holds.
4. Privacy scan of the added lines: no IPs, hosts, users or key paths.

**Nits (LOW):**
- `Scene3dRow.tsx` `FullOverlay`: the dialog is non-modal and the window `keydown` does
  not check the target. If the user tabs into the composer behind it, L/M are swallowed.
- Safari/Firefox remain unverified (load-bearing assumption, OD1). The full web app path
  (poster → live → overlay) was not driven end to end.
- A failed lazy chunk leaves posters failed until the host remounts (documented).

**Executor:** followed the plan. Drift is documented and honest, and limits are stated
plainly.
