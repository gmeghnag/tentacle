//! The probe's facts (OD6): the Win32 half only. Every decision is
//! `probe_verdict.rs`'s, so the shell just collects and reports.
use std::ffi::c_void;

use crate::fail::{Answer, Failure};
use crate::probe_verdict::{self, Facts, State};
use crate::state;
use crate::sys::*;

/// The current facts, as far as they can be read. A call that fails reports the
/// fact that makes the desktop unusable rather than inventing a good value.
pub fn collect() -> Facts {
    Facts {
        session_id: session_id(),
        window_station: object_name(unsafe { GetProcessWindowStation() }).unwrap_or_default(),
        connect_state: connect_state(),
        locked: locked(),
        input_desktop: object_name(unsafe {
            OpenInputDesktop(0, 0, DESKTOP_READOBJECTS | DESKTOP_SWITCHDESKTOP)
        }),
    }
}

/// The verdict, fresh. Re-run before EVERY acting op (OD6): a lock or a UAC
/// prompt can arrive in the middle of a lease.
pub fn check() -> (State, Option<String>) {
    probe_verdict::verdict(&collect())
}

/// `check`, plus the consequence of a bad answer: every armed token is dropped
/// and named (O13's kill switch, for a desktop that went away), and the op that
/// asked fails with the state code.
pub fn guard() -> Answer<()> {
    let (state_now, detail) = check();
    match state_now {
        State::Ok => Ok(()),
        other => {
            let reason = match other {
                State::NoDesktop => "no-desktop",
                State::Locked => "locked",
                _ => "secure-desktop",
            };
            state::stop_all(reason);
            Err(Failure::new(
                other.code(),
                detail.unwrap_or_else(|| "the desktop is not usable".to_string()),
            ))
        }
    }
}

fn session_id() -> u32 {
    let mut session: u32 = 0;
    let ok = unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut session) };
    if ok == 0 {
        return u32::MAX;
    }
    session
}

/// `WTSConnectState` for this session: anything but `WTSActive` is a detached
/// session (an RDP session someone closed), where a shot would be the last frame.
fn connect_state() -> u32 {
    let mut buffer: *mut u16 = std::ptr::null_mut();
    let mut bytes: u32 = 0;
    let ok = unsafe {
        WTSQuerySessionInformationW(
            std::ptr::null_mut(),
            WTS_CURRENT_SESSION,
            WTS_CONNECT_STATE_CLASS,
            &mut buffer,
            &mut bytes,
        )
    };
    if ok == 0 || buffer.is_null() {
        return u32::MAX;
    }
    let value = unsafe { *(buffer as *const u32) };
    unsafe { WTSFreeMemory(buffer as *mut c_void) };
    value
}

/// `WTSSessionInfoEx`'s `SessionFlags`: `WTS_SESSIONSTATE_LOCK` (0) means locked.
///
/// The struct is parsed by OFFSET, not by a `#[repr(C)]` mirror: its `i64`
/// members sit at 4-byte offsets in the real layout, which `repr(C)` would not
/// reproduce. Offsets: `Level` 0, `SessionId` 4, `SessionState` 8,
/// `SessionFlags` 12, `WinStationName` 16.
fn locked() -> bool {
    let mut buffer: *mut u16 = std::ptr::null_mut();
    let mut bytes: u32 = 0;
    let ok = unsafe {
        WTSQuerySessionInformationW(
            std::ptr::null_mut(),
            WTS_CURRENT_SESSION,
            WTS_INFO_CLASS_SESSION_INFO_EX,
            &mut buffer,
            &mut bytes,
        )
    };
    if ok == 0 || buffer.is_null() {
        return false;
    }
    let raw = unsafe { std::slice::from_raw_parts(buffer as *const u8, bytes as usize) };
    let mut flag_locked = false;
    if raw.len() >= 16 {
        let level = u32::from_ne_bytes([raw[0], raw[1], raw[2], raw[3]]);
        let flags = i32::from_ne_bytes([raw[12], raw[13], raw[14], raw[15]]);
        // `WTS_SESSIONSTATE_LOCK`/`UNLOCK` are named 0/1 but the value that comes
        // back is REVERSED on every shipping build (MS documents the reversal):
        // 1 is the locked one. Measured on the owner's PC (Round 3): flags 0 with
        // the input desktop on `Default` is an unlocked session.
        flag_locked = level == 1 && flags == WTS_SESSIONSTATE_UNLOCK;
    }
    unsafe { WTSFreeMemory(buffer as *mut c_void) };
    // Corroborated, because a wrongly-inverted build would otherwise refuse
    // everything: a locked session's input desktop is never `Default`.
    if !flag_locked {
        return false;
    }
    match object_name(unsafe {
        OpenInputDesktop(0, 0, DESKTOP_READOBJECTS | DESKTOP_SWITCHDESKTOP)
    }) {
        Some(name) => !name.eq_ignore_ascii_case("Default"),
        // No input desktop at all is `secure_desktop`/locked-ish anyway; the
        // verdict words it from the desktop name, so do not claim `locked`.
        None => false,
    }
}

/// A window station's or desktop's name. A null handle (no input desktop) is
/// `None`, and `probe_verdict` turns that into `secure_desktop`.
fn object_name(object: Handle) -> Option<String> {
    if object.is_null() {
        return None;
    }
    let mut buffer = vec![0u16; 256];
    let mut needed: u32 = 0;
    let ok = unsafe {
        GetUserObjectInformationW(
            object,
            UOI_NAME,
            buffer.as_mut_ptr() as *mut c_void,
            (buffer.len() * 2) as u32,
            &mut needed,
        )
    };
    if ok == 0 {
        return None;
    }
    Some(from_wide(&buffer))
}

/// The two controls the acting tools need (O4/OD7), as `probe.controls` reports
/// them: the kill switch (hotkey) and the input tap (both LL hooks). A helper
/// whose controls thread never came up reports neither, and the toolset then
/// offers no acting tool at all (fail closed).
pub fn controls_live() -> bool {
    crate::controls::controls_live()
}

/// The wire's failure code for a state that makes the desktop unusable: the
/// state IS the code (`no_desktop` / `locked` / `secure_desktop`).
pub fn failure(state_now: State, detail: Option<String>) -> Failure {
    Failure::new(
        state_now.code(),
        detail.unwrap_or_else(|| "the desktop is not usable".to_string()),
    )
}

/// `no_desktop`'s most common cause, spelled for the person (OD14's own text).
pub const SERVICE_HINT: &str =
    "the helper was started from a service or an ssh session: it must run in your interactive desktop (see `tentacle desktop setup`)";

/// The check a `windows`/`shot`/`tree` op runs first, so a read op never reports
/// an empty list for a desktop that simply is not there.
pub fn readable() -> Answer<()> {
    let (state_now, detail) = check();
    if state_now == State::Ok {
        return Ok(());
    }
    Err(failure(
        state_now,
        Some(match state_now {
            State::NoDesktop => SERVICE_HINT.to_string(),
            _ => detail.unwrap_or_default(),
        }),
    ))
}

/// `probe`'s own op: never a failure — a state the person can read.
pub fn state_and_detail() -> (State, Option<String>) {
    check()
}
