# feat/live-lv1d — the phone's live view of the leased window (LV1d)

> **Status:** implementation (APPROVED, orchestrator-delegated 2026-12-04; no §7 trust rule is weakened, see OD-D8)
> **Branch:** `feat/live-lv1d` (off `main` after LV1a `748b265b`, LV1b `1e01e188`, LV1c `aa036d28`)
> Type: feat · **Size:** M · **Blast:** cross-module · **Suited:** Sonnet-class executor after this plan (the spike is the only judgement step); standard fresh-context Review that red-teams the lease/§7 rules
> **Changelog:** none — owner rule: EXPERIMENTAL flag `desktop.liveVideo` off by default, nothing announced, no `changelog.d/` fragment until the owner has tested a dev build (`docs/feat/live-lv1.md` header).

## Context

*— claude-sonnet-5-5, 2026-12-04*

Sub-slice LV1d of `docs/feat/live-lv1.md` («LV1d — phone», `:264-278`; table `:141`). LV1c exposed everything the phone needs and no phone UI: RPC `session/desktop_live_start {sessionId, leaseId, offer ≤ 16 KiB}` → `{ok, answer?, reason?}` with `reason ∈ disabled|gone|unsupported|busy|failed`, and `session/desktop_live_stop` (`packages/protocol/src/desktop.ts:137-176`); an optional `live: {available: true, state?: "visible"|"hidden", reason?}` on the lease view, present only when the flag is on and the helper can stream (`desktop.ts:36-48`, `packages/tools/src/desktop.ts:611`); client methods `RemoteSession.desktopLiveStart/Stop` (`packages/client/src/remote-session.ts:1274-1283`). Today the expanded banner pulls a thumbnail every 3 s (`apps/mobile/src/desktop-lease-view.ts:17`, poll in `pull()`).

This task: when the lease says `live.available` and the banner is expanded, the phone watches the leased window live in an in-app WebView; «window hidden» when the Mac says so; any failure falls back to the unchanged thumbnail poll with a text reason.

Constraints (owner): premise A (the Mac streams only the leased window while visible); `desktop.liveVideo` flag off ⇒ `live` absent ⇒ the phone is byte-for-byte today's; no changelog; the owner tests on a dev build first; **colour-blind** — «window hidden» and every failure by text + glyph, never hue alone; minimal UI (no new cards, no pure black, thin glyphs); parallel with `feat/pq-ios-cryptokit`, so this task does NOT touch `apps/mobile/modules/tentacle-pq`, pairing or E2E-crypto files.

**Repro** (capability missing; 2026-12-04 on this branch = `main`+docs):

```
$ rg -n "desktopLiveStart|desktopLiveStop|RTCPeerConnection" apps/mobile/src apps/mobile/App.tsx
(no matches)   # the client methods exist (remote-session.ts:1274) but no phone code calls them
$ rg -n "live" apps/mobile/src/desktop-lease-view.ts
(no matches)   # the banner model ignores the lease view's `live` field
```

## Implementation

*— claude-sonnet-5-5, 2026-12-04*

### FIRST STEP (mandatory, `docs/feat/live-lv1.md:275-278`): the spike

Before any model/UI code: does WKWebView receive the LV1b sender on the LAN? Run in scratch `<repo root>/.tentacle/tmp/live-lv1d/` (never tracked): the real `native/media-sidecar` binary fed with `native/media-sidecar/testdata/frames.hex` access units by a throwaway driver (how a session is spawned: `session.go`, `main_test.go`), and the receive-only page (step 2's page) opened in an iOS-simulator WebView on the same Mac, then once on a real iPhone dev build (owner OK: dev builds when necessary). Record in Execution: played / not, first-frame time, candidate types the page offered. Two-strike rule applies: two failed spike variants of the same kind ⇒ stop and take the fallback below, do not iterate.

**Known risk, predicted failing, not assumed fine.** WKWebView hides host addresses behind mDNS `.local` candidates unless capture permission was granted, and the sidecar sets `SetICEMulticastDNSMode(Disabled)` (`native/media-sidecar/session.go:504`) with UDP4 only (`:503`), so pion cannot resolve them. Decision tree, decided now:
1. If the offer carries `.local` candidates → change the sidecar to `ice.MulticastDNSModeQueryOnly` (resolve only; never advertise our own address) — a one-line change in a LV1b file plus its test, recorded as drift from OD6 («no mDNS»; the intent «no third party learns addresses» holds: only the phone's own name is queried on the LAN).
2. If WKWebView still cannot play H.264 → fall back to `react-native-webrtc` (Expo config plugin) with the SAME pure model; the page/component pair is swapped, `desktop-lease-view.ts` is untouched.

### Load-bearing assumption

**The phone adds no authority: the live view rides the existing device-only RPCs and names only a lease, never a window or a grant.** Proof: both methods are `requireDesktopDevice`, take `{sessionId, leaseId}` and no window (`packages/protocol/src/desktop.ts:146-176`); the SDP travels inside the Noise-authenticated RPC (OD5), so the DTLS fingerprints are authenticated end to end; the Mac enforces the lease per frame (OD4). The WebView page is an untrusted renderer: it holds no lease id, session id or token — only the app side calls the RPC.

### Preconditions

- `live.available` is the only gate the phone reads; absent ⇒ no live code path runs (`packages/tools/src/desktop.ts:611`, flag-off `disabled` at `:655`).
- One stream per lease, latest start wins (OD10), so a restart after background/expand needs no cleanup beyond `desktopLiveStop`.
- `desktopLiveStop` is idempotent and needs no live token (LV1c OD-C5), so a stop after the lease ended is harmless.
- Lease changes reach the banner through `feed()` (`desktop-lease-view.ts` `feed`), foreground state through `setActive` (`session-screen-controller.ts:2208`), collapse through `toggle()`.
- `react-native-webview` 14.0.1 is already a dependency and already used with `onMessage` (`apps/mobile/src/ui/diagram/DiagramRenderer.tsx:13,61-72`); `NSLocalNetworkUsageDescription` is already in `apps/mobile/app.json:20` (iOS local-network prompt for LAN UDP needs it). Nothing in `app.json`/plugins changes unless the spike forces the fallback.
- AGENTS §7: «logic in pure modules, components only render» — the state machine is pure; the WebView component only maps view-model to elements and forwards messages.

### Design

**Orchestrator decisions** *(owner delegated; recommended option each time; none weakens a §7 trust rule)*

| # | Decision | Why |
|---|---|---|
| OD-D1 | Model stays in `desktop-lease-view.ts` (pure); the receiver page is a pure string module `desktop-live-page.ts`; one new component `screens/DesktopLiveView.tsx` | brief + §7 split; page testable without WebView |
| OD-D2 | Live starts only when `live.available` AND banner expanded AND app active; otherwise stopped | no stream nobody sees (token/battery); same rule as `pollPlan` |
| OD-D3 | `failed` latches for the lease/expand cycle: no auto-retry loop; collapse+expand or a new lease is the retry | no hammering a Mac that said busy/failed; deterministic |
| OD-D4 | Hidden/visible comes ONLY from the lease view's `live.state` (daemon fact), never from the page | the Mac knows the window; the page only knows its own link |
| OD-D5 | While `hidden` the WebView stays mounted showing its last frame under the text «⏸ Window hidden»; no thumbnail poll | the stream resumes by itself (premise A); a poll would capture a hidden window |
| OD-D6 | Failure text = fixed tokens, glyph + words: `⚠ No direct path` (ICE 5 s / gather), `⚠ Live view busy`, `⚠ Live view failed`, `⚠ Connection lost`; `disabled`/`gone`/`unsupported` fall back silently (no text: nothing the person can act on) | colour-blind rule; minimal UI |
| OD-D7 | Offer: non-trickle, gather bounded 2 s in the page; ICE bound 5 s from answer to `connected`; `disconnected` gets a 5 s grace, `failed`/`closed` fail at once | spec `:271-273`; transient Wi-Fi blips do not flap |
| OD-D8 | Page isolation: inline HTML, `originWhitelist=[]`, no navigation, CSP `default-src 'none'; script-src 'unsafe-inline'; media-src blob: mediastream:; style-src 'unsafe-inline'`, messages parsed by a strict pure validator (shape, `sdp` ≤ `DESKTOP_LIVE_SDP_MAX`, unknown ⇒ dropped); answer injected as a JSON literal, never spliced | the page is untrusted input to the app; nothing it says creates authority (above) |
| OD-D9 | Glyphs: `◌ Connecting…` (starting), `● Live` (live), `⏸ Window hidden`, `⚠ …`; a one-line status under the picture, `footnote` type, `palette.sec`; no new surface | colour-blind, minimal |
| OD-D10 | Sidecar mDNS handled per the spike decision tree above, not pre-emptively | spike decides; smallest change first |

**Model (`desktop-lease-view.ts`).** A `live` sub-machine inside `createDesktopBanner`, driven by pure helpers exported for tests:

- `livePlan({available, expanded, active, hasLease}) → boolean` — the start condition (mirrors `pollPlan`); `pollPlan` additionally takes `liveBusy` so the thumbnail poll runs only when live is not the active mode (`failed` ⇒ poll again).
- State: `off | starting | live | hidden | failed(reason)`, plus an attempt id (monotonic). Transitions: plan true → `starting`, view says `mount: true`; page posts `{t:"offer", sdp}` → `desktopLiveStart(leaseId, sdp)`; result ok → `answer` exposed once (component injects it) and the 5 s ICE timer starts; page `{t:"ice", state:"connected"}` → `live` (timer cancelled); `live.state` from the lease notice: `hidden` → `hidden`, `visible` → `live` (only after connected); page `{t:"ice", state:"failed"|"closed"}` or `disconnected` > 5 s → `failed("connection lost")`; timer expiry / page gather timeout / page error / WebView error or process termination → `failed("no direct path")` or `failed("failed")`; RPC `{ok:false, reason}` → mapped per OD-D6.
- Every transition to `failed`, and every exit from the plan (collapse, `setActive(false)`, lease id change, lease gone, `clear`, `dispose`) calls `desktopLiveStop(leaseId)` once, best-effort, and unmounts the view. A start whose result arrives after its attempt was cancelled is stopped at once and its answer discarded (attempt id).
- `DesktopBannerSession` gains `desktopLiveStart`/`desktopLiveStop`; `DesktopBannerView` (live variant) gains `live: { mode: "thumbnail" | "live"; mount: boolean; status: {glyph, text} | null; answer: {attempt, sdp} | null }`. `thumbnail` and the poll are unchanged and are what `mode: "thumbnail"` shows.
- New actions on the banner: `liveOffer(attempt, sdp)`, `liveEvent(attempt, event)` (events from the validated page messages, plus `error`); both ignore a stale attempt. Added to the `Pick<DesktopBanner,…>` at `session-screen-controller.ts:548`.

**Page (`desktop-live-page.ts`, pure).** `liveReceiverHtml()` returns the inline page: one `RTCPeerConnection` (no ICE servers: LAN host candidates only, OD6), `addTransceiver("video", {direction: "recvonly"})`, `setCodecPreferences` to H.264 only (VP8/VP9 removed so the offer matches the sidecar's `offerHasH264`, `session.go:313`), playout-delay extension left in the offer, `createOffer` → wait `icegatheringstate = complete` or 2 s → post `{t:"offer", sdp}`; `window.__live.answer(sdp)` applies the answer; `<video muted playsinline autoplay>` filling the box; posts `{t:"ice", state}` from `iceconnectionstatechange`. `parseLiveMessage(raw)` validates the page→app messages. The WebView needs `allowsInlineMediaPlayback` and `mediaPlaybackRequiresUserAction={false}`.

**Component.** `DesktopLiveView.tsx`: renders the WebView when `view.live.mount`, injects the answer once per attempt, forwards parsed messages to `liveOffer`/`liveEvent`, reports `onError`/`onContentProcessDidTerminate`/`onHttpError` as `error`. `DesktopLeaseBanner.tsx`: in the expanded block, `mode: "live"` draws the WebView in the thumbnail's box (`pictureHeight` aspect needs the page's `videoWidth/height`, which the page posts once as `{t:"size", w, h}`) with the one-line status under it; otherwise today's thumbnail path. testIDs `desktop-banner-live`, `desktop-banner-live-status`.

### Files

In dependency order (phone only):
- `apps/mobile/src/desktop-live-page.ts` (new, pure: page + `parseLiveMessage`)
- `apps/mobile/src/desktop-lease-view.ts` (live sub-machine, `livePlan`, `pollPlan` arg, view + actions)
- `apps/mobile/src/session-screen-controller.ts` (the `Pick<…>` at `:548` and the pass-through; no logic)
- `apps/mobile/src/screens/DesktopLiveView.tsx` (new, renderer)
- `apps/mobile/src/screens/DesktopLeaseBanner.tsx` (render `live`)
- `apps/mobile/test/desktop-lease-view.test.ts`, `apps/mobile/test/desktop-live-page.test.ts` (new)
- Contingent, per the spike: `native/media-sidecar/session.go:504` + its test (decision 1); `apps/mobile/package.json` + `app.json` plugin (decision 2 only).
- `docs/feat/live-lv1d.md` (Execution/Review) and `docs/feat/live-lv1d-shots/` (simulator screenshots, light + dark, one per state: starting, live, hidden, failed «No direct path», failed «busy», thumbnail fallback). The states `hidden`/`failed` can be shot with the existing fake-helper fixture (`apps/mobile/e2e/desktop-fixture.ts`); `live` needs the spike rig. No private details (addresses, host/user names, key paths) in any tracked file or screenshot.
- NOT touched: `apps/mobile/modules/tentacle-pq`, pairing, E2E crypto, protocol, daemon, tools, config.

### Failure modes

| Case | Convergence |
|---|---|
| Flag off / old helper | `live` absent ⇒ `livePlan` false ⇒ no WebView, no RPC; today's poll (pinned by a test that the view equals today's) |
| Off the home LAN | no host-candidate path ⇒ ICE 5 s ⇒ `⚠ No direct path`, stop, thumbnail poll (expected until LV4) |
| Start refused (`busy`/`failed`/`gone`/`disabled`/`unsupported`) | mapped per OD-D6, thumbnail poll; no retry loop (OD-D3) |
| RPC throws / link lost mid-start | `failed("failed")`, best-effort stop, poll resumes (poll itself already tolerates a lost link) |
| Collapse / background / lease change during `starting` | attempt cancelled; late `start` result ⇒ immediate `desktopLiveStop`, answer discarded |
| Lease ends | `feed()` sees no lease ⇒ stop + unmount; Mac already ended the stream (per-frame check), stop is idempotent |
| Window hidden then shown | `live.state` flips via the lease view ⇒ `hidden` ↔ `live`, no reconnect |
| Page crash / WebView process killed / malformed message | `error` event ⇒ `failed`; a malformed message is dropped, never acted on |
| Oversize SDP from the page | validator rejects (> 16 KiB) ⇒ `failed("failed")`; never sent |
| Two taps / rapid expand-collapse | attempt id: only the newest attempt may start/answer; each stop sent once |
| Second phone starts | latest start wins on the Mac (OD10); the first phone's `ice` goes `failed` ⇒ falls back to the thumbnail |
| Mac sleeps/locks | `live.state` `hidden` (watchdog) ⇒ «⏸ Window hidden» |

### Tests

Red before green (§9): write the model tests first against the not-yet-existing `live` view field so they fail on assertions, show that output, then implement. `desktop-lease-view.test.ts` extends its existing harness (fake session, injected `now`/`schedule` — no real timers):
1. `live` absent ⇒ view and calls identical to today's (thumbnail polled, no `desktopLiveStart`) — the flag-off pin.
2. available + expanded + active ⇒ `starting`, `mount`, no thumbnail poll; collapsed or inactive ⇒ no start.
3. offer → exactly one `desktopLiveStart(leaseId, sdp)`; ok answer exposed once for that attempt; `connected` → `live`; ICE timer: no `connected` in 5 s (fake `schedule`) ⇒ `failed` «No direct path», one `desktopLiveStop`, thumbnail polling resumes.
4. `live.state` `hidden` via `feed` ⇒ status «⏸ Window hidden» and no poll; `visible` ⇒ back to `live`, no new start.
5. Stop paths each send exactly one stop: collapse, `setActive(false)`, lease id change, lease gone, `clear`, `dispose`.
6. Race: collapse before the start resolves ⇒ stop sent on arrival, answer discarded; stale attempt `liveOffer`/`liveEvent` ignored; rejected RPC and each `reason` map to their text; `failed` does not restart until collapse+expand.
7. Colour-blind: every status has a glyph and text (assert strings; no colour field in the view-model).
`desktop-live-page.test.ts`: `parseLiveMessage` accepts the four shapes and drops unknown/oversize; the page script run under `new Function` with a fake `RTCPeerConnection` asserts `recvonly`, H.264-only codec preferences, the 2 s gather bound posts an offer anyway, the answer is applied from a JSON literal, and the CSP string is present. **Non-vacuity by mutation:** drop the 5 s timer, the attempt check, and the H.264 filter in turn; each must fail its test. The WebView component is not unit-tested (renders only); its states are covered by the screenshots. Gate: `bun test apps/mobile/test/desktop-lease-view.test.ts` while iterating; before done `bun run check` (incl. `tsc -p apps/mobile`) vs the clean lint baseline.

## Execution

*— claude-sonnet-5-5, 2026-12-04*

**Load-bearing check re-run: holds.** `requireDesktopDevice` guards `desktop_live_start`/`stop` (`packages/daemon/src/connection.ts:705,712`); params name `{sessionId, leaseId, offer}` / `{sessionId, leaseId}`, no window (`packages/protocol/src/desktop.ts:146-176`). The page holds no lease/session id: only the app calls the RPC.

**Repro (capability missing)** — `rg desktopLiveStart|RTCPeerConnection apps/mobile/src` → none before this branch (as in Context).

**As built (in order):**
1. Red first: `apps/mobile/test/desktop-live-model.test.ts` (new file, not appended to `desktop-lease-view.test.ts` — drift, only to keep the diff legible; the old harness got the two new session methods) against the unchanged model: `1 pass / 24 fail`, all on assertions (`live` undefined).
2. `apps/mobile/src/desktop-live-page.ts` (pure: `parseLiveMessage`, `answerScript`, `LIVE_PAGE_SCRIPT`, `liveReceiverHtml`, CSP from OD-D8).
3. `apps/mobile/src/desktop-lease-view.ts`: `livePlan`, `pollPlan({liveBusy})`, live sub-machine (`off|starting|connected|failed`, attempt id, ICE 5 s timer, 5 s `disconnected` grace, `failed` latched per expand cycle), `liveOffer`/`liveEvent`, optional `view.live` (key absent when the lease has no `live` ⇒ flag-off view identical). Stop is sent once per exit; an in-flight start is stopped on arrival.
4. `session-screen-controller.ts` (`Pick` types only), `screens/DesktopLiveView.tsx` (WebView mount), `screens/DesktopLeaseBanner.tsx` (live in the picture's box, one status line under it, `desktop-banner-live-status`).
5. Green: `bun test desktop-live-model / desktop-live-page / desktop-lease-view` → 58 pass, 0 fail. `bunx tsc -p apps/mobile` clean; `bunx biome check apps/mobile` clean.

**Mutations (each red, then reverted):** ICE-timeout body removed → `no connected in 5 s ⇒ No direct path` fails; attempt check dropped (`isCurrent`) → `a stale attempt's offer and events are ignored` fails; H.264 filter dropped (`setCodecPreferences(codecs)`) → `receive-only, H.264 only` fails.

**NOT done (reported PARTIAL):**
- **The spike** (WKWebView receiving the LV1b sender on the LAN; mDNS `.local` risk; H.264 playback) was NOT run: it needs a booted simulator plus a throwaway driver speaking the sidecar's fd-3 framing and a signalling bridge, and a real iPhone for the second half. None exists in this session (no simulator booted). Consequently the contingent changes (sidecar `MulticastDNSModeQueryOnly`, `react-native-webrtc` fallback) are neither made nor ruled out: whether live video actually plays is **unverified**. Verify: run the spike per Implementation, then decide tree step 1/2.
- Simulator screenshots (`docs/feat/live-lv1d-shots/`) and the mobile e2e gate were not run (flag-off view is pinned equal to today's by a unit test; live states need the spike rig).
- No changelog fragment: the plan's header (owner rule, experimental flag) says none until the owner tests a dev build; this overrides the generic brief.
- Full `bun run check` not run (budget rule: the orchestrator's gate runs it).

### Fix round 1

*— claude-sonnet-5-5, 2026-12-05*

- **HIGH privacy — FIXED.** Line 33 now says `<repo root>/.tentacle/tmp/live-lv1d/`; `rg "/Users/"` on this doc is empty.
- **MEDIUM race — FIXED.** `desktop-lease-view.ts` `newerHolds`: a late start reply (ok or rejected) of a cancelled attempt skips the lease-wide stop when a newer attempt on the same lease already sent its start. Test `a late reply of a cancelled start does not stop the newer attempt's stream` (`desktop-live-model.test.ts`): RED before (`stop` called with `L1`), green after (48 pass / 0 fail with `desktop-lease-view.test.ts`). Mutation (`attempt !== attemptNo` → `false`) → test red; reverted.
- **MEDIUM spike — PARTIAL (unchanged).** Not run: no simulator rig or iPhone in this session. Stays an open item: this is acceptable only as a flag-off experimental slice; live playback and the mDNS `.local` risk are unverified.
- E2E gate not run (flag-off view pinned equal by unit test; live states need the spike rig).

## Review

*— (reviewer, pending)*

*— claude-opus-5-5, 2026-12-05*

**Verdict: REQUEST-CHANGES.** Gate slice: 5 touched test files 75 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run check` and the e2e gate were not run.

- **HIGH (privacy):** `docs/feat/live-lv1d.md:33` writes the owner's home path (`/Users/<name>/tentacle/.tentacle/tmp/live-lv1d/`) in a tracked file. Use `<repo root>/.tentacle/tmp/live-lv1d/`.
- **MEDIUM (unverified core claim):** the spike (WKWebView receiving the sender, mDNS `.local` candidates against `session.go:504`, H.264 playback) was not run. Nothing shows live video plays. The mDNS risk is predicted to fail and is unaddressed. The Implementation says to do the spike first, so this is not mergeable as "LV1d done". It is acceptable only as a flag-off experimental slice with the spike recorded as open.
- **MEDIUM (race):** `desktop-lease-view.ts` `liveOffer` result handler. A start from a cancelled attempt that resolves late calls `desktopLiveStop(leaseId)`, and a stop names only the lease. Sequence: start1 in flight → collapse → expand → attempt 2 sends start2 → start1's reply arrives → the stop kills attempt 2's stream. Attempt 2 then ends as "No direct path" after 5 s. It needs a late start1 reply, so it is narrow, and the test does not cover it. Fix: skip the stop when a newer attempt already holds `startState` inflight or done on the same lease.
- Mutation checks and the e2e gate were not re-run by me. The executor reports three mutations, each red.
- Checked and fine: `about:blank` is always whitelisted by react-native-webview, so `originWhitelist={[]}` does not block the page. The flag-off view is pinned equal to today's. The page holds no lease or session id.

### Round 2

*— claude-opus-5-5, 2026-12-05*

- Privacy: no real user name or absolute home path remains in the doc. The two `/Users/` hits are placeholders.
- Stale-stop race: `newerHolds` guards both the late-reply branch and the reject branch. The new test is red when the guard is removed from the late-reply branch (25 pass, 1 fail) and green with it. I did not mutate the reject-branch guard, so it has no test of its own. This is low severity.
- The spike remains open. It is recorded as unverified, and the slice stays flag-off.
- Gate: 59 pass, 0 fail across the three touched mobile test files. Lint is clean and typecheck is clean. The tree is restored.

Verdict: PASS (the spike is an open item for the owner's dev-build test).

## Spike result (05/12)

*— claude-opus-5-5, 2026-12-05*

**Verdict: WKWebView OK on the simulator. The `.local` risk does not block: ICE connects through a peer-reflexive candidate. No sidecar change and no `react-native-webrtc` fallback are needed.** The LAN hop itself was not exercised (see Rig, point 3), so the real-iPhone check below stays mandatory.

**Rig.** Everything lives in scratch `<repo root>/.tentacle/tmp/live-lv1d/`, which is gitignored and does not survive.
1. **Page.** `gen-page.ts` writes `page.html` = `liveReceiverHtml()` imported from `apps/mobile/src/desktop-live-page.ts`. It is byte-for-byte the merged page, CSP included.
2. **Host.** A plain **WKWebView in a throwaway Swift app**. It does not use react-native-webview but mirrors what react-native-webview does for `DesktopLiveView.tsx`. The app is `app/main.swift`, built with `xcrun -sdk iphonesimulator swiftc` and installed with `simctl` on sim `0B43D716` (iPhone 17 Pro Max, iOS 26.5). It mirrors:
   - `loadHTMLString(html, baseURL: about:blank)`
   - `allowsInlineMediaPlayback`
   - `mediaTypesRequiringUserActionForPlayback = []`
   - `window.ReactNativeWebView.postMessage` → a `WKScriptMessageHandler`
   - the answer injected as `window.__live.answer(<JSON literal>)`, the same as `answerScript`

   The app forwards the page's messages over HTTP on 127.0.0.1 and polls `pc.getStats()` once per second.
3. **Sender.** `driver/main.go` (`go run`) plays the helper on fd 3. It uses the `[u8 type][u32 BE len][payload]` framing and bridges offer/answer to the sidecar. It feeds AUs at 30 fps from `state connected` onward and answers each `keyframe` with the next IDR. The sidecar is the real `native/media-sidecar` built with `/usr/local/go/bin/go build`.
   - **Drift:** the production binary could not be reached over the LAN from this session.
   - **The block:** a control program (`udpctl/main.go`) cannot even receive its OWN UDP datagram sent to the Mac's LAN IP. It works on 127.0.0.1, and the result is the same with the tool sandbox on or off:
     ```
     127.0.0.1 listen 127.0.0.1:53820: received 4 bytes from 127.0.0.1:49191 err=<nil>
     <mac-lan-ip> listen <mac-lan-ip>:64723: received 0 bytes from <nil> err=read udp4 <mac-lan-ip>:64723: i/o timeout
     ```
     This is a macOS-level block on this session's processes. It is most likely Local Network privacy on the parent app. It is not WebKit.
   - **Workaround:** runs 4–6 use the same sources rebuilt in scratch (`sidecar-loopback/`). The only change is `main.go` `config{}` → `config{loopback: true}`, the existing test seam (`session.go:505-507`). It adds a 127.0.0.1 host candidate. `SetICEMulticastDNSMode(Disabled)` and UDP4-only are unchanged.

**Results.**

| Run | Sidecar | Source | Offer candidates | ICE | First frame | Playback |
|---|---|---|---|---|---|---|
| 1–3 | production (LAN only) | frames.hex | ONE `….local` host | `checking` → **`failed` at 15 s**; pion saw **zero** inbound STUN, even from a Mac-side probe (env block above) | — | — |
| 4 | loopback seam | frames.hex | ONE `….local` host | **connected 8 ms after the answer**, prflx | **never**: 0 decoded, all dropped, a PLI every ~65 ms | none |
| 6 | loopback seam | VideoToolbox stream (below) | ONE `….local` host | **connected 10 ms after the offer**, prflx | **62 ms after `connected`**, 0.94 s after app launch | continuous, see stats |

**Logs, pasted and trimmed.** The run files are `run4-loopback-hex.log` and `run6-loopback-vt.log`.

The offer from WKWebView, the same in every run. Host addresses are hidden behind mDNS, and gathering completes in about 0.67 s, inside the 2 s bound:
```
offer a=candidate:23685783 1 udp 2113937151 <uuid>.local 53632 typ host generation 0 network-cost 999
offer a=extmap:5 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay
offer a=rtpmap:96/98/100/103 H264/90000      (H.264 only: setCodecPreferences works)
answer a=rtpmap:98 H264/90000  · fec=false playoutDelay=true
```
How ICE connects even though pion drops the `.local` candidate (run 4, `PION_LOG_TRACE=ice`):
```
ice WARNING: Remote mDNS candidate added, but mDNS is disabled: (<uuid>.local)
ice DEBUG:   Started agent: isControlling? false
ice TRACE:   Inbound STUN (Request) from 127.0.0.1:64345 to udp4 host 127.0.0.1:54177, useCandidate: true
ice DEBUG:   Adding a new peer-reflexive candidate: 127.0.0.1:64345
ice TRACE:   Set selected candidate pair: host 127.0.0.1:54177 <-> prflx 127.0.0.1:64345 … nominated: true
ice INFO:    Setting new connection state: Connected
[1.252s] page → {"t":"ice","state":"connected"}     (answer injected at 1.244s)
```
The phone is the offerer, so it is the ICE-controlling side. It sends checks to the Mac's plain host candidate in the answer. Pion is controlled, learns the phone's address from that check as prflx, and nominates it. Not being able to resolve the phone's `.local` name therefore does not matter. **Decision tree step 1 (`MulticastDNSModeQueryOnly`) is not needed. Leave `session.go:504` as merged** (OD6 holds).

Run 4: frames.hex never decodes:
```
stats {"ice":"connected","pair":"prflx … <-> host …","decoded":0,"dropped":186,"pli":93,"codec":"video/H264","bytes":4464}
```
`frames.hex` is the framing golden file. Its IDR slice is 8 bytes and its access units are not a real picture. It proves the wire format, not a decodable stream. Run 6 rules out WebKit as the cause.

Run 6 source: the sim app's `--encode` mode, a VideoToolbox H.264 stream with the helper's settings (`native/desktop-mac/Sources/TentacleDesktop/Stream.swift:672-679`):
- RealTime, no reordering, ConstrainedBaseline_AutoLevel
- 1.5 Mbit/s, 30 fps, IDR only at start
- 640×360, a moving bar, 300 AUs = 100 717 B, looped by the driver

```
[1.534s] page → offer · [1.544s] page → {"t":"ice","state":"connected"} · [1.546s] CTRL state connected · feeding
[1.608s] page → {"t":"size","w":640,"h":360}
stats {"ct":0.13, "w":640,"h":360,"ready":4,"decoded":5,  "dropped":0,"freezes":0,"pli":0,"nack":0,"codec":"video/H264"}
stats {"ct":10.13,…,"decoded":305,"dropped":0,"freezes":0,"pli":0,"nack":0,"rtt":0.002}
stats {"ct":20.13,…,"decoded":605,"dropped":0,"freezes":0,"pli":0,"nack":0}
stats {"ct":76.13,…,"decoded":2285,"dropped":0,"freezes":0,"pli":0,"nack":0,"bytes":699371}   (77 s, 7 source loops)
```
That is 30 decoded frames per second, steady, with zero drops, freezes and PLIs. The stream loops back to its start IDR every 10 s with no glitch. Screenshots (scratch):
- `shot-run6-vt-playing-a.png` and `shot-run6-vt-playing-b.png`: the bar has moved and the checkerboard phase has flipped between the two.
- `shot-run1-hex-failed.png`: dark box, ICE failed.
- `shot-run4-loopback-hex-connected-nodecode.png`: connected, no picture.

**What a real iPhone dev build must still check** (this rig could not):
1. **The LAN hop**, phone → Mac host candidate over Wi-Fi. Measure answer → `connected` and → first frame against the 5 s ICE bound.
2. **macOS Local Network permission for the helper/sidecar.** The block this session hit applies to any process without the grant on recent macOS. If the helper app (and the sidecar it spawns) lacks it, ICE fails silently exactly like runs 1–3: «No direct path». Verify that the prompt appears and that a denial is surfaced, not silent.
3. **The iOS Local Network prompt** (`NSLocalNetworkUsageDescription`, `app.json:20`): the first-run prompt, and what a denial shows.
4. **The real helper stream.** ScreenCaptureKit frames at full resolution, IDRs of 133–865 KB, and the half-res → full-res ramp. That ramp is a resolution change mid-stream, which re-posts `size`. The level is AutoLevel against the sidecar's `profile-level-id=42e01f` (3.1). Hardware decode of large IDRs is also on this list.
5. **react-native-webview itself, not a plain WKWebView.** Same props, but check `about:blank` + `originWhitelist={[]}` + the CSP with no `connect-src` on device.
6. **Minutes-long playback, background/foreground, and a Wi-Fi blip** (the OD-D7 5 s grace). Also a network with client isolation (guest Wi-Fi), which is expected to fail as «No direct path».

**If item 1 or 4 fails on the iPhone**, the fallback is still the planned one: `react-native-webrtc` with an Expo config plugin and the same pure model.
- **Size:** M.
- **Blast:** cross-module (a new native dependency, a dev-build/prebuild change, and a new `DesktopLiveView` variant; `desktop-lease-view.ts` untouched).

Nothing seen here calls for it.
