//! docs/fix/desktop-win-window-scope.md: a window's tree is that window, on REAL
//! windows. They are this test's own, off every screen, and gone when it ends.
#![cfg(windows)]
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex, MutexGuard};

use tentacle_desktop::dialog::{press_of_chord, press_of_mouse, Choice};
use tentacle_desktop::probe;
use tentacle_desktop::protocol::{self, MouseAction, NodeRef};
use tentacle_desktop::sys::*;
use tentacle_desktop::tree::{focus_watch, keyboard_scope, live_choice, node_element, walk, Node};
use tentacle_desktop::win;

/// UI Automation does not walk into a hidden window.
const WS_VISIBLE: u32 = 0x1000_0000;
/// `SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE`.
const KEEP_PLACE: u32 = 0x13;

#[link(name = "user32")]
extern "system" {
    fn SetWindowPos(hwnd: Hwnd, after: Hwnd, x: i32, y: i32, w: i32, h: i32, flags: u32) -> Bool;
}

unsafe extern "system" fn plain(hwnd: Hwnd, message: u32, w: usize, l: isize) -> isize {
    DefWindowProcW(hwnd, message, w, l)
}

fn window(class: &str, title: &str, style: u32, parent: Hwnd) -> Hwnd {
    // A child's place is inside its parent.
    let at = if style & WS_CHILD != 0 { 0 } else { -5000 };
    let made = unsafe {
        CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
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
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || unsafe {
        let name = "tentacle-live-tree";
        let wide_name = wide(name);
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
        });
        let asked = window(name, "asked", WS_POPUPWINDOW, owner as Hwnd);
        window("BUTTON", "asked button", WS_CHILD, asked);
        let other = window(name, "other", WS_POPUPWINDOW, std::ptr::null_mut());
        window("BUTTON", "other secret", WS_CHILD, other);
        let mut its_dialog = std::ptr::null_mut();
        if dialog {
            let owned = window("#32770", "its dialog", WS_POPUPWINDOW, asked);
            window("BUTTON", "its dialog button", WS_CHILD, owned);
            its_dialog = owned;
        }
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

/// Where keys go, decided on this test's own windows: `front` is the one in front.
/// Mutation: any window accepted → red.
#[test]
fn keys_are_checked_against_the_asked_window_or_one_of_its_app() {
    let Some(_turn) = turn() else { return };
    let scene = scene(true);
    let theirs = theirs(0);
    let scope = |front| keyboard_scope(scene.asked, front).map_err(|failure| failure.message);
    assert_eq!(scope(scene.asked), Ok(scene.asked));
    assert_eq!(scope(scene.dialog), Ok(scene.asked), "its own dialog");
    assert_eq!(scope(scene.other), Ok(scene.other), "read on its own, never as `asked`");
    for front in [theirs.dialog, 0] {
        assert!(scope(front).is_err_and(|why| why.contains("took the keyboard")));
    }
}

/// This test's windows never take the keyboard, so another app has it (or nobody):
/// nothing of that app is read, and no key goes there.
#[test]
fn a_key_is_refused_while_another_app_has_the_keyboard() {
    let Some(_turn) = turn() else { return };
    let scene = scene(false);
    for chord in ["space", "enter", "x", "alt+x"] {
        let refused = live_choice(scene.asked, press_of_chord(chord), None);
        assert!(refused.is_err_and(|why| why.message.contains("took the keyboard")), "{chord}");
    }
    let refused = focus_watch(scene.asked).map(|_| ());
    assert!(refused.is_err_and(|why| why.message.contains("took the keyboard")));
}
