// A window with an alert sheet on it (`nested`: and a second sheet on that one),
// for the real-helper contract test (docs/fix/desktop-sheet-dialog.md T3). It
// prints what happened to IT, so the test proves that a click landed:
//   window <number>     the document window, once its last sheet is up
//   pressed <button>    the button of the last sheet
// Its titles are Japanese: nothing but the person may depend on a title.
import AppKit

setvbuf(stdout, nil, _IOLBF, 0)
let nested = CommandLine.arguments.contains("nested")

final class Fixture: NSObject, NSApplicationDelegate {
    private var window: NSWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let window = NSWindow(
            contentRect: NSRect(x: 300, y: 300, width: 640, height: 460),
            styleMask: [.titled, .closable], backing: .buffered, defer: false
        )
        window.title = "SheetFixture"
        window.isReleasedWhenClosed = false
        self.window = window
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        let outer = sheet(on: window, last: !nested)
        if nested { _ = sheet(on: outer, last: true) }
        // After the sheets' own animation, so a frame read now stays true.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { print("window \(window.windowNumber)") }
    }

    private func sheet(on parent: NSWindow, last: Bool) -> NSWindow {
        let alert = NSAlert()
        alert.messageText = last ? "この書類を保存しますか?" : "外側"
        for name in last ? ["保存", "キャンセル", "削除"] : ["外側"] { alert.addButton(withTitle: name) }
        // AppKit gives Escape only to a title it knows as Cancel in the app's own language.
        if last { alert.buttons[1].keyEquivalent = "\u{1b}" }
        alert.beginSheetModal(for: parent) { answer in
            let index = answer.rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
            let pressed = alert.buttons.indices.contains(index) ? alert.buttons[index].title : "nothing"
            print("pressed \(pressed)")
        }
        return alert.window
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let fixture = Fixture()
app.delegate = fixture
app.run()
