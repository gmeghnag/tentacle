# fix/desktop-windows-usability — panels addressable, a short window list, GUI only through the desktop tools

> **Status:** implementation (APPROVED — orchestrator decisions below; no owner question open)
> **Branch:** `fix/desktop-windows-usability`
> **Size:** M · **Blast:** load-bearing · **Suited:** Sonnet executes, fresh-context Opus Review red-teaming the desktop trust rules (lease = one window, never-capture, terminal/browser classification)
> **Changelog:** `changelog.d/desktop-windows-usability.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-01*

First real desktop-control run on the owner's Mac (01/12, macOS 27.2.1, `~/bin/tentacle` 0.10.0+0719e432, helper protocol 2, both grants OK). Prompt «apri TextEdit e scrivi "ciao dal tentacolo"»:

1. `desktop_launch TextEdit` (3.0 s) → TextEdit shows its Open panel, no document.
2. `desktop_windows {}` took **19.4 s** and returned ~178 lines, mostly off-screen windows and UI scraps (64×64 `CursorUIViewService`, 1920×30 bars, minimized Terminal/Xcode).
3. `desktop_focus {"window":"17750"}` → «no such window», again after a second listing; `desktop_shot 17750/17751` → «no such window (a window id changes when it is reopened)».
4. The model fell back to `osascript` in the shell to write into TextEdit, bypassing the desktop ask, the lease and the menu-bar indicator; macOS then asked «Terminal wants to control TextEdit».
5. macOS showed «…requesting to bypass the system private window picker and directly access your screen» (expected for direct ScreenCaptureKit use; may recur).

Scope (owner, delegated details): (1) panels/sheets/dialogs listed and addressable as windows of the app that owns them; `focus` falls back to bringing the app to front when an id vanished; the error names the app's current windows; (2) `desktop_windows` lists only visible, reasonably sized windows by default, the frontmost app's first, with an `app` filter and `all: true`, one line each, and the 19 s measured and cut; (3) **no shell block**: one line, only when the desktop tools are on, telling the model to drive GUI apps only through them; (4) `tentacle desktop setup` and `docs/feat/desktop-control.md` explain the «bypass the private window picker» prompt.

**Repro** (2026-12-01, real helper `~/bin/tentacle-desktop`, read-only ops only: `probe` + 3× `windows`; script `.tentacle/tmp/desktop-windows-usability/time-windows.ts`):

```ts
// Times the REAL helper's read-only ops: probe, then `windows` three times.
const helper = process.argv[2] ?? `${process.env.HOME}/bin/tentacle-desktop`;
const child = Bun.spawn([helper], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
const reader = child.stdout.getReader();
let buf = "";
async function line(): Promise<string> {
  for (;;) {
    const nl = buf.indexOf("\n");
    if (nl >= 0) { const out = buf.slice(0, nl); buf = buf.slice(nl + 1); return out; }
    const { value, done } = await reader.read();
    if (done) throw new Error("helper exited");
    buf += new TextDecoder().decode(value);
  }
}
async function call(id: number, req: Record<string, unknown>) {
  const t0 = performance.now();
  child.stdin.write(`${JSON.stringify({ id, ...req })}\n`); child.stdin.flush();
  for (;;) { const msg = JSON.parse(await line()); if (msg.id === id) return { ms: Math.round(performance.now() - t0), msg }; }
}
const p = await call(1, { op: "probe", protocol: 2 });
console.log("probe", p.ms, "ms", JSON.stringify(p.msg.result ?? p.msg.error));
for (let i = 0; i < 3; i++) {
  const w = await call(10 + i, { op: "windows" });
  const ws = w.msg.result?.windows ?? [];
  const on = ws.filter((x: any) => !x.minimized);
  const sized = on.filter((x: any) => x.bounds.w >= 100 && x.bounds.h >= 100);
  console.log(`windows #${i}: ${w.ms} ms, total=${ws.length} onscreen=${on.length} onscreen&>=100x100=${sized.length}`);
  if (i === 0) for (const x of ws) console.log(`  ${x.minimized ? "min" : "on "} ${x.focused ? "F" : " "} ${Math.round(x.bounds.w)}x${Math.round(x.bounds.h)} ${x.app}`);
}
child.kill();
```

Output (abridged; the full 165-row dump is the same shape):

```
probe 151 ms {"controls":{"hotkey":true,"inputTap":true},"grants":{"accessibility":true,"screenRecording":true},"os":"darwin","protocol":2,"state":"ok"}
windows #0: 38 ms, total=167 onscreen=6 onscreen&>=100x100=3
windows #1: 35 ms, total=167 onscreen=6 onscreen&>=100x100=3
windows #2: 34 ms, total=167 onscreen=6 onscreen&>=100x100=3
  min   1920x30 TextEdit
  min   500x500 DocumentPopoverViewService (TextEdit)
  min   500x500 Open and Save Panel Service (QuickTime Player)
  min   500x500 Open and Save Panel Service (Safari)
  min   64x64 Open and Save Panel Service (Xcode)
  min   64x64 Open and Save Panel Service (Google Chrome)
  min   0x0 AuthenticationServicesHelper (Google Chrome)
  min   312x237 AutoFill (Google Chrome)
  min   64x64 CursorUIViewService
  on    1512x68 Terminal
  on  F 1512x913 Terminal
  on    1920x81 Google Chrome
  on    1920x958 Google Chrome
  …
```

What it establishes:
- **The helper is not the 19 s**: `windows` answers in 34–38 ms for 165–167 windows. `desktop_windows` asks the person EVERY time (`list_windows` is a hard op, `packages/core/src/desktop-lease.ts:53-62,193-196`; the tool gates before listing, `packages/tools/src/desktop.ts:806-813`), and that ask carries no preview (`desktop.ts:431`, no window). The 19.4 s is the person answering the ask.
- **96 % of the list is off-screen** (161/167): the Mac list asks ScreenCaptureKit for off-screen windows too (`native/desktop-mac/Sources/TentacleDesktop/Windows.swift:15-18`) and reports `minimized: !window.isOnScreen` (`Windows.swift:35`), so other Spaces, hidden apps and service placeholders all show up.
- **A panel is its own process**: macOS names the open/save panel's process «Open and Save Panel Service (<host app>)», a different `app` from the host (observed above for QuickTime/Safari/Xcode/Chrome). Its 500×500 / 64×64 off-screen placeholders are what a model picks from an unfiltered list.
- **Two id spaces**: `windows` (SC, off-screen included) is what `targetOf` checks (`desktop.ts:639-640`), but every acting op resolves the id in the on-screen-only CGWindowList (`Actions.swift:29-31,54-56`; `main.swift:251-252`; focus `Actions.swift:101-104`). An id of an off-screen window passes TS and fails in the helper.
- **Trust hole found while reproducing**: never-capture, browser and terminal classification match the `app` string only (`desktop.ts:597-603,815-816`; `desktop-lease.ts:185,386-389`). A panel of a never-capture app is listed as «Open and Save Panel Service (1Password)», which matches nothing, so it is listed and can be shot; a panel of Terminal is not `terminal`, so a lease on it is grantable (rule 5b bypassed). This task closes it.

Not reproduced here (needs the owner's screen: it opens TextEdit's panel): whether the VISIBLE panel window is owned by the service process or by TextEdit, and which `CGWindowID` AX reports as TextEdit's focused window while the panel is up. Execution step 0 settles it; the design works in both cases (see Load-bearing assumption).

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**The «no such window» is an id-space problem, not a race**: the model's ids came from a list that is 96 % off-screen windows (`Windows.swift:15-18,35`; repro 161/167), while every acting op resolves ids only among on-screen layer-0 windows (`Actions.swift:29-31,54-56`, `main.swift:251-252`). A default list restricted to on-screen windows therefore hands the model ids that the acting ops resolve. Proven: the list composition and the two lookups (cited). Not yet proven: that the visible Open panel is an on-screen layer-0 window in the CG list (step 0). If step 0 shows it is NOT (e.g. not layer 0), STOP and fix this plan (§8) — the fix then needs a helper-side change to the acting lookup, not just the filter.

### Preconditions

- The helper reports facts, TS decides (`desktop-wire.ts:7-9`; `Windows.swift:6-9`). Kept: the helper adds one fact (`host`), TS does all grouping, filtering and classification.
- Wire schemas are strip and additive fields need no `DESKTOP_HELPER_PROTOCOL` bump — precedent `grants`/`controls` (`desktop-wire.ts:166-176`). A new optional field on `DesktopWindowInfo` (`desktop-wire.ts:119-129`) follows it. **No bump, no `protocol.d/` note** (the tool's input schema is model-facing, not the RPC protocol).
- A lease is ONE window: rule 7 runs unasked only when `lease.window.app === window.app && lease.window.id === window.id` (`desktop-lease.ts:228-235`); any other window under a live lease is a hard ask that grants nothing (rule 8, `desktop-lease.ts:236-239`). Unchanged.
- Every scoped op lists right now and decides before the broker (`desktop.ts:631-663`); the ask goes through the session's ONE broker (`desktop.ts:545-587`). Unchanged; the focus fallback reuses `targetOf`.
- A disabled tool's description never reaches the model (`packages/agent/src/capabilities.ts:153-159`), and the desktop group is off per session unless enabled (`packages/core/src/tool-groups.ts:74-82`; `packages/cli/src/wiring.ts:1565`). So a line in a desktop tool's description is present exactly when that tool is on — no agent-loop change.
- The Windows helper already lists only visible, uncloaked, non-tool windows (`native/desktop-win/src/windows.rs:61-78`), reports `minimized` from `IsIconic` (`windows.rs:126`) and names a window's app from its owning pid (`windows.rs:115-122`). Win32 common dialogs run in the calling process, so they already list as their app.

### Design

#### Orchestrator decisions (owner delegated the details; none weakens an AGENTS §7 / D0 trust rule)

- **OD1 — A lease never covers a panel.** A panel/sheet/dialog is a different window id, so under a lease on the app's main window it is rule 8 (asked every time, grants nothing); with no lease live it is an ordinary rule-9 ask whose «Allow n min» leases THE PANEL only. No widening. (Possible later relaxation — «a lease covers its window's own sheet» — is an owner decision, not taken here.)
- **OD2 — Classification is fail-closed over every name a window carries**: the raw process name, the helper's `host`, and a «Name (Host)» suffix parsed by TS. A window is never-capture / browser / terminal if ANY of them matches. The parsed suffix only ever makes a window stricter; grouping and display use the helper's `host` only (a third-party app named «Foo (TextEdit)» is not shown as TextEdit's panel).
- **OD3 — The helper's `host` is reported only for a macOS system service**: the owning process's bundle id starts with `com.apple.` AND its bundle lives under `/System/` (SIP-protected), its name ends in « (Name)», and exactly ONE regular running app has that localized name. Otherwise no `host`.
- **OD4 — `desktop_windows` keeps its ask every time.** Titles disclose the screen (D0). The 19 s is the person; it is cut by needing the list less, not by skipping the ask: a short list (OD5) and `desktop_launch` naming the launched app's on-screen windows (OD6).
- **OD5 — Default list**: on-screen (`!minimized`), both sides ≥ 100 pt, the focused window's app group first (its panels with it, via `host`), then the rest in helper order; one line each: `id · app[ · panel of Host] · «title» · w×h[ · focused]`; then one footer `N more hidden (minimized, other Spaces or tiny) — all: true lists them` when N > 0. `app: "TextEdit"` keeps windows whose app OR host matches (`desktopAppKey`). `all: true` = today's list (still never-capture filtered). The ask detail names the filter (`payload`).
- **OD6 — Id-only disclosure without the list ask**: `desktop_launch`'s result and a «no such window» error may name, for ONE app the person already saw named (the app they approved launching / the app of the id the model used), its on-screen windows as `id · kind · w×h` — **never titles** (titles stay behind the list ask, D0). The app of a vanished id comes from a per-session memory of the last listing/launch (id → app), replaced on each listing, capped at 500, dropped on `helperExited`.
- **OD7 — Focus fallback**: `desktop_focus` on a vanished id whose remembered app has EXACTLY ONE on-screen window retargets to it through the normal `targetOf` (listed now, decided, asked with that window's preview unless a live lease is on that exact window). The result says so: `window 17750 is gone; focused TextEdit's window 17790 instead`. Zero or several candidates → the OD6 error (the model chooses). Only `focus` retargets; type/keys/mouse/close/shot/tree never do.
- **OD8 — The GUI line** (one constant, `DESKTOP_GUI_ONLY`): «Drive GUI apps only through these desktop tools — never osascript/AppleScript/JXA or `open -a … --args` scripting in the shell: those bypass the person's asks and the menu-bar indicator.» Appended to the descriptions of `desktop_launch` and `desktop_type` (the two acting tools the transcript's fallback replaced); present only when those tools are on (Preconditions). No shell block (owner).
- **OD9 — The picker prompt note** printed by `tentacle desktop setup` on macOS (after the helper's grants) and in `docs/feat/desktop-control.md` user notes: «macOS may ask "… requesting to bypass the system private window picker and directly access your screen": expected — tentacle captures one window directly instead of through the system picker. Answer Allow; macOS asks again from time to time.»

#### How it works

1. **Helper (Swift)** — `windowsResult` (`Windows.swift:11-39`) adds `host: { app }` per OD3 (a pure `serviceHost(name:bundleID:bundlePath:regularApps:)` function, unit-testable in `native/desktop-mac/Tests`). The acting side learns the same fact: `WindowFact` (`Actions.swift:18-24`) gets `hostPid: pid_t?`, computed by the same function. Then:
   - AX lookup (`focusResult` `Actions.swift:111-125`, close `:142-157`, tree `Tree.swift:61-72`): try the owner pid, then `hostPid` (frame/title fallback already exists in `findWindowElement`).
   - Activation (`Actions.swift:132`): activate `hostPid` when present (activating a view service does nothing).
   - `requireFocus` (`main.swift:265-270`): also true when `hostPid` is the frontmost app's pid AND that app's AX focused window has the fact's frame (the panel is what the keyboard reaches). Otherwise unchanged (stop + `stopped`).
   - Step 0 decides whether these three are needed at all: if the visible panel is owned by the HOST process, only `host` on off-screen placeholders matters and the three AX changes are dropped (record the drift).
2. **Wire (TS)** — `DesktopWindowInfo.host: z.object({ app: z.string().min(1) }).optional()` (`desktop-wire.ts:119-129`). Windows helper: unchanged (no host concept; its dialogs are in-process).
3. **Pure view module** `packages/tools/src/desktop-window-view.ts` (React-free, AGENTS §7 «logic in pure modules»): `namesOf(info)` (raw, host, parsed suffix), `windowListView(windows, { app?, all? }, neverCapture)` → `{ lines, hiddenCount, neverCount }`, `appWindowsLine(windows, appKey)` (OD6, no titles), `soleOnScreenWindow(windows, appKey)` (OD7).
4. **Core** — `DesktopWindow` gets `host?: string` and `aliases?: readonly string[]` (`desktop-lease.ts:42-48`); rule 1 (`:185`) refuses if `isNeverCaptured` matches the app OR any alias; `desktopAskRequest` detail (`:369`) shows `Host (panel: Raw) · id` when `host` is set, so the person sees both names. Rule 7's identity check stays `app` + `id` (raw name: stable for one window).
5. **Toolset** — `asWindow` (`desktop.ts:597-603`) sets `browser`/`terminal` from ANY name and passes `host`/`aliases`; the listing filters never-capture over every name (`:815-816`); `desktop_windows` takes `{ app?, all? }`; `targetOf` (`:639-640`) on a miss returns the OD6 error; focus implements OD7; launch appends OD6 after a fresh list; OD8 on two descriptions.
6. **CLI** — `desktop-cmd.ts:256-264`: on darwin `setup`, print the OD9 note (a constant `PICKER_PROMPT_NOTE`, tested).

### Files

Dependency order:
1. `native/desktop-mac/Sources/TentacleDesktop/Windows.swift`, `Actions.swift`, `Tree.swift`, `main.swift` (`requireFocus`); `native/desktop-mac/Tests/…` (the pure `serviceHost` function).
2. `packages/tools/src/desktop-wire.ts` (`host`).
3. `packages/core/src/desktop-lease.ts` (`host`/`aliases`, rule 1, ask detail).
4. `packages/tools/src/desktop-window-view.ts` (new, pure) + `packages/tools/src/desktop.ts`.
5. `packages/cli/src/desktop-cmd.ts` (OD9).
6. `docs/feat/desktop-control.md` (user note: picker prompt; short list; panels), `changelog.d/desktop-windows-usability.fixed.md`, this doc.
`native/desktop-win`: no change (no wire change; contract unchanged). No `protocol.d/` note.

### Failure modes

| Case | Converges to |
|---|---|
| Older helper (no `host`) with this tentacle | No grouping; classification still uses the parsed suffix (stricter only). Lists, asks and acts as today minus the off-screen noise. |
| A third-party app named «X (TextEdit)» | No `host` (OD3: not `/System/`); classified stricter by suffix only; shown under its raw name, so the ask never presents it as TextEdit's. |
| Two running apps share the host name | No `host` (OD3: exactly one) — listed as the raw service. |
| Panel closes between list and act | `targetOf` miss → OD6 error naming the app's current windows (no titles); focus → OD7 if exactly one candidate, asked. |
| Lease on TextEdit's document, a Save sheet opens | Sheet is another id → rule 8 hard ask per action (OD1). Input to the document while the sheet holds focus → `requireFocus` stops the lease (today's rule). |
| Remembered app has several / zero on-screen windows | Focus does not retarget; error lists them / says none on screen and suggests `desktop_windows`. |
| Model passes an id never listed | No memory entry → today's plain NO_SUCH_WINDOW. |
| `app` filter matches nothing | `no windows of "X" on screen` + the hidden count; never an empty success that looks like "no windows at all". |
| Default filter hides the only window the person means (other Space, tiny) | Footer says how many are hidden and how to get them (`all: true`); nothing silently dropped. |
| Helper exits | Memory cleared with the toolset's other per-helper state (`helperExited`). |
| `requireFocus` host branch misjudges | Fails closed: no frame match → `stopped` (today's behaviour), never posts to an unverified window. |

### Tests

All red on current code first (§9), then green; non-vacuity by mutation where named.

- `packages/tools/test/desktop-window-view.test.ts` (new): default filter drops minimized and <100 pt windows and counts them in the footer; focused app's group first with its `host` panels; `app` filter matches raw or host; `all: true` keeps everything but never-capture; **never-capture matches a panel via `host` and via the parsed suffix** (red today: «Open and Save Panel Service (1Password)» is listed); OD6 line carries no title (assert a planted title is absent).
- `packages/tools/test/desktop.test.ts` (fake backend, `fakeBackend` at :37): `desktop_windows` with the repro's shape (165 windows, 6 on screen) returns ≤ 6 lines + footer; the ask detail names the `app` filter; launch result names TextEdit's on-screen window ids without titles; NO_SUCH_WINDOW after a listing names the app's current windows; focus on a vanished id with one candidate asks for THAT window (assert the broker saw the new id) and focuses it; with two candidates it does not retarget; **terminal-host panel is hard** («Open and Save Panel Service (Terminal)» ask has `grants: false`; red today); `desktop_launch`/`desktop_type` descriptions contain `DESKTOP_GUI_ONLY`.
- `packages/core/test/desktop-lease.test.ts`: rule 1 refuses on an alias; **a lease on TextEdit's window id A does not cover TextEdit's panel id B** (rule 8, `grants: false`) — mutation: make rule 7 compare app only → must fail; ask detail shows `Host (panel: Raw)`.
- `packages/cli/test/desktop-tools-wiring.test.ts`: with the desktop group off, no tool description sent to the model contains `DESKTOP_GUI_ONLY`; on, it does.
- `packages/cli/test/desktop-cmd.test.ts`: darwin `setup` prints `PICKER_PROMPT_NOTE`; win32 does not.
- `packages/tools/test/desktop-wire.test.ts`: `host` parses; an absent / malformed `host` is dropped, the window kept.
- Swift (`native/desktop-mac/Tests`): `serviceHost` — `/System/` + `com.apple.` + one regular app → host; non-system path, non-Apple bundle, no suffix, two same-named apps → nil.
- Real helper (`packages/cli/test/desktop-helper-contract.test.ts`, opt-in `TENTACLE_DESKTOP_HELPER`): every window in a real `windows` reply that is on screen is also resolvable by a read op (`tree`/`shot`) — the property the load-bearing assumption needs. Panel-specific live check is step 0 (manual, below), not an automated test (it would open apps on the person's screen).

**Execution step 0 (before any edit, on the owner's Mac, with the owner's OK since it opens TextEdit on screen):** with TextEdit's Open panel up, record for the panel: CG row (`id`, owner pid/name, layer, on-screen), the SC row (`app`, `isOnScreen`), the helper's `focusedWindowID()`, and the AX windows of TextEdit's pid and of the service pid with their `_AXUIElementGetWindow` ids. Paste it here. Branch per «How it works» 1. If the executor cannot get the owner's screen, build the host branch as designed and mark step 0 as the orchestrator's live check before merge.

**Before/after to report** (Execution): helper `windows` ms (34–38 ms before; expected unchanged), lines returned on the repro machine (165 → ≤ 6 + footer), and the TextEdit flow's ask count (launch + list + focus = 3 asks before → launch + focus = 2).

## Execution

*— claude-sonnet-5-5, 2026-12-01*

### Load-bearing check, re-run

- `time-windows.ts` on the installed helper (read-only): `windows` 36 ms, total=167, onscreen=6, onscreen ≥ 100×100 = 3. Cited lines match (`Windows.swift`, `Actions.swift`, `main.swift`).
- **Step 0 NOT done** (it opens TextEdit on the owner's screen; no OK in this run). The host branch is built as designed; **step 0 is the orchestrator's live check before merge**. Still unproven: that the VISIBLE Open panel is an on-screen layer-0 CG window, and which id/frame AX reports as the host's focused window.
- OD3's premises, read-only (`svcnames.swift`): panel services are `com.apple.appkit.xpc.openAndSavePanelService`, path under `/System/`, `NSRunningApplication.localizedName` = «Open and Save Panel Service (TextEdit)», host among the regular apps. The **CG owner name has no «(Host)» suffix**, so both helper sides read `localizedName` (`hostOfProcess`).

### As built (in order, red → green)

1. Helper: `serviceHost`, `hostOfProcess`, `keyboardReaches` (`Windows.swift`); `host` in `windows`; `WindowFact.hostPid` set in `windowFact(id)` only; AX lookup owner → host for focus/close/tree; activate the host; `requireFocus` through `keyboardReaches`. `ServiceHostTests.swift`: 4/12 red on stubs, then `swift test` 61/0, no warnings.
2. Wire: `DesktopWindowInfo.host` (optional, `.catch(undefined)`). No protocol bump, no `protocol.json` change (not a `@tentacle/protocol` schema).
3. Core: `host`/`aliases`, rule 1 over aliases, ask detail `Host (panel: Raw) · id`. 2 red, then 44/0.
4. New `desktop-window-view.ts` (11/13 red on stubs) and `desktop.ts` (18 red in `desktop.test.ts`, the updated line format among them): names, short list, memory, vanished error, focus fallback, launch ids, `DESKTOP_GUI_ONLY`.
5. CLI: `PICKER_PROMPT_NOTE` after macOS `setup` (1 red, then green); wiring test for the GUI line (written after the tool change; proven by mutation); contract test «every on-screen window ≥ 100×100 answers `tree`».
6. Docs: «User notes» in `docs/feat/desktop-control.md`; changelog fragment.

### Drift from Implementation (and why)

- **Refusal text is title-free for an id that did not come through the list ask** (`gate`, `desktop.ts`). OD6/OD7 hand the model ids without titles, but «the user declined: <ask title>» would then disclose the title. The person's ask is unchanged.
- **Password check reads both pids** (`main.swift`): with the host branch, the focused field may belong to either. Stricter only.
- «On screen» in OD6/OD7 uses the default list's predicate (not minimized, ≥ 100×100), so a title-bar strip never blocks a retarget.
- `appWindowsLine`/`soleOnScreenWindow` also take `neverCapture`; ids named by an error, a retarget or a launch are added to the memory (a listing replaces it).
- Two existing tests changed: `desktop-actions` «launch» now expects the one `windows` AFTER the launch (OD6); the wiring redaction test's 1×1 window is now 800×600 (the default list hides tiny ones). The `desktop_windows` line format is OD5's («title»).

### Before / after

- Lines for `desktop_windows` on the repro machine (`view-real.ts`: new view over the installed helper's real reply): 167 windows → **3 lines** (2 Chrome, 1 Terminal) + footer «164 more hidden».
- TextEdit flow asks: launch + focus = 2 (from 3), by construction (launch names the ids); not run live.
- New helper `windows` time: **not measured** (a freshly built binary has no TCC grants and would prompt on the owner's screen). Measure with step 0.

### Mutations (all RED, files restored)

Swift: drop `/System/`; drop `com.apple.`; first of two same-named apps; skip frontmost; skip frame match.
TS: **rule 7 compares app only** (plan target); rule 7 lets an app cover what it hosts; rule 1 app only; ask detail app only; never-capture app only; list keeps minimized; keeps tiny; group by parsed suffix; first of several candidates; terminal by app only; every op retargets (**survived** the first set — added «with ONE candidate every other op still only reports», now red); no retarget; listings merge; memory uncapped; memory kept on helper exit; title in refusal; launch list failure propagates; launch lacks the GUI line; `host` without `.catch`; picker note not printed.

### Checks run here

- `bun test` on `packages/{tools,core,cli}/test/desktop*.test.ts`: 276 pass, 10 skip (real-helper opt-in), 0 fail. `subagent-desktop`, `tool-groups`, changelog tests pass. `apps/mobile/test/tools-view.test.ts` does not load in this worktree (`@tentacle/client` unresolved from `apps/mobile`; no file there touched).
- `bunx biome check` on the changed files: clean. `tsc` limited to the changed tests and their imports: no error in any changed file (2 errors in untouched `a2a-map.ts`/`markdown.ts` from the scratch tsconfig).
- Full gate: run by the orchestrator's script.

### Open (for Review / the live check)

- **A closed window that lingers off-screen in the Mac SC list** still passes the TS lookup and gets the helper's «no such window», without OD6/OD7 (the design triggers on a TS miss only). The default list no longer hands such ids out; a stale one can still hit it. Check in step 0 whether a closed panel stays listed.
- A launch by bundle id names no windows (the list carries app names only).
- The real-helper contract test and the new helper's live behaviour are unrun: `TENTACLE_DESKTOP_HELPER=<new build> bun test packages/cli/test/desktop-helper-contract.test.ts` after granting it TCC.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; a different model from the DeepSeek executor, but the same model as the planner, so blind spots in the plan can survive this review)

**Verdict: APPROVE-WITH-NITS. It may merge once the orchestrator has run step 0 live (see F1).**

**Gate (only the touched files):** 8 TS test files: 204 pass, 10 skip (the opt-in real-helper contract tests), 0 fail. `swift test` (scratch build dir): 61 tests, 0 failures. `bun run lint` is clean and `bun run typecheck` is clean. The full `bun run test` was not run here; the merge gate runs it.

**Mutations.** I ran 11, each through a script that reverts the file afterwards; every one made a test fail, and `git status` was clean after:
- rule 1 without the aliases: 1 fail
- rule 7 matching on the app only: 2 fail
- terminal checked on the raw name only: 1 fail
- the refusal message including the title: 2 fail
- an OD6 line carrying the title: 3 fail
- no parsing of the «(Host)» suffix: 5 fail
- the window memory kept after the helper exits: 1 fail
- no picker note: 1 fail
- the aliases dropped: 1 fail
- no OD7 retarget: 3 fail
- no default filter: 9 fail

**Findings**
1. MEDIUM. `packages/cli/test/desktop-helper-contract.test.ts:248`: the new contract test resolves each listed id with `tree`. `tree` reads SC with `onScreenWindowsOnly:false` (`Tree.swift:51`), not the acting lookup (`windowFacts`, CG layer 0, on screen), which is what the load-bearing assumption needs. So a window that SC calls on screen but CG does not lists fine, passes this test, and still answers «no such window» to focus or type. This is the weaker correlate that §2 warns about. Step 0 is still not done (Execution), so the load-bearing assumption and the `requireFocus` host branch are both unverified on a real Mac. The orchestrator's live check must cover them before merge.
2. LOW. On Windows, `DESKTOP_GUI_ONLY` still mentions osascript and the menu bar. The shot and tree post-checks (`desktop.ts:407,1058`) match never-capture on the raw name only. That is safe, because rule 1 has already refused through the host alias. `memory` has no per-session cleanup, the same as the toolset's other per-session state.

**Attacks tried (none found a bug)**
- A third-party app named «X (Terminal)» that tries to become laxer: the suffix only ever adds browser, terminal or never-capture, which only make a window stricter (`desktop-lease.ts:212-222`).
- A spoofed `host`: OD3 requires both `com.apple.` and a path under `/System/`, and two apps that share the host's name give no host.
- A lease on a document followed by its panel: rule 7 still checks `app`+`id`.
- A title leaking through OD6, a refusal or a retarget: covered by M4 and M5.
- The Swift `hosts[pid] = host` cache holding nil: it stores `.some(nil)`, so nothing is wrong.
- `keyboardReaches` fails closed: input goes to the HID tap, but only when the frontmost app is the host and that host's AX focused frame matches the panel to within 2 pt.
- The password check now asks both processes, which is stricter.

**Premises.** `desktop-lease.ts:228-239` and `desktop-wire.ts` (strip schema, additive field) are TRUE. The panel being an on-screen layer-0 window is UNVERIFIED (step 0).

**Executor.** It followed the plan, recorded honestly that step 0 was skipped and the timing was not measured, and wrote tests that are meaningful.
