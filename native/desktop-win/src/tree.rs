//! The accessibility tree (OD2), through UI Automation.
//!
//! The walker is UIA's CONTROL view tree walker (not the raw view): it is the
//! tree a person can point at, so the `i` indices the model clicks by name
//! things it can actually see. Depth comes from the walk itself, never from a
//! guess, and `truncated` says the cap cut the tree rather than the tree ending.
use std::cell::Cell;
use std::rc::Rc;
use std::sync::Mutex;

use ::windows::core::{Interface, BSTR, VARIANT};
use ::windows::Win32::Foundation::{HWND, POINT};
use ::windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use ::windows::Win32::UI::Accessibility::{
    CUIAutomation, CUIAutomation8, IUIAutomation, IUIAutomation2, IUIAutomationCacheRequest,
    IUIAutomationCondition, IUIAutomationElement, IUIAutomationElement9,
    IUIAutomationExpandCollapsePattern, IUIAutomationInvokePattern,
    IUIAutomationLegacyIAccessiblePattern, IUIAutomationSelectionItemPattern,
    IUIAutomationTogglePattern, IUIAutomationTreeWalker, IUIAutomationValuePattern,
    IUIAutomationWindowPattern, TreeScope, TreeScope_Children, TreeScope_Descendants,
    UIA_CONTROLTYPE_ID, UIA_PATTERN_ID, UIA_PROPERTY_ID,
};

use std::time::Instant;

use crate::dialog;
use crate::fail::{Answer, Failure};
use crate::page;
use crate::protocol::{self, Rect};
use crate::win;

/// `UIA_ValuePatternId` — the one pattern this build reads (an edit's text).
const VALUE_PATTERN: UIA_PATTERN_ID = UIA_PATTERN_ID(10002);
/// A recursion guard: no real UI nests 64 deep, and a malformed tree must not
/// run the stack out on a worker thread.
const MAX_DEPTH: usize = 64;

/// One node of the wire's `DesktopNodeInfo`. `i` is assigned by the caller (its
/// index in the returned list), so the tree and the reply cannot disagree.
#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    pub depth: u32,
    pub role: String,
    pub name: String,
    pub value: Option<String>,
    pub bounds: Option<Rect>,
    pub enabled: bool,
    pub focused: bool,
    pub password: bool,
    /// A tab only: is it the selected one? `None`: it did not say, or it is no tab.
    pub selected: Option<bool>,
}

pub struct Walk {
    pub nodes: Vec<Node>,
    pub truncated: bool,
    /// The element behind each node, same order (fix/desktop-background-windows
    /// D2: a node is acted on by re-walking with the same cap — so its index
    /// means exactly what the caller's tree said).
    pub elements: Vec<IUIAutomationElement>,
}

/// This thread's UI Automation client. The FIRST use in a process must finish
/// alone: two requests that start it together get `E_FAIL` from every call
/// (measured), and a failed read must never pass for «nothing is there».
fn automation() -> Answer<IUIAutomation> {
    static STARTED: Mutex<bool> = Mutex::new(false);
    let no_uia = |error: ::windows::core::Error| {
        Failure::new(protocol::INTERNAL, format!("UI Automation is not available: {error}"))
    };
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
    let mut started = STARTED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let automation: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.map_err(no_uia)?;
    if !*started {
        unsafe { automation.GetRootElement() }.map_err(no_uia)?;
        *started = true;
    }
    Ok(automation)
}

pub fn walk(id: u64, max_nodes: usize) -> Answer<Walk> {
    let automation = automation()?;
    let root = unsafe { automation.ElementFromHandle(HWND(win::hwnd_of(id))) }
        .map_err(|error| {
            Failure::new(
                protocol::NO_SUCH_WINDOW,
                format!("that window has no accessibility tree: {error}"),
            )
        })?;
    let tree_walker = unsafe { automation.ControlViewWalker() }.map_err(|error| {
        Failure::new(protocol::INTERNAL, format!("UI Automation refused a walker: {error}"))
    })?;
    let mut out = Walk { nodes: Vec::new(), truncated: false, elements: Vec::new() };
    let cap = max_nodes.max(1);
    let mut pages = page::Tabs::new(true);
    descend(&tree_walker, id, &root, 0, false, cap, &mut out, Some(&mut pages));
    if !out.truncated && pages.all_behind() {
        out = Walk { nodes: Vec::new(), truncated: false, elements: Vec::new() };
        pages = page::Tabs::new(false);
        descend(&tree_walker, id, &root, 0, false, cap, &mut out, Some(&mut pages));
    }
    // Last, so a list that opens moves no index of the window's own nodes.
    for list in win::open_suggestions(id) {
        // One that closed meanwhile is not there to show.
        if let Ok(list) = unsafe { automation.ElementFromHandle(HWND(win::hwnd_of(list))) } {
            descend(&tree_walker, id, &list, 1, false, cap, &mut out, None);
        }
    }
    Ok(out)
}

/// `pages`: what the walk does with a page of the window. `None` inside one: a frame is
/// part of its page.
#[allow(clippy::too_many_arguments)]
fn descend(
    walker: &IUIAutomationTreeWalker,
    id: u64,
    element: &IUIAutomationElement,
    depth: usize,
    and_siblings: bool,
    cap: usize,
    out: &mut Walk,
    mut pages: Option<&mut page::Tabs>,
) {
    if out.nodes.len() >= cap {
        out.truncated = true;
        return;
    }
    let mut current = Some(element.clone());
    while let Some(node) = current {
        if out.nodes.len() >= cap {
            out.truncated = true;
            return;
        }
        let is_page = pages.is_some()
            && unsafe { node.CurrentControlType() }.is_ok_and(|kind| kind == DOCUMENT_CONTROL);
        let skipped = is_page
            && pages.as_mut().is_some_and(|tabs| {
                tabs.skips(unsafe { node.CurrentIsOffscreen() }.is_ok_and(|flag| flag.as_bool()))
            });
        let ours = !skipped && (depth == 0 || inside(id, &node));
        if let Some(described) = ours.then(|| describe(&node, depth)).flatten() {
            out.nodes.push(described);
            out.elements.push(node.clone());
        }
        if ours && depth + 1 < MAX_DEPTH {
            if let Ok(child) = unsafe { walker.GetFirstChildElement(&node) } {
                let pages = if is_page { None } else { pages.as_deref_mut() };
                descend(walker, id, &child, depth + 1, true, cap, out, pages);
            }
        }
        // The siblings of a window are the OTHER windows of the desktop, of any
        // app: reading on would hand out what nobody asked for.
        if !and_siblings {
            return;
        }
        match unsafe { walker.GetNextSiblingElement(&node) } {
            Ok(next) => current = Some(next),
            // UIA signals "no more siblings" with an error: the end of a level,
            // not a failure.
            Err(_) => current = None,
        }
    }
}

/// Is this element part of window `id`? Only one with a window of its own can be
/// elsewhere; one that cannot say is left out.
fn inside(id: u64, element: &IUIAutomationElement) -> bool {
    let own = unsafe { element.CurrentNativeWindowHandle() };
    win::holds(id, own.ok().map(|hwnd| hwnd.0 as usize as u64))
}

fn describe(element: &IUIAutomationElement, depth: usize) -> Option<Node> {
    let kind = unsafe { element.CurrentControlType() }.ok()?;
    let role = role_name(kind);
    let name = unsafe { element.CurrentName() }.map(|text| text.to_string()).unwrap_or_default();
    let password = unsafe { element.CurrentIsPassword() }
        .map(|flag| flag.as_bool())
        // One that cannot say is treated as one: its text is not read.
        .unwrap_or(true);
    let bounds = unsafe { element.CurrentBoundingRectangle() }.ok().map(|rect| Rect {
        x: rect.left as f64,
        y: rect.top as f64,
        w: (rect.right - rect.left) as f64,
        h: (rect.bottom - rect.top) as f64,
    });
    let enabled = unsafe { element.CurrentIsEnabled() }
        .map(|flag| flag.as_bool())
        .unwrap_or(true);
    let focused = unsafe { element.CurrentHasKeyboardFocus() }
        .map(|flag| flag.as_bool())
        .unwrap_or(false);
    // A password field's text is never read, let alone reported (OD11's rule on
    // the read side: TS drops it too, but a value that is never sent cannot leak).
    let value = if password { None } else { value_of(element) };
    Some(Node {
        depth: depth as u32,
        role,
        name,
        value,
        bounds,
        enabled,
        focused,
        password,
        selected: (kind == TAB_CONTROL).then(|| is_selected(element)).flatten(),
    })
}

fn is_selected(element: &IUIAutomationElement) -> Option<bool> {
    unsafe {
        let item: IUIAutomationSelectionItemPattern =
            element.GetCurrentPatternAs(SELECTION_ITEM_PATTERN).ok()?;
        item.CurrentIsSelected().ok().map(|flag| flag.as_bool())
    }
}

fn value_of(element: &IUIAutomationElement) -> Option<String> {
    let pattern: IUIAutomationValuePattern = unsafe {
        element.GetCurrentPatternAs::<IUIAutomationValuePattern>(VALUE_PATTERN)
    }
    .ok()?;
    let value = unsafe { pattern.CurrentValue() }.ok()?;
    let text = value.to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

// ---- the page a window shows (feat/never-capture-origins OD6) ----------------

/// `UIA_DocumentControlTypeId`: the element whose `Value` is the LOADED url.
/// Never the address bar: that is an Edit holding what the person is typing.
const DOCUMENT_CONTROL: UIA_CONTROLTYPE_ID = UIA_CONTROLTYPE_ID(50030);

/// `UIA_TabItemControlTypeId`.
const TAB_CONTROL: UIA_CONTROLTYPE_ID = UIA_CONTROLTYPE_ID(50019);

/// `UIA_PaneControlTypeId`: an area with no role of its own.
const PANE_CONTROL: UIA_CONTROLTYPE_ID = UIA_CONTROLTYPE_ID(50033);

/// `UIA_*ControlTypeId` of the controls a page is never inside of: button, edit, image,
/// menu bar, text.
const PAGELESS_CONTROLS: [i32; 5] = [50000, 50004, 50006, 50010, 50020];

/// The pages the window shows. A system dialog (save, open, print) has none: it answers
/// with those of the window that owns it ([`page::belongs_to`]), and none when that
/// window gives none or cannot be read. Only the system's own dialog class counts: an
/// extension's popup is an owned window too, and it shows a page.
pub fn shown(id: u64) -> Answer<page::Shown> {
    let pages = Pages::start()?;
    if !win::is_system_dialog(id) {
        return Ok(page::Shown { pages: pages.of_window(id)?, panel: false });
    }
    let own = pages.of_dialog(id)?;
    if !own.is_empty() {
        return Ok(page::Shown { pages: own, panel: false });
    }
    let app = win::app_of(win::pid_of(id));
    let parent = page::belongs_to(
        id,
        |at| win::owner_of(*at),
        |at| win::is_system_dialog(*at),
        |at| !app.is_empty() && win::app_of(win::pid_of(*at)) == app && win::agree(id, *at),
    );
    let found = parent.and_then(|owner| pages.of_window(owner).ok()).unwrap_or_default();
    Ok(page::Shown { pages: found, panel: true })
}

const VALUE_VALUE: UIA_PROPERTY_ID = UIA_PROPERTY_ID(30045);
const VALUE_AVAILABLE: UIA_PROPERTY_ID = UIA_PROPERTY_ID(30043);
/// `UIA_SelectionItemIsSelectedPropertyId`.
const TAB_SELECTED: UIA_PROPERTY_ID = UIA_PROPERTY_ID(30079);
/// What the walk asks of every element, in the call that finds it: `UIA_*PropertyId` of
/// the bounding rectangle, control type, native window, off screen, and the three above.
const PAGE_FACTS: [UIA_PROPERTY_ID; 7] = [
    UIA_PROPERTY_ID(30001),
    UIA_PROPERTY_ID(30003),
    UIA_PROPERTY_ID(30020),
    UIA_PROPERTY_ID(30022),
    VALUE_AVAILABLE,
    VALUE_VALUE,
    TAB_SELECTED,
];

/// One `page` op's reads, all within one [`page::PAGE_BUDGET`].
struct Pages {
    /// `CUIAutomation8`: the one whose calls can be given a time limit.
    uia: IUIAutomation2,
    facts: IUIAutomationCacheRequest,
    everything: IUIAutomationCondition,
    started: Instant,
}

impl Pages {
    fn start() -> Answer<Self> {
        // The first client of the process has to start alone.
        automation()?;
        let make = || unsafe {
            let uia: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
            let facts = uia.CreateCacheRequest()?;
            for fact in PAGE_FACTS {
                facts.AddProperty(fact)?;
            }
            let everything = uia.ControlViewCondition()?;
            Ok(Self { uia, facts, everything, started: Instant::now() })
        };
        make().map_err(|error: ::windows::core::Error| {
            Failure::new(protocol::INTERNAL, format!("UI Automation is not available: {error}"))
        })
    }

    /// Give the next call what is left of the budget: a busy browser holds a call for
    /// seconds (2 to connect, 20 to answer, by default). `false`: nothing is left.
    fn in_time(&self) -> bool {
        let left = page::PAGE_BUDGET.saturating_sub(self.started.elapsed()).as_millis() as u32;
        left > 0
            && unsafe {
                self.uia.SetConnectionTimeout(left).is_ok()
                    && self.uia.SetTransactionTimeout(left).is_ok()
            }
    }

    fn root(&self, id: u64) -> Answer<IUIAutomationElement> {
        let late = || Failure::new(protocol::INTERNAL, "that window did not answer in time");
        if !self.in_time() {
            return Err(late());
        }
        unsafe { self.uia.ElementFromHandleBuildCache(HWND(win::hwnd_of(id)), &self.facts) }.map_err(
            |error| {
                if self.in_time() {
                    Failure::new(
                        protocol::NO_SUCH_WINDOW,
                        format!("that window has no accessibility tree: {error}"),
                    )
                } else {
                    late()
                }
            },
        )
    }

    /// The elements `below` this one that meet `condition`, facts included, in ONE call.
    fn find(
        &self,
        element: &IUIAutomationElement,
        below: TreeScope,
        condition: &IUIAutomationCondition,
    ) -> Option<Vec<IUIAutomationElement>> {
        if !self.in_time() {
            return None;
        }
        unsafe {
            let found = element.FindAllBuildCache(below, condition, &self.facts).ok()?;
            (0..found.Length().ok()?).map(|at| found.GetElement(at).ok()).collect()
        }
    }

    /// The address of every page inside one window, read again after a short pause while
    /// the answer may only be early ([`page::settled`]).
    fn of_window(&self, id: u64) -> Answer<Vec<String>> {
        let first = self.look(id)?;
        let elapsed = || self.started.elapsed();
        Ok(page::settled(first, || self.look(id).ok(), std::thread::sleep, elapsed).pages())
    }

    /// One read ([`page::outermost`]), level by level: a search for the Documents in one
    /// call walks every page whole (measured: over 3 s on a heavy one).
    fn look(&self, id: u64) -> Answer<page::Look> {
        let children = |at: &IUIAutomationElement| self.find(at, TreeScope_Children, &self.everything);
        Ok(page::outermost(self.root(id)?, || !self.in_time(), children, |at| part_of(id, at)))
    }

    /// A dialog has no page to walk, so there one search is the quicker way.
    fn of_dialog(&self, id: u64) -> Answer<Vec<String>> {
        let root = self.root(id)?;
        let documents = unsafe {
            self.uia.CreatePropertyCondition(UIA_PROPERTY_ID(30003), &VARIANT::from(DOCUMENT_CONTROL.0))
        };
        let Some(found) = documents.ok().and_then(|it| self.find(&root, TreeScope_Descendants, &it))
        else {
            return Ok(vec![String::new()]);
        };
        Ok(found.iter().filter_map(page_of).map(|at| at.address.unwrap_or_default()).collect())
    }
}

/// What an element found under window `id` is to the walk. A fact that could not be read
/// is never taken for «no page here».
fn part_of(id: u64, element: &IUIAutomationElement) -> page::Part {
    let facts = unsafe { (element.CachedControlType(), element.CachedNativeWindowHandle()) };
    let (Ok(kind), Ok(window)) = facts else { return page::Part::Unread };
    if kind == DOCUMENT_CONTROL {
        return page_of(element).map_or(page::Part::Leaf, page::Part::Page);
    }
    if kind == TAB_CONTROL {
        let selected = unsafe { element.GetCachedPropertyValue(TAB_SELECTED) };
        let selected = selected.ok().and_then(|it| bool::try_from(&it).ok()) == Some(true);
        return page::Part::Tab { selected };
    }
    if PAGELESS_CONTROLS.contains(&kind.0) {
        return page::Part::Leaf;
    }
    let window = window.0 as u64;
    if window == 0 || window == id || !win::is_top_level(window) {
        let sized = unsafe { element.CachedBoundingRectangle() }
            .map_or(true, |at| at.right > at.left && at.bottom > at.top);
        // One with a window of its own is a drawing surface (every popup has one).
        if kind == PANE_CONTROL && sized && window == 0 {
            page::Part::Area
        } else {
            page::Part::Holder
        }
    } else if win::is_system_dialog(window) {
        // The tree of a window holds its dialogs: long, and with no page.
        page::Part::Leaf
    } else {
        page::Part::Popup
    }
}

/// A Document as a page. `None` for a control ([`page::is_a_control`]). A fact that could not
/// be read never takes a page away.
fn page_of(element: &IUIAutomationElement) -> Option<page::Page> {
    unsafe {
        let yes = |it: VARIANT| bool::try_from(&it).ok();
        let cached = element.GetCachedPropertyValue(VALUE_AVAILABLE).ok().and_then(yes);
        let now = || element.GetCurrentPropertyValue(VALUE_AVAILABLE).ok().and_then(yes);
        if page::is_a_control(cached, now) {
            return None;
        }
        Some(page::Page {
            address: element.GetCachedPropertyValue(VALUE_VALUE).ok().map(|it| it.to_string()),
            hidden: element.CachedIsOffscreen().ok().map(|it| it.as_bool()),
            place: element.CachedBoundingRectangle().ok().map(|at| Rect {
                x: at.left.into(),
                y: at.top.into(),
                w: (at.right - at.left).into(),
                h: (at.bottom - at.top).into(),
            }),
        })
    }
}

// ---- a node by index (fix/desktop-background-windows D2) ---------------------

/// The UIA patterns a background press tries, in order (`UIA_*PatternId`).
const INVOKE_PATTERN: UIA_PATTERN_ID = UIA_PATTERN_ID(10000);
const EXPAND_COLLAPSE_PATTERN: UIA_PATTERN_ID = UIA_PATTERN_ID(10005);
const SELECTION_ITEM_PATTERN: UIA_PATTERN_ID = UIA_PATTERN_ID(10010);
const TOGGLE_PATTERN: UIA_PATTERN_ID = UIA_PATTERN_ID(10015);

/// The window's element for `node`, re-found by the SAME walk and cap and
/// fingerprinted (pid, role, name, bounds ±1), with its node fact — or
/// `target_changed` naming which fields differ: never act
/// on a node the caller did not see.
pub fn node_element(id: u64, node: &protocol::NodeRef) -> Answer<(IUIAutomationElement, Node)> {
    let walked = walk(id, node.max_nodes)?;
    let (Some(found), Some(element)) = (walked.nodes.get(node.i), walked.elements.get(node.i))
    else {
        return Err(Failure::new(protocol::TARGET_CHANGED, "gone"));
    };
    let differs =
        protocol::node_difference(node, win::pid_of(id), &found.role, &found.name, found.bounds);
    if !differs.is_empty() {
        return Err(Failure::new(protocol::TARGET_CHANGED, differs.join(", ")));
    }
    Ok((element.clone(), found.clone()))
}

/// Press the element with no pointer: Invoke → Toggle → SelectionItem.Select →
/// ExpandCollapse. `false`: it offers none of them (the caller falls back to
/// the front path).
pub fn press(element: &IUIAutomationElement) -> bool {
    unsafe {
        if let Ok(pattern) =
            element.GetCurrentPatternAs::<IUIAutomationInvokePattern>(INVOKE_PATTERN)
        {
            if pattern.Invoke().is_ok() {
                return true;
            }
        }
        if let Ok(pattern) =
            element.GetCurrentPatternAs::<IUIAutomationTogglePattern>(TOGGLE_PATTERN)
        {
            if pattern.Toggle().is_ok() {
                return true;
            }
        }
        if let Ok(pattern) = element
            .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(SELECTION_ITEM_PATTERN)
        {
            if pattern.Select().is_ok() {
                return true;
            }
        }
        if let Ok(pattern) = element
            .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(EXPAND_COLLAPSE_PATTERN)
        {
            if pattern.Expand().is_ok() || pattern.Collapse().is_ok() {
                return true;
            }
        }
    }
    false
}

/// SET the element's value (OD2: replaces it). `false`: no settable ValuePattern.
pub fn set_value(element: &IUIAutomationElement, text: &str) -> bool {
    let pattern: IUIAutomationValuePattern =
        match unsafe { element.GetCurrentPatternAs::<IUIAutomationValuePattern>(VALUE_PATTERN) } {
            Ok(pattern) => pattern,
            Err(_) => return false,
        };
    let read_only = unsafe { pattern.CurrentIsReadOnly() }
        .map(|flag| flag.as_bool())
        .unwrap_or(true);
    if read_only {
        return false;
    }
    unsafe { pattern.SetValue(&BSTR::from(text)) }.is_ok()
}

/// UIA control type → the role the model reads (the same lowercase vocabulary
/// the macOS helper's AX roles use).
fn role_name(control_type: UIA_CONTROLTYPE_ID) -> String {
    let name = match control_type.0 as u32 {
        50000 => "button",
        50001 => "calendar",
        50002 => "check box",
        50003 => "combo box",
        50004 => "text field",
        50005 => "link",
        50006 => "image",
        50007 => "list item",
        50008 => "list",
        50009 => "menu",
        50010 => "menu bar",
        50011 => "menu item",
        50012 => "progress indicator",
        50013 => "radio button",
        50014 => "scroll bar",
        50015 => "slider",
        50016 => "spinner",
        50017 => "status bar",
        50018 => "tab group",
        50019 => "tab",
        50020 => "text",
        50021 => "tool bar",
        50022 => "tooltip",
        50023 => "outline",
        50024 => "outline row",
        50025 => "group",
        50026 => "group",
        50027 => "thumb",
        50028 => "table",
        50029 => "row",
        50030 => "document",
        50031 => "button",
        50032 => "window",
        50033 => "pane",
        50034 => "header",
        50035 => "header item",
        50036 => "table",
        50037 => "title bar",
        50038 => "separator",
        _ => "control",
    };
    name.to_string()
}

// ---- a dialog's buttons (fix/desktop-sheet-dialog D3) -------------------------

const WINDOW_PATTERN: UIA_PATTERN_ID = UIA_PATTERN_ID(10009);
const LEGACY_PATTERN: UIA_PATTERN_ID = UIA_PATTERN_ID(10018);
/// `STATE_SYSTEM_DEFAULT`: the button Enter presses.
const STATE_DEFAULT: u32 = 0x100;

/// One live UIA element of window `id`, read only as far as `dialog.rs` asks. What it
/// reads goes into the refusal, so it never steps out of that window.
struct Live {
    id: u64,
    element: IUIAutomationElement,
    walker: IUIAutomationTreeWalker,
    /// A read failed somewhere in this decision (see `read`).
    failed: Rc<Cell<bool>>,
}

impl Live {
    fn at(&self, element: IUIAutomationElement) -> Self {
        Self { id: self.id, element, walker: self.walker.clone(), failed: self.failed.clone() }
    }

    /// Is it in window `id`, or in what it opened? By its own handle, else by the
    /// nearest one above it.
    fn inside(&self) -> bool {
        let mut at = Some(self.element.clone());
        for _ in 0..dialog::MAX_PARENTS {
            let Some(here) = at else { return false };
            let own = read(unsafe { here.CurrentNativeWindowHandle() }, &self.failed);
            let Some(own) = own.map(|hwnd| hwnd.0 as usize as u64) else { return false };
            if own != 0 {
                return win::belongs(self.id, own);
            }
            at = read(unsafe { self.walker.GetParentElement(&here) }, &self.failed);
        }
        false
    }

    /// A child or a parent of this element, when it is in window `id` too: no handle of
    /// its own means it is where this one is.
    fn next_to(&self, element: IUIAutomationElement) -> Option<Self> {
        let own = read(unsafe { element.CurrentNativeWindowHandle() }, &self.failed)?;
        win::holds(self.id, Some(own.0 as usize as u64)).then(|| self.at(element))
    }

    fn role(&self) -> String {
        unsafe { self.element.CurrentControlType() }.map(role_name).unwrap_or_default()
    }

    /// Which toolkit drew it («Win32», «XAML»…).
    fn framework(&self) -> String {
        unsafe { self.element.CurrentFrameworkId() }
            .map(|name| name.to_string())
            .unwrap_or_default()
    }

    fn class(&self) -> String {
        read(unsafe { self.element.CurrentClassName() }, &self.failed)
            .map(|name| name.to_string())
            .unwrap_or_default()
    }
}

impl dialog::Element for Live {
    fn is_dialog(&self) -> bool {
        if let Ok(element) = self.element.cast::<IUIAutomationElement9>() {
            if unsafe { element.CurrentIsDialog() }.is_ok_and(|flag| flag.as_bool()) {
                return true;
            }
        }
        if self.class() == "#32770" {
            return true;
        }
        // A toolkit's own modal window (WinForms, Qt…) answers none of the above
        // and below: to Win32, modal IS «my owner is disabled».
        if unsafe { self.element.CurrentNativeWindowHandle() }
            .is_ok_and(|hwnd| win::blocks_its_owner(hwnd.0 as usize as u64))
        {
            return true;
        }
        unsafe { self.element.GetCurrentPatternAs::<IUIAutomationWindowPattern>(WINDOW_PATTERN) }
            .and_then(|pattern| unsafe { pattern.CurrentIsModal() })
            .is_ok_and(|flag| flag.as_bool())
    }

    fn is_button(&self) -> bool {
        self.role() == "button"
    }

    /// The small buttons inside these are not the dialog's (a scroll arrow, a
    /// drop-down's, the title bar's close).
    fn is_apart(&self) -> bool {
        matches!(
            self.role().as_str(),
            "title bar" | "list" | "table" | "outline" | "scroll bar" | "spinner" | "combo box"
        )
    }

    fn is_static_text(&self) -> bool {
        self.role() == "text"
    }

    fn is_text_field(&self) -> bool {
        matches!(self.role().as_str(), "text field" | "document" | "combo box")
    }

    fn is_default(&self) -> bool {
        unsafe {
            self.element
                .GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(LEGACY_PATTERN)
        }
        .and_then(|pattern| unsafe { pattern.CurrentState() })
        .is_ok_and(|state| state & STATE_DEFAULT != 0)
    }

    fn is_cancel(&self) -> bool {
        dialog::is_cancel_button(&self.framework(), &self.identifier())
    }

    fn label(&self) -> String {
        unsafe { self.element.CurrentName() }
            .map(|name| name.to_string().trim().to_string())
            .unwrap_or_default()
    }

    fn identifier(&self) -> String {
        unsafe { self.element.CurrentAutomationId() }
            .map(|id| id.to_string())
            .unwrap_or_default()
    }

    /// The system's file dialog is a `#32770` that Explorer's own view fills.
    fn is_file_panel(&self) -> bool {
        self.class() == "#32770"
            && self.children().iter().any(|child| child.class() == "DUIViewWndClassName")
    }

    fn contains(&self, x: f64, y: f64) -> bool {
        unsafe { self.element.CurrentBoundingRectangle() }.is_ok_and(|rect| {
            x >= rect.left as f64
                && x < rect.right as f64
                && y >= rect.top as f64
                && y < rect.bottom as f64
        })
    }

    fn parent(&self) -> Option<Self> {
        read(unsafe { self.walker.GetParentElement(&self.element) }, &self.failed)
            .and_then(|element| self.next_to(element))
    }

    fn children(&self) -> Vec<Self> {
        let mut found = Vec::new();
        let mut next =
            read(unsafe { self.walker.GetFirstChildElement(&self.element) }, &self.failed);
        while let Some(element) = next {
            // One past the cap is enough to make the dialog «unreadable».
            if found.len() > dialog::DIALOG_MAX_NODES {
                break;
            }
            next = read(unsafe { self.walker.GetNextSiblingElement(&element) }, &self.failed);
            found.extend(self.next_to(element));
        }
        found
    }
}

/// What has the keyboard, as Windows says it. A trait: what happens when it moves while
/// it is being read is tested on windows that never take it.
pub trait Desk {
    /// The window in front (its root); 0: none, for a moment, while windows change.
    fn foreground(&self) -> u64;
    fn focused(
        &self,
        automation: &IUIAutomation,
    ) -> ::windows::core::Result<IUIAutomationElement>;
}

/// The person's desktop.
pub struct Desktop;

impl Desk for Desktop {
    fn foreground(&self) -> u64 {
        win::foreground()
    }

    fn focused(
        &self,
        automation: &IUIAutomation,
    ) -> ::windows::core::Result<IUIAutomationElement> {
        unsafe { automation.GetFocusedElement() }
    }
}

/// What the dialog code may read: window `id`, and nothing outside it.
///
/// An element is one of THREE things, never two: in the window, none at all, or
/// somewhere else. The last is not «none»: the press would land there, so it is refused.
struct Reader {
    automation: IUIAutomation,
    walker: IUIAutomationTreeWalker,
    /// A read failed (see `read`).
    failed: Rc<Cell<bool>>,
    /// An element was outside the window.
    elsewhere: Cell<bool>,
    id: u64,
}

impl Reader {
    fn new(id: u64) -> Answer<Self> {
        let automation = automation()?;
        let walker = unsafe { automation.ControlViewWalker() }.map_err(|error| {
            Failure::new(protocol::INTERNAL, format!("UI Automation refused a walker: {error}"))
        })?;
        let failed = Rc::new(Cell::new(false));
        Ok(Self { automation, walker, failed, elsewhere: Cell::new(false), id })
    }

    fn live(&self, found: ::windows::core::Result<IUIAutomationElement>) -> Option<Live> {
        let element = read(found, &self.failed)?;
        let own = read(unsafe { element.CurrentNativeWindowHandle() }, &self.failed)?;
        if own.0 as usize as u64 == win::desktop() {
            return None;
        }
        let (walker, failed) = (self.walker.clone(), self.failed.clone());
        let live = Live { id: self.id, element, walker, failed };
        if !live.inside() {
            self.elsewhere.set(true);
            return None;
        }
        Some(live)
    }

    fn window(&self, shown: u64) -> Option<Live> {
        self.live(unsafe { self.automation.ElementFromHandle(HWND(win::hwnd_of(shown))) })
    }

    /// What UI Automation cannot read is a refusal, not «no dialog».
    fn readable(&self) -> Answer<()> {
        if self.failed.get() {
            return Err(Failure::new(
                protocol::INTERNAL,
                "the window could not be read, so nothing was pressed: look again",
            ));
        }
        Ok(())
    }
}

/// What was found before a key: the window it was decided on, and the dialog button it
/// would press. `input` sends a key only with this, and only while `front` is in front.
#[derive(Debug, Clone, PartialEq)]
pub struct Checked {
    pub front: u64,
    pub choice: Option<dialog::Choice>,
}

/// May a key for window `id` go out now, and what would it press? For EVERY key, a key
/// that presses no button (`press`: `None`) too. The window, or a dialog it owns, must
/// be in front, with the focus in it or nowhere; and still in front after the read.
///
/// Windows change over a few moments (a dialog opens: the focus is in it before it is in
/// front), so what does not add up is read again for half a second, then refused.
pub fn keyboard_check(
    desk: &impl Desk,
    id: u64,
    press: Option<dialog::Press>,
) -> Answer<Checked> {
    let reader = Reader::new(id)?;
    let look = || {
        let front = desk.foreground();
        if front == 0 {
            return Ok(None);
        }
        if !win::within(id, front) {
            let to = win::moved_to(id, front);
            // A new window of the app is in front a moment before it can be seen.
            if to.is_none() && win::same_app(id, front) {
                return Ok(None);
            }
            return Err(Failure::keyboard_left(to));
        }
        reader.elsewhere.set(false);
        let focused = reader.live(desk.focused(&reader.automation));
        let choice = press.and_then(|press| {
            dialog::dialog_choice(press, || None, || focused, || reader.window(front))
        });
        reader.readable()?;
        let steady = !reader.elsewhere.get() && desk.foreground() == front;
        Ok(steady.then_some(Checked { front, choice }))
    };
    dialog::steady(look, || std::thread::sleep(dialog::PAUSE))?
        .ok_or_else(|| Failure::keyboard_left(None))
}

/// Which dialog button a click would press in window `id` right now. `node`: the element
/// a background press is about; without it, the one at the point. READ ONLY.
pub fn live_choice(
    id: u64,
    press: Option<dialog::Press>,
    node: Option<&IUIAutomationElement>,
) -> Answer<Option<dialog::Choice>> {
    let Some(press @ dialog::Press::Pointer { x, y }) = press else { return Ok(None) };
    let reader = Reader::new(id)?;
    let found = dialog::dialog_choice(
        press,
        || match node {
            Some(element) => reader.live(Ok(element.clone())),
            None => {
                let point = POINT { x: x.round() as i32, y: y.round() as i32 };
                reader.live(unsafe { reader.automation.ElementFromPoint(point) })
            }
        },
        || None,
        || reader.window(id),
    );
    reader.readable()?;
    if reader.elsewhere.get() {
        return Err(Failure::new(protocol::COVERED, "another window is covering that point"));
    }
    Ok(found)
}

/// Call it before a Tab: `None` when window `id` shows no dialog, else «has the focus
/// moved yet?». Until it has, a Space right after the Tab would be checked against what
/// had the focus before it.
pub fn focus_watch(id: u64) -> Answer<Option<impl FnMut() -> bool>> {
    let front = win::foreground();
    let reader = Reader::new(id)?;
    let before = reader.live(Desktop.focused(&reader.automation));
    let before_element = before.as_ref().map(|live| live.element.clone());
    let dialog = dialog::enclosing_dialog(before)
        .or_else(|| dialog::enclosing_dialog(reader.window(front)));
    reader.readable()?;
    if reader.elsewhere.get() {
        return Err(Failure::keyboard_left(None));
    }
    Ok(dialog.is_some().then(|| {
        move || {
            let Ok(now) = Desktop.focused(&reader.automation) else { return false };
            let same = |before| unsafe { reader.automation.CompareElements(before, &now) };
            match &before_element {
                Some(before) => same(before).is_ok_and(|same| !same.as_bool()),
                None => true,
            }
        }
    }))
}

/// A read that FAILED is remembered (`failed`): it is not the same as a null
/// answer, which is how UI Automation says «no such element» (no parent, no
/// sibling), and it must not pass for «no dialog here».
fn read<T>(result: ::windows::core::Result<T>, failed: &Cell<bool>) -> Option<T> {
    result
        .map_err(|error| {
            if error.code().is_err() {
                failed.set(true);
            }
        })
        .ok()
}

/// Refuse unless the press is exactly the one the request named (a click).
pub fn require_choice(
    id: u64,
    press: Option<dialog::Press>,
    node: Option<&IUIAutomationElement>,
    named: Option<&dialog::Choice>,
) -> Answer<()> {
    let found = live_choice(id, press, node)?;
    if dialog::allowed(found.as_ref(), named) {
        Ok(())
    } else {
        Err(Failure::dialog_choice(found, None))
    }
}

/// `true` when the FOCUSED element is a password field (OD11): the last gate
/// before `type`, so a lease never types a person's password into a form. The
/// focused element is usually the password edit itself; a few frameworks put
/// focus on a child, so up to four parents are checked.
pub fn focused_is_password() -> bool {
    let Ok(automation) = automation() else { return false };
    let mut focused = match unsafe { automation.GetFocusedElement() } {
        Ok(element) => element,
        Err(_) => return false,
    };
    let walker = match unsafe { automation.ControlViewWalker() } {
        Ok(walker) => walker,
        Err(_) => return false,
    };
    for _ in 0..4 {
        if unsafe { focused.CurrentIsPassword() }
            .map(|flag| flag.as_bool())
            .unwrap_or(false)
        {
            return true;
        }
        focused = match unsafe { walker.GetParentElement(&focused) } {
            Ok(parent) => parent,
            Err(_) => return false,
        };
    }
    false
}
