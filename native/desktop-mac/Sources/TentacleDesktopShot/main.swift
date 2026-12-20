import AppKit
import ScreenCaptureKit

/// One picture of one window, as PNG on stdout, then exit
/// (docs/feat/desktop-whole-pc.md, P2).
///
/// `tentacle-desktop-shot <window id> <width> <height> <seconds>`
///
/// Why a program of its own: macOS keeps ONE connection to its capture service per
/// code identity, and gives it up only when the process ends. Two helpers that both
/// held it took it from each other without end, and neither answered. This program
/// has another identity than the helper, holds the connection for one picture, and
/// runs one at a time (`ShotProgram`), so it can disturb nobody. The helper starts it,
/// so it works under the helper's Screen Recording grant, and it does nothing else.

let words = CommandLine.arguments.dropFirst().compactMap { Int($0) }
guard words.count == 4, let id = CGWindowID(exactly: words[0]), words[1] > 0, words[2] > 0, words[3] > 0
else { exit(64) }
// It ends by itself even if the helper that started it is gone: its turn ends with it.
signal(SIGALRM, SIG_DFL)
alarm(UInt32(words[3]))
// ScreenCaptureKit needs the window server connection AppKit makes.
_ = NSApplication.shared

/// Exit codes: 0 a picture, 3 no such window, 4 the capture failed.
Task.detached {
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
        guard let window = content.windows.first(where: { $0.windowID == id }) else { exit(3) }
        let configuration = SCStreamConfiguration()
        configuration.width = words[1]
        configuration.height = words[2]
        configuration.showsCursor = false
        configuration.scalesToFit = true
        let image = try await SCScreenshotManager.captureImage(
            contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: configuration
        )
        guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
        else { exit(4) }
        try FileHandle.standardOutput.write(contentsOf: png)
        exit(0)
    } catch {
        exit(4)
    }
}
dispatchMain()
