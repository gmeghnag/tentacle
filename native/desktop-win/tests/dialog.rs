//! docs/fix/desktop-sheet-dialog.md D3 (T8): which dialog button an input would
//! press, row by row, over a tree of plain nodes. Runs on any host.
use std::cell::RefCell;
use std::rc::{Rc, Weak};

use tentacle_desktop::dialog::{
    allowed, dialog_choice, is_cancel_button, press_of_chord, press_of_mouse,
    may_open_for, press_of_text, run_chords, settled, waits_for_focus, Button, Choice, Element, Press,
    DIALOG_MAX_NODES, FILE_PANEL,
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
        matches!(self.0.kind, "dialog" | "file panel")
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
    /// The fixture's ids are the Win32 ones: 2 is Cancel.
    fn is_cancel(&self) -> bool {
        is_cancel_button("Win32", &self.identifier())
    }
    fn label(&self) -> String {
        self.0.label.split('#').next().unwrap_or_default().to_string()
    }
    /// «title#id».
    fn identifier(&self) -> String {
        self.0.label.split_once('#').map(|(_, id)| id.to_string()).unwrap_or_default()
    }
    fn is_file_panel(&self) -> bool {
        self.0.kind == "file panel"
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

/// «Eliminare il file?»: Elimina (no id), Annulla (the default, id 2), a field, a
/// close button. No title is English: none may matter.
fn scene() -> Scene {
    let delete = build("button", "Elimina", false, Some((0.0, 0.0, 50.0, 20.0)), vec![]);
    let cancel = build("button", "Annulla#2", true, None, vec![]);
    let field = node("field", "Name", vec![]);
    let close = node("button", "Close", vec![]);
    let dialog = node(
        "dialog",
        "Confirm",
        vec![
            node("title bar", "", vec![close.clone()]),
            node("text", "Eliminare il file?", vec![]),
            node("list", "", vec![node("button", "a file", vec![])]),
            node("group", "", vec![field.clone(), delete.clone(), cancel.clone()]),
        ],
    );
    Scene { dialog, delete, cancel, field, close }
}

fn presses(press: Press, at: Option<&Node>, focused: Option<&Node>, window: Option<&Node>) -> Option<Vec<String>> {
    dialog_choice(press, || at.cloned(), || focused.cloned(), || window.cloned())
        .map(|choice| choice.presses.into_iter().map(|button| button.label).collect())
}

fn labels(names: &[&str]) -> Option<Vec<String>> {
    Some(names.iter().map(|name| name.to_string()).collect())
}

const POINT: Press = Press::Pointer { x: 10.0, y: 10.0 };
const ENTER: Press = Press::Enter;

#[test]
fn a_click_presses_the_button_at_its_point_and_nothing_else() {
    let s = scene();
    assert_eq!(presses(POINT, Some(&s.delete), None, None), labels(&["Elimina"]));
    assert_eq!(presses(Press::Pointer { x: 90.0, y: 90.0 }, Some(&s.field), None, None), None);
    // The container is answered: the button's own frame still counts.
    assert_eq!(presses(POINT, Some(&s.dialog), None, None), labels(&["Elimina"]));
    // The title bar's buttons choose nothing; nor does an ordinary window's button.
    assert_eq!(presses(Press::Pointer { x: 90.0, y: 90.0 }, Some(&s.close), None, None), None);
    let plain = node("button", "Delete", vec![]);
    let window = node("window", "", vec![plain.clone()]);
    assert_eq!(presses(POINT, Some(&plain), None, Some(&window)), None);
    // Nothing readable under the pointer, a dialog up: any of its buttons.
    assert_eq!(presses(POINT, None, None, Some(&s.dialog)), labels(&["Elimina", "Annulla"]));
}

#[test]
fn enter_presses_the_focused_button_else_the_default_one() {
    let s = scene();
    assert_eq!(presses(ENTER, None, Some(&s.delete), None), labels(&["Elimina"]));
    assert_eq!(presses(ENTER, None, Some(&s.field), None), labels(&["Annulla"]));
    let only = node("dialog", "", vec![node("button", "Yes", vec![]), node("button", "No", vec![])]);
    assert_eq!(presses(ENTER, None, None, Some(&only)), labels(&["Yes", "No"]));
}

#[test]
fn letters_are_mnemonics_outside_a_text_field() {
    let s = scene();
    let typed = |newline| Press::Text { newline };
    assert_eq!(presses(typed(false), None, Some(&s.field), None), None);
    assert_eq!(presses(typed(true), None, Some(&s.field), None), labels(&["Annulla"]));
    assert_eq!(presses(typed(false), None, Some(&s.cancel), None), labels(&["Elimina", "Annulla"]));
    assert_eq!(presses(typed(false), None, None, Some(&s.dialog)), labels(&["Elimina", "Annulla"]));
    assert_eq!(presses(Press::Space, None, Some(&s.delete), None), labels(&["Elimina"]));
    assert_eq!(presses(Press::Space, None, Some(&s.field), None), None);
    // Not known to be in the dialog that is up: any of its buttons.
    assert_eq!(presses(Press::Space, None, None, Some(&s.dialog)), labels(&["Elimina", "Annulla"]));
    assert_eq!(presses(Press::Chord, None, Some(&s.field), None), labels(&["Elimina", "Annulla"]));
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

fn button(label: &str, id: &str, cancel: bool) -> Button {
    Button { label: label.to_string(), id: id.to_string(), default: false, cancel }
}

/// The facts the TS rule reads: ids and roles, whatever the titles say.
/// Mutation: report a title as the id, or leave `cancel` false → red.
#[test]
fn a_choice_reports_ids_roles_and_how_many_buttons_there_are() {
    let s = scene();
    let found = |press, focused: &Node| {
        dialog_choice(press, || None, || Some(focused.clone()), || None).expect("a choice")
    };
    let cancel = Button { default: true, ..button("Annulla", "2", true) };
    assert_eq!(
        found(Press::Chord, &s.field),
        Choice {
            dialog: String::new(),
            buttons: 2,
            presses: vec![button("Elimina", "", false), cancel.clone()],
            text: "Eliminare il file?".to_string(),
        }
    );
    // One button pressed: the dialog still has two.
    let enter = found(Press::Enter, &s.field);
    assert_eq!((enter.buttons, enter.presses), (2, vec![cancel]));
    let ok = node("button", "Va bene#2", vec![]);
    let alert = node("dialog", "", vec![ok.clone()]);
    assert_eq!(found(Press::Enter, &alert).buttons, 1);
    // Too large to read whole: how many is not known, even for a focused button.
    let mut children = vec![ok.clone()];
    children.extend((0..=DIALOG_MAX_NODES).map(|_| node("group", "", vec![])));
    let large = node("dialog", "", children);
    assert_eq!(found(Press::Enter, &ok).buttons, 0);
    assert_eq!(found(Press::Chord, &large).buttons, 0);
    let panel = node("file panel", "", vec![node("button", "Salva#1", vec![])]);
    assert_eq!(found(Press::Chord, &panel).dialog, FILE_PANEL);
}

/// Each row was read off a real dialog of that toolkit.
#[test]
fn cancel_comes_from_the_toolkit_never_from_a_title() {
    for (framework, id) in [
        ("Win32", "2"),
        ("DirectUI", "CommandButton_2"),
        ("XAML", "CloseButton"),
    ] {
        assert!(is_cancel_button(framework, id), "{framework}");
    }
    for (framework, id) in [
        ("Win32", "7"),
        ("DirectUI", "CommandButton_7"),
        ("XAML", "SecondaryButton"),
        ("WPF", "Cancel"),
        ("WinForm", "328710"),
        // A page writes its own ids: they prove nothing.
        ("Chrome", "2"),
        ("Chrome", "CloseButton"),
        ("", "2"),
    ] {
        assert!(!is_cancel_button(framework, id), "{framework} {id}");
    }
}

#[test]
fn only_the_named_buttons_pass() {
    let of = |presses: &[Button]| Choice {
        buttons: 3,
        presses: presses.to_vec(),
        ..Choice::default()
    };
    let (save, delete, cancel) =
        (button("Salva", "6", false), button("Elimina", "7", false), button("Annulla", "2", true));
    assert!(allowed(None, None));
    assert!(allowed(
        Some(&of(&[save.clone(), delete.clone()])),
        Some(&of(&[delete.clone(), save.clone()]))
    ));
    assert!(allowed(Some(&of(&[])), Some(&of(&[]))));
    let found = of(&[delete.clone()]);
    assert!(allowed(Some(&Choice { text: "shown".to_string(), ..found.clone() }), Some(&found)));
    assert!(!allowed(Some(&found), None));
    assert!(!allowed(Some(&found), Some(&of(&[cancel]))));
    assert!(!allowed(Some(&of(&[])), None));
    // Every fact counts: the decision was made on all of them.
    for other in [
        Choice { buttons: 1, ..found.clone() },
        Choice { dialog: FILE_PANEL.to_string(), ..found.clone() },
        of(&[Button { id: "2".to_string(), ..delete.clone() }]),
        of(&[Button { cancel: true, ..delete.clone() }]),
        of(&[Button { default: true, ..delete.clone() }]),
        of(&[Button { label: "Salva".to_string(), ..delete.clone() }]),
        of(&[delete.clone(), delete]),
    ] {
        assert!(!allowed(Some(&found), Some(&other)), "{other:?}");
    }
    // The dialog closed meanwhile: the approved press must not hit what was under it.
    assert!(!allowed(None, Some(&found)));
}

#[test]
fn a_chord_list_stops_before_the_refused_one_and_spends_its_name() {
    let delete = Choice {
        buttons: 2,
        presses: vec![button("Elimina", "7", false)],
        ..Choice::default()
    };
    let run = |chords: &[&str], named: Option<&Choice>| {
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
    assert_eq!(run(&["down", "down", "enter", "down"], None), (2, Some(2)));
    assert_eq!(run(&["enter", "down"], Some(&delete)), (2, None));
    assert_eq!(run(&["enter", "enter"], Some(&delete)), (1, Some(1)));
}

#[test]
fn a_tab_is_waited_for_only_when_a_space_follows() {
    let waits = |chords: &[&str]| -> Vec<bool> {
        let chords: Vec<String> = chords.iter().map(|chord| chord.to_string()).collect();
        (0..chords.len()).map(|index| waits_for_focus(&chords, index)).collect()
    };
    assert_eq!(waits(&["tab", "shift+tab", "space", "tab"]), [true, true, false, false]);
    assert_eq!(waits(&["tab", "enter"]), [false, false]);
    assert_eq!(waits(&["ctrl+tab", "down", "space"]), [false, false, false]);
}

#[test]
fn a_focus_that_moves_late_is_waited_for_and_one_that_never_does_is_told() {
    let (mut reads, mut pauses) = (0, 0);
    let late = settled(|| { reads += 1; reads == 8 }, || pauses += 1);
    assert_eq!((late, reads, pauses), (true, 8, 7));
    assert!(!settled(|| false, || {}));
}

/// `DesktopDialogNamed` both ways: what a refusal reports is what a request names.
#[test]
fn the_refusal_s_facts_are_the_ones_a_request_names() {
    let found = Choice {
        dialog: FILE_PANEL.to_string(),
        buttons: 3,
        presses: vec![button("Elimina", "7", false), button("Annulla", "2", true)],
        text: "Sicuro?".to_string(),
    };
    let line = protocol::dialog_choice_line(1, "m", Some(&found), Some(2));
    let value: serde_json::Value = serde_json::from_str(&line).expect("JSON");
    let choice = value["error"]["choice"].clone();
    assert_eq!(
        choice,
        serde_json::json!({
            "dialog": "save-panel",
            "buttons": 3,
            "presses": [
                { "label": "Elimina", "id": "7", "default": false, "cancel": false },
                { "label": "Annulla", "id": "2", "default": false, "cancel": true },
            ],
            "text": "Sicuro?",
            "done": 2,
        })
    );
    let named = |choice: &serde_json::Value| {
        let line = serde_json::json!({
            "id": 1, "op": "input", "token": "t", "window": "64",
            "input": { "kind": "keys", "chords": ["enter"], "choice": choice },
        });
        let parsed = protocol::parse(&line.to_string()).expect("a request");
        let Request::Input { choice, .. } = parsed.request else { panic!("not an input") };
        choice
    };
    assert!(allowed(Some(&found), named(&choice).as_ref()));
    // A request that leaves a fact out names nothing, so it presses nothing.
    for fact in ["dialog", "buttons", "presses"] {
        let mut less = choice.clone();
        less.as_object_mut().expect("an object").remove(fact);
        assert_eq!(named(&less), None, "{fact}");
    }
    for fact in ["label", "id", "default", "cancel"] {
        let mut less = choice.clone();
        less["presses"][0].as_object_mut().expect("an object").remove(fact);
        assert_eq!(named(&less), None, "{fact}");
    }
}

#[test]
fn which_keys_wait_for_a_dialog_the_key_before_them_may_have_opened() {
    for before in ["ctrl+w", "alt+down", "enter", "space", "forwarddelete", "f2", "esc", "x", "tab"] {
        assert!(may_open_for(before, "enter"), "{before}");
        assert!(!may_open_for(before, "down"), "down presses no button: {before}");
    }
    for before in ["down", "shift+left", "home", "pagedown"] {
        assert!(!may_open_for(before, "enter"), "{before} only moves");
    }
    assert!(may_open_for("ctrl+w", "n"));
    assert!(!may_open_for("h", "e"), "a word typed key by key is not slowed down");
}
