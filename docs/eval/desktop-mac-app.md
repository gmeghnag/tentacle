# eval/desktop-mac-app — one signed «Tentacle.app» for macOS: one install, one onboarding, grants that survive updates

> **Status:** review (eval verdict below; owner questions open)
> **Branch:** none — an `eval`, committed directly to `main` (AGENTS §10)
> **Type:** eval · **Size:** — · **Blast:** nil · **Suited:** Opus
> **Changelog:** none (no code)

## Context

*— claude-opus-5-5, 2026-12-18*

### Why this eval exists

Owner, 2026-12-18 (verbatim): «valutiamo anche se per una cosa di user friendly
creare una app per macOS che embeddi tutto così l'utente non deve dare permessi
per click/tentacle-desktop in 3 posti diversi e gli basta solo installare l'app
… per un utente non esperto sarebbe molto più facile partire a utilizzare il
tutto».

What triggered it, the same day: on the second test Mac the owner had to accept
a series of «X wants to use Y» prompts, then add the helper by hand in three
Privacy & Security panes. On his own Mac, after build 20, he had to grant the
helper again. `docs/eval/desktop-macos27-permissions.md` (same day) records the
macOS 27.3 side: the old Accessibility grant is now «System & App Protection
Override», reached only through **+** and a file picker, behind a consent sheet
that lists «Read, Change, Delete, and Export All Your Data».

(«click» in the owner's sentence is not a tentacle component; nothing in this
repo carries that name. This eval covers what tentacle itself ships: the CLI and
daemon `tentacle`, the desktop helper `tentacle-desktop`, the voice helper
`tentacle-voice` and the media sidecar.)

### The questions this eval decides

- **Q1** Can ONE app reduce the grants? What does Developer ID signing and
  notarization require, and what breaks with ad-hoc signing today?
- **Q2** Which shape: a menu-bar app embedding everything, a signed helper app
  only, or something else? Where the daemon runs, how the TUI and the phone
  reach it, updates, uninstall.
- **Q3** What a non-expert sees from download to first task (with ≥2 mockup
  ideas as text; the mockups follow `docs/MOCKUP-BRIEF.md` later).
- **Q4** Cost, size, risks, failure modes, and what changes for today's CLI
  users.

### Evidence

**Repro** (2026-12-18, this Mac, macOS 27.3, `main` at 60ff1fc1d; scratch dir
`.tentacle/tmp/desktop-mac-app/`). Read-only:

```sh
codesign -d -r- dist/tentacle-desktop
#  # designated => cdhash H"1ac062be92203bae65c47d5aa846f46e23749fc4"
codesign -dv dist/tentacle-desktop 2>&1 | grep -E "Identifier|Signature|flags|Team"
#  Identifier=dev.tentacle.desktop
#  CodeDirectory v=20400 size=1741 flags=0x2(adhoc) hashes=49+2 location=embedded
#  Signature=adhoc
#  TeamIdentifier=not set
codesign -d -r- dist/tentacle
#  # designated => cdhash H"db624120d7449fd3fe33ff6f1d072c92d7560be8"
#  Identifier=tentacle-555549444c4c44c855553144a17a6d257e6b6e91   (Signature=adhoc)
ls -la dist/ | awk '{print $5, $9}'
#  115334272 tentacle   791552 tentacle-desktop   7924848 tentacle-media-sidecar   397776 tentacle-voice
curl -fsSL -o probe.txt https://example.com/ && xattr -l probe.txt
#  (nothing: a curl download carries no com.apple.quarantine attribute)
```

What it shows: the helper's **designated requirement is its cdhash**. The
`--identifier dev.tentacle.desktop` that `scripts/desktop-build.ts:84` passes
does not enter the DR. Every rebuild has a new cdhash (S0 measured two builds of
one source as not byte-identical, `desktop-build.ts:15-18`), so to TCC every
build is a new app. That is the owner's re-grant after build 20. It is also why
`install.sh` keeps an installed helper whose `--version` matches
(`scripts/install.sh:135-172`), and why `status` carries the «toggle it off and
on» hint (`packages/cli/src/desktop-cmd.ts:136-147`).

**Public sources** (read 2026-12-18):

- Apple TN3127, «Inside Code Signing: Requirements»:
  <https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements>.
  Quotes: «Ad hoc signed code … has a DR but it's tied to that specific version
  of the code. In both cases macOS can't reliably track the identity of the
  code.» and «macOS solves this problem by recording your app's DR in its
  database of apps authorized to access the microphone. Each time your app
  tries to access the microphone, macOS checks that this version of the app
  satisfies the original DR.»
- Apple, «Notarizing macOS software before distribution»:
  <https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution>.
  Requirements: a «Developer ID» certificate (not ad hoc), «Enable the Hardened
  Runtime capability for your app and command line targets», a secure
  timestamp, no `com.apple.security.get-task-allow`. Deliverables: apps, UDIF
  disk images, flat installer packages, ZIP archives.
- Apple, «Customizing the notarization workflow»:
  <https://developer.apple.com/documentation/security/customizing-the-notarization-workflow>.
  Quote: «Although tickets are created for standalone binaries, it's not
  currently possible to staple tickets to them.» A ZIP cannot be stapled
  either: staple the items inside it.
- Apple, `com.apple.security.cs.allow-jit`:
  <https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.allow-jit>.
  The Hardened Runtime forbids `MAP_JIT` memory without it, and it names «the
  fast path of JavaScriptCore» as a user. Bun runs on JavaScriptCore.
- Bun, «Codesign a single-file JavaScript executable on macOS»:
  <https://bun.sh/guides/runtime/codesign-macos-executable>. It lists five
  entitlements (`allow-jit`, `allow-unsigned-executable-memory`,
  `disable-executable-page-protection`, `allow-dyld-environment-variables`,
  `disable-library-validation`). It does not mention notarization or
  `--options runtime`.
- Apple, `SMAppService`:
  <https://developer.apple.com/documentation/servicemanagement/smappservice>.
  Quote: «In macOS 13 and later, use SMAppService to register and control
  LoginItems, LaunchAgents, and LaunchDaemons as helper executables for your
  app … `register()` … so it can begin launching subject to user approval.»
- Apple Account Help, «Create Developer ID certificates»:
  <https://developer.apple.com/help/account/certificates/create-developer-id-certificates/>.
  Up to five Developer ID Application certificates; **Account Holder** role (or
  an Admin with the cloud-managed Developer ID access). Quinn's «The Care and
  Feeding of Developer ID»: <https://developer.apple.com/forums/thread/732320>.
- Sparkle: <https://sparkle-project.org/documentation/> and
  <https://sparkle-project.org/documentation/publishing/>. Developer ID plus an
  EdDSA signature on each update archive (`sign_update`), and an appcast feed.

**Not verified here** (each is one experiment, see Review R6): notarizing a
`bun build --compile` binary under the Hardened Runtime; which name and icon
TCC shows for a helper nested in an app bundle; which TCC prompts the daemon
triggers once launchd starts it instead of Terminal (Files & Folders, Local
Network); whether a Developer ID helper keeps its 27.3 override across an
update in practice (TN3127 says it should).

## Implementation

*(empty until the eval is promoted — AGENTS §10)*

## Execution

*(empty until the eval is promoted)*

## Review

*— claude-opus-5-5, 2026-12-18*

### R1 — Q1: what one app can and cannot do about the grants

**What it cannot do.** TCC has one switch per service, and no app can grant
itself one (`Setup.swift:7-10` already records that the person must click). The
helper needs three: System & App Protection Override (AX reading and acting),
Input Monitoring (the person-pause tap), and Screen & System Audio Recording
(window list, shots, live video). See the table in
`desktop-macos27-permissions.md` R1. The voice helper adds Microphone (and
speech recognition, `native/voice-mac/Sources/TentacleVoice/Capture.swift`) once
it is used. **One app does not make three toggles into one.** Any copy that
promises «one permission» would be false.

**What it can do**, and this is most of the pain the owner described:

1. **One identity, granted once for good.** Today each grant is keyed to a cdhash
   (Repro above), so each rebuild costs the whole round again, and on 27.3 that
   includes the scary sheet. A Developer ID signature with a stable identifier
   gives a DR of the form «identifier X and certificate from team T», which
   every later build satisfies. TN3127 says this is how the privacy database
   follows an app across versions. **This is the single biggest win, and it
   does not need an app**: `desktop-build.ts --signed` already exists
   (`scripts/desktop-build.ts:76-93`, it refuses non-Developer-ID identities);
   CI just does not use it (`.github/workflows/build.yml:131-133`, «a Developer
   ID identity is the follow-up debt»).
2. **One place, guided.** One window with the three rows. Each row has a plain
   reason and an «Open» button that deep-links to its pane, and the window
   re-checks the grant every ~1.5 s, as `desktop-setup-view.ts:15-17` already
   does for the CLI, and ticks the row when it lands. No terminal, no
   `tentacle desktop setup`, no reading «NOT granted».
3. **A real name and icon in System Settings.** Today the person looks for a
   bare `tentacle-desktop` binary with ⌘⇧G in a file picker
   (`desktop-macos27-permissions.md` R4). With an app, the picker shows
   «Tentacle» in /Applications, which is easy to find. Even simpler: the user
   **drags the app icon from the onboarding window into the pane's list**,
   which System Settings accepts for these lists. (Drag-and-drop into the
   27.3 override list is not verified: R6-c.)
4. **No first-launch «unidentified developer» wall.** A notarized, stapled app
   opens with one standard «downloaded from the Internet» confirmation.

**What ad-hoc breaks, exactly:**

- Every update → new cdhash → every grant silently stops matching. The pane
  still shows the old entry ticked, so the person sees «ON» and the tools say
  «no permission» (`desktop-cmd.ts:136-147`). On 27.3 the fix is the full
  override sheet again.
- An ad-hoc app downloaded through a browser carries the quarantine attribute,
  and Gatekeeper refuses it outright on recent macOS. The person has to go to
  Privacy & Security → «Open Anyway», which is no path for a non-expert. Today
  this is avoided only because `curl | sh` downloads carry no quarantine (Repro).
- No managed capability, no provisioning profile, no Sparkle key rotation (that
  needs a Developer ID app, Sparkle docs).

**What Developer ID plus notarization requires** (Apple's list above, mapped to
our build):

| Requirement | Today | What changes |
|---|---|---|
| Developer ID Application certificate | none; the owner has an Apple developer account and App Store Connect API keys | the **Account Holder** creates one certificate (max 5); it lives in the build Mac's Keychain, and in CI as an encrypted secret, never in the repo |
| Hardened Runtime (`--options runtime`) on every executable | only on the `--signed` path (`desktop-build.ts:86`, `desktop-sidecar.ts:85-87`) | on by default for release |
| Entitlements | none | `tentacle` (bun): at least `com.apple.security.cs.allow-jit`, probably the five in Bun's guide; to be measured, keeping the fewest that run (R6-a). Helper (Swift) and sidecar (Go): none expected |
| Secure timestamp (`--timestamp`) | only on `--signed` | default for release |
| No `get-task-allow` | not set | unchanged |
| Submit with `notarytool` | none | `notarytool submit --key … --key-id … --issuer …` with an App Store Connect API key (the Admin key already exists; the key file stays in the Keychain / CI secret) |
| Staple | none | staple the `.app` and the `.dmg`. **Bare binaries cannot be stapled** (Apple, above), so the CLI-only tarball stays unstapled. It does not need to be, because `curl` sets no quarantine |

**Verdict R1:** an app cannot reduce three switches to one. It can make them
one guided screen, granted **once per Mac rather than once per update**, with a
findable name. The «once» part comes from Developer ID signing, which is worth
doing even without the app.

### R2 — Q2: the shapes

All shapes keep AGENTS §7 intact by construction: the app is **lifecycle and UI
around the same binaries**. It does not run a second agent loop or open a
second session path. It does not own a permission broker, and it writes no
session file. The TUI, the phone and the app's own windows reach the same
`tentacle daemon` through the same RPC stack. The desktop helper keeps being
spawned by the daemon over stdio, self-disclaimed
(`native/desktop-mac/Sources/TentacleDesktop/Disclaim.swift:6-16`).

#### (a) «Tentacle.app»: a menu-bar app that embeds everything (recommended, in two steps)

```
Tentacle.app/Contents/
  MacOS/Tentacle                        Swift menu-bar app (LSUIElement): onboarding, status, pair, update, quit
  Helpers/Tentacle Desktop.app/         the desktop helper as a nested bundle (own bundle id, own icon)
     Contents/MacOS/tentacle-desktop    the same binary as today
     Contents/MacOS/tentacle-media-sidecar
  Helpers/tentacle-voice
  Resources/bin/tentacle                the bun-compiled CLI + daemon (115 MB)
  Library/LaunchAgents/so.tentacle.daemon.plist   (SMAppService.agent)
  Frameworks/Sparkle.framework
```

- **Daemon:** a LaunchAgent registered with `SMAppService.agent(plistName:)`
  (macOS 13+; the helper already needs 14, `native/desktop-mac/Package.swift:11`).
  It runs `tentacle daemon` in the person's own GUI session, which is the only
  place desktop control may run (`docs/feat/desktop-control.md:123-130`, «a
  login item»). It is the «home» daemon, working in a folder the person picks at
  onboarding (default `~/Tentacle`). A daemon is per project (`<configDir>/daemon/<projectKey>/`
  lock, AGENTS §7), so the TUI started in other folders keeps auto-starting
  its own daemons exactly as today (`packages/cli/src/serve-start.ts:298-327`).
  The app does not change that. The phone reaches the home daemon through the
  relay as today.
- **The helper in its own nested bundle.** TCC then lists «Tentacle Desktop»
  with an icon, not a bare `tentacle-desktop`. Because the helper disclaims, the
  grant is its own and not Terminal's or the daemon's. That is the property
  `desktop-control-d2.md` decision 1 chose for safety (lines 218-221), and it
  is kept. The daemon must find it: `desktopHelperCandidates`
  (`packages/cli/src/desktop-link.ts:215-226`) looks beside `execPath` and in
  `<configDir>/desktop/bin/`, so a third candidate
  (`<execPath>/../../../Helpers/Tentacle Desktop.app/Contents/MacOS/tentacle-desktop`)
  is a one-line change with a test row.
- **TUI:** the app offers «Install the `tentacle` command» on first launch. This
  is a symlink in `~/.local/bin` (or `/usr/local/bin` with one admin prompt) to
  `Resources/bin/tentacle`. The TUI is unchanged.
- **Pairing:** the app's «Pair a phone» window shows the QR and the compare code
  and has the host's «Yes» button. It drives the existing `pairCommand` through
  the same seam the TUI uses (`packages/cli/src/pair-feed.ts:1-12`: «No pairing
  step is re-implemented here»). The rule «the host's `y` is the only thing that
  turns a claim into a device» (`pair.ts:9-12`) becomes the app's button,
  unchanged. A machine-readable pair mode for a non-Ink host is the one new
  seam this needs.
- **Updates:** Sparkle 2 (appcast plus an EdDSA signature on each archive,
  on top of Developer ID). It replaces the whole bundle atomically, so the CLI,
  the helper and the sidecar always move together, which removes the version
  skew `install.sh` guards against today (`scripts/install.sh:135-172`). `tentacle
  update` must defer: `installManager` already says «not mine» for scoop/winget
  (`packages/cli/src/update-plan.ts:103-112`, used at `update.ts:318`). Adding
  `"app"` (execPath under `.app/Contents/`) makes it print «updated by
  Tentacle.app». The pod binaries stay as today (`tentacle update` fetches them;
  the app triggers that after its own update).
  Alternative: a self-update in Swift that reuses our release assets and
  SHA256SUMS. It is smaller, but it re-implements what Sparkle gets right
  (atomic swap, relaunch, delta updates, signature). Not recommended.
- **Uninstall:** «Quit and remove» in the menu: `SMAppService.unregister()`,
  remove the CLI symlink, then drag to the Trash. Sessions and config in
  `<configDir>` are kept unless the person ticks «also delete my sessions».
  The TCC entries stay in System Settings until removed by hand (true of every
  Mac app); the uninstall window says so.

**In two steps,** because the first step alone fixes most of the owner's pain:

- **Step 1 (shape b below, as a stage):** Developer ID plus notarization for the
  helper, a signed nested «Tentacle Desktop.app» with the onboarding window,
  installed by `install.sh` as today. No daemon change, no Sparkle.
- **Step 2:** the outer Tentacle.app (LaunchAgent, Sparkle, pair window, dmg).

#### (b) Keep the CLI install; ship only the helper as a signed app with onboarding

`curl | sh` installs `tentacle` as today, plus `~/Applications/Tentacle Desktop.app`
(Developer ID, notarized, stapled). `tentacle desktop setup` just opens that
app, whose window does the three rows. The daemon stays started by the TUI or by
hand.

- **For:** small (the Swift helper already has AppKit and a status item,
  `StatusItem.swift`, `main.swift:81-82`); grants survive updates; no new
  install channel; nothing changes for current CLI users.
- **Against:** the non-expert still needs a terminal for the install, the
  pairing and the daemon. That does not meet the owner's «gli basta solo
  installare l'app».

#### (c) Others considered

- **A `.pkg` installer** that drops the CLI in `/usr/local/bin` plus the helper
  app. It needs an admin password, there is no menu-bar presence, and updates
  still go through the CLI. It adds friction compared with (a) and gains
  nothing.
- **Homebrew cask.** Fine as a *second* channel for (a) later, but it is not
  for a non-expert.
- **Mac App Store.** Ruled out. The App Sandbox forbids the AX control, the
  event tap and spawning arbitrary tools that tentacle is made of.
- **One process** (app = daemon = helper). It would merge the helper's TCC
  identity into the daemon, so every approved shell command's child would
  inherit screen capture and AX. That is the exact thing `desktop-control-d2.md`
  decision 1 rejected. Ruled out.

**Recommendation R2:** (a), reached through (b) as step 1.

### R3 — Q3: what the non-expert sees, end to end

1. **Download.** tentacle.so → «Download for Mac» → `Tentacle.dmg` (Developer
   ID, notarized, stapled). Drag to Applications.
2. **Open.** macOS: «"Tentacle" is an app downloaded from the Internet. Are you
   sure you want to open it?» → Open. This is the only Gatekeeper prompt.
3. **Welcome** (one window): pick the language (follows the Mac), the
   working folder (default `~/Tentacle`), and the model (an existing key, or
   the onboarding's provider flow). The «Start in background at login»
   switch registers the LaunchAgent. If macOS shows «Login item added» or
   asks for approval in Login Items, the window says why, in one line.
4. **Permissions: one screen, three rows**, each with a state on the right
   (a text label «Granted» / «Missing», never colour alone, owner
   colour-blind), an «Open» button and one plain reason:
   - **Screen & System Audio Recording**: «so tentacle can see the windows you
     lend it» / «per vedere le finestre che gli presti».
   - **Input Monitoring**: «only to notice when *you* touch the mouse or
     keyboard, and stop; nothing you type is recorded» / «solo per accorgersi
     quando *tu* tocchi mouse o tastiera e fermarsi; nulla di ciò che scrivi
     viene registrato» (true: the tap is `.listenOnly`, `Control.swift:667-690`).
   - **System & App Protection Override** (macOS ≥ 27.3; «Accessibility»
     before): «so tentacle can click and type in the apps you lend it». Under it
     sits the **honest box** that prepares the person for the sheet, using
     `desktop-macos27-permissions.md` R4's copy: macOS will say the app could
     read, change and export all your data and control your Mac. «That is what
     this permission allows, and the warning is fair. tentacle uses it only in
     the apps you lend it, asks before each new app, shows its icon while it
     acts, and pauses when you touch the mouse or keyboard.» Plus «If System
     Settings freezes on that sheet, quit it: the grant is usually saved».
   The rows tick live as each grant lands. «Skip for now» is allowed: the
   desktop group is then offered read-only or not at all, as today
   (`desktop-wire.ts:737-753`), and the menu shows «2 of 3 permissions».
5. **Pair the phone.** A QR plus the compare code. The person scans with the
   tentacle app, checks that the code matches, and clicks «Yes, it's my phone».
6. **First task.** «Try it»: one suggested task with a visible result, for
   example «Open TextEdit and write a shopping list», with TextEdit lent for
   this one task. The person watches the indicator and the ask. «Open a
   terminal instead» links to the TUI for developers.

**Mockup ideas** (to be drawn later per `docs/MOCKUP-BRIEF.md`, ≥2 variants,
everything new marked «nuovo»):

- **M1 «Checklist»:** one 520-pt window with a left column of steps (Welcome ·
  Permissions · Phone · Try it) and, on the right, the current step. The
  permissions step is three full-width rows (icon, name, one-line reason,
  state text, «Open» button), with the honest box expanded under the override
  row. Minimal, no inset rounded cards (owner taste).
- **M2 «Side by side with System Settings»:** the onboarding window docks
  itself as a narrow panel beside System Settings, which opens on the right
  pane. It shows **only the current row** and a large draggable app icon:
  «Drag this into the list on the right, then confirm». It moves to the next
  row by itself when the grant lands. Fewest decisions per screen; the riskiest
  to build (window placement, drag target on 27.3 unverified).
- **M3 (menu bar, after onboarding):** the tentacle octopus in the menu bar.
  The menu shows the state («Ready · 3/3 permissions · phone paired»), Pair a
  phone…, Open terminal, Check for updates, Pause desktop control, Quit. A
  missing grant after a macOS update turns the first line into «Desktop
  control needs a permission again → Fix…», which reopens step 4.

### R4 — Q4: cost and size

| Item | Estimate |
|---|---|
| Bundle size | ≈ 125 MB unpacked (the CLI 115 MB, sidecar 7.9 MB, helper 0.8 MB, voice 0.4 MB, measured above, plus Sparkle ≈ 3 MB). The dmg compresses it; how much is not measured |
| Step 1 (signed helper app plus onboarding window, CI signing plus notarization) | M · cross-module (`desktop-build.ts`, `build.yml`, `install.sh`, `desktop-link.ts` candidates, Swift onboarding window). Sonnet plan, fresh review |
| Step 2 (outer app, LaunchAgent, Sparkle, pair window, dmg, site download) | L. It must be split: (i) app shell plus LaunchAgent; (ii) pair window plus pair seam; (iii) Sparkle plus release pipeline; (iv) site download plus «Install the `tentacle` command». Each S–M |
| Recurring | the yearly Apple Developer Program fee (already paid); notarization adds minutes per release; Sparkle needs an appcast on tentacle.so (static file) |
| CI | a macOS runner already builds the helper (`build.yml:131-170`). It needs the Developer ID `.p12` and the API key as encrypted secrets, a temporary keychain, `notarytool`, and `stapler` |

### R5 — Risks and failure modes

| Risk / failure | What happens | Converges by |
|---|---|---|
| **Notarizing the bun binary** under the Hardened Runtime | JIT needs `allow-jit`. Bun appends its payload after linking (`scripts/build.ts:10-14`), so signing must come after; the notary scan of a 115 MB Mach-O plus payload is untested | R6-a first. Every executable inside a notarized bundle must itself be Developer-ID-signed and hardened, so there is no «unnotarized CLI inside a notarized app» fallback. A blocker here stops shape (a), not step 1 (the Swift helper has no JIT) |
| Over-broad entitlements | `disable-library-validation` and `allow-dyld-environment-variables` widen what can be injected into the daemon | keep only what R6-a proves necessary, per binary; the helper and sidecar get none |
| **TCC identity change** at the switch from ad-hoc to Developer ID | the first signed build is a new identity, so existing users re-grant **once** | say so in the release note and in the onboarding («one last time») |
| Certificate renewal / team change | a DR anchored to the team id survives certificate renewal; a different team breaks every grant | never change the team; document it in the release runbook |
| OS update moves or renames a grant (27.3 did) | the helper's probe says `no_permission` | the menu line «needs a permission again → Fix…» (R3 M3) plus the live re-probe from `desktop-macos27-permissions.md` R5 |
| Partial grants / the user denies | the desktop is offered read-only or not offered (`desktop-wire.ts:737-753`); the rest of tentacle works | the menu shows «2 of 3»; never a modal loop, never a nag at every launch |
| User denies Login Items approval | no background daemon; the phone cannot reach the Mac | the menu says «Runs only while Tentacle is open» and the app runs the daemon as its own child while open |
| **Daemon prompts under launchd** | started by Terminal today, the daemon inherits Terminal's Files & Folders access. Started by launchd, it is its own responsible process and may trigger «"tentacle" wants to access Documents / Desktop / Downloads», and Local Network prompts for direct phone links | R6-d; if so, the onboarding explains these too, and a working folder outside the protected folders (`~/Tentacle`) avoids most of them |
| Two installs (CLI via `curl` plus app) | two `tentacle` binaries and two helpers, so two TCC entries; one daemon per project still holds (lock) | the app detects a `curl` install and offers to take it over (symlink plus removing the old helper); `install.sh` detects the app and refuses to install a second helper |
| Sparkle feed compromise | a malicious update | the EdDSA signature plus Developer ID (two keys); the private keys live in the Keychain, never in the repo |
| A per-project daemon from the TUI plus the home daemon | each spawns a helper when desktop is used | unchanged from today; the desktop lease is per daemon. Not a new risk |

**For today's CLI users:** nothing breaks. `curl | sh` keeps working. Step 1
gives them a signed helper (one last re-grant, then never again). Step 2 is
opt-in: the app offers to adopt their install, and `tentacle update` points to
the app when it finds itself inside one.

### R6 — The experiments that decide (second test Mac, ~1 hour, no TCC writes by the agent)

- **a.** Sign `dist/tentacle` with a Developer ID, `--options runtime`, first
  with `allow-jit` only and then with Bun's five; run `tentacle --version`, a
  TUI turn and `tentacle daemon`. Notarize a zip of it with `notarytool`. This
  records the minimal entitlement set and whether the notary accepts it.
- **b.** Wrap `tentacle-desktop` in a nested `.app`, sign it with Developer ID,
  grant the three, rebuild with a changed source, replace it, and run
  `tentacle desktop status`. Do the grants survive? Which name and icon does
  each pane show?
- **c.** On 27.3: does dragging the app into the override list work, or only
  **+** → Choose App?
- **d.** Run `tentacle daemon` from a LaunchAgent in a folder under
  `~/Documents`, then in `~/Tentacle`: which prompts appear?
- **e.** Repeat b with a Developer ID certificate *renewed* (same team), if
  one is available; otherwise rely on TN3127 (a team-anchored DR) and say so.

### Verdict

**Verdict (IT):** un'app **non** può ridurre i permessi a uno: macOS chiede
comunque tre interruttori (Registrazione schermo, Monitoraggio input, Ignora
protezioni di sistema e app), e la persona deve cliccarli lei. Può però
trasformarli in **una sola schermata guidata**, con un nome e un'icona
riconoscibili, e soprattutto **una volta per Mac invece che a ogni
aggiornamento**. Quest'ultima parte la dà la firma Developer ID
(+ notarizzazione), non l'app in sé: oggi l'helper è firmato ad-hoc e la sua
identità è il suo cdhash (verificato), quindi ogni build è un'app nuova per
macOS. **Raccomandazione:** la forma (a), «Tentacle.app» nella barra dei menu
che contiene CLI, daemon (LaunchAgent), helper e aggiornamenti Sparkle, in due
passi. Passo 1: helper firmato Developer ID come app con la finestra di
onboarding, installato come oggi. Passo 2: l'app completa con dmg, pairing del
telefono in finestra e aggiornamenti. Prima di tutto, gli esperimenti R6 sul
secondo Mac. L'app resta solo ciclo di vita e interfaccia intorno agli stessi
binari: nessun secondo percorso di sessione, nessun secondo broker (AGENTS §7).

### Owner questions (one at a time, each with a recommendation)

**Q1.** Creare il certificato «Developer ID Application» sul tuo account Apple
(serve il ruolo Account Holder) e usarlo per firmare e notarizzare l'helper,
così i permessi sopravvivono a ogni aggiornamento?
*Raccomandazione: sì, subito. È il guadagno più grande e serve qualunque forma
scegliamo. Il certificato resta nel Portachiavi e nei segreti cifrati della CI,
mai nel repo. Tutti gli utenti riconcedono i permessi un'ultima volta.*

**Q2.** Fare gli esperimenti R6 sul secondo Mac (firma e notarizzazione del
binario bun, helper in un `.app` annidato, trascinamento nel pannello, daemon da
LaunchAgent)? Dovrai cliccare tu i permessi.
*Raccomandazione: sì, dopo Q1. Circa un'ora; decidono se la forma (a) è
fattibile così com'è.*

**Q3.** Promuovere il passo 1 (`feat/desktop-signed-helper-app`: helper firmato
come «Tentacle Desktop.app» con la finestra di onboarding a tre righe,
installato da `install.sh`)?
*Raccomandazione: sì, dopo Q2. Size M, Blast cross-module, Sonnet pianifica,
review fresca.*

**Q4.** Poi il passo 2, l'app completa «Tentacle.app» (dmg, LaunchAgent,
Sparkle, pairing in finestra), divisa in quattro slice?
*Raccomandazione: sì, ma dopo che il passo 1 è in uso dal vivo per una
settimana; i mockup (M1, M2, M3) prima del codice.*

**Q5.** Cartella di lavoro predefinita del daemon «di casa»: `~/Tentacle`?
*Raccomandazione: sì. Fuori da Documenti, Scrivania e Download evita altri
avvisi di macOS; la persona può sceglierne un'altra.*
