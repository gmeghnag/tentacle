//! The Win32 half of `group.rs` (docs/fix/desktop-indicator-single.md): three
//! named mutexes in `Local\` — this LOGIN SESSION, so two users, or two Windows
//! sessions, have one icon each.
//!
//! Holding a lock = the handle `CreateMutexW` gave us WITHOUT
//! `ERROR_ALREADY_EXISTS`. «Does someone hold it?» = `OpenMutexW` succeeds, which
//! needs no handle from us (a look creates nothing, so looking helpers do not
//! block an arm, except for an instant while a lock is being freed). An
//! `ERROR_ACCESS_DENIED` look counts as «held by someone» (an elevated tentacle).
use std::ffi::c_void;

use crate::group::{Locks, ARMED};
use crate::sys::*;

const NO_HANDLE: Handle = std::ptr::null_mut::<c_void>();

/// The three mutexes. `prefix` is `Local\tentacle-desktop-` in production; tests
/// pass their own, so a real helper running next to them cannot take part.
pub struct MutexLocks {
    armed_name: String,
    busy_name: String,
    idle_name: String,
    armed: Handle,
    busy: Handle,
    idle: Handle,
}

impl MutexLocks {
    pub fn new(prefix: &str) -> Self {
        Self {
            armed_name: format!("{prefix}armed"),
            busy_name: format!("{prefix}busy"),
            idle_name: format!("{prefix}idle"),
            armed: NO_HANDLE,
            busy: NO_HANDLE,
            idle: NO_HANDLE,
        }
    }
}

impl Default for MutexLocks {
    fn default() -> Self {
        // The three pinned names (W12): every build must agree on them.
        Self::new(ARMED.trim_end_matches("armed"))
    }
}

/// A `HANDLE` is a process-wide kernel object reference, usable from any thread;
/// this struct is only ever touched under the group's mutex.
unsafe impl Send for MutexLocks {}

impl Drop for MutexLocks {    fn drop(&mut self) {
        self.release_armed();
        self.set_busy(false);
        self.release_idle();
    }
}

/// `CreateMutexW` → the handle, and whether the object already existed. `None`
/// when the object cannot be created at all.
fn create_mutex(name: &str) -> Option<(Handle, bool)> {
    let wide_name = wide(name);
    unsafe {
        let handle = CreateMutexW(std::ptr::null(), 0, wide_name.as_ptr());
        if handle.is_null() {
            return None;
        }
        Some((handle, GetLastError() == ERROR_ALREADY_EXISTS))
    }
}

/// Is the object open anywhere? `ERROR_ACCESS_DENIED` counts as «yes».
fn mutex_exists(name: &str) -> bool {
    let wide_name = wide(name);
    unsafe {
        let handle = OpenMutexW(SYNCHRONIZE, 0, wide_name.as_ptr());
        if handle.is_null() {
            return GetLastError() == ERROR_ACCESS_DENIED;
        }
        CloseHandle(handle);
        true
    }
}

/// Close one handle of ours (`null` is a no-op).
fn close(handle: Handle) {
    if !handle.is_null() {
        unsafe {
            CloseHandle(handle);
        }
    }
}

fn close_slot(slot: &mut Handle) {
    close(*slot);
    *slot = NO_HANDLE;
}

impl Locks for MutexLocks {
    fn take_armed(&mut self) -> Result<bool, String> {
        if !self.armed.is_null() {
            return Ok(true);
        }
        let (handle, existed) = create_mutex(&self.armed_name)
            .ok_or_else(|| "the desktop lock could not be created".to_string())?;
        if existed {
            // Someone else's: our handle keeps the object alive for an instant,
            // which is what `others_armed` sees — close it and say «busy».
            close(handle);
            return Ok(false);
        }
        self.armed = handle;
        Ok(true)
    }

    fn release_armed(&mut self) {
        close_slot(&mut self.armed);
    }

    fn others_armed(&mut self) -> bool {
        if !self.armed.is_null() {
            return false;
        }
        mutex_exists(&self.armed_name)
    }

    fn set_busy(&mut self, on: bool) {
        if on {
            if !self.busy.is_null() {
                return;
            }
            // `busy` is SHARED: any handle is a hold, whether or not we created
            // the object.
            if let Some((handle, _)) = create_mutex(&self.busy_name) {
                self.busy = handle;
            }
        } else {
            close_slot(&mut self.busy);
        }
    }

    fn others_busy(&mut self) -> bool {
        if !self.busy.is_null() {
            return false;
        }
        mutex_exists(&self.busy_name)
    }

    fn take_idle(&mut self) -> bool {
        if !self.idle.is_null() {
            return true;
        }
        let Some((handle, existed)) = create_mutex(&self.idle_name) else {
            return false;
        };
        if existed {
            close(handle);
            return false;
        }
        self.idle = handle;
        true
    }

    fn release_idle(&mut self) {
        close_slot(&mut self.idle);
    }

    fn armed_object_exists(&mut self) -> bool {
        if !self.armed.is_null() {
            return true;
        }
        mutex_exists(&self.armed_name)
    }
}
