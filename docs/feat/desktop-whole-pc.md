# feat/desktop-whole-pc — at the Mac, one consent for the whole PC; away, per-app grants

> **Status:** implementation (APPROVED)
> **Branch:** `feat/desktop-whole-pc`
> **Type:** feat · **Size:** L (TODO said M; re-sized: core rule + tools store + Mac helper op + daemon turn origin + ask option + TUI/phone display) · **Blast:** load-bearing (the desktop lease/grant rules, `decideDesktopAction` order, the auto-accept lend) · **Suited:** Opus plan + exec, mandatory fresh-context review
> **Changelog:** `changelog.d/desktop-whole-pc.added.md`
> **Merge order:** after `fix/desktop-browser-routing` and `feat/turn-taint` are on `main` (rebase onto both; the whole-PC lend goes through turn-taint's check).

## Context

*— claude-opus-5-5, 2026-12-17*

**Owner decision** (`docs/eval/realtime-desktop.md:542-546`, Q7 «Sì, due modalità», 2026-12-16):
- **The person is at the Mac:** whole-PC access with ONE consent for a duration, given at the Mac or on the phone. No per-app asks. These stay: neverCapture apps (never touched), the risk countdown (Q3), the pause on the person's input (Q2), the indicator and the kill switches.
- **Remote or unattended** (phone-driven while away, schedules, wake-ups): per-app grants as today.
- The planner defines "at the Mac" and when the mode drops back to per-app.

**Owner decisions this must respect** (`docs/eval/desktop-browser.md` §7.4, 2026-12-17):
- **Q1 «sì»:** browser windows are view-only for desktop in EVERY mode, whole-PC included. Page actions go through the browser tools. Safari, or Chrome without the extension → a hard ask every time, never lent.
- **Q2 «sì»:** desktop on + extension installed → the browser tools are on too (built by `fix/desktop-browser-routing`).
- **Q3 «sì, per ora» (PROVISIONAL):** after a web read in the same turn, risky actions get a full confirm instead of the countdown, whole-PC included. The escalation set lives in ONE tunable place: turn-taint's module, never a second list here.
- The terminal exception (`desktop-browser.md:241`, a gap of Q7 as decided) holds in whole-PC mode: a terminal or an IDE is asked every time.
- Q4/Q5 are separate slices; nothing here assumes them.

**What exists today** (verified):
- Under auto-accept, desktop lends per APP: the first contact with an app asks once (`remember: "app"`), then the app is lent for the session (`packages/core/src/desktop-lease.ts:262-267,406-418`). The grants live in memory only (`:146-158`).
- A lend needs the session's live auto-accept AND a turn a person's connection started (`packages/daemon/src/hosted-session.ts:5245-5253`). Wakes, sub-agents and refused prompts never lend (`:5246-5250`); external callers and browsers never start an "own" turn (`packages/daemon/src/connection.ts:1992-1995`).
- Nothing records WHERE an own turn came from. A phone (device principal) and the TUI on the Mac (token principal, loopback) both count as "own" (`connection.ts:284-294,1992-1995`).
- The daemon already knows a plain-route peer is on this computer (`packages/daemon/src/ws-server.ts:482`, `ws.data.local`), but uses it only to name auto-accept flips (`:499`).
- The Mac helper already reads the screen-lock flag (`native/desktop-mac/Sources/TentacleDesktop/Probe.swift:60-71`) and refuses ops on a locked screen (`:154-156`). It reads no idle time. Its event tap reacts only while something is armed (`Control.swift:262`), so the person-pause tap cannot by itself tell whether someone is at the Mac between actions.

**Repro** (the capability is missing; static probe, 2026-12-17): `rg -n "wholePc|whole_pc|presence" packages/core/src packages/tools/src packages/daemon/src` → no match. Every app still asks its own first contact under auto-accept (`desktop-lease.ts:409-418`). The executor re-runs this on current `main` before any edit.

## Implementation

*— claude-opus-5-5, 2026-12-17*

**APPROVED** (orchestrator, under the owner's delegation; no choice below weakens an AGENTS §7 trust rule: every rule only narrows who gets the wider lend).

#### Orchestrator decisions

- **D1 Whole-PC is a wider auto-accept lend, not a new auto switch.** It applies only when the session's auto-accept lends at all (`desktopAuto`, `hosted-session.ts:5245`). With auto-accept off, desktop asks per window exactly as today. *Why:* the countdown (Q3), the pause and every "stays" rule are defined on the auto lend; reusing it means they apply unchanged.
- **D2 Whole-PC ≡ "every app is granted", minus the exclusions.** The rule adds ONE term to `lent` and no new branch: `lent = auto && (isGrantedApp(app) || wholePcCovers(action, ctx))`. So every rule that sees `lent` (risk countdown, taint escalation, password field, hard chords, terminals, neverCapture) treats a whole-PC action EXACTLY like an action on an app the person granted. This is the property the tests pin.
- **D3 What whole-PC never covers** (`wholePcCovers` is false):
  - a browser window (`window.browser`), or a `launch`/`close` of an app `isBrowserApp` names (`packages/tools/src/desktop-wire.ts:817`) → whatever `desktop-browser-routing` decides (refuse with the extension, hard ask without), never lent;
  - a terminal or an IDE (`window.terminal`, `action.terminal`) → rule 5b / rule 3 hard ask, every time (`desktop-lease.ts:288-298,347-357`);
  - a neverCapture window → rule 1 refuses before any lend (`:255-261`).
  The whole-screen capture (rule 2) and the clipboard READ keep their once-per-session asks. They are disclosures, not apps, and the clipboard may hold a password.
- **D4 Presence ("at the Mac")** is decided per action, fail-closed. It needs ALL of:
  1. **Local origin:** the running turn was started by a client on this computer: a plain-route token peer that is loopback (`ws-server.ts:482`), or the in-process worker (`packages/cli/src/worker.ts:550`). A turn started by a device (the phone, also through the relay), a web grant, an external caller, a wake, a schedule or a sub-agent is NOT local.
  2. **Screen unlocked** and on console (the helper's `sessionFacts`, `Probe.swift:66-71`).
  3. **Recent hardware input:** the Mac's last HID input (keys, pointer, clicks) is at most `PRESENCE_IDLE_MS` = 15 min ago. Read by a new helper op from `CGEventSourceSecondsSinceLastEventType(.hidSystemState, kCGAnyInputEventType)`, which needs no TCC grant. The helper's own synthetic events must NOT count: verified first on the second test Mac (Execution step 0); if they do count, the helper excludes them with person-pause's synthetic-event stamping.
- **D5 When it drops back to per-app.**
  - *Suspends* (the consent stays, the next action uses per-app grants; it comes back by itself within the duration): idle > 15 min; a turn that is not local (the phone drives, a schedule, a wake).
  - *Ends* (the next whole-PC needs a new consent): the duration runs out; the screen locks; the kill switch (⌃⌥⎋ or the indicator); a person's «Ferma» or the pause's 2-min timeout; auto-accept switched off (its epoch moves, `desktop.ts:674-681`); the daemon restarts (memory only).
- **D6 The consent** is one more option on the existing desktop ask (generic ask, `packages/core/src/ask-choices.ts:132-154`): «Tutto il PC per [30] min», with the minutes field (choices 15/30/60/120, default 30, clamped to `LEASE_CAP_MINUTES` = 240, `desktop-lease.ts:38`). It is offered only when presence holds for this turn AND the ask is an app first contact (`remember: "app"`). The ask is raised through the ONE broker, so the Mac's TUI and the phone both see it (Q7 «given at the Mac or on the phone»). The option is never quick and never voice-approvable (it widens scope). The approval records `{expiresAt, by}` per session in the lease store, in memory, never persisted, never on the wire as an input.
- **D7 Visible state.** The session's `desktopLease` view (`packages/protocol/src/session.ts:1816`) gains an optional `wholePc: {expiresAt, suspended?: "idle"|"remote"}`. It is a display-only, strip-schema field, so an older client simply does not show it: no `PROTOCOL_VERSION` bump, no `protocol.d` note. The TUI chip and the phone show «Tutto il PC · 23 min». The existing stop (`connection.ts:830-866`, owner clients only) ends it. The helper's indicator keeps showing armed state as today; no helper UI change in this slice.
- **D8 Windows: not in this slice.** The Windows helper gets no presence op, so presence is always false there and Windows keeps per-app grants (fail closed). A mirror is a follow-up.
- **D9 Mockups** (≥2 variants each, Italian, colour-blind safe: shape and text carry meaning, never colour alone): the consent ask on the Mac (TUI) and on the phone, in `.tentacle/mockups/desktop-whole-pc/`, per `docs/MOCKUP-BRIEF.md`. The owner picks before merge; the wording of D6 follows the pick.

### Load-bearing assumption

**A whole-PC action reaches exactly the same downstream rules as an action on a granted app, and never a browser or terminal lend.** True by construction if the only change in `decideDesktopAction` is the extra `||` term in `lent` (`desktop-lease.ts:267`), because every later rule reads `lent` and the browser/terminal/neverCapture rules come before or ignore it (`:255-261,336-357`). Proven by a table test (Tests T1) before anything else is built. If `desktop-browser-routing` or `turn-taint` restructure `lent` on rebase, STOP and re-derive this before writing code.

### Preconditions

- One broker; the consent is an ordinary ask through it (AGENTS §7 single broker; `packages/tools/src/desktop.ts:1342-1394`).
- Own turns are decided by the daemon, never by a frame: `ownerTurns` is set only where a turn is accepted (`hosted-session.ts:4479,4592,4618`) and cleared at turn end (`:5275`).
- Sub-agents never get desktop tools (`packages/tools/src/desktop.ts:140`, the sub-agent filter) and have no turn id, so they never lend (`hosted-session.ts:5250`). Pod daemons (`packages/cli/src/serve.ts:1896`, `pod-resident.ts:313`) have no Mac helper and are never local. External callers are marked by `external/session-driver.ts:51` and never start own turns (`connection.ts:1992-1995`).
- A person's stop already voids the lend for the turn (`packages/tools/src/desktop-leases.ts:352`, `desktop.ts:667-673`).
- **turn-taint (not yet on `main`):** this plan relies on its contract as stated in `docs/eval/desktop-browser.md:243-252`: in a tainted turn, risky classes get a full confirm and terminal, IDE, `desktop_launch`, clipboard write and Finder file-moving chords get a hard ask, even when lent. Because whole-PC only feeds `lent` (D2), it inherits that check. If turn-taint as merged applies its escalation anywhere other than after `lent` is computed, the executor STOPS and amends this plan.
- **desktop-risk-gate (not built):** the countdown will act on lent actions; D2 means it covers whole-PC without a change here.

### Design

1. **core** `desktop-lease.ts`: `DesktopContext` gains `wholePc?: true` (set only when the consent is live AND presence holds). `lent` adds `|| (ctx.wholePc === true && !window?.browser && !action.terminal && !window?.terminal && !(action.browserApp))`. `DesktopAction` gains `browserApp?: true` for `launch`/`close` (the tool sets it with `isBrowserApp`, as it already sets `terminal`). A new pure `desktop-presence.ts`: `presence({local, locked, onConsole, hidIdleMs, now}) → {present} | {present:false, why:"remote"|"idle"|"locked"}` and `wholePcState(consent, presence, now) → "live"|"suspended:idle"|"suspended:remote"|"ended:<reason>"`, with `PRESENCE_IDLE_MS` and the minute choices as constants in ONE place.
2. **core** `ask-choices.ts`: a `desktopWholePc?: true` request flag → the extra option `DESKTOP_WHOLE_PC_OPTION` (`role: "allow"`, field = minutes, `choice: "whole_pc"`, never `quick`). `desktopAskRequest` sets the flag when told to.
3. **Mac helper**: a read-only `presence` op → `{onConsole, screenLocked, hidIdleMs}`. Bumps the helper protocol pin per `docs/fix/desktop-helper-protocol-pin.md`. A helper without the op → presence false.
4. **daemon** `connection.ts` + `ws-server.ts` + `worker.ts`: `ConnectionOptions.local?: true`, set from `ws.data.local` on the plain route and by the in-process worker. Never by the device route, the relay, `device-accept.ts` or the session driver. `own` stays as is. `HostedSession` records `localTurns` beside `ownerTurns` (same three accept points, same clear) and answers `desktopLocal(turnId)` like `desktopAuto`. Threaded through the same seam as `desktopAuto` (`session-host.ts:2330,2710`, `serve.ts:389`, `worker.ts:167`, `wiring.ts:841,1679`).
5. **tools** `desktop-leases.ts`: per-session `wholePc {expiresAt, by}`. It is ended by `forgetGrants` (auto-off), the kill switch and person stops (the same `PERSON_STOPS` path as `dropApp`), pause timeout, lock, and expiry. `desktop.ts` `decided()` (`:665-694`): when `auto` and a live consent exist, read presence (helper op, cached ≤1 s per session) and `local`, then set `ctx.wholePc`. The gate records the consent on `answer.choice === "whole_pc"` (beside `:1380-1393`). The view feeds D7.
6. **protocol/client/tui/mobile**: the `wholePc` field on the lease view (session.ts) and its display. Mobile renders it from the same view model as the lease chip (`apps/mobile/src/desktop-lease-view.ts`).

### Files

Dependency order: `packages/protocol/src/session.ts` (view field) → `packages/core/src/desktop-presence.ts` (new), `desktop-lease.ts`, `ask-choices.ts`, `permission.ts` (flag + choice) → `native/desktop-mac/Sources/TentacleDesktop/{Probe,Protocol,main}.swift` (+ tests) → `packages/tools/src/desktop-wire.ts` (op), `desktop-leases.ts`, `desktop.ts` → `packages/daemon/src/connection.ts`, `ws-server.ts`, `hosted-session.ts`, `session-host.ts` → `packages/cli/src/{worker,serve,wiring}.ts` → `packages/tui/src/permission-ui.ts` + lease chip → `apps/mobile/src/{desktop-lease-view,permission-sheet}.ts` → `changelog.d/desktop-whole-pc.added.md`.

### Failure modes

- **Helper without `presence` / op error / timeout** → not present → per-app. Never a lend on unknown.
- **A loopback peer that is really remote** (an SSH tunnel to a `connect` client) → counts as local. Accepted: clause 3 still needs recent HARDWARE input at the Mac, so an empty Mac stays per-app. Noted in Review.
- **The phone answers the consent while the person is away** → the option is only OFFERED when presence holds at ask time, and it is re-checked at every action, so a remote turn never uses it.
- **Lock / idle mid-batch** (`desktop_do`): presence is read per decision. A suspended state makes the next step ask per-app. A lock makes the helper refuse anyway (`Probe.swift:154-156`).
- **Clock skew / backwards clock** → the consent is treated like a lease (`desktop-lease.ts:240-244`): `now < grantedAt` ends it.
- **Auto-accept off→on with no action in between** → the epoch moved, so the consent is gone (`desktop.ts:674-681`).
- **Two sessions** → the consent is per session; the helper's single-armed rule (`Control.swift:141-196`) is unchanged.
- **Version skew:** an older phone or TUI renders the generic option from the daemon's options (generic ask) and ignores the view field. An older helper → no op → per-app. No silent widening anywhere.
- **Taint arrives mid-turn** → turn-taint's escalation applies on the next decision (D2); the consent is not ended.

### Tests

All red before green (§9); non-vacuity by mutation noted per test.
- **T1 core table (load-bearing):** for every op × window kind (plain, browser, terminal, neverCapture, password field, hard chord), `decide(wholePc)` equals `decide(grants.apps=[app])` for plain apps, and equals `decide(no grants)` for browser, terminal, `browserApp` launch and neverCapture. Mutation: drop the browser exclusion → the browser rows fail.
- **T2 presence pure:** each clause false → not present, with the right `why`; idle boundary at exactly 15 min; `wholePcState` for every end and suspend reason.
- **T3 daemon origin:** a turn from a device principal, a web grant, an external driver, a wake and a non-loopback token → `desktopLocal` false; a loopback token and the worker → true; cleared at turn end. Mutation: set `local` on the device route → fails.
- **T4 tools:** the consent recorded only on `choice: "whole_pc"`; ended by kill, «Ferma», pause timeout, auto-off, expiry, lock; suspended on idle and on a remote turn, then back.
- **T5 ask:** the option is offered only with presence + an app first contact; never `quick`.
- **T6 Swift** `ProtocolTests`: the `presence` op shape; a locked session → `screenLocked: true`.
- **Journey J1** (real daemon, TUI fake as a loopback token client, phone fake as a device, fake helper; `packages/daemon/test/desktop-pause-journey.test.ts` pattern): the TUI's turn asks the first app → the person picks «Tutto il PC 30 min» → an action on a second app runs with no ask; a Chrome window action is still not lent; Terminal still asks; then a phone-started turn in the same session asks per-app for a new app. Crosses: single broker, auto-accept, forward-compat (generic option), routing.
- **Journey J2 (taint):** a local whole-PC turn reads a web page (`browser_read`) and then `desktop_launch`es an app → hard ask naming the source. Red until rebased on turn-taint.

## Execution

*(empty — the executor fills this)*

Step 0 (before code): on the **second test Mac only**, never the owner's main Mac, measure whether the helper's own posted events reset `hidSystemState` idle (one throwaway script in `.tentacle/tmp/desktop-whole-pc/`). Paste the output here. Live use: J1 by hand on the second test Mac, in a sandbox folder and new windows only.

## Review

### Round 1

**Verdict: REQUEST-CHANGES.** The core rule is sound, but only Design 1, 2 and 4 (in part) are built: no user can reach the feature.

**Findings**

1. **HIGH: the feature is inert.** Nothing in `packages/tools/src` sets `DesktopContext.wholePc` or `browserApp`, passes `offerWholePc`, reads `desktopLocal`, or handles `choice: "whole_pc"`. The gate still calls `desktopAskRequest(askable, action, payload)` (`packages/tools/src/desktop.ts:1352`) and reads only `"lease"` (`:1387`). Also missing: the helper's `presence` op, the consent store and its ends, the protocol view, the `serve`/`wiring` thread, the TUI and phone display, T4, T6, J1, J2, the changelog fragment. Scenario: a person at the Mac with auto-accept on still gets one ask per app, exactly as on `main`.
2. **HIGH: the merge-order precondition is not met.** Neither `fix/desktop-browser-routing` nor `feat/turn-taint` is on `main` (both unchecked in `TODO.md:72-73`, no doc, no branch). Until they land, D3's browser rule and J2 cannot hold: a browser's first contact still carries `remember: "app"` (`packages/core/src/desktop-lease.ts`, rule 5). Scenario once finding 1 is wired: the ask for Chrome also offers «whole computer», and approving it records Chrome as a granted app (`desktop.ts:1377`), so Chrome is lent for the session, against owner Q1.
3. **MEDIUM: a phone steer keeps a turn local.** `localTurns` is written only when a turn is accepted. `Connection.enqueue` passes no origin except a browser's grant (`packages/daemon/src/connection.ts:1359`). Scenario, once wired: the person starts a turn at the Mac with the consent live, leaves, and steers it from the phone. For up to 15 min it still runs as «at the Mac», although D5 says phone-driven suspends. A steer from a non-local client should drop the turn's local mark. Only the reverse case is tested. (Traced in source, not executed.)
4. **MEDIUM: the security half of the plain route is untested.** Mutating `local: ws.data.local === true` to `local: true` (`packages/daemon/src/ws-server.ts:506`) leaves every new test green. Scenario: a regression there makes a token client on the LAN «at this computer» and nothing fails. T3 asks for the non-loopback token; it is covered only at `Connection` level.
5. **MEDIUM: no client can show the option, and the plan says they can.** «An older phone or TUI renders the generic option» is FALSE. `toPermissionRequest` drops it (`packages/client/src/permission-router.ts`, the `desktop_action` part), and both surfaces list fixed rows (`packages/tui/src/permission-ui.ts`, `buildPermissionChoices`; `apps/mobile/src/ask-card.ts:228-240`). Fix the plan text and build both surfaces.
6. **MEDIUM: Execution is empty.** Step 0 (do the helper's own events reset the HID idle time?) has no recorded result; `idle.swift` exists in scratch with no output. D4.3 depends on it. If synthetic events count, the agent's own clicks keep «present» true forever. No D9 mockup or owner pick is recorded either.

**Gate.** Lint and typecheck clean. Touched tests plus `packages/client/test` and `desktop-lease`: 1319 pass, 0 fail. Full suite, run twice: 28300 pass / 4 fail, then 28303 pass / 1 fail. The repeatable failure is `scripts/test/no-personal-details.test.ts`: private addresses in `docs/eval/desktop-finder-failures.md:65,452` and `docs/eval/desktop-foreground-voice.md:84`. This branch does not touch those files and the addresses are on `main` too, so it is not this branch's defect, but it blocks the gate and needs a scrub on `main`. The other three failures did not repeat and their names were not captured.

**Mutations** (12, each restored, tree clean after).
- Killed: browser window, terminal window, `browserApp`, device principal, ws never local, lock masked by remote.
- Survived, equivalent: `action.terminal` (rule 3 asks first), `own` (`markOwner` runs only for own turns), turn-end delete (marks are keyed by turn id).
- Survived, real gaps: ws always local (finding 4); `localTurns.has(active)` → `size > 0` (a reserved local send-now while the phone's turn runs); the worker's `local: true`.

**Attacks tried.**
- D2/T1: whole-PC feeds only `lent`, and rules 1, 5b and 6 hold. No bypass found.
- Relay and device route: `acceptDevice` never sets `local`, and the principal check refuses it anyway. Holds.
- Loopback tunnel: counts as local, as the plan accepts; its only guard is the HID clause, so it rests on Step 0.
- Wakes and the external driver: never marked local. Holds.
- Unknown presence facts: every one fails closed. Holds.

**Privacy.** The diff adds no owner address, name, host or key path.

**Not run.** The iOS gate (the diff touches no mobile file) and any live use.

**Executor behaviour.** The slices that exist are small, faithful to the plan and well tested. It stopped partway without saying so in Execution.

*— claude-opus-5-5, 2026-12-17* (fresh context; same model as the planner, different from the executor)
