//! The page a browser window shows (feat/never-capture-origins OD6): the walk, over
//! an INJECTABLE tree, as `firstWebAreaURL` in the Mac helper. The order, the limit
//! and the budget are unit-tested on any host; `tree::page_url` gives it UIA.
use std::collections::VecDeque;
use std::time::Duration;

/// How many elements one page read may look at: a big page's tree is unbounded.
pub const PAGE_ELEMENTS: usize = 400;

/// How long it may take in all; past it there is no url, and the title decides.
pub const PAGE_BUDGET: Duration = Duration::from_millis(500);

/// The first non-empty url, breadth-first. `url` answers for a document only.
pub fn first_url<E>(
    root: E,
    expired: impl Fn() -> bool,
    children: impl Fn(&E) -> Vec<E>,
    url: impl Fn(&E) -> Option<String>,
) -> Option<String> {
    let mut queue = VecDeque::from([root]);
    for _ in 0..PAGE_ELEMENTS {
        if expired() {
            return None;
        }
        let element = queue.pop_front()?;
        let found = url(&element).map(|text| text.trim().to_string());
        if found.as_ref().is_some_and(|text| !text.is_empty()) {
            return found;
        }
        queue.extend(children(&element));
    }
    None
}
