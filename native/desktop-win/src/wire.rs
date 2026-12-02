//! The wire loop and the ops (Windows build only; `main.rs` is the entry).
use std::io::{BufRead, BufReader};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use tentacle_desktop::actions;
use tentacle_desktop::controls;
use tentacle_desktop::fail::{Answer, Failure};
use tentacle_desktop::group::TakeArmed;
use tentacle_desktop::input;
use tentacle_desktop::latch::{ArmRefusal, Armed, Kind};
use tentacle_desktop::probe;
use tentacle_desktop::probe_verdict;
use tentacle_desktop::protocol::{
    self, ArmSpec, Input as WireInput, MouseAction, Parsed, Request,
};
use tentacle_desktop::shot;
use tentacle_desktop::state;
use tentacle_desktop::tray;
use tentacle_desktop::tree;
use tentacle_desktop::win;
use tentacle_desktop::{MAX_LINE_BYTES, PROTOCOL};

pub fn main() {
    if std::env::args().any(|argument| argument == "--version" || argument == "-V") {
        println!(
            "tentacle-desktop {} protocol {}",
            tentacle_desktop::version::CLI_VERSION,
            PROTOCOL
        );
        return;
    }
    win::declare_dpi_aware();
    controls::start();
    state::watchdog_start();
    serve();
}

/// stdin, line by line, until EOF (Design: "EOF → exit 0 promptly").
fn serve() {
    let mut reader = BufReader::new(std::io::stdin());
    loop {
        match read_line(&mut reader) {
            Read::Eof => break,
            Read::TooLong => {
                state::emit(protocol::bad_request_line(&protocol::ParseError {
                id: None,
                    message: format!("a request line is at most {MAX_LINE_BYTES} bytes"),
                }))
            }
            Read::Line(line) => {
                let parsed = match protocol::parse(&line) {
                    Ok(parsed) => parsed,
                    Err(error) => {
                        state::emit(protocol::bad_request_line(&error));
                        continue;
                    }
                };
                // One thread per request: a slow shot never blocks an arm, and a
                // panic inside one op cannot take the wire down.
                IN_FLIGHT.fetch_add(1, Ordering::SeqCst);
                std::thread::spawn(move || {
                    answer(parsed);
                    IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
                });
            }
        }
    }
    // Every reply already being built is waited for, then every queued line:
    // the writer is its own thread, and `exit` would cut its queue off. Bounded,
    // because "EOF → exit 0 promptly" outranks an op (or a pipe) that never
    // comes back.
    let deadline = Instant::now() + Duration::from_millis(2000);
    while IN_FLIGHT.load(Ordering::SeqCst) > 0 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    let left = deadline.saturating_duration_since(Instant::now());
    state::drain(left.max(Duration::from_millis(200)));
    // D6: the icon goes BEFORE the process does. tentacle kills its helper, and
    // a dead icon would sit in the tray until the mouse passes over it.
    tray::close_and_wait(Duration::from_millis(200));
    std::process::exit(0);
}

/// Requests being answered right now, so EOF can drain them instead of cutting
/// a just-read request's reply off (see `serve`).
static IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);

enum Read {
    Eof,
    Line(String),
    TooLong,
}

fn read_line<R: BufRead>(reader: &mut R) -> Read {
    let mut buffer: Vec<u8> = Vec::new();
    loop {
        let (found, taken) = {
            let available = match reader.fill_buf() {
                Ok(available) => available,
                Err(_) => return Read::Eof,
            };
            if available.is_empty() {
                if buffer.is_empty() {
                    return Read::Eof;
                }
                break;
            }
            match available.iter().position(|byte| *byte == b'\n') {
                Some(index) => {
                    buffer.extend_from_slice(&available[..index]);
                    (true, index + 1)
                }
                None => {
                    buffer.extend_from_slice(available);
                    (false, available.len())
                }
            }
        };
        reader.consume(taken);
        if found {
            break;
        }
        if buffer.len() > MAX_LINE_BYTES {
            // Drain to the newline so the next line starts clean, then refuse.
            loop {
                let drained = {
                    let available = match reader.fill_buf() {
                        Ok(available) => available,
                        Err(_) => return Read::TooLong,
                    };
                    if available.is_empty() {
                        return Read::TooLong;
                    }
                    match available.iter().position(|byte| *byte == b'\n') {
                        Some(index) => (true, index + 1),
                        None => (false, available.len()),
                    }
                };
                reader.consume(drained.1);
                if drained.0 {
                    return Read::TooLong;
                }
            }
        }
    }
    if buffer.last() == Some(&b'\r') {
        buffer.pop();
    }
    Read::Line(String::from_utf8_lossy(&buffer).into_owned())
}

fn answer(parsed: Parsed) {
    let id = parsed.id;
    let result: Answer<Value> = run(parsed.request);
    match result {
        Ok(value) => state::emit(protocol::ok_line(id, &value)),
        Err(failure) => state::emit(failure.line(id)),
    }
}

fn run(request: Request) -> Answer<Value> {
    match request {
        Request::Probe { protocol: theirs } => {
            let facts = probe::collect();
            let (state_now, detail) = probe_verdict::verdict(&facts);
            let mut result = json!({
                "protocol": PROTOCOL,
                "os": "win32",
                "state": state_now.code(),
                // D1: the kill switch and the input tap are reported SEPARATELY.
                // On Windows a second helper can keep both its hooks and lose
                // only the hotkey (S0b), and a person reading `desktop status`
                // must see which control is missing.
                "controls": protocol::controls(controls::hotkey_report(), controls::tap_report()),
                // The facts the verdict was made from, for a person asking "why
                // does it say locked?": reports, never decisions (TS strips it).
                "facts": {
                    "sessionId": facts.session_id,
                    "windowStation": facts.window_station,
                    "connectState": facts.connect_state,
                    "locked": facts.locked,
                    "inputDesktop": facts.input_desktop,
                },
            });
            if let Some(detail) = detail {
                result["detail"] = Value::String(detail);
            }
            if theirs != PROTOCOL {
                result["detail"] = Value::String(format!(
                    "this helper speaks protocol {PROTOCOL}, the request asked for {theirs}"
                ));
            }
            Ok(result)
        }
        Request::Windows => {
            probe::readable()?;
            Ok(windows_result())
        }
        Request::Shot { window, max_edge } => {
            probe::readable()?;
            let info = win::info(window)?;
            let taken = shot::capture(window, max_edge)?;
            Ok(json!({
                "window": window.to_string(),
                "app": info.app,
                "data": shot::base64(&taken.png),
                "width": taken.width,
                "height": taken.height,
            }))
        }
        Request::Tree { window, max_nodes } => {
            probe::readable()?;
            let info = win::info(window)?;
            let walked = tree::walk(window, max_nodes)?;
            let nodes: Vec<Value> = walked
                .nodes
                .iter()
                .enumerate()
                .map(|(index, node)| {
                    let mut value = json!({
                        "i": index,
                        "depth": node.depth,
                        "role": node.role,
                        "name": node.name,
                        "enabled": node.enabled,
                        "focused": node.focused,
                    });
                    if let Some(text) = &node.value {
                        value["value"] = Value::String(text.clone());
                    }
                    if let Some(bounds) = node.bounds {
                        value["bounds"] = rect_json(bounds);
                    }
                    if node.password {
                        value["password"] = Value::Bool(true);
                    }
                    value
                })
                .collect();
            Ok(json!({
                "window": window.to_string(),
                "app": info.app,
                "nodes": nodes,
                "truncated": walked.truncated,
            }))
        }
        Request::Arm(spec) => arm(spec),
        Request::Disarm { token } => {
            state::with_latch(|latch| latch.disarm(&token));
            Ok(json!({}))
        }
        Request::Input { token, window, expect, input: wire_input } => state::acting(|| {
            let armed = state::take(&token, Some(window))?;
            probe::guard()?;
            let info = target(&armed, window)?;
            match wire_input {
                WireInput::Type { text } => {
                    actions::integrity_check(window)?;
                    actions::expect_matches(window, expect)?;
                    require_keyboard(window, &info)?;
                    if tree::focused_is_password() {
                        return Err(Failure::new(
                            protocol::PASSWORD_FIELD,
                            "the focused field is a password field: tentacle never types there",
                        ));
                    }
                    input::type_text(&text)?;
                }
                WireInput::Keys { chords } => {
                    actions::integrity_check(window)?;
                    actions::expect_matches(window, expect)?;
                    require_keyboard(window, &info)?;
                    input::keys(&chords)?;
                }
                WireInput::Mouse { action, x, y, to, delta } => {
                    actions::integrity_check(window)?;
                    actions::expect_matches(window, expect)?;
                    if action != MouseAction::Scroll || delta.is_none() {
                        actions::hit_test(window, x, y)?;
                    }
                    input::mouse(action, x, y, to, delta)?;
                }
            }
            Ok(json!({}))
        }),
        Request::Focus { token, window, expect } => state::acting(|| {
            let armed = state::take(&token, Some(window))?;
            probe::guard()?;
            target(&armed, window)?;
            actions::expect_matches(window, expect)?;
            actions::focus(window)?;
            Ok(json!({}))
        }),
        Request::Close { token, window } => state::acting(|| {
            let armed = state::take(&token, Some(window))?;
            probe::guard()?;
            target(&armed, window)?;
            actions::close(window)?;
            Ok(json!({}))
        }),
        Request::Launch { token, app, args } => state::acting(|| {
            state::take(&token, None)?;
            probe::guard()?;
            actions::launch(&app, &args)?;
            Ok(json!({}))
        }),
        Request::ClipboardRead { token } => state::acting(|| {
            state::take(&token, None)?;
            probe::guard()?;
            let text = actions::clipboard_read()?;
            Ok(json!({ "text": text }))
        }),
        Request::ClipboardWrite { token, text } => state::acting(|| {
            state::take(&token, None)?;
            probe::guard()?;
            actions::clipboard_write(&text)?;
            Ok(json!({}))
        }),
    }
}

fn arm(spec: ArmSpec) -> Answer<Value> {
    // OD4: the window must be this process's, right now.
    if let Some(window) = spec.window {
        probe::readable()?;
        if !win::still_ours(window, spec.pid) {
            return Err(Failure::new(protocol::NO_SUCH_WINDOW, "that window is gone"));
        }
    }
    let pid = match (spec.pid, spec.window) {
        (Some(pid), _) => Some(pid),
        (None, Some(window)) => Some(win::pid_of(window)),
        (None, None) => None,
    };
    let now = state::now_ms();
    let armed = Armed {
        token: spec.token,
        window: spec.window,
        pid,
        app: spec.app,
        title: spec.title,
        session: spec.session,
        kind: if spec.lease { Kind::Lease } else { Kind::Once },
        armed_at_ms: now,
        expires_at_ms: now.saturating_add(spec.expires_in_ms),
    };
    let controls_live = probe::controls_live();
    // D2: `armed` is taken ONCE and never waited for — on Windows only the armed
    // helper hears the hotkey, so a waiting helper would take control the moment
    // the person pressed stop. A look at a free lock creates nothing, so helpers
    // looking do not block an arm.
    let ticket = state::begin_in_flight();
    let refused = match state::group_take_armed() {
        Ok(TakeArmed::Acquired) => None,
        Ok(TakeArmed::Busy) => Some(Failure::new(
            protocol::BUSY,
            "another tentacle session is driving the desktop right now",
        )),
        // Fail closed: a lock that cannot be used refuses the arm (a lock error
        // on macOS would have been `not_armed`; on Windows it is `stopped`).
        Err(_) => Some(Failure::new(
            protocol::STOPPED,
            "the desktop lock could not be taken: nothing may be armed",
        )),
    };
    if let Some(failure) = refused {
        state::end_in_flight();
        return Err(failure);
    }
    // D4: the pump registers the hotkey and shows the icon, then answers.
    if !controls::request_arm() {
        state::end_in_flight();
        return Err(Failure::new(
            protocol::STOPPED,
            "the kill switch could not be registered: nothing may be armed",
        ));
    }
    let stored = state::with_latch(|latch| latch.arm(armed, controls_live, now, Some(ticket)));
    // The arm is over: a refused one leaves the latch idle, and THAT is what asks
    // the pump to free `armed` and give the keys back (D4).
    state::end_in_flight();
    match stored {
        Ok(()) => Ok(json!({})),
        Err(ArmRefusal::Busy) => Err(Failure::new(
            protocol::BUSY,
            "another tentacle session is driving the desktop right now",
        )),
        Err(ArmRefusal::ControlsLost) => Err(Failure::new(
            protocol::STOPPED,
            "the helper has no kill switch or input tap: nothing may be armed",
        )),
        Err(ArmRefusal::Stopped) => Err(Failure::new(protocol::NOT_ARMED, "stopped while arming")),
        Err(ArmRefusal::NoExpiry) => Err(Failure::new(
            protocol::BAD_REQUEST,
            "`expiresInMs` must be positive: a token nobody can time out is never armed",
        )),
    }
}

/// OD4's second half, on every acting op: the HWND is still the same process's.
fn target(armed: &Armed, window: u64) -> Answer<win::Info> {
    if !win::still_ours(window, armed.pid) {
        state::stop_all(protocol::STOP_WINDOW_CLOSED);
        return Err(Failure::new(
            protocol::NO_SUCH_WINDOW,
            "that window was closed or replaced since the token was armed",
        ));
    }
    win::info(window)
}

/// Typing and keys land in whatever holds the keyboard: refuse unless that is
/// the armed window (a person's own window must never receive a lease's text).
fn require_keyboard(window: u64, info: &win::Info) -> Answer<()> {
    if win::has_keyboard(window) {
        return Ok(());
    }
    Err(Failure::new(
        protocol::COVERED,
        format!(
            "{} does not have the keyboard: bring it forward first (desktop_focus)",
            if info.app.is_empty() { "that window" } else { info.app.as_str() }
        ),
    ))
}

fn rect_json(rect: protocol::Rect) -> Value {
    json!({ "x": rect.x, "y": rect.y, "w": rect.w, "h": rect.h })
}

fn windows_result() -> Value {
    let listed: Vec<Value> = win::list()
        .iter()
        .map(|info| {
            let mut value = json!({
                "id": info.hwnd.to_string(),
                "app": info.app,
                "title": info.title,
                "bounds": rect_json(info.bounds),
                "focused": info.focused,
                "minimized": info.minimized,
            });
            if let Some(display) = &info.display {
                value["display"] = Value::String(display.clone());
            }
            value
        })
        .collect();
    let displays: Vec<Value> = win::displays()
        .iter()
        .map(|display| {
            json!({
                "id": display.id,
                "bounds": rect_json(display.bounds),
                "scale": display.scale,
            })
        })
        .collect();
    json!({ "windows": listed, "displays": displays })
}
