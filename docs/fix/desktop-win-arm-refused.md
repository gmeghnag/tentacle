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

*— deepseek, 2026-12-03*

As-built, in the plan's order. Everything below ran on the Windows test PC, in
the signed-in desktop session (a one-shot `schtasks … /it` task, so the helper
really gets a desktop); nothing here is read-only reasoning.

### 1. The load-bearing check, before any edit

T1 alone, on unmodified `main` (`cargo test`, the bin's test binary):

```
test wire::tests::t1_two_arms_in_a_row_both_succeed ... FAILED
assertion `left == right` failed: the first arm must be accepted
  left: Err(Failure { code: "stopped", message: "the helper has no kill switch or input tap: nothing may be armed" })
 right: Ok(Object {})
```

That is the reported symptom, word for word: the check reproduces.

Run over plain ssh instead, the same test panicked earlier with
`the desktop controls never came up: run this on a signed-in desktop` — exactly
decision 4's guard (a session-0 ssh helper has no hotkey and no hooks), so the
interactive session is what the tests need, and the panic message is the one to
give the next person.

So the load-bearing assumption held where the plan says it must: the only thing
missing at the old read was the registration the arm itself asks for.

### 2. The fix

`native/desktop-win/src/wire.rs`:

- `arm` is now `arm_with(spec, probe::controls_live)`; `arm_with` is the private
  body and takes the check as `impl FnOnce() -> bool` (`wire.rs:329-336`).
- The read left the top of the function and sits immediately AFTER
  `controls::request_arm()` succeeded, outside `with_latch`
  (`wire.rs:387-394`), so a test's closure can take the latch itself. The
  `armed` struct, `begin_in_flight()`, `group_take_armed()` and
  `request_arm()` are unchanged and in the same order — the mark is still taken
  before the moved read, which is what keeps a stop during the arm visible.
- No environment variable, no public switch, no new failure code.

`native/desktop-win/src/controls.rs`: no production change (T5 only).

### 3. Tests (red first, then the failure modes)

All five are new. T1 was written and run alone first (§1).

| Test | Where | Shows |
|---|---|---|
| `t1_two_arms_in_a_row_both_succeed` | `wire.rs` | arm ok · disarm · arm ok, both through `protocol::parse` → `run` |
| `t2_the_read_happens_after_the_arm_asked_for_the_controls` | `wire.rs` | the closure records `hotkey_live()` = `true` at the read, arm `Ok` |
| `t3_a_missing_control_still_refuses_the_arm` | `wire.rs` | closure `false` → `stopped`, nothing stored, at rest again |
| `t4_a_stop_during_the_arm_leaves_nothing_armed` | `wire.rs` | `stop_all`, then a disarm of the same token, inside the closure → `not_armed` both times, nothing stored |
| `t5_the_gate_needs_both_controls` | `controls.rs` | all four flag combinations; `controls_live()` true only for both |

Shared set-up (the plan's): ONE `SERIAL` lock (the latch, the group and the
controls are one set of globals), `controls::start()` once in a `OnceLock`, wait
≤ 5 s for `hotkey_report() && tap_report()` (panic, or `SKIPPED: no desktop
controls` when `CI` is set), and `at_rest()` (≤ 5 s, then it THROWS) before and
after every arm. No fixed sleep anywhere.

Green, final state (`cargo test`, whole crate):

```
18 passed (lib, was 17 + t5) · 4 passed (bin, t1–t4) · 20 passed (group) ·
17 passed (icon) · 17 passed (pure) · 0 failed
```

### 4. Mutations (each applied, run, reverted)

| Mutation | Result |
|---|---|
| read moved back before `request_arm()` | **t1 and t2 red**: `left: Err(Failure { code: "stopped", message: "the helper has no kill switch or input tap…" })`, `right: Ok(Object {})`. **t4 also red**: `left: Ok(Object {})`, `right: Err("not_armed")` — with the read that early the closure runs before the mark is taken, so a stop during the arm is invisible. Same refusal, second cost. |
| `latch.arm(armed, true, …)` instead of the read | **t3 red**: `left: Ok(Object {})`, `right: Err("stopped")` — a missing input tap arms anyway. |
| `&& TAP_LIVE` dropped from `controls_live()` | **t5 red**: `left: true`, `right: false` (hotkey true / tap false). |
| `Some(ticket)` → `None` | **t4 red**: `left: Ok(Object {})`, `right: Err("not_armed")` — the stop during the arm lands a token. |

### 5. Two real helpers (the plan's step 4)

Debug binary of the fixed sources, two helper processes in the interactive
session, a driver writing one JSON line per step:

```
A probe: ok          B probe: ok
A arm   -> ok        B arm   -> refused busy
A disarm-> ok        B arm   -> ok
A arm   -> refused busy
exit 0 · exit 0
```

That is the scratch fix's after-state the Context cites, on the real binary.
Both helpers exited 0, no `tentacle-desktop` process was left, and the
scheduled task was deleted.

### Drift from the Implementation (and why)

1. **Step 4 ran the debug binary, not a release one.** The debug build was
   already on the PC and the multi-process path is identical code; a release
   build adds only the profile/lto, which CI does
   (`.github/workflows/build.yml`). Unverified in this task: the release
   profile of this crate on Windows.
2. **Changelog: none**, as this doc's metadata says — the bug arrived with
   fix/desktop-indicator-single-win, whose fragment
   (`changelog.d/desktop-indicator-single-win.fixed.md`) is still unreleased, so
   no release ever carried it. If the orchestrator wants a bullet anyway, it is
   a one-line `changelog.d/desktop-win-arm-refused.fixed.md` and belongs at
   merge, not here.
3. **No `cargo fmt`.** `cargo fmt --check` already fails at baseline on
   untouched files (`actions.rs`, `build.rs`, much of `controls.rs`), so
   formatting is not a gate for this crate; the new hunks follow the file's own
   style.
4. Nothing else drifted: no TS, no schema, no `PROTOCOL_VERSION`, so no
   `protocol.json` regeneration and no Biome run (no file Biome checks changed).

### Notes for Review

- The refusal path still gives the keys and the lock back (t3 asserts «at
  rest»), so a refused arm leaves no hotkey behind — W11's second half, now
  covered for the controls case too.
- `probe.controls` still reports the start-up trial, not «registered now»: an
  idle helper has no hotkey, and that is by design (D1). Only the ARM's gate
  moved.
- The three out-of-scope bugs under «Left out» are unchanged. Number 2 is now
  reachable, as the plan warned; T1 arms twice in a row and T4 arms under a
  concurrent disarm, and neither showed it.

## Review

*— claude-opus-5-5, 2026-12-03* — fresh context, same model family as the planner (not the executor, DeepSeek).

**Verdict: APPROVE** (no HIGH/MEDIUM finding).

**Gate (this Mac):** `bun run lint` clean (3142 files, 0 issues); `bun run typecheck` green. The diff touches no TS/JSON, so `bun test` is unaffected. **Not run here:** `cargo test` and the mutations. This Mac has no `cargo`, and the tests need a signed-in Windows desktop. Rust correctness and red/green rest on the executor's Windows logs (Execution §3–§5) and on the static checks below.

**Premise table:**
| Premise | Result |
|---|---|
| read at old `wire.rs:350` before `request_arm()` | TRUE (diff removes it) |
| `latch.arm` checks the stop/disarm mark before the controls (`latch.rs:149-160`) | TRUE |
| `probe::controls_live` = `controls::controls_live` = `HOTKEY_LIVE && TAP_LIVE` (`probe.rs:158`, `controls.rs:105`) | TRUE |
| CI runs `cargo test` on Windows (`build.yml:197`) | TRUE |

**Attacks tried:**
1. *Test isolation (§9):* `wire.rs` tests start the REAL pump, while `controls.rs` tests assume "no pump thread runs in this process" (`controls.rs:782`) and use a DIFFERENT `SERIAL`. No problem: `wire` lives only in the bin (`main.rs:11`) and `controls` in the lib (`lib.rs:25`), so each runs in its own test process. Nothing found.
2. *A stop that lands between `request_arm()` and the read:* the ticket is taken before both, and `latch.arm` tests it first, so the result is `Stopped`. T4 pins this, and the executor's mutation 1 also turned T4 red. Nothing found.
3. *Can a test switch fake a control in production?* `arm_with` is private, and `arm` always passes `probe::controls_live`. No env var or flag was added. Nothing found.
4. *Privacy:* no IP, user name, host name or key path in the diff or the doc. Nothing found.
5. *Vacuity of T2:* with the read before `request_arm()`, the recorded `hotkey_live()` is false, so T2 is red. That matches the executor's mutation log, but it was not re-run here.

**Holds:** the one-line move matches the plan, and no §7 invariant is weakened (it still fails closed: T3 still refuses and gives everything back). The "Left out" bugs are unchanged. #2 is now reachable and needs its own task soon.
**Executor:** stayed in scope, showed T1 red first, logged 4 mutations and a two-process run. It openly noted the drift to a debug build and the missing `cargo fmt`.
