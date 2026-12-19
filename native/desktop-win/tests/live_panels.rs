//! docs/fix/desktop-win-store-apps.md, point C, MEASURED: how long a Store app's frame is
//! refused while an ordinary panel (a file picker, a sign-in) is up in it. A probe, not a
//! check: it prints a timeline and asserts nothing about the rule. Every test is `#[ignore]`;
//! it opens only the app named by `PANEL_START` / `PANEL_PREFIX`, drives it with the
//! UI Automation script `PANEL_SCRIPT`, and closes what it opened. No title is printed.
//!
//! `PANEL_START=ms-settings:personalization-background PANEL_PREFIX=windows.immersivecontrolpanel_
//!  PANEL_SCRIPT=<path to uia.ps1> PANEL_INVOKE='Sfoglia'`
#![cfg(windows)]
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tentacle_desktop::sys::*;
use tentacle_desktop::win;

fn id_of(info: &win::Info) -> String {
    info.identity["id"].as_str().unwrap_or("").to_string()
}

fn of(prefix: &str) -> Vec<win::Info> {
    win::list().into_iter().filter(|info| id_of(info).starts_with(prefix)).collect()
}

fn env(key: &str) -> String {
    std::env::var(key).unwrap_or_default()
}

fn run_script(hwnd: u64, mode: &str, pattern: &str) -> String {
    let out = Command::new("powershell")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", &env("PANEL_SCRIPT")])
        .args(["-Hwnd", &hwnd.to_string(), "-Mode", mode, "-Pattern", pattern])
        .output()
        .expect("powershell");
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

#[test]
#[ignore = "opens one Store app named by the environment"]
fn a_panel_in_a_store_frame_how_long_is_it_refused() {
    let (start, prefix) = (env("PANEL_START"), env("PANEL_PREFIX"));
    assert!(!start.is_empty() && !prefix.is_empty(), "set PANEL_START and PANEL_PREFIX");
    assert!(of(&prefix).is_empty(), "{prefix} is already open: not ours to touch");
    Command::new("cmd").args(["/c", "start", "", &start]).spawn().expect("start");
    let deadline = Instant::now() + Duration::from_secs(25);
    let frame = loop {
        if let Some(found) = of(&prefix).into_iter().next() {
            break found.hwnd;
        }
        assert!(Instant::now() < deadline, "no window appeared");
        std::thread::sleep(Duration::from_millis(100));
    };
    std::thread::sleep(Duration::from_secs(3));
    let baseline: Vec<u64> = win::list().iter().map(|info| info.hwnd).collect();
    let stop = Arc::new(AtomicBool::new(false));
    let log: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
    let t0 = Instant::now();
    let sampler = {
        let (stop, log, baseline) = (stop.clone(), log.clone(), baseline.clone());
        std::thread::spawn(move || {
            let mut last = String::new();
            while !stop.load(Ordering::SeqCst) {
                let state = match win::info(frame) {
                    Ok(info) => {
                        let refused = info.identity.as_object().is_none_or(|map| map.is_empty());
                        let extra: Vec<String> = win::list()
                            .into_iter()
                            .filter(|w| !baseline.contains(&w.hwnd))
                            .map(|w| format!("{}({})", w.app, if win::owner_of(w.hwnd) == Some(frame) { "owned" } else { "own" }))
                            .collect();
                        format!(
                            "{} · other top-level: [{}]",
                            if refused { "REFUSED" } else { "identified" },
                            extra.join(", ")
                        )
                    }
                    Err(_) => "gone".to_string(),
                };
                if state != last {
                    log.lock().unwrap().push(format!("{:>6} ms  {state}", t0.elapsed().as_millis()));
                    last = state;
                }
                std::thread::sleep(Duration::from_millis(40));
            }
        })
    };
    let pattern = env("PANEL_INVOKE");
    if env("PANEL_LIST") == "1" {
        println!("{}", run_script(frame, "list", &env("PANEL_LISTPAT")));
    }
    let mut invoked = String::new();
    if !pattern.is_empty() {
        invoked = run_script(frame, "invoke", &pattern);
        println!("script: {}", invoked.split(':').next().unwrap_or(""));
    }
    let hold: u64 = env("PANEL_HOLD_MS").parse().unwrap_or(6000);
    std::thread::sleep(Duration::from_millis(hold));
    // Close only what the frame owns and was not there before; the frame itself ends it all.
    for w in win::list()
        .into_iter()
        .filter(|w| !baseline.contains(&w.hwnd) && win::owner_of(w.hwnd) == Some(frame))
    {
        unsafe { PostMessageW(win::hwnd_of(w.hwnd), WM_CLOSE, 0, 0) };
    }
    std::thread::sleep(Duration::from_millis(1500));
    stop.store(true, Ordering::SeqCst);
    sampler.join().ok();
    unsafe { PostMessageW(win::hwnd_of(frame), WM_CLOSE, 0, 0) };
    std::thread::sleep(Duration::from_millis(1500));
    println!("--- timeline (invoked: {})", !invoked.is_empty() && invoked != "not found");
    for line in log.lock().unwrap().iter() {
        println!("{line}");
    }
}
