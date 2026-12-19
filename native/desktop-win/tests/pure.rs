//! The pure half of the Windows helper (docs/feat/desktop-control-d5.md, Tests):
//! latch (busy, one-shot, expiry, no cap), protocol (bad line → `bad_request`,
//! id echo, an event has no id), status (`h:mm:ss`, `canExtend` lease-only), the
//! probe-verdict table, and the keys map against the fixture TS exports so the
//! two tables cannot drift.
//!
//! Every block names the mutation that makes it red (AGENTS §9).
use serde_json::json;
use tentacle_desktop::keys::{chord_key, parse_chord, vk_for, Vk};
use tentacle_desktop::latch::{ArmRefusal, Armed, Kind, Latch, TakeRefusal};
use std::cell::{Cell, RefCell};
use std::time::Duration;
use tentacle_desktop::page::{
    belongs_to, is_a_control, outermost, settled, Look, Page, Part, Tabs, PAGE_BUDGET, PAGE_ELEMENTS,
    PAGE_RETRY_UNTIL,
};
use tentacle_desktop::probe_verdict::{verdict, Facts, State};
use tentacle_desktop::protocol::{
    self, ArmSpec, Input, MouseAction, ParseError, Rect, Request, BAD_REQUEST, PROTOCOL,
};
use tentacle_desktop::status::{clock_text, view, Mode};

fn spec(token: &str, session: &str, lease: bool, expires_at_ms: u64) -> Armed {
    Armed {
        token: token.to_string(),
        window: Some(42),
        pid: Some(7),
        app: "Notes".to_string(),
        title: "scratch".to_string(),
        session: session.to_string(),
        kind: if lease { Kind::Lease } else { Kind::Once },
        armed_at_ms: 0,
        expires_at_ms,
    }
}

// ---- protocol ---------------------------------------------------------------

#[test]
fn the_protocol_number_is_five() {
    // Mutation: bump here alone → the daemon's offer refuses every helper → red.
    assert_eq!(PROTOCOL, 6);
}

#[test]
fn a_bad_line_is_bad_request_and_keeps_its_id() {
    // Mutation: drop the id from the failure → the link's pending entry hangs
    // until its deadline instead of failing at once → red.
    let error: ParseError = protocol::parse("not json").unwrap_err();
    assert_eq!(error.id, None);
    assert!(error.message.contains("not JSON"));
    let line = protocol::bad_request_line(&error);
    assert!(line.contains("\"code\":\"bad_request\""));
    assert!(line.contains("\"id\":0"));

    let error = protocol::parse("{\"id\":3,\"op\":\"nonsense\"}").unwrap_err();
    assert_eq!(error.id, Some(3));
    assert!(protocol::bad_request_line(&error).contains("\"id\":3"));
}

#[test]
fn a_reply_echoes_its_id_and_an_event_never_carries_one() {
    let ok = protocol::ok_line(9, &json!({ "windows": [] }));
    assert!(ok.contains("\"id\":9"));
    assert!(ok.contains("\"ok\":true"));
    let err = protocol::error_line(9, BAD_REQUEST, "nope");
    assert!(err.contains("\"ok\":false"));
    assert!(err.contains(BAD_REQUEST));

    // The link parses events FIRST and a non-reply line kills the child, so an
    // event carrying an id would be a disaster. Mutation: add the id → red.
    let event = protocol::event_line("stopped", "tok-1", Some(protocol::STOP_HOTKEY));
    assert!(!event.contains("\"id\""));
    assert!(event.contains("\"event\":\"stopped\""));
    assert!(event.contains("\"reason\":\"hotkey\""));
}

#[test]
fn every_op_the_daemon_sends_parses() {
    let cases: Vec<(&str, Request)> = vec![
        (
            r#"{"id":1,"op":"probe","protocol":3}"#,
            Request::Probe { protocol: 3 },
        ),
        (r#"{"id":2,"op":"windows"}"#, Request::Windows),
        (
            r#"{"id":2,"op":"resolve","app":"notepad"}"#,
            Request::Resolve { app: "notepad".into() },
        ),
        (
            r#"{"id":3,"op":"shot","window":"64","maxEdge":768}"#,
            Request::Shot { window: 64, max_edge: 768 },
        ),
        (
            r#"{"id":4,"op":"tree","window":"64","maxNodes":800}"#,
            Request::Tree { window: 64, max_nodes: 800 },
        ),
        (
            r#"{"id":5,"op":"disarm","token":"tok-1"}"#,
            Request::Disarm { token: "tok-1".to_string() },
        ),
        (
            r#"{"id":6,"op":"input","token":"tok-1","window":"64","input":{"kind":"type","text":"hi"}}"#,
            Request::Input {
                token: "tok-1".to_string(),
                window: 64,
                expect: None,
                node: None,
                choice: None,
                input: Input::Type { text: "hi".to_string() },
            },
        ),
        (
            r#"{"id":7,"op":"input","token":"tok-1","window":"64","input":{"kind":"keys","chords":["ctrl+s"]}}"#,
            Request::Input {
                token: "tok-1".to_string(),
                window: 64,
                expect: None,
                node: None,
                choice: None,
                input: Input::Keys { chords: vec!["ctrl+s".to_string()] },
            },
        ),
        (
            r#"{"id":8,"op":"input","token":"tok-1","window":"64","input":{"kind":"mouse","action":"drag","x":1,"y":2,"toX":3,"toY":4}}"#,
            Request::Input {
                token: "tok-1".to_string(),
                window: 64,
                expect: None,
                node: None,
                choice: None,
                input: Input::Mouse {
                    action: MouseAction::Drag,
                    x: 1.0,
                    y: 2.0,
                    to: Some((3.0, 4.0)),
                    delta: None,
                },
            },
        ),
        (
            r#"{"id":9,"op":"launch","token":"tok-1","app":"notepad.exe","args":["a.txt"]}"#,
            Request::Launch {
                token: "tok-1".to_string(),
                app: "notepad.exe".to_string(),
                args: vec!["a.txt".to_string()],
            },
        ),
        (
            r#"{"id":10,"op":"clipboard_write","token":"tok-1","text":"x"}"#,
            Request::ClipboardWrite { token: "tok-1".to_string(), text: "x".to_string() },
        ),
        (
            r#"{"id":11,"op":"clipboard_read","token":"tok-1"}"#,
            Request::ClipboardRead { token: "tok-1".to_string() },
        ),
        (
            r#"{"id":12,"op":"focus","token":"tok-1","window":"64","expect":{"x":0,"y":0,"w":10,"h":10}}"#,
            Request::Focus {
                token: "tok-1".to_string(),
                window: 64,
                expect: Some(protocol::Rect { x: 0.0, y: 0.0, w: 10.0, h: 10.0 }),
            },
        ),
        (
            r#"{"id":13,"op":"close","token":"tok-1","window":"64"}"#,
            Request::Close { token: "tok-1".to_string(), window: 64 },
        ),
    ];
    for (line, expected) in cases {
        let parsed = protocol::parse(line).unwrap_or_else(|error| panic!("{line}: {error:?}"));
        assert_eq!(parsed.request, expected, "{line}");
    }
}

#[test]
fn arm_takes_the_expiry_as_given_and_an_unknown_field_is_dropped() {
    let parsed = protocol::parse(
        r#"{"id":14,"op":"arm","token":"tok-1","window":"64","app":"Notes","session":"s1","kind":"lease","expiresInMs":14400000,"extra":"dropped"}"#,
    )
    .expect("arm parses");
    // D4c: 240 minutes is TS's decision — the helper never caps it.
    let Request::Arm(armed) = parsed.request else { panic!("not an arm") };
    assert_eq!(
        armed,
        ArmSpec {
            token: "tok-1".to_string(),
            window: Some(64),
            app: "Notes".to_string(),
            title: String::new(),
            session: "s1".to_string(),
            lease: true,
            expires_in_ms: 14_400_000,
            pid: None,
        }
    );
}

#[test]
fn a_malformed_payload_is_bad_request_not_a_guess() {
    for line in [
        r#"{"id":1,"op":"input","token":"t","window":"64"}"#,
        r#"{"id":1,"op":"input","token":"t","window":"64","input":{"kind":"keys","chords":[]}}"#,
        r#"{"id":1,"op":"input","token":"t","window":"64","input":{"kind":"mouse","action":"drag","x":1,"y":2}}"#,
        r#"{"id":1,"op":"shot","window":"not-a-hwnd"}"#,
        r#"{"id":1,"op":"launch","token":"t"}"#,
    ] {
        let error = protocol::parse(line).unwrap_err();
        assert!(error.message.len() > 3, "{line} → {error:?}");
    }
    // A missing protocol number is not fatal: the offer compares it, and 0 never
    // matches 2 — so an old helper is refused by the OFFER, not by a parse error.
    let parsed = protocol::parse(r#"{"id":1,"op":"probe"}"#).expect("probe without protocol");
    assert_eq!(parsed.request, Request::Probe { protocol: 0 });
}

// ---- latch ------------------------------------------------------------------

#[test]
fn one_session_at_a_time_and_a_lease_survives_many_ops() {
    let mut latch = Latch::new();
    latch.arm(spec("tok-1", "s1", true, 10_000), true, 0, None).expect("first arm");
    // Mutation: drop the session check → two people's windows share a helper → red.
    assert_eq!(
        latch.arm(spec("tok-2", "s2", true, 10_000), true, 10, None),
        Err(ArmRefusal::Busy)
    );
    // The SAME session may re-arm (TS's +10 min re-arm is exactly this).
    latch.arm(spec("tok-3", "s1", true, 20_000), true, 20, None).expect("same session");

    for _ in 0..3 {
        let armed = latch.take("tok-1", Some(42), 30).expect("lease is live");
        assert_eq!(armed.kind, Kind::Lease);
    }
}

#[test]
fn a_once_token_dies_with_its_one_op() {
    let mut latch = Latch::new();
    latch.arm(spec("tok-1", "s1", false, 10_000), true, 0, None).expect("arm");
    assert!(latch.take("tok-1", Some(42), 10).is_ok());
    // Mutation: keep a `once` token after its op → the second click is unasked → red.
    assert_eq!(latch.take("tok-1", Some(42), 11), Err(TakeRefusal::NotArmed));
    assert!(latch.is_empty());
}

#[test]
fn an_expired_token_is_stopped_and_named() {
    let mut latch = Latch::new();
    latch.arm(spec("tok-1", "s1", true, 10_000), true, 0, None).expect("arm");
    assert_eq!(latch.take("tok-1", Some(42), 10_000), Err(TakeRefusal::Expired));
    latch.arm(spec("tok-2", "s1", true, 20_000), true, 15_000, None).expect("arm again");
    // The backstop: the timer path names what it dropped.
    assert_eq!(latch.expire(20_000), vec!["tok-2".to_string()]);
    assert!(latch.is_empty());
}

#[test]
fn a_token_armed_for_one_window_never_acts_on_another() {
    let mut latch = Latch::new();
    latch.arm(spec("tok-1", "s1", true, 10_000), true, 0, None).expect("arm");
    // Mutation: ignore the window in `take` → a token for Notes types into
    // whatever window the model names → red.
    assert_eq!(latch.take("tok-1", Some(43), 10), Err(TakeRefusal::NotArmed));
    assert!(latch.take("tok-1", Some(42), 10).is_ok());
}

#[test]
fn nothing_is_armed_without_live_controls_or_a_deadline() {
    let mut latch = Latch::new();
    // O13: a token nothing can stop must never exist.
    assert_eq!(latch.arm(spec("tok-1", "s1", true, 10_000), false, 0, None), Err(ArmRefusal::ControlsLost));
    assert_eq!(latch.arm(spec("tok-1", "s1", true, 0), true, 0, None), Err(ArmRefusal::NoExpiry));
    assert!(latch.is_empty());
}

#[test]
fn stop_all_clears_every_token_and_names_them() {
    let mut latch = Latch::new();
    latch.arm(spec("tok-1", "s1", true, 10_000), true, 0, None).expect("one");
    latch.arm(spec("tok-2", "s1", false, 10_000), true, 1, None).expect("two");
    let mut stopped = latch.stop_all();
    stopped.sort();
    assert_eq!(stopped, vec!["tok-1".to_string(), "tok-2".to_string()]);
    assert!(latch.is_empty());
}

// ---- status -----------------------------------------------------------------

#[test]
fn the_clock_is_m_ss_under_an_hour_and_h_mm_ss_after() {
    // Mutation: always `m:ss` → a 240-min lease reads `240:00` → red.
    assert_eq!(clock_text(0), "0:00");
    assert_eq!(clock_text(9_000), "0:09");
    assert_eq!(clock_text(298_000), "4:58");
    assert_eq!(clock_text(3_599_000), "59:59");
    assert_eq!(clock_text(3_600_000), "1:00:00");
    assert_eq!(clock_text(14_400_000), "4:00:00");
}

#[test]
fn the_indicator_is_text_and_plus_ten_only_for_a_lease() {
    assert_eq!(view(&Mode::Idle).text, "tentacle");
    let lease = view(&Mode::Active {
        app: "Notes".to_string(),
        remaining_ms: 298_000,
        lease: true,
    });
    assert_eq!(lease.text, "▶ tentacle · Notes · 4:58");
    assert!(lease.can_extend);
    // Mutation: canExtend for a one-shot token → a menu item that re-arms
    // nothing (the helper never extends itself, d4c OD4) → red.
    let once = view(&Mode::Active {
        app: String::new(),
        remaining_ms: 1_000,
        lease: false,
    });
    assert_eq!(once.text, "▶ tentacle · a window · 0:01");
    assert!(!once.can_extend);
}

// ---- probe verdict ----------------------------------------------------------

fn facts() -> Facts {
    Facts {
        session_id: 3,
        window_station: "WinSta0".to_string(),
        connect_state: 0,
        locked: false,
        input_desktop: Some("Default".to_string()),
    }
}

#[test]
fn the_probe_verdict_table() {
    assert_eq!(verdict(&facts()).0, State::Ok);

    // Lesson 1 of the eval: an ssh session (or a service) has no desktop.
    let service = Facts { session_id: 0, ..facts() };
    assert_eq!(verdict(&service).0, State::NoDesktop);
    let other_station = Facts { window_station: "Service-0x0-3e7$".to_string(), ..facts() };
    assert_eq!(verdict(&other_station).0, State::NoDesktop);

    // RDP-out: WTSConnectState is not active.
    let disconnected = Facts { connect_state: 4, ..facts() };
    let (state, detail) = verdict(&disconnected);
    assert_eq!(state, State::NoDesktop);
    assert_eq!(detail.as_deref(), Some("disconnected"));

    // A lock mid-lease (OD6 re-probes before EVERY acting op).
    let locked = Facts { locked: true, ..facts() };
    assert_eq!(verdict(&locked).0, State::Locked);

    // UAC / a credential prompt: the input desktop is not Default, or unopenable.
    let uac = Facts { input_desktop: None, ..facts() };
    assert_eq!(verdict(&uac).0, State::SecureDesktop);
    let logon = Facts { input_desktop: Some("Winlogon".to_string()), ..facts() };
    assert_eq!(verdict(&logon).0, State::SecureDesktop);

    // The wire spells the codes `desktop-wire.ts` parses, never its own words.
    assert_eq!(State::Ok.code(), "ok");
    assert_eq!(State::NoDesktop.code(), "no_desktop");
    assert_eq!(State::Locked.code(), "locked");
    assert_eq!(State::SecureDesktop.code(), "secure_desktop");
}

// ---- keys -------------------------------------------------------------------

#[test]
fn every_canonical_key_ts_can_spell_has_a_virtual_key() {
    // The fixture is generated from `NAMED_KEYS` in
    // `packages/core/src/desktop-keys.ts` and kept level by that package's own
    // test: a key added on the TS side without a VK here is red on BOTH sides.
    let fixture: serde_json::Value = serde_json::from_str(
        include_str!("fixtures/named-keys.json"),
    )
    .expect("the fixture is valid JSON");
    let names = fixture["namedKeys"].as_array().expect("namedKeys");
    assert!(names.len() >= 34, "the table looks truncated: {}", names.len());
    for name in names {
        let name = name.as_str().expect("a string");
        assert!(
            matches!(vk_for(name), Some(Vk::Code(_))),
            "no virtual key for {name}"
        );
    }
    assert_eq!(fixture["protocol"].as_i64(), Some(PROTOCOL));
}

/// `VkKeyScanExW` answers, read off the real layouts: the virtual key, and shift (1),
/// ctrl (2), alt (4) in the high byte.
fn scan(table: &'static [(char, i16)]) -> impl Fn(char) -> i16 {
    move |character| table.iter().find(|row| row.0 == character).map_or(-1, |row| row.1)
}

const ITALIAN: &[(char, i16)] = &[('w', 0x57), ('1', 0x31), ('/', 0x137), ('-', 0xBD), ('@', 0x6C0)];
const FRENCH: &[(char, i16)] = &[('a', 0x41), ('1', 0x131), ('-', 0x36)];
const GREEK: &[(char, i16)] = &[('1', 0x31)];
const HEBREW: &[(char, i16)] = &[('\'', 0x57)];

/// Mutation: ask the layout for letters and digits too → the French `1` gains a
/// shift and the Greek «w» is refused → red.
#[test]
fn under_ctrl_a_letter_or_a_digit_is_its_own_key_on_every_layout() {
    for layout in [ITALIAN, FRENCH, GREEK] {
        assert_eq!(chord_key('w', scan(layout)), Ok((0x57, false)));
        assert_eq!(chord_key('W', scan(layout)), Ok((0x57, false)));
        assert_eq!(chord_key('1', scan(layout)), Ok((0x31, false)));
    }
}

/// Mutation: ignore the high byte → shift is lost and AltGr passes → red.
#[test]
fn under_ctrl_any_other_character_is_the_layout_s_and_never_needs_altgr() {
    assert_eq!(chord_key('/', scan(ITALIAN)), Ok((0x37, true)));
    assert_eq!(chord_key('-', scan(ITALIAN)), Ok((0xBD, false)));
    assert_eq!(chord_key('-', scan(FRENCH)), Ok((0x36, false)));
    // Mutation: no letter check → the W key under another name → red.
    assert!(chord_key('\'', scan(HEBREW)).is_err_and(|why| why.contains("letter's key")));
    assert!(chord_key('@', scan(ITALIAN)).is_err_and(|why| why.contains("AltGr")));
    assert!(chord_key('/', scan(GREEK)).is_err_and(|why| why.contains("not on this")));
}

#[test]
fn a_chord_parses_and_the_windows_key_never_does() {
    let chord = parse_chord("ctrl+shift+t").expect("a postable chord");
    assert!(chord.ctrl && chord.shift && !chord.alt && !chord.win);
    assert_eq!(chord.key, "t");
    assert_eq!(vk_for("enter"), Some(Vk::Code(0x0D)));
    assert_eq!(vk_for("f20"), Some(Vk::Code(0x83)));
    assert_eq!(vk_for("a"), Some(Vk::Char('a')));

    // Mutation: accept `cmd+…` → Win+L reaches SendInput and locks the PC → red.
    assert_eq!(parse_chord("cmd+l"), None);
    // An unknown name is refused, never guessed into another key.
    assert_eq!(parse_chord("ctrl+banana"), None);
    assert_eq!(parse_chord("hyper+a"), None);
    assert_eq!(parse_chord("f21"), None);
    assert_eq!(parse_chord("ctrl+"), None);
    // A non-ASCII character is not a key name (the helper types text separately).
    assert_eq!(parse_chord("日"), None);
}

// ---- fix/desktop-background-windows ------------------------------------------

#[test]
fn an_input_node_parses_and_a_malformed_one_is_refused() {
    let parsed = protocol::parse(
        r#"{"id":1,"op":"input","token":"t","window":"64","input":{"kind":"mouse","action":"click","x":1,"y":2,"node":{"i":3,"pid":42,"role":"button","name":"OK","bounds":{"x":10,"y":20,"w":30,"h":40},"maxNodes":800}}}"#,
    )
    .expect("parses");
    let Request::Input { node, .. } = parsed.request else { panic!("not an input") };
    assert_eq!(
        node,
        Some(protocol::NodeRef {
            i: 3,
            pid: 42,
            role: "button".to_string(),
            name: "OK".to_string(),
            bounds: protocol::Rect { x: 10.0, y: 20.0, w: 30.0, h: 40.0 },
            max_nodes: 800,
        })
    );
    let bad = protocol::parse(
        r#"{"id":2,"op":"input","token":"t","window":"64","input":{"kind":"type","text":"x","node":{"i":-1,"role":"x"}}}"#,
    );
    assert!(bad.is_err());
    // feat/desktop-target-recheck: a node with no `name`, or no `pid`, is refused.
    for missing in [
        r#"{"i":3,"pid":42,"role":"b","bounds":{"x":0,"y":0,"w":1,"h":1},"maxNodes":1}"#,
        r#"{"i":3,"name":"n","role":"b","bounds":{"x":0,"y":0,"w":1,"h":1},"maxNodes":1}"#,
    ] {
        let line = format!(
            r#"{{"id":3,"op":"input","token":"t","window":"64","input":{{"kind":"type","text":"x","node":{missing}}}}}"#
        );
        assert!(protocol::parse(&line).is_err(), "{missing}");
    }
}

/// Mutation: compare the role only (or loosen 1.0 to 2) → a case goes red.
#[test]
fn a_node_is_the_same_only_with_its_identity_and_place() {
    let node = protocol::NodeRef {
        i: 0,
        pid: 42,
        role: "button".to_string(),
        name: "OK".to_string(),
        bounds: protocol::Rect { x: 10.0, y: 20.0, w: 30.0, h: 40.0 },
        max_nodes: 10,
    };
    let same = protocol::Rect { x: 10.0, y: 20.0, w: 30.0, h: 40.0 };
    let rect = |x: f64, y: f64, w: f64, h: f64| protocol::Rect { x, y, w, h };
    let differs = |pid: u32, role: &str, name: &str, b: Option<protocol::Rect>| {
        protocol::node_difference(&node, pid, role, name, b)
    };
    assert!(differs(42, "button", "OK", Some(same)).is_empty());
    assert_eq!(differs(42, "button", "Cancel", Some(same)), vec!["name"]);
    // Off by exactly 1.0 on every field: the same node. Past it: `frame`.
    assert!(differs(42, "button", "OK", Some(rect(11.0, 21.0, 29.0, 41.0))).is_empty());
    assert_eq!(differs(42, "button", "OK", Some(rect(11.01, 20.0, 30.0, 40.0))), vec!["frame"]);
    assert_eq!(differs(42, "button", "OK", Some(rect(10.0, 20.0, 30.0, 38.99))), vec!["frame"]);
    assert_eq!(differs(42, "button", "OK", None), vec!["frame"]);
    assert_eq!(differs(7, "button", "OK", Some(same)), vec!["pid"]);
    assert_eq!(differs(42, "text field", "OK", Some(same)), vec!["role"]);
    assert_eq!(
        differs(7, "text field", "x", Some(rect(60.0, 20.0, 30.0, 40.0))),
        vec!["pid", "role", "name", "frame"]
    );
    assert_eq!(protocol::TARGET_CHANGED, "target_changed");
}

/// OD3: only OUR injected input (flag + tag) is not the person.
/// Mutation: test the flag only → the foreign injected case is not a person → red.
#[test]
fn only_our_tagged_injection_is_not_the_person() {
    const TAG: usize = 0x7E17_ACE0;
    assert!(tentacle_desktop::latch::is_person(false, 0, TAG));
    assert!(tentacle_desktop::latch::is_person(false, TAG, TAG));
    assert!(!tentacle_desktop::latch::is_person(true, TAG, TAG));
    assert!(tentacle_desktop::latch::is_person(true, 0, TAG));
}

/// feat/never-capture-origins OD6. Mutation: a number accepted for the window id, or
/// no `page` op → red.
#[test]
fn the_page_op_names_a_window_as_every_other_op_does() {
    let parsed = protocol::parse(r#"{"id":3,"op":"page","window":"42"}"#).expect("page parses");
    assert_eq!(parsed.request, Request::Page { window: 42 });
    assert!(protocol::parse(r#"{"id":3,"op":"page","window":42}"#).is_err());
}

/// A made-up window: what each element is, and its children.
enum Shape {
    Page(Page),
    Tab(bool),
    Group,
    Popup,
    Area,
    Unread,
    Unknown,
}
struct Element(Shape, Vec<Element>);

fn look_at(root: &Element, expired: impl Fn() -> bool) -> Look {
    outermost(
        root,
        expired,
        |at| (!matches!(at.0, Shape::Unread)).then(|| at.1.iter().collect()),
        |at| match &at.0 {
            Shape::Page(page) => Part::Page(page.clone()),
            Shape::Tab(selected) => Part::Tab { selected: *selected },
            Shape::Group | Shape::Unread => Part::Holder,
            Shape::Popup => Part::Popup,
            Shape::Area => Part::Area,
            Shape::Unknown => Part::Unread,
        },
    )
}

fn pages_of(root: &Element, expired: impl Fn() -> bool) -> Vec<String> {
    look_at(root, expired).pages()
}

fn page(address: Option<&'static str>, inside: Vec<Element>) -> Element {
    let address = address.map(str::to_string);
    Element(Shape::Page(Page { address, ..Page::default() }), inside)
}

/// A page at `x`, 100 wide: what it says of being off screen.
fn tab_at(address: &str, hidden: Option<bool>, x: f64) -> Element {
    let place = Some(Rect { x, y: 0.0, w: 100.0, h: 50.0 });
    Element(Shape::Page(Page { address: Some(address.to_string()), hidden, place }), vec![])
}

fn group(inside: Vec<Element>) -> Element {
    Element(Shape::Group, inside)
}

/// Mutation: walk into a page → its frame is a page of its own, or answers for a page
/// with no address (review round 5, finding 2) → red.
#[test]
fn a_frame_never_speaks_for_its_page() {
    let frame = || page(Some("https://ads.test/"), vec![]);
    let vault = page(Some(" https://vault.bitwarden.com/ "), vec![frame()]);
    assert_eq!(pages_of(&group(vec![vault]), || false), ["https://vault.bitwarden.com/"]);
    assert_eq!(pages_of(&group(vec![page(None, vec![frame()])]), || false), [""]);
    assert!(pages_of(&group(vec![]), || false).is_empty());
}

/// A split view. Mutation: stop at the first page → the second is never checked → red.
#[test]
fn every_page_side_by_side_counts() {
    let right = group(vec![page(Some("https://vault.test/"), vec![])]);
    let window = group(vec![page(Some("https://a.test/"), vec![]), right]);
    assert_eq!(pages_of(&window, || false), ["https://a.test/", "https://vault.test/"]);
}

/// Mutation: ignore a bound, or say the walk was whole → a page may be missed in
/// silence → red; open the tabs → many tabs use the walk up → red.
#[test]
fn a_walk_cut_short_says_so() {
    let window = |before: usize| {
        let tab = || Element(Shape::Tab(false), (0..20).map(|_| group(vec![])).collect());
        let mut all: Vec<Element> = (0..before).map(|_| tab()).collect();
        all.push(page(Some("https://a.test/"), vec![]));
        group(all)
    };
    // The window itself is the first element looked at.
    assert_eq!(pages_of(&window(PAGE_ELEMENTS - 2), || false), ["https://a.test/"]);
    assert_eq!(pages_of(&window(PAGE_ELEMENTS - 1), || false), [""]);
    let looked = std::cell::Cell::new(0);
    let slow = || {
        looked.set(looked.get() + 1);
        looked.get() > 3
    };
    assert_eq!(pages_of(&window(10), slow), [""]);
    assert_eq!(looked.get(), 4, "it stops when the time is up");
}

/// Review round 6, low 3. The time runs out INSIDE the last read: the queue is empty, but
/// what that read did not give is not known. Mutation: no check on the way out → red.
#[test]
fn a_last_read_that_ran_out_of_time_is_a_cut_walk() {
    let window = group(vec![page(Some("https://a.test/"), vec![]), group(vec![])]);
    let asked = std::cell::Cell::new(0);
    let late = || {
        asked.set(asked.get() + 1);
        asked.get() > 3
    };
    assert_eq!(pages_of(&window, late), ["https://a.test/", ""]);
}

/// Mutation: take an element that could not be read for one with no children → a page
/// is missed in silence → red.
#[test]
fn a_part_that_could_not_be_read_says_so() {
    let window = group(vec![page(Some("https://a.test/"), vec![]), Element(Shape::Unread, vec![])]);
    assert_eq!(pages_of(&window, || false), ["https://a.test/", ""]);
    // Mutation: one that does not say what it is is nothing → red.
    let window = group(vec![page(Some("https://a.test/"), vec![]), Element(Shape::Unknown, vec![])]);
    assert_eq!(pages_of(&window, || false), ["https://a.test/", ""]);
}

/// Mutation: believe the first «it cannot have an address» → a page whose read failed is
/// dropped beside an ordinary one → red.
#[test]
fn a_document_is_a_control_only_when_it_says_so_twice() {
    assert!(is_a_control(Some(false), || Some(false)));
    assert!(!is_a_control(Some(false), || None));
    assert!(!is_a_control(Some(false), || Some(true)));
    assert!(!is_a_control(None, || Some(false)));
    assert!(!is_a_control(Some(true), || Some(false)));
}

/// Measured in Firefox: while a page goes to another, its Document is gone and the other tabs
/// say they are off screen. Mutation: take what is there for what is shown → the new page is
/// looked at → red.
#[test]
fn tabs_that_are_all_off_screen_do_not_say_what_is_shown() {
    let other = || tab_at("https://a.test/", Some(true), 0.0);
    assert_eq!(pages_of(&group(vec![other(), other()]), || false).last(), Some(&String::new()));
    // A page in a popup is not the window's. Mutation: it is → red.
    let popup = || Element(Shape::Popup, vec![tab_at("https://b.test/", Some(false), 200.0)]);
    assert!(pages_of(&group(vec![popup(), other()]), || false).contains(&String::new()));
    assert!(pages_of(&group(vec![popup()]), || false).contains(&String::new()));
    let front = || tab_at("https://c.test/", Some(false), 0.0);
    assert_eq!(settle(look_at(&group(vec![other()]), || false), || Some(look_at(&group(vec![other(), front()]), || false))).0, ["https://c.test/"]);
}

/// Review round 9, finding 4: a page on screen in a sidebar, or in the other half of a split
/// view, is not the one in front. Mutation: ask that EVERY page is off screen → the new page
/// is looked at → red.
#[test]
fn a_page_on_screen_beside_does_not_stand_for_the_one_in_front() {
    let side = || tab_at("https://side.test/", Some(false), 0.0);
    let tab = || tab_at("https://a.test/", Some(true), 100.0);
    assert_eq!(pages_of(&group(vec![side(), tab()]), || false).last(), Some(&String::new()));
    // With the page in front there, its own tabs behind it say nothing.
    let front = tab_at("https://c.test/", Some(false), 100.0);
    assert_eq!(pages_of(&group(vec![side(), tab(), front]), || false), ["https://side.test/", "https://c.test/"]);
}

/// A split view with one page missing and nothing hidden (review round 10). Measured in
/// Chrome: both of its tabs say they are selected. Mutations, each red: do not count them;
/// count one in a popup.
#[test]
fn each_selected_tab_has_a_page_on_screen() {
    let tab = |selected| Element(Shape::Tab(selected), vec![]);
    let at = |x| tab_at("https://a.test/", Some(false), x);
    let seen = |all: Vec<Element>| pages_of(&group(all), || false);
    assert_eq!(seen(vec![tab(true), tab(true), tab(false), at(0.0)]), ["https://a.test/", ""]);
    assert_eq!(seen(vec![tab(true), tab(true), at(0.0), at(100.0)]).len(), 2);
    assert_eq!(seen(vec![tab(true), tab(false), at(0.0)]), ["https://a.test/"]);
    // A page in a sidebar has no tab.
    assert_eq!(seen(vec![tab(true), at(0.0), at(100.0)]).len(), 2);
    let popup = Element(Shape::Popup, vec![tab(true), tab(true)]);
    assert_eq!(seen(vec![popup, tab(true), at(0.0)]), ["https://a.test/"]);
}

/// Review round 10: the tree gave the pages of the background tabs too. Mutations, each red:
/// skip none; skip the one on screen; give none of a covered window.
#[test]
fn a_tree_has_no_page_of_a_background_tab() {
    let given = |hidden: &[bool]| {
        let mut tabs = Tabs::new(true);
        let first: Vec<bool> = hidden.iter().map(|&it| !tabs.skips(it)).collect();
        if !tabs.all_behind() {
            return first;
        }
        tabs = Tabs::new(false);
        hidden.iter().map(|&it| !tabs.skips(it)).collect()
    };
    assert_eq!(given(&[true, true, false]), [false, false, true]);
    assert_eq!(given(&[false, false]), [true, true]);
    assert_eq!(given(&[true, true]), [true, true]);
    assert!(given(&[]).is_empty());
}

/// Firefox keeps every tab in the tree. Mutations, each red: a background tab counts; a
/// page is dropped when it does not say it is off screen, or when it has a place of its own
/// (a split view whose flag is wrong).
#[test]
fn a_background_tab_is_not_a_page_the_window_shows() {
    let seen = |all: Vec<Element>| pages_of(&group(all), || false);
    let front = || tab_at("https://a.test/", Some(false), 0.0);
    let behind = |hidden| tab_at("https://vault.test/", hidden, 0.0);
    assert_eq!(seen(vec![behind(Some(true)), front()]), ["https://a.test/"]);
    assert_eq!(seen(vec![behind(None), front()]).len(), 2);
    assert_eq!(seen(vec![behind(Some(false)), front()]).len(), 2);
    let aside = tab_at("https://vault.test/", Some(true), 100.0);
    assert_eq!(seen(vec![aside, front()]), ["https://vault.test/", "https://a.test/", ""]);
    assert_eq!(seen(vec![page(Some("https://vault.test/"), vec![]), front()]).len(), 2);
    // A place not known yet, inside the other page's. Mutation: it shares it → red.
    let place = Some(Rect { x: 10.0, y: 10.0, w: 0.0, h: 0.0 });
    let address = Some("https://vault.test/".to_string());
    let early = Element(Shape::Page(Page { address, hidden: Some(true), place }), vec![]);
    assert!(seen(vec![early, front()]).contains(&"https://vault.test/".to_string()));
    // A bubble over the page hides no tab. Mutation: it does → red.
    let bubble = Element(Shape::Popup, vec![tab_at("edge://bubble/", Some(false), 0.0)]);
    let side = tab_at("https://a.test/", Some(false), 100.0);
    assert!(seen(vec![bubble, behind(Some(true)), side]).contains(&"https://vault.test/".to_string()));
}

/// Edge draws its permission bubble as a page in a window of its own. Mutations, each
/// red: count it; leave out an extension's popup, a popup with no address or an ordinary
/// page in one; leave out the browser's own page when it is IN the window.
#[test]
fn the_browsers_own_panel_follows_the_window_it_is_over() {
    let with = |popup: Option<&'static str>| {
        let bubble = Element(Shape::Popup, vec![group(vec![page(popup, vec![])])]);
        pages_of(&group(vec![bubble, page(Some("https://a.test/"), vec![])]), || false)
    };
    assert_eq!(with(Some("edge://permission-request-dialog/")), ["https://a.test/"]);
    for counted in ["chrome-extension://abc/p.html", "moz-extension://abc/p.html", "https://b.test/", "view-source:https://b.test/", "blob:https://b.test/x"] {
        assert_eq!(with(Some(counted)), ["https://a.test/", counted]);
    }
    assert_eq!(with(Some("about:blank")), ["https://a.test/", "about:blank"]);
    assert_eq!(with(None), ["https://a.test/", ""]);
    let side = group(vec![page(Some("edge://history/"), vec![]), page(Some("https://a.test/"), vec![])]);
    assert_eq!(pages_of(&side, || false), ["edge://history/", "https://a.test/"]);
}

/// Review round 6, finding 1: a save dialog's page is its browser window's. Windows:
/// 1 = the browser, 2 = its save dialog, 3 = «replace it?» over 2, 4 = a dialog nobody
/// owns, 5 = a dialog over another app's window (9), 6 and 7 = a cycle.
/// Mutations, each red: stop at the first owner (3 → 2, a dialog with no page); accept
/// another app's window (5 → 9); follow a cycle for ever (6).
#[test]
fn a_dialog_belongs_to_the_window_that_owns_it() {
    let owner = |at: &u64| match at {
        2 => Some(1),
        3 => Some(2),
        5 => Some(9),
        6 => Some(7),
        7 => Some(6),
        _ => None,
    };
    let parent = |id: u64| belongs_to(id, owner, |at| (2..=7).contains(at), |at| *at != 9);
    assert_eq!(parent(2), Some(1));
    assert_eq!(parent(3), Some(1));
    assert_eq!(parent(4), None);
    assert_eq!(parent(5), None);
    assert_eq!(parent(6), None);
}

// ---- fix/desktop-app-identity -----------------------------------------------

#[test]
fn an_app_is_identified_by_its_executable_stem() {
    assert_eq!(protocol::identity("KeePassXC"), serde_json::json!({ "file": "KeePassXC" }));
    // Mutation: send `file: ""` → the TS side cannot tell «unknown» → red.
    assert_eq!(protocol::identity(""), serde_json::json!({}));
}

#[test]
fn a_runtime_is_told_apart_by_its_process() {
    let path = r"C:\Java\bin\javaw.exe";
    // Mutation: drop `run` → an OK on one Java program covers the next → red.
    assert_eq!(
        protocol::identity_of_process("javaw", path, 41),
        serde_json::json!({ "file": "javaw", "path": path, "run": 41 })
    );
    assert_eq!(
        protocol::identity_of_process("notepad", r"C:\Windows\notepad.exe", 41),
        serde_json::json!({ "file": "notepad", "path": r"C:\Windows\notepad.exe" })
    );
    assert_eq!(protocol::identity_of_process("", "", 41), serde_json::json!({}));
}

#[test]
fn resolve_names_the_program_a_launch_would_start() {
    let file = |app: &str| protocol::resolved(app)["app"]["identity"]["file"].clone();
    assert_eq!(file("notepad"), "notepad");
    // Mutation: keep the directory, or `.EXE` → the terminal rule misses it → red.
    assert_eq!(file(r"C:\Windows\System32\cmd.EXE"), "cmd");
    assert_eq!(file("\"C:/Tools/pwsh.exe\""), "pwsh");
    // Not a char boundary four bytes from the end: never a panic.
    assert_eq!(file("日本"), "日本");
    assert_eq!(protocol::resolved("  "), serde_json::json!({}));
}

// ---- fix/desktop-win-store-apps ---------------------------------------------

const CALC_FAMILY: &str = "Microsoft.WindowsCalculator_8wekyb3d8bbwe";

fn calculator() -> protocol::StoreApp {
    protocol::StoreApp {
        id: format!("{CALC_FAMILY}!App"),
        name: "Calcolatrice".to_string(),
        file: Some("CalculatorApp".to_string()),
    }
}

fn calculator_identity() -> serde_json::Value {
    serde_json::json!({
        "id": format!("{CALC_FAMILY}!App"),
        "file": "CalculatorApp",
        "names": ["ApplicationFrameHost"],
    })
}

fn unknown_frame() -> (String, serde_json::Value) {
    ("ApplicationFrameHost".to_string(), serde_json::json!({}))
}

// Mutations (each makes one test below red): ignore the children; name the frame when the
// lookup failed; drop `names`; compare families case-sensitively; accept a child that
// could not be read.
#[test]
fn a_frame_is_named_after_its_app() {
    let (name, identity) = protocol::frame_app(Some(&calculator()), &[]);
    assert_eq!(name, "Calcolatrice");
    assert_eq!(identity, calculator_identity());
}

#[test]
fn a_minimized_frame_and_an_open_one_are_the_same_app() {
    let open = protocol::frame_app(Some(&calculator()), &[Some(CALC_FAMILY.to_string())]);
    let minimized = protocol::frame_app(Some(&calculator()), &[]);
    assert_eq!(open, minimized);
    // The family compares without case.
    let loud = protocol::frame_app(Some(&calculator()), &[Some(CALC_FAMILY.to_uppercase())]);
    assert_eq!(open, loud);
    // Every child of the same package: still that app.
    let two = [Some(CALC_FAMILY.to_string()), Some(CALC_FAMILY.to_string())];
    assert_eq!(protocol::frame_app(Some(&calculator()), &two), open);
}

#[test]
fn a_frame_with_no_app_to_name_is_not_identified() {
    assert_eq!(protocol::frame_app(None, &[]), unknown_frame());
    assert_eq!(protocol::frame_app(None, &[Some(CALC_FAMILY.to_string())]), unknown_frame());
}

#[test]
fn a_frame_showing_another_package_or_one_unreadable_is_not_identified() {
    let other = Some("Microsoft.WindowsAlarms_8wekyb3d8bbwe".to_string());
    assert_eq!(protocol::frame_app(Some(&calculator()), &[other.clone()]), unknown_frame());
    assert_eq!(protocol::frame_app(Some(&calculator()), &[None]), unknown_frame());
    // One good child does not make up for a bad one.
    let mixed = [Some(CALC_FAMILY.to_string()), other];
    assert_eq!(protocol::frame_app(Some(&calculator()), &mixed), unknown_frame());
    let unread = [Some(CALC_FAMILY.to_string()), None];
    assert_eq!(protocol::frame_app(Some(&calculator()), &unread), unknown_frame());
}

#[test]
fn a_frame_without_a_shown_name_falls_back_to_its_file_and_then_is_refused() {
    let mut app = calculator();
    app.name = String::new();
    let (name, identity) = protocol::frame_app(Some(&app), &[]);
    assert_eq!(name, "CalculatorApp");
    assert_eq!(identity, calculator_identity());
    app.file = None;
    assert_eq!(protocol::frame_app(Some(&app), &[]), unknown_frame());
    // A name with only spaces is no name.
    app.name = "  ".to_string();
    assert_eq!(protocol::frame_app(Some(&app), &[]), unknown_frame());
}

#[test]
fn a_web_app_has_no_file_but_keeps_its_id() {
    let app = protocol::StoreApp {
        id: "Microsoft.MicrosoftEdge.Stable_8wekyb3d8bbwe!App".to_string(),
        name: "Edge".to_string(),
        file: None,
    };
    let (name, identity) = protocol::frame_app(Some(&app), &[]);
    assert_eq!(name, "Edge");
    assert_eq!(
        identity,
        serde_json::json!({ "id": app.id, "names": ["ApplicationFrameHost"] })
    );
}

#[test]
fn a_store_app_with_its_own_process_keeps_its_file_and_gains_id_and_name() {
    let base = protocol::identity_of_process("Notepad", r"C:\P\Notepad.exe", 9);
    let app = protocol::StoreApp {
        id: "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App".to_string(),
        name: "Blocco note".to_string(),
        file: Some("Notepad".to_string()),
    };
    assert_eq!(
        protocol::packaged(base, &app),
        serde_json::json!({
            "file": "Notepad",
            "path": r"C:\P\Notepad.exe",
            "id": app.id,
            "names": ["Blocco note"],
        })
    );
    // No shown name: the id alone, no empty entry in `names`.
    let bare = protocol::StoreApp { name: String::new(), ..app.clone() };
    let identity = protocol::packaged(serde_json::json!({ "file": "Notepad" }), &bare);
    assert_eq!(identity, serde_json::json!({ "file": "Notepad", "id": app.id }));
    // A process that could not be read stays unreadable.
    assert_eq!(protocol::packaged(serde_json::json!({}), &app), serde_json::json!({}));
}

// ---- a first read that only looks early (owner 2026-12-18) ---------------------

fn addr(text: &'static str) -> Look {
    look_at(&page(Some(text), vec![]), || false)
}

/// The pages at the end, and how many more reads it took.
fn settle(first: Look, next: impl Fn() -> Option<Look>) -> (Vec<String>, usize) {
    let reads = Cell::new(0);
    let waited = RefCell::new(Duration::ZERO);
    let last = settled(
        first,
        || {
            reads.set(reads.get() + 1);
            next()
        },
        |pause| *waited.borrow_mut() += pause,
        || *waited.borrow(),
    );
    assert!(*waited.borrow() < PAGE_RETRY_UNTIL);
    (last.pages(), reads.get())
}

/// Measured: Chrome and Edge have no page on their first read, or one with no address.
/// Mutations: no second read → red; reading again when the answer is whole → red.
#[test]
fn a_page_missing_on_the_first_read_is_read_again() {
    let there = || Some(addr("https://example.org/"));
    let whole = vec!["https://example.org/".to_string()];
    assert_eq!(settle(addr(""), there), (whole.clone(), 1));
    assert_eq!(settle(look_at(&group(vec![]), || false), there), (whole.clone(), 1));
    assert_eq!(settle(addr("https://example.org/"), || None), (whole, 0));
}

/// Measured: on its first read an extension's popup has an empty area where its page is
/// about to be. Mutations, each red: an empty area is nothing → a vault's popup is over a
/// window that «shows» an ordinary page; any empty area is a page, or any popup without a
/// page has one → every window with a bubble is refused.
#[test]
fn an_empty_area_in_a_popup_is_a_page_not_there_yet() {
    let window = |popup: Vec<Element>| {
        let area = Element(Shape::Area, vec![]);
        let all = vec![Element(Shape::Popup, popup), page(Some("https://a.test/"), vec![]), area];
        look_at(&group(all), || false)
    };
    let early = || window(vec![group(vec![Element(Shape::Area, vec![])])]);
    let vault = || Some(window(vec![page(Some("chrome-extension://vault/"), vec![])]));
    assert_eq!(settle(early(), vault).0, ["https://a.test/", "chrome-extension://vault/"]);
    assert_eq!(settle(early(), || Some(early())).0, ["https://a.test/", ""]);
    let bubble = window(vec![Element(Shape::Area, vec![Element(Shape::Tab(false), vec![])]), group(vec![])]);
    assert_eq!(settle(bubble, || None), (vec!["https://a.test/".to_string()], 0));
}

/// Mutation: no bound on the pauses, or going on after a failed read → red.
#[test]
fn the_second_look_is_bounded() {
    let none = || Some(addr(""));
    assert_eq!(settle(addr(""), none), (vec![String::new()], 2));
    assert_eq!(settle(addr(""), || None).1, 1);
    // A first read that already used the time leaves none for another.
    let again = Cell::new(0);
    settled(addr(""), || { again.set(1); none() }, |_| {}, || PAGE_RETRY_UNTIL);
    assert_eq!(again.get(), 0);
    // A live view gives an answer two seconds.
    assert!(PAGE_BUDGET < Duration::from_secs(2));
}

#[test]
fn a_store_process_whose_lookup_failed_keeps_its_id() {
    let base = serde_json::json!({ "file": "mspaint", "path": "C:\\x\\mspaint.exe" });
    let out = protocol::packaged_by_id(base.clone(), "Microsoft.Paint_8wekyb3d8bbwe!App");
    assert_eq!(out["id"], "Microsoft.Paint_8wekyb3d8bbwe!App");
    assert_eq!(out["file"], "mspaint");
    assert!(out.get("names").is_none(), "no shown name was read");
    // Nothing readable stays nothing readable: the id never turns {} into an identity.
    assert_eq!(protocol::packaged_by_id(serde_json::json!({}), "A_x!App"), serde_json::json!({}));
    assert_eq!(protocol::packaged_by_id(base.clone(), ""), base);
}

#[test]
fn one_process_is_one_app_only_when_it_is_not_the_frame_host_or_the_ids_agree() {
    let calc = Some("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App");
    let clock = Some("Microsoft.WindowsAlarms_8wekyb3d8bbwe!App");
    // An ordinary process: its windows are its own, whatever an id says.
    assert!(protocol::same_store_app(false, None, None));
    assert!(protocol::same_store_app(false, calc, clock));
    // The frame host: one process for every Store app, so the id decides.
    assert!(protocol::same_store_app(true, calc, calc));
    assert!(!protocol::same_store_app(true, calc, clock));
    assert!(!protocol::same_store_app(true, calc, None), "an unreadable one is nobody's");
    assert!(!protocol::same_store_app(true, None, calc));
    assert!(!protocol::same_store_app(true, None, None), "two unreadable ones are not one app");
}
