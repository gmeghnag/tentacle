# feat/browser-person-pause — the person's input pauses the browser tools too; the same «Riprendi»

> **Status:** implementation (APPROVED)
> **Branch:** `feat/browser-person-pause`
> **Type:** feat · **Size:** L (TODO said M; re-sized: tools + cli + daemon + both native helpers) · **Blast:** load-bearing (the person-input / pause semantics shared with desktop, the browser ask gate's auto marks, the native helpers' event tap) · **Suited:** Opus plan + exec, mandatory fresh-context review
> **Changelog:** `changelog.d/browser-person-pause.added.md` — `- **Your own input pauses browser actions too.** While tentacle clicks, types or scrolls in Chrome without asking you, touching the mouse or keyboard pauses it exactly like desktop control: Resume or Stop from the Mac or the phone, and after 2 minutes with no answer the next browser action asks you.`

## Context

*— claude-opus-5-5, 2026-12-18*

Roadmap slice §7.2 #5 of `docs/eval/desktop-browser.md` (owner answered Q1–Q5 «sì» on 2026-12-17;
Q3 is provisional and not touched here). The eval's finding: the person's input is watched only by
the desktop stack. The browser stack (B: the MV3 extension driving the person's own Chrome through
CDP) has **no** check that the person is acting (`desktop-browser.md:113`), so owner Q2 of
`realtime-desktop.md` («l'input della persona = pausa, Riprendi esplicito, 2 min») does not reach B.
The eval's recommendation (`desktop-browser.md:193`): **the same signal pauses B**. The helper's tap
sees real HID input; CDP input is generated inside Chrome and should not reach the tap (**to
verify**, probe P1 below). With no helper, B has no pause.

The desktop half is `feat/desktop-person-pause` (merged 81a3c8736). Its **TS side** is built: the
pure rules (`packages/core/src/desktop-pause.ts`), the pause in the lease store
(`packages/tools/src/desktop-leases.ts`), the wire (`session/desktop_pause_answer`,
`desktop_lease.paused`) and the phone banner. Its **native side is NOT built**: S5 (Mac) is blocked
on probe P0, S6 (Windows) is not started (`docs/feat/desktop-person-pause.md:457-458,477-478`). No
helper reports `controls.pause: true` today, so desktop behaviour is still today's stop.

This task **reuses that one detector and that one pause**. It adds no second detector, no second
pause, no second «Riprendi» and no new phone or Mac surface.

**Repro** (2026-12-18, `main` @ 362e4147f, `.tentacle/tmp/browser-person-pause/repro.ts`, run with
`bun <path>`):

```ts
// feat/browser-person-pause: is there any seam by which the person's input reaches the browser tools?
import { readFileSync } from "node:fs";
import { DesktopLeases } from "../../worktrees/browser-person-pause/packages/tools/src/desktop-leases.ts";
import { DesktopControls } from "../../worktrees/browser-person-pause/packages/tools/src/desktop-wire.ts";

const store = new DesktopLeases({ now: () => 0, arm: async () => {}, disarm: () => {} });
const api = store as unknown as Record<string, unknown>;
console.log("store watch API present:", typeof api.watch === "function");
const controls = DesktopControls.parse({ hotkey: true, inputTap: true, pause: true, watch: true });
console.log("probe keeps controls.watch:", "watch" in controls);
const browser = readFileSync(
  new URL("../../worktrees/browser-person-pause/packages/tools/src/browser.ts", import.meta.url),
  "utf8",
);
console.log("browser.ts consults a pause:", browser.includes("awaitPause"));
```

```
store watch API present: false
probe keeps controls.watch: false
browser.ts consults a pause: false
```

The executor adapts the paths to its checkout and re-runs this before any edit (expected: the same
three lines). After B1–B2 all three print `true`.

## Implementation

*— claude-opus-5-5, 2026-12-18*

### Load-bearing assumption

**The helper's tap only listens while something is armed, so B's actions are invisible to it
today; B needs its own *watch* window on the SAME tap, and that window must carry no injection
authority.**

Proven by code:
- Mac: `tapFired` returns early with `guard latch.isArmed else { return }`
  (`native/desktop-mac/Sources/TentacleDesktop/Control.swift:721-722`), after the origin check
  (`:718-720`). Windows: both hooks are gated on `state::any_armed()`
  (`native/desktop-win/src/controls.rs:388,398`; `state.rs:266`).
- B arms nothing on the helper: its acts go to the hub over the browser link only
  (`packages/tools/src/browser.ts:1106` click, `:1166` type, `:1216-1229` scroll), and
  `browserToolsetOf` is given only `link.call` (`packages/cli/src/browser-link.ts:31-41`).
- Arming a desktop token for B is **not** an option: an armed token is injection authority (a
  window-less token covers `launch`/clipboard, `Control.swift:116-117`), it takes the cross-helper
  `armed` lock and is "one session at a time" (`Control.swift:166-190`), and it lights the
  "controlling your desktop" ring. Hence a token-free **watch** (D5).

**Not proven by code:** that CDP input (`Input.dispatchKeyEvent`/`dispatchMouseEvent`, and the
scroll) produces **no** unstamped event at the session tap / low-level hooks. It is generated inside
Chrome (`apps/browser-extension/src/typing.js:1-24`), so it should not, but the eval flags it "to
verify" (`desktop-browser.md:193`). This is probe **P1** (Tests): run on **the second test Mac**
(Chrome for Testing) and **the Windows test PC** before B4/B5. Pass = zero `stopped` events with
hands off. Any > 0 → STOP and report (§0); never filter it away.

### Preconditions

- **One pause per session, shared by both stacks.** `DesktopLeases.paused` is keyed by `sessionId`
  (`desktop-leases.ts:236-237`); `startPause` is idempotent (`:816`); `awaitPause(sessionId, signal)`
  is the one wait (`:620-637`). B and desktop use the same `ctx.sessionId` (`browser.ts:380`,
  `desktop.ts:687`).
- **A watched act maps onto the existing lent one-shot path.** A `stopped` event whose token is in
  `onceByToken` with `lent: true` and reason `user-input` starts a pause (`:749-763`); any other
  reason (hotkey, menu, controls-lost, unknown) revokes the turn and drops the app (`:765-769`,
  `stopDisposition` `core/src/desktop-pause.ts:55-59`). Registering a watch id there reuses all of
  it, including the 2-min cap (`:823-825`), the chip (`pause.show` `:827-835`) and `turnFinished`'s
  cleanup of the turn's entries (`:556-570`).
- **Resume stays person-only.** `answerPause` has two callers: the helper's `pause_answer`
  (the indicator, `:735-744`) and the RPC, where a resume needs the socket's device
  (`packages/daemon/src/connection.ts:848-852`). A resume of a pause with no `row` just settles the
  waiters `resumed` (`desktop-leases.ts:689-694`).
- **The phone already shows it.** Each hosted session watches the daemon's desktop toolset whatever
  its groups (`packages/daemon/src/hosted-session.ts:1739-1741`) and emits `desktop_lease` with
  `paused` on every change (`:5446-5452`). `desktop_lease` is display (forward-compat, no bump).
- **A person's stop is remembered per turn.** `isRevoked(sessionId, turnId)` is public
  (`desktop-leases.ts:353`); `revoke` ignores an empty turn id (`:929-931`); it dies at the turn's
  end (`:561-563`).
- **The B ask gate decides the auto marks, and the daemon only answers marked asks.**
  `gate` sets `browserAuto` / `browserConfigAuto` (`browser.ts:561,566`); the daemon's
  `autoRule` answers `browser.autoApprove` then `browser.auto` (`hosted-session.ts:2394-2403`).
  An unmarked ask always reaches a person through the session's ONE broker (§7 single broker).
- **Which rule answered is labelled only for config.** `ask.autoBy` is set only for
  `browser.autoApprove` (`hosted-session.ts:2440-2442`; `withAutoBy` `:460-466`; type
  `core/src/permission.ts:354`). Process-internal, never on the wire.
- **Both toolsets live in the same daemon process** (worker: `packages/cli/src/worker.ts:491,529`;
  `serve`: `packages/cli/src/serve.ts:771,784`). The desktop one exists only when the helper is
  offered; it gets `pause` from the probe (`worker.ts:534`, `serve.ts:789`;
  `desktop-link.ts:158-167`).
- **B never runs in a pod or a sub-agent** (`desktop-browser.md` §1.1 row "Where":
  `docs/feat/browser-inspect.md:383-388`, `packages/agent/src/subagent.ts:557-560`), so the pod
  trust rule (§7) is not reached.
- **The helper probe is a strip schema with defaults** (`packages/tools/src/desktop-wire.ts:200-209`):
  an absent `controls.watch` reads `false`, so an old helper is never sent `watch`.

### Design

**Principle: B gets a *watch* window on the desktop helper's existing tap, during each act it runs
without a person's per-action answer. A person's input there becomes the session's ONE pause, in
`DesktopLeases`, with the same rules, cap, chip, banner and «Riprendi». The watch carries no
injection authority.**

**D1 — the pure rules** (`packages/tools/src/browser-pause.ts`, new, React-free):
- `watchedAct(by: "none" | "rule" | "person")` → `boolean`: `true` for an act that ran with no ask
  (`none`) or with an ask a rule answered (`rule`: `browser.auto` or `browser.autoApprove`).
  `false` for an act a person approved in its ask (decision 4).
- `browserPauseText(outcome, input, done)`: the tool texts.
  - waited, then `resumed` → «not done: the person took control (<input>) and then chose Resume.
    This action was not performed. The page may have changed: browser_read or browser_shot the tab
    before the next step.»
  - waited, then `stopped` → «not done: the person stopped browser actions (<input>). Every browser
    action in this turn now asks them first.»
  - cut during the act (`done = true`), `resumed` → «the person took control (<input>) while this
    action ran and then chose Resume: it completed, but the page may have changed — read it again
    before the next step.»
  - cut during the act, `stopped` → «… while this action ran and then chose Stop: it completed;
    every browser action in this turn now asks them first.»
  - `<input>` comes from `inputPhrase` (`core/src/desktop-pause.ts:117`).
- `BROWSER_PAUSE_APP = "Chrome"`: the label the chip and the banner show as the app.

**D2 — the store** (`packages/tools/src/desktop-leases.ts`, additive):
- New option `watch?: { on(w: DesktopWatch): Promise<unknown>; off(id: string): void }`, present
  ONLY for a helper whose probe said `controls.pause && controls.watch`.
- `async watch(sessionId, turnId, label: {app, title}): Promise<string | null>`:
  - `null` (no op sent) when the option is absent, `turnId === ""`, or the session is paused;
  - else mint an id, record `onceByToken(id, {sessionId, turnId, app, title, lent: true})`, await
    `on({watch: id, session: labelOf(sessionId), expiresInMs: WATCH_TTL_MS})` raced against
    `stopCauseMs` (2 s). A refusal or the deadline → delete the record and return `null`.
- `unwatch(id)`: fire-and-forget `off(id)`. The `onceByToken` record stays until `turnFinished`, so
  a `stopped` event that crosses the reply still pauses (Failure modes).
- Nothing else changes: the event lands on the existing `onceByToken` branch (Preconditions).
- `personPause` port (the browser's view of the store):
  `{watch, unwatch, awaitPause, pauseView, isRevoked}`, exposed by `DesktopToolset` as
  `browserPause()` (`packages/tools/src/desktop.ts:461`), backed by the store.

**D3 — the browser tools** (`packages/tools/src/browser.ts`):
- `BrowserToolsetOptions.pause?: () => BrowserPausePort | undefined` (late-bound getter). Absent or
  `undefined` → every line below is skipped: exactly today's behaviour.
- **Every effecting tool** (`browser_open`, `browser_click`, `browser_type`, `browser_scroll`,
  `browser_close`) first `await port.awaitPause(s, ctx.signal)`. `resumed` / `stopped` → return the
  matching "not done" text with nothing sent to the hub. Read tools (`tabs`, `read`, `shot`, `net`,
  `console`) never wait: they are the re-observe (desktop decision 3).
- **`gate` returns who let the act go:** `none` (no ask), `rule` (`answer.autoApproved` set), or
  `person`. It stays the one place that raises `browser_action` through the ONE broker.
- **After a person's stop in this turn** (`port.isRevoked(s, ctx.turnId)`): the gate forces an ask
  for EVERY effecting act, scroll and plain clicks included, with no `browserAuto` /
  `browserConfigAuto` mark and the reason «you stopped browser actions in this turn». This is
  desktop's «la prossima azione chiede di nuovo» (`PERSON_STOPS`, `desktop-leases.ts:152`). A new
  turn is clean (`:561-563`).
- **The watched span:** for `click`, `type` and `scroll`, when `watchedAct(by)`:
  `id = await port.watch(s, ctx.turnId, {app: BROWSER_PAUSE_APP, title: whereOf(s, tab)})`, then the
  hub call, then `port.unwatch(id)` in a `finally`. The title is the tab's **origin**, never the
  page title (page-controlled text).
- **After the hub call returns**, if `port.pauseView(s) !== null`, the tool awaits the pause and
  returns the act's own result prefixed by the `done = true` text. The act's content stays (it ran);
  `isError` stays `false`. The model is told plainly to re-observe, or that every action now asks.
- `open` and `close` wait on a pause but are not watched: they inject no input (decision 5).

**D4 — the daemon label** (`packages/daemon/src/hosted-session.ts` + `core/src/permission.ts`):
- `PermissionResponse.autoApproved` widens to `"browser.autoApprove" | "browser.auto"`; `autoBy`
  and `withAutoBy` widen the same way (`:460-466,512,524,2124,2440-2442`). Still process-internal,
  never on the wire.
- The tool's «auto-approved by config» note stays for `browser.autoApprove` ONLY
  (`browser.ts:577`): a `browser.auto` label adds no note.

**D5 — the helper wire** (`packages/tools/src/desktop-wire.ts`, additive;
`DESKTOP_HELPER_PROTOCOL` stays 3):
- `DesktopControls.watch: z.boolean().default(false)`; the offer gains `watch?: true` beside
  `pause` (`:702-703,736`).
- Ops `watch {watch, session, expiresInMs}` and `unwatch {watch}` (no token).
- No new event: the helper reports through the existing `stopped {token: <watch id>, reason,
  input}` (`:539-546`).

**D6 — Mac helper (B4, in the same native pass as desktop S5):**
- `WatchSet`: id → (session label, expiry on the monotonic clock), separate from the latch. It is
  never consulted by any op's token check, so a watch can **never** authorize injection; a test pins
  it.
- `watch` is refused `not_armed` with the same `controlsMissingReason(refreshFacts())` as `arm`
  (`Control.swift:180,786`); no `armed` lock, no ring.
- `tapFired`: the guard becomes `latch.isArmed || watches.any` (`:721`). On a person's event:
  today's `stopAll(userInput)` for the latch, then emit `stopped{token: id, reason: user-input,
  input}` for each live watch and clear them. S5's pointer gate is fed when a `pausable` token is
  armed **or** a watch is live.
- The hotkey and the menu Stop emit `stopped{hotkey|menu}` for each watch too. A disabled tap emits
  `controls-lost` (`:694-711`).
- Expired watches drop silently (the TTL backstop).
- Probe `controls.watch: true` only with S5's `controls.pause: true`.

**D7 — Windows mirror (B5, with desktop S6):**
- The same `WatchSet` in `state.rs`; `any_armed() || any_watch()` in both hooks
  (`controls.rs:388,398,416`); the same emits; Ctrl+Alt+End emits `hotkey` for the watches.
- Probe `controls.watch: true` only with S6's `controls.pause: true`.

**D8 — wiring** (`packages/cli/src/desktop-link.ts`, `worker.ts`, `serve.ts`):
- `desktopToolsetOf` gains `watch?: boolean` (the offer's) and passes the store's `watch` option only
  when `pause && watch`.
- `browserToolsetOf(link, launch, pause?)` passes `pause` through to `createBrowserToolset`.
- `worker.ts` / `serve.ts` build the desktop toolset into a const **before** the browser toolset
  (`serve.ts` already has `desktopTools`, `:782`; the worker's is inline at `:529`) and give the
  browser `() => desktopTools?.toolset.browserPause()`.

**Core user journeys** (§8):
1. **J1:** under `actions: auto`, tentacle clicks in Chrome with no ask. The person moves the mouse
   on the Mac during the act. The phone's banner shows «In pausa sul Mac — hai mosso il mouse ·
   Chrome · <origin>», and the turn waits. The person taps Riprendi on the phone. The click's result
   comes back with the "re-observe" line, and the next `browser_click` runs with no ask.
2. **J2:** same start, no answer. After 2 min the pause ends `pause-timeout`. The next
   `browser_scroll` in that turn raises a `browser_action` ask that reaches the phone, unmarked and
   not auto-answered.

Cross-cutting rules crossed:
- forward-compat display (`desktop_lease.paused`, an older phone ignores it and the cap still ends
  it);
- auto-accept / browser auto (the marks are stripped after a stop; a pause is never auto-answered);
- single broker (the forced ask goes through the same `ask`);
- person-origin (resume only from the device socket or the indicator).

#### Orchestrator decisions

(The owner delegated the details. Each line: the pick, and why.)

1. **A token-free *watch* op, not a desktop token for B.** A token is injection authority, takes
   the cross-helper `armed` lock (a B act would block, or be blocked by, another session's desktop
   control) and lights the "controlling your desktop" ring. A watch has none of these. Same tap,
   same origin stamp, same pointer gate: one detector.
2. **The pause is the session's ONE `DesktopLeases` pause** (vs a browser-side pause). The same
   cap, chip, banner, RPC and «Riprendi», and a desktop pause also holds B's acts (and vice versa).
3. **The watch window is the act, not the turn.** It is the desktop lent one-shot's analogue: B has
   no lease. Between acts the person's own work is none of B's business; the next act's watch
   catches continued input.
4. **Acts a person approved in their own ask are not watched.** The person just approved that single
   op (desktop decision 10's reason). Watching it would trip on the approving keystroke's own key-up.
   B has no input check there today, so nothing is weakened. Only `none` and `rule` acts are watched;
   that needs D4's `browser.auto` label.
5. **`open` / `close` wait on a pause but are not watched**; read tools never wait. They inject no
   input, and reads are the re-observe.
6. **The in-flight B op completes; the pause takes effect at its boundary.** Stopping CDP mid-op
   needs an extension change and a store release. The op is bounded (one click/scroll; `type` ≤ 256
   keystrokes + one `insertText`, `typing.js:9-12`). CDP events go to the tab, not to the OS focus,
   so they cannot mix into the person's typing as desktop's OS events would. The result says so
   honestly. A mid-op cancel is a follow-up (Notes).
7. **After a person's Stop or the cap, every effecting B act in that turn asks**, scroll included,
   with no auto marks. This mirrors desktop's «la prossima azione chiede di nuovo».
8. **The same rule as desktop: any person input during a watched act pauses**, wherever it lands
   (eval §4.2 Q2 row: «Same signal pauses B»). A narrower "only when B's tab is in front" rule would
   be weaker than desktop. If the owner finds it too much friction, that is a later tuning, like Q3.
9. **No helper, an old helper, or a dead tap → B acts unwatched, exactly as today.** B must not
   depend on desktop being healthy. The eval's «say so in the indicator» is a follow-up (Notes).
10. **Native B4/B5 run in the same native pass as desktop S5/S6, behind the same P0 and the new
    P1.** Same files, same tap. Until then no helper reports `controls.watch`, so the TS side is
    dormant and today's behaviour holds.
11. **Additive everywhere:** a helper capability, two helper ops, an in-process label. No
    `PROTOCOL_VERSION` note and no helper-protocol bump (avoids the release pins, as desktop
    decision 5).

No choice here weakens a §7 trust rule:
- resume is person-only, through the existing channels;
- the watch has no injection authority;
- the model and auto-accept never answer a pause;
- forced asks go through the single broker;
- no pod path exists.

**Implementation APPROVED** (owner delegation, `docs/eval/desktop-browser.md` §7.4, 2026-12-17).

### Files

In dependency order. Slices B1–B3 are TS and land now (dormant); B4/B5 are native.

| Slice | File | Change |
|---|---|---|
| B1 | `packages/tools/src/browser-pause.ts` (new) | D1 |
| B1 | `packages/tools/src/desktop-wire.ts` | D5: `controls.watch`, `watch`/`unwatch` ops, offer `watch` |
| B1 | `packages/tools/src/desktop-leases.ts` | D2: `watch` option, `watch()`/`unwatch()` |
| B1 | `packages/tools/src/desktop.ts` | `DesktopToolset.browserPause()` |
| B2 | `packages/core/src/permission.ts` | D4: `autoApproved` type |
| B2 | `packages/daemon/src/hosted-session.ts` | D4: label `browser.auto` |
| B2 | `packages/tools/src/browser.ts` | D3 |
| B3 | `packages/cli/src/browser-link.ts`, `desktop-link.ts`, `worker.ts`, `serve.ts` | D8 |
| B3 | `changelog.d/browser-person-pause.added.md` | the bullet in the header |
| B4 | `native/desktop-mac/Sources/TentacleDesktop/Control.swift`, `main.swift` (op dispatch, probe) | D6 |
| B5 | `native/desktop-win/src/state.rs`, `controls.rs`, the probe | D7 |

Not touched: `packages/protocol` (no new method or field), `apps/mobile` (the banner already
renders `paused`), `apps/browser-extension`.

### Failure modes

| Case | How it converges |
|---|---|
| No helper / no `controls.watch` / tap not live (`fix/desktop-input-monitoring`) | `watch()` → `null`, act unwatched = today. |
| `watch` refused or no reply in 2 s | `null`, the record is deleted, act unwatched; never blocks B. |
| `stopped` crosses the hub reply or the `unwatch` | The record lives until `turnFinished`, so it still pauses. The act that just returned awaits it if it is already set; otherwise the NEXT effecting act waits. Never dropped. |
| Lost `stopped` event | No pause = today's behaviour. |
| `unwatch` lost | The helper drops the watch at `expiresInMs` (backstop); a later event names a dead id. After `turnFinished` it finds no record → `noteStopped(stop)`, nothing else. |
| Two parallel acts on two tabs, both watched | One input → two events → one pause (`startPause` idempotent `:816`); both acts await it. |
| Session already paused (a desktop pause, or B's) when an act starts | The act waits first; on resume it does not act. |
| Kill switch / menu Stop during a watched act | `stopDisposition` → stop: revoke the turn (every B act asks), no pause. |
| Abort (Esc / turn cancelled) while waiting | `awaitPause` → `stopped` → "not done"; `turnFinished` ends the pause `turn-end` and drops the turn's records. |
| Helper dies mid-watch | `helperExited` ends the pause (`kill`) and settles `stopCause` waiters. A later act's `watch` is refused → unwatched. |
| The cap (2 min) | `pause-timeout` ∈ `PERSON_STOPS` → revoke; J2. |
| Resume from a token client / the model | Refused (`connection.ts:848-852`); the model has no tool or argument for it. |
| Old phone | Ignores `paused` (display); the cap ends it. |
| Old helper sent nothing new | The probe default is `false` → no `watch` op ever sent. |
| CDP input reaching the tap (P1 fails) | STOP before B4/B5; report. TS stays dormant. |
| Empty `turnId` | `watch()` → `null` (nothing to revoke). |

### Tests

Red before green: each test below fails on `main` (the repro's three lines) on its assertion, not
an import error. Confirm non-vacuity by the listed mutation, then revert.

- **T1 `packages/tools/test/browser-pause.test.ts`:** the `watchedAct` table (`none`/`rule` → true,
  `person` → false) and the four texts.
  *Mutation:* `person` → true.
- **T2 `packages/tools/test/desktop-pause.test.ts` (extend):**
  - no `watch` option → `null`, no op sent;
  - with it → `on` called with the label;
  - `stopped{id, user-input, pointer}` → `pauseView` has app «Chrome» and the origin;
  - `hotkey` → no pause, `isRevoked` true;
  - an INDICATOR resume settles waiters `resumed`;
  - an event after `unwatch` (before `turnFinished`) still pauses;
  - after `turnFinished` it does not;
  - a refused / silent `on` → `null` after `stopCauseMs`.

  *Mutation:* record the watch with `lent: false` → no pause.
- **T3 `packages/tools/test/browser-person-pause.test.ts` (new):** the real `createBrowserToolset`,
  a fake hub backend, a real `DesktopLeases` with a fake link (the `desktop-pause-tools.test.ts`
  pattern).
  - (a) a paused session: `browser_click` waits; a resume → "not done", **no** hub `click` op.
    *Mutation:* act after `resumed`.
  - (b) a watched act whose fake hub emits the person's `stopped` mid-call → the result is the
    click's content + the `done` line after a resume.
  - (c) after a stop, `browser_scroll` in the same turn raises `browser_action` with neither
    `browserAuto` nor `browserConfigAuto`; the next turn's scroll asks nothing.
    *Mutation:* skip the `isRevoked` check.
  - (d) a person-approved click sends **no** `watch` op; a `browser.auto`-answered one does.
  - (e) no port → op sequence identical to today (snapshot of the hub calls).
  - (f) read tools never wait.
- **T4 daemon (beside the existing `autoApproved` tests, `rg autoApproved packages/daemon/test`):**
  a `browser.auto` answer reaches the tool as `autoApproved: "browser.auto"`; the config note
  appears only for `browser.autoApprove`.
- **T5 `packages/cli/test` (the desktop wiring test):** the browser toolset gets the port when the
  offer has `pause && watch`, and gets none otherwise.
- **J1/J2 `packages/daemon/test/browser-pause-journey.test.ts` (new):** modelled on
  `desktop-pause-journey.test.ts`. The real `Connection` + `SessionHost` + agent loop, a scripted
  model, a fake hub, a watch-capable fake helper link, and the phone at its real `initialize` (a
  paired device).
  - J1: assert the banner frame, the device resume, and the second click with no
    `permission_request`.
  - J2: an injected clock/schedule fires the cap → the next scroll's ask reaches the phone
    unanswered by any rule.
  - RED on `main`. No fixed sleeps (`until`/`untilAsync`).
- **Native (B4/B5):**
  - Swift `ControlTests` / Rust unit tests:
    - a watch never satisfies any op's token check;
    - the tap guard fires with only a watch live;
    - a person's event emits `stopped{id,user-input,input}` and clears the watches;
    - hotkey → `stopped{hotkey}`;
    - an expired watch is dropped;
    - `watch` is refused with controls missing.
  - *Mutation:* look watches up in the latch → the "never authorizes" test fails.
- **P1 (manual, the second test Mac with Chrome for Testing; then the Windows test PC), before
  B4/B5:**
  - a debug build with a live watch and hands off;
  - run B `click`, `type` (256 chars, a `submit`) and `scroll` on a background tab and on the front
    tab of the focused window;
  - count `stopped` events. Pass = 0. Paste the output here.
- **Live (done-gate):** J1 and J2 with the owner's phone and Chrome, once B4 lands. Not reachable by
  the agent → the task stays `execution` and the orchestrator asks the owner.

**Notes / debt (deliberate):**
- Mid-op cancel of a B act (decision 6) needs a hub `halt` op and an extension release.
- «B has no pause here» is not yet shown to the person (decision 9; eval `:193`).
- `dropApp("Chrome")` on a stop does not match a desktop grant named "Google Chrome". This is
  harmless: the turn's revoke covers it, and desktop acting on Chrome is the routing slice's
  business.

## Execution

*— claude-opus-5-5, 2026-12-18*

**Status: B1–B3 DONE (TS, dormant). B4/B5 NOT STARTED** — they are native, behind P0 (desktop S5)
and the new P1, both manual probes on the second test Mac and the Windows test PC, which the agent
cannot reach (decision 10). Until a helper reports `controls.watch`, the TS side is dormant and
today's behaviour holds. The task stays `execution`: live J1/J2 needs B4 and the owner.

**Pre-edit checks.**
- Repro (Context's script, unchanged paths) on the base commit: `false` / `false` / `false`. After
  B1–B3: `true` / `true` / `true`.
- Load-bearing check re-run: `Control.swift:721` is still `guard latch.isArmed else { return }`;
  `controls.rs:388,398` still gate both hooks on `state::any_armed()`. Holds.

**As built.**
- B1 `packages/tools/src/browser-pause.ts` (new): `watchedAct`, `browserPauseText`,
  `BROWSER_PAUSE_APP`.
- B1 `desktop-wire.ts`: `controls.watch` (`:220`); ops `watch`/`unwatch` (`:469`); the offer's
  `watch` only with `pause`.
- B1 `desktop-leases.ts`:
  - the `watch` option and `WATCH_TTL_MS = 60 s` (`:87`, the plan named no value);
  - `watchable` (`:635`), `watch()` (`:689`), `unwatch()` (`:741`);
  - `browserPort()` (`:750`), the `BrowserPausePort` (`:74`).
- B1 `desktop.ts:2892`: `browserPause()` returns the port only when the store is `watchable`.
- B2 `core/permission.ts`: `BrowserAutoBy`. `hosted-session.ts:2443` labels `browser.auto` too.
  `browser.ts` still notes only `browser.autoApprove`.
- B2 `browser.ts`:
  - `pause` option (`:214`);
  - `act` (`:414`): pre-wait, plus the boundary wait after an input op;
  - `watched` (`:445`): the watch around the hub call;
  - `gate` returns `{by}|{refused}`, and after a person's stop forces an unmarked ask (`:616`).
- B3 `desktop-link.ts:176`: the `watch` option only with `pause && watch`. `browser-link.ts`:
  `browserToolsetOf(link, launch, pause?)`. `worker.ts:493`, `serve.ts:774`: a late getter
  `() => desktop…browserPause()`.
- B3 `changelog.d/browser-person-pause.added.md`.
- No `packages/protocol` change, no `protocol.d/` note, `protocol.json` untouched.

**Drift from Implementation.**
1. The worker and `serve` keep their order (browser first): the getter is late-bound, so it reads
   the desktop toolset at call time. Only the worker's inline toolset became a const
   (`desktopToolset`).
2. The port is a store method (`browserPort()`). `DesktopToolset.browserPause()` returns it only
   when the store is `watchable`, i.e. both `pause` and `watch`; T5 asks for exactly that. So a
   pause-capable helper without `watch` gives B no pause at all: no wait on a desktop pause
   either. That is decision 9's "exactly today".
3. `browser_close` waits on a pause but goes through no gate. It asked nothing before, so the
   forced ask after a stop covers open/click/type/scroll only. Close touches nothing of the
   person's.
4. The boundary wait runs only when the input op reached the hub (a `WeakSet` per call). A
   refused or declined act is never told "it completed".
5. `watch()` also returns `null` when the store has no `pause` (belt and braces with the probe
   rule).
6. The changelog bullet gains «With a desktop helper that supports it,» (the feature is dormant
   without one; same wording as `desktop-person-pause.changed.md`).
7. T4 lives in the existing `packages/daemon/test/browser-auto-approve.test.ts` as J6/J7.
8. Nit for Review: after the cap (`pause-timeout`), the text of a cut act says «then chose Stop».
   The plan has two outcomes only (resumed/stopped); nobody chose.

**Tests** (all green; run per file):
- T1 `tools/test/browser-pause.test.ts` 6.
- T2 `tools/test/desktop-pause.test.ts` +9 (26 total).
- T3 `tools/test/browser-person-pause.test.ts` 8.
- T4 `daemon/test/browser-auto-approve.test.ts` J6/J7 (7 total).
- T5:
  - `cli/test/desktop-link.test.ts`: +2 (28 total);
  - `tools/test/desktop-wire.test.ts`: +1 (the offer).
- J1/J2 `daemon/test/browser-pause-journey.test.ts` 2.
- Covering run, 17 files (the above plus `browser*`, `desktop-pause-tools`,
  `desktop-pause-journey`, `ask-flash`, `permission-map-browser-hard`, `desktop-tools-wiring`):
  `225 pass, 0 fail`.
- `biome check` on the changed files: clean.
- `tsc` on a scratch config listing the touched sources and tests: no error in any touched file.
  The only errors are in untouched files (missing global `.d.ts` outside the root `include`).

**Red before green.**
- On the base commit, the new T1/T2/T3/T5/J files fail at import or on a missing method (the
  APIs did not exist), not on an assertion. Red is therefore shown by mutation.
- J6 is red on its assertion with base-commit code: that mutation *is* the base code.

**Mutations** (each run, then reverted; `cmp` and `rg` confirm the revert):

| Mutation | Result |
|---|---|
| `watchedAct`: `person` → watched | T1 1 fail; T3d 1 fail |
| watch recorded `lent: false` | T2 4 fail; J1 + J2 fail |
| `autoAnswer` labels only `browser.autoApprove` (= base code) | J6 fail |
| `act` proceeds after `resumed` | T3a fail (probe + click reach the hub) |
| no boundary wait after the input op | T3b fail, T3c fail |
| gate skips `isRevoked` | T3c fail; J2 fail |
| `browserPause()` ignores `watchable` | T5 fail |
| `desktop-link` passes `watch` on `watch` alone | **survives**: the store's own `watchable` also requires `pause` (drift 5). Defence in depth, so the guard has two owners. |

**Not done / unverified:**
- B4 (Mac `WatchSet`, tap guard, emits, probe) and B5 (Windows mirror), with their native tests.
- P1 (CDP input must not reach the tap; needs the second test Mac and the Windows test PC).
- Live J1/J2 with the owner's phone and Chrome.
- Verify by running P1, then B4, then the live journeys.

### Fix round 1

*— claude-opus-5-5, 2026-12-18*

**Status: finding 1 NOT FIXED. It needs the orchestrator; there are no code changes in this
round.**

- **Finding 1 (MEDIUM, base carries `feat/generic-ask-tui`): confirmed, escalated.**
  - `git merge-base --is-ancestor 362e4147f main` says not an ancestor.
  - `git diff main...HEAD` is 79 files. `git diff 362e4147f HEAD` is 20 files: the task's own.
  - The fix is a rebase of `b2c446d76` and `39889d235` onto main, and that writes commits. This
    executor's brief forbids commits and checkouts, so the rebase is the orchestrator's to do.
  - It is not a mechanical rebase. 10 of the task's 20 files were also changed on main since
    `49eba56b8` (by `desktop-browser-routing` and `turn-taint`):
    - `cli/src/{browser-link,desktop-link,serve,worker}.ts`
    - `core/src/permission.ts`
    - `daemon/src/hosted-session.ts`
    - `tools/src/{browser,desktop,desktop-wire}.ts`
    - `tools/test/desktop-wire.test.ts`
  - `browser.ts`'s gate and `hosted-session.ts`'s auto-answer label are where turn-taint also
    gates. So after the rebase:
    - re-run T3, T4 (J6/J7) and J1/J2 together with `turn-taint-journey` and `browser-switches`;
    - re-check that the forced unmarked ask after a person's stop still reaches the phone when
      the turn is tainted.
- **Item 2 (typecheck not run): not a finding.** The orchestrator's gate runs the full
  `bun run typecheck` after this round.
- No mutations: no code changed.

### Fix round 2

*— claude-opus-5-5, 2026-12-18*

**Status: Review round 2's only finding (MEDIUM, the branch base) is NOT FIXED. It is escalated
to the orchestrator again. No code changed.**

- Checked again: `git merge-base main HEAD` is still `49eba56b8`, and `git diff --stat main...HEAD`
  still shows 79 files. Those include `docs/feat/generic-ask-tui.md`, `ask-menu.ts` and the
  generic-ask-tui TUI tests.
- The fix is to rebase `b2c446d76`, `39889d235` and the docs commits onto current main, which
  writes commits. This executor's brief forbids that. The conflict list and the re-check list are
  in Fix round 1, and nothing in them has changed.
- No regression test and no mutation: there is no code change to check.

### Gate fix after round 2

*— claude-opus-5-5, 2026-12-18*

The gate's typecheck heap crash had a cause in the inherited `generic-ask-tui` tests (test files
only, no production code changed):

- `tui/test/generic-ask-tui-journey.test.tsx:34` imported `zod/index.js` by path (types:
  `index.d.ts`); every package resolves `"zod"` to `index.d.cts`. Comparing the two copies gave
  TS2589 at line 112. It now imports `index.cjs`. Four-file scoped `tsc`: 1.85M → 0.29M types,
  3.3 → 0.9 GB.
- The crash hid a type error: `tui/test/voice-layer.test.ts` still passed `choices` where
  `KeyPermission` now takes `menu`.

The whole-repo typecheck was not run here. The branch base (Review finding 1) is still open.

### Fix round 3

*— claude-opus-5-5, 2026-12-18*

**Status: the snapshot is FIXED. The branch base is PARTIAL: its original harm is gone, and the
sync with main is still the orchestrator's. No production code changed.**

- **Corrupted snapshot (MEDIUM): FIXED.**
  - It was no longer only in the worktree: the round 3 docs commit (`94cecec25`) committed it.
  - `tui/test/__snapshots__/diagram-lines.test.ts.snap` is repaired by hand: the two CLI lines at
    the top are gone and the cut last entry is complete. `git diff main` on it is empty.
  - Red, then green, on `diagram-lines.test.ts`: as committed, 33 pass / 14 fail. Repaired,
    together with `voice-layer`, `generic-ask-tui-journey`, `packages/browser` and `desktop-wire`:
    188 pass / 0 fail.
  - Mutation: the committed corruption is itself the mutation, and it fails 14 tests.
  - Which run wrote it is NOT known. The corrupted and good files are both 42548 bytes, so the CLI
    lines pushed the content down and the end was cut at the old length. The lines have the format
    of a `tentacle` run's exit output. If it comes back, look for a test run that overlaps a CLI run.
- **Branch base (MEDIUM): PARTIAL.**
  - Main took `generic-ask-tui` back in (`ba56b8d81`, 03:05), so merging this branch no longer
    re-lands a task main does not have. `362e4147f` itself is still not an ancestor of main.
  - Still open: bringing main in, which writes commits. The 10 shared files and the re-check list
    are in Fix round 1. Main has since also merged `generic-ask-cleanup`, `generic-ask-questions`,
    `generic-ask-web` and `desktop-ask-buttons`, so re-run their daemon journeys too.
  - The round 2 gate fix: `voice-layer.test.ts` is now the same as main's. Line 34 of
    `generic-ask-tui-journey.test.tsx` differs (main imports `core`'s `zod/index.js`, this branch
    `tools`' `zod/index.cjs`). Take main's, and use `index.cjs` if `tsc` runs out of heap again.
  - The merge was not simulated (`git merge-tree` needed an approval this session did not have).

### Fix round 4 and merge of `main`

**Round 4's finding is FIXED** (`17c03600d`). `packages/cli/test/profile-flag.test.ts:79` now has an
`err` sink: run alone, it no longer prints `tentacle --resume <uuid>` and the usage line (9 pass). The
snapshot was then restored to the good committed blob (`1de329793`, the same as on `main`);
`diagram-lines.test.ts`: 47 pass. After a full run on the merged tree the blob is unchanged and
`git status` shows nothing the run wrote.

**`main` (`b093508ea`) merged into the branch.** This closes the branch-base finding: `git diff main`
is now the task's own files only. Six files conflicted:

- `cli/src/browser-link.ts`: `browserToolsetOf` had two different third parameters. Both kept, in the
  order `link, launch, taint, pause`, so `main`'s callers do not change. Updated: `serve.ts`,
  `worker.ts`, the T5 test in `desktop-link.test.ts`.
- `cli/src/desktop-link.ts`: the options keep `watch` (here) and `browserLinked`, `taint` (`main`).
- `cli/src/serve.ts`, `cli/src/worker.ts`: the one `TurnTaints` is made before the browser toolset;
  the pause stays a late getter. The worker's desktop toolset is the const this task needs, now with
  `main`'s `browserLinked` and `taint`.
- `tools/src/browser.ts`: both options kept. Every `classifyAction` call keeps the arguments `main`
  gives it, and goes through this task's `gate` result.
- `tui/test/generic-ask-tui-journey.test.tsx`: `main`'s `zod` import. `tsc` did not run out of heap.

**Where two rules now meet.** After a person's stop, every act asks, unmarked; in a turn that read a
web page, a risky act is a hard ask. Two new tests in `tools/test/browser-person-pause.test.ts`: a
«Delete» after a stop names both reasons, stays `browserHard: "taint"` and carries no auto mark; a
hard ask the person approved opens no watch, a lent scroll does. Mutations, each reverted: the stop's
reason replaces the verdict's → red; a stop drops `browserHard` → red; every act watched → red;
no taint passed to the classifier → red.

**Re-run after the merge:** T3, T4 (J6/J7), J1/J2, the turn-taint journey, `browser-switches`, the
wiring and wire tests: 196 pass, 0 fail.

**Gate** on the merged tree: `typecheck` (six projects) and `lint` clean; `bun run test` 28464 pass,
24 skip, 0 fail. Still open: B4, B5, P1 and the live journeys.

*— claude-opus-5-5, 2026-12-18*

## Review

*— claude-opus-5-5, 2026-12-18* (fresh context; same model as the plan's author, different from
the executor — shared plan blind spots can survive)

**Verdict: REQUEST-CHANGES** — for the branch's base, not for the TS code in this task's commits.

1. **MEDIUM (orchestrator): the branch carries `feat/generic-ask-tui`, which main took back.**
   The base is `362e4147f` (Merge feat/generic-ask-tui); main's reflog shows `reset: moving to
   ORIG_HEAD` back to `49eba56b8` three minutes after that merge, then two more merges
   (`desktop-browser-routing`, `turn-taint`). `git diff main...HEAD` = 79 files, of which only 20
   are this task's. Merging as-is re-lands generic-ask-tui (≈60 TUI files plus its doc) with no
   decision behind it. Fix: rebase this task's two commits (`b2c446d76`, `39889d235`) onto current
   main, re-run the gate there, and resolve any `browser.ts`/`hosted-session.ts` drift from
   `desktop-browser-routing`/`turn-taint`.
2. **Not verified: `bun run typecheck`.** `tsc --noEmit` ran out of heap at about 4 GB twice
   (`Abort trap: 6`, no type error printed). A larger heap needed an approval this session did not
   have. Execution checked only a scratch config. The merge gate's `check` is the first full run.

Gate (this worktree): the 7 touched test files pass 112/0; `bun run lint` is clean (3796 files).
The full `bun run test` and the e2e gate were not run: none of this task's own commits touch mobile.

**Mutation (each one reverted; afterwards `git status` was clean):**
- `waited !== "none"` → `=== "stopped"` (act after a resume): T3a fails.
- the `browser.auto` label removed in `hosted-session.ts:2442`: T4/J6 fails.
- the stop's mark-strip removed (`browser.ts:641`): T3c and J2 fail.
- `lent: false` in `watch()`: 12 tests fail (T2, T3, J1, J2).

**Attacks tried (none found a code defect):**
- *Shared ctx*: `inputSent` is a `WeakSet<ToolContext>`. Is the ctx shared between parallel
  calls? No: `agent.ts:3221,3357` build a fresh ctx per call.
- *TDZ in the late getter*: in `serve.ts:774` / `worker.ts:100` the getter names a const declared
  later in the same scope. It is read only at tool run time, after that declaration.
- *Auto-answer after a stop*: the forced ask carries neither mark, so `autoRule` cannot answer it.
  J2 proves it reaches the phone.
- *An old helper*: `offerVerdict` gates `watch` on `pause && watch`, and the probe defaults to
  `false`.
- *A watch with injection authority*: no token is minted, and the record is a `lent` one-shot
  only.
- *Privacy*: the diff has no IP, user name, host name or key path.

**Still open (not findings):** the native helpers (B4 Mac, B5 Windows), probe P1 and the live J1/J2
are not done. Until they land the TS is dormant, so the task stays in `execution`.
**Executor:** the TS stayed within plan D1–D8, and each test has a mutation that fails it.

### Round 2

*— claude-opus-5-5, 2026-12-18*

**Verdict: REQUEST-CHANGES (escalated to the orchestrator).** `HEAD~1..HEAD` (`8c840b75a`) is
docs only: 28 lines added under "Fix round 1". No code changed, so there was nothing to check by
mutation and no new regression surface.

- **Finding 1 (MEDIUM): still open.** `git merge-base main HEAD` is still `49eba56b8`, and the base
  still holds the `feat/generic-ask-tui` merge (`362e4147f`) that was reset off main. The
  executor's escalation is accurate:
  - its brief forbids the rebase, so the orchestrator has to do it;
  - 10 of the task's 20 files changed on main since then (`desktop-browser-routing`,
    `turn-taint`), so the rebase needs real conflict work;
  - after it, re-run T3, T4/J6 and J1/J2 together with the turn-taint journeys, and check that the
    forced unmarked ask after a stop still reaches the phone on a tainted turn.
- **Typecheck: still not verified.** `bun run typecheck` ran out of heap again at about 4 GB
  (`Abort trap: 6`, no type error printed).
- `bun run lint`: clean (3796 files).

### Round 3

*— claude-opus-5-5, 2026-12-18*

**Verdict: REQUEST-CHANGES (escalated to the orchestrator).** `HEAD~1..HEAD` (`1fe58c78f`)
changes two inherited `generic-ask-tui` test files and the doc. No production code changed.

- **Typecheck: fixed.** `bun run typecheck` is green across all six `tsc` projects.
  - The cause was the journey test importing zod by path. Mutation: put back
    `zod/index.js` in `tui/test/generic-ask-tui-journey.test.tsx:34` → `tsc` runs out of heap at
    about 4 GB again. Reverted.
  - The `voice-layer.test.ts` `menu: menuOf([])` fix matches the `KeyPermission` shape.
  - `voice-layer`, `generic-ask-tui-journey`, `browser-person-pause` and `browser-pause-journey`:
    27 pass, 0 fail. `bun run lint`: clean.
- **Finding 1 (MEDIUM): still open.** `git merge-base main HEAD` is still `49eba56b8`; the rebase
  onto main is the orchestrator's.
  - This round makes it worse: the branch now also patches `generic-ask-tui` test files, a task
    main does not have.
  - After the rebase, these two fixes belong to whichever branch re-lands `generic-ask-tui`, not
    to this one.
- **Worktree hazard (MEDIUM, orchestrator), not in any commit.** The worktree has an UNCOMMITTED,
  corrupted `packages/tui/test/__snapshots__/diagram-lines.test.ts.snap`, and it was already there
  when this round started:
  - CLI stdout (`tentacle --resume <uuid>`, `Usage · not reported`) is prepended to it;
  - the file is cut off mid-entry.
  - With it, `diagram-lines.test.ts` fails. With the committed blob (temporarily copied in, then
    copied back) it passes 47/0.
  - Something wrote a CLI's output into a repo file. Discard it before any gate run or commit
    (this review cannot `git restore` it), and find out which run wrote it.

### Round 4

*— claude-opus-5-5, 2026-12-18*

**Verdict: REQUEST-CHANGES**, for one test line. `HEAD~1..HEAD` (`338a94b10`) repairs the snapshot
and edits this doc. No production code changed.

1. **MEDIUM: the snapshot repair does not hold. The writer is
   `packages/cli/test/profile-flag.test.ts:79`.**
   - The committed file is good: it is the blob that passed 47/0 in Round 3. But the worktree copy
     was corrupted again at 10:46, nine minutes after the commit, with the same two lines and a new
     session id. `diagram-lines.test.ts` on it: 33 pass, 14 fail.
   - That test calls `main([… "--profile", "p", "say", "hi"], { out })` with no `err`, so `main.ts:953`
     falls back to the real `process.stderr`. Running the file alone prints `tentacle --resume <uuid>`
     and `Usage · not reported · wall=0.0s`.
   - Proof by a temporary edit: with `err: () => {}` added, the two lines are gone and the file still
     passes 9/0. Reverted.
   - How those bytes land in the `.snap` was not reproduced here. It is the known fd reuse of
     `docs/fix/test-stray-snapshot-write.md`.
   - It is inherited: the test is identical on main. It matters here because the chain commits the
     whole worktree: Round 3's docs commit (`94cecec25`) carried the corruption in, and this round's
     will too, since this review may not restore the file.
   - Fix: add the `err` sink, THEN repair the snapshot, and check `git status` after a full run.
2. **Branch base: closed as a finding.** Main has `generic-ask-tui` again (`ba56b8d81` is an ancestor
   of main), so merging no longer re-lands a reverted task. What is left is the normal merge step.
   Read against main's version of the gate, no rule conflict was found:
   - `browserToolsetOf` gets a third parameter on both sides (`taint` on main, `pause` here): keep
     both, and update the call sites in `serve.ts` and `worker.ts`;
   - turn-taint's `execute` wrapper passes the same `ctx`, so `inputSent` still works;
   - a tainted act is a hard ask with no auto mark, so a person's stop cannot loosen it.
   - The merge itself was not simulated. Re-run T3, T4, J1/J2 and the turn-taint journey after it.

Gate: `bun run typecheck` green (all six projects), `bun run lint` clean, the task's 9 test files
129 pass / 0 fail. The full `bun run test` was not run.


