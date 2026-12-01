//! The token latch (docs/feat/desktop-control-d5.md, P4/OD4): Control.swift's
//! semantics, in Rust. PURE — no Win32, no clock: the caller passes `now_ms`.
//!
//! The invariants TS relies on (`packages/tools/src/desktop-leases.ts`):
//! - ONE session at a time: a live token of another session refuses `arm` with
//!   `busy` (two people's windows never share one helper);
//! - `arm` takes the expiry as given — no cap here (D4c's 240 min is TS's);
//! - every acting op `take`s the token for ITS window: `not_armed` for anything
//!   else, `stopped` when the expiry passed;
//! - a `once` token dies with the one op it paid for, a lease stays until it is
//!   disarmed, stopped or expired;
//! - `stop_all` clears every token and NAMES them, so the caller can emit one
//!   `stopped` event each (the kill switch, a person's own input, a lock, …).
use std::collections::BTreeMap;

/// Which kind of token: `once` (one op) or `lease` (until disarmed/expired).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Once,
    Lease,
}

/// One armed token, as `arm` recorded it.
#[derive(Debug, Clone, PartialEq)]
pub struct Armed {
    pub token: String,
    /// The window it may act on; `None` for `launch`/clipboard.
    pub window: Option<u64>,
    /// OD4: the pid that owned the HWND when it was armed, re-checked per op.
    pub pid: Option<u32>,
    pub app: String,
    pub title: String,
    pub session: String,
    pub kind: Kind,
    pub armed_at_ms: u64,
    pub expires_at_ms: u64,
}

/// Why `arm` refused (the wire code comes from `protocol`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArmRefusal {
    /// Another session's live token is held (P4).
    Busy,
    /// Nothing can stop an armed token must never exist (O13): no controls.
    ControlsLost,
    /// A zero/absent expiry would arm a token nobody can time out.
    NoExpiry,
}

/// Why one acting op may not proceed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TakeRefusal {
    /// Never armed, already used, disarmed, or armed for another window.
    NotArmed,
    /// The expiry passed before the op.
    Expired,
}

/// The latch: the ONE token store. Ordered so the tray/status text is stable.
#[derive(Debug, Default)]
pub struct Latch {
    armed: BTreeMap<String, Armed>,
}

impl Latch {
    pub fn new() -> Self {
        Self::default()
    }

    /// The live tokens, oldest first.
    pub fn live(&self) -> Vec<&Armed> {
        let mut all: Vec<&Armed> = self.armed.values().collect();
        all.sort_by_key(|one| one.armed_at_ms);
        all
    }

    pub fn get(&self, token: &str) -> Option<&Armed> {
        self.armed.get(token)
    }

    pub fn is_empty(&self) -> bool {
        self.armed.is_empty()
    }

    /// Arm ONE token (P4). `expires_in_ms` is taken as given, with no cap.
    pub fn arm(&mut self, spec: Armed, controls_live: bool, now_ms: u64) -> Result<(), ArmRefusal> {
        if !controls_live {
            return Err(ArmRefusal::ControlsLost);
        }
        if spec.expires_at_ms <= now_ms {
            return Err(ArmRefusal::NoExpiry);
        }
        // One session at a time: another session's live token refuses this arm.
        let busy = self
            .armed
            .values()
            .any(|one| one.session != spec.session && one.expires_at_ms > now_ms);
        if busy {
            return Err(ArmRefusal::Busy);
        }
        let armed = Armed { armed_at_ms: now_ms, ..spec };
        self.armed.insert(armed.token.clone(), armed);
        Ok(())
    }

    /// Drop one token. `true` when it was there.
    pub fn disarm(&mut self, token: &str) -> bool {
        self.armed.remove(token).is_some()
    }

    /// `take` for an acting op: the token must be live, unexpired and armed for
    /// THIS window. A `once` token is consumed by the op it paid for.
    pub fn take(
        &mut self,
        token: &str,
        window: Option<u64>,
        now_ms: u64,
    ) -> Result<Armed, TakeRefusal> {
        let armed = self.armed.get(token).cloned().ok_or(TakeRefusal::NotArmed)?;
        if armed.expires_at_ms <= now_ms {
            self.armed.remove(token);
            return Err(TakeRefusal::Expired);
        }
        if let (Some(armed_window), Some(asked)) = (armed.window, window) {
            if armed_window != asked {
                return Err(TakeRefusal::NotArmed);
            }
        }
        if armed.kind == Kind::Once {
            self.armed.remove(token);
        }
        Ok(armed)
    }

    /// Every token whose expiry passed: the helper's backstop, named for the
    /// `stopped{expired}` events the caller emits.
    pub fn expire(&mut self, now_ms: u64) -> Vec<String> {
        let due: Vec<String> = self
            .armed
            .values()
            .filter(|one| one.expires_at_ms <= now_ms)
            .map(|one| one.token.clone())
            .collect();
        for token in &due {
            self.armed.remove(token);
        }
        due
    }

    /// Clear every token (the kill switch, the person's own input, a lock, the
    /// tap being taken away) and name them, so each gets its `stopped` event.
    pub fn stop_all(&mut self) -> Vec<String> {
        let tokens: Vec<String> = self.armed.keys().cloned().collect();
        self.armed.clear();
        tokens
    }
}
