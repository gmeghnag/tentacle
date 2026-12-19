# live-video-encoder

Type: fix · Size: L · Blast: load-bearing (the lease store, both helper latches) · Suited: Opus; fresh-context Review

## Context
The phone's live view of a Mac window connects, then shows «No picture yet · Connection lost»; helper: `live connected 1440x1011`, 0.3 s later `live stop reason=failed detail=encoder`; sidecar `end cause=stop`. Evidence: `.tentacle/tmp/qa-1812-b21/`. The simulator journey passes because it uses a recorded sender, not the real capture and encode.

*— claude-sonnet-5-5, 2026-12-18*

### Added by the owner, 2026-12-18/19
- **A.** The person's input on the Mac stops only the model. The live picture on the phone stays on, without a gap.
- **B.** If nobody presses Resume within 2 minutes the model gives up, but the picture stays on with the model stopped, up to 30 minutes counted from the pause. Stop, the hotkey, a locked screen, a never-captured site, lost controls and the session's end end it at once.

**Core journey.** The model acts and the phone watches → the person touches the Mac → the same picture goes on → nobody resumes, the model gives up → the picture is still on → Stop on the phone ends the stream, the Mac's hold and the phone's view.

*— claude-opus-5-5, 2026-12-19*

## Implementation
- Load-bearing finding: `detail=encoder` is only the default at `LiveStreams.swift` (`sidecarDetail ?? "encoder"`). A failed end with `entry.detail == nil` means the pipeline stopped itself (`StreamPipeline.stop()` from inside): `didStopWithError` (capture died), or `stillLeased()` false. A refused `startCapture` would say `capture` (`endFailed`), and a lease end would say `lease-ended`, so by elimination the OS ended the capture. Which error: not known.
- Design: the pipeline records the first stop's cause (`lease`, `capture-<code>`), `LiveStreams` reads it into the stop detail and writes `helper live stop failed detail=…` to the helper log.
- Files: `Stream.swift`, `LiveStreams.swift`, tests `StreamLifecycleTests.swift` (`StreamStopCauseTests`), `LiveStreamsTests.swift`, `EncoderFirstFrameTests.swift`.

## Execution
- Encoder stage: the helper's real `VideoEncoder` (hardware, low latency) returns the first keyframe from a synthetic frame at 1440x1011, 1440x1012, 901x601, 1172x976, both profiles, scale 1 and 0.5. So the encoder, odd height included, is NOT the cause. `EncoderFirstFrameTests` pins that (green before and after; it is the gap closer, not a red test).
- Real capture to encode: a driver built from the helper's sources got `no_permission` (Screen Recording is not granted to a freshly built binary here), so the real capture was not run. The installed helper was not driven (arming takes the desktop lock and the indicator).
- Red: `StreamStopCauseTests` did not compile against the old code (no `stopCause`, `captureStopped(error)`, `streamPixelSize`); green now. `LiveStreamsTests` + lifecycle + profile + keyframe: green.
- Unverified: the actual error code of the capture stop. Next run of the real helper prints `helper live stop failed detail=capture-<code>` (or `lease`) in `helper.log`.

## Review
### Round 1, on `fd6abb71d` (fresh context, adversarial)

**Verdict: REQUEST-CHANGES.** Neither requirement holds in the product: A (a person's input stops only the model) and B (after the 2-minute cap the picture stays, up to 30 minutes from the pause). Two independent breaks each end the picture AT THE PAUSE. The tests are green because their fakes skip both. The unexplained original defect was not judged.

**HIGH**
1. **The daemon itself kills the kept picture.** On `stopped{user-input}`, `DesktopLeases.onHelperEvent` calls `this.release(row)` and so `options.disarm(token)` (`desktop-leases.ts`, the `pause` branch). The real wiring sends `disarm` (`desktop-link.ts`, `disarm:`), and `DesktopControl.disarm` drops the token from BOTH latches and stops its stream (`Control.swift`, `disarm`). Swift probe: after the input `stops=0 held=true`; after `disarm("a")` `stops=1 held=false`. Both TS suites use `disarm: () => {}`; with a fake that answers as the helper does, the journey test fails (no kept view at the cap).
   *Smallest fix:* no `disarm` when a pause keeps a picture, AND a `disarm` of the stream's token on every later end (Stop, turn end, live stop, the end of a lease that adopted it). Today those send only `stream_stop`, which leaves the helper's hold and the Mac's icon for up to 30 minutes (probe: `stops=1 held=true`).
2. **The phone stops its own picture at the pause.** `desktop-lease-view.ts`, `feed`: `paused` sets `expanded = false`, then `live.sync()` sends `desktop_live_stop`. Probe with a connected attempt: requests `start L`, then `live-stop L`; the paused banner has no picture. The daemon entry is gone, so nothing is left to keep at the cap. The banner is the only place that streams a lease. The journey test calls `liveStart` directly and never expands the banner.
   *Smallest fix:* keep the attempt through the pause and draw it in the paused banner. **That is a new layout: the owner's decision.**
3. **A phone takes over another phone's manual view.** `desktop-view-model.ts`, `feed`: the adoption asks only «a lease was there and is gone, and some view exists». `lease.live` is present on every lease when live video is on, watched or not. Probe: phone A holds nothing, phone B watches Mail, A's lease ends with `turn-end` → A goes `live` on «Mail», sends `start view-B` (which supersedes B's stream), and A's Close ends B's view. At a real cap every attached phone would adopt the same kept view.
   *Smallest fix:* adopt only when THIS phone was streaming that lease AND the state says the view was kept from that lease id (an additive field, no protocol note).

**MEDIUM**
4. **A locked screen does not end the picture**, it only hides it (`StreamWatchdog.swift`, `.hidden(.screenLocked)`); it comes back at unlock. The owner asked for an end. *Fix:* end a `kept` hold on lock.
5. **Session end does not end an adopted view.** `Connection.viewSessions` is filled only by `desktop_view_open`, and nothing in `HostedSession.close` ends views. The «session closing» test calls `viewClose` by hand. Only the 2-minute idle rule or the deadline remains. *Fix:* end the session's views in the session's close, and own an adopted view as an opened one.
6. **A keystroke on the Mac ends somebody's manual view.** `keepPicture` arms into the one-view latch and replaces it (probe: `v:superseded`). Before this branch a person's input never ended a view. *Fix:* never replace a view that is not `kept`.
7. **Second pause of the same stream:** the stream keeps token `a`, the lease has `b`, so `isStreaming(b)` is false and the hold is not renewed. The helper ends at 30 minutes from the FIRST pause (or the lease's deadline), not from this one. *Fix:* renew the kept hold of that window and session on every input.
8. **The 30-minute end is not tested.** Daemon deadline counted from the cap, or ten times longer: 40/40 green. `KEPT_PICTURE_SECONDS` at 300 minutes: green (the test reads the constant). The «ends 30 minutes after the pause» test injects the expiry itself, after a new lease. *Fix:* sweep at 29:59 and 30:00 from the pause, with literal times.
9. **Retain cycle:** `PipelineBox.pipeline` is strong and the pipeline's `onStop` holds the box (`LiveStreams.swift`), so every stream's pipeline and bridge stay in memory. Found by reading, not measured. *Fix:* `weak var`.

**LOW**
10. `adopt` stores the CONNECTION id as `deviceId`, so «+30 min» is shown enabled and always refused (`not-a-person`).
11. The `user-input` early return in `onStreamEvent` is dead code: only `stream` events reach it. Removing it leaves all tests green.
12. `stopAll` empties the acting latch before the view latch holds the token: a frame checked in between reads `stillLeased() == false` and ends the stream. By reading, narrow.
13. This doc never describes A or B, and «S / contained» is wrong: it touches the lease store and both latches (load-bearing). `live-lv1c.md` still says the picture ends at the 2-minute cap; `live-video-input-keeps-picture.changed.md` omits the 30 minutes. No live use is recorded. «Even rounding» is still named under Unverified though it was dropped.

**What the person sees (real code, at the pause and at the cap)**

| Place | Picture | Indicator | Stop |
|---|---|---|---|
| Banner, collapsed | never streamed | pause text, then a 5 s note | pause Stop, until the cap |
| Banner, expanded | gone at the pause (1, 2) | same | same |
| Watch screen (a manual view; the only full screen) | stays, as before this branch, unless 6 | yes | Close |
| Another session, Sessions list | none: leaving the screen stops stream and view | none | none needed |
| Background | stream stops; a view ends `idle` after 2 min | «Reopen» on return | Close |
| Reconnect | stopped `detached`; a fresh phone model adopts nothing | hub entry only | none |

«The watch screen must be open»: the adoption sets the model to `live`, and `WatchPane.tsx` (`shown = view !== null && !covered`) then raises the full-screen modal by itself, also over a banner that was collapsed. Under another sheet it does not show, and the view idles out in 2 minutes. Today nobody reaches this, because of 1 and 2. A modal that opens by itself is also **the owner's decision**.

**Safety.** Holds: every acting op reads only `control.latch` (`main.swift`, `actingToken`); a kept token is never there, and a resume arms a new token. No route from a kept, adopted or re-held token to an acting op was found. Live start stays device-only. `neverCapture` is a list of APPS, checked when a lease or a view opens and not again during a view; no «site» check exists for live video, manual view included, so that part of B has nothing behind it.

**Wire.** No `protocol.d` note needed: no changed field. Helper protocol 5 is still right. An older app ignores the kept view, and stops its own stream at the pause as in 2.

**Gate.** 14 touched TS test files: 242 pass, 0 fail. `swift test`: 321 run, 5 skipped, 0 fail. Typecheck and lint clean. Full suite not run (as briefed).

**Mutations** (all reverted, tree clean): acting ops also read the view latch → red (`testAViewTokenIsNotArmedForEveryActingOp`); no adoption by a new lease → red; no adoption at the cap → red; phone adoption removed → red; helper hold ten times longer in `keepPicture` → red; the deadline mutations of 8 and the dead line of 11 → GREEN.

**Journey test.** It uses the real toolset and lease store, so the states are the daemon's own, but it fakes away `disarm` (1) and the banner's own stream (2): it proves a path the product never takes.

**Executor.** Careful on the encoder evidence and honest about what it could not run. On A and B it tested each side against a fake that agreed with it, and left this doc without the new requirements.

*— claude-opus-5-5, 2026-12-19 (fresh context; same model family as the executor)*

### Round 1 fixes

**The fake first.** `packages/tools/test/support/fake-desktop-helper.ts` is now one honest helper for the tools, daemon and phone suites: two latches, and `disarm` drops the token from both with its stream, as `Control.swift` does. With it, on the reviewed sources, the three existing «picture stays» tests went red. The new suites on those sources: tools 28 of 40 red, journey and RPC 14 of 18, Swift 5 tests (11 assertions), leak test red.

| Finding | Now | Shown red by |
|---|---|---|
| 1 | A pause that keeps a picture only clears the timer. Every end of a re-held stream sends `disarm` (`dropHold`, `desktop.ts`). | `desktop-kept-picture.test.ts`, every end while paused and after the cap: no stream, no hold |
| 2 | The phone sends no `live-stop` at the pause. One attempt goes on through pause, cap, resume and a new lease on the same window (`LiveTarget.was`). View-model: `paused.live?`, and a new kind `kept`. | `desktop-kept-picture-journey.test.ts` (same stream object, one start, no stop) |
| 3 | The state names the picture apart from anybody's view: `kept { viewId, leaseId, … }`. A phone takes it only if it was streaming `leaseId` itself at that moment; the daemon starts it only for its owner. The `WatchPane` adoption is removed: nothing opens by itself. | two phones, in the journey, tools and RPC suites |
| 4 | Lock ends a kept picture (`endKeptPicturesIfLocked`, reason `screen-locked`). | `testALockedScreenEndsOnlyTheKeptPicture`, journey |
| 5 | The session's close ends its views and pictures; the connection owns a kept picture as an opened view. | `desktop-kept-picture-rpc.test.ts` |
| 6 | A kept picture and a person's view live side by side; neither replaces the other. | `testAKeptPictureAndAPersonsViewNeverReplaceEachOther` |
| 7 | Each input counts its own 30 minutes, also under a resumed lease's new token. | `testASecondPauseRenewsTheThirtyMinutes` |
| 8 | Literal times: 29:59 on, 30:00 off, from the pause, in TS and Swift. A lease that ends later does not stretch them. | deadline from the cap, and ×10: red |
| 9 | Confirmed: a stopped stream's pipeline stayed in memory. `PipelineBox.pipeline` is weak. | `testAStoppedStreamLeavesNoPipelineBehind` |
| 10–13 | 10: no «+30 min» on a kept picture. 11: line removed. 12: the hold exists before the acting latch empties (`testNoFrameFindsThePictureWithoutAHolder`). 13: this doc, `live-lv1c.md` and the fragment. | |

**Screen lock, manual view.** Unchanged: the owner approved that it hides and returns at unlock (`feat/desktop-live-view-phone.md`, 5C). A resumed lease's picture also only hides, as before. Only the picture of a stopped model ends.

**Safety.** Every acting op is refused on a kept token, in Swift (`testAKeptTokenActsWithNoOp`) and against the honest fake. No token is in the state.

**Background and reconnect (not changed, now tested).** Background during the pause: stream and hold end at once, and nothing restarts before Resume. After the cap: the stream ends, and the hold ends 2 minutes later unless the phone comes back first. A lost connection ends both at once, and the phone that returns sees nothing kept.

**Mutations, all red.** Deadline from the cap; ×10; silent `dropHold`; silent session close; a phone taking any kept picture; the phone stopping at the pause; no re-pointing of the attempt; collapse at the cap; the picture in a slot of its own (the WebView would remount).

**Choices to confirm.** A new lease on ANOTHER window ends the kept picture. (A turn that ends while paused ended it here; the next entry changes that.) Any of the owner's phones can Stop it.

**Left out.** (a) A never-captured SITE: live video has no site check, for any view; only apps, when it opens. (b) When the Mac ends a kept picture the phone's banner just goes away: saying why needs new words. (c) The final layout of the paused and kept banners: today's is the smallest one, with existing strings. The Mac's menu calls the kept picture «Watched from a phone». (d) A `stream_stop` and a `stream_start` of the same token in one tick can cross in `desktop.ts`; this predates the branch.

**Not verified.** No live use: not on a phone, not with the real helper. The gate drives the models and the latches, not pixels.

*— claude-opus-5-5, 2026-12-19*

### Round 1 fixes, addition: a turn's end is not an end of the picture

The entry above ended the picture when the turn ended while paused. The owner's list (B) does not name a turn's end, and it is the usual case: the model answers and stops. Now a turn that ends while paused (finished, failed or cancelled) is the model giving up, exactly as at the cap: no acting token, nothing to resume, the phone's `kept` view, 30 minutes from the PAUSE (`DesktopLeases.endPause`, `noteGaveUp`). After the cap it already was so. Every real end still disarms.

**Two stops on the phone.** The banner's Stop (`desktop_lease_stop`, or the pause's Stop) ends the model's control and the picture, and the turn goes on: the model is told it was stopped. The composer's and the hub's Stop (`session/cancel`) end the TURN: the model is out, and a picture kept by a pause stays. Closing the session ends both.

**Unchanged.** The next turn's lease on the same window goes on with the same stream; on another window the kept picture ends and the new lease shows its own. A lease that is live (never touched, resumed, or the next turn's) still ends with its turn and takes its picture with it, as before this branch.

**Red on `c0b03851c`.** Tools 11, journey 2, and over the wire 1 test with the real `Agent` and session (finished, failed, cancelled; a close during the pause ends all). Mutations: counted from the turn's end, a person's Stop or the emergency stop treated as giving up, a close that leaves the picture: all red.

**At the merge of `feat/never-capture-origins`.** The kept picture must get the same site check as the live lease and the manual view: a window that moves to a never-captured site ends it at once. Nothing checks it today.

**When the Mac ends a kept picture** the banner still goes away with no reason. Words that already exist in `desktop-view-copy.ts`: `stopped` «Stopped on the computer», `expired` «Time is up», `windowClosed` «The window was closed on the computer», `lostConnection`, `idle`, `ended` «The view ended». None says that a locked screen ended it. The owner chooses; none was wired.

*— claude-opus-5-5, 2026-12-19*

### Round 2, on `67d22f90b` (same reviewer as round 1; diff `bf9165434...67d22f90b`)

**Verdict: REQUEST-CHANGES.** The round 1 findings are fixed, and on a helper that PAUSES the behaviour is right. But no Mac helper pauses yet, so on the owner's Mac the picture still ends at the first touch.

**HIGH**
1. **With today's Mac helper A and B still do not happen.** The whole path needs the probe's `controls.pause` (`desktop-wire.ts`, the offer). The Swift helper reports only `hotkey` and `inputTap` (`Control.swift:33`); no native source on any local branch has the pause. It is S5 of `feat/desktop-person-pause`, blocked on P0 (`TODO.md`). Without it `stopDisposition` answers `stop`: `onHelperEvent` calls `close` → `release` → `disarm`, and the hold the helper has just made is dropped with its stream. Probe, the suite's own rig with the lease store's `pause` option removed: after one touch `streams 0`, `ended [lease-ended]`, state `{ended: "user-input"}`. With it: `streams 1`.
   The fake is honest on tokens, holds, lock and expiry, but every rig turns the pause on, which the real helper does not. **I missed this in round 1.**
   *Smallest fix:* when a person's input STOPS a lease whose picture the helper re-held, record it as a give-up from now and close the lease without `disarm`; the rest of the new path (`kept`, 30 minutes, «Control already ended») already does the job, with no new text. Run the journey on both kinds of helper.

**MEDIUM**
2. **A glance away during the pause loses the picture for good.** `setActive(name === "active")` (`session-screen-controller.ts`, `appState`) is false also for iOS `inactive` (Control Center, a call banner). The phone stops the stream, the daemon drops the hold, and while paused nothing can start it again. Probe: away and straight back → `streams 0`; at the cap nothing is kept. A lost peer during the pause does the same. With a live lease, or after the cap, the same glance recovers. The entry above lists «background» as unchanged, but not that it is final.
   *Smallest fix:* while paused, a stream's end keeps the hold for the 2-minute idle bound, and its owner may start it again on that hold, as after the cap.
3. **A later turn can shorten the picture.** Pause at 0:00, kept, then the next turn uses the same window and ends at 2:00 → picture off (probe). A lease on another window also ends it. Neither is on the owner's list. The executor declares both. **The owner's decision:** accept, or give the picture back until 30 minutes from its pause.

**LOW, for S5.** Emergency stop during the pause ends the picture, but the daemon ignores that event: the phone still offers Resume, and one tap arms the model again (probe: 1 acting token). S5's `kill` answer must close it.

**What the person sees (on a helper that pauses; on today's Mac every «stays» below is «gone at the touch»)**

| Place | Pause | Cap | Turn ends while paused | New turn |
|---|---|---|---|---|
| Banner, expanded | stays, same stream, Stop | stays, `kept`, time left, Stop | same as cap | same window: same stream, ends with that turn (3); other window: ends |
| Banner, collapsed | nothing streamed, pause text | nothing opens by itself | same | a new collapsed banner |
| Watch screen (own view) | untouched | untouched | untouched | untouched |
| Other session, list | stopped, hold dropped | stopped, view ended | same | same |
| Background | gone for good (2) | off; back within 2 min restarts it | same as cap | a new lease meanwhile ends it |
| Reconnect | gone | gone (as a manual view) | gone | a new lease, collapsed |

**After the turn has ended.** The phone that was streaming sees it with a working Stop. A second phone gets the state but shows neither sign nor Stop; it cannot start the stream (`gone`), and its Stop request would be accepted. The TUI shows «A phone is watching Notes · 28:00 left», as for a manual view, and no Stop of its own. Live start stays device-only; a stop is for a device or a token, never a web grant or a pairing key. The Mac's icon follows the hold, not the turn, so it is on for as long as the picture can run; the menu offers «Stop watching», and that or ⌃⌥⎋ ends it.

**Safety.** No acting path found through a kept token: after a turn's end, under a new turn's lease, or under a lease that took the picture over, acting ops read only `control.latch`, and a lease always has its own token. The ends I walked leave no token, hold or stream. Session close ends the lease first, then what it left.

**Never-captured site.** The doc says it is out of scope and what the other branch must add («At the merge of `feat/never-capture-origins`»). Correct.

**Round 1 findings.** 1–9 and 11–13 fixed, checked in the code. 10 fixed by offering no extend. 4 is right for the kept picture only, which matches the approved rule for manual views.

**Gate.** Touched TS areas: 1556 pass, 15 skip, 0 fail. `swift test`: 328 run, 5 skipped, 0 fail. Typecheck and lint clean. Full suite not run. No simulator, no real helper, no screen capture.

**Mutations** (reverted, tree clean). Red: `disarm` at the pause; deadline from the cap; turn end not a give-up; Stop counted as a give-up; no owner check; silent `dropHold`; no `endSession`; a phone taking any kept picture; Swift 300 minutes, no lock end, acting ops reading the view latch, strong `PipelineBox`. **Green:** (a) `viewSessions.add` in `DesktopLiveStart` removed, so the comment «do not own the adopted view → red» in the RPC test is no longer true (the stop by an earlier id covers that test); (b) `picture.held = true` removed in `followLease`: no test takes over a kept picture that had been RESTARTED, where losing that line would leave the hold on the Mac.

**Executor.** Thorough: the fake was rebuilt from the Swift source and the choices left to the owner are named. It did not ask whether the installed helper can pause at all.

*— claude-opus-5-5, 2026-12-19 (same model family as the executor)*

### Round 2 fixes

| Finding | Fix |
|---|---|
| HIGH 1: today's helper has no pause, the touch ended the picture | The person's input is the model giving up, at once (`DesktopLeases.onHelperEvent`): the lease closes with reason `user-input` and NO `disarm`, no Resume is offered, the picture is `kept`, 30 minutes from that input. The phone shows its banner with «Control already ended» and Stop |
| MEDIUM 1: a glance away in the pause was final | `park` (`desktop.ts`): the hold waits as a kept picture with no stream, so 2 minutes at most. The same phone starts it again by the lease's id while paused, by the kept id after. The 30 minutes never restart, and a restart that never connects does not renew the 2 minutes |
| MEDIUM 2: a later turn can shorten the picture | Behaviour kept, see below |
| Green mutations (a), (b) | One test each, red under its mutation |

**Input, and nothing else.** The wire already tells the person's input from the real ends, so no protocol or helper change was needed: `StopReason` in `Control.swift` sends `user-input` only from `tapFired`, and `hotkey`, `menu`, `controls-lost`, `expired`, `window-closed`, `screen-locked` for the others; `STOP_REASONS` in `desktop-leases.ts` reads them. Every other reason, and an unknown one, still disarms.

**An op in flight.** On this helper the op can fail before its `stopped` event says why. Closing the lease there took the picture too. When a phone is watching, `act` now waits for the cause first (`stopCause`, 2 seconds at most) and then closes only its own lease.

**Two streams on one token.** A picture that starts again does so on the hold's own token, and a `stream` event names only the token. A start now waits for that token's `stream_stop` to be answered, so the old stream's end is never read as the new one's. This closes point (d) of «Left out» above.

**MEDIUM 2, as it stays.** While the model works, its picture ends with its turn. So a later turn that takes the same window and FINISHES closes the picture, also before the first 30 minutes are over; if the person touches the Mac during that turn, the picture goes on, with 30 new minutes. A later turn on ANOTHER window ends the kept picture, and the phone sees the new window through its lease, as it always did.

**One source for what the helper can do.** `packages/tools/test/support/mac-helper-facts.json` holds the Mac helper's probe and ops. `HelperFactsTests.swift` compares it with the helper's own code, and `mac-helper.ts` passes it through the product's `offerVerdict`. The kept-picture rig, the daemon's view rig and the fake helper take their default from it; `pausingHelper` is the opt-in. The touch, next-lease, 30-minute, lock and second-phone journeys run on both; `desktop-mac-helper-offer.test.ts` does it through `desktopToolsetOf`. When S5 lands, the Swift test goes red until the file is corrected, and the defaults move with it.

**What the live-video rigs assumed and today's Mac helper does not have**

| Assumed | The real helper | Where |
|---|---|---|
| probe `controls.pause` | never sent | `Control.swift`, `ControlFacts.json` |
| probe `controls.watch` (the browser's pause) | never sent | same |
| ops `pause_show`, `pause_clear`, `watch`, `unwatch` | `bad_request` | `HelperOp` |
| event `pause_answer` (Resume, Stop or the emergency stop on the Mac during a pause) | never sent | `DesktopEvent` |
| `input` on `stopped{user-input}` (which kind of input) | never sent | `DesktopEvent.json` |
| a mouse MOVE is input (the rigs' default touch) | ignored: keys, buttons, wheel and gestures only | `personEventMask` |

Nothing else: `stream`, `view`, the kept hold, the stream's states and reasons, `quality` and `ice` are in the Swift source. The Windows helper has no `stream`, no `view` and no pause: it offers no live video at all. Suites that turn the pause on by hand (`desktop-pause*.test.ts`, `browser-person-pause.test.ts`, the two pause journeys in `packages/daemon/test`) test S5's feature, which no Mac runs today.

**Red on `67d22f90b`.** 54 of the 130 tests the four suites had then (8 came later, from mutations): the journey with today's helper, the wire, the toolset and the product's own wiring. **Mutations, red:** `disarm` at the input; the give-up not recorded; any stop counted as input; no wait for the cause; closing a lease that is not the op's; never parking; 30 minutes from the stop instead of the pause; a failed restart renewing the 2 minutes; no owner check; a closing connection parking; no wait for `stream_stop`; a parked picture surviving the pause's Stop; `not_armed` keeping the banner; the TURN grant dropped in the pause; on the phone, the pause's lease not remembered, not forgotten when refused, no restart per pause; and the review's (a) and (b).

**Left for S5.** The emergency stop during a pause (the review's LOW): the daemon still offers Resume. It cannot happen with today's helper.

**Gate.** Mobile, tools, protocol, daemon, TUI, client, `scripts/test` and the CLI's desktop tests: 17888 pass, 16 skip, 0 fail. Typecheck and lint clean. Swift: the five suites this touches or rests on (facts, latch, protocol, control, streams), 91 tests, 0 fail; no Swift source changed.

**Not verified.** No live use: not on a phone, not with the real helper.

*— claude-opus-5-5, 2026-12-19*

### Review — Round 3 (adversarial, fresh context)

**Scope:** `b296498e9...713e60fe6`. **Verdict: REQUEST-CHANGES, for one MEDIUM that needs the owner's decision.** Round 2's HIGH is closed and I found no other code defect.

**1. The touch, followed through today's native code.** Both sentences in the doc are true, because they are about two different members.

- `reason` says WHO stopped it. `user-input` is sent from one place, the event tap (`tapFired`, `Control.swift:931`). The hotkey, the menu and lost controls send their own words.
- `input`, the KIND of input, is never sent: `DesktopEvent.json` (`Protocol.swift:319-352`) has no such member.
- The daemon decides on `reason` (`onHelperEvent`, `desktop-leases.ts`). Deciding on `input` instead: 45 tests red.

Probe with the real `DesktopControl`, a real key `CGEvent` given to `tapFired` and a fake stream: the helper writes exactly `{"event":"stopped","reason":"user-input","token":"a"}`. At that moment, before any daemon answer, the stream runs (0 stops), the hold is in the view latch and the acting latch is empty. So the helper drops neither by itself. The two exceptions are in `keepPicture` (`Control.swift:693`): no stream running, or no working hotkey. The hotkey instead writes `stream … lease-ended`, then `stopped … hotkey`.

Two things the fix relies on also hold:

- Natively a stopped stream's event is written before the `stream_stop` reply (`LiveStreams.stop` → `pipeline.stop` → `onStop` is synchronous).
- `act` waits for the cause only after `not_armed` or `stopped`, so an ordinary refusal (`covered`, `busy`) is not delayed.

**2. The facts file is pinned, with two limits.** `"pause": true` added to `ControlFacts.json`: `HelperFactsTests` red. A new `HelperOp`: red. `pause` claimed in the JSON only: 31 TS tests red. The limits:

- It covers the probe and the ops, not the event members. `reason` and the ignored mouse move have their own Swift tests; the absent `input` has none.
- No CI workflow and no step of `bun run check` runs the Swift tests. A Swift change is caught only by `bun run desktop:test`.

I found nothing else that the live-video tests assume beyond the helper.

**3. The 2-minute restart: correct while the connection stays up.** Same phone only (owner check off: 8 red), inside the 30 minutes (deadline from the stop: red), one automatic try per pause, nothing left on the Mac afterwards.

**4. Where the rule still fails on a real phone.**

**MEDIUM — leaving the app for a second ends the picture.** On `background` the app closes its own socket (`App.tsx`, `foregroundAction` → `link.suspend()`), and a closed connection ends what it owned (`Connection.close` → `viewClose`). Probe on the journey rig: touched, picture kept, app away, back after 1 second → `kept` undefined, helper idle, no banner. Switching app, locking the phone and losing the network all do this. So «unless the phone comes back first» above holds only for `inactive` (Control Center, a call banner), which is what `active(false)` models. The person can still open the window again by hand as a view. A lost connection is not on the owner's list (B). It is the approved rule for manual views (O6), and the journey test pins it. Rounds 1 and 2 listed it in their tables and I did not raise it as a conflict. **The owner's decision:**

- (a) accept it, and correct that sentence; or
- (b) let the same paired device take the kept picture back within the 2 minutes. The owner of a picture is a random id per connection today, so (b) needs an identity that survives a reconnect.

**Only a live run can prove:**

- ScreenCaptureKit and the sidecar keep sending frames while the token changes latch, with the real tap and the real grants.
- The picture does not blink on the iPhone when the banner changes state.
- The phone does not lock itself while only watching. I found no keep-awake in the app, and a lock is the MEDIUM above.
- Recovery after a real network loss, and the end at a real screen lock.
- The original `failed/encoder` defect, which is still unexplained.

The Mac needs the helper, the daemon and the app all built from this branch: the kept hold is in the Swift code.

**Gate.** `bun run test`: 28940 pass, 28 skip, 0 fail. Typecheck and lint clean. Swift: desktop 330 run, 5 skipped, 0 fail; voice 89 run, 1 skipped, 0 fail; PushCore 60 run, 0 fail. No simulator, no real helper, no screen capture.

**Mutations** (reverted, tree clean). All red: the eight TS ones (decide on `input`; any stop keeps the picture; no owner check; deadline from the stop; no wait for `stream_stop`; a parked picture surviving Stop; round 2's two green ones), the JSON one and the two Swift ones.

**Executor.** Fixed the cause, not the test, and corrected the rigs at their source. The doc overstates one thing, the return from background.

*— claude-opus-5-5, 2026-12-19 (same model family as the executor)*

### Round 3 fixes: leaving the app is not an end

Two commits. The first is a defect of round 2, with its own test: a start that still waited for the token's `stream_stop` when its socket closed left a stream nobody watched. The second is this rule, and it can be dropped alone.

**The rule.** When the socket of the phone that was streaming a HELD picture (the model paused or gave up) closes, the stream stops at once and the hold waits, at most 2 minutes and never past the 30. The same paired device gets the picture back by itself. After that everything ends on both sides.

**No second mechanism.** A closed socket now takes round 2's path for a lost peer (`park`, the idle bound of `DesktopViews`). What changed is who owns the picture: the paired device, not the connection.

- **Identity.** `Connection` passes the device id of its own authenticated principal (`requireDesktopDevice`); no frame carries one. A start is refused (`gone`) for any other device, and before that for a token client or a browser, full or Read-only, which are not device principals.
- **Removed device.** `onDevicesRemoved` (`serve`) ends what that phone was watching, a waiting picture included. A removed device is also refused at the connection.
- **Real ends stay final** while it waits: Stop, the hotkey, the menu, a locked Mac, the session's end.
- **No right comes back.** The start uses the hold's token, which no acting op reads.
- **One stream.** If the phone is back before the daemon sees the old socket close, the new start replaces the old one, and the late close touches nothing.
- **Unchanged.** A view a person opened by hand still ends with its connection (O6). A LIVE lease's picture still stops with the socket; nothing is held, because the model has not stopped.

**The phone.** The banner remembers the picture it was showing (`had`) over a lost link and over the new session handle that every return makes. It asks only after the daemon has said the picture is still there, so its one automatic try is not spent on a dead link. Same place, same states, no new string. A banner the person had closed stays closed. Pull to refresh used to lose a kept picture; the same memory fixes it. The memory is in the app's process: if iOS ends the app, or the person leaves the session's screen, the picture does not come back by itself.

**The Mac's icon.** Its meaning is today's: it follows the HOLD, not the stream. So it stays on for the up to 2 minutes in which nobody is watching, because that phone may still see the window, and «Stop watching» works. The TUI's row does the same.

**Correction.** «Unless the phone comes back first» in the earlier entries was true only for `inactive` (Control Center). It is true for the background now.

**Journey.** `desktop-kept-picture-link-journey.test.ts`, on both helpers: the real client, the real daemon connection, and the phone's whole session screen model with the app-state and link events of `App.tsx`. It found what the model-only journey had missed: a return re-attaches and clears the banner.

**Red.** With the sources of `a7b35d930`: 53 of the five suites' 202 tests. Some of those fail only because a method is new (`setLink`, `deviceRemoved`). The link journey and the wire tests use none of them, and fail on the behaviour: the two returns, the network drop, the socket that closes. **Mutations, all red:** the connection's id as the device; no device check; a browser let through under the phone's id; `close()` ending or never parking the picture; a close read as a Stop that crossed the touch; a removed device keeping its view or its stream; no stop, or no late check, at close; on the phone, asking before the daemon spoke, forgetting at the link or at the re-attach, reopening a closed banner, staying collapsed, no new automatic try, the screen not telling the banner.

**Gate.** Mobile, tools, protocol, daemon, TUI, client, CLI, `scripts/test`: 22103 pass, 19 skip, 0 fail. Typecheck and lint clean. No Swift source or facts file changed, so the Swift tests were not run again.

**Not tested.** The line in `startDaemon` from `onDevicesRemoved` to the toolset is pinned as text, not run. **Not verified.** No live use: not on a phone, not with the real helper.
## 19/12: the frozen encoder and the lost capture connection

Branch `tmp/live-video-enc-fix`, from `713e60fe6`. Size: M · Blast: load-bearing (the helper's live pipeline, the helper process's life). Needs a fresh-context review.

### What was seen, and why

| Failure | Cause | How it is known |
|---|---|---|
| The picture freezes, often one second in, and still looks live | `VideoEncoder` changed `MinAllowedFrameQP` while a frame was still being encoded. VideoToolbox then never returns from the next frame, and that call holds the stream's queue | Encoder alone, 1440x1074: a frame 0, 4 or 12 ms behind the floored keyframe, or the floored keyframe behind a frame, hung at the first try; 33 ms, or no floor change, never did. On a real capture, a frame forced behind that keyframe: 3/3 frozen, one of them on the very first keyframe |
| «Live view failed», log `encoder` (the owner, 18/12) | The process's connection to the capture service was interrupted (4097). It was not the encoder: a missing cause was printed as `encoder` | System log of that minute. **Why that connection kept being interrupted is unknown**: three helper processes in a row showed it, an earlier one did not |

**The lost connection, on purpose.** In a test copy of the helper, and only on its own connection, the XPC handlers were called or the connection invalidated. ScreenCaptureKit says it as `-3805`, within 3 ms, and at the start `startCapture` may then neither return nor throw. So every step needs a deadline.

### What changed

- **The floor** (`Stream.swift`, `setQpFloor`): wait for the frames in flight, then change it. A frame takes about 13 ms and this happens only around a keyframe. Postponing the change instead would have sent the full-size keyframe without its floor.
- **Watchdog** (`startMonitor`): off the stream's queue. An encoder step over 2 s ends the stream as `encoder-stalled`. The capture is stopped off that queue too. The hung session is left alone: its invalidation does not return either. A new stream works beside it in the same process (measured).
- **One clean retry** (`openRetrying`, `captureEnded`): only for a lost connection (4097, 4099, -3805, -3804) or a step with no answer in 4 s, at the start or mid-stream, with fresh content and stream objects. The encoder and the peer go on, so the phone sees at most a short still picture. One per stream.
- **True reasons**: `capture-connection-<code>`, `capture-timeout`, `capture-<code>`, `capture-no-window`, `encoder-unavailable`, `encoder-stalled`; an end with no cause is `unknown`. The phone's message is the existing «Live view failed»; the reason is in both logs.
- **Log**: `encoder-call slow|blocked ms=`, `encoder-scale 0.5->1.0`, `capture-… retry=`, and with `desktop.liveVideo.diagnostics` the counts every 5 s (captured, submitted, encoded, dropped). Numbers and codes only.

### A fresh helper process: only when nothing is armed

The daemon owns the helper (`packages/cli/src/desktop-link.ts`: `start`, `killChild`, `ensureChild`). Killing it ends every lease, view and held picture of every session in the same tick (`announceExit` → `helperExited` in `desktop.ts`), and the sidecar, so the phone's peer as well. Doing it under a running stream would take a right away; arming the token again would give back one that a person may have stopped in the gap, when no kill switch is listening.

So the failed stream ends, and the daemon marks the helper (`replaceStaleHelper`). It is replaced as soon as no lease, pause, one-shot, view or stream is left and no call is in flight (`replaceWhenIdle` asks again in the same tick). The next time somebody opens the view, it runs on a fresh process. **There is no automatic third try**, and collapsing and opening the same lease's picture again still uses the old process.

### Evidence, 19/12, real capture of a test window

| Case | Before | After |
|---|---|---|
| Frame forced behind the floored keyframe | 3/3 frozen (now ended as `encoder-stalled`) | 3/3 live, 195 to 206 frames |
| Connection interrupted once, at the start | ended | live after one retry |
| Interrupted over and over for 250 ms (before: 400 ms) | ended | live after one retry |
| Interrupted once, mid-stream | ended | 2/2 live after one retry |
| Interrupted twice, at the start / mid-stream | not run | ended, `capture-connection-3805` |
| Invalidated, or interrupted for 8 s | ended | ended in about 5 s, `capture-timeout`; the next helper process captures |

Encoder alone with the fix: 350/350. Red first: the encoder test on the old code. Mutations, all red: no wait before the floor; no retry; an endless retry; no watchdog; the capture stopped on the stream's queue; a fixed `capture` detail; a lost capture still heard; a replacement under an open view, under a lease, with a call in flight, without the last question.

**Gate.** Swift 340 tests (5 skipped), three times; `bun run test` 28945 pass, 0 fail; typecheck and lint clean.

### Left, and not verified

- Not on a phone, and not against the owner's real 4097, which could not be made to happen: only its effect could. If the cause is outside our process, a fresh helper may not help either.
- One start in about 310 was refused with `-3801` although the grant was there. It did not come back and the system log says nothing.
- One `arm` answered ok and the `stream_start` right after it said `not_armed` (1 run in 244). Read: `armOutcome`, `ActionLatch.arm`/`lookup`, `tick`, `stopAll`. Every path that drops a token also sends `stopped`, and none was logged. Unexplained.

*— claude-opus-5-5, 2026-12-19*

### Review — Round 4, final (adversarial, fresh context)

**Scope:** `a7b35d930..c863647dd`, that is the reclaim (`5b6e1fc4e`, `05fe65bbc`) and the encoder and capture fixes (`d679422c2`), also together. **Verdict: APPROVE for the code.** No HIGH, no MEDIUM. Three LOWs a person could notice, below. The live run is still owed before «done».

**1. Reclaim: holds.**

- The identity is the socket's own principal (`requireDesktopDevice`, `connection.ts`), never a field of the frame. Another phone gets `gone`; a browser or a token is refused before that.
- Real ends while the phone is away (Stop, hotkey, menu, lock, session end, removed device) are final, and the 30 minutes do not move. Probe: stream lost at minute 29, started again by the same phone, over at minute 30.
- Two sockets of one phone: a late close of the old one does not touch the new stream. A device removed while its start is in flight: `gone`, helper idle.
- **The text-pinned line in `startDaemon` is not a finding.** A real test is not cheap: a removed phone's manual view ends with its socket anyway, so only a KEPT picture tells the line apart. That needs a model turn, an approval and a fake helper that sends `user-input`, which the CLI fixture cannot do. If the line broke, the stream would still end with the socket, and a hold nobody can reclaim would keep the Mac's icon on for 2 minutes at most.

**2. The two changes together: hold.** Probes on the kept-picture rig, with the replacement request recorded:

| Case | Replacement asked | What is left |
|---|---|---|
| kept, capture lost for good | no, the hold counts as armed | the same phone can start again |
| …then nobody for 2 minutes, or the hotkey | yes, once | nothing |
| paused, capture lost, Resume | no, also under the resumed lease; yes at the turn's end | nothing |

No case left an acting token, except the resumed lease's own. The capture retry lives inside the pipeline: token, window id, hold and deadline are the same, and the lease check runs before every frame. It looks up the same window id, so it cannot move to a never-captured app. The never-captured SITE check is still owed at that branch's merge.

**3. Freeze fix: holds.** Probe with the real encoder and synthetic 1440x1074 frames, no capture. Still window (one frame, then 6 s): 125 units, half size to full size, the full-size keyframe out, no stop. 600 frames 1 to 14 ms apart: 600 units, no stop. The watchdog times only a step that is running, so a still window has nothing to time; its clock does not run while the Mac sleeps. It ends the stream off the hung queue, so the phone can start again.

**4. Honest failure: holds.** No `"encoder"` label is left in the helper, the daemon or the app. Every capture error has its own name, and an end with no cause is `unknown`. Way out: Stop or close, then open again.

**LOW**

1. **A loss reported twice in mid-stream spends the retry on its own echo.** At the start the failed capture is forgotten at once (`setCurrent(nil)`, `openCapture`). In mid-stream it stays current until the retry has found the window again (0.3 s and more), so a second `onStopped` from it ends the stream. Probe: two words 4097 → one capture, `retry=true` then `retry=false`, ended. The owner's failure was a LOOP of interruptions, and the loop was measured only at the start. Whether the OS reports one stream twice is not known. *Fix:* forget the attempt in `captureEnded` when the retry is taken, with this test.
2. **After a lasting break under a lease, the first new view fails too.** The replacement is asked at a view's end or a turn's end, not when the lease ends. So touch the Mac or press Stop, open the window by hand before the turn is over: it still runs on the broken helper. Closing that view replaces it, and the next one works (probe). *Fix:* ask also when a lease ends.
3. **«Live» over no picture for some seconds.** The phone says «Live» at the peer's connection, before the first frame. A lost capture used to fail at once; now it takes about 5 s (measured), 16 s at the worst by the timeouts. A different text would be the owner's decision.

**Live checklist, on a real phone** (helper, daemon and app all from this branch)

1. The model works on a window, live view open: the picture becomes sharp after about a second and keeps moving for a few minutes.
2. Touch the Mac: the model stops, the picture does not blink.
3. Go to another app for 10 seconds, then lock the phone for 30: both times the picture returns by itself.
4. Turn Wi-Fi off and on: the same.
5. Stay away over 2 minutes: nothing comes back, the Mac's icon is off.
6. Leave a still window open and do not touch the phone: does it lock itself?
7. Stop, the hotkey and locking the Mac: each ends it at once.
8. If «Live view failed» appears, keep `helper.log`: it now names the cause. The reason behind the owner's 4097 is still unknown.

**Gate.** `bun run test`: 28997 pass, 28 skip, 0 fail. Typecheck and lint clean. Swift: desktop 340 run, 5 skipped, 0 fail; voice 89 run, 1 skipped, 0 fail; PushCore 60 run, 0 fail. No simulator, no real helper, no screen capture.

**Mutations** (reverted, tree clean), all red. TS: any device may reclaim; the socket's id as the device; the device not passed on; a removed device keeping its picture; a replacement ignoring views, or leases; the kept picture closing with its socket; no late check after a close; the phone asking before the daemon spoke. Swift: no wait before the floor; no retry; no watchdog; a lost capture still heard; the capture stopped on the stream's queue.

**Executors.** Both named what they could not prove. The second reproduced the freeze before fixing it.

*— claude-opus-5-5, 2026-12-19 (same model family as the executors)*

### Round 4, LOW 1 fixed

One capture loss counts once: `onStopped` forgets its attempt in the same step (`forget`, `Stream.swift`), at the start too, so an echo cannot spend the retry. A loss of the new capture still ends the stream with its reason. Test `testOneLossReportedTwiceSpendsOneRetry`, red before the fix. Swift: desktop 341 run, 5 skipped, 0 fail; voice 89 run, 1 skipped, 0 fail; lint clean. LOW 2 and 3 are untouched.

*— claude-opus-5-5, 2026-12-19*

## Execution, round 5 (19/12, after the merge of `feat/never-capture-origins`)

### The picture that stays on passes the site check, for its whole life

**Merge.** Main brought `never-capture-origins` and the page gate (`PageGate`, `PageWatch`). The conflicts were the toolset's helper path (`backend.call` became `helper.plain`/`helper.look`), `liveTarget` (now also names the window's `page`) and the views store (`all()` beside `empty`). A picture that outlives its lease now carries a full `PersonViewWindow` (`process`, `browser`), as a view does, so it can be asked about. The helper's facts file moved to protocol 6 with the `page` op (`HelperFactsTests` green).

**What was wrong.** The gate's watch looked at a stream only while its LEASE was live (`liveRecord(...).token === entry.token`). A paused lease has no live record, and a resumed one holds the picture on the hold's token, so for the pause and after a Resume nothing watched the picture, and the watch's own timer stopped for want of anything to watch. At the cap the picture was kept with no timer running. Fix (`desktop.ts`, `watchedPages`): every running stream and every kept view is watched by its own window; `park` and `keepPicture` start the timer too.

**The ways a kept picture is on screen, each with its test** (`packages/tools/test/desktop-kept-picture-site.test.ts`, each on today's Mac helper, which cannot pause, and on one that can; the verdicts are a listed site and a page nobody can name):

| Way | What the person sees | Test | Red before |
|---|---|---|---|
| RUNNING, after the giving up (touch / cap) | the picture is on, the model is out | `running: … ends it, and the phone is told` | pausing helper: kept after 4 s (no timer). Today's helper: the check already held, red only for the words |
| PAUSED, before the cap | pause banner with the picture | `paused: … ends the held picture and nothing is kept at the cap` | red: nothing watched a held stream |
| RESUMED, a new lease took the stream over (hold token) | live banner | `resumed: … ends the picture, the lease goes on` | red: same |
| AWAY, the phone's socket closed, the hold waits up to 2 minutes | nothing | `away: …` and `paused, the phone away` | red: no timer after the adoption |
| RETURN, the same phone asks again | its start is refused (`gone`) and the hold goes at once, not at the next turn | `return: the same phone does not get a listed site back` and `paused, back at a listed site` | red: refused but the hold stayed |
| ANOTHER WINDOW, the model's next lease is elsewhere | the old picture ends; the new window has its own token and its own start check | `another window: …` | green: pinned (it already ended, `followLease`) |
| LOADING (round 13 LOW 1 of never-capture) | the picture ends when the page is still being drawn on two turns in a row | `loading: …` (and `one answer … is not enough`) | red: `check` carried no `loading` |

A page that stays fine changes nothing (`running: a page that stays fine keeps it`; `return: a page that is fine comes back with the same hold`).

**Words on the phone.** The state has a new optional field `pictureEnded` (`never-page` or `page-unknown`, `DesktopLeaseState`; strip schema, so an older phone drops it, no bump). It is set when the SITE ended a picture the model had left on (kept view, held or parked) and cleared when the session's next picture starts. The phone says it in its banner (see the banner entry below).

**Loading.** `PageWatch.check` may answer `loading`; it counts as a miss like a page with no address, so one answer is not enough, two in a row end the picture (`page-unknown`, cause `loading`). A page loading for under two seconds is not touched.

**Mutations (reverted), all red:** watch only the lease's stream (15 tests); no end at a refused start (3); `loading` ignored (2).

*— claude-sonnet-5-5, 2026-12-19*

### The banner of the owner's variant A

Mockup `live-picture-after-pause`, variant A (chosen 19/12; the folder is marked). The picture is one element in one place of the box (head · picture · rest), the same size, through the three moments; only the status line and the buttons change.

- **Logic in a pure module:** `apps/mobile/src/desktop-banner-plan.ts` (`planBanner`: head lines, the status line, the buttons; `liveStatusLabel`, `pauseInputWords`, `siteEndedWords`). `DesktopLeaseBanner.tsx` maps a plan to elements and owns only the look.
- **Moment 2 (paused):** «Paused on the computer — you moved the mouse» / app · title; the status line is the live attempt's («● Live») with «With no answer, control ends in 1:48» on its right; Resume, Stop.
- **Moment 3 (kept):** «tentacle stopped: no answer» (or «Control already ended» when the person's own input ended it) / «The next action asks again»; the status line with «The picture stays on for 27:48 more»; only **Close**. It keeps the testID `desktop-banner-stop` the kept picture's Stop always had.
- **Words:** all through `desktop-view-copy.ts`, English by default, Italian from the mockup («Riprendi», «Ferma», «Chiudi», «tentacle ha smesso: nessuna risposta», «L'immagine resta ancora 27:48», «Senza risposta termino tra 1:48»). The live status lines became codes (`DesktopLiveStatus.code`; the English `text` stays), so they are said in the phone's language too. Meaning is in the glyph and the words, never a colour.
- **A site ended the picture:** «The picture ended: that page is one tentacle never looks at» / «…could not tell which page it was» (`siteNever`, `siteUnknown`), from the daemon's `pictureEnded`. On this phone's kept picture it is a closing note of 5 seconds (as every closing note); in the paused banner it is a line of the head.
- **«Stop» → «Ferma»:** in Italian the word is now the mockup's «Ferma» on the live banner's button and on the paused one. Only this banner uses these keys (`stop`); `agentStop` («Ferma tentacle») already said it. In English it stays «Stop».

**Where the mockup and the app differ, the app's stays:** moment 1 keeps the app's head («Controlling Notes · 9:00 left», no «Main agent · … left») and its controls (quality, «Add n min», the minutes field), so only its Stop word and status words change; the mockup's eye glyph is the app's text glyph («●»); the app's kept banner no longer shows `app · title` (the mockup's second line is «The next action asks again»); the buttons keep the app's pill look. Moment 3 has no «+30 min», as in the mockup.

**Tests.** `desktop-banner-plan.test.ts` (11, both languages, only «Close» in moment 3, no Resume); the journey (`desktop-kept-picture-journey.test.ts`) from the touch to a listed site, on both helpers: the Mac lets go and the phone's banner says why, and the note goes by itself (red by mutation: no site note → 5 red); the layout tests still pin the same WebView at the same size in the three moments.

**Mobile.** Changed: `desktop-banner-plan.ts` (new), `DesktopLeaseBanner.tsx`, `desktop-lease-view.ts` (`inputCode`, `why`, `site`), `desktop-live-attempt.ts` (status `code`), `desktop-view-copy.ts`.

*— claude-sonnet-5-5, 2026-12-19*

### Gate and simulator, round 5

`bun run test` 29205 pass, 29 skip, 0 fail on the final tree (one earlier run had `status-line-request.test.ts` red; it passes alone and on the rerun). Typecheck and lint clean. Swift: no Swift source changed; `HelperFactsTests` run after the facts moved to protocol 6 (green).

**Simulator** (iPhone 17 Pro, 402 pt, iOS 26): flow `51b-desktop-live-box` PASS on the rebuilt app, light and dark (shots in `.tentacle/tmp/live-video-encoder/shots-A/`). That is moment 1 only: the app's own live banner with the new status and the «Stop» word. **Moments 2 and 3 were not seen on a simulator.** A temporary fake helper that touches the Mac after the stream started ended the lease with no kept picture (the fake's stream never connects, so the phone had no picture to keep); I did not chase it. Those two moments are covered by the pure plan tests, the real-component layout tests and the journey, not by pixels. The temporary QA changes were removed.

*— claude-sonnet-5-5, 2026-12-19*

### The simulator's missing kept picture: the fake, not the product (round 5, later the same day)

The first temporary fake answered `stream_start` with a text that is no SDP. The phone's page could not connect, the phone stopped its own stream, and a touch that came later found no picture to keep, so the daemon disarmed: correct behaviour for a picture nobody watches. **Proof:** with a fake that gives the phone a REAL picture (flow 51c's sender) and does at `touch` what the Mac does (the acting token goes, stream and hold stay, `stopped{user-input, input}`), the same path keeps the picture: paused with the picture on, then at the cap «Close» only. No product change was needed.

**Permanent flow `51d-desktop-kept-picture`** (no QA patch; session `DESKTOPKEPT_ID`; helper state `kept`; event `touch`): the model works → touch → paused, picture on (Resume/Stop) → nobody answers, the pause's real 2 minutes (there is no seam for the cap) → kept, only «Close», picture on → Close ends it. Shots light and dark per moment (`_shot`). PASS in 191 s on iPhone 17 Pro (402 pt). Shots: `.tentacle/tmp/live-video-encoder/shots-A/51d-{1-working,2-paused,3-kept}-{light,dark}.png`. Against the mockup: the picture keeps its place and size in the three moments; only the status line and the buttons change. Differences: moment 3 head says «Control already ended» and not «tentacle stopped: no answer» (the daemon's `ended` is not `pause-timeout` at the cap on this path; not chased); the paused headline was cut at 402 pt (one line), now allowed to wrap (not re-shot).

*— claude-sonnet-5-5, 2026-12-19*
## Review, variant A and the site check

**REQUEST-CHANGES**: one MEDIUM, in the banner's layout. The site check holds in every state the product can reach. Scope: `ef437b88c`, `fb2264bf6`, `70a4d22d0`, and the hand-made part of `003ed940d`.

### Findings

**MEDIUM 1. The new status line can squeeze out the time left, and push the buttons away** (`apps/mobile/src/screens/DesktopLeaseBanner.tsx:359-361`). State and countdown now share one row. The state's text does not shrink, the countdown is `flex: 1`, the row does not wrap, and neither text has a `maxFontSizeMultiplier`. A long state takes the whole row: the countdown gets no width and breaks letter by letter, so the row grows very tall above Resume / Stop / Close. Before this commit each had its own line. Computed with Yoga and approximate letter widths (not seen on iOS), inner width 346 pt (402 pt phone) and 264 pt (320 pt):

| State | Text size | Width left for the countdown, 346 / 264 |
|---|---|---|
| «In diretta» | normal | 256 / 174 pt: fine |
| «Visione in diretta non riuscita» | normal | 111 / 29 pt |
| «Nessun percorso diretto · limite del relay raggiunto» | normal | 0 / 0 pt |
| «No direct path · relay limit reached» | normal | 77 / 0 pt |
| «Visione in diretta non riuscita» | about 1.5x | 6 / 0 pt |

Fix: let the row wrap, or the state shrink with a minimum width for the countdown. Add a layout test with the longest state in both languages, on a narrow phone and with large text.

**LOW 1. A stream of a live lease can run with nobody watching its page** (`packages/tools/src/desktop.ts:1954`). Not reachable in the product today, so not blocking; please fix it with the MEDIUM, it is one line.
- Sequence: the start's own check passes → the page begins to load → `helper.look` waits before it sends `stream_start` → the watch counts two `loading` and ends the entry (its `stream_stop` goes out first) → the page is ready and `stream_start` is sent → for a stream that is not held, `runs` asks only whether the lease lives, not whether the entry is still registered → `ok`.
- Reproduced on the rig: 60 s on a listed site, stream on, 0 page questions. In real time, on a restart with the navigation placed right after the check: 2 of 32 runs. With `loading` ignored: 0 of 32, so `ef437b88c` opened this path. With `registered()` asked for every entry: 0 of 32; one log-order test then needs a look (`a stop that lands before the answer`).
- Why unreachable: `decideDesktopAction` over 56 cases gives a browser window a lease only for `observe` under auto-accept, and no `observe` tool arms a token. Held pictures and a person's views already check correctly.
- For the same reason a KEPT picture is never of a browser window today: this whole check is a second lock. The Execution does not say so.

**LOW 2. Words.** «Ferma» in the live banner is read out in English («Stop controlling the window», `DesktopLeaseBanner.tsx:327`), and its head and other controls are English. Refusal notes in moments 2 and 3 are English in an Italian banner (`desktop-lease-view.ts`, `refusalNote`).

**LOW 3. Tests and text.**
- Three mutations stay green: `pictureEnds.set` for a held stream (`desktop.ts:1244`), and either of the two clears alone (`:1890`, `:2185`). No test reads the word in the paused state from the daemon.
- The `pageWatch.start()` in `park` and `keepPicture` (`:2102`, `:2136`) do nothing that a test sees: the timer already runs. The table credits them.
- «A page loading for under two seconds is not touched» is not exact: two answers one second apart are enough, so a little over 1 s can end it.
- `pictureEnds` is not cleared at the session's end (a word kept in memory, no picture).

### The questions

1. **Site check, by state.** Running, paused, resumed, given up, phone away, phone back, another window: watched, or ended (tests, plus my own probes). Helper exit ends everything; a daemon restart keeps nothing (memory only; read). **How long:** a question every 1 s. Listed page: at most 1 s plus the answer (1 turn in the probe). Page check that fails: 2 turns. No answer: 3 turns. Any mix: 4 turns, so about 4 s plus the `stream_stop`. Not bounded by this: a helper that hangs and does not carry out the stop.
2. **Does it come back?** No. By the view's id and by the lease's id: `gone`. +30 min: `no-lease`. A new lease on the same window brings no stream. A person can open a new picture, which passes the start's check.
3. **Privacy.** `pictureEnded` is one of two words, with no address, title or site. It does say that the page was on the list, to every client of the session. Older app: drops the field, the picture ends without the reason. Older daemon: no field, same.
4. **Stop, locked Mac, revoked phone, hotkey, session's end, 30 minutes:** no stream, no hold, nothing kept. Stop, lock and revoke also while paused, and again after the cap. On both helpers, on the honest fake.
5. **Banner.** Logic in the pure plan, words through the copy, glyph and words beside every colour, only «Close» / «Chiudi» in moment 3. Small widths: MEDIUM 1. «Ferma»: LOW 2.
6. **Why the simulator kept nothing.** By the code, a picture is kept only if its stream is registered at the moment of the touch (`desktop.ts:4231-4236`; on the Mac `Control.swift:699`). Probes: touch while the start is still in flight, never connected → kept. Stream already ended, then the touch → nothing kept, and the phone's next start is `gone`. The phone gives up on a connection after 5 s (8 s with a relay), so a fake that never connects loses its stream before a later touch. That fits what the executor saw; I did not run their fake. **So the product can lose the picture there:** if the live view is reconnecting, or the app is away, at the moment of the touch, there is no picture afterwards.
7. **Merge by hand.** `liveTarget`, `sendStreamStop`, `disarm` and the stale-helper path all go through the gate; nothing of either side is lost. The gap it left (a held stream not watched) is what `ef437b88c` closes.

### Gate and mutations

Desktop tests: 1423 pass, 16 skip, 0 fail (86 files). Typecheck and lint clean. Full suite not run again (reported 29205 pass). 15 mutations, reverted, checksum equal: 9 red, 6 green (the five of LOW 3, and the miss count at 4, which the 4-turn limit covers).

**Not verified:** moments 2 and 3 on any screen; the layout on iOS; a real helper, browser or phone. No live use of this round is recorded (AGENTS §10).

### For the owner

- **A slow page now closes the live view a person opened by hand**, not only the kept picture: a browser page still loading at two checks in a row, so from a little over 1 s, ends it, and they must open it again. Safer against the old page staying on screen; more interruptions. The changelog speaks of the kept picture only.
- A touch while the picture is reconnecting leaves no picture (question 6): accept it, or ask for a hold there too.
- Today's Mac helper cannot pause, so on the owner's Mac moment 2 never appears: a touch goes straight to moment 3, «Control already ended».

**The executor** stated openly that moments 2 and 3 were not seen and that the cause was not chased.

*— claude-opus-5-5, 2026-12-19 (fresh context; same model family as the executor)*

## Execution, round 6 (the review of round 5)

1. **MEDIUM 1, the status line.** `statusRow` now wraps (`flexWrap`, label `flexShrink`, detail `flexGrow`/`flexShrink`), and both texts take `maxFontSizeMultiplier`. A long state keeps the time left a line of its own, under it. Test in `desktop-live-layout.test.ts` over Yoga, with a text measure that breaks by letter (`desktop-live-layout-harness.ts`): `relay-limit` in Italian and English, and a short state. Red before (detail 0 to 80 pt wide, 72 to 518 pt tall), green after. **Not seen on iOS**: no simulator run with the longest state at the largest text size (the layout engine is the one React Native uses, the text widths are an approximation).
2. **LOW 1.** `runs` in the live start asks `registered() && (held || the lease's token)`. Rig: `wait.at` holds the N-th answer about the page. Test `a start whose page loads while it waits`, red before (the start answered, a stream stayed on the helper), green after. The test `a stop that lands before the answer` changed its truth: the phone is told `gone` and the log has one `refused` line (it used to log an answer, then a stop, for a stream nobody wanted).
3. **The 6 surviving mutations.** Three now die (tests `the word of a site's end goes when …` ×2 and `paused: … says why`; each red when its line is removed). Two are equivalent: `pageWatch.start()` in `park` and `keepPicture` (the timer was started by the stream's own registration and only stops when nothing is watched, which these two calls cannot change), and the miss count at 4 (the 4-turn limit ends it at the same turn). The sixth, the clear at `liveStart`, is killed by the person's-own-picture test.
4. **Not built, owner's decision.** A page that takes a little over 1 s to load closes the picture (two answers 1 s apart are enough). «No frame while the page is unknown, go on by itself» needs the helper to MUTE a stream (a new op, and a new field in the probe) and the phone to say «waiting for the page»: a protocol change and a screen the mockup does not have. Without a mute the daemon can only stop the stream, which the phone cannot restart by itself. Proposed limit once built: unknown for 10 s (10 turns), listed ends at once.
5. **Not built, not small.** The picture is lost when the person's input falls while the phone is reconnecting: the helper keeps a picture only if the token HAS a stream (`Control.swift`, `keepPicture`: `guard streams.isStreaming`). With the phone away the stream is already stopped, so the helper holds nothing and the daemon has nothing to park. The same rule as «back within 2 minutes» needs the helper to hold at input without a stream (Swift, a protocol fact) or the daemon to keep the stream running while the phone is away (a change of the stream's life). Left.

*— claude-sonnet-5-5, 2026-12-19*

### Round 6, the coordinator's two points on the 51d shots

- The paused head was cut at one line because the first shots predated the wrap; it now wraps (shot at 402 pt, and at the second-largest text size, `extra-extra-extra-large`; the accessibility sizes break the pairing screen of the harness, which is not this task). The pause glyph asks for the text form (`\uFE0E`), so it is drawn in the text colour, not as a coloured emoji. In the paused moment the title takes two lines, so the picture sits one line lower than in the kept moment (a known deviation from «same place»).
- «Control already ended» came from the flow: its `HOLD` reply streams for 120 s and ended the turn before the pause's cap, so the daemon said `turn-end` and the flow tested the wrong path. The flow now holds with `GATED` (released only by the teardown): pause, nobody answers, the real 2 minutes, `pause-timeout` → «tentacle stopped: no answer». The product also says «tentacle has finished» / «tentacle ha finito» when the kept picture's lease ended by `turn-end` (`why: "finished"`; test in `desktop-banner-plan.test.ts`).
- Not seen: the longest Italian status in the simulator (the fake cannot make the relay-limit state, and the phone is in English); it is covered by the Yoga layout test.

*— claude-sonnet-5-5, 2026-12-19*

## Review, round 6 (the delta since `4f3892f7e`)

**APPROVE.** MEDIUM 1 is closed. No new HIGH or MEDIUM; five LOW. Scope: `b307b2948`, `58cb47306`, `4d48f1cf5`, `a7e20e3bf`, `c06366fa5` and the doc commits.

### The points

1. **MEDIUM 1, closed.** The row wraps. My own Yoga model (approximate letter widths) at 354, 314 and 272 pt, normal text and the 1.4 cap, four states in both languages: the time left always has at least a full line's width, never more than 2 lines; the tallest row is about 101 pt. Removing the wrap or the label's shrink turns the test red; removing the text-size cap does not. The shots (normal and large text, English) show the short state «Live» only: title, time left and buttons are whole. The longest state was not seen on iOS.
2. **The start the watch ended (`4d48f1cf5`): right, with a side effect (LOW 1).** Without `registered()` two tests fail.
3. **The survivors.** `pageWatch.start()` in `park` and `keepPicture`: agree, equivalent (called before the view is adopted, with the timer already running). The miss count at 4: **not equivalent**. A page with no name then ends at turn 4, not 2. It is not a hole: two other tests of the suite catch it; I had run only the site file. The other three mutations now die.
4. **«tentacle has finished».** On the rig, `ended` is `turn-end` with a kept picture only when the turn ended during the pause. The cap stays `pause-timeout` and today's Mac touch stays `user-input`, also after the turn ends later. Stop keeps nothing.
5. **Flow 51d.** The turn is held by `GATED` (600 s limit, well past the pause's 2 minutes) and the shots say «tentacle stopped: no answer», so this run took the real path. It cannot pass with the picture lost before moment 3's checks: no kept picture → no `desktop-banner-stop`; a failed or reconnecting one → no WebView (`mount` is only for starting or connected) or no «Live». Two gaps in LOW 2.
6. **The fake.** At `touch` it does what `Control.swift` does for a token with a stream. It differs in: no 30-minute expiry and no end on a locked screen for the hold; a touch with no stream does nothing, where the Mac ends the token (the flow then fails, so nothing is hidden). **It also pauses, and names the input, which today's Mac helper does not.** So 51d proves moment 2 for a helper still to come. On today's Mac a touch goes straight to moment 3 («Control already ended»): the rig covers that, no flow does.

### Findings (none blocks)

- **LOW 1, new: a start that was superseded stops the newer one** (`packages/tools/src/desktop.ts:1957-1961`). Two phones on one lease: the first start's answer is already on the pipe when the second registers → the first is no longer registered → `sendStreamStop` on the token both share → the newest picture stops. Reproduced on the rig for a lease and for a person's view (0 streams left; 1 before this commit). Rare: the helper refuses a superseded start by itself, so only a crossing of a few milliseconds does it, and the phone can start again. Fix: send the stop only if no other entry has that token (tried: the probe is right and the 68 tests of the two files stay green).
- **LOW 2, flow 51d proves less than it could.** It never checks the words of moment 3, so it would pass again on the `turn-end` path, as its first version did. The regex `(Live|In diretta)` also matches «Live view failed» and «Live view busy»; moment 1 checks nothing else. And nothing looks at the picture after the last shot. Check «no answer», and «● Live».
- **LOW 3, the choice of «finished» has no test** (`apps/mobile/src/desktop-lease-view.ts:612-617`): never «finished», and «finished» for every end but the cap, both stay green. The plan test starts after that choice.
- **LOW 4, the word.** `turn-end` is also a turn that was cancelled or failed: «tentacle has finished» is then not quite true.
- **LOW 5, still open from the last round:** «Ferma» is read out in English (`DesktopLeaseBanner.tsx`, «Stop controlling the window»), and refusal notes are English in an Italian banner.

### Gate

Desktop tests and the e2e harness tests: 1740 run in 99 files, 0 fail, 16 skip. Typecheck and lint clean. Full suite not run again (reported 29214 pass). Mutations on this round's code: 6 red, 3 green (text-size cap, and the two of LOW 3); reverted, checksums equal.

**Not verified:** the longest state on iOS; flow 51d (read, with its shots, not run); a real helper or phone. The live use on the owner's devices (AGENTS §10) is still to be recorded before «done».

**Written limits, by the owner's decision:** a slow page closes the view (`feat/live-view-page-wait`, later); a touch during a reconnection loses the picture.

*— claude-opus-5-5, 2026-12-19 (same reviewer as the round before; same model family as the executor)*
