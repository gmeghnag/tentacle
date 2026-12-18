import ApplicationServices
import Foundation

/// feat/never-capture-origins, owner 2026-12-18: ONE time-boxed idea for a browser
/// that gives no address (Firefox: its accessibility engine seems asleep until a
/// client asks). It is the ONLY write the helper makes outside its input surface, so
/// it has a file of its own and `scripts/test/desktop-helper-readonly.test.ts` names
/// it: the one attribute is `AXEnhancedUserInterface`, nothing else.
///
/// If the live measurement shows it does not work, this file, `WakeLedger` and
/// `PageRead.isNearlyEmpty` are removed (docs/feat/never-capture-origins.md).

/// Ask an application to build its accessibility tree (`AXEnhancedUserInterface`,
/// the switch assistive tools use; Gecko builds nothing until a client says so).
/// Applied to a recognised browser whose tree is nearly empty, never by name, and
/// at most once per process. Side effects (docs/feat/never-capture-origins.md): the
/// setting stays in that browser until it quits; some apps animate their windows
/// more slowly while it is on. It posts no input and moves nothing. A value that
/// is already on is left alone.
func wakeAccessibility(pid: pid_t) {
    guard wakeLedger.claim(pid: pid) else { return }
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, AX_MESSAGING_TIMEOUT_SECONDS)
    var current: CFTypeRef?
    if AXUIElementCopyAttributeValue(application, "AXEnhancedUserInterface" as CFString, &current)
        == .success,
       (current as? Bool) == true
    {
        return
    }
    _ = AXUIElementSetAttributeValue(application, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
}
