//! docs/fix/desktop-win-window-scope.md: a window's tree is that window, on REAL
//! windows. They are this test's own, off every screen, and gone when it ends.
#![cfg(windows)]
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex, MutexGuard};

use tentacle_desktop::probe;
use tentacle_desktop::protocol::{self, NodeRef};
use tentacle_desktop::sys::*;
use tentacle_desktop::tree::{node_element, walk, Node};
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
    thread: u32,
}

impl Drop for Scene {
    fn drop(&mut self) {
        const WM_QUIT: u32 = 0x12;
        unsafe { PostThreadMessageW(self.thread, WM_QUIT, 0, 0) };
    }
}

fn scene(dialog: bool) -> Scene {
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
        let asked = window(name, "asked", WS_POPUPWINDOW, std::ptr::null_mut());
        window("BUTTON", "asked button", WS_CHILD, asked);
        let other = window(name, "other", WS_POPUPWINDOW, std::ptr::null_mut());
        window("BUTTON", "other secret", WS_CHILD, other);
        if dialog {
            let owned = window(name, "its dialog", WS_POPUPWINDOW, asked);
            window("BUTTON", "its dialog button", WS_CHILD, owned);
        }
        assert_ne!(SetWindowPos(other, asked, 0, 0, 0, 0, KEEP_PLACE), 0);
        tell.send(Scene {
            asked: asked as usize as u64,
            other: other as usize as u64,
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

/// The other half of the test below: run by it, in a process of its own.
#[test]
fn the_other_process() {
    let Ok(owner) = std::env::var("LIVE_TREE_OWNER") else { return };
    let owner: usize = owner.parse().expect("a window id");
    let owned = window("STATIC", "their window", WS_POPUPWINDOW, owner as Hwnd);
    window("BUTTON", "their secret", WS_CHILD, owned);
    println!("UP");
    let mut message: Msg = unsafe { std::mem::zeroed() };
    while unsafe { GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) } > 0 {
        unsafe { DispatchMessageW(&message) };
    }
}

/// Ownership crosses processes, and UI Automation shows such a window inside its
/// owner: it is another app's, whose own name the never-capture list knows.
/// Mutation: no pid check in `win::within` → red.
#[test]
fn a_window_of_another_process_is_left_out_even_when_owned() {
    let Some(_turn) = turn() else { return };
    let scene = scene(false);
    let mut theirs = Command::new(std::env::current_exe().expect("this binary"))
        .args(["--exact", "the_other_process", "--nocapture"])
        .env("LIVE_TREE_OWNER", scene.asked.to_string())
        .stdout(Stdio::piped())
        .spawn()
        .expect("the other process");
    let lines = BufReader::new(theirs.stdout.take().expect("its output")).lines();
    let up = lines.map_while(Result::ok).any(|line| line.contains("UP"));
    let walked = walk(scene.asked, 2 * OURS);
    theirs.kill().ok();
    theirs.wait().ok();
    assert!(up, "the other window is up");
    assert_eq!(names(&walked.expect("a tree").nodes), ["asked", "asked button"]);
}
