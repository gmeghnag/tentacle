# fix/desktop-indicator-single — One desktop icon, whatever the number of tentacle processes

> **Status:** implementation (APPROVED 2026-12-02, owner delegated the details)
> **Branch:** `fix/desktop-indicator-single`
> **Type:** fix · **Size:** M · **Blast:** load-bearing (the stop path is a safety control) · **Suited:** Opus plan + mandatory fresh-context Opus review, Sonnet exec
> **Changelog:** `changelog.d/desktop-indicator-single.fixed.md`: «**One desktop icon, not one per tentacle process.** The menu bar (macOS) and tray (Windows) show a single tentacle icon. Only one process can control the desktop at a time, so its Stop stops everything.»

## Context

*— claude-opus-5-5, 2026-12-02*

**What the owner saw** (02/12 ~16:40): 4–5 identical tentacle icons in the menu bar, «credo di avere troppi tentacle installati».

**Why.** Each tentacle process starts its own helper, and each helper draws its own icon:
- the link is created once per `serve` (`packages/cli/src/serve.ts:681`) and once per TUI worker (`packages/cli/src/worker.ts:439`); the helper is started at once, by `ready()` (`packages/cli/src/desktop-link.ts:452-466`);
- macOS: every helper creates a status item (`main.swift:67`, `StatusItem.swift:26`);
- Windows: every helper adds a tray icon (`controls.rs:121`, `tray.rs:69`).

**Words used below.** A *token* is the permission to act that TS gives a helper. A helper is *armed* while it holds a live token. The *latch* is the helper's list of tokens.

**What is duplicated, and does it matter?**

| Thing | macOS | Windows |
|---|---|---|
| Latch | One per helper (`main.swift:64`). | One per helper (`state.rs:80`). |
| Menu Stop | **Stops its own helper only** (`Control.swift:461` → `:389` → its own latch). | **Same** (`tray.rs:263` → `state.rs:104`). |
| Hotkey | One per helper. They do not fight: the SDK header says the event goes «to all registrants» (`CarbonEvents.h:15405-15406`) and we register non-exclusive (`Control.swift:576-583`). It already stops every helper. | `RegisterHotKey` at start (`controls.rs:95`). Windows documents that a second registration of the same keys **fails**. Then `live()` is false (`controls.rs:69-71`), so a second helper can never arm (`wire.rs:344`, `latch.rs:87`). **They fight.** Not yet measured: step S0. |
| Person's own input | One session-wide, listen-only tap per helper (`Control.swift:494-497`). Each armed helper stops itself. No fight. | One pair of low-level hooks per helper (`controls.rs:92-93`). No fight. |
| «One session at a time» (`busy`) | Checked inside one helper (`Control.swift:123`). **Two helpers can both be armed.** | Same (`latch.rs:94-100`). |
| Our own typing seen by another helper | Ignored: all builds use the same marker (`Control.swift:265-274`). | Ignored: injected flag (`controls.rs:188`, `:198`). |

So there are two bugs. The visible one is the extra icons. The serious one is that **two processes can be armed at once, and a menu Stop reaches only one of them**. The D3b review had already noted it: «the one-session rule does not hold across helpers» (`docs/feat/desktop-control-d3b.md:392`).

**Repro** (this Mac, 2026-12-02, read-only). `pgrep -fl tentacle-desktop` lists 8 processes: 4 helpers, each a wrapper plus its child (`main.swift:33-39`). Their parents are two daemons and two TUIs:

```
6666  …/bin/tentacle daemon …            → helper 6668 → 6669
45219 tentacle                           → helper 45222 → 45223
53019 .tentacle/bin-main/tentacle daemon → helper 53025 → 53026
60158 tentacle                           → helper 60162 → 60163
```

Not measured: two helpers armed at once on the real desktop. Arming them by hand would skip the person's consent. The red test for it is in Tests (M1).

## Implementation

*— claude-opus-5-5, 2026-12-02*

### Load-bearing assumption

**If at most one process can be armed, then that process's own icon, menu and stop code already cover every live token.** No stop message has to travel between processes, so none can get lost.

Facts it rests on:
- A token exists only in a helper's latch, and only `arm` adds one: macOS `Control.swift:107-128`, called from `armResult` (`main.swift:323`) through `armOutcome` (`Control.swift:598`); Windows `latch.rs:86-104`, called from `wire.rs:345`. That is one door to guard per OS.
- All in-process stops already go through `stopAll` / `clearAll` / `collectExpired` (`Control.swift:389`, `:474`, `:524`) and `with_latch` (`state.rs:92`). They stay as they are.
- The OS gives up a file lock (macOS `flock`) or a named object (Windows) when its process dies, even on a crash or a kill.
- TS already handles a refused arm: nothing is stored and nothing acts (`desktop-leases.ts:199-201`). It already says «another session is controlling the desktop» for `busy` (`desktop-wire.ts:510`). **No TS change, no wire change.**

### Preconditions

- The helper dies with its tentacle: stdin EOF (`main.swift:72-75`, `wire.rs:69-79`) or parent death (`Disclaim.swift:102`). When the helper dies, TS ends every lease (`desktop-link.ts:128`, `:360-365`).
- A helper whose probe is not usable is killed by the link (`desktop-link.ts:421-423`), so it does not stay and own the idle icon.
- **Trust rule to keep:** the model cannot extend its own lease (`Control.swift:289-291`, `desktop-leases.ts:14-16`), and a shell command the model runs must not gain what the helper has (`Disclaim.swift:7-11`). So other processes of the same user are not trusted.
- `arm` runs off the main thread (macOS: detached Task, `main.swift:132`; Windows: worker thread, `wire.rs:62`), so it may wait a little.
- On Windows a `once` token leaves the latch before its action runs (`latch.rs:129-131`, `wire.rs:250-280`). An empty latch does not yet mean «finished».

### Design

#### Options weighed

| Option | Verdict |
|---|---|
| **A. Leader + followers over a local socket.** One helper shows the icon for all; followers send it their tokens; it sends stops back. | Rejected. A stop must reach every process and be confirmed. «+10 min» would cross processes, so any program of the same user could fake it and lengthen a lease. A fake leader could also hide the icon while the desktop is being controlled. |
| **B. One per-user status agent.** | Rejected. Same problems as A, plus a new process to install, start, update and grant. |
| **C. One armed process at a time; the armed process shows the icon itself.** | **Chosen.** It is the existing «one session at a time» rule (`Control.swift:91`), made true for the whole user session. Locks can only *refuse* an arm. They can never extend, hide an armed icon or lose a stop. |

#### How it works

Three locks, shared by all helpers of one user session:

| Lock | Who holds it | What it means |
|---|---|---|
| `armed` | One helper, while it is armed, arming or finishing an action | The right to hold tokens. Nobody else can arm. |
| `busy` | Shared. A helper from its arm until 10 s after its last token ended | «I just acted.» Keeps the struck or calm icon in one place. |
| `idle` | One helper | The right to show the resting icon. |

**When a helper shows its icon.** One pure function, the same in Swift and Rust, evaluated on every tick and after every change:

```
show = armed || (!othersArmed && (iAmBusy || (iOwnIdle && !othersBusy)))
```

- `iOwnIdle`: try to take `idle` when `armed || (!othersArmed && (iAmBusy || !othersBusy))`; release it otherwise. So the icon stays with the last process that acted and does not jump at every action.
- Seeing `othersArmed` ends my own `busy` period.
- **An armed helper always shows its icon. No lock and no other process can hide it.**

**Arming, in this order.** Any failure undoes the earlier steps.
1. Take `armed`. If someone else has it, retry for up to 500 ms (a short check by another helper must not count), then refuse `busy`. A lock *error* also refuses: `not_armed` on macOS, `stopped` on Windows (its code for missing controls, `wire.rs:352`).
2. Show the icon and wait for the UI thread to confirm (at most 1 s). Not confirmed → refuse, same codes.
   - macOS: the status item exists and its button has a window.
   - Windows: the pump thread registers the hotkey, then adds the icon. Hotkey refused → refuse the arm. `Shell_NotifyIcon` failing (Explorer restarting) does **not** refuse, as today; retry on each tick.
3. Put the token in the latch, with the existing checks unchanged.

**Releasing.** `armed` is released when the latch is empty **and** no arm or acting op is in flight (a counter kept under the latch's own lock; every Windows acting op counts itself from before `take` until it ends). On Windows the pump unregisters the hotkey first, then releases `armed`, so the next process finds the keys free. If the pump's wake-up is lost, the 1 s tray timer does it.

**Never wait for a lock while holding the latch lock.** A stop must never wait on the retry.

**macOS locks.** `flock` on files in `<home>/Library/Application Support/tentacle-desktop/`.
- Home comes from `getpwuid(getuid())`, not from `$HOME` or the config dir: two config dirs must still share one icon. There is no environment override (it would let a helper leave the group). Tests pass the folder to the constructor.
- Folder 0700, files 0600, opened with `O_NOFOLLOW | O_CLOEXEC`. A launched app must not inherit a lock.
- On every tick the `armed` holder compares its file with the one on disk (inode). Replaced or deleted → `stopAll(controls-lost)`.

**Windows locks.** Named objects `Local\tentacle-desktop-armed`, `-busy`, `-idle` (`Local\` = this login session).
- Holding = the handle from `CreateMutexW` without `ERROR_ALREADY_EXISTS`. «Is someone holding it?» = `OpenMutexW` succeeds.
- `ERROR_ACCESS_DENIED` counts as «held by someone» (an elevated tentacle).
- `busy` is shared, so holding it needs only a valid handle.

**Windows hotkey.** Today all helpers hold it forever. New:
- **At start:** register, then unregister at once, to learn whether it *can* be had. This answers the probe. If it fails, retry for 500 ms; if the `armed` object exists, another new helper owns the keys for now → report it as available.
- **At arm:** register for real. `arm`'s `controls_live` uses *only* this real state, so a wrong guess at start costs a refusal, never an arm without a kill switch.

**macOS hotkey and tap, Windows hooks:** unchanged, one per helper.

**Menu.**
- Rows, Stop, +10 min and the marked-click guard are unchanged. All of them act on the local latch, which now holds every live token.
- Windows picks the *oldest* token today (`state.rs:137`, `:202`). Change both to the soonest-expiring one, like macOS and the icon.
- Hiding while the menu is open closes the menu first.
- macOS hides by removing the status item and shows by creating it. `isVisible` is not used, because macOS remembers it across processes of the same name.
- Set `autosaveName` so every process asks for the same place in the bar.

#### Orchestrator decisions

The owner delegated the details. None of these weakens an AGENTS §7 trust rule.

1. **Option C.** The brief also allowed two armed processes listed in one menu. With C the list always has one session, so «lists every armed session» and «stops every process» hold because no second one can exist. **What changes for the user:** while process A is armed, an arm from process B is refused with «another session is controlling the desktop». Two sessions inside one daemon already get this today. A key press or click by the person ends A's lease, so a block that lasts needs A to be driven from the phone or by a schedule.
2. **No message of any kind between helpers**, so no cross-process extend to fake.
3. **A lock error refuses the arm** (fail closed). Rejected: arming anyway, which brings the bug back silently.
4. **The struck icon stays 10 s in the process that was stopped**, unless another process arms first.
5. **Implementation APPROVED.**

### Files

Steps in order. Each ends with its own tests green.

- **S0 (Windows, no edit).** On the PC, build `main`, run two helpers, probe both. Record in Execution whether the second reports `controls.hotkey: false`. If it reports true, STOP: the Windows hotkey part of this plan is wrong.
- **S1 macOS** (`native/desktop-mac/`)
  1. `Sources/TentacleDesktop/IndicatorGroup.swift` (new): the pure `show` and `idle` rules, the lock protocol, the `flock` implementation.
  2. `Control.swift`: the latch's in-flight counter and release; `armOutcome` takes the lock and waits for the icon; `refresh()`/`tick()` apply the rule; the inode check.
  3. `main.swift`: build the group, `await` the arm.
  4. `StatusItem.swift`: optional item, `show()` / `hide()`.
  5. `Tests/TentacleDesktopTests/IndicatorGroupTests.swift` (new), `ControlTests.swift`.
- **S2 Windows** (`native/desktop-win/`)
  1. `src/group.rs` (new, pure rules, builds on any host), `src/lib.rs`.
  2. `src/sys.rs` (`CreateMutexW`, `OpenMutexW`), `src/group_os.rs` (new, named objects).
  3. `src/state.rs`, `src/wire.rs`, `src/controls.rs`, `src/tray.rs`.
  4. `tests/group.rs` (new), and unit tests in `controls.rs`.
- **S3** `changelog.d/desktop-indicator-single.fixed.md`. Update the comment at `Control.swift:91` and the header of `latch.rs` to name the cross-process rule.

Not touched: anything under `packages/`, the helper wire, `HELPER_PROTOCOL_VERSION`.

### Failure modes

| Case | What happens |
|---|---|
| Idle-icon owner exits while others live | The OS frees `idle`. Another helper shows the icon at its next tick (0.5 s macOS, 1 s Windows). Nothing is armed, so nothing is hidden. |
| Armed helper exits or crashes | Its tokens, its icon and `armed` go together. TS ends the leases. No blind window, because the icon and the tokens were in the same process. |
| Armed helper hangs | It keeps `armed`; others get `busy` until it dies or wakes. Its lease cannot expire while it hangs, as today. Nobody else acts meanwhile. |
| Two helpers arm at the same moment | The OS gives `armed` to one; the other gets `busy`. |
| Old and new helpers together (before old tentacles restart) | The old one ignores the locks: it keeps its own icon and its own Stop, as today. **Until then a menu Stop on either does not stop the other.** On macOS ⌃⌥⎋ and any input stop both. On Windows any input stops both; the old one holds the hotkey, so the new one refuses to arm. Ends when the old processes restart; the orchestrator tells the owner. |
| New helpers of two different builds | Same lock names and meaning. Never rename them: a test pins the names. |
| Another program takes `armed` | Arms are refused. It cannot arm, extend or hide anything. |
| Another program takes `idle` or `busy` | No resting icon. An armed icon still shows. |
| Lock folder unwritable, or the file replaced | Arm refused. If already armed: `stopAll(controls-lost)`. |
| Stop while an arm is in step 1 or 2 | No token exists yet, so nothing is stopped; as today for a stop just before an arm. |
| Expiry in the latch, then an extend (a re-arm) | If another process armed in between: `busy`, and TS closes the lease (`desktop-leases.ts:177`). |
| Icon moves between processes | Up to one tick with two icons. Never zero while armed. |
| Two processes each acted in the last 10 s, the second too briefly for the first to notice | Two resting or struck icons for at most 10 s. Nothing is armed. Accepted. |
| Two users, or two Windows login sessions | Separate locks (home folder / `Local\`), one icon each. |

### Tests

Red before green, red on the assertion (stub the new types so the code compiles).

**Pure rules (Swift and Rust, same table)**
- **T1** Truth table of `show` and of `idle`, all inputs. Invariant: `armed` ⇒ `show`. *Mutation: drop `armed ||`.*
- **T2** Simulation: 5 fake helpers on in-memory locks, fixed random seed, steps arm / disarm / stop / expire / crash / tick. After every step: at most one armed, and every armed one shows. After 12 s of quiet ticks: exactly one icon. *Mutation: never release `idle` → two icons.*

**macOS**
- **M1** (the bug) Two `DesktopControl`s with two latches on one lock folder: the first arms; the second must be `busy`. Red today: both arm.
- **M2** After each of `disarm`, `stopAll`, expiry by `lookup`, expiry by tick and tap loss, the second can arm. *Mutation: remove one release.*
- **M3** A second token or a re-arm in the same helper is still allowed. Ending one of two tokens keeps `armed`.
- **M4** Icon not confirmed → arm refused, latch empty, lock free. Lock error → refused.
- **M5** `stopAll` returns at once while an arm is in its 500 ms retry. *Mutation: retry under the latch lock.*
- **M6** A child process holding the lock (`/usr/bin/lockf`, if it uses `flock`; check first) blocks the arm; killing it frees it. A child started while we are armed does not keep the lock after we release (`O_CLOEXEC`).
- **M7** Lock file replaced while armed → every token `stopped{controls-lost}`.
- **M8** Lock names and folder pinned.

**Windows** (`cargo test` on the PC through `.tentacle/tmp/desktop-control-d5/`; own remote folder `tentacle-single`)
- **W1** Same as M1–M3 and M5, with real `Local\` objects under a test-only name prefix passed to the constructor.
- **W2** While a `once` op is running (its token already taken), another holder is still refused. *Mutation: drop the in-flight count.*
- **W3** `arm` is refused when the real hotkey registration failed, even if the start-up trial had passed.
- **W4** Release order: hotkey unregistered before `armed` is freed.
- **W5** Menu and tooltip name the soonest-expiring token.

**Real checks before «done»**
- macOS: 4 helpers from the new build → one icon; owner's glance on the real bar (the orchestrator arranges it): idle, active, struck, icon passing between two processes, position stable.
- Windows PC (light load, may be in use): two helpers → one tray icon, both report `controls.hotkey: true`; arm one → the other gets `busy`.
- Gate: `bun run desktop:test`, `cargo test` on the PC, then `bun run check`.

### Notes / debt

- **Found, not fixed here (Windows):** a stop does not interrupt typing already in progress. `input::type_text` / `keys` never look at the latch again (`wire.rs:264`, `:270`); macOS checks before each key (`Input.swift:239`, `:279`). Deserves its own task.
- Not checked on this branch: the Windows hotkey refusal (S0) and the icon's position after it passes between processes (owner glance). The PC was not reachable from the planner's session: the `ssh` command needed an approval.

## Execution

*— claude-sonnet-5-5, 2026-12-02*

**Status: S1 (macOS) DONE; S2 (Windows) NOT DONE; S0 NOT RUN.** The PC is not reachable from this session: `ssh` needs an approval that a non-interactive run cannot get, and there is no `cargo` on this Mac. The Windows part is load-bearing and cannot be compiled here, so I did not write it blind. **Decision needed:** run S0 on the PC (does the second helper report `controls.hotkey: false`?), then give S2 to a session that can build and test on the PC.

**Load-bearing check (re-run on macOS).** The one door for a token is `ActionLatch.arm` (`Control.swift`), reached only through `armOutcome` (`main.swift` `armResult`). Every removal goes through `disarm` / `lookup` / `clearAll` / `collectExpired` / `dropExpiredLocked`. Holds, no contradiction found.

**As built (S1).**
- `IndicatorGroup.swift` (new): pure `indicatorShow` / `indicatorWantsIdle`, the `GroupLocks` protocol, `IndicatorGroup` (per-helper state, `evaluate()`, `takeArmed` with a 500 ms real-time retry, `releaseArmed` with the 10 s busy tail), `FlockLocks` (passwd home, folder 0700, files 0600, `O_NOFOLLOW|O_CLOEXEC`, inode check; `busy` is a shared flock).
- `Control.swift`: `ActionLatch` gets `inflight` + `onIdle` (called under the latch lock, only to `flock(UN)`; it never waits). Every removal path calls it. `DesktopControl` takes `group` / `iconConfirm`; `refresh()` hides or shows through the rule; `tick()` (now internal) stops everything with `controls-lost` if the armed file was replaced. `armOutcome` is `async`: controls, `takeArmed` (busy / not_armed), icon confirmed (≤1 s, polled), latch. The retry never runs under the latch's lock.
- `StatusItem.swift`: the item is optional; `show()` creates it (with `autosaveName`), `hide()` cancels the menu then removes it.
- `main.swift`: builds the group with `FlockLocks()`, awaits the arm.
- No TS, wire or protocol change; no `protocol.d` note.

**Drift.** (1) With no group (`group: nil`, tests only) behaviour is the old one; `confirmIcon` returns true when there is no indicator. `main.swift` always builds both. (2) `iconConfirm` is an injectable closure so M4 needs no UI. (3) The T2 simulation did not catch «never release idle» (the rule still gives one icon, but it jumps back to the old holder). The assertion «the icon stays with the last helper that acted» in `testTheIconStaysWithTheLastHelperThatActed` catches it. (4) The Windows `menu: soonest-expiring token` change is not done.

**Tests** (`swift test`, 93 pass, 0 fail): `IndicatorRulesTests` (T1, T2), `IndicatorGroupTests` (M1–M8 and the icon-stays test); `ControlTests.testArmReadsTheControlsLive…` made `async`. The M6 child is `/usr/bin/perl` with `flock` (BSD `lockf` not checked).

**Mutations (each red, then reverted):**
- T1: drop `armed ||` from `indicatorShow` → `testShowAndIdleTruthTable` failed (22 assertion failures). T2 alone does not catch it (an armed helper is also busy): equivalent mutant there.
- Never release `idle` → `testTheIconStaysWithTheLastHelperThatActed` failed (2 assertions). T2 passed under it.
- M1: `takeArmed` always true → `testASecondHelperCannotArmWhileTheFirstIs` failed.
- M2: drop the release in `disarm` → `testEveryWayToEndTheLastTokenFreesTheNextArm` failed on «disarm».
- M5: latch lock held for the whole arm → the test never returned (self-deadlock, killed): red by hang, not by assertion.
- Not run: M2 for the other four ways, M3, M4, M7 mutations.

**Not verified.** The real status item on the bar (4 helpers → one icon; position stable after it passes between processes): owner's glance, arranged by the orchestrator. `hide()` / `show()` and `isShown` run only in a real app, so no test covers them.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-02*

Honest order note: I edited the code first and showed «red» by mutation afterwards (reverting each fix), not by running the new tests on the old code.

- **HIGH 1 (stop then take):** `ActionLatch` has `stopSeq` (bumped by every `clearAll`); `IndicatorGroup.takeArmed(cancelled:)` returns `.busy` without trying the lock once a stop landed since the arm began (`armOutcome` passes `stoppedSince(since)`). The retry is 100 ms (`armRetrySeconds`), not 500 ms.
- **HIGH 2 (token back after disarm/stop):** `beginArm()` returns a sequence; `disarm` (while an arm is in flight) records the token, and `latch.arm(…, since:)` refuses (`not_armed`, «stopped while arming») if a stop or a disarm of that token happened since. `endArm` then releases the lock (empty latch).
- **MEDIUM 3 (looks collide):** `armed`/`idle` are looked at with `LOCK_SH`; `busy` (held shared) needs `LOCK_EX`, so a refusal is believed only after 4 tries 2 ms apart (also in the own-hold path of `othersBusy`).
- **Test gap:** M2 gains «expiry by live» and «expiry by isArmed» (the `dropExpiredLocked` path). The wrong T2 mutation comment is replaced.
- **MEDIUM 4 (S2, Windows):** NOT done (no PC access in this run; unchanged from the Execution status above).

Tests added: `testAStopOfTheWaiter…`, `testACancelledWaitDoesNotTakeAFreeLock`, `testADisarmOrAStopDuringTheIconWaitIsNotUndone`, `testLooksOfOtherHelpersAreNotMistakenForHolders`; M5's sleep 100→30 ms. `swift test`: 97 pass, 0 fail.

Mutations (each red, then reverted): ignore `cancelled` → `testACancelledWait…` red; drop `since:` from the final arm → disarm and stop rows of `…DuringTheIconWait…` red; probe with `LOCK_EX` → 26 false positives; busy confirm 3→0 → 34 false positives; remove release in `dropExpiredLocked` → «expiry by live» row red. Not measured with real processes at 0.5 s ticks.

### Fix round 2

*— claude-sonnet-5-5, 2026-12-02*

Review round 2 has one blocking finding: MEDIUM «the Windows half (S2) is missing». The reviewer says the fixer cannot do it without PC access, and this run has none (the PC access is given by the orchestrator in the run's brief, and it was not). No code changed, no tests run, no mutations. The LOW findings were left alone (not blocking).

Decision needed from the orchestrator: give the next run PC access, or move S2 (and S0's `inputTap:false` design question) to its own task and cut it from this one.

## Review

### S0 (orchestrator, on the PC)

*— claude-opus-5-5 (orchestrator), 2026-12-02*

Owner OK'd two helpers on the Windows PC. `native/desktop-win` built from `main` (release), two helpers started in the interactive session 1 (one-shot `schtasks /it` task, PowerShell driving both over live pipes, B started 1.5 s after A, both alive together for ~8 s), `probe` on each:

- A: `controls {hotkey:true, inputTap:true}`, `state ok`, session 1, `WinSta0\Default`.
- B: `controls {hotkey:false, inputTap:false}`, `state ok`, same session.

**The second helper reports `hotkey:false` → the plan's Windows hotkey premise HOLDS; S2 may proceed.** Not foreseen by the plan: B's `inputTap` is ALSO false — the second low-level hook fails too. S2 must state what that means for B's «own input stops it» path (a second helper cannot see the person's input) and cover it in the design (only the icon holder needs the tap, or it is a gap to close). Both helpers exited cleanly; no tentacle-desktop process left on the PC.

**For S2's executor:** the orchestrator gives the Windows test-PC access in the run's brief (not in the repo). Interactive-session runs need a one-shot `schtasks /it` task — over plain ssh the helper is in session 0 and answers `no_desktop`. Light load, never reboot or log off, delete the scheduled task afterwards.

### Review round 1

*— claude-opus-5-5, 2026-12-02* (fresh context; same model as the planner, different from the executor)

**Verdict: REQUEST-CHANGES.** The main bug is fixed on macOS: two helpers can no longer be armed together. Four things block.

1. **HIGH: a Stop can be followed at once by another process taking control.** `Control.swift:686`, `IndicatorGroup.swift:119`. A is armed and B's arm is waiting in its 500 ms retry. The person presses ⌃⌥⎋. A stops and frees the lock, then B takes it and arms. I ran this with the stop sent to both helpers: B's result was `armed`, with a live token. The wait was meant for short checks by other helpers, but it also waits out a real holder. The plan calls this «as today», but today B does not wait for A. Fix: every stop cancels this helper's arms in flight (a stop counter in the latch, checked in `latch.arm`), and the retry gets much shorter, because a menu Stop on A never reaches B.
2. **HIGH: a token removed during its own re-arm comes back.** `Control.swift:699`. The arm now has a wait in the middle (the icon, up to 1 s). If `disarm` or the kill switch lands there, the token is removed and then stored again as new. I ran both: the token was live again after each. If TS's `disarm` has already arrived, nothing removes the token until it expires. The icon then says «controlling» and every other process gets `busy`. Before this branch the arm had no wait in the middle. Fix: a disarm or a stop cancels an arm in flight for that token.
3. **MEDIUM: helpers mistake each other's checks for real locks.** `IndicatorGroup.swift:250`, `:311`. To check a lock, a helper takes it for a moment. Another helper checking at that moment sees it as held. Then the icon hides or moves with nobody armed, and `:156` can end the 10 s struck icon early. Measured with 5 groups (threads of one process, tick 5 ms, 100 times faster than real): 147 icon changes in 2,000 ticks at random times, 420 when the ticks line up. Not measured with real processes at 0.5 s. Fix: check `armed` with `LOCK_SH`; for `busy`, check again before believing it.
4. **MEDIUM: the Windows half (S2) is missing.** The approved Implementation includes it. Windows still shows one tray icon per process. S0 also found that a second helper has `inputTap: false`; the plan does not cover that yet.

**Test gap (MEDIUM):** removing the lock release in `dropExpiredLocked` (`Control.swift:229`) leaves every `IndicatorGroupTests` test green. Both `live()` and `isArmed` use that path, so a token that expires there could keep the lock, and no test would notice. Also, the comment above T2 claims a mutation that T2 does not catch (Execution says so).

**Gate:** `bun run desktop:test` 93 pass, 0 fail. `lint` and `typecheck` clean. Full `bun run test` not run.

**Mutations, all reverted (`git status` clean before this section):** caught: release in `clearAll`, `lookup` and `collectExpired`; the replaced-file check; the icon refusal; releasing with a token left. Not caught: `dropExpiredLocked`. During the «token left» mutation, M6's close-on-exec check also failed, only because the lock was no longer held.

**Attacks that found nothing:** a lock-order deadlock (the group never calls the latch); a hide racing an arm (both run on the main thread, and the show comes after the lock); a lock inherited by a child (`O_CLOEXEC`); a replaced lock file (stopped within one tick).

**Not verified:** the real menu bar, `show()`/`hide()`, and whether removing the item makes macOS forget its place in the bar (owner's glance).

**Executor:** honest. It declared the missing Windows half and the mutations it did not run.

### Round 2

*— claude-opus-5-5, 2026-12-02* (same reviewer as round 1)

**Verdict: REQUEST-CHANGES, for one reason: the Windows half (S2) is still missing.** The macOS part passes: every macOS finding from round 1 is fixed.

| Round 1 finding | Now | How I checked |
|---|---|---|
| 1 HIGH: a waiting process arms after Stop | Fixed for ⌃⌥⎋; the wait is 100 ms instead of 500 | ⌃⌥⎋ sent to both helpers, two timings: in both, nothing was left armed. Stop check and cancelled wait broken together: 3 tests fail |
| 2 HIGH: a removed token comes back | Fixed | disarm and Stop during a re-arm: both refused, and a later arm works. Disarm check broken: test fails |
| 3 MEDIUM: icon flicker | Fixed | Same measurement as round 1: 147 → 1 and 420 → 2 icon changes. Shared look and repeated `busy` look each broken: test fails |
| 4 MEDIUM: Windows half missing | **Open** | The branch changes nothing in `native/desktop-win` |
| Test gap: `dropExpiredLocked` | Fixed | Release removed: the `live` and `isArmed` rows fail |

**Still open (MEDIUM):** S2 is part of the approved Implementation, and S0's `inputTap: false` is not in the plan. The fixer cannot do it without the PC. The orchestrator must choose: give the next run PC access, or move S2 to its own task and cut it from this one.

**Minor (LOW), none blocks:**
- A menu Stop on A, or a key press, still lets B arm if B's arm was already waiting (at most 100 ms). I saw both. After a key press, the next input stops B.
- If another helper is busy, one icon check takes about 9 ms on the main thread, with the group's lock held (`IndicatorGroup.swift`, `usleep`). A stop could wait that long.
- After your own Stop, a waiting arm is refused with «another tentacle process is controlling the desktop», which is the wrong reason.
- Two new tests rely on fixed sleeps (20 and 40 ms), against AGENTS §9: on a loaded Mac the stop could come before the arm starts, and the test would fail.
- The comment on `takeArmed` and the plan still say 500 ms.

**Gate:** `bun run desktop:test` 97 pass, 0 fail. `lint` and `typecheck` clean. Full `bun run test` not run. All code edits reverted (`git status` was clean before this section).

**Not tried:** breaking the retry in `othersBusy` for a helper that holds `busy` itself. **Not verified:** the real menu bar.

### Orchestrator decision O-split-win (2026-12-02)

*— claude-opus-5-5 (orchestrator), 2026-12-02*

Review r1/r2 asked how S2 (Windows) gets the test PC. Decision: **this branch is S1 (macOS) only**; S2 moves unchanged to `fix/desktop-indicator-single-win`, queued after this merge, run by an executor that has the Windows test PC. A reviewer judges this branch against S1 and the shared plan; the missing Windows slice is closed by this decision, not by code. The S0 finding (second helper: `hotkey:false`, `inputTap:false`) travels with S2.

### Round 3

*— claude-opus-5-5, 2026-12-02* (same reviewer as rounds 1 and 2)

**Verdict: PASS for macOS (S1), the scope set by O-split-win.**

- **Windows half missing (MEDIUM):** closed by the orchestrator's decision. Windows still shows one icon per process until `fix/desktop-indicator-single-win` is merged.
- **Code:** unchanged since round 2; the two commits since then edit only this doc. So there was nothing new to break, and I did not repeat round 2's mutations. Each of them made a test fail then.
- **Minor points (LOW) from round 2:** all five are still open. None blocks.
- **Changelog:** correctly names only macOS for the single icon. «Its Stop stops everything» has one small exception: an arm already waiting in another process can still win for up to 100 ms.

**Gate, run again:** `IndicatorGroupTests`, `IndicatorRulesTests` and `ControlTests`: 32 pass, 0 fail. `lint` and `typecheck` clean. The full macOS suite (97 pass) was last run in round 2, on this same code. Full `bun run test` not run.

**Not verified:** the real menu bar with several processes. The plan asks for the owner's look before «done».
