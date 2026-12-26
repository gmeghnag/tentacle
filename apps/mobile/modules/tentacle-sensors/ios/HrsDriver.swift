// The standard Bluetooth Heart Rate Service driver (GATT 0x180D / 0x2A37, plus
// Battery 0x180F / 0x2A19 when offered) — any HR strap (docs/feat/mobile-sensors.md,
// Implementation — S4, Design 1). Parsing is `SensorCore` (tested on macOS);
// this file is the CoreBluetooth plumbing only.
//
// A channel is reported only once the strap SENT it: no `rr` channel for a strap
// that never sends RR, no `contact` channel for one whose contact bits say "not
// supported", and never a fabricated 0 (F-S4-9, F-S4-16).

import CoreBluetooth
import Foundation
import os

final class HrsDriver: NSObject, SensorDriver, CBPeripheralDelegate {
  static let id = "hrs"
  static let heartRateService = CBUUID(string: "180D")
  static let measurement = CBUUID(string: "2A37")
  static let batteryService = CBUUID(string: "180F")
  static let batteryLevel = CBUUID(string: "2A19")

  static var scanServices: [CBUUID] { [heartRateService] }

  static func matches(services: [CBUUID]) -> Bool {
    services.contains(heartRateService)
  }

  let peripheral: CBPeripheral
  let sensor: String
  private(set) var channels: [String] = []

  /// The measurement characteristic is subscribed (a foreground skips `start()`).
  var notifying: Bool {
    let service = peripheral.services?.first { $0.uuid == Self.heartRateService }
    return service?.characteristics?.contains { $0.uuid == Self.measurement && $0.isNotifying } == true
  }
  private weak var sink: SensorDriverSink?
  private var lastFlags: UInt8?
  private static let log = Logger(subsystem: "so.tentacle.app", category: "sensors")

  init(peripheral: CBPeripheral, sink: SensorDriverSink) {
    self.peripheral = peripheral
    self.sensor = "\(Self.id):\(peripheral.identifier.uuidString)"
    self.sink = sink
    super.init()
    peripheral.delegate = self
  }

  func start() {
    // A new link reports its channels afresh (the registry's `connected`
    // starts with none); a restored peripheral may already hold its services.
    channels = []
    lastFlags = nil
    peripheral.delegate = self
    if let services = peripheral.services, services.contains(where: { $0.uuid == Self.heartRateService }) {
      subscribe(services)
    } else {
      peripheral.discoverServices([Self.heartRateService, Self.batteryService])
    }
  }

  private func subscribe(_ services: [CBService]) {
    for service in services {
      if let found = service.characteristics, !found.isEmpty {
        enable(found)
      } else if service.uuid == Self.heartRateService {
        peripheral.discoverCharacteristics([Self.measurement], for: service)
      } else if service.uuid == Self.batteryService {
        peripheral.discoverCharacteristics([Self.batteryLevel], for: service)
      }
    }
  }

  private func enable(_ characteristics: [CBCharacteristic]) {
    for c in characteristics {
      if c.uuid == Self.measurement {
        // Restoration (F-S4-4): re-enable only what iOS did not keep on.
        if c.isNotifying {
          sink?.driverReady(self, channels: channels)
        } else {
          peripheral.setNotifyValue(true, for: c)
        }
      } else if c.uuid == Self.batteryLevel {
        peripheral.readValue(for: c)
        if c.properties.contains(.notify), !c.isNotifying { peripheral.setNotifyValue(true, for: c) }
      }
    }
  }

  private func on(_ channel: String) {
    guard !channels.contains(channel) else { return }
    channels.append(channel)
    sink?.driver(self, channelOn: channel)
  }

  // MARK: CBPeripheralDelegate (main queue: the central's queue)

  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    let services = peripheral.services ?? []
    guard services.contains(where: { $0.uuid == Self.heartRateService }) else {
      sink?.driver(self, failed: error == nil ? "no-heart-rate-service" : "discovery-failed")
      return
    }
    subscribe(services)
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    enable(service.characteristics ?? [])
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor c: CBCharacteristic, error: Error?) {
    guard c.uuid == Self.measurement else { return }
    if c.isNotifying {
      sink?.driverReady(self, channels: channels)
    } else {
      sink?.driver(self, failed: "notify-refused")
    }
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor c: CBCharacteristic, error: Error?) {
    guard error == nil, let value = c.value else { return }
    let at = Int64((Date().timeIntervalSince1970 * 1000).rounded())
    if c.uuid == Self.batteryLevel {
      guard let pct = SensorCore.parseBattery([UInt8](value)) else {
        sink?.driverMalformed(self)
        return
      }
      on("battery")
      sink?.driver(self, sample: "battery", value: pct, at: at)
      return
    }
    guard c.uuid == Self.measurement else { return }
    guard let m = SensorCore.parseHRM([UInt8](value)) else {
      sink?.driverMalformed(self)
      return
    }
    if m.flags != lastFlags {
      // The device check for F-S4-16 reads this line in Console.app (flags only,
      // no heart data).
      Self.log.info("0x2A37 flags \(m.flags, format: .hex, privacy: .public)")
      lastFlags = m.flags
    }
    // Channels first, so an `info` built at this sample already lists them.
    on("hr")
    if m.contact != nil { on("contact") }
    if !m.rr1024.isEmpty { on("rr") }
    sink?.driver(self, sample: "hr", value: m.hr, at: at)
    if let contact = m.contact { sink?.driver(self, sample: "contact", value: contact ? 1 : 0, at: at) }
    // Every RR value of one notification gets the notification's time, in the
    // strap's order (rev 1: no beat time is reconstructed).
    for rr in m.rrMs { sink?.driver(self, sample: "rr", value: rr, at: at) }
  }
}
