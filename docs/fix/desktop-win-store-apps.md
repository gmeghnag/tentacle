# fix/desktop-win-store-apps — A Store app is known by its own name

> **Status:** round 2 done (review findings fixed), awaiting re-review (A, B, C built as recommended)
> **Branch:** `fix/desktop-win-store-apps`
> **Size:** M · **Blast:** load-bearing (desktop permission rules) · **Suited:** Sonnet executes, Opus fresh-context review
> **Changelog:** `changelog.d/desktop-win-store-apps.security.md`

## Context

*— claude-opus-5-5, 2026-12-19*

Windows draws the window of many Microsoft Store apps in a **frame** that belongs to one system process,
`ApplicationFrameHost`. The helper names a window by its process (`windows.rs:122`), so all of them have that
one name. Two effects:

1. A `desktop.neverCapture` entry with the app's own name blocks nothing. Measured with the real tools
   (`docs/fix/desktop-win-window-scope.md`, «Measured: never-capture and Store apps»): listing, tree and picture
   all go through.
2. «Allow for this session» on one such app covers all of them: same name, file and path, so the same grant key
   (`desktop-window-view.ts`, `grantKeyOf`).

**Repro**, helper built from `96377e2ba`, Windows test PC, a Calculator opened by the script, 2026-12-19:

```
row {"app":"ApplicationFrameHost","identity":{"file":"ApplicationFrameHost","path":"C:\\Windows\\System32\\ApplicationFrameHost.exe"}}
tree nodes 54 · node click «Cinque» ok, background · key 7 ok · click at a point «Sei» ok · display 576 · shot ok · close ok
```

So clicks and keys already work through the frame. Only the **name** is wrong.

**Related, same cause for the person.** Other Store apps (Notepad, Terminal) have a window and a process of their
own and are listed by their executable. There too, the name on screen is not known to the rules.

### Measured (Windows test PC, Windows 11 in Italian, 2026-12-19)

A Rust probe with the calls of D1. Only Calculator and Clock, opened and closed by it; nothing printed of other windows.

| State of the frame | AppUserModelID (AUMID) on the frame | `CoreWindow` child and its process |
|---|---|---|
| Just created, still hidden (cloaked) | empty for 10–40 ms, then set | none |
| First visible | set, about 450 ms earlier | **none for 150–920 ms** |
| Open | `Microsoft.WindowsCalculator_8wekyb3d8bbwe!App` | `CalculatorApp.exe`, same AUMID |
| Minimized, after 50 ms to 13 s | the same | **none** |
| On another virtual desktop (cloaked, so not listed: `windows.rs:61-69`) | the same | **none** |
| Restored | the same | back after 41 ms |
| Closing | the same until the window is gone (138 ms) | leaves first |
| A spare frame Windows keeps ready | empty | none; always cloaked, so never listed |

- Calculator and Clock: **same process**, different threads. Two Calculators: two frames, the same AUMID.
- A reopened app got a new window id. Closing sent the helper's `stopped: window-closed`.
- Any program of the user can **rewrite** a frame's AUMID (done on our Calculator, then put back). The child's process still told the truth.
- `GetPackageFamilyName` on the child's process: `Microsoft.WindowsCalculator_8wekyb3d8bbwe`.

All 228 AUMIDs installed there, looked up without opening anything:

| Fact | Result |
|---|---|
| Shown name (`shell:AppsFolder\<AUMID>`), also for apps not in the Start menu | 227 found, 1 empty (a system file picker) |
| Executable (package manifest) | no failure; absent for web apps and content packages. 2 ids not read: first lines of my lists, spoiled by a byte-order mark, not retried |
| Time, debug build, first lookup | name 44 ms on average, 169 at most; manifest 107 and 577 |
| An id that does not exist | both lookups fail, as they should |

## Implementation

*— claude-opus-5-5, 2026-12-19*

### Load-bearing assumption

**A frame that can be listed always carries its app's AUMID**, also when no child window says whose it is. Proved
by the table above: the AUMID comes before the frame is visible and stays until it is gone. The child's process
alone, the obvious way, is missing in four of those states.

### Preconditions

- The helper reports facts, TS decides (`desktop-window-view.ts:1-5`). Every rule reads `windowNames`.
- `{}` as identity is already refused everywhere (`desktop-window-view.ts`, `unreadable`; `core/src/desktop-lease.ts:339`).
- `identity.id` was designed for the AUMID (`docs/fix/desktop-app-identity.md` D1) and nothing fills it on Windows.
- A reply is checked against the listed window by name, and by never-capture (`desktop.ts`, `checkedShot`, `readTree`).

### Design

**D1. Which app a frame shows.** A frame is a top-level window whose process stem is `ApplicationFrameHost`
(any case). New module `native/desktop-win/src/store.rs`, Windows only:

1. `aumid_of_window(hwnd)`: `SHGetPropertyStoreForWindow` → `GetValue(PKEY_AppUserModel_ID)`
   (`9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3`, 5) → `to_string()`; empty = none. 10 µs.
2. `lookup(aumid) -> Option<StoreApp { id, name, file: Option<String> }>`, successes kept in a static
   `Mutex<HashMap>`, failures never. First `CoInitializeEx(APARTMENTTHREADED)`, as `tree.rs:74` does.
   - name: `SHCreateItemFromParsingName("shell:AppsFolder\\" + aumid)` → `GetDisplayName(SIGDN_NORMALDISPLAY)`;
   - file: family = text before `!` → `FindPackagesByPackageFamily(.., PACKAGE_FILTER_HEAD, ..)` → for each,
     `GetPackagePathByFullName` → `SHCreateStreamOnFileEx(<path>\AppxManifest.xml, STGM_READ)` →
     `CoCreateInstance(&AppxFactory)` as `IAppxFactory` → `CreateManifestReader` → `GetApplications`; the one whose
     `GetAppUserModelId` is ours → `GetStringValue(w!("Executable"))`, its file stem. No `Executable` = `None`,
     fine. Any other failure = the lookup fails. Free each `PWSTR` with `CoTaskMemFree`.
3. `families_of_children(hwnd)`: every child of class `Windows.UI.Core.CoreWindow` → its process →
   `GetPackageFamilyName`; a read that fails is a `None` entry.

These calls compile on `windows` 0.58 with two more features: `Win32_Storage_Packaging_Appx` and
`Win32_UI_Shell_PropertiesSystem`.

**D2. The decision is pure** (`protocol.rs`, tested on any host):
`frame_app(app: Option<&StoreApp>, children: &[Option<String>]) -> (String, Value)`.

| Facts | Name sent | Identity sent |
|---|---|---|
| AUMID known, no child, or every child of the same package | the shown name; if empty, the file stem | `{ id, file?, names: ["ApplicationFrameHost"] }` |
| No AUMID, or the lookup failed | `ApplicationFrameHost` | `{}` |
| A child of another package, or one that cannot be read | `ApplicationFrameHost` | `{}` |
| Name empty and no file | `ApplicationFrameHost` | `{}` |

Families compare without case. Same **package**, not same AUMID: one package may hold several apps. No `path`:
the AUMID already names the program, and the path would change the grant at every update. The file comes from the
manifest and not from the child, so open and minimized give the same identity and the same grant.

**D3. Store apps with their own process.** `GetApplicationUserModelId` on the window's process gives `id`. `app`
stays the executable stem, as today, and the shown name goes in `names`. When anything fails, the identity is
today's: such a program is already known by its file, so it is not refused.

**D4. Wire.** `DesktopAppIdentity` gains `names?: string[]`: other names of the app, for classification only, never
shown and never in a grant key. `ApplicationFrameHost` is in it so that an entry someone already wrote to cover
every frame keeps working.

**D5. What an entry may say.** `identityNames` (TS) adds `names` and, for an id of the form `<name>_<13 characters>!<app>`,
the package name and the family. All of these match, whatever the case:

| Entry | Where a person finds it |
|---|---|
| `Calcolatrice` | on screen, in the language of Windows |
| `CalculatorApp`, `CalculatorApp.exe` | Task Manager, details |
| `Microsoft.WindowsCalculator`, with or without `_8wekyb3d8bbwe` and `!App` | `Get-AppxPackage` |

No word is hardcoded: each comes from Windows. **Limit:** `Calculator` on an Italian Windows matches nothing, because
the PC does not hold that name. The guide says to write the name seen on screen, or the package name.
Found on the way: an entry ending in `.exe` hides the window from the list but not from actions, because
`core/src/desktop-lease.ts:906` does not drop the ending as `desktopAppKey` does. Fixed here.

**D6. An older helper.** Protocol 6 is in no release (v0.14.0 and `release/0.15` speak 2). **No new number**: a new
one would force a rebuilt Mac helper for nothing. Instead TS treats `file: "ApplicationFrameHost"` without an `id` as
unidentified, so a helper built before this fix has its frames refused, not trusted. No `protocol.d/` note:
`@tentacle/protocol` is not touched.

**D7. Processes: the window keeps the frame's pid.** Only the name and the identity change. `Info.pid`, the tree's
`pid` and `NodeRef.pid` stay the frame's; putting the app's pid there would break every input.

| Check | Frame today | Change |
|---|---|---|
| `windows.rs:333 still_ours` (arm, every act) | passes for any frame: one process for all | `target` and `arm_with`: for a frame, the app's name now must equal the token's `app`, else `no_such_window` |
| `windows.rs:307 same_app`, used by `moved_to` and `tree.rs:855` | true for two different Store apps, so the number of another app's window is named | also the same `aumid_of_window` (both none for ordinary windows) |
| `windows.rs:216 within`, so `belongs`, `holds`, `children_of`, `keyboard_check` | **corrected in round 2** (was «right, none»): the child's root is the frame (measured), but the OWNER walk compared the process, and all frames are one process. An owned frame of another Store app was inside the window. Now `within` follows an owner only when `agree` says it is the same app |
| `actions.rs:210 hit_test`, `keyboard_check`, `focus`, `close` | right (repro) | none |
| `actions.rs:229 integrity_check` | reads the frame's process; input works (repro) | none. An elevated ordinary app is refused as today |
| `tree.rs:265 shown` | browsers' dialogs only; no browser lives in a frame | round 2: its «same app» test also asks `agree` (same rule; no live case exists) |
| `launch calc` | starts `calc`, a stub that opens the app and ends | none: the window is another name, so it is asked once for itself |
| `isSameProgram` (TS) | would fail on the new `id`, which a typed word does not have | when the lookup gave neither `id` nor `path`, compare the file only, with `desktopAppKey` (also closes the LOW left by app-identity, round 2: `notepad` → `Notepad` asked twice) |

**D8. Look-alikes.** A window of class `ApplicationFrameWindow` in another process is that process: the class is never
asked. A program named `ApplicationFrameHost.exe` goes through D1 and is refused unless it carries a real AUMID. A
program that rewrites the AUMID of someone else's frame is caught while the app's child window is there (D2, third
row), not while it is minimized or starting. That needs a hostile program already running: the limit app-identity
accepted.

**What is read when a frame is refused** (existing texts, nothing new):
- list: not shown, counted in «N windows not listed (desktop.neverCapture, desktop.neverCaptureOrigins)»;
- any look or act: «not done: the app could not be identified, so it is treated as never captured or controlled». Nobody is asked.

### Files

Dependency order. Functions are named so that `fix/desktop-late-dialog` can be ordered with this one.

| File | Functions |
|---|---|
| `native/desktop-win/Cargo.toml`, `src/lib.rs` | two features; `mod store` |
| `native/desktop-win/src/protocol.rs` | new `StoreApp`, `frame_app`, `packaged` (D3: adds `id` and `names` to an identity). `PROTOCOL` unchanged |
| `native/desktop-win/src/store.rs` (new) | D1; `who(hwnd, pid) -> (String, Value)` for windows, `who_runs(pid)` for `launch` |
| `native/desktop-win/src/windows.rs` | `Info` (+ `identity`, `frame: bool`), `describe`, `same_app` |
| `native/desktop-win/src/wire.rs` | in `run`: the `Shot`, `Tree` and `Launch` arms only; `windows_result`, `target`, `arm_with` |
| `packages/tools/src/desktop-wire.ts` | `DesktopAppIdentity` |
| `packages/tools/src/desktop-window-view.ts` | `identityNames`, `unreadable`, `isSameProgram` |
| `packages/core/src/desktop-lease.ts` | `isNeverCaptured` (`.exe`) |
| `docs/guide/configuration.md`, the changelog fragment | «Desktop control»: how to write a Store app |

**Not touched:** `tree.rs`, `dialog.rs`, `input.rs`, `keys.rs`, `actions.rs`, the `Input` arm of `run`. The one thing
shared with the late-dialog work is `same_app`, which `keyboard_check` calls. Either order works; whoever is second
runs the live tests again.

### Failure modes

| What | Result |
|---|---|
| Just opened, no child yet | named by its AUMID |
| Minimized, suspended, on another desktop | the same name, identity and grant |
| AUMID empty, package removed while open, shell lookup fails | refused; looked up again next time, since failures are not kept |
| The app ends between the AUMID and the child | child unreadable: refused this once |
| The window id passes to another Store app before the act | `no_such_window` (D7) |
| First list with many Store apps | about 150 ms for each new one, once |
| Another app's panel inside the frame (a sign-in window) | refused while it is there. Not measured: it may not be a child at all |
| A malformed `names` | the whole identity counts as unreadable: refused |

### Tests

Red first, on this branch before the fix.

`native/desktop-win/tests/pure.rs`, `frame_app`: one case for each row of the D2 table, plus a minimized frame (no child)
giving the same value as an open one. Mutations: ignore the children; send the name when the lookup failed; drop `names`.

`packages/cli/test/desktop-app-identity.test.ts`, the real toolset over the fake helper, with the new identity:
1. for each entry of D5, and `ApplicationFrameHost`: not listed; tree, picture and typing refused; no ask, no helper call. **This is the journey test**;
2. `{ file: "ApplicationFrameHost" }` without an id (older helper): the same;
3. an OK for the session on `Calcolatrice` does not cover `Orologio`, and still covers `Calcolatrice` when minimized and back;
4. `names` never reach the model nor an ask;
5. a launch of `notepad` whose process reports `Notepad` with an id: one ask, not two. Another file: two.

`native/desktop-win/tests/live_store.rs`, every test `#[ignore]` (it opens apps, CI has none). Only Calculator and Clock; it
stops if either is already open, and closes what it opened even when it fails:
open, minimized and restored give one identity; `same_app` is false between the two apps and true between two
Calculators; a token armed with the other app's name is refused by `target` (a unit test in `wire.rs`, also `#[ignore]`).

### Live proof on the Windows test PC

Recipe: «Running `cargo test` on a Windows PC» in `docs/fix/desktop-win-window-scope.md`.

1. `cargo test`, then `cargo test -- --ignored live_store`.
2. The repro again: the row says `Calcolatrice` with its id, and the display still reads 576.
3. The table of window-scope again, real tools and real helper: each D5 entry gives not listed, tree refused, picture refused. With no entry, all three work.
4. One Store app with its own process: `desktop_windows` gives its `id` and shown name. **Not measured for this plan** (none was open, and opening Notepad would reopen the person's tabs): use one that keeps no session, such as Snipping Tool or Paint, opened and closed by the test.

Before each run: nobody at the PC, and no other agent's task running there.

### For the owner

| What changes for a person | Recommendation |
|---|---|
| A. An OK for the session on one Store app no longer covers the others: each is asked once | **yes**: covering them all was the defect |
| B. A Store window whose app cannot be told is refused, with no way to allow it. Expected: almost never (of the 228 looked up, none that was read failed) | **yes**, the rule you chose for app-identity |
| C. While another app's panel is inside a Store window (a sign-in), that window is refused | **yes**: it may be where a password is typed |

> **Answered (by the coordinator, 2026-12-19):** A, B and C as recommended. C is built in its own commit so it can be dropped.

**The one identity rule (round 2).** Every place that decides «same app / same window family» from a process id, found by `rg "pid_of|\.pid\b|GetWindowThreadProcessId|app_of"` over `native/desktop-win/src`:

| Place | Decides | By the rule? |
|---|---|---|
| `windows.rs` `same_app` | the window in front is the same app's | yes (`agree`) |
| `windows.rs` `within` (owner walk) | a window is part of window `id` | **was the process only; now `agree`** |
| `tree.rs` `shown` (owner of a system dialog) | the dialog's owner is the same app | **was the exe name only; now also `agree`** |
| `windows.rs` `still_ours`, via `wire.rs` `target` / `arm_with` | the handle is the token's window | process, plus the name check for a frame (D7): a different mechanism, kept |
| `actions.rs` `integrity_check` | the process's integrity level | not identity: the level is the process's |
| `protocol.rs` `node_difference` / `tree.rs` node pid | a node ref is not stale | a recycle guard, not identity; the node is also held by `within` |
| `store.rs` `families_of_children` | the app window inside the frame | by package family (D2) |

`windows.rs` `agree` is the only reader of the facts and `protocol.rs` `same_store_app` the only rule (pure, tested on any host): outside the frame host the process decides; in it the AUMIDs must agree, and **two unreadable ones are not one app** (before: they were; a stricter answer, so `keyboard_check` stops waiting for a window it cannot name).

### Notes / debt

- Starting a Store app by name or id is not possible today and stays so. It would be a new ability, its own task.
- A Store app's file picker is a window of its own (a system process), not tied to the app that opened it: unchanged.
- Classic programs are still known only by their executable, not by the name in their window.

## Execution

*— claude-sonnet-5-5, 2026-12-19*

Branch `fix/desktop-win-store-apps`, `main` merged in first. Commits, in order: `056b75d4a` (A and B: the helper, the TS rules, tests), `dee52edb9` (C alone: the children check and the refusal's guidance sentence), then the docs commit (this section, the guide, the changelog fragment). To drop C: revert `dee52edb9`, then delete the «another app's panel» bullet of the guide («Windows Store apps») and the words «or that shows another app's panel» in the changelog fragment.

**Done, in order.**

1. `protocol.rs`: `StoreApp`, `FRAME_HOST`, `frame_app`, `packaged` (pure). Red first against stubs that returned today's answer: 4 of the 7 new tests failed on the assertion (the other 4 are refusal cases, which today's answer already gives; they are killed by mutations below).
2. `store.rs` (new, `cfg(windows)`): `aumid_of_window`, `aumid_of_process`, `lookup` (successes kept in a static map, failures never), `families_of_children`, `who`, `who_runs`. It compiled on `windows` 0.58 with the two features of the plan, at the first full attempt but for one borrow.
3. `windows.rs`: `Info` gains `identity` and `frame`; `describe` fills them; `same_app` compares the AUMID **only** for frame processes. `wire.rs`: `Shot`, `Tree`, `Windows` use `info.identity`; `Launch` uses `store::who_runs`; `target` and `arm_with` refuse (`no_such_window`) a frame whose app is not the token's `app` (compared without case).
4. TS: `DesktopAppIdentity.names`; `identityNames` (names, package, family, `name!app`); `unreadable` (a frame host file without an id); `isSameProgram`; `isNeverCaptured` in `desktop-lease.ts` drops `.exe`.
5. Tests. `packages/cli/test/desktop-app-identity.test.ts`: 85 pass (the journey: 12 entries x not listed / tree / picture / typing refused, nobody asked, helper not called; older-helper frames; malformed `names`; grants; launch). Red before the fix: 13 of the new tests failed on the assertion. `native/desktop-win/tests/pure.rs` (+7), `tests/live_store.rs` (3, `#[ignore]`), `wire.rs` (1, `#[ignore]`).

**Mutations**, on copies only (the Rust crate and the TS tree copied to `.tentacle/tmp/win-store-apps/{mutant,tsmut}`; the worktree was never edited for a mutation; the files compared by checksum before and after the split of C). All killed. Rust: ignore the children; name a frame whose lookup failed; drop `names`; compare families with case; accept an unreadable child; `packaged` without the id. TS: `names` out of `identityNames`; package and family out; the frame-host rule out of `unreadable`; the old `isSameProgram`; the grant key without id and name; `.exe` left in the lease; `names` not validated; the guidance sentence changed.

**Drift from the plan** (none changes the design):

- **The refusal text changed.** The plan said «existing texts, nothing new». The owner asked that the words say what to do, so `UNIDENTIFIED_MESSAGE` (`desktop-lease.ts`) now says «nothing can be allowed for it. Reopen the app and look again; if it stays refused, tell the person» and, with C, «If its window shows another app's panel (a sign-in, for example), close that panel and look again». No app is named in it. The list's note is unchanged.
- **`names` also rides in the ask's machine `input.window.aliases`** (with the id and the file, as on a Mac), which no screen shows. The test checks the ask's title and detail, and the list and refusal texts. Taking it out of `aliases` would break rule 1, which reads the aliases.
- **`same_app` compares the AUMID only for processes that are frame hosts.** A dialog of an ordinary packaged app has no AUMID of its own, and comparing it would have broken «the window of the same app in front» (late-dialog) for it.
- **D5 adds `<name>!<app>`** (`Microsoft.WindowsCalculator!App`) to the matched forms.
- **D3 is all or nothing**: the id is added only when the lookup also succeeded; a name that comes back empty adds the id without `names`.
- **`isSameProgram`**: the file-only comparison applies when the lookup has neither `id` nor `path`, as planned; a lookup that is itself unreadable is refused.
- Rule A at the TS level was already true by name (the fake rows have different names); the defect was in the helper (one name for all). Its red proof is the live row below.

**Live proof** (the Windows test PC, Windows 11 in Italian, 2026-12-19). Scripts: `live-proof.ts` and `live-more.ts` (not versioned: they live in `.tentacle/tmp/win-store-apps/`). Real helper (debug build) and the real tools through `desktopToolsetOf`; «before» = the helper and TS of `f0f2a9f29`, «after» = this branch. Only Calculator, Clock, Paint and the Store opened by the scripts and closed at the end (each checked absent before). The lock folder was taken for each run.

| Case | Before | After |
|---|---|---|
| Calculator row | `ApplicationFrameHost`, `{file, path}` | `Calcolatrice`, `{id, file: CalculatorApp, names: [ApplicationFrameHost]}` |
| No entry: list, tree, picture | listed, 56 lines, taken | the same |
| Entry `CalculatorApp` | listed, read, taken | not listed, tree and picture refused |
| Entry `Calculator` (English) on this Italian PC | listed, read, taken | listed, read, taken (documented limit: the PC does not hold that name) |
| Entry `Calcolatrice`, `Microsoft.WindowsCalculator`, `...!App` | listed, read, taken | not listed, tree and picture refused |
| Entry `ApplicationFrameHost` | not listed, refused | not listed, refused |
| Entry for another Store app (`Orologio`) | listed, read, taken | listed, read, taken |
| Repro: clicks 5, 7, 6 through the frame | display 576 | display 576 |
| OK for the session on Calculator, then an act on Clock | Clock not asked (asks 1, then 0) | Clock asked on its own (1, 0, 1, 0) |
| Paint (Store app with its own process) | `{file: mspaint, path}` | `{file: mspaint, path, id: Microsoft.Paint_..!App, names: [Paint]}` |
| Minimized and restored Calculator | not measured | same name and identity at every read (`live_store`) |
| Clock and Calculator frames | one process | same process; `same_app` false between them, true between two Calculators (`live_store`) |
| A token for Clock used on the Calculator's window | not measured | refused `no_such_window`; with the right name, and in other case, accepted; `arm` refuses too (`wire.rs`) |

In the «before» run of the grants case the acts themselves failed at the focus step («could not bring the window to the front») for both frames; the ask counts above are still the real ones, since the ask comes first. In the «after» run the acts went through. I did not look into why (foreground rules of the scheduled-task session).

**Not measured: another app's panel inside a frame (C).** No panel of another package could be produced without signing in. The Store's profile button opens a window of its own in the Store's own process (not a child, same package), which is listed as such and leaves the frame identified. So the mismatch branch is covered by the pure tests and mutations only; the same-package child (Calculator open) is live-proven to leave the frame identified. A first-run sign-in of an app that has none to show could be tried by the owner.

**Not measured either:** `Calculator` as an English entry on an English Windows; a helper release build (debug only here); the Swift helper (not touched).

**Gate.** `bun run test` 29005 pass, 29 skip, 0 fail; `bun run typecheck` exit 0 (`NODE_OPTIONS=--max-old-space-size=8192`); `bun run lint` clean; on the PC `cargo test --no-fail-fast -- --include-ignored --test-threads=1`: every result `ok` (lib 20, main 6, chords 6, dialog 13, group 20, icon 17, live_dialog 2, live_store 3, live_tree 18, pure 49).

## Review

*— claude-opus-5-5, 2026-12-19. Fresh context; the executor was claude-sonnet-5-5, the planner claude-opus-5-5 (my own model: shared blind spots are possible).*

**REQUEST-CHANGES**, commit reviewed `1e92437e9`. One MEDIUM. Everything else asked for holds.

### Findings

**1. MEDIUM, `native/desktop-win/src/windows.rs:232` (`within`): a kept-out Store app is read and acted on through another Store app's window.** `within` follows the owner of a
window and stops when the process changes. All frames are one process, so it never stops between two Store apps: the
defect already fixed in `same_app`, left here because D7 calls `within` «right» (only the child's root was measured,
never an owned frame).

Sequence: `desktop.neverCapture: ["Microsoft.WindowsAlarms"]`; the frame of Clock is owned by the frame of Calculator; the model reads and acts
on Calculator. Reproduced on the Windows test PC with the real helper process (release build), windows opened by the test:

| | Clock not owned | Clock owned by Calculator |
|---|---|---|
| `tree` of Calculator | 54 nodes, none of Clock | **114 nodes, Clock's included**; the reply says `Microsoft.WindowsCalculator_…!App` |
| `input` to a Clock node, with a token for Calculator | no such node | **passes every check** (`target`, node, dialog, token); only `not_settable` stops it, because I aimed at a node that takes no text |
| `keyboard_check(Calculator)` with Clock in front | refused | **allowed** |

The TS checks (`desktop.ts`, `readTree`) see Calculator's identity, so they let it through (read in the code, not run). Point C does not catch it either: both
frames stay identified, since an owned frame is not a child. The picture and a click at a point are safe (`PrintWindow`; `hit_test` refuses a listed window).

*Not reproduced:* Windows itself making one Store app own another's frame. The test set the owner with `SetWindowLongPtrW`. The likely real case is an app
launched for results or a sign-in, which Microsoft describes as modal to the caller's window; that is the case point C is about.
*Needed:* between two frames, `within` also asks for the same app, with a live test that is red today.

**2. LOW, `store.rs:75` (`who_runs`): a lookup that fails drops the id in silence.** For a Store app with its own process the AUMID is known by then, but a
failed name or manifest read sends only file and path: an entry with the package name or the shown name, both promised by the guide, then covers nothing. The
id could be sent anyway. On the PC 6 of 35 packaged processes fail the lookup; the five I can name are `runtimebroker…` ids, which have no window. Not seen on an app with a window.

**3. LOW, `wire.rs:206` and `:231`: the identity is read before the picture and the tree, not after.** A frame's answer can now change while the window lives, so a
panel that opens during the read is returned. Not reproduced; a short window of time.

**4. LOW, `docs/guide/configuration.md:336`: «the file name Task Manager shows»** is not true for a web app in a frame: the manifest has no executable, Task Manager shows the host
process, and that entry covers nothing. The `PackageFullName` (with version and architecture) covers nothing either (run on `isNeverCapturedWindow`). Say both in the guide.

### For the owner (not part of the verdict)

- **Nobody is told that an entry matches no installed app.** `Calculator` on an Italian Windows, or a typing mistake, is silent everywhere but in the guide. I treat it as a declared
  limit, not a defect. A line in `tentacle desktop status` would be a new feature.
- **Point C** refuses the whole window while another package's panel is drawn inside it. It may also cover older file pickers drawn in the frame. Still never seen live, by the executor or by me.

### Attacks tried

| Attack | Result |
|---|---|
| Frame reused for another app, or a token with another app's name | refused by `target` and `arm_with`; both checks needed (mutations below). Two apps with the same shown name are not told apart there: needs a recycled handle too, not a finding |
| Older grant on `ApplicationFrameHost` | opens nothing: a window with a key is matched by key only (`desktop-lease.ts:652`), and an unidentified one is refused first |
| Two windows of one app | same key, one ask |
| `same_app` | right for frames and for ordinary windows. Two frames whose AUMID both cannot be read count as one, so a window number is named: no content |
| 16 first lookups at once on 16 threads | 16 of 16 answered, 790 ms the slowest |
| Cost | `list` of 3 windows 0–1 ms once looked up; 1000 `info` of a frame 125 ms; handles 520 before and after |
| `unsafe` code | buffer lengths, the second call when the list grew, `PWSTR` lifetimes, `CoTaskMemFree`, process handles: right by reading; no handle leak measured |
| `aliases` in the ask | used by rule 1 and the browser test only; no screen reads them; more names can only make a window stricter |
| Start menu, search | their own processes, known by file as before (by reading; not opened) |

### Premises

| Premise | |
|---|---|
| The frame always carries the AUMID when listed | TRUE wherever I looked (open, owned) |
| `{}` is refused everywhere | TRUE |
| `windows.rs:307 same_app` true for two Store apps | TRUE, fixed |
| `windows.rs:216 within`, `belongs`, `holds` «right» | **FALSE** for an owned frame (finding 1) |
| `hit_test` right | TRUE |

### Tests and gate

- Mutations, all killed. TS, 7 (in this review's worktree, restored, checksums equal): `names` out; package name out; the frame-host rule out; the old `isSameProgram`; the grant key by `names`; `.exe`
  left in the lease; a malformed `names` forgiven. Rust, 6 (in a copy on the PC): no name check in `target`; none in `arm_with`; `same_app` by process only; children ignored; `names` empty; a failed lookup named.
- PC, release build, `--include-ignored --test-threads=1`: every result `ok` (lib 20, main 6, chords 6, dialog 13, group 20, icon 17, live_dialog 2, live_store 3, live_tree 18, pure 49).
- Here: 78 desktop test files 1215 pass, 16 skip, 0 fail; typecheck exit 0; lint clean. The full suite was **not** run again: 29005 is the executor's number.
- The PC was left as found: my folder, the scheduled task and the lock folder removed, Calculator and Clock closed.

**The executor** followed the plan, reported each drift, and said openly that C was not seen live. It took the plan's `within` row as given.

## Execution, round 2

*— claude-sonnet-5-5, 2026-12-19*

Fixes for the Review of `1e92437e9`. The same PC, the lock folder taken for each run and released, only windows the tests opened.

**1. MEDIUM, `within` (finding 1) — closed as a class.** `protocol.rs` `same_store_app` (the rule), `windows.rs` `agree` (reads the AUMIDs), used by `same_app`, `within` (the owner walk) and `tree.rs` `shown`; the table above lists every place and why the others are not identity. D7 corrected.
- Red, live, on the code of `1e92437e9` plus the test: `a_frame_owned_by_another_apps_frame_is_not_part_of_its_window` failed at `within: Clock is not Calculator's` (`tests/live_store.rs`). Its companion `a_frame_owned_by_a_frame_of_the_same_app_is_part_of_its_window` passed on both, so the fix does not shut out a same-app owned window. The first test also compares the node count of Calculator's tree alone and with Clock owned by it.
- Green: both pass after the fix. Mutation on a copy: `within` without `agree` fails the first test again at the same line.
- Dropdowns, menus, tooltips: no test of `live_tree` or `dialog` changed; all pass (below). In the frame host the owner rule now needs both windows to carry the same AUMID, so a window of the frame host's process with none (never seen owned by a frame: the file picker, the account panel and the share panel measured below are windows of other processes) would be left out.
- Not mutation-tested: the `shown` change. It needs a system dialog inside the frame host's process, which no app produced.

**2. LOWs.** (2) `store.rs` `who_runs`: when the name or manifest lookup fails the id is still sent (`protocol::packaged_by_id`, `{}` stays `{}`); red against a stub (`a_store_process_whose_lookup_failed_keeps_its_id` failed at its first assertion), the mutation of the function body fails it again. This changes the drift of Execution round 1 («D3 is all or nothing»). (3) `wire.rs` `unchanged`: the `Shot` and `Tree` replies read the identity again after the picture or the walk and are refused with `no_such_window` («that window changed while it was read») when it differs; red with the mutation `if true`, `a_reading_that_spans_a_change_of_identity_is_not_returned` fails. Limit, written down: what changes after the second read is not seen, the same as any check made before an act; the `Page` reply carries only the name and is not re-read. (4) the guide and the changelog fragment: the executable name is the one the package declares, Task Manager shows it for an app's own process only, a web app in a frame has none, and `PackageFullName` matches nothing.
Also: clippy refused `families_of_children(Hwnd)` and the `pub class_of(Hwnd)` of this branch (a public function dereferencing a raw pointer); the first takes an id now, the second is private again with `class_name(id)` for `store.rs`.

**3. Point C, measured** (`tests/live_panels.rs`, a probe: a timeline of the frame's identity every 40 ms, `{}` = refused; the apps are Settings and the Store, opened by the test, driven by UI Automation invokes of one button, nothing typed; the frame closed at the end). The rule was not changed.

| Case | Opened by | Refused? | For how long | What was seen |
|---|---|---|---|---|
| File picker | Settings, Personalization → Background → «Browse photos» | **no** | 0 ms; panel up about 7 s | `PickerHost`, a window of its own, owned by the frame; the frame stayed identified |
| Sign-in panel | Settings, Email & accounts → «Add a Microsoft account» (nothing typed, closed) | **no** | 0 ms; panel up about 9 s | an `explorer` window owned by the frame |
| Share panel | the Store, a product page → «Share» | **no** | 0 ms; panel up about 9 s | a `WinStore.App` window owned by the frame |
| A sign-in prompt the Store raised by itself, three times | the Store started | **no** | 0 ms | `CredentialUIBroker`, a window of its own |

So none of the ordinary panels reaches the rule: Windows draws them as top-level windows of other processes, not as app windows inside the frame, and the rule looks only at the latter. **Not seen:** what the rule blocks, if anything. A panel drawn inside the frame by another package (a `CoreWindow` child) was not produced by any of them. The owner decides whether to keep C.
Side finding: each launch of the Store left a hidden `CredentialUIBroker` (a «Windows Security» dialog, cloaked) behind; I ended the two of this session by process id. Seven more of the same, started earlier (older jobs), are still there, three of them not cloaked: not mine, left alone, the owner may want to look.

**Gate.** On the PC, `cargo test --no-fail-fast -- --include-ignored --test-threads=1` and `cargo clippy --all-targets`: every result `ok` (lib 20, main 7, chords 6, dialog 13, group 20, icon 17, live_dialog 2, live_store 5, live_tree 18, pure 51), clippy with no error (the crate's older warnings stay). Here: `bun run test` 29004 pass, 29 skip, 1 fail, run in parallel with typecheck, lint and the PC's run: `harness-permissions` «a hook that rewrites an in-worktree path…» took 5.1 s under that load and passes alone (17 of 17); `bun run typecheck` exit 0; `bun run lint` clean. `cargo fmt --check` differs on every file of the crate before and after (the crate is not formatted with the default rustfmt): not used.

## Review, round 2

*— claude-opus-5-5, 2026-12-19. Same reviewer as round 1; only the delta `2f1b0d791..ff589683e`.*

**APPROVE.** No HIGH or MEDIUM. The MEDIUM of round 1 is closed; three LOWs below, the first worth fixing before the merge.

### Round 1, checked again

| Finding | Now |
|---|---|
| 1. `within` crosses two Store apps | Closed. Taking `agree` out of `within` makes `a_frame_owned_by_another_apps_frame_is_not_part_of_its_window` fail (run live) |
| 2. id dropped when the lookup fails | Closed (`packaged_by_id`). An entry with the shown name still covers nothing in that case: the name is what could not be read |
| 3. identity read only before | Closed for the picture and the tree (LOW 3 on its test) |
| 4. guide | Closed |

### Questions of this round

- **One rule everywhere?** Yes. I went through every read of a process id, an owner or a root in `native/desktop-win/src`: what decides «same app» is `same_app`, `within` and `shown`, all through `agree`. The others are a handle, level or staleness check, as the table says.
- **An AUMID that cannot be read:** in the frame host, one or both unreadable means «not the same app»: closed. Outside it nothing changes. Making `agree` false there breaks 4 `live_tree` tests (a menu, an owned dialog, its keys, the window named in a refusal), so Win32 dialogs and menus are really covered.
- **What a frame opens itself:** measured on Calculator, the frame's system menu is a `#32768` of the frame host with no AUMID. It also has **no owner**, so `within` left it out before this change too: nothing lost. Tooltips and drop-downs of a Store app's content were not opened; those windows are in the app's own process, where the rule does not apply (by reading).
- **`unchanged`:** compares name and identity only, so a title, size or focus change does not refuse. A file picker is another window: no refusal. A window that closes during the read gives `no_such_window`, which is true, and does not end the lease (`endsLease`). One extra refusal is possible when a lookup fails and then succeeds between the two reads; the next look works.
- **Cost for each tree:** one more `info`, 0.12 ms, on a tree of 96 ms (54 nodes, release build). `agree` is 0.05 ms, only for a window with an owner.
- **`harness-permissions`:** the branch touches nothing in `packages/agent` nor `packages/exec`; the file passes here together with the desktop tests.

### Point C: keep it

The measurement shows C costs little: four ordinary panels, none refused. It does not show that C blocks a panel, and sign-ins do not go through it. The reason to keep it is another one: the children check is also the **only** defence of D8, against a frame whose AUMID was rewritten to another app's. Dropping `dee52edb9` drops that too.

What a person could still lose: the whole window, while an app draws a panel of another package inside its frame (perhaps older Windows versions: not measured), with nothing to allow; and one look, when the app's process ends or cannot be read at that moment.

### Findings

**1. LOW, the words «a sign-in, for example»** (`docs/guide/configuration.md:354`, the changelog fragment, `desktop-lease.ts:316-319`). The executor's own measurement says the opposite: a sign-in is a separate window and the Store window is **not** refused. The guide promises a protection that is not there. Drop the example, and say that such a panel is a window of its own, asked for on its own.

**2. LOW, `tree.rs:270` (`shown`) has no test.** My mutations: `agree` removed survives, and the whole same-app condition made false survives too (`live_tree`, `live_dialog`, `pure`). The first cannot be reached today (a system dialog in the frame host). The second means nothing live checks that a browser's dialog finds its window's page; when it does not, no page is given and the look is refused, so it fails closed. The gap is older than this branch.

**3. LOW, `wire.rs:208` and `:234`: the calls to `unchanged` are not covered.** The function is tested; removing the call after the tree survives (`--bins`).

### Gate

PC, release build, `--include-ignored`: lib 20, main 7, dialog 13, live_dialog 2, live_store 5, live_tree 18, pure 51, all `ok`; `chords`, `group`, `icon` and clippy not run again. Here: desktop tests with `harness-permissions` 1232 pass, 16 skip, 0 fail; typecheck exit 0; lint clean. The full suite was not run again. I did not repeat the measurement of C.
The PC is as I found it: folder, task and lock removed, Calculator closed, unlocked.

**For the owner:** the executor reports seven hidden «Windows Security» processes on the test PC from older jobs, left alone. I did not look at them.
