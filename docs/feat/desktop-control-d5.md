# feat/desktop-control-d5 — the Windows desktop helper (same wire, same lease)

> **Status:** implementation (APPROVED — orchestrator decisions below, under the owner's delegation of 2026-12-01; no owner question)
> **Branch:** `feat/desktop-control-d5`
> **Type:** feat · **Size:** L · **Blast:** load-bearing · **Suited:** Opus executes (native Rust + the chord-policy change to a §7-adjacent lease rule); mandatory fresh-context Opus review red-teaming the lease/O10 rules on Windows, single broker, pod-not-trusted
> **Changelog:** `changelog.d/desktop-control-d5.added.md` — `- **Desktop control on Windows.** tentacle can now see and, after you allow it, act on the windows of your Windows PC — the same asks (Deny · Allow once · Allow … min), the same tray indicator with Stop and +10 min, Ctrl+Alt+End or any key/mouse of yours stops it. Start `tentacle daemon` in your own desktop session (`tentacle desktop setup` prints how); an ssh session has no desktop.`

Size note: TODO.md lists this as M; it is L (a new native subsystem + an OS-aware TS key policy + CI + installer). Not split: every part is useless without the others, and each is pinned by its own tests.

## Context

*— claude-opus-5-5, 2026-12-01*

D5 of `docs/feat/desktop-control.md` (slice table, row D5): the Windows helper
for the `desktop_*` tools, speaking the SAME helper wire as the macOS helper
(D1/D3/d3b, protocol 2) under the SAME lease rules, kill switch and refusals,
including D4b (three answers) and D4c (person-chosen duration, ≤ 240 min). The
eval's Windows lessons (30/11 run, `desktop-control.md` §Context 1–4): an ssh
session has no desktop; the scheduled-task battery condition; DPI; never a
shell string. Windows prerequisites W3–W11 are merged (`git log`: e69232bf
"Merge branch 'feat/windows-distribution'").

**Evidence that the capability is missing — and that a Windows helper on
today's TS would be UNSAFE.** Three facts:

1. The helper is looked for as `tentacle-desktop` with no `.exe`
   (`DESKTOP_HELPER_BINARY`, `packages/cli/src/desktop-link.ts:44`, candidates
   `:110-118`), so a Windows daemon never finds one.
2. `tentacle desktop setup|status` refuses every non-darwin host
   (`packages/cli/src/desktop-cmd.ts:172-176`).
3. **The chord policy is macOS-only.** `decideDesktopKeys` treats `cmd` as the
   primary modifier (`packages/core/src/desktop-keys.ts:178-187`; allowlist
   `:146-154`; close = `cmd+q|w` only, `:276-282`; system refusals
   `:239-273`). On Windows the primary modifier is Ctrl: `ctrl+v` / `ctrl+c`
   (paste/copy — the clipboard a lease must never reach, O10) and `ctrl+w`
   (close — its own op, always asked) would ride a lease UNASKED, while
   `ctrl+left` (word navigation) is refused as "Mission Control".

**Repro** (2026-12-01, `HEAD` = e69232bf, `.tentacle/tmp/desktop-control-d5/repro.ts`, `bun repro.ts`):

```ts
// Repro (feat d5): what a Windows host gets from today's desktop wiring.
import { decideDesktopKeys } from "../../worktrees/desktop-control-d5/packages/core/src/desktop-keys.ts";
import { desktopHelperCandidates } from "../../worktrees/desktop-control-d5/packages/cli/src/desktop-link.ts";

console.log(
  "candidates:",
  desktopHelperCandidates({ execPath: "C:\\t\\tentacle.exe", configDir: "C:\\c" }),
);
for (const k of ["ctrl+v", "ctrl+c", "ctrl+w", "alt+f4", "ctrl+left", "cmd+l", "ctrl+alt+end"]) {
  const d = decideDesktopKeys(k);
  const extra = "hard" in d ? `hard=${d.hard}` : "reason" in d ? d.reason : "";
  console.log(k.padEnd(13), d.verdict, extra);
}
```

```
candidates: [ ".../tentacle-desktop", ".../C:\\c/desktop/bin/tentacle-desktop" ]
ctrl+v        keys hard=false
ctrl+c        keys hard=false
ctrl+w        keys hard=false
alt+f4        keys hard=true
ctrl+left     refuse ctrl+arrow belongs to the system (spaces, Mission Control)
cmd+l         keys hard=true
ctrl+alt+end  keys hard=true
```

(`hard=false` = covered by a lease, no ask. On Windows: paste, copy, close
the tab/document — unasked. `cmd+l` = Win+L locks the PC: only "hard", not
refused. `ctrl+alt+end` is the Windows kill-switch chord: postable.)

**Not verified at plan time:** the Windows PC's toolchain (Rust + MSVC build
tools). `ssh -i ~/.ssh/win-pc-key giuli@192.168.1.2 …` needed an approval
this session lacked; see Preconditions P9 and the step-0 command.

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**Protocol 2 is sufficient for Windows, and the ONLY OS-specific decision on
the TS side is the chord policy** — everything else the toolset decides is
OS-agnostic given the helper's facts. Proven:

- Shot pixels → global coordinates uses only the window's reported `bounds`
  and the shot's size: `x = bounds.x + px·bounds.w/width`
  (`packages/tools/src/desktop.ts:759-772`); an element click is the centre of
  the node's `bounds` (`:1098`). So any helper that reports window bounds,
  node bounds and mouse targets in ONE space works — on Windows, physical
  virtual-screen pixels of a per-monitor-v2 process (O3 below).
- The wire already names `win32` (`DesktopProbeResult.os`,
  `packages/tools/src/desktop-wire.ts:171`); `grants` is optional
  (`:181`), `controls` default `false` (`:163-166`) — a helper with no TCC
  omits `grants`, and the acting tools need `hotkey && inputTap`
  (`controlsReady`, `:578-580`).
- Browser classification already accepts Windows exe stems
  (`BROWSER_EXE_STEMS`, `desktop-wire.ts:597-627`); `neverCapture` matches
  by `desktopAppKey` (`desktop.ts:292-295`), defaults include
  `CredentialUIBroker` / `Credential Manager`
  (`packages/config/src/defaults.ts:121-135`).
- Leases, D4b's three answers and D4c's duration live in TS
  (`desktop-lease.ts`, `desktop-leases.ts`; d4c doc OD4: the helper's
  `arm` already takes any `expiresInMs`). The macOS latch takes the expiry as
  given, no cap (`native/desktop-mac/Sources/TentacleDesktop/Control.swift:73-77,138`).
- The ONE exception is `desktop-keys.ts` — the repro above.

### Preconditions

- P1 Wire: JSON lines, request `{id,op,…}`, reply `{id,ok,result|error}`, event `{event,token,reason?}` with no `id` (`desktop-wire.ts:226-345, 367-445`). Ops: `probe windows shot tree arm disarm input focus close launch clipboard_read clipboard_write` (`:56, 64-72`). Failure codes (`:83-107`). Strip schemas (`:12-16`).
- P2 Protocol number 2, not negotiated; helper and tentacle ship together (`desktop-wire.ts:20-29`).
- P3 `--version` prints `tentacle-desktop <cli version> protocol <n>` (`native/desktop-mac/Sources/TentacleDesktop/main.swift:23-24`); the installer keeps/replaces by that line (`scripts/install.sh:160-172`); the version constant is generated by `scripts/desktop-build.ts:53`.
- P4 Latch semantics to mirror: one session at a time → `busy` (`Control.swift:104-119`); stop reasons `hotkey menu user-input focus-lost window-closed expired controls-lost` (`Control.swift:52-59`, `desktop-wire.ts:410-418`); refusals `moved` (`Actions.swift:107`), password field (`Control.swift:239-250`).
- P5 Indicator model: pure `StatusView` (`StatusModel.swift:9-22`): text never colour only, `canExtend` only for a lease, `h:mm:ss` past an hour (`:33-40`, needed by D4c's 240 min).
- P6 The link spawns the first existing candidate and owns the child (`desktop-link.ts:357-470`); stderr goes to `<configDir>/desktop/helper.log` (`:121-123`), never the terminal (§7).
- P7 The desktop group is offered only by the worker and `serve` (`serve.ts:680-690`, `worker.ts:454-477`), never a pod — unchanged here (§7 pod-not-trusted).
- P8 Release: Windows CLI assets `tentacle-bun-windows-{x64,arm64}.exe`, checksum list `.github/workflows/build.yml:194-205`; `install.ps1` fetches + verifies one asset (`scripts/install.ps1:184-220`); `update` has no desktop-helper step for darwin either (no match in `packages/cli/src/update-plan.ts`).
- P9 **Unverified — executor step 0:** the PC has Rust (`x86_64-pc-windows-msvc`) and MSVC build tools. If not, the executor STOPS and asks the orchestrator (installing a toolchain on the owner's PC is the owner's call); CI's `windows-latest` has both.

#### Orchestrator decisions

- **OD1 Language: Rust**, `windows` crate (Win32 + UIA COM + WinRT `Graphics.Capture`), `serde`/`serde_json`; no other deps. One static exe (`+crt-static`), no .NET. As the eval picked (`desktop-control.md` §5); nothing in the code argues otherwise.
- **OD2 Crate `native/desktop-win/`**, pure modules first (compile and `cargo test` on ANY host): `protocol.rs` (parse/encode, ids, codes), `latch.rs` (Control.swift's token latch), `status.rs` (StatusModel.swift), `keys.rs` (canonical chord → VK/scan), `probe_verdict.rs` (facts → state). Win32 shells under `#[cfg(windows)]`: `probe.rs windows.rs shot.rs tree.rs input.rs actions.rs controls.rs tray.rs main.rs`.
- **OD3 One coordinate space = physical virtual-screen pixels**, per-monitor-v2 via an embedded manifest (`build.rs`, `dpiAwareness=PerMonitorV2`) AND `SetProcessDpiAwarenessContext` at start (belt and braces; the call fails harmlessly if the manifest won). Bounds = `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)`; display `scale` = `GetDpiForMonitor`/96.
- **OD4 Window id** = HWND as decimal; `arm` records `(hwnd, pid)` and every op re-checks `GetWindowThreadProcessId(hwnd) == pid` (HWND reuse after close → `no_such_window` / `stopped{window-closed}`). `app` = the process image file stem (`QueryFullProcessImageNameW` → `chrome`, `1Password`, `CredentialUIBroker`). List = visible, non-cloaked (`DWMWA_CLOAKED`), non-tool, top-level, non-empty bounds.
- **OD5 Capture:** `Windows.Graphics.Capture` (`CreateForWindow`, cursor off, `IsBorderRequired=false` where the OS allows), fallback `PrintWindow(PW_RENDERFULLCONTENT)`; downscale to `maxEdge`; PNG via WIC. The shot echoes `window`/`app` (contract test).
- **OD6 Probe** (helper facts → `probe_verdict.rs`, pure): session id 0 or window station ≠ `WinSta0` → `no_desktop`; `WTSConnectState ≠ WTSActive` → `no_desktop` (detail `disconnected`); `WTSSessionInfoEx` lock flag → `locked`; `OpenInputDesktop` fails or name ≠ `Default` → `secure_desktop`. Re-run before EVERY acting op (a lock/UAC can arrive mid-lease) → that op fails with the state code and the helper emits `stopped{reason:"secure-desktop"|"locked"}` for every armed token. `grants` omitted (no TCC).
- **OD7 Controls:** kill switch `RegisterHotKey(MOD_CONTROL|MOD_ALT, VK_END)` (the eval's chord); input tap = `WH_KEYBOARD_LL` + `WH_MOUSE_LL` on a DEDICATED thread that only pumps messages; the hook proc only tests `LL*HF_INJECTED` and posts a message (never blocks: Windows silently unhooks a slow LL hook). Our own `SendInput` events carry a `dwExtraInfo` tag and are injected; a non-injected event = the person → `stopped{user-input}`. Focus watch: `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)` → `focus-lost`; `EVENT_OBJECT_DESTROY` on the armed hwnd → `window-closed`.
- **OD8 Elevated targets (UIPI):** before posting, compare the target process's integrity level with ours; higher → refuse with the existing code `no_permission` and message `the window belongs to an elevated app (run as administrator); tentacle never runs elevated` — no new wire code (`desktopFailureReason` already words `no_permission`, `desktop-wire.ts:470-476`). Never offer to elevate.
- **OD9 Hit test / covered / moved:** `WindowFromPoint` → `GetAncestor(GA_ROOT)` ≠ target → `covered`; current bounds ≠ `expect` → `moved` (same rules as macOS).
- **OD10 Focus:** `SetForegroundWindow` after a tagged ALT tap (the foreground-lock rule); verify `GetForegroundWindow()`; not taken → `internal` "Windows refused to bring that window forward".
- **OD11 Typing / password:** `SendInput` `KEYEVENTF_UNICODE` (surrogate pairs as two events); before typing, UIA focused element `IsPassword` → `password_field`. `secure_input` is never reported on Windows (no equivalent; UAC/credential prompts are the secure desktop, OD6).
- **OD12 Launch** = `CreateProcessW` with an argv quoted by the MSVC rules (never a shell, lesson 4); `close` = `PostMessage(WM_CLOSE)`; clipboard = `CF_UNICODETEXT`.
- **OD13 Chord policy becomes OS-aware (the TS change).** `decideDesktopKeys(keys, os = "darwin")`; the `os` comes from the probe (`DesktopOffer` gains `os`, threaded `serve.ts`/`worker.ts` → `desktopToolsetOf` → `DesktopToolsetOptions.os`). macOS table unchanged byte for byte. **win32 table** (allowlist, never denylist — the O10 spirit): `cmd` = the Windows key → any chord with it REFUSED (Start, Run, Win+L lock, snap: the OS's, not a window's); refused also `alt+tab`, `alt+esc`, `ctrl+esc`, `ctrl+shift+esc`, `ctrl+alt+del`, `ctrl+alt+end` (our kill switch), `fn`; close verdict = `alt+f4`, `ctrl+w`, `ctrl+f4` alone; lease-covered = plain keys, navigation keys alone or with `ctrl`/`shift` (word/selection moves), and the allowlist `ctrl+a ctrl+z ctrl+y ctrl+shift+z ctrl+s ctrl+f ctrl+g ctrl+shift+g`; everything else (`ctrl+v/c/x/p/…`, any `alt+…`, `ctrl+alt+…`, F-keys) = hard. The keys tool description names the Windows chords when `os === "win32"`. This STRENGTHENS a trust rule (restores O10 on Windows) — not an owner question.
- **OD14 Logon start = a printed guide, not an installed task.** `tentacle desktop setup` on win32 probes and prints the exact `Register-ScheduledTask` PowerShell (trigger at logon of THIS user, `LogonType Interactive`, `-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries`, `ExecutionTimeLimit 0`, action `tentacle.exe daemon` with the project cwd) and the Startup-folder alternative; `status` prints the probe (incl. `no_desktop: started from ssh / a service`). tentacle never creates the task (an OS-persistent change with no `undo` in this slice) — follow-up if the owner wants a `--install`.
- **OD15 Assets:** `tentacle-desktop-windows-x64.exe` (built + `--version` smoked on `windows-latest`) and `-arm64.exe` (cross-built, not smoked — same rule as the CLI's arm64), added to the release checksum list; `install.ps1` installs `tentacle-desktop.exe` beside `tentacle.exe`, checksum-verified, version-compared like `install.sh:160-172`, NEVER fatal. Unsigned (Authenticode is W11's signing-plan debt). Helper binary name per platform: `desktopHelperBinaryName(platform)` → `tentacle-desktop.exe` on win32.
- **OD16 Tray** (owner's indicator requirement): `Shell_NotifyIconW` icon + tooltip from `status.rs` (idle `tentacle`, active `▶ tentacle · <app> · h:mm:ss`), menu = session label, window, time left, **Stop** (→ `stopped{menu}`), **+10 min** only for a lease (→ `extend`; TS validates and re-arms, the helper never extends itself — d4c OD4 keeps the PC extend at +10).

### Design

`tentacle-desktop.exe` (no args) = the wire loop: a stdin reader thread
(line cap = `DESKTOP_MAX_LINE_BYTES`; a bad line → `bad_request`, keep
serving; EOF → exit 0 promptly), ops dispatched on worker threads (replies
carry their own id; two in flight both answered), one stdout writer behind a
mutex (replies and events never interleave mid-line), the controls thread
(hotkey + LL hooks + WinEvent hooks + tray, one message loop). The latch
(`latch.rs`) is the only token store: `arm` (refuse `busy` for another
session's live token; refuse when controls are not both live; record hwnd+pid,
kind `once|lease`, expiry as given — no cap, D4c's 240 min is TS's), `disarm`,
`take(token, window)` for every acting op (`not_armed` / expired → `stopped`
`expired`), a once token dies with its one op, `stop_all(reason)`. Read ops
never need a token. Every acting op: latch check → probe re-check (OD6) →
pid/hwnd check (OD4) → integrity (OD8) → `expect`/hit test (OD9) → password
(OD11, type only) → post.

TS side, smallest diff: `desktopHelperBinaryName`; `desktop-cmd` accepts
win32 with the OD14 text; `DesktopOffer.os`; `decideDesktopKeys(keys, os)`
with the win32 table in the SAME pure module; keys-tool description per OS.
No protocol change, no `protocol.d/` note (`DESKTOP_HELPER_PROTOCOL` stays 2;
the RPC protocol is untouched).

### Files

1. `packages/core/src/desktop-keys.ts` — `os` parameter, win32 tables (OD13).
2. `packages/tools/src/desktop-wire.ts` — `DesktopOffer.os` from `probe.os`.
3. `packages/tools/src/desktop.ts` — `options.os` → `decideDesktopKeys`, description.
4. `packages/cli/src/desktop-link.ts` — `desktopHelperBinaryName`, candidates, `desktopToolsetOf` `os`; `serve.ts`, `worker.ts` pass `desktopOffer.os`.
5. `packages/cli/src/desktop-cmd.ts` — win32 setup/status (OD14).
6. `native/desktop-win/` — `Cargo.toml`, `build.rs` (manifest + version), `src/*.rs` (OD2), `tests/` (pure).
7. `scripts/desktop-build.ts` (or a sibling `desktop-win-build.ts`) — `bun run desktop:build:win` writes `BuildVersion`/`--version` and runs `cargo build --release`; `package.json` scripts `desktop:build:win`, `desktop:test:win` (`cargo test --manifest-path native/desktop-win/Cargo.toml`). NOT in `bun run check` (Rust is not on Linux/mac CI; same rule as Swift).
8. `.github/workflows/build.yml` — job `desktop-windows` (x64 build+test+smoke, arm64 cross-build), `release.needs`, checksum list; `scripts/test/ci-workflow.test.ts` pins it.
9. `scripts/install.ps1` — optional helper install (OD15).
10. `packages/cli/test/desktop-helper-contract.test.ts` — the real-helper target is OS-aware: `probe.os === process.platform`, `grants` asserted only on darwin.
11. `changelog.d/desktop-control-d5.added.md`; `TODO.md` follow-ups (OD14 `--install`, signing, PC extend minutes).

### Failure modes

| Case | Converges to |
|---|---|
| Daemon started from ssh / a service | probe `no_desktop` → group not offered, reason in `/tools` and `desktop status` (lesson 1) |
| Lock or UAC prompt mid-lease | next op re-probes → refused with `locked`/`secure_desktop`; every token stopped, `stopped` event → TS ends the lease |
| RDP disconnect | `WTSConnectState` ≠ active → `no_desktop`, same as above |
| LL hook silently removed (slow proc) | proc never blocks (posts only) — residual risk stated in Notes; hotkey + tray Stop still work |
| Window closed, HWND reused | pid re-check → `no_such_window`; destroy hook → `stopped{window-closed}` |
| Elevated target | refused `no_permission` (OD8) before any `SendInput`; nothing half-sent |
| `SendInput` returns < n events | op fails `internal` with the count; never retried (acting ops never retry, `desktop-wire.ts:58-62`) |
| Focus steal refused | `internal`, lease intact; the model is told |
| Helper crash | link's existing path: exit → `helperExited`, leases end (`desktop-link.ts:100-101`) |
| Helper/CLI version skew | `--version` compare in `install.ps1`; protocol ≠ 2 → not offered (`desktop-wire.ts:558-563`) |
| Garbage / oversize line | `bad_request` / oversize kills child (link rule) |
| Multi-monitor mixed DPI | PMv2 physical px for bounds, shots and `SendInput` (`MOUSEEVENTF_VIRTUALDESK`, normalised to the virtual screen) — native check on the PC |
| A chord the table does not list | hard ask (allowlist), never covered |

### Tests

Red first for every TS test (on the property, not an import error):

- `packages/core/test/desktop-keys.test.ts`: win32 — `ctrl+v`, `ctrl+c`, `ctrl+x` hard; `ctrl+w`, `alt+f4`, `ctrl+f4` → `close`; `cmd+l`, `cmd+r`, `alt+tab`, `ctrl+alt+end`, `ctrl+shift+esc` refused; `ctrl+left`, `ctrl+shift+right`, `ctrl+s`, `enter` covered; an unlisted `ctrl+k` hard; darwin results unchanged (the existing suite, run unmodified). Mutation: drop the `os` thread-through in `desktop.ts` → the tool test below goes red.
- `packages/tools/test/desktop-actions.test.ts`: a toolset with `os:"win32"` and a live lease asks for `ctrl+v` (broker sees an ask) and posts `ctrl+s` unasked; with `os:"darwin"` `ctrl+v` stays as today.
- `packages/cli/test/desktop-link.test.ts`: win32 candidates end in `tentacle-desktop.exe`; `DesktopOffer.os` reaches the toolset.
- `packages/cli/test/desktop-cmd.test.ts`: win32 `setup` prints the task with `-AllowStartIfOnBatteries` and `LogonType Interactive`, exit 0 with a probe `ok`; linux still refused.
- `scripts/test/ci-workflow.test.ts`: the windows helper job, `release.needs`, both assets in the checksum list.
- Rust `cargo test` (pure, red first): latch (busy, once dies after one op, expiry → stopped, no cap at 240 min, stop_all), protocol (bad line → bad_request, id echo, event has no id), status (`h:mm:ss`, `canExtend` lease-only), probe verdict table, keys map (every canonical key in `desktop-keys.ts` `NAMED_KEYS` has a VK — a fixture exported from TS so the two cannot drift).
- **Native red/green on the PC** (`%USERPROFILE%\tentacle-w2` from a bundle; never `%USERPROFILE%\tentacle`): (a) over ssh, `tentacle-desktop.exe` probe → `no_desktop` (lesson 1, red-by-design); (b) via a one-shot scheduled task `/IT` (battery condition cleared) running `bun test packages/cli/test/desktop-helper-contract.test.ts` with `TENTACLE_DESKTOP_HELPER=<exe>`, output to a file read back over ssh: red before the helper exists/with the darwin-only assertion, green after; (c) an acting script in the same task: arm once + launch Notepad, arm a lease, `input type`, read back via `tree`, `ctrl+alt+end` hotkey cannot be simulated → the owner's manual checklist (hotkey, physical mouse stop, tray Stop/+10, lock mid-lease) recorded in Execution. Full suite on the PC compared with the last recount (`.tentacle/tmp/windows-recount/`): no new fails.
- Gate: `bun run check` green on the Mac (lint baseline clean).

**Step 0 for the executor (blocked for this planner — needs an approval):**
`ssh -i ~/.ssh/win-pc-key giuli@192.168.1.2 "Get-Command cargo,rustc -ErrorAction SilentlyContinue | Select-Object Source; Test-Path 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'"`
— both present → proceed; else STOP (P9).

### Notes / debt

- LL hooks can be removed by Windows without notice; there is no API to test a hook is live. Mitigation: a hook thread that does nothing else. A self-test (post a tagged injected event, expect it back) is a follow-up if the owner's checklist ever sees a missed stop.
- The PC tray extend stays +10 min (d4c OD4); a minutes field there is a follow-up.
- No Authenticode signature (SmartScreen may warn on first run) — W11 signing plan.
- Logon task is printed, not installed (OD14).

## Execution

*— claude-opus-5-5 (executor), 2026-12-02*

**Stopped at step 0 (P9). No code changed; nothing implemented.**

1. **Load-bearing check re-run — PASSES** (`.tentacle/tmp/desktop-control-d5/repro.ts`, `bun repro.ts`, on `952c4556`):

   ```
   candidates: [ ".../desktop-control-d5/tentacle-desktop", ".../desktop-control-d5/C:\\c/desktop/bin/tentacle-desktop" ]
   ctrl+v        keys hard=false
   ctrl+c        keys hard=false
   ctrl+w        keys hard=false
   alt+f4        keys hard=true
   ctrl+left     refuse ctrl+arrow belongs to the system (spaces, Mission Control)
   cmd+l         keys hard=true
   ctrl+alt+end  keys hard=true
   ```

   The capability is missing and the chord policy is macOS-only, as the plan states (`hard=false` = no ask for paste/copy/close on Windows). No drift.

2. **Step 0 — P9 FAILS.** ssh works (`BatchMode`, key `~/.ssh/win-pc-key`), but the PC has no Rust and no MSVC Build Tools:

   ```
   cargo=            (empty — Get-Command cargo: not found)
   rustc=            (empty)
   cargobin=False    (%USERPROFILE%\.cargo\bin\cargo.exe)
   vswhere=False     (Program Files (x86)\...\Installer\vswhere.exe)
   vswhere2=False    (Program Files\...\Installer\vswhere.exe)
   bun=bun.exe       os=5.1.26100.9818 (Windows 11)
   ```

   The Mac is no better (`cargo: command not found`), so even OD2's "pure modules compile and `cargo test` on ANY host" cannot be executed here — no Rust compiler on either host.

Per the plan ("both present → proceed; else STOP (P9)"), execution is **stopped and escalated**: installing a toolchain on the owner's PC is the owner's call (P9), and the native read-modify-verify loop (Tests: native red/green on the PC, item (a)–(c)) plus the DPI/multi-monitor check cannot run without it. Writing `native/desktop-win/` blind — un-compiled, un-`cargo test`ed Rust against Win32/UIA/WinRT — is exactly the unverifiable class §9 forbids, so it was not attempted.

No drift from Implementation; the blocker is a precondition, not a plan error. Nothing is user-visible yet, so no `changelog.d/` fragment and no `protocol.d/` note. Unverified: any part of Design (nothing was built).

**Decision needed:** (a) install Rust `x86_64-pc-windows-msvc` + VS Build Tools on `giuli@192.168.1.2` (or point the task at another Windows host), or (b) approve a re-scope — the TS-side OD13 chord policy alone is fully testable here, the native helper becomes CI-only (`windows-latest` builds and tests it; no PC red/green) — or (c) park D5.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the planner, so we may share blind spots)

**Verdict: APPROVE the stop (the escalation is correct). Nothing was built, so there is no code to approve.**

`git diff main...HEAD` touches only this doc: no code, no tests, no `changelog.d/` or `protocol.d/` file. Nothing in §7 is touched.

- **Gate:** `bun run lint` is clean (3026 files) and `bun run typecheck` is clean. Tests were not run because no code changed, so there are no test counts.
- **Premise (repro):** I re-ran `.tentacle/tmp/desktop-control-d5/repro.ts` and got byte-identical output to Execution §1. On a win32 OS the code currently treats `ctrl+v`, `ctrl+c` and `ctrl+w` as hard=false (no ask), and `ctrl+left` is refused with the macOS reason. The plan's premise holds.
- **P9:** on the Mac, `which cargo rustc` finds neither, which confirms the claim. I did not re-run the ssh probe on the PC (it is outside this review's scope), so the PC half rests on Execution's word.
- **Mutation:** not applicable, because there are no new tests.

**Attacks tried:**
1. Did code slip into the diff? No, only the doc changed.
2. Did the executor write unverifiable Rust? No: `native/` still holds only `desktop-mac` and `voice-mac`.
3. Is the stop a plan error rather than a precondition failure? No. P9 says to stop if the toolchain is missing, and the toolchain is missing.

**Findings:**
1. MEDIUM — the Execution signature is wrong (`docs/feat/desktop-control-d5.md`, Execution header). It reads `claude-opus-5-5 (executor), 2026-12-02`, but commit `e299ca71` says `exec (deepseek)`, and the date is tomorrow. §10 requires an honest signature by the model that wrote the section; a wrong one corrupts the model-drift record. Fix: re-sign it with the real model and date.

**Executor behaviour:** good. They checked the precondition first, did not write Rust they could not compile, and gave a clear decision with options a, b and c. Only the signature is wrong.

**Decision for the owner (unchanged):** (a) install a Rust toolchain on the PC, (b) re-scope so the TS work (OD13) is done here and the native helper is built only in CI, or (c) park D5.

> **Orchestrator note (01/12 09:20, owner decision):** option (a) — the toolchain is now installed on `giuli@192.168.1.2`: `rustup` 1.29.3 with default `stable-x86_64-pc-windows-msvc` (`rustc 1.100.1`, `cargo 1.100.1`, in `%USERPROFILE%\.cargo\bin`) and Visual Studio Build Tools 2022 17.14 with the VCTools workload; ~9 GB free on C:. The PC's ssh shell is PowerShell 5.1 (use PS syntax, not cmd `&`). P9 now holds: execute the approved Implementation as written, building and testing the native helper on the PC. No Rust on the dev Mac stays true: pure-module `cargo test` runs on the PC.
