// The app's ONE CoreBluetooth central (docs/feat/mobile-sensors.md,
// Implementation — S4, Design 1). It owns the paired peripherals, their drivers,
// the bounded native buffer (`Batcher`) and the flush to JS. It decides nothing
// beyond BLE mechanics: no bounds, zones, folds, retention or upload (those are
// TS, `@tentacle/core` and S5).
//
// Threading (F-S4-14): the MAIN queue is the one owner of every field here. The
// central is created on it, the flush timer fires on it, every Expo function is
// `.runOnQueue(.main)`, and every entry point asserts it.
//
// Restoration (F-S4-17): the restore identifier is passed ONLY when the running
// bundle declares `bluetooth-central` — CoreBluetooth raises on a restorable
// central otherwise. Without it the central is foreground-only and `state`
// says `background: false`.

import CoreBluetooth
import Foundation
import UIKit

/// The Expo module, the hub's one listener. Called on the main queue.
protocol SensorHubSink: AnyObject {
  func hubEvent(_ name: String, _ body: [String: Any])
}

final class SensorHub: NSObject, CBCentralManagerDelegate, SensorDriverSink {
  static let shared = SensorHub()

  /// The ONE restore identifier of the app's ONE central.
  static let restoreIdentifier = "so.tentacle.app.sensors.central"
  /// The module's own `UserDefaults` suite (local only, never synced).
  private static let suite = "so.tentacle.app.sensors"
  private static let pairedKey = "paired"
  private static let recordingKey = "recording"
  private static let lastSampleKey = "lastSampleAt"

  /// Whether the running bundle declares the Bluetooth background mode. Read at
  /// run time, so the plist and the code can never disagree (F-S4-17).
  static var backgroundDeclared: Bool {
    let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String]
    return modes?.contains("bluetooth-central") == true
  }

  /// A persisted "has paired sensors" flag, readable before the hub exists.
  static var hasPairedSensors: Bool {
    let paired = UserDefaults(suiteName: suite)?.array(forKey: pairedKey) ?? []
    return !paired.isEmpty
  }

  weak var sink: SensorHubSink?
  private var observing = false
  /// JS took its first snapshot: until then no batch is flushed, so a
  /// restoration's buffer waits for the registry seed (Review — S4, finding 1).
  private var jsReady = false
  /// Every emitted event takes the next number; a snapshot carries the current
  /// one, so JS can tell which events it already reflects (finding 2).
  private var eventSeq = 0
  /// The last reason a paired link went down, for the snapshot.
  private var lastReason: [UUID: String] = [:]

  private let store: UserDefaults
  private var central: CBCentralManager?
  private var drivers: [UUID: HrsDriver] = [:]
  private var pairing: Set<UUID> = []
  private var linkUp: Set<UUID> = []
  /// A driver that failed on its link waits for the next foreground to retry.
  private var parked: Set<UUID> = []
  private var discovered: [UUID: CBPeripheral] = [:]
  private var scanStop: DispatchWorkItem?
  private let batcher = Batcher(capacity: 900)
  private var malformed = 0
  private var timer: DispatchSourceTimer?
  private var active: Bool
  private var restored = false
  private var recording: Bool
  private var lastSampleAt: Int64?
  private var lastSamplePersistedAt: Int64 = 0

  private override init() {
    store = UserDefaults(suiteName: Self.suite) ?? .standard
    recording = store.bool(forKey: Self.recordingKey)
    let last = store.double(forKey: Self.lastSampleKey)
    lastSampleAt = last > 0 ? Int64(last) : nil
    active = UIApplication.shared.applicationState == .active
    super.init()
    // A new process while recording: whatever happened since the last sample
    // (a kill, a force-quit) is a gap the next batch must carry, never hide.
    if recording {
      for record in pairedRecords() {
        batcher.markGap(sensor: record.sensor, channels: record.channels)
      }
    }
    let center = NotificationCenter.default
    center.addObserver(
      forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.appActive(true) }
    center.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.appActive(false) }
  }

  // MARK: entry points (main queue)

  /// From the AppDelegate subscriber: create the central so iOS can deliver a
  /// restored state to it (F-S4-4). Only when the bundle can restore at all.
  func launch() {
    dispatchPrecondition(condition: .onQueue(.main))
    guard Self.backgroundDeclared else { return }
    ensureCentral()
  }

  func attach(_ sink: SensorHubSink) {
    dispatchPrecondition(condition: .onQueue(.main))
    self.sink = sink
  }

  func setObserving(_ on: Bool) {
    dispatchPrecondition(condition: .onQueue(.main))
    observing = on
    if on { flush() }
  }

  /// The facts JS needs. `ask: true` creates the central, which is what shows
  /// the iOS Bluetooth prompt: it must follow a user action (F-S4-2).
  func snapshot(ask: Bool, forJS: Bool = false) -> [String: Any] {
    dispatchPrecondition(condition: .onQueue(.main))
    if ask || Self.hasPairedSensors { ensureCentral() }
    if forJS { jsReady = true }
    return [
      "bluetooth": bluetoothName(central?.state),
      "auth": authName(CBManager.authorization),
      "restored": restored,
      "background": Self.backgroundDeclared,
      "recording": recording,
      "lastSampleAt": lastSampleAt.map { Double($0) as Any } ?? NSNull(),
      "paired": pairedRecords().map { record in
        var json = record.json
        json["link"] = linkJSON(record.id)
        return json
      },
      "seq": eventSeq,
    ]
  }

  /// Foreground only, filtered on the drivers' services (0x180D).
  func scan(_ on: Bool) {
    dispatchPrecondition(condition: .onQueue(.main))
    ensureCentral()
    scanStop?.cancel()
    scanStop = nil
    guard let central else { return }
    guard on, central.state == .poweredOn, active else {
      if central.isScanning { central.stopScan() }
      return
    }
    discovered = [:]
    central.scanForPeripherals(withServices: HrsDriver.scanServices, options: nil)
    // A forgotten "Search" never scans forever.
    let stop = DispatchWorkItem { [weak self] in self?.scan(false) }
    scanStop = stop
    DispatchQueue.main.asyncAfter(deadline: .now() + 30, execute: stop)
  }

  func pair(_ peripheralId: String) {
    dispatchPrecondition(condition: .onQueue(.main))
    ensureCentral()
    guard let id = UUID(uuidString: peripheralId) else {
      emitLink("\(HrsDriver.id):\(peripheralId)", "pairFailed", reason: "unknown-peripheral")
      return
    }
    let sensor = "\(HrsDriver.id):\(id.uuidString)"
    guard let central, central.state == .poweredOn else {
      emitLink(sensor, "pairFailed", reason: "bluetooth-off")
      return
    }
    guard
      let peripheral = discovered[id] ?? central.retrievePeripherals(withIdentifiers: [id]).first
    else {
      emitLink(sensor, "pairFailed", reason: "unknown-peripheral")
      return
    }
    scan(false)
    drivers[id] = HrsDriver(peripheral: peripheral, sink: self)
    pairing.insert(id)
    emitLink(sensor, "pairing")
    central.connect(peripheral, options: nil)
  }

  func forget(_ sensor: String) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard let entry = drivers.first(where: { $0.value.sensor == sensor }) else {
      removeRecord(sensor)
      return
    }
    let (id, driver) = (entry.key, entry.value)
    // Remove first, so a callback already queued finds nothing (F-S4-8).
    drivers[id] = nil
    pairing.remove(id)
    linkUp.remove(id)
    parked.remove(id)
    removeRecord(sensor)
    batcher.discard(sensor: sensor)
    central?.cancelPeripheralConnection(driver.peripheral)
    emitLink(sensor, "forgotten")
  }

  func setRecording(_ on: Bool) {
    dispatchPrecondition(condition: .onQueue(.main))
    recording = on
    store.set(on, forKey: Self.recordingKey)
    persistLastSample()
  }

  /// Everything buffered, for a JS runtime that starts late (a restoration).
  func drain() -> [String: Any] {
    dispatchPrecondition(condition: .onQueue(.main))
    return takeBatches()
  }

  // MARK: CBCentralManagerDelegate (main queue)

  func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
    dispatchPrecondition(condition: .onQueue(.main))
    restored = true
    let known = Set(pairedRecords().map(\.id))
    for peripheral in (dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral]) ?? [] {
      guard known.contains(peripheral.identifier) else {
        central.cancelPeripheralConnection(peripheral)
        continue
      }
      // Re-adopt: the delegate is set now; notify is re-enabled on poweredOn.
      drivers[peripheral.identifier] = HrsDriver(peripheral: peripheral, sink: self)
    }
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    dispatchPrecondition(condition: .onQueue(.main))
    if central.state == .poweredOn {
      reconnectPaired()
    } else {
      let reason = central.state == .unauthorized ? "permission-revoked" : "bluetooth-off"
      for id in linkUp { linkDown(id, reason: reason) }
      linkUp = []
    }
    emit("state", snapshot(ask: false))
  }

  func centralManager(
    _ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
    advertisementData: [String: Any], rssi: NSNumber
  ) {
    dispatchPrecondition(condition: .onQueue(.main))
    let services = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID]) ?? []
    guard HrsDriver.matches(services: services) else { return }
    discovered[peripheral.identifier] = peripheral
    let name = peripheral.name ?? (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? ""
    emit("discovered", [
      "peripheralId": peripheral.identifier.uuidString,
      "name": name,
      "rssi": rssi.intValue,
      "services": services.map(\.uuidString),
    ])
  }

  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard let driver = drivers[peripheral.identifier] else { return }
    linkUp.insert(peripheral.identifier)
    if !pairing.contains(peripheral.identifier) { emitLink(driver.sensor, "connected") }
    driver.start()
  }

  func centralManager(
    _ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?
  ) {
    dispatchPrecondition(condition: .onQueue(.main))
    let id = peripheral.identifier
    guard let driver = drivers[id] else { return }
    if pairing.contains(id) {
      failPairing(id, driver, reason: "connect-failed")
    } else {
      central.connect(peripheral, options: nil)
    }
  }

  func centralManager(
    _ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?
  ) {
    dispatchPrecondition(condition: .onQueue(.main))
    let id = peripheral.identifier
    guard let driver = drivers[id] else { return }
    if pairing.contains(id) {
      failPairing(id, driver, reason: "disconnected")
      return
    }
    let reason = (error as? CBError).map { "cb-\($0.code.rawValue)" } ?? "disconnected"
    if linkUp.contains(id) { linkDown(id, reason: reason) }
    linkUp.remove(id)
    if shouldStayConnected, !parked.contains(id) { connect(driver) }
  }

  // MARK: SensorDriverSink (main queue)

  func driverReady(_ driver: SensorDriver, channels: [String]) {
    dispatchPrecondition(condition: .onQueue(.main))
  }

  func driver(_ driver: SensorDriver, sample channel: String, value: Int, at ms: Int64) {
    dispatchPrecondition(condition: .onQueue(.main))
    let id = driver.peripheral.identifier
    guard drivers[id] != nil else { return }
    if pairing.contains(id), channel == "hr" { completePairing(id, driver) }
    batcher.add(sensor: driver.sensor, channel: channel, t: ms, value: value)
    lastSampleAt = ms
    if recording, ms - lastSamplePersistedAt >= 30_000 { persistLastSample() }
  }

  func driver(_ driver: SensorDriver, channelOn channel: String) {
    dispatchPrecondition(condition: .onQueue(.main))
    let id = driver.peripheral.identifier
    guard drivers[id] != nil, !pairing.contains(id) else { return }
    updateRecord(driver)
    emitLink(driver.sensor, "channel", channel: channel)
  }

  func driverMalformed(_ driver: SensorDriver) {
    dispatchPrecondition(condition: .onQueue(.main))
    malformed += 1
  }

  func driver(_ driver: SensorDriver, failed reason: String) {
    dispatchPrecondition(condition: .onQueue(.main))
    let id = driver.peripheral.identifier
    guard let hrs = drivers[id] else { return }
    if pairing.contains(id) {
      failPairing(id, hrs, reason: reason)
      return
    }
    parked.insert(id)
    if linkUp.contains(id) { linkDown(id, reason: reason) }
    linkUp.remove(id)
    central?.cancelPeripheralConnection(driver.peripheral)
  }

  // MARK: internals (main queue)

  private func ensureCentral() {
    guard central == nil else { return }
    var options: [String: Any] = [CBCentralManagerOptionShowPowerAlertKey: false]
    if Self.backgroundDeclared {
      options[CBCentralManagerOptionRestoreIdentifierKey] = Self.restoreIdentifier
    }
    central = CBCentralManager(delegate: self, queue: .main, options: options)
    restartTimer()
  }

  /// Background BLE only while recording: a paired strap must not keep a
  /// non-recording app awake.
  private var shouldStayConnected: Bool { active || recording }

  private func reconnectPaired() {
    guard let central else { return }
    for record in pairedRecords() {
      let driver: HrsDriver
      if let known = drivers[record.id] {
        driver = known
      } else if let peripheral = central.retrievePeripherals(withIdentifiers: [record.id]).first {
        driver = HrsDriver(peripheral: peripheral, sink: self)
        drivers[record.id] = driver
      } else {
        continue
      }
      if driver.peripheral.state == .connected {
        if !linkUp.contains(record.id) {
          // A restored link that survived: JS must hear it is up (finding 2a).
          linkUp.insert(record.id)
          emitLink(driver.sensor, "connected")
          driver.start()
        } else if !driver.notifying {
          driver.start()
        }
      } else if shouldStayConnected, !parked.contains(record.id) {
        connect(driver)
      }
    }
  }

  private func connect(_ driver: HrsDriver) {
    guard let central, central.state == .poweredOn else { return }
    let state = driver.peripheral.state
    guard state != .connected, state != .connecting else { return }
    emitLink(driver.sensor, "connecting")
    // A pending connect: it never times out, so a strap back in range
    // reconnects at no battery cost (F1, F-S4-6).
    central.connect(driver.peripheral, options: nil)
  }

  private func linkDown(_ id: UUID, reason: String) {
    guard let driver = drivers[id] else { return }
    batcher.markGap(sensor: driver.sensor, channels: driver.channels)
    persistLastSample()
    lastReason[id] = reason
    emitLink(driver.sensor, "disconnected", reason: reason)
  }

  private func completePairing(_ id: UUID, _ driver: SensorDriver) {
    pairing.remove(id)
    updateRecord(driver)
    let record = pairedRecords().first { $0.id == id }
    emit("info", record?.json ?? [:])
  }

  private func failPairing(_ id: UUID, _ driver: HrsDriver, reason: String) {
    drivers[id] = nil
    pairing.remove(id)
    linkUp.remove(id)
    batcher.discard(sensor: driver.sensor)
    central?.cancelPeripheralConnection(driver.peripheral)
    emitLink(driver.sensor, "pairFailed", reason: reason)
  }

  private func appActive(_ on: Bool) {
    active = on
    restartTimer()
    if on {
      parked = []
      reconnectPaired()
    } else {
      persistLastSample()
      scan(false)
      if !recording {
        for driver in drivers.values where !pairing.contains(driver.peripheral.identifier) {
          central?.cancelPeripheralConnection(driver.peripheral)
        }
      }
    }
  }

  private func restartTimer() {
    timer?.cancel()
    guard central != nil else { return }
    let interval = SensorCore.flushIntervalMs(active: active)
    let t = DispatchSource.makeTimerSource(queue: .main)
    t.schedule(deadline: .now() + .milliseconds(interval), repeating: .milliseconds(interval))
    t.setEventHandler { [weak self] in self?.flush() }
    t.resume()
    timer = t
  }

  /// Hand the buffer to JS — only when JS listens, else it stays (bounded).
  private func flush() {
    guard observing, jsReady, sink != nil else { return }
    let body = takeBatches()
    let batches = body["batches"] as? [[String: Any]] ?? []
    if batches.isEmpty, body["dropped"] as? Int == 0, body["malformed"] as? Int == 0 { return }
    emit("batches", body)
  }

  private func takeBatches() -> [String: Any] {
    let (batches, dropped) = batcher.flush()
    let bad = malformed
    malformed = 0
    return [
      "batches": batches.map { b -> [String: Any] in
        var json: [String: Any] = [
          "sensor": b.sensor, "channel": b.channel, "t0": Double(b.t0), "dt": b.dt, "v": b.v,
        ]
        if b.gapBefore { json["gapBefore"] = true }
        return json
      },
      "dropped": dropped,
      "malformed": bad,
    ]
  }

  /// A paired sensor's link NOW, for the snapshot (finding 2).
  private func linkJSON(_ id: UUID) -> [String: Any] {
    if let driver = drivers[id] {
      if linkUp.contains(id) || driver.peripheral.state == .connected {
        return ["kind": "streaming", "channels": driver.channels]
      }
      if driver.peripheral.state == .connecting { return ["kind": "connecting"] }
    }
    var json: [String: Any] = ["kind": "disconnected"]
    if let reason = lastReason[id] { json["reason"] = reason }
    return json
  }

  private func persistLastSample() {
    guard let lastSampleAt else { return }
    store.set(Double(lastSampleAt), forKey: Self.lastSampleKey)
    lastSamplePersistedAt = lastSampleAt
  }

  private func emit(_ name: String, _ body: [String: Any]) {
    eventSeq += 1
    guard observing else { return }
    var body = body
    if name != "batches" { body["seq"] = eventSeq }
    if name == "state" { jsReady = true }
    sink?.hubEvent(name, body)
  }

  private func emitLink(_ sensor: String, _ kind: String, reason: String? = nil, channel: String? = nil) {
    var body: [String: Any] = [
      "sensor": sensor, "kind": kind,
      "at": (Date().timeIntervalSince1970 * 1000).rounded(),
    ]
    if let reason { body["reason"] = reason }
    if let channel { body["channel"] = channel }
    emit("link", body)
  }

  // MARK: the paired list (UserDefaults, local only)

  private struct Record {
    let id: UUID
    let sensor: String
    let name: String
    let channels: [String]

    var json: [String: Any] {
      ["sensor": sensor, "driver": HrsDriver.id, "name": name, "channels": channels]
    }
  }

  private func pairedRecords() -> [Record] {
    (store.array(forKey: Self.pairedKey) as? [[String: Any]] ?? []).compactMap { raw in
      guard let s = raw["id"] as? String, let id = UUID(uuidString: s) else { return nil }
      return Record(
        id: id, sensor: "\(HrsDriver.id):\(id.uuidString)",
        name: raw["name"] as? String ?? "", channels: raw["channels"] as? [String] ?? [])
    }
  }

  private func updateRecord(_ driver: SensorDriver) {
    let id = driver.peripheral.identifier
    var records = pairedRecords().filter { $0.id != id }
    let previous = pairedRecords().first { $0.id == id }?.channels ?? []
    let channels = previous + driver.channels.filter { !previous.contains($0) }
    let name = String((driver.peripheral.name ?? "").prefix(64))
    records.append(Record(id: id, sensor: driver.sensor, name: name, channels: channels))
    store.set(
      records.map { ["id": $0.id.uuidString, "name": $0.name, "channels": $0.channels] },
      forKey: Self.pairedKey)
  }

  private func removeRecord(_ sensor: String) {
    let records = pairedRecords().filter { $0.sensor != sensor }
    store.set(
      records.map { ["id": $0.id.uuidString, "name": $0.name, "channels": $0.channels] },
      forKey: Self.pairedKey)
  }

  private func bluetoothName(_ state: CBManagerState?) -> String {
    switch state {
    case .poweredOn: return "on"
    case .poweredOff: return "off"
    case .resetting: return "resetting"
    case .unsupported: return "unsupported"
    case .unauthorized: return "unauthorized"
    default: return "unknown"
    }
  }

  private func authName(_ auth: CBManagerAuthorization) -> String {
    switch auth {
    case .allowedAlways: return "granted"
    case .denied: return "denied"
    case .restricted: return "restricted"
    default: return "undetermined"
    }
  }
}
