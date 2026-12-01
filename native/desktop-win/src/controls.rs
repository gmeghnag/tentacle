//! The controls (OD7): the kill switch and the input tap, on ONE dedicated
//! thread whose only job is to pump messages.
//!
//! Three rules this file exists to obey:
//! - the LL hook procs do almost nothing. Windows silently removes a low-level
//!   hook whose callback is slow, and then the person's own input no longer
//!   stops a lease — so a proc tests one flag, maybe posts, and returns;
//! - an event we injected (`LL*HF_INJECTED`, our `dwExtraInfo` tag) is not the
//!   person: acting must not stop the token it is acting under;
//! - liveness is published only when the hotkey AND both hooks are installed:
//!   `probe.controls` is what makes the toolset offer acting tools at all, so a
//!   half-installed tap must report nothing (fail closed).
use std::sync::atomic::{AtomicBool, Ordering};

use crate::protocol;
use crate::state;
use crate::sys::*;

const HOTKEY_ID: i32 = 1;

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
    HOTKEY_LIVE.store(false, Ordering::SeqCst);
    TAP_LIVE.store(false, Ordering::SeqCst);
    // The tap is gone: nothing may stay armed (O13).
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
    if code >= 0 && !state::any_armed() {
        return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
    }
    if code >= 0 {
        let data = &*(lparam as *const KeyboardHookData);
        if data.flags & LLKHF_INJECTED == 0 {
            state::stop_all(protocol::STOP_USER_INPUT);
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

unsafe extern "system" fn mouse_hook(code: i32, wparam: usize, lparam: isize) -> isize {
    if code >= 0 && !state::any_armed() {
        return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
    }
    if code >= 0 {
        let data = &*(lparam as *const MouseHookData);
        if data.flags & LLMHF_INJECTED == 0 {
            state::stop_all(protocol::STOP_USER_INPUT);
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
            state::stop_all(protocol::STOP_FOCUS_LOST);
        }
        return;
    }
    if event == EVENT_OBJECT_DESTROY && id_object == OBJID_WINDOW {
        if hwnd as usize as u64 == state::armed_window().unwrap_or(0) {
            state::stop_all(protocol::STOP_WINDOW_CLOSED);
        }
    }
}
