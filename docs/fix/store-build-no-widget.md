# fix/store-build-no-widget — leave the unfinished Live Activity widget out of the iOS build

> Type: fix · Size: S · Blast: contained (build config of the iOS app; no runtime code) · Suited: any model
> Changelog: none (the Live Activity never worked on a device, so users see no change)

## Context

*— claude-opus-5-5, 2026-11-28*

The first TestFlight upload of the iPhone app (owner, launch prep 2026-11-28) was refused by App Store Connect's validation:

```
error: exportArchive Invalid Mach-O header. The __swift5_entry section is missing for the
"Payload/tentacle.app/PlugIns/liveactivity.appex" extension bundle, which prevents the
extension from running.
```

Evidence: `otool -l liveactivity.appex/liveactivity` shows `__swift5_types`, `__swift5_proto` and the other Swift sections, but no `__swift5_entry`. `apps/mobile/targets/live-activity/` holds only `LACore/` and `PushCore/` (slice L10, de134ba5); there is no SwiftUI `@main WidgetBundle`. The Expo module `modules/live-activity` does not exist either (`apps/mobile/modules` = tentacle-clock, tentacle-preview, tentacle-speech). So the Live Activity has never been shown on a device. Ad-hoc exports do not run this check, which is why it surfaced only at the first store upload.

Owner decision (28/11): (a) drop the widget from the build now and write the widget UI after the launch. Option (b), writing the views and the module now, was rejected.

## Implementation

*— claude-opus-5-5, 2026-11-28 (approved by the owner: option a)*

- **Load-bearing assumption:** `@bacons/apple-targets` 5.0.0 generates exactly the folders matched by `${root}/${match}/expo-target.config.@(json|js)`, with `root = "./targets"` and `match = "*"` as defaults (`node_modules/@bacons/apple-targets/build/config-plugin.js:17,28`). So `match: "notification-service"` generates only the Notification Service Extension.
- **Design:** in `apps/mobile/app.json`, the plugin entry becomes `["@bacons/apple-targets", { "match": "notification-service" }]`. The widget's sources stay in the repo, and its L10 tests still run (`bun run test:swift`, the target's config test).
- **Files:**
  - `apps/mobile/app.json`;
  - `apps/mobile/test/app-config.test.ts`: one test that runs the plugin's own glob with the configured options and expects `["notification-service"]`.
- **Failure modes:**
  - `apps/mobile/ios/` is generated and gitignored, and a `prebuild` WITHOUT `--clean` may keep the stale widget target. The store build therefore runs `expo prebuild --clean`, and the archive is checked for `PlugIns/` = NotificationService only.
  - A future target folder is not built until it is added to `match`. That is intended: the test pins the list.
- **Tests:** red before green. On the old `app.json` the new test received `["live-activity", "notification-service"]`. With `match` it is green.

## Execution

*— claude-opus-5-5, 2026-11-28*

As planned. Red: 1 fail (live-activity included). Green: `apps/mobile/test/app-config.test.ts` 15 pass; `bun test apps/mobile` 6093 pass / 0 fail.

## Review

*— claude-opus-5-5, 2026-11-28 (in-context: contained, S)*

The real check is the store build: the archive must contain only `NotificationService.appex`, and App Store Connect must accept it. The result is recorded below once the upload ran.

Follow-up in TODO: `feat/live-activity-widget` (the SwiftUI views, the Expo module, then the target back in `match`).

### Store build result

*— claude-opus-5-5, 2026-11-29*

- **Upload accepted.** Uploaded to App Store Connect on 29/11 at 02:42 (`** EXPORT SUCCEEDED **`, «Upload succeeded»), from main eaf3917b. This includes `fix/store-build-iphone-label` and `fix/gallery-english-local-time`, both found by the simulator QA that runs before every build.
- **The archive's `PlugIns/` holds exactly one extension,** `notificationservice.appex`: `so.tentacle.app.NotificationService`, `com.apple.usernotifications.service`. The widget is gone.
- **`UIDeviceFamily` = [1]** (iPhone only).
- **Pipeline check fixed.** The pipeline's check expected `NotificationService.appex` and stopped the first try. The bundle name is the lowercased target folder, so the check is now case-insensitive.
- **Remaining warning: «Upload Symbols Failed»** for `hermesvm.framework`. The prebuilt Hermes has no dSYM, so only crashes inside Hermes stay unsymbolicated. It does not block the build.
