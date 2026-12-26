# fix/token-rate-default — Tokens per second on by default

> **Status:** execution
> **Branch:** `fix/token-rate-default`
> **Size:** S · **Blast:** contained · **Suited:** any model, standard Review
> **Changelog:** `changelog.d/token-rate-default.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-27*

Owner decision 2026-12-27: the TUI's tokens-per-second display is ON by default as `both` (live in the spinner row + the summary line under the last reply) for everyone; `off` stays available. The default `"off"` was repeated at `cli/src/main.ts` (2 `startTui` sites), `cli/src/connect.ts` (`connectTokenRate`, two returns), `tui/src/run.tsx`, `tui/src/App.tsx` and `config/src/key-docs.ts` (`default: () => "off"`), so a change in one place would drift from the others.

**Repro:** `bun test packages/cli/test/connect-token-rate.test.ts` with the new expectations (absent/broken config → `both`) is red on the old code; see Execution.

## Implementation

*— claude-sonnet-5-5, 2026-12-27*

### Load-bearing assumption
Every runtime reaches the TUI through one of: `main.ts` local-TUI site, `main.ts` run/attach site, `connect.ts`, with `run.tsx`/`App.tsx` as the last fallbacks. `rg tokenRate` shows no other consumer (`--plain`/one-shot paint no rate; `schema.ts` only validates).

### Design
New `packages/core/src/token-rate-mode.ts`: `TOKEN_RATE_VALUES`, `TokenRateMode`, `DEFAULT_TOKEN_RATE = "both"` (core is below config, tui and cli, so all can import it). `schema.ts` enum, `key-docs.ts` (default + values), `RateMode` in the TUI, `run.tsx`, `App.tsx`, both `main.ts` sites and `connect.ts` use it. `off` still paints and computes nothing.

### Files
core (new file + index) → config (`schema.ts`, `key-docs.ts`, `docs/guide/configuration.md` via `bun run docs:config`) → tui (`token-rate.ts`, `run.tsx`, `App.tsx`) → cli (`main.ts`, `connect.ts`) → tests, changelog fragment, note in `docs/feat/tui-tokens-per-second.md`.

### Failure modes
Unreadable config on `connect` → default (`both`), same as an absent key. An explicit `off` is honoured on all paths (test).

### Tests
`core/test/token-rate-mode.test.ts`; `config/test/tui-token-rate.test.ts` (key default = constant = `both`); `cli/test/connect-token-rate.test.ts` (absent/broken → `both`, explicit `off` → `off`, both `main.ts` sites and `run.tsx` pinned to the constant); `tui/test/token-rate-frame.test.tsx` (no prop → live label + summary; the old «off equals no prop» comparison dropped, `off` still asserted silent).

## Execution

*— claude-sonnet-5-5, 2026-12-27*

Red first: with the new tests and no constant, `connect-token-rate` (3 tests) and the core test failed. Non-vacuity by mutation: setting `DEFAULT_TOKEN_RATE = "off"` turns red the core test, the config default test, the `connectTokenRate` test and the new App-default frame test (4 fails), reverted. `bun run docs:config` regenerated the table row (`"both"`). Gate result below.

**Gate (2026-12-27).** `bun run lint`: clean. `tsc --noEmit`: no error in a touched file (the remaining ones are DOM-lib/mobile-deps errors of this install, unrelated). `bun run test`: 25902 pass; the 294 fails/291 errors are all `Cannot find module` in `apps/mobile`/`apps/web` tests (their dependencies are not installed in this worktree, `@tentacle/mobile` is filtered out); no `packages/` test fails. Narrow files (core, config, cli connect, tui token-rate*) all green.

**Unverified:** live use in a real terminal (agent cannot drive the owner's TUI) — start a long reply with no `tui.tokenRate` set and see `~N tok/s` in the spinner row and the summary line afterwards.

**Drift:** the frame test «off equals a build without the prop» was dropped (the absent prop is now `both` by design); `off` is still asserted silent.

## Review

*— claude-sonnet-5-5 (stessa famiglia dell'executor, contesto fresco), 2026-12-27*

**VERDICT: APPROVE** (con 2 nit non bloccanti)

Findings:
1. Nit: `packages/config/src/schema.ts:892` — il commento dice ancora «`off` (default: nothing is painted or computed)». Il default ora è `both`: commento stantio, da correggere.
2. Nit: `docs/feat/tui-tokens-per-second.md:147,149,185` — il testo originale dice ancora «default `off»`; la nota Update (riga 104) lo marca superato, accettabile, ma i punti 147/185 restano fuorvianti.

**Gate.** `bun run check` si ferma al `tsc` per errori d'ambiente (lib DOM/deps mobile, nessuno in file toccati), quindi ho eseguito i passi a parte: `bun run lint` pulito; `bun run test` 25902 pass, 29 skip, 294 fail, tutti `Cannot find module` in `apps/mobile`/`apps/web` (dipendenze non installate, nessun fail in `packages/` oltre i controlli toolchain mobile); i 4 file nuovi/modificati: 15 pass, 0 fail.

**Un solo default.** `rg '?? "off"'` su tokenRate: nessun residuo. Fallback tutti su `DEFAULT_TOKEN_RATE`: `main.ts` (2 siti), `connect.ts` (2 return), `run.tsx`, `App.tsx`, `key-docs.ts`; `schema.ts` usa `TOKEN_RATE_VALUES`. `resolve.ts:363` è solo un tipo letterale (non un default). `off` esplicito rispettato (test connect + frame `off` silenzioso). `docs:config` rigenerato: nessun diff residuo.

**Mutazioni (tutte rosse, poi ripristinate, albero pulito).** `main.ts` → `"off"`: 1 fail; `run.tsx` → `"off"`: 1 fail; `App.tsx` default → `"off"`: 1 fail frame; `DEFAULT_TOKEN_RATE="off"` (dall'executor): 4 fail.

**Attacks tried.** (a) altri consumatori di tokenRate (apps, plain/one-shot): nessuno; (b) config illeggibile su connect → `both`, coperto; (c) deriva di default tra siti: pinnati da test testuali + comportamentale; (d) wire/protocollo: nessuna modifica, nessuna nota `protocol.d`.

**Non verificato:** uso live nel terminale reale (dichiarato dall'executor).

**Executor:** onesto, drift dichiarato, red-first documentato.
