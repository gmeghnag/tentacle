//! The wire loop and the ops (Windows build only; `main.rs` is the entry).
use std::io::{BufRead, BufReader};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use tentacle_desktop::actions;
use tentacle_desktop::controls;
use tentacle_desktop::dialog::{allowed, press_of_chord, press_of_mouse, press_of_text};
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
use tentacle_desktop::store;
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
            unchanged(&info, &win::info(window)?)?;
            Ok(json!({
                "window": window.to_string(),
                "identity": info.identity,
                "app": info.app,
                "data": shot::base64(&taken.png),
                "width": taken.width,
                "height": taken.height,
            }))
        }
        Request::Page { window } => {
            probe::readable()?;
            let info = win::info(window)?;
            let shown = tree::shown(window)?;
            Ok(json!({
                "window": window.to_string(),
                "app": info.app,
                "title": info.title,
                "pages": shown.pages,
                "panel": shown.panel,
            }))
        }
        Request::Tree { window, max_nodes } => {
            probe::readable()?;
            let info = win::info(window)?;
            let walked = tree::walk(window, max_nodes)?;
            unchanged(&info, &win::info(window)?)?;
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
                    if let Some(selected) = node.selected {
                        value["selected"] = Value::Bool(selected);
                    }
                    value
                })
                .collect();
            Ok(json!({
                "window": window.to_string(),
                "identity": info.identity,
                "app": info.app,
                "pid": win::pid_of(window),
                "nodes": nodes,
                "truncated": walked.truncated,
            }))
        }
        Request::Resolve { app } => Ok(protocol::resolved(&app)),
        Request::Arm(spec) => arm(spec),
        Request::Disarm { token } => {
            state::with_latch(|latch| latch.disarm(&token));
            Ok(json!({}))
        }
        Request::Input {
            token,
            window,
            expect,
            input: wire_input,
            node,
            choice,
        } => state::acting(|| {
            // fix/desktop-sheet-dialog D3: a dialog button the request did not name
            // is refused right before each press or post below.
            let named = choice.as_ref();
            let armed = state::take(&token, Some(window))?;
            probe::guard()?;
            let info = target(&armed, window)?;
            actions::integrity_check(window)?;
            actions::expect_matches(window, expect)?;
            // fix/desktop-background-windows D2: a node's BACKGROUND path — no
            // pointer, no focus change. A fill has no fallback (OD2); a click
            // the node cannot take falls through to the front path below.
            if let Some(node) = node.as_ref() {
                // feat/desktop-target-recheck D3: EVERY node-addressed input
                // re-reads its node first, before anything is raised or posted.
                let (element, found) = tree::node_element(window, node)?;
                match &wire_input {
                    WireInput::Type { text } => {
                        if found.password {
                            return Err(Failure::new(
                                protocol::PASSWORD_FIELD,
                                "that node is a password field: tentacle never types there",
                            ));
                        }
                        // Setting a value presses nothing: a named button is a mistake.
                        tree::require_choice(window, None, None, named)?;
                        still_armed(&token, window, &armed)?;
                        if !tree::set_value(&element, text) {
                            return Err(Failure::new(
                                protocol::NOT_SETTABLE,
                                "that field takes no value through UI Automation",
                            ));
                        }
                        return Ok(json!({
                            "window": window.to_string(),
                            "app": info.app,
                            "path": "background",
                        }));
                    }
                    WireInput::Mouse { action: MouseAction::Click, x, y, .. } => {
                        let press = press_of_mouse(MouseAction::Click, *x, *y);
                        tree::require_choice(window, press, Some(&element), named)?;
                        still_armed(&token, window, &armed)?;
                        if tree::press(&element) {
                            return Ok(json!({
                                "window": window.to_string(),
                                "app": info.app,
                                "path": "background",
                            }));
                        }
                    }
                    _ => {}
                }
            }
            // The front path (D1): the re-checks above ran first — nothing is
            // raised for an op they refuse — then the helper brings the window
            // forward itself (never a stop), then the hit test / password
            // gate, then post.
            let raised = ensure_keyboard(window, &info)?;
            match wire_input {
                WireInput::Type { text } => {
                    if tree::focused_is_password() {
                        return Err(Failure::new(
                            protocol::PASSWORD_FIELD,
                            "the focused field is a password field: tentacle never types there",
                        ));
                    }
                    let press = Some(press_of_text(&text));
                    let checked = tree::keyboard_check(&tree::Desktop, window, press)?;
                    if !allowed(checked.choice.as_ref(), named) {
                        return Err(Failure::dialog_choice(checked.choice, None));
                    }
                    input::type_text(&text, checked.front, &mut input::Real)?;
                }
                WireInput::Keys { chords } => {
                    input::keys(
                        &chords,
                        named,
                        |chord| {
                            tree::keyboard_check(&tree::Desktop, window, press_of_chord(chord))
                        },
                        || tree::focus_watch(window),
                        || still_armed(&token, window, &armed),
                        &mut input::Real,
                    )?;
                }
                WireInput::Mouse { action, x, y, to, delta } => {
                    tree::require_choice(window, press_of_mouse(action, x, y), None, named)?;
                    // Last, so nothing read before it can be out of date.
                    if action != MouseAction::Scroll || delta.is_none() {
                        actions::hit_test(window, x, y)?;
                    }
                    input::mouse(action, x, y, to, delta)?;
                }
            }
            // `path` only when it says something: the helper raised the window.
            Ok(if raised {
                json!({ "window": window.to_string(), "app": info.app, "path": "front" })
            } else {
                json!({ "window": window.to_string(), "app": info.app })
            })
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
            let pid = actions::launch(&app, &args)?;
            // D6: the RUNNING app's name (its windows are listed under it).
            let (name, identity) = store::who_runs(pid);
            Ok(if name.is_empty() {
                json!({ "app": app, "pid": pid, "identity": identity })
            } else {
                json!({ "app": app, "pid": pid, "name": name, "identity": identity })
            })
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
    arm_with(spec, probe::controls_live)
}

/// `arm`, with the controls read as a parameter: a test can then act at the
/// EXACT moment of the read (a missing input hook, a stop landing). Production
/// always passes the real check, and there is no switch that can fake one.
fn arm_with(spec: ArmSpec, controls_live: impl FnOnce() -> bool) -> Answer<Value> {
    // OD4: the window must be this process's, right now.
    if let Some(window) = spec.window {
        probe::readable()?;
        if !win::still_ours(window, spec.pid) {
            return Err(Failure::new(protocol::NO_SUCH_WINDOW, "that window is gone"));
        }
        // A frame's process is every Store app's: the name the token was granted for must be
        // the app the frame shows now (D7).
        if !is_the_app(window, &spec.app) {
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
    // The read belongs HERE, not at the top: at rest the hotkey is NOT
    // registered (`controls.rs:174` gives it back), so only now does
    // `controls_live()` say anything about this arm. Reading it first refused
    // every arm on Windows.
    //
    // Outside `with_latch` on purpose: a test's closure takes that lock itself.
    let controls_live = controls_live();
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
/// A gone window is `no_such_window` and stops NOTHING
/// (fix/desktop-background-windows D3): the destroy hook ends the armed lease.
fn target(armed: &Armed, window: u64) -> Answer<win::Info> {
    if !win::still_ours(window, armed.pid) {
        return Err(Failure::new(
            protocol::NO_SUCH_WINDOW,
            "that window was closed or replaced since the token was armed",
        ));
    }
    let info = win::info(window)?;
    if info.frame && !same_name(&info.app, &armed.app) {
        return Err(Failure::new(
            protocol::NO_SUCH_WINDOW,
            "that window was closed or replaced since the token was armed",
        ));
    }
    Ok(info)
}

/// Names compare without case: a person's entry and Windows' spelling.
fn same_name(one: &str, other: &str) -> bool {
    one.trim().to_lowercase() == other.trim().to_lowercase()
}

/// `true` unless `window` is a Store app's frame that now shows another app than `app`.
/// An ordinary window is the process's: `still_ours` has said it.
fn is_the_app(window: u64, app: &str) -> bool {
    match win::info(window) {
        Ok(info) => !info.frame || same_name(&info.app, app),
        Err(_) => true,
    }
}

/// Input lands in whatever holds the keyboard, so the armed window must hold it
/// (a person's own window must never receive a lease's text). D1: when it does
/// not, the helper brings it forward ITSELF (`actions::focus`, which verifies)
/// — never a stop; a refusal is `not_focused`. `true`: it had to raise it.
fn ensure_keyboard(window: u64, info: &win::Info) -> Answer<bool> {
    if win::has_keyboard(window) {
        return Ok(false);
    }
    if actions::focus(window).is_ok() && win::has_keyboard(window) {
        return Ok(true);
    }
    Err(Failure::new(
        protocol::NOT_FOCUSED,
        format!(
            "could not bring {} to the front",
            if info.app.is_empty() { "that window" } else { info.app.as_str() }
        ),
    ))
}

/// D2: right before a background action, a LEASE token must still be armed (a
/// person's key or click since the request began cleared it). A one-shot was
/// consumed by its `take` — exactly as the front path, which posts on it.
fn still_armed(token: &str, window: u64, armed: &Armed) -> Answer<()> {
    if armed.kind == Kind::Once {
        return Ok(());
    }
    state::take(token, Some(window)).map(|_| ())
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
                "identity": info.identity,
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

/// A reply carries the identity read BEFORE the picture or the tree; a frame's can change
/// while the window lives (another app's panel opens in it), so it is read again after, and
/// a reading that spans a change is not returned. What changes AFTER the second read is not
/// seen: the same limit as any check made before an act.
fn unchanged(before: &win::Info, after: &win::Info) -> Answer<()> {
    if before.app == after.app && before.identity == after.identity {
        return Ok(());
    }
    Err(Failure::new(
        protocol::NO_SUCH_WINDOW,
        "that window changed while it was read: look again",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Mutex, MutexGuard, OnceLock};
    use std::time::{Duration, Instant};

    fn seen(app: &str, identity: serde_json::Value) -> win::Info {
        win::Info {
            hwnd: 1,
            pid: 1,
            app: app.to_string(),
            identity,
            frame: true,
            title: String::new(),
            bounds: protocol::Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 },
            focused: false,
            minimized: false,
            display: None,
        }
    }

    #[test]
    fn a_reading_that_spans_a_change_of_identity_is_not_returned() {
        let calc = seen("Calcolatrice", json!({ "id": "A_x!App" }));
        assert!(unchanged(&calc, &calc.clone()).is_ok());
        let panel = seen("ApplicationFrameHost", json!({}));
        assert!(unchanged(&calc, &panel).is_err(), "a panel opened in the frame");
        let other = seen("Orologio", json!({ "id": "B_x!App" }));
        assert!(unchanged(&calc, &other).is_err(), "the frame now shows another app");
        let renamed = seen("Calcolatrice", json!({ "id": "A_x!App", "file": "f" }));
        assert!(unchanged(&calc, &renamed).is_err());
    }

    /// The latch, the group and the controls are ONE set of globals: the tests
    /// below share the process, so they take turns.
    static SERIAL: Mutex<()> = Mutex::new(());

    fn serial() -> MutexGuard<'static, ()> {
        match SERIAL.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// The REAL pump thread, started once for the whole test binary: an arm is
    /// answered by the pump's message loop (D4), so without it nothing can arm.
    /// `false` = this runner has no desktop controls at all (decision 4: only a
    /// CI runner is allowed to go on without them).
    fn controls_up() -> bool {
        static UP: OnceLock<bool> = OnceLock::new();
        *UP.get_or_init(|| {
            controls::start();
            let live = || controls::hotkey_report() && controls::tap_report();
            let deadline = Instant::now() + Duration::from_secs(5);
            while !live() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(20));
            }
            if live() {
                return true;
            }
            if std::env::var("CI").is_ok() {
                eprintln!("SKIPPED: no desktop controls");
                return false;
            }
            panic!("the desktop controls never came up: run this on a signed-in desktop");
        })
    }

    /// «At rest»: no hotkey registered and nobody holds the desktop lock. The
    /// limit THROWS — a fixed sleep would only hide a release that was lost.
    fn at_rest() {
        let deadline = Instant::now() + Duration::from_secs(5);
        let rest = || !controls::hotkey_live() && !state::group_holds_armed();
        while !rest() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!controls::hotkey_live(), "the hotkey must be back at rest");
        assert!(!state::group_holds_armed(), "`armed` must be free at rest");
    }

    /// One arm, through the path the daemon uses (`protocol::parse` → `run`),
    /// with no window and no pid: nothing here probes the desktop.
    fn arm_line(id: u64, token: &str) -> Answer<Value> {
        let line = format!(
            r#"{{"id":{id},"op":"arm","token":"{token}","kind":"lease","expiresInMs":60000,"session":"s","app":"notepad","title":"untitled"}}"#
        );
        let parsed = protocol::parse(&line).expect("the arm line parses");
        run(parsed.request)
    }

    /// The same request as a spec, for the tests that drive `arm_with` itself.
    fn spec(token: &str) -> ArmSpec {
        match protocol::parse(&format!(
            r#"{{"id":1,"op":"arm","token":"{token}","kind":"lease","expiresInMs":60000,"session":"s","app":"notepad","title":"untitled"}}"#
        ))
        .expect("the arm line parses")
        .request
        {
            Request::Arm(spec) => spec,
            other => panic!("not an arm: {other:?}"),
        }
    }

    /// T1 (the bug): at rest the hotkey is NOT registered, so an arm may read
    /// the controls only AFTER it has asked for them. Two arms in a row, with a
    /// disarm between: both must be accepted.
    /// Mutation: read the controls before `request_arm()` → red with
    /// `stopped: the helper has no kill switch or input tap`.
    #[test]
    fn t1_two_arms_in_a_row_both_succeed() {
        let _turn = serial();
        if !controls_up() {
            return;
        }
        state::stop_all(protocol::STOP_MENU);
        at_rest();
        assert_eq!(arm_line(1, "a"), Ok(json!({})), "the first arm must be accepted");
        assert!(state::with_latch(|latch| latch.get("a").is_some()), "its token is stored");
        state::with_latch(|latch| latch.disarm("a"));
        at_rest();
        assert_eq!(arm_line(2, "b"), Ok(json!({})), "the second arm must be accepted too");
        state::with_latch(|latch| latch.disarm("b"));
        at_rest();
    }

    /// T2: the read happens AFTER the arm has asked for the controls, and it is
    /// the real check — so at that moment the kill switch IS registered.
    /// Mutation: read before `request_arm()` → the recorded value is `false`,
    /// and the arm is refused.
    #[test]
    fn t2_the_read_happens_after_the_arm_asked_for_the_controls() {
        let _turn = serial();
        if !controls_up() {
            return;
        }
        state::stop_all(protocol::STOP_MENU);
        at_rest();
        let registered_at_the_read = std::cell::Cell::new(false);
        let read = || {
            registered_at_the_read.set(controls::hotkey_live());
            probe::controls_live()
        };
        assert_eq!(arm_with(spec("tok"), read), Ok(json!({})), "the arm is accepted");
        assert!(
            registered_at_the_read.get(),
            "the kill switch must be registered at the moment of the read"
        );
        state::with_latch(|latch| latch.disarm("tok"));
        at_rest();
    }

    /// T3: a control that is really missing still refuses the arm, and the
    /// refusal leaves nothing armed — the keys and the lock come back.
    /// Mutation: `latch.arm(armed, true, …)` instead of the read → red.
    #[test]
    fn t3_a_missing_control_still_refuses_the_arm() {
        let _turn = serial();
        if !controls_up() {
            return;
        }
        state::stop_all(protocol::STOP_MENU);
        at_rest();
        let refused = arm_with(spec("tok"), || false);
        assert_eq!(
            refused.map_err(|failure| failure.code),
            Err(protocol::STOPPED),
            "no control, no arm"
        );
        assert!(
            state::with_latch(|latch| latch.get("tok").is_none()),
            "nothing may be stored"
        );
        at_rest();
    }

    /// T4: a stop, or a disarm of THIS token, that lands during the arm wins —
    /// the token must not appear, even though the controls read true.
    /// Mutation: `None` instead of `Some(ticket)` → the stop is invisible → red.
    #[test]
    fn t4_a_stop_during_the_arm_leaves_nothing_armed() {
        let _turn = serial();
        if !controls_up() {
            return;
        }
        state::stop_all(protocol::STOP_MENU);
        at_rest();
        let stopped = arm_with(spec("tok"), || {
            state::stop_all(protocol::STOP_MENU);
            true
        });
        assert_eq!(
            stopped.map_err(|failure| failure.code),
            Err(protocol::NOT_ARMED),
            "a stop during the arm wins"
        );
        assert!(state::with_latch(|latch| latch.get("tok").is_none()), "nothing is stored");
        at_rest();

        // …and the same for a disarm of the very token being armed (D3/W9).
        let disarmed = arm_with(spec("tok"), || {
            state::with_latch(|latch| latch.disarm("tok"));
            true
        });
        assert_eq!(
            disarmed.map_err(|failure| failure.code),
            Err(protocol::NOT_ARMED),
            "a disarm during the arm wins"
        );
        assert!(state::with_latch(|latch| latch.get("tok").is_none()), "nothing is stored");
        at_rest();
    }

    /// fix/desktop-background-windows D3: an op on a window that is gone is
    /// `no_such_window` and stops NOTHING — the token stays armed.
    /// Mutation: put `state::stop_all(STOP_WINDOW_CLOSED)` back in `target` → red.
    #[test]
    fn a_gone_window_is_no_such_window_and_stops_nothing() {
        let _turn = serial();
        if !controls_up() {
            return;
        }
        state::stop_all(protocol::STOP_MENU);
        at_rest();
        arm_line(1, "tok").expect("the arm is accepted");
        let armed = state::with_latch(|latch| latch.get("tok").cloned()).expect("armed");
        // No HWND has this id: the window is gone.
        let gone = target(&armed, 0x7FFF_FFF0).map(|_| ()).map_err(|failure| failure.code);
        assert_eq!(gone, Err(protocol::NO_SUCH_WINDOW));
        assert!(state::with_latch(|latch| latch.get("tok").is_some()), "nothing was stopped");
        state::stop_all(protocol::STOP_MENU);
        at_rest();
    }

    /// fix/desktop-win-store-apps D7, on REAL apps: the frames of two Store apps are one
    /// process, so only the name tells a token's window. Opens Calculator and Clock and closes
    /// them; `cargo test -- --ignored`, on a desktop where neither is open.
    /// Mutation: leave the name out of `target` and `arm_with` → red.
    #[test]
    #[ignore = "opens Calculator and Clock"]
    fn a_token_for_one_store_app_does_not_reach_another() {
        let open = |start: &str, prefix: &str| -> win::Info {
            let of = || {
                win::list().into_iter().find(|info| {
                    info.identity["id"].as_str().is_some_and(|id| id.starts_with(prefix))
                })
            };
            assert!(of().is_none(), "{prefix} is already open: close it first");
            std::process::Command::new("cmd")
                .args(["/c", "start", "", start])
                .spawn()
                .expect("start");
            let deadline = Instant::now() + Duration::from_secs(20);
            loop {
                if let Some(found) = of() {
                    return found;
                }
                assert!(Instant::now() < deadline, "{prefix}: no window");
                std::thread::sleep(Duration::from_millis(100));
            }
        };
        let calculator = open("calculator:", "Microsoft.WindowsCalculator_");
        let clock = open("ms-clock:", "Microsoft.WindowsAlarms_");
        let close = |info: &win::Info| unsafe {
            tentacle_desktop::sys::PostMessageW(
                win::hwnd_of(info.hwnd),
                tentacle_desktop::sys::WM_CLOSE,
                0,
                0,
            );
        };
        let armed = |app: &str| Armed {
            token: "t".into(),
            window: Some(calculator.hwnd),
            pid: Some(calculator.pid),
            app: app.to_string(),
            title: String::new(),
            session: "s".into(),
            kind: Kind::Once,
            armed_at_ms: 0,
            expires_at_ms: u64::MAX,
        };
        let spec_for = |app: &str| ArmSpec {
            token: "t".into(),
            window: Some(calculator.hwnd),
            app: app.to_string(),
            title: String::new(),
            session: "s".into(),
            lease: false,
            expires_in_ms: 60_000,
            pid: Some(calculator.pid),
        };
        let code = |answer: Answer<win::Info>| answer.map(|_| ()).map_err(|failure| failure.code);
        let right = code(target(&armed(&calculator.app), calculator.hwnd));
        let wrong = code(target(&armed(&clock.app), calculator.hwnd));
        let spelled = code(target(&armed(&calculator.app.to_uppercase()), calculator.hwnd));
        // The arm refuses BEFORE it takes anything: no hotkey, no lock.
        let arm_wrong = arm_with(spec_for(&clock.app), || true).map(|_| ()).map_err(|f| f.code);
        close(&calculator);
        close(&clock);
        assert_eq!(right, Ok(()));
        assert_eq!(wrong, Err(protocol::NO_SUCH_WINDOW));
        assert_eq!(spelled, Ok(()), "the name compares without case");
        assert_eq!(arm_wrong, Err(protocol::NO_SUCH_WINDOW));
    }
}
