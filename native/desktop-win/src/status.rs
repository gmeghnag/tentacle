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

/// How long the «stopped» strike stays before the icon goes back to idle.
pub const STRIKE_MS: u64 = 10_000;

/// One live token as the icon sees it (the latch's `Armed`, minus the rest).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lease {
    pub armed_at_ms: u64,
    pub expires_at_ms: u64,
}

/// The icon's frame (`iconFrame` in `IconFrame.swift`): idle, the SOONEST-expiring
/// live token (ring = remaining / span, orbit = `now` seconds mod 8), or struck
/// for 10 s after a stop. Pure: `now_ms` comes in.
pub fn icon_frame(
    tokens: &[Lease],
    now_ms: u64,
    stopped_at_ms: Option<u64>,
    reduce_motion: bool,
) -> crate::icon::IconFrame {
    use crate::icon::IconFrame;
    let live = tokens
        .iter()
        .filter(|one| one.expires_at_ms > now_ms)
        .min_by_key(|one| one.expires_at_ms);
    if let Some(one) = live {
        let span = one.expires_at_ms.saturating_sub(one.armed_at_ms).max(1000) as f64;
        let left = (one.expires_at_ms - now_ms) as f64;
        let fraction = (left / span).clamp(0.0, 1.0);
        let orbit = if reduce_motion { None } else { Some(((now_ms / 1000) % 8) as u8) };
        return IconFrame {
            ring_fraction: fraction,
            show_ring: true,
            orbit_index: orbit,
            struck: false,
        };
    }
    if let Some(stopped) = stopped_at_ms {
        if now_ms >= stopped && now_ms - stopped < STRIKE_MS {
            return IconFrame { struck: true, ..IconFrame::IDLE };
        }
    }
    IconFrame::IDLE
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
