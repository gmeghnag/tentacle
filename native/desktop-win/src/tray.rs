//! The indicator (OD16): a tray icon whose tooltip and menu are `status.rs`'s
//! precomputed text. The component renders, it decides nothing — `+10 min`
//! appears only for a lease (d4c OD4), and choosing it emits `extend` for the
//! one armed token: TS validates and re-arms, the helper never extends itself.
//!
//! It runs on the controls pump thread (`controls.rs`), inside the same message
//! loop that owns the hotkey and the hooks, so the helper has exactly one
//! threading model on its UI side.
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::icon::{self, Appearance, IconFrame};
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
    data.uFlags = NIF_MESSAGE | NIF_TIP;
    data.uCallbackMessage = WM_TRAY;
    // The icon is the tentacle ring (`icon.rs`). When it cannot be built: keep
    // the previous one on a modify (no blank tray), the stock one on an add.
    let built = build_icon(&state::icon_frame(reduce_motion()));
    if !built.is_null() {
        data.uFlags |= NIF_ICON;
        data.hIcon = built;
    } else if message == NIM_ADD {
        data.uFlags |= NIF_ICON;
        data.hIcon = unsafe { LoadIconW(std::ptr::null_mut(), IDI_APPLICATION as *const u16) };
    }
    copy_text(&mut data.szTip, &state::view().text);
    unsafe {
        Shell_NotifyIconW(message, &data);
    }
    // The shell copied the icon: free the one before it, keep this one to free
    // next time (no leak at 1 Hz).
    if !built.is_null() {
        let previous = LAST_ICON.swap(built as usize, Ordering::SeqCst);
        if previous != 0 {
            unsafe {
                DestroyIcon(previous as Hicon);
            }
        }
    }
}

/// The HICON last handed to the shell, destroyed when the next one replaces it.
static LAST_ICON: AtomicUsize = AtomicUsize::new(0);

/// Windows has no template tint: Reduce motion is the client-area animation flag.
fn reduce_motion() -> bool {
    let mut on: i32 = 1;
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            &mut on as *mut i32 as *mut std::ffi::c_void,
            0,
        )
    };
    ok != 0 && on == 0
}

/// The taskbar the icon sits on (`SystemUsesLightTheme`; dark when unreadable).
fn appearance() -> Appearance {
    let sub = wide("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
    let value = wide("SystemUsesLightTheme");
    let mut light: u32 = 0;
    let mut size: u32 = 4;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            sub.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            &mut light as *mut u32 as *mut std::ffi::c_void,
            &mut size,
        )
    };
    if status == 0 && light == 1 {
        Appearance::Light
    } else {
        Appearance::Dark
    }
}

/// A 32-bit ARGB HICON of the frame at the system's small-icon size (snapped to
/// 16/20/24/32). Null on any failure; every GDI object made here is freed.
fn build_icon(frame: &IconFrame) -> Hicon {
    let px = icon::snap_size(unsafe { GetSystemMetrics(SM_CXSMICON) });
    let colour = icon::bgra(&icon::rgba(frame, px, appearance()));
    unsafe {
        let mut header = BitmapInfoHeader::default();
        header.biSize = std::mem::size_of::<BitmapInfoHeader>() as u32;
        header.biWidth = px as i32;
        header.biHeight = -(px as i32);
        header.biPlanes = 1;
        header.biBitCount = 32;
        header.biCompression = BI_RGB;
        let info = BitmapInfo { bmiHeader: header, bmiColors: [RgbQuad::default()] };
        let mut bits: *mut std::ffi::c_void = std::ptr::null_mut();
        let dc = GetDC(std::ptr::null_mut());
        let colour_bitmap =
            CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
        ReleaseDC(std::ptr::null_mut(), dc);
        if colour_bitmap.is_null() || bits.is_null() {
            return std::ptr::null_mut();
        }
        std::ptr::copy_nonoverlapping(colour.as_ptr(), bits as *mut u8, colour.len());
        // The alpha channel carries the shape; the 1-bpp mask is all zero.
        let mask_bytes = vec![0u8; px.div_ceil(16) * 2 * px];
        let mask_bitmap = CreateBitmap(px as i32, px as i32, 1, 1, mask_bytes.as_ptr() as *const _);
        if mask_bitmap.is_null() {
            DeleteObject(colour_bitmap);
            return std::ptr::null_mut();
        }
        let made = IconInfo {
            fIcon: 1,
            xHotspot: 0,
            yHotspot: 0,
            hbmMask: mask_bitmap,
            hbmColor: colour_bitmap,
        };
        let handle = CreateIconIndirect(&made);
        DeleteObject(colour_bitmap);
        DeleteObject(mask_bitmap);
        handle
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
