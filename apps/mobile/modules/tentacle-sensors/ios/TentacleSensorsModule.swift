// The Expo glue over SensorHub (docs/feat/mobile-sensors.md, Implementation — S4,
// Design 2): the JS surface `sensor-native-expo.ts` adapts to the `SensorPort`.
// No logic here — argument passing and events only. Every function runs on the
// MAIN queue, the hub's one owner (F-S4-14); there is no synchronous function,
// whose body would run on the JS thread.

import ExpoModulesCore

public class TentacleSensorsModule: Module, SensorHubSink {
  public func definition() -> ModuleDefinition {
    Name("TentacleSensors")

    Events("state", "discovered", "link", "info", "batches")

    AsyncFunction("state") { (ask: Bool) -> [String: Any] in
      SensorHub.shared.snapshot(ask: ask, forJS: true)
    }.runOnQueue(.main)

    AsyncFunction("scan") { (on: Bool) in
      SensorHub.shared.scan(on)
    }.runOnQueue(.main)

    AsyncFunction("pair") { (peripheralId: String) in
      SensorHub.shared.pair(peripheralId)
    }.runOnQueue(.main)

    AsyncFunction("forget") { (sensor: String) in
      SensorHub.shared.forget(sensor)
    }.runOnQueue(.main)

    AsyncFunction("setRecording") { (on: Bool) in
      SensorHub.shared.setRecording(on)
    }.runOnQueue(.main)

    AsyncFunction("drain") { () -> [String: Any] in
      SensorHub.shared.drain()
    }.runOnQueue(.main)

    // S5 Design 6: the outbox's file protection, set EXPLICITLY (the class the
    // umbrella requires, and the strongest that still lets a locked phone write),
    // plus excluded from backup. Returns what the file system reads back. The
    // simulator has no Data Protection: there it proves the plumbing only.
    // A missing path is created ONLY for the directory call (`createDirectory`):
    // for a file, a missing path is an error, never a directory under the
    // file's name (Review — S5, second reviewer, finding 1).
    AsyncFunction("protect") { (uri: String, createDirectory: Bool) -> [String: Any] in
      let url = URL(string: uri) ?? URL(fileURLWithPath: uri)
      var target = url.isFileURL ? url : URL(fileURLWithPath: uri)
      let fm = FileManager.default
      var isDir: ObjCBool = false
      if !fm.fileExists(atPath: target.path, isDirectory: &isDir) {
        guard createDirectory else {
          throw NSError(
            domain: "TentacleSensors", code: 2,
            userInfo: [NSLocalizedDescriptionKey: "protect: no file at \(target.path)"])
        }
        try fm.createDirectory(at: target, withIntermediateDirectories: true)
      }
      try fm.setAttributes(
        [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
        ofItemAtPath: target.path)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try target.setResourceValues(values)
      let attrs = try fm.attributesOfItem(atPath: target.path)
      let protection = (attrs[.protectionKey] as? FileProtectionType)?.rawValue ?? "none"
      let excluded = (try? target.resourceValues(forKeys: [.isExcludedFromBackupKey]))?
        .isExcludedFromBackup ?? false
      return ["protection": protection, "excludedFromBackup": excluded]
    }.runOnQueue(.main)

    OnCreate { DispatchQueue.main.async { SensorHub.shared.attach(self) } }
    OnStartObserving { DispatchQueue.main.async { SensorHub.shared.setObserving(true) } }
    OnStopObserving { DispatchQueue.main.async { SensorHub.shared.setObserving(false) } }
  }

  func hubEvent(_ name: String, _ body: [String: Any]) {
    sendEvent(name, body)
  }
}
