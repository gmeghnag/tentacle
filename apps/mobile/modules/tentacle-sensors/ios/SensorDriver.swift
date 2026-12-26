// One driver per kind of device (docs/feat/mobile-sensors.md Design §1). A driver
// speaks one GATT dialect and emits NORMALISED facts only; nothing above it knows
// which device it is. S4 ships ONE driver, `HrsDriver` (0x180D). The Polar SDK
// driver is S7 (owner Q12).
//
// Shape drift from the umbrella's `async` sketch: CoreBluetooth delivers on the
// main queue, the hub's one owner (F-S4-14), so a driver is a plain delegate
// that calls back into the hub on that queue — no executor hops.

import CoreBluetooth

/// What a driver reports to the hub. Always called on the main queue.
protocol SensorDriverSink: AnyObject {
  /// Subscribed: the device can stream these channels so far.
  func driverReady(_ driver: SensorDriver, channels: [String])
  /// One sample (several values of one notification share its arrival time).
  func driver(_ driver: SensorDriver, sample channel: String, value: Int, at ms: Int64)
  /// A channel is first seen on this link (e.g. RR, or contact bits set).
  func driver(_ driver: SensorDriver, channelOn channel: String)
  /// A notification that did not parse (counted, never a crash, F-S4-10).
  func driverMalformed(_ driver: SensorDriver)
  /// The device lacks what this driver needs.
  func driver(_ driver: SensorDriver, failed reason: String)
}

protocol SensorDriver: AnyObject {
  /// The driver id, the prefix of the sensor id (`"hrs"`).
  static var id: String { get }
  /// The services a (foreground) scan filters on.
  static var scanServices: [CBUUID] { get }
  /// Whether an advertisement's services name this driver's device.
  static func matches(services: [CBUUID]) -> Bool

  var peripheral: CBPeripheral { get }
  /// `"<driver>:<hardware id>"` (`packages/protocol/src/sensor.ts`).
  var sensor: String { get }
  /// The channels seen on this link so far.
  var channels: [String] { get }
  /// Subscribed to its measurement (a foreground skips `start()` then).
  var notifying: Bool { get }
  /// After a connect or a restoration: discover what is missing and subscribe.
  func start()
}
