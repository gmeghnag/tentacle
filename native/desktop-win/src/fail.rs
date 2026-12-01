//! What one op answers when it refuses: a wire code (`protocol`'s constants,
//! spelled exactly as `desktop-wire.ts` spells them) and a message the toolset
//! words for the person. Nothing here decides anything — every shell returns it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    pub code: &'static str,
    pub message: String,
}

impl Failure {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }

    /// The line the wire writes for this failure.
    pub fn line(&self, id: u64) -> String {
        crate::protocol::error_line(id, self.code, &self.message)
    }
}

pub type Answer<T> = Result<T, Failure>;
