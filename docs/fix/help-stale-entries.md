# fix/help-stale-entries — `/help` lists dead commands and a stale `/browser` hint

> **Status:** execution
> **Branch:** `fix/help-stale-entries`
> **Size:** S · **Blast:** contained · **Suited:** weaker model + standard Review
> **Changelog:** `changelog.d/help-stale-entries.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-23*

(1) `/browser`'s description said `on|off|auto|ask|clear|masked`, but `browserSubcommand` (`packages/tui/src/browser-view.ts` `SUBCOMMANDS`) takes only `on|off|clear|masked` since feat/browser-asks-simplify; `auto`/`ask` give the usage notice. (2) The tombstones `/close`, `/exit`, `/attach` («no longer exists …») were in `SLASH_COMMANDS`, so `/help` and the palette (`matchCommands`) offered them.

Other places checked for `auto`/`ask` on the browser (rg over `packages`, `apps`, README, ARCHITECTURE, `docs/*.md`, key-docs): the usage notice (`browser-view.ts:32`) is already right; key-docs, the phone app and README carry no such word. Historic feat/eval docs describing `/browser auto` are records and stay.

**Repro:** `helpText()` contained `` `/close` — no longer exists…``, `/exit`, `/attach` and `/browser … (on|off|auto|ask|clear|masked)`. New test `packages/tui/test/help-stale-entries.test.ts` RED on the assertions (4 fail) before the fix.

## Implementation

*— claude-sonnet-5-5, 2026-12-23*

- **Assumption:** `/help` and the palette both read `SLASH_COMMANDS`, derived from `BUILT_INS` (`commands/registry.ts`); dispatch and the skill-shadow set read `BUILT_INS`/`BUILT_IN_NAMES`. Filtering only `SLASH_COMMANDS` leaves dispatch untouched.
- **Design:** `Command.hidden?: true`; `SLASH_COMMANDS` skips hidden; `BUILT_IN_NAMES` is built from `BUILT_INS` (a skill still cannot take `/close`). The three tombstones set `hidden`. `/browser` description fixed.
- **Files:** `commands/registry.ts`, `commands/{close,exit-gone,attach,browser}.ts`; tests: new `help-stale-entries.test.ts`, updated `commands-registry`, `commands`, `app-commands` (they pinned the tombstones in the list).
- **Failure modes:** typing `/close` after the fix → still `builtin`, same pointer notice (tested); a skill named `close` → still shadowed (name stays in `BUILT_IN_NAMES`).

## Execution

*— claude-sonnet-5-5, 2026-12-23*

As planned, no drift. Red first (4 fails on the assertions), then green. Non-vacuity: removing `hidden` from `close.ts` alone → 3 tests red; restored. Also updated, because they pinned the tombstones: the `app-frames` palette snapshot and the generated `tentacle` builtin skill (`bun run skills:gen`: it lists the commands). Gate: `bun run check` exit 0 — typecheck + biome clean, 30184 pass · 28 skip (opt-in) · 0 fail, 2099 files. Two earlier runs each had one different timing flake under parallel load (`mcp status` ping < 75 ms; a remote-question App test), both green alone and in the final run.

## Review

*— claude-sonnet-5-5, 2026-12-23*

Self-review of the diff (see the final report). Fresh-context review not required: contained, S.
