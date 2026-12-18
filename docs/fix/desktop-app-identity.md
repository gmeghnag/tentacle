# fix/desktop-app-identity — An app is recognised in every system language

> **Status:** execution (round 1 fixes done, second review pending)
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
  app covered it for the rest of the session, and the window LIST ran with no ask,
  so the translated Passwords window's title reached the model before any OK.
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

**D1. One wire shape, both OSes.** `identity: { id?, file?, web?, path?, run? }` on
every window, on a panel's `host`, and on `shot`, `tree` and `launch` replies:

| | macOS | Windows |
|---|---|---|
| `id` | bundle id | a Store app's AUMID (next task) |
| `file` | bundle file name (`Terminal`), else the executable's | executable stem |
| `web` | declares itself a web browser (D4) | registered for both (next task) |
| `path` | the bundle's path, else the executable's | the executable's |
| `run` | the process id, only for a process that was given something to run | the process id, only for a known runtime (Java, Python, Node, .NET, Electron) |

`run` exists because Java and Wine run every program from one file. On a Mac it is
sent when the process has a command-line argument that is not a `-flag`, or when its
arguments cannot be read. Counted on the processes that own windows on both Macs:
ordinary apps have none, so nothing changes for them.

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

A MISSING identity is the same as `{}`. This protocol's helper always sends it, so
its absence is a fault, and going by the name would bring the defect back in
silence. `withIdentities` applies it where the daemon talks to the helper
(`desktopToolsetOf`). It is not in the schema: that broke 195 tests whose fakes
build a toolset directly, without a helper.

**D4. Browsers.** By bundle id (the list is the floor), and by `web`: the app's
`Info.plist` has `http` AND `https` in `CFBundleURLTypes` AND
`NSUserActivityTypeBrowsingWeb` in `NSUserActivityTypes` (it takes over a page being
read on another device). The schemes alone also catch apps that only open links. A
terminal that declares all three stays a terminal. `com.google.Chrome.app.…` (a web
app installed from Chrome) stays an ordinary app, as today. Names that are common
words (Dia, Orion, Zen, Comet) are matched by id only.

**What `web` catches.** Read from `Info.plist` files only; no app was opened.

| Where | Browsers caught | Browsers missed by `web` | Not a browser, caught |
|---|---|---|---|
| this Mac, 373 bundles | Safari, Chrome, Firefox, Chromium | none | none |
| second test Mac, 340 bundles | Safari, Chrome, Chrome for Testing, Firefox | none | none |
| published plists | Chromium, Firefox | **DuckDuckGo** (no activity; caught by its id) | **Finicky** |

Near misses, now ordinary apps: iTerm, VLC 3.0.21 and mpv have the schemes without
the activity; pgAdmin 4 has the activity without the schemes; IINA has neither.
Finicky sends each link to a browser and declares all three: each action on it asks.
Not obtained, so not known: Brave's and Browserosaurus's plists.

**D4b. Terminals.** `isTerminalApp` now runs on window ids, so its id prefixes
matter. ToDesktop gives every app it builds the same one: `com.todesktop.` is
replaced by Cursor's exact id. Checked against the bundle ids in Homebrew's cask
data (7030 rows): the only other wrong matches were JetBrains Toolbox and Space,
now excluded by id. `com.jetbrains.` and `dev.warp.warp` each belong to one maker.

**D5. Session grants.** A grant holds for one program under one name: `id`, `file`,
`path`, `run` AND the name on screen must all match, else the app is asked for. This
is never wider than `main`, where the name alone was the key.

- Two Java or Wine programs: different names, or the same name and another process.
  Each start of such a program asks again.
- A panel is kept under its own name and the app it works for.
- A launch's OK covers the app it started only if that is the program looked up
  before the ask (same id, file and path), and never a terminal or a
  never-captured one.
- Never-capture is the opposite: a match on ANY name, file name or id refuses.

**D6. Old helper.** The helper protocol goes from 4 to **5** on both OSes. An older
helper is not offered at all: `tentacle desktop status` shows both numbers and how to
reinstall, with the command of that OS (on Windows it printed the Mac one). Accepting
it would keep the gap open in silence. No release speaks protocol 4 (v0.11.0–v0.14.0
speak 2), so only development builds notice; those need a helper REBUILT from the
source, because reinstalling gives the last release's.

### Files

`tools/src/desktop-wire.ts` (shape, `resolve`, ids) · `desktop-window-view.ts`
(classification) · `desktop.ts` · `desktop-leases.ts` · `core/src/desktop-lease.ts`
(refusal, grants) · `config/src/defaults.ts` (ids) ·
`native/desktop-mac/.../AppIdentity.swift` + `Windows`/`Shot`/`Tree`/`main` ·
`native/desktop-win/src/{protocol,wire}.rs` · the protocol pins.

### Failure modes

| What | Result |
|---|---|
| Identity missing, empty or malformed | never-captured, refused (D3) |
| `resolve` fails or answers garbage | not launched, nobody asked |
| `resolve` finds no app | decided on the typed name; `launch` then refuses it |
| A window id reused by a password manager between list and read | the reply's own identity is checked, the content dropped |
| An app link with another name (`Notes.app` → Terminal) | the target is read, not the link |
| The person's stop | the grant goes, by key and by name |

### Tests

`packages/cli/test/desktop-app-identity.test.ts` (real toolset, config defaults,
Italian and Japanese names) · `AppIdentityTests.swift` (bundles made on disk) ·
`native/desktop-win/tests/pure.rs`.

## Execution

*— claude-opus-5-5, 2026-12-18*

- As designed, then changed by review round 1 (below).
- Red first: 27 of 39 tests red on main's code; of the 16 added in round 1, 10 are
  red on the reviewed code (`692eaca36`).
- Mutations: 25 in TS, 4 in Swift, each red. One (a panel's grant) first passed: the
  test added for it showed the panel rule relied on the panel's name alone.
- `bun run check`, with `main` merged in: 28775 pass, 28 skip, 0 fail. The run before
  it had one failure, «pings run in parallel» (`packages/mcp`, two 40 ms pings under
  80 ms): a timing test of code this branch does not touch; 5 of 5 alone.
- `swift test`: 301 run, 5 skipped, 0 failures, 7 runs in a row.
- Windows helper, on the Windows test PC over ssh: library, `pure`, `dialog` and
  `chords` pass. The 5 `wire::tests` need a signed-in desktop and fail the same way
  there on main's code. CI runs them.
- Bundle ids: Apple's read from this Mac; the others from Homebrew's cask data and
  the App Store's public search. `com.agilebits.onepassword4`,
  `com.agilebits.onepassword-osx` and `com.dashlane.Dashlane` are old ids written
  from memory, not checked.

**Round 1, finding by finding**

| # | Done |
|---|---|
| 1 grants | D5 |
| 2 browsers | D4 |
| 3 ToDesktop | D4b |
| 4 wiring | every reply is built by one function that requires the identity, tested (`testEveryReplyCarriesTheIdentity`); TS refuses a missing one (D3) |
| 5 reinstall line | D6 |
| 6 never-captured launch | unchanged here. `feat/desktop-whole-pc` must set its `neverCaptureApp` from the RESOLVED target when it merges this |

**Fake sidecars left running** (the orchestrator found 209 of them on a Mac after a
day; `SidecarTests.swift`, same test run).

- **The test, not the product.** `testControlMessagesReachTheOwner` did call
  `stop()`, but as its last act. `stop()` gives a sidecar 0.5 s and then kills it, on
  a timer; the test process ended before that. The fake ignores its closed socket and
  ran on. 6 runs of `SidecarProcessTests` each left one.
- **The real sidecar does not leak this way:** it quits when the helper's end of the
  socket closes, also in the middle of a negotiation (`TestBinaryExitsOnFrontEOF`,
  `TestBinaryExitsOnEOFWhileNegotiating`, existing Go tests). One that hung AND whose
  helper died within that half second would stay; not changed.
- **The check:** every sidecar test now waits for its own children to end; one still
  there after 3 s is killed and fails the test. Shown red by removing a `stop()`.
- **The flaky `testAStalledSidecar…` had another cause,** in the test too: it sent 20
  frames before the writer had taken the first, so all were dropped and nothing was
  ever being written. Forced in that order it fails every time. It now waits for the
  first frame to be taken.

**Not verified live.** No real helper of this build has listed a real window: the
second Mac was in use. To check: build the helper, then `desktop_windows` with
Terminal and Passwords open, on a Mac set to another language; and that a running
Java or Wine program reports `run`.

**Limits.**
- Windows Store apps still all report `ApplicationFrameHost`; the next task fills
  `id` for them. `web` is not filled on Windows yet either.
- On Windows a runtime not in the list (D1) sends no `run`: two of its programs with
  the same name share a grant, as on `main`.
- An app started with a document as an argument counts as a program given to a
  runtime: its next start asks again.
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

### Round 2

**Verdict: APPROVE.** The four MEDIUM and the reinstall LOW are closed; only LOWs are left. Scope: `692eaca36..0d6c45990`. The never-captured launch stays with `feat/desktop-whole-pc`, as agreed.

**Round 1 findings**
- **1 grants: CLOSED.** The key is id, file, path, process AND the name on screen, so it can only be narrower than `main`'s name. Java and Wine programs ask one by one.
  - App updated in place: same path, the grant stays. Moved, or started from a quarantine path: the path differs, so it asks again, in view. Nothing is lost or lent in silence. Grants live in memory only.
- **2 browsers: CLOSED.** The rule matches the measured table; VLC, mpv and iTerm are out by the rule, and DuckDuckGo is in by its id. Finicky is stated.
- **3 ToDesktop: CLOSED.** Morgen and Typefully are lent by one OK; Cursor, Windsurf, Gateway and Warp stay terminals.
- **4 missing identity: CLOSED.** From a real helper it becomes unreadable, so the window is refused, not judged by its name. The Swift reply builders require it.
- **5 reinstall line: CLOSED.**

**New, all LOW**
1. **On Windows a launch's OK often no longer covers the app's window.** `isSameProgram` (`packages/tools/src/desktop-window-view.ts`) compares the file name exactly, but there the lookup only has the typed word. Traced: `notepad` → `Notepad` and `excel` → `EXCEL.EXE` take 2 asks, 1 on `main`. One extra ask in view, never a wider grant. Fold the case and `.exe` in the comparison; the next Windows task is the place.
2. **Browsers on neither list** (no id here, no declared activity) are ordinary apps, as on `main`. LibreWolf and Waterfox are not listed by id; they depend on what their own `Info.plist` declares, not checked.

**Merge with `main`:** automatic, no hand edit, no guard lost; `main` added no new reply that names an app without an identity.

**Windows side.** `id` and `web` wait for the next task, `file`, `path` and `run` are filled on every window, shot, tree and launch. Read, NOT compiled here (no Rust on this Mac): it rests on the executor's run on the Windows PC and on CI.

**Gate.** Desktop tests of cli, tools, core and daemon: 734 pass, 15 skip, 0 fail. `swift test`: 301 run, 5 skipped, 0 failures. Typecheck and lint clean. Full suite not run, by brief. Mutations: 8 on this delta, all caught.

**Still owed before «done»:** the live check in «Not verified live».

**Executor behaviour.** Every finding fixed with its test, limits stated, and the leftover processes traced to the test instead of hidden.

*— claude-opus-5-5, 2026-12-18* (same reviewer as Round 1; same model as the executor)
