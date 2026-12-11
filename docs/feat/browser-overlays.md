# feat/browser-overlays — Overlays as a first-class read state (E6a)

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-11)
> **Branch:** `feat/browser-overlays`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** Sonnet (or stronger) executes; Opus Review red-teams the frame and the lexicon
> **Changelog:** `changelog.d/browser-overlays.added.md`

## Context

*— claude-opus-5-5, 2026-12-11*

Slice **E6a** of `docs/eval/browser-efficiency.md` (slice table row «E6a overlay detector + block»; lever 2 «Overlays as a first-class state»; owner 2026-12-11 «Si»). Scope is E6a ONLY: not E2 (`snapshot`), not E6b (iframe walls, `all_frames`), not E6c (the consent decision / `browser.consent`).

Problem, measured in the eval on 38 frozen pages (overlay study): consent walls were on 23 of them; today the model sees the wall in its read on 9/23 and can click **all** of its buttons from the outline on 3/23 (the 400-line cap and the wall's place at the end of `<body>` push it out). A detector with no text matching — *geometry* (a visible `fixed`/`sticky` element ≥ 40% of the viewport, or a bottom-docked full-width bar ≥ 5%) OR *aria* (`aria-modal`/`role=dialog|alertdialog`/`dialog[open]` ≥ 5%) — found 23/23 with 0/15 false positives; scroll-lock and known CMP roots are weak signals, used as labels only (a CMP root gave the one false positive, Zalando). A block of a header + ≤ 160 chars of wall text + its buttons as refs costs a median 121 tokens. "Reject" is often "subscribe" (10/23 walls), so those buttons must ask.

Constraints: the wall's text and labels are page-controlled → inside the untrusted frame, never above it; accept/reject is a choice made in the user's identity → asks go through the one broker, never auto-clicked (owner Q5: default `leave`; the auto-mode exception is E6c, not here). Bounds stated in the eval: tuned twice on the same set, 15 negatives, no sticky-widget/lightbox/video negatives, desktop only; 7/23 walls sit in iframes and stay unreachable until E6b.

**Repro** (`.tentacle/tmp/browser-overlays/repro.ts`, `bun`, 2026-12-11, on `8ae5b06e`): a fake DOM with 450 links and a `position:fixed` `#cl-consent` wall (buttons «Accept all», «Reject and subscribe») appended at the end of `<body>`, read through the real `page.js`.

```ts
// E6a repro: a consent wall appended at the end of <body> (where CMPs put it), behind 450 links.
type Any = Record<string, any>;
const INTER =
  'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[contenteditable=""],[contenteditable="true"]';
function el(tag: string, attrs: Any = {}, text = "", style: Any = {}): Any {
  const e: Any = {
    nodeType: 1, tagName: tag.toUpperCase(), childNodes: [], parentElement: null, innerText: text, style,
    getAttribute: (k: string) => attrs[k] ?? null,
    getClientRects: () => [{ width: 10, height: 10 }],
    checkVisibility: () => true,
    matches: (s: string) => s === INTER && (tag === "button" || (tag === "a" && !!attrs.href)),
    getRootNode: () => ({ nodeType: 9 }),
  };
  const desc = (n: Any): Any[] =>
    n.childNodes.filter((c: Any) => c.nodeType === 1).flatMap((c: Any) => [c, ...desc(c)]);
  e.querySelectorAll = (s: string) => (s === "*" ? desc(e) : desc(e).filter((d: Any) => d.matches(INTER)));
  Object.defineProperty(e, "children", { get: () => e.childNodes.filter((c: Any) => c.nodeType === 1) });
  if (text) e.childNodes.push({ nodeType: 3, textContent: text });
  return e;
}
const add = (p: Any, ...ns: Any[]) => {
  for (const n of ns) { p.childNodes.push(n); n.parentElement = p; }
  return p;
};
const body = el("body", {}, "");
for (let i = 0; i < 450; i++) add(body, el("a", { href: `/a${i}` }, `story ${i}`));
const wall = add(
  el("div", { id: "cl-consent" }, "", { position: "fixed" }),
  el("button", {}, "Accept all"),
  el("button", {}, "Reject and subscribe"),
);
add(body, wall);
body.innerText = "story 0 ... We and our 263 partners use cookies ... Accept all Reject and subscribe";
const doc: Any = {
  body, title: "T", location: { href: "https://news.test/" },
  defaultView: {
    innerWidth: 1280, innerHeight: 900,
    getComputedStyle: (n: Any) => ({ display: "block", visibility: "visible", position: n.style?.position ?? "static" }),
  },
  querySelector: () => null,
};
await import("../../worktrees/browser-overlays/apps/browser-extension/src/page.js");
const page = (globalThis as Any).__tentacleCreatePage(doc);
for (const mode of ["outline", "text"]) {
  const v = page.handle({ kind: "read", mode }).value;
  const listed = mode === "outline" && /Accept all|Reject and subscribe/.test(v.text);
  console.log(
    `--- ${mode}: truncated=${v.truncated} · has "blocked by an overlay"=${v.text.includes("blocked by an overlay")}${mode === "outline" ? ` · wall buttons listed=${listed}` : ""}`,
  );
  console.log(v.text.split("\n").slice(0, 2).join("\n"));
}
```

```
--- outline: truncated=true · has "blocked by an overlay"=false · wall buttons listed=false
[outline capped: showing 400 of 452 visible elements; narrow with `selector`]
e1 a "story 0"
--- text: truncated=false · has "blocked by an overlay"=false
story 0 ... We and our 263 partners use cookies ... Accept all Reject and subscribe
```

The wall's two buttons are past the cap (not clickable by ref), no read says a wall is up, and the text read mixes the wall's words into the page body.

## Implementation

*— claude-opus-5-5, 2026-12-11*

**APPROVED** (owner delegated the details 2026-12-11; no choice below weakens an AGENTS §7 trust rule — see «Trust check»).

### Load-bearing assumption

**Whatever `page.js`'s `read` returns in `text` reaches the model below the untrusted frame line, and every click on a returned ref goes through the existing classify → single-broker ask.** So the block can be built entirely page-side, with no change to the tool, the daemon or the protocol.

- `browser_read` passes `r.text` through unchanged, after `untrustedFrame(originOf(url))` and the title line: `packages/tools/src/browser.ts:578` (`${untrustedFrame(originOf(url))}\n${head}\n\n${str(r.text)}`).
- The worker forwards the read op to the page script as is: `apps/browser-extension/src/ops.js:450-451` (`case "read": return await pageOp(msg.tab, { kind: "read", ...msg })`).
- `read` builds `text` in one place: `apps/browser-extension/src/page.js:453-480`.
- A click's ask: `classifyAction` decides on the element's facts name (`packages/browser/src/classify.ts:141`, `:151-156`), and the tool asks through the injected `ask` with `kind: "browser_action"`, auto-eligible unless `hard` (`packages/tools/src/browser.ts:401-424`).

### Preconditions

- `page.js` is pure over an injected `doc` and unit-tested with a fake DOM: `apps/browser-extension/src/page.js:1-4`, `:63`; fake at `apps/browser-extension/test/page.test.ts:55-176` (it has `getComputedStyle` → `display`/`visibility` only, `matches` for the interactive selector only, `querySelector` from a map — it must be extended, see Tests).
- Refs are stable per element (`refOf`, `page.js:68-77`), so a wall button gets the same ref in the block and in a later click/probe.
- The composed-tree helpers exist: `treeWalk` (interactive elements + open shadow roots, `page.js:143-148`), `newWalk` / `needsWalk` (hand walk only where needed, `page.js:151-169`), `childText` keeps `innerText` for any subtree not on a walked path (`page.js:200-235`), `isVisible` (`page.js:125-140`, deliberately keeps `opacity:0` controls), `clip` (`page.js:20`).
- The outline cap line is put FIRST so `maxChars` cannot drop it (`page.js:428-433`): the same rule is reused for the block.
- Lexicon: whole-word, Unicode-aware regexes over `DESTRUCTIVE` / `PAYMENT` (`classify.ts:6-48`); a `DESTRUCTIVE` hit asks; a `PAYMENT` hit is also `hard` with `hardWhy: "payment"` (`classify.ts:151-156`), and a `hard` ask survives the session's `browser.actions: auto` (`classify.ts:1-3`, `browser.ts:415-422`).
- The content script runs in the top frame only (`apps/browser-extension/manifest.json:24` `all_frames: false`): an iframe wall's buttons are out of reach — reported, not listed (E6b).
- The extension's shipped bytes are embedded from source (`packages/cli/src/browser-extension-assets.ts:1`, `:24`), so `tentacle browser setup` picks up the new `page.js`; a store upload needs a higher manifest `version` (`docs/feat/browser-extension-store.md` R3), today `0.2.1` (`manifest.json:4`), pinned by no test.

### Design

All in `page.js` (inside `createPage`, so it shares `refOf`, `styleOf`, `isVisible`, the walks) + the lexicon in `classify.ts`. No tool, daemon, protocol or schema change.

1. **Detector `detectOverlays()`** — a port of the eval's `detect.js` (appendix «detect.js») onto the injected `doc`, no text matching:
   - viewport `vw/vh` = `doc.defaultView.innerWidth/innerHeight`; missing or 0 → no overlay (degrade, never throw — the E1 rule at `page.js:79-81`).
   - every element of the composed tree (light DOM + open shadow roots; a new all-element walk — `treeWalk` yields interactive ones only), skipping `SCRIPT STYLE HEAD META LINK BODY HTML` (html/body are never the wall: fix 1 of the eval, the Cucchiaio collapse).
   - candidate if `position` is `fixed`/`sticky` or it matches `ARIA = [aria-modal="true"],[role="dialog"],[role="alertdialog"],dialog[open]` (`matches` in a try); then shown = `isVisible(el)` AND not transparent (`checkVisibility({checkOpacity:true})` when present, else computed `opacity !== "0"`); rect from `getBoundingClientRect` (absent → skip); viewport cover as in the prototype.
   - kind: `modal` (fixed, cover ≥ 0.40) · `bar` (fixed, cover ≥ 0.05, width ≥ 0.9·vw, bottom ≥ vh − 2) · `aria` (aria, cover ≥ 0.05).
   - keep only outermost candidates (composed containment: parent chain, crossing a shadow root to its host); a *scrim* (cover ≥ 0.9, own text < 20 chars, no iframe) is not a wall (fix 2, Zalando).
   - rank `modal > aria > bar`, then cover, then z-index.
   - labels only: `scroll locked` (html/body `overflow[-y]: hidden` or body `position: fixed`, and `documentElement.scrollHeight > 1.3·vh`); CMP names whose root is visible with a box (the prototype's map: onetrust, didomi, iubenda, quantcast, sourcepoint, usercentrics, cookiebot, trustarc, cmpbox; each `querySelector` in a try). A label never creates a block.
   - run per read, never cached (walls come and go).
2. **The block**, one per reported wall (at most 2, Decision D2), lines:
   ```
   ⚠ blocked by an overlay (modal · covers 100% of the viewport · scroll locked · iubenda)
   "<wall text: whitespace collapsed to single spaces, clip(…, 160)>"
   [e451 button "Accept all"] [e452 button "Reject and subscribe"]
   ```
   - wall text = `textOf(wall)` normalized to ONE line (a page cannot forge a header or ref line with a newline).
   - buttons = visible interactive elements inside the wall (the outline's own filters: not `hidden`, not `aria-hidden="true"`, not `type=hidden`, `isVisible`), each `${refOf(el)} ${tag}${type ? `[${type}]` : ""} "${clip(ownName, 60)}"`, at most 8, then `+N more controls in the overlay` when cut.
   - an iframe wall (the wall is, or contains, an `iframe`) says `· in an iframe: its buttons are NOT reachable` and lists no buttons.
   - more than 2 walls → one line `+N more overlays not shown`; those are not dropped (no silent drop).
3. **Prepended to every read mode**, FIRST, exempt from `maxChars`: the body is cut to `max − block.length` (≥ 0) and `truncated` keeps meaning «the body was cut» (`page.js:474-475`). A `selector` read gets the block too (the page is blocked whatever part is read).
4. **The reported walls dropped from the body by identity** (eval v2):
   - `text`: the per-read walk carries the dropped set; an element that composed-contains a dropped wall needs the hand walk (so only that ancestor chain loses `innerText`, its other subtrees keep it, `page.js:195-199`), and a dropped wall reads as `""`.
   - `outline`: elements inside a dropped wall are skipped (they are in the block) and not counted toward the 400 cap.
   - `html`: the markup is left intact (Decision D1).
   - not dropped when the read's root is the wall or inside it (the model asked for exactly that).
5. **Lexicon** (`classify.ts`), whole word as today:
   - consent words → `DESTRUCTIVE` (ask; auto-eligible, matching owner Q5's auto direction): `accept`, `accepting`, `agree`, `consent`, `reject`, `decline`, `refuse`, `accetta`, `accetto`, `accettare`, `acconsento`, `rifiuta`, `rifiuto`, `rifiutare`, `accepter`, `acceptez`, `refuser`, `refusez`, `akzeptieren`, `zustimmen`, `einverstanden`, `ablehnen`, `aceptar`, `acepto`, `rechazar`.
   - subscribe words → `DESTRUCTIVE` + `PAYMENT` (a `hard` ask, `hardWhy: "payment"`): `subscribe`, `abbonati`, `abbonarsi`, `abbonamento`, `abonner`, `abonnez`, `abonnieren`, `abo`, `suscribir`, `suscribirse`, `suscríbete`. `unsubscribe` stays a soft ask (the look-behind rejects `subscribe` inside it, `classify.ts:45`).

#### Orchestrator decisions

- **D1 — `html` mode:** gets the block prepended; markup NOT edited (it is the raw-source mode). *Rejected:* stripping the wall from the markup (a half-edited DOM dump misleads more than it saves).
- **D2 — several walls:** report and drop at most 2, count the rest. *Rejected:* report only the first (a bottom bar + a modal is a real shape, and dropping an unreported one is a silent drop).
- **D3 — lexicon strength:** consent = soft ask, subscribe = hard (payment). *Rejected:* consent as hard (would contradict owner Q5's auto-mode direction, which E6c implements); an `inOverlay` element fact (needs a `link-schema.ts` change — left to E6c, which needs that fact for its exception anyway).
- **D4 — `maxChars`:** the block is exempt and first, like the outline cap line. *Rejected:* counting it in the cap (a small `maxChars` would cut the warning itself).
- **D5 — no change to the tool description** in `browser.ts`: the block is self-describing; adding words costs tokens on every request.
- **D6 — manifest `version` 0.2.1 → 0.3.0** (`page.js` is in the store copy; a new read behaviour = minor).
- **D7 — changelog:** `changelog.d/browser-overlays.added.md`.

#### Trust check (AGENTS §7)

The block rides `text`, below `untrustedFrame` (`browser.ts:578`) — never hoisted. Detection only adds information; clicking stays the existing path, and the lexicon only ADDS asks (through the one broker via `ask`, `browser.ts:407`), so no trust rule is weakened. Pods have no browser tools (eval lever 2 row), so the block cannot become a pod-approved «always accept».

### Files

1. `apps/browser-extension/src/page.js` — `detectOverlays`, the all-element walk, block formatting, the dropped set in the text walk and the outline, `read` prepends the block.
2. `apps/browser-extension/test/page.test.ts` — fake-DOM extension + the E6a cases.
3. `packages/browser/src/classify.ts` — lexicon additions.
4. `packages/browser/test/classify.test.ts` — consent / subscribe cases.
5. `apps/browser-extension/manifest.json` — `version` 0.3.0.
6. `changelog.d/browser-overlays.added.md` — one bullet, e.g. `- **The browser tools say when a cookie or subscription wall covers the page.** Every read starts with a short «blocked by an overlay» note: the wall's first words and its buttons, clickable by ref. Accept, reject and subscribe buttons always ask you first.`
7. This doc.

### Failure modes

- **A browser API is missing / throws** (no `defaultView`, no `getBoundingClientRect`, `getComputedStyle` throws, a bad CMP selector) → no block, the read is exactly today's; never an `{error}`.
- **False positive** (a sticky header, a chat bubble, a video lightbox): the geometry rule needs ≥ 40% cover or a bottom-docked full-width bar; a top sticky header and a small bubble do not qualify (pinned by negatives). A true lightbox IS an overlay that blocks — reporting it is correct. The cost of a false positive is bounded: the dropped element is in the block (its text and buttons), so nothing is lost silently.
- **False negative** (a wall the rule misses, e.g. absolute-positioned or late): the read is today's — no regression.
- **Body collapse** (the v1 Cucchiaio bug): html/body are never candidates; dropping is by identity of the reported wall only.
- **Several walls / nested candidates**: outermost only; ≤ 2 reported and dropped, the rest counted.
- **Hostile wall text** (newlines, a fake `⚠ blocked…` or `[e1 button …]` string): collapsed to one quoted line inside the frame; a forged ref is only text — a click acts on the real element of that ref and its real facts drive the ask (`page.js:484-495` re-checks facts at act time).
- **The wall changes between read and click**: the ref may go stale → the existing stale-ref error; the existing facts re-check refuses a changed target.
- **Iframe wall**: reported with `NOT reachable`, no refs (E6b).
- **Cost on huge pages**: one `getComputedStyle` per element per read. Not capped (walls are appended LAST in `<body>`, so a cap would miss them); the executor records the detector time on the largest frozen page in Execution.
- **Lexicon collisions**: «Accept invitation», «Reject changes», «Consent settings» now ask — conservative by design; a word inside another word does not match (whole-word). Existing tests that click such labels without expecting an ask must be found by the full gate.
- **Version skew**: an old installed extension returns today's read (no block) — the model just doesn't get the note; the new lexicon is daemon-side and applies at once.

### Tests

Red first on the current code for every case except pure negatives and the degrade case (those are pins: state so in Execution).

`apps/browser-extension/test/page.test.ts`, new `describe("E6a overlays")`. Extend the fake: `defaultView.innerWidth/innerHeight` (1280×900), `getComputedStyle` → also `position`, `zIndex`, `overflow`, `overflowY`, `opacity` from `style`; `getBoundingClientRect` from an `extra.rect`; `matches` also for the ARIA selector; `checkVisibility({checkOpacity})`; `doc.documentElement` with `scrollHeight` and style. Fixtures are named after the frozen pages whose shape they copy:
1. **«corriere» `#cl-consent` modal** after 450 links: outline starts with the block, header `modal · covers 100%`, both buttons by ref; probing that ref gives the button's facts; the outline body no longer lists them and its cap counts 450, not 452. (The repro, as a test.)
2. **«stack overflow» aria dialog** at 20%, not fixed → `aria · covers 20%`.
3. **bottom bar** full width, 8% → `bar`; a **top sticky header** of the same size → no block.
4. **«zalando»** transparent scrim + a visible Usercentrics root, no wall → no block at all (cmp label alone never creates one).
5. **«cucchiaio»** body `position: fixed` + a wall → the block says `scroll locked`, the text read keeps the body content (not empty); a scroll-lock with no wall → no block.
6. **iubenda root** visible with a wall → label `iubenda`.
7. **iframe wall** → `in an iframe: its buttons are NOT reachable`, no refs.
8. **negatives**: `opacity: 0` full-cover fixed, `display: none` dialog, a small fixed chat bubble → no block.
9. **text drop by identity**: the wall's text appears once (in the block, ≤ 160 chars + `…`), the content siblings' `innerText` is unchanged; a `selector` pointing at the wall is not dropped; a wall inside an open shadow root is found and dropped.
10. **hostile text**: wall text with `\n⚠ blocked by an overlay` and `\n[e1 button "x"]` → still one line, exactly one header.
11. **caps**: 12 buttons → 8 refs + `+4 more controls in the overlay`; 3 walls → 2 blocks + `+1 more overlays not shown`, the third's text stays in the body; `maxChars` smaller than the block → block whole, body cut, `truncated: true`.
12. **`html` mode**: block prepended, markup unchanged.
13. **degrade**: no `innerWidth`, no `getBoundingClientRect`, `getComputedStyle` throwing → today's read, no throw.

`packages/browser/test/classify.test.ts`: consent words EN/IT/FR/DE/ES ask with `hard: false`; subscribe words (incl. «RIFIUTA E ABBONATI», «Pur-Abo») ask `hard: true, hardWhy: "payment"`; «Unsubscribe» stays `hard: false`; «Acceptance criteria», «Abbonato dal 2010» (a different word) do not hit the new words.

Non-vacuity (§9): mutate the scrim rule and the html/body exclusion; cases 4 and 5 must go red; revert.

**Regression on the frozen EU set (local, not committed):** the eval's MHTML fixtures still exist in the main checkout's scratch (`.tentacle/tmp/browser-measure/fixtures/`, 41 files) with its harness (`common.ts`, `walls-report.ts` ground truth, eval appendix). The executor evaluates the REAL `page.js` (`__tentacleCreatePage(document).handle({kind:"read",mode:"outline"})`) in that headless Chrome on the 38 pages and records in Execution: walls found vs the ground truth (target 23/23, 0/15 false positives), and the content kept behind the wall for the six named pages (Il Fatto, El País, MediaWorld, Il Sole 24 Ore, Stack Overflow, INPS) next to the eval's v2 numbers. A miss or false positive is a STOP-and-report, not a re-tune (AGENTS §0: the detector was already tuned twice on this set).

**Journey:** single principal (the laptop's browser tools) — no cross-client journey test (§8). **Live use:** the owner opens a real cookie-wall site in Chrome with the rebuilt extension (`tentacle browser setup`, reload), asks the agent to read it, and checks the block and that clicking «accept»/«reject» asks; the agent cannot drive the owner's Chrome profile, so Execution records it as pending for the owner.

## Execution

*— claude-opus-5-5, 2026-12-11*

Load-bearing check re-run first (holds): `read`'s `text` reaches the model below
`untrustedFrame` (`packages/tools/src/browser.ts:578`), the worker forwards the
read as-is (`apps/browser-extension/src/ops.js:450`), `read` builds text in one
place (`page.js`), and a click goes `classifyAction` → `gate` → the one broker
(`browser.ts:820-827`, `:394`). No tool/daemon/protocol/schema change.

Implemented in the plan's order:

1. `apps/browser-extension/src/page.js` — `detectedWalls()` (geometry or aria,
   outermost composed candidates, scrim filtered, ranked), `overlayLabels()`
   (scroll lock + CMP roots), `wallControls()` / `overlayLines()` /
   `overlayBlock()`, `allWalk` + `composedParent`/`composedContains`, a per-read
   `newWalk(dropped)` and `textOf(el, walk, dropped)` so a reported wall is
   dropped by identity from `text`, the outline (skipped, not counted) and never
   from `html`; `read` prepends the block first and exempt from `maxChars`.
2. `apps/browser-extension/test/page.test.ts` — fake DOM extended (viewport,
   `position`/`zIndex`/`overflow`/`opacity`, `getBoundingClientRect` from
   `extra.rect`, the ARIA selector, `checkVisibility({checkOpacity})`, an `html`
   root around `body`); new `describe("E6a overlays")` with the 13 plan cases.
3. `packages/browser/src/classify.ts` — consent words in `DESTRUCTIVE` (soft ask,
   EN/IT/FR/DE/ES), subscription words in `DESTRUCTIVE` + `PAYMENT` (hard,
   `hardWhy: "payment"`); `unsubscribe` stays soft via the existing look-behind.
4. `packages/browser/test/classify.test.ts` — the consent/subscribe cases.
5. `apps/browser-extension/manifest.json` — `0.3.0` (D6).
6. `changelog.d/browser-overlays.added.md` (D7).

**Drift from the Implementation (and why):**

- The detector walks the PAGE (`doc.documentElement ?? doc.body`), not the read
  root: design 3 wants the block on a `selector` read too, and fix 1 (html/body
  are never candidates) is only meaningful at page level. Dropping still uses the
  read root; a wall that IS the read root or CONTAINS it is reported, never
  dropped (`composedContains(root, wall) && !composedContains(wall, root)`).
- The fake `docOf` now nests `body` under an `html` root (a real document has
  one, and the scroll-lock label reads `documentElement`); existing cases pass
  unchanged.
- Test fixtures' wall texts are > 20 chars (`scrim` = cover ≥ 0.9 AND text < 20):
  a 13-char fixture is a scrim by the tuned rule, so the fixtures were lengthened,
  not the rule.
- The plan's own repro (no `getBoundingClientRect`) now degrades to today's read,
  which is the required missing-API behaviour; `.tentacle/tmp/browser-overlays/
  repro-after.ts` (same fake + rects) prints the block:

```
--- outline: truncated=true
⚠ blocked by an overlay (modal · covers 100% of the viewport)
"We and our 263 partners use cookies"
e1 button "Accept all" e2 button "Reject and subscribe"
```

**Evidence.** `bun test apps/browser-extension/test/page.test.ts` 59 pass; the
same file against `HEAD`'s `page.js`: 10 of the 13 new cases RED (the three pins —
negatives, Zalando scrim, degrade — green on both, as stated).
`packages/browser/test/classify.test.ts`: new cases RED before the lexicon (13
pass/2 fail), green after (15 pass). Mutations (§9): scrim rule removed →
«zalando» red; `html`/`body` exclusion removed → «cucchiaio» red (it reports the
fixed body instead of the wall); drop-by-identity removed → the identity case
red; each reverted and green.

**Frozen EU set** (local, not committed): the real `page.js` in headless Chrome
on the 38 `.mhtml` fixtures, truth from `walls-report.ts` — **23/23 overlays
found, 0/15 false positives**. Content kept behind the wall (lines of body text
≥ 25 chars present in the full text read, vs the eval's v2): Il Fatto 248/250
(v2 106/245) · El País 251/267 (59/248) · MediaWorld 178/180 (77/175) · Il Sole
48/49 (21/46) · Stack Overflow 70/87 (28/68) · INPS 77/77 (21/75) — no collapse.
Slowest outline read over the set (detector + outline): 20 ms. Harness:
`.tentacle/tmp/browser-overlays/frozen-regression.ts`.

**Live use (2026-12-11 16:12, owner's Chrome, extension 0.3.0, assistant daemon + local Qwen): PASS** — corriere.it read shows `⚠ blocked by an overlay (modal · covers 100% of the viewport)`, the wall text and its buttons as refs (ACCETTA E CONTINUA, PREFERENZE, Rifiuta e abbonati…); nothing clicked. Found alongside: a read with NO selector fails `nothing matches undefined` on that page (selector `body` works) → fix/browser-read-no-selector.

(was) **Live use:** PENDING for the owner — the agent cannot drive the owner's Chrome
profile. The owner opens a real cookie-wall site with the rebuilt extension
(`tentacle browser setup`, reload), asks for a read, and checks the block and
that «accept»/«reject» asks.

### Fix round 1

*— claude-code, 2026-12-11*

Both Review findings fixed in `apps/browser-extension/src/page.js`:

1. **MEDIUM — controls past the cap are unreachable.** `overlayLines` now
   collects a wall's controls as acting controls vs links (`isLinkControl`) and
   ranks every acting control before every link before applying
   `OVERLAY_BUTTONS`; the cap and its `+N more controls` count are unchanged.
   An 8-policy-link wall now lists its «Reject all» button.
2. **MEDIUM — a tall sticky column is a modal.** `detectedWalls` splits
   `fixed` from `sticky`: only `position: fixed` can be `modal`; `sticky`
   remains a candidate for `bar` (and for `aria` by its own selector), so a
   600×900 sticky `<aside>` is neither blocked nor dropped.

Regression tests in `apps/browser-extension/test/page.test.ts` (E6a):
«iubenda» (8 links + Reject all: the button is listed, cap still 8 refs and
`+1 more`) and the tall sticky column (no `⚠`, body text read; a sticky bottom
bar still `bar`). Both RED on the buggy code, green after:
`bun test apps/browser-extension/test/page.test.ts` 61 pass / 0 fail.

Mutations (§9), each reverted: link-before-act ordering restored → «iubenda»
red; `fixed = fixed || sticky` restored → sticky-column red. Other page/ops
tests stay green (88 pass across `page.test.ts` + `ops.test.ts`).

## Review

*— claude-opus-5-5, 2026-12-11* (fresh context; same model family as the planner, different from the executor — deepseek)

**Verdict: REQUEST-CHANGES** (2 MEDIUM, no HIGH).

1. **MEDIUM — a dropped wall's controls past the 8th are unreachable.** `page.js:632` skips EVERY control inside a dropped wall from the outline, while `overlayLines` (`page.js:479-492`) lists only 8 and says `+N more`, with no way back (no selector given). Repro (scratch, fake DOM): a modal whose text has 8 policy links before its «Reject all» button → the block lists `e1…e8 a "policy …" +1 more controls in the overlay`; «Reject all» is in neither the block nor the body. That is the common iubenda/Didomi shape (links in the text precede the buttons). Fix direction: rank buttons before links in the block, or keep the uncapped controls in the outline body.
2. **MEDIUM — a tall `position: sticky` column is a «modal» and its content is cut to 160 chars.** `page.js:412` treats sticky as fixed and `:425` makes any ≥ 40% cover a modal; the drop (`page.js:689`) then removes it from the body. Repro: a sticky `<aside>` 600×900 (47%) with ~760 chars → `⚠ blocked by an overlay (modal · covers 47%)`, 8 of 40 items kept. The plan's «nothing is lost silently» (Failure modes) is false: block text is clipped at 160, controls at 8. A faithful port of the eval (its own caveat: no sticky negatives); fix direction: `modal` from `fixed` only (sticky only for `bar`), plus a sticky-column negative test.

**Gate:** `bun run check` — typecheck ✓, lint ✓, test run 1: 27027 pass / 24 skip / 1 fail (`packages/tui/test/queue.test.tsx` steering, unrelated, not in the diff); run 2: 27028 pass / 24 skip / 0 fail. Touched files: `page.test.ts` 59/59, `classify.test.ts` 15/15.

**Mutations (each reverted, tree clean by `git status`):** scrim rule off → «zalando» red; BODY/HTML exclusion removed → «cucchiaio» red; text drop by identity off → «dropped by identity» red. Non-vacuous.

**Attacks that found nothing:** trust — the block rides `text` below `untrustedFrame`, wall text is collapsed to one line, clicks keep the facts re-check + broker ask; selector read rooted at/inside the wall is not dropped (`page.js:689`); `maxChars` smaller than the block keeps the block and sets `truncated`; privacy grep of the diff (no IP, user name, host or key path).

**Executor:** followed the plan and its design closely; the two findings are plan-level gaps carried faithfully into code.

### Round 2

*— claude-opus-5-5, 2026-12-11*

**Verdict: APPROVE-WITH-NITS.** Both round-1 findings fixed (`970fae52`).

1. Controls past the cap — fixed: acting controls are ranked before links (`page.js:478-500`). Mutation (back to DOM order) → «iubenda» test red. My round-1 repro now lists `e1 button "Reject all"` first.
2. Sticky column — fixed: `modal` needs `fixed`; sticky only counts as `bar` (`page.js:412-436`). Mutations: sticky allowed as modal → red; sticky dropped from bar → red.

Nit (LOW, not blocking): a wall with more than 8 ACTING controls (a preference centre with many toggles) still hides the extra controls from both the block and the outline; only a count remains.

Gate on this diff: `page.test.ts` + `classify.test.ts` 76/76, `bun run typecheck` ✓, `bun run lint` ✓ (3612 files, clean). Tree clean after the mutations.
