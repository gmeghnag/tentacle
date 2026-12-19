//! The Win32 surface (docs/feat/desktop-control-d5.md, OD2): one hand-written
//! `extern "system"` layer for everything the shells call, with the types the
//! ABI really uses.
//!
//! Why hand-written rather than `windows::Win32::…`: the shells need ~70 plain
//! C calls whose signatures are frozen Win32 ABI, and the crate's per-release
//! fallibility/`Result` churn is the part that makes a Win32 port refuse to
//! compile for days. The `windows` crate is kept for the two COM consumers only
//! (`tree.rs` UIA, `shot.rs` WIC), where its typed vtables are worth more than
//! a declaration we could read.
#![allow(non_snake_case, non_upper_case_globals)]

use std::ffi::c_void;

pub type Bool = i32;
pub type Hwnd = *mut c_void;
pub type Handle = *mut c_void;
pub type Hinstance = *mut c_void;
pub type Hicon = *mut c_void;
pub type Hmenu = *mut c_void;
pub type Hdc = *mut c_void;
pub type Hbitmap = *mut c_void;
pub type Hgdiobj = *mut c_void;
pub type Hmonitor = *mut c_void;
pub type Hhook = *mut c_void;
pub type Hkey = *mut c_void;

pub const TRUE: Bool = 1;
pub const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;

// ---- structs (the ABI, spelled once) ---------------------------------------

#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

#[repr(C)]
pub struct Msg {
    pub hwnd: Hwnd,
    pub message: u32,
    pub wParam: usize,
    pub lParam: isize,
    pub time: u32,
    pub pt: Point,
    pub lPrivate: u32,
}

/// `GUITHREADINFO`: the window with the focus, the open menu… of one thread.
#[repr(C)]
pub struct GuiThreadInfo {
    pub cbSize: u32,
    pub flags: u32,
    pub hwndActive: Hwnd,
    pub hwndFocus: Hwnd,
    pub hwndCapture: Hwnd,
    pub hwndMenuOwner: Hwnd,
    pub hwndMoveSize: Hwnd,
    pub hwndCaret: Hwnd,
    pub rcCaret: Rect,
}

/// `COMBOBOXINFO`: the three windows of one combo box.
#[repr(C)]
pub struct ComboBoxInfo {
    pub cbSize: u32,
    pub rcItem: Rect,
    pub rcButton: Rect,
    pub stateButton: u32,
    pub hwndCombo: Hwnd,
    pub hwndItem: Hwnd,
    pub hwndList: Hwnd,
}

pub type WndProc = unsafe extern "system" fn(Hwnd, u32, usize, isize) -> isize;
pub type HookProc = unsafe extern "system" fn(i32, usize, isize) -> isize;
pub type WinEventProc =
    unsafe extern "system" fn(Hhook, u32, Hwnd, i32, i32, u32, u32);

#[repr(C)]
pub struct WndClassExW {
    pub cbSize: u32,
    pub style: u32,
    pub lpfnWndProc: Option<WndProc>,
    pub cbClsExtra: i32,
    pub cbWndExtra: i32,
    pub hInstance: Hinstance,
    pub hIcon: Hicon,
    pub hCursor: Hinstance,
    pub hbrBackground: Hgdiobj,
    pub lpszMenuName: *const u16,
    pub lpszClassName: *const u16,
    pub hIconSm: Hicon,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct MonitorInfo {
    pub cbSize: u32,
    pub rcMonitor: Rect,
    pub rcWork: Rect,
    pub dwFlags: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct MonitorInfoExW {
    pub monitorInfo: MonitorInfo,
    /// `\\.\DISPLAY1` and friends.
    pub szDevice: [u16; 32],
}

impl Default for MonitorInfoExW {
    fn default() -> Self {
        Self {
            monitorInfo: MonitorInfo {
                cbSize: std::mem::size_of::<MonitorInfoExW>() as u32,
                ..MonitorInfo::default()
            },
            szDevice: [0; 32],
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct BitmapInfoHeader {
    pub biSize: u32,
    pub biWidth: i32,
    pub biHeight: i32,
    pub biPlanes: u16,
    pub biBitCount: u16,
    pub biCompression: u32,
    pub biSizeImage: u32,
    pub biXPelsPerMeter: i32,
    pub biYPelsPerMeter: i32,
    pub biClrUsed: u32,
    pub biClrImportant: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RgbQuad {
    pub rgbBlue: u8,
    pub rgbGreen: u8,
    pub rgbRed: u8,
    pub rgbReserved: u8,
}

/// `ICONINFO`: the colour DIB and the 1-bpp mask of an icon.
#[repr(C)]
pub struct IconInfo {
    pub fIcon: Bool,
    pub xHotspot: u32,
    pub yHotspot: u32,
    pub hbmMask: Hbitmap,
    pub hbmColor: Hbitmap,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct BitmapInfo {
    pub bmiHeader: BitmapInfoHeader,
    pub bmiColors: [RgbQuad; 1],
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct MouseInput {
    pub dx: i32,
    pub dy: i32,
    pub mouseData: u32,
    pub dwFlags: u32,
    pub time: u32,
    pub dwExtraInfo: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct KeyboardInput {
    pub wVk: u16,
    pub wScan: u16,
    pub dwFlags: u32,
    pub time: u32,
    pub dwExtraInfo: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct HardwareInput {
    pub uMsg: u32,
    pub wParamL: u16,
    pub wParamH: u16,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub union InputUnion {
    pub mi: MouseInput,
    pub ki: KeyboardInput,
    pub hi: HardwareInput,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Input {
    pub r#type: u32,
    pub u: InputUnion,
}

#[repr(C)]
pub struct NotifyIconDataW {
    pub cbSize: u32,
    pub hWnd: Hwnd,
    pub uID: u32,
    pub uFlags: u32,
    pub uCallbackMessage: u32,
    pub hIcon: Hicon,
    pub szTip: [u16; 128],
    pub dwState: u32,
    pub dwStateMask: u32,
    pub szInfo: [u16; 256],
    pub uVersion: u32,
    pub szInfoTitle: [u16; 64],
    pub dwInfoFlags: u32,
    pub guidItem: [u8; 16],
    pub hBalloonIcon: Hicon,
}

impl Default for NotifyIconDataW {
    fn default() -> Self {
        Self {
            cbSize: std::mem::size_of::<NotifyIconDataW>() as u32,
            hWnd: std::ptr::null_mut(),
            uID: 0,
            uFlags: 0,
            uCallbackMessage: 0,
            hIcon: std::ptr::null_mut(),
            szTip: [0; 128],
            dwState: 0,
            dwStateMask: 0,
            szInfo: [0; 256],
            uVersion: 0,
            szInfoTitle: [0; 64],
            dwInfoFlags: 0,
            guidItem: [0; 16],
            hBalloonIcon: std::ptr::null_mut(),
        }
    }
}

#[repr(C)]
pub struct StartupInfoW {
    pub cb: u32,
    pub lpReserved: *mut u16,
    pub lpDesktop: *mut u16,
    pub lpTitle: *mut u16,
    pub dwX: u32,
    pub dwY: u32,
    pub dwXSize: u32,
    pub dwYSize: u32,
    pub dwXCountChars: u32,
    pub dwYCountChars: u32,
    pub dwFillAttribute: u32,
    pub dwFlags: u32,
    pub wShowWindow: u16,
    pub cbReserved2: u16,
    pub lpReserved2: *mut u8,
    pub hStdInput: Handle,
    pub hStdOutput: Handle,
    pub hStdError: Handle,
}

impl Default for StartupInfoW {
    fn default() -> Self {
        Self {
            cb: std::mem::size_of::<StartupInfoW>() as u32,
            lpReserved: std::ptr::null_mut(),
            lpDesktop: std::ptr::null_mut(),
            lpTitle: std::ptr::null_mut(),
            dwX: 0,
            dwY: 0,
            dwXSize: 0,
            dwYSize: 0,
            dwXCountChars: 0,
            dwYCountChars: 0,
            dwFillAttribute: 0,
            dwFlags: 0,
            wShowWindow: 0,
            cbReserved2: 0,
            lpReserved2: std::ptr::null_mut(),
            hStdInput: std::ptr::null_mut(),
            hStdOutput: std::ptr::null_mut(),
            hStdError: std::ptr::null_mut(),
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct ProcessInformation {
    pub hProcess: Handle,
    pub hThread: Handle,
    pub dwProcessId: u32,
    pub dwThreadId: u32,
}

// ---- constants -------------------------------------------------------------

pub const GWL_STYLE: i32 = -16;
pub const GWL_EXSTYLE: i32 = -20;
/// A top-level window's OWNER, whatever the name says.
pub const GWLP_HWNDPARENT: i32 = -8;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_POPUPWINDOW: u32 = 0x8080_0000;
pub const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
pub const GA_ROOT: u32 = 2;
pub const GW_OWNER: u32 = 4;
pub const SW_RESTORE: i32 = 9;
pub const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_HOTKEY: u32 = 0x0312;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_APP: u32 = 0x8000;
pub const MOD_ALT: u32 = 0x0001;
pub const MOD_CONTROL: u32 = 0x0002;
pub const VK_END: u32 = 0x23;
pub const WH_KEYBOARD_LL: i32 = 13;
pub const WH_MOUSE_LL: i32 = 14;
pub const LLKHF_INJECTED: u32 = 0x0000_0010;
pub const LLMHF_INJECTED: u32 = 0x0000_0001;
pub const EVENT_SYSTEM_FOREGROUND: u32 = 0x0003;
pub const EVENT_OBJECT_DESTROY: u32 = 0x8001;
pub const WINEVENT_OUTOFCONTEXT: u32 = 0x0000;
pub const OBJID_WINDOW: i32 = 0;
pub const NIM_ADD: u32 = 0x0000_0000;
pub const NIM_MODIFY: u32 = 0x0000_0001;
pub const NIM_DELETE: u32 = 0x0000_0002;
pub const NIF_MESSAGE: u32 = 0x0000_0001;
pub const NIF_ICON: u32 = 0x0000_0002;
pub const NIF_TIP: u32 = 0x0000_0004;
pub const NIF_SHOWTIP: u32 = 0x0000_0080;
pub const TPM_RIGHTBUTTON: u32 = 0x0002;
pub const TPM_RETURNCMD: u32 = 0x0100;
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_GRAYED: u32 = 0x0000_0001;
pub const MF_SEPARATOR: u32 = 0x0000_0800;
pub const UOI_NAME: i32 = 2;
pub const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
pub const TOKEN_QUERY: u32 = 0x0008;
pub const TokenIntegrityLevel: u32 = 25;
pub const GMEM_MOVEABLE: u32 = 0x0042;
pub const CF_UNICODETEXT: u32 = 13;
pub const INPUT_MOUSE: u32 = 0;
pub const INPUT_KEYBOARD: u32 = 1;
pub const KEYEVENTF_KEYUP: u32 = 0x0002;
pub const KEYEVENTF_UNICODE: u32 = 0x0004;
pub const MOUSEEVENTF_MOVE: u32 = 0x0001;
pub const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
pub const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
pub const MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
pub const MOUSEEVENTF_RIGHTUP: u32 = 0x0010;
pub const MOUSEEVENTF_WHEEL: u32 = 0x0800;
pub const MOUSEEVENTF_ABSOLUTE: u32 = 0x8000;
pub const MOUSEEVENTF_VIRTUALDESK: u32 = 0x4000;
pub const WHEEL_DELTA: i32 = 120;
pub const BI_RGB: u32 = 0;
pub const DIB_RGB_COLORS: u32 = 0;
pub const SM_CXSMICON: i32 = 49;
pub const SPI_GETCLIENTAREAANIMATION: u32 = 0x1042;
/// `HKEY_CURRENT_USER`, as a handle value.
pub const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as i32 as isize;
pub const RRF_RT_REG_DWORD: u32 = 0x0000_0010;
pub const SM_XVIRTUALSCREEN: i32 = 76;
pub const SM_YVIRTUALSCREEN: i32 = 77;
pub const SM_CXVIRTUALSCREEN: i32 = 78;
pub const SM_CYVIRTUALSCREEN: i32 = 79;
pub const MDT_EFFECTIVE_DPI: u32 = 0;
pub const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: isize = -4;
pub const DESKTOP_READOBJECTS: u32 = 0x0001;
pub const DESKTOP_SWITCHDESKTOP: u32 = 0x0100;
pub const WTS_CURRENT_SESSION: u32 = 0xFFFF_FFFF;
pub const WTS_CONNECT_STATE_CLASS: u32 = 8;
pub const WTS_INFO_CLASS_SESSION_INFO_EX: u32 = 25;
/// `WTS_SESSIONSTATE_UNLOCK`, the value that actually means LOCKED (see `probe`).
pub const WTS_SESSIONSTATE_UNLOCK: i32 = 1;
pub const WTS_ACTIVE: u32 = 0;
pub const MB_ICONWARNING: u32 = 0x0000_0030;
pub const MB_SETFOREGROUND: u32 = 0x0001_0000;
pub const ERROR_ALREADY_EXISTS: u32 = 183;
pub const ERROR_ACCESS_DENIED: u32 = 5;
/// The right `OpenMutexW` needs for a look (we only ask whether it exists).
pub const SYNCHRONIZE: u32 = 0x0010_0000;
pub const CW_USEDEFAULT: i32 = 0x8000_0000u32 as i32;

/// The tag every injected event carries (OD7): the LL hooks test
/// `LL*HF_INJECTED`, and the tag is what lets us tell OUR events from a
/// hostile injected one if that ever matters.
pub const INJECT_TAG: usize = 0x7E17_ACE0;

// ---- user32 (and the shell's WinEvent/clipboard/tray half) -------------------

#[link(name = "user32")]
extern "system" {
    pub fn EnumWindows(
        lpEnumFunc: Option<unsafe extern "system" fn(Hwnd, isize) -> Bool>,
        lParam: isize,
    ) -> Bool;
    pub fn EnumThreadWindows(
        thread: u32,
        lpEnumFunc: Option<unsafe extern "system" fn(Hwnd, isize) -> Bool>,
        lParam: isize,
    ) -> Bool;
    pub fn EnumChildWindows(
        parent: Hwnd,
        lpEnumFunc: Option<unsafe extern "system" fn(Hwnd, isize) -> Bool>,
        lParam: isize,
    ) -> Bool;
    pub fn GetGUIThreadInfo(thread: u32, info: *mut GuiThreadInfo) -> Bool;
    pub fn GetComboBoxInfo(combo: Hwnd, info: *mut ComboBoxInfo) -> Bool;
    pub fn GetWindowTextW(hwnd: Hwnd, text: *mut u16, max: i32) -> i32;
    pub fn GetWindowTextLengthW(hwnd: Hwnd) -> i32;
    pub fn IsWindowVisible(hwnd: Hwnd) -> Bool;
    pub fn IsWindow(hwnd: Hwnd) -> Bool;
    pub fn IsIconic(hwnd: Hwnd) -> Bool;
    pub fn IsWindowEnabled(hwnd: Hwnd) -> Bool;
    pub fn GetWindow(hwnd: Hwnd, relation: u32) -> Hwnd;
    pub fn GetClassNameW(hwnd: Hwnd, name: *mut u16, max: i32) -> i32;
    pub fn GetWindowThreadProcessId(hwnd: Hwnd, pid: *mut u32) -> u32;
    pub fn GetForegroundWindow() -> Hwnd;
    pub fn GetDesktopWindow() -> Hwnd;
    pub fn GetWindowRect(hwnd: Hwnd, rect: *mut Rect) -> Bool;
    pub fn GetWindowLongPtrW(hwnd: Hwnd, index: i32) -> isize;
    pub fn SetWindowLongPtrW(hwnd: Hwnd, index: i32, value: isize) -> isize;
    pub fn GetAncestor(hwnd: Hwnd, flags: u32) -> Hwnd;
    pub fn WindowFromPoint(point: Point) -> Hwnd;
    pub fn GetCursorPos(point: *mut Point) -> Bool;
    pub fn SetForegroundWindow(hwnd: Hwnd) -> Bool;
    pub fn ShowWindow(hwnd: Hwnd, cmd: i32) -> Bool;
    pub fn PostMessageW(hwnd: Hwnd, message: u32, wParam: usize, lParam: isize) -> Bool;
    pub fn PostThreadMessageW(thread: u32, message: u32, wParam: usize, lParam: isize) -> Bool;
    pub fn SendInput(count: u32, inputs: *const Input, size: i32) -> u32;
    pub fn RegisterHotKey(hwnd: Hwnd, id: i32, modifiers: u32, key: u32) -> Bool;
    pub fn UnregisterHotKey(hwnd: Hwnd, id: i32) -> Bool;
    pub fn SetWindowsHookExW(id: i32, proc: Option<HookProc>, instance: Hinstance, thread: u32)
        -> Hhook;
    pub fn UnhookWindowsHookEx(hook: Hhook) -> Bool;
    pub fn CallNextHookEx(hook: Hhook, code: i32, wParam: usize, lParam: isize) -> isize;
    pub fn GetMessageW(msg: *mut Msg, hwnd: Hwnd, min: u32, max: u32) -> Bool;
    pub fn TranslateMessage(msg: *const Msg) -> Bool;
    pub fn DispatchMessageW(msg: *const Msg) -> isize;
    pub fn PostQuitMessage(code: i32);
    pub fn SetWinEventHook(
        min: u32,
        max: u32,
        instance: Hinstance,
        proc: Option<WinEventProc>,
        pid: u32,
        thread: u32,
        flags: u32,
    ) -> Hhook;
    pub fn UnhookWinEvent(hook: Hhook) -> Bool;
    pub fn RegisterClassExW(class: *const WndClassExW) -> u16;
    pub fn UnregisterClassW(name: *const u16, instance: Hinstance) -> Bool;
    pub fn CreateWindowExW(
        ex_style: u32,
        class: *const u16,
        title: *const u16,
        style: u32,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        parent: Hwnd,
        menu: Hmenu,
        instance: Hinstance,
        param: *mut c_void,
    ) -> Hwnd;
    pub fn DefWindowProcW(hwnd: Hwnd, message: u32, wParam: usize, lParam: isize) -> isize;
    pub fn DestroyWindow(hwnd: Hwnd) -> Bool;
    pub fn SetTimer(hwnd: Hwnd, id: usize, elapse: u32, proc: Option<WndProc>) -> usize;
    pub fn KillTimer(hwnd: Hwnd, id: usize) -> Bool;
    pub fn CreatePopupMenu() -> Hmenu;
    pub fn AppendMenuW(menu: Hmenu, flags: u32, id: usize, text: *const u16) -> Bool;
    pub fn TrackPopupMenu(
        menu: Hmenu,
        flags: u32,
        x: i32,
        y: i32,
        reserved: i32,
        hwnd: Hwnd,
        rect: *const Rect,
    ) -> Bool;
    pub fn DestroyMenu(menu: Hmenu) -> Bool;
    pub fn EndMenu() -> Bool;
    pub fn SetMenuDefaultItem(menu: Hmenu, item: u32, by_position: u32) -> Bool;
    pub fn OpenInputDesktop(flags: u32, inherit: Bool, access: u32) -> Handle;
    pub fn CloseDesktop(desktop: Handle) -> Bool;
    pub fn GetProcessWindowStation() -> Handle;
    pub fn GetUserObjectInformationW(
        object: Handle,
        index: i32,
        info: *mut c_void,
        len: u32,
        needed: *mut u32,
    ) -> Bool;
    pub fn EnumDisplayMonitors(
        dc: Hdc,
        clip: *const Rect,
        proc: Option<unsafe extern "system" fn(Hmonitor, Hdc, *mut Rect, isize) -> Bool>,
        param: isize,
    ) -> Bool;
    pub fn GetMonitorInfoW(monitor: Hmonitor, info: *mut MonitorInfoExW) -> Bool;
    pub fn SetProcessDpiAwarenessContext(context: isize) -> Bool;
    pub fn GetSystemMetrics(index: i32) -> i32;
    pub fn PrintWindow(hwnd: Hwnd, dc: Hdc, flags: u32) -> Bool;
    pub fn GetDC(hwnd: Hwnd) -> Hdc;
    pub fn ReleaseDC(hwnd: Hwnd, dc: Hdc) -> i32;
    pub fn OpenClipboard(hwnd: Hwnd) -> Bool;
    pub fn CloseClipboard() -> Bool;
    pub fn EmptyClipboard() -> Bool;
    pub fn GetClipboardData(format: u32) -> Handle;
    pub fn SetClipboardData(format: u32, memory: Handle) -> Handle;
    pub fn IsClipboardFormatAvailable(format: u32) -> Bool;
    pub fn LoadIconW(instance: Hinstance, name: *const u16) -> Hicon;
    pub fn DestroyIcon(icon: Hicon) -> Bool;
    pub fn CreateIconIndirect(info: *const IconInfo) -> Hicon;
    pub fn SystemParametersInfoW(action: u32, param: u32, value: *mut c_void, flags: u32) -> Bool;
    pub fn MessageBoxW(hwnd: Hwnd, text: *const u16, title: *const u16, kind: u32) -> i32;
    pub fn MapVirtualKeyW(code: u32, map: u32) -> u32;
    pub fn VkKeyScanExW(character: u16, layout: *mut c_void) -> i16;
    pub fn GetKeyboardLayout(thread: u32) -> *mut c_void;
}

#[link(name = "kernel32")]
extern "system" {
    pub fn GetCurrentProcessId() -> u32;
    pub fn GetCurrentThreadId() -> u32;
    pub fn GetCurrentProcess() -> Handle;
    pub fn OpenProcess(access: u32, inherit: Bool, pid: u32) -> Handle;
    pub fn QueryFullProcessImageNameW(
        process: Handle,
        flags: u32,
        name: *mut u16,
        size: *mut u32,
    ) -> Bool;
    pub fn ProcessIdToSessionId(pid: u32, session: *mut u32) -> Bool;
    pub fn CloseHandle(handle: Handle) -> Bool;
    pub fn CreateMutexW(attributes: *const c_void, owner: Bool, name: *const u16) -> Handle;
    pub fn OpenMutexW(access: u32, inherit: Bool, name: *const u16) -> Handle;
    pub fn GlobalAlloc(flags: u32, bytes: usize) -> Handle;
    pub fn GlobalLock(memory: Handle) -> *mut c_void;
    pub fn GlobalUnlock(memory: Handle) -> Bool;
    pub fn GlobalSize(memory: Handle) -> usize;
    pub fn GetModuleHandleW(name: *const u16) -> Hinstance;
    pub fn CreateProcessW(
        application: *const u16,
        command: *mut u16,
        process_attributes: *const c_void,
        thread_attributes: *const c_void,
        inherit: Bool,
        flags: u32,
        environment: *const c_void,
        directory: *const u16,
        startup: *const StartupInfoW,
        info: *mut ProcessInformation,
    ) -> Bool;
    pub fn GetLastError() -> u32;
    pub fn Sleep(ms: u32);
    pub fn GetTokenInformation(
        token: Handle,
        class: u32,
        info: *mut c_void,
        len: u32,
        needed: *mut u32,
    ) -> Bool;
    pub fn GetSidSubAuthorityCount(sid: *mut c_void) -> *mut u8;
    pub fn GetSidSubAuthority(sid: *mut c_void, index: u32) -> *mut u32;
}

#[link(name = "advapi32")]
extern "system" {
    pub fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> Bool;
    pub fn RegGetValueW(
        key: isize,
        sub_key: *const u16,
        value: *const u16,
        flags: u32,
        kind: *mut u32,
        data: *mut c_void,
        size: *mut u32,
    ) -> i32;
}

#[link(name = "dwmapi")]
extern "system" {
    pub fn DwmGetWindowAttribute(
        hwnd: Hwnd,
        attribute: u32,
        value: *mut c_void,
        size: u32,
    ) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    pub fn CreateCompatibleDC(dc: Hdc) -> Hdc;
    pub fn DeleteDC(dc: Hdc) -> Bool;
    pub fn CreateDIBSection(
        dc: Hdc,
        info: *const BitmapInfo,
        usage: u32,
        bits: *mut *mut c_void,
        section: Handle,
        offset: u32,
    ) -> Hbitmap;
    pub fn SelectObject(dc: Hdc, object: Hgdiobj) -> Hgdiobj;
    pub fn DeleteObject(object: Hgdiobj) -> Bool;
    pub fn CreateBitmap(
        width: i32,
        height: i32,
        planes: u32,
        bits_per_pixel: u32,
        bits: *const c_void,
    ) -> Hbitmap;
}

#[link(name = "shell32")]
extern "system" {
    pub fn Shell_NotifyIconW(message: u32, data: *const NotifyIconDataW) -> Bool;
    /// An `IStream*` — a raw pointer here, cast to the crate's `IStream` where
    /// the encoder wants it (`shot.rs`).
    pub fn SHCreateMemStream(data: *const u8, len: u32) -> *mut c_void;
}

#[link(name = "shcore")]
extern "system" {
    pub fn GetDpiForMonitor(
        monitor: Hmonitor,
        kind: u32,
        x: *mut u32,
        y: *mut u32,
    ) -> i32;
}

#[link(name = "wtsapi32")]
extern "system" {
    pub fn WTSQuerySessionInformationW(
        server: Handle,
        session: u32,
        class: u32,
        buffer: *mut *mut u16,
        bytes: *mut u32,
    ) -> Bool;
    pub fn WTSFreeMemory(memory: *mut c_void);
}

// ---- small helpers ---------------------------------------------------------

/// A Rust string → a NUL-terminated UTF-16 buffer (the `*W` calls' form).
pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// A NUL-terminated UTF-16 buffer → a Rust string (lossy: a title can be junk).
pub fn from_wide(buffer: &[u16]) -> String {
    let end = buffer.iter().position(|one| *one == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..end])
}
