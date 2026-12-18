//! Posting input (OD11): `SendInput`, and nothing else.
//!
//! Every event carries [`INJECT_TAG`] in `dwExtraInfo`, and that is what keeps a
//! lease alive while it acts: the LL hooks (`controls.rs`) ignore injected
//! events, so the helper's own typing is never mistaken for the person's.
//! Text goes in as `KEYEVENTF_UNICODE` (a surrogate pair is two events), which
//! needs no keyboard layout and cannot be swallowed by an IME.
use std::cell::{Cell, RefCell};
use std::mem::size_of;
use std::time::Instant;

use crate::dialog::{
    dialog_waits, may_open_for, run_chords, settled, waits_for_focus, Choice, MAX_DIALOG_WAITS,
    OPENING, PAUSE,
};
use crate::fail::{Answer, Failure};
use crate::keys::{self, Vk};
use crate::protocol::{self, MouseAction};
use crate::sys::*;
use crate::tree::Checked;
use crate::win;

fn keyboard(vk: u16, flags: u32) -> Input {
    Input {
        r#type: INPUT_KEYBOARD,
        u: InputUnion {
            ki: KeyboardInput {
                wVk: vk,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: INJECT_TAG,
            },
        },
    }
}

fn unicode(unit: u16, key_up: bool) -> Input {
    Input {
        r#type: INPUT_KEYBOARD,
        u: InputUnion {
            ki: KeyboardInput {
                wVk: 0,
                wScan: unit,
                dwFlags: KEYEVENTF_UNICODE | if key_up { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: INJECT_TAG,
            },
        },
    }
}

fn mouse_event(flags: u32, dx: i32, dy: i32, data: u32) -> Input {
    Input {
        r#type: INPUT_MOUSE,
        u: InputUnion {
            mi: MouseInput {
                dx,
                dy,
                mouseData: data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: INJECT_TAG,
            },
        },
    }
}

/// One `SendInput` call for a whole batch: the OS applies it atomically, so a
/// chord never half-lands between two calls.
fn post(events: &[Input]) -> Answer<()> {
    if events.is_empty() {
        return Ok(());
    }
    for chunk in events.chunks(256) {
        let sent = unsafe { SendInput(chunk.len() as u32, chunk.as_ptr(), size_of::<Input>() as i32) };
        if sent as usize != chunk.len() {
            return Err(Failure::new(
                protocol::INTERNAL,
                format!("Windows refused part of the input ({sent} of {})", chunk.len()),
            ));
        }
    }
    Ok(())
}

/// Where keys go. A trait, so what would be pressed is tested with nothing pressed.
pub trait Keyboard {
    /// The window in front right now.
    fn foreground(&self) -> u64;
    fn send(&mut self, events: &[Input]) -> Answer<()>;
}

/// The person's keyboard.
pub struct Real;

impl Keyboard for Real {
    fn foreground(&self) -> u64 {
        win::foreground()
    }

    fn send(&mut self, events: &[Input]) -> Answer<()> {
        post(events)
    }
}

/// The ONE way a key or a text goes out: only while `front`, the window that
/// `tree::keyboard_check` decided on, is still the one in front.
fn press(out: &mut impl Keyboard, front: u64, events: &[Input]) -> Answer<()> {
    for part in events.chunks(256) {
        let now = out.foreground();
        if front == 0 || now != front {
            return Err(Failure::keyboard_left(win::moved_to(front, now)));
        }
        out.send(part)?;
    }
    Ok(())
}

/// `type`: the text as UTF-16 code units, key down + key up each (OD11).
pub fn type_text(text: &str, front: u64, out: &mut impl Keyboard) -> Answer<()> {
    let mut events = Vec::with_capacity(text.len() * 2);
    for unit in text.encode_utf16() {
        events.push(unicode(unit, false));
        events.push(unicode(unit, true));
    }
    press(out, front, &events)
}

/// One chord's events: modifiers down, the key, then everything up in reverse
/// (so a chord cannot leave a modifier stuck down). `scan`: see [`keys::chord_key`].
pub fn chord_events(chord: &str, scan: impl FnOnce(char) -> i16) -> Answer<Vec<Input>> {
    let mut parsed = keys::parse_chord(chord).ok_or_else(|| {
        Failure::new(protocol::BAD_REQUEST, format!("{chord:?} is not a postable chord"))
    })?;
    let mut key = keys::vk_for(&parsed.key)
        .ok_or_else(|| Failure::new(protocol::BAD_REQUEST, format!("{chord:?} names no key")))?;
    if let (Vk::Char(letter), true) = (key, parsed.ctrl || parsed.alt) {
        let (code, shift) = keys::chord_key(letter, scan).map_err(|why| {
            Failure::new(protocol::BAD_REQUEST, format!("{chord:?}: {letter:?} {why}"))
        })?;
        key = Vk::Code(code);
        parsed.shift |= shift;
    }
    let mut modifiers: Vec<u16> = Vec::new();
    if parsed.ctrl {
        modifiers.push(0x11);
    }
    if parsed.alt {
        modifiers.push(0x12);
    }
    if parsed.shift {
        modifiers.push(0x10);
    }
    let mut events: Vec<Input> = modifiers.iter().map(|code| keyboard(*code, 0)).collect();
    match key {
        Vk::Code(code) => {
            events.push(keyboard(code, 0));
            events.push(keyboard(code, KEYEVENTF_KEYUP));
        }
        Vk::Char(letter) => {
            let mut units = [0u16; 2];
            for unit in letter.encode_utf16(&mut units) {
                events.push(unicode(*unit, false));
                events.push(unicode(*unit, true));
            }
        }
    }
    for modifier in modifiers.iter().rev() {
        events.push(keyboard(*modifier, KEYEVENTF_KEYUP));
    }
    Ok(events)
}

/// `keys`, one chord at a time: `check` (`tree::keyboard_check`) runs ahead of each
/// (fix/desktop-sheet-dialog D3: the chord before it may have opened a dialog), and its
/// refusal posts nothing more. An unpostable chord anywhere still posts nothing at all. `focus_watch` is
/// `tree::focus_watch`: a Tab in a dialog is waited for when a Space comes after it.
pub fn keys<W: FnMut() -> bool>(
    chords: &[String],
    named: Option<&Choice>,
    mut check: impl FnMut(&str) -> Answer<Checked>,
    mut focus_watch: impl FnMut() -> Answer<Option<W>>,
    mut still_armed: impl FnMut() -> Answer<()>,
    out: &mut impl Keyboard,
) -> Answer<()> {
    let pressed = Cell::new(0);
    let sent_at = RefCell::new(Vec::<Instant>::new());
    let front = Cell::new(0);
    if dialog_waits(chords) > MAX_DIALOG_WAITS {
        let message = "nothing was sent: this list is too long to watch for a dialog between its \
                       keys. Send it in shorter parts";
        return Err(Failure::new(protocol::BAD_REQUEST, message));
    }
    let built = chords.iter().map(|chord| chord_events(chord, win::scan_key));
    let built = built.collect::<Answer<Vec<_>>>()?;
    let check = |chord: &str| {
        let sent_at = sent_at.borrow();
        let openers = sent_at.iter().zip(chords).filter(|(_, before)| may_open_for(before, chord));
        let opened = openers.map(|(at, _)| *at).max();
        let checked = loop {
            let checked = check(chord).map_err(|failure| failure.after(pressed.get()))?;
            if checked.choice.is_some() || opened.is_none_or(|at| at.elapsed() >= OPENING) {
                break checked;
            }
            std::thread::sleep(PAUSE);
        };
        front.set(checked.front);
        Ok(checked.choice)
    };
    let refused = run_chords(chords, named, check, |index, _| {
        let moved = if waits_for_focus(chords, index) {
            focus_watch().map_err(|failure| failure.after(pressed.get()))?
        } else {
            None
        };
        if index > 0 {
            still_armed()?;
        }
        press(out, front.get(), &built[index]).map_err(|failure| failure.after(index))?;
        pressed.set(index + 1);
        sent_at.borrow_mut().push(Instant::now());
        if index + 1 < chords.len() {
            std::thread::sleep(CHORD_GAP);
        }
        if let Some(moved) = moved {
            if !settled(moved, || std::thread::sleep(CHORD_GAP)) {
                let message = "Tab did not move the focus in that dialog, so the keys after it \
                               were not sent: look, then send them";
                return Err(Failure::new(protocol::INTERNAL, message).after(index + 1));
            }
        }
        Ok(())
    })?;
    match refused {
        Some((done, found)) => Err(Failure::dialog_choice(found, Some(done))),
        None => Ok(()),
    }
}

/// Lets the app take one chord before the next one's dialog check.
const CHORD_GAP: std::time::Duration = PAUSE;

/// A tagged ALT tap: Windows' foreground lock lets the process that just
/// received an ALT key bring a window forward (OD10's own rule).
pub fn alt_tap() -> Answer<()> {
    post(&[keyboard(0x12, 0), keyboard(0x12, KEYEVENTF_KEYUP)])
}

/// Physical virtual-screen point → `SendInput`'s normalized 0…65535.
fn normalized(x: f64, y: f64) -> (i32, i32) {
    let screen = win::virtual_screen();
    let scale_x = 65535.0 / screen.w.max(1.0);
    let scale_y = 65535.0 / screen.h.max(1.0);
    let nx = ((x - screen.x) * scale_x).round().clamp(0.0, 65535.0) as i32;
    let ny = ((y - screen.y) * scale_y).round().clamp(0.0, 65535.0) as i32;
    (nx, ny)
}

fn move_event(x: f64, y: f64) -> Input {
    let (nx, ny) = normalized(x, y);
    mouse_event(
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        nx,
        ny,
        0,
    )
}

/// The pointer, at a physical global point.
pub fn move_to(x: f64, y: f64) -> Answer<()> {
    post(&[move_event(x, y)])
}

/// One mouse gesture (`DesktopMouseArgs`), at physical global points.
pub fn mouse(
    action: MouseAction,
    x: f64,
    y: f64,
    to: Option<(f64, f64)>,
    delta: Option<(f64, f64)>,
) -> Answer<()> {
    let mut events = vec![move_event(x, y)];
    match action {
        MouseAction::Move => {}
        MouseAction::Click => {
            events.push(mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0));
            events.push(mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0));
        }
        MouseAction::Double => {
            for _ in 0..2 {
                events.push(mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0));
                events.push(mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0));
            }
        }
        MouseAction::Right => {
            events.push(mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0));
            events.push(mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0));
        }
        MouseAction::Drag => {
            let (end_x, end_y) = to.ok_or_else(|| {
                Failure::new(protocol::BAD_REQUEST, "a drag needs an end point")
            })?;
            events.push(mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0));
            // A drag is a movement, not a teleport: eight steps, so a
            // drag-and-drop target sees a gesture it recognises.
            for step in 1..=8u32 {
                let part = step as f64 / 8.0;
                events.push(move_event(x + (end_x - x) * part, y + (end_y - y) * part));
            }
            events.push(mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0));
        }
        MouseAction::Scroll => {
            let (_, lines) = delta.unwrap_or((0.0, 0.0));
            let amount = (lines * WHEEL_DELTA as f64).round() as i32;
            if amount != 0 {
                events.push(mouse_event(MOUSEEVENTF_WHEEL, 0, 0, amount as u32));
            }
        }
    }
    post(&events)
}
