//! docs/fix/desktop-win-window-scope.md: a window's tree is that window, on REAL
//! windows. They are this test's own, off every screen, and gone when it ends.
#![cfg(windows)]
use std::cell::RefCell;
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex, MutexGuard};

use tentacle_desktop::dialog::{press_of_chord, press_of_mouse, Choice};
use tentacle_desktop::probe;
use tentacle_desktop::protocol::{self, MouseAction, NodeRef};
use tentacle_desktop::sys::*;
use tentacle_desktop::tree::{
    focus_watch, keyboard_check, live_choice, node_element, walk, Desk, Node,
};
use tentacle_desktop::win;
use windows::core::{Error, HRESULT};
use windows::Win32::UI::Accessibility::{IUIAutomation, IUIAutomationElement};

/// UI Automation does not walk into a hidden window.
const WS_VISIBLE: u32 = 0x1000_0000;
/// `SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE`.
const KEEP_PLACE: u32 = 0x13;

#[link(name = "user32")]
extern "system" {
    fn SendMessageW(hwnd: Hwnd, message: u32, w: usize, l: isize) -> isize;
    fn GetClassInfoExW(instance: Hinstance, name: *const u16, class: *mut WndClassExW) -> Bool;
    fn SetFocus(hwnd: Hwnd) -> Hwnd;
    fn SetWindowPos(hwnd: Hwnd, after: Hwnd, x: i32, y: i32, w: i32, h: i32, flags: u32) -> Bool;
}

unsafe extern "system" fn plain(hwnd: Hwnd, message: u32, w: usize, l: isize) -> isize {
    DefWindowProcW(hwnd, message, w, l)
}

const CLASS: &str = "tentacle-live-tree";

fn register(name: &str) {
    let wide_name = wide(name);
    unsafe {
        RegisterClassExW(&WndClassExW {
            cbSize: std::mem::size_of::<WndClassExW>() as u32,
            style: 0,
            lpfnWndProc: Some(plain),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: GetModuleHandleW(std::ptr::null()),
            hIcon: std::ptr::null_mut(),
            hCursor: std::ptr::null_mut(),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: wide_name.as_ptr(),
            hIconSm: std::ptr::null_mut(),
        })
    };
}

fn window(class: &str, title: &str, style: u32, parent: Hwnd) -> Hwnd {
    window_ex(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, class, title, style, parent)
}

/// One the window list shows: no tool window.
fn listed(title: &str) -> Hwnd {
    window_ex(WS_EX_NOACTIVATE, CLASS, title, WS_POPUPWINDOW, std::ptr::null_mut())
}

fn window_ex(ex_style: u32, class: &str, title: &str, style: u32, parent: Hwnd) -> Hwnd {
    // A child's place is inside its parent.
    let at = if style & WS_CHILD != 0 { 0 } else { -5000 };
    let made = unsafe {
        CreateWindowExW(
            ex_style,
            wide(class).as_ptr(),
            wide(title).as_ptr(),
            style | WS_VISIBLE,
            at,
            at,
            200,
            100,
            parent,
            std::ptr::null_mut(),
            GetModuleHandleW(std::ptr::null()),
            std::ptr::null_mut(),
        )
    };
    assert!(!made.is_null(), "{title}");
    made
}

/// Windows of this process, each with one button: `asked`, `other` (right BEHIND
/// it, so its next sibling on the desktop) and, with `dialog`, one `asked` owns.
struct Scene {
    asked: u64,
    other: u64,
    dialog: u64,
    thread: u32,
}

impl Drop for Scene {
    fn drop(&mut self) {
        const WM_QUIT: u32 = 0x12;
        unsafe { PostThreadMessageW(self.thread, WM_QUIT, 0, 0) };
    }
}

fn scene(dialog: bool) -> Scene {
    owned_scene(dialog, 0)
}

/// `owner`: what owns `asked` (0: nothing).
fn owned_scene(dialog: bool, owner: usize) -> Scene {
    built_scene(dialog, owner, |_, _| {})
}

/// `more` makes further windows on the same thread, given `asked` and `other`.
fn built_scene(dialog: bool, owner: usize, more: fn(Hwnd, Hwnd)) -> Scene {
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || unsafe {
        register(CLASS);
        let asked = window(CLASS, "asked", WS_POPUPWINDOW, owner as Hwnd);
        window("BUTTON", "asked button", WS_CHILD, asked);
        let other = window(CLASS, "other", WS_POPUPWINDOW, std::ptr::null_mut());
        window("BUTTON", "other secret", WS_CHILD, other);
        let mut its_dialog = std::ptr::null_mut();
        if dialog {
            let owned = window("#32770", "its dialog", WS_POPUPWINDOW, asked);
            window("BUTTON", "its dialog button", WS_CHILD, owned);
            its_dialog = owned;
        }
        more(asked, other);
        assert_ne!(SetWindowPos(other, asked, 0, 0, 0, 0, KEEP_PLACE), 0);
        tell.send(Scene {
            asked: asked as usize as u64,
            other: other as usize as u64,
            dialog: its_dialog as usize as u64,
            thread: GetCurrentThreadId(),
        })
        .ok();
        let mut message: Msg = std::mem::zeroed();
        while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
            DispatchMessageW(&message);
        }
    });
    told.recv().expect("the windows are up")
}

/// One test at a time (the windows sit next to each other), and only on a desktop:
/// `None` = a CI runner without one (`wire.rs`'s own rule).
fn turn() -> Option<MutexGuard<'static, ()>> {
    static SERIAL: Mutex<()> = Mutex::new(());
    let guard = SERIAL.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Err(failure) = probe::readable() else { return Some(guard) };
    if std::env::var("CI").is_ok() {
        eprintln!("SKIPPED: {}", failure.message);
        return None;
    }
    panic!("run this on a signed-in desktop: {}", failure.message);
}

/// The two windows have two nodes each.
const OURS: usize = 4;

/// The names this test gave. Any other is a window of the person's: a broken walk
/// must fail without printing it.
fn names(nodes: &[Node]) -> Vec<&str> {
    let ours = ["asked", "other", "its dialog", "their"];
    nodes
        .iter()
        .map(|node| node.name.as_str())
        .map(|name| if ours.iter().any(|our| name.starts_with(our)) { name } else { "(not ours)" })
        .collect()
}

/// Mutation: follow the root's siblings → `other` and its secret appear → red.
#[test]
fn the_tree_of_a_window_never_holds_the_window_behind_it() {
    let Some(_turn) = turn() else { return };
    let scene = scene(false);
    let walked = walk(scene.asked, OURS).expect("a tree");
    assert_eq!(names(&walked.nodes), ["asked", "asked button"]);
    assert!(!walked.truncated, "the window was read whole");
}

/// A node is acted on by re-walking its window: one that belongs to another window
/// must not be found, even when every other fact about it is right.
/// Mutation: as above → the element is found → red.
#[test]
fn a_node_of_another_window_is_refused() {
    let Some(_turn) = turn() else { return };
    let scene = scene(false);
    let theirs = walk(scene.other, 2).expect("a tree");
    let button = &theirs.nodes[1];
    assert_eq!(button.name, "other secret");
    for i in 0..OURS {
        let node = NodeRef {
            i,
            pid: win::pid_of(scene.asked),
            role: button.role.clone(),
            name: button.name.clone(),
            bounds: button.bounds.expect("bounds"),
            max_nodes: OURS,
        };
        let refused = node_element(scene.asked, &node).map(|_| ()).map_err(|failure| failure.code);
        assert_eq!(refused, Err(protocol::TARGET_CHANGED), "node {i}");
    }
}

/// Mutation: keep an element whose window could not be read → red.
#[test]
fn an_element_that_cannot_say_where_it_is_is_left_out() {
    assert!(!win::holds(1, None));
    assert!(win::holds(1, Some(0)), "no window of its own: its parent's");
}

/// A dialog the window owns is part of it, as a sheet is on the Mac.
/// Mutation: no owner step in `win::within` → red.
#[test]
fn the_tree_of_a_window_holds_the_dialog_it_owns() {
    let Some(_turn) = turn() else { return };
    let scene = scene(true);
    let walked = walk(scene.asked, 2 * OURS).expect("a tree");
    let mut found = names(&walked.nodes);
    found.sort();
    assert_eq!(found, ["asked", "asked button", "its dialog", "its dialog button"]);
}

/// The other half of the tests below: run by them, in a process of its own. It is a
/// system dialog (`#32770`) with a text and a button, owned by `LIVE_TREE_OWNER`.
#[test]
fn the_other_process() {
    let Ok(owner) = std::env::var("LIVE_TREE_OWNER") else { return };
    let owner: usize = owner.parse().expect("a window id");
    let dialog = window("#32770", "their window", WS_POPUPWINDOW, owner as Hwnd);
    window("STATIC", "their secret", WS_CHILD, dialog);
    window("BUTTON", "their button", WS_CHILD, dialog);
    println!("UP {}", dialog as usize);
    let mut message: Msg = unsafe { std::mem::zeroed() };
    while unsafe { GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) } > 0 {
        unsafe { DispatchMessageW(&message) };
    }
}

/// That process; gone, with its window, when the test ends.
struct Theirs {
    process: Child,
    dialog: u64,
}

impl Drop for Theirs {
    fn drop(&mut self) {
        self.process.kill().ok();
        self.process.wait().ok();
    }
}

fn theirs(owner: u64) -> Theirs {
    let mut process = Command::new(std::env::current_exe().expect("this binary"))
        .args(["--exact", "the_other_process", "--nocapture"])
        .env("LIVE_TREE_OWNER", owner.to_string())
        .stdout(Stdio::piped())
        .spawn()
        .expect("the other process");
    let mut lines = BufReader::new(process.stdout.take().expect("its output")).lines();
    let dialog = lines.find_map(|line| line.ok()?.split_once("UP ")?.1.trim().parse().ok());
    let found = Theirs { process, dialog: dialog.unwrap_or(0) };
    assert_eq!(win::pid_of(found.dialog), found.process.id(), "the window is that process's");
    found
}

/// Ownership crosses processes, and UI Automation shows such a window inside its
/// owner: it is another app's, whose own name the never-capture list knows.
/// Mutation: no pid check in `win::within` → red.
#[test]
fn a_window_of_another_process_is_left_out_even_when_owned() {
    let Some(_turn) = turn() else { return };
    let scene = scene(false);
    let _theirs = theirs(scene.asked);
    let walked = walk(scene.asked, 2 * OURS);
    assert_eq!(names(&walked.expect("a tree").nodes), ["asked", "asked button"]);
}

/// What a background click on the button `name` of window `id` would press.
fn click(id: u64, name: &str) -> Option<Choice> {
    let walked = walk(id, 2 * OURS).expect("a tree");
    let at = walked.nodes.iter().position(|node| node.name == name).expect("the button");
    let press = press_of_mouse(MouseAction::Click, 0.0, 0.0);
    live_choice(id, press, Some(&walked.elements[at])).expect("UI Automation answers")
}

/// The refusal for a dialog button carries the dialog's words and buttons. UI
/// Automation shows a window owned by the dialog INSIDE it, whoever made it.
/// Mutation: no membership check in `Live::children` → «their secret» → red.
#[test]
fn a_dialog_s_facts_never_hold_another_process_s_window() {
    let Some(_turn) = turn() else { return };
    let scene = scene(true);
    let _theirs = theirs(scene.dialog);
    let found = click(scene.dialog, "its dialog button").expect("it is a dialog");
    assert_eq!(found.text, "");
    assert_eq!(found.buttons, 1);
    assert_eq!(found.presses.len(), 1);
}

/// The way up: a window owned by ANOTHER process's dialog is not in that dialog.
/// Mutation: no membership check in `Live::parent` → its dialog answers → red.
#[test]
fn a_dialog_of_another_process_that_owns_the_window_is_not_read() {
    let Some(_turn) = turn() else { return };
    let theirs = theirs(0);
    let scene = owned_scene(false, theirs.dialog as usize);
    assert_eq!(click(scene.asked, "asked button"), None);
}

/// The keyboard as a test sets it: what is in front at each look (the last one stays),
/// and the element with the focus. The real one is never asked.
struct Fake {
    fronts: RefCell<Vec<u64>>,
    focused: Result<IUIAutomationElement, Error>,
}

impl Desk for Fake {
    fn foreground(&self) -> u64 {
        let mut fronts = self.fronts.borrow_mut();
        if fronts.len() > 1 { fronts.remove(0) } else { fronts[0] }
    }
    fn focused(&self, _: &IUIAutomation) -> Result<IUIAutomationElement, Error> {
        self.focused.clone()
    }
}

/// How UI Automation says «nothing has the focus», and a read that failed.
fn nobody() -> Result<IUIAutomationElement, Error> {
    Err(Error::empty())
}

fn broken() -> Result<IUIAutomationElement, Error> {
    Err(Error::from_hresult(HRESULT(0x8000_4005_u32 as i32)))
}

/// The button of one of this test's windows.
fn button(id: u64, name: &str) -> Result<IUIAutomationElement, Error> {
    let walked = walk(id, OURS).expect("a tree");
    let at = walked.nodes.iter().position(|node| node.name == name).expect("the button");
    Ok(walked.elements[at].clone())
}

/// The labels a key would press; `None`: it goes out and presses no button.
/// `Err`: refused.
fn key(
    id: u64,
    chord: &str,
    fronts: &[u64],
    focused: Result<IUIAutomationElement, Error>,
) -> Result<Option<Vec<String>>, String> {
    let desk = Fake { fronts: RefCell::new(fronts.to_vec()), focused };
    keyboard_check(&desk, id, press_of_chord(chord))
        .map(|checked| {
            assert_eq!(Some(&checked.front), fronts.last());
            let labels = |choice: Choice| choice.presses.into_iter().map(|b| b.label).collect();
            checked.choice.map(labels)
        })
        .map_err(|failure| failure.message)
}

fn left<T>(answer: Result<T, String>) -> bool {
    answer.is_err_and(|why| why.contains("so nothing more was sent"))
}

/// `ctrl+w enter`: the app answers ctrl+w with a message box nothing owns. The focus is
/// in it BEFORE it is in front. Focus in the window, nowhere, and elsewhere are three
/// things: the last is not the second, and neither is a focus that cannot be read.
/// Mutation: «elsewhere» taken for «nowhere» → Enter goes out unasked → red.
#[test]
fn a_focus_elsewhere_is_refused_and_never_taken_for_no_focus() {
    let Some(_turn) = turn() else { return };
    let scene = scene(true);
    let box_ = theirs(0);
    let front = [scene.asked];
    for chord in ["enter", "space", "x", "alt+x", "esc", "forwarddelete"] {
        assert_eq!(key(scene.asked, chord, &front, button(scene.asked, "asked button")), Ok(None));
        assert_eq!(key(scene.asked, chord, &front, nobody()), Ok(None), "{chord}");
        assert!(left(key(scene.asked, chord, &front, button(scene.other, "other secret"))));
        assert!(left(key(scene.asked, chord, &front, button(box_.dialog, "their button"))));
        assert!(key(scene.asked, chord, &front, broken()).is_err_and(|why| why.contains("read")));
    }
}

/// Its own dialog in front is the window's: Enter presses the dialog's button.
#[test]
fn a_dialog_the_window_owns_has_its_keys_checked() {
    let Some(_turn) = turn() else { return };
    let scene = scene(true);
    let its = || Ok(Some(vec!["its dialog button".to_string()]));
    let focused = || button(scene.dialog, "its dialog button");
    assert_eq!(key(scene.asked, "enter", &[scene.dialog], focused()), its());
    assert_eq!(key(scene.asked, "enter", &[scene.dialog], nobody()), its());
    // The dialog comes to the front between two looks, or nothing is for a moment.
    let opening = [scene.asked, scene.dialog, scene.dialog];
    assert_eq!(key(scene.asked, "enter", &opening, focused()), its());
    assert_eq!(key(scene.asked, "enter", &[0, scene.dialog], focused()), its());
}

/// Mutation: no second look at the window in front → decided on one that is gone → red.
#[test]
fn a_window_that_comes_in_front_during_the_read_stops_the_key() {
    let Some(_turn) = turn() else { return };
    let scene = scene(false);
    let fronts = [scene.asked, scene.other];
    assert!(left(key(scene.asked, "enter", &fronts, button(scene.asked, "asked button"))));
    assert!(left(key(scene.asked, "enter", &[0], nobody())));
}

/// Every key there is, one that presses no button too: after `enter` opened a file in
/// another window, Delete must not go there.
/// Mutation: a key with no `Press` goes out unchecked → red.
#[test]
fn every_key_is_refused_while_another_window_is_in_front() {
    let Some(_turn) = turn() else { return };
    let scene = built_scene(false, 0, |_, _| {
        listed("other listed");
    });
    let other = win::list().into_iter().find(|info| info.title == "other listed").expect("it");
    let box_ = theirs(0);
    for chord in every_chord() {
        for front in [other.hwnd, box_.dialog] {
            assert!(left(key(scene.asked, &chord, &[front], nobody())), "{chord}");
        }
    }
}

/// The names TS can send (its own fixture), a letter, a digit and a sign, each alone and
/// under every modifier.
fn every_chord() -> Vec<String> {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/named-keys.json")).expect("the fixture");
    let named = fixture["namedKeys"].as_array().expect("names").iter();
    let keys = named.map(|name| name.as_str().expect("a name")).chain(["a", "1", "/"]);
    keys.flat_map(|key| ["", "ctrl+", "alt+", "shift+"].map(|held| format!("{held}{key}")))
        .collect()
}

const CB_ADDSTRING: u32 = 0x143;
const CB_SHOWDROPDOWN: u32 = 0x14F;
const CBS_DROPDOWNLIST: u32 = 3;
const SUGGESTIONS: &str = "Auto-Suggest Dropdown";

/// A combo box with two choices in `parent`; `open`: its list is up.
unsafe fn combo(class: &str, parent: Hwnd, choice: &str, open: bool) {
    let combo = window(class, "", WS_CHILD | CBS_DROPDOWNLIST, parent);
    SendMessageW(combo, CB_ADDSTRING, 0, wide(choice).as_ptr() as isize);
    SendMessageW(combo, CB_SHOWDROPDOWN, usize::from(open), 0);
}

/// The windows of the scene's thread with this class.
fn of_class(scene: &Scene, class: &str) -> Vec<u64> {
    let mut all: Vec<u64> = Vec::new();
    unsafe { EnumThreadWindows(scene.thread, Some(gather), &mut all as *mut Vec<u64> as isize) };
    all.retain(|hwnd| {
        let mut name = [0u16; 32];
        let size = unsafe { GetClassNameW(*hwnd as usize as Hwnd, name.as_mut_ptr(), 32) };
        from_wide(&name[..size.max(0) as usize]) == class
    });
    all
}

unsafe extern "system" fn gather(hwnd: Hwnd, out: isize) -> Bool {
    (*(out as *mut Vec<u64>)).push(hwnd as usize as u64);
    TRUE
}

/// A combo box as .NET makes it: the system's, under a class name of its own.
unsafe fn renamed_combo() -> &'static str {
    let mut class: WndClassExW = std::mem::zeroed();
    class.cbSize = std::mem::size_of::<WndClassExW>() as u32;
    GetClassInfoExW(std::ptr::null_mut(), wide("COMBOBOX").as_ptr(), &mut class);
    let name = wide(RENAMED);
    class.lpszClassName = name.as_ptr();
    class.hInstance = GetModuleHandleW(std::ptr::null());
    RegisterClassExW(&class);
    RENAMED
}
const RENAMED: &str = "toolkit.box.1";

/// The list of a classic combo box is a window nothing owns. v0.14.0 showed its choices;
/// the window rule had taken them away. Each window has its own, on one thread.
/// Mutations: no `open_list_of` in `belongs` → the choice is gone → red; any list of the
/// thread accepted → the other window's is `asked`'s too → red.
#[test]
fn an_open_drop_down_is_its_window_s_and_no_other_window_s() {
    let Some(_turn) = turn() else { return };
    let scene = built_scene(false, 0, |asked, other| unsafe {
        combo(renamed_combo(), asked, "asked choice", true);
        combo("COMBOBOX", other, "other choice", false);
    });
    let shown = walk(scene.asked, 60).expect("a tree").nodes;
    assert!(names(&shown).contains(&"asked choice"), "{:?}", names(&shown));
    assert!(!names(&shown).iter().any(|name| name.starts_with("other")));

    let lists = of_class(&scene, "ComboLBox");
    let of = |id: u64| lists.iter().filter(|list| win::open_list_of(id, **list)).count();
    assert_eq!((lists.len(), of(scene.asked), of(scene.other)), (2, 1, 1));
    // The focus may be told from the list itself.
    let walked = walk(scene.asked, 60).expect("a tree");
    let at = walked.nodes.iter().position(|node| node.name == "asked choice").expect("it");
    let focused = || Ok(walked.elements[at].clone());
    assert_eq!(key(scene.asked, "enter", &[scene.asked], focused()), Ok(None));
    assert!(left(key(scene.other, "enter", &[scene.other], focused())));
}

/// The autocomplete list belongs to the window whose field has the focus.
/// Mutations: no focus rule → `other` has it too → red; not asked for by `walk` → its
/// entries are missing → red.
#[test]
fn an_autocomplete_list_is_the_window_s_with_the_focus() {
    let Some(_turn) = turn() else { return };
    let scene = built_scene(false, 0, |asked, _| unsafe {
        register(SUGGESTIONS);
        let list = window(SUGGESTIONS, "asked suggestions", WS_POPUPWINDOW, std::ptr::null_mut());
        window("BUTTON", "asked suggestion", WS_CHILD, list);
        // The same, but not the system's list: a floating panel of the app.
        let panel = window(CLASS, "other panel", WS_POPUPWINDOW, std::ptr::null_mut());
        window("BUTTON", "other panel secret", WS_CHILD, panel);
        // This thread's own focus: it never had the person's keyboard.
        SetFocus(asked);
    });
    let lists = of_class(&scene, SUGGESTIONS);
    assert_eq!(lists.len(), 1);
    assert!(win::open_list_of(scene.asked, lists[0]));
    assert!(!win::open_list_of(scene.other, lists[0]));
    assert!(!win::open_list_of(theirs(0).dialog, lists[0]), "another app's");
    let shown = walk(scene.asked, 60).expect("a tree").nodes;
    let want = ["asked", "asked button", "asked suggestions", "asked suggestion"];
    assert_eq!(names(&shown), want, "last, and nothing beside it");
    assert_eq!(names(&walk(scene.other, 60).expect("a tree").nodes), ["other", "other secret"]);
}

/// A menu is owned by the window it was opened from, also in a real app (measured).
#[test]
fn an_open_menu_is_the_window_s_that_opened_it() {
    let Some(_turn) = turn() else { return };
    let scene = built_scene(false, 0, |asked, other| {
        window("#32768", "asked menu", WS_POPUPWINDOW, asked);
        window("#32768", "other menu", WS_POPUPWINDOW, other);
    });
    let menus = of_class(&scene, "#32768");
    let of = |id: u64| menus.iter().filter(|menu| win::belongs(id, **menu)).count();
    assert_eq!((menus.len(), of(scene.asked), of(scene.other)), (2, 1, 1));
}

/// `ctrl+n` and text in one list: the answer names the window to go on in, and says not
/// to send the same again (each time would open one more). Another app's is not named.
/// Mutations: the old wording; a window of any process named → red.
#[test]
fn the_refusal_names_the_window_the_app_opened_and_what_to_do() {
    let Some(_turn) = turn() else { return };
    let scene = built_scene(false, 0, |_, _| {
        listed("other new");
    });
    let new = win::list().into_iter().find(|info| info.title == "other new").expect("it").hwnd;
    let why = key(scene.asked, "x", &[new], nobody()).expect_err("refused");
    assert_eq!(why.matches(&format!("window {new}")).count(), 2, "{why}");
    for part in ["nothing more was sent", "Do not repeat", "look at", "only the rest"] {
        assert!(why.contains(part), "{part}: {why}");
    }
    // In front before it can be seen: waited for, then named.
    let late = key(scene.asked, "x", &[scene.other, new], nobody()).expect_err("refused");
    assert_eq!(late, why);
    assert!(!why.contains("other new"), "no title: it may be a page the person keeps out");
    assert!(left(key(scene.asked, "x", &[theirs(0).dialog], nobody())), "another app's");
    // Every window of the person's that the list shows: compared, never printed.
    let others = win::list().into_iter().filter(|info| info.pid != std::process::id());
    let named = others.filter(|info| win::moved_to(scene.asked, info.hwnd).is_some()).count();
    assert_eq!(named, 0);
}

/// Mutation: an element elsewhere taken for «nothing there» → the click goes out → red.
#[test]
fn a_click_whose_element_is_in_another_window_is_refused() {
    let Some(_turn) = turn() else { return };
    let scene = scene(false);
    let press = press_of_mouse(MouseAction::Click, 0.0, 0.0);
    let at = button(scene.other, "other secret").expect("the button");
    let refused = live_choice(scene.asked, press, Some(&at)).map_err(|failure| failure.code);
    assert_eq!(refused, Err(protocol::COVERED));
}

/// The wait after a Tab follows the same rule. On the real desktop: this test's windows
/// never take the keyboard, so it is elsewhere (only its window handle is read).
#[test]
fn a_tab_is_not_waited_for_in_another_window() {
    let Some(_turn) = turn() else { return };
    let scene = scene(false);
    assert!(focus_watch(scene.asked).map(|_| ()).is_err());
}
