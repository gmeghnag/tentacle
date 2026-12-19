//! docs/fix/desktop-win-store-apps.md, live: what the helper says about REAL Store apps.
//! Every test is `#[ignore]` (it opens apps; CI has none): run them with
//! `cargo test --test live_store -- --ignored --test-threads=1` on a signed-in desktop.
//!
//! They open only Calculator, Clock and Paint, and stop when one of them is already open
//! (it is somebody's). What they open is closed at the end, also when a test fails. No
//! window's title is ever printed.
#![cfg(windows)]
use std::process::Command;
use std::time::{Duration, Instant};

use tentacle_desktop::sys::*;
use tentacle_desktop::win;

const CALCULATOR: &str = "Microsoft.WindowsCalculator_";
const CLOCK: &str = "Microsoft.WindowsAlarms_";
const PAINT: &str = "Microsoft.Paint_";
const SW_MINIMIZE: i32 = 6;

fn id_of(info: &win::Info) -> String {
    info.identity["id"].as_str().unwrap_or("").to_string()
}

/// The windows of the app with this package prefix that are on the list now.
fn of(prefix: &str) -> Vec<win::Info> {
    win::list().into_iter().filter(|info| id_of(info).starts_with(prefix)).collect()
}

/// Some app's windows are open already: not ours to touch.
fn assert_not_open(prefix: &str) {
    assert!(of(prefix).is_empty(), "{prefix} is already open: close it and run this again");
}

/// Closes what the test opened, on every way out.
struct Opened(Vec<u64>);

impl Drop for Opened {
    fn drop(&mut self) {
        for id in &self.0 {
            unsafe { PostMessageW(win::hwnd_of(*id), WM_CLOSE, 0, 0) };
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while self.0.iter().any(|id| unsafe { IsWindow(win::hwnd_of(*id)) } != 0)
            && Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

/// Starts an app by its protocol or file and waits for a NEW window of it on the list.
fn open(start: &[&str], prefix: &str, opened: &mut Opened) -> win::Info {
    let before: Vec<u64> = of(prefix).iter().map(|info| info.hwnd).collect();
    Command::new("cmd").arg("/c").arg("start").arg("").args(start).spawn().expect("start");
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(found) = of(prefix).into_iter().find(|info| !before.contains(&info.hwnd)) {
            opened.0.push(found.hwnd);
            return found;
        }
        assert!(Instant::now() < deadline, "{prefix}: no window appeared");
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
#[ignore = "opens Calculator"]
fn a_frame_is_one_identity_open_minimized_and_restored() {
    assert_not_open(CALCULATOR);
    let mut opened = Opened(vec![]);
    let calc = open(&["calculator:"], CALCULATOR, &mut opened);
    assert!(calc.frame);
    assert_ne!(calc.app, "ApplicationFrameHost");
    assert!(!calc.app.is_empty());
    assert_eq!(calc.identity["names"], serde_json::json!(["ApplicationFrameHost"]));
    let open_now = (calc.app.clone(), calc.identity.clone());
    // Minimized: the child window leaves, the AUMID stays.
    unsafe { ShowWindow(win::hwnd_of(calc.hwnd), SW_MINIMIZE) };
    for _ in 0..3 {
        std::thread::sleep(Duration::from_millis(400));
        let now = win::info(calc.hwnd).expect("info");
        assert!(now.minimized);
        assert_eq!((now.app.clone(), now.identity.clone()), open_now, "minimized");
    }
    unsafe { ShowWindow(win::hwnd_of(calc.hwnd), SW_RESTORE) };
    for _ in 0..3 {
        std::thread::sleep(Duration::from_millis(400));
        let now = win::info(calc.hwnd).expect("info");
        assert_eq!((now.app.clone(), now.identity.clone()), open_now, "restored");
    }
}

#[test]
#[ignore = "opens Calculator twice and Clock"]
fn same_app_tells_two_store_apps_apart_and_two_windows_of_one_together() {
    assert_not_open(CALCULATOR);
    assert_not_open(CLOCK);
    let mut opened = Opened(vec![]);
    let one = open(&["calculator:"], CALCULATOR, &mut opened);
    let clock = open(&["ms-clock:"], CLOCK, &mut opened);
    let two = open(&["calculator:"], CALCULATOR, &mut opened);
    assert_eq!(one.pid, clock.pid, "the frames of two apps are one process");
    assert_ne!(one.app, clock.app);
    assert!(!win::same_app(one.hwnd, clock.hwnd), "Calculator and Clock are two apps");
    assert!(!win::same_app(clock.hwnd, one.hwnd));
    assert_eq!(one.app, two.app);
    assert_eq!(one.identity, two.identity);
    assert!(win::same_app(one.hwnd, two.hwnd), "two Calculators are one app");
}

#[test]
#[ignore = "opens Paint"]
fn a_store_app_with_its_own_process_keeps_its_file_and_gains_its_id() {
    assert_not_open(PAINT);
    let mut opened = Opened(vec![]);
    let paint = open(&["mspaint.exe"], PAINT, &mut opened);
    assert!(!paint.frame);
    assert_eq!(paint.identity["file"], serde_json::json!(paint.app));
    assert!(id_of(&paint).starts_with(PAINT));
    let names = paint.identity["names"].as_array().cloned().unwrap_or_default();
    assert!(!names.is_empty(), "the shown name of the app");
    assert!(paint.identity["path"].is_string());
}

/// Makes `owned` a window owned by `owner`, as a dialog is (the system's own link).
fn own(owned: u64, owner: u64) {
    unsafe { SetWindowLongPtrW(win::hwnd_of(owned), GWLP_HWNDPARENT, owner as isize) };
}

#[test]
#[ignore = "opens Calculator and Clock"]
fn a_frame_owned_by_another_apps_frame_is_not_part_of_its_window() {
    assert_not_open(CALCULATOR);
    assert_not_open(CLOCK);
    let mut opened = Opened(vec![]);
    let calc = open(&["calculator:"], CALCULATOR, &mut opened);
    let clock = open(&["ms-clock:"], CLOCK, &mut opened);
    let alone = tentacle_desktop::tree::walk(calc.hwnd, 500).expect("tree").nodes.len();
    own(clock.hwnd, calc.hwnd);
    assert_eq!(calc.pid, clock.pid, "one process: the old rule cannot tell them apart");
    assert!(!win::within(calc.hwnd, clock.hwnd), "within: Clock is not Calculator's");
    assert!(!win::belongs(calc.hwnd, clock.hwnd), "belongs: neither");
    let owned = tentacle_desktop::tree::walk(calc.hwnd, 500).expect("tree").nodes.len();
    assert_eq!(owned, alone, "the tree of Calculator holds nothing of Clock");
}

#[test]
#[ignore = "opens Calculator twice"]
fn a_frame_owned_by_a_frame_of_the_same_app_is_part_of_its_window() {
    assert_not_open(CALCULATOR);
    let mut opened = Opened(vec![]);
    let one = open(&["calculator:"], CALCULATOR, &mut opened);
    let two = open(&["calculator:"], CALCULATOR, &mut opened);
    own(two.hwnd, one.hwnd);
    assert!(win::within(one.hwnd, two.hwnd), "the same app's window it owns is its own");
}
