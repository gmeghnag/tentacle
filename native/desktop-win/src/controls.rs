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
//! - liveness is published only when the hotkey AND both hooks are installed:
//!   `probe.controls` is what makes the toolset offer acting tools at all, so a
//!   half-installed tap must report nothing (fail closed).
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use crate::protocol;
use crate::state;
use crate::sys::*;

const HOTKEY_ID: i32 = 1;

/// Our own private wakeup (the pump thread's queue, no window), and the reasons
/// a hook may defer.
const WM_APP_STOP: u32 = WM_APP + 1;
const STOP_CODE_USER_INPUT: u32 = 1;
const STOP_CODE_FOCUS_LOST: u32 = 2;
const STOP_CODE_WINDOW_CLOSED: u32 = 3;

/// The pump thread's id, so a hook can wake it; 0 until the queue exists.
static PUMP_THREAD: AtomicU32 = AtomicU32::new(0);
/// Why a stop was asked for, waiting for the pump to run it. 0 = nothing due.
/// It is the STATE and `PostThreadMessageW` is only the wakeup, so a lost post
/// still stops the lease — at the next message (the tray's 1 s timer is one).
static PENDING_STOP: AtomicU32 = AtomicU32::new(0);

fn reason_of(code: u32) -> &'static str {
    match code {
        STOP_CODE_FOCUS_LOST => protocol::STOP_FOCUS_LOST,
        STOP_CODE_WINDOW_CLOSED => protocol::STOP_WINDOW_CLOSED,
        _ => protocol::STOP_USER_INPUT,
    }
}

/// The ONLY thing a hook proc may do about a stop (OD7): record why, wake the
/// pump, return. No lock, no allocation, no write.
fn request_stop(code: u32) {
    PENDING_STOP.store(code, Ordering::SeqCst);
    let pump = PUMP_THREAD.load(Ordering::SeqCst);
    if pump != 0 {
        let _ = unsafe { PostThreadMessageW(pump, WM_APP_STOP, code as usize, 0) };
    }
}

/// Run a requested stop — on the pump thread, never inside a hook proc.
fn flush_stop() {
    let code = PENDING_STOP.swap(0, Ordering::SeqCst);
    if code != 0 {
        state::stop_all(reason_of(code));
    }
}

static HOTKEY_LIVE: AtomicBool = AtomicBool::new(false);
static TAP_LIVE: AtomicBool = AtomicBool::new(false);

/// Both controls in place (the `probe.controls` answer).
pub fn live() -> bool {
    HOTKEY_LIVE.load(Ordering::SeqCst) && TAP_LIVE.load(Ordering::SeqCst)
}

/// The hotkey alone (so a degraded state is still legible in the tray text).
pub fn hotkey_live() -> bool {
    HOTKEY_LIVE.load(Ordering::SeqCst)
}

/// Start the pump thread. Nothing about the wire waits for it: the ops that
/// need controls are refused while `live()` is false.
pub fn start() {
    std::thread::Builder::new()
        .name("controls".to_string())
        .spawn(pump)
        .ok();
}

fn pump() {
    unsafe {
        // Set before the hooks are installed: a hook proc can only run once this
        // thread has a message queue, so a non-zero id here is a queue to post to.
        PUMP_THREAD.store(GetCurrentThreadId(), Ordering::SeqCst);
        let keyboard = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), std::ptr::null_mut(), 0);
        let mouse = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), std::ptr::null_mut(), 0);
        TAP_LIVE.store(!keyboard.is_null() && !mouse.is_null(), Ordering::SeqCst);
        let hotkey = RegisterHotKey(std::ptr::null_mut(), HOTKEY_ID, MOD_CONTROL | MOD_ALT, VK_END);
        HOTKEY_LIVE.store(hotkey != 0, Ordering::SeqCst);

        // Out-of-context hooks: the callback runs on this thread's queue, so it
        // needs no DllMain discipline.
        let foreground_hook = SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            std::ptr::null_mut(),
            Some(win_event),
            0,
            0,
            WINEVENT_OUTOFCONTEXT,
        );
        let destroy_hook = SetWinEventHook(
            EVENT_OBJECT_DESTROY,
            EVENT_OBJECT_DESTROY,
            std::ptr::null_mut(),
            Some(win_event),
            0,
            0,
            WINEVENT_OUTOFCONTEXT,
        );

        // The tray shares this loop (Design): one message loop owns the hotkey,
        // the hooks, the WinEvents and the indicator.
        crate::tray::create();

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
            if message.message == WM_APP_STOP {
                continue;
            }
            if message.message == WM_HOTKEY && message.wParam as i32 == HOTKEY_ID {
                state::stop_all(protocol::STOP_HOTKEY);
                continue;
            }
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }

        if !keyboard.is_null() {
            UnhookWindowsHookEx(keyboard);
        }
        if !mouse.is_null() {
            UnhookWindowsHookEx(mouse);
        }
        if !foreground_hook.is_null() {
            UnhookWinEvent(foreground_hook);
        }
        if !destroy_hook.is_null() {
            UnhookWinEvent(destroy_hook);
        }
        UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
    }
    PUMP_THREAD.store(0, Ordering::SeqCst);
    HOTKEY_LIVE.store(false, Ordering::SeqCst);
    TAP_LIVE.store(false, Ordering::SeqCst);
    // The tap is gone: nothing may stay armed (O13) — including a stop a hook
    // asked for in the last instant (it is the same clearing).
    state::stop_all(protocol::STOP_CONTROLS_LOST);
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
        if data.flags & LLKHF_INJECTED == 0 {
            request_stop(STOP_CODE_USER_INPUT);
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

unsafe extern "system" fn mouse_hook(code: i32, wparam: usize, lparam: isize) -> isize {
    if code >= 0 && state::any_armed() {
        let data = &*(lparam as *const MouseHookData);
        if data.flags & LLMHF_INJECTED == 0 {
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
    if event == EVENT_SYSTEM_FOREGROUND {
        // Bringing the ARMED window forward is what `focus` does; anything else
        // taking the keyboard means the person is elsewhere → the lease ends.
        let front = crate::win::foreground();
        let armed_window = state::armed_window().unwrap_or(0);
        if front != armed_window {
            request_stop(STOP_CODE_FOCUS_LOST);
        }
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
    use crate::latch::{Armed as Token, Kind};
    use std::sync::mpsc;
    use std::sync::MutexGuard;
    use std::time::Duration;

    /// The latch, the writer and the pending stop are ONE set of globals: the
    /// tests below share the process, so they take turns.
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());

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
            latch.arm(spec, true, now).ok();
        });
        PENDING_STOP.store(0, Ordering::SeqCst);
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

    /// An event WE injected is us acting, not the person: nothing may happen.
    #[test]
    fn an_injected_key_leaves_the_lease_alone() {
        let _turn = serial();
        arm_one();
        let event = key(LLKHF_INJECTED);
        unsafe { keyboard_hook(0, 0, &event as *const KeyboardHookData as isize) };
        assert!(state::any_armed());
        state::stop_all(protocol::STOP_USER_INPUT);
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
}
