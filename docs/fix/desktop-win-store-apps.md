# fix/desktop-win-store-apps — A Store app is known by its own name

> **Status:** implementation (plan, awaiting the owner's answers below)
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
| `windows.rs:216 within`, `belongs`, `holds` | right: the child's root is the frame (measured) | none |
| `actions.rs:210 hit_test`, `keyboard_check`, `focus`, `close` | right (repro) | none |
| `actions.rs:229 integrity_check` | reads the frame's process; input works (repro) | none. An elevated ordinary app is refused as today |
| `tree.rs:265 shown` | browsers' dialogs only; no browser lives in a frame | none |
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

### Notes / debt

- Starting a Store app by name or id is not possible today and stays so. It would be a new ability, its own task.
- A Store app's file picker is a window of its own (a system process), not tied to the app that opened it: unchanged.
- Classic programs are still known only by their executable, not by the name in their window.
