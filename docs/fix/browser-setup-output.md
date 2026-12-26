# fix/browser-setup-output — `tentacle browser setup` points only to the Web Store

> **Status:** review
> **Branch:** `fix/browser-setup-output`
> **Size:** S · **Blast:** contained · **Suited:** any model; standard Review
> **Changelog:** `changelog.d/browser-setup-output.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-26*

The extension is on the Chrome Web Store (id `aebggkkfniebcmpflpbfhbognboocjji`; store copy 0.2.1, 0.6.0 submitted 2026-12-26). Owner decisions 2026-12-26 (binding): (1) `setup` points ONLY to the store and drops everything superfluous; internal paths stay visible in `status`; setup still writes the unpacked folder, unadvertised; the guide documents the unpacked route as an alternative; (2) a release guard so the store copy never silently falls behind.

**Repro (before):** `installBrowser` on macOS printed `host wrapper:`, `host manifest:`, `extension:`, `next: chrome://extensions → Developer mode → Load unpacked…`, `(already loaded…)`, `or install it from the Chrome Web Store…`, `(keep only one…)`; Linux added a `not found — skipped` line per absent browser and «on Linux tentacle does not start the browser»; Windows `registry (…)` and «start Chrome by hand».

## Implementation

*— claude-sonnet-5-5, 2026-12-26*

**Load-bearing assumption:** only text changes; the files written (wrapper, manifests, registry, unpacked folder) are unchanged — pinned by the existing install tests, which still read the files.

**Design.**
- `installBrowser` returns exactly `browser: ready` / `next: install the extension from the Chrome Web Store:` / `  <store url>` / `then check: tentacle browser status` on all three OSes (`packages/cli/src/browser-install.ts`, `setupLines`). The URL comes from `BROWSER_EXTENSION_STORE_ID`.
- `statusBrowser` = state lines + `browserPathLines`: `host wrapper`, `host manifest` (named per browser on Linux), `registry (…)` (Windows), `extension (unpacked)`. Path lines come AFTER the state lines (callers index `[1]`).
- Dropped lines, each justified: the per-browser `not found — skipped` (noise; absent browsers are simply not listed by status); «start your browser by hand» (Linux/Windows) — NOT kept in setup because the line setup ends with sends the user to `status`, which already says it when the link is down (test: Linux status). Nothing else is genuinely needed in setup.
- «already set up»: `browser: already set up` + the two state lines; when the link is not running it adds the same store pointer (`next:` + `then check:`); no paths.
- Release guard (`scripts/release-plan.ts`, same pattern as `STORE_BUILDS_PATH`): `apps/browser-extension/store-version.json` `{version, state: review|live, date}`, strict parse; `extensionStoreGate` REFUSES when `manifest.json`'s version ≠ recorded (message names `dist/tentacle-browser-extension-<v>.zip` and `scripts/browser-extension-pack.ts`), WARNS when state is `review`. Wired in `scripts/release.ts` before the gate/any write. Seed: 0.6.0 / review / 2026-12-26.

**Files.** `packages/cli/src/browser-install.ts`; `scripts/release-plan.ts`, `scripts/release.ts`; `apps/browser-extension/store-version.json`; `docs/guide/browser.md`; changelog fragment; tests below.

**Failure modes.** Manifest bumped without upload → release refused. Record in `review` → warning only. Malformed record / unknown state → refused (strict parse). Linux with no browser → unchanged (exit 1, nothing written). Unknown store id (`undefined`) cannot happen: it is a constant.

**Tests.** `packages/cli/test/browser-setup-output.test.ts` (new): exact four lines on macOS/Linux/Windows, unpacked folder still written, command output, already-set-up, status paths per OS. Updated: `browser-install.test.ts`, `browser-setup.test.ts`, `browser-install-windows.test.ts` (old output assertions → status). `scripts/test/release.test.ts`: gate unit (pass/warn/refuse), strict parse, `runRelease` refuse/warn/pass, and the tracked record == the real manifest version.

## Execution

*— claude-sonnet-5-5, 2026-12-26*

1. Wrote the new output test first: RED on the property (received the 7–15 old lines, expected 4).
2. Implemented; the new test file green (9); nine old tests asserting the old output were rewritten to read the paths from `status`.
3. Guard written with its tests; non-vacuity by mutation: `if (false)` in the refuse branch → 2 fail (gate unit + runRelease refuse); `state === "never"` → 2 fail (warn unit + runRelease warn); changing the `next:` line → 4 fail. All reverted.
4. Guide: store as the main Install step, unpacked route as an alternative, stale «0.16.0» wording removed, status lines documented.

**After (real CLI, temp HOME + `TENTACLE_CONFIG_DIR`, macOS, Chrome never opened):**
```
$ tentacle browser setup
browser: ready
next: install the extension from the Chrome Web Store:
  https://chromewebstore.google.com/detail/aebggkkfniebcmpflpbfhbognboocjji
then check: tentacle browser status
$ tentacle browser setup          # second run
browser: already set up
native host: installed
chrome link: not running (…)
next: install the extension from the Chrome Web Store:
  https://chromewebstore.google.com/detail/aebggkkfniebcmpflpbfhbognboocjji
then check: tentacle browser status
$ tentacle browser status
native host: installed
chrome link: not running (…)
host wrapper: <tmp>/c/browser/host
host manifest: <tmp>/h/Library/Application Support/Google/Chrome/NativeMessagingHosts/so.tentacle.browser.json
extension (unpacked): <tmp>/c/browser/extension
```

Gate (full install): `bun run typecheck` clean, `bun run lint` clean (0), `bun run test` → 30718 pass, 29 skip (opt-in), 0 fail. (An install with `--filter '!@tentacle/mobile'` left mobile modules missing and showed spurious typecheck/test failures; unrelated, gone with a full install.)

Live use: not applicable beyond the above (output text and a release script; the real-store install is the owner's).

## Review

*— (pending)*

## Review

*— claude-sonnet-5-5, 2026-12-26 (fresh context, same model family as the executor: shared blind spots possible)*

**VERDICT: APPROVE**

Gate: `bun run check` → 30718 pass, 29 skip (opt-in), 0 fail (2162 files); typecheck and lint clean.

**Findings (all nits, none blocking)**
1. `scripts/release-plan.ts` `extensionStoreGate`: compares only the manifest version with the record. Extension code changed WITHOUT a manifest bump passes the guard (the store copy is then stale with the same number). Out of this fix's spec; a possible follow-up is a hash of the packed assets.
2. The `live` state is set by hand in `store-version.json`; nothing verifies the store. Acceptable (a stale file can only make the guard stricter: any manifest ≠ record version refuses).
3. Error path unchanged: `BrowserInstallError` (no browser) still exits 1 with its own message, nothing written; verified in the diff (only success output changed).

**Output:** the four lines are exact and identical on macOS/Linux/Windows (`setupLines`, a single code path). Nothing lost: `status` = state lines + `browserPathLines` (wrapper, manifest per browser on Linux, registry on Windows, unpacked folder). The «start the browser by hand» note is covered by `status` when the link is down. «already set up» adds the store pointer only when the link is not running.

**Mutations (reverted, tree clean):** guard refuse branch → `if (false)`: 2 fail (gate unit + runRelease refuse). `then check:` line changed: 5 fail in `browser-setup-output.test.ts`. The executor's other mutations (warn state, `next:` line) were not repeated.

**Attacks tried:** (a) stale record: record ≠ manifest → refused; record = manifest with state `review` → only a warning; (b) malformed/unknown key/unknown state → refused by the strict parse; (c) order: guard runs before the gate and any write in `runRelease`; (d) Linux with no browser → unchanged failure; (e) callers indexing `status` lines `[1]` → state lines stay first.

**Docs/changelog:** guide has the store as the main step and the unpacked route as an alternative; the fragment follows the naming rule.

**Executor:** followed red-first, did mutation checks, honest about the mobile-filter noise.
