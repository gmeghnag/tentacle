# fix/ios-export-compliance-key — Declare standard-only encryption in the iOS build

> **Status:** implementation (APPROVED 2026-12-10)
> **Branch:** `fix/ios-export-compliance-key`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** Sonnet (contained S: standard in-context Review)
> **Changelog:** `changelog.d/ios-export-compliance-key.fixed.md` (one bullet, written at Execution)

## Context

*— claude-sonnet-5-5, 2026-12-10*

Every TestFlight build stops at `MISSING_EXPORT_COMPLIANCE` until someone answers
the export-compliance question in App Store Connect by hand. Build 2 was cleared
through the API (`usesNonExemptEncryption=false`), from the owner's build-1 answer
«standard algorithms only». The owner confirmed on 2026-11-29 «sì, e anche in
futuro»: the answer is permanent, so it belongs in the build, not in a manual step
(`TODO.md` item **fix/ios-export-compliance-key**).

The app has no `ITSAppUsesNonExemptEncryption` today: `apps/mobile/app.json:7-30`
has no `ios.config` and `infoPlist` (`:18-24`) does not set the key.

**Repro:** `grep -n "usesNonExemptEncryption" apps/mobile/app.json` prints nothing
(2026-12-10). The executor also records the prebuilt Info.plist before the edit
(see Tests, check 2).

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

### Load-bearing assumption

Expo maps `expo.ios.config.usesNonExemptEncryption` to the Info.plist key
`ITSAppUsesNonExemptEncryption`. Proven in
`@expo/config-plugins/build/ios/UsesNonExemptEncryption.js:28-31` (the
`infoPlistProperty` / `expoConfigProperty` pair) and `:32-44`: `getUsesNonExemptEncryption`
reads `config.ios.config.usesNonExemptEncryption`, returns `null` when unset (no
change), and otherwise writes the value as `ITSAppUsesNonExemptEncryption`. A boolean
`false` is written as `<false/>`, i.e. «NO».

### Preconditions

- The key must not also be set by hand in `ios.infoPlist`: the plugin is built with
  `createInfoPlistPluginWithPropertyGuard` (`:28`), which warns when both are present.
  `app.json:18-24` has no such key, so there is no conflict.
- The app's own `infoPlist` is the only one that matters: App Store Connect asks
  the question per uploaded app build. The two extension targets (`targets/*`) keep
  their generated plists. No code, protocol, persistence or terminal path is touched
  (no AGENTS §7 invariant applies).
- The claim itself is the owner's: only standard algorithms (TLS, system CryptoKit,
  the Noise/ML-KEM primitives through Apple's own frameworks per `docs/feat/pq-ios-cryptokit.md`).
  Recorded here so the declaration is auditable. If a non-standard algorithm is ever
  added, this flag must be revisited. The test comment says so.

### Design

Add `"config": { "usesNonExemptEncryption": false }` inside `expo.ios` in
`apps/mobile/app.json`. Nothing else. Prebuild then emits
`ITSAppUsesNonExemptEncryption = false` and App Store Connect no longer asks.

### Files

1. `apps/mobile/app.json`: new `ios.config` block (after `supportsTablet`).
2. `apps/mobile/test/app-config.test.ts`: widen the `appJson` type
   (`ios.config?: { usesNonExemptEncryption?: boolean }`, `ios.infoPlist?`) and add a
   `describe` block (see Tests).
3. `changelog.d/ios-export-compliance-key.fixed.md`: one bullet, e.g.
   `- **TestFlight builds no longer wait for an export-compliance answer.** The iOS app now declares that it uses only standard encryption, so every new build is ready to test without a manual step in App Store Connect.`

### Failure modes

- **Key left unset or set to `true`:** every build is stuck at `MISSING_EXPORT_COMPLIANCE`
  (or demands documents). Pinned by the test (strict `=== false`, not truthiness).
- **Key also hand-written in `infoPlist`:** the guard warns and the two could diverge.
  Pinned by a test asserting `infoPlist` does not define it.
- **Misspelt property:** Expo ignores it silently, and the plist gets nothing. Check 2
  (real prebuild) catches this where the JSON test cannot.
- **Version skew / compat:** none; `app.json` is read at build time only.

### Tests

Red before green (§9), in `apps/mobile/test/app-config.test.ts`:

1. `ios.config.usesNonExemptEncryption` is exactly `false` (mutation: delete the
   block, or set `true`, and the test fails). Red first on the unedited `app.json`,
   on the assertion itself.
2. `ios.infoPlist` does not itself define `ITSAppUsesNonExemptEncryption` (single source).
3. Non-vacuity of the mapping, not just the JSON: call the real
   `setUsesNonExemptEncryption` from `@expo/config-plugins` (resolved through the
   mobile package like the existing `@bacons/apple-targets` glob lookup) with
   `appJson.expo` and `{}`, and expect `{ ITSAppUsesNonExemptEncryption: false }`.
   This proves the config path is the one Expo reads. If the package cannot be
   resolved from `apps/mobile`, drop this test and rely on check 4.
4. **Manual verification (not in the gate), run in
   `.tentacle/tmp/ios-export-compliance-key/`:** `bunx expo prebuild --platform ios --no-install`
   in a scratch copy of `apps/mobile` (the `ios/` folder is generated, not tracked),
   then `plutil -p ios/tentacle/Info.plist | grep ITSAppUsesNonExemptEncryption`
   must print `=> 0`. Paste the output into Execution. The next TestFlight upload
   confirms it in App Store Connect (build shows no compliance prompt).

#### Orchestrator decisions

- **Property location:** `ios.config.usesNonExemptEncryption` (recommended, chosen)
  vs a hand-written `ios.infoPlist.ITSAppUsesNonExemptEncryption`. Chosen: the first,
  as the TODO spec names it, it is the Expo-native form, and it is typed.
- **Scope:** app target only (chosen); the extensions are not given the key, since
  App Store Connect asks per app build, not per embedded extension.
- None of these weakens an AGENTS §7 trust rule, so the plan is APPROVED.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

- **Load-bearing check: NOT re-runnable here.** This worktree has no `apps/mobile/node_modules`
  or `@expo/config-plugins`, so `UsesNonExemptEncryption.js` could not be re-read. The mapping
  rests on the plan's citation and on Expo's documented `ios.config.usesNonExemptEncryption`.
  Not contradicted by anything in the code.
- **Red:** `grep usesNonExemptEncryption apps/mobile/app.json` was empty. The new test failed
  on the assertion (`Expected: false, Received: undefined`).
- **Green:** `apps/mobile/app.json:10-12` gets the `ios.config` block. Test types widened
  and a `describe("export compliance …")` block with 2 tests added in
  `apps/mobile/test/app-config.test.ts`. Both pass. Biome is clean on both files.
- **Mutation:** with the value set to `true`, the `=== false` test fails (1 pass, 1 fail).
  Reverted to `false`.
- **Drift:** Tests check 3 (real `setUsesNonExemptEncryption` call) was dropped, as the plan
  allows, because the package is not resolvable. Check 4 (real prebuild + `plutil`) was
  not run for the same reason. **Unverified:** the Info.plist output. Verify with
  `bunx expo prebuild --platform ios --no-install` in a scratch copy where deps are installed,
  then `plutil -p ios/tentacle/Info.plist | grep ITSAppUsesNonExemptEncryption` → `=> 0`.
  Otherwise the next TestFlight upload confirms it.
- **Pre-existing failure:** in `app-config.test.ts`, the test "prebuild generates ONLY the
  notification-service target" fails here on the unresolvable `@bacons/apple-targets`
  (deps missing). It is not caused by this change.
- Changelog: `changelog.d/ios-export-compliance-key.fixed.md`.

## Review

*— (reviewer)*

### Round 1

No HIGH/MEDIUM findings. `app-config.test.ts` 21 pass, lint clean, typecheck clean. The diff is `app.json` +3 lines, 2 tests and a changelog fragment, with no §7 invariant touched and no private data. The Expo key mapping (`ios.config.usesNonExemptEncryption` to `ITSAppUsesNonExemptEncryption`) is the documented Expo behavior. It is not re-verified here (`@expo/config-plugins` is not installed), and the prebuild plist check remains unrun (low). The next TestFlight upload confirms it. I did not run the e2e gate: the change is an Info.plist key only, with no runtime path.

*— claude-opus-5-5, 2026-12-10*
