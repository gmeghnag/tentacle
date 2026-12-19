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
    /// A control a page is never inside of (a button).
    Leaf,
    /// A tab of the window, and whether it is selected. A page is never inside one.
    Tab { selected: bool },
    /// A window the browser put over this one (a bubble, a menu, an extension's popup).
    Popup,
    /// A plain area with a size. Empty, in a popup, it is where a page is about to be (an
    /// extension's popup, measured): a page with no address. A browser's own bubbles have
    /// none.
    Area,
    /// Anything else: its children are walked.
    Holder,
    /// It did not say what it is: it may be a page.
    Unread,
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
    /// The window's own tabs that say they are selected.
    selected: usize,
}

/// What a window's TREE does with its pages. Firefox keeps the page of every tab in it, with
/// its address and its text (measured): one that says it is off screen is left out. When all
/// of them say so (a covered window) none is known to be behind, the page check has counted
/// every one, and all are given.
pub struct Tabs {
    skip: bool,
    on_screen: bool,
    behind: bool,
}

impl Tabs {
    pub fn new(skip: bool) -> Self {
        Self { skip, on_screen: false, behind: false }
    }

    /// One page of the window: is it left out?
    pub fn skips(&mut self, hidden: bool) -> bool {
        self.on_screen |= !hidden;
        self.behind |= hidden;
        self.skip && hidden
    }

    pub fn all_behind(&self) -> bool {
        self.behind && !self.on_screen
    }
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
        if self.cut || self.front_is_missing() {
            pages.push(String::new());
        }
        pages
    }

    /// The page in front is not in the tree, or cannot be told from the tabs behind it:
    /// only popups have one, or a page of the window itself is off screen with nothing on
    /// screen in front of it. Measured in Firefox: for up to 1 s after a page goes to
    /// another, its own Document is gone and the other tabs are there. A page on screen
    /// somewhere else (a sidebar, the other half of a split view) says nothing about it.
    /// And each selected tab has a page: a split view selects both of its tabs (measured in
    /// Chrome), so fewer pages on screen than selected tabs means one is missing.
    fn front_is_missing(&self) -> bool {
        let mut own = self.found.iter().filter(|(_, popup)| !popup).map(|(page, _)| page).peekable();
        !self.found.is_empty()
            && (own.peek().is_none()
                || own.any(|page| page.hidden == Some(true) && !self.is_behind(page))
                || self.on_screen() < self.selected)
    }

    /// Pages of the window itself that do not say they are off screen.
    fn on_screen(&self) -> usize {
        self.found.iter().filter(|(page, popup)| !popup && page.hidden != Some(true)).count()
    }

    /// A background tab (Firefox keeps them all in the tree): it says it is off screen
    /// AND a page that is on screen, in the window itself, has its place. Two pages side by
    /// side never share one, so a page that is wrong about itself still counts.
    fn is_behind(&self, page: &Page) -> bool {
        page.hidden == Some(true)
            && self.found.iter().any(|(front, popup)| {
                !popup && front.hidden == Some(false) && share_a_place(front.place, page.place)
            })
    }

    /// The answer may only be early: no page, one with no address, or a part not read.
    fn is_early(&self) -> bool {
        let pages = self.pages();
        pages.is_empty() || pages.iter().any(String::is_empty)
    }
}

/// An empty place is one not known yet: shared with nobody.
fn share_a_place(one: Option<Rect>, other: Option<Rect>) -> bool {
    let sized = |at: &Rect| at.w > 0.0 && at.h > 0.0;
    let (Some(a), Some(b)) = (one.filter(sized), other.filter(sized)) else { return false };
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/// Schemes a page of the web, a file or a tool over a page has; every extension's too.
const PAGE_SCHEMES: [&str; 9] =
    ["http", "https", "file", "ftp", "data", "blob", "read", "devtools", "isolated-app"];

/// In a popup: the browser's own panel (Edge draws its permission bubble as a page). It is
/// not a page to check: the window it is over decides. An extension's popup, one with no
/// address, one still blank (`about:`) and one whose scheme wraps an address
/// (`view-source:https://…`) count.
fn is_browsers_own(page: &Page) -> bool {
    let address = page.address.as_deref().unwrap_or_default().trim().to_ascii_lowercase();
    address.split_once("://").is_some_and(|(scheme, _)| {
        let wraps = scheme.contains(':');
        !wraps && !PAGE_SCHEMES.contains(&scheme) && !scheme.contains("extension")
    })
}

/// A Document that cannot have an address is a control, not a page (Chrome's icon beside
/// the address field). «It cannot» is also what a FAILED read gives (UI Automation answers
/// the default), so it is asked again, alone, where a failure is an error: `now`.
pub fn is_a_control(can_have_address: Option<bool>, now: impl FnOnce() -> Option<bool>) -> bool {
    can_have_address == Some(false) && now() == Some(false)
}

/// Every page side by side in the window (a split view, a side panel), breadth-first.
/// `children` answers `None` for an element that could not be read.
pub fn outermost<E>(
    root: E,
    expired: impl Fn() -> bool,
    children: impl Fn(&E) -> Option<Vec<E>>,
    part: impl Fn(&E) -> Part,
) -> Look {
    let mut queue = VecDeque::from([(root, false)]);
    let mut look = Look::default();
    let mut looked = 0;
    while let Some((element, mut popup)) = queue.pop_front() {
        if looked >= PAGE_ELEMENTS || expired() {
            look.cut = true;
            break;
        }
        looked += 1;
        let part = part(&element);
        match part {
            Part::Page(page) => {
                look.found.push((page, popup));
                continue;
            }
            Part::Leaf => continue,
            Part::Tab { selected } => {
                look.selected += usize::from(selected && !popup);
                continue;
            }
            Part::Unread => {
                look.cut = true;
                continue;
            }
            Part::Popup => popup = true,
            Part::Area | Part::Holder => {}
        }
        match children(&element) {
            Some(none) if none.is_empty() && popup && matches!(part, Part::Area) => {
                look.found.push((Page::default(), true));
            }
            Some(found) => queue.extend(found.into_iter().map(|child| (child, popup))),
            None => look.cut = true,
        }
    }
    // The last read may be the one that ran out of time: what it did not give is
    // not known to be nothing.
    look.cut = look.cut || expired();
    look
}

/// The pauses between two reads of one window, and how late the last one may start. A
/// browser builds its tree when it is first asked (measured: no page on the first read,
/// there on the next).
pub const PAGE_RETRY_PAUSES: [Duration; 2] = [Duration::from_millis(150), Duration::from_millis(200)];
pub const PAGE_RETRY_UNTIL: Duration = Duration::from_millis(700);

/// `first`, read again after a short pause while it may only be early, within
/// [`PAGE_RETRY_UNTIL`]. A read that fails (`None`) keeps what was found.
/// Pure over closures, so the bound is unit-tested without a clock.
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
        let Some(next) = read() else { break };
        look = next;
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
