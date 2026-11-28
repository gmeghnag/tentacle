# fix/store-build-iphone-label — English label for the Figtree switch; iPhone-only launch build

> Type: fix · Size: S · Blast: contained (one label + one app.json flag; no logic) · Suited: any model
> Changelog: none (the app is not published yet)

## Context

*— claude-opus-5-5, 2026-11-28*

The simulator QA before the first external TestFlight build (`.tentacle/tmp/qa-2811-testflight/REPORT.md`, main 686c1e6d) failed for two reasons:

1. Settings → Beta shows «Tema Figtree (prova)». It is an Italian try-out label in an English app, so a reviewer reads it as a placeholder (`apps/mobile/src/screens/SettingsScreen.tsx:653,657`).
2. `apps/mobile/app.json:10` declares `supportsTablet: true`, but no iPad layout has ever been QA'd, and Beta App Review may open the app on an iPad.

Owner decisions (28/11):
- rename the switch to «Figtree font»;
- launch iPhone-only. iPad support can be added later, whereas removing it after an App Store release is restricted.

## Implementation

*— claude-opus-5-5, 2026-11-28 (approved by the owner)*

- **Load-bearing assumption:** the label is presentation only. The switch is found by `testID="beta-theme-figtree"` (flow 36) and its state lives in `theme-settings-store.ts`, so renaming changes no behaviour.
- **Files:**
  - `SettingsScreen.tsx`: `title` and `accessibilityLabel`;
  - the comments in `theme-beta.ts`, flow 36 and `assets/fonts/README.md`;
  - `app.json`: `supportsTablet: false`.
- **Tests (red before green):**
  - `settings-beta.test.ts` expects the new label;
  - `app-config.test.ts` pins `supportsTablet === false`.
- **Failure mode:** expo prebuild maps `supportsTablet: false` to `TARGETED_DEVICE_FAMILY = 1`. The store build checks this in the archived Info.plist (`UIDeviceFamily` = [1]).

## Execution

*— claude-opus-5-5, 2026-11-28*

As planned.
- Red: 2 fail (label, supportsTablet).
- Green: `settings-beta.test.ts` + `app-config.test.ts` 28 pass / 0 fail.

`docs/feat/mobile-theme-beta.md` keeps the old name on purpose: it records history.

## Review

*— claude-opus-5-5, 2026-11-28 (in-context: contained, S)*

No logic changed. The gate on main and the store build's `UIDeviceFamily` check are the real checks.
