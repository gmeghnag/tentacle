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
//!
//! One token store per helper, and CROSS-PROCESS that is the whole rule
//! (docs/fix/desktop-indicator-single.md): the desktop group's `armed` lock
//! (`group.rs`) is held while this latch has a token OR an arm is in flight, so
//! at most ONE helper is armed and its own icon, menu and stop cover every live
//! token. Nothing is ever sent between helpers.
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
    /// A stop, or a disarm of THIS token, landed while the arm was in flight
    /// (D3/W9): the token must not appear afterwards.
    Stopped,
}

/// What an arm recorded under the latch's own lock when it began (D3).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Since(u64);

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
    /// Arms and acting ops in flight: the desktop group's `armed` lock is not
    /// released while one is, and a `once` token leaves the latch before its op
    /// has run (W2).
    in_flight: u32,
    /// Bumped by every `stop_all`, and by every removal of a token while an arm
    /// is in flight, so an arm that began before it can see it (D3).
    seq: u64,
    stop_seq: u64,
    disarm_seq: BTreeMap<String, u64>,
}

impl Latch {
    pub fn new() -> Self {
        Self::default()
    }

    /// An arm or an acting op begins; the returned mark is what the final
    /// `arm` compares against (D3/W9).
    pub fn begin_in_flight(&mut self) -> Since {
        self.in_flight += 1;
        Since(self.seq)
    }

    /// It ended. The disarm marks go with the last one: nothing in flight can
    /// still be waiting to see them.
    pub fn end_in_flight(&mut self) {
        self.in_flight = self.in_flight.saturating_sub(1);
        if self.in_flight == 0 {
            self.disarm_seq.clear();
        }
    }

    pub fn in_flight(&self) -> u32 {
        self.in_flight
    }

    /// Empty with nothing in flight: the moment the group's `armed` may be freed
    /// (D4/W2).
    pub fn idle(&self) -> bool {
        self.armed.is_empty() && self.in_flight == 0
    }

    /// The live token the tray names: the SOONEST-expiring one, not the oldest
    /// (W5) — the menu must speak about the one that ends first.
    pub fn soonest_expiring(&self) -> Option<&Armed> {
        self.armed.values().min_by_key(|one| one.expires_at_ms)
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
    /// `since` is the mark `begin_in_flight` returned: an arm that no stop and no
    /// disarm of its own token overtook is the only one that may store it (D3).
    pub fn arm(
        &mut self,
        spec: Armed,
        controls_live: bool,
        now_ms: u64,
        since: Option<Since>,
    ) -> Result<(), ArmRefusal> {
        if let Some(since) = since {
            let disarmed = self
                .disarm_seq
                .get(&spec.token)
                .is_some_and(|seq| *seq > since.0);
            if self.stop_seq > since.0 || disarmed {
                return Err(ArmRefusal::Stopped);
            }
        }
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

    /// Drop one token. `true` when it was there. A disarm that arrives while an
    /// arm is in flight is remembered, so an arm of that token cannot land after
    /// it (D3/W9).
    pub fn disarm(&mut self, token: &str) -> bool {
        if self.in_flight > 0 {
            self.seq += 1;
            let seq = self.seq;
            self.disarm_seq.insert(token.to_string(), seq);
        }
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
    /// The counter moves even when there was nothing to clear: a stop is what an
    /// arm in flight must see (D3).
    pub fn stop_all(&mut self) -> Vec<String> {
        self.seq += 1;
        self.stop_seq = self.seq;
        let tokens: Vec<String> = self.armed.keys().cloned().collect();
        self.armed.clear();
        tokens
    }
}

/// Is this low-level hook event the PERSON's (fix/desktop-background-windows
/// OD3)? Only an event WE injected — `LL*HF_INJECTED` AND our `tag` in its
/// extra info — is not: another program's injected input counts as the person,
/// as on the Mac («not ours ⇒ person», `Control.swift`). Since focus is no
/// longer a stop, this is what keeps any foreign input a stop.
pub fn is_person(injected: bool, extra_info: usize, tag: usize) -> bool {
    !injected || extra_info != tag
}
