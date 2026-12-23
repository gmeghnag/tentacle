# feat/browser-asks-simplify — one switch, one ask per site, a small hard set

> **Status:** execution (plan revision 4; Q-F kept per the recommendation; Q-CAP decided by the owner 23/12: separate, see fix/desktop-browser-capability-groups)
> **Branch:** `feat/browser-asks-simplify`
> Type: feat · **Size:** L (split in slices S0–S9) · **Blast:** load-bearing (the permission rule order in `hosted-session.ts`, `autoApproves`, a protocol field removal, the desktop gate) · **Suited:** a strong model for the load-bearing slices (S1, S2, S5, S7) with a fresh-context review (AGENTS §10); the owner assigns executors
> **Changelog:** `changelog.d/browser-asks-simplify.changed.md`

## Context

*— claude-opus-5-5, 2026-12-22*

### The owner's direction (22/12, verbatim)

> «dobbiamo deduplicare; troppi flags che hanno lo stesso scope, e una UX che va peggiorando con
> tutti questi blocchi; di base un utente lo sa che navigando va incontro a rischi e lo fa a suo
> rischio e pericolo»

> «la parte web va deduplicata e snellita»

### The question

What is the ONE simple ask model for the browser plugin (the extension driving the person's own
Chrome) that removes the duplicate switches and most taps, keeping only a small hard set the
owner chooses? The desktop view (`desktop_*`) is out of scope and stays exactly as it is (§C4).

### Evidence (from `.tentacle/tmp/browser-hard-asks/REPORT.md`, re-checked on `main` b6f4c92e5)

Every line below was re-read on `main` today; the report's citations hold (a few drift by a line or two, the numbers here are current).

**C1. Three «auto» mechanisms with the same scope** (answer a browser ask without a tap):

| Mechanism | Answers | Where |
|---|---|---|
| Session auto-accept (`/auto-accept`, the one the person turns on) | **no** browser ask, ever | `packages/core/src/permission.ts:620-622` (`req.kind !== "browser_action"`) |
| Session browser switch `actions: ask\|auto` (default `ask`) | every non-`hard` browser ask (marked `browserAuto`) | `packages/core/src/capabilities.ts:13-24`, `permission.ts:664-670`, `hosted-session.ts:2403`; set by `session/set_capability kind:"browser" name:"auto"` (`packages/protocol/src/session.ts:2501-2512`) |
| Config `browser.autoApprove: off\|navigation\|navigation+forms` | only new-domain navigation and submit clicks; never the «always» set | `packages/config/src/schema.ts:907-916`, `key-docs.ts:1882-1893`, `packages/browser/src/classify.ts:195-202,373`, `permission.ts:678`, `hosted-session.ts:2396` |

Rule order in the daemon: untrusted (web) turn → config → switch → session auto-accept
(`hosted-session.ts:2372-2411`). So a person who turns auto-accept ON still taps every browser ask.

**C2. Taint is set by ANY browser call.** `browser.ts:654-673` marks the turn before every
`browser_*` call (open, tabs, show included), wired once for all tools at `browser.ts:1754-1760`.
After that, in the same turn, every ask carrying `pay/send/delete/publish` becomes `hard`
(`classify.ts:362-371`, list `ESCALATE_AFTER_WEB` at `packages/core/src/turn-taint.ts:37-46`).
A new person prompt clears it; a steer does not (`turn-taint.ts:5-8`). Restart fallback: any
`browser_*` after the last user message (`turn-taint.ts:80-95`). In practice every browser turn is
tainted, so «after reading a page» means «always».

**C3. The friction points.**
- Enter-submit always asks (`always = true`, `classify.ts:329-335`) and is `send` unless the field
  is `type="search"` (`classify.ts:264-266`) → after taint, `hard`. The most common action (search
  + Enter) costs a tap that no switch removes.
- Whole-word lexicon, 5 languages (`classify.ts:6-92`): «Order history», «Pay later», «Remove
  filter», «Send feedback», «Subscribe» (newsletter) are payment / destructive. `subscribe`/`abo`
  are in PAYMENT (E6a), so a newsletter box is `hard`.
- One tap per secret field (`classify.ts:204-213,323-328`): a card = up to 4 taps.
- Consent words (cookie banners) are «always» (`classify.ts:29-55`).
- `browser_show` always asks (`classify.ts:301-312`), merged today (feat/browser-show-tab).
- After the person's stop (⌃⌥⎋): every act asks, unmarked, and the first call of later turns until a
  yes (`browser.ts:744-797`). This is the person's own brake.
- Web-principal turns stay human (`hosted-session.ts:2373-2391`) — an identity rule, not a risk rule.

**C4. Owner decisions already taken on the web side** — `docs/feat/voice-full-control.md` on
branch `feat/voice-full-control` (not merged; plan verdict at round 13 is REQUEST-CHANGES, line
3880; the plan body was never updated after the last answers):
- **«Trust website» button** (owner, line 4031): on the first ask, trust that site for the whole
  session (survives compaction, `context_reset`, restart). **Session only: the button never writes
  the file** (4040: «magari mi fido oggi ma non sempre»). D8 (596-628).
- **Trust by file** (4040): `<cwd>/.tentacle/trusted-sites.json` counts only after the person
  approves its list by hash; **personal list `browser.trustedSites` also approved by hash (OQ5 b,
  4046)**. Store `<configDir>/site-list-trust.json`, ask kinds `sites_trust` + `protected_write`
  (D13 880-945, D15-D21).
- **OQ2** (4047): the `site_trust` log entry is not critical; `/clear` starts clean.
- **OQ3 (b)** (4045, against the recommendation): trust removes the read friction AND the
  browser's own action asks (forms, submits) on that site.
- **OQ6 (a)** (4044): writes the file tools cannot see (shell, MCP) cannot add trust; residual accepted.
- **OQ7 (a)** (4050): delete / publish wording still asks on a trusted site; Enter also asks.
- **OQ8 (b)** (4051): earlier-turn and non-browser untrusted content stay open paths, stated.
- **OQ10** (4053, «Si assolutamente. Sempre»): desktop view and browser plugin **always fully
  separate** — nothing the desktop sees counts for the plugin's trust; plugin trust never relaxes a
  desktop ask.
- **Titles never taint** (4052): window/tab title lists add no mark.
- Voice mode: a tainted turn gets the 3 s countdown instead of a full confirm (4030, D11 845).

Review findings there that still bind any redesign: R8 F1 (3348, Enter-submit never skipped —
superseded if the owner drops it, §R3 Q4); R8 F3 + D26 (3364, 1950-1975: the site key is the PSL
registrable domain, a bare suffix is never a site); R9 F2 (2056: `registrableDomain` must never
return `""` or the new-domain ask disappears); R10-2/R11-2 (2251-2284: local / special-use names
are never trustable); R12-3 (2561: `browser_show` outside any skip); R4-R5 (1365-1425:
`protected_write` holds in every answerer). OQ9 has no owner answer.

**What this means:** the web side now has, or is about to have, FIVE overlapping ways to say «don't
ask me»: session auto-accept (ignored by the browser), `actions: auto`, `browser.autoApprove`,
«Trust website» per session, trusted-sites file + personal list. Plus taint, which re-adds asks
that the others remove. That is the duplication the owner names.

## Implementation

*— claude-opus-5-5, 2026-12-22*

Verified on this branch (base `e2ee5a8b9`). The owner answers at the end of this doc override the
proposal text in Review R1–R6 wherever they differ (Q3 without any bridge, K1 the plugin's own stop,
Q5 no trust of any kind, Chrome an ordinary app for the desktop).

### Load-bearing assumption

**Every `browser_action` ask is raised by the laptop's own browser tool, in the process of the
`HostedSession` that answers it, and the request's laptop-internal fields never come off the wire.**
The whole design puts two new decisions on that request — `human: true` (hard: K1/K2/K3) and a
laptop-internal `browserSites` list (the per-site allowance) — and lets the session's auto-accept
answer everything else. If a peer could raise a `browser_action` with forged fields that the laptop
then answers by site, the per-site rule would be a hole.

Proof, and the first thing the executor re-checks (a 10-line test, red-before-green not needed: it
pins the precondition):
- The tool builds the request itself and calls the session's ONE broker:
  `packages/tools/src/browser.ts:783-814` (`ask({ kind: "browser_action", … })`), the broker being
  `permissions.request` passed at `packages/cli/src/wiring.ts:1658-1663`.
- The internal slack fields are documented «never on the wire» and the daemon's outbound map emits
  only `browserHard`: `packages/core/src/permission.ts:126-145`, `packages/daemon/src/permission-map.ts:85-90`.
- `human` only ever asks MORE (a pod setting it cannot make the laptop answer):
  `packages/core/src/permission.ts:120-124`, read first by `autoApproves` (`:613-615`); the wire
  update sets it from `!autoApproves(req)` (`permission-map.ts:61`).
- The browser exists only on a laptop host; a pod daemon has no browser port, so the switch cannot
  even be set there: `packages/daemon/src/hosted-session.ts:2398-2405` comment, `:5007`
  (`!this.browserAvailable`).
- **Executor's pin (first commit):** a test in `packages/daemon/test/` that a `browser_action`
  request mapped IN from the wire (`toPermissionRequest`, `packages/client/src/mapping.ts`) never
  carries `browserSites`, and that a pod-hosted session (`browserAvailable` false) never answers by
  `browser.site`. If either fails, STOP and report (the design must move the allowance into the tool).

### Preconditions (verified)

- **P1 — rule order.** `autoRule` checks the untrusted (web-principal) turn first, then the browser
  rules, then the session's auto-accept: `hosted-session.ts:2371-2411`. The new site rule goes in the
  same slot as the removed browser rules, so a web-principal turn is never answered by a person's
  per-site yes.
- **P2 — a web principal cannot answer an ask.** `session/resolve_permission` is not in
  `WEB_CHAT_METHODS` / `WEB_READ_METHODS` (`packages/daemon/src/web-allowlist.ts:49-56,78-81`), so
  an «Allow on this site» can only come from the owner's TUI / phone / token connection.
- **P3 — an auto-answered ask draws nothing.** The client router drops an update marked
  `autoAnswer` (`packages/client/src/permission-router.ts:305-307`, docs/fix/ask-flash.md), so asking
  on every act and answering most of them in the same tick costs no UI.
- **P4 — a chosen option maps back to its own response, daemon-side.** `resolvePermission` looks the
  option up in the ask's own `choices` (`hosted-session.ts:2482-2483`); options are built by core's
  `askOptions` (`packages/core/src/ask-choices.ts:280-300`) and validated (`:425-458`: a `lasting`
  option must carry a durable response). There is a precedent for a lasting allow decided by a
  `choice` (`"sync"`, `"whole_pc"`, `ask-choices.ts:283-290,443-446`).
- **P5 — `/clear` resets in place, same session id** (`hosted-session.ts:6615-6625`), so a
  session-only set must be emptied there explicitly.
- **P6 — the hub already forwards extension events to every daemon**: the hub parses `HubEvent` and
  broadcasts (`packages/cli/src/browser-host.ts:286-288,441-448`); the daemon's link drops what it
  cannot parse (`packages/cli/src/browser-link.ts:181-182`). A new event kind is additive (an older
  daemon ignores it); `BROWSER_LINK_VERSION` stays 1 (`packages/browser/src/link-schema.ts:6`).
- **P7 — the extension has a popup** (`apps/browser-extension/manifest.json:27-29`,
  `src/popup.js`) and a message path popup → background → hub (`popup.js:11`, `background.js:58-70`,
  `ops.js:740` `send({event:…})`).
- **P8 — the config loader already strips unknown keys with a notice** (`IgnoredConfigKey`,
  `packages/config/src/unknown-keys.ts:1-60`) but a REMOVED key (`cwd`) is an error (`:81,119-120`).
  The owner wants an old config to start: `browser.autoApprove` needs a third class, «retired:
  stripped, with a removal notice», not the `cwd` treatment.
- **P9 — the shared taint store** is one instance handed to both toolsets: `packages/cli/src/serve.ts:794-805`,
  `packages/cli/src/worker.ts:511-520`; the browser marks it on every call (`browser.ts:654-679,1753-1760`);
  the desktop reads it (`packages/tools/src/desktop.ts:1298-1317`) and marks it when it looks at a
  browser window (`desktop.ts:2959-2970`); the restart fallback counts `browser_*` calls
  (`packages/core/src/turn-taint.ts:80-95`).
- **P10 — the browser's stop and pause live in the desktop lease store** (`BrowserPausePort`,
  `packages/tools/src/desktop-leases.ts:92-117`, `browserPort` `:1375-1393`, `closeBrowser`/`meet`
  `:1050-1080`); the browser reads it late (`browser.ts:237-242,744-797,917-955`).
- **P11 — the desktop refuses / always asks on a browser window**: rule 1b
  (`packages/core/src/desktop-lease.ts:396-410`, `BROWSER_ACT_OPS` `:287-293`, `BROWSER_REFUSAL`
  `:296-297`), rule 5 (`:506-518`), `ordinaryApp` excludes browsers (`:724-737`); the probe
  `browserLinked` (`packages/cli/src/browser-link.ts:71-90`, `desktop.ts:447,2732-2742`).

### Design

#### D1 — one switch: the session's auto-accept covers the browser

- `autoApproves` (`core/src/permission.ts:610-641`) drops `req.kind !== "browser_action"`. A hard
  browser ask is excluded by `human: true` (D4), which the existing first clause already refuses —
  no new browser clause, and the wire's `human` (`permission-map.ts:61`) tells every client the same.
- Removed: `browserAutoAnswers`, `browserConfigAnswers` (`permission.ts:656-682`), the request
  fields `browserAuto` / `browserConfigAuto` (`:126-145`), `BrowserAutoBy`'s two values (`:373`),
  the response's `autoApproved` (`:362-369`, its only reader is the tool's config note and the pause
  watch), the `AutoRule` values `browser.autoApprove` / `browser.auto` and their branches
  (`hosted-session.ts:441,2392-2405,2444`), the tool's `autoApprove` limit and notes
  (`browser.ts:289-294,466,799-821,1735`), `autoApproveCovers` / `AutoNeed` / `BrowserAutoApprove`
  (`browser/src/classify.ts:132-160`), the wiring (`cli/src/wiring.ts:1664-1667`).
- The browser switch keeps ONLY `secrets: masked|clear` (a different scope: what the model sees).
  `BrowserSwitches.actions`, `BROWSER_DEFAULTS.actions`, the `auto` op
  (`core/src/capabilities.ts:13-24,99-100`) and the daemon's `auto` branch (`hosted-session.ts:5053`) go.
- Config `browser.autoApprove` is RETIRED (D8 below).

#### D2 — auto-accept off: one ask per site per session

- **Every act asks the broker** (`click`, `type`, `type{submit}`, `open`, reopen, coordinate click,
  `net start|stop`); reads (`read`, `outline`, `html`, `shot`, `console`, `net list|get`, `tabs`),
  `scroll` and `show` never ask (K8 dropped: `show` only changes the view). The request carries
  `browserSites`: the site keys the act touches — the tab's current site, plus a link's `href` /
  the form's `formAction` / the URL opened (today's `targets`, `classify.ts:350-354`).
- **The site key** is `registrableDomain(url)` (`classify.ts:94-110`) with two rules: (a) a host
  under a shared-hosting suffix (`github.io`, `gitlab.io`, `pages.dev`, `vercel.app`,
  `netlify.app`, `web.app`, `firebaseapp.com`, `herokuapp.com`, `blogspot.com`, `azurewebsites.net`,
  `s3.amazonaws.com`, `cloudfront.net`, `workers.dev`, `glitch.me`, `onrender.com`, `fly.dev`)
  keys on the full host — its own list in `@tentacle/browser`, never the desktop's `SHARED_HOSTS`
  (separate scopes); (b) `""` (unparseable, `file:`, `chrome:`, `data:`) is never a site: the ask
  then carries NO `browserSites`, offers allow-once / deny only, and asks every time.
  An IP or a one-label name (`localhost`) keys on itself (today's behaviour, `:104`).
- **The tab's current site** comes from a new optional probe fact `page` (the document's URL,
  reported by `page.js` with the element facts; `ElementFacts` stays a strip schema,
  `link-schema.ts:70-82`). Absent (an older extension) → the tool's tracked URL (`urls(s)`), which
  can lag an in-page navigation — stated debt, closed by the fact.
- **The daemon answers it.** `HostedSession` gets `private readonly allowedSites = new Set<string>()`
  (session-only: never in the sidecar, the log or a seed; emptied by `clear()`; lost on restart).
  In `autoRule`, after the untrusted-turn block (P1), before auto-accept:
  `browserSiteAnswers(req, allowedSites)` = `kind === "browser_action" && human !== true &&
  browserSites non-empty && every site ∈ allowedSites` → rule `"browser.site"`. It does not depend on
  `answersAutoAccept`: like today's `browser.auto`, it is the hosting daemon's own rule.
- **The ask's options** (core `askOptions`): a `browser_action` with `browserSites` and no `human` →
  `[ALLOW_SITE, ALLOW_ONCE, DENY]`, where `ALLOW_SITE` = `{ id: "allow_site", label: "Allow on
  <sites> for this session", role: "allow", lasting: true, response: { allowed: true, scope: "once",
  choice: "site" } }`; `"site"` joins `PermissionResponse.choice` (`permission.ts:315`) and the durable
  check (`ask-choices.ts:443-446`). Every other `browser_action` stays `[ALLOW_ONCE, DENY]`
  (`onceOnlyAsk` keeps `browser_action` only when `browserSites` is absent or `human` is set).
  ALLOW_ONCE stays the quick allow (`quickAllow`), so auto-accept and voice answer «once».
- **Recording the yes.** In `resolvePermission`, when the chosen option's response has
  `choice: "site"` and the ask is a `browser_action`, the daemon adds the ask's `browserSites` to
  `allowedSites` BEFORE settling the answer (so the very next act, same tick, is answered). Only a
  person can pick it (an auto answer uses the quick allow-once; P2: no web principal).
- **Title / wording:** «Let tentacle act on example.com for this session?» with the act on the next
  line (`Click “Search” on example.com`). The doc and the ask say the accepted risk once: «a page of
  this site can then steer tentacle there without asking you again».
- Auto-accept ON records no site (it answers once). Turning auto-accept off later → the first act
  per site asks (safe direction, stated).

#### D3 — no browser taint, and no bridge in either direction

- The browser toolset loses its `taint` option, `markTaint`, `taintOf` and the wrapper
  (`browser.ts:230-235,654-679,1029-1033,1476-1481,1533-1539,1753-1760`); `classifyAction` loses
  `taint`, `risks`, `actionRisks`, `RiskWord`, `TaintInput`, the `DELETE/SEND/PUBLISH/CONFIRM/CONSENT`
  partitions and `hardWhy: "taint"` (`classify.ts:162-262,362-371`); `browserHardWords("taint")`
  goes (`permission.ts:651`).
- `serve.ts:794-805` / `worker.ts:511-520`: `new TurnTaints()` is handed to the DESKTOP toolset only;
  `browserToolsetOf` (`browser-link.ts:30-52`) loses its `taint` parameter. The comment «ONE store …
  SAME instance in browser and desktop» is replaced by «desktop only: browser reads never taint a
  desktop ask (owner rule 2026-12-22, separate scopes)».
- `historyTaint` (`turn-taint.ts:80-95`) counts `desktop_*` calls after the last user message, not
  `browser_*` (restart fallback, still fail-closed — and now only the desktop's own calls).
- The desktop keeps marking its turn when IT looks at a browser window (`desktop.ts:2959-2970`): that
  is a desktop read of page content, its own scope. It no longer reaches the browser, which reads no
  taint (coupling #4 closes by D3 alone). `RiskClass` loses the browser-only words
  (`confirm`/`consent`/`submit`, `turn-taint.ts:12-27`); `ESCALATE_AFTER_WEB` is unchanged.

#### D4 — the hard set: K1, K2, K3 (each `human: true` + `browserHard`)

A hard ask is never answered by a rule (auto-accept, site), offers allow-once / deny only, and is
marked `human: true` by the tool (only ever asks more). `browserHard` keeps naming why, for the
words (`browserHardWords`): `secret`, `payment`, new `stopped`; an unknown one still reads «a
sensitive action».

- **K1 — the plugin's OWN stop (D5).** After it, every act of every session on this daemon asks
  (`human`, `browserHard: "stopped"`, «after you stopped the browser»), until a person says yes to an
  act in that session (today's `answered` semantics, `desktop-leases.ts:1089-1093`). Reads do not ask.
- **K2 — one ask per form for secret fields.** `isSensitiveField` (`classify.ts:162-170`) unchanged
  (password, `cc-*`, `one-time-code`). The probe reports a new optional fact `form`: the document
  nonce (`page.js:635`) + the form's index in `document.forms` (absent: not in a form). The tool
  keeps `secretForms: Map<session, Set<tab:form>>`; a person's allow-once on a K2 ask adds the key;
  a later secret field with the same key does not ask (it is still an act: the site rule / auto-accept
  covers it). A new document (new nonce) is a new key; K1 clears the set. `form` absent (an older
  extension, or a field outside any form) → one ask per field (today's behaviour, safe).
- **K3 — payment clicks, a shorter whole-word list** (`PAYMENT`, `classify.ts:58-90` today). New list
  (whole words / phrases, case-insensitive, as `lexiconRe` builds):
  `pay`, `pay now`, `buy`, `buy now`, `purchase`, `checkout`, `check out`, `place order`,
  `complete order`, `confirm order`, `submit order`, `transfer`, `send money`,
  `paga`, `paga ora`, `acquista`, `compra`, `conferma ordine`, `procedi all'acquisto`, `trasferisci`,
  `payer`, `acheter`, `commander et payer`, `bezahlen`, `kaufen`, `jetzt kaufen`,
  `zahlungspflichtig bestellen`, `pagar`, `comprar`, `finalizar compra`.
  Out: bare `order`/`ordina` («Order history», «Ordina per prezzo»), every `subscribe`/`abo`/`abbonati`
  form, `confirm`/`conferma` alone. `DESTRUCTIVE` and the consent words stop asking at all (K4–K6
  dropped). The handed-over first act stops being special (K7 dropped).
- What `classifyAction` returns after this: `{ act: boolean; hard?: "secret" | "payment";
  sites: string[]; reasons: string[] }` — `act` false for reads/scroll/show; `reasons` only the
  hard reason and the sites, for the ask's detail.

#### D5 — K1: the plugin's own stop (coupling #1, #10)

- **Where the person presses it:** a «Stop tentacle» button at the top of the extension popup
  (always shown, also when not linked: then it says so) and an extension keyboard command
  (`manifest.json` `commands`, suggested `Alt+Shift+S`, re-bindable in `chrome://extensions/shortcuts`).
  Both → `ops.stop()`: abort the extension's in-flight act (typing loop and click dispatch check a
  stop flag; what was already typed stays in the page) and `send({ event: "stop" })`.
- **Wire (browser link, not the session protocol):** `HubEvent` gains `{ event: "stop" }`
  (`link-schema.ts:224-232`); the hub broadcasts it as any event (P6). An older daemon drops it.
- **Daemon side:** a new pure `packages/tools/src/browser-stop.ts` (`BrowserStops`: `stop()`,
  `stoppedFor(session)`, `answered(session)`, `onStop(listener)`), owned by the browser toolset,
  fed by `browserLink.onEvent` (wired in `browserToolsetOf`). It replaces the port's `stoppedBy`,
  `onKill`, `browse`, `answered`, `killedText` (`desktop-leases.ts:107-116`). Running browser calls
  are cut exactly as today (`stoppable`, `browser.ts:917-955`), and the model reads a browser-own
  text: «The person stopped the browser from Chrome. Nothing more was sent.» (+ what had already gone).
- **Removed from the desktop:** `browserStops`, `closeBrowser`, the browser half of `meet`/`browse`,
  the `"helper-exited"` browser close (`desktop-leases.ts:1050-1080`), `killedText(…, "browser")`
  (`:1390`, `tools/src/stopped-text.ts`). ⌃⌥⎋ no longer touches the browser; a dying helper no longer
  closes it.
- tentacle's own turn stop (Esc / ■) stays a turn cancel: it is not K1 (it cancels the turn, the next
  prompt starts clean). Owner Q-B if he wants it to count too.

#### D6 — the person pause via the desktop helper (coupling #2, #8) — **subject to owner Q-A**

Planned (recommendation (a)): remove the browser's use of the helper's pause — `pause`, `watch`,
`unwatch`, `awaitPause`, `pauseView`, `pauses`, `pauseResult`, `isRevoked`, `unpaused`,
`BROWSER_PAUSE_APP`, `desktopToolset.browserPause()` (`browser.ts:237-242,503-565`,
`serve.ts:797-803`, `worker.ts:514-520`, `desktop-link.ts:157-171,208`, `browser-link.ts:40-51`,
`desktop.ts:830,4809`) and with it the whole `BrowserPausePort`. The browser then has no pause until
the plugin has its own (a follow-up feat: the extension sees the person's trusted input on a session
tab). The brake that remains is K1. If the owner picks (b), D6 is skipped and #2 is listed as debt.

#### D7 — the desktop treats Chrome like any other app (coupling #5, #9)

- `desktop-lease.ts`: rule 1b (`:396-410`) and rule 5 (`:506-518`) go; `BROWSER_ACT_OPS`,
  `BROWSER_REFUSAL`, `pageAsk`'s browser use go; `ordinaryApp` stops excluding `window.browser` /
  `action.browserApp` (`:724-737`), so leases, the whole-PC consent and `desktop.autoAllowApps`
  cover Chrome like any app. `DesktopAction.browserTools` goes.
- `desktop.ts`: the `browserLinked` option and its probe (`:447,2732-2742`, `:4537`), and
  `browser-link.ts:71-90` `browserLinked` go; `desktop-lease-view.ts:254` «Browsers and terminals ask»
  → «Terminals ask».
- **What stays desktop-own:** the never-capture refusals and the internal-page refusal
  (`desktop-lease.ts:385-395`), the desktop page gate on a page's site (`desktop-page-gate.ts`), and
  the desktop taint mark on reading a browser window (D3). The `do` batch refusal in a browser
  (`desktop.ts:4258`) becomes terminals/editors only.
- Risk (owner-accepted): the desktop and the plugin acting on the same Chrome window at once can get
  in each other's way; neither knows of the other (separate scopes).

#### D8 — config `browser.autoApprove` retired, with a notice

- `browser` leaves `FileConfigSchema` (`schema.ts:906-916`) — it has no other key — and
  `resolve.ts:358-360`, `load.ts:447`, `key-docs.ts:1882-1893`.
- `unknown-keys.ts` gets a `RETIRED_KEYS` table (`browser.autoApprove`, also under
  `profiles.<name>.`): the key is stripped like an unknown one and reported as
  `IgnoredConfigKey{ retired: "…/auto-accept now covers the browser" }`; the start-up notice prints
  «`browser.autoApprove` was removed: /auto-accept now covers the browser (its value is ignored)».
  Never a refusal to start, never honoured. `config set browser.autoApprove …` refuses with the same
  sentence. An empty `browser: {}` left behind is stripped silently.

#### D9 — the separate-scopes couplings (audit `.tentacle/tmp/desktop-browser-coupling/REPORT.md`, main `e6b86a897`; copied here because the file is gitignored)

| # | Where (file:line, audit) | Coupling | This feat |
|---|---|---|---|
| 1 | `tools/src/desktop-leases.ts:412,1050-1095,1389`; `tools/src/browser.ts:237-242,764,849,925` | The browser's stop (`browserStops`, `closeBrowser`, `stoppedBy`, `onKill`) lives in the desktop lease store, written by ⌃⌥⎋ / Ctrl+Alt+End; `meet()` re-applies it to new sessions; a dying helper closes the browser | **Removed** (D5, slice S5) |
| 2 | `tools/src/browser.ts:237-242,503-565`; `cli/src/serve.ts:797-803`, `worker.ts:514-520`, `desktop-link.ts:157-171,208`, `browser-link.ts:40-51`; `tools/src/desktop.ts:830,4809` | The browser's person pause (wait, chip, `pause_show`) goes through the desktop helper and its store | **Removed** (D6, slice S6) if owner Q-A = (a); else debt (b) |
| 3 | `core/src/turn-taint.ts`; `serve.ts:794-802`, `worker.ts:511-519`; `browser.ts:230,661-679,1753-1760`; `desktop.ts:449-454,1298-1317` | ONE taint store: every `browser_*` marks the turn, the desktop reads it | **Removed** (D3, slice S1) |
| 4 | `tools/src/desktop.ts:2959-2970` | A desktop look at a browser window taints the turn, which hardened the browser's asks | **Removed** by D3 (the browser reads no taint); the mark stays as the desktop's own read |
| 5 | `core/src/desktop-lease.ts:396-402,506-518,724-737`, `BROWSER_ACT_OPS` 288, `BROWSER_REFUSAL` 297; `tools/src/desktop.ts:447,2732-2742,2915-2920,4537`; `cli/browser-link.ts:71-80` | The desktop refuses acts on Chrome while the plugin is linked, always asks otherwise, probes the extension | **Removed** (D7, slice S7) |
| 6 | `tools/src/desktop-page-gate.ts:1,164-186` (imports `registrableDomain` from `@tentacle/browser`), `desktop-window-view.ts:112`, `desktop-views.ts:49` | The desktop page gate uses the browser package's site code | **Debt**: shared pure code, no state, no decision of one scope read by the other; moving it to a neutral module is churn with no behaviour change. The browser's new shared-hosting list (D2) is its own, not the desktop's. |
| 7 | `config/src/schema.ts:781`, `resolve.ts:1166`, `key-docs.ts:1583`; `cli/src/browser-link.ts:44-52,101-105,211-216` | `desktop.neverCaptureOrigins` also gates `browser_open` and the hub | **Debt, owner Q-C**: splitting a privacy list can silently drop protection for whoever set only one; needs its own migration. |
| 8 | `core/src/permission.ts:77,98,126-155,361-369`, `capabilities.ts`, `hosted-session.ts:2372-2411` | `browserAuto/browserConfigAuto/autoApproved` on the shared request; `browser.auto` feeds the pause watch | **Removed**: fields (D1, S2), watch (D6, S6). `browser_action` stays a kind of the ONE broker (shared infrastructure, AGENTS §7). |
| 9 | `tui/src/permission-ui.ts:249-255,397-401`, `permission-reply.ts:60-63`; `apps/mobile/src/ask-card.ts:16,21,43-54`; `desktop-lease-view.ts:254` | Ask UI: the «browser switch» row; the desktop view explains browsers through itself | **Removed** (S4 UI, S7 text) |
| 10 | `tools/src/stopped-text.ts`, `killedText(by, os, "browser")` `desktop-leases.ts:1390`; `core/src/desktop-keys.ts` | The «you stopped the browser» text comes from the desktop keys module | **Removed** (D5, S5) |
| 11 | `tools/test/browser-kill-switch.test.ts`, `browser-pause.test.ts`, `browser-person-pause.test.ts`, `daemon/test/browser-pause-journey.test.ts`, `desktop-view-journey.test.ts`, `tools/test/turn-taint-journey.test.ts`, `core/test/turn-taint.test.ts`, `cli/test/never-capture-origins-journey.test.ts`, `desktop-link.test.ts` | Tests pinning #1, #2, #3, #7 | **Rewritten** with their slice (#7's stay) |
| 12 | `docs/eval→feat/browser-asks-simplify.md` Q3(c), R6; `docs/feat/turn-taint.md` D5; comments `browser.ts:237,750` | Docs describe the browser through the desktop | **Fixed**: this Implementation supersedes R1.4/R6; each slice adds a «superseded by feat/browser-asks-simplify» line to `turn-taint.md` D4/D5, `browser-auto-approve.md`, `browser-ask-switch.md`, `browser-inspect.md` B5b, `browser-person-pause.md` (if Q-A a), `fix/desktop-browser-routing.md` Q1 |

Shared and NOT a coupling (audit, kept): the ONE `PermissionBroker`, the RPC / `Connection` /
transport, the session auto-accept as a generic switch, the web-principal identity rule, types.

### Protocol impact

- **Breaking → `protocol.d/browser-asks-simplify.md`** (one note, the number moves at merge; never
  edit `version.ts`): `SessionCapabilities.browser.actions` removed (a required enum today,
  `protocol/src/session.ts:2021-2028` — an old client would fail to parse the new shape);
  `session/set_capability` `kind:"browser"` `name:"auto"` removed → `InvalidParams`
  (`session.ts:2501-2512` doc). Old app ↔ new daemon (and the reverse) → `VersionMismatch` at
  `initialize`; a new phone build is required.
- **Additive, no class change:** no new `session/update` kind, so `UPDATE_CLASS` is untouched. The
  `permission_request` gains an option id `allow_site` (options are data); `autoAnswer` takes the
  string `"browser.site"` (`protocol/src/permission.ts:252` is `z.string()`); `browserHard` takes
  `"stopped"` (display only, `:240-242`); `human: true` is now set on hard browser asks (existing
  field). `packages/protocol/schema/protocol.json` is regenerated at merge (`bun run protocol:bump`).
- **Browser link (extension ↔ hub ↔ daemon), not the session protocol:** `HubEvent` `stop`,
  `ElementFacts.page` / `.form` — additive, strip schemas, no `BROWSER_LINK_VERSION` bump. An older
  extension: no Stop button (and ⌃⌥⎋ no longer stops the browser) and per-field K2 — stated in the
  changelog: «update the extension».

### UI changes

- **TUI:** the browser `auto` toggle goes (`tui/src/capability-toggles.ts:37-41,261`, its key-layer
  entries); the ask menu's «answer + turn browser auto on» choice goes (`ask-menu.ts:67,214,268`,
  `permission-reply.ts:63,247-251,296`, `keys/effects.ts:63`, `keys/execute.ts:62,218`,
  `keys/layer-dialog.ts:133`, `App.tsx:2734-2736`). The hard caption (`permission-ui.ts:249-255`)
  becomes `always asks: <words> — auto-accept never answers it`. The per-site ask renders from the
  daemon's three options (generic asks): «Allow on example.com for this session» / «Only this time» / «Deny».
- **Phone:** the `browser-auto` row (`apps/mobile/src/session-info.ts:725`), the strip's «▲ AUTO» /
  «Browser acts alone» (`browser-view.ts:22,80,85-99`), the ask card's «Browser · act without asking»
  menu (`ask-card.ts:70,120,143`, `permission-sheet.ts:223,333,704`, `session-screen-controller.ts:1030`,
  `screens/PermissionSheet.tsx:72,162`) go. The per-site ask is a generic three-option ask.
- `/auto-accept` help text names the browser: «covers the browser too, except payment, password /
  card fields and after you stop the browser».

### Slices (one branch, one commit series, in dependency order)

| Slice | What | Size | Blast |
|---|---|---|---|
| S0 | Journey tests J1/J2 RED + the load-bearing pin | S | contained (tests) |
| S1 | D3: browser taint off, desktop-only store, `historyTaint` on `desktop_*` | M | load-bearing (turn-taint invariant, serve/worker wiring) |
| S2 | D1 + D2 + D4 (K2, K3; K1 still fed by today's stop, marked `human`/`stopped`): `autoApproves`, `allowedSites` rule + `allow_site` option, classify rewrite, tool gate | L | load-bearing (permission rule order, `autoApproves`, ask options) |
| S3 | D8: retire `browser.autoApprove` with the notice | S | cross-module (config loader) |
| S4 | Protocol note + capabilities `actions` removal + TUI + phone UI + help text | M | cross-module (wire breaking, two clients) |
| S5 | D5: plugin stop (extension popup + command, `HubEvent stop`, `BrowserStops`), desktop store loses the browser stop | M | load-bearing (a safety brake) |
| S6 | D6: remove the browser's pause via the helper (only if Q-A = a) | M | cross-module |
| S7 | D7: Chrome an ordinary app for the desktop | M | load-bearing (desktop gate) |

S1 before S2 (S2's classify rewrite would otherwise have to keep taint). S2 must land before S4
(the toggle removal leaves no rule behind). S5 after S2 (it swaps K1's source behind the same
`human`/`stopped` marking). S6 after S5 (the port dies only when neither half uses it). S7 is
independent and last. Every slice runs its narrow tests; `bun run check` at the end of each slice
that touches more than one package.

### Failure modes (how each converges)

- **Old config** with `browser.autoApprove` (any value, root or profile): starts, one notice, value
  ignored (D8). Test: load fixture → notice present, no error, no browser rule.
- **Old phone app / old TUI / old daemon:** `VersionMismatch` at `initialize` (protocol note); never
  a dead toggle. **Old extension:** no Stop (stated), K2 per field, `page` from the tracked URL.
- **A stop while a form is half filled:** the in-flight `type` is aborted in the extension (what was
  typed stays in the field, nothing is submitted); the tool returns «stopped … before that: typed N
  characters into <field>» (today's `sent` list, `browser.ts:946-954`); K2 memory cleared; the next
  act asks (K1) — including a submit of that same half-filled form.
- **Pod session (`run`/`attach`):** no browser tools in a pod (load-bearing assumption), so no `browser_action` from
  the pod's own tools. A pod's RAW `browser_action` ask reaches the laptop via the wire: no
  `browserSites` (never parsed in), so never answered by site; the laptop's auto-accept may answer
  it allow-once now (it no longer excludes the kind) — that answer only lets the POD do something in
  the pod, the same as any pod ask (AGENTS §7: no laptop effect). Test pins both.
- **Voice mode answering a per-site ask:** voice answers the quick allow only (ALLOW_ONCE): the act
  runs, the site is NOT allowed, the next act on that site asks again. To allow the site for the
  session the person taps / presses the key once. Hard asks are allow-once anyway. (Owner Q-D.)
- **`""` site, IP, `localhost`:** `""` never allowed (asks every time, no lasting option); IP and
  one-label names key on themselves.
- **An act touching two sites** (a click on a.com whose form posts to b.com): one ask listing both;
  `allow_site` allows both; if only a.com is allowed, it asks again naming both.
- **Redirect at open:** the open is gated on the requested URL's site; the landed site is checked at
  the first act there (its `page`).
- **Web-principal turn:** never answered by `browser.site` (P1); can't pick `allow_site` (P2).
- **Two clients:** the set is daemon-side; a yes on the phone covers the TUI (and the ask closes on
  both by `permission_resolved`).
- **Race: an `allow_site` and a second pending ask for the same site:** after recording, the daemon
  re-sweeps its pending asks with `autoAnswer` (the existing sweep path, `autoAnswer(requestId)`
  without a rule, `hosted-session.ts:2425-2447`), so a parallel ask for the now-allowed site closes.
- **Daemon restart / reload of a suspended turn:** the set is lost (asks once more per site); a
  suspended browser ask is re-raised by the re-run tool (no persisted `browserSites`).
- **`/clear`:** set emptied (P5). A `/clear` fork carries no allowance.
- **Auto-accept toggled mid-turn:** read live per ask (as today).
- **Single broker:** the site rule lives in `autoRule`, no second broker or requester.
- **`-p` / headless runs:** whatever the broker's policy answers for other tools now also answers
  non-hard browser acts; executor verifies `-p`'s broker and states it in Execution.
- **Accepted risk (owner):** with auto-accept on, or after one site yes, a page can steer sends,
  deletes, publishes on that site with no tap. Only K1–K3 stop it.

### Tests (red first, each shown failing on the code before its slice)

- **J1 — journey, auto-accept ON** (`packages/daemon/test/browser-asks-journey.test.ts`, harness of
  `daemon/test/browser-auto-approve.test.ts`: real `SessionHost`, real browser toolset, fake hub,
  in-process client with its real `initialize`; session auto-accept on, `answersAutoAccept`):
  open `shop.example` → type «shoes» in a search field + Enter → click a result → type into a
  password field and then a second secret field of the same `form` → click «Place order». Assert the
  person was asked EXACTLY twice: K2 (once for the form) and K3; every other ask carried
  `autoAnswer: "autoAccept"`. RED today (auto-accept never answers a browser ask: ≥5 asks).
- **J2 — journey, auto-accept OFF:** same flow plus an open of `news.example`. Assert: first act on
  `shop.example` asks with three options, the client picks `allow_site`; every later non-hard act on
  `shop.example` is `autoAnswer: "browser.site"`; K2 and K3 still ask; the open of `news.example`
  asks once; a second client attached sees the same. RED today (no `allow_site`).
- **J3 — K1 journey:** a fake hub emits `{event:"stop"}` during a `type` → the call returns stopped
  with what had gone; the next act asks (`human`, `stopped`) even with auto-accept on and the site
  allowed; after a yes it is silent again. RED today (no `stop` event).
- Unit: `autoApproves` answers a non-hard `browser_action`, never one with `human` (core); options
  of a sited vs unsited vs hard ask, `allow_site` passes the option validator (core); site rule:
  second act silent, other site asks, `/clear` asks again, web turn ignores it, wire-mapped request
  never answered by site (daemon); classify: K3 list positives and the dropped negatives («Order
  history», «Subscribe», «Ordina per prezzo», «Delete», «Send»), K2 per form and per field without
  `form`, shared-host keys, `""` key (browser); taint: a browser call marks nothing, the desktop
  store sees no browser read, `historyTaint` counts `desktop_*` only (core/tools); config retired key
  notice (config); TUI/phone: no `auto` toggle, caption words; desktop: Chrome act under a lease /
  whole-PC / `autoAllowApps` is decided like any app, never refused (core `desktop-lease`).
- **Non-vacuity (§9):** for J1/J2 mutate `autoApproves` back to excluding `browser_action`, and drop
  the `human` mark on K3 → each journey must fail. For the bridge: hand the browser toolset the
  desktop's store again → the taint test must fail.
- Removed/shrunk with their code: `browser/test/classify-auto-approve.test.ts`,
  `config/test/browser-auto-approve.test.ts`, `daemon/test/browser-auto-approve.test.ts` (harness
  kept by J1/J2), `tools/test/browser-auto-approve.test.ts`, the `actions` half of
  `core/test/browser-switches.test.ts`, the browser half of `tools/test/turn-taint-journey.test.ts`,
  `tools/test/browser-kill-switch.test.ts` (→ J3), and (S6) `browser-pause*.test.ts`,
  `daemon/test/browser-pause-journey.test.ts`.

### Changelog

`changelog.d/browser-asks-simplify.changed.md` — one bullet: auto-accept now covers the browser;
with it off, one ask per site per session; always asked: payment, password/card (once per form),
after the Stop in the Chrome extension; `browser.autoApprove` and the browser «auto» switch removed;
the desktop treats Chrome like any app; update the extension and the phone app.

### Owner questions (open; the plan's defaults are the recommendations)

- **Q-A — browser person pause (coupling #2).** (a) remove it now: no browser pause until the plugin
  has its own; the brake is the extension Stop. (b) keep it through the desktop helper as listed
  debt. **Recommendation (a)** (your rule says «always»). Risk of (a): touching Chrome while tentacle
  acts no longer pauses it by itself.
- **Q-B — does tentacle's own turn stop (Esc / ■) count as K1?** Default no: it cancels the turn; K1
  is the extension's Stop.
- **Q-C — `desktop.neverCaptureOrigins` (coupling #7).** Leave one shared list (debt) or split into
  `browser.neverCaptureOrigins`? **Recommendation: leave it** (a privacy list, splitting it can drop
  protection).
- **Q-D — the per-site ask's third button «Only this time».** Kept so voice (which answers «once»
  only) can answer it, at the cost of a second «allow». Without it, voice can't answer a per-site
  ask at all. **Recommendation: keep it.**

## Execution

*— claude-opus-5-5, 2026-12-23*

Base: the branch was already on `main` 3efd8b8c8 (merge base = `main`'s tip), so the rebase was a
no-op. The worktree had no `node_modules`: `bun install --frozen-lockfile` (785 packages) before any
test.

### S0 — journeys RED + the wire pin

- `packages/daemon/test/browser-asks-journey.test.ts`: J1 (serve, `answersAutoAccept`, auto-accept
  on: the person is asked exactly twice, K2 then K3, every other ask `autoAnswer: "autoAccept"`); J2
  (auto-accept off: `allow_site` on the first act, `autoAnswer: "scope"` for search / result / one-time
  code, K2 + K3 + `news.example` still ask, a second attached client sees the same asks); J2
  `/clear` (the site is forgotten); J2 web principal (never answered by `"scope"`); J2 phone (a real
  `RemoteClient` answered by the real permission sheet picks `allow_site`; the terminal's prompt is
  withdrawn and the next act asks nobody); the pin (a `scopeAllowed` request maps out without it and
  is rebuilt without it or any requester options).
- `packages/cli/test/browser-asks-worker-journey.test.tsx` (J1w): the REAL TUI over the REAL worker,
  its link dialling a REAL hub (`createHub`) with a fake extension, the native host installed into
  the test HOME by `installBrowser`; a spy broker names each dialog the TUI draws.
- Red, shown on this code: J1 «Expected 2, Received 5» asks; J1w drew 5 dialogs (`Open
  https://shop.example`, `Type into “Search” …`, `… “Password” …`, `… “Code” …`, `Click “Place
  order” …`); every J2 case fails with «option not offered for this request» (no `allow_site`); the
  phone's `sheet.answer("allow_site")` is `"ignored"`. The pin passes (it pins a precondition, as
  planned).
- Committed as `test.failing` (Bun runs it, its types lack it: a local cast) so the slice commits
  keep the gate green; S2 turns them into plain tests.
- **Drift: J3 is not written in S0.** Its seams (the extension's `stop` event, the toolset's
  `stopTurn`, `stop_report`) do not exist before S5, and the plan (R2-1/R3-5) redefines J3 entirely
  around them; it is written red at the start of S5.

## Review

*— claude-opus-5-5, 2026-12-22*

### R1. The proposed model (one sentence per rule)

1. **ONE switch: the session's auto-accept covers the browser.** Remove
   `req.kind !== "browser_action"` from `autoApproves` (`permission.ts:622`). Auto-accept ON → every
   browser ask that is not in the hard set is answered (marked as today, an allow-once row on every
   surface). The `actions: ask|auto` switch and the `browser.autoApprove` config go away. The
   `secrets: masked|clear` switch stays: it is a different scope (what the model sees, not what it
   may do).
2. **Ask mode (auto-accept OFF): one ask per site per session.** The first act (click, type, submit,
   open of a new site) on a registrable domain asks «Let tentacle act on example.com for this
   session?» — yes covers every non-hard act on that site until the session ends or `/clear`.
   Reads (read, outline, html, shot, console, net, tabs, scroll) never ask, as today. This makes
   the «Trust website» button the default granularity: there is no longer a per-action ask to put
   the button on.
3. **A minimal hard set the owner picks (§R2).** Asked every time, in either mode. Nothing else is hard.
4. **Taint stops making browser asks hard** (§R3 Q3); it stays as the shared signal the DESKTOP
   gates read, so the desktop view is unchanged.
5. **Untouched:** web-principal turns stay human (`hosted-session.ts:2373-2391`, an identity rule);
   no one to ask (pod / sub-agent) → «not done» (`browser.ts:773-777`); `neverCaptureOrigins`
   refusals; the desktop view and all its gates (OQ10).

### R2. Hard set candidates (the owner picks; each with the concrete risk if NOT hard)

| # | Candidate | If it is NOT hard, the risk is | Recommendation |
|---|---|---|---|
| K1 | Actions after the owner's own stop (⌃⌥⎋) | the stop does not stop: the next action runs with auto-accept on | **keep** (his own brake; it costs taps only after he pressed it) |
| K2 | Typing into a password / card / one-time-code field | a fake login or checkout page gets your password or card number typed in with no tap | **keep, once per form** (not once per field: a card = 1 tap, not 4) |
| K3 | A payment click (pay / buy / checkout / place order) | real money spent with no tap | **keep**, with a narrower word list (drop bare `order`, `subscribe`, `abo`: «Order history», newsletter boxes) — a paywall «Subscribe» then becomes a normal act (risk: a recurring charge started by a page's instruction) |
| K4 | Delete / publish wording (OQ7 a) | a page's hidden instruction deletes something or posts publicly in your name | **drop from hard** — it asks in ask mode only if the site is not yet allowed; with auto-accept on it runs (this reverses OQ7 a: owner's call) |
| K5 | Send wording + Enter-submit in a non-search field | a message or form sent in your name (mail, chat) | **drop** — Enter becomes a normal act on an allowed site (R8 F1 is superseded) |
| K6 | Cookie / consent banners | tentacle clicks «Accept all» on tracking | **drop** (no ask at all) |
| K7 | First action on a tab you handed over | it acts on a tab you were looking at (e.g. a logged-in bank) | **drop** — the per-site ask covers it in ask mode |
| K8 | `browser_show` (bring a tab to the front) | your screen changes under you; nothing on the page is touched | **drop** (no ask: it only changes the view, fully reversible) |

### R3. Owner questions (one decision each)

- **Q1 — one switch.** The session auto-accept covers the browser; `actions: auto` (TUI + phone
  toggle, protocol `set_capability browser/auto`) and the config `browser.autoApprove` are removed.
  Migration: a config file that still has `browser.autoApprove` loads with one notice («removed:
  use /auto-accept») instead of failing the strict schema; the protocol change gets a `protocol.d/`
  note (one bump at merge; old app ↔ new daemon fail cleanly with `VersionMismatch`, so a new app
  build is needed). **Recommendation: yes.** Risk: whoever turns auto-accept on for code now also
  lets the browser act without taps (except the hard set) — one switch means one meaning.
- **Q2 — ask granularity.** (a) one ask per site per session (the «Trust website» button disappears,
  it becomes the default); (b) keep per-action asks with the «Trust website» button.
  **Recommendation: (a).** Risk: after one yes on a site, a page of that site can steer any
  non-hard act there (forms, deletes) with no further tap — the same risk OQ3 (b) already accepted
  for trusted sites, now for every allowed site.
- **Q3 — taint.** (a) keep as is; (b) narrow to real page reads; (c) remove it from browser asks,
  keep it only as the signal the desktop gates read. **Recommendation: (c).** (b) gains almost
  nothing: the model reads before it acts, so turns stay tainted. With (c) the desktop view behaves
  exactly as today (a turn that read the web still gets a full confirm for terminal / launch /
  clipboard / chord, `turn-taint.ts:37-46`, `desktop.ts:2959-2970`). Risk: a page's hidden instruction can
  make tentacle send / delete / publish on an allowed site with no tap (unless kept in the hard set, Q4).
- **Q4 — the hard set.** Which of K1–K8 stay hard? **Recommendation: K1, K2 (once per form), K3
  (narrowed words); nothing else.** Risk: K4/K5 dropped = sends, deletes and posts in your name are
  protected only by the per-site yes (ask mode) or not at all (auto-accept on). This reverses OQ7 (a).
- **Q5 — the persistent trust layer** (project file + personal list by hash, on the unmerged
  `feat/voice-full-control`). With per-site asks it would only save the first tap per site per
  session. (a) drop it from voice-full-control (it removes `trusted-sites.json`, `site-list-trust.json`,
  `sites_trust`, `protected_write`, PSL trust rules, D13-D21); (b) keep it, built on the new model.
  **Recommendation: (a)**, reopen it only if the first tap per site turns out to annoy in real use.
  Risk: none on safety; the cost is one tap per site per new session.
- **Q6 — voice-full-control order.** That branch's web part is built on taint + «Trust website»,
  both changed here. **Recommendation:** strip its web-trust part (D8, D13-D26 web side) and land
  this simplification first; the voice part (countdown, spoken answers) stays and asks against the
  new hard set. Risk: voice-full-control's plan must be revised again (its round-13 verdict is
  already REQUEST-CHANGES).

### R4. What goes away (if all recommendations are taken)

- **Code:** `browserAutoAnswers` + `browserConfigAnswers` (`permission.ts:656-682`); the
  `actions` half of `BrowserSwitches` (`capabilities.ts:13-24`) and its `set_capability` name;
  `browserAuto` / `browserConfigAuto` request fields (protocol `permission.ts`, `daemon/src/mapping.ts`,
  `permission-map.ts`); the two `autoRule` branches (`hosted-session.ts:2392-2405`); `autoApproveCovers`,
  `autoNeed`, `always`, `forms` and the taint escalation in `classifyAction` (`classify.ts:190-202,
  362-371`); the config key (`schema.ts:907-916`, `resolve.ts:358-360`, `load.ts:447`,
  `key-docs.ts:1882-1893`); the `actions` toggle in TUI (`capability-toggles.ts`, key layers) and
  phone (`session-info.ts`, `browser-view.ts`); `browserHardWords("taint")` (`permission.ts:651`).
  The browser's `markTaint` STAYS (desktop reads it). Added: a per-session `allowedSites` set
  (daemon-side, session-only, never written to disk, cleared by `/clear`) and one rule in `autoRule`.
- **Tests (~1 000 lines go or shrink):** `browser/test/classify-auto-approve.test.ts` (160),
  `config/test/browser-auto-approve.test.ts` (51), `daemon/test/browser-auto-approve.test.ts`
  (384), `tools/test/browser-auto-approve.test.ts` (204), the `actions` half of
  `core/test/browser-switches.test.ts` (160), the browser part of
  `tools/test/turn-taint-journey.test.ts`. New: autoApproves answers `browser_action` but never a
  hard one; one ask per site (second act on the same site silent, another site asks, `/clear` asks
  again, a web turn ignores the allowance); hard set pinned per candidate kept.
- **Docs superseded:** `docs/feat/browser-auto-approve.md`, the `actions` part of
  `browser-inspect.md` B5b and `browser-ask-switch.md`, the browser half of `turn-taint.md` D4.
- **Slices:** (1) core + daemon + classify + config (one switch, per-site allowance, hard set,
  taint off browser) — load-bearing, Opus review; (2) protocol + TUI + phone (remove the switch,
  new ask wording, new app build).

### R5. Failure modes (how each converges)

- **Old app / old daemon:** the protocol note bumps the version → `VersionMismatch` at `initialize`,
  never a half-working toggle.
- **Config with `browser.autoApprove`:** loads, one start-up notice, value ignored (never a refusal
  to start, never silently honoured).
- **Site key:** the PSL registrable domain (R8 F3); `""` (unparseable URL, local name) is never a
  site → it asks every time, never «allowed» (R9 F2, R10-2).
- **A redirect / form posting to another domain:** that domain's first act asks (ask mode).
- **Web-principal turn:** the owner's per-site yes never answers it (rule order stays: untrusted turn first).
- **Daemon restart:** session-only allowance is lost → it asks once more per site (safe direction).
- **Two clients on one session:** the allowance is daemon-side; a yes on the phone covers the TUI.
- **Single broker:** the allowance is a rule in `autoRule`, not a second broker (AGENTS §7).
- **Pod / sub-agent with no one to ask:** unchanged, «not done».
- **Prompt injection on an allowed site (the accepted risk):** stated in the ask's wording and in
  the docs; the hard set is the only remaining stop.

### R6. What the desktop view keeps

Everything (OQ10): its own gates, countdown, risk words, the full confirm after reading the web
(the taint the browser still marks), lease, the person's stop. Nothing in this eval reads or
changes `packages/tools/src/desktop.ts`.

### Verdict

**Do it**, as one model: one switch (session auto-accept), one ask per site per session, a hard set
of three (K1 stop, K2 secrets once per form, K3 narrowed payment), taint kept only for the desktop.
It removes two switches, one config key, the planned persistent trust layer and ~1 000 lines of
tests, and turns the common flows (search + Enter, cookie banner, login with a saved password,
add to cart) from 2–5 taps into 0–1. The cost, stated plainly: with auto-accept on, or after one
yes on a site, a page's hidden instruction can send, delete or publish in the person's name on
that site with no tap. That is the risk the owner said the user takes. Not verified: tap counts on
real sites (inferred from the code, as in the source report §6).

## Owner answers (2026-12-22)

- **Q1 (one switch):** **yes** — remove the browser switch `actions: auto` and the `browser.autoApprove` config; the session auto-accept covers the browser (except the hard set of Q4); an old config still starts, with a notice. Risk stated: auto-accept on for code work also lets the browser act with no tap. Owner: «ok».
- **Q2 (granularity when auto-accept is off):** **(a)** one ask per site per session; «Trust website» becomes the default behaviour, no separate button. Risk stated: after a yes, a page of that site can make the agent fill and submit forms with no further tap (same as the accepted Trust website risk). Owner: «si».
- **Note on Q2 vs voice (from the voice-only plan review, 2026-12-22):** the voice plan's Q4 says voice answers «once» only and never picks a lasting allow. If «yes for this site for the session» is a lasting allow, voice cannot choose it, so in voice mode the FIRST action on each site still needs a key/phone tap (or voice says «once» each time). To bring to the owner with Q2's consequence.
- **Q3 (taint):** **(c)** — removed from the browser; it stays only for the desktop view (unchanged). Risk stated: a hidden instruction in a page can make the agent send, delete or publish on an already-allowed site with no tap. Owner: «si ok la C».
- **Q4 (hard set, browser plugin only):** **K1 + K2 + K3 only**, with K1 rewritten: after the person stops the browser plugin with the PLUGIN's OWN stop (e.g. a «Stop» in the extension or tentacle's own stop), every following action asks — the plugin's stop no longer comes from the desktop program's emergency hotkey (today it does: `packages/tools/src/desktop-leases.ts:1086`, `:1389`). K2: one ask per form for password/card/one-time code. K3: payment clicks with a shorter word list (no bare «order»/«subscribe»). Delete/publish/send are no longer hard: this reverses the owner's earlier OQ7 (a), stated to him. Owner: «ok».
- **OWNER RULE (2026-12-22): the desktop program and the browser plugin are SEPARATE SCOPES, always.** Neither feeds, unlocks, stops or relaxes the other (stops, trust, taint, asks, leases). A code audit of existing couplings is running (`.tentacle/tmp/desktop-browser-coupling/`).
- **Correction after the coupling audit (2026-12-22):** Q3 (c) must NOT keep the taint as a bridge from browser reads to desktop asks (audit item 3: one shared taint store, `serve.ts:794`, `worker.ts:511`, `browser.ts:661`, `desktop.ts:1298`, `:2959`). Under the separate-scopes rule the desktop's taint comes only from desktop reads; browser reads never taint desktop asks, and vice versa. R6 likewise. To be fixed in this eval's design before promotion.
- **Desktop and a linked plugin (owner, 2026-12-22): «il desktop deve trattare Chrome come qualsiasi altra app».** Remove the desktop's refusal to act on Chrome windows when the browser plugin is linked (`desktop-lease.ts:396-402,506`, `desktop.ts:2732`, `browserLinked`). Risk stated: if both act on the same Chrome window at once they can get in each other's way.
- **Q5 (permanent trust) — owner, 2026-12-22: «si, togliamo anche trust web e il file trust»:** remove ALL trust mechanisms: no «Trust website» button, no project trusted-sites file, no personal list. The only granularity is Q2 (a): one ask per site per session when auto-accept is off. (These existed only as designs on the voice-full-control branch, never on main.)

## Review verdict (owner, 2026-12-22)

All questions answered (Q1 yes, Q2 a, Q3 c without any browser→desktop bridge, Q4 K1 plugin-own stop + K2 + K3, Q5 remove all trust, desktop treats Chrome like any app, separate-scopes rule). **Promote to a feat.**

## Plan review

VERDICT: REQUEST-CHANGES

*— claude-opus-5-5 (fresh context; SAME model as the planner — shared blind spots possible), 2026-12-22*

Scope: the Implementation (plan only, no code; gate not run — docs-only diff). Checked against the
owner answers, `main` 398c39ed1 (code identical to this branch's base e2ee5a8b9; `main` adds the
AGENTS §7 «separate scopes» bullet, which this branch does not have yet).

**Holds:** one switch (D1), per-site ask with no trust layer (D2, Q5), no browser taint and no
bridge either way (D3), hard set exactly K1+K2+K3 (D4), K1 from the plugin's own Stop and not the
desktop hotkey (D5), Chrome an ordinary desktop app (D7), config retired with a notice (D8), wire
break via a `protocol.d/` note (never `version.ts`), single broker (no second requester), slice order.

**Findings**

1. **(must) The plan leaves debt that the §7 rule on `main` makes this task remove.** The AGENTS §7
   bullet (merged 398c39ed1) forbids «shared state, config key or domain module» and lists as debt
   «removed by the browser-asks-simplify work (which must still plan the items it does not cover yet)»:
   the browser pauses via the helper, `desktop.neverCaptureOrigins` used by the browser, and the page
   gate importing `registrableDomain` from `@tentacle/browser`. The plan keeps #6 as «churn» debt,
   recommends leaving #7 (Q-C), and leaves D6 open (Q-A (b)). Fix: rebase on `main`; close Q-A as (a);
   plan #6 and #7 (a slice each, or a named follow-up task in `TODO.md`. Q-C goes to the owner as
   «how to migrate the split», not «whether»); list the §7 bullet edit (its «today neither … `browser_action`»
   clause and the debt list) under Files.
2. **(must) Explain where `browser.site` lives, or move it.** D2 puts browser-scope state
   (`allowedSites`) and a browser rule in `HostedSession.autoRule`. The §7 rule treats `hosted-session.ts`
   as shared only for the WHO rule, and says the broker «decides nothing». Either argue it against that
   text, or take the plan's own fallback: the tool records `choice: "site"` from the response in its own
   per-session set and answers `by: "rule"` without asking. `/clear` and the parallel-ask sweep then
   need a seam that the plan names.
3. **(must) Missed `autoApproves` callers; J1 covers only `serve`.** `answersAutoAccept` is set only
   by `cli/src/serve.ts:1187`. In the in-process worker (the default laptop path), auto-accept is
   answered client-side: TUI `tui/src/permission-ui.ts:511,563`, phone `apps/mobile/src/permission-sheet.ts:683`,
   plus `cli/src/acp.ts:361` and `cli/src/relay-policy.ts:65`. Dropping the `browser_action`
   exclusion changes all four, and none is in Files. J1 asserts `autoAnswer: "autoAccept"`, which no
   worker ask carries. Add J1 on the worker path (TUI router answering), state ACP/relay behaviour, and
   settle `-p`/plain now (`cli/src/main.ts:3425`: «broker stays headless (approves all)»). Do browser
   tools exist there, and is `human` honoured? Do not leave this to «executor verifies».
4. **(must) `browser.actions` is also on disk.** `SessionCapabilitiesSchema` is persisted in the
   `capabilities` log entry (`protocol/src/session-log.ts:216-221`, non-critical) and in the daemon
   sidecar (`daemon/src/daemon-state-file.ts:889-918`). The plan migrates only the wire. It needs:
   (a) an old log or sidecar with `actions: "auto"` loads, the field dropped, and asks (test);
   (b) the downgrade case: an older build reading an entry without the required `actions` must skip or
   refuse loudly, never half-load (§7 on-disk rule). Say which, and whether `schemaVersion` /
   `DAEMON_STATE_VERSION` moves.
5. **(must, premises) False citations.** `toPermissionRequest` is `client/src/permission-router.ts:243`,
   not `client/src/mapping.ts`: the load-bearing pin names the wrong file. `registrableDomain` is
   `browser/src/classify.ts:130` (94-110 is `lexiconRe` / `TWO_LABEL_SUFFIX`). The site key is not
   PSL-based: `classify.ts:101` says «without a PSL dependency». So the Context's «PSL registrable
   domain (R8 F3)» is false on `main`. State the real key (two-label heuristic + the new shared-host
   list) and its residual (e.g. `foo.co.it` → `co.it`), or adopt a PSL.
6. **(should) Q-B's default contradicts the owner.** Q4's wording is «a Stop in the extension *or
   tentacle's own stop*». The default «Esc / ■ is not K1» needs the owner's answer before S5.
7. **(nit)** K2's form key is page-controlled (`document.forms` index): a page can add a card field
   to an already-approved login form, and that field gets no ask. Either say so in the ask
   («covers later secret fields of this form») or key it on the set of fields too. D7 also turns
   Safari/Firefox ordinary, but the owner said Chrome; state it. `historyTaint` on any `desktop_*`
   call is broader than the desktop's own mark: it fails closed, which is fine.

**Premise table (sample, re-read on `main`)**

| Cite | Result |
|---|---|
| `permission.ts:620-622` exclusion, `:126-145` slack fields, `:656-682` rules | TRUE |
| `hosted-session.ts:2371-2411` rule order, `:2482` option lookup, `:5007`, `:5053`, `:6621` `clear()` | TRUE |
| `permission-map.ts:61` `human` from `!autoApproves`, `:85-90` only `browserHard` | TRUE |
| `web-allowlist.ts:49-56` (no `resolve_permission`) | TRUE |
| `permission-router.ts:305-307` `autoAnswer` draws nothing | TRUE |
| `ask-choices.ts:280-300,425-458` (durable check) | TRUE (drift ±2) |
| `browser-host.ts:286-288,441-448`, `browser-link.ts:181-182`, `link-schema.ts:6,224-232` | TRUE |
| `unknown-keys.ts:81,119-120` (`cwd` refused) | TRUE |
| `serve.ts:794-805`, `worker.ts:511-520` shared taint | TRUE |
| `turn-taint.ts:80-95` counts `browser_*` | TRUE |
| `desktop-leases.ts:1050,1086-1093,1386-1392`; `desktop-lease.ts:288-297,396-410,506-518,724-737` | TRUE |
| `protocol/session.ts:2021-2028,2501-2512`; `protocol/permission.ts:240-252` | TRUE |
| `toPermissionRequest` in `client/src/mapping.ts` | **FALSE** (F5) |
| `registrableDomain` at `classify.ts:94-110`, «PSL» | **FALSE** (F5) |

**Attacks tried**

- A pod forges `browserSites` or clears `human` → holds: the outbound map emits field by field, the
  inbound rebuild yields no slack, and `human` only asks more. Still pin it (the plan's S0).
- A web principal picks `allow_site` → holds: no `resolve_permission` for web principals (P2), and the
  untrusted-turn rule runs first (P1).
- A forged `{event:"stop"}` from any hub peer → harmless: it only asks more.
- Old config / old phone → holds in the design (D8, `VersionMismatch`), but on-disk state was missed (F4).
- Auto-accept on the worker path → found F3.
- The new §7 rule on `main` → found F1, F2.

**Journeys:** J1–J3 reuse a real harness (`daemon/test/browser-auto-approve.test.ts`: real
`SessionHost`, real browser toolset, fake hub). They are RED today as claimed, and the mutations
listed are the right ones. Missing: the worker/TUI-answering path (F3), and a phone client with its
real `initialize` capabilities answering `allow_site`.

**Planner behaviour:** thorough and owner-faithful on the decisions. It did not re-read `main`
after the §7 rule merged, it cited two symbols from memory, and it pushed two verifications
(`-p`, the pin's file) to the executor.

## Plan revision 1

*— claude-opus-5-5, 2026-12-22*

Answers the plan review (REQUEST-CHANGES, 512c6058f → rebased as 20d1c201a). The branch is rebased on
`main` 398c39ed1 (clean, doc-only), so AGENTS §7 «The desktop program and the browser plugin are
separate scopes — always» (`AGENTS.md:279-303`) is in force here. **Where this revision and the
Implementation above differ, this revision wins.** Every citation below was re-read on the rebased
branch.

### R1-0. Corrected citations (review F5, plus the same-cause drift found while re-reading)

| Implementation said | True location / fact |
|---|---|
| `toPermissionRequest` in `client/src/mapping.ts` | `packages/client/src/permission-router.ts:242-268` (builds the request field by field; yields `browserHard`, `human`, never any slack) |
| `registrableDomain` `classify.ts:94-110`, «PSL registrable domain» (Context, R5) | `packages/browser/src/classify.ts:130-145`; **not PSL**: «without a PSL dependency» (`:101`), a 24-entry two-label suffix set (`:103`) else the last two labels. Residual: `foo.co.it` → `co.it`, `a.b.gov.it` → `gov.it`, every unlisted two-label public suffix collapses its sites. The Context's «PSL (R8 F3)» described the unmerged voice-full-control plan, not `main`. |
| `PAYMENT` `classify.ts:58-90`, `DESTRUCTIVE` | `PAYMENT` `:69`, `DESTRUCTIVE` `:6`, regexes `:98-99` |
| `isSensitiveField` `:162-170` | `:205` |
| `autoApproveCovers`/`AutoNeed`/`BrowserAutoApprove` `:132-160` | `:196`, `:186`, `:189` |
| `actionRisks`/`RiskWord`/`TaintInput`/partitions `:162-262` | `RiskWord` `:220`, `DELETE_RE…` `:227`, `actionRisks` `:265`, `TaintInput` `:290` |
| taint block `:362-371`, `targets` `:350-354` | `:363-368`, `:353` |
| `classifyAction` | `:295` |
| `browserHardWords("taint")` `permission.ts:651` | TRUE (`:647` function, `:651` line) |

The site key is therefore stated honestly in D2 below (R1-2).

### R1-1. Separate scopes: Q-A closed (a), Q-C closed (split), page gate gets its own site code (review F1)

- **Q-A = (a), no longer a question.** Slice S6 (D6) is mandatory: the browser's pause and watch
  through the desktop helper go, with the whole `BrowserPausePort`. The brake is K1 (R1-5).
- **Q-C = split, no longer a question.** New slice **S8**:
  - New key `browser.neverCaptureOrigins` (same shape and validation as
    `desktop.neverCaptureOrigins`, `packages/config/src/schema.ts:781,1185-1203`; key-docs entry;
    `resolve.ts` next to `:1166`). `browser` stays in `FileConfigSchema` for it (D8 keeps retiring
    only `autoApprove`).
  - The browser reads ONLY `browser.neverCaptureOrigins`: `serve.ts:792`, `worker.ts:508`
    (`createBrowserLink{neverCaptureOrigins}`), `browser-link.ts:44-52,101-105,211-216`, the tool's
    copy (`browser.ts:224-228,364`), the hub hello (`browser-host.ts:213,574,748-750`). The desktop
    reads ONLY `desktop.neverCaptureOrigins` (unchanged).
  - **Defaults split:** `DEFAULT_NEVER_CAPTURE_ORIGINS` (`packages/core/src/never-capture-origins.ts:15`)
    becomes two lists with today's same content, one owned by each scope
    (`BROWSER_NEVER_CAPTURE_DEFAULTS` in `@tentacle/browser`, `DESKTOP_NEVER_CAPTURE_DEFAULTS` in the
    desktop tools), each pinned by its own test (never «equal to the other»). The origin-PATTERN
    parser (`originPatternsOf`, `:102`) stays in core: generic parsing with no state and no
    decision of either scope (the same standing as the protocol schemas).
  - **Migration that copies, so nobody loses protection:** `tentacle config migrate`
    (`packages/config/src/migrate.ts:1-8`, `planConfigEdits` in `config-edit.ts`, which backs up and
    asks) gains one step: for the root and every `profiles.<name>`, where `desktop.neverCaptureOrigins`
    is set and `browser.neverCaptureOrigins` is not, write `browser.neverCaptureOrigins` = a copy of
    the same entries. Until the file has its own key, the LOADER fills
    `browser.neverCaptureOrigins` in memory with that copy (fail-safe: the browser is never less
    protected than today) and prints one start-up notice: «the browser now has its own never-list;
    it uses a copy of desktop.neverCaptureOrigins until you run `tentacle config migrate`». An
    explicit `browser.neverCaptureOrigins: []` is respected (the person's choice). That in-memory copy
    is the ONLY desktop→browser read left, it is load-time config migration, not runtime state, and
    it ends the moment the key exists; it is listed in the §7 debt edit (R1-8) as «migration-only».
  - Tests: a file with only the desktop list → browser gate refuses the same origins + notice
    (red today: no key); after `config migrate` → both keys in the file, no notice; editing the
    desktop list afterwards no longer changes the browser's (and vice versa); `[]` respected.
- **Desktop page gate's own site code → new slice S9 (S, contained).** `packages/tools/src/desktop-page-gate.ts:1`
  stops importing `registrableDomain` from `@tentacle/browser`; a desktop-own
  `packages/tools/src/desktop-site.ts` holds a copy of today's heuristic plus the gate's existing
  `SHARED_HOSTS` (`desktop-page-gate.ts:164-186`). Behaviour identical, pinned by moving the gate's
  existing site tests onto the new module. The two copies are expected to diverge (that is the rule).
- Coupling table D9: rows #2, #6 and #7 now read **Removed** (S6, S9, S8). No coupling row is left
  as debt; the only transitional item is S8's migration-only copy.

### R1-2. The per-site rule moves into the browser scope (review F2)

The Implementation put `allowedSites` and a `browser.site` rule in `HostedSession`. Under §7 the
host may carry the WHO rule and route, but browser state belongs to the browser. New shape:

- **State lives in the browser toolset** (`createBrowserToolset`, `packages/tools/src/browser.ts`):
  `allowedSites: Map<sessionId, Set<siteKey>>`, session-only, never written anywhere.
- **The tool supplies its own options** through the existing requester field
  `PermissionRequest.options` (`packages/core/src/permission.ts:222`, served as-is by `askOptions`,
  `ask-choices.ts:399-401`): `[ALLOW_SITE, ALLOW_ONCE, DENY]` for an act whose sites are not all
  allowed; `[ALLOW_ONCE, DENY]` for a hard ask or a `""` site. Core gains only `"site"` in
  `PermissionResponse.choice` (`permission.ts:315`) and in the durable list of the option validator
  (`ask-choices.ts:443-446`) — a word in a generic list, no browser rule. `onceOnlyAsk`'s
  `browser_action` entry (`permission.ts:692`) goes: the tool's options are the truth.
- **The tool records the yes:** `answer.allowed && answer.choice === "site"` → add the ask's sites
  (precedent: the desktop's `answer.choice === "lease"`, `packages/tools/src/desktop.ts:2683`).
- **An already-allowed act still goes through the broker**, so the WHO rule keeps running first.
  The tool cannot skip the ask itself: `ToolContext` (`packages/core/src/tool.ts:180-237`) carries
  no principal, and the desktop's `turnOrigin` (`hosted-session.ts:5288-5290`) means «not at this
  computer», not «an untrusted web principal», so it must not be reused for a security decision.
  The tool marks such an ask with a GENERIC, laptop-internal flag `scopeAllowed: true` («the asking
  scope's own rule already allows this»). `HostedSession.autoRule` (`hosted-session.ts:2371-2411`)
  gets one generic clause after the untrusted-turn block and in place of the two removed browser
  branches: `req.scopeAllowed === true && req.human !== true` → rule `"scope"`. The host learns no
  site, holds no browser state and decides nothing about the browser: it applies WHO, then honours a
  scope's own verdict — which is what §7 allows (`AGENTS.md:286-292`: the broker routes, the
  web-principal rule is WHO, each scope decides which of its asks are answered).
- `scopeAllowed` never travels: the outbound map emits field by field (`daemon/src/permission-map.ts:43-90`)
  and the inbound rebuild yields no slack (`client/src/permission-router.ts:242-268`). S0's pin
  becomes: a wire-mapped `browser_action` never carries `scopeAllowed` / `options` of the tool, and
  `autoRule` never answers it by `"scope"`. `autoAnswer: "scope"` is a wire string (`protocol/src/permission.ts:252`
  is `z.string()`), so no schema change.
- **Seams the move needs, all on the browser's own port** `BrowserHostPort`
  (`hosted-session.ts:849-854`, built by `createBrowserHostPort`, `packages/cli/src/browser-status.ts:130`,
  over the SAME toolset in `serve.ts:856` and the worker): add
  `sessionCleared(uid)` (called from `clear()`, `hosted-session.ts:6621`, P5 → the toolset forgets
  the session's `allowedSites`, K2 forms and K1 stop), `sessionClosed(uid)` (called beside the
  desktop's `sessionClosed`, `hosted-session.ts:6789-6790`) and `personStopped(uid)` (R1-5).
  Optional methods: a host without a browser port calls nothing.
- **The parallel-ask case** (two acts on the same new site pending at once): the tool shares ONE
  question per `(session, site set)` exactly as it already shares the post-⌃⌥⎋ read question
  (`readAsks` + `heldUntil`, `browser.ts:837-884`): a second act waits on the open question, and
  re-checks `allowedSites` after it settles (allowed → `scopeAllowed` ask, answered at once; refused
  → its own ask). No daemon sweep is needed.
- J2's assertions change accordingly: later acts carry `autoAnswer: "scope"`, not `"browser.site"`.

### R1-3. Every auto-answer path, checked now (review F3)

The question for each path: once `autoApproves` stops excluding `browser_action`
(`permission.ts:620-622`), who answers a non-hard browser ask, and is `human: true` (K1–K3)
honoured?

| Path | Where the auto-accept answer is decided | Browser tools there? | After this feat |
|---|---|---|---|
| `serve` daemon | `HostedSession.autoRule` → `autoApproves`, only with `answersAutoAccept` (`hosted-session.ts:2406-2411`), set ONLY by `cli/src/serve.ts:1187` | yes (`serve.ts:789-805`) | answers non-hard acts `autoAnswer:"autoAccept"`; `human` refused by `autoApproves`'s first clause (`permission.ts:613-615`) |
| laptop worker + TUI (the default `tentacle`) | client-side: `tui/src/permission-ui.ts:507-514` (sweep) and `:563-567` (new ask), `autoApproves(req, own)` on the request rebuilt by `toPermissionRequest` (`permission-router.ts:242-268`), which carries the wire's `human` (`:262-266`) | yes (`worker.ts:505-520`) | the TUI answers non-hard acts once with the quick allow (`permission-ui.ts:275-283` → ALLOW_ONCE); hard asks have wire `human: true` (`permission-map.ts:61`) → the TUI never auto-answers them. `scopeAllowed` asks are answered by the worker's own `HostedSession` (no `answersAutoAccept` needed), marked `autoAnswer` → no dialog (`permission-router.ts:305-307`) |
| phone | `apps/mobile/src/permission-sheet.ts:675-684`, `autoApproves(req, ownRequest(…))` on the same rebuilt request, after a no-quick-allow check (`:675-677`) | (attaches to serve or worker sessions) | same as the TUI: non-hard → once; `human` → shown |
| ACP (editor) | `cli/src/acp.ts:355-366`, `autoApproves(request, …)`; places = the project's daemon or the in-process runtime (`acp.ts:9-10`) | yes, via serve or worker | same rule; `human` honoured (the request is the rebuilt one) |
| detached-run relay | `cli/src/relay-policy.ts:62-70` | **no**: a detached run exists only on a pod (`relay-policy.ts:11`) and a pod has no browser link (the link is built only in `serve.ts` and `worker.ts`) | a pod's RAW `browser_action` ask may now be auto-accepted once: its effect is in the pod only (AGENTS §7, no laptop effect); pinned by a relay-policy test |
| `-p` / plain REPL | headless broker «approves all» (`cli/src/main.ts:3424-3425`) | **no**: `createOneshotSession` builds no browser link (`cli/src/oneshot-session.ts`, no browser reference; the link exists only in `serve.ts`/`worker.ts`) | unchanged: no browser tools, nothing to answer |

So `human` is honoured on every path that has browser tools (it is read from the wire by the one
rebuild and refused first by the one shared rule). **J1 gains a worker variant (J1w)**:
`packages/cli/test/browser-asks-worker-journey.test.tsx`, the pattern of
`packages/cli/test/desktop-whole-pc-worker-journey.test.tsx` (the REAL TUI over the REAL worker,
`startWorkerRuntime`), with a fake hub listening where the worker's link dials; session auto-accept
on in the TUI; same flow as J1; asserts the person was asked exactly twice (K2, K3) and every other
browser ask was answered by the TUI's own auto-accept (no dialog frame). RED today
(`autoApproves` excludes the kind). Mutation: drop the wire `human` on K3 → the TUI auto-answers the
payment click → red. **J2 adds the phone:** a second client built as the phone builds it
(`client.initialize()`, `apps/mobile/src/connection.ts:550`) picks `allow_site`, and the TUI-side
client sees the ask close.

### R1-4. `browser.actions` on disk (review F4)

- **Where it is:** the `capabilities` log entry (`packages/protocol/src/session-log.ts:208-221`,
  `skippable`, NOT critical) holds `SessionCapabilitiesSchema` (`protocol/src/session.ts:2009-2030`),
  whose `browser` block requires `actions` (`:2027`). It is written by `SessionLog.capabilities`
  (`packages/daemon/src/session-log.ts:190-197`) only when a browser switch was set live (B5b Q2:
  the live switch is RECORDED). The same entries reach the laptop's `<uid>.jsonl` (AGENTS §7
  persistence) and `serve`'s log. The daemon SIDECAR has no capabilities field: they are re-derived
  from the log (`daemon/src/daemon-state-file.ts:889-892,918`, `lastCapabilities`,
  `session-log-file.ts:505-516`).
- **Old files on the new build:** the payload schemas are strip schemas (AGENTS §7 forward compat),
  so an old entry's `actions: "auto"` is dropped on parse; and a reload never restores the browser
  block at all (`normalizeCapabilities`, `hosted-session.ts:856-871`: only the three disabled sets).
  An old session therefore loads with no browser switch on, and asks. Test: a log fixture with
  `browser:{enabled:true,secrets:"clear",actions:"auto"}` loads, the session's caps have no
  `actions`, and the next browser act asks (or is auto-accepted only if the session's auto-accept is on).
- **New files on an older build:** a new entry's `browser` block lacks the required `actions`, so an
  older build's strict-for-known-types reader treats it as a MALFORMED KNOWN entry and refuses the
  whole file loudly (`daemon/src/session-log-file.ts:264`; `protocol/src/session-log.ts:345,543`:
  «a malformed KNOWN entry is fatal to a reader»). That is the §7 on-disk rule («refuses loudly; it
  never half-loads»), it touches only sessions where a browser switch was set live after the
  upgrade, and the file is left untouched. **No `schemaVersion` / `DAEMON_STATE_VERSION` move:** a
  header bump would make an older build refuse EVERY new file instead of these few; and writing a
  dummy `actions: "ask"` for old readers would be the compat shim §7 forbids pre-public. Test (the
  older reader is today's schema, kept as a fixture parser): the new entry is refused as malformed,
  never half-loaded. Stated in the `protocol.d` note and the changelog (downgrade: sessions where the
  browser «secrets» switch was used do not open on an older build).

### R1-5. K1 = the extension's Stop OR tentacle's normal stop (review F6, owner verbatim)

Owner, in the chat: K1 = «un pulsante Ferma nell estensione o lo stop normale di tentacle». So Q-B
is closed: **yes**.

- **Extension Stop** (D5 unchanged): popup button + extension command → `HubEvent {event:"stop"}`
  → every session on this daemon's browser stops.
- **tentacle's normal stop** (Esc in the TUI, ■ on the phone, the editor's cancel) is
  `session/cancel` (`daemon/src/connection.ts:2117-2119` → `HostedSession.cancel`,
  `hosted-session.ts:6754-6767`). When that cancel aborts an ACTIVE turn (the `controller.abort()`
  branches, `:6756,6761`), the host calls `browserPort.personStopped(this.id)` (R1-2 seam): the
  toolset's `BrowserStops` marks THAT session stopped, cuts its running browser call exactly like the
  extension Stop, and from then on every act of that session asks (`human`, `browserHard:"stopped"`)
  until a person says yes to an act. NOT counted: internal aborts (the detach-with-no-model cancel,
  `connection.ts:503-505`, which calls `hosted.cancel()` from `release`, not from a notification;
  compaction; errors), a cancel of a queued send-now only (`successor.cancelled`, no turn aborted).
  A web principal's cancel (allowed, `connection.ts:2108-2113`) counts too: a stop only ever asks more.
- The `stopped` mark is per session for tentacle's stop, global for the extension's Stop. Both are
  cleared by a person's yes to an act in that session (today's semantics) and by `/clear`.
- J3 gains a case: `session/cancel` during a `browser_type` → the call returns stopped; the next
  turn's first act asks with auto-accept on. Red today (a cancel adds no browser ask).

### R1-6. K2's per-form key is page-controlled: how it cannot skip asks (review F7)

- **The key is `(tab, document nonce, form index, secret class)`**, where the class is the field's
  kind: `password` (`type=password`), `card` (`autocomplete` starting `cc-`), `otp`
  (`one-time-code`) — the three branches of `isSensitiveField` (`classify.ts:205-212`).
- **The nonce is not page-controlled:** `page.js` is injected with no `world`
  (`apps/browser-extension/src/ops.js:119`), i.e. the extension's ISOLATED world, and draws the nonce
  there (`page.js:86-90`); page scripts cannot read or set it. A navigation or reload is a new
  document → a new nonce → asks again.
- **What the page controls** is the form index and which fields exist. With the class in the key, a
  page that adds a card field to an already-approved login form gets an ask (class `card` not
  approved). The residual: within ONE document, a field of an already-approved class in a form whose
  index the page reshuffled. Bounded further: the K2 allowance **ends with the turn** (and with K1,
  `/clear`, the session). The ask says it: «Type into password fields of this form on example.com
  (this turn)?».
- A card is still one tap (number, expiry, CVC are all `card`); a login one tap; a login + a 2FA code
  two taps (different classes). Field without `form` fact (older extension) or outside a form → one
  ask per field, as today.

### R1-7. D7: every browser is an ordinary app for the desktop (review F7)

`isBrowserWindow` (`packages/tools/src/desktop-window-view.ts:112-116`) is the desktop's one browser
test and matches every browser (Chrome, Safari, Firefox, Edge, any app declaring `identity.web`).
D7 removes rule 1b, rule 5 and the `ordinaryApp` exclusion for ALL of them, consistent with §7:
the desktop's ACT rules no longer know about browsers at all. What `isBrowserWindow` still drives is
desktop-own READING: the desktop page gate (its own sites, R1-1) and the desktop's own taint mark on
looking at a browser window (`desktop.ts:2959-2970`). Tests: an act on a Safari, a Firefox, an Edge
and a Chrome window is decided like any app (lease, whole-PC, `autoAllowApps`), never refused,
whether or not the extension is linked.

### R1-8. Files added to the plan

- `AGENTS.md:279-303` (§7 separate-scopes bullet), in the slice that makes each true: S2 rewrites
  «today neither `desktop_action` nor `browser_action`» to «today the auto-accept answers a
  `browser_action` unless it is `human` (the browser's hard set); never a `desktop_action`»; S1, S5,
  S6, S7, S8, S9 each strike their item from «Known debt»; S8 adds «migration-only: the browser's
  never-list falls back to a copy of the desktop's until `tentacle config migrate`». (A §7 text edit
  rides this feat's branch and its fresh-context Review, AGENTS §10.)
- `docs/feat/desktop-browser-scopes.md` audit table: the same rows marked removed, with the slice.
- `protocol.d/browser-asks-simplify.md` also names the on-disk downgrade effect (R1-4).

### R1-9. Slices after this revision

| Slice | What | Size | Blast |
|---|---|---|---|
| S0 | Journeys J1, J1w, J2 (with the phone client), J3 RED + the `scopeAllowed` wire pin | S | contained |
| S1 | Browser taint off; desktop-only store; `historyTaint` on `desktop_*` | M | load-bearing |
| S2 | One switch; per-site in the browser toolset (`options`, `allowedSites`, `scopeAllowed`, generic `"scope"` rule); K2 (R1-6), K3; K1 still today's source, marked `human`/`stopped` | L | load-bearing |
| S3 | Retire `browser.autoApprove` (notice) | S | cross-module |
| S4 | Protocol note; capabilities `actions` removed on the wire and on disk (R1-4); TUI + phone | M | cross-module |
| S5 | K1: extension Stop + tentacle's stop (R1-5), `BrowserStops`; desktop store loses the browser stop | M | load-bearing |
| S6 | Remove the browser pause / watch through the helper (`BrowserPausePort` gone) | M | cross-module |
| S7 | Every browser an ordinary app for the desktop (R1-7) | M | load-bearing |
| S8 | `browser.neverCaptureOrigins` split + copying migration (R1-1) | M | cross-module (config, hub hello) |
| S9 | Desktop page gate's own site module (R1-1) | S | contained |

Order unchanged for S0–S7; S8 and S9 are independent and may go after S1. S6 after S5.

### R1-10. Owner question still open

- **Q-D — the per-site ask's third button «Only this time».** Unchanged: **recommendation keep it**
  (voice answers «once» only, so without it voice cannot answer a per-site ask; with it, a voice
  «yes» runs that act and the next act on that site asks again).

## Plan review — round 2

VERDICT: REQUEST-CHANGES

*— claude-opus-5-5 (fresh context; SAME model as the planner and the round-1 reviewer — shared blind spots possible), 2026-12-22*

Scope: «Plan revision 1» against «Plan review» and «Owner answers», code on `398c39ed1` (no
`packages/`/`apps/` change on `main` since). Docs only, gate not run.

**Round-1 findings:** F1 closed (S6 mandatory, S8, S9, §7 edit in R1-8), except finding 3 below.
F2 closed: state and options in the toolset, one generic `scope` clause after the WHO block.
F3 closed: all 7 `autoApproves` callers on the tree are in the R1-3 table
(`permission-map.ts:63`, `hosted-session.ts:2408`, `permission-ui.ts:511,563`, `relay-policy.ts:65`,
`acp.ts:361`, `permission-sheet.ts:683`). F4 closed (verified below). F5 closed. F6 closed, but see
finding 1. F7 closed, but see finding 2.

**Findings**

1. **(must) K1's tentacle-stop seam counts the cancel it says it excludes.** R1-5 hooks
   `personStopped` in the abort branches of `HostedSession.cancel` (`hosted-session.ts:6756,6761`).
   The detach-with-no-model path calls the SAME method with no argument (`connection.ts:505`), so it
   enters the same `turnId === undefined` branch as a person's `session/cancel` with no turn id
   (`connection.ts:2118`). Fix: name the seam. Either the person's cancel passes a flag from
   `onNotification`, or the hook sits in `onNotification`. Add a J3 case: release with no model
   link, then the next act is not `stopped`. It fails safe (it only asks more), but the plan states
   a behaviour that its own design does not have.
2. **(must, owner) K2 no longer matches the owner's answer.** Q4 says «one ask per form for
   password/card/one-time code». R1-6 changes this to one ask per (form, secret class, **turn**).
   So a login with a 2FA code costs two taps, and every new turn asks again. It is safer, but it
   adds taps against the owner's stated UX goal. Round 1 offered keeping per-form and stating the
   residual in the ask. Put the choice to the owner (new Q-E), or go back to per-form plus the
   wording.
3. **(must) S8's fallback is a desktop→browser config-key read with no end.** Until the person runs
   `tentacle config migrate`, the loader fills `browser.neverCaptureOrigins` from
   `desktop.neverCaptureOrigins` (R1-1). For a person who never runs it, that lasts forever. §7
   forbids a shared «config key». Round 1 asked that the migration go to the owner («how», not
   «whether»), but R1-1 closed Q-C without him. Fix: give the fallback an end (a named release, or
   removal tracked in `TODO.md`) and/or bring the choice to the owner.
4. **(nit) Facts to fix.**
   - `human` is set at `permission-map.ts:63`, not `:61`.
   - `readAsks` is at `browser.ts:869-900`, not `:837-884`.
   - R1-4 says the older build's «file is left untouched». The laptop store sets an unparseable
     file aside on its next write (`session-log-store.ts:1061-1064`). The bytes are kept, but it is
     moved, so say that.
   - S4's files miss `capsEqual` / `hasDisabled` (`hosted-session.ts:882,896`) and
     `daemon/src/mapping.ts:214`, which read `actions`.
   - R1-2 should state that the tool's ALLOW_ONCE carries `quick: true`. Without it,
     `answerableRule` (`hosted-session.ts:368`) answers nothing (neither `scope` nor auto-accept),
     and the phone's check refuses too (`permission-sheet.ts:675-677`).
   - R1-5's owner quote (Q-B) belongs in «Owner answers».

**Owner answers:** these hold — Q1, Q2 (a), Q3 (c) with no bridge, Q4's K1 (now including
tentacle's stop) and K3, Q5 (the site set is session-only, never written), and Chrome as an
ordinary app (R1-7 extends this to every browser, which fits §7). K2 does not hold (finding 2).

**Couplings:**
- stop (S5, including `meet()` and helper-exit): planned.
- pause (S6): planned.
- taint (S1, the desktop marking only its own read): planned.
- `registrableDomain` (S9): planned.
- per-site rule (toolset + generic clause): planned.
- never-list: planned, except finding 3.
- Nothing new is added. `scope` is generic, and the host learns no site.

**Premise table (re-read)**

| Cite | Result |
|---|---|
| `hosted-session.ts:2371-2411` WHO first, `:436` `quickAllow`, `:849-854` `BrowserHostPort`, `:856-871` `normalizeCapabilities`, `:6621` `clear()`, `:6754-6767` `cancel`, `:6789-6790` | TRUE |
| `connection.ts:503-505,2108-2119` | TRUE (finding 1) |
| `permission.ts:222` `options`; `ask-choices.ts:399-401,441-444` | TRUE (±2) |
| `desktop.ts:2683` `choice === "lease"`, `:830,4809` `browserPause` | TRUE |
| `permission-router.ts:242-268,262-266,305-307` | TRUE |
| `relay-policy.ts:11`, `main.ts:3424-3425`, `oneshot-session.ts` (no browser) | TRUE |
| `protocol/session-log.ts:216-221` skippable, `:345,543` malformed known = fatal; `session-log-file.ts:264` | TRUE |
| `serve.ts:792,856`, `worker.ts:508,524` (same toolset), `browser-host.ts:213,574,748-750`, `browser.ts:224-228,364` | TRUE |
| `never-capture-origins.ts:15,102`, `migrate.ts:1-8`, `config-edit.ts:527` | TRUE |
| `desktop-page-gate.ts:1,164-186` | TRUE |
| `permission-map.ts:61`, `browser.ts:837-884` | drift (finding 4) |

**Attacks tried**

- Can any in-process caller forge `scopeAllowed`? Holds. The only `browser_action` builder is
  `browser.ts:782`, and the wire rebuild yields no slack.
- An old capabilities entry with `actions: "auto"` → holds. It is stripped, and a reload never
  restores `browser` (`normalizeCapabilities`).
- A new entry on an older build → it is refused loudly, and only after a live `secrets` switch
  (`toWireCapabilities(state, state.browser !== undefined)`, with `browser` set only by a live op).
- An auto-answer through tool-built options → needs `quick` (finding 4).
- An internal cancel → found finding 1.

**Planner behaviour:** it answered every round-1 finding with re-read citations, and its R1-3 path
audit is complete. It closed two choices that belong to the owner (Q-C's migration, K2's
semantics) without asking him.

## Owner answers after plan review round 2 (2026-12-22)

- **Stops (replaces K1):** «esc / ■ deve fermare il turno, quindi poi il modello non deve scrivere o fare altro fino a che io non scrivo e premo invio; ferma dovrebbe fare lo stesso». The extension «Ferma» = the same turn stop as Esc / ■ (one more place to press it). No extra ask after a stop: the next prompt runs normally. **K1 is removed**; the hard set is K2 + K3.
- **K2:** one ask per FORM (as the owner first said), with one exception: card fields always ask separately, even inside the same form as a password (the page decides what a form is). A login with password + 2FA code = 1 tap. Owner: «Ok».
- **Never-list / desktop site awareness (owner, 2026-12-22): (a).** The desktop knows NO sites: it treats browsers like any other app and keeps only a never-list of APPS (e.g. a password-manager app). The desktop page gate that reads which site a browser window shows (and refused shots of protected sites, e.g. Bitwarden in Safari this morning) is removed. The site never-list (`neverCaptureOrigins`) belongs ONLY to the browser plugin (rename to a `browser.*` key with migration: the existing list moves to the plugin key, with a notice). Risk stated to the owner: a desktop screenshot of a browser window showing e.g. a password-manager web page or a bank is no longer refused. This supersedes Q-C.
- **Q-D (the per-site ask's third button «Only this time»):** **kept**. Owner: «Ok va bene tenerlo».
- **Never-list config key (owner, 2026-12-22): NO migration.** «deprechiamo semplicemente quel campo e facciamo l'altro. Non spostare nulla». `desktop.neverCaptureOrigins` is deprecated (a config that still has it gets a deprecation notice; its entries are NOT copied or moved anywhere); a new `browser.*` key is created for the plugin's personal entries. The built-in password-vault defaults apply to the plugin. Supersedes the earlier «moves with a notice» wording.

## Plan revision 2

*— claude-opus-5-5, 2026-12-22*

Applies «Owner answers after plan review round 2» and answers «Plan review — round 2». The branch is
rebased on current `main` 3efd8b8c8 (doc-only, clean; no `packages/`/`apps/` change since 398c39ed1,
so the code cited is the same). Every citation below was re-read on it. **This revision wins over
the Implementation, revision 1 and the review text wherever they differ.**

### R2-1. K1 is removed. «Ferma» = the turn stop of Esc / ■ (owner; review round 2 finding 1)

The owner: «esc / ■ deve fermare il turno, quindi poi il modello non deve scrivere o fare altro fino
a che io non scrivo e premo invio; ferma dovrebbe fare lo stesso». So **the hard set is K2 + K3
only**. No ask is added after any stop, `browserHard: "stopped"` is not introduced, and nothing
remembers a stop (R1-5's `personStopped` seam and per-session «stopped» mark are DROPPED; so is
D5's «every act asks until a yes»).

- **The real user stop path (verified):** Esc in the TUI aborts the turn's signal, and the client
  sends `session/cancel{sessionId, turnId}` (`packages/client/src/remote-session.ts:2540-2545`,
  `:2700-2706`; the notification itself `remote-client.ts:4272-4279`); the phone's ■ on a turn calls
  the same with the turn id (`remote-session.ts:2925-2929`). The daemon handles it in
  `Connection.onNotification` (`packages/daemon/src/connection.ts:2114-2119`) →
  `HostedSession.cancel(turnId)` (`hosted-session.ts:6754-6767`), whose `turnId === activeTurnId`
  branch (`:6760-6761`) aborts the running turn only. The internal detach-with-no-model cancel
  (`connection.ts:503-505`, `hosted.cancel()` with NO id, from `release`) is a different path and
  is NOT used.
- **What that stop already guarantees (the owner's «nothing until I write and press Enter»):** a
  cancelled turn's queued prompts go back to their writer, they are not run (`hosted-session.ts:4636-4643`,
  `finishTurn`, docs/feat/queued-broadcast.md); no wake turn starts after a cancelled turn until a
  turn ends normally (`lastEndBad`, `hosted-session.ts:1508-1512`). So the extension needs no rule
  of its own: it must only reach this exact call.
- **Design:** the extension's «Ferma» (popup button + extension command, as in D5) sends
  `HubEvent {event:"stop"}` (additive, `link-schema.ts:224-232`; the hub broadcasts it,
  `browser-host.ts:286-288,441-448`). The browser toolset remembers, per session, the turn id of its
  latest browser call (`browsing: Map<sessionId, turnId>`, set in the one per-call wrapper where the
  taint mark is today, `browser.ts:1753-1760`). On `stop` it calls, for each such session,
  `stopTurn(sessionId, turnId)` — a toolset option wired late in `serve.ts` (toolset built at
  `:799`, host at `:1100`) and in `worker.ts` (toolset `:516`) as
  `(uid, turnId) => host.get(uid)?.cancel(turnId)` (`SessionHost.get`, `session-host.ts:1317`).
  That is the SAME method with the SAME argument as Esc. A turn that has already ended makes the id
  stale, and `cancel` does nothing (`:6760` does not match). A session whose current turn never
  touched the browser is not stopped.
- In-flight: the abort reaches the running browser call through the turn's signal (`ctx.signal`),
  as for Esc. The extension also aborts its own in-flight act (typing/click) so nothing more goes to
  the page. What was already typed stays in the field (as with Esc today).
- **Removed with K1** (they were the ⌃⌥⎋ coupling, S5 unchanged in that part): `stoppedBy`,
  `onKill`, `browse`, `answered`, `killedText`, `opens`/`waits`/`readAsks`'s post-stop waiting,
  `PERSON_STOPPED_REASON`, `askedAgainReason` (`browser.ts:244-245,743-797,826-911,917-955`), and on
  the desktop side `browserStops`, `closeBrowser`, the browser half of `meet`/`browse`, the
  `"helper-exited"` close, `killedText(…, "browser")` (`desktop-leases.ts:1050-1093,1386-1392`).
- **J3 (rewritten):** a fake hub emits `{event:"stop"}` during a `browser_type` of an owner turn →
  the turn ends `cancelled` exactly as a `session/cancel{turnId}` would (same `turn_end` reason, same
  update stream: assert by running the same scenario with Esc's notification and diffing the two
  update lists); a prompt queued during the turn comes back to its writer; no wake turn starts; the
  next prompt's first act on an already-allowed site runs with no ask. Cases: `stop` when the
  session's current turn made no browser call → nothing cancelled; `stop` after that turn ended →
  nothing cancelled. Red today (no `stop` event). Mutation: wire `stopTurn` to `cancel()` with no id
  → the successor/send-now case differs from Esc → red.

### R2-2. K2: one ask per form; card fields always ask on their own (owner; finding 2)

- **Password and one-time-code fields:** one ask per form. The key is `(tab, document nonce, form
  index)`; the first password / one-time-code field of a form asks, a person's allow-once adds the
  key, later password / one-time-code fields of that form do not ask (they remain acts: the site
  rule or auto-accept covers them). A login with password + 2FA code = 1 tap. The allowance lasts
  for the document (a new nonce after a navigation or reload asks again) and ends with `/clear` or
  the session. It does **not** end with the turn (revision 1's «this turn» bound is dropped: the
  owner kept per form).
- **Card fields** (`autocomplete` starting `cc-`, the `ac.startsWith("cc-")` branch of
  `isSensitiveField`, `packages/browser/src/classify.ts:205-212`): **every card field asks, every
  time**. They are never keyed, never added to a form's allowance, and never covered by one.
  The interpretation is «separately» = each card field on its own. If the owner meant one ask for
  the card's fields together, that is a one-line change. A card is therefore up to 3–4 taps
  (number, expiry, CVC, name), by the owner's choice.
- **Why a page-controlled form key cannot let a card ride on a password yes:** the decision «is this
  a card field» is taken on the target field's OWN facts before any key is looked up. A field
  classified as card skips the allowance lookup entirely, so no form index, no reshuffling and no
  added field can make it match one. The key only ever decides between «ask» and «already
  answered» for password / one-time-code fields. The nonce is not page-controlled: `page.js` is
  injected into the extension's isolated world (`apps/browser-extension/src/ops.js:119`, no `world`)
  and draws it there (`page.js:86-90`).
- **Residual (stated, not new):** every class comes from page-reported facts. A card number field
  with no `cc-*` autocomplete is not a card for the classifier, as today. A card field disguised as
  `type=password` without `cc-*` is a password, and can ride the form's yes. That is the same trust
  in page facts the classifier already has today. The ask's wording says what it covers: «Type into
  the password fields of this form on example.com?».
- K2 asks are `human: true`, `browserHard: "secret"`, options `[ALLOW_ONCE, DENY]` (R2-6).

### R2-3. The desktop knows no sites (owner (a)): the desktop page gate is removed

The owner: the desktop treats browsers like any other app and keeps only a never-list of APPS. The
page gate that reads which site a browser window shows goes. Risk accepted by the owner: a desktop
screenshot of a browser window showing a password-manager web page or a bank is no longer refused.

- **Delete** `packages/tools/src/desktop-page-gate.ts` (451 lines: `PageGate`, its steady/loading
  wait, `DesktopPageRefused`, the title stripping of browser windows) and
  `packages/tools/test/desktop-page-gate.test.ts`. Its non-site job, being «THE one way to the helper»
  with a compile-time op table (`OP_CLASS`, `:92-119`), moves to a small `desktop-helper-door.ts`
  that keeps `OP_CLASS` minus `page`, the trace wrapper (`desktop.ts:1004-1012`) and nothing else:
  `look`/`act`/`list` become plain calls.
- **Callers in `packages/tools/src/desktop.ts`** (each loses its page check, keeps its call):
  imports `:97-105`; option `neverCaptureOrigins` `:358-362`; `pagePatterns` `:997-1000`; `helper`
  `:1004-1012`; `pageTargetOf`/`pageTargetOfWindow` `:1014-1032`; settle before a picture `:1034+`,
  `:1074`; `smallShot` `:1435`, `:2538`; the live-view targets `:1503-1522,1577,1587,1591`; the
  window resolve with the page title `:1702-1713` (a browser window's title is shown like any app's);
  `neverPage` marking `:2754-2755`; `:2881`; the act-time check and its refusal `:3156-3164`; `tree`
  `:3424`; the never-count text `:3576` (now «desktop.neverCapture» only); `checkedShot` `:3618`,
  `:4114`; the typed-address refusal `:3757-3758` (`neverTypedAddress`, `TYPED_ADDRESS_MESSAGE`).
- **Elsewhere:** `packages/core/src/desktop-lease.ts:75` (`neverPage`) and `:375-387` (its rule-1
  refusal, `INTERNAL_PAGE_MESSAGE`); `packages/tools/src/desktop-window-view.ts:249-264`
  (`neverPages`); `packages/tools/src/desktop-wire.ts:71,395-420,517` (the `page` op and
  `DesktopPageResult`).
- **The native helper's `page` op** (`native/desktop-mac/…/Page.swift`, `native/desktop-win/src/tree.rs`,
  per the audit) has no caller left. It is removed in the same slice when the native build is part
  of the change review. Otherwise it is a dead op listed in `TODO.md` as
  `fix/desktop-helper-drop-page-op` (S, contained). The TS side never calls it again either way.
- **The site code moves to the browser:** `packages/core/src/never-capture-origins.ts`
  (`DEFAULT_NEVER_CAPTURE_ORIGINS` `:15`, `OriginPattern`, `originPatternsOf` `:102`, `neverOrigin`
  `:168`, the traffic helpers `:184-199`, `NEVER_PAGE_MESSAGE` `:374`) becomes browser-only and moves
  into `@tentacle/browser`. That package depends on no `@tentacle/*`, and the module is pure, so the
  move is clean. Its desktop-only parts (`pageVerdict`/`pagesVerdict` `:252-300`,
  `INTERNAL_PAGE_MESSAGE` `:310`, `TYPED_ADDRESS_MESSAGE` `:314`, `noAddressMessage` `:323`,
  `neverTypedAddress` `:345`, `NEVER_WINDOW_MESSAGE` `:385`) are deleted. This **replaces revision
  1's S9**: there is no desktop site code left to give its own `registrableDomain`, so the import
  `desktop-page-gate.ts:1` disappears with the file.
- **What the desktop keeps:** the app never-list, `desktop.neverCapture` (`packages/config/src/schema.ts:773-774`)
  on top of `DEFAULT_NEVER_CAPTURE` (`packages/config/src/defaults.ts:133+`: 1Password, Bitwarden,
  Keychain Access, …), unchanged.
- **Owner question Q-F (new, small).** With no sites, the desktop's only taint source is its own
  mark when it looks at a window it knows is a browser app (`desktop.ts:2959-2970`, the mark at
  `:2965`). Knowing that an app is a browser is app identity (like «terminal»), not a site. **Recommendation: keep
  the mark** (a desktop look at web content still gets the full confirm for terminal / launch /
  clipboard / chord). The alternative is to drop it, and with it the desktop's whole taint.
- Tests: a shot / tree / act of a Safari, Chrome, Firefox and Edge window showing
  `vault.bitwarden.com` is NOT refused (red today: refused by the page gate); a window of the
  Bitwarden APP is still refused (`desktop.neverCapture`); `OP_CLASS` still makes a new helper op fail
  to compile (the door's own test).

### R2-4. Config: `desktop.neverCaptureOrigins` deprecated, nothing moved; a new `browser.*` key (owner)

The owner: «deprechiamo semplicemente quel campo e facciamo l'altro. Non spostare nulla». This
**supersedes revision 1's S8 copying migration and its in-memory fallback**, and with them review
round 2 finding 3. No desktop key is read by the browser, ever.

- **New key `browser.neverCaptureOrigins`**: the plugin's PERSONAL sites, same shape and parse
  rules as today's desktop entry (`schema.ts:781`, the per-entry error `:1185-1203` moves with it).
  It is added ON TOP of the built-in password-vault defaults (the moved `DEFAULT_NEVER_CAPTURE_ORIGINS`,
  R2-3), which the person cannot remove, as today. `browser` stays in `FileConfigSchema` for it. D8
  retires only `autoApprove`. Read by: `serve.ts:792` / `worker.ts:508` (`createBrowserLink`),
  `browser-link.ts:44-52,101-105,211-216`, the tool (`browser.ts:224-228,364`), the hub hello
  (`browser-host.ts:213,574,748-750`). Key docs entry beside `key-docs.ts:1583`; `resolve.ts:1166`
  resolves it under `browser`.
- **`desktop.neverCaptureOrigins` is deprecated.** It is still accepted by the schema and never
  refuses a start, but its value is IGNORED: the desktop has no sites (R2-3), and the browser never
  reads it. One start-up notice per file / profile that sets it: «desktop.neverCaptureOrigins is
  deprecated and ignored: the desktop no longer reads sites. Sites for the browser plugin go in
  browser.neverCaptureOrigins (the password-vault sites are always in).» `config set
  desktop.neverCaptureOrigins` refuses with the same sentence. It is implemented in the same
  `unknown-keys.ts` table as the retired `browser.autoApprove` (D8), with a «deprecated» message
  class. Nothing is copied or moved.
- **Risk (owner-accepted, stated in the notice and the changelog):** a person's OWN site entries in
  the old key stop protecting anything until they add them to `browser.neverCaptureOrigins`. The
  built-in password-vault sites keep protecting the plugin with no action.
- Tests: a file with only the old key → start OK, the notice, the browser refuses only the defaults
  and not the old personal entries (red today: it refuses them), the desktop refuses no site; a file
  with the new key → the browser refuses those entries plus the defaults; `config set` of the old key
  refuses.

### R2-5. Q-D answered

Owner: «Ok va bene tenerlo». The per-site ask keeps three options: «Allow on <site> for this
session» / «Only this time» / «Deny». The owner's Q-B quote (revision 1) and this answer now live
in «Owner answers»; R1-5 is superseded by R2-1.

### R2-6. Review minors (round 2 finding 4), each re-read

- `human` on the wire: `packages/daemon/src/permission-map.ts:63` (not `:61`).
- `readAsks`: `packages/tools/src/browser.ts:869-900` (not `:837-884`). It is removed with K1
  (R2-1), so R1-2's parallel-ask sharing is implemented as a NEW per-(session, site set) map of the
  same shape, not by reusing `readAsks`.
- R1-4's downgrade wording was wrong about the laptop. On an older build, `serve`'s reload refuses
  the file and leaves it in place. The LAPTOP store, on its next write of that uid, moves the
  unreadable bytes aside first (`asideRaw`, `packages/daemon/src/session-log-store.ts:1058-1064`,
  «never overwritten silently»). The bytes are kept, but the file is moved, not left untouched.
- S4's files, completed (everything that reads `actions`): `core/src/capabilities.ts:13-24,99-100`;
  `daemon/src/hosted-session.ts:874` (`capsEqual`), `:890` (`hasDisabled`), `:5053` (the `auto`
  branch and its sweep `:5050-5060`); `daemon/src/mapping.ts:213-215` (`fromWireCapabilities`);
  `protocol/src/session.ts:2021-2029`; the TUI and phone files of the UI list.
- **The tool's ALLOW_ONCE carries `quick: true`** (and ALLOW_SITE does not: a quick answer is never
  lasting, `ask-choices.ts:425-431`). Without it, `answerableRule` (`hosted-session.ts:2367-2370`)
  finds no quick allow and answers nothing, neither `scope` nor auto-accept. The client rebuild
  would then mark the ask `human` (`permission-router.ts:262-266`), and the phone refuses to
  auto-answer it (`permission-sheet.ts:675-677`). The same holds for the hard asks' ALLOW_ONCE.
  Being quick does not let a rule answer them, because `human` is checked first. A unit test pins
  that the tool's option sets pass `validateAskChoices` (`ask-choices.ts:409`) with exactly one
  quick allow.

### R2-7. Slices after this revision

| Slice | What | Size | Blast |
|---|---|---|---|
| S0 | Journeys J1, J1w, J2 (with the phone client), J3 (R2-1) RED + the `scopeAllowed` wire pin | S | contained |
| S1 | Browser taint off; desktop-only store; `historyTaint` on `desktop_*` | M | load-bearing |
| S2 | One switch; per-site in the toolset; K2 (R2-2), K3; tool options with `quick` (R2-6) | L | load-bearing |
| S3 | Retire `browser.autoApprove` (notice) | S | cross-module |
| S4 | Protocol note; capabilities `actions` removed on the wire and on disk (files R2-6); TUI + phone | M | cross-module |
| S5 | «Ferma» = the turn stop (R2-1); the ⌃⌥⎋ browser stop and its forced asks removed from both sides | M | load-bearing |
| S6 | Remove the browser pause / watch through the helper (`BrowserPausePort` gone) | M | cross-module |
| S7 | Every browser an ordinary app for the desktop (R1-7) | M | load-bearing |
| S8 | `browser.neverCaptureOrigins` new key + `desktop.neverCaptureOrigins` deprecated (R2-4); the site module moves into `@tentacle/browser` | M | cross-module |
| S9 | Desktop page gate removed; helper door kept (R2-3) | M | load-bearing (the one way to the helper) |

Order: S0 → S1 → S2 → S3 → S4 → S5 → S6 → S7 → S9 → S8. S9 comes before S8 because S8's move of the
site module needs the desktop to have stopped importing it. The §7 edits of R1-8 still apply. The
debt list loses «the browser using `desktop.neverCaptureOrigins` and the desktop page gate importing
`registrableDomain`» in S8/S9. R1-8's «migration-only» line is DROPPED (there is no migration).

### R2-8. Owner question open

- **Q-F** (R2-3): keep the desktop's own taint mark when it looks at a browser app's window?
  Recommendation: keep.

## Plan review — round 3

VERDICT: REQUEST-CHANGES

*— claude-opus-5-5 (fresh context; SAME model as the planner and the round-1/2 reviewers — shared blind spots possible), 2026-12-22*

Scope: «Plan revision 2» against «Owner answers after plan review round 2» and «Plan review — round 2».
Code on `main` 3efd8b8c8 (= the branch's merge base, no `packages/`/`apps/` diff). Docs only, gate not run.

**Owner answers → revision 2**

| Owner answer | Revision 2 | Holds? |
|---|---|---|
| No K1; «Ferma» = the turn stop of Esc / ■ | R2-1: `HubEvent stop` → `cancel(turnId)`, the same call as Esc | yes, but finding 1 |
| K2 per form, cards apart | R2-2: password/OTP per form; EVERY card field asks every time | **no** (finding 2) |
| The desktop knows no sites, only the app never-list | R2-3: the page gate is deleted, the app list is kept | yes, but findings 3–4 |
| `desktop.neverCaptureOrigins` deprecated, nothing moved, a new browser key | R2-4 | yes |
| Q-D kept | R2-5 | yes |

**Round-2 findings:** 1 closed (K1 is gone, and the seam uses the turn id; the no-id path is not used).
2 is answered, but see finding 2. 3 is closed (no fallback, nothing is read across scopes). 4 is
closed: `permission-map.ts:63`, `browser.ts:869`, `asideRaw` `session-log-store.ts:1058-1064`,
`capsEqual :874` / `hasDisabled :890` / `:5053`, `mapping.ts:213-215`, `quick` (`ask-choices.ts:425-431`,
`answerableRule :2368-2369`, `permission-sheet.ts:675-677`) are all TRUE.

**Findings**

1. **(must) The stop does NOT guarantee «nothing until I write».** R2-1 says the stop «already
   guarantees» this owner rule, by `lastEndBad`. But `checkSchedules` ignores `lastEndBad` on
   purpose (`hosted-session.ts:5946-5960`: «a user's Esc on some turn must not silence a
   reminder»). So a scheduled job can start a model turn right after Esc or Ferma, and that turn
   can use the browser. This gap exists today for Esc. Ferma inherits it. Fix: state it, and ask
   the owner (a new Q-G) whether a person's stop should also hold the schedules until the next
   prompt, or whether reminders stay as they are. The cites are also swapped: `lastEndBad` is at
   `:1508-1512`, not `:4636-4643`, and `:4636-4643` is the `refusal` comment.
2. **(must, owner) K2's card rule is not the owner's.** The owner said: «one ask per FORM … card
   fields always ask separately, even inside the same form as a password». Q4 first said «one ask
   per form for password/card/one-time code». Read together, «separately» means apart from the
   password: the card fields of a form get their OWN per-form ask. R2-2 picks a different reading,
   «every card field asks, every time». That is 3–4 taps for each card, against the owner's goal
   of fewer taps. Fix: make the default one ask for a form's card fields, keyed apart (class `card`
   is never covered by a password/OTP yes and never covers one). Keep the per-field reading only
   if the owner chooses it.
3. **(must) The site module cannot move to `@tentacle/browser` as written.** `@tentacle/config`
   depends only on `core` and `exec` (`config/package.json:11-12`). But it imports
   `parseOriginPattern` (`schema.ts:11`, `resolve.ts:10`) and re-exports
   `DEFAULT_NEVER_CAPTURE_ORIGINS` (`defaults.ts:170`, `resolve.ts:36,144-147,552-558`). R2-3 moves
   both and does not list config. Pick one, and list its files:
   (a) the generic pattern parser stays in core (revision 1's standing), and only the browser's
   defaults and its decisions move; or
   (b) config takes a new dependency on `@tentacle/browser`.
   Also, `parseOriginPattern :71` and `addedOriginEntries :124` are in no list.
4. **(must) R2-3's deletion list misses page-gate code.**
   - `packages/tools/src/desktop-page-watch.ts` (135 lines, `PageWatch`, which checks the page of
     a picture that is already running): imported at `desktop.ts:110`, used at `:1527`.
   - `packages/cli/src/desktop-link.ts:118-122,235-237`: still passes `neverCaptureOrigins` to the
     desktop.
   - `protocol/src/desktop.ts:244` `"page-unknown"`, a wire enum value. Say whether it is kept,
     unemitted (safe for older peers), or removed (a breaking change: it then goes in the
     `protocol.d` note).
   Without these, S9 does not compile, or it leaves desktop site code behind.
5. **(should) A Ferma can be dropped silently.** A new extension's `{event:"stop"}` sent to an older
   host fails `HubEvent.safeParse` and is dropped with no sign (`browser-host.ts:441-442`; the
   daemon side is the same, `browser-link.ts:181-182`). A Ferma that matches no browsing session
   also does nothing visible. A stop that is silently lost is the worst silent drop. Fix: the host
   acks a `stop` (how many turns it cancelled), and the popup shows «stopped» or «not delivered»;
   add this to the failure modes and to the J3 cases.
6. **(nit)**
   - `browsing` is recorded «in the per-call wrapper where the taint mark is today». That wrapper
     exists only when `options.taint !== undefined` (`browser.ts:1753-1760`), and S1 removes the
     browser's taint. Make the wrapper unconditional.
   - J3's mutation (`cancel()` with no id) goes red only if J3 has a send-now (successor) case.
     Add that case explicitly.
   - The moved `NEVER_PAGE_MESSAGE` (`never-capture-origins.ts:374-375`) names
     `desktop.neverCaptureOrigins`. It must name the browser key.
   - The «Protocol impact» list still has `browserHard: "stopped"` and `autoAnswer: "browser.site"`.
     The `protocol.d` note must list revision 2's set: `actions` removed, `"auto"` removed,
     `"scope"`, `allow_site`/`"site"`, `human`, and the on-disk downgrade.

**Couplings left:** none new. Every coupling has its slice: the shared taint (S1); pause (S6); stop
(S5, now only the removal); `serve.ts:792,803-804` / `worker.ts:508,519-520` feeding desktop
config and pause into the browser (S6/S8); the page gate and `registrableDomain` (S9). The one open
item is Q-F, which is the desktop's own mark and the owner's call. Client-side auto-answer paths:
R1-3's table still holds; R2 changes no path, and K2/K3 stay `human`. Persisted capabilities (R1-4)
are unchanged and correct.

**Premise table (re-read on 3efd8b8c8)**

| Cite | Result |
|---|---|
| `remote-session.ts:2540-2545,2700-2706,2925-2929`, `remote-client.ts:4272-4279` | TRUE |
| `connection.ts:503-505,2114-2119`, `hosted-session.ts:6754-6767` | TRUE |
| `hosted-session.ts:4636-4643` (finishTurn), `:1508-1512` (lastEndBad) | swapped (finding 1) |
| «no wake after a cancelled turn» | FALSE for schedules (finding 1) |
| `link-schema.ts:224-232`, `browser-host.ts:286-288,441-448`, `browser.ts:1753-1760` | TRUE (nit 6) |
| `serve.ts:799,1100`, `worker.ts:516`, `session-host.ts:1317`, `tool.ts:228` `turnId` | TRUE |
| `classify.ts:205-212`, `ops.js:119`, `page.js:86-90` | TRUE |
| `desktop.ts` R2-3 lines, `desktop-lease.ts:75,375-387`, `desktop-window-view.ts:249-264`, `desktop-wire.ts:71,395,517`, `OP_CLASS :92` | TRUE (±2) |
| `never-capture-origins.ts:15,102,168,184-199,252-385` | TRUE |
| `schema.ts:773-774,781`, `defaults.ts:133` | TRUE |
| R2-3's list is complete | FALSE (findings 3, 4) |

**Attacks tried**

- Stop the wrong turn by using the no-id cancel → holds (the turn id is used; a stale id does
  nothing).
- Does the model act after a stop? Found finding 1 (schedules).
- Can a card ride on a password yes? Holds: the class is decided before the key is looked up. This
  attack led to finding 2, on the owner's reading.
- Does S9/S8 compile with the module moved? Found findings 3 and 4.
- Version skew between the extension and the host → found finding 5.
- A desktop→browser read left over? None outside the planned slices.

**Planner behaviour:** it applied the owner's stop, the never-list answer and Q-D faithfully, and
it re-cited the code. It added a K2 reading that costs taps, without asking the owner. It stated a
guarantee («nothing until I write») that it did not trace through every way a turn can start.
- **Q-G (stop vs scheduled runs), owner 2026-12-23: (b).** «intendevo stop immediato, naturalmente non deve inficiare gli schedule». A stop (Esc / ■ / the extension «Ferma») ends the current turn immediately; scheduled runs keep starting at their time (today's `checkSchedules` behaviour, `hosted-session.ts:5946-5960`, unchanged).
- **K2 cards (orchestrator, applying the owner-approved wording «la carta chiede sempre a parte»):** ONE ask for all card fields of a form (number, expiry, CVC together), separate from the password ask — not one ask per card field.

## Plan revision 3

*— claude-opus-5-5, 2026-12-23*

Applies the owner's Q-G (b) and the K2 card answer, and answers «Plan review — round 3». Code is
`main` 3efd8b8c8, the same as the merge base. Every citation below was re-read on it. **This
revision wins over the Implementation and revisions 1–2 wherever they differ.**

### R3-1. Stop vs scheduled runs: Q-G (b) (finding 1)

- **Owner:** «intendevo stop immediato, naturalmente non deve inficiare gli schedule». A stop (Esc,
  ■ or the extension's «Ferma») ends the CURRENT turn at once. It holds nothing afterwards.
- **What the stop does, traced through every way a turn can start (correcting R2-1's
  «guarantees»):**
  - The queued prompts of the stopped turn go back to their writer and are not run. This happens
    in `finishTurn` (`hosted-session.ts:5304`; `leftovers` → `returned`, `:5326-5333`). The comment
    at `:4636-4643` is `refusal`'s; R2-1 cited it by mistake.
  - Job-exit wakes are held until a turn ends normally: `lastEndBad` is declared at `:1508-1512`
    and set at `:5322` for `error`/`cancelled`. (R2-1 had these two cites swapped.)
  - **Scheduled runs are NOT held, by design, and stay so:** `checkSchedules`
    (`hosted-session.ts:5946-5960`) ignores `lastEndBad` on purpose («a user's Esc on some turn must
    not silence a reminder»). After a stop, a scheduled job still starts at its time, and that turn
    may use the browser like any turn. **This feat does not change `checkSchedules`.** Ferma gets
    exactly Esc's behaviour here.
  - A new prompt from the person starts a turn, as always.
- J3 gains a case: a schedule due right after a Ferma still fires (same as after Esc).

### R3-2. K2: one ask for a form's card fields, apart from the password ask (finding 2, owner)

This replaces R2-2's per-field card rule.
- **Two keyed classes per form, never mixing:**
  - `login`: `type=password` and `one-time-code`. One ask per form covers both (a login + 2FA = 1 tap).
  - `card`: `autocomplete` starting `cc-`. One ask per form covers that form's card fields (number,
    expiry, CVC, name = 1 tap).
- Key = `(tab, document nonce, form index, class)`. A `login` yes never covers a `card` field, and a
  `card` yes never covers a `login` field. A checkout form with a password and a card asks twice.
- **Why a page-controlled form key cannot let a card ride on a password yes:** the class is decided
  first, from the target field's own facts (`isSensitiveField`'s branches, `classify.ts:205-212`).
  It is then part of the key, so a card field can only ever match a `card` entry. Moving fields
  between forms, reshuffling the form index or adding a card field to an approved login form all
  produce a key whose `card` entry was never set, so they ask. The nonce is the extension's own,
  drawn in the isolated world (`ops.js:119`, `page.js:86-90`). A navigation or reload is a new key.
- **Residual (as today, from page-reported facts):** a card field disguised as `type=password`
  with no `cc-*` is classed `login`.
- **Wording:** «Type into the password fields of this form on example.com?» / «Type into the card
  fields of this form on example.com?».
- A field outside any form, or no `form` fact from an older extension: one ask per field.

### R3-3. Where the moved site module goes, so the build graph compiles (finding 3)

Facts:
- `@tentacle/config` depends only on `@tentacle/core` and `@tentacle/exec` (`packages/config/package.json:10-14`).
- Config imports `parseOriginPattern` from core (`schema.ts:11`, used `:1200`; `resolve.ts:10`, used `:552`).
- Config re-exports `DEFAULT_NEVER_CAPTURE_ORIGINS` (`defaults.ts:170`) and uses it in `resolve.ts:36`,
  `:564` (`mergeNeverCaptureOrigins`) and `key-docs.ts:39,1589`.
- `@tentacle/browser` depends on zod only (`packages/browser/package.json:9-11`).

**Choice: split the module, (a).**
- **The generic origin-pattern code stays in `@tentacle/core`**: `OriginPattern` (`never-capture-origins.ts:39`),
  `parseOriginPattern` (`:71`), `originPatternsOf` (`:102`), `addedOriginEntries` (`:124`). It is
  renamed `packages/core/src/origin-pattern.ts`. It is pure parsing with no list, no state and no
  decision. After S9 the desktop no longer uses it, so it is not shared between the two scopes. Its
  users are config (validation) and the browser.
- **The browser's parts move to `@tentacle/browser`** (new `packages/browser/src/never-origins.ts`):
  `DEFAULT_NEVER_CAPTURE_ORIGINS` (`:15`, renamed `BROWSER_NEVER_ORIGINS_DEFAULTS`), `neverOrigin`
  (`:168`), `neverTrafficUrl`/`trafficOriginOf` (`:184-199`), `NEVER_PAGE_MESSAGE` (`:374-375`).
  The browser package imports nothing from `@tentacle/*`, so these get a local copy of the pattern
  type and matcher (≈40 lines).
  - Alternative: give `@tentacle/browser` a dependency on core. Not chosen, because the package's
    standing rule is «depends on no `@tentacle/*`» (`classify.ts` header).
- **The desktop-only parts are deleted** (`:252-345,385`, R2-3).
- **Config resolves only the person's entries.** `browser.neverCaptureOrigins` is resolved as written
  (de-duplicated with `originKey`, `resolve.ts:550-555`). `mergeNeverCaptureOrigins` (`:557-570`)
  and the re-export `defaults.ts:165-170` go. The browser adds its defaults itself, as today: the
  tool at `browser.ts:360-364` and the hub at `browser-host.ts:574,748-750`.
- `key-docs.ts`: the new key's entry describes the built-in vault list in words (as `:1594` already
  does) and has no computed default. That removes config's last need for the list (`:39,1589`).
- `config list` shows the personal entries with source `file`/`default` (empty).
- Net effect: config keeps its two dependencies, browser keeps zero, and core loses all site lists.
- **`NEVER_PAGE_MESSAGE` names the browser key** (finding 6): «this site is never read, captured or
  controlled (password manager; browser.neverCaptureOrigins)».

### R3-4. Missing page-gate files (finding 4)

These are added to S9's deletion list:
- **`packages/tools/src/desktop-page-watch.ts`** (135 lines, `PageWatch`: re-checks the page of a
  running picture) and `packages/tools/test/desktop-page-watch.test.ts`. They are imported at
  `desktop.ts:110-111` and used at `:1527`. Also the reason plumbing around them in `desktop.ts`:
  - `:635` and `:681` (the «ended by its site» state);
  - `:1472-1481` (`never-page`/`page-unknown` kept-picture end);
  - `:1707-1708` (`page-unknown` view refusal);
  - `:2036` and `:2173` (`page-unknown-<cause>` notes).
- **`packages/cli/src/desktop-link.ts:118-122,235-237`**: the desktop link's `neverCaptureOrigins`
  input and its pass-through go. Its feeders go too: `serve.ts:825` and `worker.ts:545`
  (`neverCaptureOrigins: config.desktop.neverCaptureOrigins` into the desktop link).
  `serve.ts:792,804` and `worker.ts:509,521` switch to `config.browser.neverCaptureOrigins` (S8).
- **Protocol `page-unknown` and `pictureEnded`:**
  - `DESKTOP_VIEW_OPEN_REASONS`' `"page-unknown"` (`packages/protocol/src/desktop.ts:244-245`) is
    removed from the list. It is not a wire break: `DesktopViewOpenResult.reason` is an open string
    (`:250-256`, «newer daemons add more»). An older phone keeps its words for a value it will never
    receive.
  - The display field `pictureEnded` (`:175-180`, an open string with `.catch(undefined)`, set only
    by the page gate's site end) is removed. Its only values were `never-page`/`page-unknown`, and
    an older client strips or ignores an absent optional field. Not a break.
  - Neither needs a `PROTOCOL_VERSION` move. The `protocol.d` note names them as «removed, not
    breaking» so the orchestrator sees them.
  - Phone files that go with them: `apps/mobile/src/desktop-banner-plan.ts:94` (`siteEndedWords`)
    and `apps/mobile/src/desktop-lease-view.ts:164,204-206` (`SiteEnd`).

### R3-5. A Ferma is never silently lost (finding 5)

- **Ack path:**
  1. The extension sends `{event:"stop"}` to the hub.
  2. The hub forwards it to every connected daemon, as today (`browser-host.ts:286-288,441-448`).
  3. Each daemon replies with a new daemon→hub op `{op:"stop_report", cancelled: n}`. It is a
     `HubOp` answered by the hub itself, like `net list|get` (`browser-host.ts:649-650`).
  4. After every connected daemon has reported, or 1 s, the hub sends the extension
     `{event:"stop_result", cancelled, daemons, reported}` through `toExt` (`:289-296`).
  5. The background relays it to the popup (`background.js:58-70`).
- **Popup words:**
  - «Stopped (N turns)»;
  - «Nothing was running in Chrome»;
  - «Not delivered: update tentacle, or press Esc in the terminal». This shows when no
    `stop_result` arrives within 2 s (an older hub or no hub), or when `reported < daemons` (an
    older daemon).
- **Command shortcut:** the extension command has no popup, so it shows the same words as a Chrome
  notification (`chrome.notifications`, the permission added to `manifest.json`).
- **Failure modes added:**
  - An older hub drops the event (`HubEvent.safeParse` fails, `browser-host.ts:441-442`) → «not
    delivered».
  - An older daemon drops it (`browser-link.ts:181-182`) → counted as not reported → «not
    delivered».
  - No session was browsing → «nothing was running».
- **J3 cases:** each of the three words, with a fake hub/daemon pair that never reports.

### R3-6. Minors (finding 6)

- **The per-call wrapper becomes unconditional.** Today it exists only with a taint store
  (`browser.ts:1753-1760`, `options.taint === undefined ? tool : …`), and S1 removes the taint. S5
  wraps every browser tool unconditionally to record `browsing` (session → turn id). S1 leaves the
  wrapper in place, now empty, so S5 only fills it.
- **J3's mutation needs a send-now case.** J3 adds a scenario with a reserved send-now
  (`successor`) behind the running turn. Esc's `cancel(turnId)` stops only the turn, and the send-now
  then starts (`hosted-session.ts:6760-6763`). The mutation `cancel()` with no id also cancels the
  successor (`:6755-6759`), so J3 goes red.
- **The protocol list, rewritten for revisions 2–3** (supersedes «Protocol impact» above):

  | Change | Class |
  |---|---|
  | `SessionCapabilities.browser.actions` removed | breaking → `protocol.d/browser-asks-simplify.md` |
  | `set_capability browser` name `auto` removed | breaking → same note |
  | `autoAnswer: "scope"` (generic rule) | additive (open string) |
  | tool options `allow_site` (response `choice: "site"`) and `allow_once` with `quick: true` | additive (options are data) |
  | `human: true` on K2/K3 browser asks | existing field |
  | `browserHard`: `secret` / `payment` only | display, existing |
  | `DESKTOP_VIEW_OPEN_REASONS` `page-unknown` and `pictureEnded` removed | not breaking (open strings, optional display field) |
  | on-disk: a new capabilities entry is refused loudly by an older build, and the laptop sets that file aside (R1-4, R2-6) | stated in the note and the changelog |
  | browser link: `HubEvent stop`, `stop_result`, `HubOp stop_report`, `ElementFacts.page`/`.form` | additive, no `BROWSER_LINK_VERSION` bump |

  The Implementation's `browserHard: "stopped"` and `autoAnswer: "browser.site"` are struck.

### R3-7. Slices (unchanged order), deltas only

| Slice | Delta |
|---|---|
| S0 | J3 cases of R3-1, R3-5 and R3-6 |
| S1 | the wrapper stays, empty (R3-6) |
| S2 | K2's two keyed classes (R3-2) |
| S5 | the `browsing` wrapper; `stop_report` / `stop_result`; popup and notification words (R3-5) |
| S8 | the module split of R3-3: `core/origin-pattern.ts` and `browser/never-origins.ts`, the config files `resolve.ts`, `defaults.ts`, `key-docs.ts`, `schema.ts` |
| S9 | the R3-4 files; the protocol constant and the phone files |

S9 still comes before S8.

### R3-8. Owner question still open

- **Q-F**: keep the desktop's own taint mark when it looks at a browser app's window? The
  recommendation is still to keep it (R2-3).

## Plan review — round 4

VERDICT: REQUEST-CHANGES

*— claude-opus-5-5 (fresh context; SAME model as the planner and the round-1/2/3 reviewers — shared blind spots possible), 2026-12-23*

Scope: «Plan revision 3» against the owner answers (round 2 + Q-G + K2 cards) and «Plan review — round 3».
Code on `main` 3efd8b8c8 (= merge base, no `packages/`/`apps/` diff). Docs only, gate not run.

**Owner answers → plan**

| Owner answer | Where | Holds? |
|---|---|---|
| No K1; «Ferma» = the turn stop of Esc / ■ | R2-1, R3-1 | yes |
| Q-G (b): a stop never affects schedules | R3-1 (`checkSchedules` untouched, J3 case) | yes |
| K2 one ask per form, card fields one ask apart | R3-2 | yes, but finding 1 |
| Desktop knows no sites, only the app never-list | R2-3, R3-4 | yes, but finding 2 (nit) |
| `desktop.neverCaptureOrigins` deprecated, nothing moved, new browser key | R2-4, R3-3 | yes |
| Q-D kept | R2-5 | yes |

**Round-3 findings:** 1 closed (cites fixed: `lastEndBad` `:1508-1512`, set `:5322`, `leftovers` `:5326-5333`,
`checkSchedules` `:5946-5960`). 2 closed (owner's reading). 3 closed: split (a) compiles — config keeps
`core`/`exec` (`config/package.json:10-14`), browser keeps zod only, tools and cli already depend on
`@tentacle/browser`. 4 closed, minus the leftovers in finding 2. 5 closed (ack path, three words, J3
cases; `browser-host.ts:286-296,441-448,649-650`, `browser-link.ts:181-182` TRUE). 6 closed.

**Findings**

1. **(must) K2: a field that is both `type=password` and `cc-*` has no class.** CVC inputs are very
   often `<input type="password" autocomplete="cc-csc">`. R3-2 defines `login` by `type=password` and
   `card` by `cc-*`, with no precedence, and `isSensitiveField` (`classify.ts:205-212`) only ORs the
   two. If such a field is classed `login`, a «create account + pay» form's password yes covers the
   CVC — against «card fields always ask apart». Fix: `cc-*` wins (card first, then `one-time-code`
   / `type=password`), and a test: one form with a password field and a `type=password cc-csc` field
   asks twice, the login yes does not cover the CVC.
2. **(nit) S9's list still misses page-gate sites** (the compiler finds most, not the words):
   `protocol/src/updates.ts:546` (the second `pictureEnded`), `tools/src/desktop.ts:2035,2184,2419`
   (`endHeldPicture "never-page"`), `:4754-4759` (where `pictureEnded` is set), `:202,:3421`;
   phone `desktop-lease-view.ts:147,399,593,668-670`, `screens/DesktopLeaseBanner.tsx:27,213,220`;
   `config/src/key-docs.ts:1594` (old key's text: «AND in the desktop tools») and `:1647`
   (`desktop.wholePc`: «Still refused: … `neverCaptureOrigins`»). The `protocol.d` row for
   `pictureEnded` covers both schemas.
3. **(nit) R3-3 «a local copy of the pattern type and matcher».** Say explicitly that the browser
   package gets NO parser: every list is parsed by core's `originPatternsOf` (`browser-host.ts:574,748`,
   `browser.ts:362`) and only matched in `@tentacle/browser`. Two parsers would let config accept an
   entry the browser reads differently (looks protected, isn't).
4. **(nit) `chrome.notifications`** adds a permission with an install warning (`manifest.json:13`);
   a store-installed extension is disabled on update until re-accepted. Either state it in the
   changelog, or use `chrome.action.setBadgeText` / `setTitle` (no permission) for the command path.

**Couplings left:** none. Every debt item of AGENTS §7 has its slice: shared taint (S1), desktop
hotkey/helper stop (S5), pause/watch (S6), `browserLinked` refusal (S7, owner 22/12), desktop config
into the browser (S8), page gate + `registrableDomain` (S9). The origin-pattern parser in core is
generic, holds no list or state, and after S9 has no desktop user. Q-F is desktop-only.
**Client-side auto-answer paths:** R1-3's table holds; revision 3 adds none (both K2 classes and K3
stay `human: true`; a schedule after a stop asks like any turn). **Persisted capabilities:** R1-4
unchanged and correct. **Protocol note:** R3-6's table is complete for revisions 2–3 (plus nit 2).

**Premise table (re-read on 3efd8b8c8)**

| Cite | Result |
|---|---|
| `hosted-session.ts:1508-1512,5304,5322,5326-5333,5946-5960,6755-6763` | TRUE |
| `config/package.json:10-14`, `browser/package.json:9-11`, `schema.ts:11`, `resolve.ts:10,36,550-570`, `defaults.ts:165-170`, `key-docs.ts:39,1589,1594` | TRUE |
| `never-capture-origins.ts:39,71,102,124` | TRUE |
| `browser.ts:360-364`, `browser-host.ts:574,748-750` | TRUE |
| `desktop.ts:110-111,635,681,1472-1481,1527,1707-1708,2036,2173` | TRUE |
| `protocol/src/desktop.ts:175-180,244-245,250-256` | TRUE (second copy `updates.ts:546` not cited) |
| `desktop-banner-plan.ts:94`, `desktop-lease-view.ts:164,204-206` | TRUE (incomplete, nit 2) |
| `browser-host.ts:286-296,441-448,649-650`, `browser-link.ts:181-182`, `background.js:58-70` | TRUE |
| `classify.ts:205-212` | TRUE (no class precedence, finding 1) |

**Attacks tried**

- Does a stop now hold schedules, against Q-G (b)? Holds: `checkSchedules` untouched, J3 pins it.
- Can a card ride on a password yes? Found finding 1 (`type=password` + `cc-csc`).
- Does the module split compile and keep scopes apart? Holds (package deps checked); nit 3 on parsers.
- A Ferma lost to version skew or no session? Holds: all three paths end in visible words.
- Desktop site code left after S9? Found nit 2 (compile-caught, except docs text).
- Any desktop → browser read left? None.

**Planner behaviour:** applied every owner answer literally, fixed all round-3 cites, and asked
nothing it could decide itself. It again did not trace one edge of a rule it defined (the field that
is both classes).

## Plan revision 4

*— claude-opus-5-5, 2026-12-23*

Answers «Plan review — round 4» (one must, three nits). Code `main` 3efd8b8c8. Every cite below was
re-read. Where this revision and earlier text differ, this revision wins.

### R4-1. K2 class precedence: `cc-*` wins (finding 1)

**The bug.** Today `isSensitiveField` (`packages/browser/src/classify.ts:205-212`) only ORs three
tests, so a field can match more than one. Revision 3 split those tests into two classes, `login`
and `card`, but gave no precedence between them.

**The rule.** The class comes from ONE pure function, `secretClassOf(facts): "card" | "login" | null`,
in `classify.ts`, which replaces `isSensitiveField`. It reads `autocomplete` as tokens (split on
whitespace, lowercased) and checks in this order; the first match wins:

1. any token starts with `cc-` → **`card`**;
2. any token is `one-time-code` → **`login`**;
3. `type` is `password` (case-insensitive) → **`login`**;
4. otherwise → `null` (not a secret field: no K2).

**Precedence table** (every overlap, each one a row of the test):

| `type` | `autocomplete` | Class | Why |
|---|---|---|---|
| `password` | `cc-csc` (a CVC box) | **card** | rule 1 wins over rule 3: a login yes never covers it |
| `password` | `cc-number` | card | same |
| `text` / `tel` / none | `cc-number`, `cc-exp`, `cc-csc`, `cc-name`, … | card | rule 1 (today: sensitive by `cc-` too) |
| `text` | `section-pay cc-number`, `billing cc-csc` | **card** | tokens: today's `startsWith("cc-")` MISSES these valid forms (a section/billing prefix): a pre-existing hole, fixed here |
| `password` | `one-time-code` | login | rule 2 |
| `text` / `tel` / `number` | `one-time-code` | login | rule 2 |
| `password` | `new-password`, `current-password`, `current-password webauthn`, `off`, none | login | rule 3 |
| `text` | `new-password` / `current-password` (no `type=password`) | `null` | rule 4: a visible text box is not a secret field by its hint alone (as today: `:209` reads `type` only) |
| `password` | `cc-csc one-time-code` (nonsense, both) | card | rule 1 first: the stricter class |
| `text` | `username`, `email` | `null` | rule 4 |
| contenteditable (no `type`, no `autocomplete`) | — | `null` | rule 4 (as today) |

**How the classes are used.** `classifyAction` (`:295`) asks K2 iff `secretClassOf(facts) !== null`,
and the per-form key is `(tab, nonce, form index, class)` (R3-2). The class is computed first and
is part of the key, so a CVC that is `type=password` can only match a `card` entry.

**Tests (S2), red first:**
- `classify` table test: one assertion per row above. Red today on the `section-pay cc-number` row
  (today's code returns not-sensitive) and on every row that needs a class (there is no
  `secretClassOf` today).
- Tool test (fake hub): ONE form holding a `type=password autocomplete=current-password` field and a
  `type=password autocomplete=cc-csc` field.
  - Type into the password field → the login ask (yes).
  - Type into the CVC → a SECOND ask (card), not covered by the login yes.
  - Type into a `cc-number` field of the same form → no third ask (the card yes covers it).
  - The reverse order also asks twice (a card yes does not cover the password).
- Mutation: swap rules 1 and 3 → the CVC rides the login yes → red.

### R4-2. S9's list, completed with the remaining site words (nit 2)

These are added to S9:
- **`packages/protocol/src/updates.ts:546`**, the second `pictureEnded` (on the lease-state update),
  removed with the one at `protocol/src/desktop.ts:175-180`. The `protocol.d` row «`pictureEnded`
  removed, not breaking» covers both schemas.
- **`packages/tools/src/desktop.ts`**:
  - `:202` (the OD6 «helper could not say which page» doc and its option);
  - `:2035` (the `never-page` reason member);
  - `:2184` and `:2419` (`endHeldPicture(…, "never-page")` and the function itself);
  - `:3421` (the tree's before/after page check);
  - `:4754-4759` (where `pictureEnded` is set into the lease state).
- **Phone:**
  - `apps/mobile/src/desktop-lease-view.ts:147,164-165,201,203-206,399,593-597,668-670` (`SiteEnd`,
    `siteEndOf`, `siteEnded`);
  - `apps/mobile/src/screens/DesktopLeaseBanner.tsx:27,213,220` (`siteEndedWords`);
  - `apps/mobile/src/desktop-banner-plan.ts:94`.
- **Config key docs:**
  - `packages/config/src/key-docs.ts:1583-1594`: the old key's entry is rewritten to «deprecated and
    ignored» (R2-4). The new `browser.neverCaptureOrigins` entry says «the browser plugin only».
  - `:1647` (`desktop.wholePc`): drop «`neverCaptureOrigins`» from «Still refused». Drop «Still
    asked once per app: looking at a browser» as well, since S7 makes browsers ordinary apps.

### R4-3. One parser only (nit 3)

**`@tentacle/browser` gets NO origin-pattern parser.** Revision 3's «local copy of the pattern type
and matcher» is narrowed:
- Every list, the built-in defaults and the person's entries alike, is parsed ONLY by core's
  `originPatternsOf` / `parseOriginPattern` (`never-capture-origins.ts:71,102`, moving to
  `core/src/origin-pattern.ts`). It is called where it is called today:
  - the hub: `browser-host.ts:574,748`;
  - the tool: `browser.ts:362`, in `@tentacle/tools`, which already depends on core;
  - config's validation: `schema.ts:1200`.
- `@tentacle/browser` receives `OriginPattern[]` already parsed. It declares only the structural
  type `{ host, subdomains, port? }` (assignable from core's by shape, no import) and the matchers
  (`neverOrigin`, `neverTrafficUrl`, `trafficOriginOf`).

So config and the browser can never read an entry two ways (it «looks protected» and isn't). A test
pins that the moved defaults are fed through core's parser, and that every entry
`validateNeverCaptureOrigins` accepts is matched by `neverOrigin` for its own host.

### R4-4. No new extension permission (nit 4)

**`chrome.notifications` is dropped.** It would add a permission to `manifest.json:13`, with an
install warning, and Chrome disables a store-installed extension on update until the person accepts
it again.

The command path (the keyboard shortcut, which has no popup) uses `chrome.action.setBadgeText` and
`setTitle`, which need no permission:
- badge `■` with title «Stopped (N turns)»;
- `–` with «Nothing was running in Chrome»;
- `!` with «Not delivered: update tentacle, or press Esc in the terminal».

The badge clears after 5 s or when the popup opens, and the popup shows the same words. The
manifest gains only the `commands` entry, which needs no permission.

### R4-5. Slices: deltas only

| Slice | Delta |
|---|---|
| S2 | `secretClassOf` + its precedence table test and the CVC form test (R4-1) |
| S5 | badge/title instead of notifications (R4-4) |
| S8 | no parser in the browser package (R4-3) |
| S9 | the R4-2 files |

Order unchanged. Owner question still open: **Q-F** only.

## Plan review — round 5

VERDICT: APPROVE

*— claude-opus-5-5 (fresh context; SAME model as the planner and the round-1–4 reviewers — shared blind spots possible), 2026-12-23*

Scope: «Plan revision 4» against «Plan review — round 4» and the owner answers. Code `main` 3efd8b8c8
(= merge base, no `packages/`/`apps/` diff). Docs only, gate not run.

**Round-4 findings:** 1 (must) closed: `secretClassOf`, `cc-*` token first, the table covers every
overlap (incl. `type=password cc-csc`), the class is in the per-form key, the CVC form test and the
swap mutation. It also fixes a real hole: `startsWith("cc-")` (`classify.ts:210`) misses
`section-pay cc-number`. 2 closed (all R4-2 cites TRUE). 3 closed: one parser (core), browser has a
structural type and the matchers only. 4 closed: no new permission (`manifest.json:13` unchanged).

**Owner answers:** no K1, Ferma = turn stop, Q-G (b), K2 per form with cards apart, desktop with no
sites and only an app never-list, old key deprecated and nothing moved, Q-D kept: all unchanged and
followed. **Couplings left:** none (round-4 table still holds; R4-2's `wholePc` text change matches
D7's `ordinaryApp` change, `desktop-lease.ts:737`). **Auto-answer paths / persisted capabilities /
protocol note:** revision 4 adds none and changes none.

**Premise table (re-read on 3efd8b8c8):** `classify.ts:205-212,295,323` · `schema.ts:1200` ·
`never-capture-origins.ts:71,102` · `manifest.json:13` · `key-docs.ts:1583-1594,1647` ·
`updates.ts:546` · `tools/src/desktop.ts:202,2035,2184,2419,3421,4754-4759` ·
`core/desktop-lease.ts:737` — all TRUE.

**Nit (do it during Execution, not a new round):** `isSensitiveField` has a SECOND caller,
`tools/src/browser.ts:1543`, which hides a secret field's text in the ask title. Since it «replaces»
the function, S2 changes that call to `secretClassOf(facts) !== null` too, and adds one test: typing
into a `section-pay cc-number` field shows «N characters, not shown» (red today).

**Attacks tried**
- A CVC as `type=password` riding a login yes? Closed by rule 1 + the class in the key.
- Another caller of the replaced function? Found the nit (`browser.ts:1543`); typecheck catches it, the test pins it.
- Config and browser reading one entry two ways? Closed: one parser; R4-3's test.
- Dropping «asked once per app: looking at a browser» goes beyond the owner's rule? No: it is what D7 already does (Chrome = any app).
- A store update turned off by a new permission? Closed: only `commands`, badge/title.

**Planner behaviour:** closed every finding with cites that check out, traced the class edge this
time, and added no scope.

### S1 — browser taint off, the desktop's own store

- `core/src/turn-taint.ts`: `RiskClass` loses `confirm`/`consent`/`submit`; `core/src/permission.ts`
  `browserHardWords` loses `"taint"` (an old daemon's word now reads «a sensitive action»).
- `browser/src/classify.ts`: `taint`, `risks`, `actionRisks`, `RiskWord`, `TaintInput`, the
  `DELETE/SEND/PUBLISH/CONFIRM/CONSENT` partitions and `hardWhy: "taint"` removed.
- `tools/src/browser.ts`: the `taint` option, `markTaint`, `taintOf` removed; the per-call wrapper
  stays, unconditional and empty (R3-6, S5 fills it).
- `cli/src/browser-link.ts` `browserToolsetOf` loses its `taint` parameter; `serve.ts` / `worker.ts`
  hand `new TurnTaints()` to the desktop toolset only.
- **Drift (the plan contradicted the code — plan fixed here):** D3 said `historyTaint` should count
  `desktop_*` calls instead of `browser_*`. But `TurnTaints.view` unions `historyTaint` on EVERY
  decision, not only after a restart. Counting `desktop_*` tainted every live turn that made any
  desktop call, so a lent app's risky act became a full confirm (the whole-PC journey J2 went red:
  the launch in the consent turn asked). The old fallback counted `browser_*` only, which is exactly
  the browser→desktop bridge the owner rule removes, and it never covered a desktop look (a
  `desktop_*` call in the history cannot say it looked at a browser window). So the fallback is
  **removed**: `historyTaint` is gone and `view(session, turn)` reads the store only. Net effect
  against `main`: today's desktop behaviour minus the bridge (after a daemon restart a re-run turn
  no longer inherits a taint from a browser call it made before the restart).
- Tests: `core/test/turn-taint.test.ts` (fallback cases removed, `RiskClass` list), `core/test/browser-switches.test.ts`
  (`"taint"` → «a sensitive action»), `tools/test/turn-taint-journey.test.ts` rewritten desktop-only
  (the desktop's own mark → hard ask; a browser read never taints the desktop; a `browser_read` in a
  resumed turn's history does not either; no browser ask is hardened by a read),
  `daemon/test/desktop-whole-pc-journey.test.ts` J2 now taints by focusing a Chrome window (the
  desktop's own mark) instead of a browser read; the taint cases of `classify.test.ts` and
  `browser-person-pause.test.ts` removed with the code.
- Red shown: the two separate-scopes journey cases failed with the pre-S1 wiring (the browser handed
  the desktop's store, i.e. the plan's «bridge» mutation); the history case failed on the old
  `turn-taint.ts`; `browserHardWords("taint")` returned «after reading a web page».
- Docs: AGENTS §7 debt loses «the shared turn taint (and a desktop look … tainting it)»;
  `turn-taint.md` D4 carries the «superseded» note; the scopes audit rows #3/#4 are marked removed.
- Gate: `bun run typecheck` ok, `bun run lint` 0 issues, `bun run test` 30409 pass, 29 skip, 0 fail.

### S2 — one switch; per-site in the browser toolset; K2, K3

- `core/src/permission.ts`: `browserAuto`, `browserConfigAuto`, `browserAutoAnswers`,
  `browserConfigAnswers` removed; `autoApproves` no longer excludes `browser_action` (its hard set
  arrives `human`, refused by the first clause); `onceOnlyAsk` loses `browser_action` (the tool's
  options are the truth); `scopeAllowed?: true` (laptop-internal) and `choice: "site"` added;
  `BrowserAutoBy` = `"scope" | "autoAccept"`. `core/src/ask-choices.ts`: `"site"` is durable.
- `browser/src/classify.ts` rewritten: `siteKey`, `secretClassOf` (token-based, `cc-*` first — R4-1),
  `classifyAction` → `{act, hard?, secret?, sites, unsited, reasons}`; K3's shorter payment list.
  `link-schema.ts` `ElementFacts` gains `page`, `form`; the extension's probe (`page.js`) sends
  them (`form` = `<document nonce>.<form index>`).
- `tools/src/browser.ts`: the gate. Every act asks the broker (click, type, open, reopen, net
  start/stop); scroll/show/close do not. Options: `[allow_site, allow_once («Only this time»),
  deny]` for an act on sites not all allowed; `[allow_once, deny]` for hard, unsited (`""` page) or
  after-a-stop asks. Covered acts carry `scopeAllowed`. A `choice: "site"` yes records the sites;
  parallel asks on the same sites share one question. K2 keyed per (tab, form, class); its title
  «Type into the password|card fields of this form on …». `sessionCleared` / `sessionClosed` forget
  the session's sites and forms; `hosted-session.ts` calls them in `clear()` and on close, through
  `BrowserHostPort` (`cli/src/browser-status.ts` forwards them).
- `daemon/src/hosted-session.ts` `autoRule`: the browser config/AUTO branches → one generic rule,
  `grants === undefined && req.scopeAllowed && !req.human` → `"scope"`, after the WHO check; not
  gated on `answersAutoAccept` (the worker answers it too). `cli/src/wiring.ts`: the `autoApprove`
  limit no longer reaches the toolset (the key itself goes in S3).
- Round-5 nit fixed: the shown/hidden text uses `secretClassOf(facts) !== null`, so a
  `section-pay cc-number` field shows «16 characters, not shown» (test in `tools/test/browser-asks.test.ts`).
- **Interim, until S5/S6 (as planned):** an act after ⌃⌥⎋ / a person's stop is `human` with
  once/deny; `autoApproved` still labels the answer (`scope` / `autoAccept`) for the person-pause
  watch. On the worker the auto-accept answers client-side, so those acts are seen as a person's
  (not watched) until S6 removes the watch.
- **Drift:** (1) the `actions` capability and its TUI/phone row still exist (S4) but answer
  nothing; their tests keep only the row's drawing. (2) A browser ask WITHOUT tool options (a pod's
  raw ask) now gets the standard set of any tool ask (incl. «Allow for the rest of this session»,
  pod-side); the plan's «the tool's options are the truth» implies it, the old tests pinned
  once-only, updated. (3) AGENTS §7: besides the planned «today …» rewrite, the debt item «the
  browser's own `browser.auto` / `browser.autoApprove` answers» is struck here, since S2 removes
  those answers (the plan listed no slice for it). (4) The reopen of a closed own tab asks (the
  plan's D2 list includes it; the old test pinned «no ask»).
- Tests: new `browser/test/classify-asks.test.ts`, `core/test/browser-asks.test.ts`,
  `tools/test/browser-asks.test.ts`, the extension's probe test, a relay-policy R4 (a pod's raw
  `browser_action` accepted once, a `human` one held); journeys J1, J1w, J2 (+`/clear`, web
  principal, phone) flipped from `test.failing` to `test`. Old auto-approve tests deleted
  (`classify-auto-approve`, `daemon/browser-auto-approve`, `tools/browser-auto-approve`); ~25 files
  pinning the old rules updated (every act asks; the auto-accept or `scope` answers instead of
  `browser.auto` / config).
- Non-vacuity (each reverted): `autoApproves` excluding `browser_action` → J1, J1w, relay R4,
  ask-flash, W2/W4, pause journeys red; dropping `human` on hard asks → J1 red; not recording sites
  → J2 red; swapping `secretClassOf`'s rules → the K2 class test red; the `scope` rule off →
  browser-status single-broker, A2, W5, ask-flash D2, web-autoaccept W4 red.
- Gate: `bun run typecheck` ok, `bun run lint` 0 issues, `bun run test` 30434 pass, 29 skip, 0 fail.

### S3 — `browser.autoApprove` retired

- `config/src/schema.ts`: `browser` leaves `FileConfigSchema` (its only key was `autoApprove`;
  S8 brings the section back for `neverCaptureOrigins`); `resolve.ts`, `load.ts`, `key-docs.ts`,
  `profile-session.ts` and `cli/src/pod-model-switch.ts` (`KEPT_PROFILE_KEYS`) drop it; the
  generated config guide and the built-in skill lose the row (`docs:config`, `skills:gen`).
- `config/src/unknown-keys.ts`: `RETIRED_KEYS` (`browser.autoApprove`, root and under
  `profiles.<name>.`), `retiredKeyOf`, `retiredKeyText`; `IgnoredConfigKey.retired`. A retired
  section met as an unknown key is stripped whole; each retired key is reported with its reason,
  another key beside it as an ordinary unknown one, an empty `browser: {}` silently.
  `ignoredKeyNotices` prints one line per retired key: «`browser.autoApprove` was removed:
  /auto-accept now covers the browser (its value is ignored)».
- `config/src/config-edit.ts`: `config set` of a retired key (or its section) refuses with that
  sentence, also in a file that still has it; `config unset` of it is allowed.
- Tests: `config/test/browser-auto-approve-retired.test.ts` (new, red first: 6 of 8 failed on the
  pre-S3 code); `config/test/browser-auto-approve.test.ts` deleted; `key-docs.test.ts` CLI-default
  list. Non-vacuity: the early `retiredKeyOf` check in `planConfigEdit` removed → the «file that
  still has it» case red.
- Drift: none from D8. (`PROFILE_KEY_SCOPE.browser` and `KEPT_PROFILE_KEYS` were not in the plan's
  file list; they only typed the removed field.)
- Gate: typecheck ok, lint 0 issues; `bun run test` 30439 pass, 29 skip, 1 fail (the stale
  generated skill block, fixed by `bun run skills:gen`; that file then passes).

### S4 — `actions` off the wire and the disk; TUI + phone; protocol note

- `protocol.d/browser-asks-simplify.md` (R3-6's table: `actions` removed, `set_capability browser
  auto` → `InvalidParams`, `autoAnswer "scope"`, `allow_site` / `"site"`, `human` on K2/K3, the
  on-disk downgrade, `ElementFacts.page/.form`). `changelog.d/browser-asks-simplify.changed.md`.
  `PROTOCOL_VERSION` untouched; `schema/protocol.json` regenerated (`schema:export`) so the branch's
  drift test stays green (the merge's `protocol:bump` regenerates it again).
- Core/protocol/daemon: `BrowserSwitches` = `{secrets}`; `applyBrowserOp` accepts only `clear`
  (`auto` → `CapabilityRefusal` → `InvalidParams`); `SessionCapabilitiesSchema.browser` loses
  `actions` (an old value is stripped on parse); `mapping.ts` `fromWireCapabilities`;
  `hosted-session.ts` `capsEqual`, `hasDisabled`, the AUTO sweep removed.
- TUI: `/browser` loses the «Act without asking» row, `auto`/`ask` subcommands and «▲ AUTO»; the
  ask menu's switch row and its chain (`ask-menu.ts`, `permission-reply.ts`, `keys/effects.ts`,
  `keys/execute.ts`, `keys/layer-dialog.ts`, `App.tsx`, `capability-toggles.ts` notice); the hard
  caption is «always asks: <words> — auto-accept never answers it»; the Shift+Tab help names the
  browser («covers the browser too, except payment, password / card fields and after you stop the
  browser»). `client` `tabSubtitle(tab)`: a handed-over tab no longer says «acting asks first».
- Phone: `browserAutoSwitch`, the Browser page and Session info rows, the strip's «Browser acts
  alone», `BrowserSwitchLink` / `browserAuto` (sheet, controller, `PermissionSheet.tsx`) removed;
  `askSwitchRow` = the generic auto-accept row, or for a hard browser ask the caption
  «Browser · always asks: <words> — auto-accept never answers it» (testID `perm-browser-hard`).
- R1-4 tests (`daemon/test/session-capabilities-log.test.ts`): an old log entry with
  `actions: "auto"` loads and keeps no `actions`; a new entry is refused by the older reader (the
  pre-S4 schema as a fixture) — that case was red with the old schema restored. The load case stays
  green either way: `fromWireCapabilities` drops the field too (two layers).
- **Drift:** (1) the TUI/phone test updates were delegated to a sub-agent (test files only, its
  report checked against the gate); `sheet-head-render.test.ts` and `app-tidy-structure` (an
  unused `browserOffered` import in `App.tsx`, removed) were beyond the planned list. (2)
  `mockup-kit` regenerated (`kit-data.json`: the TUI help line).
- Non-vacuity: an `auto` branch put back in `applyBrowserOp` → the core «`auto` is refused» and
  the daemon A1 (`InvalidParams`) red; reverted.
- Gate: `bun run typecheck` ok, `bun run lint` 0 issues, `bun run test` 30431 pass, 29 skip, 0 fail.

## Review — S0-S4

VERDICT: REQUEST-CHANGES (una sola correzione, un test; il resto regge)

*— claude-opus-5-5 (contesto nuovo; STESSO modello dell'executor e dei revisori del piano: i punti
ciechi condivisi possono sopravvivere a entrambi i passaggi), 2026-12-23*

Ambito: `main..f725a1941` (S0–S4), contro Implementation + R1–R4 e le risposte del proprietario.
S5–S9 non sono ancora costruiti e qui non si giudicano.

**Gate (rilanciato da me):** `bun run check` exit 0: typecheck ok, `biome check` 3931 file e 0
problemi, `bun test --parallel` **30431 pass, 29 skip, 0 fail** (30460 test, 2090 file). Il diff
non aggiunge skip (nessun nuovo `skip`/`skipIf`). Albero pulito, nessun trailer nei 5 commit.

**Findings**
1. **(must) La regola WHO della nuova regola `scope` non ha un test che fallisca se la si toglie.**
   `packages/daemon/src/hosted-session.ts:2408`: `grants === undefined && req.scopeAllowed …`.
   Mutazione M1 (tolto `grants === undefined`): J2 «web-principal turn» resta verde, e restano verdi
   anche `web-autoaccept`, `web-grant-auto-accept-journey`, `web-grants`, `ask-flash` e
   `cli/browser-status` (52 pass, 0 fail). Il motivo: il caso J2 usa un grant NON flaggato, che esce
   già nel ciclo dei grant (`:2398`) prima di arrivare alla clausola. L'unico caso che decide quel
   termine è un turno web con grant **flaggato** (auto-accept web) e auto-accept della sessione OFF.
   Senza il termine, il «sì per il sito» di una persona risponderebbe all'atto di un principal web
   (P1). Correzione: un caso di J2 con grant flaggato, auto-accept OFF, sito già consentito →
   l'atto arriva a una persona. Va mostrato rosso con M1.
2. (nota, provvisorio dichiarato) Sul worker l'auto-accept risponde lato client (TUI), quindi la
   risposta non porta `autoApproved`: `gate` lo conta come `by: "person"` (`tools/src/browser.ts`,
   ramo `response.autoApproved`). Un atto auto-accettato non viene sorvegliato dalla pausa della
   persona, e chiama `port.answered` (innocuo: un atto non fermato non ha uno stop per l'atto). È la
   deriva dichiarata in S2, e S6 la chiude. Non va spedito senza S6, o senza una decisione del
   proprietario se Q-A cambia.
3. (nit) Documentazione rimasta vecchia: `packages/protocol/src/session.ts:2508` dice ancora «`auto`
   (actions) or `clear` (secrets)»; in `packages/core/src/permission.ts:75-76` la frase è spezzata
   («…is NEVER answered by auto-accept, / A `browser_action` … IS answered»).
4. (nota per S8) `retiredKeyOf` tratta la sezione `browser` come composta solo da chiavi ritirate
   (`config/src/unknown-keys.ts:55-60`). Quando S8 rimette `browser.neverCaptureOrigins`,
   `config set browser` e lo strip della sezione intera vanno rivisti.
5. (nota) J3 non esiste: le sue interfacce arrivano con S5 (deriva dichiarata in S0). La revisione
   di S5 deve verificare che sia rossa su questo ramo prima di S5.

**Journey rossi su `main`** (sorgenti di `main` con i test del ramo, poi albero ripristinato
identico, `git status` vuoto): J1 rosso; J2 ×3 rosso (sito, `/clear`, principal web); J2 phone
rosso; J1w rosso (5 dialoghi, non 2). Il pin passa, come previsto (fissa una precondizione).
Sempre su `main` sono rossi anche `tools/browser-asks` (tutti i casi), `core/browser-asks` 2/5,
`browser/classify-asks` (import mancante) e `config/browser-auto-approve-retired` 7/9.

**Mutazioni** (ognuna ripristinata, albero byte-identico):

| Mutazione | Risultato |
|---|---|
| M1 WHO tolta dalla regola `scope` | **sopravvive** → finding 1 |
| M2 classe K2 fuori dalla chiave | `tools/browser-asks` 2 fail |
| M3 K3 senza `human` | J1 1 fail, J1w fail |
| M4 `autoApproves` accetta `desktop_action` | `core/browser-asks` 1 fail |
| M5 `clear()` non inoltra `sessionCleared` | J2 `/clear` fail |
| M6 il sì K2 non registrato | tools 2 fail, journey 2 fail |
| M7 `scopeAllowed` emesso sul wire | pin fail |
| M10 domanda per sito non condivisa | tools 1 fail |
| M11 chiave ritirata trattata come sconosciuta | config 7 fail |
| M12 `site` non durevole nel validatore | core 1 fail, tools 1 fail |
| M13 `type=password` prima di `cc-*` (CVC) | classify 4 fail, tools 1 fail |

**Premesse** (riaperte su questo ramo; tutte VERE):
- P2: `resolve_permission` non è in `web-allowlist.ts`.
- P3: `permission-router.ts:305` scarta un update con `autoAnswer`.
- P5: `clear()` → `sessionCleared` (`hosted-session.ts:6657`).
- Fiducia nel wire: `toPermissionRequest` (`permission-router.ts:244-269`) non produce né
  `scopeAllowed` né opzioni, e il `human` del wire viene letto.
- `optionFor` (`:217-233`): una risposta senza id va al quick allow, mai per ordine, e un `choice`
  senza id non seleziona nulla.
- Map in uscita, campo per campo (`daemon/permission-map.ts:85-91`).
- `oneshot-session.ts` non contiene alcun riferimento al browser.

**Attacchi tentati**
- *Auto-risposte lato client:* TUI e phone (`autoApproves` sulla richiesta ricostruita, quick
  allow), ACP (`acp.ts:355-366` → `{allowed, once}` → `optionFor` → `allow_once`, mai
  `allow_site`), relay (solo pod, quick allow), `-p` (nessun browser). Su tutti i percorsi `human`
  viene rispettato e nessuno può registrare un sito. **Nulla trovato.**
- *Voce:* non risponde mai a una domanda (`voice-controller.ts:337` la legge e basta;
  voice-conversation Q4 «No voice approval»). Per Q-D quindi «Solo questa volta» serve al tocco,
  non alla voce. Nessun difetto.
- *CVC su un sì al login, campo carta aggiunto a un form approvato, indice del form rimescolato:*
  la classe viene decisa per prima e fa parte della chiave (M2 e M13 rossi). Il nonce resta nel
  mondo isolato. **Chiuso.**
- *Ponte browser→desktop:* nel browser non resta alcun `taint`, `browserToolsetOf` non ha più il
  parametro, `historyTaint` è rimosso. `desktop_action` resta escluso (M4). **Chiuso.**
- *Domanda condivisa tra principal:* se un atto web aspetta il sì di un atto del proprietario,
  ripete il ciclo e arriva come `scopeAllowed`, ma la regola WHO lo manda a una persona. È corretto,
  ma proprio questo ramo non è testato (finding 1).
- *Config vecchia:* traccia reale (`loadConfig` su un `config.jsonc` con la chiave nella root e in
  un profilo): avvio ok, `browser` assente, due notice «`…browser.autoApprove` was removed:
  /auto-accept now covers the browser (its value is ignored)».
- *Su disco:* `actions` vecchio rimosso al parse, sia dallo schema sia da `fromWireCapabilities`;
  la voce nuova è rifiutata dal lettore vecchio (test R1-4). La nota `protocol.d` copre wire, disco
  e link; `PROTOCOL_VERSION` non toccato; `protocol.json` rigenerato (lo richiede il drift test; il
  merge lo rigenera).

**Cosa regge:** broker unico (la regola `scope` sta in `autoRule`, nessun secondo requester),
l'interruttore unico (non-hard sì, `desktop_action` mai), la domanda per sito (sito / una volta /
no, condivisa, dimenticata da `/clear` e alla chiusura), K2 per form e classe con `cc-*` che
vince, K3 con la lista corta, nessuna taint del browser, config ritirata con notice, capability
tolte da wire e disco.

**Comportamento dell'executor:** ha dichiarato ogni deriva con il motivo (`historyTaint` rimosso,
J3 rimandato, le opzioni di un ask grezzo da pod, il provvisorio della sorveglianza sul worker) e
le mutazioni dichiarate reggono quando le rilancio. Ha mancato un solo punto: la mutazione del WHO,
che il proprio J2 non distingue.

## Execution — after Review S0-S4

*— claude-opus-5-5, 2026-12-23*

### Review fix (finding 1, nits 3-4)

- Finding 1: `daemon/test/browser-asks-journey.test.ts` J2 gains «a web turn whose grant FOLLOWS
  auto-accept, auto-accept OFF: the allowed site still asks a person» (`rig` takes an optional
  `webGrantAutoAccept`; grant `g1` flagged; the owner's turn allows shop.example; the web turn's
  click reaches a person, no `autoAnswer` at all, nothing acted). Red with M1 (`grants === undefined`
  removed from `hosted-session.ts` `autoRule`): 6 pass, 1 fail — this case; reverted: 7 pass.
- Nit 3: `protocol/src/session.ts` `SetCapabilityParams` comment says `clear` only;
  `core/src/permission.ts` the broken sentence (`,` → `.`).
- Note 4, carried into S8: `retiredKeyOf` treats the whole `browser` section as retired
  (`config/src/unknown-keys.ts:55-60`: an unknown `browser` key strips the section, `config set
  browser` refuses). S8 re-adds `browser.neverCaptureOrigins`, so it must make the retired check
  per key (only `browser.autoApprove`), keep `config set browser.neverCaptureOrigins` working, and
  test a file holding both keys (the retired one reported, the new one kept).

### S5 — «Ferma» = the turn stop of Esc / ■; the ⌃⌥⎋ browser stop removed from both sides

**Plan fix (a step contradicted the code; fixed here before the code, R2-1's design kept):**
R2-1 has the toolset remember «the turn id of its latest browser call» from `ToolContext.turnId`
and call `host.get(uid)?.cancel(turnId)`. But `ToolContext.turnId` is the AGENT's id, minted per
`runMessages` (`agent/src/agent.ts:1915`), not `HostedSession`'s turn id, so `cancel` never
matched (J3 showed `stop()` = 0). Fixed: the toolset keeps `browsing: session → agent turn id`
only while that agent turn runs (`turnFinished` from the agent's `onTurnFinished`, wired in
`cli/src/wiring.ts` beside the desktop's, each toolset on its own), and `stopTurn(uid)` is
`HostedSession.cancelCurrent()` = `cancel(activeTurnId)` — Esc's own call with the running turn's
own id (a reserved send-now still starts). «A session whose current turn never touched the
browser is not stopped» and «a turn already over is not touched» hold (J3 cases).

- J3 written RED first (`daemon/test/browser-stop-journey.test.ts`, 6 cases: Ferma vs Esc stream
  diff while typing; the queued prompt is not run, as after Esc; the next prompt's act on the
  allowed site is the scope's, no ask; a reserved send-now still starts; a due schedule still
  fires (Q-G (b)); no browser call in the current turn → 0; the browsing turn already ended → 0):
  6/6 red (`set.stop` missing). Also red first: `cli/test/browser-host.test.ts` «Ferma» describe
  (5 cases, `wireBrowserStop` missing), `apps/browser-extension/test/{stop,ops,manifest}.test.ts`
  (3 fail), `tools/test/browser-desktop-stop-apart.test.ts` (4/4: ⌃⌥⎋ / the helper's end no
  longer cut, re-ask or revoke the browser).
- `browser/link-schema.ts`: `HubEvent stop`, `HubOp stop_report {cancelled}` (+ `SessionHubOp`),
  `StopResult` (hub → extension).
- `cli/src/browser-host.ts`: the extension's `stop` → broadcast to the connected daemons, count
  their `stop_report`s (once each, for the round they were told of), then `stop_result` to the
  extension when all reported or after `stopWaitMs` (1 s); no daemon → at once. `stop_report`
  outside a round is answered and ignored.
- `cli/src/browser-link.ts`: `wireBrowserStop(link, toolset)` (on `stop`: `toolset.stop()` →
  `stop_report`); `browserToolsetOf(…, stopTurn)`. `serve.ts` / `worker.ts`: late-bound
  `hostRef` → `cancelCurrent()`, `wireBrowserStop`. `daemon/hosted-session.ts`: `cancel` returns
  whether it stopped something; `cancelCurrent()`.
- `tools/src/browser.ts`: the per-call wrapper is unconditional (`browsingCall`, R3-6) and
  records the agent turn; `stop()`, `turnFinished()`; removed `stoppable`, `opens`, `waits`,
  `waitsFor`, `waitTitle`, `readAsks`, `calls`/`uncut`/`BrowserCall`/`sentOp` use, the
  `withdraw` cut, `stoppedBy`/`answered`/`askedAgainReason`, `READS`.
- `tools/src/desktop-leases.ts`: `browserStops`, `closeBrowser`, `browserStop`, `answered`, the
  browser half of `meet` and `kill`, the helper-exit close and the port's `onKill` /
  `stoppedBy` / `answered` / `killedText` removed; `browserPort()` takes no `os`.
- Extension: `src/stop.js` (pure: `stopWords`, `createStopper`, 2 s wait), `ops.stop()` (a type in
  flight sends no more keys, says `stopped by the person (Ferma)`), popup «■ Stop tentacle» +
  words, `commands.stop-turn` (Alt+Shift+Period) with badge/title words (R4-4, no permission
  added), manifest 0.5.1 → 0.6.0; `cli/src/browser-extension-assets.ts` embeds `stop.js`.
- Tests updated: `cli/test/desktop-link.test.ts` (the helper's end cuts and asks nothing; the
  wake still starts it), `daemon/test/browser-pause-journey.test.ts` (old ⌃⌥⎋ J3 removed),
  `tools/test/browser-kill-switch.test.ts` deleted (→ J3 and `browser-desktop-stop-apart`),
  `browser-person-pause`, `never-capture-origins-journey` (`browserPort()`).
  New: `cli/test/browser-tools-wiring.test.ts` (the agent turn's end reaches the browser toolset
  with no desktop).
- **Drift:** (1) the plan fix above. (2) R3-1's «the queued prompts of the stopped turn go back to
  their writer»: on both Esc and «Ferma» the entry stays in `queued.entries` and is not run by
  itself (it is returned at the next turn); J3 asserts that Ferma's queue equals Esc's and that no
  turn starts. (3) Kept until S6, because they are the pause: `browse(sessionId)` (now only the
  helper wake, it learns no turn and feeds no stop), `isRevoked` in the gate (a person's pause stop
  in the turn), `PERSON_STOPPED_REASON`. (4) `browser.ts`' `send(ctx, op)` keeps its `ctx`
  parameter (callers unchanged).
- Non-vacuity: `cancelCurrent` → `cancel()` with no id → J3 send-now red; the hub's
  `stopDone()` on the first report → the two-daemon case red; `wiring.ts` without
  `options.browser?.turnFinished` → the wiring test red. All reverted.
- AGENTS §7: the «browser stop fed by the desktop hotkey and the helper ending, `meet()`» debt
  struck. Scopes audit rows 1 and 10 marked removed. `protocol.d` note: the link additions (not
  a break). `changelog.d/browser-asks-simplify.added.md`.

### S6 — the browser's pause and watch through the desktop helper removed

- Red first, shown against the S5 source (the four `src` trees put back with a path-limited
  `git stash push -m s6-src-red`, applied by SHA and dropped): `tools/test/browser-no-pause.test.ts`
  (a stopped desktop pause handed as `pause` holds no browser act and is never read) and
  `cli/test/desktop-link.test.ts` «a helper that offers pause and watch: no `watch` op, and no
  browser port» — 2 fail on S5, green on S6. That revert is the slice's non-vacuity run.
- `tools/src/browser.ts`: the `pause` option, `act`'s wait, `pausesBefore`, `unpaused`,
  `inputSent`, `watched`, the gate's `isRevoked` / `PERSON_STOPPED_REASON` and its `{by}` (now
  `{ok}`), the close's `NOT_AN_ACT` ask (closing never asks; its description says so), the
  wrapper's `browse` call. `tools/src/browser-pause.ts` deleted.
- `tools/src/desktop-leases.ts`: `BrowserPausePort`, `browserPort()`, `watch()` / `unwatch()`,
  `browse()`, the `watch` and `wake` options, `DesktopWatch`, `WATCH_TTL_MS`, `watchable`, the
  short-lives / `unheard` / `told` machinery (it existed for the browser's wake and watch), the
  `watch` field of the one-shot records. `helperBack()` stays (the link calls it), now empty.
  `tools/src/desktop.ts`: `browserPause()`. `cli/src/desktop-link.ts`: the `watch` input, the
  store's `watch` / `wake`. `cli/src/browser-link.ts`, `serve.ts`, `worker.ts`: no pause handed
  to the browser toolset (`browserToolsetOf(link, launch, neverCaptureOrigins, stopTurn)`).
- `core/src/permission.ts`: `PermissionResponse.autoApproved` and `BrowserAutoBy` removed;
  `daemon/src/hosted-session.ts`: `withAutoBy`, `PendingAsk.autoBy` and its `settle` argument
  (they only labelled the answer for the watch). Laptop-internal: no wire change.
- Tests: deleted `tools/test/browser-pause.test.ts`, `browser-person-pause.test.ts`,
  `daemon/test/browser-pause-journey.test.ts`, the browser-watch describe of
  `tools/test/desktop-pause.test.ts`, the «helper is gone» describe of `cli/test/desktop-link.test.ts`
  (it tested the browser's wake and asks); rewritten `cli/test/never-capture-origins-journey`
  (the vault opens under a click: redacted result, refused re-observe, no pause) and
  `tools/test/browser-desktop-stop-apart` (no port).
- **Drift:** (1) `daemon/test/desktop-view-journey.test.ts` «a person's pause and an open view live
  side by side» deleted: its pause came only from a browser watch window. The desktop-only form of
  that property (a pause from a desktop one-shot beside an open view) is not re-tested here —
  debt for the desktop's own tests. (2) The helper still offers `controls.watch` and the
  `watch` / `unwatch` ops (Swift side and `desktop` helper protocol): unused by the daemon now,
  left in place (the helper is not part of this feat). (3) `changelog.d/browser-person-pause.added.md`
  removed: that feature was never released, and it no longer exists. (4) The worker interim of S2
  (auto-accepted acts counted `by: "person"`, not watched) is gone with the watch itself.
- AGENTS §7: «browser pauses/watch through the desktop helper» struck. Scopes audit rows 2 and 8
  marked removed.

### S7 — every browser an ordinary app for the desktop (D7, R1-7)

*— claude-opus-5-5, 2026-12-23*

- Red first: `core/test/desktop-browser-ordinary.test.ts` (8 cases: type/keys/mouse/focus in a live
  lease, with and without the old `browserTools` flag; a look with no lease; a granted app under
  auto-accept; the whole-PC consent and `autoAllowApps`; a browser launch). Each compares a Chrome,
  Safari, Firefox and Edge window with the same situation on Notes. 8 fail on S6 (`refuse: use the
  browser tools…`), 8 pass after. Non-vacuity: `window?.browser !== true` put back in `ordinaryApp`
  → this file + `tools/test/desktop-whole-pc-tools.test.ts` 6 fail, green on revert.
- `core/src/desktop-lease.ts`: rule 1b, rule 5, `BROWSER_ACT_OPS`, `BROWSER_REFUSAL`, `pageAsk`,
  `DesktopAction.browserTools` / `.browserApp` and `ordinaryApp`'s browser exclusions removed; header
  and comments say a browser window is an ordinary app's. Kept: rule 1 (never-capture, `neverPage`,
  internal page), `window.browser` (page gate until S9; the desktop's own taint mark, Q-F kept).
- `tools/src/desktop.ts`: the `browserLinked` option, `browserToolsNow` / `browserToolsReach`, the
  `browserTools` flag on acts, the `browserApp` flag on launch; `desktop_do`'s refusal is terminals
  and editors only; `desktop_type`'s description and `DESKTOP_AUTO_ON` name no browser rule.
  `tools/src/desktop-wire.ts`: `isExtensionBrowserApp` and its lists (no caller left).
  `cli/src/browser-link.ts` `browserLinked`, and its passing in `serve.ts`, `worker.ts`,
  `desktop-link.ts` (with the now-unused `probeHub` imports) removed.
- Texts: `core/ask-choices.ts` `DESKTOP_WHOLE_PC_LIMITS` «terminals always ask»;
  `apps/mobile/src/desktop-lease-view.ts:254` «Terminals ask»; `config/key-docs.ts`
  `desktop.wholePc` drops «Still asked once per app: looking at a browser» (R4-2; its
  `neverCaptureOrigins` part is S8/S9's).
- Tests rewritten to the new rule: `core/test/desktop-lease`, `desktop-whole-pc`, `desktop-app-asks`
  (browser rows = ordinary rows), `tools/test/desktop` (shot/act on any browser like any app, lease
  covers the next act; panels), `desktop-whole-pc-tools`, `desktop-page-gate` (a browser's window
  is lent under the consent; its page is still checked around each look/act),
  `cli/test/desktop-app-identity` (a browser by identity has its page checked and is lent once),
  `daemon/test/desktop-whole-pc-journey` (Chrome lent by the consent; the terminal is now the
  window that still asks; J2's taint after a Chrome look still brings the full confirm back),
  mobile/TUI limits text. Deleted: `cli/test/browser-link.test.ts` (`browserLinked` only), the
  `isExtensionBrowserApp` test.
- **Drift:** (1) `agent/src/tool-groups-hint.ts` was not in the plan: its desktop line said «the
  desktop tools may only look at a browser window», false after D7. The desktop line now names no
  browser rule; the browser line says «Act on web pages with these.» (test 6 rewritten).
  (2) `core/never-capture-origins.ts` `noAddressMessage` lost its `browserTools` argument (it
  pointed the desktop's refusal at the browser tools, fed by `browserLinked`): the desktop's words
  no longer name the browser tools. The function itself goes with the page gate in S9.
  (3) `changelog.d/desktop-browser-routing.security.md` (unreleased) described the refusal removed
  here; it now says only what ships from that task (the desktop group turning the browser group
  on). New `changelog.d/browser-asks-simplify.removed.md`.
- **Seen, not in the plan (owner question):** `core/capabilities.ts:139` / `hosted-session.ts:4986`
  (fix/desktop-browser-routing Q2): turning the `desktop` group on turns the `browser` group on. It
  is a cross-scope coupling (§7) not listed in the scopes audit; left as is.
  `docs/guide/configuration.md:278` still says «use the browser tools» about the page gate: S9.
- AGENTS §7: «the desktop refusing acts when the plugin is linked» struck. Scopes audit rows 5 and
  9 marked removed.

### S9 — the desktop knows no sites (R2-3, R3-4, R4-2)

*— claude-opus-5-5, 2026-12-23*

- **Red first:** new `tools/test/desktop-no-sites.test.ts` (Chrome/Safari/Firefox/Edge showing a
  Bitwarden vault: listed with their title, shot, read, typed into; no `page` op ever called; the
  Bitwarden app still refused by `desktop.neverCapture`) failed 4/5 on the S7 code (the page gate
  refused the listing); new `tools/test/desktop-helper-door.test.ts` failed (module missing).
- **Code:** new `tools/src/desktop-helper-door.ts`: `OP_CLASS` (list/look/act/plain, no `page`)
  and `createHelperDoor(call)` — the one way `desktop.ts` reaches the helper. Deleted
  `tools/src/desktop-page-gate.ts`, `desktop-page-watch.ts` (+ their tests). `desktop.ts`: every
  page step removed (`pagePatterns`, `pageTargetOf*`, `pageInTime`, `checkedListView`,
  `raised`, `onPage`, `pictureEnds`, `pageWatch`, `endHeldPicture`, the stream/view-open page
  checks, `DesktopPageRefused`, the typed-address refusal, the options `neverCaptureOrigins` /
  `pageStartMs` / `elapsed`); `targetOf` = window → refusal → decision → away → gate.
  `desktop-wire.ts`: `page` op, `DesktopPageRequest`/`Result` gone. `core/desktop-lease.ts`:
  `neverPage` gone, rule 1 checks app names only. `core/never-capture-origins.ts`: `pageVerdict`,
  `UNNAMED_PAGE`, `INTERNAL_PAGE_MESSAGE`, `TYPED_ADDRESS_MESSAGE`, `noAddressMessage`,
  `neverTypedAddress`, `NEVER_WINDOW_MESSAGE` and the internal-page helpers gone. cli
  `serve`/`worker`/`desktop-link` no longer hand sites to the desktop. Protocol:
  `DesktopLeaseView.pictureEnded` and the view-open reason `"page-unknown"` removed (not breaking:
  note in `protocol.d/`). Mobile: `SiteEnd`/`siteEndOf`/`SITE_ENDED_NOTE`, `siteEndedWords`,
  `siteNever`/`siteUnknown` copy removed.
- **Kept (Q-F):** the desktop's own taint mark on a browser window (`isBrowserWindow`,
  `window.browser` in `asWindow`): a look at a browser still brings the full confirm back.
- **Tests:** fakes lost their `page` branches and page clocks; deleted tests that only pinned the
  page gate (`desktop-kept-picture-site`, `desktop-page-gate`, `desktop-page-watch`, the vault
  journey in `daemon/desktop-view-journey`, the desktop half of `never-capture-origins-journey`,
  AB7 in `desktop-actions`, the browser case of `desktop-do`, «pressed while the page is checked»
  in `desktop-kill-switch`, the helper-contract `page` test, `pictureEnded` in
  `protocol/desktop-lease-fields`, the site rows of the mobile banner/journey). `cli/desktop-page-hosts`
  now pins that the desktop reads any site. `cli/desktop-mac-helper-offer` now expects `["page"]`
  as the one op the Mac helper has and this build never sends (TODO
  `fix/desktop-helper-drop-page-op`: the native helpers keep the dead op; the native build is not
  part of this review).
- **Non-vacuity:** mutation in the door — strip the title of every Chrome/Safari/Firefox/Edge
  window in `windows()` — `desktop-no-sites` 4 fail / 1 pass; reverted → 7/7 green (with the door
  test).
- **Narrow run:** `bun test --parallel packages/tools packages/cli packages/core packages/daemon
  apps/mobile packages/protocol packages/client` → 20735 pass, 0 fail.
- **Drift:** (1) the door keeps the strip of an UNIDENTIFIED window's title (that is the app
  rule, not a site rule). (2) `desktop-wire.ts` gained a runtime `DESKTOP_ACTOR_OPS` list so
  `DesktopHelperOp` is derived from `[...READ, ...ACTOR]` and `OP_CLASS` is checked exhaustive.
  (3) `PersonViewWindow.browser` removed (only the page check read it). (4) the daemon view rig
  lost its `address` param (only the vault journey used it). (5) `docs/guide/configuration.md`
  «Desktop control» rewritten: the desktop knows no sites; the sites key is the browser's (its
  rename is S8). The generated key table (`desktop.neverCaptureOrigins` «in Chrome or on screen»)
  follows key-docs in S8.
- AGENTS §7: «the desktop page gate importing `registrableDomain`» struck. Scopes audit row 6
  removed. Changelog: `browser-asks-simplify.removed.md` says the desktop no longer refuses sites
  (owner-accepted risk, R2-3).

### S8 — `browser.neverCaptureOrigins`; the site module split (R2-4, R3-3, R4-3, review note 4)

*— claude-opus-5-5, 2026-12-23*

- **Red first:** `config/test/browser-never-origins-key.test.ts` (12 cases: old key only → start
  OK, the owner's notice, `browser.neverCaptureOrigins` empty; an invalid old entry no longer
  refuses; root + profile stripped; `config set` of the old key refuses with the sentence; the new
  key resolved as written, de-duplicated, no vault list in config, source file/default, per
  profile; an invalid new entry names the new key; a file with `browser.autoApprove` AND the new key
  keeps the new one and reports the retired one; `config set browser.neverCaptureOrigins` works
  beside the retired key; key docs) — all 12 cases of the first run failed on the S9 code (the
  key-docs case was later tightened to the new wording). `core/test/origin-pattern.test.ts` and
  `browser/test/never-origins.test.ts` (one parser: the built-in list goes through core's
  `originPatternsOf`, every entry config accepts is matched for its own host, the package has no
  parser and no `@tentacle/*` dependency, `NEVER_PAGE_MESSAGE` names the browser key; core exports
  no site list) — red: modules missing.
- **Code:** `core/src/never-capture-origins.ts` → `core/src/origin-pattern.ts` (`git mv`):
  `OriginPattern`, `parseOriginPattern`, `originPatternsOf`, `addedOriginEntries(texts, known = [])`.
  New `browser/src/never-origins.ts`: `BROWSER_NEVER_ORIGINS_DEFAULTS`, structural
  `NeverOriginPattern`, `neverOrigin`, `neverTrafficUrl`, `trafficOriginOf`, `NEVER_PAGE_MESSAGE`
  («… (password manager; browser.neverCaptureOrigins)»). Config: `browser` section back in the
  schema with `neverCaptureOrigins` (per-entry error moved to it), profile merge,
  `PROFILE_KEY_SCOPE.browser = "process"`; `ResolvedConfig`/`TentacleConfig.browser`
  (`BrowserConfig`, the person's entries only, `sources.browserNeverCaptureOrigins`);
  `mergeNeverCaptureOrigins` and the `defaults.ts` re-export gone. `unknown-keys.ts`:
  `RETIRED_KEYS` per KEY with a `deprecated` class (`desktop.neverCaptureOrigins`, the owner's
  sentence); `retiredKeyOf` per key, the whole-section branch (`retiredSection`) removed (note 4).
  cli: `serve`/`worker` pass `config.browser.neverCaptureOrigins`; `browser-link` drops the
  browser's defaults from the hello with `addedOriginEntries(own, BROWSER_NEVER_ORIGINS_DEFAULTS)`;
  `browser-host` and `tools/browser.ts` import the matchers from `@tentacle/browser` and parse with
  core. Key docs: `browser` + `browser.neverCaptureOrigins` («The browser plugin only», default
  `[]`); `desktop.wholePc` «Still refused» drops `neverCaptureOrigins`.
- **Non-vacuity:** (1) `serve`/`worker` hand `[]` to the browser link → `cli/desktop-page-hosts`
  2 fail (both hosts); (2) the `desktop` entry removed from `RETIRED_KEYS` → 3 fail. Reverted →
  green.
- **Narrow run:** `bun test --parallel packages/config packages/core packages/browser packages/cli
  packages/tools` → 10779 pass, 0 fail (after the two S3 assertions below).
- **Drift:** (1) the old key is REMOVED from the schema and handled by the retired-keys table
  (stripped, the notice, `config set` refuses) instead of «still accepted by the schema»: the same
  behaviour for the person (never refuses a start, value ignored), one mechanism with D8, and the
  key-docs/schema parity test (T1) forbids documenting a key the schema lacks — so the
  «deprecated and ignored» words live in the notice, the refusal and the new key's docs, not in an
  entry of their own. (2) `addedOriginEntries` takes the known list as an argument (core holds no
  list). (3) `browser.neverCaptureOrigins` has `default: () => []` (config's own default is empty;
  the vault list is described in words). (4) S3's test now sees `browser: {}` kept after the strip
  (per-key retirement). (5) `changelog.d/never-capture-origins.security.md` (unreleased) described
  the desktop half and the old key; rewritten to the browser-only rule. New
  `changelog.d/browser-asks-simplify.deprecated.md` states the owner-accepted risk.
- AGENTS §7: «the browser using `desktop.neverCaptureOrigins`» struck. Scopes audit row 7 removed.
  `docs/guide/configuration.md` (+ the generated table) and the builtin skill regenerated.
- **Gate after S5–S9 (S8 last):** `bun run check` exit 0 — typecheck (root + mobile + relay +
  apps-host) clean, `biome check .` clean (3932 files), `bun test --parallel` 30163 pass, 28 skip,
  0 fail, 30191 tests in 2091 files (136 s). Not pushed.

## Review — fix + S5-S9

VERDICT: REQUEST-CHANGES (manca un test sul collegamento reale di «Ferma»; il resto regge)

*— claude-opus-5-5 (contesto nuovo; STESSO modello dell'executor e dei revisori precedenti: i punti
ciechi condivisi possono sopravvivere a entrambi i passaggi), 2026-12-23*

Ambito: `3bed18f7b..b0284215f` (la correzione della Review S0-S4 e S5–S9), contro il piano (R1–R4)
e le risposte del proprietario.

**Gate (rilanciato da me):** `bun run check` exit 0: typecheck ok (root, mobile, relay,
apps-host), `biome check` 3932 file e 0 problemi, `bun test --parallel` **30163 pass, 28 skip,
0 fail** (30191 test, 2091 file, 107 s). I numeri coincidono con quelli di Execution. Albero
pulito, nessun trailer nei commit del ramo.

**Findings**
1. **(must) Nel runtime reale nessun test vede il collegamento di «Ferma» a `cancelCurrent`.**
   `cli/src/worker.ts:516` e `cli/src/serve.ts:799` passano `stopTurn` come
   `(uid) => hostRef.current?.get(uid)?.cancelCurrent() === true`. Ho provato due mutazioni,
   ciascuna con `(_uid) => false`: worker, `packages/cli` + J3 → 5679 pass, 0 fail; serve,
   `packages/cli` → 5673 pass, 0 fail. J3 costruisce il toolset a mano e il test del hub usa
   un daemon finto, quindi su worker e `serve` il pulsante potrebbe non fermare nulla e il gate
   resterebbe verde. Correzione: un caso J3 sul percorso reale. J1w
   (`cli/test/browser-asks-worker-journey.test.tsx`) ha già tutto: worker vero, hub vero,
   estensione finta. Serve un caso in cui l'estensione manda `stop` mentre il modello digita: il
   turno finisce `cancelled` e arriva `stop_result {cancelled: 1}`. Va mostrato rosso con la
   mutazione qui sopra. Per `serve` basta lo stesso caso, oppure un test della sua costruzione.
2. (should) **L'elenco del debito in AGENTS §7 non è completo.** S7 ha trovato un accoppiamento
   tra gli ambiti e lo ha lasciato com'è: con il gruppo `desktop` acceso si accende anche il gruppo
   `browser` (`core/src/capabilities.ts:139`, Q2 di fix/desktop-browser-routing). Così il desktop
   «sblocca» il browser, che §7 vieta. Oggi però compare solo in Execution e non nell'elenco di
   AGENTS né nella tabella di `desktop-browser-scopes.md`. Va aggiunto all'elenco (non barrato),
   oppure deciso dal proprietario.
3. (nit) Restano commenti che descrivono un ambito attraverso l'altro (la voce «tests and docs»
   del debito): `tools/src/desktop-wire.ts:1085` («page checked by the desktop's own page gate»,
   rimosso in S9); `tools/src/desktop-leases.ts:336-337` (`known` = «the turn that used the
   browser last»), `:412` («does no browser call run?») e `:998` («A browser act's watch»);
   `cli/src/desktop-link.ts:156` («the SAME instance the browser toolset got»: dopo S1 il browser
   non ha più taint). In AGENTS §7 c'è ancora «`docs/eval/browser-asks-simplify.md`», ma il doc
   ora sta in `docs/feat/`. L'intestazione del doc dice ancora «Q-F open», mentre S7/S9 la danno
   come mantenuta.
4. (nit) I comandi nativi `watch`/`unwatch` dell'helper (deriva 2 di S6) non hanno più chiamanti
   e non hanno una voce in TODO, a differenza di `page` (`fix/desktop-helper-drop-page-op`).
5. (nota) **Uso dal vivo** (§10): non è registrato. «Ferma» dal popup e da Alt+Shift+Period su un
   Chrome vero, con un turno che digita, non è alla portata dell'agente. Il task resta in
   `execution` finché il proprietario non lo prova.

**J3 rosso prima di S5:** il test di HEAD, eseguito su `ba0d43981` (un worktree temporaneo, poi
rimosso), dà 0 pass e 6 fail (`set.stop` mancante, come dichiarato). Ora J1, J1w, J2 (×4, con il
caso del grant flaggato), J2 phone e J3 (×6) sono verdi nel gate.

**Mutazioni** (ognuna ripristinata; `git status` vuoto alla fine):

| Mutazione | Risultato |
|---|---|
| M1 WHO tolta da `autoRule` (`hosted-session.ts:2382`) | J2 «grant FOLLOWS» rosso (6/1): la correzione della Review S0-S4 regge |
| `browsingCall` non registra il turno | J3 3 fail |
| `turnFinished` non fa nulla | J3 «no browser call» rosso |
| il hub ignora `stop` dell'estensione | `browser-host` 4 fail |
| `stopTurn` del worker → `false` | **sopravvive** → finding 1 |
| `stopTurn` di `serve` → `false` | **sopravvive** → finding 1 |

Le mutazioni dichiarate da S6, S7, S8 e S9 NON le ho rilanciate: ho solo controllato che
il codice citato esista come descritto.

**Premesse** (rilette su questo ramo):
- `ToolContext.turnId` è l'id del turno dell'agente (`agent.ts:1915`), non quello di
  `HostedSession`: la correzione del piano in S5 è VERA, e serviva.
- I sotto-agenti non ricevono i tool del browser (`subagent.ts:557-560`): l'id di sessione casuale
  del figlio non può sfuggire a «Ferma». VERO.
- `stop` arriva al hub solo dal lato estensione (`browser-host.ts:496`). Un daemon può mandare solo
  `stop_report`, contato una volta e solo per il suo round (`:334-341`). Una pagina non può
  falsificarlo: `page.js:1098` manda solo `kind: "dialog"`. VERO.
- Nessun import tra i due ambiti in nessuna direzione: grep di `desktop` nei sorgenti
  browser/estensione e di `@tentacle/browser` / `./browser` nei moduli desktop → vuoto. VERO.
- Il desktop non conosce siti: nessun `registrableDomain`, `neverCaptureOrigins` o `page` nei
  moduli desktop; `serve`/`worker` passano `config.browser.neverCaptureOrigins` solo al browser.
  VERO.
- Un solo parser: `parseOriginPattern`/`originPatternsOf` in `core/origin-pattern.ts`. Il
  pacchetto browser fa solo il match, e le sue liste predefinite passano dal parser di core
  (`browser-host.ts:637,811`, `tools/browser.ts:371`). VERO.

**Attacchi tentati**
- *«Ferma» su un turno usato dal browser in un sotto-agente:* esclusi i tool. **Nulla.**
- *Una pagina o un daemon che preme «Ferma» per un altro:* no (vedi premesse). **Nulla.**
- *«Ferma» dopo la fine del turno di browsing, o su un turno che non ha toccato il browser:* 0
  (J3, mutazione su `turnFinished` rossa). **Chiuso.**
- *Il send-now riservato e la schedule:* partono come dopo Esc (J3; `cancel(activeTurnId)`, non
  `cancel()`). **Chiuso.**
- *L'hotkey ⌃⌥⎋ o la fine dell'helper che toccano il browser:* `kill()` in `desktop-leases.ts`
  non ha più la metà browser, e `browser-desktop-stop-apart` passa senza porta. **Nulla.**
- *Il collegamento reale del pulsante:* **trovato** (finding 1).
- *La vecchia chiave dei siti che si «sposta»:* `browser.neverCaptureOrigins` letto solo dalla sua
  chiave; quella vecchia è tolta con il notice e `config set` rifiuta; un file con
  `browser.autoApprove` + la chiave nuova la tiene (nota 4 della Review S0-S4 chiusa). **Nulla.**
- *`protocol.d`:* una nota sola, copre wire, disco, link e la rimozione desktop non breaking;
  `PROTOCOL_VERSION` non toccato. **Ok.**

**Cosa regge:** «Ferma» = `cancel(activeTurnId)` di Esc: subito, nulla parte da solo, la schedule
non cambia. Lo stop ⌃⌥⎋ del browser e le sue domande forzate sono spariti da entrambi i lati, e
così pausa e watch del browser via helper. Ogni browser è un'app qualsiasi per il desktop, la page
gate non c'è più e il desktop non conosce siti (resta solo il suo taint, Q-F). C'è
`browser.neverCaptureOrigins`, e la vecchia chiave è deprecata senza spostare nulla. Il parser è
uno solo, in core. Gli elementi barrati nel debito di AGENTS §7 sono veri.

**Comportamento dell'executor:** ha corretto il piano prima del codice quando non tornava con il
codice (`turnId` di S5), ha dichiarato ogni deriva e mostrato i rossi. Ha visto da solo
l'accoppiamento dei gruppi, ma lo ha lasciato solo in Execution. Gli è sfuggito di nuovo un ramo
di collegamento non coperto: questa volta la colla `serve`/`worker`, che i suoi test di slice
aggirano.

## Execution — after Review fix + S5-S9

*— claude-opus-5-5, 2026-12-23*

**Finding 1 (must) — «Ferma» on the real hosts.** `cli/test/browser-asks-worker-journey.test.tsx`
gains J3 on both real hosts (the worker via `startWorkerRuntime`, `serve` via `startDaemon` over
its real WebSocket, as `fixtures/desktop-page-host.ts` does), with the REAL hub and the fake
extension: the model's `browser_type` is held in «Chrome»; the extension sends `{event: "stop"}`;
the extension hears `stop_result {cancelled: 1, daemons: 1, reported: 1}`, the turn's one
`turn_end` is `cancelled`, and nothing acted after the held typing. Red with the reviewer's
mutation, `stopTurn` → `(_uid) => false`: `worker.ts` → the worker case fails (`"cancelled": 0`),
the serve case stays green; `serve.ts` → the serve case fails, the worker's stays green. Reverted →
3/3 green. Seen on the way: a browser op that never returns delays the end of the cancelled turn
until it does (the cancel does not abandon an in-flight tool call). That is the same cancel Esc
uses, and a real extension answers in milliseconds, so the test lets «Chrome» finish its
keystrokes after the stop. It is not changed here.

**Finding 2 — the group coupling, OWNER QUESTION Q-CAP.** `core/src/capabilities.ts:139` (Q2 of
fix/desktop-browser-routing): turning the `desktop` group ON in a session with a browser port turns
the `browser` group ON in the same state change. The desktop thus «unlocks» the browser, which §7
forbids. Behaviour NOT changed. Added to the AGENTS §7 known-debt list (not struck) and as row 13
of `docs/feat/desktop-browser-scopes.md`. **Question for the owner (the orchestrator asks):** keep
it (enabling the desktop also offers the browser tools), or remove it (each group is switched on
by itself; a small change in `capabilities.ts` + its tests)? Recommendation: remove it, because
it is the last item that couples the two scopes.

**Finding 3 — nits.** Comments: `tools/src/desktop-wire.ts` (browsers: a desktop window of one
marks the desktop taint, Q-F, and is otherwise an app; no page gate), `tools/src/desktop-leases.ts`
(`known` is always `""` since S5, the turn a stop ends comes from `using`; `idle` no longer
mentions a browser call; the kill's pause list no longer says «a browser act's watch»),
`cli/src/desktop-link.ts` (the taint store is the desktop's; the browser has none). AGENTS §7
pointer → `docs/feat/browser-asks-simplify.md`. Doc header: «Q-F kept per the recommendation;
owner question Q-CAP open».

**Finding 4 — `watch`/`unwatch`.** No native helper ever implemented them: `rg '"(watch|unwatch)"'
native/` is empty, and `mac-helper-facts.json` (the Mac helper's own op list, pinned by
`HelperFactsTests.swift`) never had them; `desktop-mac-helper-offer` listed them as «what today's
Mac helper does not have». So there is no native code to remove. What remained was the TS side,
removed here (small, contained in `@tentacle/tools`): the two ops from `DESKTOP_ACTOR_OPS`,
`DesktopWatchRequest`/`DesktopUnwatchRequest`, their `OP_CLASS` entries in the door, the probe's
`controls.watch` and the offer's `watch` (strip schema: a helper that still reports it is ignored,
not refused). Tests: the `controls.watch` case of `desktop-wire.test.ts` deleted;
`desktop-mac-helper-offer` now pins that the Mac helper has every op this build sends (`[]`), so
an op re-added without a helper goes red; the fake helper's pointer counting (test-only) reads its
own `pointer` flag on `MacOffer` instead of the product's `watch`; the daemon view rig's stale
`watch` port removed. No TODO item.

**Finding 5 — why the gate went from 30431 to 30163 passing tests.** Totals: S4 gate 30460 tests
(30431 pass, 29 skip) → S8 gate 30191 (30163 pass, 28 skip) = −269 tests, −268 pass, −1 skip.
Measured per file with the junit reporter, on every test file the range touched, at `f725a1941`
(S4) and on this tree: −270 = the −269 of the range, plus the one `controls.watch` case removed
above (not in the S8 gate). Each removal is tied to a removed feature:

| Removed feature (slice) | Files (tests before → after) | Δ |
|---|---|---|
| The browser stop through the desktop hotkey / helper end (S5) | `tools/browser-kill-switch` 117→0 (deleted) | −117 |
| The browser's pause and watch through the desktop helper (S6) | `tools/browser-person-pause` 35→0, `tools/browser-pause` 6→0, `daemon/browser-pause-journey` 4→0 (deleted); `tools/desktop-pause` −9 (its browser-pause cases); `cli/desktop-link` −6 (the `browserPause()` wiring) | −60 |
| The desktop page gate and page watch: the desktop knows no sites (S9) | `tools/desktop-kept-picture-site` 45→0, `tools/desktop-page-gate` 27→0, `tools/desktop-page-watch` 7→0 (deleted); `tools/desktop` −30 (the never-capture-origins describe, the Space vault test, page cases); `tools/desktop-pause-before-act` −4 (a parametrized page-clock case); mobile `desktop-kept-picture-journey` −8 and `desktop-banner-plan` −1 (`SiteEnd`); `core/desktop-lease` −4 (`neverPage`); `cli/never-capture-origins-journey` −3 (its desktop half); `cli/desktop-helper-contract` −2 (the `page` op; one of them an opt-in skip, hence 29→28 skips); `daemon/desktop-view-journey` −2 (the vault journey); `tools/desktop-actions` −1 (AB7), `tools/desktop-kill-switch` −1 (pressed while the page is checked), `tools/desktop-live` −1, `protocol/desktop-lease-fields` −1 (`pictureEnded`) | −137 |
| The desktop refusing acts when the plugin is linked (S7) | `cli/browser-link` 4→0 (deleted, `browserLinked` only); `tools/desktop` −2 (refused while linked, asks every time, routing descriptions out; browser-as-app cases in); `core/desktop-whole-pc` −1 (two browser cases out, a parametrized D7 case in); `tools/desktop-wire` −1 (`isExtensionBrowserApp`) | −8 |
| The site module in core (S8, moved) | `core/never-capture-origins` 31→0, replaced by `core/origin-pattern` +7 and `browser/never-origins` +15 | −9 |
| The `controls.watch` probe field (this fix) | `tools/desktop-wire` −1 | −1 |
| Added by S5–S9 | `extension/stop` +7, `extension/manifest` +1, `extension/ops` +1, `cli/browser-host` +5, `cli/browser-tools-wiring` +1, `config/browser-never-origins-key` +12, `core/desktop-app-asks` +8 (browser rows as ordinary rows), `core/desktop-browser-ordinary` +8, `daemon/browser-asks-journey` +1 (the review's J2 case), `daemon/browser-stop-journey` +6, `tools/browser-desktop-stop-apart` +4, `tools/browser-no-pause` +1, `tools/desktop-helper-door` +2, `tools/desktop-no-sites` +5 | +62 |

Sum: −117 −60 −137 −8 −9 −1 +62 = −270 (the per-slice split of `tools/desktop`, `core/desktop-whole-pc` and `tools/desktop-pause-before-act` measured by running them at S6, S7 and S9). The J3 cases of finding 1 (+2) and the removed
`controls.watch` case (−1) move the next gate by +1.

**Also:** `scripts/test/posix-only.test.ts` pins the J1w file's POSIX-only count at 2 (the J3 loop
is one more `posixOnly("os")` site, the same unix-socket hub). One unrelated flake seen once in a
narrow parallel run, `cli/serve-persistence` «T6 the reload's three classes»; 3/3 green alone and
green in the gate below; not touched.

**Gate:** `bun run check` exit 0 — typecheck clean, `biome check .` clean (3932 files),
`bun test --parallel` 30164 pass, 28 skip, 0 fail, 30192 tests in 2091 files (106 s) = the S8
gate's 30191 + 2 (J3) − 1 (`controls.watch`). Live use (§10) still not recorded: «Ferma» on a real
Chrome is the owner's to try; the task stays in `execution`. Not pushed.

## Review — round 3

VERDICT: APPROVE (i finding del round precedente sono chiusi; resta un nit di commento e l'uso dal vivo del proprietario)

*— claude-opus-5-5 (contesto nuovo; STESSO modello dell'executor e dei revisori precedenti), 2026-12-23*

Ambito: `24a138f74` (la correzione della «Review — fix + S5-S9»), contro i suoi cinque finding.

**Gate (rilanciato da me):** `bun run check` exit 0: typecheck ok, `biome check` 3932 file e 0
problemi, `bun test --parallel` **30164 pass, 28 skip, 0 fail** (30192 test, 2091 file, 137 s). I
numeri coincidono con Execution. Albero pulito, nessun `Co-Authored-By`/`Claude-Session` nei commit
`main..HEAD`.

**Finding 1 (must) — CHIUSO.** J3 in J1w (`cli/test/browser-asks-worker-journey.test.tsx`) gira
sul worker vero e su `serve` vero. Mutazioni, ognuna ripristinata:

| Mutazione | J1w |
|---|---|
| nessuna | 3 pass, 0 fail |
| `worker.ts:516` `stopTurn` → `(_uid) => false` | 2 pass, **1 fail** (`J3 worker`) |
| `serve.ts:799` `stopTurn` → `(_uid) => false` | 2 pass, **1 fail** (`J3 serve`) |
| ripristinato | 3 pass, 0 fail |

**Finding 2 — CHIUSO.** L'accensione congiunta dei gruppi è nell'elenco del debito di AGENTS §7 (non
barrata, con il nome OWNER QUESTION Q-CAP) e nella riga 13 di `desktop-browser-scopes.md`.
`core/src/capabilities.ts` e `hosted-session.ts` non sono toccati dal commit: il comportamento è
invariato. Q-CAP resta una domanda per il proprietario.

**Finding 3 (nit) — CHIUSO, con un residuo.** I commenti citati sono corretti (`desktop-wire.ts`,
blocco delle classificazioni; `desktop-leases.ts` `known`/`idle`/kill; `desktop-link.ts`), il
puntatore in AGENTS va a `docs/feat/`, l'intestazione dice «Q-F kept; Q-CAP open». **Residuo:** la
doc di `isBrowserApp` (`tools/src/desktop-wire.ts:1132`) dice ancora «the desktop's page gate and
taint mark read it», ma la page gate è stata tolta in S9. Lo leggono il taint e
`desktop-window-view.ts:113`. È solo un commento, non blocca.

**Finding 4 — CHIUSO.** `rg '"(watch|unwatch)"' native/` è vuoto: nessun helper nativo li aveva. Il
lato TS è tolto: ops, schemi, `OP_CLASS`, `controls.watch`, l'offerta `watch`. Nei sorgenti non
resta alcun `DesktopWatchRequest`/`controls.watch`. Il `DesktopWatch` della TUI è watch-and-chat e
non c'entra.

**Finding 5 — la spiegazione da 30431 a 30163 è VERA.** Ho creato un worktree temporaneo a
`f725a1941` (S4), poi rimosso, e ho contato i test per file con `bun test` su S4 e su HEAD:
- I file cancellati coincidono uno per uno con la tabella: kill-switch 117, person-pause 35, pause 6,
  pause-journey 4, kept-picture-site 45, page-gate 27, page-watch 7, browser-link 4,
  never-capture-origins 31.
- Anche i file modificati coincidono: `tools/desktop` 93→61 (−32 = −30 S9 −2 S7), `desktop-pause`
  −9, `desktop-link` −6, `desktop-pause-before-act` −4, `core/desktop-lease` −4,
  `never-capture-origins-journey` −3, `desktop-helper-contract` −2, `desktop-view-journey` −2,
  `desktop-wire` −2 (S7 + questo fix), `desktop-actions`/`desktop-kill-switch`/`desktop-live`/
  `desktop-whole-pc`/`desktop-lease-fields` −1 ciascuno.
- I due file mobile non girano su S4 senza le dipendenze mobile; li ho contati staticamente:
  `desktop-kept-picture-journey` −8 (3 helper × 2 siti + 2) e `desktop-banner-plan` −1.
- Aggiunte: 7+1+1+5+1+12+8+8+1+6+4+1+2+5 = **+62**. Il modulo dei siti (31 test) diventa 7 + 15
  (−9).
- Ogni rimozione è legata a una funzione tolta: i sorgenti `browser-pause.ts`,
  `desktop-page-gate.ts`, `desktop-page-watch.ts` e `core/never-capture-origins.ts` sono cancellati
  nello stesso intervallo.
- Nessun test è saltato in silenzio: nessun `.skip`/`.todo`/`.only`/`skipIf` aggiunto in
  `f725a1941..HEAD`. Lo skip in meno (29→28) è il caso opt-in del `page` op in
  `desktop-helper-contract`, tolto.

**Cosa resta (non blocca l'approvazione del codice):**
- l'uso dal vivo (§10): «Ferma» dal popup e da Alt+Shift+Period su un Chrome vero, con un turno che
  digita. Non è alla portata dell'agente, quindi il task resta in `execution` finché il proprietario
  non lo prova;
- la decisione del proprietario su Q-CAP;
- il nit di `desktop-wire.ts:1132`.

**Comportamento dell'executor:** ha chiuso ogni finding con le prove chieste: due mutazioni
separate, ciascuna rossa solo sul proprio host. Ha fatto un conteggio per file verificabile e
giusto, e ha dichiarato da solo la cosa vista per strada (l'operazione in corso che ritarda la fine
del turno annullato). Gli è sfuggito un commento gemello di quello segnalato.
