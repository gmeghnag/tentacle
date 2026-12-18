//! Which dialog button would this input press? (docs/fix/desktop-sheet-dialog.md D3)
//!
//! The Windows twin of the Mac helper's `DialogChoice.swift`. PURE over
//! [`Element`] — `tree.rs` implements it on UI Automation — so the table is
//! tested on any host. It reports structure and holds no word list: the TS side
//! decides what deletes or discards.
use crate::keys;
use crate::protocol::MouseAction;

/// What an input would press. `presses` empty: a dialog whose buttons cannot be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    pub presses: Vec<String>,
    pub text: String,
}

/// One accessibility element as the rule reads it.
pub trait Element: Sized {
    fn is_dialog(&self) -> bool;
    fn is_button(&self) -> bool;
    /// A title bar or a list: what is inside is not one of the dialog's buttons.
    fn is_apart(&self) -> bool;
    fn is_static_text(&self) -> bool;
    /// Takes typed characters, so a letter there is no mnemonic.
    fn is_text_field(&self) -> bool;
    /// The button Enter presses when no button has the focus.
    fn is_default(&self) -> bool;
    fn label(&self) -> String;
    fn contains(&self, x: f64, y: f64) -> bool;
    fn parent(&self) -> Option<Self>;
    fn children(&self) -> Vec<Self>;
}

/// How one input reaches a button.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Press {
    Pointer { x: f64, y: f64 },
    /// The focused button, else the default one.
    Enter,
    /// Space: the focused button, if a button has the focus.
    Space,
    /// Typed characters: mnemonics outside a text field; in one, only a newline
    /// presses (the default button).
    Text { newline: bool },
    /// A chord with ctrl or alt: any button may own it.
    Chord,
}

/// The D3 table for one chord. `None`: no button (esc, tab, arrows).
pub fn press_of_chord(chord: &str) -> Option<Press> {
    let parsed = keys::parse_chord(chord)?;
    if parsed.ctrl || parsed.alt || parsed.win {
        return Some(Press::Chord);
    }
    match parsed.key.as_str() {
        "enter" => Some(Press::Enter),
        "space" => Some(Press::Space),
        key if key.chars().count() == 1 => Some(Press::Text { newline: false }),
        _ => None,
    }
}

pub fn press_of_text(text: &str) -> Press {
    Press::Text { newline: text.contains(['\n', '\r']) }
}

pub fn press_of_mouse(action: MouseAction, x: f64, y: f64) -> Option<Press> {
    match action {
        MouseAction::Click | MouseAction::Double | MouseAction::Drag => {
            Some(Press::Pointer { x, y })
        }
        MouseAction::Move | MouseAction::Right | MouseAction::Scroll => None,
    }
}

/// Deeper than any real tree: only a parent cycle gets here.
const MAX_PARENTS: usize = 200;
/// One larger than this is «unreadable», never «it has only these buttons».
pub const DIALOG_MAX_NODES: usize = 400;
pub const DIALOG_TEXT_MAX_CHARS: usize = 1000;

/// The nearest dialog an element is in (itself included).
fn enclosing_dialog<E: Element>(element: Option<E>) -> Option<E> {
    let mut current = element;
    for _ in 0..MAX_PARENTS {
        let here = current?;
        if here.is_dialog() {
            return Some(here);
        }
        current = here.parent();
    }
    None
}

/// The button an element is, or is inside of, without leaving its dialog.
fn enclosing_button<E: Element>(element: &E) -> Option<String> {
    let mut label = if element.is_button() { Some(element.label()) } else { None };
    if element.is_dialog() {
        return None;
    }
    let mut current = element.parent();
    for _ in 0..MAX_PARENTS {
        let Some(here) = current else { return label };
        if here.is_dialog() {
            return label;
        }
        if here.is_apart() {
            return None;
        }
        if label.is_none() && here.is_button() {
            label = Some(here.label());
        }
        current = here.parent();
    }
    label
}

struct Parts<E> {
    /// `None`: the dialog is too large to read whole.
    buttons: Option<Vec<E>>,
    text: String,
}

/// A dialog's own buttons and words, breadth first.
fn parts<E: Element>(dialog: &E) -> Parts<E> {
    let mut buttons = Vec::new();
    let mut words: Vec<String> = Vec::new();
    let mut level = dialog.children();
    let mut seen = 0;
    let mut whole = true;
    'walk: while !level.is_empty() {
        let mut below = Vec::new();
        for element in level {
            if seen >= DIALOG_MAX_NODES {
                whole = false;
                break 'walk;
            }
            seen += 1;
            if element.is_button() {
                buttons.push(element);
                continue;
            }
            if element.is_static_text() {
                let label = element.label();
                if !label.is_empty() {
                    words.push(label);
                }
            }
            if !element.is_apart() {
                below.extend(element.children());
            }
        }
        level = below;
    }
    Parts {
        buttons: whole.then_some(buttons),
        text: words.join(" ").chars().take(DIALOG_TEXT_MAX_CHARS).collect(),
    }
}

/// PURE: what `press` would press, or `None` when it presses no dialog button.
/// `at`: the element under the pointer (or the node it names). `focused`: the
/// element with the keyboard. `window`: the window the input is for. Each is read
/// only when the press needs it.
///
/// A button that cannot be told from the others is ALL the dialog's buttons;
/// buttons that cannot be read are an empty list (the TS side asks).
pub fn dialog_choice<E: Element>(
    press: Press,
    at: impl FnOnce() -> Option<E>,
    focused: impl FnOnce() -> Option<E>,
    window: impl FnOnce() -> Option<E>,
) -> Option<Choice> {
    if let Press::Pointer { x, y } = press {
        let Some(hit) = at() else {
            return enclosing_dialog(window()).map(|dialog| every(&dialog));
        };
        let button = enclosing_button(&hit);
        let dialog = enclosing_dialog(Some(hit))?;
        let found = parts(&dialog);
        if let Some(label) = button {
            return Some(Choice { presses: vec![label], text: found.text });
        }
        // Some apps answer with the container: a button's own frame still counts.
        let Some(buttons) = found.buttons else {
            return Some(Choice { presses: Vec::new(), text: found.text });
        };
        let under = buttons.iter().find(|button| button.contains(x, y))?;
        return Some(Choice { presses: vec![under.label()], text: found.text });
    }

    let holder = focused();
    let in_field = holder.as_ref().is_some_and(Element::is_text_field);
    let button = holder.as_ref().and_then(enclosing_button);
    let dialog = enclosing_dialog(holder).or_else(|| enclosing_dialog(window()))?;
    match press {
        Press::Space => button.map(|label| one(&dialog, label)),
        Press::Enter => Some(match button {
            Some(label) => one(&dialog, label),
            None => default_of(&dialog),
        }),
        Press::Text { newline } if in_field => newline.then(|| default_of(&dialog)),
        Press::Text { .. } | Press::Chord | Press::Pointer { .. } => Some(every(&dialog)),
    }
}

fn one<E: Element>(dialog: &E, label: String) -> Choice {
    Choice { presses: vec![label], text: parts(dialog).text }
}

fn every<E: Element>(dialog: &E) -> Choice {
    let found = parts(dialog);
    let presses = found.buttons.unwrap_or_default().iter().map(Element::label).collect();
    Choice { presses, text: found.text }
}

fn default_of<E: Element>(dialog: &E) -> Choice {
    let found = parts(dialog);
    let buttons = found.buttons.unwrap_or_default();
    let presses = match buttons.iter().find(|button| button.is_default()) {
        Some(button) => vec![button.label()],
        None => buttons.iter().map(Element::label).collect(),
    };
    Choice { presses, text: found.text }
}

/// May this input go on? Only when what it would press is exactly what the request
/// named: no dialog and no name, or the same buttons in any order. A name with no
/// dialog left is refused, so an approved press never hits what was underneath.
pub fn allowed(found: Option<&Choice>, named: Option<&[String]>) -> bool {
    let sorted = |labels: &[String]| {
        let mut labels = labels.to_vec();
        labels.sort();
        labels
    };
    found.map(|choice| sorted(&choice.presses)) == named.map(sorted)
}

/// Which chord of a list is refused first, and the choice it would make: `check`
/// runs before EACH chord (the one before it may have opened the dialog), and
/// `post` after it passed. The name is for the FIRST chord only, and is spent
/// there (TS resumes at the refused one).
pub fn run_chords<F>(
    chords: &[String],
    named: Option<&[String]>,
    mut check: impl FnMut(&str) -> Result<Option<Choice>, F>,
    mut post: impl FnMut(usize, &str) -> Result<(), F>,
) -> Result<Option<(usize, Option<Choice>)>, F> {
    for (index, chord) in chords.iter().enumerate() {
        let found = check(chord)?;
        if !allowed(found.as_ref(), if index == 0 { named } else { None }) {
            return Ok(Some((index, found)));
        }
        post(index, chord)?;
    }
    Ok(None)
}
