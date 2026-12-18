//! Canonical chord → Windows virtual key (docs/feat/desktop-control-d5.md, OD2).
//! PURE: the table is data, so a chord name TS can spell is a name this crate
//! proves it can post — `tests/pure.rs` walks the fixture the TS table generates
//! (`tests/fixtures/named-keys.json`, kept level by `@tentacle/core`'s test).
//!
//! The helper makes NO policy decision here: `desktop-keys.ts` already refused
//! what the OS acts on and classified what a lease covers. What this module does
//! is prove the name is postable at all — an unknown key is `bad_request`, never
//! a guess.

/// A key's virtual-key code, or a printable character: text on its own, a key of
/// the current layout under ctrl or alt ([`chord_key`], at post time).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Vk {
    Code(u16),
    Char(char),
}

/// One chord's modifiers, in the canonical order the wire spells them.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Chord {
    pub win: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub key: String,
}

/// The named (non-printable) keys: canonical name → virtual key. The set is
/// exactly `NAMED_KEYS` in `packages/core/src/desktop-keys.ts`.
pub fn named_vk(key: &str) -> Option<u16> {
    let code = match key {
        "enter" => 0x0D,
        "tab" => 0x09,
        "esc" => 0x1B,
        "space" => 0x20,
        "backspace" => 0x08,
        "forwarddelete" => 0x2E,
        "up" => 0x26,
        "down" => 0x28,
        "left" => 0x25,
        "right" => 0x27,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        _ => return function_vk(key),
    };
    Some(code)
}

/// `f1`…`f20` (O12): VK_F1 is 0x70 and the range is contiguous.
fn function_vk(key: &str) -> Option<u16> {
    let digits = key.strip_prefix('f')?;
    if digits.is_empty() || digits.len() > 2 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let number: u16 = digits.parse().ok()?;
    (1..=20).contains(&number).then_some(0x70 + number - 1)
}

/// A chord's key, as the poster needs it: a virtual key, or one printable
/// character sent as `KEYEVENTF_UNICODE` (OD11).
pub fn vk_for(key: &str) -> Option<Vk> {
    if let Some(code) = named_vk(key) {
        return Some(Vk::Code(code));
    }
    let mut chars = key.chars();
    let only = chars.next()?;
    if chars.next().is_some() || !only.is_ascii() || (only as u32) <= 0x20 || (only as u32) >= 0x7F {
        return None;
    }
    Some(Vk::Char(only))
}

/// The key a character is under ctrl or alt, and whether it takes shift: a shortcut
/// is a KEY, and a character posted as text is not one (`ctrl+w` typed a «w»).
/// `scan` is `VkKeyScanExW` on the layout in use. `Err`: what to tell the caller.
///
/// A letter or a digit is its own virtual key on every layout: that is what apps
/// compare with, while `scan` answers shift for a French `1` and nothing for a
/// Greek keyboard's «w».
pub fn chord_key(
    character: char,
    scan: impl FnOnce(char) -> i16,
) -> Result<(u16, bool), &'static str> {
    if character.is_ascii_alphanumeric() {
        return Ok((character.to_ascii_uppercase() as u16, false));
    }
    // Low byte: the virtual key. High byte: 1 shift, 2 ctrl, 4 alt. -1: no such key.
    let [key, state] = scan(character).to_le_bytes();
    match state {
        // «'» on a Hebrew layout is the W key: the ask said ctrl+', the app would close.
        0 | 1 if key.is_ascii_uppercase() => Err("is a letter's key on this keyboard layout"),
        0 | 1 => Ok((u16::from(key), state == 1)),
        0xFF => Err("is not on this keyboard layout"),
        // AltGr IS ctrl+alt: adding it would post a different shortcut.
        _ => Err("needs AltGr on this keyboard layout"),
    }
}

/// `"ctrl+shift+t"` → a [`Chord`]. `None` for anything TS could not have sent.
///
/// The Windows key is refused HERE too (defense in depth, OD13): TS refuses it,
/// and a hostile frame must not reach `SendInput` with Win+L either.
pub fn parse_chord(chord: &str) -> Option<Chord> {
    let mut parsed = Chord::default();
    let parts: Vec<&str> = chord.split('+').collect();
    if parts.iter().any(|part| part.is_empty()) {
        return None;
    }
    let (key, modifiers) = parts.split_last()?;
    for modifier in modifiers {
        match *modifier {
            "cmd" => parsed.win = true,
            "ctrl" => parsed.ctrl = true,
            "alt" => parsed.alt = true,
            "shift" => parsed.shift = true,
            _ => return None,
        }
    }
    if parsed.win {
        return None;
    }
    vk_for(key)?;
    parsed.key = (*key).to_string();
    Some(parsed)
}

/// Every virtual key a chord needs, in posting order: modifiers first, then the
/// key, so a poster can press and release them symmetrically.
pub fn vks_of(chord: &Chord) -> Option<Vec<u16>> {
    let mut codes = Vec::new();
    if chord.ctrl {
        codes.push(0x11);
    }
    if chord.alt {
        codes.push(0x12);
    }
    if chord.shift {
        codes.push(0x10);
    }
    if let Some(Vk::Code(code)) = vk_for(&chord.key) {
        codes.push(code);
    }
    Some(codes)
}
