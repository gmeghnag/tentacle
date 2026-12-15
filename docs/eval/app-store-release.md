# eval/app-store-release — what stands between TestFlight and the App Store

> **Status:** review (verdict below) — Implementation APPROVED (orchestrator, delegated by the owner)
> **Branch:** none — an `eval` is committed directly to `main` (AGENTS §10)
> **Size:** M · **Blast:** cross-module · **Suited:** Opus plan; slices per the table in Design
> **Changelog:** none (a decision record; the slices it queues carry their own fragments)

## Context

*— claude-opus-5-5, 2026-12-12*

Owner 12/12: «Ok valutazione app store» (TODO.md:668; original scope docs/TODO-done.md:242). The iPhone app (`so.tentacle.app`, iPhone only, iOS 18+) already ships to TestFlight. The question: **what exactly is still missing for an App Store release, and how long does it take?** Each item below was verified against the repo, the last build archive and the App Store Connect (ASC) API — read-only, GET requests only, nothing changed in ASC.

**Repro** (2026-12-12, `.tentacle/tmp/app-store-release/asc-read.ts`: an ES256 JWT with the owner's ASC API key, then GETs on `/v1/apps`, `appInfos`(+ageRatingDeclaration), `appInfoLocalizations`, `appStoreVersions`(+localizations, screenshot sets, review detail, build), `builds`, `preReleaseVersions`, `betaAppReviewDetail`, `appPriceSchedule`, `certificates`, `bundleIds`(+capabilities)). Output, identifiers trimmed:

```
APP {"name":"tentacle agent","bundleId":"so.tentacle.app","sku":"tentacle-ios","primaryLocale":"en-US","isOrEverWasMadeForKids":false,"contentRightsDeclaration":null,…}
APPINFO {"appStoreState":"PREPARE_FOR_SUBMISSION","appStoreAgeRating":null,…} cat undefined
INC ageRatingDeclarations {every question null, "ageRatingOverride":"NONE",…}
APPINFO-LOC {"locale":"en-US","name":"tentacle agent","subtitle":null,"privacyPolicyUrl":null,…}
VERSION {"platform":"MAC_OS","versionString":"1.0","appStoreState":"PREPARE_FOR_SUBMISSION",…}
  VLOC en-US desc 0 kw 0 support false marketing false
  REVIEWDETAIL none
  BUILD none
VERSION {"platform":"IOS","versionString":"1.0","appStoreState":"PREPARE_FOR_SUBMISSION",…}
  VLOC en-US desc 0 kw 0 support false marketing false
  REVIEWDETAIL none
  BUILD none
BUILD {"version":"16","uploadedDate":"2026-12-10…","minOsVersion":"18.0","processingState":"VALID","usesNonExemptEncryption":false}
BUILD {"version":"15",… "VALID","usesNonExemptEncryption":false}
BUILD {"version":"14",… "VALID","usesNonExemptEncryption":false}
PRERELEASE {"version":"1.0.0","platform":"IOS"}
BETAREVIEWDETAIL {"demoRequired":false,"notesLen":1289}
PRICESCHED set
CERT DEVELOPMENT 2027-10-23   (the Distribution cert is cloud-managed by automatic signing)
BUNDLEID so.tentacle.app 3 caps                     PUSH_NOTIFICATIONS, USERNOTIFICATIONS_TIMESENSITIVE, IN_APP_PURCHASE
BUNDLEID so.tentacle.app.NotificationService 1 caps
BUNDLEID so.tentacle.app.LiveActivity 1 caps
```

No screenshot set exists on either version (no `SHOTS` line). The public `tentacle.so` pages could not be fetched from this session (web fetch not permitted); their state is taken from the local site sources and `docs/ops/ios-app-release.md`, and marked so.

## Implementation

*— claude-opus-5-5, 2026-12-12*

### Load-bearing assumption

**The App Store blocker is reviewer access, not the build pipeline.** Proven: 16 builds uploaded, all `VALID`, signed for distribution by automatic signing (Repro `BUILD` lines; the export uses `method: app-store-connect`, `signingStyle: automatic`, `destination: upload` in the release script's ExportOptions), privacy manifests and export compliance pass upload validation. What is missing is metadata (all `null`/empty in the Repro) plus a way for App Review to use an app that needs a paired computer.

### Preconditions — the checklist, item by item

Legend: ✅ done · ⬜ missing · 👤 owner decision.

**1. Account and seller**

| Item | State | Evidence |
|---|---|---|
| Account type | ✅ personal (Individual) | owner decision 2026-10-23, `docs/eval/mobile-app.md:176-178` («personal Apple Developer … transferable to an organisation account if it is published as "tentacle"») |
| Seller name on the store | 👤 with a personal account the store shows the owner's legal name as seller, not «tentacle». Changing it means an organisation account (D-U-N-S, weeks) or a later account transfer. Not on the critical path. | same |
| EU DSA trader status | 👤 not readable through the API; check in ASC → Business. Without a declaration the app is not offered on EU storefronts. If declared a **trader**, Apple shows on the EU product page an address, a phone number and an email (and verifies them, which takes days); a **non-trader** shows none of that. The app is free, open source, no in-app sales: a non-trader declaration is plausible, but it is a legal self-assessment only the owner can make. | — |

**2. Distribution and push**

| Item | State | Evidence |
|---|---|---|
| Distribution cert / profiles | ✅ cloud-managed (automatic signing); builds 14–16 `VALID` | Repro |
| App IDs + capabilities | ✅ app (push, time-sensitive), NotificationService, LiveActivity | Repro `BUNDLEID` |
| Production APNs on the phone | ✅ the token's environment comes from the signature, and a store/TestFlight install (no `embedded.mobileprovision`) maps to `production` | `apps/mobile/src/push-env.ts:20-28` |
| Production APNs on the relay | ✅ per-push host from the token's `env`, both hosts pinned | `apps/relay/src/apns.ts:55-58`, `apps/relay/src/relay-core.ts:254-259` |
| Push delivered on a TestFlight build | ✅ | `docs/fix/mobile-push-envelope-from-trigger.md:12` (TestFlight build 2, real iPhone) |
| `expo-notifications` `"mode": "development"` | 🟡 harmless (the App Store export re-signs `aps-environment` to production, proven by the row above) but misleading; set `"production"` | `apps/mobile/app.json:76` |
| Notification service extension | ✅ in every archive; the release script refuses to upload if `PlugIns` ≠ `NotificationService.appex` | `apps/mobile/app.json:80-84` (`match: "notification-service"`) |
| Live Activity | ✅ NOT shipped (widget excluded: `docs/fix/store-build-no-widget.md`; the `live-activity-*` modules are imported by no screen — `grep` of `apps/mobile/src` and `App.tsx`). 🟡 but `NSSupportsLiveActivities: true` is still declared with no widget: drop it until feat/live-activity-widget (TODO.md:41) is complete | `apps/mobile/app.json:22` |

**3. Privacy**

| Item | State | Evidence |
|---|---|---|
| `PrivacyInfo.xcprivacy` | ✅ app-level manifest in the archive (UserDefaults CA92.1, FileTimestamp C617.1/0A2A.1/3B52.1, DiskSpace E174.1/85F4.1, SystemBootTime 35F9.1; tracking false; no collected types) + per-SDK bundles (React, Expo modules, SDWebImage). The project's own Swift (`modules/*/ios`, `targets/*`) calls no required-reason API (grep for UserDefaults, systemUptime, mach_absolute_time, file attributes, disk space: no match). | last archive `tentacle.app/PrivacyInfo.xcprivacy:5-46` |
| Usage strings vs requests | ✅ camera (QR + photo), microphone (dictation), photos, speech recognition, Face ID, local network — each with a purpose string. No background modes requested (no `UIBackgroundModes`; remote background notifications off), so no background-audio review risk: audio is foreground dictation/read-aloud only. | `apps/mobile/app.json:23,49-72,77`; `apps/mobile/modules/tentacle-speech/app.plugin.js:6-7`; `apps/mobile/modules/tentacle-speech/ios/SpeechCore.swift:181-247` |
| What leaves the phone | Traffic goes to the user's own computer, directly on the LAN or through the relay, end-to-end encrypted (the relay sees ciphertext). The relay holds push tokens only in memory, for rate windows (`apps/relay/src/relay-core.ts:457-464`), and writes no log of addresses (no `console.*`/file writes in `apps/relay/src`, no `log` directive in `deploy/Caddyfile.relay`). Voice is transcribed on the phone (usage string, app.json:53). Attachments go to the user's computer, never to a tentacle server. No analytics / crash SDK. ⇒ the App Privacy answer «Data Not Collected» is defensible. | as cited |
| App Privacy questionnaire | ⬜ 👤 ASC web UI only; prepared answer: Data Not Collected | `docs/ops/ios-app-release.md:17` |
| Privacy policy URL | ⬜ ASC `privacyPolicyUrl: null` (Repro). The local site's `/privacy` covers only the website, app visitors, reports and publishers — **no iPhone-app section** (`.tentacle/site/www/privacy/index.html` headings: The website / App visitors / Reports / Publishers). Needs a section on the phone app: permissions, relay, push tokens, on-device speech, no collection, third-party model providers chosen by the user (guideline 5.1.2(i)). | Repro; local site source |
| Support URL | 🟡 the page is written (`.tentacle/site/www/support/index.html`: contact `feedback@tentacle.so`, getting started, troubleshooting); ops doc says not yet published (`docs/ops/ios-app-release.md:13`) — the owner confirms it is live | — |
| Export compliance | ✅ `usesNonExemptEncryption: false` (`apps/mobile/app.json:11-13`, commit 136513cf) and on every build (Repro). The app ships its own standard crypto (Noise, ML-KEM/ML-DSA); the «exempt» answer leans on the source being public (Apache-2.0) — the owner's standing answer (ops doc:10), noted, not reopened. | — |

**4. Listing**

| Item | State |
|---|---|
| Version string | ⬜ the iOS version record is `1.0`, the builds are `1.0.0` (Repro `VERSION` vs `PRERELEASE`): set the record to `1.0.0` or no build can be attached |
| macOS version record | ⬜ a `MAC_OS` `1.0` record exists (Repro). Remove that platform (or never submit it), and turn off «iPhone app on Apple-silicon Macs» availability — never tested there |
| Screenshots | ⬜ none in ASC. Required: one iPhone 6.9" set (1320×2868 portrait; 1290×2796 also accepted), 1–10 images; smaller iPhones are scaled from it; no iPad set (`supportsTablet: false`, app.json:10). Being produced from simulator flows (ops doc:15). They must show the app in use — the demo mode below produces honest ones |
| Description, subtitle, keywords, promo text, support/marketing URL | ⬜ all empty (Repro `desc 0 kw 0 support false`) |
| Category | ⬜ not set (Repro `cat undefined`); plan: Developer Tools (ops doc:16) |
| Age rating | ⬜ every question `null` (Repro). The ops doc's «4+» is unlikely to survive honest answers: the app shows free-form text generated by a model the user configures. Answer honestly (no UGC from other users, no chat between users, no unrestricted browser; AI-generated text may contain mature themes «infrequent») and accept the computed rating — no cost for a developer tool |
| Price / availability | ✅ price schedule set (free); EU storefronts depend on the DSA item |
| Review contact + notes | ⬜ no `appStoreReviewDetail` on the version (Repro); the TestFlight beta review notes (1289 chars) are a starting point |
| Content rights | ⬜ `contentRightsDeclaration: null`: answer «no third-party content» |

**5. Guideline risks** (verified against the code; the guideline texts were not re-fetched in this session — the owner can open developer.apple.com/app-store/review/guidelines to confirm)

- **2.1 / 4.2 (the blocker):** with no paired computer the app shows only the pairing screen. A reviewer cannot run `tentacle pair`; pairing also needs a human `[y/N]` on the computer (`packages/cli/src/pair.ts:134`: «Absent = nobody can confirm, so the claim is declined») within an expiring window (`apps/mobile/src/pairing-flow.ts:166-169`).
- **4.2.3(i)** («works on its own»): a companion of desktop software — precedent (SSH / remote-desktop clients) is fine, but only if the reviewer can see it work: the demo mode answers it.
- **2.5.2** (no downloaded code): the agent runs on the user's computer; the phone executes no downloaded code. HTML artifacts are model output rendered in a `WKWebView` that is incognito, CSP-wrapped, no file access, network off unless allowed per open, scripts per open (`apps/mobile/src/artifact-viewer.ts:157-169`) — web content, not app code. Low risk; one line in the review notes.
- **1.2 (UGC):** no content from other users (one user ↔ their own computer) ⇒ the report/block duties do not apply. Say so in the notes.
- **5.1.1 / 5.1.2(i) (data, third-party AI):** the app sends nothing to an AI provider itself; the user's computer calls the provider the user chose. State it in the privacy policy and the notes.
- **Background audio:** none requested (above). **Live Activity:** not shipped (above), drop the Info.plist flag.
- **Protocol skew after launch:** the app and the daemon must share `PROTOCOL_VERSION` (`docs/ops/ios-app-release.md:22-24`). With App Review in between, a CLI release that bumps the protocol would strand App Store users for days. Handled by the release order in the decisions below.

### Design

**Reviewer access — the three options**

| | Cost | Risk | Verdict |
|---|---|---|---|
| (a) **Built-in demo mode**: «Try the demo» on the pairing screen opens a scripted computer + project + session, served in-process by a fake peer behind an in-memory `DuplexChannel` (`packages/transport/src/channel.ts:21`) that drives the SAME `RemoteClient` stack the app already uses — only a transport is added (AGENTS §7 «one session path»). Script reuses the e2e fixtures (`apps/mobile/e2e/fixtures/`, the mock model's replies). Shows transcript, tool cards, a permission ask answered on the phone, an artifact, dictation. Never persisted, never in the keychain, badged «Demo». | ≈ 4–6 days (plan, exec, e2e flow, review) | Low: no network, no key, no trust change. Apple's 2.1 accepts a built-in demo mode in place of an account (its text mentions Apple's prior approval — ask for it in the review notes). Also yields honest screenshots and a useful first-run for real users. | **Recommended** |
| (b) Hosted demo daemon the reviewer pairs with | ≈ 3–5 days + a running server | High: an always-on daemon reachable from the internet. It would have to auto-confirm pairing for unknown devices (removes the human gate at `pair.ts:134`) and either hold a model key on a server (cost/abuse) or a mock model; tools must be restricted to a throwaway sandbox (no shell beyond the container, no network egress, no secrets, wiped per review). Auto-accepting pairing weakens the pairing/identity rule of §7 «compute next to the code, identity with the user». | Rejected |
| (c) Video + notes only | ≈ 0.5 day | Medium–high: reviewers often reject 2.1 when they cannot exercise the app; each round costs days. | Kept as a **supplement** to (a) |

#### Orchestrator decisions

*(delegated by the owner: «details delegated»; none weakens an AGENTS §7 trust rule)*

- **D1 — Reviewer access = (a) built-in demo mode + a short video link in the review notes.** (b) rejected (it would weaken the pairing gate); (c) alone too risky.
- **D2 — Store metadata:** version record `1.0.0`, category Developer Tools, free, age-rating questions answered honestly (rating as computed, not forced to 4+), content rights «no», App Privacy «Data Not Collected», Mac availability off, macOS platform not submitted.
- **D3 — Release order after launch:** an app build that needs a new protocol is submitted first; the matching CLI release is published when Apple approves it (not the same day). Supporting N-1 protocol versions is a separate future eval, not a launch blocker.
- **Owner 2026-12-15 on D2/D3** (unowned-decisions audit #8): D3's order (app first, CLI after Apple approval) is kept, and so is Mac availability off until the app has been tried on a Mac. No N-1 machinery now. Later, every truly breaking protocol change will keep accepting the old shape for at least one release. That rule starts ONLY when the owner says so («sarò io a dirti quando inizieremo questo cutoff»), not automatically at launch. The app already names which side to update on a `VersionMismatch` (`apps/mobile/src/link-diagnosis.ts:207-210`).
- **D4 — Cleanup before the store build:** drop `NSSupportsLiveActivities` (app.json:22) and set `expo-notifications` mode to `production` (app.json:76) until feat/live-activity-widget is complete.

#### Decisions only the owner can take (not §7 — legal / account)

- EU **DSA status** (trader → public address/phone/email in the EU; non-trader → none) — in ASC → Business, start now (verification takes days).
- **Personal vs organisation** account (seller name = the owner's legal name unless an organisation account, weeks).
- Final **submit** OK; publishing the privacy policy and support pages on tentacle.so (site sources live outside the repo).

**Slices to queue**

| Slice | What | Size · Blast · Suited | Days |
|---|---|---|---|
| `feat/mobile-demo-mode` | D1: scripted in-process peer behind an in-memory `DuplexChannel`, «Try the demo» entry, «Demo» badge, never persisted; one Maestro flow; changelog `added` | M · cross-module · Opus plan + Sonnet exec, fresh-context review | 4–6 |
| `fix/store-build-config` | D4: app.json:22 and :76, `version: "1.0.0"` explicit; `apps/mobile/test/app-config.test.ts` pins them | S · contained · any model | 0.5 |
| site (not a repo task) | iPhone section in `/privacy`, publish `/support` | owner / orchestrator | 1 |
| ASC metadata (not a repo task) | D2 + screenshots from the demo mode + texts + review notes with the video | orchestrator via ASC API, App Privacy by the owner in the web UI | 1–2 |
| build + submit | build N (with demo mode) → TestFlight QA → submit | runbook `docs/ops/ios-app-release.md:26-33` | 1 + Apple 1–3 |

### Files

None in this eval. The slices name theirs (`apps/mobile/app.json`, `apps/mobile/src/…` for the demo peer and entry, `apps/mobile/e2e/flows/…`).

### Failure modes

- **Rejected under 2.1 despite the demo:** reply in Resolution Center with the video and the demo path; one extra round ≈ 2–4 days (in the timeline buffer).
- **DSA verification slow / trader details refused:** EU storefronts stay off; release elsewhere first and add the EU when verified (availability is per storefront).
- **Version string mismatch** (`1.0` vs `1.0.0`): no build attachable — fixed by D2 before submit.
- **Demo mode leaking into real state:** the demo computer must never reach the keychain or the computers list after exit — a test in the slice pins it.
- **Protocol skew post-launch:** D3; an old app still meets the clean `VersionMismatch` at `initialize`, never a mid-session error.

### Tests

No code here. The demo slice carries: red-first unit tests of the scripted peer (initialize → open → prompt → updates → permission ask → turn end, via the real `RemoteClient`), a test that exiting the demo leaves no stored computer, and one Maestro flow (fresh install → «Try the demo» → a full turn) — the core journey: *a reviewer on a fresh iPhone taps «Try the demo» → sees a session run with a tool ask they approve → the turn ends with an artifact*.

**Timeline (critical path):** demo mode (≈1 week) → build + QA (1–2 days) → Apple review (1–3 days, + one rejection round ≈ 3 days). Metadata, site pages, screenshots and DSA run in parallel. **Realistic: 2–3 weeks** to «Ready for Sale»; the DSA verification is the only parallel item that can outlast it.

## Execution

*— claude-opus-5-5, 2026-12-12*

Spawned as executor of this task. Nothing was built, because this is an `eval`: the Implementation lists **Files: none**, and each slice in the Design table gets its own doc and branch (AGENTS §10). Building a slice here would be production code outside the approved Implementation.

- **Load-bearing check, re-run** (same read-only script, GET only, 2026-12-12): it **holds**. `BUILD` 16/15/14 are still `processingState: "VALID"` with `usesNonExemptEncryption: false`. Both `VERSION` records (`IOS` and `MAC_OS`) are still `1.0` / `PREPARE_FOR_SUBMISSION`, with `BUILD none` and `VLOC desc 0 kw 0 support false`. `PRERELEASE` is still `1.0.0`. This matches the Repro, so no checklist item has changed.
- **Not done, on purpose:** no changelog fragment (the header says «Changelog: none»; each slice carries its own), no `protocol.d/` note, no tests and no e2e run (no code here). `TODO.md` was not touched.
- **Next:** the orchestrator queues `fix/store-build-config` and `feat/mobile-demo-mode` as their own tasks and commits this doc to `main` (the eval carve-out). The branch `eval/app-store-release` holds only this doc.

## Review

*— claude-opus-5-5, 2026-12-12*

**Verdict: GO for the App Store, after one code slice (demo mode) and a block of metadata.** The pipeline is done and proven (16 valid builds, production push delivered on TestFlight, privacy manifests and export compliance pass validation, no Live Activity shipped, no background modes). Missing: reviewer access (the only real blocker → demo mode), every ASC listing field (version string, category, age rating, description, keywords, screenshots, review notes, privacy URL), an iPhone section in the privacy policy, publication of the support page, two app.json cleanups, and the owner's DSA / account decisions.

What holds: each ✅ is backed by a Repro line or a `file:line`. What is weaker: the live tentacle.so pages and the current guideline wording were not fetched in this session (marked inline); the support-page state comes from the ops doc dated 2026-11-30. Self-review only (an eval with no code); the slices get fresh-context reviews per AGENTS §10.

## Review

*— claude-opus-5-5, 2026-12-12* (fresh-context adversarial review of `git diff main...HEAD`)

**Verdict: PASS.** The diff is this one Markdown file: no code, no protocol, no persistence, so no §7 invariant is touched and nothing to mutate. Gate: `bun run lint` clean (3634 files), `bun run typecheck` exit 0; no e2e run (no app change). Privacy scan of the diff (IPs, user/host names, `/Users/`, key ids/paths, team id): nothing found.

Citations checked against the tree and they match: `app.json:10,11-13,22,76,80-84`, `push-env.ts:20-28`, `pair.ts:134`, `pairing-flow.ts:166-169`, `artifact-viewer.ts:157-169`, `ios-app-release.md:10-33`, `mobile-app.md:176-178`, `TODO.md:41,668`. No `live-activity-*` module is imported from `src`/`App.tsx`. The mobile app uses `@tentacle/client`, so a demo `DuplexChannel` behind `RemoteClient` is a plausible single-session-path design.

- **MEDIUM — the decisions contradict the ops runbook, and no slice fixes that.** D1 rejects the hosted demo daemon, but `docs/ops/ios-app-release.md:18` (row 10) still calls it «recommended». D3 says the CLI ships *after* Apple approves, but the same doc's «Rule» (`:22-24`) and runbook step 5 (`:31`) say «the same day». Failure: the next release follows the runbook, publishes a protocol-bumping CLI the same day as it submits, and App Store users get `VersionMismatch` for the whole review window. Fix: add an ops-doc update (rows 8/10, the Rule, step 5) to the slice table, or make it as a docs carve-out commit with this eval.
- low: Execution is signed `claude-opus-5-5` but commit 4f5496aea says «exec (deepseek)». One of the two attributions is wrong, and that defeats the §10 drift tracking.
- low: «Script reuses the e2e fixtures (`apps/mobile/e2e/fixtures/`, the mock model's replies)». That folder holds workflow/artifact fixtures (`demo-note.yaml`, `run-view-*.yaml`, `escape.html`), not model replies. The demo slice's plan must find its script source on its own.
