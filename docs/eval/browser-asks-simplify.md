# eval/browser-asks-simplify — one switch, one ask per site, a small hard set the owner picks

> **Status:** context · review (verdict given, owner questions open)
> **Branch:** none (an `eval`: committed directly to `main`, AGENTS §10)
> Type: eval · **Size:** — (if built: M–L, split in two slices, §R4) · **Blast:** load-bearing if built (the permission rule order in `hosted-session.ts`, a protocol field removal, the config schema) · **Suited:** Opus plans and reviews; Ergo may execute slice 1 with an Opus review
> **Changelog:** none (an eval carries no code)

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

(empty until promoted — AGENTS §10)

## Execution

(empty)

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
