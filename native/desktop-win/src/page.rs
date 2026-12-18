//! The pages a browser window shows (feat/never-capture-origins OD6): the walk, over
//! an INJECTABLE tree, as `outermostWebAreas` in the Mac helper. The order, the limit
//! and the budget are unit-tested on any host; `tree::pages` gives it UIA.
use std::collections::VecDeque;
use std::time::Duration;

use crate::protocol::Rect;

/// How many elements one page read may look at (the browser's own controls only: what
/// is inside a page is never walked).
pub const PAGE_ELEMENTS: usize = 2000;

/// How long the whole `page` op may take, its repeated reads and the window a dialog
/// belongs to included. Measured on Windows 11: 0.05–0.15 s as a rule, 0.5 s with a save
/// dialog open, and up to 0.9 s while a heavy page blocks the browser. Past it the window
/// is refused. A live view asks every second and gives an answer two.
pub const PAGE_BUDGET: Duration = Duration::from_millis(1500);

/// What one element is to the walk.
pub enum Part {
    /// A page. Nothing inside it may speak for it (a frame's address is not its
    /// page's), so the walk never enters it.
    Page(Page),
    /// A control a page is never inside of (a tab, a button).
    Leaf,
    /// A window the browser put over this one (a bubble, a menu, an extension's popup).
    Popup,
    /// Anything else: its children are walked.
    Holder,
}

/// One page, as the browser describes it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Page {
    /// `None` when it gives none.
    pub address: Option<String>,
    /// «Off screen». `None`: it did not say, so the page counts as visible.
    pub hidden: Option<bool>,
    pub place: Option<Rect>,
}

/// One read of a window.
#[derive(Debug, Default)]
pub struct Look {
    /// Each with whether it is in a [`Part::Popup`].
    found: Vec<(Page, bool)>,
    /// A part could not be read, or a bound cut the walk: a page may be missing.
    pub cut: bool,
    /// A popup with no page in it: one of the browser's own controls, or a page that is
    /// not there YET (an extension's popup, measured).
    bare_popup: bool,
}

impl Look {
    /// The address of every page the window shows, `""` for one that gives none and for
    /// a part that could not be read: the TS side then does not look at that window.
    pub fn pages(&self) -> Vec<String> {
        let mut pages: Vec<String> = self
            .found
            .iter()
            .filter(|(page, popup)| !self.is_behind(page) && !(*popup && is_browsers_own(page)))
            .map(|(page, _)| page.address.as_deref().unwrap_or_default().trim().to_string())
            .collect();
        if self.cut {
            pages.push(String::new());
        }
        pages
    }

    /// A background tab (Firefox keeps them all in the tree): it says it is off screen
    /// AND a page that is on screen has its place. Two pages side by side never share
    /// one, so a page that is wrong about itself still counts.
    fn is_behind(&self, page: &Page) -> bool {
        page.hidden == Some(true)
            && self.found.iter().any(|(front, _)| {
                front.hidden == Some(false) && share_a_place(front.place, page.place)
            })
    }

    /// The answer may only be early: no page, one with no address, a part not read, or a
    /// popup that may still get its page.
    fn is_early(&self) -> bool {
        let pages = self.pages();
        self.bare_popup || pages.is_empty() || pages.iter().any(String::is_empty)
    }
}

fn share_a_place(one: Option<Rect>, other: Option<Rect>) -> bool {
    let (Some(a), Some(b)) = (one, other) else { return false };
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/// Schemes a page of the web, a file or a tool over a page has; every extension's too.
const PAGE_SCHEMES: [&str; 9] =
    ["http", "https", "file", "ftp", "data", "blob", "read", "devtools", "isolated-app"];

/// In a popup: the browser's own panel (Edge draws its permission bubble as a page). It is
/// not a page to check: the window it is over decides. An extension's popup, one with no
/// address, and one still blank (`about:`) count.
fn is_browsers_own(page: &Page) -> bool {
    let address = page.address.as_deref().unwrap_or_default().trim().to_ascii_lowercase();
    address
        .split_once("://")
        .is_some_and(|(scheme, _)| !PAGE_SCHEMES.contains(&scheme) && !scheme.contains("extension"))
}

/// Every page side by side in the window (a split view, a side panel), breadth-first.
/// `children` answers `None` for an element that could not be read.
pub fn outermost<E>(
    root: E,
    expired: impl Fn() -> bool,
    children: impl Fn(&E) -> Option<Vec<E>>,
    part: impl Fn(&E) -> Part,
) -> Look {
    let mut queue = VecDeque::from([(root, None)]);
    let mut look = Look::default();
    let mut popups: Vec<bool> = Vec::new();
    let mut looked = 0;
    while let Some((element, mut popup)) = queue.pop_front() {
        if looked >= PAGE_ELEMENTS || expired() {
            look.cut = true;
            break;
        }
        looked += 1;
        match part(&element) {
            Part::Page(page) => {
                if let Some(index) = popup {
                    popups[index] = true;
                }
                look.found.push((page, popup.is_some()));
                continue;
            }
            Part::Leaf => continue,
            Part::Popup => {
                popup = Some(popups.len());
                popups.push(false);
            }
            Part::Holder => {}
        }
        match children(&element) {
            Some(found) => queue.extend(found.into_iter().map(|child| (child, popup))),
            None => look.cut = true,
        }
    }
    // The last read may be the one that ran out of time: what it did not give is
    // not known to be nothing.
    look.cut = look.cut || expired();
    look.bare_popup = popups.contains(&false);
    look
}

/// The pauses between two reads of one window, and how late the last one may start. A
/// browser builds its tree when it is first asked (measured: no page on the first read,
/// there on the next).
pub const PAGE_RETRY_PAUSES: [Duration; 2] = [Duration::from_millis(150), Duration::from_millis(200)];
pub const PAGE_RETRY_UNTIL: Duration = Duration::from_millis(700);

/// `first`, read again after a short pause while it may only be early, within
/// [`PAGE_RETRY_UNTIL`]. A read that fails (`None`) keeps what was found, as a read cut
/// short. Pure over closures, so the bound is unit-tested without a clock.
pub fn settled(
    first: Look,
    mut read: impl FnMut() -> Option<Look>,
    mut wait: impl FnMut(Duration),
    elapsed: impl Fn() -> Duration,
) -> Look {
    let mut look = first;
    for pause in PAGE_RETRY_PAUSES {
        if !look.is_early() || elapsed() + pause >= PAGE_RETRY_UNTIL {
            break;
        }
        wait(pause);
        match read() {
            Some(next) => look = next,
            None => {
                look.cut = true;
                break;
            }
        }
    }
    look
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
