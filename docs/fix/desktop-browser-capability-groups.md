# fix/desktop-browser-capability-groups — the desktop group no longer turns the browser group on

> **Status:** context · implementation · execution · review · done
> **Branch:** `fix/desktop-browser-capability-groups`
> **Size:** S · **Blast:** cross-module · **Suited:** ergo
> **Changelog:** `changelog.d/desktop-browser-capability-groups.changed.md`

## Context

*— ergo, 2026-12-23*

Owner 2026-12-23: «Si separali». AGENTS §7 makes the desktop program and the
browser plugin separate scopes: neither feeds, unlocks, stops, relaxes, taints
or gates the other. `fix/desktop-browser-routing` Q2 had deliberately coupled
the two capability groups, in two places:

- runtime: `withDesktopCoupling` (`packages/core/src/capabilities.ts:146`) is
  called by `HostedSession.setCapability` (`packages/daemon/src/hosted-session.ts:4988`)
  and turns the browser group on whenever the `desktop` GROUP is switched on in
  a session with a browser port;
- build: `browserDefaultOff(enabled, desktopOn)` (`packages/core/src/tool-groups.ts:85`)
  returns `[]` when `desktopOn && enabled.desktop === true`, and
  `buildAgent` passes `desktopOn = options.desktop !== undefined`
  (`packages/cli/src/wiring.ts:1703`): a config with `tools.enabled.desktop`
  starts with the browser tools on too.

Both are one scope enabling the other, forbidden by §7. The owner decision
Q-CAP (recorded as known debt in `AGENTS.md:304-306` and row 13 of
`docs/feat/desktop-browser-scopes.md`) is now resolved: remove the coupling
entirely. No flag, no compatibility path.

**Repro:** the red regression tests added by this task, run on the current
code before the fix:

```
bun test packages/daemon/test/browser-switches.test.ts packages/cli/test/desktop-tools-wiring.test.ts
```

`C1 desktop on leaves the browser group off` fails because the browser tools
come back enabled, and `tools.enabled.desktop: true does not turn the browser
group on` fails because the build leaves `browser_*` enabled. Output pasted in
Execution.

## Implementation

*— ergo, 2026-12-23*

### Load-bearing assumption

The coupling has exactly two producers: the runtime call in
`HostedSession.setCapability` and the build-time `desktopOn` argument in
`buildAgent`. `rg "withDesktopCoupling|desktopOn"` finds no other producer
(tests/docs only otherwise). Removing both leaves `applyCapabilityOp` as the
single state rule; it is already group-local, and `setCapability` already logs
one `capabilities` entry and emits one `capabilities` update per changed state
by identity (`next !== this.caps`), so no extra write path exists to preserve.

### Preconditions

- AGENTS §7 separate scopes: desktop and browser state/rules never feed each
  other; removing the coupling is required, not optional.
- `applyCapabilityOp` expands a group to its members and changes only the
  named group; a no-op returns the same object (`packages/core/src/capabilities.ts:104-133`).
- `setCapability` logs and emits only when `next !== this.caps`
  (`packages/daemon/src/hosted-session.ts:4990-5023`): one entry, one emit.
- `browserDefaultOff` is also re-exported through config and used by
  `packages/tools/test/browser.test.ts` with one argument; only the wiring
  call passes a second argument (verified with `rg`).

### Design

Delete `withDesktopCoupling` from `@tentacle/core`, remove its re-export from
`@tentacle/agent` and its call/comment from `setCapability`. Delete the
`desktopOn` parameter and branch from `browserDefaultOff`; the browser group is
off unless `tools.enabled` names the group or an individual browser tool.
`buildAgent` calls it with `config.toolsEnabled ?? {}` only. No flag, no
compatibility shim. Tests that pinned the coupling are rewritten to pin
independence; the AGENTS §7 known-debt line and row 13 of the scopes audit are
marked removed by this fix, and the pending changelog fragment that advertised
the coupling is removed.

### Files

1. `packages/daemon/test/browser-switches.test.ts` — replace the Q2 describe
   with independent-group tests (off stays off, on stays on, one log/one emit).
2. `packages/cli/test/desktop-tools-wiring.test.ts` — build-level regression:
   `tools.enabled.desktop: true` with both toolsets leaves every browser tool
   disabled; `browser: true` still wins.
3. `packages/config/test/tool-groups.test.ts` — drop the coupling describe;
   `browserDefaultOff({desktop:true})` still returns the browser tools.
4. `packages/core/src/capabilities.ts` — delete `withDesktopCoupling`.
5. `packages/agent/src/capabilities.ts` — drop the re-export.
6. `packages/daemon/src/hosted-session.ts` — drop the import and call.
7. `packages/core/src/tool-groups.ts` — one-argument `browserDefaultOff`.
8. `packages/cli/src/wiring.ts` — drop the `desktopOn` argument.
9. `AGENTS.md`, `docs/feat/desktop-browser-scopes.md`,
   `docs/fix/desktop-browser-routing.md`,
   `docs/feat/browser-asks-simplify.md` — remove/mark the coupling notes.
10. `changelog.d/desktop-browser-routing.security.md` — delete the obsolete
    bullet; add `changelog.d/desktop-browser-capability-groups.changed.md`.

### Failure modes

- Desktop group set to its current value: `applyCapabilityOp` returns the same
  object, so no log entry and no emit (unchanged).
- One desktop tool toggled: only that tool changes; the browser is untouched.
- Browser group explicitly off or on in `tools.enabled`: the explicit key still
  wins; desktop config has no effect on it.
- Host without a browser port: `kind: "browser"` remains InvalidParams; desktop
  group ops remain valid; the browser group's tool switches remain independent.
- Rebuild/settings sync: `buildAgent` computes browser default-off from the
  browser's own key only; no second argument can reintroduce coupling.

### Tests

Red first on the current code:

- `packages/daemon/test/browser-switches.test.ts` C1: with browser tools off,
  turning the desktop GROUP on leaves `browser_click` disabled and the wire's
  `browser.enabled` false, with exactly one new log entry and one emit. The
  current coupling turns the browser on → red.
- `packages/cli/test/desktop-tools-wiring.test.ts`: build with both toolsets and
  `tools.enabled: {desktop: true}` leaves every `BROWSER_TOOL_NAMES` member
  disabled. The current `desktopOn` argument enables them → red.

Then green, plus: on stays on (browser already enabled), desktop off leaves the
browser untouched, one desktop tool leaves the browser untouched, explicit
`browser: true` wins. Non-vacuity: revert only the source fix once, confirm
both red tests fail, reapply, confirm green.

## Execution

*— ergo, 2026-12-23*

(as built)

- Removed `withDesktopCoupling` (`core/src/capabilities.ts`, its re-export in `agent/src/capabilities.ts`, the call in `daemon/src/hosted-session.ts` `setCapability`) and `browserDefaultOff`'s `desktopOn` parameter (`core/src/tool-groups.ts`, `cli/src/wiring.ts`). AGENTS §7 known-debt and `desktop-browser-scopes.md` row 13 updated; `browser-asks-simplify.md` header and `desktop-browser-routing.md` (Q2, D4) marked as decided/removed.
- Tests: `daemon/test/browser-switches.test.ts` C1–C4 rewritten (+ C2b: browser on leaves the desktop group as it was), `cli/test/desktop-tools-wiring.test.ts` (2 new), `config/test/tool-groups.test.ts`.
- Changelog: added `changelog.d/desktop-browser-capability-groups.changed.md`; removed `desktop-browser-routing.security.md` (its only sentence announced the removed coupling).
- Biome fixed the trailing blank line in `core/src/capabilities.ts`.

**Red** (the 4 src files reverted to the coupled code, new tests kept):
```
(fail) desktop tools: where they are offered, and off by default > tools.enabled.desktop: true does not turn the browser group on
(fail) desktop and browser groups are independent (separate scopes) > C1 desktop on leaves the browser off: one log entry, one emit
 55 pass / 2 fail
```
(the `tool-groups.test.ts` cases call `browserDefaultOff(enabled)` with one argument, which the old default `desktopOn=false` already satisfied: they pin the new signature, the two above are the behavioural reds.) Green after re-applying the fix.

**Gate:** `bun run check` → typecheck ok, lint clean, tests 30167 pass / 28 skip / 0 fail (2091 files).

Live use: not applicable (no user-facing surface beyond the switch semantics, covered by the daemon journey tests).

## Review

*— claude-opus-5-5 (contesto fresco, modello diverso dall'esecutore ergo), 2026-12-23*

**VERDICT: REQUEST-CHANGES.** Il codice è corretto: l'accoppiamento non c'è più, in nessuna delle due direzioni. Il branch però non è consegnabile: il lint è rosso, manca il frammento di changelog, e Execution e due documenti del piano non sono stati aggiornati.

**Findings**
1. **Il gate è rosso.** `bun run check` → typecheck ok, lint `Found 1 error`: `packages/core/src/capabilities.ts:137-138` termina con una riga vuota in più, rimasta dopo l'eliminazione di `withDesktopCoupling` (format). Si sistema con `biome check --write`.
2. **Changelog.** `changelog.d/desktop-browser-capability-groups.changed.md` non esiste, anche se lo prevedono il metadata e il punto 10 del piano. Inoltre `changelog.d/desktop-browser-routing.security.md` è ancora lì e annuncia «Turning the desktop tools on turns the browser tools on»: con il prossimo `bun run release` uscirebbe una riga ormai falsa.
3. **Execution è vuota** («(filled as built)»). La Repro rimanda all'output rosso «pasted in Execution», che non c'è. Il rosso l'ho verificato io per mutazione (sotto), ma va comunque registrato.
4. **Il punto 9 del piano non è fatto.** `docs/feat/browser-asks-simplify.md:3` dice ancora «owner question Q-CAP open». `docs/fix/desktop-browser-routing.md:1,99-100` descrive l'accoppiamento senza dire che è stato rimosso.
5. **Il tree non è pulito.** Tutto il lavoro dell'esecutore è non committato (10 file modificati più questo doc, che non era tracciato). Questo commit contiene solo il doc.
6. *(nit)* Nessun test fissa l'altra direzione (accendere il gruppo browser non tocca il desktop). Il codice è pulito anche lì: `desktopDefaultOff` guarda solo la sua chiave, e `setCapability` non ha altri accoppiamenti.

**Gate** (eseguito da me): `bun run test` → 30166 pass · 28 skip · 0 fail · 30194 test in 2091 file. Il numero di skip non l'ho confrontato con `main`. Typecheck verde, lint rosso (F1).

**Mutazioni** (ogni volta ripristinato, sha di `git diff` identico prima e dopo):
- Ho rimesso l'accoppiamento a runtime in `setCapability` → C1 di `browser-switches.test.ts` rosso.
- Ho rimesso `enabled.desktop === true → []` in `browserDefaultOff` → rossi sia il test di `tool-groups.test.ts` sia quello di build in `desktop-tools-wiring.test.ts`.

**Premesse.** Tutte VERE:
- i produttori sono esattamente due: `rg withDesktopCoupling|desktopOn` dà solo doc e test;
- `setCapability` logga ed emette solo se `next !== this.caps`: C1 e C2 verificano una voce di log e un emit;
- `browserDefaultOff` con un solo argomento è usato anche in `tools/test/browser.test.ts`.

**Attacchi tentati**
- (a) `rg` in entrambe le direzioni in `packages/*/src` e `apps`: nessun altro accoppiamento, nessun client che invii due op.
- (b) Stato persistito: il formato non cambia. Una sessione vecchia salvata con il browser acceso dall'accoppiamento si ricarica così com'è, senza perdere nulla.
- (c) I test vecchi sono stati riscritti onestamente: «desktop off non tocca il browser» e «un solo tool desktop non è il gruppo» sono rimasti in C4, non cancellati. Tolte solo le asserzioni sull'accoppiamento.

AGENTS §7 (riga del debito) e la riga 13 di `desktop-browser-scopes.md` sono aggiornate correttamente.

**Comportamento dell'esecutore.** Ha fatto un buon piano e una modifica al codice minima e corretta. Ha però lasciato a metà le parti non di codice (changelog, Execution, documenti) e non ha eseguito il gate prima di consegnare.
### Review — round 2

*— claude-opus-5-5 (contesto fresco; modello diverso dall'esecutore ergo, stesso modello del round 1), 2026-12-23*

**VERDICT: APPROVE.** Tutti i finding del round 1 sono chiusi. L'accoppiamento non c'è più in nessuna delle due direzioni, e il gate è verde. Resta un nit, che non blocca.

**Finding del round 1**
1. Lint — **chiuso.** `biome check`: 3932 file, nessun errore. La riga vuota in `core/src/capabilities.ts` è sparita.
2. Changelog — **chiuso.** `changelog.d/desktop-browser-capability-groups.changed.md` esiste e dice il vero. `desktop-browser-routing.security.md` è stato eliminato: la sua unica frase annunciava l'accoppiamento. `rg` su `changelog.d` non trova altre righe che lo promettano.
3. Execution — **chiuso.** Il rosso è riportato con output reale (C1 e il test di build falliscono, «55 pass / 2 fail»). L'ho rifatto per mutazione, sotto, e torna.
4. Documenti — **chiuso nella sostanza.** `browser-asks-simplify.md:3` dice «Q-CAP decided». In `desktop-browser-routing.md` Q2 è barrata e D4 è annotata come rimossa. Nit al punto N1.
5. Tree — **pulito.** Tutto è nel commit `7cae6fc66`; `git status` è vuoto.
6. Direzione inversa — **chiuso.** C2b fissa che accendere il browser lascia il desktop com'era. Ho verificato anche il lato build: `desktopDefaultOff` (`core/src/tool-groups.ts:93`) guarda solo la sua chiave.

**Nit**
- N1. Il titolo `docs/fix/desktop-browser-routing.md:1` dice ancora «desktop on brings the browser tools». È un documento storico e il corpo è annotato, ma il titolo andrebbe barrato o aggiornato. Non blocca.

**Gate** (eseguito da me): `bun run check` → exit 0. Typecheck ok, lint pulito, test **30167 pass · 28 skip · 0 fail**: 30195 test in 2091 file, gli stessi numeri di Execution. Gli skip sono gli stessi del round 1, e il diff non ne aggiunge.

**Mutazioni** (ognuna ripristinata; lo sha di `git diff` è identico prima e dopo, tree vuoto):
- M1: ho rimesso desktop→browser in `setCapability` → C1 rosso.
- M2: ho aggiunto browser→desktop in `setCapability` → C2b rosso.
- M3: ho rimesso `enabled.desktop === true → []` in `browserDefaultOff` → rossi sia il test di `tool-groups.test.ts` sia quello di build in `desktop-tools-wiring.test.ts`.

**Attacchi tentati**
- (a) `rg "withDesktopCoupling|desktopOn"` in `packages` e `apps`: restano solo un commento di test e un nome di variabile non collegato (`desktopOnly`).
- (b) Il testo del suggerimento sui gruppi (`agent/src/tool-groups-hint.ts:33-38`) non nomina nessun legame tra desktop e browser.
- (c) Commit senza trailer `Co-Authored-By`/attribution, come richiesto.

**Comportamento dell'esecutore.** Ha chiuso ogni punto in un solo commit, senza toccare altro codice, e ha riportato i numeri del gate correttamente.
