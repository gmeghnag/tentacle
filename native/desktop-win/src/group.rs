//! The desktop group (docs/fix/desktop-indicator-single.md): ONE tray icon,
//! whatever the number of tentacle processes.
//!
//! Every tentacle process starts its own helper. They share three locks, so that
//! at most ONE helper is armed at a time and the armed one always shows the icon
//! itself. There is NO message between helpers: a lock can only REFUSE an arm,
//! never extend a lease, hide an armed icon or lose a stop.
//!
//! * `armed`: the right to hold tokens (one helper).
//! * `busy`:  «I just acted» — shared, from an arm until 10 s after the last token.
//! * `idle`:  the right to show the resting icon (one helper).
//!
//! PURE: the trait is the seam and `group_os.rs` is the Win32 half (named
//! mutexes). Names are PINNED by a test (`W12`): never rename them — helpers of
//! different builds must agree, and `busy` is shared, so holding it needs only a
//! valid handle.

pub const ARMED: &str = "Local\\tentacle-desktop-armed";
pub const BUSY: &str = "Local\\tentacle-desktop-busy";
pub const IDLE: &str = "Local\\tentacle-desktop-idle";
/// How long `busy` outlives the last token.
pub const BUSY_MS: u64 = 10_000;

// ---- the pure rules (T1) ----------------------------------------------------

/// Does this helper show its icon now? `armed` ALWAYS does: no lock and no other
/// process can hide an armed icon.
pub fn indicator_show(
    armed: bool,
    others_armed: bool,
    i_am_busy: bool,
    i_own_idle: bool,
    others_busy: bool,
) -> bool {
    armed || (!others_armed && (i_am_busy || (i_own_idle && !others_busy)))
}

/// Should this helper hold `idle`? The icon stays with the last process that
/// acted, so it does not jump at every action.
pub fn indicator_wants_idle(
    armed: bool,
    others_armed: bool,
    i_am_busy: bool,
    others_busy: bool,
) -> bool {
    armed || (!others_armed && (i_am_busy || !others_busy))
}

/// May the group's `armed` be freed? Only when the latch is empty AND no arm or
/// acting op is in flight (D4/W2/W10).
pub fn may_release(latch_empty: bool, in_flight: u32) -> bool {
    latch_empty && in_flight == 0
}

// ---- the lock protocol ------------------------------------------------------

/// What taking `armed` came to. An ERROR is not `Busy`: it refuses the arm with
/// its own code (fail closed, never "armed anyway").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TakeArmed {
    Acquired,
    Busy,
}

/// The three locks as ONE helper sees them. Every call is non-blocking, and a
/// look at a lock I hold myself is never asked (D7: a named object cannot tell
/// «me» from «someone else»).
pub trait Locks: Send {
    /// Take `armed` (`Ok(false)` = another helper holds it). `Err` = the lock
    /// cannot be used at all.
    fn take_armed(&mut self) -> Result<bool, String>;
    fn release_armed(&mut self);
    /// Does ANOTHER helper hold `armed`?
    fn others_armed(&mut self) -> bool;
    fn set_busy(&mut self, on: bool);
    /// Does ANOTHER helper hold `busy`?
    fn others_busy(&mut self) -> bool;
    fn take_idle(&mut self) -> bool;
    fn release_idle(&mut self);
    /// Does the `armed` object exist at all? (The start-up hotkey trial: a new
    /// helper that holds it is why our registration may fail.)
    fn armed_object_exists(&mut self) -> bool;
}

// ---- one helper's view of the group -----------------------------------------

/// One helper's place in the group: what it holds, and the show rule.
pub struct Group {
    locks: Box<dyn Locks>,
    holds_armed: bool,
    busy_until_ms: u64,
    owns_idle: bool,
}

impl Group {
    pub fn new(locks: Box<dyn Locks>) -> Self {
        Self { locks, holds_armed: false, busy_until_ms: 0, owns_idle: false }
    }

    pub fn holds_armed(&self) -> bool {
        self.holds_armed
    }

    /// Take `armed` for an arm. NEVER waits (D2): on Windows only the armed
    /// helper hears the hotkey, so a waiting helper would take control right
    /// after the person pressed stop. A lock error refuses (fail closed).
    pub fn take_armed(&mut self) -> Result<TakeArmed, String> {
        if self.holds_armed {
            return Ok(TakeArmed::Acquired);
        }
        match self.locks.take_armed()? {
            true => {
                self.holds_armed = true;
                Ok(TakeArmed::Acquired)
            }
            false => Ok(TakeArmed::Busy),
        }
    }

    /// Free `armed` and start the 10 s `busy` tail. Idempotent.
    pub fn release_armed(&mut self, now_ms: u64) {
        if !self.holds_armed {
            return;
        }
        self.holds_armed = false;
        self.busy_until_ms = now_ms.saturating_add(BUSY_MS);
        self.locks.release_armed();
    }

    /// Apply the rule: should this helper's icon show right now? Called on every
    /// tick and after every change.
    ///
    /// D7: `others_armed` is only asked when I do not hold it, and `others_busy`
    /// only when I am not busy — in both other cases the answer cannot change
    /// either rule, and a lock I hold myself cannot answer honestly.
    pub fn evaluate(&mut self, now_ms: u64) -> bool {
        let armed = self.holds_armed;
        let others_armed = if armed { false } else { self.locks.others_armed() };
        // Seeing another helper armed ends my own busy period.
        if others_armed {
            self.busy_until_ms = 0;
        }
        let busy = armed || now_ms < self.busy_until_ms;
        self.locks.set_busy(busy);
        let others_busy = if busy { false } else { self.locks.others_busy() };
        if indicator_wants_idle(armed, others_armed, busy, others_busy) {
            self.owns_idle = self.locks.take_idle();
        } else {
            self.locks.release_idle();
            self.owns_idle = false;
        }
        indicator_show(armed, others_armed, busy, self.owns_idle, others_busy)
    }

    pub fn armed_object_exists(&mut self) -> bool {
        self.locks.armed_object_exists()
    }
}

// ---- the start-up trial -----------------------------------------------------

/// The start-up hotkey trial: register, then unregister at once, to learn
/// whether the keys *can* be had — the answer `probe.controls.hotkey` reports
/// (D1). A refusal is retried for `retry_ms`: a dying helper, or another new
/// helper's own trial, holds the keys for an instant. An `armed` object that
/// exists means another NEW helper owns them for now, which is not a refusal the
/// person can act on: report them as available.
///
/// The arm's own registration is what decides an arm (`controls::register_hotkey`,
/// W3), so a wrong guess here costs a refusal, never an arm without a kill switch.
pub fn hotkey_trial(
    retry_ms: u64,
    mut register: impl FnMut() -> bool,
    mut unregister: impl FnMut(),
    mut armed_object_exists: impl FnMut() -> bool,
    mut sleep_ms: impl FnMut(u64),
    mut now_ms: impl FnMut() -> u64,
) -> bool {
    let start = now_ms();
    loop {
        if register() {
            unregister();
            return true;
        }
        if armed_object_exists() {
            return true;
        }
        if now_ms().saturating_sub(start) >= retry_ms {
            return false;
        }
        sleep_ms(10);
    }
}

/// The hotkey report (D1): registered NOW, or the trial said it can be had.
pub fn hotkey_report(registered_now: bool, trial_said_available: bool) -> bool {
    registered_now || trial_said_available
}
