# eval/browser-efficiency — a leaner browser: navigate, see, click, save photos

> **Status:** review (eval verdict below; Implementation/Execution empty until promoted)
> **Branch:** none — an `eval`, committed directly to `main` (AGENTS §10)
> **Size:** L overall → split into 6 slices (E1–E5, E4 in two) · **Blast:** `contained` for E1/E4a/E5, `cross-module` for E2, `load-bearing` for E3 and E4b (action gates, a write on the laptop) · **Suited:** a strong model for E3/E4b with mandatory fresh-context Review; a weaker one may take the `contained` slices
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
| 2 | **One `snapshot` read** (text + inline refs, noise dropped, blocking overlay reported, capped + paged) (E2) | tokens for "understand + click": −26% over the 7 pages that fit (HN −43%, GitHub −29%, BBC −62%, books/list −60%, MDN −5%, ANSA −1% with coverage 68→95%); one read instead of two; refs reused so `click`/`type` and their facts are unchanged | M · cross-module | **untrustedFrame**: the whole snapshot (labels, alt, overlay text) is page-controlled — one frame, overlay text INSIDE it, never hoisted above. **Redaction (§3 of browser-inspect)**: the prototype prints `el.value` for every non-password input — that violates "cc-*/one-time-code values never read"; ship names + a `filled` flag, values only for non-sensitive fields or none. hrefs ride `redactor.url` |
| 3 | **Actions return the outcome; `open` waits for load** (E3) | −1 call per action and no half-loaded reads (3/8 pages differ at DCL); load after click 193–446 ms; outcome line 25–50 tokens vs 45–67 today (+ the 410–2556-token follow-up read the model does anyway — tokens barely change, round-trips do) | M · **load-bearing** | **asks through the single broker**: the cross-domain gate pauses `Document` requests with `Fetch` and asks (`browser-inspect.md` §5) — "wait for load" must return "waiting for your approval" instead of blocking behind an ask nobody can answer. The structural gates (form submit, cross-domain) must stay ahead of any new auto-wait |
| 4 | **Pagination / find / scroll** (E2, same op) | Wikipedia: today 19% of the page (4 × 20k chars; even `BROWSER_TEXT_MAX` 64 KiB < 74.6k chars) vs 31k tokens uncapped; `find` returns only matching lines + refs (bounded by lines × ~40 tokens — **estimated, not measured**) | S–M · cross-module | untrustedFrame on every page of results; no new ask; a `cursor` is per-tab state in the daemon, never persisted (browser-inspect §7) |
| 5 | **Images: list + save-by-ref + element/full-page shot** (E4a, E4b) | today: 0 of 5–146 images visible to the model (alt present on 40–100%); a listing line is ~20 tokens (**estimate**) so ANSA's 146 needs a cap/size filter | E4a S · contained (shot `clip`/full page, `Page.captureScreenshot` already used, `ops.js:188`); E4b M · **load-bearing** | **untrustedFrame** (alt/src are page-controlled). **Redaction:** signed image URLs carry `sig=`/`token=`, which `redactor.url` masks — so save by **ref**, never by URL (a masked URL cannot be passed back). **Single broker:** a save is a write on the laptop → an ask through the same path-scoped write ask as `fs_write`, fixed directory + sanitised name, never a model-chosen path. **A pod is not trusted:** pod sessions have no `browser_*` tools (`browser-inspect.md` §8) — the bytes of an authenticated image never reach a pod; this must not be relaxed. Fetching a not-yet-loaded (lazy) image from a new registrable domain is a model-driven request with the user's cookies → treat as cross-domain (ask); bytes already loaded by the page are free. Images cannot be masked (pixels), as shots |
| 6 | **Unchanged / diff reads** (E5) | steady-state pages are static after ~1 s (8/8 identical at +1 s vs +3 s), so a re-read of an unchanged page could cost ~20 tokens instead of 0.4–31k — **not measured on dynamic pages** | S · contained | per-tab hash state in the extension; the hash is over the raw read, masking stays daemon-side |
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
- Sample = 8 pages, one language mix; coverage metric approximate (above).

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
```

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

### Verdict: **GO, staged — E1 first; E3 and E4b only with a fresh-context Review**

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
| **E2** `snapshot` read | `snapshot` mode (refs via `refOf`, noise dropped, blocking overlay block with refs, no values for sensitive fields, `links:false` default), `cursor`/`find`, replaces `outline`; tool description + framing in `browser.ts` | M · cross-module | a strong model; Review checks the §3 redaction of field values and the frame |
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
- **Q5 — Consent walls / blocking overlays.** *Rec:* report them in the snapshot
  as a separate `overlay` block with refs, **never auto-click**; a click on
  accept/reject goes through the normal asks (add `accetta|rifiuta|accept|reject`
  to the consequential lexicon in default mode — tracking consent is the user's
  decision). The prototype's silent drop is the one behaviour I would not ship.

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
- **Not proven:** that the model needs fewer *turns* — only that the protocol
  needs fewer calls. E2/E3's Review must run a before/after on a real agent task.
- **Implementer behaviour (this model):** verified the orchestrator's five
  findings rather than trusting them (one false: ANSA/shadow; one inflated);
  fixed one harness artifact (BBC "target not found" was whitespace in the
  match, not a product defect) and one prototype defect (root pick) in one
  attempt each; ran one probe that came back negative and dropped it.

## Appendix — history

*(no earlier rounds)*

## Appendix — harness code (tmp does not survive)

The files below are verbatim from `.tentacle/tmp/browser-measure/` at 2026-11-29.
`urls.txt` is the page list; `cmp.ts` (frozen-vs-live compare) is a 15-line
table printer over the two `results-*.json` and is omitted.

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
// DCL / load / +1s / +3s (the "open returns before load" evidence), then save the
// rendered page as MHTML (CDP Page.captureSnapshot) into fixtures/. Local only,
// never committed (third-party content): fixtures/ is under the gitignored .tentacle/.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE, evaluate, launch, slugOf } from "./common.ts";

const URLS = (await Bun.file(join(HERE, "urls.txt")).text()).split(/\s+/).filter(Boolean);
mkdirSync(join(HERE, "fixtures"), { recursive: true });
const chrome = await launch();
const meta: Record<string, unknown> = {};
const chars = "document.body ? document.body.innerText.length : 0";
for (const url of URLS) {
  const { c, close } = await chrome.tab();
  await c.send("Page.enable");
  const t0 = performance.now();
  const dclP = c.once("Page.domContentEventFired", 30000);
  const loadP = c.once("Page.loadEventFired", 30000);
  await c.send("Page.navigate", { url });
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
  const snap = await c.send("Page.captureSnapshot", { format: "mhtml" });
  const data: string = snap.result?.data ?? "";
  const slug = slugOf(url);
  writeFileSync(join(HERE, "fixtures", `${slug}.mhtml`), data);
  meta[slug] = { url, msDcl: gotDcl ? msDcl : null, msLoad: gotLoad ? msLoad : null, charsDcl, charsLoad, chars1, chars3, mhtmlBytes: data.length };
  console.error(`froze ${slug} ${data.length}B dcl=${msDcl} load=${msLoad} chars ${charsDcl}/${charsLoad}/${chars1}/${chars3}`);
  await close();
}
chrome.stop();
writeFileSync(join(HERE, "fixtures", "meta.json"), JSON.stringify(meta, null, 2));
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
const SNAP_JS = readFileSync(join(HERE, process.env.SNAP ?? "snapshot.js"), "utf8");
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
console.error(`tokens via ${haveKey ? "count_tokens API" : "chars/4 FALLBACK"} · mode ${MODE} · snap ${process.env.SNAP ?? "snapshot.js"}`);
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
    walk(root);
    flush();
    const text = out.filter((l, i) => l !== out[i - 1]).join("\n");
    return { root: `${root.tagName.toLowerCase()}${root.id ? `#${root.id}` : ""}`, refs: n - 1, text };
  };
})()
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
