//! The probe's verdict (docs/feat/desktop-control-d5.md, OD6): OS facts → one
//! probe `state`. PURE, so the whole table is `cargo test`ed on any host and the
//! Win32 shell only has to collect the facts.
//!
//! Windows has no TCC: `grants` is never reported (a helper there omits it), and
//! `secure_input` has no equivalent (a UAC/credential prompt IS the secure
//! desktop, so it arrives as `secure_desktop`).

/// What the collector saw. `input_desktop` is the name `OpenInputDesktop` opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Facts {
    /// The WTS session id: 0 is the services session — no desktop there.
    pub session_id: u32,
    /// The process's window station: only `WinSta0` has a person's desktop.
    pub window_station: String,
    /// `WTSConnectState`: 0 = `WTSActive`; anything else is a detached/RDP-out.
    pub connect_state: u32,
    /// `WTSSessionInfoEx`'s lock flag.
    pub locked: bool,
    /// The input desktop this process could open, if any.
    pub input_desktop: Option<String>,
}

/// `WTSActive` (P4/OD6): the only state in which shots and input are real.
pub const WTS_ACTIVE: u32 = 0;

/// A probe state, the same strings `desktop-wire.ts` parses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Ok,
    NoDesktop,
    Locked,
    SecureDesktop,
}

impl State {
    /// The wire's spelling.
    pub fn code(self) -> &'static str {
        match self {
            State::Ok => "ok",
            State::NoDesktop => "no_desktop",
            State::Locked => "locked",
            State::SecureDesktop => "secure_desktop",
        }
    }
}

/// Facts → (state, detail). The ORDER is the plan's: no desktop at all first (an
/// ssh/service session, lesson 1), then a lock, then a secure desktop.
///
/// Mutation: drop the window-station check → a service session reports `ok` and
/// every shot is black → `tests/pure.rs` goes red.
pub fn verdict(facts: &Facts) -> (State, Option<String>) {
    if facts.session_id == 0 {
        return (State::NoDesktop, Some("session 0 (a service has no desktop)".to_string()));
    }
    if !facts.window_station.eq_ignore_ascii_case("WinSta0") {
        return (
            State::NoDesktop,
            Some(format!("window station {} (not the interactive one)", facts.window_station)),
        );
    }
    if facts.connect_state != WTS_ACTIVE {
        return (State::NoDesktop, Some("disconnected".to_string()));
    }
    if facts.locked {
        return (State::Locked, Some("screen locked".to_string()));
    }
    match facts.input_desktop.as_deref() {
        None => (State::SecureDesktop, Some("no input desktop (UAC or a credential prompt)".to_string())),
        Some(name) if name.eq_ignore_ascii_case("Default") => (State::Ok, None),
        Some(name) => (State::SecureDesktop, Some(format!("secure desktop: {name}"))),
    }
}
