# feat/desktop-live-view-phone — the phone screens and the TUI row of the live window view

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-18)
> **Branch:** `feat/desktop-live-view-phone`
> Type: feat · **Size:** M (four steps, A–D) · **Blast:** cross-module · **Suited:** Sonnet or Opus executes (step A moves the live-attempt state machine: do it first, alone); fresh-context Review
> **Changelog:** `changelog.d/desktop-live-view-phone.added.md` + `changelog.d/desktop-live-view-phone.fixed.md` (texts under *Files*)

## Context

*— claude-opus-5-5, 2026-12-18*

This task is **slices 3 (phone) and 4 (TUI row)** of `docs/feat/desktop-live-view-manual.md`, called «the parent» below. The parent holds the owner's answers Q1–Q5, the trust design and slices 1–2 (daemon + Mac helper), which are on `main` (`ed2f5a45b`). This doc does not repeat them. Where the two differ on slices 3–4, this doc wins, and says so.

**What is missing.** The daemon can list windows, open a view and stream it, but no client uses it.

| Fact | Where |
|---|---|
| The hub has no entry for it | `apps/mobile/src/hub-actions.ts:12-26`, `:158-172` |
| The phone's session handle does not pick the two new methods | `apps/mobile/src/session-screen-controller.ts:237-249` |
| The only live-video state machine is inside the lease banner and bound to a lease | `apps/mobile/src/desktop-lease-view.ts:352-666` |
| The TUI's local session does not forward `onDesktopLease` | `packages/cli/src/local-runtime.ts:458-471`, `:1090-1115` |

**Mockup picks** (`.tentacle/mockups/desktop-live-view-manual/index.inline.html`): **1A**, **2A**, **3B + 3C**, **4a**, errors **5A–5C**.

**Owner rules:** quality over speed; strings through a localisation table, English default; minimal UI, no rounded inset cards, no pure black, thin icons; meaning never by hue alone; an unavailable entry is dimmed with an inline reason, never an empty modal.

**Repro** (2026-12-18). Script `.tentacle/tmp/desktop-live-view-phone/repro.ts`, run on the main checkout because this worktree has no installed dependencies (`bun install` is the executor's first step):

```ts
const root = process.argv[2] ?? process.cwd();
const { hubActions, FAN_MAX } = await import(`${root}/apps/mobile/src/hub-actions.ts`);
const { liveQualityControl } = await import(`${root}/apps/mobile/src/live-quality-view.ts`);
const { createDesktopBanner } = await import(`${root}/apps/mobile/src/desktop-lease-view.ts`);
const ctx = { link: "up", turn: null, ended: null, dictation: false, schedules: 0, nextWakeInMs: null,
  unseenArtifacts: 0, activityEmpty: false, artifactsEmpty: false, toolsEmpty: false, toolsRim: null };
const noop = () => {};
const entries = Object.fromEntries(["activity", "artifacts", "sessions", "info", "tools", "commands",
  "workflows", "new", "watch"].map((k) => [k, noop]));
const hub = hubActions(ctx, entries);
console.log("FAN_MAX", FAN_MAX, "fan:", hub.fan.map((i) => i.id).join(" "));
console.log("more:", hub.more.map((i) => i.id).join(" "));
console.log("hub offers watch:", hub.all.some((i) => i.id === "watch"));
const calls = [];
const session = new Proxy({}, { get: (_t, k) => (...a) => { calls.push(k); return Promise.resolve({ ok: false }); } });
const banner = createDesktopBanner({ now: () => 0, onChange: noop, schedule: () => ({ cancel: noop }) });
banner.feed(session, { sessionId: "S", receivedAt: 0, state: { phoneView: { available: true,
  view: { viewId: "view-1", device: "phone", app: "Mail", expiresInMs: 1000, extensions: 0 } } } });
console.log("banner with a running phoneView:", banner.view(), "calls:", calls.length);
console.log("quality labels, no language given:", liveQualityControl("auto").prefix,
  liveQualityControl("auto").options.map((o) => o.label).join(" | "));
```

```
FAN_MAX 6 fan: workflows activity artifacts tools commands more
more: sessions info new
hub offers watch: false
banner with a running phoneView: null calls: 0
quality labels, no language given: Qualità: ✓ Automatica | Alta definizione
```

The last line is a second defect: the quality control's language defaults to Italian (`live-quality-view.ts:38`, `:53`) and the banner passes none (`DesktopLeaseBanner.tsx:188-200`). The new strip shares this control, so it is fixed here (P9).

## Implementation

*— claude-opus-5-5, 2026-12-18* · **APPROVED** (owner delegated the details 2026-12-18; no choice below weakens an AGENTS §7 trust rule, see *Orchestrator decisions*)

### Load-bearing assumption

**The phone's live-video machine works for a view id exactly as for a lease id, without any wire change.**

- The daemon resolves both through one function: `liveTarget` returns a slot and a token for a live view or a live lease (`packages/tools/src/desktop.ts:966-978`), and start, ICE, stop and report take the same `leaseId` field (`packages/daemon/src/connection.ts:877-907`).
- The machine names only an id, a session, a quality and an «is it hidden» flag (`desktop-lease-view.ts:352-666`). Everything else in the banner (thumbnails, expand, the note) is outside it.

Step A proves it: the machine moves to its own module and **the existing tests pass unedited** (`desktop-live-model.test.ts`, `desktop-live-ice.test.ts`, `desktop-lease-view.test.ts`, `desktop-pause-view.test.ts`). If one needs an edit, stop: the move changed behaviour.

### Preconditions

- **The client half exists:** `RemoteSession.desktopWindows()` / `desktopViewOpen(windowId, app)` (`packages/client/src/remote-session.ts:1345-1355`). An older daemon's `MethodNotFound` reads `DESKTOP_OLD_DAEMON` (`remote-client.ts:543`).
- **The state reaches the phone by itself:** an attaching client gets a fresh `desktop_lease` when `phoneView` exists (`packages/daemon/src/hosted-session.ts:3062-3073`); a resync with none clears it (`remote-client.ts:5381-5383`).
- **No `phoneView` has two causes the phone cannot tell apart:** no helper on the computer, or an older daemon (parent, Execution «Gap vs plan»). `why` values that do arrive: `off` (either `phoneView` or `liveVideo` is off), `no-stream`, `old-helper` (`packages/cli/src/desktop-link.ts:237-245`).
- **The switch is read once, at daemon start** (`packages/cli/src/serve.ts:816`), and it is a config key, not a menu item: the Mac menu has no row to turn it on (`StatusModel.swift` has only `WATCHED_FROM_PREFIX` and `STOP_WATCHING_TEXT`, `:43-44`). Mockup 4a-1/4a-2 and 5A's «menu tentacle › Guarda da iPhone» do not exist, so no text may send a person there.
- **The Mac helper never reports a closed window.** `desktop.ts:1541` ends a view on a stream event `window-closed`, but the Mac helper emits only `window-hidden`, `screen-locked`, `failed`, `lease-ended`, `stopped` (`Protocol.swift:357-363`, `LiveStreams.swift:396-408`); `StopReason.windowClosed` (`Control.swift:78`) has no sender. A closed window therefore shows as `hidden · window-hidden`, or the stream fails. The phone must not claim «closed» (P6).
- **The invisible-video trap:** `react-native-webview` puts `style` on an inner view under a `flex: 1` root, so the height must be on a parent box (`DesktopLiveView.tsx:50-53`; `docs/fix/live-video-not-rendered.md`). A real painted frame has never been shown in the app itself (same doc, *Drift*).
- **Landscape works for a full-screen modal:** `FULL_SCREEN_ORIENTATIONS` and `FULL_SCREEN_PRESENTATION` (`ui/chart/ChartFullScreen.tsx:51`, `:61`); the app sets no `orientation`.
- **A modal must be down while a native sheet is up** (`yieldForeign`, `sheet-plan.ts:757`; `SessionScreen.tsx:1840-1842`).
- **The hub menu cannot draw a dimmed row today:** `SheetAction` has only a label (`ui/ActionSheet.tsx:18-23`), and `SheetsPane.tsx:285-291` drops `emptyLabel`. A dimmed entry in «More» would look enabled.
- **Any badge that is not a count is spoken «due soon»** (`itemA11yLabel`, `hub-actions.ts`).
- **The language rule to reuse:** `chartLang(locale)`, `it` else `en` (`chart-hero.ts:45`), with the words table pattern `diagramUiWords` (`diagram-display.ts:126-131`).
- **TUI:** a one-row strip inside the input box is counted once in the layout (`packages/tui/src/app-layout.ts:304-308`, `AppView.tsx:261`).

### Design

#### Step A — the live attempt becomes its own module (no behaviour change)

`apps/mobile/src/desktop-live-attempt.ts`: the code of `desktop-lease-view.ts:352-666` as `createLiveAttempt({ now, schedule, onChange, quality, target, onFailed })`. `target()` answers `{ session, id, hidden, quality } | null`, or `null` when nothing should stream. The banner passes its lease; its thumbnail fallback stays in `onFailed`. `DesktopLiveView.tsx` gets its types from here and one optional `testID` (default: today's).

#### Step B — the phone (pure modules first)

**`desktop-view-copy.ts`** — every word of the feature, `en` (default) and `it`, picked by `chartLang(locale)`. Components hold no product literal. No text is ever matched to decide anything.

**`desktop-view-model.ts`** — `createDesktopView(deps)`, React-free. One state: `closed → listing → list | refused → opening → live → ended`.

*Entry (1A).* A pure `watchEntry(facts)`; the hub item `watch` sits after `info` in `CANONICAL`, so the idle fan is unchanged and the row is in «More».

| Facts | Entry |
|---|---|
| link down | dimmed, «Not connected to the computer» |
| no `phoneView` | dimmed, «Not available: the computer needs an up-to-date tentacle with its desktop helper» (true in both causes; it names neither as certain) |
| `why=off` | dimmed, «Off on the computer» |
| `why=no-stream`, `old-helper` | dimmed, «Update the desktop helper on the computer» |
| any other `why` | dimmed, «Not available on this computer» |
| available | «Watch a window», detail «View only · no model» |
| this phone's view is open | badge `live` (full rim, spoken «open now»): promoted into the fan; a tap returns to the live screen |

A tap on a dimmed row gives a light haptic and opens nothing; the sheet stays, the reason is already on the row.

*Picker (2A).* Opening calls `desktopWindows()` once. Rows are grouped by app; the group with the front window is first and that row carries the **word** «in front» in an outline. A row is the app's initial in an outlined square (the helper sends no icon), the app, then the title. Footer: «3 minimised or on another Space · 1 not shown», parts omitted at zero. The empty list is the 2A-empty state with Refresh. App and title pass `sanitizeDisplay`.

*Refusals inside the open picker* (the entry was enabled, then something changed):

| `reason` | Text |
|---|---|
| `disabled` (**5A**) | «Off on the computer» + «Turn on `desktop.phoneView` and `desktop.liveVideo` in tentacle's config there, then restart its daemon» + Retry |
| `locked` | «The computer is locked» + «Unlock it, then retry» |
| `unsupported` | the entry's «Update the desktop helper» text |
| `DESKTOP_OLD_DAEMON` | «Update tentacle on the computer» |
| `gone`, `not-shown` (from open) | the list is read again, with the line «That window isn't available any more» |
| `failed`, a lost link, unknown | «Couldn't read the windows» / «Couldn't open the view» + Retry |

*Live (3B, 3C).* Strip: eye icon, «Mail — Inbox» (the title comes from the picked row and stays in memory on this phone only), «View only · 24:10 left», the quality choice, «+30 min», and «■ Close». The time left is receipt time + `expiresInMs`, never the computer's clock. «+30 min» sends `desktopLeaseExtend(viewId, seen)`; within one minute of the 4 h ceiling it is dimmed and reads «4 h maximum».

*Agent on the same window* (`lease.windowId` or the pause's lease equals the picked window id): one more line, «tentacle is working in this window», with its own «Stop tentacle» (`desktopLeaseStop(leaseId)`). Close and Stop are two controls, never one.

*States over the picture* — the words say what is known. While the window is hidden the stream is alive, so its last frame stays, dimmed. After a failure or an end the picture is gone and the words stand on the plain ground (P12):

| Fact | Words | Actions |
|---|---|---|
| starting | «Connecting…» | Close |
| `live.reason=screen-locked` (**5C**) | «The computer is locked. The picture returns when it is unlocked» | Close |
| `hidden`, other (**5B**) | «This window isn't on the screen now: it may be closed, minimised or on another Space» | Windows, Close |
| stream failed, view still open (**5C**) | «Can't see the computer now» (+ «relay limit reached» when the relay said so) | Retry, Close |
| ended `window-closed` (**5B**) | «The window was closed on the computer» | Windows, Close |
| ended `hotkey`, `menu`, `controls-lost` | «Stopped on the computer» | Windows, Close |
| ended `expired` | «Time is up» | Reopen, Close |
| ended `detached`, `idle`, `failed`, `helper-exited` | «The view ended: the connection was lost» / «nothing was shown for 2 min» | Reopen, Close |
| ended `superseded`, or another `viewId` in the state | «Now open on <device>» (no name: «another phone») | Reopen, Close |
| ended, any other value | «The view ended» | Windows, Close |

Nothing reopens by itself after an end.

*Which end is mine.* `ended` carries no view id. Rule: once a notice has named my `viewId`, the first notice without it is my end. Before that, only a notice received **after** the open's reply counts. This closes the race between the reply and the state update.

*Automatic restart.* A stream that fails with «no path» or «lost» while the view is open restarts **once** (new ICE ask + new offer). The allowance returns after 60 s of connected picture, so a relayed view that drops every 10–15 minutes recovers each time. Never after an end.

**`screens/DesktopViewScreen.tsx`** — **one** `Modal` for picker and live (P3), `overFullScreen`, portrait and landscape.
- Visible only when open **and** no native sheet is wanted or up **and** the app is not locked or inactive. While it is down the stream stops and the view stays open; coming back starts a new attempt. The daemon's 2-minute idle rule ends a forgotten view.
- **The picture box is measured:** the box is `flex: 1`, its `onLayout` height goes to `DesktopLiveView`, and the page mounts only once the height is above 0.
- **Rotation keeps the same element tree:** one root whose `flexDirection` is `column` (3B) or `row` (3C, 230 pt strip); the WebView is never remounted, so the stream does not restart.
- Full-width square bands, hairlines, `palette` tokens, thin icons `eye`, `eye.slash`, `display` added to `IconName`. Safe-area insets on every side.

**Wiring.** `DesktopHandle` gains `desktopWindows`, `desktopViewOpen`. The controller feeds the same notice to banner and view, and adds two facts: `desktopWatch` (entry facts, no clock) to the `hub` slice, and `desktopView` (the ticking view-model) to a **new** slice `watch`, read only by a new memoized `WatchPane`. The per-second countdown must never wake the hub or the transcript. The clock runs only while the screen is visible.

**Hub plumbing.** `HubEntryId` + `watch` (also in `hub-session.ts` `ENTRY_IDS`: that list is not checked for completeness); `HubBadge` + `{ kind: "live" }` in `rimFraction` and `itemA11yLabel`; `SheetAction` + optional `detail` and `dimmed`. The hub menu passes `emptyLabel` as the detail for **every** dimmed item, so Activity, Tools and the others follow the same rule; a dimmed tap runs today's `flashHub` side effect (the Tools re-pull) and leaves the sheet open.

#### Step C — the TUI row (4a)

`packages/tui/src/desktop-view-row.ts` (pure): `phoneView.view` → «◉ <device> is watching <app> · 24:10 left», or `null`. No device: «A phone». Device and app pass `oneLine` (`packages/tui/src/commands.ts:58`). The glyph is a new `watching` entry in `glyphs.ts` (ASCII `(o)`).

One row inside the input box, as the voice strip, counted once in `app-layout.ts`. `components/DesktopViewRow.tsx` owns its 1 s timer, so the countdown re-renders that leaf and not the App. Hidden while the link is down: the TUI then does not know.

Feed: `onDesktopLease` forwarded in `packages/cli/src/local-runtime.ts`, a structural type in `app-types.ts`, subscribed and reset beside `onApps` in `useSessionLink.ts`. A pod or the in-process worker reports no `phoneView`, so no row.

#### Step D — proof with a real picture

The fake helper cannot show a picture today: it answers «v=0 fake answer» or nothing. This step gives it a **real WebRTC sender**, with no real screen captured and no macOS permission needed.

- `native/media-sidecar/e2e_sender_test.go`: the real sidecar code in process, through the existing test seam (`session_test.go` `frontPair.startRun` already runs `run(…, config{loopback: true})`). Skipped unless `TENTACLE_E2E_SENDER` names an H.264 file. Offer in on stdin, answer out on stdout, access units at 30 fps, the next IDR on `keyframe`. Built with `go test -c`. **Production code and `config{}` in `main.go` do not change.** The loopback path is the one that painted on the simulator in `docs/feat/live-lv1d.md` run 6; the Mac's LAN address is blocked for test processes there.
- `apps/mobile/e2e/fixtures/live-window.h264` (≤ 150 KB, made with ffmpeg: constrained baseline, no B-frames, IDR every second, access-unit delimiters): a drawn window with a moving bar and two fixed marker colours. Not a capture of anybody's screen.
- `packages/cli/test/fixtures/fake-desktop-helper.ts`: behind env switches only, so other users see no change — the `view` probe fact, `view` tokens in their own set, more windows, the sender, and events read from a file (`stopped hotkey`, `hidden`, `screen-locked`).
- `desktop-fixture.ts`, `hooks.ts`, `run.ts`: helper states `view` and `view-off` (the same with `desktop.phoneView: false`), a `desktop-event` hook, the flow and its own session.
- `apps/mobile/e2e/live-picture-check.ts`, on the pattern of `arc-check.ts`: from two shots one second apart, the picture's box must contain **both marker colours** and the two crops must **differ**. A blank box, a spinner or a frozen frame fails.
- `flows/51c-desktop-view.yaml`, run on **both** simulators: 402 pt and 440 pt.

**Screens to shoot** (light and dark; each at 402 and 440 pt; saved downscaled in `docs/feat/desktop-live-view-phone-shots/`, listed in Execution):

1. «More» with the row enabled · 2. the row dimmed, `off` · 3. the row dimmed, no helper · 4. the picker · 5. the picker empty · 6. 5A in the picker · 7. live portrait, **picture visible**, two shots · 8. live landscape, **picture visible**, two shots · 9. High definition chosen · 10. hidden window · 11. locked computer · 12. stopped with ⌃⌥⎋ · 13. connection lost, with Reopen · 14. the fan with the badge.

**Step 0 of D:** check that the installed Maestro has `setOrientation`; no flow uses it today. If not, rotate with the simulator's own command and shoot by hand. Landscape shots are required either way.

#### Orchestrator decisions

- **P1 — entry 1A only; no row in Tools (1B).** *Recommended.* The picks name 1A. The parent listed 1B too; one door is the minimal shape, and the Tools sheet is about the model's tools, which this is not. 1C (dimmed with a reason) stays, by the owner's rule.
- **P2 — extract the live-attempt machine instead of copying it.** *Recommended.* Two copies of the ICE, race and stop rules would drift.
- **P3 — one modal for picker and live**, drawn as 2A then 3B/3C. *Recommended.* Closing one iOS modal while opening another can drop the second one.
- **P4 — no minimise control.** *Recommended.* Not in 3B; Close ends the view. The badge covers the cases where the screen goes down by itself (an ask, the app in the background).
- **P5 — no probe to tell «no helper» from «old daemon».** *Recommended.* One text true in both cases; the precise old-daemon text only on `MethodNotFound`.
- **P6 — a vanished window is described, not diagnosed.** *Recommended.* The helper does not report a close. Making it do so means a new helper build and new macOS permissions: a follow-up, not this task.
- **P7 — 5A tells the person which config keys to turn on.** *Recommended.* It is the only switch that exists today. The menu switch drawn in 4a-1/4a-2 is not built; reported to the orchestrator, not added here.
- **P8 — 4a in the TUI is a status row, as the parent's slice 4 says**, not the `/settings › desktop` switch drawn in 4a-3: the TUI's `/settings` only shows and syncs (`settings-command.ts:7-13`).
- **P9 — the quality control takes its language from the phone, with no default.** *Recommended.* Today an English phone reads «Automatica». The lease banner is corrected by the same call.
- **P10 — the automatic restart comes back after 60 s of picture.** *Recommended.* The parent's «once» alone would lose a long relayed view at its second drop.
- **P11 — the letterbox keeps the page's dark grey (`#1c1c1e`) in both themes.** *Recommended.* Not pure black, and no change to a page shared with the banner.
- **P12 — no frozen picture after an end**, where mockups 5B and 5C draw one. *Recommended.* Whoever pressed ⌃⌥⎋ on the Mac expects the window to be off the phone, and a frozen frame can pass for a live one.

None weakens an AGENTS §7 trust rule: no new method, no new authority, no approval created; the daemon still checks device, switch, window and `neverCapture`, and the model still cannot open or read a view.

### Files

Smallest diff, in order:

1. **A:** `apps/mobile/src/desktop-live-attempt.ts` (new), `desktop-lease-view.ts`, `screens/DesktopLiveView.tsx`.
2. **B, pure:** `desktop-view-copy.ts`, `desktop-view-model.ts` (new), `live-quality-view.ts`, `hub-actions.ts`, `hub-session.ts`, `hub-fan.ts`, `session-store.ts`, `session-screen-controller.ts`.
3. **B, components:** `screens/DesktopViewScreen.tsx`, `screens/session/WatchPane.tsx` (new), `screens/DesktopLeaseBanner.tsx` (language), `screens/SessionScreen.tsx`, `screens/session/SheetsPane.tsx`, `screens/session/actions.ts`, `ui/ActionSheet.tsx`, `ui/HubFan.tsx`, `ui/Icon.tsx`.
4. **C:** `packages/cli/src/local-runtime.ts`; `packages/tui/src/` `desktop-view-row.ts`, `components/DesktopViewRow.tsx` (new), `glyphs.ts`, `app-types.ts`, `useSessionLink.ts`, `App.tsx`, `app-layout.ts`, `AppView.tsx`.
5. **D:** the files named in step D.
6. **Tests:** see below. `packages/daemon/test/support/desktop-view-rig.ts` (new) takes the `journey()` rig out of `desktop-view-journey.test.ts`, whose tests stay as they are.
7. **Changelog:**
   - `.added.md`: «**Watch a computer window from the phone's hub.** More → «Watch a window»: pick it by name and watch it full screen, portrait or landscape, with quality, +30 min and Close; a connected terminal shows who is watching.»
   - `.fixed.md`: «**The live video's quality choice follows the phone's language.** It was always in Italian.»

No protocol, daemon, tools or Swift source changes. If one seems needed, stop and fix this plan.

### Failure modes

| Failure | How it converges |
|---|---|
| Close while the open is in flight | the late `ok` is answered with a stop of that `viewId`; nothing stays armed |
| Two taps on a row, or two rows | one open at a time; the second tap does nothing |
| Window gone between list and tap | `gone` → list read again, with a line |
| The open's reply and the state update in either order | the «which end is mine» rule |
| Stopped with ⌃⌥⎋ while connecting | the end wins; the attempt is dropped, no restart |
| App to the background | the stream stops; a short absence returns to the same view; if iOS cut the socket, the daemon ended it `detached` → «connection was lost» with Reopen |
| Session detaches or the link drops | the screen stays, with the words and Reopen; it never disappears in silence |
| Leaving the session, unmount | stream and view are stopped |
| An ask arrives while watching | the modal goes down, the ask shows, then the picture returns |
| App lock while watching | as above; the picture is never above the lock |
| Start refused (`busy`, `gone`) | «Can't see the computer now» with Retry; `gone` follows the state's end |
| WebView process dies | one automatic restart, then Retry |
| Picture box measured 0 | the page does not mount and the state stays «Connecting…»; the flow's visibility assertion fails on it |
| Rotation during the stream | same tree, same WebView, no new attempt |
| Another phone takes the view | «Now open on <device>»; Reopen takes it back |
| Two sessions, one Mac | one view per Mac: the other session reads `superseded` |
| Extend refused (`stale`, `no-lease`) | `stale` is silent (the new time is already shown); `no-lease` follows the end |
| Unknown `why`, `reason` or `ended` from a newer daemon | a generic honest line, never a raw token |
| Older phone, newer daemon | unchanged: it strips `phoneView` |
| Hostile device, app or title text | sanitized, one line, cut |
| TUI: link down, pod or worker session, resize | no row; the frame height is unchanged because the row is counted |

### Tests

Red before green for each; every one names the mutation that turns it red.

- **A:** the four existing banner and live suites, unedited.
- `apps/mobile/test/desktop-view-model.test.ts`: every row of the entry, refusal and state tables; grouping, front window first, footer; the ceiling on «+30 min»; Close is not Stop (two different ids sent); one restart, allowance back after 60 s, none after an end; every race above. *Mutations:* restart after `hotkey`; drop the late-open stop; treat the first notice without my id as my end; use the daemon's clock.
- `apps/mobile/test/desktop-view-copy.test.ts`: `en` and `it` have the same keys; an unknown locale gives English; the two new components contain no product literal; no «closed» claim for `window-hidden`.
- `apps/mobile/test/hub-actions.test.ts`, `hub-session.test.ts`, `hub-fan.test.ts`: position, dimmed reason, `live` badge (full rim, «open now», not «due soon»), VoiceOver route. Update the pinned orders.
- `apps/mobile/test/hub-watch-wiring.test.ts`: a dimmed menu row draws its reason, opens nothing and keeps the sheet.
- `apps/mobile/test/session-store.test.ts`: one countdown second wakes only `watch`. *Mutation:* put `desktopView` in `hub`.
- `apps/mobile/test/desktop-view-layout.test.ts` (the `desktop-live-layout-harness.ts` pattern): at 402×874, 440×956 and both rotated, the WebView has the picture box's area, above 0, and rotation keeps the same trail. *Mutations:* pass height 0; key the box by orientation.
- `apps/mobile/test/live-quality.test.ts`: English and Italian labels; no default language.
- `packages/tui/test/desktop-view-row.test.ts` + one `ink-testing-library` frame: text, no title, no device, hostile name, same frame height with and without the row, countdown re-renders only the row.
- `apps/mobile/test/e2e-desktop.test.ts`: the new helper states, hook and flow are served; `live-picture-check` rejects a blank pair and a frozen pair.

**Core user journey** — *the person on the phone picks a Mac window from the hub and watches it; the terminal on the same session shows who watches; ⌃⌥⎋ on the Mac ends it and the phone says so.*

`apps/mobile/test/desktop-view-phone-journey.test.ts`: the real daemon rig (real `Connection`, `SessionHost` and toolset, the helper faked at its boundary), the **phone's real client** (`RemoteClient` with the app's `clientInfo` and a device principal, `RemoteSession`, `createDesktopView`), and a second real client with a token principal for the TUI row.

1. The entry is enabled → list → pick → ICE → offer → answer → page «connected»; the helper got `arm kind=view` and `stream_start` on that token; the phone reads «Live», the TUI row names device and app.
2. «+30 min» moves both countdowns.
3. Helper `stopped hotkey` → phone «Stopped on the computer», TUI row gone, **no new start**.
4. `phoneView` off → the entry is dimmed with its reason and nothing is sent.
5. The socket closes → «connection was lost»; Reopen on the new socket works.

Cross-cutting rules it crosses: permission routing and the single broker (zero asks), auto-accept (no turn, zero model calls), forward compatibility (a state without `phoneView` dims the entry), persistence (nothing about the view is written).

**Before done:** `bun run check`; the Go tests of `native/media-sidecar`; flow 51c green on both widths, plus flows 51, 51b and the hub flows (34-*) on one.

### Live use on the owner's iPhone (stays open after the merge)

Needs an app build with this branch, and the Mac helper rebuilt from `main` (older ones have no `view` fact and the entry reads «Update the desktop helper»).

1. On the Mac: install the new helper beside the daemon. If macOS asks, allow Screen Recording and Accessibility for it again.
2. In tentacle's config set `desktop.phoneView: true` and `desktop.liveVideo: true`. Restart the daemon.
3. On the iPhone, in a session with no turn running: hold the floating button → More → «Watch a window». Pick a window whose content moves.
4. Check: the picture is **visible** and moves; the Mac's menu bar shows who watches.
5. Rotate the phone both ways, choose High definition, tap «+30 min».
6. Type and click on the Mac: the picture must go on.
7. Press ⌃⌥⎋ on the Mac: the phone must say «Stopped on the computer» and not come back by itself.
8. Open again; lock the Mac, then unlock it. Then close the window on the Mac. Note the words shown each time.
9. Repeat step 3 with Wi-Fi off (cellular, through the relay) for at least 20 minutes: note any drop and whether the picture returned alone (parent, M3).
10. If the menu bar is full, check that the capsule is still visible (parent, Review round 2).

Record date, result and the daemon's `live` summary lines (`decoded`, `ch`). No window titles, names or addresses.

### Follow-ups (to propose, not to add here)

- The Mac helper reports a closed window (`window-closed`), so 5B can say so.
- The menu-bar switch of mockup 4a-1/4a-2.
- `never-capture-origins`: the daemon must also refuse a browser window that shows a listed site (already an open line in `TODO.md`). The phone needs nothing more: `not-shown` is handled.

## Execution

*— claude-opus-5-5, 2026-12-18*

**A — done.** `apps/mobile/src/desktop-live-attempt.ts` holds the live-attempt machine; the lease banner uses it. The four banner and live suites pass unedited.

**B — done.** `desktop-view-copy.ts`, `desktop-view-model.ts`, `screens/DesktopViewScreen.tsx`, `screens/session/WatchPane.tsx`, and the hub, store, controller and icon wiring.

**C — done.** `packages/tui/src/desktop-view-row.ts`, `components/DesktopViewRow.tsx`, one counted row, `onDesktopLease` forwarded by the local runtime.

**Journey — done.** `apps/mobile/test/desktop-view-phone-journey.test.ts` (4 tests): real daemon rig, the phone's real client under `createDesktopView`, a second real client for the TUI row.

### Drift from Implementation

- **The video is generated, not a committed ffmpeg file.** `ffmpeg` was not available to this session (it needs an approval). `apps/mobile/e2e/live-window-video.ts` draws the window and encodes it (constrained baseline; raw or skipped macroblocks) at every run, as `pngFixture` does. No binary in the repo. One IDR per 6 s loop instead of one per second: the sender goes to the IDR at once when asked for a keyframe.
- **The picture check finds the picture by its two markers** and compares the band where the bar runs, at any size and either way up. No fixed crop box.
- **One changelog fragment** (`.added.md`), as the executor's brief asks; the plan named two. The language fix is its second sentence.
- `screens/session/actions.ts` needed no change. `apps/mobile/e2e/shard.ts` keeps 51c on the build Mac when there is one (it needs Go).
- The layout harness of the banner was extended instead of adding a second one.
- Model: `attach()`/`detach()` added; a failed attempt carries a code (`no-path`, `lost`, `webview`, `busy`, `refused`, `failed`), never a text; the `live` badge carries its spoken words; no «Watch a window» item in an ended session; Retry after a refused open reads the list again.
- Screen: Close is always in the strip and not repeated over the picture; the strip is capped at 60 % of the height.
- `packages/cli/test/subagent-panel-controller.test.ts` (the guard on forwarded members) and `e2e-flows.test.ts` (the hub's entries) list the new member and entry.
- The mockup file could not be read from this session: the screens follow the plan's text.

### Mutations (each applied, run, reverted)

| Group | Result |
|---|---|
| Model: restart after the hotkey, late-open stop dropped, first notice taken as my end, computer's clock, Close sends the lease id, no restart allowance, allowance never back, stream while not shown, no +30 min ceiling, clock while hidden, WebView code | 11/11 red |
| Layout, hub, store (height 0, box keyed by orientation, countdown in the `hub` slice, …) | 11/11 red |
| TUI: row not counted, clock in the App, shown while the link is down, raw device name, daemon's clock | 5/5 red |
| `onDesktopLease` not forwarded | red |
| Journey: hotkey not recognised, notice never read, row reads the wrong field | 3/3 red |
| Journey: link drop ignored | **survives the journey** (the daemon's next state ends the view too); red in `desktop-view-model.test.ts` |
| Picture check: frozen accepted, markers not required, upright assumed; helper: a view token may act | 4/4 red |

### Step D — as built

- `native/media-sidecar/e2e_sender_test.go`: `TestE2ESender` (skipped unless `TENTACLE_E2E_SENDER` names an Annex-B file) runs the REAL `run(…, config{loopback: true})` through `frontPair`; offer in on stdin, answer out on stdout, 30 fps, jumps to the next IDR on `keyframe`. `TestSplitAccessUnits` pins the AUD split. Production Go unchanged. The binary is built per run by `run.ts` (`go test -c`, cwd = the module: the package's `TestMain` runs `go build .`).
- `packages/cli/test/fixtures/fake-desktop-helper.ts`, all behind `FAKE_DESKTOP_VIEW=1`: the `view` probe fact, view tokens in their own set (they never act: pinned), three more windows, the sender, a person's acts read from a file (`hotkey`, `hidden`, `screen-locked`, `visible`, `locked`, `unlocked`, `empty`).
- `desktop-fixture.ts` (states `view`, `view-off`; `desktopEvent`), `hooks.ts` (`desktop-event`), `run.ts` (51c, `DESKTOPVIEW_ID`, `harnessConfigText(phoneView)`, the post-flow picture verdict), `shard.ts`, `live-picture-check.ts`, `live-window-video.ts`, `flows/51c-desktop-view.yaml` (+ `_shot-view.yaml`, three scripts).
- Maestro's `setOrientation` exists and works here (step 0 of D): landscape is driven by the flow.

### Mobile e2e

The flow cannot exist on the base commit (no «Watch a window» row), so its red is the check itself on a real run: run `1797606718614` passed in Maestro but the verdict failed it — `picture view-portrait: FAIL (the picture is frozen (0 points moved))`, two shots taken inside one bar step — `GATE FAIL — 0 passed, 1 failed`. Fixed in the flow (1 s between the shots of a pair), not in the check.

| Run | Simulator | Flows | Line |
|---|---|---|---|
| `1797608202347` | 440 pt | 51c | `GATE PASS — 1 passed, 0 failed` · `picture view-portrait: ok (1558 points moved)` · `picture view-landscape: ok (1560 points moved)` |
| `1797607278067` | 440 pt | 51, 51b, 34-* (10) | `GATE PASS — 12 passed, 0 failed` |
| `1797608465429` | 402 pt | 51c | `GATE PASS — 1 passed, 0 failed` · `picture view-portrait: ok (768 points moved)` · `picture view-landscape: ok (1536 points moved)` |

**Shots** (`docs/feat/desktop-live-view-phone-shots/440pt/` and `402pt/`, light + dark, 640 px): 01 row on · 02 row off · 03 row, no helper · 04 picker · 05 picker empty · 06 refused (locked) · 07 live portrait · 08 live landscape · 09 High definition · 10 hidden window · 11 locked computer · 12 stopped with ⌃⌥⎋ · 13 connection lost, with Reopen. **Not shot: 14** (the fan with the badge): the open view covers the hub.

### Not run here

- `go test ./...` in `native/media-sidecar`: the command needs an approval this session does not have. The new file compiles (the gate built the sender with `go test -c`) and `TestE2ESender` streamed in every green 51c run.
- **Live use on the owner's iPhone: not done.** The task stays in `execution` until the steps under *Live use* are recorded.

### Finding, not fixed (existed before)

`ENTRY_IDS` in `apps/mobile/src/hub-session.ts` has no `commands`, so VoiceOver's action for that entry does nothing.

## Review

*— claude-opus-5-5, 2026-12-18* (fresh context; a different model family from the executor, deepseek)

**Verdict: APPROVE-WITH-NITS.** No HIGH or MEDIUM finding.

- **Gate:** `bun run check` exit 0: typecheck and lint clean, `28685 pass · 28 skip · 0 fail` (2036 files).
- **Mobile e2e** (my run, iPhone 17 Pro Max, 440 pt): `1797610696621` · `GATE PASS — 1 passed, 0 failed` · `picture view-portrait: ok (1558 points moved)` · `picture view-landscape: ok (1536 points moved)`. Red on `main`: the flow cannot exist there (no «Watch a window» row); the check's own red is Execution's run `1797606718614` (frozen pair rejected).
- **Step A holds:** the four banner and live suites are unedited in `git diff main...HEAD`.
- **Mutations (mine, each reverted, `git status` clean afterwards):** link drop not ending the view (`desktop-view-model.ts:706`) → red; agent on ANY window treated as on mine (`:594`) → red; no `phoneView` read as available (`:82`) → red in `desktop-view-model.test.ts`, **but the journey stays green**.
- **Attacks tried:** close during an in-flight open (late `ok` → stop, `:534-537`): holds. The reply and the state in either order (`opening.named`, `:567`, `:698`): holds. The modal while an ask or the lock is up (`WatchPane` `covered={yields || hidden}`) → `setShown(false)` stops the stream: holds. A dimmed menu tap keeps the sheet and runs only `flashHub`: holds. Privacy: no IP address, user name, host name or key path in the diff; the shots show only fixture windows. §7: no protocol, daemon or persistence change; zero asks and zero model calls in the journey.
- **Nit 1:** the journey's header claims to cross forward compatibility («a state without `phoneView` dims the entry», `desktop-view-phone-journey.test.ts:12`), but its step 4 uses `phoneView` **off** (`why=off`). The absent case is pinned only by the unit test.
- **Nit 2:** the planned `.fixed.md` changelog fragment was folded into `.added.md`. That is acceptable, but it is drift that Execution does not mention.
- **Still open:** the live use on the owner's iPhone (task stays in `execution`). `go test ./...` in `native/media-sidecar` was not run by me either.
- **Executor:** honest. It recorded its own vacuous journey mutation (link drop) and the unshot screen 14. Its claims matched what I checked.
