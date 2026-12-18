//! Which dialog button would this input press? (docs/fix/desktop-sheet-dialog.md D3)
//!
//! The Windows twin of the Mac helper's `DialogChoice.swift`. PURE over
//! [`Element`] — `tree.rs` implements it on UI Automation — so the table is
//! tested on any host. It reports FACTS, never a judgement on a title: the TS side
//! decides which button is asked about (`packages/core/src/desktop-dialog.ts`).
use crate::keys;
use crate::protocol::MouseAction;

/// One button as the wire reports it. The label is for the person to read.
#[derive(Debug, Clone, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct Button {
    pub label: String,
    /// The UI Automation `AutomationId` ("" when it has none).
    pub id: String,
    pub default: bool,
    pub cancel: bool,
}

/// What an input would press, and in which dialog. `presses` empty: a dialog whose
/// buttons cannot be read. `buttons`: how many it has, 0 when that is not known.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Choice {
    /// [`FILE_PANEL`], else "".
    pub dialog: String,
    pub buttons: usize,
    pub presses: Vec<Button>,
    /// Shown to the person; never compared.
    pub text: String,
}

impl Choice {
    /// The same dialog and buttons, in any order.
    fn same(&self, other: &Choice) -> bool {
        let sorted = |choice: &Choice| {
            let mut presses = choice.presses.clone();
            presses.sort();
            presses
        };
        self.dialog == other.dialog
            && self.buttons == other.buttons
            && sorted(self) == sorted(other)
    }
}

/// The wire's name for the system's own file dialog (save or open): the one kind
/// the TS side does not take for a confirmation.
pub const FILE_PANEL: &str = "save-panel";

/// PURE: is this the dialog's Cancel button? Only by what the toolkit that DREW it
/// says, the same in every language (each measured on a real dialog):
/// - `Win32`: the control id `IDCANCEL` (2), which `AutomationId` repeats;
/// - `DirectUI` (a task dialog): `CommandButton_` + the same id;
/// - `XAML` (a `ContentDialog`): the template part `CloseButton`.
///
/// Any other toolkit says nothing, so it is not known and is asked about: WinForms,
/// Qt, a web page (whose `AutomationId` is the page's to write), and WPF (a button
/// with a mnemonic answers its letter or `IsCancel`'s Escape, now one, now the other).
pub fn is_cancel_button(framework: &str, id: &str) -> bool {
    match framework {
        "Win32" => id == "2",
        "DirectUI" => id == "CommandButton_2",
        "XAML" => id == "CloseButton",
        _ => false,
    }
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
    fn is_cancel(&self) -> bool;
    fn label(&self) -> String;
    /// `AutomationId`: the same in every language.
    fn identifier(&self) -> String;
    /// A dialog that is the system's own file dialog.
    fn is_file_panel(&self) -> bool;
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
pub const MAX_PARENTS: usize = 200;
/// One larger than this is «unreadable», never «it has only these buttons».
pub const DIALOG_MAX_NODES: usize = 400;
pub const DIALOG_TEXT_MAX_CHARS: usize = 1000;

/// The nearest dialog an element is in (itself included).
pub fn enclosing_dialog<E: Element>(element: Option<E>) -> Option<E> {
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
fn enclosing_button<E: Element>(element: &E) -> Option<Button> {
    let mut found = element.is_button().then(|| facts(element));
    if element.is_dialog() {
        return None;
    }
    let mut current = element.parent();
    for _ in 0..MAX_PARENTS {
        let Some(here) = current else { return found };
        if here.is_dialog() {
            return found;
        }
        if here.is_apart() {
            return None;
        }
        if found.is_none() && here.is_button() {
            found = Some(facts(&here));
        }
        current = here.parent();
    }
    found
}

fn facts<E: Element>(button: &E) -> Button {
    Button {
        label: button.label(),
        id: button.identifier(),
        default: button.is_default(),
        cancel: button.is_cancel(),
    }
}

struct Parts<E> {
    dialog: String,
    /// `None`: the dialog is too large to read whole.
    buttons: Option<Vec<E>>,
    text: String,
}

impl<E: Element> Parts<E> {
    fn choice(self, presses: Vec<Button>) -> Choice {
        let buttons = self.buttons.map_or(0, |buttons| buttons.len());
        Choice { dialog: self.dialog, buttons, presses, text: self.text }
    }

    /// Any of its buttons; none when they cannot be read.
    fn every(self) -> Choice {
        let presses = self.buttons.iter().flatten().map(facts).collect();
        self.choice(presses)
    }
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
        dialog: if dialog.is_file_panel() { FILE_PANEL.to_string() } else { String::new() },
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
/// buttons that cannot be read are an empty list (the TS side asks). Space is ALL of
/// them too when the focus is not known to be in the dialog that has the keyboard.
pub fn dialog_choice<E: Element>(
    press: Press,
    at: impl FnOnce() -> Option<E>,
    focused: impl FnOnce() -> Option<E>,
    window: impl FnOnce() -> Option<E>,
) -> Option<Choice> {
    if let Press::Pointer { x, y } = press {
        let Some(hit) = at() else {
            return enclosing_dialog(window()).map(|dialog| parts(&dialog).every());
        };
        let button = enclosing_button(&hit);
        let dialog = enclosing_dialog(Some(hit))?;
        let found = parts(&dialog);
        if let Some(button) = button {
            return Some(found.choice(vec![button]));
        }
        // Some apps answer with the container: a button's own frame still counts.
        let Some(buttons) = &found.buttons else { return Some(found.every()) };
        let under = facts(buttons.iter().find(|button| button.contains(x, y))?);
        return Some(found.choice(vec![under]));
    }

    let holder = focused();
    let in_field = holder.as_ref().is_some_and(Element::is_text_field);
    let button = holder.as_ref().and_then(enclosing_button);
    let inside = enclosing_dialog(holder);
    let focus_known = inside.is_some();
    let dialog = inside.or_else(|| enclosing_dialog(window()))?;
    match press {
        Press::Space if !focus_known => {
            let found = parts(&dialog);
            // Read whole, and it has no button: nothing to press.
            let none = found.buttons.as_ref().is_some_and(|buttons| buttons.is_empty());
            (!none).then(|| found.every())
        }
        Press::Space => button.map(|button| parts(&dialog).choice(vec![button])),
        Press::Enter => Some(match button {
            Some(button) => parts(&dialog).choice(vec![button]),
            None => default_of(&dialog),
        }),
        Press::Text { newline } if in_field => newline.then(|| default_of(&dialog)),
        Press::Text { .. } | Press::Chord | Press::Pointer { .. } => Some(parts(&dialog).every()),
    }
}

fn default_of<E: Element>(dialog: &E) -> Choice {
    let found = parts(dialog);
    match found.buttons.iter().flatten().find(|button| button.is_default()).map(facts) {
        Some(button) => found.choice(vec![button]),
        None => found.every(),
    }
}

/// May this input go on? Only when what it would press is exactly what the request
/// named: no dialog and no name, or the same dialog and buttons. A name with no
/// dialog left is refused, so an approved press never hits what was underneath.
pub fn allowed(found: Option<&Choice>, named: Option<&Choice>) -> bool {
    match (found, named) {
        (None, None) => true,
        (Some(found), Some(named)) => found.same(named),
        _ => false,
    }
}

/// How often something that is still moving is read again, [`PAUSE`] apart.
const FOCUS_MOVE_WAITS: usize = 50;
pub const PAUSE: std::time::Duration = std::time::Duration::from_millis(10);

/// Looks, with `pause` between two looks, until it has an answer. `None`: it never did.
pub fn steady<T, F>(
    mut look: impl FnMut() -> Result<Option<T>, F>,
    mut pause: impl FnMut(),
) -> Result<Option<T>, F> {
    for wait in 0..FOCUS_MOVE_WAITS {
        if wait > 0 {
            pause();
        }
        if let Some(found) = look()? {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

/// Must the focus be seen to move after chord `index`? A Space presses what has the
/// focus, and an app may take a Tab later than the next read: so yes for each Tab with
/// a Space still to come.
pub fn waits_for_focus(chords: &[String], index: usize) -> bool {
    let tab = |chord: &str| {
        keys::parse_chord(chord).is_some_and(|c| c.key == "tab" && !(c.ctrl || c.alt || c.win))
    };
    chords.get(index).is_some_and(|chord| tab(chord))
        && chords[index + 1..].iter().any(|chord| press_of_chord(chord) == Some(Press::Space))
}

/// Waits, with `pause` between two reads, until `moved`. `false`: it never did.
pub fn settled(mut moved: impl FnMut() -> bool, mut pause: impl FnMut()) -> bool {
    for wait in 0..FOCUS_MOVE_WAITS {
        if wait > 0 {
            pause();
        }
        if moved() {
            return true;
        }
    }
    false
}

/// How long after a key its dialog may still open: the first one of Windows 11's Notepad
/// took 90 ms. A key that could press a button of it looks until then.
pub const OPENING: std::time::Duration = std::time::Duration::from_millis(500);

/// So many waits fit in one request (20 s of its 30): a longer list is refused before
/// its first key, never cut off in the middle by the clock.
pub const MAX_DIALOG_WAITS: usize = 40;

/// How many keys of the list wait for a dialog.
pub fn dialog_waits(chords: &[String]) -> usize {
    // What was pressed before a key that waited has had its time.
    let (mut waits, mut since) = (0, 0);
    for (index, chord) in chords.iter().enumerate() {
        if chords[since..index].iter().any(|before| may_open_for(before, chord)) {
            (waits, since) = (waits + 1, index);
        }
    }
    waits
}

/// Could `before` have opened a dialog that `key` would answer? Not an arrow or another
/// key that only moves. Tab counts: an app may ask when a field is left. A word typed key by key is not slowed down.
pub fn may_open_for(before: &str, key: &str) -> bool {
    let Some(press) = press_of_chord(key) else { return false };
    match press_of_chord(before) {
        Some(Press::Text { .. }) => !matches!(press, Press::Text { .. }),
        Some(_) => true,
        None => keys::parse_chord(before).is_some_and(|chord| {
            let moves = ["up", "down", "left", "right", "home", "end", "pageup", "pagedown"];
            !moves.contains(&chord.key.as_str())
        }),
    }
}

/// Which chord of a list is refused first, and the choice it would make: `check`
/// runs before EACH chord (the one before it may have opened the dialog), and
/// `post` after it passed. The name is for the FIRST chord only, and is spent
/// there (TS resumes at the refused one).
pub fn run_chords<F>(
    chords: &[String],
    named: Option<&Choice>,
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
