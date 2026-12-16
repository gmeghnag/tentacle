//! The controls (OD7): the kill switch and the input tap, on ONE dedicated
//! thread whose only job is to pump messages.
//!
//! Three rules this file exists to obey:
//! - the LL hook procs do almost nothing. Windows silently removes a low-level
//!   hook whose callback is slow, and then the person's own input no longer
//!   stops a lease — so a proc reads one ATOMIC, maybe defers a stop, and
//!   returns. It never takes a lock and never writes: `stop_all` runs on the
//!   pump thread, woken by a posted message. The pump delivers the hook calls,
//!   so it never writes either: `state::emit` only queues the `stopped` lines
//!   for the writer thread;
//! - an event we injected (`LL*HF_INJECTED`, our `dwExtraInfo` tag) is not the
//!   person: acting must not stop the token it is acting under;
//! - liveness is published honestly and SEPARATELY (D1): `probe.controls.hotkey`
//!   is «registered now, or the start-up trial said the keys can be had», and
//!   `inputTap` is «both hooks installed». An ARM needs the real pair
//!   (`controls_live`): a wrong guess at start costs a refusal, never an arm
//!   without a kill switch.
//!
//! Everything the pump is asked to do is POSTED TO THE TRAY WINDOW (D5), not to
//! the thread: while the menu is open Windows runs its own message loop, and a
//! thread message is lost there. The request is also held as ATOMIC STATE, so a
//! post that is lost anyway is repaired by the next message through the loop
//! (the tray's 1 s timer is one).
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use crate::group;
use crate::protocol;
use crate::state;
use crate::sys::*;

pub const HOTKEY_ID: i32 = 1;

/// How long the start-up trial retries a refused hotkey (D1).
const TRIAL_RETRY_MS: u64 = 500;
/// How long an arm's request waits for the pump before it is refused (D4).
const ARM_WAIT_MS: u64 = 1000;
/// How long an arm retries a refused hotkey registration, while holding `armed`
/// (D4): a crashed owner, or another helper's start-up trial, holds the keys for
/// an instant. The pump never sleeps.
const ARM_RETRY_MS: u64 = 100;

/// Pump requests. They go to the tray WINDOW, so they must not reuse the shell's
/// own callback (`tray::WM_TRAY` = `WM_APP + 1`).
pub const WM_APP_STOP: u32 = WM_APP + 2;
pub const WM_APP_ARM: u32 = WM_APP + 3;
pub const WM_APP_RELEASE: u32 = WM_APP + 4;

const STOP_CODE_USER_INPUT: u32 = 1;
// 2 was `focus-lost`: fix/desktop-background-windows D1 — a window that is not
// in front is raised by the helper, never a stop.
const STOP_CODE_WINDOW_CLOSED: u32 = 3;

/// Why a stop was asked for, waiting for the pump to run it. 0 = nothing due.
/// It is the STATE and the post is only the wakeup, so a lost post still stops
/// the lease — at the next message (the tray's 1 s timer is one).
static PENDING_STOP: AtomicU32 = AtomicU32::new(0);

/// The start-up trial's answer, and whether it has one yet (`probe` waits for
/// it, at most 1 s, on its own worker thread — D1).
static HOTKEY_TRIAL: AtomicBool = AtomicBool::new(false);
static TRIAL_DONE: AtomicBool = AtomicBool::new(false);
/// Registered RIGHT NOW, on the pump thread.
static HOTKEY_LIVE: AtomicBool = AtomicBool::new(false);
/// Both LL hooks are installed.
static TAP_LIVE: AtomicBool = AtomicBool::new(false);

fn reason_of(code: u32) -> &'static str {
    match code {
        STOP_CODE_WINDOW_CLOSED => protocol::STOP_WINDOW_CLOSED,
        _ => protocol::STOP_USER_INPUT,
    }
}

/// Post a request to the pump (D5). `null` window = the pump is not up yet: the
/// state stays, and the next tick or flush reads it.
fn post(message: u32, wparam: usize, lparam: isize) {
    let window = crate::tray::window();
    if !window.is_null() {
        unsafe {
            PostMessageW(window, message, wparam, lparam);
        }
    }
}

/// The ONLY thing a hook proc may do about a stop (OD7): record why, wake the
/// pump, return. No lock, no allocation, no write.
fn request_stop(code: u32) {
    PENDING_STOP.store(code, Ordering::SeqCst);
    post(WM_APP_STOP, code as usize, 0);
}

/// Run a requested stop — on the pump thread, never inside a hook proc.
pub fn flush_stop() {
    let code = PENDING_STOP.swap(0, Ordering::SeqCst);
    if code != 0 {
        state::stop_all(reason_of(code));
    }
}

/// Both controls as they REALLY are: an arm's gate (W3).
pub fn controls_live() -> bool {
    HOTKEY_LIVE.load(Ordering::SeqCst) && TAP_LIVE.load(Ordering::SeqCst)
}

/// `probe.controls.inputTap`: both hooks installed.
pub fn tap_report() -> bool {
    TAP_LIVE.load(Ordering::SeqCst)
}

/// `probe.controls.hotkey` (D1): registered now, or the start-up trial said the
/// keys can be had. Waits for the trial to finish, at most 1 s, on THIS thread —
/// never on the pump.
pub fn hotkey_report() -> bool {
    let deadline = Instant::now() + Duration::from_millis(1000);
    while !TRIAL_DONE.load(Ordering::SeqCst) && Instant::now() < deadline {
        unsafe {
            Sleep(2);
        }
    }
    group::hotkey_report(HOTKEY_LIVE.load(Ordering::SeqCst), HOTKEY_TRIAL.load(Ordering::SeqCst))
}

pub fn hotkey_live() -> bool {
    HOTKEY_LIVE.load(Ordering::SeqCst)
}

/// Register the hotkey FOR REAL (pump thread: a hotkey belongs to the thread
/// that registers it). Idempotent.
pub fn register_hotkey() -> bool {
    if HOTKEY_LIVE.load(Ordering::SeqCst) {
        return true;
    }
    let ok = unsafe {
        RegisterHotKey(crate::tray::window(), HOTKEY_ID, MOD_CONTROL | MOD_ALT, VK_END)
    } != 0;
    HOTKEY_LIVE.store(ok, Ordering::SeqCst);
    ok
}

/// Give the keys back (pump thread). Idempotent.
pub fn unregister_hotkey() {
    if HOTKEY_LIVE.swap(false, Ordering::SeqCst) {
        unsafe {
            UnregisterHotKey(crate::tray::window(), HOTKEY_ID);
        }
    }
}

/// Start the pump thread. Nothing about the wire waits for it: the ops that
/// need controls are refused while `controls_live()` is false.
pub fn start() {
    std::thread::Builder::new()
        .name("controls".to_string())
        .spawn(pump)
        .ok();
}

fn pump() {
    // D5: the window comes FIRST — the hotkey, the pump's requests and the icon
    // all belong to it. No window → no controls → no arm.
    if !crate::tray::create() {
        TRIAL_DONE.store(true, Ordering::SeqCst);
        TAP_LIVE.store(false, Ordering::SeqCst);
        return;
    }
    // D1: the start-up trial runs BEFORE the hooks, so its 500 ms of retries
    // never slows the person's typing. It answers `probe.controls.hotkey`; the
    // arm's own registration is what decides an arm.
    let window = crate::tray::window();
    let available = group::hotkey_trial(
        TRIAL_RETRY_MS,
        || unsafe { RegisterHotKey(window, HOTKEY_ID, MOD_CONTROL | MOD_ALT, VK_END) } != 0,
        || unsafe {
            UnregisterHotKey(window, HOTKEY_ID);
        },
        state::group_armed_object_exists,
        |ms| unsafe {
            Sleep(ms as u32);
        },
        state::now_ms,
    );
    HOTKEY_TRIAL.store(available, Ordering::SeqCst);
    TRIAL_DONE.store(true, Ordering::SeqCst);
    crate::tray::tick();

    unsafe {
        let keyboard =
            SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), std::ptr::null_mut(), 0);
        let mouse = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), std::ptr::null_mut(), 0);
        TAP_LIVE.store(!keyboard.is_null() && !mouse.is_null(), Ordering::SeqCst);

        // Out-of-context hooks: the callback runs on this thread's queue, so it
        // needs no DllMain discipline. No foreground hook any more
        // (fix/desktop-background-windows D1): another window coming to the
        // front — the model's own launch, say — is no one's stop.
        let destroy_hook = SetWinEventHook(
            EVENT_OBJECT_DESTROY,
            EVENT_OBJECT_DESTROY,
            std::ptr::null_mut(),
            Some(win_event),
            0,
            0,
            WINEVENT_OUTOFCONTEXT,
        );

        let mut message = std::mem::zeroed::<Msg>();
        loop {
            let got = GetMessageW(&mut message, std::ptr::null_mut(), 0, 0);
            if got <= 0 {
                break;
            }
            // Anything a hook posted is a stop, and it runs HERE, off the hook
            // path. A post lost in a race is flushed by this same line on the
            // next message through the loop (the tray's timer is one a second).
            flush_stop();
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }

        if !keyboard.is_null() {
            UnhookWindowsHookEx(keyboard);
        }
        if !mouse.is_null() {
            UnhookWindowsHookEx(mouse);
        }
        if !destroy_hook.is_null() {
            UnhookWinEvent(destroy_hook);
        }
    }
    unregister_hotkey();
    TAP_LIVE.store(false, Ordering::SeqCst);
    TRIAL_DONE.store(true, Ordering::SeqCst);
    // The tap is gone: nothing may stay armed (O13) — including a stop a hook
    // asked for in the last instant (it is the same clearing).
    state::stop_all(protocol::STOP_CONTROLS_LOST);
}

// ---- the pump's three requests (D4/W8) --------------------------------------

/// The arm requests the pump has not answered yet, oldest first: one post per
/// waiter, so they are answered in the order they were made.
fn arm_waiters() -> &'static Mutex<Vec<Sender<bool>>> {
    static WAITERS: OnceLock<Mutex<Vec<Sender<bool>>>> = OnceLock::new();
    WAITERS.get_or_init(|| Mutex::new(Vec::new()))
}

fn waiters() -> MutexGuard<'static, Vec<Sender<bool>>> {
    match arm_waiters().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// One ask: post, wait at most 1 s for the pump's answer.
fn one_arm_request() -> bool {
    let (answer, reply) = mpsc::channel();
    waiters().push(answer);
    post(WM_APP_ARM, 0, 0);
    matches!(reply.recv_timeout(Duration::from_millis(ARM_WAIT_MS)), Ok(true))
}

/// Ask the pump to register the hotkey and show the icon, and wait for its
/// answer (D4): at most 1 s for one ask, retried every 10 ms for at most 100 ms
/// while holding `armed`. `false` = the arm is refused.
pub fn request_arm() -> bool {
    let deadline = Instant::now() + Duration::from_millis(ARM_RETRY_MS);
    loop {
        if one_arm_request() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        unsafe {
            Sleep(10);
        }
    }
}

/// The pump's arm (D4): the window registers the hotkey, shows the icon, then
/// answers. A request whose arm has given up undoes itself — the pump re-reads
/// what is still wanted, so no hotkey and no icon is left behind a refusal (W11).
pub fn handle_arm_request() {
    let waiter = waiters().drain(..1).next();
    let Some(waiter) = waiter else {
        return;
    };
    if !state::group_holds_armed() {
        // Not ours any more (a stop released it): nothing to register for.
        let _ = waiter.send(false);
        return;
    }
    if state::in_flight() == 0 {
        // The arm gave up while the request was in flight (it timed out and
        // ended its mark): undo, so no hotkey and no icon is left behind a
        // refusal (W11).
        unregister_hotkey();
        release_armed_if_idle();
        let _ = waiter.send(false);
        return;
    }
    let registered = register_hotkey();
    if registered {
        crate::tray::tick();
    }
    let _ = waiter.send(registered);
}

/// The release order, recorded only under `cargo test` (W4's observable).
#[cfg(test)]
static TRACE: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());

#[cfg(test)]
fn note(step: &'static str) {
    match TRACE.lock() {
        Ok(mut trace) => trace.push(step),
        Err(poisoned) => poisoned.into_inner().push(step),
    }
}

#[cfg(not(test))]
fn note(_step: &'static str) {}

#[cfg(test)]
fn take_trace() -> Vec<&'static str> {
    let mut trace = match TRACE.lock() {
        Ok(trace) => trace,
        Err(poisoned) => poisoned.into_inner(),
    };
    std::mem::take(&mut *trace)
}

/// Ask the pump to free the group's `armed` lock (D4). Cheap and idempotent: it
/// is posted from `state::with_latch` whenever the latch becomes idle, and the
/// pump's own timer repeats it if the post is lost.
pub fn request_release() {
    if state::group_holds_armed() {
        post(WM_APP_RELEASE, 0, 0);
    }
}

/// The pump's release (D4/W4/W10): the hotkey goes FIRST, then `armed` — the
/// next helper must find the keys free when it takes the lock. Both are decided
/// again under the latch's lock, because an arm may have begun meanwhile (it
/// then keeps the keys, and the arm request registers for it).
pub fn release_armed_if_idle() {
    if !state::group_holds_armed() {
        return;
    }
    if !group::may_release(state::latch_empty(), state::in_flight()) {
        return;
    }
    note("unregister-hotkey");
    unregister_hotkey();
    if !group::may_release(state::latch_empty(), state::in_flight()) {
        // An arm began while we were letting go: take the keys back for it.
        register_hotkey();
        return;
    }
    note("free-armed");
    state::group_release_armed();
}

/// `KBDLLHOOKSTRUCT`, read by offset: the hook procs must not allocate.
#[repr(C)]
struct KeyboardHookData {
    vk_code: u32,
    scan_code: u32,
    flags: u32,
    time: u32,
    extra_info: usize,
}

#[repr(C)]
struct MouseHookData {
    point: Point,
    mouse_data: u32,
    flags: u32,
    time: u32,
    extra_info: usize,
}

unsafe extern "system" fn keyboard_hook(code: i32, wparam: usize, lparam: isize) -> isize {
    if code >= 0 && state::any_armed() {
        let data = &*(lparam as *const KeyboardHookData);
        if crate::latch::is_person(data.flags & LLKHF_INJECTED != 0, data.extra_info, INJECT_TAG) {
            request_stop(STOP_CODE_USER_INPUT);
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

unsafe extern "system" fn mouse_hook(code: i32, wparam: usize, lparam: isize) -> isize {
    if code >= 0 && state::any_armed() {
        let data = &*(lparam as *const MouseHookData);
        if crate::latch::is_person(data.flags & LLMHF_INJECTED != 0, data.extra_info, INJECT_TAG) {
            request_stop(STOP_CODE_USER_INPUT);
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

unsafe extern "system" fn win_event(
    _hook: Hhook,
    event: u32,
    hwnd: Hwnd,
    id_object: i32,
    _id_child: i32,
    _thread: u32,
    _time: u32,
) {
    if !state::any_armed() {
        return;
    }
    if event == EVENT_OBJECT_DESTROY && id_object == OBJID_WINDOW {
        if hwnd as usize as u64 == state::armed_window().unwrap_or(0) {
            request_stop(STOP_CODE_WINDOW_CLOSED);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::group::TakeArmed;
    use crate::latch::{Armed as Token, Kind};
    use std::sync::mpsc;
    use std::sync::MutexGuard;

    /// The latch, the writer, the pending stop and the group are ONE set of
    /// globals: the tests below share the process, so they take turns.
    static SERIAL: Mutex<()> = Mutex::new(());

    fn serial() -> MutexGuard<'static, ()> {
        match SERIAL.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// One live lease on window 42, as `arm` would have left it.
    fn arm_one() {
        let now = state::now_ms();
        state::with_latch(|latch| {
            let spec = Token {
                token: "tok".to_string(),
                window: Some(42),
                pid: None,
                app: "notepad".to_string(),
                title: "untitled".to_string(),
                session: "s".to_string(),
                kind: Kind::Lease,
                armed_at_ms: now,
                expires_at_ms: now + 60_000,
            };
            latch.arm(spec, true, now, None).ok();
        });
        PENDING_STOP.store(0, Ordering::SeqCst);
    }

    /// One lease (or one `once`) token, expiring `expires_in` ms from `now`.
    fn token(kind: Kind, now: u64, expires_in: u64) -> Token {
        Token {
            token: "tok".to_string(),
            window: Some(42),
            pid: None,
            app: "notepad".to_string(),
            title: "untitled".to_string(),
            session: "s".to_string(),
            kind,
            armed_at_ms: now,
            expires_at_ms: now + expires_in,
        }
    }

    /// W10 (the whole path, not just the rule): EVERY way to empty the latch
    /// frees `armed` — `disarm`, `stop_all`, expiry in `take`, expiry by the
    /// watchdog, and the end of a `once` op. The request `state::with_latch`
    /// posts is answered here, as the pump answers it.
    /// Mutation: leave one way's token behind (`take` not dropping an expired
    /// one) → that way keeps `armed` and no other helper can arm.
    #[test]
    fn w10_every_way_to_empty_the_latch_frees_the_lock() {
        let _turn = serial();
        for name in [
            "disarm",
            "stop_all",
            "expiry in take",
            "expiry by the watchdog",
            "end of a once op",
        ] {
            let expiry = if name.starts_with("expiry") { 30 } else { 60_000 };
            let kind = if name == "end of a once op" { Kind::Once } else { Kind::Lease };
            state::stop_all(protocol::STOP_MENU);
            release_armed_if_idle();
            assert_eq!(
                state::group_take_armed(),
                Ok(TakeArmed::Acquired),
                "{name}: the desktop lock starts free"
            );
            let now = state::now_ms();
            let armed = state::with_latch(|latch| latch.arm(token(kind, now, expiry), true, now, None));
            assert_eq!(armed, Ok(()), "{name}: armed");
            if name.starts_with("expiry") {
                let deadline = Instant::now() + Duration::from_secs(2);
                while state::now_ms() < now + expiry && Instant::now() < deadline {
                    unsafe { Sleep(2) };
                }
                assert!(state::now_ms() >= now + expiry, "{name}: the deadline must pass");
            }
            match name {
                "disarm" => {
                    state::with_latch(|latch| latch.disarm("tok"));
                }
                "stop_all" => state::stop_all(protocol::STOP_MENU),
                "expiry in take" => {
                    assert!(state::take("tok", None).is_err(), "{name}: an expired token is not acted on");
                }
                "expiry by the watchdog" => {
                    let now = state::now_ms();
                    state::with_latch(|latch| latch.expire(now));
                }
                _ => {
                    assert!(state::take("tok", None).is_ok(), "{name}: its one op runs");
                }
            }
            assert!(state::latch_idle(), "{name}: the latch is empty and quiet");
            release_armed_if_idle();
            assert!(!state::group_holds_armed(), "{name}: `armed` must be freed");
            assert_eq!(
                state::group_take_armed(),
                Ok(TakeArmed::Acquired),
                "{name}: and be takeable again"
            );
        }
        release_armed_if_idle();
    }

    fn key(flags: u32) -> KeyboardHookData {
        KeyboardHookData { vk_code: 0x41, scan_code: 0, flags, time: 0, extra_info: 0 }
    }

    fn mouse(flags: u32) -> MouseHookData {
        MouseHookData {
            point: Point { x: 0, y: 0 },
            mouse_data: 0,
            flags,
            time: 0,
            extra_info: 0,
        }
    }

    // ---- OD7: never stop the lease inside a hook ---------------------------

    /// OD7: the hook proc returns at once — it must NOT stop the lease inline,
    /// because that means the latch lock and a blocking stdout write on the
    /// system's input path (Windows silently deletes a slow LL hook).
    #[test]
    fn a_person_s_key_does_not_stop_the_lease_in_the_hook() {
        let _turn = serial();
        arm_one();
        let event = key(0);
        unsafe { keyboard_hook(0, 0, &event as *const KeyboardHookData as isize) };
        assert!(state::any_armed(), "the hook proc must not drop the token itself");
        state::stop_all(protocol::STOP_USER_INPUT);
    }

    /// …and what it leaves behind is the reason, for the pump to run.
    #[test]
    fn a_person_s_key_leaves_the_reason_for_the_pump() {
        let _turn = serial();
        arm_one();
        let event = key(0);
        unsafe { keyboard_hook(0, 0, &event as *const KeyboardHookData as isize) };
        assert_eq!(PENDING_STOP.swap(0, Ordering::SeqCst), STOP_CODE_USER_INPUT);
        state::stop_all(protocol::STOP_USER_INPUT);
    }

    /// A deferred stop is still a real stop: the pump's flush clears the latch.
    #[test]
    fn the_pump_flush_runs_the_deferred_stop() {
        let _turn = serial();
        arm_one();
        request_stop(STOP_CODE_USER_INPUT);
        flush_stop();
        assert!(!state::any_armed(), "a deferred stop must still stop the lease");
    }

    /// An event WE injected (flag + our tag) is us acting, not the person:
    /// nothing may happen.
    #[test]
    fn an_injected_key_leaves_the_lease_alone() {
        let _turn = serial();
        arm_one();
        let mut event = key(LLKHF_INJECTED);
        event.extra_info = INJECT_TAG;
        unsafe { keyboard_hook(0, 0, &event as *const KeyboardHookData as isize) };
        assert!(state::any_armed());
        assert_eq!(PENDING_STOP.swap(0, Ordering::SeqCst), 0);
        state::stop_all(protocol::STOP_USER_INPUT);
    }

    /// fix/desktop-background-windows OD3: ANOTHER program's injected input is
    /// not ours, so it is the person's (focus is no longer a stop to catch it).
    /// Mutation: test the flag only → red.
    #[test]
    fn a_foreign_injected_key_or_click_is_the_person() {
        let _turn = serial();
        arm_one();
        let event = key(LLKHF_INJECTED);
        unsafe { keyboard_hook(0, 0, &event as *const KeyboardHookData as isize) };
        assert_eq!(PENDING_STOP.swap(0, Ordering::SeqCst), STOP_CODE_USER_INPUT);
        let click = mouse(LLMHF_INJECTED);
        unsafe { mouse_hook(0, 0, &click as *const MouseHookData as isize) };
        assert_eq!(PENDING_STOP.swap(0, Ordering::SeqCst), STOP_CODE_USER_INPUT);
        state::stop_all(protocol::STOP_USER_INPUT);
    }

    /// D1: no stop code maps to `focus-lost` any more.
    #[test]
    fn no_stop_code_is_focus_lost() {
        for code in 0..8 {
            assert_ne!(reason_of(code), "focus-lost");
        }
    }

    /// The mouse tap has the same duty as the keyboard one (a person moving the
    /// mouse stops a lease) and the same prohibition (never in the hook).
    #[test]
    fn a_person_s_mouse_move_does_not_stop_the_lease_in_the_hook() {
        let _turn = serial();
        arm_one();
        let event = mouse(0);
        unsafe { mouse_hook(0, 0, &event as *const MouseHookData as isize) };
        assert!(state::any_armed(), "the hook proc must not drop the token itself");
        assert_eq!(PENDING_STOP.swap(0, Ordering::SeqCst), STOP_CODE_USER_INPUT);
        state::stop_all(protocol::STOP_USER_INPUT);
    }

    /// Run `work` while stdout is stalled — the test holds its lock, which is
    /// what a write waiting on a full pipe looks like to everyone else — and
    /// say whether it returned anyway.
    fn returns_while_stdout_is_stalled(work: impl FnOnce() + Send + 'static) -> bool {
        let (done, returned) = mpsc::channel();
        let stalled = std::io::stdout().lock();
        let worker = std::thread::spawn(move || {
            work();
            done.send(()).ok();
        });
        let in_time = returned.recv_timeout(Duration::from_secs(5)).is_ok();
        drop(stalled);
        worker.join().ok();
        in_time
    }

    /// Windows delivers every LL hook call through the pump thread's message
    /// loop, so a pump waiting on the pipe is a hook that does not answer.
    #[test]
    fn the_pump_flush_does_not_wait_for_a_stalled_stdout() {
        let _turn = serial();
        arm_one();
        let in_time = returns_while_stdout_is_stalled(|| {
            request_stop(STOP_CODE_USER_INPUT);
            flush_stop();
        });
        assert!(in_time, "the pump's flush must not wait for stdout");
        assert!(!state::any_armed());
    }

    /// The pump's other writes (the hotkey's and the menu's stop, the menu's
    /// `extend`) have the same duty.
    #[test]
    fn a_stop_or_an_event_from_the_pump_does_not_wait_for_a_stalled_stdout() {
        let _turn = serial();
        arm_one();
        let in_time = returns_while_stdout_is_stalled(|| {
            state::stop_all(protocol::STOP_HOTKEY);
            state::emit(protocol::event_line("extend", "tok", None));
        });
        assert!(in_time, "a stop or an event must not wait for stdout");
        assert!(!state::any_armed());
    }

    /// What the EOF exit relies on: `drain` says "written" only once it is.
    #[test]
    fn drain_waits_for_the_queued_lines() {
        let _turn = serial();
        let stalled = std::io::stdout().lock();
        state::emit(protocol::event_line("extend", "tok", None));
        let early = state::drain(Duration::from_millis(200));
        drop(stalled);
        assert!(!early, "a line still waiting for the pipe is not drained");
        assert!(state::drain(Duration::from_secs(5)));
    }

    /// The cheap read the hook procs make has to follow the latch both ways, or
    /// the tap either misses an armed lease or thinks one is armed forever.
    #[test]
    fn any_armed_follows_the_latch() {
        let _turn = serial();
        arm_one();
        assert!(state::any_armed());
        state::stop_all(protocol::STOP_USER_INPUT);
        assert!(!state::any_armed());
    }

    // ---- D3/D4: the counters, the release order, the pump -----------------

    /// W2: a `once` op has already taken its token out of the latch, so the
    /// latch alone would look idle — the in-flight count is what keeps `armed`
    /// held while the op runs.
    #[test]
    fn a_once_op_in_flight_keeps_the_latch_from_looking_idle() {
        let _turn = serial();
        state::stop_all(protocol::STOP_MENU);
        let _ticket = state::begin_in_flight();
        assert!(!state::latch_idle(), "an op in flight is not idle");
        assert!(!group::may_release(true, state::in_flight()));
        state::end_in_flight();
        assert!(state::latch_idle());
        assert!(group::may_release(state::latch_empty(), state::in_flight()));
    }

    /// W4: the hotkey goes before `armed`. Mutation: swap the two `note`s (or
    /// the two calls) → red.
    #[test]
    fn the_release_gives_the_hotkey_back_before_it_frees_armed() {
        let _turn = serial();
        let _ = take_trace();
        state::stop_all(protocol::STOP_MENU);
        // The global group is the one `release_armed_if_idle` touches; hold it.
        if !state::group_holds_armed() {
            state::group_take_armed().ok();
        }
        release_armed_if_idle();
        assert_eq!(take_trace(), vec!["unregister-hotkey", "free-armed"]);
        assert!(!hotkey_live(), "the keys are back");
        assert!(!state::group_holds_armed(), "`armed` is free");
    }

    /// W4's other half: a release that finds an arm in flight gives the keys
    /// back instead of freeing `armed` (the arm would otherwise register on a
    /// lock nobody holds).
    #[test]
    fn a_release_while_an_arm_is_in_flight_keeps_the_lock() {
        let _turn = serial();
        state::stop_all(protocol::STOP_MENU);
        if !state::group_holds_armed() {
            state::group_take_armed().ok();
        }
        let _ticket = state::begin_in_flight();
        let _ = take_trace();
        release_armed_if_idle();
        assert!(take_trace().is_empty(), "nothing was given back");
        assert!(state::group_holds_armed(), "an arm in flight keeps the lock");
        state::with_latch(|latch| latch.end_in_flight());
    }

    /// W8: a posted stop is handled by the WINDOW proc itself (D5), not by the
    /// thread queue — so it is not lost while the menu is open. Mutation: post
    /// to the thread again (the message never reaches this proc) → red.
    #[test]
    fn the_window_handles_a_posted_stop() {
        let _turn = serial();
        arm_one();
        PENDING_STOP.store(STOP_CODE_USER_INPUT, Ordering::SeqCst);
        unsafe { crate::tray::window_proc(std::ptr::null_mut(), WM_APP_STOP, 1, 0) };
        assert!(!state::any_armed(), "a posted stop must clear the latch");
    }

    /// W8: the hotkey's own message is handled there too.
    #[test]
    fn the_window_handles_the_hotkey() {
        let _turn = serial();
        arm_one();
        unsafe { crate::tray::window_proc(std::ptr::null_mut(), WM_HOTKEY, HOTKEY_ID as usize, 0) };
        assert!(!state::any_armed(), "the hotkey must clear the latch");
    }

    /// W11: the pump does not answer → the arm is refused within 1 s, and the
    /// in-flight mark is gone, so the next release finds nothing to keep.
    #[test]
    fn an_arm_without_an_answer_is_refused_in_a_second() {
        let _turn = serial();
        // No pump thread runs in this process: the post goes nowhere.
        let started = Instant::now();
        let answered = request_arm();
        assert!(!answered, "no answer is a refusal");
        assert!(
            started.elapsed() <= Duration::from_millis(1600),
            "the wait is at most 1 s, plus the 100 ms of retries"
        );
        assert!(state::latch_idle(), "the refusal leaves nothing in flight");
    }

    /// W11's second half: a LATE answer undoes itself — the pump re-reads what
    /// is still wanted, so a request whose arm gave up leaves no hotkey behind.
    #[test]
    fn a_late_answer_leaves_no_hotkey() {
        let _turn = serial();
        state::stop_all(protocol::STOP_MENU);
        if !state::group_holds_armed() {
            state::group_take_armed().ok();
        }
        // The waiter is gone (as after a 1 s timeout) and nothing is in flight.
        let (answer, _reply) = mpsc::channel();
        waiters().push(answer);
        handle_arm_request();
        assert!(!hotkey_live(), "a late answer must not leave a hotkey");
        assert!(!state::group_holds_armed(), "and not the lock either");
    }

    /// T5 (W3): the arm's gate needs BOTH controls — the kill switch AND the
    /// input tap. Mutation: drop `&& TAP_LIVE` (or `HOTKEY_LIVE`) from
    /// `controls_live` → the `(true, false)` combination says «live» → red.
    #[test]
    fn t5_the_gate_needs_both_controls() {
        let _turn = serial();
        // The two flags are global: put back exactly what was there.
        let hotkey_before = hotkey_live();
        let tap_before = tap_report();
        for (hotkey, tap) in [(false, false), (true, false), (false, true), (true, true)] {
            HOTKEY_LIVE.store(hotkey, Ordering::SeqCst);
            TAP_LIVE.store(tap, Ordering::SeqCst);
            assert_eq!(
                controls_live(),
                hotkey && tap,
                "hotkey {hotkey} / input tap {tap}: only the pair may say live"
            );
        }
        HOTKEY_LIVE.store(hotkey_before, Ordering::SeqCst);
        TAP_LIVE.store(tap_before, Ordering::SeqCst);
    }
}
