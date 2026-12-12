# fix/browser-click-coords — Clicks in screenshot space, instant scroll, loading tab, stale refs, outline pages

> **Status:** done (merged 9280966e4; live use PASS 2026-12-12)
> **Branch:** `fix/browser-click-coords`
> **Size:** M · **Blast:** cross-module · **Suited:** Opus executes; standard Review, fresh context preferred (the click path feeds the action classifier)
> **Changelog:** `changelog.d/browser-click-coords.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-12*

A real run of Qwen4 on Il Messaggero (the owner's session log, analysed in `.tentacle/tmp/browser-feedback/REPORT.md`, 12/12; extension 0.3.1, pre-E3 CLI) shows five defects. The owner approved fixing them as one task («ok a 1», «aggiungiamo anche paginazione»).

1. **Coordinate clicks miss by the screenshot scale.** The model clicks at pixels of the image it saw (768×361). The extension treats `x,y` as CSS viewport pixels: `doc.elementFromPoint(msg.x, msg.y)` at `apps/browser-extension/src/page.js:635`. On a ~1919×902 CSS viewport every click therefore lands about 2.5× up and to the left. Six coordinate clicks hit article headings, never the intended ad-bar close or gallery arrow. Every click by ref worked. Nothing tells the model the scale: the `shot` reply is `{mimeType, data, via}` (`ops.js:405`), and the tool text is `screenshot of tab N · W×H` (`packages/tools/src/browser.ts:1185`). The click description says «page coordinates `x`,`y`» (`browser.ts:862`), which is ambiguous. OWNER RULE: no magic number for one screen. Derive the mapping per screenshot from measured numbers.
2. **Smooth-scroll pages report the previous position.** `se.scrollTo({ top })` (`page.js:838`) and `scrollIntoView({ block, inline })` (`page.js:822`) pass no `behavior`, so a page with `html{scroll-behavior:smooth !important}` animates. `scrollState()` is read immediately afterwards (`page.js:842`), so `moved` is 0. The tool then wrongly suggests «pass a `ref`» (`browser.ts:1033-1036`). Each report lags one call behind (REPORT §2).
3. **A loading tab is called a «browser or extension page».** `isTouchable(t.url ?? t.pendingUrl)` (`ops.js:89`). A new tab that has not committed has `url === ""`, and `??` does not fall back on `""`.
4. **Stale refs don't say why.** The error is `unknown or stale ref eN: read the outline again` (`page.js:630`). The cause was a navigation, which gives a new document and an empty ref map. E3's `navigated to …` line (`browser.ts:826`) doesn't say that the old refs are gone.
5. **The outline is capped at 400 elements with no way to page.** `OUTLINE_MAX = 400` (`page.js:7`). The walk counts on past the cap (`page.js:655`) and the only advice is «narrow with `selector`» (`page.js:665`). Separately, `maxChars` cuts the text (`page.js:736`) well before 400 elements, and what it cut is lost. The cap was hit 4× in the run. E2 in `docs/eval/browser-efficiency.md:291,427` plans `cursor` for its future `snapshot`, but there is no feat doc for it. This task ships an outline cursor now, and E2 reuses it.

**Repro:** the evidence is the session log analysed in the REPORT (lines L41, L84–L104, L200–L217 for item 1; L124–L141 for item 2; L18–L22 for item 3; L229–L237 for item 4; L53/L100/L165/L253 for item 5). The executable repros are the red tests under **Tests**. Run them on this branch before any edit and paste the failing output into Execution.

## Implementation

*— claude-opus-5-5, 2026-12-12* — **APPROVED** (owner delegated the details, 12/12; no §7 trust rule is weakened, see Preconditions)

### Load-bearing assumption

**The image the model sees has exactly the pixel size the daemon measured, and it covers exactly the tab's viewport.**
- Size: `shoot` measures the final bytes with `inspectImageFile` (`browser.ts:1175`) and stores only that one variant (`variants: { high }`, `browser.ts:1177`). The tool result hands the model `put.high.ref` (`browser.ts:1186`). The store makes `low` the same entry when none is given (`packages/daemon/src/attachment-store.ts:465`). So `info.width × info.height` is the model's pixel space.
- Coverage: both capture paths take the visible viewport with no clip (`captureVisibleTab`, `ops.js:384`; `Page.captureScreenshot` with no `clip`, `ops.js:396`), and `scaleJpeg` scales uniformly (`ops.js:55-60`).
- So `css = shot_px × (innerWidth / imgWidth)`, and likewise for y, holds at ANY device pixel ratio or zoom. Both factors are measured; neither is assumed.
- The design does not trust this blindly. When the measured x and y ratios disagree, or pinch-zoom is active, coordinates are refused for that shot (Failure modes F2, F3). A wrong guess therefore becomes a refusal, never a misaimed click.

### Preconditions

- A ref is per element and stable across reads within one document: a `WeakMap` element→ref plus a counter (`page.js:83-94`). Outline pages issue consistent refs.
- One `createPage` instance per document. It is guarded by `globalThis.__tentaclePage` (`page.js:871-903`), so a new document gets a new instance with an empty ref map. A per-instance random nonce identifies the document.
- Hub ops are plain `z.object`s, which strip unknown fields (`packages/browser/src/link-schema.ts:91-150`), and the hub link is versioned separately (`BROWSER_LINK_VERSION = 1`, `link-schema.ts:6`). New optional fields are additive, as `retitle` was (`link-schema.ts:94`). No `@tentacle/protocol` change, so no `protocol.d/` note.
- The click is still probed and then acted on, with the approved `expect` facts (`browser.ts:878-896`, `page.js:745-766`). The mapping happens BEFORE the probe, so the classifier sees the facts of the element actually under the mapped point. The page re-checks the view atomically with `elementFromPoint`. §7 trust rules are untouched: the gate, the broker and the facts are unchanged, and the browser tool runs where it ran.
- Per-session per-tab daemon state already exists as `Map<session, Map<tab, …>>` (`browser.ts:272-295`, `mapOf`). The shot transform is one more such map. It is memory only, never persisted.

### Design

#### Orchestrator decisions (owner delegated; recommended option taken)

- **D1: who maps.** The daemon (`browser.ts`) owns the transform. The extension only measures. Rejected: mapping in the extension, which would need the image size it never sees after `scaleJpeg`.
- **D2: which shot.** `browser_click` `x,y` are ALWAYS pixels of the tab's latest `browser_shot`. An optional `shot` id (e.g. `"s3"`, printed in the shot result) lets the model say which shot it means. An id that isn't the latest is refused as stale. With no shot taken in this daemon's lifetime, x,y are refused: «x,y are pixels of a browser_shot image — take one first, or pass a `ref`». Raw CSS coordinates are no longer accepted. This is pre-public: no compat.
- **D3: staleness.** It is checked in the page, at resolve time, against the view recorded at capture: document nonce, `scrollX/scrollY` (±1 px), `innerWidth/innerHeight`. A mismatch is refused with what changed («the page scrolled / was resized / navigated since screenshot s3: take a new browser_shot or pass a ref»). Rejected: re-capturing silently.
- **D4: scroll.** Use `behavior: "instant"` on `scrollTo` (both the element and the `view.scrollTo` fallback, as an options object) and on `scrollIntoView`. An explicit behavior overrides CSS `scroll-behavior`, `!important` included. Rejected: polling until the scroll settles, which costs time and has no clean bound.
- **D5: pagination.** The cursor is an opaque string `<nonce>.<selhash>.<offset>`. The page is bounded by BOTH `OUTLINE_MAX` (400) AND the char budget. The next cursor is the first element NOT shown, so `maxChars` can no longer lose elements.

#### 1. Screenshot-space clicks

- **`page.js`**
  - New `kind: "view"` returns `{ doc: nonce, w: innerWidth, h: innerHeight, sx: scrollX, sy: scrollY, dpr: devicePixelRatio, vv: visualViewport?.scale ?? 1 }`.
  - `resolve(msg)` with `x,y` and a `msg.view` first compares the live view with `msg.view` (D3), then calls `elementFromPoint`.
  - `x,y` without `msg.view` is refused. Only the new daemon sends them, always with `view`.
- **`ops.js` `shot`**
  - Calls `pageOp(tab, {kind:"view"})` before and after the capture. It returns `view` only if the two measurements match. Otherwise it returns `view: null` with `viewNote: "the page moved during the capture"`.
  - A failed `view` (an old page or no receiver) also gives `view: null`. The picture is never failed because of it.
- **`browser.ts` `shoot`**
  - Reads the measured image size (`info.width/height`) and the `view`.
  - Computes `kx = view.w / info.width` and `ky = view.h / info.height`.
  - Accepts the shot for coordinates only if `|kx − ky| / max(kx,ky) ≤ 0.03` and `view.vv === 1`. Then it stores `{ id: "s<n>", kx, ky, view }` in `shotsBy(session).get(tab)`.
  - The result text says: `screenshot s3 of tab N · 768×361 px (viewport 1919×902 CSS px, ×2.5, DPR 1) · browser_click x,y are pixels of THIS image`.
  - When the shot is not accepted, the text says `coordinates unavailable for this shot (<reason>) — click by ref`, and the stored transform for the tab is cleared.
- **`browser.ts` click**
  - With `x,y`: look up the transform for `input.shot` or the latest one.
  - Map `cx = round((x + 0.5) × kx − 0.5)`, clamped to `[0, view.w − 1]` (likewise y). The half-pixel centre makes the mapping stable at any ratio.
  - Out-of-image input (`x ≥ imgW`, `y ≥ imgH`, negative) is refused with the image size.
  - Send `{x: cx, y: cy, view}` in both the probe and the act.
  - The result line names the point: `clicked "…" at (608,337) in s3 → CSS (1520,843)`.
- **Descriptions** (`browser_shot`, `browser_click`) say plainly: «`x`,`y` are pixels of the latest `browser_shot` image of that tab (optionally `shot` = its id), not CSS pixels; a scroll, resize or navigation since that shot invalidates them».

#### 2. Instant scroll

- `page.js:822`: `scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" })`.
- `page.js:838-839`: `se.scrollTo({ top, behavior: "instant" })`, falling back to `view.scrollTo({ top, behavior: "instant" })`.
- `browser.ts:1033`: the «inner panel, pass a ref» hint appears only when `moved === 0` AND the request could have moved the page. That means not `to:"up"/"top"` with `atTop`, and not `to:"down"/"bottom"` with `atBottom`. Those cases say `already at top/bottom`.

#### 3. Loading tab

- `ops.js:89`: `const url = t.url || t.pendingUrl`.
- A tab with `status === "loading"` and no touchable `url || pendingUrl` (e.g. `about:blank` before commit) gets `still loading — read it again in a moment`.
- Only a settled non-http(s) tab gets «browser or extension page».

#### 4. Stale refs

- `page.js:630`: when `refs.size === 0` (the document was replaced), say `ref eN is from a previous page (it navigated or reloaded): refs are per page — read the outline again`. Otherwise say `ref eN is gone (the element was removed or the page changed): read the outline again`.
- `browser.ts:826`: append ` · refs from before are gone` to the `navigated to …` line.

#### 5. Outline pagination

- **`browser_read`** gets `cursor?: string` (outline mode only; ignored with a note in other modes). It goes on the hub op `read.cursor`.
- **`outline(root, dropped, {cursor, budget})`**
  - Walks in the same tree order.
  - Skips `offset` visible elements.
  - Emits lines until 400 lines or until the next line would overflow `budget`.
  - Keeps counting `total`.
- **Header**, placed first so `maxChars` cannot remove it:
  - `[outline: elements a–b of total; N more — pass cursor "<token>"]` when more remain.
  - `[outline: elements a–b of total]` on the last page.
- **Cursor checks**
  - The token's nonce must be this page's: else `that cursor is from a previous page (it navigated): read the outline without cursor`.
  - The selhash must match the current `selector`: else `that cursor belongs to another selector`.
  - The offset must be ≤ `total`: else `the page shrank since that cursor: read again without cursor`.
- In outline mode `read` no longer slices the outline body with `text.slice(0, budget)`, because the walk already honours the budget.
- The `browser_read` description mentions `cursor`.
- In `docs/eval/browser-efficiency.md`, E2 row, add one line: «the outline `cursor` shipped in fix/browser-click-coords; `snapshot` reuses it».

#### Extension version

`manifest.json` goes from 0.4.0 to **0.5.0**: new op kind `view`, new fields.

### Files

1. `packages/browser/src/link-schema.ts`: `read.cursor?: string(max 128)`, `click.view?` (object of the measured numbers).
2. `apps/browser-extension/src/page.js`: `view` kind, nonce, `resolve` view check, stale-ref wording, instant scroll, outline cursor/budget.
3. `apps/browser-extension/src/ops.js`: `touchable` `||` plus the loading message, and `shot` measuring the view before and after.
4. `apps/browser-extension/manifest.json`: version 0.5.0 (and the version pinned in `test/manifest.test.ts`, if any).
5. `packages/tools/src/browser.ts`:
   - `shotsBy` map, `shoot` transform plus text;
   - click `shot`/mapping/refusals/result line;
   - scroll hint;
   - `navigated` line;
   - read `cursor`;
   - descriptions.
6. `packages/cli/src/browser-host.ts`: only if it re-validates/forwards ops field by field (check with `rg "maxChars" packages/cli/src/browser-host.ts`).
7. `docs/eval/browser-efficiency.md` (one line), `changelog.d/browser-click-coords.fixed.md`.

### Failure modes

- **F1: old extension (≤0.4.0), new daemon.** There is no `view` in the shot reply, so no transform. x,y clicks are refused: «update the browser extension (`tentacle browser setup`) to click by coordinates; or pass a ref». The cursor on an old page is ignored there, so page one comes back: the header lacks the `elements a–b` form, and the daemon says «this extension cannot page the outline — update it». Never a silent misaim.
- **F2: x and y ratios disagree** (a capture that doesn't match the viewport, a cropped debugger shot, a browser that captures differently). Coordinates are refused for that shot. The text says why.
- **F3: pinch-zoom (`vv ≠ 1`).** Refused, as in F2. Desktop pinch is rare, and refusing is honest.
- **F4: the page scrolls, resizes or navigates between shot and click** (including lazy-load reflow that scrolls). The page refuses at resolve time (D3). A layout reflow WITHOUT scroll is still caught by the existing `expect` facts check between probe and act (`page.js:750-756`). Between shot and probe a reflow is not detectable, and the result line names what was clicked. That residual is stated in the descriptions.
- **F5: page moved during capture.** `view` is null, coordinates are unavailable for that shot, and taking another one is suggested.
- **F6: daemon restart.** The map is memory only, so «take a browser_shot first». This converges.
- **F7: tab closed / reopened** (aliases, `browser.ts:382`). The transform is keyed by the resolved tab id. A reopened tab has a new document, so a new nonce: refused as navigated.
- **F8: smooth-scroll page with `instant`.** The scroll is synchronous, and `moved` is truthful. On an inner-scroller app `moved` is truly 0, and the hint stays.
- **F9: the outline changes between pages (SPA mutation, same document).** Elements may shift by a few positions (a gap or a repeat). Refs stay valid because they are per element. The header says «if the page changed, elements may shift». Navigation is caught by the nonce.
- **F10: empty or tiny outline, cursor = total.** It returns `[outline: no more elements (total)]`, not an error.
- **F11: a single line longer than the budget.** At least one line is always emitted, clipped by `clip(…, 80)` as today, so the cursor always advances (no infinite paging).

### Tests

Each test is written RED first on this branch's base. The fakes are the ones already in `apps/browser-extension/test/{page,ops}.test.ts` and the browser tool tests in `packages/tools/test/` (`rg -l "createBrowserTools\|op: \"shot\"" packages/tools/test`).

- **Mapping matrix (`packages/tools/test`, the fake hub):**
  - Cases: viewports {375×667, 768×1024, 1280×720, 1919×902, 2560×1440} CSS × DPR {1, 2, 3} × detail {low (768 edge), high (1568 edge)}.
  - The fake hub's `shot` returns a JPEG of `round(w·dpr·k)` × `round(h·dpr·k)` (k = the edge fit) and the matching `view`.
  - Property: clicking the image's pixel centre of a CSS target point P lands within ±1 CSS px of P.
  - The corner cases (0,0) and (imgW−1, imgH−1) land inside the viewport.
  - The REPORT case is named: a 768-px shot of a 1919-px viewport maps (608,337) to ≈(1519,842).
  - RED today: the op carries raw (608,337).
- **Refusals (tools):** x,y with no shot; stale `shot` id; out-of-image x; ratio mismatch (F2); `vv: 1.5` (F3); `view: null` (F1/F5). Each returns its message and sends NO click op (assert on the fake hub's op log).
- **Probe and act carry the same mapped point and `view`** (tools): assert both ops.
- **page.js view check:**
  - With `msg.view` whose `sy` differs from the live `scrollY`: refused «scrolled», and `elementFromPoint` is NOT called.
  - Nonce differs: «navigated».
  - Equal: clicks.
- **ops.js shot:**
  - The fake `chrome.tabs.sendMessage` answers `view` twice: identical gives `view`; different gives `view: null` plus a note.
  - A `sendMessage` reject still returns the picture.
- **Instant scroll (page.js):**
  - A fake `scrollingElement.scrollTo` applies the new top ONLY when `behavior === "instant"`, else on a later tick (lazy, like CSS smooth).
  - Assert `moved` equals the step on the first call. RED today: `moved: 0`.
  - The same for `scrollIntoView`.
- **Scroll hint (tools):** `moved 0` with `atBottom` and `to:"down"` says «already at bottom», not «pass a ref».
- **Loading tab (ops.js):**
  - `chrome.tabs.get` → `{url: "", pendingUrl: "https://x/", status: "loading"}` is touchable. RED today: «browser or extension page».
  - `{url: "", pendingUrl: undefined, status: "loading"}` gives «still loading».
- **Stale ref wording (page.js):** an empty ref map says «previous page»; a removed element says «gone».
- **Navigated line (tools):** contains «refs from before are gone».
- **Outline pagination (page.js):**
  - 950 visible buttons: page 1 has 400 lines plus a header with a cursor. Following the cursors yields every ref exactly once, in tree order, over 3 pages.
  - With `maxChars` small, page 1 stops early and page 2 starts at the first unshown element (no loss). RED today: elements beyond the cut are unreachable.
  - Nonce-mismatch cursor: «previous page». Selector mismatch: refused.
  - cursor = total: «no more».
  - One giant line still advances.
- **Non-vacuity (§9):**
  - Mutate `kx` to 1: the matrix goes red.
  - Drop `behavior: "instant"`: the scroll test goes red.
  - Revert `||` to `??`: the loading test goes red.
  - Record all three in Execution.
- **Journey:** single client (the daemon tool ↔ extension), so no cross-client journey test is required (§8). The live use below is the journey.

**Live use (after merge, by the orchestrator):** a real session on Il Messaggero with extension 0.5.0:
- scroll a smooth-scroll live-blog page (`moved` is correct on the first call);
- `browser_shot`, then click a headline by the shot's pixel coordinates (it lands on that headline);
- read the homepage outline through all its pages with `cursor`.

## Execution

*— claude-opus-5-5, 2026-12-12*

**Load-bearing check (re-run first): HOLDS.** `shoot` stores one variant (`variants: { high }`) and `putTool` aliases `low` to it (`attachment-store.ts:465-466`); `inspectImageFile` refuses (never rescales) an image over `maxEdge` (`core/src/image-file.ts:261`); both capture paths are unclipped (`ops.js` `captureVisibleTab` / `Page.captureScreenshot` with no `clip`).

**Red first** (before any production edit):
- `packages/tools/test/browser-coords.test.ts` (new): `13 fail / 1 pass` (the pass is the ref-click control).
- `apps/browser-extension/test/page.test.ts`, 10 new tests: `10 fail`.
- `apps/browser-extension/test/ops.test.ts`, 2 new tests: `2 fail`.

**As built, in dependency order:**
1. `packages/browser/src/link-schema.ts`: new `ShotView` (`doc,w,h,sx,sy`, optional `shot` id); `read.cursor?` (≤128); `click.view?`.
2. `apps/browser-extension/src/page.js`:
   - a per-instance `nonce`;
   - `kind: "view"`;
   - `resolve` refuses x,y with no `view`, and checks the view (navigated / resized / scrolled ±1 px) BEFORE `elementFromPoint`;
   - stale-ref wording: an empty ref map → «previous page», otherwise → «gone»;
   - `behavior: "instant"` on `scrollIntoView`, `scrollingElement.scrollTo` and the window fallback (now an options object);
   - `outline()` pages by offset, 400 lines and budget (one header-room reserve of 200 chars; at least one line). `read` returns `outline: {from,to,total,next?}` and no longer slices the outline text.
3. `apps/browser-extension/src/ops.js`:
   - `touchable` uses `url || pendingUrl`, with «still loading» for a loading tab with no URL or `about:blank`;
   - `shot` measures `view` before and after the capture. Equal → `view`; different → `view: null` + «the page moved during the capture»; a failed measure → `view: null` + note. The picture never fails because of it.
4. `apps/browser-extension/manifest.json`: 0.5.0. No test pins the version.
5. `packages/tools/src/browser.ts`:
   - pure `fitShot` / `mapShotPoint` / `toCss` at module level;
   - per-session `shotsBy` + `shotSeq`;
   - the `shoot` text (`screenshot sN of tab T · W×H px (viewport …, ×k, DPR d) · browser_click x,y are pixels of THIS image`, or `coordinates unavailable for this shot (<reason>) — click by ref`);
   - click `shot?`, mapping before the probe, refusals, and the `at (x,y) in sN → CSS (cx,cy)` result;
   - the scroll hint, the `refs from before are gone` suffix, and read `cursor` (with the old-extension note and the «outline only» note);
   - the descriptions.
6. `packages/cli/src/browser-host.ts`: unchanged. It forwards the `HubOp.safeParse` output, so the schema fields are enough.
7. `docs/eval/browser-efficiency.md` (the E2 row) and `changelog.d/browser-click-coords.fixed.md`. No `@tentacle/protocol` change, so `protocol.json` is untouched and there is no `protocol.d/` note.

**Drift from Implementation (and why):**
- **Matrix tolerance.** The plan's «±1 CSS px» cannot hold once one image pixel spans more than 2 CSS px (e.g. 2560 CSS px into a 768-px image gives ×3.33). The test asserts the exact property instead: the mapped point is within `max(1, k/2 + 0.5)` of P, i.e. inside the CSS cell of the image pixel holding P. The REPORT case is pinned exactly at (1520,843), as the plan's own result-line example gives.
- **Scroll hint.** «already at top/bottom» needs `maxY > 0`. With `maxY 0` (atTop and atBottom both true) the page itself never scrolls, which is the inner-scroller signal, so the «pass a ref» hint stays. The existing test `scroll: an inner-scroller page…` relies on this.
- **Unusable shot.** It is not cleared but stored with its reason, so a later click says WHY x,y can't be used (e.g. the F1 «update the extension»).
- **Outline header.** It appears only when more elements remain or a cursor was given. A short outline with no cursor is byte-identical to before, so existing outputs keep their shape. The old-extension check (F1) reads the reply's new `outline` object, not the header text.
- **Existing tests updated to the new contract** (no behaviour they protected was dropped):
  - the x,y page tests now pass a `view`;
  - «stale»/«unknown» became «gone»;
  - the old cap header became the cursor header;
  - `scrollIntoView` now carries `behavior`;
  - the active-tab shot now carries `view` and two `msg 5 view` calls;
  - the shot text is `s1 … 1×1 px`;
  - `browser-actions` «acted on other» uses a ref (an unmapped x,y is now refused).

**Mutations (§9), each reverted:**
- `toCss(x, 1, …)` (kx := 1) → `browser-coords`: REPORT case + matrix **fail** (2 fail / 12 pass).
- Drop `behavior: "instant"` from `scrollingElement.scrollTo` → page: `scrollTo is instant` **fails**.
- `url || pendingUrl` → `??` → ops: `a loading tab is not called a browser page` **fails**.

**Green:** `bun test apps/browser-extension/test/ packages/tools/test/browser{,-coords,-actions,-outcome-journey,-switches}.test.ts packages/browser/test packages/cli/test/browser-host.test.ts` → `305 pass, 0 fail`. `bunx biome check` on the changed files is clean. `tsc --noEmit` reports no errors in the touched files. The full gate is the orchestrator's.

**Unverified:** the live use on the real target (extension 0.5.0 on the owner's Chrome) is still owed by the orchestrator, as listed above. It covers a smooth-scroll page, a click by shot pixels, and the paged homepage outline.

### Fix round 1

*— claude-opus-5-5, 2026-12-12*

1. **MEDIUM #1 (shot hangs on a page that doesn't answer): FIXED.**
   - `apps/browser-extension/src/ops.js`: new `VIEW_REPLY_MS = 2000`.
   - `measure` races `pageOp` against a `setTimer` bound and clears the timer in `finally`. On timeout it returns «the page did not answer in 2000 ms», which `viewOf` turns into `view: null` + `viewNote`.
   - `shot` skips the second measure when the first one failed, so the worst case is one bound, not two.
   - Test: `ops.test.ts` «shot of a page that never answers…». It covers a `sendMessage` that never resolves: the picture is kept, `view: null`, the page is asked once, and no timer or watcher is left behind (also on the answering path).
   - Red on the buggy code: `timed out waiting for 2000 ms`, because no bound is armed and the shot hangs.
2. **MEDIUM #2 (an inner-panel scroll does not invalidate the shot): FIXED.**
   - `packages/tools/src/browser.ts`: `staleShot(s, tab, why)` replaces the tab's shot with an `unusable` entry that keeps the same id. `browser_scroll` calls it before it sends the op, because a scroll that failed or timed out may still have moved the page.
   - A later x,y click is refused: `x,y cannot be used with screenshot s1 (browser_scroll moved tab 5 since: take a new browser_shot) — or pass a ref`.
   - Clicks and types are not invalidated. `page.js` scrolls only in `scroll` (`scrollIntoView` at `:943`; `click` calls only `el.click()`). A page's own handler moving the layout is the case the description already discloses.
   - Test: `browser-coords.test.ts` «a browser_scroll of the tab invalidates its shot; another tab's does not».
   - Red on the buggy code: `expect(r.isError).toBe(true)`, received `undefined`.

**Mutations (each reverted, diff re-checked):**
- `measure` without `clearTimer` → the never-answers test **fails** (a timer leaks).
- `shot` always measures twice → the never-answers test **fails** (it hangs on a second bound, 5 s timeout).
- `staleShot` invalidates every tab of the session → the scroll test **fails** (tab 6 is refused).
- No `staleShot` call → the scroll test **fails** (this is the red run above).

**Green:** `bun test apps/browser-extension/test/ packages/tools/test/browser{,-coords,-actions,-outcome-journey,-switches}.test.ts packages/browser/test packages/cli/test/browser-host.test.ts` → `307 pass, 0 fail`. `bunx biome check` on the 4 changed files is clean. The full gate is run by the orchestrator's script.

### Live use (2026-12-12)

*— claude-opus-5-5, 2026-12-12 (orchestrator)*

Owner's Chrome, extension 0.5.0 (setup + reload by the owner), daemon 0.14.0+6c9cce8f, Qwen4 (temperature 0.6), via the daemon MCP; the owner approved the open on the phone. Tool results quoted by the model, on ilmessaggero.it:
- scroll: `scrolled tab … to 958/27455 (3%)` (moved, on the smooth-scroll page that failed before);
- shot: `screenshot s1 … 768×383 px (viewport 1920×958 CSS px, ×2.5, DPR 2) · browser_click x,y are pixels of THIS image`;
- click by coordinates: `clicked Esplode fabbrica in Serbia… at (185,225) in s1 → CSS (463,564)` + `navigated to https://www.ilmessaggero.it/mondo/serbia_maxi_esplosione_…-9946498.html … loaded · refs from before are gone`;
- outline pagination: `[outline: elements 1–375 of 781; 406 more — pass cursor "…375"]` → page 2 `elements 376–680 of 781; 101 more — pass cursor "…680"`.
**PASS:** screenshot-space clicks land on the headline the model saw (per-shot scale derived, ×2.5 here), scroll moves, stale refs worded, pagination works.

## Review

*— claude-opus-5-5, 2026-12-12* (fresh context; same model family as the planner, different from the executor, DeepSeek)

**Verdict: REQUEST-CHANGES** (2 MEDIUM).

1. **MEDIUM — `shot` now hangs on a page that doesn't answer.** `apps/browser-extension/src/ops.js:384` (`measure`, used at `:411` before the capture and `:436` after it) awaits `pageOp` with no time limit. A page blocked by a JS `alert`/`confirm` never answers (this repo already knows it: `act` races the page's reply against `ACT_REPLY_MS` for that reason, `ops.js:13,284`), and neither does a page stuck in a long task. `browser_shot` then waits for the hub's 30 s `opTimeoutMs` (`cli/src/browser-host.ts:225`) and fails with «the browser did not answer in time», so the picture is lost. That breaks the plan's own rule «the picture is never failed because of it». On `main`, `shot` never messaged the page. Repro in `.tentacle/tmp/browser-click-coords/dialog.test.ts` (a `sendMessage` that never resolves): `RESULT "HUNG after 2s"`. Fix: race each `measure` against a short bound (about the size of `ACT_REPLY_MS`), and on timeout return `view: null` + `viewNote`. Add a test for it.
2. **MEDIUM — the tool's own inner-panel scroll does not invalidate the shot.** The transform is set only at `packages/tools/src/browser.ts:1337` and is never cleared. The page-side check (`page.js` `viewChanged`) compares only `window.scrollX/Y`. Scenario: `browser_shot` → `browser_scroll{ref}` on an app whose page never scrolls (`scrollIntoView` moves only the inner panel, window scrollY stays 0) → `browser_click x,y` from the old shot passes the check and clicks a different element than the one the model saw. The descriptions promise «a scroll … invalidates them», and the load-bearing assumption promises «never a misaimed click». The classifier still sees the real facts, so trust is intact; this is a misaim, the very bug class this task fixes. Fix: the daemon drops `shots(s)` for the tab after its own `browser_scroll` (and arguably after click/type outcomes), and a test covers it.

**Gate:** `bun run test` → 27226 pass, 24 skip, 0 fail (1917 files). `bun run lint` is clean. `bun run typecheck` is clean. Touched files: 270 pass.
**Mutations** (all reverted; `git status` clean):
- mapping `kx`→1: 2 coords tests red;
- `||`→`??`: loading test red;
- scroll without `instant`: scroll test red;
- view check disabled: D3 test red;
- outline budget check disabled: maxChars-paging test red.

**Premises checked TRUE:** `HubOp.safeParse` in the host passes `view`/`cursor` (`browser-host.ts:414`, `ShotView` fields match what the daemon sends). `act`/`read` forward the whole op to the page (`ops.js:268,686`). There is no `@tentacle/protocol` change, so no `protocol.d/` note is needed.
**Attacks that found nothing:**
- stale or other-tab `shot` id is refused;
- a failed or refused shot keeps the previous transform, but the page's view check still guards it;
- the outline header (~170 chars) fits in `OUTLINE_HEADER_ROOM`;
- the cursor parse is safe (no `.` in the nonce or hash);
- privacy grep of the diff is clean.

**Executor:** followed the plan closely. Tests are real and non-vacuous. It missed the dialog-blocked page path, which the code base had already handled once.

### Round 2

*— claude-opus-5-5, 2026-12-12* — **Verdict: APPROVE.** Both findings are fixed (commit 1cb157443).

- **#1 fixed.** `measure` now races `pageOp` against `VIEW_REPLY_MS` (2 s). It uses the injected `setTimer`/`clearTimer` (production defaults are `setTimeout`/`clearTimeout`, `ops.js:71-72`) and clears its timer in `finally`. When the first measure fails, the shot skips the second one, so the worst case is one 2 s wait, not two. The picture is kept.
  - Mutation: drop the race → the new ops test times out (red).
  - Mutation: drop the single-wait guard → red.
- **#2 fixed.** `staleShot` marks the tab's latest shot unusable. It is called BEFORE the scroll call, so a scroll that fails or times out also invalidates the shot. A shot of another tab is unaffected, and the new coords test asserts both.
  - Mutation: drop the call → red.
- **Gate:** touched tests 272 pass, 0 fail. `bun run lint` is clean. `bun run typecheck` is clean. All mutations were reverted and `git status` was clean.
- **Remaining residual (accepted, not blocking):** a click or type that itself scrolls an inner panel is not invalidated. Every action is still classified on the real facts under the mapped point.
