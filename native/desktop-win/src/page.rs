//! The pages a browser window shows (feat/never-capture-origins OD6): the walk, over
//! an INJECTABLE tree, as `outermostWebAreas` in the Mac helper. The order, the limit
//! and the budget are unit-tested on any host; `tree::pages` gives it UIA.
use std::collections::VecDeque;
use std::time::Duration;

/// How many elements one page read may look at (the browser's own controls only: what
/// is inside a page is never walked).
pub const PAGE_ELEMENTS: usize = 2000;

/// How long it may take in all.
pub const PAGE_BUDGET: Duration = Duration::from_millis(500);

/// What one element is to the walk.
pub enum Part {
    /// A page: its address, `None` when it gives none. Nothing inside it may speak
    /// for it (a frame's address is not its page's), so the walk never enters it.
    Page(Option<String>),
    /// A control a page is never inside of (a tab, a button).
    Leaf,
    /// Anything else: its children are walked.
    Holder,
}

/// The address of EVERY page side by side in the window (a split view, a side panel),
/// breadth-first; `""` for one that gives none. A walk cut short by a bound may have
/// missed a page, so it adds an `""` too: the TS side then does not look at that window.
pub fn outermost<E>(
    root: E,
    expired: impl Fn() -> bool,
    children: impl Fn(&E) -> Vec<E>,
    part: impl Fn(&E) -> Part,
) -> Vec<String> {
    let mut queue = VecDeque::from([root]);
    let mut pages = Vec::new();
    let mut looked = 0;
    while let Some(element) = queue.pop_front() {
        if looked >= PAGE_ELEMENTS || expired() {
            pages.push(String::new());
            return pages;
        }
        looked += 1;
        match part(&element) {
            Part::Page(address) => pages.push(address.unwrap_or_default().trim().to_string()),
            Part::Leaf => {}
            Part::Holder => queue.extend(children(&element)),
        }
    }
    pages
}
