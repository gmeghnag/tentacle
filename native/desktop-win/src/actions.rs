//! The four verbs that are not input (OD8/OD9/OD10/OD12): focus, close, launch
//! and the clipboard — plus the two re-checks every acting op runs before it
//! posts anything (integrity, hit test) and the `expect` frame check.
use std::ffi::c_void;

use crate::fail::{Answer, Failure};
use crate::protocol::{self, Rect};
use crate::sys::*;
use crate::win;

/// OD8's message, verbatim: the toolset words `no_permission`, and this is the
/// sentence that tells the person why.
const ELEVATED: &str =
    "the window belongs to an elevated app (run as administrator); tentacle never runs elevated";

/// `focus` (OD10): `SetForegroundWindow` after a tagged ALT tap (the
/// foreground-lock rule), then VERIFY — Windows may simply refuse, and a lease
/// that believes it focused a window types into the wrong one.
pub fn focus(id: u64) -> Answer<()> {
    let hwnd = win::hwnd_of(id);
    unsafe {
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        }
    }
    crate::input::alt_tap()?;
    let taken = unsafe { SetForegroundWindow(hwnd) };
    if taken == 0 || !win::has_keyboard(id) {
        crate::input::alt_tap().ok();
        unsafe {
            SetForegroundWindow(hwnd);
        }
        if !win::has_keyboard(id) {
            return Err(Failure::new(
                protocol::INTERNAL,
                "Windows refused to bring that window forward",
            ));
        }
    }
    Ok(())
}

/// `close` (OD12): the window's close button, so the app may ask to save.
pub fn close(id: u64) -> Answer<()> {
    let posted = unsafe { PostMessageW(win::hwnd_of(id), WM_CLOSE, 0, 0) };
    if posted == 0 {
        return Err(Failure::new(protocol::NO_SUCH_WINDOW, "that window is gone"));
    }
    Ok(())
}

/// `launch` (OD12): `CreateProcessW` with an argv quoted by the MSVC rules —
/// never a shell, so a `&` or a `;` in an argument is data (lesson 4).
/// Returns the new process id (fix/desktop-background-windows D6: the wire
/// names the running app from it).
pub fn launch(app: &str, args: &[String]) -> Answer<u32> {
    let mut command = quote(app);
    for argument in args {
        command.push(' ');
        command.push_str(&quote(argument));
    }
    let mut buffer = wide(&command);
    let startup = StartupInfoW::default();
    let mut info = ProcessInformation::default();
    let launched = unsafe {
        CreateProcessW(
            std::ptr::null(),
            buffer.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            0,
            std::ptr::null(),
            std::ptr::null(),
            &startup,
            &mut info,
        )
    };
    if launched == 0 {
        let code = unsafe { GetLastError() };
        return Err(Failure::new(
            protocol::INTERNAL,
            format!("could not launch {app:?} (Windows error {code})"),
        ));
    }
    unsafe {
        CloseHandle(info.hThread);
        CloseHandle(info.hProcess);
    }
    Ok(info.dwProcessId)
}

/// One argv element, quoted as the C runtime parses it (the MSVC rules).
fn quote(argument: &str) -> String {
    if !argument.is_empty() && !argument.contains([' ', '\t', '"']) {
        return argument.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for character in argument.chars() {
        match character {
            '\\' => backslashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            other => {
                if backslashes > 0 {
                    out.push_str(&"\\".repeat(backslashes));
                    backslashes = 0;
                }
                out.push(other);
            }
        }
    }
    // Trailing backslashes must not escape the closing quote.
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

/// `clipboard_read` (OD12): `CF_UNICODETEXT`, or empty when there is none. The
/// text is untrusted (an app put it there) — TS treats it that way.
pub fn clipboard_read() -> Answer<String> {
    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return Err(Failure::new(protocol::INTERNAL, "could not open the clipboard"));
        }
        let handle = if IsClipboardFormatAvailable(CF_UNICODETEXT) != 0 {
            GetClipboardData(CF_UNICODETEXT)
        } else {
            std::ptr::null_mut()
        };
        let text = if handle.is_null() {
            String::new()
        } else {
            let pointer = GlobalLock(handle) as *const u16;
            if pointer.is_null() {
                String::new()
            } else {
                let mut length = 0usize;
                while *pointer.add(length) != 0 {
                    length += 1;
                }
                let slice = std::slice::from_raw_parts(pointer, length);
                let text = String::from_utf16_lossy(slice);
                GlobalUnlock(handle);
                text
            }
        };
        CloseClipboard();
        Ok(text)
    }
}

/// `clipboard_write` (OD12): replace the clipboard with `text`.
pub fn clipboard_write(text: &str) -> Answer<()> {
    let units: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = units.len() * 2;
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, bytes);
        if memory.is_null() {
            return Err(Failure::new(protocol::INTERNAL, "could not allocate the clipboard block"));
        }
        let pointer = GlobalLock(memory) as *mut u16;
        if pointer.is_null() {
            return Err(Failure::new(protocol::INTERNAL, "could not lock the clipboard block"));
        }
        std::ptr::copy_nonoverlapping(units.as_ptr(), pointer, units.len());
        GlobalUnlock(memory);
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return Err(Failure::new(protocol::INTERNAL, "could not open the clipboard"));
        }
        EmptyClipboard();
        let stored = SetClipboardData(CF_UNICODETEXT, memory);
        CloseClipboard();
        if stored.is_null() {
            return Err(Failure::new(protocol::INTERNAL, "could not set the clipboard text"));
        }
    }
    Ok(())
}

/// The `expect` frame check (OD9): the caller computed coordinates from a shot of
/// this window, and the window has moved since → the click would land elsewhere.
pub fn expect_matches(id: u64, expect: Option<Rect>) -> Answer<()> {
    let wanted = match expect {
        None => return Ok(()),
        Some(wanted) => wanted,
    };
    let current = win::bounds_of(id)
        .ok_or_else(|| Failure::new(protocol::NO_SUCH_WINDOW, "that window is gone"))?;
    let close = |one: f64, other: f64| (one - other).abs() <= 2.0;
    if close(current.x, wanted.x)
        && close(current.y, wanted.y)
        && close(current.w, wanted.w)
        && close(current.h, wanted.h)
    {
        Ok(())
    } else {
        Err(Failure::new(protocol::MOVED, "the window moved or resized since the shot"))
    }
}

/// The hit test (OD9): what is on top at that physical point must belong to the
/// target, or the click would go to another window. What the target opened and the
/// window list does not show (a menu, a drop-down's list) is its own: there is no other
/// window to click it through.
pub fn hit_test(id: u64, x: f64, y: f64) -> Answer<()> {
    let point = Point { x: x.round() as i32, y: y.round() as i32 };
    let found = unsafe { WindowFromPoint(point) };
    if found.is_null() {
        return Err(Failure::new(protocol::COVERED, "another window is covering that point"));
    }
    let root = unsafe { GetAncestor(found, GA_ROOT) };
    let root = if root.is_null() { found } else { root };
    let root = root as usize as u64;
    if root == id || (win::belongs(id, root) && !win::keep(root)) {
        Ok(())
    } else {
        Err(Failure::new(protocol::COVERED, "another window is covering that point"))
    }
}

/// OD8: Windows' UIPI silently drops input aimed at a higher integrity level, so
/// the helper refuses FIRST and says why — never an op that reports success and
/// typed nothing.
pub fn integrity_check(id: u64) -> Answer<()> {
    let target = win::pid_of(id);
    let theirs = match integrity_level(target) {
        Some(level) => level,
        // An unreadable level (a protected process) is not assumed safe.
        None => return Err(Failure::new(protocol::NO_PERMISSION, ELEVATED)),
    };
    let ours = integrity_level(unsafe { GetCurrentProcessId() }).unwrap_or(0);
    if theirs > ours {
        return Err(Failure::new(protocol::NO_PERMISSION, ELEVATED));
    }
    Ok(())
}

/// The last sub-authority of a process token's mandatory label — the integrity
/// level, as a relative id (0x1000 medium, 0x2000 high, 0x3000 system).
fn integrity_level(pid: u32) -> Option<u32> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut token: Handle = std::ptr::null_mut();
        let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
        CloseHandle(process);
        if opened == 0 {
            return None;
        }
        let mut needed: u32 = 0;
        GetTokenInformation(
            token,
            TokenIntegrityLevel,
            std::ptr::null_mut(),
            0,
            &mut needed,
        );
        if needed == 0 {
            CloseHandle(token);
            return None;
        }
        let mut buffer = vec![0u8; needed as usize];
        let read = GetTokenInformation(
            token,
            TokenIntegrityLevel,
            buffer.as_mut_ptr() as *mut c_void,
            needed,
            &mut needed,
        );
        CloseHandle(token);
        if read == 0 {
            return None;
        }
        // TOKEN_MANDATORY_LABEL { Label: SID_AND_ATTRIBUTES { Sid, Attributes } }
        let sid = *(buffer.as_ptr() as *const *mut c_void);
        if sid.is_null() {
            return None;
        }
        let count = *GetSidSubAuthorityCount(sid) as u32;
        if count == 0 {
            return None;
        }
        let last = GetSidSubAuthority(sid, count - 1);
        if last.is_null() {
            return None;
        }
        Some(*last)
    }
}
