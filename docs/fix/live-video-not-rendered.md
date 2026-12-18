# fix/live-video-not-rendered — the live picture decodes but has zero height

> **Status:** execution (code done; the painted frame and the live use are still to record)
> **Branch:** `fix/live-video-not-rendered`
> Type: fix · **Size:** S–M · **Blast:** cross-module · **Suited:** Opus exec (needs a simulator and the real helper) · fresh-context review
> **Changelog:** `changelog.d/live-video-not-rendered.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-18*

**Symptom** (owner, live, 2026-12-18, TestFlight build 20, daemon 0.14.0+ec8dccce8a23; the same with build 19): the expanded lease banner says «● Live · Automatica · 292×244» and shows no picture at all. Owner: «prima il fix poi l'eval».

Daemon log, as quoted by the owner's report (the planner could not open the file itself):

```text
10:13:14 live start … result=refused reason=gone
10:13:16 live start … result=refused reason=gone
10:13:21 live start … result=answered
10:13:22 live connected … quality=auto size=586x488
10:13:38 live summary … reason=lease-ended after=16.9s connected=yes decoded=351 received=351 dropped=0 bytes=179962 keyframes=2 freezes=0
```

351 frames received and decoded, none dropped: transport and decoder work. What is left is where the picture is drawn.

**Root cause: the WebView is laid out 0 points high.**

1. `DesktopLiveView` returns a bare `<WebView style={[styles.view, { height }]}>` (`apps/mobile/src/screens/DesktopLiveView.tsx:51-55`).
2. `react-native-webview` 14.0.1 does not apply `style` to its root. It renders `<View style={[styles.container, containerStyle]}>` around the native view (`WebView.ios.tsx:167-168,249-254`), and `styles.container` is `{ flex: 1, overflow: "hidden" }` (`WebView.styles.ts:4-7`). The native view gets the same `flex: 1` before our `height`.
3. The banner box has no height of its own (`DesktopLeaseBanner.tsx`, `styles.box`). It is a direct child of the session's `KeyboardAvoidingView`, `flex: 1` (`SessionScreen.tsx:2089-2095`, `:2337`; `HeaderPane.tsx:181-187` adds no view).
4. Yoga measures an auto-height child against its parent's known height, so inside the box `flex: 1` resolves to a flex basis of 0 (`CalculateLayout.cpp:269-281`, `:364-368`). The box does not grow, so nothing gives the height back.

The video element still fires `resize` and WebRTC still decodes in a view with no area. This is why the banner could say «Live» with a size.

**Why it slipped twice.** The LV1d spike played the page in a plain `WKWebView`, not through `react-native-webview`, and listed that as still to check (`docs/feat/live-lv1d.md`, «What a real iPhone dev build must still check», item 5). `fix/live-video-diagnostics` then recorded connected/decoded, which are true with no picture.

**Why the element's state is not in the log.** Two separate reasons:

- The every-2-s `live report` line is opt-in: it needs `desktop.liveVideo: { diagnostics: true }` (`packages/tools/src/desktop.ts:1202-1203`; `docs/guide/configuration.md:50`), which is off by default.
- The always-written `live summary` prints only `SUMMARY_KEYS`: decoded, received, dropped, bytes, keyframes, freezes (`packages/tools/src/desktop-live-log.ts:50`). The phone already sends `ready paused vw vh cw ch vis` with its stop (`desktop-lease-view.ts:638-642,464`; schema `packages/protocol/src/desktop.ts:233-255`). The daemon drops them when it formats the line. With them, this log would have shown `ch=0`.

**The two `gone` refusals** are a different matter, and do not cause the missing picture.

- Proven: not an arming race. The lease is stored, and so shown to the phone, only after the helper armed it (`packages/tools/src/desktop-leases.ts`, `hold`).
- `gone` merges four cases: no such lease (`desktop.ts:1133`), the lease ended during the start (`:1169-1172`), and the helper's `not_armed` or `no_such_window` (`:1025`).
- Likely, NOT proven: `no_such_window`. The helper looks the window up among on-screen windows only (`Actions.swift:31-37,68-72`, `LiveStreams.swift:174-176`), so a leased window that is minimised, hidden or on another Space is refused, and the same lease works once it is back.
- The app does not retry by itself: a refusal is latched until the banner is collapsed or the quality changes (`desktop-lease-view.ts:477-487,505-510,838-843`). So the third attempt followed a new action (or the app returning to the foreground).
- The log cannot tell these cases apart. This task makes it able to.

**Repro.** Layout only, run 2026-12-18 with `yoga-wasm-web` 0.3.3 (the copy Ink installs). It reproduces the app's style tree on a 402×874 screen with `height` 220:

```ts
// .tentacle/tmp/live-video-not-rendered/layout2.ts (abridged)
// frame 402x874 > KAV flex:1 > [header 60, box{marginH 12, marginV 4, padding 12, gap 8}, chat flex:1]
// box > [row 40, LIVE, row 44];  lib = { flex: 1, overflow: hidden } on wrapper AND webview
// TODAY: LIVE = wrapper(lib) > webview(lib + width 100% + height 220)
// FIX:   LIVE = View(width 100%, height 220) > wrapper(lib) > webview(lib)
```

```text
TODAY  <WebView style={{width:100%,height}}>           wrapper 354x0  webview 354x0  box 124
FIX    <View style={{width:100%,height}}><WebView fill> wrapper 354x220  webview 354x220  box 344
```

A second run showed that `containerStyle={{ height }}` alone stays at 0: `flex: 1` wins over `height`.

**NOT done: the simulator reproduction.** `xcrun simctl` and `scripts/e2e-gate.sh` both needed an approval this planning session could not get. There is no screenshot yet. The cause rests on the library and Yoga sources plus the layout run above, which uses Ink's Yoga, not the one in React Native 0.88. Step 0 closes this gap before any edit.

## Implementation

*— claude-opus-5-5, 2026-12-18*

### Load-bearing assumption

**On the phone, the live WebView has zero height, and a parent with an explicit height gives it one.** Cited and run above; to be confirmed on the simulator in Step 0.

### Preconditions

- The app's other fixed-size WebView already uses a sized parent: `DiagramBlock.tsx:143` wraps `DiagramView` in `<View style={{ width, height }}>`. The live view is the exception, so the fix is the app's own convention.
- The height is already computed: `pictureHeight(...)`, or `THUMB_MAX` (220) until the size is known (`DesktopLeaseBanner.tsx`, the `height=` prop).
- The stop's `report` already carries the element's state to the daemon. No protocol change and no `protocol.d/` note.
- AGENTS §7: no trust rule is touched. The page stays an untrusted renderer; the new log fields are bounded numbers, booleans and closed enums.

### Design

**Step 0 — reproduce on the simulator (STOP gate, before any edit).**

1. Simulator `0FA4B51F` or `0B43D716`, with a separate test daemon (its own `TENTACLE_CONFIG_DIR` and port, `desktop.liveVideo: { "diagnostics": true }`) and the real helper. Never restart the owner's daemon.
2. Lease a harmless window with moving content, expand the banner, and wait for `live report … decoded>0`.
3. Save the screenshot and the report line. Expected: `decoded>0`, `ch=0`, no picture.
4. If `ch` is above 0, the diagnosis is wrong: **STOP and fix this plan.**

Known trap: the LV1d session could not receive UDP on its LAN address. If ICE fails the same way, use that spike's scratch sidecar built with `config{loopback: true}` (`docs/feat/live-lv1d.md`, Rig, point 3) and say so in Execution.

**Step 1 — the fix.** `DesktopLiveView` owns its box:

```tsx
<View style={[styles.box, { height }]}>
  <WebView … style={styles.web} />
</View>
// box: { width: "100%", overflow: "hidden" }   web: { flex: 1, backgroundColor: "transparent" }
```

Every other prop, the `testID` and the accessibility label stay on the WebView.

**Step 2 — the summary says whether the picture was visible.** `liveSummaryLine` appends `ready paused vw vh cw ch vis` after today's numbers, when present. `live stop` does not change.

**Step 3 — a refused start says which `gone`.** `live start … result=refused reason=gone detail=<d>`, with `d` one of `no-lease`, `lease-ended`, `not-armed`, `no-such-window`. Log only: the reply to the phone keeps today's `reason`.

#### Orchestrator decisions

*(owner-delegated, recommended option taken)*

- **D1 — a sized `View`, not `containerStyle`.** `containerStyle={{ flex: 0, height }}` also measured 220, but it depends on the library's private styles. A parent we own does not.
- **D2 — the element's state goes in the always-written summary.** One line per stream, so the owner's rule against an every-2-s report holds.
- **D3 — `gone` gets a log detail only.** No automatic retry and no new text on the phone: the cause is not proven, and the next live run will name it.
- **D4 — no change to when «● Live» appears.** With the box fixed, the label and the picture agree.

### Files

1. `packages/tools/src/desktop-live-log.ts` — summary fields; optional `detail` on `liveStartLine`.
2. `packages/tools/src/desktop.ts` — carry the refusal detail from `startStream` to the log, outside the returned result.
3. `apps/mobile/src/screens/DesktopLiveView.tsx` — the sized `View`.
4. `package.json` + `bun.lock` — `yoga-wasm-web` `0.3.3` as an exact root devDependency (already locked through Ink), for the layout test.
5. Tests: `packages/tools/test/desktop-live-log.test.ts`, `packages/tools/test/desktop-live.test.ts`, `apps/mobile/test/desktop-live-layout.test.ts` (new) with its child-process harness.
6. E2E: `packages/cli/test/fixtures/fake-desktop-helper.ts` (the probe says `stream: true` only when a new env asks), `apps/mobile/e2e/desktop-fixture.ts`, `apps/mobile/e2e/run.ts` (`desktop.liveVideo: true` in `harnessConfigText`, the flow's registration), `apps/mobile/e2e/flows/51b-desktop-live-box.yaml` (new) and its setup script.
7. `docs/fix/live-video-not-rendered-shots/` — before and after. No private detail in any shot.
8. `changelog.d/live-video-not-rendered.fixed.md`: `- **Live view: the picture now shows on the phone.** The stream was received but drawn in an area with no height, so the banner said «Live» with nothing under it.`

### Failure modes

| Failure | How it converges |
|---|---|
| Size not known yet | The box is `THUMB_MAX` high from the first render. |
| The size changes mid-stream (the resolution ramp) | Only the `View`'s height changes; the WebView is not remounted, so the stream goes on. |
| Odd aspect ratio | `pictureHeight` caps the height; `object-fit: contain` letterboxes. |
| The live view fails | Today's fallback to the thumbnail, unchanged. |
| Older phone, or no report | The summary omits the missing fields. |
| Unknown helper code | `reason=failed` as today, no `detail`. |
| A library update changes its wrapper | The version is pinned exact (`artifact-viewers-wiring.test.ts:143-149`), and the box no longer depends on the wrapper. |

### Tests

Each one red on its assertion before the code.

- **Visible size, the property that was missing** (`desktop-live-layout.test.ts`). Render the real `DesktopLeaseBanner` with a live, mounted view, and lay the resulting tree out with Yoga under the real ancestors.
  - The `react-native-webview` stub returns the library's own structure: wrapper `[container, containerStyle]`, native view `[container, style]`.
  - Assert that the native view, clipped by every `overflow: hidden` ancestor, is as wide as the box and exactly `height` high, for `size: null` (220) and for 586×488.
  - Red today: 0. Mutations: remove the `View`; move `height` back to the WebView.
  - Run it in a child process with a stubbed hook dispatcher, as `text-seam-harness.ts` does: `mock.module` is process-global.
- **E2E, on the real WebView** (`51b-desktop-live-box`). The fake helper advertises `stream` and never answers `stream_start` (as `hang-stream` does), so the page stays mounted under «Connecting…» until the 8 s start timeout. Assert `desktop-banner-live` is visible and take a screenshot. Show it red on the old component first: that Maestro treats a zero-height view as not visible is an assumption. If it does not, check the element's bounds instead.
- **Log lines.** The summary with the element's fields, byte-exact; missing ones omitted; `live stop` unchanged. One `detail` per `gone` case, and the result returned to the phone has no `detail`.
- **Painted frame, the core journey** (the phone expands the banner → the Mac streams → the person sees the window move). Repeat Step 0 after the fix: two screenshots a second apart that show different window content, and a summary with `decoded>0`, `ch>0`, `paused=false`. This is a recorded run, not a gate test: the gate has no real helper or encoder.

### Validation

`bun run check`, then flows `51-desktop-control` and `51b-desktop-live-box`. Live use on the owner's iPhone needs a new build; until that is recorded the task stays in `execution`.

### Notes / debt

- If the next log shows `detail=no-such-window`, what the phone should say or do for a window that is off screen is a separate decision. It fits `eval/desktop-live-view-manual`.

## Execution

*— claude-opus-5-5, 2026-12-18*

**State: Steps 1–3 done. The painted frame (a decoded picture on screen) was NOT seen, so the task stays in `execution`.**

### Step 0 — the load-bearing check

Zero height is confirmed on the simulator (iPhone 17 Pro Max, 440 pt), in the real app with the real WebView, before any production edit. It was done with flow 51b and the fake helper, **not** with the real helper as Step 0 asks (see Drift).

`before-connecting.png`: the banner says «Connecting…», with neither a thumbnail nor «No picture yet». The banner draws neither only when `live.mount` is true, so the WebView is mounted. The holder line and the status line are about 34 pt apart: the 18 pt line plus TWO 8 pt gaps, so there is a child of height 0 between them. Not shown: `ch=0` together with `decoded>0`.

### What changed

1. `DesktopLiveView.tsx`: a `View` with the height, around a `flex: 1` WebView. Other props unchanged.
2. `desktop-live-log.ts`: the summary appends `ready paused vw vh cw ch vis`; `liveStartLine` takes a `detail`. `live stop` is unchanged.
3. `desktop.ts`: `startStream` notes which `gone` it was through a callback, so the reply to the phone cannot carry it.
4. Tests, flow 51b, `yoga-wasm-web` 0.3.3 as a root devDependency (one line in `bun.lock`), changelog fragment. No schema change.

### Red, then green

```text
layout test, old component   3 fail: web {width: 354, height: 0}, expected 220 / 220 / 89
layout test, fixed           4 pass
log tests, old code          34 pass, 6 fail (each on its own line's text)
all 9 covering files, fixed  245 pass, 0 fail
```

```text
51b, old component (run 1797586611855)
  Assertion is false: id: desktop-banner-live is visible
  GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0 quarantined (of 1; 92 s)
51b, fixed (run 1797587036229)
  GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 87 s)
51-desktop-control, fixed (run 1797587457071)
  GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 136 s)
```

`after-connecting.png`: the page's dark box is about 392×220 pt at the same step. Shots: `docs/fix/live-video-not-rendered-shots/`.

### Mutations (all red; sources restored)

| Mutation | Failing tests |
|---|---|
| M1 remove the sized `View` | 3 |
| M2 `height` back on the WebView | 3 |
| M3 key the box by its height (remounts the stream) | 1 |
| M4 summary without the element's fields | 2 |
| M5 the element's fields in `live stop` too | 1 |
| M6 no detail for a missing lease | 1 |
| M7 no detail for a lease that ended | 1 |
| M8 the helper's two codes merged | 1 |
| M9 the detail returned to the phone | 2 |

### Drift

- **Step 0 and the painted frame were not run with a real stream.** The real helper lives outside this session's folders and needs screen-recording grants. The substitute was the LV1d loopback sender behind a scratch helper; its two `go build` commands needed an approval this session could not get. Still to show: `decoded>0`, `ch>0`, `paused=false`, and two shots with different content.
- Flow 51b has three scripts (`-on`, `-prompt`, `-off`), not one, and `e2e/hooks.ts` was also edited: the `desktop-helper` hook takes `live` besides `on` and `off`.
- Flow 51b first asserts «Connecting…». The first red run (1797586130474) failed on the same assertion, but its evidence was taken after the 8 s start deadline, so it could not tell «no area» from «not mounted».
- The failure's element hierarchy is always captured after that deadline, so the WebView's bounds were never read directly; the screenshot is the evidence.

### Not run

- The full gate, and the root typecheck that covers `packages/tools` (left to the orchestrator's script). `tsc -p apps/mobile` and Biome on the changed files are clean.
- Live use on the owner's iPhone: it needs a new build.

## Review

*— claude-opus-5-5, 2026-12-18* (fresh context; same model as the planner and Execution's signer, so blind spots may be shared)

**Verdict: APPROVE.** No HIGH or MEDIUM finding. The task stays in `execution` until the painted frame and the live use on the owner's iPhone are recorded (Drift, Validation).

**Gate:**
- Touched files (`desktop-live-log`, `desktop-live`, `desktop-live-layout`, `e2e-desktop`): 46 pass, 0 fail.
- `bun run lint`: clean. `bun run typecheck`: clean.
- `bun run test`: 28430 pass, 24 skip, 2 fail on the first run, which ran right after a simulator build. The next two runs had 0 fail. The two failures were not saved, so they are unidentified; the touched files pass.

**E2E, red then green** (flow `51b-desktop-live-box`, simulator 0B43D716):
- Red, with `height` put back on the WebView (the pre-fix shape), run 1797588780892: `Assertion is false: id: desktop-banner-live is visible`, `GATE FAIL — 0 passed, 1 failed … (of 1; 94 s)`.
- Green, on the branch as committed, run 1797589203156: `GATE PASS — 1 passed, 0 failed … (of 1; 85 s)`.

**Mutations** (each reverted; `git status` clean afterwards):
- `height` moved from the `View` back to the WebView: the layout test goes 3 fail / 1 pass.
- `lease-ended` swapped for `no-lease`: `desktop-live.test.ts` goes 1 fail.

**Attacks tried:**
- Does a bigger box for all flows (`liveVideo: true` in the harness config) change flow 51? No. The plain `on` fake does not advertise `stream`; `e2e-desktop.test.ts` checks this and Execution ran 51 green.
- Could `detail` leak to the phone? No. It goes through a callback and never into the returned `DesktopLiveStart` (M9 in Execution).
- Can an unknown helper code produce a wrong `detail`? No. `goneDetailOf` maps only `not_armed` and `no_such_window`; any other code gives `undefined`, so no `detail` is logged.
- Can the new summary fields log free text? No. `fieldsOf` accepts only safe non-negative integers, booleans and `TOKEN_RE` tokens.
- Privacy scan of the diff and both screenshots (IP addresses, user or host names, key paths): nothing found.

**Holds:** the fix follows the app's own convention for a fixed-size WebView (a sized parent). No §7 invariant is touched: no protocol change, and the page is still an untrusted renderer.
**Does not yet hold:** a real stream painted on screen (`decoded>0`, `ch>0`), which needs the real helper.
**Executor:** reported honestly. Drift and not-run items are stated, and the red runs were real.
