// Creates the hub's central at launch, before iOS delivers a restored state to
// it (docs/feat/mobile-sensors.md, Implementation — S4, Design 3, F-S4-4).
// Only when the bundle declares `bluetooth-central` (F-S4-17: no restoration
// to receive otherwise), and only for a relaunch by Bluetooth or a person who
// already paired a sensor — creating a central is what shows the iOS prompt,
// which must follow a user action (F-S4-2).

import ExpoModulesCore
import UIKit

public class TentacleSensorsAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    guard SensorHub.backgroundDeclared else { return true }
    let woken = launchOptions?[.bluetoothCentrals] != nil
    if woken || SensorHub.hasPairedSensors { SensorHub.shared.launch() }
    return true
  }
}
