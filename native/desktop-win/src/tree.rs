//! The accessibility tree (OD2), through UI Automation.
//!
//! The walker is UIA's CONTROL view tree walker (not the raw view): it is the
//! tree a person can point at, so the `i` indices the model clicks by name
//! things it can actually see. Depth comes from the walk itself, never from a
//! guess, and `truncated` says the cap cut the tree rather than the tree ending.
use ::windows::core::BSTR;
use ::windows::Win32::Foundation::HWND;
use ::windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use ::windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationExpandCollapsePattern,
    IUIAutomationInvokePattern, IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern,
    IUIAutomationTreeWalker, IUIAutomationValuePattern, UIA_CONTROLTYPE_ID, UIA_PATTERN_ID,
};

use crate::fail::{Answer, Failure};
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
}

pub struct Walk {
    pub nodes: Vec<Node>,
    pub truncated: bool,
    /// The element behind each node, same order (fix/desktop-background-windows
    /// D2: a node is acted on by re-walking with the same cap — so its index
    /// means exactly what the caller's tree said).
    pub elements: Vec<IUIAutomationElement>,
}

pub fn walk(id: u64, max_nodes: usize) -> Answer<Walk> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
    let automation: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
            .map_err(|error| {
                Failure::new(protocol::INTERNAL, format!("UI Automation is not available: {error}"))
            })?;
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
    descend(&tree_walker, &root, 0, cap, &mut out);
    Ok(out)
}

fn descend(
    walker: &IUIAutomationTreeWalker,
    element: &IUIAutomationElement,
    depth: usize,
    cap: usize,
    out: &mut Walk,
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
        if let Some(described) = describe(&node, depth) {
            out.nodes.push(described);
            out.elements.push(node.clone());
        }
        if depth + 1 < MAX_DEPTH {
            if let Ok(child) = unsafe { walker.GetFirstChildElement(&node) } {
                descend(walker, &child, depth + 1, cap, out);
            }
        }
        match unsafe { walker.GetNextSiblingElement(&node) } {
            Ok(next) => current = Some(next),
            // UIA signals "no more siblings" with an error: the end of a level,
            // not a failure.
            Err(_) => current = None,
        }
    }
}

fn describe(element: &IUIAutomationElement, depth: usize) -> Option<Node> {
    let role = role_name(unsafe { element.CurrentControlType() }.ok()?);
    let name = unsafe { element.CurrentName() }.map(|text| text.to_string()).unwrap_or_default();
    let password = unsafe { element.CurrentIsPassword() }
        .map(|flag| flag.as_bool())
        .unwrap_or(false);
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
    })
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

/// How many UIA elements one page read may touch: a big page's tree is unbounded.
pub const PAGE_ELEMENTS: usize = 400;

/// `UIA_DocumentControlTypeId`: the element whose `Value` is the LOADED url.
/// Never the address bar: that is an Edit holding what the person is typing.
const DOCUMENT_CONTROL: UIA_CONTROLTYPE_ID = UIA_CONTROLTYPE_ID(50030);

/// The url from the Document values met in breadth-first order: the FIRST
/// non-empty one wins, and nothing past `PAGE_ELEMENTS` is read. Pure, so the
/// rule and the bound are unit-tested without UIA (`tests/pure.rs`).
pub fn page_url_from(document_values: &[String]) -> Option<String> {
    document_values
        .iter()
        .take(PAGE_ELEMENTS)
        .map(|value| value.trim())
        .find(|value| !value.is_empty())
        .map(str::to_string)
}

/// The window's loaded url, when its browser exposes one: a BREADTH-FIRST walk of
/// the control view, bounded by `PAGE_ELEMENTS`, answering the first Document's
/// non-empty `Value`. `Ok(None)` = no Document element (the TS side then falls
/// back to the title floor); an error only when the window has no tree at all.
pub fn page_url(id: u64) -> Answer<Option<String>> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
    let automation: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
            .map_err(|error| {
                Failure::new(protocol::INTERNAL, format!("UI Automation is not available: {error}"))
            })?;
    let root = unsafe { automation.ElementFromHandle(HWND(win::hwnd_of(id))) }
        .map_err(|error| {
            Failure::new(
                protocol::NO_SUCH_WINDOW,
                format!("that window has no accessibility tree: {error}"),
            )
        })?;
    let walker = unsafe { automation.ControlViewWalker() }.map_err(|error| {
        Failure::new(protocol::INTERNAL, format!("UI Automation refused a walker: {error}"))
    })?;
    let mut queue: Vec<IUIAutomationElement> = vec![root];
    let mut seen = 0usize;
    while let Some(element) = queue.first().cloned() {
        queue.remove(0);
        seen += 1;
        if seen > PAGE_ELEMENTS {
            break;
        }
        let is_document = unsafe { element.CurrentControlType() }
            .map(|kind| kind == DOCUMENT_CONTROL)
            .unwrap_or(false);
        if is_document {
            if let Some(found) = page_url_from(&[value_of(&element).unwrap_or_default()]) {
                return Ok(Some(found));
            }
        }
        // Push the children in order, so the queue is breadth-first.
        if let Ok(child) = unsafe { walker.GetFirstChildElement(&element) } {
            queue.push(child.clone());
            let mut current = Some(child);
            while let Some(node) = current {
                match unsafe { walker.GetNextSiblingElement(&node) } {
                    Ok(next) => {
                        queue.push(next.clone());
                        current = Some(next);
                    }
                    Err(_) => current = None,
                }
            }
        }
    }
    Ok(None)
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

/// `true` when the FOCUSED element is a password field (OD11): the last gate
/// before `type`, so a lease never types a person's password into a form. The
/// focused element is usually the password edit itself; a few frameworks put
/// focus on a child, so up to four parents are checked.
pub fn focused_is_password() -> bool {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
    let automation: IUIAutomation =
        match unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) } {
            Ok(automation) => automation,
            Err(_) => return false,
        };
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
