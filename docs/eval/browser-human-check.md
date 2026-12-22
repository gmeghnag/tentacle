# eval/browser-human-check — a «Verify you are human» check in the person's own Chrome: legitimate routes only

> **Status:** context · review (verdict given, owner questions open)
> **Branch:** none (an `eval`: committed directly to `main`, AGENTS §10)
> Type: eval · **Size:** — (if built: the recommended path is one M slice, §6) · **Blast:** cross-module if built (extension + browser tool + the existing ask surface; no protocol change) · **Suited:** Sonnet may execute the recommended slice; Opus for the plan; standard Review
> **Changelog:** none (an eval carries no code)

## Context

*— claude-opus-5-5, 2026-12-22*

### What happened (owner live test, 22/12)

tentacle drove the owner's own Chrome through the MV3 extension (`docs/feat/browser*.md`), model
`qwen4`, phone session `~/widget-test`. On `www.cardmarket.com` Cloudflare served its full-page
challenge «Performing security verification» with the Turnstile checkbox «Verify you are human»
(screenshot `.tentacle/tmp/m1-voice-bug/cloudflare-check.png`; Ray ID visible). The model said «C'è
la checkbox: ci clicco sopra», clicked repeatedly, nothing passed. The owner clicked it himself and
it passed. The model then said **«Il sito ha superato la verifica da solo»** — false: the person
passed it.

Owner: «sono umano, ma tentacle è l'estensione di me che sto lì davanti. Proverei a capire come far
cliccare tentacle, facciamo fare una valutazione».

### Hard scope (the orchestrator's and Claude's line)

The checkbox exists to tell a present human from automation. Making tentacle's automated input
pass it is **anti-bot evasion**, whoever sits in front of the screen. This eval therefore does
**not** design, prototype or test: synthetic human-like mouse paths or timings, fingerprint or
`navigator.webdriver`/CDP-trace spoofing, stealth patches, CAPTCHA solving (by the model or by
vision), third-party solver services, or any trick that reaches into the challenge iframe to click
for the person. It evaluates only **legitimate** routes: the agent identifying itself, platform
attestation the site's provider already accepts, reusing the clearance the **person** earned, and
a clean hand-off to the person. If a later idea needs the agent to *look* human, it is out.

### The question

Which legitimate route makes a human check on a site the person is browsing through tentacle cost
the person the least, and how does the tool report it so the model never again claims it passed?

### What the code does today (verified)

- **The click never reached the checkbox at all.** A browser click is a DOM `el.click()` in the
  content script of the **top frame only** (`apps/browser-extension/manifest.json:24`
  `"all_frames": false`; `apps/browser-extension/src/page.js:884`). With `x,y` the target is
  `doc.elementFromPoint` in the top document (`page.js:680`), so a point over the Turnstile widget
  resolves to its host element / the cross-origin `challenges.cloudflare.com` iframe, and
  `.click()` on that does nothing inside the iframe. So the repeated failure was not Turnstile
  «rejecting a bot»: nothing landed. (The owner's «CDP clicks» is close: clicks are not CDP; the
  debugger is attached only for typing and net tracing, `ops.js:333-336,616-628`, kept up to
  `DEBUGGER_IDLE_MS` = 10 min, `ops.js:8` — that is the «"tentacle browser" started debugging this
  browser» bar in the screenshot, from the search typed before.) This stays so: the hard scope
  forbids making it reach.
- **The tool told the model it clicked.** The click result is `clicked <label> … on tab N` plus
  the outcome, or «read the tab to see the result (it may be navigating)» when none was seen
  (`packages/tools/src/browser.ts:1489-1493`). Nothing says «this is a human check», nothing says
  the click had no effect.
- **No challenge detection exists.** `rg -i "captcha|turnstile|cf_clearance|hcaptcha|recaptcha"`
  over the repo (excluding `node_modules`) finds nothing. The overlay detector (`page.js:435-500`)
  sees modals over a page and says «in an iframe: its buttons are NOT reachable» (`page.js:491`),
  but a challenge is a whole page, not an overlay. The extension listens to
  `webRequest.onCompleted` without `responseHeaders` (`background.js:54`), so it never sees the
  response header that marks a challenge.
- **The person's action between two calls is invisible.** The person-input detector
  (`docs/feat/browser-person-pause.md`) watches only during an act and its native side is not
  built; so when the model next read the tab and found the real page, it had no fact telling it
  who cleared the check, and the (local, weak) model filled the gap with a false one.

## Research — the routes

### R1. Agent identification: Cloudflare signed agents / Web Bot Auth

**What it is.** Web Bot Auth signs each HTTP request (RFC 9421 message signatures: `Signature`,
`Signature-Input` with `tag="web-bot-auth"`, `Signature-Agent`) with an Ed25519 key whose public
half is published at `/.well-known/http-message-signatures-directory` on a domain the operator
owns; the operator registers in the Cloudflare dashboard and is reviewed; keys take up to a day.
«Signed agents» (2025) is the category for agents «generally directed by an end user», on top of
the Verified Bots program; examples are Browserbase, Anchor Browser, ChatGPT agent, Goose. Site
owners can «allow or disallow» them; the post does not say they are allowed by default. The IETF
work (`draft-ietf-webbotauth-httpsig-protocol`) is still a draft.

**Does it fit a local personal agent in the person's own Chrome?** No, on three counts:
1. Cloudflare's doc says: host private keys «only on servers you operate, and sign requests
   there»; apps (extensions included) may reach the bot only if they «send requests through your
   servers and never contain the private key»; «do not include private keys in software that runs
   on the devices of your customers or users». A key shipped in every tentacle install, or per-user
   keys each registered and reviewed, is not what the program accepts.
2. Cloudflare's own extension example (`cloudflare/web-bot-auth`, `examples/browser-extension`)
   needs `webRequestBlocking`, which on Chrome requires an **Enterprise policy**, and is «primarily
   targeted at remote browser platforms»; «not audited».
3. It would sign **the person's** browsing: every request from that Chrome, the person's own
   included, would say «I am an automated agent». Identification lets a site *choose* to allow an
   agent; on a site that blocks agents it makes things worse, and on cardmarket nothing says the
   owner allows signed agents.

**Feasibility:** not for us (a hosted-proxy product would be a different tentacle). **Effort:** L+
and an ongoing registration. **Verdict: no.** Revisit only if tentacle ever gets a hosted browser.

### R2. Private Access Tokens / Privacy Pass (Apple attestation)

**What it is.** The site's provider asks the client for a token; on Apple platforms (iOS 16,
macOS 13 Ventura and later) the OS gets it from Apple's attester, which vouches for a genuine
device and account, without a puzzle. Cloudflare uses PATs automatically in its Managed Challenge
and as a signal in Turnstile; no site configuration.

**Does Chrome on macOS get them?** No evidence found: the sources name Safari / Apple's networking
stack; Chrome's own mechanism is the different **Private State Tokens** (issuer-based, on by
default since Chrome 115), which Cloudflare's docs do not name as a Turnstile signal. Cloudflare's
Chrome «Silk» Privacy Pass extension is a research client, not PAT. **Unverified** — the one-step
check is P3 below.

**What it would mean for us.** Nothing to build: it is the person's device attesting the person's
browser. It does not apply to the browser tentacle drives (Chrome), and steering tentacle to Safari
is a different product (no extension there). Note: PAT also only *lowers* how often the checkbox
appears; when it appears, it is still for the person. **Verdict: not a route for Chrome;** a fact
to tell the owner (in Safari he sees fewer checks).

### R3. Reusing the clearance the person earned (`cf_clearance`)

**What it is.** Passing a Cloudflare challenge sets `cf_clearance` for that **zone**; it is valid
for the zone's «Challenge Passage» time — default **30 minutes**, recommended 15–45, set by the
site owner — unless «Precursor in Armed mode» re-evaluates the session and reduces or invalidates
it, re-challenging «even if the cookie has not expired». The cookie is «securely tied to the
specific visitor and device it was issued to, preventing reuse across machines». Third-party
sources add IP / User-Agent / TLS binding (unofficial).

**For us it already works by construction.** tentacle drives the person's own Chrome profile: the
cookie the person earned is in that profile and is sent on the agent's next navigations with no
code. We never read, copy or move it (and must not: exporting it to another client is the reuse
the binding is there to stop — out of scope). What we can *measure*, so the person knows what to
expect, is probe P2. One rule for that probe: if it shows that our own debugger attach or DOM
clicks shorten the clearance, that is **reported as a fact, never worked around** (hiding the
automation would be evasion).

**What breaks it:** the zone's passage time; Precursor deciding the session looks automated (our
acts may well be that signal); a network/IP change (Wi-Fi ↔ tethering, VPN); clearing cookies; a
different site/zone (each zone has its own). **Verdict: yes, free, already in place;** it reduces
the hand-offs to «once per site per ~30 min», it does not remove them.

### R4. A clean hand-off: detect, notify, wait, resume — and tell the truth

**Detect without touching** (read-only signals the extension already has the permissions for):
- Cloudflare documents `cf-mitigated: challenge` as **the** way to recognise a challenge response,
  set for all Challenge Page types (`block` and others mean a hard rule, not a check). The
  extension has `webRequest` + `<all_urls>` (`manifest.json:13`); adding `["responseHeaders"]` to
  the existing `onCompleted` listener (`background.js:54`) reads it for the tab's main frame.
- In the page (top frame, no touching): an iframe whose `src` origin is
  `challenges.cloudflare.com`, `www.google.com/recaptcha` / `recaptcha.net`, or
  `*.hcaptcha.com` — an embedded check in a normal page (login forms), which `cf-mitigated` does
  not mark. The kind and origin are enough; nothing inside the iframe is read.

**Report it to the model** (the false-claim fix): every browser result on such a tab carries one
fixed line, e.g. `⚠ human check (Cloudflare) on www.cardmarket.com: only the person can pass it;
tentacle asked them. Do not click it. Do not say it passed by itself.` A `click` whose target is a
challenge widget / iframe, or any click on a challenge page, is **refused, nothing done** (no
«clicked …»). When the check clears, the result that observes it says *who*: `the human check was
passed by the person (after tentacle asked them)` — the tool only observes the page leave the
challenge state after asking the person; tentacle never acted on it, so attributing it to the
person is the truthful default. The tool description adds one sentence: a human check is the
person's to pass.

**Notify and wait** — reusing what exists, no new surface: the browser tool already raises asks
that reach the phone and notifications with an origin-only title (`browser.ts:549-561`, the gate
`browser.ts:754-781`), and has a cancellable wait (`awaitPause`, `browser.ts:511`). The hand-off is
one such ask: «Verifica umana su www.cardmarket.com — completala in Chrome» with **Fatto** / **Stop**,
plus bringing that tab to the front of its window (`chrome.tabs.update({active:true})` +
`chrome.windows.update({focused:true})` — a normal extension act that saves the person a search; it
touches nothing in the page). The wait ends by itself when the tab leaves the challenge state
(next main-frame response without `cf-mitigated`, or the challenge iframe gone), or on Fatto
(re-checked: if still a challenge, it keeps waiting) / Stop / timeout. Voice: an ask is already spoken
from the broker's own request by a fixed template (`core/src/voice/ask-speech.ts`, see
`docs/feat/voice-full-control.md:64`), so the same ask is spoken; nothing extra here.

**What the person experiences:** phone buzz/strip «Verifica umana su cardmarket.com», the Chrome tab
already in front, one real click, the turn continues alone; the chat says «hai superato la
verifica, continuo». Away from the Mac: the ask waits (timeout → the turn reports it stopped at the
check, nothing claimed).

**Risks:** false positives (a page that embeds Turnstile invisibly and never shows it → the iframe
signal must need a *visible* widget, or only `cf-mitigated` raises the ask; a test per provider);
a challenge on a sub-resource (XHR) — only main-frame responses count; a weak model ignoring the
line → the refusal of the click is the hard part, the line is the soft one. **Effort:** M
(extension: header + iframe detector; tool: refuse/annotate/attribute; ask + wait reuse). No
protocol change, no persistence change. **Verdict: yes — the recommended path.**

### R5. Other legitimate routes found

- **The person solves it from the phone (remote control).** A real human click delivered through
  a remote-desktop link is how people pass checks over VNC; legitimate. But desktop live view is
  **view-only** by owner decision (`docs/eval/desktop-live-view-manual.md:255`, Q1), control
  from the phone being «a separate future eval». So: not now; R4's ask is where it would plug in
  («Apri sul telefono» next to «Fatto») if that eval is ever approved.
- **Ask the site.** Cloudflare lets the site owner allow-list signed agents or lower the
  challenge level; a site that wants agent traffic does it. Not in our control; nothing to build.
- **Use the site's API / a non-browser source** when one exists (many shops have public APIs or
  feeds). A model-guidance note, not a feature.
- **Safari** gets PAT (R2) and so fewer checks, but tentacle has no Safari driver. Not a route.

## Comparison

| Route | Feasible for us | Effort | What the person does | Main risk |
|---|---|---|---|---|
| R1 signed agents | No (server-side keys, review, Enterprise policy) | L+ | nothing — but it would label their own browsing as a bot | more blocks, not fewer |
| R2 PAT | Not in Chrome (unverified, P3) | none | nothing | — |
| R3 clearance reuse | Yes, already works | none (+ P2 to measure) | one pass per site per ~30 min | Precursor may shorten it |
| R4 hand-off | Yes | M | one real click when asked | detector false positives |
| R5 phone control | Blocked by owner Q1 | L (separate eval) | tap on the phone | — |

## Probes (run once, owner present; outputs pasted here)

- **P1 — confirm the click never lands.** On a page with a visible Turnstile, one `browser_click`
  on the widget; record the result text and the widget state. Expected: «clicked …», widget
  unchanged. (Confirms the code reading; no attempt to make it land.)
- **P2 — clearance lifetime.** The person passes a check on one Cloudflare site; tentacle then
  opens a page of that site at +1, +10, +20, +30, +45 min; record challenged or not. Repeat once
  with the debugger attached (a typed search) and once without. Reported as facts only (R3 rule).
- **P3 — PAT in Chrome.** Open Cloudflare's Privacy Pass demo
  (`https://pp-attester-turnstile.research.cloudflare.com/challenge`) and a PAT test page in Chrome
  and in Safari on the same Mac; record whether a token is issued.
- **P4 — detector false positives.** Visit 5 sites with invisible/embedded Turnstile or reCAPTCHA
  (login pages) and the challenged cardmarket; record what `cf-mitigated` and the iframe signal
  say on each.

## Implementation

*(empty until promoted — §10)*

## Execution

*(empty until promoted — §10)*

## Review

*— claude-opus-5-5, 2026-12-22*

**Verdict: build R4 on top of R3; do not pursue R1/R2; R5 stays parked behind the live-view
control eval.** The owner's goal — «tentacle is the extension of me» — is met the legitimate way:
tentacle does everything except the one act the site reserves for a human, makes that act one
click with the tab already in front and a phone prompt, reuses the person's clearance for the rest
of the visit, and reports it truthfully. Making tentacle click the checkbox itself is out of scope
by the hard rule above, and in this code it would also need a frame-piercing input path whose only
purpose is to pass the check.

The urgent part is the **false claim**: independent of everything else, a challenge page must
produce a fixed line and refuse the click, and the clearing must be attributed to the person. That
slice is S on its own if the owner wants it before the ask/wait.

Sources:
- Cloudflare — Web Bot Auth: https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/
- Cloudflare blog — signed agents: https://blog.cloudflare.com/signed-agents/
- Cloudflare blog — Web Bot Auth: https://blog.cloudflare.com/web-bot-auth/
- IETF draft — HTTP Message Signatures for Bots: https://datatracker.ietf.org/doc/html/draft-ietf-webbotauth-httpsig-protocol
- cloudflare/web-bot-auth (browser-extension example): https://github.com/cloudflare/web-bot-auth
- Cloudflare blog — Private Access Tokens: https://blog.cloudflare.com/eliminating-captchas-on-iphones-and-macs-using-new-standard/
- Apple WWDC22 — Replace CAPTCHAs with Private Access Tokens: https://developer.apple.com/videos/play/wwdc2022/10077/
- Cloudflare — Privacy Pass: https://developers.cloudflare.com/privacy-pass/
- Chrome — Private State Tokens: https://developer.chrome.com/docs/privacy-security/private-state-tokens
- Cloudflare — Clearance: https://developers.cloudflare.com/cloudflare-challenges/concepts/clearance/
- Cloudflare — Challenge Passage: https://developers.cloudflare.com/waf/tools/challenge-passage
- Cloudflare — Detect a Challenge Page response (`cf-mitigated`): https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response
- Cloudflare — Turnstile: https://developers.cloudflare.com/turnstile/

## Owner questions

- **Q1 — Route.** Build R4 (detect → ask the person → wait → resume, truthful report) as the only
  path, accepting that the checkbox is always the person's click? **Recommendation: yes.**
- **Q2 — Order.** Ship the false-claim fix first as its own S slice (fixed line + click refused on a
  challenge + «passed by the person»), then the ask/wait? **Recommendation: yes, S first** — it
  fixes the lie even with no ask.
- **Q3 — Wait or return.** On a check, does the tool **wait** for the person (bounded, the turn
  pauses like the person-pause) or **return at once** to the model with «waiting for the person»?
  **Recommendation: wait, 5 minutes**, then return «stopped at the human check» — the model cannot
  do anything useful meanwhile, and a returning model tends to retry.
- **Q4 — Bring the tab to the front.** When asking, focus the Chrome window and that tab (it may
  steal focus from what the person is doing on the Mac)? **Recommendation: yes, only for the
  challenge ask**, never otherwise.
- **Q5 — Embedded checks.** Raise the ask also for a visible Turnstile / reCAPTCHA / hCaptcha
  widget inside a normal page (login forms), not only for Cloudflare's full-page challenge?
  **Recommendation: yes, but only a visible widget**, after P4 shows the false-positive rate.
- **Q6 — Probes.** Run P1–P4 with you present before the Implementation is written?
  **Recommendation: P2 and P4 yes** (they size the feature); P1 and P3 optional.

## Owner verdict (2026-12-22)

**Not pursued.** Owner: «no abbandoniamo questa cosa, lasciamo così come è grazie». Nothing is built; the behaviour stays as today (the person clicks the check himself; the in-page `el.click()` does not reach a cross-origin iframe and the tool still reports «clicked»). Reopen only on the owner's word.
