//! The indicator's text (docs/feat/desktop-control-d5.md, P5/OD16): a Rust port
//! of `StatusModel.swift`, kept PURE so the tray tooltip, the menu and the tests
//! share one spelling. Two rules from the macOS model:
//! - text, never colour alone (`▶ tentacle · Notes · 4:58`);
//! - `h:mm:ss` once the time left passes an hour (D4c's 240 min needs it);
//! - `canExtend` only for a LEASE, never for a one-shot token.

/// What the indicator is looking at.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mode {
    /// No helper activity: the plain `tentacle` label.
    Idle,
    /// A token is armed for `app`, with `remaining_ms` left.
    Active { app: String, remaining_ms: u64, lease: bool },
}

/// The indicator's precomputed view: the component renders, it does not decide.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct View {
    pub text: String,
    /// The tray may offer "+10 min" (a lease only — d4c OD4).
    pub can_extend: bool,
}

/// `m:ss` under an hour, `h:mm:ss` at or over it (P5).
pub fn clock_text(remaining_ms: u64) -> String {
    let total = remaining_ms / 1000;
    let hours = total / 3600;
    let minutes = (total % 3600) / 60;
    let seconds = total % 60;
    if hours > 0 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes}:{seconds:02}")
    }
}

/// The one spelling of the indicator's text.
pub fn view(mode: &Mode) -> View {
    match mode {
        Mode::Idle => View { text: "tentacle".to_string(), can_extend: false },
        Mode::Active { app, remaining_ms, lease } => {
            let label = if app.is_empty() { "a window" } else { app.as_str() };
            View {
                text: format!("▶ tentacle · {label} · {}", clock_text(*remaining_ms)),
                can_extend: *lease,
            }
        }
    }
}
