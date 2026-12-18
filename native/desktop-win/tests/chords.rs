//! docs/fix/desktop-win-window-scope.md, D3: what `input::keys` hands to `SendInput`
//! for a chord. Nothing is posted here.
#![cfg(windows)]
use tentacle_desktop::dialog::Choice;
use tentacle_desktop::fail::{Answer, Failure};
use tentacle_desktop::input::{chord_events, keys, type_text, Keyboard};
use tentacle_desktop::protocol;
use tentacle_desktop::sys::{Input, INPUT_KEYBOARD, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE};
use tentacle_desktop::tree::Checked;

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

/// A keyboard that presses nothing. Window 8 comes in front after `stays` sends.
struct Fake {
    stays: usize,
    sent: usize,
}

impl Keyboard for Fake {
    fn foreground(&self) -> u64 {
        if self.sent < self.stays { 7 } else { 8 }
    }
    fn send(&mut self, events: &[Input]) -> Answer<()> {
        assert!(!events.is_empty());
        self.sent += 1;
        Ok(())
    }
}

/// `keys`, with every chord decided on window 7. How many went out, and the answer.
fn press_all(chords: &[String], stays: usize) -> (usize, Answer<()>) {
    let mut out = Fake { stays, sent: 0 };
    let check = |_: &str| Ok(Checked { front: 7, choice: None });
    let answer = keys(chords, None, check, || Ok(None::<fn() -> bool>), || Ok(()), &mut out);
    (out.sent, answer)
}

/// The last step before EVERY key: is the window it was decided on still in front?
/// Mutation: no look in `input::press` → red.
#[test]
fn no_key_goes_out_once_another_window_is_in_front() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/named-keys.json")).expect("the fixture");
    let named = fixture["namedKeys"].as_array().expect("names").iter();
    let all = named.map(|name| name.as_str().expect("a name")).chain(["a", "1"]);
    for key in all {
        for held in ["", "ctrl+", "alt+", "shift+"] {
            let chord = [format!("{held}{key}")];
            assert_eq!(press_all(&chord, 1), (1, Ok(())), "{chord:?}");
            assert_eq!(press_all(&chord, 0), (0, Err(Failure::keyboard_left(None))), "{chord:?}");
        }
    }
    let text = |stays| {
        let mut out = Fake { stays, sent: 0 };
        (type_text(&"x".repeat(200), 7, &mut out).is_ok(), out.sent)
    };
    assert_eq!(text(2), (true, 2));
    assert_eq!(text(1), (false, 1), "a long text stops too");
    assert_eq!(text(0), (false, 0));
}

#[test]
fn a_list_stops_at_the_key_before_which_the_window_changed_and_says_how_many_went_out() {
    let chords = ["enter", "forwarddelete", "esc"].map(String::from);
    let (sent, answer) = press_all(&chords, 1);
    assert_eq!(sent, 1);
    assert!(answer.is_err_and(|why| why.message.contains("the first key was already pressed")));
}

/// Notepad's first dialog came 90 ms after `ctrl+w` (measured), so an Enter sent 10 ms
/// after it waited in the app's queue and pressed «Save», which nobody had been asked.
/// Mutation: look once before each key → red.
#[test]
fn a_dialog_that_opens_late_is_seen_before_the_key_that_would_press_its_button() {
    let sent_before_a_dialog = |chords: &[&str]| {
        let chords: Vec<String> = chords.iter().map(|chord| chord.to_string()).collect();
        let mut out = Fake { stays: 9, sent: 0 };
        let mut looks = 0;
        let check = |chord: &str| {
            looks += 1;
            let up = chord != chords[0] && looks > 10;
            Ok(Checked { front: 7, choice: up.then(Choice::default) })
        };
        let answer = keys(&chords, None, check, || Ok(None::<fn() -> bool>), || Ok(()), &mut out);
        (out.sent, answer.is_err())
    };
    assert_eq!(sent_before_a_dialog(&["ctrl+w", "enter"]), (1, true));
    assert_eq!(sent_before_a_dialog(&["forwarddelete", "down", "enter"]), (2, true));
    assert_eq!(sent_before_a_dialog(&["down", "down", "enter"]), (3, false), "no wait");
}

/// The request ends at 30 s: a list that would wait longer is refused whole.
/// Mutation: no such check → keys go out → red.
#[test]
fn a_list_that_would_wait_too_long_is_refused_before_its_first_key() {
    let list: Vec<String> = ["1", "down", "enter"].repeat(21).into_iter().map(String::from).collect();
    let (sent, answer) = press_all(&list, 999);
    assert_eq!((sent, answer.map_err(|why| why.code)), (0, Err(protocol::BAD_REQUEST)));
    let moves: Vec<String> = vec!["down".into(); 100];
    assert_eq!(press_all(&moves, 999), (100, Ok(())));
}
