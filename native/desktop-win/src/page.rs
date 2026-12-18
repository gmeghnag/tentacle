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
    // The last read may be the one that ran out of time: what it did not give is
    // not known to be nothing.
    if expired() {
        pages.push(String::new());
    }
    pages
}

/// The pauses between two reads of one window, and the most the whole `page` op may
/// take for them: well under a second together. Edge gives no address on its first
/// read (measured: about 0.5 s) and gives it on the next.
pub const PAGE_RETRY_PAUSES: [Duration; 2] = [Duration::from_millis(150), Duration::from_millis(200)];
pub const PAGE_TOTAL: Duration = Duration::from_millis(700);

/// A page with no address, or a part the walk could not finish: the answer may only be
/// early.
pub fn needs_another_look(pages: &[String]) -> bool {
    pages.iter().any(|page| page.is_empty())
}

/// `first`, read again after a short pause while it may only be early, within
/// [`PAGE_TOTAL`]. A read that fails (`None`) keeps what was found. Pure over closures,
/// so the bound is unit-tested without a clock.
pub fn settled(
    first: Vec<String>,
    mut read: impl FnMut() -> Option<Vec<String>>,
    mut wait: impl FnMut(Duration),
    elapsed: impl Fn() -> Duration,
) -> Vec<String> {
    let mut pages = first;
    for pause in PAGE_RETRY_PAUSES {
        if !needs_another_look(&pages) || elapsed() + pause >= PAGE_TOTAL {
            break;
        }
        wait(pause);
        match read() {
            Some(next) => pages = next,
            None => break,
        }
    }
    pages
}

/// What `page` says of a window.
pub struct Shown {
    pub pages: Vec<String>,
    /// A dialog of the system, with no page of its own: `pages` are those of the
    /// window it belongs to, empty when that is not known.
    pub panel: bool,
}

/// Deeper than any real chain of dialogs: only a cycle gets here.
const OWNERS: usize = 16;

/// The window a dialog belongs to: up the OWNER the system gives each one (a dialog may
/// have a dialog of its own), to the first that is not a dialog. `None` without an
/// owner, or when that window is another app's: never a guess.
pub fn belongs_to<W>(
    dialog: W,
    owner: impl Fn(&W) -> Option<W>,
    is_dialog: impl Fn(&W) -> bool,
    same_app: impl Fn(&W) -> bool,
) -> Option<W> {
    let mut current = owner(&dialog)?;
    for _ in 0..OWNERS {
        if !same_app(&current) {
            return None;
        }
        if !is_dialog(&current) {
            return Some(current);
        }
        current = owner(&current)?;
    }
    None
}
