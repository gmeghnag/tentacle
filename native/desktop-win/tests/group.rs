//! The group's rules (docs/fix/desktop-indicator-single.md): at most ONE armed
//! helper, the armed one always shows its icon, and the resting icon stays with
//! the last helper that acted — whatever the number of processes.
//!
//! The Win32 locking is `group_os.rs`, exercised by `w1_*`/`w7_*` below with
//! real `Local\` objects under a test-only prefix. Everything else runs on the
//! pure trait, so the rules are testable anywhere. Each block names the mutation
//! that makes it red (AGENTS §9).
use std::sync::{Arc, Mutex};

use tentacle_desktop::group::{
    hotkey_report, hotkey_trial, indicator_show, indicator_wants_idle, may_release, Group, Locks,
    TakeArmed, ARMED, BUSY, IDLE,
};
use tentacle_desktop::latch::{Armed as Token, ArmRefusal, Kind, Latch};

// ---- the pure rules (T1) ----------------------------------------------------

/// T1: the `show` truth table. The invariant is the point: **armed ⇒ show**, so
/// no lock and no other process can hide an armed helper's icon.
#[test]
fn t1_the_show_rule_never_hides_an_armed_helper() {
    for others_armed in [false, true] {
        for i_am_busy in [false, true] {
            for i_own_idle in [false, true] {
                for others_busy in [false, true] {
                    // Mutation: drop `armed ||` → this row goes false.
                    assert!(indicator_show(true, others_armed, i_am_busy, i_own_idle, others_busy));
                }
            }
        }
    }
}

/// T1: the resting icon's rows, spelled out. Mutation: swap `i_own_idle` for
/// `true` → the others-busy row goes green wrongly.
#[test]
fn t1_the_show_rule_is_the_pinned_table() {
    // Another helper is armed: nobody else shows anything.
    assert!(!indicator_show(false, true, true, true, false));
    // I just acted: I show, whether or not I own `idle`.
    assert!(indicator_show(false, false, true, false, false));
    assert!(indicator_show(false, false, true, false, true));
    // Quiet: I show only while I own `idle` and nobody else is busy.
    assert!(indicator_show(false, false, false, true, false));
    assert!(!indicator_show(false, false, false, true, true));
    assert!(!indicator_show(false, false, false, false, false));
}

/// T1: who wants `idle` — the icon stays with the last process that acted, so it
/// does not jump at every action. Mutation: `armed ||` dropped → an armed helper
/// releases `idle` and the icon hops.
#[test]
fn t1_the_idle_rule_is_the_pinned_table() {
    assert!(indicator_wants_idle(true, true, false, true));
    assert!(!indicator_wants_idle(false, true, true, false));
    assert!(indicator_wants_idle(false, false, true, true));
    assert!(indicator_wants_idle(false, false, false, false));
    assert!(!indicator_wants_idle(false, false, false, true));
}

/// The release decision: only an empty latch with nothing in flight may free
/// `armed` (W2's other half).
#[test]
fn the_release_decision_needs_an_empty_latch_and_nothing_in_flight() {
    assert!(may_release(true, 0));
    assert!(!may_release(false, 0));
    assert!(!may_release(true, 1));
}

// ---- the locks, in memory (T2) ---------------------------------------------

/// What several «helpers» share: the three locks.
#[derive(Default)]
struct Shared {
    armed: Option<usize>,
    busy: Vec<usize>,
    idle: Option<usize>,
    /// The `armed` object exists at all (someone is armed or arming).
    exists: bool,
    /// Every call errors: a lock that cannot be used.
    broken: bool,
}

#[derive(Clone)]
struct FakeLocks {
    me: usize,
    shared: Arc<Mutex<Shared>>,
}

impl FakeLocks {
    fn new(me: usize, shared: &Arc<Mutex<Shared>>) -> Self {
        Self { me, shared: Arc::clone(shared) }
    }

    fn with<R>(&self, f: impl FnOnce(&mut Shared) -> R) -> R {
        let mut shared = match self.shared.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        f(&mut shared)
    }
}

impl Locks for FakeLocks {
    fn take_armed(&mut self) -> Result<bool, String> {
        self.with(|shared| {
            if shared.broken {
                return Err("the desktop lock is unavailable".to_string());
            }
            match shared.armed {
                Some(holder) if holder != self.me => Ok(false),
                _ => {
                    shared.armed = Some(self.me);
                    shared.exists = true;
                    Ok(true)
                }
            }
        })
    }

    fn release_armed(&mut self) {
        self.with(|shared| {
            if shared.armed == Some(self.me) {
                shared.armed = None;
            }
        });
    }

    fn others_armed(&mut self) -> bool {
        self.with(|shared| shared.armed.is_some_and(|holder| holder != self.me))
    }

    fn set_busy(&mut self, on: bool) {
        self.with(|shared| {
            shared.busy.retain(|holder| *holder != self.me);
            if on {
                shared.busy.push(self.me);
            }
        });
    }

    fn others_busy(&mut self) -> bool {
        self.with(|shared| shared.busy.iter().any(|holder| *holder != self.me))
    }

    fn take_idle(&mut self) -> bool {
        self.with(|shared| match shared.idle {
            Some(holder) => holder == self.me,
            None => {
                shared.idle = Some(self.me);
                true
            }
        })
    }

    fn release_idle(&mut self) {
        self.with(|shared| {
            if shared.idle == Some(self.me) {
                shared.idle = None;
            }
        });
    }

    fn armed_object_exists(&mut self) -> bool {
        self.with(|shared| shared.exists)
    }
}

/// One simulated helper: its group, its latch, and whether its icon is up.
struct Helper {
    me: usize,
    shared: Arc<Mutex<Shared>>,
    group: Group,
    latch: Latch,
    shown: bool,
}

impl Helper {
    fn new(me: usize, shared: &Arc<Mutex<Shared>>) -> Self {
        Self {
            me,
            shared: Arc::clone(shared),
            group: Group::new(Box::new(FakeLocks::new(me, shared))),
            latch: Latch::new(),
            shown: false,
        }
    }

    fn tick(&mut self, now: u64) {
        self.shown = self.group.evaluate(now);
    }

    /// A crash: the OS takes every lock the process held back — `armed`, `idle`
    /// and the shared `busy` too.
    fn crash(&mut self) {
        self.group.release_armed(0);
        let me = self.me;
        match self.shared.lock() {
            Ok(mut shared) => {
                shared.busy.retain(|holder| *holder != me);
                if shared.idle == Some(me) {
                    shared.idle = None;
                }
            }
            Err(poisoned) => {
                let mut shared = poisoned.into_inner();
                shared.busy.retain(|holder| *holder != me);
                if shared.idle == Some(me) {
                    shared.idle = None;
                }
            }
        }
        self.shown = false;
        self.latch.stop_all();
    }
}

fn token(name: &str, kind: Kind) -> Token {
    Token {
        token: name.to_string(),
        window: Some(42),
        pid: None,
        app: "notepad".to_string(),
        title: "untitled".to_string(),
        session: "s".to_string(),
        kind,
        armed_at_ms: 0,
        expires_at_ms: 1_000,
    }
}

/// A fixed-seed generator: the simulation is the same on every run.
struct Rng(u64);

impl Rng {
    fn next(&mut self, bound: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) % bound
    }
}

/// T2: 5 helpers on one set of locks, fixed seed, random arm / disarm / stop /
/// expire / crash / tick. After EVERY step: at most one armed, and every armed
/// helper shows. Mutation: never release `idle` → two icons at the end.
#[test]
fn t2_five_helpers_never_show_two_armed_icons() {
    let shared = Arc::new(Mutex::new(Shared::default()));
    let mut helpers: Vec<Helper> = (0..5).map(|me| Helper::new(me, &shared)).collect();
    let mut rng = Rng(7);
    let mut now = 0u64;

    for _ in 0..600 {
        now += 1_000;
        let who = rng.next(5) as usize;
        match rng.next(7) {
            0 | 1 => {
                // arm (one attempt, never waiting — D2)
                if helpers[who].group.take_armed() == Ok(TakeArmed::Acquired) {
                    let since = helpers[who].latch.begin_in_flight();
                    let mut spec = token(&format!("t{now}"), Kind::Lease);
                    spec.expires_at_ms = now + 2_000 + rng.next(4) * 1_000;
                    helpers[who].latch.arm(spec, true, now, Some(since)).ok();
                    helpers[who].latch.end_in_flight();
                }
            }
            2 => {
                helpers[who].latch.disarm(&format!("t{now}"));
            }
            3 => {
                helpers[who].latch.stop_all();
            }
            4 => {
                helpers[who].latch.expire(now);
            }
            5 => {
                helpers[who].crash();
            }
            _ => {}
        }
        // The pump's release, as `state::with_latch` + the pump do it.
        for helper in &mut helpers {
            if helper.latch.idle() && helper.group.holds_armed() {
                helper.group.release_armed(now);
            }
        }
        for helper in &mut helpers {
            helper.tick(now);
        }

        let armed: Vec<usize> = helpers
            .iter()
            .enumerate()
            .filter(|(_, helper)| helper.group.holds_armed())
            .map(|(me, _)| me)
            .collect();
        assert!(armed.len() <= 1, "at most ONE helper may be armed, got {armed:?}");
        for me in armed {
            assert!(helpers[me].shown, "an armed helper ALWAYS shows its icon");
        }
    }

    // 12 s of quiet ticks: every token expires, every busy tail ends — exactly
    // one icon, and it is the one that acted last.
    for _ in 0..12 {
        now += 1_000;
        for helper in &mut helpers {
            helper.latch.expire(now);
            if helper.latch.idle() && helper.group.holds_armed() {
                helper.group.release_armed(now);
            }
        }
        for helper in &mut helpers {
            helper.tick(now);
        }
    }
    let shown = helpers.iter().filter(|helper| helper.shown).count();
    assert_eq!(shown, 1, "exactly one resting icon");
}

// ---- W1/W7: the real Windows locks -----------------------------------------

#[cfg(windows)]
mod real {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};
    use tentacle_desktop::group_os::MutexLocks;

    /// A prefix no other test (and no real helper) uses.
    fn prefix() -> String {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        format!(
            "Local\\tentacle-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        )
    }

    fn group(prefix: &str) -> Group {
        Group::new(Box::new(MutexLocks::new(&format!("{prefix}-"))))
    }

    /// W1 (M1): the bug. Two helpers of the new build — the first arms, the
    /// second must be `busy`. Red today: both arm, each with its own icon.
    #[test]
    fn w1_the_second_helper_is_busy() {
        let prefix = prefix();
        let mut first = group(&prefix);
        let mut second = group(&prefix);
        assert_eq!(first.take_armed(), Ok(TakeArmed::Acquired));
        assert_eq!(second.take_armed(), Ok(TakeArmed::Busy));
        assert!(!second.evaluate(10), "and it can SEE the other helper: no icon of its own");
    }

    /// W1 (M2): after the first lets go, the second can arm — every way out.
    #[test]
    fn w1_the_second_helper_arms_after_the_first_releases() {
        let prefix = prefix();
        let mut first = group(&prefix);
        let mut second = group(&prefix);
        assert_eq!(first.take_armed(), Ok(TakeArmed::Acquired));
        assert_eq!(second.take_armed(), Ok(TakeArmed::Busy));
        first.release_armed(1_000);
        assert_eq!(second.take_armed(), Ok(TakeArmed::Acquired));
    }

    /// W1 (M3): one helper arming twice is not «two helpers» — a re-arm keeps
    /// the lock.
    #[test]
    fn w1_a_re_arm_in_the_same_helper_keeps_the_lock() {
        let prefix = prefix();
        let mut one = group(&prefix);
        assert_eq!(one.take_armed(), Ok(TakeArmed::Acquired));
        assert_eq!(one.take_armed(), Ok(TakeArmed::Acquired));
        assert!(one.holds_armed());
    }

    /// W7 (D2): the arm is decided ONCE — no waiting. A waiting helper would take
    /// control the moment the person pressed stop. Mutation: add a 100 ms retry
    /// loop → this call blocks, and (with the first helper stopped) succeeds.
    #[test]
    fn w7_an_arm_by_a_second_helper_is_refused_at_once() {
        let prefix = prefix();
        let mut first = group(&prefix);
        let mut second = group(&prefix);
        assert_eq!(first.take_armed(), Ok(TakeArmed::Acquired));
        let started = Instant::now();
        assert_eq!(second.take_armed(), Ok(TakeArmed::Busy));
        assert!(
            started.elapsed() < Duration::from_millis(50),
            "the refusal is immediate, never a wait"
        );
        // And an arm asked AFTER the stop works.
        first.release_armed(1_000);
        assert_eq!(second.take_armed(), Ok(TakeArmed::Acquired));
    }

    /// W1: `idle` is ONE helper's and `busy` is SHARED — the two rules the icon
    /// rests on, on the real `Local\` objects. Mutation: make `busy` exclusive →
    /// the other helper cannot see it, and the icon jumps at every action.
    #[test]
    fn w1_idle_is_single_and_busy_is_shared() {
        let prefix = format!("{}-locks", prefix());
        let mut first = MutexLocks::new(&prefix);
        let mut second = MutexLocks::new(&prefix);
        assert!(first.take_idle(), "the first helper takes the resting icon");
        assert!(!second.take_idle(), "`idle` is ONE helper's");
        first.release_idle();
        assert!(second.take_idle(), "and it passes on when given back");
        first.set_busy(true);
        assert!(second.others_busy(), "`busy` is shared: it is SEEABLE");
        first.set_busy(false);
        assert!(!second.others_busy());
        // D7: a helper holding a lock itself is never asked about it.
        second.set_busy(true);
        assert!(!second.others_busy());
    }

    /// The show rule on the real locks: the second helper shows nothing while
    /// the first holds `idle`.
    #[test]
    fn w1_the_resting_icon_stays_with_one_helper() {
        let prefix = prefix();
        let mut first = group(&prefix);
        let mut second = group(&prefix);
        assert!(first.evaluate(0), "the first helper shows the resting icon");
        assert!(!second.evaluate(1), "the second does not");
    }

    /// A lock that cannot be used refuses the arm (fail closed). Mutation: treat
    /// an error as «free» → the arm lands with no lock at all.
    #[test]
    fn w1_a_lock_error_refuses_the_arm() {
        struct Broken;
        impl Locks for Broken {
            fn take_armed(&mut self) -> Result<bool, String> {
                Err("the desktop lock failed".to_string())
            }
            fn release_armed(&mut self) {}
            fn others_armed(&mut self) -> bool {
                false
            }
            fn set_busy(&mut self, _on: bool) {}
            fn others_busy(&mut self) -> bool {
                false
            }
            fn take_idle(&mut self) -> bool {
                false
            }
            fn release_idle(&mut self) {}
            fn armed_object_exists(&mut self) -> bool {
                false
            }
        }
        let mut helper = Group::new(Box::new(Broken));
        assert!(helper.take_armed().is_err(), "an unusable lock is a refusal");
        assert!(!helper.holds_armed());
    }
}

// ---- W9: a stop, or a disarm of that token, cancels an arm ------------------

/// W9: a stop between «arm began» and the final `latch.arm` refuses the token.
/// Mutation: ignore the counter → the token lands after the person stopped.
#[test]
fn w9_a_stop_during_an_arm_refuses_the_token() {
    let mut latch = Latch::new();
    let since = latch.begin_in_flight();
    latch.stop_all();
    assert_eq!(latch.arm(token("t1", Kind::Lease), true, 0, Some(since)), Err(ArmRefusal::Stopped));
    assert!(latch.is_empty(), "nothing landed");
    latch.end_in_flight();
    assert!(latch.idle(), "and the latch is idle again");
}

/// W9: a DISARM of that token while its arm is in flight refuses it too — the
/// token that was disarmed must not appear afterwards.
#[test]
fn w9_a_disarm_of_that_token_during_an_arm_refuses_it() {
    let mut latch = Latch::new();
    let since = latch.begin_in_flight();
    latch.disarm("t1");
    assert_eq!(latch.arm(token("t1", Kind::Lease), true, 0, Some(since)), Err(ArmRefusal::Stopped));
    // Another token is untouched by it.
    assert_eq!(latch.arm(token("t2", Kind::Lease), true, 0, Some(since)), Ok(()));
    latch.end_in_flight();
}

/// W9's other half: an arm asked AFTER the stop is a new arm and works (the
/// counters only cancel what began before).
#[test]
fn w9_an_arm_after_the_stop_works() {
    let mut latch = Latch::new();
    latch.stop_all();
    let since = latch.begin_in_flight();
    assert_eq!(latch.arm(token("t1", Kind::Lease), true, 0, Some(since)), Ok(()));
    latch.end_in_flight();
}

// ---- W10: every way to empty the latch frees `armed` -----------------------

fn armed_helper(me: usize, shared: &Arc<Mutex<Shared>>, kind: Kind) -> Helper {
    let mut helper = Helper::new(me, shared);
    assert_eq!(helper.group.take_armed(), Ok(TakeArmed::Acquired));
    let since = helper.latch.begin_in_flight();
    helper.latch.arm(token("t1", kind), true, 0, Some(since)).expect("armed");
    helper.latch.end_in_flight();
    helper
}

/// W10: disarm, `stop_all`, expiry in `take`, expiry by the watchdog, and the end
/// of a `once` op each leave the latch idle — and an idle latch lets the group
/// free `armed`. Mutation: skip ONE release (e.g. `take`'s `Once` removal) → that
/// helper keeps the lock forever and no other helper can ever arm.
#[test]
fn w10_every_way_to_empty_the_latch_frees_armed() {
    type Way = (&'static str, Kind, fn(&mut Helper));
    let ways: Vec<Way> = vec![
        ("disarm", Kind::Lease, |helper| {
            helper.latch.disarm("t1");
        }),
        ("stop_all", Kind::Lease, |helper| {
            helper.latch.stop_all();
        }),
        ("expiry in take", Kind::Lease, |helper| {
            let _ = helper.latch.take("t1", None, 5_000);
        }),
        ("expiry by the watchdog", Kind::Lease, |helper| {
            helper.latch.expire(5_000);
        }),
        ("end of a once op", Kind::Once, |helper| {
            let _ = helper.latch.take("t1", None, 1);
        }),
    ];
    for (name, kind, way) in ways {
        let shared = Arc::new(Mutex::new(Shared::default()));
        let mut helper = armed_helper(0, &shared, kind);
        way(&mut helper);
        assert!(helper.latch.idle(), "{name}: the latch must be idle");
        assert!(may_release(helper.latch.is_empty(), helper.latch.in_flight()), "{name}");
        if may_release(helper.latch.is_empty(), helper.latch.in_flight()) {
            helper.group.release_armed(1_000);
        }
        assert!(!helper.group.holds_armed(), "{name}: `armed` must be free");
        // A second helper can take over — which is the point of releasing.
        let mut other = Helper::new(1, &shared);
        assert_eq!(other.group.take_armed(), Ok(TakeArmed::Acquired), "{name}: the next helper arms");
    }
}

// ---- W12: the names are pinned ---------------------------------------------

/// W12: helpers of two builds must agree on the locks; `Local\` = this login
/// session. Never rename without a protocol-style decision.
#[test]
fn w12_the_lock_names_are_pinned() {
    assert_eq!(ARMED, "Local\\tentacle-desktop-armed");
    assert_eq!(BUSY, "Local\\tentacle-desktop-busy");
    assert_eq!(IDLE, "Local\\tentacle-desktop-idle");
}

// ---- the hotkey's two report fields (D1/W6) --------------------------------

/// W6: hotkey taken + hooks installed reads `{hotkey:false, inputTap:true}` — the
/// two controls are reported SEPARATELY. Mutation: fold them into one value (as
/// before S2) → both false, and `desktop status` cannot say which is missing.
#[test]
fn w6_the_probe_reports_the_two_controls_separately() {
    let taken = tentacle_desktop::protocol::controls(false, true);
    assert_eq!(taken["hotkey"], serde_json::json!(false));
    assert_eq!(taken["inputTap"], serde_json::json!(true));
    let both = tentacle_desktop::protocol::controls(true, true);
    assert_eq!(both["hotkey"], serde_json::json!(true));
    assert_eq!(both["inputTap"], serde_json::json!(true));
}

/// The start-up trial (D1): a refused hotkey is retried, and given up on; an
/// `armed` object that already exists means another helper owns the keys for now
/// — report them as available, and let the arm's own registration decide.
#[test]
fn the_start_up_trial_answers_the_probe() {
    let now = std::cell::Cell::new(0u64);
    let available = hotkey_trial(
        10,
        || true,
        || {},
        || false,
        |ms| now.set(now.get() + ms as u64),
        || now.get(),
    );
    assert!(available, "a registration that works is available");
    assert_eq!(now.get(), 0, "and it costs no retry");

    // Refused, nobody holds the keys: 10 ms of retries, then a refusal.
    let waited = std::cell::Cell::new(0u64);
    let refused = hotkey_trial(
        10,
        || false,
        || {},
        || false,
        |ms| waited.set(waited.get() + ms as u64),
        || waited.get(),
    );
    assert!(!refused, "a keyset nobody holds and we cannot have is NOT available");
    assert_eq!(waited.get(), 10, "the retry window is bounded");

    // Refused, but another NEW helper is armed: it owns the keys for now.
    let available = hotkey_trial(10, || false, || {}, || true, |_| {}, || 0);
    assert!(available, "an armed helper's ownership is not a verdict about us");
}

/// The report itself: `registered now` or `the trial said it can be had`.
#[test]
fn the_hotkey_report_is_live_or_the_trial() {
    assert!(hotkey_report(true, false), "registered now");
    assert!(hotkey_report(false, true), "the trial said it can be had");
    assert!(!hotkey_report(false, false), "neither: no kill switch");
}
