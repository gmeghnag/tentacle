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

    OnCreate { DispatchQueue.main.async { SensorHub.shared.attach(self) } }
    OnStartObserving { DispatchQueue.main.async { SensorHub.shared.setObserving(true) } }
    OnStopObserving { DispatchQueue.main.async { SensorHub.shared.setObserving(false) } }
  }

  func hubEvent(_ name: String, _ body: [String: Any]) {
    sendEvent(name, body)
  }
}
