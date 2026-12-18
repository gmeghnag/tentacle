//! docs/fix/desktop-sheet-dialog.md D3 (T8): which dialog button an input would
//! press, row by row, over a tree of plain nodes. Runs on any host.
use std::cell::RefCell;
use std::rc::{Rc, Weak};

use tentacle_desktop::dialog::{
    allowed, dialog_choice, press_of_chord, press_of_mouse, press_of_text, run_chords, Choice,
    Element, Press, DIALOG_MAX_NODES,
};
use tentacle_desktop::protocol::{self, MouseAction, Request};

struct Inner {
    kind: &'static str,
    label: String,
    default: bool,
    frame: Option<(f64, f64, f64, f64)>,
    parent: RefCell<Weak<Inner>>,
    children: Vec<Node>,
}

#[derive(Clone)]
struct Node(Rc<Inner>);

fn build(
    kind: &'static str,
    label: &str,
    default: bool,
    frame: Option<(f64, f64, f64, f64)>,
    children: Vec<Node>,
) -> Node {
    let parent = RefCell::new(Weak::new());
    let node = Node(Rc::new(Inner { kind, label: label.to_string(), default, frame, parent, children }));
    for child in &node.0.children {
        *child.0.parent.borrow_mut() = Rc::downgrade(&node.0);
    }
    node
}

fn node(kind: &'static str, label: &str, children: Vec<Node>) -> Node {
    build(kind, label, false, None, children)
}

impl Element for Node {
    fn is_dialog(&self) -> bool {
        self.0.kind == "dialog"
    }
    fn is_button(&self) -> bool {
        self.0.kind == "button"
    }
    fn is_apart(&self) -> bool {
        matches!(self.0.kind, "title bar" | "list")
    }
    fn is_static_text(&self) -> bool {
        self.0.kind == "text"
    }
    fn is_text_field(&self) -> bool {
        self.0.kind == "field"
    }
    fn is_default(&self) -> bool {
        self.0.default
    }
    fn label(&self) -> String {
        self.0.label.clone()
    }
    fn contains(&self, x: f64, y: f64) -> bool {
        self.0.frame.is_some_and(|(l, t, w, h)| x >= l && x < l + w && y >= t && y < t + h)
    }
    fn parent(&self) -> Option<Self> {
        self.0.parent.borrow().upgrade().map(Node)
    }
    fn children(&self) -> Vec<Self> {
        self.0.children.clone()
    }
}

struct Scene {
    dialog: Node,
    delete: Node,
    cancel: Node,
    field: Node,
    close: Node,
}

/// «Delete this file?»: Delete, Cancel (the default), a field, a close button.
fn scene() -> Scene {
    let delete = build("button", "Delete", false, Some((0.0, 0.0, 50.0, 20.0)), vec![]);
    let cancel = build("button", "Cancel", true, None, vec![]);
    let field = node("field", "Name", vec![]);
    let close = node("button", "Close", vec![]);
    let dialog = node(
        "dialog",
        "Confirm",
        vec![
            node("title bar", "", vec![close.clone()]),
            node("text", "Delete this file?", vec![]),
            node("list", "", vec![node("button", "a file", vec![])]),
            node("group", "", vec![field.clone(), delete.clone(), cancel.clone()]),
        ],
    );
    Scene { dialog, delete, cancel, field, close }
}

fn presses(press: Press, at: Option<&Node>, focused: Option<&Node>, window: Option<&Node>) -> Option<Vec<String>> {
    dialog_choice(press, || at.cloned(), || focused.cloned(), || window.cloned())
        .map(|choice| choice.presses)
}

fn labels(names: &[&str]) -> Option<Vec<String>> {
    Some(names.iter().map(|name| name.to_string()).collect())
}

const POINT: Press = Press::Pointer { x: 10.0, y: 10.0 };
const ENTER: Press = Press::Enter;

#[test]
fn a_click_presses_the_button_at_its_point_and_nothing_else() {
    let s = scene();
    assert_eq!(presses(POINT, Some(&s.delete), None, None), labels(&["Delete"]));
    assert_eq!(presses(Press::Pointer { x: 90.0, y: 90.0 }, Some(&s.field), None, None), None);
    // The container is answered: the button's own frame still counts.
    assert_eq!(presses(POINT, Some(&s.dialog), None, None), labels(&["Delete"]));
    // The title bar's buttons choose nothing; nor does an ordinary window's button.
    assert_eq!(presses(Press::Pointer { x: 90.0, y: 90.0 }, Some(&s.close), None, None), None);
    let plain = node("button", "Delete", vec![]);
    let window = node("window", "", vec![plain.clone()]);
    assert_eq!(presses(POINT, Some(&plain), None, Some(&window)), None);
    // Nothing readable under the pointer, a dialog up: any of its buttons.
    assert_eq!(presses(POINT, None, None, Some(&s.dialog)), labels(&["Delete", "Cancel"]));
}

#[test]
fn enter_presses_the_focused_button_else_the_default_one() {
    let s = scene();
    assert_eq!(presses(ENTER, None, Some(&s.delete), None), labels(&["Delete"]));
    assert_eq!(presses(ENTER, None, Some(&s.field), None), labels(&["Cancel"]));
    let only = node("dialog", "", vec![node("button", "Yes", vec![]), node("button", "No", vec![])]);
    assert_eq!(presses(ENTER, None, None, Some(&only)), labels(&["Yes", "No"]));
}

#[test]
fn letters_are_mnemonics_outside_a_text_field() {
    let s = scene();
    let typed = |newline| Press::Text { newline };
    assert_eq!(presses(typed(false), None, Some(&s.field), None), None);
    assert_eq!(presses(typed(true), None, Some(&s.field), None), labels(&["Cancel"]));
    assert_eq!(presses(typed(false), None, Some(&s.cancel), None), labels(&["Delete", "Cancel"]));
    assert_eq!(presses(typed(false), None, None, Some(&s.dialog)), labels(&["Delete", "Cancel"]));
    assert_eq!(presses(Press::Space, None, Some(&s.delete), None), labels(&["Delete"]));
    assert_eq!(presses(Press::Space, None, Some(&s.field), None), None);
    assert_eq!(presses(Press::Chord, None, Some(&s.field), None), labels(&["Delete", "Cancel"]));
}

#[test]
fn which_inputs_reach_a_button_at_all() {
    assert_eq!(press_of_chord("enter"), Some(Press::Enter));
    assert_eq!(press_of_chord("space"), Some(Press::Space));
    assert_eq!(press_of_chord("alt+d"), Some(Press::Chord));
    assert_eq!(press_of_chord("ctrl+enter"), Some(Press::Chord));
    assert_eq!(press_of_chord("d"), Some(Press::Text { newline: false }));
    for chord in ["esc", "tab", "down", "shift+tab"] {
        assert_eq!(press_of_chord(chord), None, "{chord}");
    }
    assert_eq!(press_of_text("a\nb"), Press::Text { newline: true });
    for action in [MouseAction::Click, MouseAction::Double, MouseAction::Drag] {
        assert_eq!(press_of_mouse(action, 10.0, 10.0), Some(POINT));
    }
    for action in [MouseAction::Move, MouseAction::Right, MouseAction::Scroll] {
        assert_eq!(press_of_mouse(action, 10.0, 10.0), None);
    }
}

#[test]
fn a_dialog_too_large_to_read_is_unreadable_not_partly_read() {
    let mut children = vec![node("button", "Cancel", vec![])];
    children.extend((0..=DIALOG_MAX_NODES).map(|_| node("group", "", vec![])));
    let dialog = node("dialog", "", children);
    assert_eq!(presses(Press::Chord, None, Some(&dialog), None), labels(&[]));
}

#[test]
fn only_the_named_buttons_pass() {
    let found = |names: &[&str]| Choice {
        presses: names.iter().map(|name| name.to_string()).collect(),
        text: String::new(),
    };
    let named = |names: &[&str]| labels(names).unwrap_or_default();
    assert!(allowed(None, None));
    assert!(allowed(Some(&found(&["Save", "Delete"])), Some(&named(&["Delete", "Save"]))));
    assert!(allowed(Some(&found(&[])), Some(&named(&[]))));
    assert!(!allowed(Some(&found(&["Delete"])), None));
    assert!(!allowed(Some(&found(&["Delete"])), Some(&named(&["Cancel"]))));
    assert!(!allowed(Some(&found(&[])), None));
    // The dialog closed meanwhile: the approved press must not hit what was under it.
    assert!(!allowed(None, Some(&named(&["Delete"]))));
}

#[test]
fn a_chord_list_stops_before_the_refused_one_and_spends_its_name() {
    let delete = Choice { presses: vec!["Delete".to_string()], text: String::new() };
    let run = |chords: &[&str], named: Option<&[String]>| {
        let chords: Vec<String> = chords.iter().map(|chord| chord.to_string()).collect();
        let mut posted = 0;
        let stopped = run_chords(
            &chords,
            named,
            |chord| Ok::<_, ()>((chord == "enter").then(|| delete.clone())),
            |_, _| {
                posted += 1;
                Ok(())
            },
        );
        (posted, stopped.ok().flatten().map(|(done, _)| done))
    };
    let name = ["Delete".to_string()];
    assert_eq!(run(&["down", "down", "enter", "down"], None), (2, Some(2)));
    assert_eq!(run(&["enter", "down"], Some(&name)), (2, None));
    assert_eq!(run(&["enter", "enter"], Some(&name)), (1, Some(1)));
}

#[test]
fn the_wire_names_the_buttons_and_the_refusal_carries_them() {
    let parsed = protocol::parse(
        r#"{"id":1,"op":"input","token":"t","window":"64","input":{"kind":"keys","chords":["enter"],"choice":{"presses":["Delete"]}}}"#,
    )
    .expect("a request");
    let Request::Input { choice, .. } = parsed.request else { panic!("not an input") };
    assert_eq!(choice, labels(&["Delete"]));
    let found = Choice { presses: vec!["Delete".to_string()], text: "Sure?".to_string() };
    let line = protocol::dialog_choice_line(1, "m", Some(&found), Some(2));
    let value: serde_json::Value = serde_json::from_str(&line).expect("JSON");
    assert_eq!(
        value["error"],
        serde_json::json!({
            "code": "dialog_choice",
            "message": "m",
            "choice": { "presses": ["Delete"], "text": "Sure?", "done": 2 },
        })
    );
}
