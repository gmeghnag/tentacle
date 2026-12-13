# fix/browser-ask-banner — a pending ask lost or drawn as done after coming back to the app

> **Status:** execution (Implementation APPROVED under the orchestrator's delegation; live use on the owner's iPhone pending)
> **Branch:** `fix/browser-ask-banner`
> **Size:** S–M · **Blast:** cross-module · **Suited:** Opus executes; standard Review in a fresh context
> **Changelog:** `changelog.d/browser-ask-banner.fixed.md`

Type: fix · Size: S–M · Blast: cross-module · Suited: Opus

## Context

*— claude-opus-5-5, 2026-12-13*

**Report (owner, 2026-12-13).** A browser `browser_open` ask (a new domain) was
raised while the app was in the background; the owner opened the app by tapping
the notification. In the session the hand row had shown earlier (owner
screenshots, «Open https://www.messenger.com · Main agent · Review»). After
leaving and coming back the phone showed NO ask card and NO hand banner, the
`browser_open` row had a GREEN (done) dot, and a «Thinking» row followed it. The
daemon still had the ask PENDING (the session's state sidecar lists one pending
`browser_action` for that call; the log has `call_started` and no result; the
model was idle). The owner believed it had been approved.

**Evidence (2026-12-13).**

1. *The ask kind is not the cause.* The phone's sheet, banner and surface rules
   behave identically for a shell ask and a `browser_action` ask (scratch repro
   through `createPermissionSheet` + `askPresented`/`askBanner`; same output for
   both kinds). The push is built with no kind test
   (`packages/daemon/src/push-notifier.ts:305-324`, `:576-578`).
2. *Daemon + client keep the ask across a reconnect, for both a gate ask and a
   mid-execution ask like the browser's* (scratch client test, real
   `SessionHost` + `RemoteClient`, a tool that asks INSIDE `execute` through the
   session broker as `browser.ts:523` does): after a link drop + redial the
   router still holds it; a fresh client (cold start) is re-offered it.
3. *Simulator (iOS 26, Release build, `E2E_HOLD` rig, EDIT ask).* A1 foreground:
   card + «waiting for you». A2 Home for 70 s then back (no relaunch) and A4
   killed → cold start → session: the card comes back, BUT the waiting row is
   followed by **«Thinking»** (frames `A2-after-resume.png`, `A4-cold-start.png`,
   `before-fix-cold.png`). Parked (swipe down): the hand banner shows and
   «Thinking» is still there — Maestro `assertNotVisible "Thinking.*"` FAILED on
   the pre-fix build (`before-fix-parked`). A real `browser_action` ask cannot be
   raised in the e2e rig (no browser there); its mid-execution shape is covered by
   point 2.
4. *The ask and the live stream are lost on the notification path* (client
   test, red on the pre-fix code): `RemoteClient.isAttached` returns `false` for a
   LIVE session a screen attached (`remote-client.ts:2921`: `entry.attach ===
   undefined`, and every screen attaches through `attachSession`, which sets
   `attach` for ever, `remote-client.ts:1752`; `remote-session.ts:938`). The
   notification answer path (`apps/mobile/src/notification-answer.ts:206-241`)
   therefore attaches over the screen's session and then DETACHES it: the router
   withdraws its ask (`sessionClosed`) and the screen stops receiving updates.
   Shown: after that sequence `liveSessionIds()` is `[]` and the prompt was
   withdrawn — exactly "no card, no banner, frozen view", whatever the answer did.

**Root causes.**

- **R1 (done dot + «Thinking»).** A snapshot draws every call in the history as
  finished: `historyRows` sets `status: "ok"` on each assistant call
  (`apps/mobile/src/transcript-history.ts:210`, "the call already ran"), so a call
  in flight at the cut (its result not yet in the history) is green; a settled row
  never moves again (`nextToolStatus`, `transcript.ts:265`), and `isThinking`
  reads "last tool finished" as thinking (`tool-steps.ts:183-204`) — even with an
  ask pending for that very call.
- **R2 (ask + stream lost).** `isAttached` excludes the screens' sessions (point
  4), breaking mobile-notifications F19 ("never attach over, or detach, the
  screen's session").

Which exact path the owner's phone took is not recorded on the phone side
(no app log reached us); R2 is the only reproduced mechanism that loses the card,
the banner AND the live updates together, and R1 explains the green dot and
«Thinking» on every re-attach.

## Implementation

*— claude-opus-5-5, 2026-12-13*

**APPROVED** (orchestrator delegation, 2026-12-13). No AGENTS §7 trust rule is
weakened: no broker, protocol, persistence or pod path changes.

### Load-bearing assumption

A call with no result in a snapshot's history is in flight: the daemon closes a
turn cut short with a result for every call before a client can read it (a
reloaded turn is closed honestly; a cancelled call gets a synthetic result,
`packages/agent/src/agent.ts:3134-3147`), so "no result" means "not run yet / still
running", never "ran". Verified by the e2e flow 10 history (the waiting call has
no result) and the owner's log (`call_started`, no result).

### Preconditions

- The replay after the cut re-sends a `tool_phase` for a call that reaches it
  (`agent.ts:3307`, `:3457`), and `nextToolStatus` moves an unsettled row
  (`transcript.ts:264-269`).
- `stepLayout` already receives the asked call (`askedCallId`,
  `tool-steps.ts:284-293`, fed by `session-store.ts:223-229`).
- The notification path attaches/detaches only when `isAttached` is false
  (`notification-answer.ts:206-241`).

### Design

- **D1** `historyRows`: a call whose result is not in the history is `queued`
  (unsettled, a hollow dot), not `ok`; its result, when present, sets the status
  as before.
- **D2** `isThinking`: false while an ask is pending for a call (`askedCallId`
  set) — a turn blocked on the person is never «Thinking».
- **D3** `isAttached`: `everLive && !closing` — a screen's `attachSession` entry
  counts as attached, so the notification path neither attaches over it nor
  detaches it.

### Files

`packages/client/src/remote-client.ts` (D3) · `apps/mobile/src/transcript-history.ts`
(D1) · `apps/mobile/src/tool-steps.ts` (D2) · tests below ·
`apps/mobile/e2e/flows/10-background-ask.yaml` · changelog fragment.

### Failure modes

- A truncated old history with an unanswered call in an IDLE session: the row
  shows a hollow `queued` dot instead of a false green one — honest, no
  «Thinking» (the turn is not running).
- The notification path now finds a screen's session attached: it answers on
  that live entry and does not detach it (F19 as designed); a session no screen
  shows is still attached and detached by the path itself.
- An ask with no call id (`pending`): D2 does not apply (no `askedCallId`); the
  layout is unchanged for it.

### Tests

- `apps/mobile/test/transcript.test.ts` «a call still in flight at the snapshot…»
  (D1; red before: `Received: "ok"`).
- `apps/mobile/test/tool-steps.test.ts` «no «Thinking» while the turn waits on an
  ask» (D2; red before).
- `packages/client/test/remote-client-answer.test.ts` «a SCREEN's session is
  attached» (D3; red before: `isAttached` false, `liveSessionIds` `[]`).
- e2e `10-background-ask`: after the cold re-open, park the ask → `ask-banner`
  visible and no «Thinking» (red on the pre-fix build, Context point 3).

## Execution

*— claude-opus-5-5, 2026-12-13*

- Red first: the three unit/client tests failed on the pre-fix code (3 mobile
  fails, 2 client fails), then green after D1–D3 (172 pass in the three files).
- e2e step first written as `assertNotVisible id: thinking-footer` — VACUOUS (the
  «Thinking» here is the group's slot, and the sheet hides the transcript from
  Maestro): replaced by park → `ask-banner` → `assertNotVisible text
  "Thinking.*"`, shown FAILING on the pre-fix build before the fix.
- Simulator: 0FA4B51F was held by another chain's gate, so a free iOS 26
  simulator was used (same build path and xcconfig).
- Owner UI decision (binding, 2026-12-13): while a turn waits on an ask NOTHING
  replaces «Thinking» — no new row; only the hand banner and the existing
  «waiting for you» beside the tool row. D2 matches: it only turns «Thinking»
  off (`tool-steps.ts` `isThinking`), it adds no row.
- `tools/mockup-kit/generated/kit-data.json` regenerated (`bun run mockup-kit`):
  only the source hash of `tool-steps.ts` changed (the drift test pins it).
- e2e (fixed Release build, free iOS 26 simulator): `10-background-ask` pass
  (the new park → `ask-banner` → no «Thinking» step included), `08-permission`
  pass.
- Gate results (`bun run check`, 2026-12-13): typecheck clean; lint
  `Checked 3658 files`, 0 errors / 0 warnings; tests **27334 pass · 24 skip ·
  0 fail** (27358 across 1929 files). The skips all come from the opt-in-guarded
  files (`TENTACLE_K8S_SERVER` / `TENTACLE_DOCKER_TESTS` / `TENTACLE_SLOW_TESTS` /
  `TENTACLE_DESKTOP_HELPER`); no unconditional skip exists.

Live use on the owner's iPhone: pending (a waiting browser ask, leave, come back
from the notification, and from the notification's Allow).

## Review

*— claude-opus-5-5, 2026-12-13* (fresh context; SAME model as the executor — shared blind spots possible)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

**Gate:** `bun run test` 27334 pass · 24 skip (opt-in) · 0 fail (27358 / 1929 files);
typecheck clean; lint 3658 files, 0 issues. Touched files: 172 pass. e2e
`10-background-ask` on 0B43D716 (this branch): `GATE PASS — 1 passed, 0 failed`
(run 1797130274279). The red e2e run on the pre-fix build is the executor's
(Execution); not re-run here (no checkout of main allowed in this worktree).

**Mutations (each reverted, `git status` clean after):** D3 restore `&& entry.attach
=== undefined` → 2 fails; D1 `status: "ok"` → 2 fails; D2 drop the `askedCallId`
check → 1 fail.

**Premises:** `isAttached` excluded `attach` entries (main `remote-client.ts:2921`) TRUE;
`attachSession` sets `entry.attach` (`:1752`) TRUE; the notification path's only
`isAttached` caller is `notification-answer.ts:206` TRUE; `askedCallId` = the
`asking` sheet's callId, also while parked (`session-store.ts:303`,
`permission-sheet.ts:880`) TRUE; a cancelled call gets a synthetic result
(`agent.ts:3136-3147`) TRUE.

**Attacks tried:** (1) other `isAttached`/`attach` readers — `recover`/`openOn`
key on `everLive` first, `liveSessionIds` already used `everLive && !closing`;
the `entry.attach` exclusion has no stated reason in `docs/feat/mobile-notifications.md`
— nothing found. (2) Owner UI decision — D2 only nulls `tail`; no row added; the
group slot's `"thinking"` phase can't be reached for the asked call (`solo`), and
D1 makes later unrun calls `queued` (phase `"tool"`) — holds. (3) A `queued`
history row in an idle session — `isLiveStatus` is gated on `running`/`turnStart`,
`liveRow` on `running`: no spinner, hollow dot only — holds. (4) Privacy scan of
the diff (IPs, paths, names) — clean. (5) Single broker / protocol / persistence —
untouched.

**Note (low):** `packages/tui/src/resume.ts:146` keeps the same "the call already
ran" `ok`; harmless there (laptop loads close cut turns), not in scope.

**Executor:** followed red-first, caught and replaced its own vacuous e2e step,
honest about the substitute simulator. Live use on the owner's iPhone still pending.
