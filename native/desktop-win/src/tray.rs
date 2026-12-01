//! The indicator (OD16): a tray icon whose tooltip and menu are `status.rs`'s
//! precomputed text. The component renders, it decides nothing — `+10 min`
//! appears only for a lease (d4c OD4), and choosing it emits `extend` for the
//! one armed token: TS validates and re-arms, the helper never extends itself.
//!
//! It runs on the controls pump thread (`controls.rs`), inside the same message
//! loop that owns the hotkey and the hooks, so the helper has exactly one
//! threading model on its UI side.
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::protocol;
use crate::state;
use crate::sys::*;

/// Our own message: the tray callback (the shell sends the mouse event in
/// `lParam`).
const WM_TRAY: u32 = WM_APP + 1;
const TRAY_TIMER: usize = 1;
const MENU_STOP: usize = 100;
const MENU_EXTEND: usize = 101;
/// `IDI_APPLICATION`, a resource id: the shell's own icon, so no `.ico` ships.
const IDI_APPLICATION: usize = 32512;

static WINDOW: AtomicUsize = AtomicUsize::new(0);

fn name() -> Vec<u16> {
    wide("tentacle-desktop-tray")
}

/// Create the hidden window, the icon and the refresh timer.
pub fn create() {
    let class_name = name();
    let instance = unsafe { GetModuleHandleW(std::ptr::null()) };
    unsafe {
        let class = WndClassExW {
            cbSize: std::mem::size_of::<WndClassExW>() as u32,
            style: 0,
            lpfnWndProc: Some(window_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: instance,
            hIcon: std::ptr::null_mut(),
            hCursor: std::ptr::null_mut(),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: class_name.as_ptr(),
            hIconSm: std::ptr::null_mut(),
        };
        RegisterClassExW(&class);
        let window = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            class_name.as_ptr(),
            std::ptr::null(),
            WS_POPUPWINDOW,
            0,
            0,
            0,
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            instance,
            std::ptr::null_mut(),
        );
        if window.is_null() {
            return;
        }
        WINDOW.store(window as usize, Ordering::SeqCst);
        add_icon(window, NIM_ADD);
        SetTimer(window, TRAY_TIMER, 1000, None);
        refresh();
    }
}

fn add_icon(window: Hwnd, message: u32) {
    let mut data = NotifyIconDataW::default();
    data.hWnd = window;
    data.uID = 1;
    data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    data.uCallbackMessage = WM_TRAY;
    data.hIcon = unsafe { LoadIconW(std::ptr::null_mut(), IDI_APPLICATION as *const u16) };
    copy_text(&mut data.szTip, &state::view().text);
    unsafe {
        Shell_NotifyIconW(message, &data);
    }
}

fn copy_text(destination: &mut [u16], text: &str) {
    let encoded: Vec<u16> = text.encode_utf16().take(destination.len() - 1).collect();
    for (slot, unit) in destination.iter_mut().zip(encoded.iter()) {
        *slot = *unit;
    }
    if encoded.len() < destination.len() {
        destination[encoded.len()] = 0;
    }
}

/// Re-read the view-model: the tooltip text today, and the same call the menu
/// uses when it opens.
fn refresh() {
    let window = WINDOW.load(Ordering::SeqCst) as Hwnd;
    if window.is_null() {
        return;
    }
    add_icon(window, NIM_MODIFY);
}

fn show_menu(window: Hwnd) {
    let view = state::view();
    let armed = state::armed();
    unsafe {
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return;
        }
        if let Some(armed) = &armed {
            let session = if armed.session.is_empty() { "a session" } else { &armed.session };
            let window_label = if armed.title.is_empty() {
                if armed.app.is_empty() { "a window".to_string() } else { armed.app.clone() }
            } else {
                format!("{} · {}", armed.app, armed.title)
            };
            let headline = format!("▶ tentacle · {session}");
            append(menu, MF_STRING | MF_GRAYED, 0, &headline);
            append(menu, MF_STRING | MF_GRAYED, 0, &clip(&window_label));
            append(menu, MF_STRING | MF_GRAYED, 0, &view.text);
            append(menu, MF_SEPARATOR, 0, "");
            if view.can_extend {
                append(
                    menu,
                    MF_STRING | if armed.lease { 0 } else { MF_GRAYED },
                    MENU_EXTEND,
                    "+10 min",
                );
            }
            append(menu, MF_STRING, MENU_STOP, "Stop");
        } else {
            append(menu, MF_STRING | MF_GRAYED, 0, "tentacle · nothing armed");
        }
        let mut point = Point::default();
        GetCursorPos(&mut point);
        // The shell keeps a menu open only while its owner is foreground.
        SetForegroundWindow(window);
        let chosen = TrackPopupMenu(
            menu,
            TPM_RIGHTBUTTON | TPM_RETURNCMD,
            point.x,
            point.y,
            0,
            window,
            std::ptr::null(),
        );
        DestroyMenu(menu);
        if chosen == 0 {
            return;
        }
        let chosen = chosen as usize;
        if chosen == MENU_STOP {
            state::stop_all(protocol::STOP_MENU);
        } else if chosen == MENU_EXTEND {
            if let Some(armed) = &armed {
                if armed.lease {
                    state::emit(protocol::event_line("extend", &armed.token, None));
                }
            }
        }
    }
}

fn append(menu: Hmenu, flags: u32, id: usize, text: &str) {
    let buffer = wide(text);
    unsafe {
        AppendMenuW(menu, flags, id, buffer.as_ptr());
    }
}

fn clip(text: &str) -> String {
    let trimmed: String = text.chars().take(60).collect();
    trimmed
}

unsafe extern "system" fn window_proc(
    window: Hwnd,
    message: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    match message {
        WM_TRAY => {
            let event = lparam as u32;
            if event == WM_LBUTTONUP || event == WM_RBUTTONUP || event == WM_CONTEXTMENU {
                show_menu(window);
            }
            0
        }
        WM_COMMAND => {
            let id = wparam & 0xFFFF;
            if id == MENU_STOP {
                state::stop_all(protocol::STOP_MENU);
            }
            0
        }
        WM_TIMER => {
            refresh();
            0
        }
        WM_CLOSE | WM_DESTROY => {
            let mut data = NotifyIconDataW::default();
            data.hWnd = window;
            data.uID = 1;
            Shell_NotifyIconW(NIM_DELETE, &data);
            KillTimer(window, TRAY_TIMER);
            WINDOW.store(0, Ordering::SeqCst);
            DestroyWindow(window);
            0
        }
        _ => DefWindowProcW(window, message, wparam, lparam),
    }
}
