//! Store apps (docs/fix/desktop-win-store-apps.md, D1/D3): which app a window belongs to,
//! when the process behind it says nothing. Windows draws the window of many Store apps in a
//! frame owned by ONE system process, `ApplicationFrameHost`; the app is told by the
//! AppUserModelID (AUMID) the frame carries, which Windows sets before the frame is visible
//! and keeps until it is gone. Every name here comes from Windows, in its own language: no
//! app's name is written in this file.
//!
//! This file READS facts; `protocol::frame_app` decides what they mean (pure, tested on any
//! host).
use std::cell::Cell;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use ::windows::core::{GUID, PCWSTR, PWSTR};
use ::windows::Win32::Foundation::{HANDLE, HWND};
use ::windows::Win32::Storage::Packaging::Appx::{
    AppxFactory, FindPackagesByPackageFamily, GetApplicationUserModelId, GetPackageFamilyName,
    GetPackagePathByFullName, IAppxFactory, PACKAGE_FILTER_HEAD,
};
use ::windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
    STGM_READ,
};
use ::windows::Win32::UI::Shell::PropertiesSystem::{
    IPropertyStore, SHGetPropertyStoreForWindow, PROPERTYKEY,
};
use ::windows::Win32::UI::Shell::{
    IShellItem, SHCreateItemFromParsingName, SHCreateStreamOnFileEx, SIGDN_NORMALDISPLAY,
};

use crate::protocol::{self, StoreApp};
use crate::sys::*;
use crate::win;

/// `PKEY_AppUserModel_ID` (`{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}`, 5).
const APP_USER_MODEL_ID: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
    pid: 5,
};

/// The class of the window an app draws inside its frame.
const CORE_WINDOW: &str = "Windows.UI.Core.CoreWindow";

/// `ERROR_INSUFFICIENT_BUFFER`: the answer of a size query.
const MORE_ROOM: u32 = 122;

/// What a window is, as the wire says it: the name its row carries, its identity, and whether
/// it is a frame.
#[derive(Debug, Clone, PartialEq)]
pub struct Who {
    pub name: String,
    pub identity: serde_json::Value,
    pub frame: bool,
}

/// The window `id`, of process `pid`.
pub fn who(id: u64, pid: u32) -> Who {
    let stem = win::app_of(pid);
    if stem.eq_ignore_ascii_case(protocol::FRAME_HOST) {
        let hwnd = win::hwnd_of(id);
        let app = aumid_of_window(hwnd).and_then(|aumid| lookup(&aumid));
        let (name, identity) = protocol::frame_app(app.as_ref(), &families_of_children(id));
        return Who { name, identity, frame: true };
    }
    let (name, identity) = who_runs(pid);
    Who { name, identity, frame: false }
}

/// A running process (a window of its own, or what `launch` started): its executable's stem,
/// and its identity: the file and path, and for a Store app its id and shown name (D3). When
/// anything about the Store side fails, the identity is the plain one.
pub fn who_runs(pid: u32) -> (String, serde_json::Value) {
    let stem = win::app_of(pid);
    let mut identity = protocol::identity_of_process(&stem, &win::path_of(pid), pid);
    if let Some(aumid) = aumid_of_process(pid) {
        // The id is known even when Windows would not say the name: it is never dropped.
        identity = match lookup(&aumid) {
            Some(app) => protocol::packaged(identity, &app),
            None => protocol::packaged_by_id(identity, &aumid),
        };
    }
    (stem, identity)
}

/// The AUMID a window carries, `None` when it has none (an ordinary window) or it cannot be read.
pub fn aumid_of_window(hwnd: Hwnd) -> Option<String> {
    init_com();
    let store: IPropertyStore = unsafe { SHGetPropertyStoreForWindow(HWND(hwnd)) }.ok()?;
    let value = unsafe { store.GetValue(&APP_USER_MODEL_ID) }.ok()?;
    let text = value.to_string();
    (!text.trim().is_empty()).then_some(text)
}

/// The AUMID of a process: only a packaged app has one.
pub fn aumid_of_process(pid: u32) -> Option<String> {
    let process = open(pid)?;
    let mut length: u32 = 0;
    let first = unsafe { GetApplicationUserModelId(process, &mut length, PWSTR::null()) };
    let read = if first.0 == MORE_ROOM && length > 0 {
        let mut buffer = vec![0u16; length as usize];
        let second =
            unsafe { GetApplicationUserModelId(process, &mut length, PWSTR(buffer.as_mut_ptr())) };
        (second.0 == 0).then(|| from_wide(&buffer[..(length as usize).saturating_sub(1)]))
    } else {
        None
    };
    unsafe { CloseHandle(process.0) };
    read.filter(|text| !text.is_empty())
}

/// The package family of every app window inside a frame (`None` for one that cannot be read).
pub fn families_of_children(frame: u64) -> Vec<Option<String>> {
    let mut found: Vec<u64> = Vec::new();
    unsafe { EnumChildWindows(win::hwnd_of(frame), Some(collect), &mut found as *mut Vec<u64> as isize) };
    found
        .into_iter()
        .filter(|child| win::class_name(*child) == CORE_WINDOW)
        .map(|child| family_of_process(win::pid_of(child)))
        .collect()
}

unsafe extern "system" fn collect(hwnd: Hwnd, param: isize) -> Bool {
    let out = &mut *(param as *mut Vec<u64>);
    out.push(hwnd as usize as u64);
    TRUE
}

fn family_of_process(pid: u32) -> Option<String> {
    let process = open(pid)?;
    let mut length: u32 = 0;
    let first = unsafe { GetPackageFamilyName(process, &mut length, PWSTR::null()) };
    let read = if first.0 == MORE_ROOM && length > 0 {
        let mut buffer = vec![0u16; length as usize];
        let second = unsafe { GetPackageFamilyName(process, &mut length, PWSTR(buffer.as_mut_ptr())) };
        (second.0 == 0).then(|| from_wide(&buffer[..(length as usize).saturating_sub(1)]))
    } else {
        None
    };
    unsafe { CloseHandle(process.0) };
    read.filter(|text| !text.is_empty())
}

fn open(pid: u32) -> Option<HANDLE> {
    if pid == 0 {
        return None;
    }
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    (!process.is_null()).then_some(HANDLE(process))
}

/// What Windows says about an AUMID. A success is kept for the life of the helper, a failure
/// never: it is looked up again next time.
pub fn lookup(aumid: &str) -> Option<StoreApp> {
    static KNOWN: OnceLock<Mutex<HashMap<String, StoreApp>>> = OnceLock::new();
    let known = KNOWN.get_or_init(Default::default);
    let kept = || known.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(app) = kept().get(aumid) {
        return Some(app.clone());
    }
    init_com();
    let name = shown_name(aumid)?;
    let file = executable_of(aumid)?;
    let app = StoreApp { id: aumid.to_string(), name, file };
    kept().insert(aumid.to_string(), app.clone());
    Some(app)
}

/// `shell:AppsFolder\<AUMID>`: the name the Start menu shows, in the language of Windows.
fn shown_name(aumid: &str) -> Option<String> {
    let path = wide(&format!("shell:AppsFolder\\{aumid}"));
    let item: IShellItem = unsafe { SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None) }.ok()?;
    let shown = unsafe { item.GetDisplayName(SIGDN_NORMALDISPLAY) }.ok()?;
    let name = take(shown);
    Some(name?.trim().to_string())
}

/// The executable the package manifest names for this app: `Some(None)` for an app that has
/// none (a web app), `None` when the manifest could not be read.
fn executable_of(aumid: &str) -> Option<Option<String>> {
    let family = wide(aumid.split('!').next()?);
    let factory: IAppxFactory =
        unsafe { CoCreateInstance(&AppxFactory, None, CLSCTX_INPROC_SERVER) }.ok()?;
    let mut count: u32 = 0;
    let mut room: u32 = 0;
    let first = unsafe {
        FindPackagesByPackageFamily(
            PCWSTR(family.as_ptr()),
            PACKAGE_FILTER_HEAD,
            &mut count,
            None,
            &mut room,
            PWSTR::null(),
            None,
        )
    };
    if first.0 != MORE_ROOM || count == 0 {
        return None;
    }
    let mut names = vec![PWSTR::null(); count as usize];
    let mut buffer = vec![0u16; room as usize];
    let second = unsafe {
        FindPackagesByPackageFamily(
            PCWSTR(family.as_ptr()),
            PACKAGE_FILTER_HEAD,
            &mut count,
            Some(names.as_mut_ptr()),
            &mut room,
            PWSTR(buffer.as_mut_ptr()),
            None,
        )
    };
    if second.0 != 0 {
        return None;
    }
    for full in names.iter().take(count as usize) {
        let Some(root) = package_path(PCWSTR(full.0)) else { continue };
        let manifest = wide(&format!("{root}\\AppxManifest.xml"));
        let Ok(stream) =
            (unsafe { SHCreateStreamOnFileEx(PCWSTR(manifest.as_ptr()), STGM_READ.0, 0, false, None) })
        else {
            continue;
        };
        let Ok(reader) = (unsafe { factory.CreateManifestReader(&stream) }) else { continue };
        let Ok(apps) = (unsafe { reader.GetApplications() }) else { continue };
        while unsafe { apps.GetHasCurrent() }.map(|more| more.as_bool()).unwrap_or(false) {
            let Ok(app) = (unsafe { apps.GetCurrent() }) else { break };
            let id = unsafe { app.GetAppUserModelId() }.ok().and_then(take);
            if id.as_deref().is_some_and(|id| id.eq_ignore_ascii_case(aumid)) {
                let file = unsafe { app.GetStringValue(::windows::core::w!("Executable")) }
                    .ok()
                    .and_then(take)
                    .map(|path| stem_of(&path))
                    .filter(|stem| !stem.is_empty());
                return Some(file);
            }
            if unsafe { apps.MoveNext() }.is_err() {
                break;
            }
        }
    }
    None
}

fn package_path(full: PCWSTR) -> Option<String> {
    let mut length: u32 = 0;
    let first = unsafe { GetPackagePathByFullName(full, &mut length, PWSTR::null()) };
    if first.0 != MORE_ROOM || length == 0 {
        return None;
    }
    let mut buffer = vec![0u16; length as usize];
    let second = unsafe { GetPackagePathByFullName(full, &mut length, PWSTR(buffer.as_mut_ptr())) };
    (second.0 == 0).then(|| from_wide(&buffer[..(length as usize).saturating_sub(1)]))
}

/// `app\x.exe` → `x`.
fn stem_of(path: &str) -> String {
    let file = path.rsplit(['\\', '/']).next().unwrap_or(path);
    let cut = file.len().saturating_sub(4);
    match file.get(cut..) {
        Some(tail) if tail.eq_ignore_ascii_case(".exe") => file[..cut].to_string(),
        _ => file.to_string(),
    }
}

/// A string COM allocated, copied and freed.
fn take(text: PWSTR) -> Option<String> {
    if text.is_null() {
        return None;
    }
    let copy = unsafe { text.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(text.0 as *const std::ffi::c_void)) };
    copy
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// COM, once on each thread that asks (as `tree.rs` does for UI Automation).
fn init_com() {
    thread_local! { static STARTED: Cell<bool> = const { Cell::new(false) }; }
    STARTED.with(|started| {
        if !started.get() {
            unsafe {
                let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            }
            started.set(true);
        }
    });
}
