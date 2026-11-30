# iOS app release — plan and runbook

Living checklist for shipping the tentacle iPhone app (`apps/mobile`, bundle `so.tentacle.app`, iPhone only, iOS 18+): what is done, what is next, and the steps to repeat for every app update. Private details (review contact, credentials) live outside the repo; this file names only where they are kept.

## Status (2026-11-30)

| # | Item | State |
|---|---|---|
| 1 | Internal TestFlight (group `tentacle-testers`) | ✅ builds 1–3; build 3 = protocol 29, matches release v0.10.0 |
| 2 | Export compliance | ✅ `usesNonExemptEncryption = false` set per build (standing owner answer) |
| 3 | Public TestFlight: external group `Public beta`, public link (cap 1000), beta texts, review details | ✅ set; build 3 submitted to Beta App Review 30/11 15:02 — waiting |
| 4 | Feedback address `feedback@tentacle.so` | ✅ alias → owner (Forward Email) |
| 5 | `tentacle.so/support` page | 🟡 written (`.tentacle/site/www/support/`), not yet published |
| 6 | Privacy policy covering the iPhone app (camera, microphone, photos, speech, local network, Face ID, push via the relay) | ⬜ today `/privacy` covers only published apps |
| 7 | App Store screenshots, 6.9" (1320×2868) | 🟡 being produced from simulator flows (kept outside the repo with their regeneration steps) |
| 8 | App Store version record: version string 1.0.0 (builds are 1.0.0), category Developer Tools, age rating 4+, free, description / keywords / promo text / support + marketing + privacy URLs | ⬜ |
| 9 | App Privacy questionnaire (App Store Connect web UI only) | ⬜ owner, with prepared answers |
| 10 | Reviewer access (the app needs a paired computer) | ⬜ decision: demo video + a sandboxed demo daemon with a pairing line valid during review (recommended) |
| 11 | Build 4 + release v0.11 together (protocol 31 on main ≠ 29 on build 3) | ⬜ after the launch |
| 12 | Submit for App Store review | ⬜ owner's final OK |

## Rule: app and daemon move together

The app and `tentacle daemon` must speak the same `PROTOCOL_VERSION` (a mismatch is refused at `initialize`). Every protocol bump on `main` means: a new iOS build AND a tentacle release, shipped together, and the owner's own daemon restarted on the new binary. Before shipping, compare `packages/protocol/src/version.ts` at the build's commit and at the release tag.

## Runbook — every app update

1. **Gate:** full mobile e2e gate on `main` (`scripts/e2e-gate.sh`, two simulators) + a simulator QA sweep with screenshots of every mobile change since the last build.
2. **Build + upload:** archive with a clean `expo prebuild`, upload with the App Store Connect API key (automatic build number); check the archive has the notification service extension.
3. **Compliance:** set `usesNonExemptEncryption = false` on the new build once it is VALID.
4. **TestFlight:** add the build to `tentacle-testers`; for `Public beta`, add a "What to Test" text and submit the build to Beta App Review (a new build of an already approved version is usually approved quickly).
5. **Release pairing:** if the protocol moved, cut the tentacle release (`bun run release`) the same day, push the tag, then restart the owner's daemon.
6. **App Store:** new version record (version string = the build's), "What's New", screenshots only if the UI changed (regenerate with the steps kept next to them), submit with the owner's OK.

## Where things are

- App Store Connect API: Admin key (file kept in the owner's keys folder; App Manager is not enough for uploads).
- Texts for TestFlight and review notes, review contact: owner's private notes, outside the repo.
- Support page source: `.tentacle/site/www/support/index.html` (site sources are local, published by copying to the server).
