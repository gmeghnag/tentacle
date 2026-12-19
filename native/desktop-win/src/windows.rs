//! The window facts (OD3/OD4): what the list, the shot echo and the tree all
//! report, in ONE coordinate space — physical virtual-screen pixels.
//!
//! `tentacle-desktop` is per-monitor-v2 (manifest + `SetProcessDpiAwarenessContext`
//! at start), so `GetWindowRect`/`MONITORINFO`/`WindowFromPoint` are already
//! physical: no scaling is applied anywhere in this file, and none must be.
use crate::fail::{Answer, Failure};
use crate::protocol::{self, Rect};
use crate::sys::Rect as SysRect;
use crate::sys::*;

/// `DWMWA_EXTENDED_FRAME_BOUNDS` / `DWMWA_CLOAKED` (`Win32::Graphics::Dwm`).
const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
const DWMWA_CLOAKED: u32 = 14;

/// One window, as the wire's `DesktopWindowInfo` wants it.
#[derive(Debug, Clone, PartialEq)]
pub struct Info {
    pub hwnd: u64,
    pub pid: u32,
    pub app: String,
    /// What the app is on the wire (`DesktopAppIdentity`); `{}` = could not be identified.
    pub identity: serde_json::Value,
    /// A window drawn in `ApplicationFrameHost`'s frame: `app` is then the Store app's name.
    pub frame: bool,
    pub title: String,
    pub bounds: Rect,
    pub focused: bool,
    pub minimized: bool,
    pub display: Option<String>,
}

/// One display: `\\.\DISPLAY1` → `DISPLAY1`, its physical bounds and its DPI.
#[derive(Debug, Clone, PartialEq)]
pub struct Display {
    pub id: String,
    pub bounds: Rect,
    pub scale: f64,
}

pub fn hwnd_of(id: u64) -> Hwnd {
    id as usize as Hwnd
}

/// The list (OD4): visible, non-cloaked, non-tool, top-level, real bounds.
pub fn list() -> Vec<Info> {
    let mut raw: Vec<u64> = Vec::new();
    unsafe {
        EnumWindows(Some(collect), &mut raw as *mut Vec<u64> as isize);
    }
    let names = Displays::new();
    let foreground = foreground();
    raw.into_iter()
        .filter(|hwnd| keep(*hwnd))
        .filter_map(|hwnd| describe(hwnd, &names, foreground).ok())
        .collect()
}

unsafe extern "system" fn collect(hwnd: Hwnd, param: isize) -> Bool {
    let out = &mut *(param as *mut Vec<u64>);
    out.push(hwnd as usize as u64);
    TRUE
}

pub fn keep(id: u64) -> bool {
    let hwnd = hwnd_of(id);
    unsafe {
        if IsWindowVisible(hwnd) == 0 {
            return false;
        }
        if cloaked(hwnd) {
            return false;
        }
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        if (style as u32) & WS_CHILD != 0 {
            return false;
        }
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if (ex_style as u32) & WS_EX_TOOLWINDOW != 0 {
            return false;
        }
    }
    match bounds_of(id) {
        Some(bounds) => bounds.w > 0.0 && bounds.h > 0.0,
        None => false,
    }
}

/// A cloaked window is a live HWND nobody may see (a UWP frame, another
/// virtual desktop): reporting it would offer the model a window it cannot
/// touch.
fn cloaked(hwnd: Hwnd) -> bool {
    let mut value: u32 = 0;
    let result = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut value as *mut u32 as *mut std::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    result == 0 && value != 0
}

/// One window's facts. `no_such_window` when the HWND is gone.
pub fn info(id: u64) -> Answer<Info> {
    let hwnd = hwnd_of(id);
    if unsafe { IsWindow(hwnd) } == 0 {
        return Err(Failure::new(protocol::NO_SUCH_WINDOW, "that window is gone"));
    }
    let names = Displays::new();
    describe(id, &names, foreground())
}

fn describe(id: u64, displays: &Displays, foreground: u64) -> Answer<Info> {
    let hwnd = hwnd_of(id);
    let bounds = bounds_of(id)
        .ok_or_else(|| Failure::new(protocol::NO_SUCH_WINDOW, "that window has no bounds"))?;
    let mut pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, &mut pid);
    }
    let who = crate::store::who(id, pid);
    Ok(Info {
        hwnd: id,
        pid,
        app: who.name,
        identity: who.identity,
        frame: who.frame,
        title: title_of(id),
        bounds,
        focused: id == foreground,
        minimized: unsafe { IsIconic(hwnd) } != 0,
        display: displays.at(bounds),
    })
}

/// `DWMWA_EXTENDED_FRAME_BOUNDS` first (OD3): the visible frame without the
/// invisible resize border `GetWindowRect` includes on Windows 10/11.
pub fn bounds_of(id: u64) -> Option<Rect> {
    let hwnd = hwnd_of(id);
    let mut rect = SysRect::default();
    let result = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut SysRect as *mut std::ffi::c_void,
            std::mem::size_of::<Rect>() as u32,
        )
    };
    if result == 0 {
        return Some(Rect {
            x: rect.left as f64,
            y: rect.top as f64,
            w: (rect.right - rect.left) as f64,
            h: (rect.bottom - rect.top) as f64,
        });
    }
    let mut fallback = SysRect::default();
    if unsafe { GetWindowRect(hwnd, &mut fallback) } == 0 {
        return None;
    }
    Some(Rect {
        x: fallback.left as f64,
        y: fallback.top as f64,
        w: (fallback.right - fallback.left) as f64,
        h: (fallback.bottom - fallback.top) as f64,
    })
}

pub fn title_of(id: u64) -> String {
    let hwnd = hwnd_of(id);
    let length = unsafe { GetWindowTextLengthW(hwnd) };
    if length <= 0 {
        return String::new();
    }
    let mut buffer = vec![0u16; length as usize + 1];
    let written = unsafe { GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
    if written <= 0 {
        return String::new();
    }
    from_wide(&buffer[..written as usize])
}

/// The process image file stem (OD4): `chrome.exe` → `chrome`.
pub fn app_of(pid: u32) -> String {
    let path = path_of(pid);
    let file = path.rsplit(['\\', '/']).next().unwrap_or(&path);
    let stem = file.strip_suffix(".exe").unwrap_or(file);
    stem.to_string()
}

/// The process image's full path, empty when it cannot be read.
pub fn path_of(pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return String::new();
    }
    let mut buffer = vec![0u16; 1024];
    let mut size = buffer.len() as u32;
    let ok = unsafe { QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut size) };
    unsafe {
        CloseHandle(process);
    }
    if ok == 0 {
        return String::new();
    }
    from_wide(&buffer[..size as usize])
}

/// Is an element part of window `id`? `own` is its own window handle: 0 = none, so
/// it is where its parent is; `None` = it could not say, so it is left out.
pub fn holds(id: u64, own: Option<u64>) -> bool {
    own.is_some_and(|hwnd| hwnd == 0 || belongs(id, hwnd))
}

/// `true` when `hwnd` is window `id`, a child of it, or a window it owns (its
/// dialogs, at any depth) of the same app: the Mac helper's rule, where a
/// window's tree holds its sheets and no other window.
pub fn within(id: u64, hwnd: u64) -> bool {
    let mut current = hwnd;
    // Deeper than any real chain of dialogs.
    for _ in 0..16 {
        let root = unsafe { GetAncestor(hwnd_of(current), GA_ROOT) } as usize as u64;
        if root == id {
            return true;
        }
        let owner = unsafe { GetWindowLongPtrW(hwnd_of(root), GWLP_HWNDPARENT) } as u64;
        // The owner's own, by THE rule: one process is not one app in the frame host.
        if owner == 0 || pid_of(owner) != pid_of(root) || !agree(root, owner) {
            return false;
        }
        current = owner;
    }
    false
}

/// `true` when `hwnd` is window `id`'s: in it, owned by it (a dialog, a menu, most
/// drop-downs), or a list it has open that nothing owns.
pub fn belongs(id: u64, hwnd: u64) -> bool {
    within(id, hwnd) || open_list_of(id, hwnd)
}

/// Two lists of Windows' own have NO owner, although one window opened them. Being of
/// the same process is not enough: that would let in the app's other windows.
/// - `ComboLBox`, the list of a classic combo box: the combo box says which list is its.
/// - `Auto-Suggest Dropdown`, the shell's autocomplete: it opens under the text field
///   that has the focus, on that field's thread.
///
/// The class names are the system's, in every language. Any other window without an
/// owner stays out.
pub fn open_list_of(id: u64, hwnd: u64) -> bool {
    let root = unsafe { GetAncestor(hwnd_of(hwnd), GA_ROOT) };
    let thread = unsafe { GetWindowThreadProcessId(root, std::ptr::null_mut()) };
    if root.is_null() || thread == 0 {
        return false;
    }
    match class_of(root).as_str() {
        "ComboLBox" => children_of(id, thread).any(|child| {
            let mut info: ComboBoxInfo = unsafe { std::mem::zeroed() };
            info.cbSize = std::mem::size_of::<ComboBoxInfo>() as u32;
            unsafe { GetComboBoxInfo(child, &mut info) != 0 && info.hwndList == root }
        }),
        SUGGESTIONS => {
            let mut info: GuiThreadInfo = unsafe { std::mem::zeroed() };
            info.cbSize = std::mem::size_of::<GuiThreadInfo>() as u32;
            let known = unsafe { GetGUIThreadInfo(thread, &mut info) } != 0;
            known && !info.hwndFocus.is_null() && within(id, info.hwndFocus as usize as u64)
        }
        _ => false,
    }
}

const SUGGESTIONS: &str = "Auto-Suggest Dropdown";

/// The autocomplete lists window `id` has open: UI Automation shows them beside the
/// window, not inside it, so the tree has to ask.
pub fn open_suggestions(id: u64) -> Vec<u64> {
    let thread = unsafe { GetWindowThreadProcessId(hwnd_of(id), std::ptr::null_mut()) };
    windows_of_thread(thread)
        .into_iter()
        .filter(|hwnd| class_of(hwnd_of(*hwnd)) == SUGGESTIONS)
        .filter(|hwnd| unsafe { IsWindowVisible(hwnd_of(*hwnd)) } != 0 && open_list_of(id, *hwnd))
        .collect()
}

fn windows_of_thread(thread: u32) -> Vec<u64> {
    let mut found: Vec<u64> = Vec::new();
    // Thread 0 is nobody's: `EnumThreadWindows` would look at no window.
    unsafe { EnumThreadWindows(thread, Some(collect), &mut found as *mut Vec<u64> as isize) };
    found
}

/// The windows inside window `id` and its dialogs, on `thread`. Every one, not only those
/// of a combo box's class: a toolkit gives it another name (.NET does).
fn children_of(id: u64, thread: u32) -> impl Iterator<Item = Hwnd> {
    let mut found: Vec<u64> = Vec::new();
    for top in windows_of_thread(thread).into_iter().filter(|top| within(id, *top)) {
        let out = &mut found as *mut Vec<u64> as isize;
        unsafe { EnumChildWindows(hwnd_of(top), Some(collect), out) };
    }
    found.into_iter().map(hwnd_of)
}

/// The class of window `id`.
pub fn class_name(id: u64) -> String {
    class_of(hwnd_of(id))
}

fn class_of(hwnd: Hwnd) -> String {
    let mut name = [0u16; 32];
    let size = unsafe { GetClassNameW(hwnd, name.as_mut_ptr(), name.len() as i32) };
    from_wide(&name[..size.max(0) as usize])
}

/// Another window of the SAME app: the same process and, in `ApplicationFrameHost`'s frames,
/// which are one process for all the Store apps, the same AppUserModelID (`agree`). For any
/// other window it is the process alone (a dialog has no AppUserModelID of its own).
pub fn same_app(one: u64, other: u64) -> bool {
    one != other && pid_of(one) != 0 && pid_of(one) == pid_of(other) && agree(one, other)
}

/// The identity half of «same app» for two windows of one process: `protocol::same_store_app`
/// with the facts read from the windows. The only place that reads them.
pub fn agree(one: u64, other: u64) -> bool {
    let frame_host = app_of(pid_of(one)).eq_ignore_ascii_case(protocol::FRAME_HOST);
    if !frame_host {
        return true;
    }
    let (first, second) = (
        crate::store::aumid_of_window(hwnd_of(one)),
        crate::store::aumid_of_window(hwnd_of(other)),
    );
    protocol::same_store_app(true, first.as_deref(), second.as_deref())
}

/// The window to name when the keyboard left `from`: the one in front, when the same app
/// opened it. Another app's is not named: it may be one the person keeps out.
pub fn moved_to(from: u64, front: u64) -> Option<u64> {
    (same_app(from, front) && keep(front)).then_some(front)
}

/// The desktop itself: what has the focus when no window has.
pub fn desktop() -> u64 {
    unsafe { GetDesktopWindow() as usize as u64 }
}

pub fn pid_of(id: u64) -> u32 {
    let mut pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd_of(id), &mut pid);
    }
    pid
}

/// OD4's re-check: the HWND is still the same process's window. A recycled
/// HWND (the window closed, the OS reused the id) fails here, and that is the
/// one fact a token must never survive.
pub fn still_ours(id: u64, pid: Option<u32>) -> bool {
    let hwnd = hwnd_of(id);
    if unsafe { IsWindow(hwnd) } == 0 {
        return false;
    }
    match pid {
        None => true,
        Some(expected) => pid_of(id) == expected,
    }
}

/// The foreground window's ROOT (a browser's page is a child of its frame).
pub fn foreground() -> u64 {
    let front = unsafe { GetForegroundWindow() };
    if front.is_null() {
        return 0;
    }
    let root = unsafe { GetAncestor(front, GA_ROOT) };
    if root.is_null() {
        front as usize as u64
    } else {
        root as usize as u64
    }
}

/// `true` when `id` (or the root it belongs to) holds the keyboard.
pub fn has_keyboard(id: u64) -> bool {
    foreground() == id
}

/// `VkKeyScanExW` on the layout of the window in front (each app has its own).
pub fn scan_key(character: char) -> i16 {
    let Ok(unit) = u16::try_from(u32::from(character)) else { return -1 };
    unsafe {
        let thread = GetWindowThreadProcessId(GetForegroundWindow(), std::ptr::null_mut());
        VkKeyScanExW(unit, GetKeyboardLayout(thread))
    }
}

/// `true` for a window that keeps its owner disabled while it is up: what every
/// Win32 toolkit does for a modal dialog, whatever its class.
pub fn blocks_its_owner(id: u64) -> bool {
    owner_of(id).is_some_and(|owner| unsafe { IsWindowEnabled(hwnd_of(owner)) } == 0)
}

/// The window that owns this one, as the system holds it.
pub fn owner_of(id: u64) -> Option<u64> {
    let owner = unsafe { GetWindow(hwnd_of(id), GW_OWNER) };
    (!owner.is_null()).then_some(owner as usize as u64)
}

/// `true` for a window of its own on the desktop, not a part of another.
pub fn is_top_level(id: u64) -> bool {
    let hwnd = hwnd_of(id);
    unsafe { GetAncestor(hwnd, GA_ROOT) == hwnd }
}

/// A dialog of the system's own class (the file, print and message dialogs). A browser
/// draws its pages, popups and bubbles in windows of other classes.
pub fn is_system_dialog(id: u64) -> bool {
    let mut name = [0u16; 16];
    let length = unsafe { GetClassNameW(hwnd_of(id), name.as_mut_ptr(), name.len() as i32) };
    length > 0 && from_wide(&name[..length as usize]) == "#32770"
}

pub fn exhibits_keyboard() -> bool {
    !unsafe { GetForegroundWindow() }.is_null()
}

/// Every monitor, physical bounds + effective DPI.
pub fn displays() -> Vec<Display> {
    Displays::new().all
}

struct Displays {
    all: Vec<Display>,
}

impl Displays {
    fn new() -> Self {
        let mut raw: Vec<(Hmonitor, MonitorInfoExW)> = Vec::new();
        unsafe {
            EnumDisplayMonitors(
                std::ptr::null_mut(),
                std::ptr::null(),
                Some(monitor),
                &mut raw as *mut _ as isize,
            );
        }
        let all = raw
            .into_iter()
            .map(|(handle, info)| {
                let mut dpi_x: u32 = 96;
                let mut dpi_y: u32 = 96;
                unsafe {
                    GetDpiForMonitor(
                        handle,
                        MDT_EFFECTIVE_DPI,
                        &mut dpi_x,
                        &mut dpi_y,
                    );
                }
                Display {
                    id: from_wide(&info.szDevice).trim_start_matches("\\\\.").to_string(),
                    bounds: Rect {
                        x: info.monitorInfo.rcMonitor.left as f64,
                        y: info.monitorInfo.rcMonitor.top as f64,
                        w: (info.monitorInfo.rcMonitor.right - info.monitorInfo.rcMonitor.left) as f64,
                        h: (info.monitorInfo.rcMonitor.bottom - info.monitorInfo.rcMonitor.top) as f64,
                    },
                    scale: (dpi_x as f64 / 96.0 * 100.0).round() / 100.0,
                }
            })
            .collect();
        Self { all }
    }

    /// The display a window mostly sits on (its largest overlap).
    fn at(&self, bounds: Rect) -> Option<String> {
        let mut best: Option<(&Display, f64)> = None;
        for display in &self.all {
            let overlap = intersect(bounds, display.bounds);
            if overlap <= 0.0 {
                continue;
            }
            if best.map(|(_, area)| overlap > area).unwrap_or(true) {
                best = Some((display, overlap));
            }
        }
        best.map(|(display, _)| display.id.clone())
            .or_else(|| self.all.first().map(|display| display.id.clone()))
    }
}

unsafe extern "system" fn monitor(
    handle: Hmonitor,
    _dc: Hdc,
    _rect: *mut SysRect,
    param: isize,
) -> Bool {
    let out = &mut *(param as *mut Vec<(Hmonitor, MonitorInfoExW)>);
    let mut info = MonitorInfoExW::default();
    if GetMonitorInfoW(handle, &mut info) != 0 {
        out.push((handle, info));
    }
    TRUE
}

fn intersect(one: Rect, other: Rect) -> f64 {
    let left = one.x.max(other.x);
    let top = one.y.max(other.y);
    let right = (one.x + one.w).min(other.x + other.w);
    let bottom = (one.y + one.h).min(other.y + other.h);
    if right <= left || bottom <= top {
        0.0
    } else {
        (right - left) * (bottom - top)
    }
}

/// The virtual screen in physical pixels (`WindowFromPoint`'s space) — used to
/// turn a global point into `SendInput`'s normalized 0…65535.
pub fn virtual_screen() -> Rect {
    unsafe {
        Rect {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN) as f64,
            y: GetSystemMetrics(SM_YVIRTUALSCREEN) as f64,
            w: GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1) as f64,
            h: GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1) as f64,
        }
    }
}

/// Per-monitor-v2, belt and braces (OD3): the manifest should have won, and a
/// failure here means it already did.
pub fn declare_dpi_aware() {
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}
