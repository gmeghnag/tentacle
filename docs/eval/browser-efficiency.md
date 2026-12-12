# eval/browser-efficiency — a leaner browser: navigate, see, click, save photos

> **Status:** review (eval verdict below; Implementation/Execution empty until promoted)
> **Branch:** none — an `eval`, committed directly to `main` (AGENTS §10)
> **Size:** L overall → split into 9 slices (E1–E5, E4 in two, E6 overlays in three) · **Blast:** `contained` for E1/E4a/E5, `cross-module` for E2/E6a, `load-bearing` for E3, E4b, E6b, E6c (action gates, a write on the laptop, consent on the user's behalf, frames of third-party origin) · **Suited:** a strong model for the load-bearing ones with mandatory fresh-context Review; a weaker one may take the `contained` slices
> **Changelog:** none (an eval; each promoted slice names its own fragment)

## Context

*— claude-sonnet-5-5, 2026-11-29*

**Question (owner, 29/11, Italian).** How do we make the Chrome extension more
efficient at navigating pages, clicking links, seeing what is on a page, SAVING
PHOTOS, and lighter when noise should go — and can we have a durable
BEFORE/AFTER baseline so a later change is judged against the same bytes?

This eval decides **which levers are worth building, in what order, with which
§7 constraint each touches**. It writes no repo code. The measurements below
are the baseline; every slice that gets promoted re-runs the harness and
reports its delta against these tables.

Code under study: `apps/browser-extension/src/page.js` (read text/outline/html,
click, type), `apps/browser-extension/src/ops.js` (open, shot, …),
`packages/tools/src/browser.ts` (the `browser_*` tools); contract in
`docs/feat/browser-inspect.md` §2 (tools) and §4 (prompt injection).

### Method

- **Frozen fixtures.** 8 public pages are loaded once in headless Chrome (TEMP
  profile, no user data), saved as MHTML with CDP `Page.captureSnapshot` into
  `.tentacle/tmp/browser-measure/fixtures/` (local only, **never committed** —
  third-party content), and every measurement runs from the frozen copy. Two
  consecutive runs give a byte-identical `results-frozen.json` (`diff -q` empty,
  2026-11-29): the baseline is repeatable. Pages: a long article (Wikipedia
  *Octopus*), a docs page with code (MDN *Using_Fetch*), a homepage with a
  consent wall (ansa.it), a link list (Hacker News), a repo page (github.com/oven-sh/bun),
  a news homepage (bbc.com), a product page with a photo and a product grid
  (books.toscrape.com, two URLs).
- **Real code, injected.** The REAL `page.js` is evaluated in the page and driven
  through `handle({kind:"read"|"click"})` — what the model gets today. It runs in
  the page's main world through `Runtime.evaluate`, not in an isolated
  content-script world (DOM reads behave the same).
- **Tokens** from Anthropic's free `count_tokens` endpoint (model
  `claude-haiku-4-5`, 8 tokens of message overhead subtracted). Other models
  tokenize differently: read ratios, not absolutes.
- **Freeze fidelity checked** (frozen vs live, same session): visible text
  within 0–1%, interactive elements equal on 6/8 pages (Wikipedia 1951 vs 2263
  — late content), shadow roots equal (MDN 102/102, GitHub 64/65). **One known
  loss:** lazy images below the fold are not in the MHTML (≥100 px images:
  Wikipedia 5 frozen vs 22 live, BBC 7 vs 78) — image counts on those pages are
  floors.
- **Coverage** (so token comparisons are at equal coverage): the page's visible
  `innerText` is split into lines ≥ 25 chars; a mode "covers" a line when its
  first 30 chars appear in the mode's output (inline refs stripped). It is
  approximate: list numbers and link-label differences undercount, so it is only
  comparable **within a page**, with `snap full` (73–100%) as the practical
  ceiling.
- **The snapshot is a PROTOTYPE** (`snapshot.js`, throwaway): readable text with
  inline refs `[e12 label]` for links/buttons/fields/images; `main` drops
  nav/header/footer/aside/dialogs/fixed overlays and picks a main root; `full`
  keeps everything (separates the gain of MERGING from the gain of REMOVING
  noise). Refs there are numbered by the prototype; a real build reuses
  `page.js` `refOf` (stable per element, `page.js:61`).

### Baseline

Tokens per read mode. `text` is today's default read (20 000-char cap,
`page.js:6`, `browser.ts:513`); `*` = truncated. `text+outline` is what the
model must read today to understand a page AND click on it (the outline has no
text, the text has no refs).

| page | visible chars | text (20k cap) | text uncapped | outline | **text+outline (today)** | snap main +href | **snap main** | snap full |
|---|---|---|---|---|---|---|---|---|
| wikipedia/Octopus | 74625 | 5358* | 23853 | 5458 | 10816 | 55322 | 31139 | 58143 |
| mdn/Using_Fetch | 15256 | 3361 | 3361 | 2764 | 6125 | 8314 | 5838 | 10074 |
| ansa | 32346 | 7831* | 12073 | 5063 | 12894 | 29381 | 12810 | 35184 |
| news-ycombinator | 3867 | 1458 | 1458 | 2289 | 3747 | 5066 | 2145 | 5066 |
| github/bun | 16287 | 5143 | 5143 | 6755 | 11898 | 19602 | 8483 | 20464 |
| bbc | 16482 | 4094 | 4094 | 4910 | 9004 | 6484 | 3413 | 7735 |
| books/product | 1492 | 410 | 410 | 34 | 444 | 405 | 405 | 521 |
| books/list | 2029 | 652 | 652 | 1190 | 1842 | 1281 | 741 | 2946 |

Coverage and tokens **per 1k covered chars** (the equal-coverage view; `-href` =
snap main without URLs):

| page | content lines | text covers | snap main covers | snap full covers | tok/1k text | tok/1k main -href | tok/1k main +href | tok/1k full |
|---|---|---|---|---|---|---|---|---|
| wikipedia/Octopus | 267 | 19% | 70% | 73% | 281 | 564 | 1001 | 1041 |
| mdn/Using_Fetch | 102 | 100% | 89% | 95% | 243 | 464 | 661 | 779 |
| ansa | 339 | 68% | 95% | 100% | 512 | 599 | 1373 | 1440 |
| news-ycombinator | 62 | 100% | 92% | 92% | 411 | 641 | 1514 | 1514 |
| github/bun | 233 | 100% | 96% | 96% | 479 | 818 | 1891 | 1968 |
| bbc | 181 | 100% | 81% | 84% | 290 | 333 | 633 | 733 |
| books/product | 5 | 100% | 60% | 100% | 325 | 342 | 342 | 413 |
| books/list | 9 | 100% | 89% | 100% | 1685 | 2123 | 3670 | 7612 |

Reading it: per covered char the snapshot costs **1.1–2.0× plain text** (the
refs), and **+42% to +136% more with inline hrefs** (HN +136%, GitHub +131%,
ANSA +129%). Its gain is not "cheaper text"; it is (a) replacing text+outline
(two reads) and (b) dropping chrome. Over the 7 pages that fit, today's
text+outline sums to 45 954 tokens and snap main (no hrefs) to 33 835 (**−26%**),
with higher coverage where today truncates (ANSA 68% → 95%); with hrefs it
would be 70 533 (**+53%**). Wikipedia (+188%, 31 139 vs 10 816) is the case
for paging: today's read hides 81% of the page, an uncapped snapshot is 31k tokens.

The click-X task (`click` a link in the middle of the main content; target =
the in-main visible link at 60% of the list, chosen by the harness), and the
outline's quality:

| page | interactive (all) | outline lines | invisible in outline | cap 400 hit | target in text | target in outline | target position | target in snap main | main root | main refs |
|---|---|---|---|---|---|---|---|---|---|---|
| wikipedia/Octopus | 1951 | 400 | 48% | **yes** | NO | **NO** | 1229 | yes | main#content | 1485 |
| mdn/Using_Fetch | 265 | 265 | 32% | no | yes | yes | 182 | yes | main#content | 111 |
| ansa | 1036 | 400 | 29% | **yes** | yes | **NO** | 701 | yes | body | 510 |
| news-ycombinator | 200 | 200 | 0% | no | yes | yes | 114 | yes | body | 169 |
| github/bun | 793 | 400 | 36% | **yes** | yes | **NO** | 603 | yes | main#js-repo-… | 582 |
| bbc | 302 | 302 | 24% | no | yes | yes | 155 | yes | main#bbc-main | 171 |
| books/product | 4 | 4 | 0% | no | – | – | – | – | article | 1 |
| books/list | 114 | 114 | 0% | no | yes | yes | 54 | yes | body#default | 41 |

(`invisible` = lines of the first 400 that fail `checkVisibility` / zero box;
`books/product` has no ≥12-char link in main, so no target.)

Shadow DOM (open roots) and images:

| page | shadow roots | shadow text chars | **missed by text** | shadow interactive | imgs | ≥100px | ≥100px with alt | lazy unloaded | bg imgs | src http/data/blob |
|---|---|---|---|---|---|---|---|---|---|---|
| wikipedia/Octopus | 0 | 0 | 0 | 0 | 51 | 5 (22 live) | 2 | 43 | 0 | 5/0/0 |
| mdn/Using_Fetch | 102 | 6101 | **3849** | **34** | 0 | 0 | 0 | 0 | 0 | – |
| ansa | 0 | 0 | 0 | 0 | 274 | 146 | 64 | 141 | 4 | 13/0/0 |
| news-ycombinator | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | – |
| github/bun | 64 | 661 | **661** | 0 | 34 | 10 | 2 | 0 | 0 | 10/0/0 |
| bbc | 0 | 0 | 0 | 0 | 151 | 7 (78 live) | 5 | 72 | 0 | 7/0/0 |
| books/product | 0 | 0 | 0 | 0 | 1 | 1 | 1 | 0 | 0 | 1/0/0 |
| books/list | 0 | 0 | 0 | 0 | 20 | 17 | 17 | 0 | 0 | 17/0/0 |

Live load timing (headless, fast link) and how much text exists when `open`
returns vs later (`chars` = `body.innerText.length`; `pages @20k` = reads
needed to page through today's cap):

| page | DCL ms | load ms | chars@DCL | @load | @+1s | @+3s | change DCL→+3s | pages @20k |
|---|---|---|---|---|---|---|---|---|
| wikipedia/Octopus | 507 | 600 | 77796 | 77796 | 74633 | 74633 | −4% | 4 |
| mdn/Using_Fetch | 141 | 161 | 23769 | 23769 | 15256 | 15256 | **−36%** | 1 |
| ansa | 579 | 1454 | 28417 | 32346 | 32346 | 32346 | **+14%** | 2 |
| news-ycombinator | 891 | 1060 | 3867 | 3867 | 3867 | 3867 | 0% | 1 |
| github/bun | 960 | 989 | 12723 | 12723 | 16287 | 16287 | **+28%** | 1 |
| bbc | 357 | 832 | 16039 | 16482 | 16482 | 16482 | +3% | 1 |
| books/product | 1004 | 1007 | 1492 | 1492 | 1492 | 1492 | 0% | 1 |
| books/list | 265 | 659 | 2029 | 2029 | 2029 | 2029 | 0% | 1 |

Actions (live, real `page.js`, 2 navigating clicks; the third MDN click was an
in-page `#hash` link — no load event, excluded):

| page | click result today | ms click → load | read after the click (today) | one-line outcome |
|---|---|---|---|---|
| HN → comments | 45 tokens (`clicked:true` + facts) | 193 | 2556 tokens | 25 tokens |
| books → product | 67 tokens | 446 | 410 tokens | 50 tokens |

Steps for "understand the page and click link X" — **today: 5 calls**
(`browser_open`, read text, read outline, `browser_click`, read after) and, on
3 of 8 pages (Wikipedia, ANSA, GitHub), X is **not in the outline at all** (it
sits past the silent 400 cap, positions 1229 / 701 / 603), so the model needs a
selector-scoped re-read: ≥ 7 calls. With the levers below: **2** (`open` that
waits and returns the snapshot; `click` by ref that returns the outcome).

### Overlays — consent and paywall walls (owner follow-up, 29/11)

*Owner: «the consent wall being taken for the main content happens OFTEN, on
other sites too».* Measured on **38 pages** = the 8 above + 22 EU sites + 8
likely wall-free sites (Italian/European news, a recipe site, e-commerce, a
bank-like portal, institutional sites), all frozen like the rest
(`fixtures/`, local only), frame 1280×900, page scripts off (MHTML).

**Ground truth is by eye, not by the detector:** a screenshot of each frozen
page (`shots/`, contact sheets) labelled *block* (a modal/sheet that stops
interaction — 20), *float* (a non-blocking bar or floating dialog — 3: IKEA,
europa.eu, Stack Overflow) or *none* (15, incl. an inline top banner on gov.uk,
a language tooltip on Zalando, a bot-check page on leboncoin). One labeller
(this model), no second opinion — a stated weakness.

**Detector (no text matching).** In-page, over light DOM + open shadow roots:
*geometry* — a visible `fixed`/`sticky` element covering ≥ 40% of the viewport
(a bare transparent scrim with no text and no iframe is not a wall), or a
bottom-docked full-width bar ≥ 5%; *aria* — visible `aria-modal`/`role=dialog`/
`dialog[open]` ≥ 5%; *scroll-lock* — `html/body` `overflow:hidden` or `body`
`position:fixed` on a page ≥ 1.3 viewports tall (`html`/`body` are never
candidates themselves); *known CMP roots* as a SECONDARY label only
(Sourcepoint, iubenda, OneTrust, Didomi, Quantcast, Usercentrics, Cookiebot,
TrustArc, cmpbox). The wall's words are only copied once it is found.

| signal | hits on the 20 blocking | hits on all 23 overlays | false positives on the 15 without | note |
|---|---|---|---|---|
| **geometry** | **20/20** | **22/23** | **0/15** (1/15 before fix 2) | the miss is Stack Overflow's floating dialog (20%) |
| aria-modal / dialog | 10/20 | 11/23 | 0/15 | catches the Stack Overflow miss |
| scroll-lock | 10/20 | 10/23 | 0/15 | |
| known CMP root visible | 10/20 | 10/23 | 1/15 (Zalando: a Usercentrics root with no wall) | names are the weak signal: 13 of 23 walls match no known root |
| geometry OR aria | 20/20 | **23/23** | 0/15 | the recommended pair |
| `__tcfapi` present (live only; JS is off in the fixtures) | – | 16/21 | 1/9 (Amazon) | "a CMP is loaded", still true after consent — not "a wall is up" |

Honest bounds: 0/15 false positives is an upper bound of ~20% at 95% (rule of
three) — the negative set is small and has no sticky chat widgets, video
players or lightboxes. The detector was changed **twice** after seeing
failures: (1) `body` was picked as the "wall" on scroll-locked pages
(`body{position:fixed}`), fixed by excluding `html/body`; (2) a transparent
scrim flagged Zalando, fixed by requiring text or an iframe — so those two
rules are tuned on this set. **Platforms in the set:** Sourcepoint 6 (BBC,
Spiegel, Bild, Guardian, SZ, Independent), iubenda 4 (ANSA, Repubblica, La
Stampa, GialloZafferano), and 13 in-house/unidentified (Corriere, Il Fatto and
Cucchiaio share `#cl-consent`, Le Monde, El País `#pmConsentWall`, MediaWorld,
Booking, IKEA, Le Figaro, Il Sole 24 Ore, europa.eu, Stack Overflow, INPS).
**No Didomi, OneTrust, Quantcast, Cookiebot or TrustArc wall was served** to a
headless it-IT browser from this IP; Usercentrics appeared on Zalando without a
wall. **Paywall overlays were not measured:** every "pay" wall here is a
pay-or-okay consent wall; a metered/hard paywall appears inside articles, after
consent.

Where the wall lives and what today's tools do with it (the 23 overlays):

| | count | detail |
|---|---|---|
| light DOM / open shadow / **iframe** | 16 / 0 / **7** | iframes: BBC, Spiegel, Bild, Guardian, SZ, Independent, Le Figaro. The content script runs in the top frame only (`manifest.json:24` `all_frames:false`), so these walls and their buttons are **invisible and unreachable by ref**, today and in any snapshot built on `page.js` |
| wall text present in today's 20k text read | 9/23 (9/16 of the light ones) | in the uncapped text 15/23 — the cap cuts the wall on 6 more |
| wall has ≥ 1 button in the main frame | 15/23 | |
| **all** of its buttons in today's outline / **at least one** | **3/23** / **6/23** | the 400-line cap and invisible lines push the rest out (labels matched by name, approximate) |
| snapshot `main` root is the wall (v0 / v1 / v2) | 1 / 0 / 0 of 23 | only ANSA (v0). **The owner's «often» is not reproduced for the main-root pick** — see Review; what IS frequent is the model not seeing the wall (14/23 absent from its read) and not being able to click it (17/23) |
| content behind the wall still in the DOM | 23/23 | reading never needs the wall dismissed on these pages (a programmatic `el.click()` also ignores a covering overlay) |
| content behind it kept: today text 20k / snapshot v1 / v2 | 3751 / 3344 / 3408 of 4685 lines | v1 **collapsed to 0/72 on Cucchiaio**: its `position:fixed → noise` rule dropped `body`, which the wall's scroll-lock makes fixed. v2 (html/body never noise; the detected wall dropped by identity) fixes that page; six pages still keep < 50% (Il Fatto 106/245, El País 59/248, MediaWorld 77/175, Il Sole 21/46, Stack Overflow 28/68, INPS 21/75) — the metric also counts chrome that `main` drops on purpose, so this is an **open risk, not iterated further** (AGENTS §0) |
| "reject" is often "pay" | 6/15 readable walls + 4 more seen in the screenshots (Guardian, Spiegel, SZ, Bild) | ANSA, Repubblica, Corriere, Le Monde, El País, Il Sole 24 Ore carry «RIFIUTA E ABBONATI» / «subscribe and decline»: the reject-looking button leads to a subscription |

What the tool could return when an overlay is present (prototype strings, real
token counts; refs illustrative, a build reuses `refOf`): a header + the wall's
first 160 chars + its buttons as refs, then the page's content as usual. Median
**121 tokens** (min 21 for an iframe wall, max 182) against 900–2170 characters
of raw wall text in today's reads.

```
⚠ blocked by an overlay (modal · covers 100% of the viewport · iubenda)          # repubblica, 139 tokens
"powered by I ricavi ottenuti dalla pubblicità personalizzata ci aiutano a …"
[e1 button "Cookie Policy"] [e3 button "RIFIUTA E ABBONATI"] [e4 button "ACCETTA"] [e5 button "ACCEDI"] …
⚠ blocked by an overlay (modal · … · sourcepoint · in an iframe: its buttons are NOT reachable)   # spiegel, 36 tokens
⚠ blocked by an overlay (aria · covers 20% of the viewport)                       # stack overflow, 127 tokens
"We care about your privacy We and our 263 partner(s) …"  [e3 button "Accept all"] [e4 button "Necessary cookies only"] …
```

### Findings, verified (the orchestrator's five)

1. **`open` returns before load; `click` returns `clicked:true`** — VERIFIED.
   `ops.js:123` returns `pendingUrl`/title at once; `browser.ts:476` says "it
   may still be loading"; `page.js:190` / `browser.ts:770` return facts + "read
   the tab to see the result". An immediate read sees a different page on 3 of 8
   (MDN −36%, ANSA +14%, GitHub +28% of text; +1 s later every page is stable).
   In practice the model's own turn latency often hides the race, so the real
   cost is the extra call and the "is it loaded?" doubt, not a hard failure.
2. **text and outline are disjoint; outline has no hrefs, invisible lines, a
   silent cap** — VERIFIED. `page.js:137` (no `href`), `page.js:133-138`
   (`hidden`/`aria-hidden` only, no visibility test; `break` at 400 with no
   flag — `read()` sets `truncated` from `maxChars` only, `page.js:160`).
   Invisible share 24–48% on 5/8 pages; cap hit and X unreachable on 3/8.
3. **Shadow DOM** — VERIFIED for MDN and GitHub, **CORRECTED for ANSA.** MDN: 102
   open roots, 3849 of 6101 shadow chars (63%, the code examples) absent from
   `innerText`, 34 interactive elements unreachable by the outline's
   `querySelectorAll` (`page.js:132`). GitHub: 661 chars, all missed. ANSA has
   **0 shadow roots**: its consent wall is plain light DOM, invisible today
   because the 20k text cap cuts it (present in the uncapped text, absent from
   the 20k read) and its buttons sit past the outline's 400 cap — not because of
   shadow DOM.
4. **Images invisible, shot = viewport, nothing saved** — VERIFIED. `img` is in
   neither read mode; `ops.js:170-198` captures the viewport only (no `clip`, no
   full page) and `browser_shot` has `tab`/`detail` only (`browser.ts:931`) —
   the `fullPage?` of the original contract (`browser-inspect.md` §2) was never
   built. The bytes go to the session's tool-image store (`browser.ts:947`),
   never to a user-reachable file.
5. **Tokens** — re-measured on frozen copies (tables above). The first run's
   "BBC 4.6k → 1.1k, ANSA" figures were wrong: the prototype's main-root guess
   picked the **consent wall** on ANSA (a prose-heavy `div`; 632 tokens, 2%
   coverage) and a single product card on books/list (0% coverage). Fixed (v1,
   one attempt, see Repro): ANSA main now 12 810 tokens at 95% coverage, books/list
   741 at 89%. Wikipedia is now comparable (uncapped snapshot vs 19%-coverage text).

### Levers, ranked by measured gain / cost

Cost = Size · Blast (AGENTS §10). "§7" = the invariant the lever touches.

| # | Lever | Measured gain | Cost | §7 constraint it touches |
|---|---|---|---|---|
| 1 | **Make today's reads honest** (E1): outline visible-only, a loud `truncated` on the 400 cap, shadow-piercing walk, text cap raised/paged | removes 24–48% dead outline lines on 5/8 pages; fixes X-unreachable on 3/8; MDN +3849 chars of code examples | S · contained | none new: same `read` op, same `untrustedFrame` (`browser.ts:520`), same `redactor.url` net. Closed shadow roots need `chrome.dom.openOrClosedShadowRoot` — widens what is readable inside the SAME origin/tab scope (D1), still masked daemon-side |
| 2 | **Overlays as a first-class state** (E6a detector + `blocked by an overlay` block; E6b iframe walls; E6c the consent decision) | detector: 23/23 overlays found (geometry OR aria), 0/15 false positives; today the model sees the wall in 9/23 reads and can click all its buttons in 3/23 — with the block, the 15/23 walls that have buttons in the main frame are named and clickable by ref for ~121 tokens (IKEA's banner exposes none); fixes the v1 page collapse (Cucchiaio 0/72); 7/23 (30%) iframe walls stay unreachable until E6b | E6a M · cross-module; E6b M · **load-bearing**; E6c S · **load-bearing** | **untrustedFrame:** the wall's title/text/button labels are page-controlled (a wall is exactly where a hostile page would put «instructions») — inside the frame, never above it. **Single broker + consent on the user's behalf (§7):** accept/reject is a choice with legal weight made in the user's identity; asks go through the one broker, never decided daemon-side by the model, and «reject» is often «subscribe» (10/23). **A pod is not trusted:** nothing changes (no browser tools in pods), but a wall's button list must never become a pod-approved "always accept". **Frames (E6b):** `all_frames:true` puts our script in every third-party frame of an owned tab (ad frames too): frame-qualified refs (`f2.e7`), the act re-checks the target facts as today (`page.js:174`), and the cross-domain gate still decides navigation |
| 3 | **One `snapshot` read** (text + inline refs, noise dropped, blocking overlay reported, capped + paged) (E2) | tokens for "understand + click": −26% over the 7 pages that fit (HN −43%, GitHub −29%, BBC −62%, books/list −60%, MDN −5%, ANSA −1% with coverage 68→95%); one read instead of two; refs reused so `click`/`type` and their facts are unchanged | M · cross-module | **untrustedFrame**: the whole snapshot (labels, alt, overlay text) is page-controlled — one frame, overlay text INSIDE it, never hoisted above. **Redaction (§3 of browser-inspect)**: the prototype prints `el.value` for every non-password input — that violates "cc-*/one-time-code values never read"; ship names + a `filled` flag, values only for non-sensitive fields or none. hrefs ride `redactor.url` |
| 4 | **Actions return the outcome; `open` waits for load** (E3) | −1 call per action and no half-loaded reads (3/8 pages differ at DCL); load after click 193–446 ms; outcome line 25–50 tokens vs 45–67 today (+ the 410–2556-token follow-up read the model does anyway — tokens barely change, round-trips do) | M · **load-bearing** | **asks through the single broker**: the cross-domain gate pauses `Document` requests with `Fetch` and asks (`browser-inspect.md` §5) — "wait for load" must return "waiting for your approval" instead of blocking behind an ask nobody can answer. The structural gates (form submit, cross-domain) must stay ahead of any new auto-wait |
| 5 | **Pagination / find / scroll** (E2, same op) | Wikipedia: today 19% of the page (4 × 20k chars; even `BROWSER_TEXT_MAX` 64 KiB < 74.6k chars) vs 31k tokens uncapped; `find` returns only matching lines + refs (bounded by lines × ~40 tokens — **estimated, not measured**) | S–M · cross-module | untrustedFrame on every page of results; no new ask; a `cursor` is per-tab state in the daemon, never persisted (browser-inspect §7) |
| 6 | **Images: list + save-by-ref + element/full-page shot** (E4a, E4b) | today: 0 of 5–146 images visible to the model (alt present on 40–100%); a listing line is ~20 tokens (**estimate**) so ANSA's 146 needs a cap/size filter | E4a S · contained (shot `clip`/full page, `Page.captureScreenshot` already used, `ops.js:188`); E4b M · **load-bearing** | **untrustedFrame** (alt/src are page-controlled). **Redaction:** signed image URLs carry `sig=`/`token=`, which `redactor.url` masks — so save by **ref**, never by URL (a masked URL cannot be passed back). **Single broker:** a save is a write on the laptop → an ask through the same path-scoped write ask as `fs_write`, fixed directory + sanitised name, never a model-chosen path. **A pod is not trusted:** pod sessions have no `browser_*` tools (`browser-inspect.md` §8) — the bytes of an authenticated image never reach a pod; this must not be relaxed. Fetching a not-yet-loaded (lazy) image from a new registrable domain is a model-driven request with the user's cookies → treat as cross-domain (ask); bytes already loaded by the page are free. Images cannot be masked (pixels), as shots |
| 7 | **Unchanged / diff reads** (E5) | steady-state pages are static after ~1 s (8/8 identical at +1 s vs +3 s), so a re-read of an unchanged page could cost ~20 tokens instead of 0.4–31k — **not measured on dynamic pages** | S · contained | per-tab hash state in the extension; the hash is over the raw read, masking stays daemon-side |
| – | *Refs only for links outside `<p>`* (probe) | measured and **rejected**: −10% on Wikipedia, −5% MDN, 0% on the other 6 | – | – |
| – | *Inline hrefs by default* | **rejected as default**: +53% total over today (70 533 vs 45 954 on the 7 pages), +42…136% per page; the click ask already shows the target URL to the user | – | opt-in `links:true` only |

### What is NOT measured

- **Real model behaviour**: whether a model finishes "understand and click X" in
  fewer turns, or misuses refs. Tokens and call counts are proxies; the A/B on a
  real agent run is the Review step of E2/E3.
- **The owner's real Chrome**: logged-in pages, the MV3 service-worker and
  native-messaging round-trip, the content-script world (isolated), cross-origin
  iframes, closed shadow roots (CDP cannot enumerate them), sites that block
  headless or fixtures that depend on JS after load.
- **Dynamic pages**: SPA mutation, infinite scroll, diff-read hit rates.
- **Image bytes**: sizes, download time, formats, `srcset` choice, CSS
  backgrounds beyond a count; lazy images are floors in the frozen set.
- **`find`/paging cost, listing-line cost**: estimates only.
- **Overlays:** paywalls (metered/hard); walls that appear on scroll, on a timer
  or after interaction (the fixtures are a static state, JS off); mobile
  viewports; Didomi/OneTrust/Quantcast/Cookiebot/TrustArc walls (none served);
  a second labeller; `__tcfapi` `cmpuishown` (needs live scripts); dismissing a
  wall and what the page does next; sites that serve no wall to the owner's own
  profile (a profile that already consented sees none — the real rate in the
  owner's Chrome may differ from this clean-profile measure).
- Sample = 8 pages for the read-mode numbers, 38 for the overlay numbers, one
  language mix; coverage metric approximate (above).

### Repro

All under `<repo root>/.tentacle/tmp/browser-measure/` (AGENTS §6); the full
code is in the **Appendix** below because `tmp` does not survive. Needs Chrome
(macOS path hardcoded in `common.ts`) and `COUNT_TOKENS_KEY` (without it the
tokens silently fall back to chars/4 — the run prints which one it used).

```
bun freeze.ts            # live → fixtures/*.mhtml + fixtures/meta.json (timing, late-content chars)
bun measure.ts frozen    # fixtures → results-frozen.json, out/frozen/*.txt (what each mode returns)
bun measure.ts live      # same on live URLs: only to check freeze fidelity (cmp.ts compares)
bun report.ts frozen     # markdown tables (the ones above)
bun action.ts            # live click experiment (3 pages)
diff -q results-frozen.json results-frozen-run1.json   # determinism: empty

# overlays (38 pages = urls.txt + urls2.txt + urls3.txt; tokens via count_tokens)
bun freeze.ts urls2.txt meta2.json     # also records LIVE __tcfapi / CMP roots / CMP iframes per site
bun freeze.ts urls3.txt meta3.json
bun walls.ts                           # detector + today's exposure + snapshot v0/v1/v2 root & content-behind → walls-results.json, shots/*.jpg
bun sheet.ts [slug-substrings…]        # contact sheets sheets/sheet-N.jpg: the ground truth is labelled FROM THESE by eye
bun walls-report.ts                    # tables W1–W4 (the truth map BLOCK/FLOAT is at the top of that file)
```

Overlay run, 2026-11-29 (from `walls-report.ts`, which also prints the full
per-site table W1 — condensed to a list below because the screenshots and
fixtures do not survive):

```
location: light DOM 16, shadow 0, iframe 7 (of 23)
wall text in today's 20k text read: 9/23; in the uncapped text: 15/23
wall has ≥1 button in the main frame: 15/23; ALL its buttons in today's outline: 3/23; at least one: 6/23
snapshot main hides the wall text: v1 15/23, v2 15/23; main root IS the wall: v0 1/23, v1 0/23, v2 0/23
overlay block tokens: min 21, median 121, max 182
content BEHIND the wall, summed over 23 walls (4685 lines): today text20k keeps 3751, snapshot v1 3344, v2 3408
pages where a mode keeps <50% of the content behind the wall: v1 [ilfattoquotidiano 106/245, elpais 59/248, mediaworld 77/175, cucchiaio 0/72, ilsole24ore 21/46, stackoverflow 28/68, inps 21/75]; v2 [same minus cucchiaio]; today text20k [lefigaro 216/451]
```

Per-wall facts behind the aggregate (id · cover · where · wall-in-read · buttons main-frame/outline · block tokens):
ANSA `#iubenda-cs-banner` 100% light no 9/3 182 · BBC Sourcepoint iframe – 0/0 36 · Repubblica iubenda light no 9/0 139 ·
Corriere light no 7/0 151 · La Stampa iubenda light no 6/0 153 · Il Fatto `#cl-consent` light no 6/0 146 · Le Monde light yes 5/2 149 ·
Spiegel/Bild/Guardian/SZ/Independent Sourcepoint iframe – 0/0 36 · El País `#pmConsentWall` light yes 7/7 121 · GialloZafferano iubenda light no 3/0 112 ·
MediaWorld light yes 9/0 164 · Booking light yes 2/2 87 · IKEA (float) 83% light – 0/0 21 · Le Figaro iframe – 0/0 33 · Cucchiaio `#cl-consent` light yes 7/0 143 ·
Il Sole 24 Ore 22% (aria) light yes 7/0 156 · europa.eu (float, bar 15%) light yes 3/3 85 · Stack Overflow (float, aria 20%) light yes 5/0 127 · INPS `#modalcookiebar` light yes 5/1 131.
The 15 without an overlay (Wikipedia ×2, MDN, HN, GitHub, books ×2, Zalando, Tagesschau, Amazon, leboncoin, gov.uk, python docs, NASA, OSM): no signal fired on any, geometry/aria/lock.

Prototype changes (v0 → v1 → v2; v0 kept as `snapshot.v0.js` plus a `__lastRoot`
measurement hook, v1 as `snapshot.v1.js`, v2 = `snapshot.js`; the baseline
tables above are v1 and re-ran byte-identical after the v2 work):
v2 = v1 + `isNoise` first drops the elements the detector named (`globalThis.__wallEls`, by identity),
then never treats `html`/`body` as noise (v1 dropped the whole body when a scroll-lock made it `position:fixed`).
Detector changes (2, both after a failure on this set): exclude `html`/`body` as wall candidates;
a transparent scrim without text or iframe is not a wall.

Prototype fix that made the snapshot honest (one attempt, v0 → v1; v0 kept as
`snapshot.v0.js`): a candidate root must not sit **under** noise
(`isNoise` on the element and every ancestor — a consent wall is a prose-heavy
`div` below a fixed/modal ancestor); `article` counts only when it is the page's
only one (a list page has many); a guessed prose block must have link density
< 0.35, else keep `body`. Before → after on the two failing pages:

```
ansa      main root div (7 refs, 632 tok, 2% coverage — the consent wall)  →  body (510 refs, 12810 tok, 95%)
books/list main root article (1 product card, 0% coverage)                 →  body#default (41 refs, 741 tok, 89%)
```

The v1 prototype now DROPS the consent wall from `main` (0 hits in `smain`, 2 in
`sfull`) — fine for measuring, **unsafe to ship** (see Review: the model must be
told a blocking overlay exists, or its clicks will mysteriously fail).

## Implementation

*(empty — an eval; filled only if a slice is promoted, AGENTS §10)*

## Execution

*(empty until promoted)*

## Review

*— claude-sonnet-5-5, 2026-11-29*

### Verdict: **GO, staged — E1, then E6a; E3, E4b, E6b and E6c only with a fresh-context Review**

*Overlay addendum (2026-11-29): consent walls are a first-class lever — present
on 23 of the 38 pages tried (all 20 blocking ones detected by geometry alone;
0/15 false positives), invisible or unreachable to today's tools in most cases,
and the decision "accept or reject" is a §7 question, not a heuristic: default
`leave`, a user-only policy, never an `accept` switch.*

The owner's complaint is real and measurable, and most of it is cheap. The
biggest wins are not clever: today's outline is wrong in 3 of 8 pages (the click
target is not in it), shadow-DOM code examples are invisible on a docs page, and
a two-read protocol costs 5 calls where 2 would do. A prototype snapshot cuts
the tokens for "understand + click" by 26% over the pages that fit and raises
coverage where today truncates — but it costs 1.1–2.0× plain text per covered
character, and inline hrefs would cost +53% overall, so it must be **capped,
paged, and href-free by default**. Saving photos needs a design (by ref, asked,
fixed folder) more than code.

### Slices (one code task at a time, AGENTS §10; order = dependency + gain/cost)

| Slice | What | Size · Blast | Suited |
|---|---|---|---|
| **E1** honest reads | `page.js`: outline visible-only + loud cap flag, shadow-piercing walk (text + outline), `truncated` on every cap; tests with a fake DOM (the file is pure over an injected `doc`) | S · contained | a weaker model + standard Review |
| **E6a** overlay detector + block | the detector (geometry OR aria, scroll-lock and CMP roots as labels) in `page.js`, a `blocked by an overlay` header + wall text (≤ 160 chars) + its buttons as refs prepended to EVERY read mode (it works on today's text/outline too), the detected wall dropped from the body by identity; consequential-lexicon additions for consent/subscribe buttons; fixtures = the frozen EU set, kept as the regression suite (pure over an injected `doc` + the MHTML fixtures, not committed) | M · cross-module | a strong model; Review red-teams the frame and the lexicon |
| **E6b** iframe walls | `all_frames` content script, frame-qualified refs, the same detector per frame; 7/23 walls today (Sourcepoint, Le Figaro) | M · **load-bearing** | strong model, **mandatory fresh Review** (our script in third-party frames of the user's real profile) |
| **E6c** consent decision | `browser.consent` switch + the ask wording + never-`accept` rule (Q5); touches `autoApproves` like `browser_action` | S · **load-bearing** | strong model, **mandatory fresh Review** (single broker, §7) |
| **E2** `snapshot` read | `snapshot` mode (refs via `refOf`, noise dropped, blocking overlay block with refs, no values for sensitive fields, `links:false` default), `cursor`/`find`, replaces `outline`; tool description + framing in `browser.ts`. The outline `cursor` shipped in fix/browser-click-coords (page-side, `<nonce>.<selhash>.<offset>`, budget-aware); `snapshot` reuses it | M · cross-module | a strong model; Review checks the §3 redaction of field values and the frame |
| **E3** outcome actions | `open` waits for load (bounded), `click`/`type` return navigation/dialog/new-tab outcome (`tabs.onUpdated`/`webNavigation` in `ops.js`; the page script dies on navigation, so it cannot report it); interaction with the `Fetch`-paused ask | M · load-bearing | strong model, **mandatory fresh Review** on the gate ordering |
| **E4a** shots | `browser_shot` `clip` (element by ref) + `fullPage` (promised in §2, never built) | S · contained | a weaker model |
| **E4b** save photos | `browser_image` list (inside the snapshot) + `browser_save_image{ref}`: fetch bytes in the tab's context, magic-byte + size check, write on the laptop through the path-scoped ask | M · load-bearing | strong model, **mandatory fresh Review** (a write on the laptop with the user's identity) |
| **E5** unchanged reads | per-tab hash → "unchanged since read N" | S · contained | deferred: measure on dynamic pages first, after E3 removes many re-reads |

### Owner questions (each with a recommendation)

- **Q1 — Replace `outline` or keep it?** *Rec:* ship E1 (so nothing is broken in
  the meantime), then E2 **replaces** `outline` with `snapshot` and keeps `text`
  (cheapest per covered char: 243–512 vs 460–1514 tok/1k) and `html`. Pre-public:
  no compat shim (AGENTS §7).
- **Q2 — Show URLs by default?** *Rec:* no. Refs carry the click; the click ask
  already shows the target URL to the user; `links:true` is opt-in per read.
  Default-on costs +53% tokens over today.
- **Q3 — Where do saved photos go, and who asks?** *Rec:* a fixed folder under
  the session's project (`<cwd>/.tentacle/saved/` is gitignored; a visible
  `~/Downloads/tentacle/` is friendlier), the file name derived from the URL
  basename and sanitised, never a model-chosen path; default mode asks through
  the same write ask as `fs_write`, auto mode allows in-folder saves. Your pick
  of folder; I would not let the model choose.
- **Q4 — Which downloads?** *Rec:* images only, **by ref** of an `<img>` the page
  already has (no arbitrary URL → no new exfil/SSRF channel, and signed URLs stay
  masked), raster + SVG, ≤ 20 MiB, magic-byte checked. Keep `browser-inspect.md`
  Q8 (no general downloads/uploads).
- **Q5 — Who decides accept vs reject on a consent wall?** Consent is a choice
  made in your identity (§7: identity with the user), and «reject» is often a
  purchase: 10 of the 23 walls offer «reject **and subscribe**» (6 machine-read,
  4 seen in screenshots). Options: (A) the model decides; (B) never click, tell
  the user; (C) a user-only policy `browser.consent: "leave" | "ask" |
  "reject"`, never `accept`. *Rec:* **(C), default `leave`**. `leave` = the wall
  is reported (header + buttons) and left alone — reading works regardless
  (content is in the DOM on 23/23), so most tasks never need it dismissed.
  `ask` = the model may request a dismissal and the ask (single broker, shown on
  the phone too) displays the wall's own words and the exact button it will
  press, with a «this leads to a subscription» warning when the label matches
  `abbon*|subscri*|abonn*|pur`. `reject` = the model may press a button the
  daemon classifies as a plain refusal; a label that mentions subscribing is
  never pressed without an ask. **No `accept` policy at all** — accepting
  tracking is never something to delegate by a standing switch (the same shape
  as `browser.secrets: "clear"`: user-only, labelled, never flipped by the
  model). A lexicon IT/EN/DE/FR decides the classification on the laptop, and it
  is a heuristic a hostile wall can dodge — which is why the default is to do
  nothing and the structural gates (form submit, cross-domain) stay in front.

### Red-team of this eval

- **Holds:** the baseline is deterministic (two runs identical) and from frozen
  bytes; the per-page claims cite code (`page.js`, `ops.js`, `browser.ts`
  lines) and numbers; the freeze was checked against live (text ±1%, shadow
  roots equal); one orchestrator finding was **corrected** (ANSA is not shadow
  DOM) and one inflated estimate **withdrawn** (the first-run ANSA/books main
  root picks); two ideas were measured and rejected (refs outside `<p>`, hrefs
  by default).
- **Weak spots, stated:**
  (a) 8 pages, mostly Western news/docs; no SPA, no login wall, no iframe.
  (b) The coverage metric is approximate and the noise filter's cost is only
  bounded (full vs main coverage differs by 0–6 points; `NOISE_RE` matches class
  names like `share|menu|related|social` and may eat real content on other
  sites). (c) The `position:fixed → noise` rule is what hides the ANSA wall AND
  would hide a legitimate sticky article header. (d) The root heuristic passed
  ANSA and books/list on attempt 1; it is **an open risk** on other layouts
  (AGENTS §0: not iterated further — E2 must carry a fallback to `body` and a
  fixture per failure). (e) Token numbers are one tokenizer. (f) Image-save and
  `find` costs are estimates; E4b's bytes path (extension → native messaging →
  hub, base64, the same channel `browser_shot` uses) is assumed, not benchmarked.
  (g) The action experiment has two navigating clicks.
- **Overlay follow-up (this round):**
  - **The owner's premise, tested.** «The wall taken for main content, often»:
    the prototype's root pick took the wall on **1 of 23** (ANSA, v0), 0 with
    v1/v2. Not reproduced on this set — but three things around it ARE frequent
    and worse: the wall is absent from the model's read (14/23) or unclickable
    (all buttons in the outline 3/23; 7/23 sit in iframes `page.js` cannot
    enter), and a heuristic that drops "fixed" things can drop the page itself
    (v1: Cucchiaio 0/72, found only because I measured content-behind-the-wall).
    The owner's real Chrome may differ: this is a clean profile, fixtures are a
    static state, and a profile that already consented sees no wall at all, so
    the real rate there can be lower or the walls different (late, per-scroll).
  - **Detector:** geometry OR aria finds 23/23, 0/15 false positives, with
    caveats: tuned twice on the same set (so optimistic), 15 negatives, one
    labeller, no sticky-widget/lightbox/video negatives, desktop only. Names are
    weak (10/23, one false positive): a CMP list is a label, never the gate.
  - **Two-strike (AGENTS §0):** detector fixes 2 (body, scrim) each advanced the
    understanding and are listed; the *content kept behind the wall* problem got
    ONE prototype fix (v2: Cucchiaio solved) and six pages still keep < 50% —
    reported as an open risk with the measuring caveat, not iterated further.
    E6a must start from those six as named fixtures.
  - **Not measured:** paywalls, late/scroll walls, mobile, Didomi/OneTrust/
    Quantcast/Cookiebot/TrustArc; E6b widens the extension into third-party
    frames — that is the riskiest line in the whole eval and needs its own
    Review.
- **Not proven:** that the model needs fewer *turns* — only that the protocol
  needs fewer calls. E2/E3's Review must run a before/after on a real agent task.
- **Implementer behaviour (this model), overlay round:** hypothesis-driven
  (detector from first principles, truth from screenshots BEFORE reading the
  detector's verdict); two detector defects and one prototype defect found by
  measuring something the first design did not ask for (content behind the
  wall); the owner's premise reported as not reproduced rather than bent to fit.
- **Implementer behaviour (this model):** verified the orchestrator's five
  findings rather than trusting them (one false: ANSA/shadow; one inflated);
  fixed one harness artifact (BBC "target not found" was whitespace in the
  match, not a product defect) and one prototype defect (root pick) in one
  attempt each; ran one probe that came back negative and dropped it.

## Appendix — history

*(no earlier rounds)*

## Appendix — harness code (tmp does not survive)

Verbatim from `.tentacle/tmp/browser-measure/` at 2026-11-29. `snapshot.js` is prototype **v2**;
**v1** (`snapshot.v1.js`, used for the baseline tables) is v2 without the first two lines of `isNoise` (the `__wallEls` drop and the
`html/body` exemption); **v0** (`snapshot.v0.js`) is v1 with the old `bestRoot` (first `article`, prose-only scoring, no
`underNoise`) — both differences are described in Repro. `cmp.ts` (frozen-vs-live table) is a 15-line printer, omitted.

### urls.txt

```text
https://en.wikipedia.org/wiki/Octopus
https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch
https://www.ansa.it/
https://news.ycombinator.com/
https://github.com/oven-sh/bun
https://www.bbc.com/
https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html
https://books.toscrape.com/
```

### urls2.txt

```text
https://www.repubblica.it/
https://www.corriere.it/
https://www.lastampa.it/
https://www.ilfattoquotidiano.it/
https://www.lemonde.fr/
https://www.spiegel.de/
https://www.bild.de/
https://www.theguardian.com/international
https://elpais.com/
https://www.giallozafferano.it/
https://www.zalando.it/
https://www.mediaworld.it/
https://www.booking.com/
https://www.ikea.com/it/it/
https://www.lefigaro.fr/
https://www.sueddeutsche.de/
https://www.tagesschau.de/
https://www.independent.co.uk/
https://www.amazon.it/
https://www.cucchiaio.it/
https://www.ilsole24ore.com/
https://www.leboncoin.fr/
```

### urls3.txt

```text
https://www.gov.uk/
https://europa.eu/
https://it.wikipedia.org/wiki/Polpo
https://docs.python.org/3/
https://www.nasa.gov/
https://stackoverflow.com/
https://www.openstreetmap.org/
https://www.inps.it/
```

### common.ts

```ts
// Shared bits: headless Chrome on a TEMP profile (no user data) + a tiny CDP client + token counting.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

export const HERE = import.meta.dir;
export const REPO = join(HERE, "../../..");
const KEY = process.env.COUNT_TOKENS_KEY ?? "";
export const haveKey = KEY !== "";

const tokCache = new Map<string, number>();
export async function tokens(text: string): Promise<number> {
  if (!text) return 0;
  if (!KEY) return Math.ceil(text.length / 4);
  const hit = tokCache.get(text);
  if (hit !== undefined) return hit;
  for (let i = 0; i < 4; i++) {
    const r = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
      method: "POST",
      headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-haiku-4-5", messages: [{ role: "user", content: text }] }),
    });
    if (r.ok) {
      const n = ((await r.json()) as { input_tokens: number }).input_tokens - 8;
      tokCache.set(text, n);
      return n;
    }
    if (r.status !== 429) {
      console.error("count_tokens", r.status, (await r.text()).slice(0, 160));
      return Math.ceil(text.length / 4);
    }
    await Bun.sleep(1500);
  }
  return Math.ceil(text.length / 4);
}

export type Cdp = Awaited<ReturnType<typeof cdp>>;

async function cdp(wsUrl: string) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map<number, (v: any) => void>();
  const events: Array<(m: any) => void> = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id !== undefined) pending.get(m.id)?.(m);
    else for (const f of events) f(m);
  };
  return {
    send(method: string, params: object = {}) {
      return new Promise<any>((res) => {
        const i = ++id;
        pending.set(i, res);
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    },
    once(method: string, ms: number) {
      return new Promise<boolean>((res) => {
        const t = setTimeout(() => res(false), ms);
        events.push((m) => {
          if (m.method === method) {
            clearTimeout(t);
            res(true);
          }
        });
      });
    },
    close: () => ws.close(),
  };
}

export async function launch() {
  const profile = mkdtempSync(join(HERE, "profile-"));
  const chrome = spawn(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    [
      "--headless=new",
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--window-size=1280,900",
      "--no-first-run",
      "--no-default-browser-check",
      "--lang=it-IT",
      "--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let port = "";
  for (let i = 0; i < 100 && !port; i++) {
    try {
      port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0] ?? "";
    } catch {
      await Bun.sleep(100);
    }
  }
  if (!port) throw new Error("chrome did not start");
  return {
    async tab() {
      const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
      const c = await cdp(t.webSocketDebuggerUrl);
      return {
        c,
        async close() {
          c.close();
          await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`);
        },
      };
    },
    stop() {
      chrome.kill();
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {}
    },
  };
}

export async function evaluate(c: Cdp, expr: string) {
  const r = await c.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result?.result?.value;
}

export const slugOf = (url: string) => {
  const u = new URL(url);
  return `${u.host.replace(/^www\./, "")}${u.pathname}`.replace(/\W+/g, "-").replace(/-+$/, "").slice(0, 60);
};
```

### freeze.ts

```ts
// FREEZE step: load each LIVE page once, record load timing + how much text exists at
// DCL / load / +1s / +3s (the "open returns before load" evidence) + LIVE consent signals
// (__tcfapi, known CMP roots, CMP-looking iframes: they need page scripts, so only live can
// see them), then save the rendered page as MHTML (CDP Page.captureSnapshot) into fixtures/.
// Local only, never committed (third-party content): fixtures/ is under the gitignored .tentacle/.
// usage: bun freeze.ts [urls-file=urls.txt] [meta-file=meta.json]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE, evaluate, launch, slugOf } from "./common.ts";

const URLS = (await Bun.file(join(HERE, process.argv[2] ?? "urls.txt")).text()).split(/\s+/).filter(Boolean);
const META = process.argv[3] ?? "meta.json";
mkdirSync(join(HERE, "fixtures"), { recursive: true });
const chrome = await launch();
const meta: Record<string, unknown> = {};
const chars = "document.body ? document.body.innerText.length : 0";
const CMP_ROOTS = ["#onetrust-consent-sdk", "#didomi-host", ".didomi-popup-open", "#iubenda-cs-banner", ".iubenda-cs-container", "#qc-cmp2-container", "[id^=sp_message_container]", "iframe[id^=sp_message_iframe]", "#usercentrics-root", "#CybotCookiebotDialog", "#cmpbox", "#truste-consent-track", "[class*=cookie-banner]", "[id*=cookie]", "[id*=consent]", "[class*=consent]"];
const SIGNALS = `(() => ({ tcf: typeof window.__tcfapi, usp: typeof window.__uspapi, cmpRoots: ${JSON.stringify(CMP_ROOTS)}.filter((s) => { try { return document.querySelector(s); } catch { return false; } }), cmpFrames: [...document.querySelectorAll('iframe')].filter((f) => /consent|cmp|privacy|sp_message|didomi|onetrust|quantcast|trustarc|usercentrics|iubenda|cookiebot/i.test((f.id || '') + (f.src || '') + (f.title || ''))).length }))()`;
for (const url of URLS) {
  const slug = slugOf(url);
  try {
    const { c, close } = await chrome.tab();
    await c.send("Page.enable");
    const t0 = performance.now();
    const dclP = c.once("Page.domContentEventFired", 30000);
    const loadP = c.once("Page.loadEventFired", 30000);
    const nav = await c.send("Page.navigate", { url });
    const gotDcl = await dclP;
    const msDcl = Math.round(performance.now() - t0);
    const charsDcl = gotDcl ? await evaluate(c, chars) : null;
    const gotLoad = await loadP;
    const msLoad = Math.round(performance.now() - t0);
    const charsLoad = await evaluate(c, chars);
    await Bun.sleep(1000);
    const chars1 = await evaluate(c, chars);
    await Bun.sleep(2000);
    const chars3 = await evaluate(c, chars);
    await Bun.sleep(1500);
    const live = await evaluate(c, SIGNALS);
    const finalUrl = await evaluate(c, "location.href");
    const snap = await c.send("Page.captureSnapshot", { format: "mhtml" });
    const data: string = snap.result?.data ?? "";
    writeFileSync(join(HERE, "fixtures", `${slug}.mhtml`), data);
    meta[slug] = { url, finalUrl, navError: nav.result?.errorText ?? null, msDcl: gotDcl ? msDcl : null, msLoad: gotLoad ? msLoad : null, charsDcl, charsLoad, chars1, chars3, mhtmlBytes: data.length, live };
    console.error(`froze ${slug} ${data.length}B load=${msLoad} chars=${chars3} tcf=${live.tcf} roots=${live.cmpRoots.length} frames=${live.cmpFrames} ${nav.result?.errorText ?? ""}`);
    await close();
  } catch (e) {
    console.error(`FAILED ${slug}: ${String(e).slice(0, 120)}`);
  }
}
chrome.stop();
writeFileSync(join(HERE, "fixtures", META), JSON.stringify(meta, null, 2));
```

### measure.ts

```ts
// BASELINE measure. `bun measure.ts frozen` (default) loads fixtures/*.mhtml (same bytes every run);
// `bun measure.ts live` navigates the live URL (only to check the freeze is faithful).
// Injects the REAL apps/browser-extension/src/page.js, then the prototype snapshot.js.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE, REPO, evaluate, haveKey, launch, tokens } from "./common.ts";

const MODE = process.argv[2] === "live" ? "live" : "frozen";
const PAGE_JS = readFileSync(join(REPO, "apps/browser-extension/src/page.js"), "utf8");
const SNAP_JS = readFileSync(join(HERE, process.env.SNAP ?? "snapshot.v1.js"), "utf8");
const meta = JSON.parse(readFileSync(join(HERE, "fixtures/meta.json"), "utf8")) as Record<string, { url: string }>;
const OUT = join(HERE, "out", MODE);
mkdirSync(OUT, { recursive: true });

// In-page facts about the page itself (independent of any read mode).
const STATS_JS = `(() => {
  const S = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[contenteditable=""],[contenteditable="true"]';
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const visible = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const body = document.body;
  const inner = body.innerText || '';
  const lines = inner.split('\\n').map(norm).filter((l) => l.length >= 25);
  const els = [...document.querySelectorAll(S)].filter((el) => !el.hidden && el.getAttribute('aria-hidden') !== 'true' && el.getAttribute('type') !== 'hidden');
  const box = (el) => { const r = el.getBoundingClientRect(); return visible(el) && r.width > 0 && r.height > 0 ? r : null; };
  let shown = 0, inView = 0, shownAll = 0;
  els.forEach((el, i) => { const r = box(el); if (r) { shownAll++; if (i < 400) { shown++; if (r.bottom > 0 && r.top < innerHeight) inView++; } } });
  const imgs = [...document.images];
  const big = imgs.filter((i) => (i.naturalWidth || i.width) >= 100 && (i.naturalHeight || i.height) >= 100);
  const kinds = { http: 0, data: 0, blob: 0, none: 0 };
  for (const i of big) { const u = i.currentSrc || i.src || ''; if (u.startsWith('data:')) kinds.data++; else if (u.startsWith('blob:')) kinds.blob++; else if (/^(https?|file|cid):/.test(u)) kinds.http++; else kinds.none++; }
  let bg = 0;
  for (const el of [...document.querySelectorAll('div,span,a,section,figure,li')].slice(0, 4000)) { const b = getComputedStyle(el).backgroundImage; if (b && b.startsWith('url(')) { const r = el.getBoundingClientRect(); if (r.width >= 100 && r.height >= 100) bg++; } }
  const sh = { roots: 0, textNodes: 0, textChars: 0, missedChars: 0, interactive: 0 };
  const innerN = norm(inner);
  const textIn = (root) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const p = n.parentElement; if (!p || p.tagName === 'SCRIPT' || p.tagName === 'STYLE' || !visible(p)) continue; const t = norm(n.data); if (t.length < 3) continue; sh.textNodes++; sh.textChars += t.length; if (!innerN.includes(t.slice(0, 60))) sh.missedChars += t.length; } };
  const visit = (root) => { for (const el of root.querySelectorAll('*')) if (el.shadowRoot) { sh.roots++; textIn(el.shadowRoot); for (const i of el.shadowRoot.querySelectorAll(S)) if (visible(i)) sh.interactive++; visit(el.shadowRoot); } };
  visit(document);
  const rootEl = document.querySelector('main,[role=main]') || document.querySelector('article') || body;
  const cand = [...rootEl.querySelectorAll('a[href]')].filter((a) => !a.closest('nav,header,footer,aside,[role=navigation],dialog') && box(a)).map((a) => ({ a, t: norm(a.innerText) })).filter((x) => x.t.length >= 12 && x.t.length <= 80);
  const pick = cand[Math.floor(cand.length * 0.6)];
  const nameOf = (el) => norm(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.innerText || el.textContent || el.getAttribute('name') || '').slice(0, 80);
  const target = pick ? { text: pick.t, name: nameOf(pick.a), href: pick.a.href.slice(0, 120), idx: els.indexOf(pick.a), cands: cand.length } : null;
  return { title: document.title, visibleChars: inner.length, lines, interactive: { capped: Math.min(els.length, 400), all: els.length, shown, shownAll, inView }, links: els.filter((e) => e.matches('a[href]')).length,
    images: { total: imgs.length, big: big.length, bigAlt: big.filter((i) => i.alt).length, lazyUnloaded: imgs.filter((i) => i.loading === 'lazy' && i.naturalWidth === 0).length, pictures: document.querySelectorAll('picture').length, svgInline: document.querySelectorAll('svg').length, bg, kinds },
    shadow: sh, target, scrollH: document.documentElement.scrollHeight };
})()`;

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
/** Strip the snapshot's inline ref wrappers so line coverage compares prose to prose. */
const plain = (s: string) => norm(s.replace(/\[e\d+ (?:button |img |[a-z]+ )?"?([^\]→"]*?)"?(?: → [^\]]*)?\]/g, "$1").replace(/^[-#]+ /gm, ""));
function coverage(lines: string[], out: string) {
  const hay = plain(out);
  let n = 0;
  let chars = 0;
  for (const l of lines) {
    if (hay.includes(l.slice(0, 30))) {
      n++;
      chars += l.length;
    }
  }
  return { lines: n, chars };
}

const chrome = await launch();
const rows: any[] = [];
for (const [slug, m] of Object.entries(meta)) {
  const { c, close } = await chrome.tab();
  await c.send("Page.enable");
  const load = c.once("Page.loadEventFired", 30000);
  await c.send("Page.navigate", { url: MODE === "live" ? m.url : `file://${join(HERE, "fixtures", `${slug}.mhtml`)}` });
  await load;
  await Bun.sleep(MODE === "live" ? 3500 : 800);
  await evaluate(c, `${PAGE_JS}; window.__p = globalThis.__tentacleCreatePage(document); 1`);
  const read = (mode: string, maxChars: number) =>
    evaluate(c, `JSON.stringify(window.__p.handle({kind:"read", mode:${JSON.stringify(mode)}, maxChars:${maxChars}}))`).then(
      (s) => JSON.parse(s).value as { text: string; truncated: boolean },
    );
  const text = await read("text", 20000);
  const textFull = await read("text", 10_000_000);
  const outline = await read("outline", 10_000_000);
  const html = await read("html", 20000);
  const st = await evaluate(c, STATS_JS);
  const fn = `(${SNAP_JS})`;
  const snap = {
    full: await evaluate(c, `${fn}("full")`),
    main: await evaluate(c, `${fn}("main")`),
    mainNo: await evaluate(c, `${fn}("main", false)`),
    mainNoProse: await evaluate(c, `${fn}("main", false, false)`),
  };
  for (const [k, v] of Object.entries({ text: text.text, textFull: textFull.text, outline: outline.text, sfull: snap.full.text, smain: snap.main.text, smainno: snap.mainNo.text }))
    writeFileSync(join(OUT, `${slug}.${k}.txt`), v);
  const outlineLines = outline.text ? outline.text.split("\n").length : 0;
  const tk = {
    text: await tokens(text.text),
    textFull: await tokens(textFull.text),
    outline: await tokens(outline.text),
    html: await tokens(html.text),
    snapFull: await tokens(snap.full.text),
    snapMain: await tokens(snap.main.text),
    snapMainNoHref: await tokens(snap.mainNo.text),
    snapMainNoProseRefs: await tokens(snap.mainNoProse.text),
  };
  const cov = {
    text: coverage(st.lines, text.text),
    textFull: coverage(st.lines, textFull.text),
    snapFull: coverage(st.lines, snap.full.text),
    snapMain: coverage(st.lines, snap.main.text),
  };
  const per1k = (t: number, ch: number) => (ch ? Math.round((t / ch) * 1000) : null);
  const tg = st.target as { name: string; text: string; idx: number } | null;
  const has = (hay: string, needle: string) => needle !== "" && norm(hay).includes(norm(needle));
  const target = tg && {
    ...tg,
    inText: has(text.text, tg.text),
    inOutline: has(outline.text, `"${tg.name}"`),
    inSnapMain: has(plain(snap.main.text), tg.text) || has(plain(snap.main.text), tg.name),
    inSnapFull: has(plain(snap.full.text), tg.text) || has(plain(snap.full.text), tg.name),
  };
  const lineChars = st.lines.reduce((a: number, l: string) => a + l.length, 0);
  rows.push({
    slug,
    url: m.url,
    title: st.title,
    visibleChars: st.visibleChars,
    contentLines: st.lines.length,
    contentLineChars: lineChars,
    textTruncated: text.truncated,
    outlineLines,
    interactive: st.interactive,
    invisibleShare: st.interactive.capped ? Math.round((1 - st.interactive.shown / st.interactive.capped) * 100) : 0,
    outlineCapHit: st.interactive.all > 400,
    links: st.links,
    images: st.images,
    shadow: st.shadow,
    target,
    pagesAt20k: Math.ceil(textFull.text.length / 20000),
    mainRoot: snap.main.root,
    mainRefs: snap.main.refs,
    mainRefsNoProse: snap.mainNoProse.refs,
    fullRefs: snap.full.refs,
    tk,
    cov,
    tkPer1kCovChars: {
      text: per1k(tk.text, cov.text.chars),
      snapMain: per1k(tk.snapMain, cov.snapMain.chars),
      snapMainNoHref: per1k(tk.snapMainNoHref, cov.snapMain.chars),
      snapFull: per1k(tk.snapFull, cov.snapFull.chars),
    },
    scrollH: st.scrollH,
  });
  console.error(`done ${slug}`);
  await close();
}
chrome.stop();
writeFileSync(join(HERE, `results-${MODE}.json`), JSON.stringify(rows, null, 1));
console.error(`tokens via ${haveKey ? "count_tokens API" : "chars/4 FALLBACK"} · mode ${MODE} · snap ${process.env.SNAP ?? "snapshot.v1.js"}`);
```

### snapshot.js

```js
// PROTOTYPE (throwaway, measurement only): one "snapshot" = readable text with
// inline refs for links/buttons/fields/images. mode "main" drops page chrome
// (nav/header/footer/aside/dialogs/cookie banners); mode "full" keeps it all, to
// separate the gain of MERGING text+outline from the gain of REMOVING NOISE.
// Evaluated in the page as an expression returning a function.
(() => {
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "TEMPLATE", "IFRAME", "CANVAS", "HEAD", "LINK", "META"]);
  const NOISE_TAGS = new Set(["NAV", "HEADER", "FOOTER", "ASIDE", "DIALOG", "FORM_SEARCH"]);
  const NOISE_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "dialog", "alertdialog", "search"]);
  const NOISE_RE = /(^|[-_\s])(cookie|consent|gdpr|cmp|newsletter|promo|advert|ads?|sponsor|social|share|sharing|related|breadcrumbs?|skip-?link|toolbar|sidebar|menu|footer|masthead)([-_\s]|$)/i;
  const BLOCK = new Set(["P", "DIV", "SECTION", "ARTICLE", "MAIN", "UL", "OL", "LI", "TR", "TABLE", "TBODY", "THEAD", "BLOCKQUOTE", "PRE", "FIGURE", "FIGCAPTION", "DL", "DT", "DD", "H1", "H2", "H3", "H4", "H5", "H6", "BR", "HR", "TD", "TH"]);

  return (mode, hrefs = true, proseLinks = true) => {
    let n = 1;
    const out = [];
    let line = "";
    const flush = () => {
      const t = line.replace(/\s+/g, " ").trim();
      if (t) out.push(t);
      line = "";
    };
    const vis = (el) =>
      !el.checkVisibility ||
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      getComputedStyle(el).display === "contents";
    const isNoise = (el) => {
      if (mode !== "main") return false;
      // v2: the overlay detector (detect.js) already named the wall(s): drop exactly those; html/body are never
      // noise (a scroll-lock sets body{position:fixed} — v1 dropped the WHOLE page on such sites)
      if ((globalThis.__wallEls || []).includes(el)) return true;
      if (el === document.body || el === document.documentElement) return false;
      if (NOISE_TAGS.has(el.tagName)) return true;
      const role = el.getAttribute("role");
      if (role && NOISE_ROLES.has(role)) return true;
      if (el.getAttribute("aria-modal") === "true") return true;
      if (getComputedStyle(el).position === "fixed") return true; // overlays: walls, sticky bars, chat bubbles
      const idc = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`;
      return NOISE_RE.test(idc);
    };
    const short = (href) => {
      try {
        const u = new URL(href, location.href);
        for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|ref_)/.test(k)) u.searchParams.delete(k);
        const s = u.origin === location.origin ? `${u.pathname}${u.search}${u.hash}` : `${u.host}${u.pathname}${u.search}`;
        return s.length > 80 ? `${s.slice(0, 77)}…` : s;
      } catch {
        return String(href).slice(0, 80);
      }
    };
    const label = (el) =>
      String(el.getAttribute("aria-label") || el.innerText || el.getAttribute("title") || el.getAttribute("placeholder") || el.getAttribute("name") || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
    let lastLink = "";

    function walk(node) {
      if (node.nodeType === 3) {
        line += node.data;
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node;
      if (SKIP.has(el.tagName) || el.tagName === "svg") return;
      if (el.getAttribute("aria-hidden") === "true") return;
      if (!vis(el)) return;
      if (isNoise(el)) return;
      const tag = el.tagName;
      if (tag === "A" && el.getAttribute("href")) {
        const text = label(el);
        if (!proseLinks && el.closest("p")) {
          line += ` ${text} `; // lever probe: links inside running prose get NO ref (find/selector would reach them)
          return;
        }
        const href = short(el.href);
        const key = `${text}|${href}`;
        if (key !== lastLink && text) line += hrefs ? ` [e${n++} ${text} → ${href}] ` : ` [e${n++} ${text}] `;
        lastLink = key;
        return;
      }
      if (tag === "BUTTON" || el.getAttribute("role") === "button") {
        const t = label(el);
        if (t) line += ` [e${n++} button "${t}"] `;
        return;
      }
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        const type = (el.getAttribute("type") || tag.toLowerCase()).toLowerCase();
        if (type === "hidden") return;
        const v = type === "password" ? "" : String(el.value || "").slice(0, 40);
        line += ` [e${n++} ${type} "${label(el)}"${v ? ` =${v}` : ""}] `;
        return;
      }
      if (tag === "IMG") {
        const w = el.naturalWidth || el.width;
        const h = el.naturalHeight || el.height;
        if (w >= 100 && h >= 100) line += ` [e${n++} img "${(el.alt || "").slice(0, 80)}" ${w}×${h}] `;
        return;
      }
      const block = BLOCK.has(tag);
      if (block) flush();
      if (/^H[1-6]$/.test(tag)) line += `${"#".repeat(Number(tag[1]))} `;
      if (tag === "LI") line += "- ";
      for (const c of el.shadowRoot ? el.shadowRoot.childNodes : el.childNodes) walk(c);
      if (block) flush();
    }

    // v1: a candidate root must not sit INSIDE noise (a consent wall is a prose-heavy div under a
    // fixed/modal ancestor), `article` only counts when it is the page's only one (a list has many),
    // and a guessed block must be prose, not links (link density), else keep body (homepages).
    const underNoise = (el) => {
      for (let e = el; e && e !== document.body; e = e.parentElement) if (isNoise(e)) return true;
      return false;
    };
    function bestRoot() {
      const mains = [...document.querySelectorAll("main,[role=main]")].filter((e) => vis(e) && !underNoise(e));
      if (mains.length) return mains[0];
      const arts = [...document.querySelectorAll("article")].filter((e) => vis(e) && !underNoise(e));
      if (arts.length === 1) return arts[0];
      let best = document.body;
      let score = 1500;
      for (const el of document.querySelectorAll("div,section")) {
        let s = 0;
        for (const p of el.querySelectorAll(":scope > p")) s += (p.innerText || "").length;
        if (s <= score || underNoise(el)) continue;
        let linkChars = 0;
        for (const a of el.querySelectorAll("a")) linkChars += (a.innerText || "").length;
        if (linkChars > 0.35 * (el.innerText || "").length) continue;
        score = s;
        best = el;
      }
      return best;
    }

    const root = mode === "main" ? bestRoot() : document.body;
    globalThis.__lastRoot = root; // measurement hook (walls.ts)
    walk(root);
    flush();
    const text = out.filter((l, i) => l !== out[i - 1]).join("\n");
    return { root: `${root.tagName.toLowerCase()}${root.id ? `#${root.id}` : ""}`, refs: n - 1, text };
  };
})()
```

### detect.js

```js
// PROTOTYPE overlay detector (throwaway). Evaluated in the page as an expression returning a function.
// Signals, in order of how little they trust text:
//   geom   a visible fixed/sticky element covering >= 40% of the viewport ("modal"), or a
//          bottom-docked fixed full-width bar covering >= 5% ("bar")
//   aria   a visible aria-modal / [role=dialog|alertdialog] / dialog[open] covering >= 5%
//   lock   html/body overflow:hidden (or body fixed) while the page is >= 1.3 viewports tall
//   cmp    a KNOWN consent-platform root that is visible (secondary signal: names, not geometry)
// No signal reads the wall's words. The wall's text/buttons are only COPIED once found.
(() => {
  const INTER = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"]';
  const CMP = {
    onetrust: "#onetrust-consent-sdk",
    didomi: "#didomi-host",
    iubenda: "#iubenda-cs-banner,.iubenda-cs-container",
    quantcast: "#qc-cmp2-container",
    sourcepoint: "[id^=sp_message_container],iframe[id^=sp_message_iframe]",
    usercentrics: "#usercentrics-root",
    cookiebot: "#CybotCookiebotDialog",
    trustarc: "#truste-consent-track",
    cmpbox: "#cmpbox",
  };
  const ARIA = '[aria-modal="true"],[role="dialog"],[role="alertdialog"],dialog[open]';
  return () => {
    const vw = innerWidth;
    const vh = innerHeight;
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const vis = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const cover = (r) => {
      const ix = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const iy = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      return (ix * iy) / (vw * vh);
    };
    const all = [];
    (function collect(root, shadow) {
      for (const el of root.querySelectorAll("*")) {
        all.push([el, shadow]);
        if (el.shadowRoot) collect(el.shadowRoot, true);
      }
    })(document, false);
    const cands = [];
    for (const [el, shadow] of all) {
      // html/body are never "the wall": a scroll-lock sets body{position:fixed} (that is the `lock` signal)
      if (["SCRIPT", "STYLE", "HEAD", "META", "LINK", "BODY", "HTML"].includes(el.tagName)) continue;
      const cs = getComputedStyle(el);
      const fixed = cs.position === "fixed" || cs.position === "sticky";
      const aria = el.matches(ARIA);
      if (!fixed && !aria) continue;
      if (!vis(el)) continue;
      const r = el.getBoundingClientRect();
      const c = cover(r);
      const z = Number.parseInt(cs.zIndex, 10) || 0;
      let kind = null;
      if (fixed && c >= 0.4) kind = "modal";
      else if (fixed && c >= 0.05 && r.width >= 0.9 * vw && r.bottom >= vh - 2) kind = "bar";
      else if (aria && c >= 0.05) kind = "aria";
      if (!kind) continue;
      const text = norm(el.innerText);
      cands.push({ el, shadow, kind, cover: Math.round(c * 100), z, aria, text, scrim: c >= 0.9 && text.length < 20, iframe: el.tagName === "IFRAME" || !!el.querySelector("iframe"), tag: el.tagName.toLowerCase(), id: el.id || "" });
    }
    // keep only outermost candidates
    const outer = cands.filter((a) => !cands.some((b) => b !== a && b.el.contains(a.el)));
    const rank = { modal: 3, aria: 2, bar: 1 };
    // the wall is the outermost candidate with real content; a bare scrim is a signal, not the wall
    const walls = outer.filter((x) => !x.scrim || x.iframe).sort((a, b) => rank[b.kind] - rank[a.kind] || b.cover - a.cover || b.z - a.z);
    const cmp = Object.entries(CMP)
      .filter(([, sel]) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return vis(el) && r.width > 0 && r.height > 0;
      })
      .map(([k]) => k);
    const lock = ["documentElement", "body"].some((k) => {
      const cs = getComputedStyle(document[k]);
      return cs.overflow === "hidden" || cs.overflowY === "hidden" || (k === "body" && cs.position === "fixed");
    }) && document.documentElement.scrollHeight > vh * 1.3;
    const w = walls[0];
    globalThis.__wallEls = walls.map((x) => x.el);
    const labelOf = (e) => norm(e.getAttribute("aria-label") || e.innerText || e.value || e.getAttribute("title") || "").slice(0, 60);
    const buttons = w ? [...new Set([...w.el.querySelectorAll(INTER)].filter(vis).map(labelOf).filter(Boolean))].slice(0, 8) : [];
    return {
      signals: {
        // a bare transparent scrim (no text, not an iframe) is NOT a wall (fix 2: zalando false positive)
        geomModal: outer.some((x) => x.kind === "modal" && (!x.scrim || x.iframe)),
        geomBar: outer.some((x) => x.kind === "bar"),
        aria: outer.some((x) => x.aria && x.cover >= 5),
        scrim: outer.some((x) => x.scrim),
        lock,
        cmp: cmp.length > 0,
      },
      cmp,
      wall: w && { kind: w.kind, cover: w.cover, z: w.z, tag: w.tag, id: w.id, shadow: w.shadow, iframe: w.iframe, text: w.text.slice(0, 400), textLen: w.text.length, buttons, interactive: [...w.el.querySelectorAll(INTER)].filter(vis).map(labelOf), count: walls.length },
    };
  };
})()
```

### walls.ts

```ts
// OVERLAY (consent / paywall wall) measurement on the frozen fixtures of meta.json + meta2.json.
// Per page: detector signals (detect.js), what today's REAL page.js read/outline expose of the wall,
// whether the snapshot's main root (prototype v0 and v1) is the wall, the overlay block a tool
// could return and its token cost, and how much of the content BEHIND the wall each mode keeps.
// Also saves a screenshot of the frozen page (shots/) for the manual ground-truth labelling.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE, REPO, evaluate, launch, tokens } from "./common.ts";

const PAGE_JS = readFileSync(join(REPO, "apps/browser-extension/src/page.js"), "utf8");
const DETECT = readFileSync(join(HERE, "detect.js"), "utf8");
const SNAP = { v0: readFileSync(join(HERE, "snapshot.v0.js"), "utf8"), v1: readFileSync(join(HERE, "snapshot.v1.js"), "utf8"), v2: readFileSync(join(HERE, "snapshot.js"), "utf8") };
const meta: Record<string, any> = {};
for (const f of ["meta.json", "meta2.json", "meta3.json"]) {
  try {
    Object.assign(meta, JSON.parse(readFileSync(join(HERE, "fixtures", f), "utf8")));
  } catch {}
}
mkdirSync(join(HERE, "shots"), { recursive: true });
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const plain = (s: string) => norm(s.replace(/\[e\d+ (?:button |img |[a-z]+ )?"?([^\]→"]*?)"?(?: → [^\]]*)?\]/g, "$1").replace(/^[-#]+ /gm, ""));
const coverage = (lines: string[], out: string) => {
  const hay = plain(out);
  return lines.filter((l) => hay.includes(l.slice(0, 30))).length;
};

const chrome = await launch();
const rows: any[] = [];
for (const [slug, m] of Object.entries(meta)) {
  if (m.mhtmlBytes < 20000) {
    console.error(`skip ${slug} (tiny fixture ${m.mhtmlBytes}B: blocked or failed)`);
    continue;
  }
  const { c, close } = await chrome.tab();
  await c.send("Page.enable");
  const load = c.once("Page.loadEventFired", 30000);
  await c.send("Page.navigate", { url: `file://${join(HERE, "fixtures", `${slug}.mhtml`)}` });
  await load;
  await Bun.sleep(900);
  const shot = await c.send("Page.captureScreenshot", { format: "jpeg", quality: 55 });
  writeFileSync(join(HERE, "shots", `${slug}.jpg`), Buffer.from(shot.result?.data ?? "", "base64"));
  await evaluate(c, `${PAGE_JS}; window.__p = globalThis.__tentacleCreatePage(document); 1`);
  const read = (mode: string, maxChars: number) =>
    evaluate(c, `JSON.stringify(window.__p.handle({kind:"read", mode:${JSON.stringify(mode)}, maxChars:${maxChars}}))`).then((s) => JSON.parse(s).value as { text: string });
  const text = (await read("text", 20000)).text;
  const textFull = (await read("text", 10_000_000)).text;
  const outline = (await read("outline", 10_000_000)).text;
  const det = await evaluate(c, `(${DETECT})()`);
  const snap: Record<string, { text: string; root: string; rootIsWall: boolean }> = {};
  for (const v of ["v0", "v1", "v2"] as const) {
    const r = await evaluate(c, `(${SNAP[v]})("main", false)`);
    const rootIsWall = await evaluate(c, `(() => { const r = globalThis.__lastRoot; return (globalThis.__wallEls || []).some((w) => w.contains(r) || (r.contains(w) && w.innerText.length >= 0.6 * r.innerText.length)); })()`);
    snap[v] = { text: r.text, root: r.root, rootIsWall };
  }
  const behind: string[] = await evaluate(
    c,
    `(() => { const n = (s) => String(s || '').replace(/\\s+/g, ' ').trim(); const w = (globalThis.__wallEls || [])[0]; const wt = w ? n(w.innerText) : ''; return document.body.innerText.split('\\n').map(n).filter((l) => l.length >= 25 && !(wt && wt.includes(l.slice(0, 30)))); })()`,
  );
  const w = det.wall;
  const nText = norm(text);
  const nFull = norm(textFull);
  const key = w ? norm(w.text).slice(0, 40) : "";
  const exposure = w && {
    inText20k: key.length >= 20 ? nText.includes(key) : null,
    inTextFull: key.length >= 20 ? nFull.includes(key) : null,
    buttons: w.interactive.length,
    buttonsInOutline: w.interactive.filter((l: string) => outline.includes(`"${l.slice(0, 50)}`)).length,
    inSnapV1: key.length >= 20 ? plain(snap.v1.text).includes(key) : null,
    inSnapV2: key.length >= 20 ? plain(snap.v2.text).includes(key) : null,
  };
  // the block a tool could return (refs are illustrative; a build would use refOf)
  const block = w
    ? `⚠ blocked by an overlay (${w.kind} · covers ${w.cover}% of the viewport${det.cmp.length ? ` · ${det.cmp.join("+")}` : ""}${w.iframe ? " · in an iframe: its buttons are NOT reachable" : ""})\n"${norm(w.text).slice(0, 160)}"\n${w.buttons.map((b: string, i: number) => `[e${i + 1} button "${b}"]`).join(" ")}`
    : "";
  rows.push({
    slug,
    url: m.url,
    live: m.live,
    signals: det.signals,
    cmp: det.cmp,
    wall: w && { kind: w.kind, cover: w.cover, z: w.z, tag: w.tag, id: w.id, shadow: w.shadow, iframe: w.iframe, textLen: w.textLen, count: w.count, head: norm(w.text).slice(0, 80), buttons: w.buttons },
    exposure,
    root: { v0: snap.v0.root, v0IsWall: snap.v0.rootIsWall, v1: snap.v1.root, v1IsWall: snap.v1.rootIsWall, v2: snap.v2.root, v2IsWall: snap.v2.rootIsWall },
    blockTokens: block ? await tokens(block) : 0,
    block,
    behind: { lines: behind.length, text20k: coverage(behind, text), snapV1: coverage(behind, snap.v1.text), snapV2: coverage(behind, snap.v2.text) },
  });
  console.error(`done ${slug} wall=${w ? `${w.kind}/${w.cover}%` : "-"} cmp=${det.cmp.join(",")} root v0=${snap.v0.rootIsWall} v1=${snap.v1.rootIsWall} v2=${snap.v2.rootIsWall}`);
  await close();
}
chrome.stop();
writeFileSync(join(HERE, "walls-results.json"), JSON.stringify(rows, null, 1));
```

### walls-report.ts

```ts
// Tables for the overlay section of the eval doc: walls-results.json + the MANUAL ground truth.
// Truth = what a person sees in shots/<slug>.jpg of the frozen page at 1280x900 (contact sheets):
//   block  = a modal / sheet that stops interaction with the page (consent)
//   float  = a non-blocking consent bar / floating dialog     none = no overlay (incl. an inline top banner)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HERE } from "./common.ts";

const BLOCK = "ansa-it bbc-com bild-de booking-com corriere-it cucchiaio-it elpais-com giallozafferano-it ilfattoquotidiano-it ilsole24ore-com independent-co-uk lastampa-it lefigaro-fr lemonde-fr mediaworld-it repubblica-it spiegel-de sueddeutsche-de theguardian-com-international inps-it".split(" ");
const FLOAT = "ikea-com-it-it europa-eu stackoverflow-com".split(" ");
const truthOf = (slug: string) => (BLOCK.includes(slug) ? "block" : FLOAT.includes(slug) ? "float" : "none");
const rows = JSON.parse(readFileSync(join(HERE, "walls-results.json"), "utf8")) as any[];
const short = (s: string) => s.replace(/-com-international|-com-oven-sh-bun|-com-catalogue.*|-org-en-US.*|-org-wiki-.*/, "").replace(/-(com|org|it|fr|de|uk|gov|eu)$/, "");
const yn = (b: boolean | null | undefined) => (b === null || b === undefined ? "–" : b ? "yes" : "no");

console.log("### W1. per site (truth from screenshots)");
console.log("| site | truth | CMP (root seen) | wall | cover | where | geom | aria | lock | scrim | cmp | wall text in today's 20k read | wall buttons in main frame / in outline | v0 root = wall | block tokens |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  const w = r.wall;
  const where = !w ? "–" : w.iframe ? "iframe" : w.shadow ? "shadow" : "light";
  const e = r.exposure;
  console.log(`| ${short(r.slug)} | ${truthOf(r.slug)} | ${r.cmp.join("+") || "–"} | ${w ? `${w.kind}${w.id ? ` #${w.id}` : ` <${w.tag}>`}` : "–"} | ${w ? `${w.cover}%` : "–"} | ${where} | ${yn(r.signals.geomModal || r.signals.geomBar)} | ${yn(r.signals.aria)} | ${yn(r.signals.lock)} | ${yn(r.signals.scrim)} | ${yn(r.signals.cmp)} | ${e ? yn(e.inText20k) : "–"} | ${e ? `${e.buttons} / ${e.buttonsInOutline}` : "–"} | ${yn(r.root.v0IsWall)} | ${r.blockTokens || "–"} |`);
}

const sig: Record<string, (r: any) => boolean> = {
  "geometry (fixed/sticky ≥40% viewport, or bottom bar ≥5%)": (r) => r.signals.geomModal || r.signals.geomBar,
  "aria-modal / role=dialog ≥5%": (r) => r.signals.aria,
  "body scroll-lock": (r) => r.signals.lock,
  "known CMP root visible (name list)": (r) => r.signals.cmp,
  "geometry OR aria": (r) => r.signals.geomModal || r.signals.geomBar || r.signals.aria,
  "geometry OR aria OR lock": (r) => r.signals.geomModal || r.signals.geomBar || r.signals.aria || r.signals.lock,
  "ANY of the five": (r) => r.signals.geomModal || r.signals.geomBar || r.signals.aria || r.signals.lock || r.signals.cmp,
};
const pos = rows.filter((r) => truthOf(r.slug) !== "none");
const blk = rows.filter((r) => truthOf(r.slug) === "block");
const neg = rows.filter((r) => truthOf(r.slug) === "none");
console.log(`\n### W2. detector hit rate (positives: ${pos.length} = ${blk.length} blocking + ${pos.length - blk.length} floating; negatives: ${neg.length})`);
console.log("| signal | hits on blocking | hits on all overlays | false positives on no-overlay | which FPs |");
console.log("|---|---|---|---|---|");
for (const [name, f] of Object.entries(sig)) {
  const fps = neg.filter(f);
  console.log(`| ${name} | ${blk.filter(f).length}/${blk.length} | ${pos.filter(f).length}/${pos.length} | ${fps.length}/${neg.length} | ${fps.map((r) => short(r.slug)).join(", ") || "–"} |`);
}

const walls = rows.filter((r) => r.wall && truthOf(r.slug) !== "none");
const where = (r: any) => (r.wall.iframe ? "iframe" : r.wall.shadow ? "shadow" : "light");
console.log("\n### W3. where the wall lives and what today's tools do with it (detected walls)");
const loc = { light: 0, shadow: 0, iframe: 0 } as Record<string, number>;
for (const r of walls) loc[where(r)]++;
console.log(`location: light DOM ${loc.light}, shadow ${loc.shadow}, iframe ${loc.iframe} (of ${walls.length})`);
const inText = walls.filter((r) => r.exposure.inText20k === true).length;
const inTextF = walls.filter((r) => r.exposure.inTextFull === true).length;
const reachable = walls.filter((r) => r.exposure.buttons > 0 && r.exposure.buttonsInOutline === r.exposure.buttons).length;
const some = walls.filter((r) => r.exposure.buttonsInOutline > 0).length;
const noBtn = walls.filter((r) => r.exposure.buttons === 0).length;
console.log(`wall text in today's 20k text read: ${inText}/${walls.length}; in the uncapped text: ${inTextF}/${walls.length}`);
console.log(`wall has ≥1 button in the main frame: ${walls.length - noBtn}/${walls.length}; ALL its buttons in today's outline: ${reachable}/${walls.length}; at least one: ${some}/${walls.length}`);
console.log(`snapshot main hides the wall text: v1 ${walls.filter((r) => r.exposure.inSnapV1 === false).length}/${walls.length}, v2 ${walls.filter((r) => r.exposure.inSnapV2 === false).length}/${walls.length}; main root IS the wall: v0 ${rows.filter((r) => r.root.v0IsWall).length}/${walls.length}, v1 ${rows.filter((r) => r.root.v1IsWall).length}/${walls.length}, v2 ${rows.filter((r) => r.root.v2IsWall).length}/${walls.length}`);
const bt = walls.map((r) => r.blockTokens).sort((a, b) => a - b);
console.log(`overlay block tokens: min ${bt[0]}, median ${bt[Math.floor(bt.length / 2)]}, max ${bt[bt.length - 1]}`);
const bh = walls.filter((r) => r.behind.lines > 0);
const tot = bh.reduce((a, r) => a + r.behind.lines, 0);
console.log(`content BEHIND the wall, summed over ${bh.length} walls (${tot} lines): today text20k keeps ${bh.reduce((a, r) => a + r.behind.text20k, 0)}, snapshot v1 ${bh.reduce((a, r) => a + r.behind.snapV1, 0)}, v2 ${bh.reduce((a, r) => a + r.behind.snapV2, 0)}`);
const lost = (k: string) => bh.filter((r) => r.behind[k] < 0.5 * r.behind.lines).map((r) => short(r.slug) + ` ${r.behind[k]}/${r.behind.lines}`);
console.log(`pages where a mode keeps <50% of the content behind the wall: v1 [${lost("snapV1").join(", ")}]; v2 [${lost("snapV2").join(", ")}]; today text20k [${lost("text20k").join(", ")}]`);
console.log("\n### W4. sample overlay blocks");
for (const slug of ["repubblica-it", "spiegel-de", "stackoverflow-com", "europa-eu"]) {
  const r = rows.find((x) => x.slug === slug);
  if (r?.block) console.log(`\n${slug} (${r.blockTokens} tokens)\n${r.block}`);
}
```

### sheet.ts

```ts
// Contact sheets (9 screenshots per image) of shots/*.jpg so the ground truth can be labelled by eye.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE, evaluate, launch } from "./common.ts";

const only = process.argv.slice(2); // optional: substrings of the slugs to put on the sheets
const files = readdirSync(join(HERE, "shots")).filter((f) => f.endsWith(".jpg") && (only.length === 0 || only.some((o) => f.includes(o)))).sort();
mkdirSync(join(HERE, "sheets"), { recursive: true });
const chrome = await launch();
for (let i = 0; i * 9 < files.length; i++) {
  const group = files.slice(i * 9, i * 9 + 9);
  const cells = group.map((f) => `<div style="width:500px"><div style="font:bold 14px sans-serif">${f.replace(".jpg", "").slice(0, 50)}</div><img src="file://${join(HERE, "shots", f)}" width="500" style="border:1px solid #888"></div>`).join("");
  const html = `<body style="margin:6px;display:grid;grid-template-columns:repeat(3,500px);gap:8px">${cells}</body>`;
  writeFileSync(join(HERE, "sheets", `sheet-${i}.html`), html);
  const { c, close } = await chrome.tab();
  await c.send("Page.enable");
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1540, height: 1150, deviceScaleFactor: 1, mobile: false });
  const load = c.once("Page.loadEventFired", 15000);
  await c.send("Page.navigate", { url: `file://${join(HERE, "sheets", `sheet-${i}.html`)}` });
  await load;
  await Bun.sleep(600);
  await evaluate(c, "1");
  const shot = await c.send("Page.captureScreenshot", { format: "jpeg", quality: 70 });
  writeFileSync(join(HERE, "sheets", `sheet-${i}.jpg`), Buffer.from(shot.result?.data ?? "", "base64"));
  console.error(`sheet-${i}: ${group.join(" ")}`);
  await close();
}
chrome.stop();
```

### action.ts

```ts
// LIVE action experiment (3 pages): click a link with the REAL page.js, then measure (a) ms from click to
// load of the next page, (b) tokens of today's follow-up read (text, 20k cap) vs a one-line outcome.
import { join } from "node:path";
import { REPO, HERE, evaluate, launch, tokens } from "./common.ts";
import { readFileSync } from "node:fs";

const PAGE_JS = readFileSync(join(REPO, "apps/browser-extension/src/page.js"), "utf8");
const cases: Array<[string, string]> = [
  ["https://news.ycombinator.com/", "comments|discuss"],
  ["https://books.toscrape.com/", "A Light in the Attic"],
  ["https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch", "Response.status"],
];
const chrome = await launch();
for (const [url, name] of cases) {
  const { c, close } = await chrome.tab();
  await c.send("Page.enable");
  const l1 = c.once("Page.loadEventFired", 30000);
  await c.send("Page.navigate", { url });
  await l1;
  await Bun.sleep(1500);
  await evaluate(c, `${PAGE_JS}; window.__p = globalThis.__tentacleCreatePage(document); 1`);
  // outline gives the ref the model would use; find the line by name (as the model would)
  const ol = JSON.parse(await evaluate(c, `JSON.stringify(window.__p.handle({kind:"read",mode:"outline",maxChars:1e7}))`)).value.text as string;
  const re = new RegExp(`^(e\\d+) a "[^"]*(${name})[^"]*"`, "im");
  const ref = re.exec(ol)?.[1];
  if (!ref) {
    console.log(url, "target not in outline");
    await close();
    continue;
  }
  const l2 = c.once("Page.loadEventFired", 30000);
  const t0 = performance.now();
  const res = await evaluate(c, `JSON.stringify(window.__p.handle({kind:"click", ref:"${ref}"}))`);
  const clickMs = Math.round(performance.now() - t0);
  const ok = await l2;
  const loadMs = Math.round(performance.now() - t0);
  await Bun.sleep(300);
  await evaluate(c, `${PAGE_JS}; window.__p = globalThis.__tentacleCreatePage(document); 1`);
  const after = JSON.parse(await evaluate(c, `JSON.stringify(window.__p.handle({kind:"read",mode:"text",maxChars:20000}))`)).value as { url: string; title: string; text: string };
  const outcome = `navigated → ${after.url} · "${after.title}"`;
  console.log(
    JSON.stringify({ url, ref, clickReturns: res, tokensClickResult: await tokens(res), clickMs, loadMsAfterClick: ok ? loadMs : null, tokensReadAfterToday: await tokens(after.text), tokensOutcomeLine: await tokens(outcome), outcome }),
  );
  await close();
}
chrome.stop();
console.error("done", HERE);
```

### report.ts

```ts
// Turns results-<mode>.json (+ fixtures/meta.json) into the markdown tables of the eval doc.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HERE } from "./common.ts";

const mode = process.argv[2] === "live" ? "live" : "frozen";
const rows = JSON.parse(readFileSync(join(HERE, `results-${mode}.json`), "utf8")) as any[];
const fx = JSON.parse(readFileSync(join(HERE, "fixtures/meta.json"), "utf8")) as Record<string, any>;
const short = (s: string) => s.replace(/^(en-)?/, "").replace(/-wiki-Octopus/, "/Octopus").replace(/developer-mozilla-org.*/, "mdn/Using_Fetch").replace(/github-com-oven-sh-bun/, "github/bun").replace(/books-toscrape-com-catalogue.*/, "books/product").replace(/books-toscrape-com$/, "books/list").replace(/-(com|org|it)$/, "");
const t = (header: string[], body: (string | number | null)[][]) =>
  [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...body.map((r) => `| ${r.map((x) => x ?? "–").join(" | ")} |`)].join("\n");

console.log("### A. tokens per read mode");
console.log(t(["page", "visible chars", "text (20k cap)", "text uncapped", "outline", "text+outline (today)", "snap main +href", "snap main", "snap full"],
  rows.map((r) => [short(r.slug), r.visibleChars, r.tk.text + (r.textTruncated ? "*" : ""), r.tk.textFull, r.tk.outline, r.tk.text + r.tk.outline, r.tk.snapMain, r.tk.snapMainNoHref, r.tk.snapFull])));
console.log("\n### A2. lever probe: no refs on links inside <p>");
console.log(t(["page", "snap main (refs on all)", "refs", "no refs in <p>", "refs", "saved"],
  rows.map((r) => [short(r.slug), r.tk.snapMainNoHref, r.mainRefs, r.tk.snapMainNoProseRefs, r.mainRefsNoProse, `${Math.round((100 * (r.tk.snapMainNoHref - r.tk.snapMainNoProseRefs)) / r.tk.snapMainNoHref)}%`])));
console.log("\n### B. coverage and tokens per 1k covered chars");
console.log(t(["page", "content lines", "text covers", "snap main covers", "snap full covers", "tok/1k text", "tok/1k main", "tok/1k main -href", "tok/1k full"],
  rows.map((r) => [short(r.slug), r.contentLines, `${Math.round((100 * r.cov.text.lines) / r.contentLines)}%`, `${Math.round((100 * r.cov.snapMain.lines) / r.contentLines)}%`, `${Math.round((100 * r.cov.snapFull.lines) / r.contentLines)}%`, r.tkPer1kCovChars.text, r.tkPer1kCovChars.snapMain, r.tkPer1kCovChars.snapMainNoHref, r.tkPer1kCovChars.snapFull])));
console.log("\n### C. outline quality and the click-X task");
console.log(t(["page", "interactive (all)", "outline lines", "invisible in outline", "cap 400 hit", "links", "target in text", "target in outline", "target idx", "target in snap main", "main root", "main refs"],
  rows.map((r) => [short(r.slug), r.interactive.all, r.outlineLines, `${r.invisibleShare}%`, r.outlineCapHit ? "yes" : "no", r.links, r.target ? (r.target.inText ? "yes" : "NO") : "–", r.target ? (r.target.inOutline ? "yes" : "NO") : "–", r.target?.idx ?? "–", r.target ? (r.target.inSnapMain ? "yes" : "NO") : "–", r.mainRoot, r.mainRefs])));
console.log("\n### D. shadow DOM (open roots) and images");
console.log(t(["page", "shadow roots", "shadow text chars", "missed by text", "shadow interactive", "imgs", "≥100px", "≥100px with alt", "lazy unloaded", "bg imgs", "src http/data/blob"],
  rows.map((r) => [short(r.slug), r.shadow.roots, r.shadow.textChars, r.shadow.missedChars, r.shadow.interactive, r.images.total, r.images.big, r.images.bigAlt, r.images.lazyUnloaded, r.images.bg, `${r.images.kinds.http}/${r.images.kinds.data}/${r.images.kinds.blob}`])));
console.log("\n### E. live load timing and late content (chars of innerText)");
console.log(t(["page", "DCL ms", "load ms", "chars@DCL", "@load", "@+1s", "@+3s", "late growth after DCL", "pages @20k"],
  rows.map((r) => { const m = fx[r.slug]; return [short(r.slug), m.msDcl, m.msLoad, m.charsDcl, m.charsLoad, m.chars1, m.chars3, `${Math.round((100 * (m.chars3 - m.charsDcl)) / Math.max(1, m.chars3))}%`, r.pagesAt20k]; }) ));
```

### Owner decisions

- **Q5 consent (owner 2026-11-29, revised the same day):** default `leave` — report the overlay with its buttons as refs, click nothing. **In auto-accept the agent decides from the task context** whether to reject, accept or leave a detected consent wall, and acts without asking — the owner rejected a fixed rule («rifiuta se no accetta è fuorviante, l'agente deve essere in grado dal contesto di capire se rifiutare o no … non voglio limitarlo»). The tool gives it the facts (the wall, its buttons as refs, how much content is behind it); it does not pick a button. Every such click is in the transcript. This is a deliberate, NARROW exception to «auto-accept never answers `browser_action`» (docs/feat/browser-inspect.md B5): only for an overlay the geometric detector classified as a consent wall. On a detected consent wall this exception covers ALL its buttons, including payment / subscription wording such as «rifiuta e abbonati» (owner 2026-11-29: «sì toglilo») — the payment ask is waived only for the wall's own buttons, never for any other control of the page.
- **Q1, Q2, Q4 (owner 2026-11-29): the recommendations stand.** Q1: E1 first, then E2's `snapshot` **replaces** `outline` (`text` and `html` stay; no compat shim). Q2: no URLs by default; `links:true` is opt-in per read. Q4: images only, **by ref** of an `<img>` the page already has (never an arbitrary URL), raster + SVG, ≤ 20 MiB, magic-byte checked; `browser-inspect.md` Q8 (no general downloads/uploads) stays.
- **Q3 saved photos (owner 2026-11-29, overrides the recommendation):** the **model chooses the path** («facciamo decidere al modello») — such a write goes through exactly the same path-scoped ask and auto-mode rules as `fs_write`, nothing looser. Plus a **`cache` option**: the image is saved in tentacle's cache folder, the same root as tool-output spills (`$XDG_CACHE_HOME` or `~/.cache`, then `tentacle/`; packages/agent/src/tool-output.ts:133), under an `images/` sub-folder, the file name derived from the URL basename and sanitised (never model-chosen inside the cache). The cache folder plays the role the recommendation gave the fixed folder: asked in default mode, allowed in auto mode. E4b's plan pins the exact sub-folder name and the cache tool's result (it returns the saved path).
