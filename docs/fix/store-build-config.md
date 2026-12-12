# fix/store-build-config — Store build config: no Live Activities flag, production push, explicit version

> **Status:** implementation (APPROVED, orchestrator decisions below)
> **Branch:** `fix/store-build-config`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet executor, standard in-context Review
> **Changelog:** none (store-build config only; no user-visible behaviour — the TestFlight build already behaves the same at runtime)

Type: fix · Size: S · Blast: contained · Suited: Sonnet.

## Context

*— claude-sonnet-5-5, 2026-12-12*

`docs/eval/app-store-release.md` D4 (owner «ok» 2026-12-12) asks for three cleanups of `apps/mobile/app.json` before the first App Store build:

1. `ios.infoPlist.NSSupportsLiveActivities: true` (`apps/mobile/app.json:22`) declares a feature that is incomplete: the widget target is not generated (`@bacons/apple-targets` is scoped with `match: "notification-service"`, `app.json:82-84`; pinned by `app-config.test.ts` "prebuild generates ONLY the notification-service target"). Shipping the flag without the widget half-announces a feature (eval row: no Live Activity ships).
2. `expo-notifications` plugin `mode: "development"` (`app.json:76`) is misleading for a store build. The eval records it as harmless (the App Store export re-signs `aps-environment` to production) but wrong to leave. The app never trusts this value at runtime: it reads the signed binary's `aps-environment` (`src/push-env.ts`, `src/push-expo.ts`), so the change moves no runtime logic.
3. `expo.version` is absent from `app.json:1-6`, so the marketing version is implicit (Expo defaults it). The store listing needs `1.0.0` stated.

**Pre-existing tests that pin the old values (must be updated, not added alongside):**
- `apps/mobile/test/app-config.test.ts` — "NSSupportsLiveActivities is on, and the FrequentPushes variant is not" asserts `true`.
- `apps/mobile/test/pairing-guards.test.ts:135` — `expect(plugin?.[1].mode).toBe("development")`.

**Repro (red):** the new/changed assertions below fail on current `main`: `infoPlist.NSSupportsLiveActivities` is `true`, mode is `"development"`, `expo.version` is `undefined`.

## Implementation

*— claude-sonnet-5-5, 2026-12-12*

**APPROVED** (owner delegated details 2026-12-12; no AGENTS §7 trust rule is touched — no protocol, persistence, broker or pod/laptop trust surface).

### Load-bearing assumption

Dropping the flag and flipping the mode change only the *requested* build config; runtime push-environment detection already derives from the signed `aps-environment` entitlement (`apps/mobile/src/push-env.ts:6`, `push-expo.ts:21`; test comment `pairing-guards.test.ts:131-134`). So nothing in JS depends on `mode`. And no source under `modules/`, `targets/` or `src/` reads `NSSupportsLiveActivities` (grep: only `app.json` and the tests). Executor re-confirms both greps before editing.

### Preconditions

- `ios.infoPlist` keeps its other keys (`NSLocalNetworkUsageDescription`, `NSAppTransportSecurity`, `app.json:23-26`); only line 22 goes.
- The `live-activity` target folder stays in the tree (the feature continues in `feat/live-activity-widget`); it is not generated because of the `match` scope (`app.json:82-84`). Its own test ("the widget extension target is declared…", `app-config.test.ts` L10 block) keeps passing: it reads the target config, not the plist.
- `NSSupportsLiveActivitiesFrequentUpdates` stays absent (existing assertion kept).
- Existing test pins unaffected: keychain groups, time-sensitive entitlement, `supportsTablet`, export compliance, `usesNonExemptEncryption` (`app.json:11-13`).

### Design

Orchestrator decisions (recommended option chosen in each):

- **Live Activities flag:** delete the key (not `false`). Absent = not declared; the test flips to `toBeUndefined()`, which also catches a re-added `false`/`true`. When `feat/live-activity-widget` completes it re-adds the key together with its widget generation and flips the test.
- **Mode:** `"production"` for the single `app.json` (there is no separate dev config; dev builds already sign their own `aps-environment`, and the app reads the signature, so dev/TestFlight pushes keep working).
- **Version:** add top-level `"version": "1.0.0"` under `expo` (Expo writes it to `CFBundleShortVersionString`). Build number stays managed by the existing build pipeline (no `buildNumber` / `eas.json` exists in the repo — `find` found no `eas.json`); not touched.
- **Test shape:** update the two stale pins; add a version pin. The `pairing-guards` mode assertion moves to `"production"` and its explanatory comment is kept (mode is the request, the signature is the truth).

### Files

1. `apps/mobile/test/app-config.test.ts` — extend the `appJson` type with `version?: string` (on `expo`); rewrite the "NSSupportsLiveActivities is on…" test to "is NOT declared" (`toBeUndefined()` for both `NSSupportsLiveActivities` and `…FrequentUpdates`); add a describe "store build config (fix/store-build-config)" with: version is exactly `"1.0.0"`, expo-notifications mode is `"production"` (found via `plugins.find(Array.isArray && [0]==="expo-notifications")`).
2. `apps/mobile/test/pairing-guards.test.ts:135` — `"development"` → `"production"`.
3. `apps/mobile/app.json` — remove line 22; line 76 `"production"`; add `"version": "1.0.0"` after `"slug"`.
4. `docs/fix/store-build-config.md` — Execution/Review filled by the executor/reviewer.

### Failure modes

- **A stale pin elsewhere** goes red in the gate: the executor greps `NSSupportsLiveActivities|"development"` over `apps/mobile` and fixes every pin (only the two above were found).
- **Push on a dev build after mode change:** none — the app reads the signed entitlement, not the mode (see assumption). A dev build signed `development` still registers on the sandbox environment.
- **Half-shipped widget:** with the flag gone and the target not generated, no extension and no declaration ship; a re-add of only the flag fails the new `toBeUndefined()` test.
- **Version drift:** `version` pinned to exactly `"1.0.0"`; bumping it later is a deliberate test edit.

### Tests

Red first (on current `main`, before touching `app.json`): the three new/changed assertions fail on the *value* assertions (`true` vs `undefined`, `"development"` vs `"production"`, `undefined` vs `"1.0.0"`), not an import error. Then edit `app.json` → green. Non-vacuity by mutation (§9): re-add the key / set mode `development` / delete version, each turns exactly its test red; revert. Narrow runs: `bun test apps/mobile/test/app-config.test.ts apps/mobile/test/pairing-guards.test.ts`. No journey test (single-principal build config, no cross-client path).

### Validation (native build)

- **Not verifiable in the planner's worktree:** `apps/mobile/node_modules` is not installed, so neither `expo config` nor a prebuild ran here; nothing about the generated plist/entitlements is claimed as verified by this plan.
- **Executor, if feasible without upload** (scratch dir `.tentacle/tmp/store-build-config/`, never in the tree): install mobile deps, run `expo prebuild --platform ios --no-install` with output to the scratch dir (or `expo config --type prebuild --json`), then check (a) generated `Info.plist` has no `NSSupportsLiveActivities` and has `CFBundleShortVersionString` = `1.0.0`; (b) the app entitlements contain `aps-environment` = `production`. If it cannot run (deps/CocoaPods/signing), record exactly that in Execution: "config pinned by tests; prebuild not run". No archive, no upload, no App Store Connect change.

## Execution

*— claude-sonnet-5-5, 2026-12-12*

- Load-bearing greps re-run: `NSSupportsLiveActivities` only in `app.json` + tests; no `src/`/`modules/`/`targets/` reader; `mode` read nowhere in JS. Holds.
- Red (tests edited first, `app.json` untouched): `Received: true` (flag), `Expected "1.0.0" / Received undefined`, `Expected "production" / Received "development"` ×2 (app-config + pairing-guards) — value assertions, not import errors.
- Green: `app.json` — flag removed, mode `production`, `"version": "1.0.0"` after slug. `bun test app-config pairing-guards`: 34 pass, 1 fail.
- The 1 fail ("prebuild generates ONLY the notification-service target") is environmental: `@bacons/apple-targets` cannot be resolved because `apps/mobile/node_modules` is not installed in this worktree; it fails identically before my edits (seen in the red run). Not caused by this change.
- Mutation: the red run above is the mutation of the old values (flag `true`, mode `development`, version absent), each turning exactly its test red; reverting to the new values is green.
- Biome on the 3 touched files: clean.
- Prebuild/`expo config` NOT run (mobile deps not installed): "config pinned by tests; prebuild not run". E2E simulator gate not run (no native change that the JS tests don't pin; no upload).
- Changelog: none, as the plan states. No drift from Implementation.

## Review

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate (narrow): `app-config` + `pairing-guards` 35 pass / 0 fail (the earlier env failure is gone). `bun run lint` clean; `bun run typecheck` clean. Full suite not re-run (the diff is app.json + 2 test files).
- The diff matches Implementation: flag removed, mode `production`, `version` `1.0.0`. The other pins (`FrequentUpdates` absent, target scope, entitlements) are untouched.
- Premises TRUE: no JS reads `mode` or `NSSupportsLiveActivities`. `push-env.ts` and `push-expo.ts` read the signed `aps-environment`; the e2e files mention it only in comments.
- Attacks: (1) stale pins elsewhere in `apps/mobile`: none found. (2) dev/simulator push depending on `mode`: none, the runtime reads the signature. (3) flag re-added as `false`: `toBeUndefined()` catches it.
- Not verified: mutation not re-run (Execution's red run of value assertions covers it); prebuild/plist output and the simulator gate were not run.
- Executor: on plan, honest about the env failure.

*— claude-opus-5-5, 2026-12-12*
