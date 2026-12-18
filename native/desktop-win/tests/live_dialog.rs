//! docs/fix/desktop-sheet-dialog.md D3: what counts as a dialog, on REAL windows.
//! They are this test's own, off every screen, and gone when it ends.
#![cfg(windows)]
use std::sync::mpsc;

use tentacle_desktop::dialog::press_of_mouse;
use tentacle_desktop::probe;
use tentacle_desktop::protocol::MouseAction;
use tentacle_desktop::sys::*;
use tentacle_desktop::tree::{live_choice, walk};

/// UI Automation does not walk into a hidden window.
const WS_VISIBLE: u32 = 0x1000_0000;

#[link(name = "user32")]
extern "system" {
    fn EnableWindow(hwnd: Hwnd, enable: Bool) -> Bool;
}

unsafe extern "system" fn plain(hwnd: Hwnd, message: u32, w: usize, l: isize) -> isize {
    DefWindowProcW(hwnd, message, w, l)
}

fn window(class: &str, title: &str, style: u32, parent: Hwnd) -> Hwnd {
    // A child's place is inside its parent.
    let at = if style & WS_CHILD != 0 { 0 } else { -5000 };
    unsafe {
        CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            wide(class).as_ptr(),
            wide(title).as_ptr(),
            style | WS_VISIBLE,
            at,
            at,
            200,
            100,
            parent,
            std::ptr::null_mut(),
            GetModuleHandleW(std::ptr::null()),
            std::ptr::null_mut(),
        )
    }
}

/// `false` = a CI runner with no desktop to read (`wire.rs`'s own rule: only CI
/// may go on without one). Elsewhere UI Automation would hang for minutes.
fn desktop_up() -> bool {
    let Err(failure) = probe::readable() else { return true };
    if std::env::var("CI").is_ok() {
        eprintln!("SKIPPED: {}", failure.message);
        return false;
    }
    panic!("run this on a signed-in desktop: {}", failure.message);
}

/// A window owned by another, with one button, on a thread that pumps messages
/// (UI Automation asks the window's own thread). `modal`: its owner is disabled,
/// which is all «modal» means to Win32. Returns the owned window's id.
fn owned_window(modal: bool) -> u64 {
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || unsafe {
        let name = format!("tentacle-live-dialog-{modal}");
        let wide_name = wide(&name);
        RegisterClassExW(&WndClassExW {
            cbSize: std::mem::size_of::<WndClassExW>() as u32,
            style: 0,
            lpfnWndProc: Some(plain),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: GetModuleHandleW(std::ptr::null()),
            hIcon: std::ptr::null_mut(),
            hCursor: std::ptr::null_mut(),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: wide_name.as_ptr(),
            hIconSm: std::ptr::null_mut(),
        });
        let owner = window(&name, "owner", WS_POPUPWINDOW, std::ptr::null_mut());
        let owned = window(&name, "owned", WS_POPUPWINDOW, owner);
        let button = window("BUTTON", "Elimina", WS_CHILD, owned);
        EnableWindow(owner, if modal { 0 } else { 1 });
        assert!(!button.is_null());
        tell.send(owned as usize as u64).ok();
        let mut message: Msg = std::mem::zeroed();
        while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
            DispatchMessageW(&message);
        }
    });
    told.recv().expect("the windows are up")
}

/// What a background click on the window's button would press. By node, so the
/// answer does not depend on what has the keyboard on this desktop.
fn pressed_by_a_click(window: u64) -> Option<Vec<String>> {
    let walked = walk(window, 50).expect("UI Automation answers");
    let at = walked.nodes.iter().position(|node| node.name == "Elimina").expect("the button");
    live_choice(window, press_of_mouse(MouseAction::Click, 0.0, 0.0), Some(&walked.elements[at]))
        .expect("UI Automation answers")
        .map(|choice| choice.presses.into_iter().map(|button| button.label).collect())
}

/// A toolkit's own modal window (WinForms, Qt, Delphi…) has no `#32770` class and
/// answers neither `IsDialog` nor `IsModal`: measured on a WinForms `ShowDialog`.
/// Mutation: drop the disabled-owner rule → `None` → red.
#[test]
fn a_window_whose_owner_is_disabled_is_a_dialog() {
    if !desktop_up() {
        return;
    }
    assert_eq!(pressed_by_a_click(owned_window(true)), Some(vec!["Elimina".to_string()]));
}

/// A palette or a find bar leaves its owner working: not a dialog.
#[test]
fn an_owned_window_beside_a_working_owner_is_not() {
    if !desktop_up() {
        return;
    }
    assert_eq!(pressed_by_a_click(owned_window(false)), None);
}
