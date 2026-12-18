//! What one op answers when it refuses: a wire code (`protocol`'s constants,
//! spelled exactly as `desktop-wire.ts` spells them) and a message the toolset
//! words for the person. Nothing here decides anything — every shell returns it.
use crate::dialog::Choice;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    pub code: &'static str,
    pub message: String,
    /// `dialog_choice` only: what the refused input would have pressed.
    pub choice: Option<Choice>,
    /// `dialog_choice` only: how many chords were already posted.
    pub done: Option<usize>,
}

impl Failure {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into(), choice: None, done: None }
    }

    /// fix/desktop-sheet-dialog D3: the press is not the one the request named.
    pub fn dialog_choice(choice: Option<Choice>, done: Option<usize>) -> Self {
        let message = match choice {
            Some(_) => "this would press a dialog's button",
            None => "the dialog this input named is gone",
        };
        Self { choice, done, ..Self::new(crate::protocol::DIALOG_CHOICE, message) }
    }

    /// A key is for one window; another one has the keyboard, or nothing that can be told.
    pub fn keyboard_left() -> Self {
        Self::new(
            crate::protocol::INTERNAL,
            "the keyboard is not in that window any more, so nothing more was sent: look again",
        )
    }

    /// The same failure, saying how many keys of the request went out before it.
    pub fn after(mut self, pressed: usize) -> Self {
        match pressed {
            0 => {}
            1 => self.message.push_str(" (the first key was already pressed)"),
            _ => self.message.push_str(&format!(" (the first {pressed} keys were already pressed)")),
        }
        self
    }

    /// The line the wire writes for this failure.
    pub fn line(&self, id: u64) -> String {
        if self.code == crate::protocol::DIALOG_CHOICE {
            return crate::protocol::dialog_choice_line(
                id,
                &self.message,
                self.choice.as_ref(),
                self.done,
            );
        }
        crate::protocol::error_line(id, self.code, &self.message)
    }
}

pub type Answer<T> = Result<T, Failure>;
