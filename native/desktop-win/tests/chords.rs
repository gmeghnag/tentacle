//! docs/fix/desktop-win-window-scope.md, D3: what `input::keys` hands to `SendInput`
//! for a chord. Nothing is posted here.
#![cfg(windows)]
use tentacle_desktop::input::chord_events;
use tentacle_desktop::protocol;
use tentacle_desktop::sys::{INPUT_KEYBOARD, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE};

#[derive(Debug, PartialEq)]
enum Event {
    Down(u16),
    Up(u16),
    /// A Unicode packet: text, whatever modifier is held.
    Text(char),
}
use Event::{Down, Text, Up};

const CTRL: u16 = 0x11;
const ALT: u16 = 0x12;
const SHIFT: u16 = 0x10;

/// An Italian keyboard, as `VkKeyScanExW` answers for it: «/» is shift+7, «@» AltGr.
fn italian(character: char) -> i16 {
    match character {
        '/' => 0x137,
        '@' => 0x6C0,
        _ => -1,
    }
}

fn events(chord: &str) -> Result<Vec<Event>, &'static str> {
    let built = chord_events(chord, italian).map_err(|failure| failure.code)?;
    let mut out = Vec::new();
    for event in built {
        assert_eq!(event.r#type, INPUT_KEYBOARD);
        let key = unsafe { event.u.ki };
        let up = key.dwFlags & KEYEVENTF_KEYUP != 0;
        if key.dwFlags & KEYEVENTF_UNICODE == 0 {
            out.push(if up { Up(key.wVk) } else { Down(key.wVk) });
        } else if !up {
            out.push(Text(char::from_u32(key.wScan.into()).expect("one unit")));
        }
    }
    Ok(out)
}

/// Mutation: drop the `chord_key` block from `chord_events` → the letter is text
/// again (`ctrl+w` types a «w») → red.
#[test]
fn under_ctrl_or_alt_a_character_is_pressed_as_a_key_and_the_modifiers_come_up() {
    assert_eq!(events("ctrl+w"), Ok(vec![Down(CTRL), Down(0x57), Up(0x57), Up(CTRL)]));
    assert_eq!(events("alt+f"), Ok(vec![Down(ALT), Down(0x46), Up(0x46), Up(ALT)]));
    assert_eq!(
        events("ctrl+/"),
        Ok(vec![Down(CTRL), Down(SHIFT), Down(0x37), Up(0x37), Up(SHIFT), Up(CTRL)])
    );
    assert_eq!(events("ctrl+@"), Err(protocol::BAD_REQUEST));
}

/// Mutation: press every character as a key → red.
#[test]
fn without_ctrl_or_alt_a_character_is_still_text() {
    assert_eq!(events("w"), Ok(vec![Text('w')]));
    assert_eq!(events("shift+w"), Ok(vec![Down(SHIFT), Text('w'), Up(SHIFT)]));
}
