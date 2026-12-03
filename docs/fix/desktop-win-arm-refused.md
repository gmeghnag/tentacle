# fix/desktop-win-arm-refused — Windows refuses every `arm`

> **Status:** implementation APPROVED (2026-12-03)
> **Branch:** `fix/desktop-win-arm-refused`
> **Type:** fix · **Size:** S · **Blast:** load-bearing (the stop controls of desktop driving) · **Suited:** DeepSeek executes, with the Windows test PC; mandatory fresh-context Opus review
> **Changelog:** `none` — the bug was never released

## Context

*— claude-opus-5-5, 2026-12-03*

On Windows, every `arm` is refused. `arm` is the request that lets a session drive the desktop.

**Cause: the helper checks the hotkey before it registers it.** The hotkey is the kill switch: a key combination the person presses to stop everything.

1. At rest the hotkey is not registered. `native/desktop-win/src/controls.rs:174` tries it at start-up and gives it back.
2. `arm` reads the controls at `native/desktop-win/src/wire.rs:350`. The hotkey is off, so the answer is «no».
3. `arm` then asks for the hotkey at `wire.rs:374`. That works.
4. The old «no» still goes to `latch.arm` at `wire.rs:381`, which refuses (`latch.rs:158`).
5. The refusal leaves nothing armed, so the hotkey is given back. The next arm fails in the same way.

It fails safe: nothing is armed without a kill switch. But the feature cannot work.

**Origin:** fix/desktop-indicator-single-win (merge `b505ac4d`). Its parent registered the hotkey at start, so the early read was correct then. No test ran `wire::arm`. That task's own «Round 2 (code)» review found this bug; round 3 approved without fixing it.

**Repro** (orchestrator, Windows test PC, 2026-12-03 10:14; reported to the planner, raw log not seen):

```
probe            -> controls: hotkey true, inputTap true
first arm, alone -> stopped: the helper has no kill switch or input tap: nothing may be armed
```

Scratch fix on the same PC, with the read moved to after `request_arm()`:

```
A arm ok · B arm busy · A disarm · B arm ok · A arm busy
```

**Not verified by the planner:** nothing was run. This session's permission layer refused the ssh command, and the Mac shell found no `cargo`. Test T1 below is the repro in code. The executor must show it red before any fix.

## Implementation

*— claude-opus-5-5, 2026-12-03* — **APPROVED** (details delegated by the owner; no AGENTS §7 trust rule is weakened)

### Load-bearing assumption

**After `request_arm()` returns true, the hotkey stays registered until this arm ends.** Then the later read is correct and stable.

- A true answer means `register_hotkey()` succeeded (`controls.rs:316-320`), which set `HOTKEY_LIVE` (`controls.rs:140`).
- Release is the normal way to lose it. Release does nothing while an arm is in flight (`controls.rs:364`, `group.rs:51`). Ours is in flight from `wire.rs:355` to `wire.rs:384`.
- Release and registration both run on the pump thread (`tray.rs:377-384`), so they cannot overlap.
- Pump exit (`controls.rs:244`) and `WM_CLOSE` (`tray.rs:408`) can also remove it. Then the read says «no» and the arm is refused.

### Preconditions

- **The input hooks are settled too.** The pump sets `TAP_LIVE` (`controls.rs:194`) before its message loop (`controls.rs:218`), and only that loop answers an arm.
- **The check still needs both controls:** `HOTKEY_LIVE && TAP_LIVE` (`controls.rs:105-107`).
- **A stop or a disarm during an arm still wins.** The mark is taken at `wire.rs:355`, before the moved read. `latch.arm` tests it first (`latch.rs:149-157`), before the controls.
- **CI runs `cargo test` on Windows** (`.github/workflows/build.yml:197`).

### Design

Move the read. Make it a parameter, so tests can act at the exact moment of the read.

```rust
fn arm(spec: ArmSpec) -> Answer<Value> {
    arm_with(spec, probe::controls_live)
}

fn arm_with(spec: ArmSpec, controls_live: impl FnOnce() -> bool) -> Answer<Value> {
    // … as today, WITHOUT the read at :350 …
    // … ticket, lock, request_arm(), as today …
    // At rest the hotkey is not registered: this read means something only now.
    let controls_live = controls_live();
    let stored = state::with_latch(|latch| latch.arm(armed, controls_live, now, Some(ticket)));
```

- Call the closure **outside** `with_latch`: the tests' closures take that lock themselves.
- `arm_with` is private. Production always passes the real check.
- Add no environment variable or public switch that can fake a control.

#### Orchestrator decisions

1. **Where the read goes:** right after `request_arm()` succeeds. Rejected: dropping the read and trusting `request_arm()`, because it does not check the input hooks.
2. **How to test a missing input hook:** the private closure. Rejected: a test switch in production code.
3. **Where the tests go:** in `wire.rs`, with the real pump thread, starting from `protocol::parse`.
4. **If the controls never come up in a test:** panic. Only when the `CI` variable is set, print `SKIPPED: no desktop controls` and return, so a runner without a desktop does not block a release.
5. **Other bugs in the same code:** out of scope, see «Left out».

### Files

1. `native/desktop-win/src/wire.rs` — the moved read, `arm_with`, tests T1–T4.
2. `native/desktop-win/src/controls.rs` — test T5 only.

No protocol, TypeScript or changelog change.

### Failure modes

| What happens | Result |
|---|---|
| Input hooks missing | `stopped`; lock and hotkey given back |
| Hotkey taken by another program | refused at `wire.rs:374`, as today |
| Pump does not answer | refused after about 1 s, as today |
| Another helper is armed | `busy` at `wire.rs:358`, as today |
| Stop or disarm during the arm | `not_armed`, nothing stored, as today |
| Pump dies before the read | the read says «no»: refused |
| Pump dies after the read | its `stop_all` (`controls.rs:249`) either marks the arm stopped or clears the token |

### Tests

**Set-up.** Run `cargo test` on the Windows test PC, in the signed-in desktop session, with no other helper running and nobody touching mouse or keyboard.

- The tests share one lock, because they share global state. Call `controls::start()` once (`OnceLock`).
- Wait until `hotkey_report()` and `tap_report()` are both true (limit 5 s, then decision 4).
- Before each test, poll until `!controls::hotkey_live() && !state::group_holds_armed()`. That is «at rest». The limit throws.
- Use an arm line with no `window` and no `pid`. After each test, disarm and wait for «at rest» again.

| Test | What it does | What it must show |
|---|---|---|
| **T1** (red first) | `run(request)` at rest, then disarm and arm a second time | both arms are `Ok` |
| **T2** | `arm_with`; the closure records `hotkey_live()` and returns the real check | recorded `true`, arm `Ok` |
| **T3** | `arm_with`; closure returns `false` | `stopped`; nothing armed; «at rest» reached again |
| **T4** | `arm_with`; closure runs `stop_all`, then returns `true`. Again with a disarm of the same token | `not_armed` both times; no token stored |
| **T5** (`controls.rs`) | set the two flags to all four combinations, then reset | `controls_live()` true only for both |

Order of work:

1. Add T1 alone. Run it on the current code. Paste the failure: it must be the «no kill switch or input tap» refusal.
2. Make the fix, add T2–T5, run everything green.
3. Run each mutation, paste its failure, revert it:
   - read moved back before `request_arm()` → T1 and T2 red;
   - `latch.arm` given `true` instead of the read → T3 red;
   - `&& TAP_LIVE` removed from `controls_live()` → T5 red;
   - `Some(ticket)` replaced by `None` → T4 red.
4. Build the release helper. Run two real helpers and repeat: A arm ok, B busy, A disarm, B ok, A busy. Then stop both.
5. Run `bun run check`.

If the PC cannot be reached, STOP and report. Do not call the task done on reading alone.

### Left out

The earlier «Round 2 (code)» review also found these. They are still in the code. The refusal hid them: **once arms succeed, number 2 becomes reachable.** Each needs its own task.

1. **One lost arm message breaks every later arm** (`controls.rs:269-274`, `:298`). A timed-out request stays in the queue, so later answers go to the wrong request. Also, `drain(..1)` panics on an empty queue.
2. **A token can briefly exist without its hotkey** (`controls.rs:364-372`). Release reads «empty» and «in flight» separately, and an arm can finish between the two reads. The hotkey is then re-registered, but a failure is ignored. The input hooks still stop the session.
3. **The 1 s timer does not retry a lost release itself** (`tray.rs:399-405`).

## Execution

## Review
