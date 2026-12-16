# fix/privacy-manifest-device-id — App privacy manifest declares Device ID

> **Status:** implementation (APPROVED)
> **Branch:** `fix/privacy-manifest-device-id`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** Sonnet, standard in-context Review
> **Changelog:** none (store metadata, no visible behaviour)

## Context

*— claude-sonnet-5-5, 2026-12-16*

The owner's App Privacy form (published 2026-12-16) declares **Device ID**, used for **App Functionality**, **not linked** to the user, **no tracking** (the APNs push token the phone hands to the relay). The app's own `PrivacyInfo.xcprivacy` must agree. The generated file (`apps/mobile/ios/tentacle/PrivacyInfo.xcprivacy`, `ios/` is generated and untracked) has `NSPrivacyCollectedDataTypes` = empty array today, and `apps/mobile/app.json` has no `expo.ios.privacyManifests` (the `ios` block, `app.json:9-33`, has none). Must merge before build 19.

**Repro:** `ls apps/mobile/ios` in this worktree fails (not generated here); the executor runs a clean `expo prebuild --platform ios` (in `.tentacle/tmp/privacy-manifest-device-id/`, a copy of `apps/mobile`) and reads the generated `PrivacyInfo.xcprivacy`: expect `NSPrivacyCollectedDataTypes` empty. Paste the output here.

## Implementation

*— claude-sonnet-5-5, 2026-12-16*

**Status: APPROVED** (owner delegated the details; no AGENTS §7 trust rule is touched).

### Load-bearing assumption

Expo's `privacyManifests` config **merges** into the template's PrivacyInfo rather than replacing it. Proven by source, `@expo/config-plugins@58.0.10` (the version `expo 58.0.17`, `apps/mobile/package.json:14`, resolves), `build/ios/PrivacyInfo.js`:
- `withPrivacyInfo` reads `config.ios?.privacyManifests` and is a no-op when absent (l.55-59).
- `setPrivacyInfo` parses the EXISTING file at `<ios>/<project>/PrivacyInfo.xcprivacy` and calls `mergePrivacyInfo(parsed, manifests)` (l.68-70).
- `mergePrivacyInfo` pushes a new collected type if its `NSPrivacyCollectedDataType` is absent, else unions its purposes (l.116-125); API types likewise union by type and reason (l.105-114); `NSPrivacyTracking` = config value ?? existing (l.103).

So the existing accessed-API entries (UserDefaults CA92.1; FileTimestamp C617.1, 0A2A.1, 3B52.1; DiskSpace E174.1, 85F4.1; SystemBootTime 35F9.1) survive, and **no need to restate them** (restating would only duplicate-risk and drift with Expo upgrades). Still confirmed empirically in Execution (step 2), because the template-copy-before-mod order is not visible in this file.

### Preconditions

- `app.json` is plain JSON read by the existing config test (`apps/mobile/test/app-config.test.ts:25-39`, typed `appJson.expo.ios`); the type needs a `privacyManifests?` field.
- No other plugin in `app.json` (`expo-notifications`, `@bacons/apple-targets` etc.) writes `NSPrivacyCollectedDataTypes` that would conflict; the empty array on the generated file confirms none does today (check again in the prebuild diff).

### Design

Add to `expo.ios` in `apps/mobile/app.json`:

```json
"privacyManifests": {
  "NSPrivacyTracking": false,
  "NSPrivacyCollectedDataTypes": [
    {
      "NSPrivacyCollectedDataType": "NSPrivacyCollectedDataTypeDeviceID",
      "NSPrivacyCollectedDataTypeLinked": false,
      "NSPrivacyCollectedDataTypeTracking": false,
      "NSPrivacyCollectedDataTypePurposes": ["NSPrivacyCollectedDataTypePurposeAppFunctionality"]
    }
  ]
}
```

#### Orchestrator decisions

1. **Merge, don't restate the API reasons** (recommended, chosen): the plugin merges (above); the executor verifies by prebuild. Fallback only if the prebuild shows replacement: restate the seven reasons listed in the brief.
2. **Declare only Device ID.** Matches the owner's published form exactly; no other data type is added.

### Files

1. `apps/mobile/test/app-config.test.ts` — red test first (new `describe("privacy manifest (fix/privacy-manifest-device-id)")`, plus the `privacyManifests?` field in the `appJson` type).
2. `apps/mobile/app.json` — the block above.
3. This doc (Execution/Review).

No changelog fragment (internal store metadata).

### Failure modes

- **Plugin replaces instead of merges** → API types vanish from the manifest → App Store Connect warns (ITMS-91053). Caught by the prebuild check in Execution; fallback in decision 1.
- **Typo in a constant** (`NSPrivacyCollectedDataTypeDeviceID` / the purpose key) → Apple rejects the upload. The test pins the exact strings.
- **Manifest and form drift later** (a new data type added to the app without the manifest) → out of scope; noted as debt.
- **Stale generated `ios/`**: `ios/` is generated and untracked; the owner's build 19 must come from a clean prebuild (a stale `ios/` would carry the old file; merge still applies on re-prebuild, since the file is read and merged idempotently — sets, not appends).

### Tests

`apps/mobile/test/app-config.test.ts`, red before green (on the property assertion, not an import error):
1. `ios.privacyManifests.NSPrivacyTracking` is exactly `false`.
2. `NSPrivacyCollectedDataTypes` has exactly one entry that deep-equals the Device ID object above (type, `Linked: false`, `Tracking: false`, purposes `[AppFunctionality]`). Mutation: change `Linked` to true or drop the entry → fails.
3. No collected type has `Tracking: true` and no `NSPrivacyTrackingDomains` is declared (the form says no tracking).

Verification outside the unit test (Execution): clean `expo prebuild` → the generated PrivacyInfo contains the Device ID entry AND the four API types (UserDefaults, FileTimestamp, DiskSpace, SystemBootTime) with the reasons above; after build 19, the archive's `tentacle.app/PrivacyInfo.xcprivacy` too (owner/orchestrator, needs the Mac build).

## Execution

*— claude-sonnet-5-5, 2026-12-16*

1. **Load-bearing check (static): holds.** This worktree has no mobile deps, so I installed `@expo/config-plugins@58.0.10` in `.tentacle/tmp/privacy-manifest-device-id/cp` and read `build/ios/PrivacyInfo.js`. `setPrivacyInfo` parses the existing file (l.68-70), and `mergePrivacyInfo` unions API types and collected types (l.105-125). `NSPrivacyTracking` = config ?? existing (l.103).
2. **Red:** added the `privacyManifests?` type plus 3 tests in `apps/mobile/test/app-config.test.ts`. Run on the old `app.json`, all 3 failed on the property assertions (`manifests` undefined, expected `[]` vs 1 entry).
3. **Green:** added the block to `apps/mobile/app.json` `expo.ios` (biome-formatted). 25 pass.
4. **Mutation:** `Linked` set to true → the exact-entry test failed; reverted.
5. **Changelog:** `changelog.d/privacy-manifest-device-id.changed.md`. The plan said none; the owner's brief asked for one fragment.

**Drift / unverified:**
- 1 test, "prebuild generates ONLY the notification-service target", fails in this worktree with `Cannot find module '@bacons/apple-targets/package.json'`. The mobile deps aren't installed, so it failed before my change too.
- The empirical `expo prebuild` check (Device ID entry plus the API types in the generated file) was NOT run, because expo is not installed here. Verify it with a clean `expo prebuild --platform ios` on a machine with the deps, then read `PrivacyInfo.xcprivacy`.

## Review

*— (reviewer)*

## Review

*— claude-opus-5-5, 2026-12-16*

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate: `app-config.test.ts` 26 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Diff has no owner IP, user name, host or key path.
- Mutation: `Linked` true in app.json → exact-entry test fails (1 fail); reverted, tree clean.
- Premise: the Expo merge semantics (`mergePrivacyInfo`) were NOT re-verified here (the mobile deps are absent); the empirical `expo prebuild` check is still owed (Execution says so). Not a blocker for a store-metadata-only change; verify before build 19.
- Attacks: privacy leak scan (none); tracking-domain / Linked drift (pinned by tests); §7 invariants (none touched). No mobile e2e run: a plist-only change with no runtime effect.
- Nit: the plan said "changelog: none", but a fragment was added at the owner's request; harmless.
- Executor: honest about the unverified prebuild.
