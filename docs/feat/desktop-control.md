# eval/desktop-control — tentacle drives the user's desktop (Win32 / macOS)

> **Status:** review (eval verdict below; Implementation holds only a proposed slice list until promoted)
> **Branch:** none — an `eval`, committed directly to `main` (AGENTS §10)
> **Size:** L overall → split into slices D0–D6 · **Blast:** load-bearing (a new permission kind on the single broker, a new protocol ask, OS-level input on the user's own machine) · **Suited:** Opus for this eval and every load-bearing slice; mandatory fresh-context Review on each
> **Changelog:** none (an eval; each promoted slice names its own fragment)

## Context

*— claude-opus-5-5, 2026-11-30*

**Question.** Should tentacle get a *desktop-control* tool family — see the
screen, type, click, manage windows — on the user's own computer, reached from
the phone or the laptop **through the relay** (not ssh), and if so: which
tools, where they run, under which trust model, how it relates to the browser
tools, and how it is built? Brief: TODO.md `eval/desktop-control` (owner
2026-11-30: «sarebbe top se su windows dessimo la capacità a tentacle di
gestire il pc, mouse, finestre ecc con le api win32»; «invece che tramite ssh
io pensavo anche tramite relay»).

**Evidence that it works (2026-11-30, owner's Windows 11 PC).** The
orchestrator drove the real Windows Terminal end to end: a scheduled task
created with `/IT` (runs in the *interactive* session) launched a PowerShell
script that used `SendInput` with `KEYEVENTF_UNICODE` for text and scan codes
from `MapVirtualKey` for keys, mouse wheel/click, `SetForegroundWindow`, and
captured `GetWindowRect` + `CopyFromScreen` screenshots. Lessons, each one a
design input below:

1. **An ssh session has no desktop.** OpenSSH on Windows runs the logon in a
   non-interactive window station: `SendInput`/`CopyFromScreen` there act on
   nothing. Only a process started *in the user's desktop session* can do it.
2. **Task conditions:** the default "start only on AC power" condition silently
   blocked the task on battery — a launch path must clear it (or not be a task).
3. **DPI:** without `SetProcessDPIAware` the capture was cropped on a scaled
   display (logical vs physical pixels). Every coordinate the model sees must
   be in ONE space, mapped by the helper.
4. **Quoting:** Windows Terminal treats `;` in its command line as a tab
   separator — launching apps must go through an argv API, never a shell
   string.

### What exists in tentacle today (verified)

- **The relay is a transport, not a trust point.** The daemon dials out to the
  relay; each phone stream is spliced into `acceptDevice`, "the same Noise
  handshake, the same device registry, the same `Connection` … and the same
  single broker" (`packages/daemon/src/relay-link.ts:1-18`,
  `acceptDevice` at `packages/daemon/src/device-accept.ts:113`), started by
  `tentacle daemon` (`startRelayLink`, `packages/cli/src/serve.ts:1216`). So a
  desktop tool on a `tentacle daemon` is reachable from the phone with **no
  new path**: it is an ordinary daemon-side tool, its asks ride the existing
  `permission_request`.
- **One broker, asks by kind.** `PermissionBroker`
  (`packages/core/src/permission.ts:333`) queues with `holdUntilSet` rather
  than auto-approve (`:314-324`). Each ask kind is classified three times, and
  a new kind does not compile until it is: `EXTERNAL_ANSWER` (who may answer,
  `:141`), `autoApproves` (the session's auto-accept, `:416`), `onceOnlyAsk`
  (no "always" option, `:464`).
- **The browser tools are the exact precedent.** A click/type in the user's
  real Chrome is its own kind `browser_action`: never auto-accepted
  (`permission.ts:424-425`), allow-once/deny only (`:464-467`), owner-only for
  external callers (`:148`), with an opt-in per-session AUTO mode that never
  answers a `hard` verdict (`browserAutoAnswers`, `:448`; the classifier's
  `hard` for payment/password, `packages/browser/src/classify.ts:109-136`). It
  is wired as a wire `tool` name mapped back to the kind on the client
  (`packages/client/src/permission-router.ts:166`,
  `packages/daemon/src/external/asks.ts:78`) and it needed a protocol bump
  (`packages/protocol/src/version.ts:40-46`: "an older client's auto-accept
  would answer it"). The tools are "offered only where the host passes a link
  (the worker, `serve`) — never a pod … never a sub-agent — and switched OFF
  per session by default" (`packages/tools/src/browser.ts:13-15`).
- **Images to the model already have a path.** `browser_shot` puts a capture
  in the session's tool-image store and returns ONE image ref
  (`packages/tools/src/browser.ts:921-972`; `ToolResult.image`,
  `packages/core/src/tool.ts:118-122`), `low` = 768 px long edge, `high` = the
  1568 px extraction edge (`packages/core/src/tool-images.ts:18-19`), refused
  over the model's byte cap or without vision (`browser.ts:949-958`). It
  states "Screenshots cannot be masked" (`browser.ts:928`).
- **A native helper per OS already ships.** `tentacle-voice` (SwiftPM,
  `native/voice-mac/`) is a release asset (`docs/feat/voice-release.md`), found
  next to the running `tentacle` or in `<configDir>/voice/bin`
  (`helperPathCandidates`, `packages/tui/src/voice-spawn.ts:52-67`).
- **Windows is not yet a daemon host.** The release matrix has no Windows
  target (`.github/workflows/build.yml:40-43`); `docs/eval/windows-support.md`
  lists the native-daemon prerequisites as W3 (shell), W4 (signals/lifecycle),
  W5 (local IPC), W7 (persistence fs — the `rename`-over-open-file `EPERM` gap),
  W11 (`.exe` assets).
- **Nothing detects a desktop session today.** `rg` over `packages/*/src` for
  `SSH_CONNECTION|SSH_TTY|launchctl|Aqua|DISPLAY|WAYLAND` finds no such check
  (2026-11-30).

### 1. What desktop control means as tools

One tool family, `desktop_*`, behind a `desktop` tool group (OFF by default,
like `browser`). Observation and action are separate tools so the read-only
part can ship (and be granted) first:

| Tool | What | Windows | macOS |
|---|---|---|---|
| `desktop_windows` | list top-level windows (id, app, title, bounds, focused, minimized) + displays | `EnumWindows`, `GetWindowThreadProcessId`, `DwmGetWindowAttribute(EXTENDED_FRAME_BOUNDS)` | `CGWindowListCopyWindowInfo`, `NSWorkspace` |
| `desktop_shot` | a capture of ONE window (default) or one display, `low`/`high` like `browser_shot` | `Windows.Graphics.Capture` (or `PrintWindow`/`BitBlt` fallback), per-monitor-v2 DPI aware | ScreenCaptureKit (`SCScreenshotManager`, window filter) |
| `desktop_tree` | the accessibility tree of one window (role, name, value, bounds, enabled, focus; password fields flagged, never their value) | UI Automation (`IUIAutomation`, ControlView, `IsPassword`) | AX API (`AXUIElement`, `AXSecureTextField`) |
| `desktop_type` | text into the focused element | `SendInput` + `KEYEVENTF_UNICODE` | `CGEventKeyboardSetUnicodeString` |
| `desktop_keys` | key chords (`ctrl+s`, `alt+tab`, arrows) | `SendInput` scan codes (`MapVirtualKey`) | `CGEventCreateKeyboardEvent` + flags |
| `desktop_mouse` | move / click / double / right / drag / wheel, at screenshot coordinates or at a `desktop_tree` element | `SendInput` (`MOUSEEVENTF_ABSOLUTE \| VIRTUALDESK`) | `CGEventCreateMouseEvent`, scroll wheel events |
| `desktop_focus` / `desktop_close` | bring a window forward / ask it to close | `SetForegroundWindow` (+ the `AllowSetForegroundWindow`/ALT-tap rule), `WM_CLOSE` | `AXRaise` + `NSRunningApplication.activate`, `AXPress` on close button |
| `desktop_launch` | start an app by id/path with an argv array | `CreateProcessW` / `ShellExecuteExW` (never a shell string: lesson 4) | `NSWorkspace.openApplication` |
| `desktop_clipboard` | read / write text | `OpenClipboard`/`CF_UNICODETEXT` | `NSPasteboard` |

Design points that apply to every OS:

- **Prefer the element tree to pixels.** `desktop_tree` + "click element N"
  is exact, DPI-free and a few hundred tokens; a screenshot + coordinates is
  the fallback for canvases, games, remote-desktop windows.
- **One coordinate space**: the pixels of the last `desktop_shot` of that
  window; the helper maps to physical/virtual-desktop coordinates (lesson 3).
  A click whose target window moved since the shot is refused ("re-shoot").
- **Linux, noted only**: X11 has XTest + XGetImage + AT-SPI; Wayland allows it
  only through the xdg-desktop-portal RemoteDesktop/ScreenCast portals (a user
  consent dialog per session, compositor-dependent). Not planned; the helper
  protocol must not assume Win32/macOS concepts beyond "window id".

### 2. Where it runs

- **Only on the user's own host, in the user's desktop session**: a
  `tentacle daemon` started *in* that session (macOS: a login item / the
  user's terminal; Windows: a per-user logon start — Startup folder or a
  logon task with `/IT` and the battery condition cleared, lesson 2 — never a
  Windows service, which lives in session 0 with no desktop), plus the
  in-process worker of a local TUI on the same machine. Reached from the phone
  or another laptop **through the relay** exactly like any `serve` session
  (`relay-link.ts`, above). Never in a pod or container (AGENTS §7, "a pod is
  not trusted": a pod-originated request to act on the laptop's screen is the
  textbook laptop effect a pod must not get), never a sub-agent, never
  `connect`'s remote end on another machine's behalf.
- **The daemon must know it has a desktop**, at start, and re-check before
  every action (a session can lock or disconnect under it). The helper answers
  `probe` with one of `ok | no_desktop | locked | secure_desktop |
  no_permission(…)`:
  - Windows: `ProcessIdToSessionId(self) != 0`; `OpenInputDesktop` succeeds
    and its name is `Default` (not `Winlogon` / the UAC secure desktop);
    `WTSQuerySessionInformation(WTSConnectState)` is `WTSActive` (a
    disconnected RDP session has no input); the window station is `WinSta0`.
    An ssh-started daemon fails these (lesson 1) → the `desktop` group is not
    offered, with the reason in `/tools`.
  - macOS: Security `SessionGetInfo` → `sessionHasGraphicAccess`; the session
    is on console (`CGSessionCopyCurrentDictionary` `kCGSessionOnConsoleKey`)
    and not screen-locked (`CGSSessionScreenIsLocked`); TCC grants checked
    with `AXIsProcessTrusted` and `CGPreflightScreenCaptureAccess`.
  Detection lives in the helper (OS calls) and its verdict → tool offering is a
  pure function in TS (AGENTS §7 "logic in pure modules").

### 3. Trust model (AGENTS §7)

- **A new ask kind `desktop_action`**, classified like `browser_action`:
  `EXTERNAL_ANSWER` = `owner-only` (an A2A/MCP caller never answers it),
  excluded from `autoApproves` (the session's auto-accept never answers it),
  `onceOnlyAsk` (allow-once/deny, no "always"). It rides the single broker —
  daemon raises `permission_request{tool:"desktop_action"}`, the client maps
  it back (`permission-router.ts:166` pattern). Like protocol 26 for browser
  actions, an older client could auto-accept it → it needs a
  `protocol.d/desktop-action.md` note (bump at merge).
- **No lasting "allow the desktop".** Nothing is ever stored beyond the
  session. The one convenience proposed (owner Q1) is a **control lease**: a
  single ask grants control of ONE named window (app + window id) for a short
  time (≤ 10 min) and only within the current turn; inside it, `desktop_type /
  keys / mouse / focus` on that window run unasked. The lease ends on: timeout,
  turn end, session detach of the granting device, the kill switch, physical
  user input (below), the window closing, or focus leaving it. **Always asked,
  even inside a lease (`hard`)**: `desktop_launch`, `desktop_close`, clipboard
  read, typing into an element the tree flags as a password field, any action
  on a different window, any action into a browser window (§4), any full-display
  capture.
- **Observation is disclosure.** `desktop_shot` / `desktop_tree` send what is
  on screen to the model provider and cannot be masked (as `browser.ts:928`
  already says for tabs). So: window-only by default; full display is a `hard`
  ask; a `desktop.neverCapture` list (defaults: password managers, Keychain
  Access, Windows Credential UI) whose windows are excluded from display
  captures and refused as targets; the result carries the untrusted-content
  frame (`untrustedFrame`, `@tentacle/browser`) because on-screen text is
  injection-capable input. Images stay in the session's tool-image store on
  the daemon host; only the ONE ref the tool returns goes to the model.
- **Size / tokens.** `low` (768 px edge) of a 16:9 window ≈ 768×432 ≈ 440
  image tokens on Anthropic's ≈ w·h/750 rule; `high` (1568 px) ≈ 1568×882 ≈
  1.8 k. A `desktop_tree` of a typical app window is 1–4 k text tokens but
  pruned to the visible/interactive subset it is usually smaller than a `high`
  shot — another reason trees are preferred. A turn that screenshots after
  every click grows fast: the tool description says "shoot when you need to
  see, not after every action" and the shot of an unchanged window returns
  "unchanged since ref X" (hash compare in the helper).
- **Phone-originated sessions** may use it (that is the owner's point), with
  three extra guarantees, because nobody may be watching the PC: the ask on the
  phone carries the current `low` thumbnail of the target window (the owner
  approves what they see, not a title); the lease maximum is shorter (owner Q3);
  and the on-screen indicator below is always shown at the PC, so a person at
  the PC sees it and can stop it.
- **Visible indicator + kill switch.** While any desktop *action* runs or a
  lease is live, the helper shows a top-most, click-through border around the
  controlled window plus a small banner "tentacle is controlling this window —
  press ⌃⌥⎋ / Ctrl+Alt+End to stop" (excluded from captures:
  `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` / SCK `excludingWindows`).
  Stop paths, each ends the lease and fails the in-flight call with "stopped by
  the user": the global hotkey (`RegisterHotKey` / a `CGEventTap`), the phone's
  stop button, and **physical input** — a low-level hook sees a human mouse
  move/key (Windows: `LLMHF_INJECTED`/`LLKHF_INJECTED` clear; macOS: event
  source PID ≠ the helper) and pauses control until re-granted.
- **Refuse what Windows/macOS protect**: the UAC secure desktop and the lock
  screen (probe ≠ `ok` → refuse, never try `SendInput` into them); elevated
  windows (UIPI blocks a medium-integrity `SendInput` anyway — report it,
  never offer to run the helper elevated); macOS Secure Event Input
  (`IsSecureEventInputEnabled`) → refuse typing.

### 4. Relation to the browser tools

For anything inside Chrome, the `browser_*` tools win and the desktop tools
step aside: they act on the DOM, mask page text and URL params, classify every
action with `hard` verdicts for payments/passwords (`classify.ts:109-136`), and
are scoped to the session's own tabs. Pixel control of a browser window would
bypass all of that. Rule: a `desktop_*` action whose target window belongs to
a browser is always a `hard` ask with the reason "use the browser tools"; only
`desktop_windows` lists it. Desktop control is for what the browser tools
cannot reach: native apps, OS dialogs (file pickers, the print dialog),
terminals, settings panes, apps without a DOM.

### 5. Implementation options

| Option | Latency | Signing / permissions | Distribution | Verdict |
|---|---|---|---|---|
| **Native helper per OS** (long-lived child, JSON lines over stdio, like `tentacle-voice`) | one spawn per daemon, then ~1–5 ms per input call; capture+encode in-process | macOS: TCC (Accessibility, Screen Recording) grants attach to a *stable* signed helper identity, so they survive `tentacle update`; Windows: one Authenticode-signed exe for SmartScreen | release assets `tentacle-desktop-darwin` (universal, as voice-release) and `tentacle-desktop-windows-{x64,arm64}.exe`, found by the `helperPathCandidates` rule | **pick** |
| FFI from Bun (`bun:ffi`, unused in the repo today) | lowest per call | TCC would attach to the ad-hoc-signed `tentacle` binary whose code hash changes every release → re-grant after each update (to verify in D2); ScreenCaptureKit is async ObjC/Swift, UIA is COM — both hostile to C FFI | nothing extra | no |
| PowerShell (+ `Add-Type` C#) / `osascript` | 300 ms–1 s per call (the 30/11 run), AMSI/execution policy, no persistent hooks for the kill switch | none | nothing extra | prototype only |

Pick: **a native helper per OS**, one wire protocol (`probe`, `windows`,
`shot`, `tree`, `input`, `lease`, `indicator`, `stop` event), TS side owns
every decision (lease, `hard` classification, coordinate validation) in a pure
module tested against a **fake helper**. macOS helper in Swift (as
`native/voice-mac`); Windows helper in Rust (`windows` crate: Win32 + UIA COM +
Graphics.Capture, one static exe, no .NET runtime), per-monitor-v2 DPI aware via
manifest (lesson 3). Both are long-lived and owned by the daemon (spawned on
first use, killed with it).

### 6. Owner questions

1. **Approval granularity.** *Recommend: the per-window control lease* (one ask
   → ≤ 10 min on one window within the turn; launch/close/clipboard-read/
   password/other-window/full-screen still asked every time). Alternative: an
   ask per action — safest, but a "fill this form" turn becomes 20 prompts.
2. **First OS.** *Recommend: OS-agnostic core + macOS helper first* — `tentacle
   daemon` already runs natively there and is your daily driver; the Windows
   helper lands right after the windows-support prerequisites (W4/W5/W7/W11),
   since a Windows daemon in the desktop session needs them. Alternative:
   Windows first, which means pulling those W slices forward.
3. **Phone-originated control.** *Recommend: allowed, with the thumbnail in the
   ask, a 5-minute lease cap from the phone, and the PC-side indicator always
   on.* Alternative: phone may observe only (shots/trees), actions only from a
   device on the same machine.
4. **Screen privacy.** *Recommend: window-only captures by default, full display
   as an every-time ask, and a `desktop.neverCapture` list pre-filled with
   password managers.* Alternative: any capture inside a lease.

### Owner decisions (2026-11-30)

- **Q1–Q4: all four recommendations accepted** — per-window control lease (≤ 10 min, one window, within the turn; launch/close/clipboard-read/other-window/full-screen asked every time); OS-agnostic core + macOS helper first, Windows right after its prerequisites; phone-originated control allowed (thumbnail in the ask, 5-minute cap from the phone, PC-side indicator always on); window-only captures by default, full display asked every time, `desktop.neverCapture` pre-filled with password managers.
- **Indicator, owner requirement:** «ci deve essere una miniatura tra le app, come oggi il plugin browser, in modo tale che l'utente veda quando è attivo tentacle control». A persistent tentacle item where the user's apps live — the macOS menu bar / the Windows notification area (tray) — present while the desktop helper runs, and visibly ACTIVE (mascot + state, not colour alone) while a lease is held or an action runs, the way the browser extension marks the tab group it drives today. From it: which session holds control, on which window, time left, Stop — and **extend** (owner, same day: «dall'iconcina si può allungare il tempo di controllo»): +10 min on the SAME window and session, chosen by the person at the PC (a local click is the user's own answer, so it may extend; the model can never extend its own lease, and a phone-held lease keeps its 5-minute cap per ask). Part of D3 (the helper owns it); mockups (≥ 2 variants) before D3.

- **Phone parity (owner, same day: «il telefono dovrebbe rispecchiare il pc» → «si parità»), replacing Q3's 5-minute phone cap:** the phone has the SAME lease (≤ 10 min, one window) and the SAME controls as the PC indicator — a banner in the session with who holds control, the window, time left, **Stop** and **+10 min** (a person's answer, from the PC or the phone; never the model). What makes it safe from afar (owner: «mi piace tantissimo»): the banner carries a **live thumbnail of the controlled window**, refreshed while tentacle works (only the leased window, the same capture the tools already take, low rate and small size, never a window in `desktop.neverCapture`), so the phone user sees what is happening on the PC. Part of D4.

*— claude-opus-5-5 (orchestrator), 2026-11-30*

## User notes

*— claude-sonnet-5-5, 2026-12-01 (docs/fix/desktop-windows-usability.md)*

- **The «private window picker» prompt (macOS).** macOS may ask «… requesting
  to bypass the system private window picker and directly access your screen».
  This is expected: tentacle captures one window directly instead of going
  through the system picker. Answer **Allow**; macOS asks again from time to
  time. `tentacle desktop setup` prints the same note.
- **A short window list.** `desktop_windows` lists the windows on screen that
  are at least 100×100, the focused app's first, one per line. `app` keeps one
  app's windows; `all: true` adds minimized, other-Space and tiny ones. Apps in
  `desktop.neverCapture` are never listed.
- **Panels and sheets.** An open/save panel can belong to a separate system
  process («Open and Save Panel Service (TextEdit)»). It is listed with the app
  it works for, and never-capture, browser and terminal rules apply to every
  name it carries. It is its own window: a 10-minute lease on the document does
  not cover it.
- **Window ids change.** When an id is gone, the answer names that app's windows
  on screen (ids and sizes, no titles); `desktop_focus` switches to the app's
  window only when there is exactly one, and still asks.

## Implementation

*— claude-opus-5-5, 2026-11-30*

Empty until promoted. Proposed slices (dependency order):

| # | Slice | Size | Blast | Depends |
|---|---|---|---|---|
| D0 | `desktop_action` ask kind: `EXTERNAL_ANSWER` / `autoApproves` / `onceOnlyAsk`, wire mapping (`permission-router.ts`, `external/asks.ts`), `protocol.d/desktop-action.md`; pure lease module (grant, scope, expiry, end reasons, `hard` rules) | M | **load-bearing** (single broker, protocol ask) | — |
| D1 | Helper wire protocol + fake helper; read-only tools `desktop_windows` / `desktop_shot` / `desktop_tree` in a `desktop` group OFF by default, offered only by the worker and `serve` (never pod/sub-agent), gated on `probe = ok`; image store reuse | M | cross-module | D0 |
| D2 | macOS helper (Swift: SCK, AX, `CGWindowList`), `tentacle desktop setup/status` for the TCC grants, release asset `tentacle-desktop-darwin`, installer | M | cross-module (CI + installer) | D1 |
| D3 | Action tools (`type`/`keys`/`mouse`/`focus`/`launch`/`close`/`clipboard`) + lease + indicator + kill switch (hotkey, physical input) + secure-desktop/lock/UIPI refusals, macOS first | M | **load-bearing** (OS input on the owner's machine) | D2 |
| D4 | Mobile: ask card with the window thumbnail, lease banner with a Stop button, `/tools` desktop row | S–M | contained | D3 |
| D5 | Windows helper (Rust: `SendInput`, `EnumWindows`, UIA, Graphics.Capture, DPI v2, `OpenInputDesktop`/WTS probe), logon-start guide (`/IT`, battery condition), `.exe` assets | M | cross-module | D3 + windows-support W4/W5/W7/W11 |
| D6 | Linux (X11/portals) | — | — | not planned |

## Execution

*— claude-opus-5-5, 2026-11-30*

Empty (an eval carries no code).

## Review — eval verdict

*— claude-opus-5-5, 2026-11-30*

**Verdict: worth building, as a browser-tools-shaped feature on `tentacle
daemon`.** Everything it needs on the tentacle side already exists as a
pattern: the relay is a pure transport into the same `Connection` + single
broker (`relay-link.ts:1-18`), an "acts as the user" ask kind with no
auto-accept and no "always" is exactly `browser_action` (`permission.ts:141-467`),
images to the model go through the tool-image store (`browser.ts:921-972`),
and native helpers already ship as release assets (`voice-spawn.ts:52-67`). The
new risk is not plumbing but blast: real input on the owner's machine,
possibly from a phone with nobody at the PC. The design answers it with
four mechanisms no current tool has — a short window-scoped lease instead of
any lasting grant, `hard` asks for everything irreversible or disclosing, a
PC-side indicator with three stop paths (hotkey, phone, physical input), and
refusal of secure desktops — and each one is a pure-module decision testable
with a fake helper.

**What does not hold yet / unverified.**
- The Windows path is gated on the native-Windows daemon (windows-support
  W4/W5/W7/W11); the 30/11 run proved the Win32 calls, not a daemon hosting them.
- The TCC claim (an ad-hoc-signed `tentacle` loses its grants on update, a
  stable signed helper keeps them) is from platform knowledge, not measured
  here — D2 must verify it on two consecutive builds before relying on it.
- Physical-input detection via the injected flags and the capture-exclusion
  affinity are documented OS behaviours, not yet probed on the owner's PC.
- Token figures use Anthropic's published ≈ w·h/750 approximation; other
  providers price images differently.

**How this eval was made.** Static reading only, every tentacle claim cited;
no code written, no experiment run (none needed to decide the shape: the
empirical part is the owner's 30/11 Windows run).
