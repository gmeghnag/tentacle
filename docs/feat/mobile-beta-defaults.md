# feat/mobile-beta-defaults — Figtree is the app font; compact shell rows default ON

> **Status:** implementation (APPROVED — orchestrator decisions below, owner-delegated)
> **Branch:** `feat/mobile-beta-defaults`
> **Type:** feat · **Size:** M · **Blast:** contained · **Suited:** weaker model executes; standard in-context Review (no §7 invariant touched; mobile-only, no protocol/persistence-of-sessions change)
> **Changelog:** `changelog.d/mobile-beta-defaults.changed.md` — one bullet: Figtree is now the app font (the Beta «Figtree font» switch is gone) and Compact shell rows is ON by default (still switchable in Settings → Beta).

## Context

*— claude-sonnet-5-5, 2026-12-01*

Owner (01/12 22:00): «metteremo font default figtree (togliamo proprio l'altro) e compact shell rows default true». Two Beta switches graduate:

1. **Figtree** (`docs/feat/mobile-theme-beta.md`, variant B, owner decision 2026-11-21) stops being a try-out: it is THE app font, no system-font path, no switch.
2. **Compact shell rows** (`docs/feat/shell-intent-line.md` §7) defaults ON; the switch stays; a stored explicit value wins.

**Repro (feature missing):** `rg -n "figtree: false|compactShell: false" apps/mobile/src` → `theme-beta.ts:19` (`DEFAULT_THEME_BETA = { figtree: false }`) and `shell-rows-store.ts:28` (`DEFAULT_SHELL_ROWS = { compactShell: false }`); Settings → Beta shows both switches OFF on a fresh install.

## Implementation

*— claude-sonnet-5-5, 2026-12-01*

### Load-bearing assumption

A first paint must never wait on the font. Proof: today `themeFor` returns `font: fontReady ? "figtree" : null` (`theme-beta.ts:33-41`), and `Text`/`TextInput` render a plain `RNText` when the context font is `null` (`ui/Text.tsx:26`, `AppFontContext` from `ui/app-font.ts`). The fallback is therefore already a render-path property of `Text`; the change only makes the *load* unconditional (today gated by `if (!themeSettings.figtree || figtreeReady) return;`, `App.tsx:2940`). `loadFigtree()` (`fonts-expo.ts:19`) is async and its failure is already caught (`App.tsx:2946-2949`).

### Preconditions

- The persisted switch is only read by `useAppTheme` (`App.tsx:2931-2937`) and written by `SettingsScreen` via `onThemeBeta` (`SettingsScreen.tsx:650-664`, wired `App.tsx:3745-3747`). With the switch gone nothing needs remembering, so the whole store/holder/Keychain adapter goes (`theme-settings-store.ts`, `theme-settings-expo.ts`). The old Keychain item `tentacle.theme` is simply never read again (pre-release app, owner: no migration shim; a stored `{v:2,figtree:false}` is therefore ignored by construction).
- `ShellRowsStore.write` runs only on an explicit pick (`shell-rows-store.ts:100-110`, `SettingsScreen.tsx:679`), so a stored record always IS an explicit person choice; `parse` already returns the stored boolean (`shell-rows-store.ts:49-50`) ⇒ "stored explicit value wins" needs no code, only the default changes.
- `SessionScreen` takes `compactShell` as an optional prop defaulting `false` (`SessionScreen.tsx:268,316`); `App.tsx:2209` always passes the holder's value.
- Single-broker / pod-trust / persistence-of-sessions invariants (§7) are not touched: no daemon, protocol or session-log code.

### Design

#### Orchestrator decisions

1. **Dark palette = petrol (recommended; chosen).** Today the switch also moves dark from graphite to petrol (`themeFor`: `scheme === "dark" ? petrolPalette : lightPalette`, `theme-beta.ts:37-40`); the owner chose "variant B · Figtree + abisso petrolio" as one look (`mobile-theme-beta.md:461`). «Figtree default» = that look. So `themeFor(scheme, fontReady)` always returns petrol for dark and `lightPalette` for light (the two palettes the ON branch already returns; `paletteFor`/graphite stays only if other code uses it — executor: `rg paletteFor`, delete if dead, keep `theme.ts` tests green). `paletteVariant` stays (`"petrol"` cache key; old diagram caches keyed without it stay valid by its design, `theme-beta.ts:45-50`). Not a trust rule.
2. **Delete the store, holder and Keychain adapter** (see Preconditions) rather than keeping a one-field record. `ThemeBeta`, `DEFAULT_THEME_BETA`, `ThemeSettings`, `THEME_SETTINGS`, `onThemeBeta`/`themeBeta`/`themeError` props all go. `theme-beta.ts` keeps its name (smallest diff; the face tables and `textFont` live there) but its header comment is rewritten ("the app theme", no try-out).
3. **Font load failure is not silent:** the load runs once at launch; on rejection the app stays on the system font (existing fallback) and the failure goes to the app log through the existing log seam (`src/app-log.ts`; executor finds the call convention with `rg "appLog|app-log" apps/mobile/App.tsx`), once per run. No retry loop, no banner (the Beta card that hosted `theme-error` is gone with the switch).
4. **Shell rows default ON everywhere:** `DEFAULT_SHELL_ROWS = { compactShell: true }`. The fail-safe reads (missing / unreadable / unknown-version record) now read the DEFAULT = ON, still `writable:false` for unreadable ones. Update the header comment ("a broken store never turns the beta on" → "reads the default, ON"). `SessionScreen` prop default flips to `true` to match (`SessionScreen.tsx:316`).
5. **Settings row labels stay**; the «Figtree font» row (`SettingsScreen.tsx:650-665`) is removed, «Compact shell rows» stays (its doc comment `SettingsScreen.tsx:90-92` "OFF by default" → "ON by default").
6. **Assets/licence stay** (`assets/fonts`, `OFL.txt`, `NOTICE`); only the README line "for the Settings → Beta 'Figtree font' try-out" (`assets/fonts/README.md:1`) is reworded.
7. **Mockup kit:** `tools/mockup-kit/index.html:30,158,191` carries a «Figtree (petrol beta)» checkbox and `kit.js:71` defaults `font = "system"`. Make the kit's default font `figtree`, drop the checkbox, and make `dark` render the petrol tokens (`THEMES` at `index.html:37` already lists `petrol`; fold it into `dark`). Regenerate with `bun run mockup-kit` (`package.json:22`) and commit the generated files.

### Files

In dependency order:
- `apps/mobile/src/theme-beta.ts` — drop `ThemeBeta`, `DEFAULT_THEME_BETA`; `themeFor(scheme, fontReady)`; keep `AppFont`, `Theme`, faces, `textFont`.
- delete `apps/mobile/src/theme-settings-store.ts`, `theme-settings-expo.ts`, `test/theme-settings-store.test.ts`.
- `apps/mobile/src/shell-rows-store.ts` — default + comments.
- `apps/mobile/src/screens/SessionScreen.tsx:316` — prop default.
- `apps/mobile/src/screens/SettingsScreen.tsx` — remove the Figtree row, `themeBeta/themeError/onThemeBeta` props + the `theme-error` Banner (`:683-690`), `ThemeBeta` import (`:23`).
- `apps/mobile/App.tsx` — `useAppTheme` becomes: `figtreeReady` state + one mount effect calling `loadFigtree()`; `themeFor(useColorScheme(), figtreeReady)`; remove imports (`:126` stays, `:246` adjusted, `:248` and `THEME_SETTINGS` import dropped), the props at `:3745-3747`, the `AppTheme.settings/error/select` fields.
- `apps/mobile/assets/fonts/README.md`, `NOTICE` (wording only if it names the switch).
- `docs/feat/mobile-theme-beta.md`, `docs/feat/shell-intent-line.md` §7 — add a dated "Superseded by mobile-beta-defaults" note (switch removed / default ON); do not rewrite history.
- `tools/mockup-kit/{index.html,kit.js}` + regenerated `generated/*` via `bun run mockup-kit`.
- `apps/mobile/e2e/flows/36-theme-beta-shots.yaml`, `38-running-row.yaml`, and the matching blocks in `apps/mobile/e2e/run.ts:2039-2070,2186`.
- `changelog.d/mobile-beta-defaults.changed.md`.

### Failure modes

- Font not loaded yet (first paint, slow disk): `font: null` ⇒ plain `RNText`; flips to Figtree on `figtreeReady` (live re-render, as today). Converges.
- Font load rejects: stays on system font for the run; one app-log line; next launch retries. No crash, no banner.
- Old stored `{v:2,figtree:false}` (or `true`): never read ⇒ everyone gets Figtree. Leftover Keychain item is inert.
- Compact: stored `{v:1,compactShell:false}` ⇒ OFF (explicit pick wins); stored `true` ⇒ ON; missing ⇒ ON; unreadable/unknown version ⇒ ON, writable:false (a pick still applies for the run, write refused as today); a pick made while the read is in flight wins (`shell-rows-store.ts:122`, unchanged).
- Dark users on graphite (switch OFF before) see petrol — the intended look change (decision 1).

### Tests

Red before green on each (run on current `main` code first):
- `test/theme-beta.test.ts`: `themeFor("dark", false)` is `petrolPalette` + `font:null`; `themeFor("dark", true)` is `petrolPalette` + `"figtree"`; light likewise `lightPalette`; `themeFor(null, …)` (no scheme) — pin the chosen result. Red: signature differs / graphite today.
- `test/shell-rows-store.test.ts`: `DEFAULT_SHELL_ROWS` is `{compactShell:true}`; null record ⇒ ON/writable; unreadable (`"{"`, unknown `v:2`, non-boolean) ⇒ ON, `writable:false`, write refused; stored `{v:1,compactShell:false}` ⇒ OFF (explicit wins) and stored `true` ⇒ ON; holder before `load` reads ON.
- `test/settings-beta.test.ts`: replace the «Beta → Figtree font» block (`:83-116`) with absence assertions (`beta-theme-figtree`, `onThemeBeta`, `THEME_SETTINGS` gone from `SettingsScreen`/`App`) and a presence assertion that `useAppTheme` loads the font unconditionally and calls `themeFor(useColorScheme(), figtreeReady)`; keep the compact-shell row assertions. `test/theme-fonts.test.ts` / `text-seam*.test.ts` stay green unchanged (the `null` fallback path is the invariant they pin).
- Mutation (§9): flip `DEFAULT_SHELL_ROWS` back to `false` and `themeFor` dark back to graphite ⇒ the tests above must fail; revert.
- **E2E (Maestro, light + dark each, via `_shot.yaml`):** `36-theme-beta-shots` rewritten to shoot the screens (settings → Beta card, session list, a session) with NO toggle taps — evidence that Figtree + petrol is the default and the switch is absent (`assertNotVisible id: beta-theme-figtree`). `38-running-row`: phase "38-default" now runs with compact ON and Figtree (no taps); the second phase turns `beta-compact-shell` OFF (assertVisible `checked: false` first, proving the default) and shoots the running row + a settled shell row (`$ cmd` line visible) light + dark. Rename env/shot ids in `run.ts` accordingly. Needs the simulator sweep before the next iOS build (memory: simulator QA before build); screenshots land in the owner evidence set.
- Gate: `bun run check` (typecheck includes `tsc -p apps/mobile`).

## Execution

*— claude-sonnet-5-5, 2026-12-01*

**Load-bearing check:** held. `Text`/`TextInput` already fall back to `RNText` on a `null` font (`ui/Text.tsx`, `AppFontContext`); `loadFigtree()` is async and its rejection is now handled in `useAppTheme`. Worktree had no mobile deps: ran `bun install --frozen-lockfile` first (the first "red" run failed on a missing `@noble/hashes`, not on assertions; the real red run came after).

**As built (in order):**
1. Tests first, RED on old code (5 assertion failures: `shell-rows-store` ×3, `theme-beta` ×2): `test/shell-rows-store.test.ts` (default ON, explicit stored false/true wins, unreadable/unknown → ON + writable:false, holder before load ON), `test/theme-beta.test.ts` (`themeFor(scheme, fontReady)`: dark=petrol, light/null/undefined=light, font null until ready), `test/settings-beta.test.ts` (Figtree block replaced by absence + unconditional-load + log + compact-switch-kept assertions), `test/pairing-guards.test.ts` (adapter list lost `theme-settings-expo.ts`).
2. `src/theme-beta.ts`: dropped `ThemeBeta`/`DEFAULT_THEME_BETA`, `themeFor(scheme, fontReady)`. `src/shell-rows-store.ts`: default `true` + comments. `SessionScreen.tsx` prop default `true`. `SettingsScreen.tsx`: Figtree row, `theme-error` Banner, 3 props, import removed. `App.tsx`: `useAppTheme(): Theme` = one mount effect `loadFigtree()`, failure → `APP_LOG.log("warn","client-error",{source:"font",…})` once; `AppShell` takes `Theme`; props removed. Deleted `theme-settings-store.ts`, `theme-settings-expo.ts`, its test.
3. Docs: superseded notes in `mobile-theme-beta.md`, `shell-intent-line.md` §7; `assets/fonts/README.md` line 1 (no `NOTICE` file exists). Mockup kit: `phone()` default font `figtree`, `dark` renders the `petrol` tokens, checkbox + `petrol` theme entry dropped from `index.html`; `bun run mockup-kit` regenerated (only `kit-data.json` changed). Changelog fragment `changelog.d/mobile-beta-defaults.changed.md`.
4. E2E: `36-theme-beta-shots` rewritten (no taps; `assertNotVisible beta-theme-figtree`, compact `checked: true`; shot ids `36-default-*`; relaunch/OFF half removed). `38-running-row`: phase `38-default` untouched flow, second phase asserts compact `checked: true`, taps it OFF, asserts `false`, phase `38-compact-off`. `run.ts` comments only (keys unchanged).

**Drift from plan:** (a) log kind: `AppLogKind` has no `"font"`, so `"client-error"` with `source:"font"` is used (no new kind); (b) `paletteFor` kept — still used by `theme.ts` consumers/tests (`artifact-card-render.test.ts`); (c) plan's 38 «assert `checked:false` first» contradicts default ON — asserts `true` first, then OFF; (d) no extra «settled shell row» shot was added to 38 (existing detail shots cover it); (e) a separate «settled `$ cmd`» assertion was not added.

**Mutations (reverted, re-green):** `DEFAULT_SHELL_ROWS` → false: 3 fails in `shell-rows-store`. `themeFor` dark → graphite `darkPalette`: 1 fail in `theme-beta`.

**Evidence:** `bun test` (settings-beta, theme-beta, shell-rows-store, pairing-guards, theme-fonts, theme, mockup-kit) green; `tsc -p apps/mobile` clean; biome clean on touched files. E2E: `GATE PASS — 1 passed` for `36-theme-beta-shots` (run 1796159309078) and for `38-running-row` (run 1796159710503), iOS 26 sim 0B43D716.
**Unverified:** e2e RED on main was not run (needs a second iOS build); the red is carried by the unit assertions. Other flows that may assume compact OFF (shell `$ cmd` rows) were not run — the full gate will show them. Full `bun run check` left to the orchestrator.

## Review

*— claude-opus-5-5, 2026-12-01*

Verdict: PASS. Diff main...HEAD read; lint clean, typecheck clean (all 4 projects), 47 tests green (settings-beta, theme-beta, shell-rows-store, pairing-guards). Font load is unconditional and async; `Text` falls back on a null font, so first paint never waits. A stored explicit compactShell value still wins. No dead refs to the deleted store (only a stale `scripts/test-timings.json` entry, harmless). The executor's mutations are credible. Not run by me: the full e2e gate. Flows 23 and 51 were not checked for a compact-ON dependency.
