# feat/desktop-person-pause — the person's input pauses desktop control; explicit Riprendi or Ferma

> **Status:** implementation (APPROVED)
> **Branch:** `feat/desktop-person-pause`
> **Type:** feat · **Size:** L (TODO said M; re-sized: core + tools + wire + daemon + client + mobile + both native helpers) · **Blast:** load-bearing (D3 kill-switch / person-input semantics, the desktop lease store, native Mac + Windows helpers) · **Suited:** Opus plan + exec, mandatory fresh-context review
> **Changelog:** `changelog.d/desktop-person-pause.changed.md`

## Context

*— claude-opus-5-5, 2026-12-17*

Roadmap slice 4 of `docs/eval/realtime-desktop.md` (§4.1, §6 row 4). Owner 2026-12-16, Q2:
**explicit «Riprendi»**, with a 2-minute cap (`realtime-desktop.md:525-527`). The mockup is
`.tentacle/mockups/realtime-desktop/pausa-controllo.inline.html`, variant **A** (recommended):
- **Mac:** indicator ring held with ⏸; a chip «In pausa — hai mosso il mouse» / «Il tuo input vince
  sempre. Riprendo solo se me lo dici.», buttons **Riprendi (⌃⌥R)** and **Ferma (⌃⌥⎋)**, footer
  «senza risposta termino tra m:ss».
- **Phone:** banner «In pausa sul Mac — hai mosso il mouse» + Riprendi / Ferma, «Senza risposta
  termino tra 1:52».
- **After 2 min with no answer:** «Sessione desktop terminata: nessuna risposta · La prossima azione
  chiede di nuovo.»

**Today** a person's key, click, scroll or gesture STOPS control. Pointer movement is not watched on
the Mac. The effect is final:
- the helper drops every token (`native/desktop-mac/Sources/TentacleDesktop/Control.swift:686-691`,
  `stopAll` `:506-518`);
- TS ends the lease, revokes lending for the rest of the turn and drops that app's grant
  (`packages/tools/src/desktop-leases.ts:428-441`, one-shots `:480-488`, `PERSON_STOPS` `:101`);
- the in-flight call fails.

There is no resume.

What this task changes:
- The person's input becomes a **pause**: injection still stops at once, and the turn waits.
- Only a **person** can end the pause, with Riprendi or Ferma, on the Mac (chip, menu bar, ⌃⌥R) or
  the phone (banner).
- After 2 min with no answer the pause ends exactly like today's stop.
- Pointer movement is detected too. tentacle's own events (and the auto-focus of
  fix/desktop-background-windows) never count as the person's.
- The kill switches (⌃⌥⎋ / Ctrl+Alt+End) and the menu Stop still **stop**, never pause.
- Windows mirrors all of this.

**Repro** (2026-12-17, current `main` @ d9ae33149, `.tentacle/tmp/desktop-person-pause/repro.ts`,
run from the worktree root with `bun <path>`):

```ts
// Today: a person's input on a lent (auto-accept) one-shot STOPS: turn revoked, app grant dropped.
import { DesktopLeases } from "../../worktrees/desktop-person-pause/packages/tools/src/desktop-leases.ts";
let n = 0;
const store = new DesktopLeases({
  now: () => 1000, arm: async () => {}, disarm: () => {},
  schedule: () => 1, unschedule: () => {}, token: () => `t${++n}`,
});
store.remember("s1", "app", "TextEdit");
const tok = await store.armOnce("s1", { id: "w1", app: "TextEdit", title: "Untitled" } as never, 5000, "turn-1");
console.log("before: grants", JSON.stringify(store.grantView("s1")), "revoked", store.isRevoked("s1", "turn-1"));
store.onHelperEvent({ event: "stopped", token: tok, reason: "user-input" });
console.log("after person input: grants", JSON.stringify(store.grantView("s1")), "revoked", store.isRevoked("s1", "turn-1"));
console.log("pause API present:", typeof (store as unknown as Record<string, unknown>).answerPause === "function");
```

```
before: grants {"apps":["textedit"]} revoked false
after person input: grants {} revoked true
pause API present: false
```

The executor adapts the import path to its own checkout and re-runs this before any edit (expected
the same three lines). After S2 the same script, extended with `answerPause`, prints
`revoked false` + grants kept while paused.

## Implementation

*— claude-opus-5-5, 2026-12-17*

### Load-bearing assumption

**Every input event the Mac session tap and the Windows low-level hooks see that is NOT stamped by
the helper is the person's — including pointer movement, during tentacle's own injection and
auto-focus.** If tentacle's own activity produced unstamped events, the agent would pause itself
in a loop. That is fail-safe, but it breaks the feature.

Proven by code:
- **Mac, posted events:** every event the helper posts is stamped with `DESKTOP_EVENT_MARKER` in
  `eventSourceUserData`. Typing: `Input.swift:270`, keys: `:312`, mouse (every down/up/move of a
  pair): `:340`. The tap's own test is `eventOrigin` (`Control.swift:350-361`, `:687`).
- **Mac, auto-focus:** it posts no HID event. It is `kAXRaiseAction` + `NSRunningApplication.activate`
  (`Actions.swift:174,181`). The helper never warps the cursor: `rg CGWarpMouse|CGAssociateMouse`
  finds nothing.
- **Windows, posted events:** every `SendInput` event carries `INJECT_TAG` in `dwExtraInfo`
  (`native/desktop-win/src/input.rs:25,40,56`; the focus ALT tap `controls.rs:600`). The hooks call
  `latch::is_person(injected, extra_info, INJECT_TAG)` (`controls.rs:390,400`; `latch.rs:246`).
- **Windows already counts pointer movement:** `mouse_hook` stops on every mouse message, moves
  included, because it never looks at `wparam` (`controls.rs:397-405`). It has shipped like that
  through fix/desktop-background-windows (merged, 8feb0d5f1). So stamped injection plus watched
  moves is already the case there. `rg SetCursorPos` finds nothing.

**Not proven by code (Mac only):** that the window server synthesizes no UNSTAMPED
`mouseMoved`/`*Dragged` at the session tap while the helper posts a click/drag or raises a window
under a still cursor. This is probe **P0** (Tests), run on **the second test Mac** BEFORE slice S5.
- Pass = zero unstamped move events with hands off.
- Any > 0 → STOP and report (§0). Do not raise the threshold to hide it.

### Preconditions

- **The helper's stop path is the injection guard.** `stopAll` → `latch.clearAll()` empties the
  token map (`Control.swift:249-258,506-518`). Every input op re-checks its token per chunk and
  throws `stopped` once it is gone (`Input.swift:234`, `main.swift:326`). Windows does the same
  (`state.rs:196`). **A paused session holds NO token.** So "no input is injected after a person's
  input until a person says so" (`realtime-desktop.md:398`) holds by construction in the helper, as
  long as TS re-arms only on a person's answer.
- **The tap ignores input while nothing is armed** (`Control.swift:689-690`; Windows
  `state::any_armed()` `controls.rs:388,398`). The person's clicks on Riprendi and their own work
  while paused are never "input".
- **Person-origin channels already exist; the model has no path to them.**
  - `isPersonOrigin` (`packages/core/src/desktop-lease.ts:494-507`). Extend is reached only from the
    indicator's `extend` event (`desktop-leases.ts:497-499`, `INDICATOR` `:80`) and the device RPC
    (`packages/daemon/src/connection.ts:836-841`, the socket's device, never a param).
  - A marked (model) click on the indicator menu closes it and STOPS (`menuDecision`,
    `Control.swift:376-379,595-611`).
  - Riprendi reuses exactly these two channels.
- **The kill chord cannot be posted by the model.** Windows: `ctrl+alt+end` is refused
  (`packages/core/src/desktop-keys.ts:361-362`). Mac: ⌃⌥⎋ is a Carbon hotkey (`Control.swift:716-726`).
- **Lease view on the wire.** `desktop_lease` is a **display** update (`packages/protocol/src/updates.ts:522-528,689`).
  `DesktopLeaseStateSchema` is a strip object (`packages/protocol/src/desktop.ts:69-73`), so an
  added optional field is free (§7 forward-compat). The daemon emits it from `leaseView`
  (`packages/daemon/src/hosted-session.ts:5408`; `packages/tools/src/desktop.ts:2454-2462`).
- **Helper probe/wire.** `probe.controls` is a strip schema with defaults (`packages/tools/src/desktop-wire.ts:186-189`).
  A helper that does not report a capability reads as `false`. Helper events are a closed enum
  (`desktop-wire.ts:491-501`), and an unknown event line parses to `null` and is ignored (`:508-518`).
- **The op error carries no stop reason** (`Input.swift:234`, `desktop-wire.ts:45`). Today `act()`
  closes a lease as `"stop"` on any `stopped` error (`desktop.ts:1319-1326`). The helper's
  `stopped{reason}` EVENT may land before or after the op's reply: `stopAll` emits after `clearAll`
  (`Control.swift:507-511`), on another thread than the op. Ordering is not guaranteed.
- **No generic tool-call timeout** in the agent loop (`rg timeoutMs packages/agent/src` → only
  context-count and hooks). A tool may wait 2 min.
- **Turn end reaches the store** via `toolset.turnFinished` (`packages/cli/src/wiring.ts:1828`
  → `desktop-leases.ts:448-460`).
- Desktop tools never run in a pod or sub-agent (`docs/feat/desktop-control.md:300`), so the pod
  trust rule (§7) is not reached. No `PermissionBroker` change: a resume is not an ask (single
  broker untouched).

### Design

**Principle: the pause lives in ONE place, TS `DesktopLeases`, and its rules sit in a pure module.
The helpers are only the person's input channel and the renderer of the chip and menu. Whatever
happens, the helper keeps doing today's stop (drop every token at once). A "pause" is TS choosing
not to revoke, and re-arming only on a person's answer.**

**D1 — the pure rules** (`packages/core/src/desktop-pause.ts`, React-free, unit-tested):
- `PAUSE_CAP_MS = 120_000`.
- `stopDisposition(reason, ctx)` → `"pause" | "stop"`:
  - `"pause"` only for `user-input`, when the helper is pause-capable AND the token is a held lease
    or a LENT one-shot. *(Corrected at Execution: "one with an owner turn" is wrong — `armFor`
    passes the turn for a hard ask's one-shot too, `desktop.ts:1271,1274`. `armOnce` now takes an
    explicit `lent` flag, set only on auto-accept's `run once` path and carried by `desktop_do`.)*
  - `"stop"` for `hotkey`, `menu`, `controls-lost`, an unknown reason (fail-closed), a hard ask's
    one-shot (the person approved that single op), and an incapable helper.
- `answerAllowed(by)` = `isPersonOrigin(by)` for resume. Stop is always allowed.
- `pauseEnd(answer)` → `LeaseEndReason`:
  - `stop` → `"user-input"` (today's end);
  - `timeout` → new `"pause-timeout"`;
  - kill switch while paused → `"stop"`;
  - turn end → `"turn-end"`.
- `PERSON_STOPS` gains `"pause-timeout"`, as the mockup says: «la prossima azione chiede di nuovo».
- `pointerGate`: a pure accumulator. Unstamped pointer deltas sum `|dx|+|dy|`. It resets after
  500 ms with no move, and it trips at ≥ 8 points. Keys, button-downs, scroll and gestures trip at
  once, as today. Mirrored in Swift and Rust with the same constants and the same table test.
- `inputKind`: `pointer | key | click | scroll | gesture`, for the chip and banner text
  («hai mosso il mouse», «hai premuto un tasto», …).

**D2 — the store** (`packages/tools/src/desktop-leases.ts`):
- `paused: Map<sessionId, Pause>`, where `Pause = {id (minted), turnId, app, title, window?, row?: Held (the lease, token gone),
  input, deadline timer, waiters}`.
- `onHelperEvent(stopped)`: `stopDisposition` decides.
  - On `"pause"`: build the Pause. A held lease is NOT closed: its row leaves `held`, and its
    expiry timer keeps running. Do NOT `revoke`/`dropApp`. Schedule the cap with the existing
    `schedule` option. Send the helper `pause_show`. `changed(sessionId)`.
  - On `"stop"`: today's path, unchanged.
- `answerPause(sessionId, pauseId, answer, by)`:
  - A stale or unknown `pauseId` → `{ok:false, reason:"stale"}`.
  - **Resume** requires `answerAllowed(by)`. A held lease re-arms through `hold`'s arm logic with a
    NEW token and the same `expiresAt`. A lease already past its expiry ends as `"expiry"`. A lent
    one-shot pause just ends: the lend stands, and the next op arms its own one-shot. Waiters get
    `"resumed"`.
  - **Stop** ends with `pauseEnd(stop)`: `revoke` + `dropApp` + `recordEnd`. Waiters get `"stopped"`.
  - Both send the helper `pause_clear`.
- `stop(sessionId, leaseId)` (the phone's existing Stop, `:332-336`) on a paused lease = answer
  `stop`. An older phone's Stop therefore still ends a pause.
- `awaitPause(sessionId, signal)` → `"none" | "resumed" | "stopped"`. An abort → `"stopped"`.
- `stopCause(token, signal)` resolves from the helper's `stopped` event for that token. The store
  keeps the last N stopped tokens with their disposition, so an event that came first is found.
  A pending wait is released by the event, by `helperExited`, or by a 2 s deadline that resolves
  `"stop"` (fail-closed = today).
- `turnFinished` / `helperExited` end a pending pause (`"turn-end"` / `"stop"`) and release its
  waiters.

**D3 — the tools** (`packages/tools/src/desktop.ts`):
- **Every desktop tool first `await leases.awaitPause(sessionId, ctx.signal)`:** the turn waits, and
  it waits before the shared exclusive lock (`:450-457`).
  - An ACTING tool that waited does NOT act after a resume. It returns `PAUSE_RESUMED_TEXT`: «The
    person took control (<input>) and then chose Resume. This action was not performed; the screen
    may have changed: take a fresh desktop_shot or desktop_tree before the next step.»
  - A read tool proceeds (it is the re-observe).
  - `"stopped"` → today's stopped error.
- **`act()` (`:1319-1326`):** on an `endsLease` error, `await stopCause(token)` first. If it reports
  a pause, await the pause. Resumed → return the re-observe text. The interrupted op is reported
  «interrupted, may be partial», never retried: a retried `type` would type twice
  (`desktop-wire.ts:60-62`). Otherwise → today's close + throw.
- **`desktop_do`** (`:2199`): a pause mid-batch lists the steps done, then «paused → resumed:
  re-observe».
- **`leaseView`** adds `paused` (D4) from the store.
- The model never sees a resume handle: it gets no tool and no argument for one. Auto-accept never
  answers a pause: `answerPause` has exactly two callers, the helper `pause_answer` event and the
  daemon RPC (pinned by test T6).

**D4 — the wire** (additive, no `PROTOCOL_VERSION` bump, no `protocol.d/` note):
- `packages/protocol/src/desktop.ts`:
  - `DesktopPauseViewSchema = {pauseId, holder, app, title (untrusted), input: string.max(16), endsInMs: int≥0, leaseId?}`;
  - `DesktopLeaseStateSchema.paused?` (and so `desktop_lease.paused?`, still display);
  - `DesktopPauseAnswerParams {sessionId, pauseId, answer: "resume"|"stop"}`, `Result {ok, reason?}`.
- `methods.ts`: `DesktopPauseAnswer: "session/desktop_pause_answer"`.
- `connection.ts`: resume → `requireDesktopDevice` (the socket's device = the person, as extend
  `:836-841`). Stop → device or token principal (as `DesktopLeaseStop` `:824-835`).
- Wire the client (`remote-client.ts` beside `desktopLeaseStop` `:2136`) and the daemon port
  (`desktop-port.ts`, `hosted-session.ts` beside `desktopStop` `:5417`).

**D5 — the helper wire** (`desktop-wire.ts`, additive; `DESKTOP_HELPER_PROTOCOL` stays 2):
- `probe.controls.pause: z.boolean().default(false)`;
- `arm` gains optional `pausable: true`;
- ops `pause_show {pause, app, title, session, input, endsInMs}` and `pause_clear {pause}`;
- event `pause_answer` (its `token` = the pause id, `reason: "resume"|"stop"`).

TS sends `pausable`/`pause_*` only to a helper whose probe said `pause: true`.

**D6 — Mac helper:**
- `personEventMask` adds `.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged`.
- `tapFired` feeds moves through `pointerGate`, and only while a `pausable` token is armed. An
  old-TS arm keeps today's mask behaviour.
- The stop itself is unchanged: `stopAll(userInput)`, and the `stopped` event gains `input`.
- New `PauseState` (pure model `PauseView`), set by `pause_show` and cleared by `pause_clear` or by
  its own deadline (a backstop, with no event). While it is set:
  - the status item shows ⏸;
  - the menu shows «In pausa — <input> · termina tra m:ss», «Riprendi ⌃⌥R» and «Ferma ⌃⌥⎋»;
  - a **non-activating** `NSPanel` chip sits under the status item (it never takes focus from the
    person's app), with the same two buttons;
  - ⌃⌥R is registered as a second Carbon hotkey, ONLY while paused. Unregistered otherwise, so it
    never eats the person's chord.
- A chip, menu or hotkey answer emits `pause_answer`. A marked click on the chip or menu →
  `closeAndStop` semantics → answer `stop` (`menuDecision`). ⌃⌥⎋ or menu Stop while paused →
  `pause_answer{stop}`. Never a resume.

**D7 — Windows mirror:**
- `mouse_hook` keeps stopping on buttons and wheel at once. `WM_MOUSEMOVE` goes through
  `latch::pointer_gate` (same constants), and only for pausable tokens.
- The tray shows ⏸, «Riprendi (Ctrl+Alt+Home)» and «Ferma (Ctrl+Alt+End)».
- Ctrl+Alt+Home is registered only while paused (`RegisterHotKey`, like `controls.rs:133-145`).
- Probe `controls.pause: true`.
- `desktop-keys.ts` refuses posting `ctrl+alt+home` (win32) and `ctrl+alt+r` (darwin), as
  `ctrl+alt+end` is refused (`:361-362`). This is defense in depth: while paused nothing is armed,
  so nothing can be posted anyway.

**D8 — Phone** (`apps/mobile/src/desktop-lease-view.ts`):
- `DesktopBannerView` gains `{kind:"paused", pauseId, holder, app, title, input, left, canResume, canStop}`.
  It is a pure projection from `paused`; `left` counts from the receipt time (O5, as `expiresInMs`).
- The banner opens by itself, with Riprendi / Ferma calling `desktopPauseAnswer`.
- `session-screen-controller.ts` wires the call.

**Core user journey** (§8):
1. **J1:** tentacle acts on TextEdit under auto-accept. The person moves the mouse on the Mac. The
   phone banner shows «In pausa sul Mac» and the turn waits. The person taps Riprendi on the phone.
   The tool call returns the re-observe text, and the next action runs with no new ask.
2. **J2:** same start, but no answer. After 2 min the pause ends, the turn's lend is revoked, and
   the next action asks again.

Cross-cutting rules crossed:
- forward-compat display fallback (an older phone);
- permission routing / auto-accept (a pause is never auto-answered; after a timeout the ask comes
  back through the single broker);
- the person-origin rule (resume only from the device socket or the indicator).

#### Orchestrator decisions

(The owner delegated the details. Each line: the pick, and why.)

1. **The pause lives in TS; the helper always drops tokens** (vs the helper keeping
   "suspended tokens"). The helper's safety primitive stays exactly today's, and the pause is one
   state machine in one pure module.
2. **Re-arm with a NEW token on resume** (vs reviving the old one). A token cleared by a person
   input is dead forever, so no stale reference survives.
3. **A resumed acting call does not perform its action**, and returns "re-observe"
   (`realtime-desktop.md:393`). A partial op is never retried.
4. **`stopCause` await with a 2 s fail-closed deadline** (vs adding a reason to the helper's op
   error). It needs no helper-reply change, and the worst case is today's behaviour.
5. **Additive helper capability `controls.pause`; no helper-protocol bump.** It avoids the release
   pins (`scripts/install.sh:139`, `ProtocolTests.swift:78`, `scripts/test/ci-workflow.test.ts:383`).
   An incapable helper means today's stop.
6. **Additive wire: an optional `paused` field + one new method; no `PROTOCOL_VERSION` bump.**
   `desktop_lease` is display, and an old phone's Stop still ends a pause (D2).
7. **Pointer threshold 8 pt cumulative / 500 ms**, so a resting hand or trackpad jitter does not
   pause. Windows today stops on 1 px. This relaxes only pointer jitter; keys, clicks, scroll and
   gestures stay instant. It is a desktop-tuning choice, not a §7 trust rule.
8. **Resume chords ⌃⌥R (Mac, as in the mockup) / Ctrl+Alt+Home (Windows**, the twin of the End
   kill chord, so it avoids AltGr+R layouts). Each is registered only while paused.
9. **The `"pause-timeout"` end is a person stop** (revoke + drop the app grant): the mockup says
   «la prossima azione chiede di nuovo».
10. **A hard ask's one-shot is not pausable.** The person approved one op; their input ends it as
    today.
11. **The pause does not hold the cross-helper `armed` lock.** A resume refused `busy` (another
    session took control meanwhile) ends the pause as a stop, with that reason shown.

No choice here weakens a §7 trust rule:
- resume is person-only, through the existing person channels;
- the model and auto-accept cannot reach it;
- no pod path exists;
- the broker is untouched.

**Implementation APPROVED** (owner delegation, 2026-12-16 Q2).

### Files

In dependency order. Each slice is red→green on its narrow test file.

- **S1 core:**
  - `packages/core/src/desktop-pause.ts` (new);
  - `packages/core/src/desktop-lease.ts` (`LeaseEndReason` + `"pause-timeout"`);
  - `packages/core/src/desktop-keys.ts` (refuse `ctrl+alt+r` darwin / `ctrl+alt+home` win32);
  - `packages/core/src/index.ts` export.
- **S2 tools:**
  - `packages/tools/src/desktop-wire.ts` (D5);
  - `packages/tools/src/desktop-leases.ts` (D2, `PERSON_STOPS`);
  - `packages/tools/src/desktop.ts` (D3, `leaseView.paused`, the port's `answerPause`).
- **S3 protocol → daemon → client:**
  - `packages/protocol/src/desktop.ts`, `methods.ts`;
  - `packages/daemon/src/desktop-port.ts`, `hosted-session.ts`, `connection.ts`;
  - `packages/client/src/remote-client.ts` (+ `remote-session.ts` if the stop wrapper lives there).
  - The schema JSON is regenerated at merge.
- **S4 mobile:**
  - `apps/mobile/src/desktop-lease-view.ts`, `session-screen-controller.ts`;
  - the banner component that renders `DesktopBannerView`.
- **S5 Mac** (after P0 passes):
  - `native/desktop-mac/Sources/TentacleDesktop/Control.swift` (mask, gate, pause state, second
    hotkey, `pause_answer`);
  - `StatusModel.swift`, `StatusItem.swift` (⏸ + items);
  - a new `PauseChip.swift` (non-activating panel);
  - `Protocol.swift` (ops, event, `controls.pause`);
  - `main.swift` (dispatch).
- **S6 Windows:**
  - `native/desktop-win/src/latch.rs` (`pointer_gate`), `controls.rs` (hook, hotkey), `tray.rs`
    (items), `protocol.rs`/`wire.rs` (ops, event, capability).
- **S7:**
  - `changelog.d/desktop-person-pause.changed.md`;
  - the menu text «Any key, click or scroll of yours also stops it.» becomes «… pauses it.»
    wherever it lives.

### Failure modes

| Case | Convergence |
|---|---|
| Op reply arrives before the `stopped` event | `stopCause` finds it later (≤ 2 s), else fail-closed stop = today |
| Person input with no call in flight | The store pauses on the event; the next tool call waits in `awaitPause` |
| Second person input while paused | Nothing armed → ignored (`Control.swift:690`); the pause stands |
| Kill switch ⌃⌥⎋ / Ctrl+Alt+End while paused | `pause_answer{stop}` → end `"stop"`, revoke + drop |
| Kill switch while acting (not paused) | Unchanged: `stopped{hotkey}` → `stopDisposition` = stop |
| Model reaches the chip/menu (marked click) | Impossible while paused (no token); if it did, `closeAndStop` → stop, never resume |
| A resume from a non-person (token principal, the model, auto-accept) | Refused `not-a-person`; there is no such code path (T6) |
| Stale `pauseId` (a replayed frame, two phones) | `stale`; the first answer wins, the second gets `stale` + the new state |
| Phone and Mac answer at once | The store is single-threaded: the first wins; the helper gets `pause_clear` |
| Resume arm refused (`busy`, controls lost) | The pause ends as a stop, with the reason in the banner/tool text |
| Lease expiry passes during the pause | Resume ends it `"expiry"`; the tool says so |
| Turn aborted (Esc, `/stop`) while paused | `ctx.signal` → `"stopped"`; `turnFinished` clears the pause and sends `pause_clear` |
| Helper crash while paused | `helperExited` → stop; a respawned helper shows no chip (it holds no state) |
| Daemon restart while paused | The pause is memory-only (like grants, `desktop-leases.ts:136-140`); the turn is closed by the reload rules |
| Old helper (no `controls.pause`) | Today's stop; no pointer watch |
| Old phone | `paused` stripped; a lease pause shows the normal banner and its Stop ends it; else the Mac chip or the 2-min cap |
| New phone, old daemon | `paused` never arrives; the method is never called |
| 2-min cap while the person is mid-answer | The first event wins; a late `pause_answer` → stale, ignored |
| Pointer jitter / resting hand | Under the 8 pt / 500 ms gate → no pause (T4 table) |
| Unstamped system-generated moves (Mac) | P0 must show zero before S5; else STOP the task |

### Tests

Red before green on each property's assertion (§9). Mutation checks are listed. Existing fakes:
`DesktopLeases` options fakes (`packages/tools/test/desktop-leases-d4.test.ts:22-33`), the daemon RPC
harness (`packages/daemon/test/desktop-lease-rpc.test.ts`), the mobile e2e
(`apps/mobile/test/e2e-desktop.test.ts`), `until`/`untilAsync` (no fixed sleeps).

- **T1** (`packages/core/test/desktop-pause.test.ts`):
  - the `stopDisposition` table (user-input lease/lent → pause; hard one-shot, hotkey, menu,
    controls-lost, unknown, incapable → stop);
  - `answerAllowed`;
  - the `pauseEnd` table.
  - Mutation: `hotkey` → pause must go RED.
- **T2** (`packages/tools/test/desktop-pause.test.ts`), on `DesktopLeases`:
  - a person input on a lent one-shot → paused, `isRevoked` false, grant kept (the repro inverted);
  - resume by `{kind:"device"}` → waiters `resumed`, a NEW token armed for a lease;
  - stop → revoked + dropped;
  - cap timer → `"pause-timeout"` + revoked;
  - `turnFinished`, `helperExited` and abort each release the waiters;
  - stale id → `stale`;
  - `stop(leaseId)` on a paused lease ends the pause.
  - Mutation: skip the `answerAllowed` check → T2 "resume by `null`/model origin refused" RED.
- **T3** (`packages/tools/test/desktop.test.ts` additions):
  - an acting tool in flight gets `stopped`; the event arrives AFTER the reply → the call waits,
    and the device resume → the call resolves with the re-observe text, and the helper got no
    further `input` op;
  - event BEFORE the reply → same;
  - no event within the deadline → today's stopped error;
  - a read tool during a pause waits, then runs;
  - an acting tool started during a pause does not act after resume.
- **T4** (pointer gate, the same table in all three languages): TS
  `packages/core/test/desktop-pause.test.ts`, Swift `ControlTests.swift`, Rust `tests/pure.rs`:
  - 7 pt within 500 ms → no;
  - 8 → yes;
  - 7 pt, 600 ms gap, 7 pt → no;
  - a stamped move → never.
- **T5** (helper wire): parse/encode `pause_answer`, `controls.pause` defaults false, `pause_show`
  encoding (`packages/tools/test/desktop-wire.test.ts`). Swift `ProtocolTests.swift` and Rust
  `pure.rs`: an unknown arm field `pausable` is accepted, and the ops round-trip.
- **T6** (`packages/daemon/test/desktop-lease-rpc.test.ts` additions):
  - `desktop_pause_answer` resume from a token principal → `Unauthorized`; from a device → ok;
  - stop from a token → ok;
  - the `desktop_lease` update carries `paused` with `endsInMs`;
  - a session under auto-accept stays paused until an answer.
  - Mutation: allow a token principal → RED.
- **T7** (`apps/mobile/test/desktop-lease-view.test.ts`): `paused` → `kind:"paused"`, `left` from
  receipt, buttons; an absent `paused` → today's views unchanged.
- **T8 Mac** (`ControlTests.swift`):
  - a marked event (including moves) never stops;
  - an unmarked move over the gate stops `user-input` with `input:"pointer"`;
  - the ⌃⌥R hotkey is registered only while a pause is shown;
  - a marked chip/menu Resume → answer `stop`.
- **T8 Windows** (`tests/pure.rs`): the same through `latch`.
- **Journey J1 + J2** (`apps/mobile/test/e2e-desktop.test.ts`, extended): the real daemon, a fake
  helper backend (the stopped event injected), the phone faked at its real `initialize`
  capabilities over its real channel.
  - J1: person input → the phone sees `paused` → `desktop_pause_answer{resume}` → the tool result
    is re-observe → the next op runs with no ask.
  - J2: the cap (injected `schedule`) → the phone sees `ended: "pause-timeout"` → the next op raises
    an ask on the single broker.
  - Both RED on main. Mutation: `PERSON_STOPS` without `"pause-timeout"` → J2 RED.
- **P0** (probe, the second test Mac only, before S5): a listen-only session tap logging
  `mouseMoved`/`*Dragged` with their `eventSourceUserData`, while the CURRENT helper does
  `input{click}` and `focus` on a background TextEdit window, hands off, 20 repetitions. Expected:
  every move logged is stamped. The script and its output go into Execution.
- **Live** (not done until recorded):
  - J1 and J2 on the second test Mac with the owner's phone;
  - the Windows chip/tray Riprendi/Ferma and the kill chord on the Windows test PC;
  - ⌃⌥⎋ while paused → stopped.

Never on the owner's main Mac.

## Execution

*— claude-opus-5-5, 2026-12-17*

**Status: PARTIAL — TS slices S1–S4 + S7 fragment done; S5 (Mac) blocked on P0; S6 (Windows) not
started. Until a helper reports `controls.pause: true`, behaviour is exactly today's stop.**

**Pre-checks.** Repro re-run before any edit (`bun …/.tentacle/tmp/desktop-person-pause/repro.ts`):
the same three lines as Context (`revoked true`, grants `{}`, `pause API present: false`).
Load-bearing assumption, code half re-verified: `rg CGWarpMouse|CGAssociateMouse` and
`rg SetCursorPos` find nothing; `DESKTOP_EVENT_MARKER` at `Input.swift:270,312,340`; `INJECT_TAG`
at `input.rs:25,40,56`, `controls.rs:600`, `is_person` at `controls.rs:390,400`. **P0 (the
window-server half) was NOT run: it needs the second test Mac, which the executor cannot reach.**
Per the plan, S5 does not start before P0 passes.

| Slice | State | As built |
|---|---|---|
| S1 core | DONE | `core/src/desktop-pause.ts` (new: `stopDisposition`, `answerAllowed`, `pauseEnd`, `feedPointerGate`, `inputKindOf`, `inputPhrase`, constants); `LeaseEndReason` + `"pause-timeout"`; `desktop-keys.ts` refuses `ctrl+alt+r` (darwin) / `ctrl+alt+home` (win32); exported. |
| S2 tools | DONE | `desktop-wire.ts` D5 (`controls.pause`, `arm.pausable`, `pause_show`/`pause_clear`, event `pause_answer`, `stopped.input`, offer `pause`); `desktop-leases.ts` D2 (`paused` map, `pauseView`, `awaitPause`, `stopCause`, `answerPause`, `pausedRecord`, `pausable`, cap timer, `stop()` on a paused lease, `turnFinished`/`helperExited` release); `desktop.ts` D3 (gate on every tool, `act()` → `stopCause` → `awaitPause`, `desktop_do` pause lines, `leaseView.paused`, toolset `answerPause`). |
| S3 wire | DONE | `protocol`: `DesktopPauseViewSchema`, `DesktopLeaseState.paused?`, `desktop_lease.paused?` (display), `session/desktop_pause_answer`; `daemon`: port `answerPause?`, `HostedSession.desktopPauseAnswer`, `Connection` (resume → `requireDesktopDevice`, stop → device or token); `client`: `RemoteClient`/`RemoteSession.desktopPauseAnswer`. `protocol.json` regenerated (`bun run schema:export`). No `protocol.d/` note (additive). |
| S4 mobile | DONE (unrun here) | `desktop-lease-view.ts` `kind:"paused"` + `answerPause` + the cap-timeout note; `DesktopLeaseBanner.tsx` renders it; controller `Pick` widened. |
| S5 Mac | BLOCKED (P0) | nothing changed in `native/desktop-mac`. |
| S6 Windows | NOT STARTED | nothing changed in `native/desktop-win`. |
| S7 | PARTIAL | `changelog.d/desktop-person-pause.changed.md` written. The «… also stops it» menu copy lives only in the native helpers → rides S5/S6. |

**Drift from Implementation (and why).**
1. **`lent` flag on `armOnce`** (see D1 note above): the plan's "owner turn" test would have made a
   hard ask's one-shot pausable, violating decision 10.
2. **CLI wiring files not in the Files list:** `cli/src/desktop-link.ts` (store `pause` option,
   sends `pause_show`/`pause_clear` fire-and-forget), `serve.ts`/`worker.ts` (pass
   `desktopOffer.pause`). Required by D5 ("only to a helper whose probe said `pause: true`").
3. **`protocol/src/updates.ts`:** `DesktopLeaseUpdateSchema` is its own object, not
   `DesktopLeaseStateSchema`, so `paused` had to be added there too (T6 caught the strip).
4. **`hosted-session.ts` attach re-emit** also fires while paused (a lent one-shot's pause has
   no `lease`), so an attacher's countdown is fresh (O5).
5. **Pause gate runs inside the tool's `execute`**, i.e. after the agent's resource lock, not
   before it: the lock is taken by the agent loop. Same-session tools serialize anyway.
6. **A paused lease's expiry timer is cleared** (not left running): the row is out of `held`, so
   the timer would be a no-op; resume checks `expiresAt` itself (→ `expiry`).
7. **`pause_answer` also accepts `reason:"kill"`** (→ `pauseEnd("kill")` = `"stop"`), so the
   helpers can report ⌃⌥⎋ / Ctrl+Alt+End while paused distinctly from Ferma.
8. **Copy is English** (the app's language): «you moved the mouse», «Paused on the computer»,
   Resume / Stop.
9. **Tests placed in new files** (`tools/test/desktop-pause.test.ts`, `desktop-pause-tools.test.ts`,
   `apps/mobile/test/desktop-pause-view.test.ts`) and the **journey in
   `packages/daemon/test/desktop-pause-journey.test.ts`** (the plan's
   `apps/mobile/test/e2e-desktop.test.ts` is the simulator-flow harness; the daemon test is the
   real `Connection`+`SessionHost`+agent loop with the phone at its real `initialize`).

**Tests (narrow runs, all green):** core `desktop-pause` + `desktop-keys`; tools `desktop*`;
daemon `desktop-lease-rpc`, `desktop-pause-journey`, `desktop-live-hd-journey`; cli
`desktop-tools-wiring`; `packages/protocol`; client `desktop-lease` — `1065 pass, 0 fail`.
**Not run here:** `apps/mobile/test/*` — this worktree has no `apps/mobile/node_modules`, so
every mobile test (the pre-existing `desktop-lease-view.test.ts` included) fails to resolve
`@tentacle/core`; `tsc -p apps/mobile` likewise. The gate must run T7.

**Red before green.** `desktop-keys`: the two new rows failed on the assertion (`Expected
"refuse"`, `Received "keys"`), then green. The journey on main-equivalent code
(`stopDisposition` forced to `"stop"`): `J1 ✗ until: timed out … pausedFrame()`, `J2 ✗` same;
green after. T2's first case is the Context repro inverted.

**Mutations (each RED, then reverted):**
- T1: `hotkey` → pause → `(fail) stopDisposition … pauses`.
- T2: drop `answerAllowed` → `(fail) a resume from a non-person … is refused`.
- T2/J2: `PERSON_STOPS` without `"pause-timeout"` → `(fail) the 2-min cap ends it pause-timeout`
  and `(fail) journey J2 … until: timed out … asks().length === 1`.
- T3: acting tool runs after `resumed` → `(fail) an acting tool does not act after the resume`.
- T6: let a token resume → `(fail) resume is a device's alone …`.

**Lint:** `bunx biome check` on every changed file: clean. Typecheck of touched source files:
no errors (`tsc -p packages/cli`, filtered to the touched paths; the per-package configs carry
unrelated pre-existing errors).

**Remaining (exact next steps):**
1. **P0 on the second test Mac** (script per Tests §P0), paste output here. Pass → S5; any
   unstamped move → STOP.
2. **S5 Mac**, **S6 Windows** per D6/D7 with T4/T5/T8 native tables; the menu/tray copy «… pauses
   it.»; probe `controls.pause: true` only then.
3. **Live:** J1/J2 with the owner's phone, the Windows chip/tray, ⌃⌥⎋ while paused. Not reachable
   by the agent → the task stays `execution`.

### Fix round 1

*— claude-opus-5-5, 2026-12-17*

- **Review R1 finding 1 (MEDIUM, decision 10 unpinned at the wiring) — FIXED.** New test in
  `packages/tools/test/desktop-pause-tools.test.ts` (`describe("a hard ask's one-shot (decision
  10)")`): a `desktop_keys` `cmd+v` (outside the lease allowlist → hard ask, approved once) whose
  op is cut by the person's input → `pauseView` stays `null`, the call returns today's
  `stopped by the user` error, the turn is revoked. It drives the real tool → `armFor` → `armOnce`
  path, not the store.
- **Red/green.** No production change (the code was right; the gap was the test). Red = the
  reviewer's mutation: `desktop.ts` window-scoped hard `armOnce(…, decided.turnId, true)` →
  `(fail) a hard ask's one-shot (decision 10) > the person's input → today's stopped error, no
  pause` at `expect(h.leases.pauseView("s1")).toBeNull()` (`Received: {…}`), 6 pass 1 fail.
  Reverted (`cmp` against a scratch copy: identical) → 7 pass 0 fail.
- **Lint:** `bunx biome check` on the test file: clean. Full gate: left to the orchestrator.

## Review

### Round 1

**Verdict: REQUEST-CHANGES** (one MEDIUM test gap; TS slices otherwise hold. Scope: `git diff main...HEAD`, TS S1–S4 + S7; S5/S6 not built.)

**Findings**
1. **MEDIUM — decision 10 is not pinned where it is decided.** `packages/tools/src/desktop.ts:1332`
   (the hard ask's `armOnce`, also `:1329` un-scoped) is the only place that keeps a hard ask's
   one-shot `lent=false`. Mutation: pass `true` there → `packages/tools/test/desktop*`, the daemon
   journey + `desktop-lease-rpc` and `cli/test/desktop-tools-wiring` stay **green (258 + 28 pass)**.
   The store test (`tools/test/desktop-pause.test.ts`, "a hard ask's one-shot is not pausable") calls
   `armOnce` directly, so it cannot see the wiring. Scenario: a refactor of `armFor` flips the flag, and
   a person's key during a hard-approved op pauses (no revoke) instead of stopping, with no test red.
   Fix: one tool-level test (hard ask → `stopped{user-input}` → today's stopped error, `pauseView` null).

**Gate (re-run here):** touched files `bun test` (core pause/keys, tools pause/pause-tools/wire, daemon
rpc + pause-journey, protocol json-schema) **118 pass 0 fail**; mobile `desktop-pause-view` +
`desktop-lease-view` **27 pass 0 fail** (mobile `node_modules` present here); `bun run lint` clean;
`bun run typecheck` clean. Full `bun run test` and the simulator e2e gate were NOT run (no flow covers
the pause banner yet).

**Mutations** (each reverted; `cmp` against a scratch copy = identical, `git status` clean):
- `stop()` ignores a paused lease → RED (`the phone's Stop on a paused lease ends the pause`).
- store: every one-shot `lent` → RED (store-level test).
- `act()` re-runs the op after resume → RED (T3 ×2 + journey J1).
- `armFor` hard one-shot `lent=true` → **survives** (finding 1).

**Attacks tried**
- *Gate/armFor race:* a pause landing after the `paused()` gate but before `armFor`. Held lease →
  `tokenOf` null → "lease is gone — ask again" (fail-closed). `grant` cannot arise with a token armed. Holds.
- *Person-origin:* resume over RPC → `requireDesktopDevice` (`connection.ts:848-851`); token → stop only;
  helper `pause_answer` → `INDICATOR`; the model has no tool or arg. Holds (T6 mutation by executor).
- *Old peers:* `paused` is optional on both `DesktopLeaseStateSchema` and `DesktopLeaseUpdateSchema`
  (display); while paused `leaseView` still emits `lease` so an old phone's Stop ends it (`stop()`).
  Old helper: `pause` defaults false → no `pausable`/`pause_*`. Holds.
- *Privacy scan* of added lines (paths, user/host names, IPs, key files): nothing.

**What holds:** the single pure rule module, fail-closed `stopCause` (2 s → stop), cap → `pause-timeout`
in `PERSON_STOPS`, waiters released on turn end / helper exit / abort; the broker is untouched.
**Executor behaviour:** honest PARTIAL status, drift listed, P0 respected (S5 not started).

*— claude-opus-5-5, 2026-12-17 (same model family as the plan author; a fresh context only)*

### Round 2

**Verdict: PASS** (for the TS slices S1–S4 + S7; the task stays `execution` for P0/S5/S6 and live use).

- **Finding 1 (MEDIUM) — fixed.** The new test `a hard ask's one-shot (decision 10)` in
  `packages/tools/test/desktop-pause-tools.test.ts` runs the real `desktop_keys` hard-ask path. Mutation
  re-applied (`armFor`'s window-scoped hard `armOnce`, `desktop.ts:1333`, passing `lent=true`) → **RED**
  (`the person's input → today's stopped error, no pause`); reverted, `cmp` identical, `git status` clean.
- **Regressions:** the fix commit adds only that test + doc text (no source change). `bun test`
  tools `desktop*` + core pause + daemon pause-journey/lease-rpc + mobile pause-view: **285 pass 0 fail**;
  `bun run lint` clean; `bun run typecheck` 0 errors.
- Not covered by this test: the un-scoped hard one-shot (`desktop.ts:1329`, launch/clipboard). Its
  disposition goes through the same store code, so this is low risk; noted, not a finding.

*— claude-opus-5-5, 2026-12-17 (fresh context, same model family)*
