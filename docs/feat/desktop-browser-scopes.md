# feat/desktop-browser-scopes — the desktop program and the browser plugin are separate scopes

> **Status:** review — changes requested
> **Branch:** `feat/desktop-browser-scopes`
> **Size:** S · **Blast:** load-bearing (a rule) · **Suited:** opus executes + mandatory fresh-context Review
> **Changelog:** none (a rule in AGENTS.md; no code, no user-visible change)

## Context

*— claude-opus-5-5, 2026-12-22*

The owner, 2026-12-22, verbatim: «da oggi devono essere ambiti separati», and on
«always?»: «Si assolutamente. Sempre». The rule:

- **Desktop program** = the `tentacle-desktop` helper, the `desktop_*` tools, the
  desktop leases, its emergency hotkey (⌃⌥⎋ / Ctrl+Alt+End), the desktop page gate,
  the desktop reads.
- **Browser plugin** = the Chrome extension, the `browser_*` tools, the browser host,
  its classifier.
- They are SEPARATE SCOPES, always: neither feeds, unlocks, stops, relaxes, taints or
  gates the other.
- **Voice mode** is likewise its own scope: it answers the asks that exist and adds no
  web or desktop rule.

The code today couples them in several places. A read-only audit
(`.tentacle/tmp/desktop-browser-coupling/REPORT.md`, gitignored, on `main`
e6b86a897) found them; its table is copied below (AGENTS §6). Spot-checked on this
branch: `cli/src/serve.ts:794-795` («ONE store … the SAME instance in the browser and
the desktop toolsets»), `tools/src/desktop-leases.ts:412` (`browserStops` in the
desktop lease store), `tools/src/desktop-page-gate.ts:1` (imports
`registrableDomain` from `@tentacle/browser`), `cli/src/browser-link.ts:44`
(`desktop.neverCaptureOrigins` as `browser_open`'s gate),
`core/src/desktop-lease.ts:297,402` (`BROWSER_REFUSAL`).

### Audit table (copied from REPORT.md, Italian as written)

| # | Dove (file:riga) | Cosa è accoppiato | Effetto per la persona | Taglia | Eval |
|---|---|---|---|---|---|
| 1 | **Rimosso (browser-asks-simplify S5:** ⌃⌥⎋ e la fine dell'helper non toccano più il browser; lo stop del browser è «Ferma» nell'estensione = Esc; resta `browse` solo per richiamare l'helper della pausa, che va con S6**).** `tools/src/desktop-leases.ts:412,1050-1095,1389`; `tools/src/browser.ts:237-242,764,849,925` | Lo stop del browser (`browserStops`, `closeBrowser`, `stoppedBy`, `onKill`) vive nello store dei lease del desktop e viene scritto dal tasto d'emergenza ⌃⌥⎋ / Ctrl+Alt+End; `meet()` (1073) lo riapplica anche a sessioni nuove | Premere il tasto del desktop ferma anche il browser, e il browser chiede di nuovo; un helper che muore chiude il browser (`"helper-exited"`, 1050) | L: serve uno stop proprio del plugin (Stop nell'estensione/tentacle), stato e testo separati, rimuovere `BrowserPausePort` | Parziale: Q4/K1 lo nomina e dice di riscriverlo, senza piano |
| 2 | **Rimosso (browser-asks-simplify S6:** niente pausa né watch del browser attraverso l'helper; `BrowserPausePort`, `browserPause()`, `watch`/`wake` dello store tolti**).** `tools/src/browser.ts:237-242,503-565` (`pause`, `watch`, `awaitPause`, `pauseView`, `BROWSER_PAUSE_APP`); `cli/src/serve.ts:797-803`, `worker.ts:514-520`, `desktop-link.ts:157-171,208`, `browser-link.ts:40-51`; `tools/src/desktop.ts:830,4809` | Le «pause della persona» del browser (finestra di attesa, chip, `pause_show`) passano dall'helper desktop e dal suo store; il browser si lega con `desktopToolset.browserPause()` | Senza helper desktop il browser non ha pausa; la pausa del browser compare nel sistema del desktop | L: pausa propria del plugin (o toglierla) | No |
| 3 | **Rimosso (browser-asks-simplify S1).** `core/src/turn-taint.ts`; `cli/src/serve.ts:794-802`, `worker.ts:511-519` («ONE store … SAME instance in browser and desktop»); `tools/src/browser.ts:230,661-679,1753-1760`; `tools/src/desktop.ts:449-454,1298-1317` | Un solo store di taint condiviso: ogni `browser_*` marca il turno, e il desktop lo legge per richiedere conferma piena (terminale, launch, clipboard, chord) | Aver letto il web col plugin rende più rigido il desktop, e viceversa | M: due store separati, oppure nessuno scambio | NO: Q3(c) dice anzi «resta solo per il desktop», cioè conserva il flusso browser→desktop. Va in conflitto con la regola |
| 4 | **Rimosso (browser-asks-simplify S1:** la marcatura resta solo del desktop, il browser non legge taint**).** `tools/src/desktop.ts:2959-2970` | Guardare una finestra browser col desktop marca il turno come tainted (D2), il che poi rende hard le ask del browser | Una occhiata desktop a Chrome inasprisce le ask del plugin | S (se #3 è tolto) | No (Q3 lascia il browser senza taint, ma non toglie questa marcatura) |
| 5 | **Rimosso (S7):** il desktop tratta ogni browser come una app qualsiasi (`browserLinked`, regole 1b e 5, `BROWSER_ACT_OPS` tolti). `core/src/desktop-lease.ts:396-402,506-518,724-737`, `BROWSER_ACT_OPS` 288, `BROWSER_REFUSAL` 297; `tools/src/desktop.ts:447,2732-2742,2915-2920,4537`; `cli/browser-link.ts:71-80` `browserLinked` | Il desktop decide in base alle finestre browser: rifiuta gli atti se il plugin è collegato («use the browser tools»), chiede sempre altrimenti, sonda l'estensione | La persona non può usare il desktop su Chrome; lo stato del plugin cambia le regole del desktop | M: il desktop tratta Chrome come una app qualsiasi (decisione del proprietario: oggi è invece volutamente instradato, Q1 di fix/desktop-browser-routing) | No |
| 6 | **Rimosso (browser-asks-simplify S9:** il desktop non conosce siti; `desktop-page-gate.ts` e `desktop-page-watch.ts` cancellati, nessun import da `@tentacle/browser`**).** `tools/src/desktop-page-gate.ts:1,164-186` (importa `registrableDomain` da `@tentacle/browser`; `SHARED_HOSTS` è una lista tutta sua), `desktop-window-view.ts:112` `isBrowserWindow`, `desktop-views.ts:49` | Il desktop page gate legge le pagine di Chrome e usa codice del pacchetto browser per capire il sito | Basso: solo codice condiviso, nessuno stato; ma il gate decide sulle pagine web (dedotto: è cosa del desktop, non del plugin) | S: copiare/estrarre `registrableDomain` in un modulo neutro | No |
| 7 | **Rimosso (browser-asks-simplify S8:** chiave propria `browser.neverCaptureOrigins`; `desktop.neverCaptureOrigins` deprecata e ignorata, nulla copiato; il modulo dei siti diviso in `core/origin-pattern.ts` (solo parser) e `browser/never-origins.ts`**).** `config/src/schema.ts:781`, `resolve.ts:1166`, `key-docs.ts:1583`; `cli/src/browser-link.ts:44-52,101-105,211-216` | La chiave `desktop.neverCaptureOrigins` (nome del desktop) è usata anche dal gate di `browser_open` | Un elenco di siti vale per due ambiti; si cambia l'uno e cambia l'altro | S–M: chiave propria `browser.…` (rottura accettata pre-pubblico) | No |
| 8 | **Rimosso (browser-asks-simplify S2:** via `browserAuto`/`browserConfigAuto` e le risposte `browser.auto`/`browser.autoApprove`; **S6:** via `autoApproved` / `BrowserAutoBy` e il loro passaggio nel daemon**).** `core/src/permission.ts:77,98,126-155,361-369`, `capabilities.ts`, `hosted-session.ts:2372-2411` | `browser_action` e i campi `browserAuto/browserConfigAuto/autoApproved` stanno nello stesso `PermissionRequest` del desktop; l'`autoApproved` del browser è «guardato per la pausa della persona» (369) | Solo tipo/enum condiviso, ma la marca `browser.auto` alimenta il watch/pausa del desktop (vedi #2) | S (solo il legame al watch) | Parziale (R4 toglie i campi auto) |
| 9 | **Parziale (browser-asks-simplify S4:** la riga «switch browser» delle ask TUI/telefono è rimossa; il testo del desktop «Browsers and terminals ask» → «Terminals ask» in S7**). Rimosso (S7).** `tui/src/permission-ui.ts:249-255,397-401`, `permission-reply.ts:60-63`; `apps/mobile/src/ask-card.ts:16,21,43-54` | UI delle ask: il TUI/telefono trattano `browser_action` con riga «switch browser»; il desktop ha il suo banner/lease | Nessun accoppiamento di stato trovato; non unifica i due (dedotto: da guardare se `desktop-lease-view.ts:254` «Browsers and terminals ask» spiega il browser tramite il desktop) | S | Parziale (R4 toglie la riga switch) |
| 10 | **Rimosso (browser-asks-simplify S5).** `tools/src/stopped-text.ts`, `killedText(by, os, "browser")` in `desktop-leases.ts:1390`; `core/src/desktop-keys.ts` | Il testo che dice «hai fermato il browser» è generato dal modulo dei tasti del desktop | Il messaggio cita il tasto del desktop | S (cade con #1) | No |
| 11 | Test che fissano l'accoppiamento: `tools/test/browser-kill-switch.test.ts`, `browser-pause.test.ts`, `browser-person-pause.test.ts`, `daemon/test/browser-pause-journey.test.ts`, `desktop-view-journey.test.ts`, `tools/test/turn-taint-journey.test.ts`, `core/test/turn-taint.test.ts`, `cli/test/never-capture-origins-journey.test.ts`, `desktop-link.test.ts` | Fissano #1, #2, #3, #7 | Vanno riscritti insieme al codice | M | No (R4 cita solo i test auto-approve) |
| 12 | `docs/eval/browser-asks-simplify.md` Q3(c), R6; `docs/feat/turn-taint.md` D5; commenti `browser.ts:750` («desktop's the next asks»), `:237` | I documenti descrivono il browser attraverso il desktop («⌃⌥⎋ chiude anche il browser, owner 19/12») | Chi legge pensa che sia voluto | S (documenti) | Da correggere: Q3(c) e R6 vanno riscritti alla luce della regola |
| 13 | **Aperto — DOMANDA AL PROPRIETARIO (Q-CAP, browser-asks-simplify review fix + S5-S9).** `core/src/capabilities.ts:139` (Q2 di fix/desktop-browser-routing), `daemon/src/hosted-session.ts` (la chiamata in `setCapability`) | Accendere il gruppo `desktop` in una sessione con porta browser accende anche il gruppo `browser` nello stesso cambio di stato | Il desktop «sblocca» il browser (vietato da §7); spegnere il desktop non tocca il browser | S: togliere l'accensione congiunta (decisione del proprietario; comportamento invariato finché non decide) | No (trovato in S7) |

Audit's own caveat: no test was run; sizes are estimates; the user effect is inferred
from the code, not observed on a device. Item #5 is today a deliberate routing
(`fix/desktop-browser-routing` Q1): undoing it is an owner decision, asked before it is
touched.

**Repro:** none — this is a rule, not a behaviour. The audit table is the evidence.

## Implementation

*— claude-opus-5-5, 2026-12-22*

### Load-bearing assumption

The rule can be stated so that the generic infrastructure both scopes ride on (single
broker, RPC/transport, protocol, session auto-accept, the web-principal identity rule)
is NOT a coupling. Holds because none of these holds domain state of one scope that the
other reads: the broker routes asks by kind and decides nothing for either
(AGENTS §7 single broker); the transport/protocol are pipes; the session auto-accept is
one generic switch, and which ask kinds it answers each scope decides (today neither `desktop_action` nor `browser_action`, `core/src/permission.ts:622,635`); the web-turn rule in `daemon/src/hosted-session.ts` is about
WHO is asking (an untrusted principal), not about desktop or browser risk.

### Preconditions

- The couplings exist today (audit table above, spot-checked lines in Context).
- `docs/eval/browser-asks-simplify.md` is the work that removes them; it already
  records the correction for Q3(c)/R6 (its «Correction after the coupling audit»,
  commit c11178293). It does NOT yet plan every item (#2, #5, #6, #7 and most of
  #11 are marked «No» in the audit's Eval column).

### Design

One new §7 bullet in AGENTS.md (the rule, what stays shared and why it is not a
coupling, the known debt by name, the pointer to the eval) and one matching line in the
§7 digest of `docs/AGENTS-core.md` (so the digest every reviewer reads first does not
miss the rule). `docs/REVIEWER-BRIEF.md` does not list individual invariants (it says
«red-team the §7 invariant» generically), so it is left as is.

### Files

- `AGENTS.md` §7 — new bullet, after «Compute next to the code…».
- `docs/AGENTS-core.md` §7 digest — one line.
- `docs/feat/desktop-browser-scopes.md` — this doc.

### Failure modes

- A future task reads the debt as accepted design → the bullet names it «known debt»,
  and new code may not add to it.
- The rule read as banning the shared broker/auto-accept → the bullet names what stays
  shared and why.
- Item #5 is removed without the owner → the bullet says its removal is an owner
  decision.

### Tests

None: no code. Gate: `bun run lint` (Biome does not lint Markdown; it must stay clean).

## Execution

*— claude-opus-5-5, 2026-12-22*

As planned: the §7 bullet in AGENTS.md, one line in `docs/AGENTS-core.md` §7, this doc.
No drift. `docs/REVIEWER-BRIEF.md` unchanged (lists no invariants). No code changed.
Gate: `bun run lint` clean (`biome check .`, 3923 files, no fixes). Live use: exempt (rule file, §10).

**Fix after Review 887030d50 (REQUEST-CHANGES).** AGENTS.md §7 and
`docs/AGENTS-core.md`: the session auto-accept is ONE generic switch, but which ask
kinds it answers is each scope's decision — today neither `desktop_action` nor
`browser_action` (`core/src/permission.ts:622,635`), so the rule never justifies it
answering desktop actions; the browser's own `browser.auto` / `browser.autoApprove`
answers (`daemon/src/hosted-session.ts:2393-2405`) named as debt, removed by the
browser-asks-simplify work. Debt #1 widened: the browser is also stopped when the
desktop helper ends (`tools/src/desktop-leases.ts:1050`) and `meet()` re-applies the
stop to new sessions. Lint re-run clean.

## Review

*— claude-opus-5-5 (fresh context; SAME model as the executor — shared blind spots possible), 2026-12-22*

**Verdict: REQUEST-CHANGES** (one wording fix in the rule; the rest holds).

**Findings**

1. **(must fix) The rule states a false fact about auto-accept.** `AGENTS.md` bullet:
   «the session auto-accept (the ONE generic switch over all asks)». On `main`,
   `autoApproves` (`core/src/permission.ts:610-636`) excludes BOTH `browser_action`
   (:622, browser-inspect Q3) and `desktop_action` (:635, desktop-control D0); the
   browser has its own switches today (`browser.auto`, `browser.autoApprove`,
   `daemon/src/hosted-session.ts:2393-2405`). The eval's Q1 «one switch» (owner yes)
   makes it cover the browser LATER, and does not touch desktop D0. As written, a
   reader could cite §7 to let auto-accept answer `desktop_action`, or read the
   browser switch as already gone. Fix: «the session auto-accept (one generic switch;
   which kinds it answers is each scope's own rule — today neither `desktop_action`
   nor `browser_action`)», same in `docs/AGENTS-core.md`.
2. (nit) Debt #1 is named «the browser stop fed by the desktop hotkey», but the code
   also closes the browser when the helper exits (`tools/src/desktop-leases.ts:1050`,
   `"helper-exited"`) and `meet()` re-applies it to new sessions (:1070). Suggest «the
   browser stop kept in the desktop lease store (hotkey, helper exit)».
3. (nit) Audit #8 (`autoApproved: browser.auto` feeding the desktop-side watch,
   `permission.ts:369`) and #10 (stopped text from the desktop keys module) are not
   named in the bullet; they are covered by «pauses/watch» and #1 and by the pointer
   to the table — acceptable.

**Premise table** (on `main`)

| Cited | Claim | |
|---|---|---|
| `cli/src/serve.ts:794-795`, `worker.ts:513-515` | ONE taint store shared by both toolsets | TRUE |
| `tools/src/desktop-leases.ts:412,1050,1070,1391` | `browserStops`, helper-exit close, `meet`, `killedText(…,"browser")` | TRUE |
| `tools/src/desktop-page-gate.ts:1` | imports `registrableDomain` from `@tentacle/browser` | TRUE |
| `cli/src/browser-link.ts:44` | `desktop.neverCaptureOrigins` = `browser_open`'s gate | TRUE |
| `core/src/desktop-lease.ts:288,297,401-402` | `BROWSER_ACT_OPS`, `BROWSER_REFUSAL` when tools linked | TRUE |
| `tools/src/desktop.ts:449-454,2959-2970` | shared taint field; desktop look at browser window marks taint | TRUE |
| `tools/src/browser.ts:237-242,750` | pause via desktop helper store; ⌃⌥⎋ closes browser | TRUE |
| `tools/src/desktop-window-view.ts:112`, `config/src/schema.ts:781`, `hosted-session.ts:2372-2411` | as cited | TRUE |
| Implementation «session auto-accept is one switch over all asks» | — | **FALSE** (finding 1) |

**Attacks tried**

- Does the rule forbid the shared generic infra? No: broker, transport, protocol,
  auto-accept and the web-principal rule are named as shared, with the criterion
  «holds no state of either scope» — testable. Holds.
- Contradiction with another §7 bullet (single broker, pod not trusted, protocol,
  pure modules)? `grep -i 'desktop\|browser' AGENTS.md`: no other §7 bullet speaks of
  either scope. None found.
- Could the rule be read as already true? The debt list names every audit row except
  #8/#10 (nit 3), says «known debt», «new code never adds to it», and item #5's removal
  is an owner decision. Holds. The eval already carries the Q3(c)/R6 correction
  (`docs/eval/browser-asks-simplify.md:245`).
- Is the auto-accept parenthetical true? No → finding 1.
- Voice: «adds no web or desktop rule» — no voice code on `main` reads lease/taint/
  browser state (`git grep voice` over `packages/*/src`). No unlisted debt found.

**Gate:** `bun run lint` clean (3923 files, no fixes). Diff = 3 Markdown files; no
test reads the repo's `AGENTS*.md` from disk, so typecheck/test were not re-run
(unaffected). No mutation: no tests. Trailers: none in e80f21eb4. Tree clean.

**Executor:** precise and honest — audit copied with its caveats, every spot-checked
line true, the eval's missing coverage stated instead of hidden. One overreach: the
auto-accept parenthetical was asserted as a premise without checking `autoApproves`.

### Review — round 2

*— claude-opus-5-5 (fresh context), 2026-12-22*

**Verdict: REQUEST-CHANGES** (one wrong symbol in the fix; the rest holds).

- **Finding 1 (auto-accept wording): substance fixed, citation wrong.** AGENTS.md and
  `docs/AGENTS-core.md` now say: one generic switch, each scope decides which kinds it
  answers, today neither `desktop_action` nor `browser_action` — true
  (`core/src/permission.ts:622,635`). But AGENTS.md:290 cites «`permission.ts`
  `answersAutoAccept`»: no such symbol in `permission.ts` (`git grep` → 0 hits there).
  The kind exclusion is `autoApproves` (`permission.ts:610`); `answersAutoAccept` is a
  different thing — the host trust bit (`daemon/src/hosted-session.ts:1367`,
  `session-host.ts:929`, set by `serve.ts:1187`). A reader following the citation lands
  on the wrong rule. Fix: «`permission.ts` `autoApproves`». The digest line in
  `docs/AGENTS-core.md` cites no symbol: OK.
- **Debt #1: fixed.** «fed by the desktop hotkey and by the helper ending, re-applied by
  `meet()`» matches `tools/src/desktop-leases.ts` (`closeBrowser(…, "helper-exited")`,
  `meet`). The added `browser.auto` / `browser.autoApprove` debt item matches
  `hosted-session.ts:2393-2405`.
- (nit) The reflowed debt line in AGENTS.md (`browser.autoApprove` answers …) runs past
  the bullet's ~80-col wrap; cosmetic.

**Gate:** `bun run lint` clean (3923 files, no fixes). Trailers: none on e80f21eb4,
887030d50, a97fb37b9. Tree clean before this note. Diff vs merge-base: 3 Markdown files.

### Review — round 2 fix (orchestrator, 2026-12-22)

The one finding of round 2 (AGENTS.md:290 cited `answersAutoAccept` in `permission.ts`; the function is `autoApproves`, `core/src/permission.ts:610`) fixed by hand: one word, verified with grep. No other change.
