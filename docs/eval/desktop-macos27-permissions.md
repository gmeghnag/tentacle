# eval/desktop-macos27-permissions — macOS 27.3 moved the control permission: what the helper needs, what setup says, the stale daemon

> **Status:** review (eval verdict below; owner questions open)
> **Branch:** none — an `eval`, committed directly to `main` (AGENTS §10)
> **Type:** eval · **Size:** — · **Blast:** nil · **Suited:** Opus
> **Changelog:** none (no code)

## Context

*— claude-opus-5-5, 2026-12-18*

### Why this eval exists

Owner approval 2026-12-18 («3 ok»). After the macOS update of 2026-12-17 the
owner's Mac (macOS 27.3, Darwin 27.3) lost desktop control, and getting it back
took an undocumented path with a frightening consent sheet. Observed on the
owner's Mac on 2026-12-18:

1. Privacy & Security → **Accessibility** now reads «Only apps with an
   Accessibility designation, such as screen readers and voice control tools,
   appear here», has **no + button**, and was empty after the update.
2. The helper's old Accessibility grant now sits in a new pane, **System & App
   Protection Override**. Adding `tentacle-desktop` there again shows a sheet
   («Your Mac will not be able to protect your data from "tentacle-desktop"»)
   listing *Read, Change, Delete, and Export All Your Data*, *View Hidden and
   Recently Deleted Photos*, *View History and Browse As You on Websites*,
   *Control Your Mac, Apps, and Settings* and *Read and Monitor Everything*.
   Each needs an OK, then «Allow System & App Protection Override». System
   Settings hung once on that sheet; it was killed, and the grant had been saved.
3. **Input Monitoring** and **Screen & System Audio Recording** are still
   separate panes, and the helper needs both. After all three,
   `tentacle desktop status` reported all three granted.
4. The running daemon kept «helper not available» from before the grants until
   it was restarted. The phone's Tools sheet said «desktop: helper not available
   — run tentacle desktop status», and Refresh did not change it.

### The questions this eval decides

- **Q-A** What exactly does the helper need on macOS 27.3: which APIs (AX
  actions, CGEvent posting, the event tap, ScreenCaptureKit), and which pane
  each one maps to?
- **Q-B** Is there a narrower path for an app that is not assistive technology
  (an «Accessibility designation», an entitlement, a per-app scope)?
- **Q-C** What does `tentacle desktop setup` show today on 27.3, and how should
  it explain the override honestly (copy in Italian and English)?
- **Q-D** How do we detect the new layout, and how do we fix the daemon that
  caches «not available»? Should availability be probed again on Refresh, or on
  each lease?
- **Q-E** Failure modes: a grant moved by an OS update, a hung System Settings,
  partial grants.

### Evidence

**Repro** (2026-12-18, the owner's Mac, macOS 27.3 build 26C62). These commands
are read-only: they read System Settings' own resource bundle, which shows how
the panes are wired. No TCC state is read or changed.

```sh
B=/System/Library/ExtensionKit/Extensions/SecurityPrivacyExtension.appex/Contents/Resources
plutil -convert xml1 -o - $B/TCCServiceList.plist | grep -n -i -E "accessib|ListenEvent"
#  141: <string>TCCServiceAccessibility</string>        (serviceClass)
#  145: <string>TCCServiceAccessibilityApps</string>    (serviceClass, NEW)
#  151: <string>Privacy_ListenEvent</string>
#  159: <string>kTCCServiceListenEvent</string>
strings -a $B/../MacOS/* | grep -E "^Privacy_Accessib"
#  Privacy_Accessibility
#  Privacy_AccessibilityApps                             (NEW anchor)
plutil -convert xml1 -o - $B/Localizable.loctable | awk '/<key>en<\/key>/{f=1} /<key>en_AU<\/key>/{f=0} f'
#  ACCESSIBILITY                        | System & App Protection Override
#  ACCESSIBILITY_APPS                   | Accessibility
#  ACCESSIBILITY_APPS_PANE_FOOTER       | Only apps with an Accessibility designation, such as screen readers and voice control tools, appear here.
#  ACCESSIBILITY_REAL_AX_APP_TITLE %@   | “%@” is an Accessibility app
#  ACCESSIBILITY_REAL_AX_APP_MESSAGE    | You can allow it in Privacy & Security > Accessibility.
#  ACCESSIBILITY_PANE_HEADER            | Apps that override system and app protections can fully control your Mac and apps, which allows them to gain access to all of your data.
#  ACCESSIBILITY_ADD_BYPASS             | Override System Protections
#  ACCESSIBILITY_ADD_CHOOSE_APPS        | Choose Apps
#  ACCESSIBILITY_ADD_TITLE %@           | Choose Apps for “%@” to Control
#  ACCESSIBILITY_ADD_MENU_CHOOSE_APP    | Choose App…
#  ACCESSIBILITY_ADD_MENU_RECENTLY_REQUESTED | Recently Requested
#  ACCESSIBILITY_DESTINATIONS_GLOBAL_SWITCH  | Control Your Entire Mac and All Apps
#  ACCESSIBILITY_DESTINATIONS_MESSAGE   | Choose when this app can control each app that appears here as you would.
#  ACCESSIBILITY_DESTINATION_ALLOWED    | Always
#  ACCESSIBILITY_DESTINATION_ASK        | Ask First
#  ACCESSIBILITY_DESTINATION_NO_BUNDLE_ID_MESSAGE | Only apps with a bundle identifier can be chosen.
#  ACCESSIBILITY_AUTH_REASON_ALWAYS %@ %@ | Allow “%1$@” to override system protections so it can control “%2$@” at any time?
#  ACCESSIBILITY_BYPASS_MONITOR_TITLE   | Read and Monitor Everything
#  ACCESSIBILITY_BYPASS_MONITOR_DETAIL  | See everything you type, which could reveal passwords, and every window and app, including ones in the background
#  ACCESSIBILITY_BYPASS_CONTROL_MAC_TITLE | Control Your Mac, Apps, and Settings
#  ACCESSIBILITY_LIVE_ACTIVITY_DETAIL %@ | Show a Live Activity while “%@” is controlling other apps or your Mac. App activity will always appear in the menu bar.
plutil -convert xml1 -o - $B/SectionServiceList.plist | sed -n 5,19p
#  bypassServicesSection: ACCESSIBILITY, ALL_FILES, AUTOMATION, LISTEN_EVENT,
#                         REMOTE_DESKTOP, SCREENANDAUDIOCAPTURE
```

What this shows: the OLD Accessibility service (`ACCESSIBILITY`, the TCC
service `AXIsProcessTrusted` reads) was **renamed** to «System & App Protection
Override». The pane now called «Accessibility» is a **new** service
(`TCCServiceAccessibilityApps`), limited to designated AT apps. That is why the
grant looked «moved»: it stayed in the same service, under a new name. The
override has a **per-app scope**: «Choose Apps», a global switch «Control Your
Entire Mac and All Apps», and «Always» / «Ask First» for each app. The
installed SDK is 27.2 (`SDKSettings.plist` `macosx27.2`), so it has no 27.3 AX
headers. The trust options in it are only `kAXTrustedCheckOptionPrompt`
(`HIServices/AXUIElement.h:59-66`).

**Public sources** (read 2026-12-18):

- Apple Developer News, «Updates to Device Control and Data Access, and Full
  Disk Access in macOS» (2026-11-16, 27.3 beta 2):
  <https://developer.apple.com/news?id=oqng0zjk>. It covers the split into
  System & App Protection Override and Accessibility, granting by «selecting the
  requesting app from a list», guidance to grant «just the specific apps», a
  per-app «ask every time» option, and a transparency indicator. Quote:
  «Developers of apps that use … the new Accessibility settings to provide
  assistive technologies, can request entitlements … Currently, known apps
  aren't affected … Additional entitlement details will be available soon.» and
  «All app permissions previously granted by users will remain in effect.»
- Apple Support 149699, «If an app asks for Full Disk Access or System & App
  Protection Override on your Mac»: <https://support.apple.com/149699>. Steps:
  «Bypass System Protections» → «Allow System & App Protection Override», or
  «Choose Apps», with «Ask First» or «At Any Time» for each app.
- Apple Developer Forums 858570, answer by DTS (Quinn):
  <https://developer.apple.com/forums/thread/858570>. Quote: «Products the use
  the Accessibility APIs to provide assistive technologies will be able to apply
  for a managed capability that returns them to the Accessibility area … Products
  that use the Accessibility APIs for other purposes will not be eligible … and
  thus will land in System & App Protection Override.» The request process «is
  not currently available».
- Apple Developer Forums 860570:
  <https://developer.apple.com/forums/thread/860570>. On 27.3,
  `AXIsProcessTrustedWithOptions(prompt: true)` shows no alert and does not add
  the app to the list. The 27.3 SDK adds `kAXTrustedCheckOptionTargetBundleIdentifier`
  (a bundle id, or `kAXTrustedCheckTargetAllApplications`). The «Allow … to
  temporarily control …?» alert appears only after a manual add. The thread also
  warns that `com.apple.security.accessibility` is a hallucinated entitlement.
- Apple Developer Forums 860616 (the warning sheet, DTS: «file feedback»):
  <https://developer.apple.com/forums/thread/860616>.
- Michael Tsai, «System & App Protection Override» (2026-11-17), a roundup:
  <https://mjtsai.com/blog/2026/11/17/system-app-protection-override/>. Notes:
  add with **+** → Choose Apps; the menu-bar indicator cannot be hidden; old
  grants carry over (Rogue Amoeba).
- Microsoft Learn, «Endpoint DLP on macOS 27»:
  <https://learn.microsoft.com/en-us/purview/endpoint-dlp-macos-27-changes>.
  The naming history is Accessibility (≤26) → «Device Control and Data Access»
  (27.0–27.2) → «System & App Protection Override» (27.3). It also shows a Live
  Activity indicator while an app uses the access.

**Not verified** (each is one experiment, see Review §R3):
(a) which pane `…?Privacy_Accessibility` opens on 27.3, the override or the new
AT pane. The anchor kept its service key, so the override is likely.
(b) Does the helper work when the override is limited to chosen apps? What do
`AXIsProcessTrusted()` and a CGEvent post to `.cghidEventTap` do then? (c) Do
«Ask First» prompts block an unattended action? (d) Does
`AXIsProcessTrustedWithOptions(prompt)` at least list the helper under «Recently
Requested»? That would save the ⌘⇧G file-picker step. (e) Why the owner had to
add the helper again: the update, or a rebuilt helper (new cdhash, see
`desktop-cmd.ts:138-147`)? No public Apple doc maps PostEvent / CGEvent
posting to a pane on 27.3. One forum report says the 27.3 DDM configuration
«grants Accessibility but not PostEvent». This is unconfirmed.

## Implementation

*(empty until the eval is promoted — AGENTS §10)*

## Execution

*(empty until the eval is promoted)*

## Review

*— claude-opus-5-5, 2026-12-18*

### R1 — Q-A: what the helper needs, API by API, and the pane on 27.3

| What the helper does | API (file:line) | TCC service | 27.3 pane |
|---|---|---|---|
| Reads windows and the element tree | `AXUIElementCreateApplication` + `AXUIElementCopyAttributeValue` (`Windows.swift:54,70,99`, `Tree.swift:95,171-173`) | Accessibility (`AXIsProcessTrusted`, `Probe.swift:115`) | **System & App Protection Override** |
| Presses, raises, sets a value, closes | `AXUIElementPerformAction` / `SetAttributeValue` (`Input.swift:491,501`, `Actions.swift:164-165,207`) | same | **Override** |
| Synthetic clicks, keys, typing | `CGEvent.post(tap: .cghidEventTap)` (`Input.swift:244`) | PostEvent. Historically granted together with Accessibility; the helper never calls `CGPreflightPostEventAccess` | **Override** (inferred: the owner's status was all granted and actions worked after the re-add; no Apple doc states it) |
| Person-pause / kill switch: notices the person's own input | `CGEvent.tapCreate(.cgSessionEventTap, .listenOnly)` (`Control.swift:667-680`), checked with `IOHIDCheckAccess(kIOHIDRequestTypeListenEvent)` (`Control.swift:61`) and `tapIsEnabled` (`Control.swift:454`) | ListenEvent | **Input Monitoring** (unchanged; `Privacy_ListenEvent` is still in `TCCServiceList.plist:151`) |
| ⌃⌥⎋ stop hotkey | registered without TCC (`Control.swift:15`) | none | none |
| Window list, screenshots, live video | `SCShareableContent` / `SCScreenshotManager` / `SCStream` (`Windows.swift:15`, `Shot.swift:25,42`, `Stream.swift:227,274`), checked with `CGPreflightScreenCaptureAccess` (`Probe.swift:114`, `Windows.swift:212`) | ScreenCapture | **Screen & System Audio Recording** (unchanged), plus macOS's periodic «bypass the private window picker» prompt (`desktop-cmd.ts:150-154`) |

How the grants gate the tools. `probeState` requires Screen Recording and
Accessibility for `ok` (`Probe.swift:76-95`). Input Monitoring gates only the
acting tools, through `controls.inputTap` → `controlsReady`
(`packages/tools/src/desktop-wire.ts:751-753`). Without it the desktop is offered
read-only (`desktop-wire.ts:737-745`). Every op checks the grants again before it
touches the OS (`requireUsableDesktop`, `Probe.swift:145`, called at
`main.swift:200-236,351,396`).

**Verdict Q-A:** the same three grants as before. Only the name and the consent
UX of the middle one changed. That middle grant is the one tentacle cannot do
without: it covers both the reading (AX tree) and the acting.

### R2 — Q-B: is there a narrower path?

- **The «Accessibility designation» (the managed capability): no, not for
  tentacle.** Apple's DTS says plainly that only products that use the AX APIs
  «to provide assistive technologies» may apply, and that «other purposes» land
  in the override (forum 858570). The request process is not even open yet.
  Even if it were, a managed capability needs a provisioning profile on a
  team-signed binary. Our helper is ad-hoc signed
  (`codesign --sign - --identifier dev.tentacle.desktop`,
  `docs/feat/desktop-control-d2.md:198`). Arguing that a voice-driven desktop
  agent is a «voice control tool» would be a stretch, and Apple could withdraw
  it. Not recommended.
- **The override's own per-app scope: yes, it exists, and it fits tentacle's
  model.** «Choose Apps for "tentacle-desktop" to Control» with «Always» or «Ask
  First» for each app is the narrower path. tentacle already lends desktop
  control one app or window at a time (the per-app grants and leases), so an OS
  scope per app would make the OS enforce what tentacle today enforces only in
  software. Unverified whether the helper *works* that way:
  `AXIsProcessTrusted()` (`Probe.swift:115`) is a global check and may return
  `false` under a per-app scope. The probe would then say `no_permission` and
  the tools would never be offered. HID-level CGEvent posting
  (`Input.swift:244`) is not per-app by nature, so a scoped override may refuse
  it. The whole-PC mode (feat/desktop-whole-pc, decided) needs the global switch
  anyway. → experiment R3-b before any copy recommends «Choose Apps».
- **Entitlements in the code signature:** none apply. `com.apple.security.accessibility`
  does not exist (forum 860570).

**Verdict Q-B:** no path avoids the override for a non-AT app. The only
narrowing is the override's per-app scope, which still has to be tested with our
helper.

### R3 — the experiments that settle the unknowns (second test Mac, once on 27.3)

Each one is a single run. None touches TCC storage: the person clicks, as
`Setup.swift:7-10` requires.

- **a.** `open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"`
  and `…?Privacy_AccessibilityApps`: which pane opens?
- **b.** Override → + → Choose Apps → TextEdit «Always», global switch off. Run
  `tentacle desktop status` (does Accessibility say granted?). Then one
  `desktop_do` on TextEdit (AX press, AX set value, CGEvent type) and one on
  Notes, which was not chosen. Record each result code.
- **c.** Same as b, with TextEdit set to «Ask First»: does the OS prompt appear,
  and does the action wait past the 5 s call deadline (`desktop-link.ts`
  `DESKTOP_CALL_TIMEOUT_MS`)?
- **d.** Fresh helper, run `tentacle desktop setup`. Does `tentacle-desktop`
  then appear under + → «Recently Requested»?
- **e.** Replace the helper binary (a rebuild) after a granted override. Does
  status drop to `no_permission`? If it does, every tentacle update costs the
  whole consent sheet again (see Q3 below).

### R4 — Q-C: what `tentacle desktop setup` shows on 27.3 today, and what it should say

**Today**, verified against the code:

1. `setupMac` runs `tentacle-desktop --setup` with its output hidden
   (`desktop-cmd.ts:389-391`). The helper calls `CGRequestScreenCaptureAccess`,
   `AXIsProcessTrustedWithOptions(prompt: true)` and `IOHIDRequestAccess`
   (`Setup.swift:34-39`). On 27.3 the AX prompt does nothing: no alert, no list
   entry (forum 860570, consistent with the owner's empty pane).
2. It opens three panes: `Privacy_ScreenCapture`, `Privacy_Accessibility`,
   `Privacy_ListenEvent` (`Setup.swift:15-20,43-49`). Which pane the middle one
   lands on is unverified (R3-a).
3. The CLI then prints «tentacle-desktop: waiting for N grants», then
   «Accessibility: missing», then «System Settings is open — switch
   tentacle-desktop ON (if it is already on, switch it off and on…)»
   (`desktop-setup-view.ts:21-38`). On 27.3 **every part of that line is wrong**:
   - the grant is not called Accessibility any more;
   - there is no switch to flip: the person has to click **+** and find a bare
     binary in a file picker;
   - nothing prepares the person for a sheet that says the app can read and
     export all their data.
   The `status` stale-grant hint «toggle it off and on» (`desktop-cmd.ts:146-147`)
   has the same problem.
4. After the grants: «ready — restart `tentacle daemon` to use it»
   (`desktop-setup-view.ts:19`), which is correct today (see R5).

**Proposal.** The layout is chosen by the OS version. That decision lives in a
pure function in `desktop-setup-view.ts`, driven by `os.release()` (Darwin
27.3 = macOS 27.3, as on this Mac), so no helper protocol change is needed. On
≥ 27.3 the missing-grant lines name the new pane and the steps, and the helper
path is printed for the file picker (`desktopHelperCandidates`,
`desktop-link.ts:215-226`).

The honesty rule: macOS's sheet describes what the permission **allows**, and
that is accurate. tentacle's own limits (the per-app grants, the asks,
neverCapture, the indicator, the pause) are software limits inside the very
process that holds the permission. We must not say «tentacle can't do that». We
say what tentacle *does*, and why the OS warns.

English:

```
tentacle-desktop: waiting for 1 grant
  System & App Protection Override: missing   (macOS 27.3 renamed "Accessibility")
In System Settings → Privacy & Security → System & App Protection Override:
  click +, choose "Choose App…", press ⌘⇧G and paste
    <helper path>
  then Open.
macOS will warn that the app could read, change and export all your data and
control your Mac. That is what this permission allows, and the warning is fair:
it is the same power that lets tentacle click and type for you. tentacle uses it
only in the apps you lend it, asks before each new app, shows its icon while it
acts, and pauses when you touch the mouse or keyboard. Confirm each item, then
"Allow System & App Protection Override".
If System Settings stops responding on that sheet, quit it (⌘⌥⎋): the grant is
usually saved. This command keeps checking.
```

Italian:

```
tentacle-desktop: manca 1 permesso
  Ignora protezioni di sistema e app: mancante   (macOS 27.3 ha rinominato "Accessibilità")
In Impostazioni di Sistema → Privacy e sicurezza → Ignora protezioni di sistema e app:
  fai clic su +, scegli "Scegli app…", premi ⌘⇧G e incolla
    <percorso dell'helper>
  poi Apri.
macOS avviserà che l'app potrebbe leggere, modificare ed esportare tutti i tuoi
dati e controllare il Mac. È ciò che questo permesso consente, e l'avviso è
corretto: è lo stesso potere che permette a tentacle di cliccare e scrivere per
te. tentacle lo usa solo nelle app che gli presti, chiede prima di ogni nuova
app, mostra la sua icona mentre agisce e si ferma quando tocchi mouse o
tastiera. Conferma ogni voce, poi "Consenti di ignorare le protezioni di sistema e app".
Se Impostazioni si blocca su quel foglio, chiudilo (⌘⌥⎋): di solito il permesso
è già salvato. Questo comando continua a controllare.
```

(The Italian names are macOS's own, from the same `Localizable.loctable`, key
`it`: `ACCESSIBILITY` = «Ignora protezioni di sistema e app»,
`ACCESSIBILITY_ADD_MENU_CHOOSE_APP` = «Scegli app…», `ACCESSIBILITY_BYPASS_ALLOW` =
«Consenti di ignorare le protezioni di sistema e app», `LISTEN_EVENT` =
«Monitoraggio input», `SCREENANDAUDIOCAPTURE` = «Registrazione schermo e audio di
sistema». The fix should print the name that matches the Mac's language. The
`en` names are always printed in brackets, because that is what the web and
Apple's support pages use.)

The Input Monitoring line, both languages: «Input Monitoring — only so tentacle
notices when *you* touch the mouse or keyboard and stops; nothing you type is
recorded» / «Monitoraggio input — solo per accorgersi quando *tu* tocchi mouse o
tastiera e fermarsi; nulla di ciò che scrivi viene registrato». This is true:
the tap is `.listenOnly` and only looks at the event type
(`Control.swift:667-690`).

If R3-b shows the per-app scope works, add one line: «Prefer "Choose Apps" and
pick only the apps tentacle may control; whole-PC mode needs "Control Your
Entire Mac".»

### R5 — Q-D: detecting the layout, and the daemon that caches «not available»

**Root cause, verified.** The daemon probes **once**, at start
(`serve.ts:784-788`; the worker at `worker.ts:516`). `createDesktopLink.ready()`
stores the verdict and returns it forever after (`desktop-link.ts:341,570-590`).
A helper that is not usable is killed (`desktop-link.ts:541`). The toolset is
built only if that first verdict was `offered` (`serve.ts:791`). The
`session/tools.unavailable` reason reads the same frozen `desktopOffer`
(`serve.ts:1091`, `worker.ts:294`, mapped at `desktop-link.ts:85-97`). The
phone's Refresh just re-runs the pulls (`apps/mobile/src/screens/ToolsSheet.tsx:40-45`),
so it reads the same frozen answer back. `ensureChild` probes again only on a
call (`desktop-link.ts:598-617`), and no call can happen without a toolset. So
in this case only a restart helps.

**The precedent already exists.** The browser group is decided *live*, for each
agent build: `offerNow()` (`serve.ts:1016-1022`, `:1102`). A `browser setup`
while the daemon runs takes effect at the next new session, with no restart.

**Proposal** (a fix, not decided here):

1. While the desktop is **not offered** and a helper binary exists, check again
   on demand: at each agent build (new session) and at each
   `session/tools.unavailable` pull (Refresh). The check is one at a time,
   bounded by the existing 2 s (`DESKTOP_PROBE_TIMEOUT_MS`), and throttled
   (e.g. at most once every 5 s), so a sheet that is refreshed often does not
   respawn the helper.
2. When it flips to `offered`, build the toolset then (lazily, instead of at
   start), so new sessions get it, exactly like the browser. Whether a session
   that is *already open* gains the tools at its next turn is a tool-list change
   in the middle of a session, which costs a prompt-cache bust. That is an owner
   question (Q4).
3. **Not on every lease.** Once offered, the helper already re-checks the grants
   before every op (`requireUsableDesktop`, `main.swift:200-236`), so a grant
   revoked mid-run already fails the call with `no_permission`. Probing again
   at each lease would add a round-trip and catch nothing new.
4. Then setup's last line becomes «ready — open a new session» instead of
   «restart `tentacle daemon`».

### R6 — Q-E: failure modes and how each one converges

| Failure | What happens today | Converges by |
|---|---|---|
| An OS update moves or invalidates the grant | `AXIsProcessTrusted` false → `no_permission "Accessibility"` (`Probe.swift:88-95`); `status` suggests «toggle off and on», a switch that no longer exists | the 27.3 copy (R4); `status` names the override pane |
| A rebuilt helper (each release; new cdhash) | the old entry stays ticked but does not match (`desktop-cmd.ts:138-147`); on 27.3 fixing it means the **whole consent sheet** again | R3-e, then Q3 (Developer ID signing) |
| System Settings hangs on the consent sheet | setup polls every 1.5 s for 3 min (`desktop-setup-view.ts:15-17`) and sees the grant once it lands; the person does not know they may kill Settings | one copy line (R4); the poll already converges |
| Partial grants: SR + override, no Input Monitoring | offered **read-only**, with `actionsReason` (`desktop-wire.ts:737-745`), and `status` says so | unchanged; correct |
| Partial grants: no Screen Recording | `no_permission "Screen Recording"`: no window list, no screenshot | unchanged |
| Per-app scope chosen by the person | unknown: may read as «not granted» (global `AXIsProcessTrusted`) | R3-b; if so, the probe may need `kAXTrustedCheckOptionTargetBundleIdentifier` (27.3 SDK) for each leased app |
| «Ask First» on a destination | unknown: an OS prompt while the person is away could stall a call until the 5 s deadline | R3-c; the copy recommends «Always» for unattended use if confirmed |
| The daemon started before the grants | the tools stay off until a restart, and Refresh cannot help (R5) | the live check (R5) |
| macOS's own indicator plus tentacle's | 27.3 shows a menu-bar item and a Live Activity while the helper controls an app; tentacle's ring shows too | not a bug: two honest indicators. Owner taste (Q5) |

### Verdict

**Verdict (IT):** macOS 27.3 non cambia *cosa* serve all'helper (Registrazione
schermo, Monitoraggio input, e il vecchio permesso Accessibilità, ora chiamato
«System & App Protection Override»). Cambia il *nome* e il *consenso*. Per
un'app che non è una tecnologia assistiva **non esiste una via più stretta**
dell'override. L'«Accessibility designation» è riservata a lettori di schermo e
controllo vocale, e tentacle non può chiederla. L'unico restringimento è lo
scope per-app dell'override stesso, ancora da provare con il nostro helper
(R3-b). Il problema concreto è in casa nostra: `desktop setup` e `status` danno
istruzioni sbagliate su 27.3 (R4), e il daemon congela «non disponibile» fino al
riavvio (R5). **Raccomandazione:** promuovere un fix S–M, Blast cross-module:
testo di setup/status per 27.3, controllo dal vivo della disponibilità finché
non è offerto (come il browser), e prima gli esperimenti R3 sul secondo Mac di
test.

### Owner questions (one at a time, each with a recommendation)

**Q1.** Before touching the code, run the five experiments in R3 on the second
test Mac, updated to 27.3: which pane opens, whether the helper works with the
override limited to a few apps, «Ask First», «Recently Requested», and a rebuilt
helper. Should we?
*Recommendation: yes. They take about 20 minutes and decide whether the setup
copy can recommend «Choose Apps». You would have to click in System Settings
yourself (the agent never touches the grants).*

**Q2.** Promote `fix/desktop-macos27-setup`: setup/status copy for 27.3 (R4,
Italian + English), the helper path for the file picker, the «Settings frozen?»
line, and the live re-check of availability while the desktop is not offered
(R5)?
*Recommendation: yes, after Q1. Size S–M, Blast cross-module, Sonnet plans,
fresh review.*

**Q3.** With 27.3, every tentacle update that rebuilds the helper may force you
through the scary sheet again (to be confirmed by R3-e). Sign the helper with a
Developer ID, so that macOS recognises it across updates?
*Recommendation: yes, if R3-e confirms it. It is the only thing that turns a
consent at every release into a single consent. It needs the Apple developer
account that already exists, plus a separate eval for the release CI (secrets
in the Keychain, never in the repo).*

**Q4.** When the grants arrive with the daemon already running, should the
desktop tools appear only in new sessions (like the browser today), or also in
sessions that are already open, at their next turn (which empties their prompt
cache once)?
*Recommendation: new sessions only, as with the browser. It is simpler and
breaks no session's cache; the copy says «open a new session».*

**Q5.** macOS 27.3 shows its own indicator (in the menu bar, plus a Live
Activity) every time the helper controls an app, and it cannot be hidden. Do we
keep tentacle's ring alongside it?
*Recommendation: yes, keep both. The macOS one says «someone is controlling»,
ours says *what* and lets you stop or pause. Do not try to hide Apple's.*
