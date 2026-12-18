# fix/desktop-app-identity — An app is recognised in every system language

> **Status:** execution (review pending)
> **Branch:** `fix/desktop-app-identity`
> **Size:** M · **Blast:** load-bearing (desktop permission rules, helper protocol) · **Suited:** strong model + fresh-context review
> **Changelog:** `changelog.d/desktop-app-identity.security.md`

## Context

*— claude-opus-5-5, 2026-12-18*

The review of `feat/desktop-whole-pc` (its doc, «Round 4», commit `f996557fd`)
found that the macOS helper reports only an app's **display name**, and that
three rules match on it: never-capture, terminals, browsers. macOS translates
that name. Apple's own strings (`InfoPlist.loctable`, macOS 27):

| App | it | ja | de | fr |
|---|---|---|---|---|
| Terminal | Terminale | ターミナル | Terminal | Terminal |
| Passwords | Password | パスワード | Passwörter | Mots de passe |
| Keychain Access | Accesso Portachiavi | キーチェーンアクセス | Schlüsselbund­verwaltung | Trousseaux d’accès |

On such a Mac those apps were ordinary apps to tentacle. Two more findings of the
same review belong here: password managers whose name on screen differs from the
listed one (`1Password 7`, Keeper from the App Store), and browsers not listed
(DuckDuckGo, Tor Browser, Orion, Zen, Comet, ChatGPT Atlas, Dia).

**Since when, and how far.** The desktop tools first shipped in **v0.11.0**
(2026-12-01), off by default, with these rules already matching on the display
name. Every release up to v0.14.0 has the gap:

- **v0.11.0–v0.13.0:** every action asks, and the ask names the app as the person
  sees it. But the translated Passwords or Keychain Access window could be listed
  and, after an OK, captured; and «Allow n min» on a translated Terminal lent it,
  so the model could type there unasked for that time, tentacle's own permission
  prompt included.
- **v0.14.0:** the same; and with the session's auto-accept on, ANY OK on such an
  app covered it for the rest of the session.
- Not affected: apps whose name is the same in every language (1Password,
  Bitwarden, iTerm, VS Code, Safari, Chrome), an English Mac, and Windows, where
  the name reported is the executable's.
- On `main` the first contact with the app still asks. Under the whole-PC consent
  (not merged) nothing would ask: that is why this goes first.

**Repro** (main's code, the real toolset as the daemon builds it; the tests of
this branch on `669695804`): 27 of the 39 tests fail, e.g.

```
(fail) «Terminale» asks EVERY time and is never lent
(fail) «パスワード» (com.apple.Passwords) is not listed, not captured, not read
(fail) «DuckDuckGo» asks for every act and is never lent one
```

## Implementation

*— claude-opus-5-5, 2026-12-18*

### Load-bearing assumption

A bundle id and a bundle's file name do not change with the language. Measured:
one probe bundle (`Terminal.app`, names in en/it/ja) run with `-AppleLanguages`
`(en)`, `(it)`, `(ja)` reports `id=dev.tentacle.probe.terminal file=Terminal` each
time, through the helper's own `AppIdentity.swift`. The reviewer measured the
other half on a probe bundle in Italian: `localizedName` and the window owner's
name ARE translated.

### Preconditions

- TS classifies, the helper reports facts (`Windows.swift:6-10`).
- Every classification runs over `windowNames` (`desktop-window-view.ts`), and a
  name can only make a window stricter (`desktop-lease.ts`, `aliases`).
- A wrong helper protocol number is refused before any tool is offered
  (`offerVerdict`, `desktop-wire.ts`).

### Design

**D1. One wire shape, both OSes.** `identity: { id?, file?, web? }` on every
window, on a panel's `host`, and on `shot` and `tree` replies:

| | macOS | Windows |
|---|---|---|
| `id` | bundle id | a Store app's AUMID (next task) |
| `file` | bundle file name (`Terminal`), else the executable's | executable stem |
| `web` | declares `http` AND `https` in `CFBundleURLTypes` | registered for both (next task) |

A **launch target** is looked up before the decision by a new read-only op,
`resolve { app }` → `{ app?: { name, identity } }`, with the search `launch`
itself uses. A **dialog** needs no field of its own: its ask is decided on the
window the input named, which the tool has just listed again with its identity.

**D2. Classification.** `id` and `file` join `windowNames`, so never-capture,
terminals and browsers match them beside the name on screen. A person's own
`desktop.neverCapture` entry works with the name they see, the file name or the id.

**D3. Cannot be identified → treated as never-captured.** `{}` (the helper found
neither an id nor a file), or a malformed identity, is never listed, captured or
read, and every act on it is refused: «the app behind this window could not be
identified». An app that merely has no bundle id is NOT that: it is known by its
file name and stays usable. Measured on both Macs: of 21 and 5 processes that own
ordinary windows, none is unidentified; one on each has no AppKit record and is
read from its path.

**D4. Browsers.** By bundle id, and by `web`. A terminal that declares it stays a
terminal. `com.google.Chrome.app.…` (a web app installed from Chrome) stays an
ordinary app, as today. Names that are common words (Dia, Orion, Zen, Comet) are
matched by id only, so an unrelated «Dia» is not taken for a browser.

**What `web` catches.** A read-only scan of every installed bundle:

| Mac | bundles | declare both | not a browser |
|---|---|---|---|
| this one | 373 | Safari, Chrome, Firefox, Chromium, iTerm | **iTerm** |
| second test Mac | 340 | Safari, Chrome, Chrome for Testing, Firefox | none |

Launch Services (`urlsForApplications(toOpen:)`) gives the same list here, minus a
Chromium it has not registered, so the helper reads the app's own `Info.plist`.
An app that picks a browser for each link declares both schemes too: none is
installed on either Mac; it would be treated as a browser, i.e. asked each time.

**D5. Session grants.** An app with an id is remembered by it alone: the grant
follows it under any name, and another app with the same name is asked for.
Without an id the name stays the key. A panel is always keyed by its name: one
system service draws every app's panels, so its id would lend them all.

**D6. Old helper.** The helper protocol goes from 4 to **5** on both OSes. An older
helper is not offered at all: `tentacle desktop status` shows both numbers and how to
reinstall. Accepting it would keep the gap open in silence. No release
speaks protocol 4 (v0.11.0–v0.14.0 speak 2), so only development builds notice.

### Files

`tools/src/desktop-wire.ts` (shape, `resolve`, ids) · `desktop-window-view.ts`
(classification) · `desktop.ts` · `desktop-leases.ts` · `core/src/desktop-lease.ts`
(refusal, grants) · `config/src/defaults.ts` (ids) ·
`native/desktop-mac/.../AppIdentity.swift` + `Windows`/`Shot`/`Tree`/`main` ·
`native/desktop-win/src/{protocol,wire}.rs` · the protocol pins.

### Failure modes

| What | Result |
|---|---|
| Identity empty or malformed | never-captured, refused (D3) |
| `resolve` fails or answers garbage | not launched, nobody asked |
| `resolve` finds no app | decided on the typed name; `launch` then refuses it |
| A window id reused by a password manager between list and read | the reply's own identity is checked, the content dropped |
| An app link with another name (`Notes.app` → Terminal) | the target is read, not the link |
| The person's stop | the grant goes, by id and by name |

### Tests

`packages/cli/test/desktop-app-identity.test.ts` (real toolset, config defaults,
Italian and Japanese names) · `AppIdentityTests.swift` (bundles made on disk) ·
`native/desktop-win/tests/pure.rs`.

## Execution

*— claude-opus-5-5, 2026-12-18*

- As designed. `bun run check` green: 28610 pass, 28 skip, 0 fail.
- Red first: 27 of 39 red on main's code. Mutations: 16 in TS, 5 in Swift, each red.
- `swift test`: 298 run, 5 skipped, 0 failures on a quiet Mac. One test is flaky
  under load, and was before: `testAStalledSidecarNeverBlocksTheCallerAndIsKilled`
  (live video), alternated under the same load, failed 5 of 20 times here and 4 of
  20 on `669695804`. Not touched.
- Windows helper, on the Windows test PC over ssh: library, `dialog`, `group`,
  `icon` and `pure` pass. The 5 `wire::tests` need a signed-in desktop and fail the
  same way there on main's code; the 2 `live_dialog` tests also need one and were
  not compared. CI runs them.
- Bundle ids: Apple's read from this Mac; the others from Homebrew's cask data and
  the App Store's public search. `com.agilebits.onepassword4`,
  `com.agilebits.onepassword-osx` and `com.dashlane.Dashlane` are old ids written
  from memory, not checked.

**Not verified live.** No real helper of this build has listed a real window: the
second Mac was in use. The Swift lines that put `identity` on a window, a shot and
a tree are compiled and read, not covered by a unit test. To check: build the
helper, then `desktop_windows` with Terminal and Passwords open, on a Mac set to
another language.

**Limits.**
- Windows Store apps still all report `ApplicationFrameHost`; the next task fills
  `id` for them. `web` is not filled on Windows yet either.
- A helper app INSIDE a password manager's bundle that shows its own window has its
  own id and is not matched, as before.
- An app may lie about its id. That needs a program already running on the Mac.

## Review

### Round 1

**Verdict: REQUEST-CHANGES.** The hole is closed: in Italian, Japanese and Chinese names, through the real toolset, Terminal asks every time and the password managers are refused. Three MEDIUMs remain: a grant that became wider than on `main`, two kinds of ordinary app now treated as browser or terminal, and the one line that carries the fix on macOS, which nothing tests.

**Findings**

1. **MEDIUM: a grant by id alone lends a second program that shares the id** (`packages/tools/src/desktop-leases.ts:350`, `core/src/desktop-lease.ts` `isGrantedApp`). Runtimes carry one id for every program they run: Wine's loader declares `org.winehq.wine`, and the JDK's `java` embeds one id of its own.
   - Traced, auto-accept on: «Allow for this session» on JabRef, then typing in «Banking», both `java`. This branch: 1 ask. `main`: 2 asks. The same with `notepad.exe` and `KeePass.exe` under Wine.
   - Not measured: that AppKit reports the embedded id for a running `java` or `wine`.
   - Fix direction: the grant needs the id AND the name on screen (a running app does not change language within a session), with the launch target's resolved name.
2. **MEDIUM: `web` catches media players, and it is the owner's call or a better test.** VLC (3.0.20, 3.0.21 and master) and mpv declare `http` and `https` in their published `Info.plist`. Two Macs without them were not enough.
   - What the person gets: every click or key in VLC asks, auto-accept or not, with no «for this session». What they read is false: «a page in VLC — the browser tools cannot reach it». On `main` one OK lends it.
   - Every browser installed here (Safari, Chrome, Firefox) also declares `NSUserActivityTypes: NSUserActivityTypeBrowsingWeb`; iTerm, VLC and mpv do not. Requiring it too would drop all the wrong catches found, iTerm included. To check on Chromium and the browsers listed by id, which stay caught by id anyway.
3. **MEDIUM: ordinary apps built with ToDesktop are now terminals.** `isTerminalApp` runs on window ids, and its prefix `com.todesktop.` (there for Cursor) matches Morgen (a calendar), Paper, Plane, Typefully, Dynobase, Fabric and five more in Homebrew's list. Each act asks every time, with «a terminal or an editor can answer tentacle's own prompts». On `main` only their launch by id did. Name Cursor's and Windsurf's exact ids instead.
4. **MEDIUM: the macOS wiring has no test, and its absence fails OPEN.** Deleting the `identity` line in `Windows.swift:45` leaves all 298 Swift tests green. TS reads an absent identity as «the sender does not report» and classifies by display name alone, so one lost line silently brings the whole defect back. Either absent means unidentified for a real helper (`desktopToolsetOf`), or the helper contract test requires it. Until then the live check in «Not verified live» is the only proof.
5. **LOW: the reinstall line is wrong on Windows.** `desktop status` prints `curl … | sh` for an old helper there (`packages/cli/src/desktop-cmd.ts:136,237`). `desktopHelperMissingNotice` already has the right command.
6. **LOW: the never-captured launch still opens with one OK, kept for the session** (`me.proton.pass.electron`). As designed here; `feat/desktop-whole-pc` must set its `neverCaptureApp` from the RESOLVED target when it merges this.

**The questions asked**

- **a) Names and lies.** Renamed «Terminal copy», a copy with another id but the same file name, a panel of a password manager: all caught. A translocated app keeps its file name (read in code). Id AND file AND name changed: ordinary, unavoidable. An app posing as TextEdit's id gets TextEdit's grant; before, its name was enough. No app can make another one refused: the identity is read per process.
- **b) What «unidentified» blocks.** In practice nothing ordinary:

  | Program | Result | Likelihood of being refused |
  |---|---|---|
  | Command-line tool with a window, Java, Wine, a dev build, an unsigned app | known by file name, usable | none |
  | The same, its file deleted or rebuilt while it runs, AND unknown to AppKit | refused | rare (the kernel then gives no path: measured) |
  | A window the OS gives no owner for | refused | rare, system windows |

  Of 2096 processes on this Mac, the kernel gave no path for 1, which had already ended. No owner decision is needed here; findings 2 and 3 are the ones that block use.
- **c)** Finding 2.
- **d) Older helper.** Refusing is justified: accepting it keeps the gap in silence, and no release speaks 4 (v0.11.0–v0.14.0 speak 2: checked). The message names both numbers and, on a Mac, the command. A development build needs a rebuilt helper, because reinstalling gives the last release.
- **e)** A person's own entry works by translated name, file name and id. Grants live in memory only, so there are none to migrate.
- **f) Store apps.** Yes: an AUMID fits `id`, the terminal rule already knows `Microsoft.WindowsTerminal_…!App`, and it keys the grant. Never-capture needs the AUMIDs listed, and `resolve` on Windows must return the same `id` a window reports.
- **g) Mutations.** 15 in TS on the decisive rules, all caught. Swift: finding 4.
- **h) Changelog.** Versions, default off and the lease wording match the tags. One addition: with v0.14.0's auto-accept on, the window LIST ran with no ask, so a translated Passwords window's title was shown to the model before any OK.

**Ids checked** against Homebrew's data: Bitwarden, Enpass, KeePassXC, Keeper, LastPass, Proton Pass, 1Password 8 and every listed browser match.

**Gate.** Typecheck and lint clean. Full suite: 28610 pass, 28 skip, 0 fail. `swift test`: 298 run, 5 skipped, 0 failures. Not run: the Windows helper's tests, anything live.

**Executor behaviour.** Precise about what was measured and what was not, red first, and it found the terminal conflict of `web` itself. It did not look for ids shared by several programs, nor for what its older prefixes match once they run on windows.

*— claude-opus-5-5, 2026-12-18* (fresh context; same model as the executor, so shared blind spots are possible)
