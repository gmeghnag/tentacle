//! The shared mutable state (the wire's one writer, the ONE latch, the clock).
//!
//! A new small module, not in OD2's list, for one reason: the pure modules
//! (`protocol`, `latch`, `status`, `keys`, `probe_verdict`) must stay pure, and
//! the latches/clock/writer have to be reachable from three threads at once —
//! the stdin dispatcher, the controls pump and the tray timer. Everything here
//! is that glue and holds no decision of its own.
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::fail::Failure;
use crate::group::{Group, TakeArmed};
use crate::latch::{Latch, Since, TakeRefusal};
use crate::protocol;
use crate::status;

/// Monotonic milliseconds since the process started: the latch's clock. A
/// monotonic one, so a clock change cannot extend a lease.
pub fn now_ms() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64
}

/// What the writer thread is handed, in order.
enum Out {
    Line(String),
    /// Answered once every line queued before it has been written.
    Drain(Sender<()>),
}

/// The queue into the ONE thread that touches stdout. A write waits for as long
/// as the pipe is full, so no other thread may make one — the controls pump
/// above all: Windows delivers each LL hook call through its message loop (OD7).
/// Unbounded on purpose: a full queue would make the sender wait again.
fn writer() -> &'static Sender<Out> {
    static OUT: OnceLock<Sender<Out>> = OnceLock::new();
    OUT.get_or_init(|| {
        let (queue, due) = mpsc::channel();
        std::thread::Builder::new()
            .name("stdout-writer".to_string())
            .spawn(move || write_lines(due))
            // Fail closed: a helper that cannot speak must not stay up.
            .expect("the stdout writer thread must start");
        queue
    })
}

fn write_lines(due: Receiver<Out>) {
    let mut out = std::io::stdout();
    for next in due {
        match next {
            Out::Line(line) => {
                // A closed pipe means the link is gone; there is nobody left to
                // tell.
                let _ = writeln!(out, "{line}");
                let _ = out.flush();
            }
            Out::Drain(done) => {
                let _ = done.send(());
            }
        }
    }
}

/// One line on stdout, whole and in order: replies and events never interleave
/// mid-line. It only queues, so it never waits for the pipe.
pub fn emit(line: String) {
    let _ = writer().send(Out::Line(line));
}

/// Wait, at most `timeout`, until every line emitted so far is written (the exit
/// path: `process::exit` would cut the queue off). False if it is still due.
pub fn drain(timeout: Duration) -> bool {
    let (done, written) = mpsc::channel();
    writer().send(Out::Drain(done)).is_ok() && written.recv_timeout(timeout).is_ok()
}

fn latches() -> &'static Mutex<Latch> {
    static LATCH: OnceLock<Mutex<Latch>> = OnceLock::new();
    LATCH.get_or_init(|| Mutex::new(Latch::new()))
}

/// `!latch.is_empty()`, mirrored, because the LL hook procs read it on EVERY
/// input event and must not take a lock there (OD7: a hook that blocks is a
/// hook Windows deletes). `with_latch` is the ONLY way in, so it is the one
/// place that keeps the mirror true.
static ANY_ARMED: AtomicBool = AtomicBool::new(false);

/// The latch, locked. `f` sees it alone; nothing else in the process touches it.
/// This is also the ONE place that notices «the latch is now empty with nothing
/// in flight», and therefore the ONE place that asks the pump to free the
/// desktop group's `armed` lock (D4).
pub fn with_latch<R>(f: impl FnOnce(&mut Latch) -> R) -> R {
    let mut guard: MutexGuard<Latch> = match latches().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    let out = f(&mut guard);
    ANY_ARMED.store(!guard.is_empty(), Ordering::SeqCst);
    let idle = guard.idle();
    drop(guard);
    if idle {
        crate::controls::request_release();
    }
    out
}

/// An arm or an acting op begins: held until its `end_in_flight`, so the group's
/// `armed` lock is not freed under it (W2). The mark is what the final `arm`
/// compares against (D3/W9).
pub fn begin_in_flight() -> Since {
    with_latch(Latch::begin_in_flight)
}

pub fn end_in_flight() {
    with_latch(Latch::end_in_flight);
}

/// The latch is empty and nothing is in flight.
pub fn latch_idle() -> bool {
    with_latch(|latch| latch.idle())
}

/// No token is stored (an arm may still be in flight).
pub fn latch_empty() -> bool {
    with_latch(|latch| latch.is_empty())
}

pub fn in_flight() -> u32 {
    with_latch(|latch| latch.in_flight())
}

/// Run one acting op with the in-flight count held for its WHOLE life: a `once`
/// token has already left the latch when its op runs, so the latch alone cannot
/// say «an op is still going» (W2).
pub fn acting<R>(work: impl FnOnce() -> R) -> R {
    let _held = begin_in_flight();
    let out = work();
    end_in_flight();
    out
}

// ---- the desktop group (one icon, whatever the number of helpers) -----------

fn group() -> &'static Mutex<Group> {
    static GROUP: OnceLock<Mutex<Group>> = OnceLock::new();
    GROUP.get_or_init(|| Mutex::new(Group::new(Box::new(crate::group_os::MutexLocks::default()))))
}

fn group_guard() -> MutexGuard<'static, Group> {
    match group().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

pub fn with_group<R>(f: impl FnOnce(&mut Group) -> R) -> R {
    f(&mut group_guard())
}

/// Take the right to hold tokens. NEVER waits (D2): taken, or `busy` at once.
pub fn group_take_armed() -> Result<TakeArmed, String> {
    with_group(Group::take_armed)
}

pub fn group_holds_armed() -> bool {
    with_group(|group| group.holds_armed())
}

pub fn group_release_armed() {
    let now = now_ms();
    with_group(|group| group.release_armed(now));
}

/// The show rule, fresh: the tray's tick and every change (D6).
pub fn group_evaluate() -> bool {
    let now = now_ms();
    with_group(|group| group.evaluate(now))
}

pub fn group_armed_object_exists() -> bool {
    with_group(Group::armed_object_exists)
}

/// The kill switch and the person's own input (P4/O13): every armed token is
/// dropped and each one gets its `stopped` event, in the latch's own order.
pub fn stop_all(reason: &str) {
    let tokens = with_latch(Latch::stop_all);
    if !tokens.is_empty() {
        note_stopped();
    }
    for token in tokens {
        emit(protocol::event_line("stopped", &token, Some(reason)));
    }
}

/// `take` for an acting op, plus the one translation every op needs: an expired
/// token is a `stopped{expired}` event before it is a failure.
pub fn take(token: &str, window: Option<u64>) -> Result<crate::latch::Armed, Failure> {
    let now = now_ms();
    let taken = with_latch(|latch| latch.take(token, window, now));
    match taken {
        Ok(armed) => Ok(armed),
        Err(TakeRefusal::NotArmed) => Err(Failure::new(
            protocol::NOT_ARMED,
            "that token is not armed for this window",
        )),
        Err(TakeRefusal::Expired) => {
            note_stopped();
            emit(protocol::event_line("stopped", token, Some(protocol::STOP_EXPIRED)));
            Err(Failure::new(protocol::STOPPED, "the token expired"))
        }
    }
}

/// The indicator's view-model (`status.rs`), read fresh by the tray's timer.
pub fn view() -> status::View {
    let now = now_ms();
    with_latch(|latch| {
        let armed = latch.soonest_expiring().cloned();
        match armed {
            None => status::view(&status::Mode::Idle),
            Some(one) => status::view(&status::Mode::Active {
                app: one.app.clone(),
                remaining_ms: one.expires_at_ms.saturating_sub(now),
                lease: one.kind == crate::latch::Kind::Lease,
            }),
        }
    })
}

/// When the last stop happened (the latch's clock): the icon's 10 s strike.
static STOPPED_AT: Mutex<Option<u64>> = Mutex::new(None);

fn note_stopped() {
    let mut stamp = STOPPED_AT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    *stamp = Some(now_ms());
}

/// The tray icon's frame, read fresh by the tray's timer. A live token ends the
/// strike (a new arm clears it).
pub fn icon_frame(reduce_motion: bool) -> crate::icon::IconFrame {
    let now = now_ms();
    let leases: Vec<status::Lease> = with_latch(|latch| {
        latch
            .live()
            .into_iter()
            .map(|one| status::Lease {
                armed_at_ms: one.armed_at_ms,
                expires_at_ms: one.expires_at_ms,
            })
            .collect()
    });
    let mut stamp = STOPPED_AT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if leases.iter().any(|one| one.expires_at_ms > now) {
        *stamp = None;
    }
    status::icon_frame(&leases, now, *stamp, reduce_motion)
}

/// The cheapest possible latch read: the hook procs call it on EVERY input
/// event, so it must not allocate, clone or lock anything.
pub fn any_armed() -> bool {
    ANY_ARMED.load(Ordering::SeqCst)
}

/// The window the live token may act on, if one is armed for a window.
pub fn armed_window() -> Option<u64> {
    with_latch(|latch| latch.live().into_iter().filter_map(|one| one.window).next())
}

/// What the tray menu names: the session, the window and the time left.
pub struct Armed {
    pub token: String,
    pub session: String,
    pub app: String,
    pub title: String,
    pub lease: bool,
    pub remaining_ms: u64,
}

pub fn armed() -> Option<Armed> {
    let now = now_ms();
    with_latch(|latch| {
        latch.soonest_expiring().map(|one| Armed {
            token: one.token.clone(),
            session: one.session.clone(),
            app: one.app.clone(),
            title: one.title.clone(),
            lease: one.kind == crate::latch::Kind::Lease,
            remaining_ms: one.expires_at_ms.saturating_sub(now),
        })
    })
}

/// The latch's own backstop (Design): a token's expiry does not depend on the
/// controls thread being alive, so a detached timer sweeps it.
pub fn watchdog_start() {
    std::thread::Builder::new()
        .name("latch-watchdog".to_string())
        .spawn(|| loop {
            std::thread::sleep(std::time::Duration::from_millis(250));
            let now = now_ms();
            let due = with_latch(|latch| latch.expire(now));
            if !due.is_empty() {
                note_stopped();
            }
            for token in due {
                emit(protocol::event_line("stopped", &token, Some(protocol::STOP_EXPIRED)));
            }
        })
        .ok();
}

/// A wall-clock stamp for a log line (unused by the wire, used by a hint).
pub fn wall_clock_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0)
}
