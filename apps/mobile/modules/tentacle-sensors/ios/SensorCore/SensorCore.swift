// The sensor module's LOGIC, Foundation only (docs/feat/mobile-sensors.md,
// Implementation — S4, Design 1): the 0x2A37 / 0x2A19 parsers and the bounded
// batcher. No CoreBluetooth, no UIKit, so `bun run test:swift` compiles THIS
// file on macOS through the `native-tests/PushCoreTests/Sources/SensorCore`
// symlink, against `test/fixtures/hrm-2a37-v1.json`.
//
// It decides nothing beyond BLE mechanics: no bounds, no zones, no folds, no
// retention policy (those are TS, `@tentacle/core`). Values leave here as the
// strap sent them.

import Foundation

/// One parsed Heart Rate Measurement (GATT 0x2A37).
public struct HRMeasurement: Equatable {
    /// The raw flags byte (logged on the device to settle skin contact, F-S4-16).
    public var flags: UInt8
    public var hr: Int
    /// nil = the strap does not support contact detection (bits 1–2 ≠ 0b1x).
    public var contact: Bool?
    public var energy: Int?
    /// RR intervals in 1/1024 s, in the order the strap sent them.
    public var rr1024: [Int]

    public init(flags: UInt8, hr: Int, contact: Bool?, energy: Int?, rr1024: [Int]) {
        self.flags = flags
        self.hr = hr
        self.contact = contact
        self.energy = energy
        self.rr1024 = rr1024
    }

    /// RR in ms, rounded half away from zero.
    public var rrMs: [Int] { rr1024.map { SensorCore.rrMs($0) } }
}

public enum SensorCore {
    /// GATT Heart Rate Measurement. nil for a packet too short for what its
    /// flags declare (F-S4-10); a trailing odd RR byte is ignored.
    public static func parseHRM(_ d: [UInt8]) -> HRMeasurement? {
        guard d.count >= 2 else { return nil }
        let flags = d[0]
        var i = 1
        let hr: Int
        if flags & 0x01 != 0 {
            guard d.count >= i + 2 else { return nil }
            hr = Int(d[i]) | Int(d[i + 1]) << 8
            i += 2
        } else {
            hr = Int(d[i])
            i += 1
        }
        let contactBits = (flags >> 1) & 0x03
        let contact: Bool? = contactBits == 0b11 ? true : (contactBits == 0b10 ? false : nil)
        var energy: Int?
        if flags & 0x08 != 0 {
            guard d.count >= i + 2 else { return nil }
            energy = Int(d[i]) | Int(d[i + 1]) << 8
            i += 2
        }
        var rr: [Int] = []
        if flags & 0x10 != 0 {
            while i + 1 < d.count {
                rr.append(Int(d[i]) | Int(d[i + 1]) << 8)
                i += 2
            }
        }
        return HRMeasurement(flags: flags, hr: hr, contact: contact, energy: energy, rr1024: rr)
    }

    /// GATT Battery Level (0x2A19): one byte, 0–100. nil otherwise.
    public static func parseBattery(_ d: [UInt8]) -> Int? {
        guard d.count >= 1, d[0] <= 100 else { return nil }
        return Int(d[0])
    }

    /// 1/1024 s → ms.
    public static func rrMs(_ raw: Int) -> Int {
        Int((Double(raw) * 1000 / 1024).rounded())
    }

    /// How often the hub hands batches to JS: 1 s while the app is active (the
    /// live view), 10 s in the background. Never one event per sample.
    public static func flushIntervalMs(active: Bool) -> Int {
        active ? 1_000 : 10_000
    }
}

/// One event-channel batch: `{t0, dt[], v[]}`, the shape `@tentacle/core`'s
/// `AppendInput` takes (the bridge adds nothing but the bounds filter).
public struct EventBatch: Equatable {
    public var sensor: String
    public var channel: String
    public var t0: Int64
    public var dt: [Int]
    public var v: [Int]
    public var gapBefore: Bool

    public init(sensor: String, channel: String, t0: Int64, dt: [Int], v: [Int], gapBefore: Bool) {
        self.sensor = sensor
        self.channel = channel
        self.t0 = t0
        self.dt = dt
        self.v = v
        self.gapBefore = gapBefore
    }
}

/// Per `(sensor, channel)` a bounded ring of `(t, v)`. Overflow drops the
/// OLDEST sample, counts it, and marks the key's next batch `gapBefore`
/// (F-S4-7: never unbounded memory, never a silent drop).
public final class Batcher {
    private struct Key: Hashable {
        let sensor: String
        let channel: String
    }

    private struct Ring {
        var t: [Int64] = []
        var v: [Int] = []
        var gap = false
    }

    public let capacity: Int
    private var rings: [Key: Ring] = [:]
    /// Insertion order of the keys, so a flush is deterministic.
    private var order: [Key] = []
    private var dropped = 0

    public init(capacity: Int = 900) {
        self.capacity = max(1, capacity)
    }

    /// Samples waiting for a flush, all keys.
    public var pending: Int { rings.values.reduce(0) { $0 + $1.v.count } }

    public func add(sensor: String, channel: String, t: Int64, value: Int) {
        let key = Key(sensor: sensor, channel: channel)
        var ring = rings[key] ?? Ring()
        if rings[key] == nil { order.append(key) }
        if ring.v.count >= capacity {
            ring.t.removeFirst()
            ring.v.removeFirst()
            ring.gap = true
            dropped += 1
        }
        // A wall clock that stepped back must not make a negative `dt`
        // (`validateBatch` refuses one): time is clamped, never the value.
        ring.t.append(max(t, ring.t.last ?? t))
        ring.v.append(value)
        rings[key] = ring
    }

    /// The key's next batch carries `gapBefore` (a disconnect, a relaunch).
    public func markGap(sensor: String, channel: String) {
        let key = Key(sensor: sensor, channel: channel)
        if rings[key] == nil { order.append(key) }
        var ring = rings[key] ?? Ring()
        ring.gap = true
        rings[key] = ring
    }

    /// Every channel of one sensor that has a ring gets `gapBefore`.
    public func markGap(sensor: String, channels: [String]) {
        for channel in channels { markGap(sensor: sensor, channel: channel) }
    }

    /// Forget a sensor's pending samples (after `forget`).
    public func discard(sensor: String) {
        for key in order where key.sensor == sensor { rings[key] = nil }
        order.removeAll { $0.sensor == sensor }
    }

    /// Everything pending, as batches, plus the overflow count since the last
    /// flush. A key with only a pending gap keeps it for its next sample.
    public func flush() -> (batches: [EventBatch], dropped: Int) {
        var out: [EventBatch] = []
        for key in order {
            guard let ring = rings[key], let t0 = ring.t.first else { continue }
            out.append(EventBatch(
                sensor: key.sensor, channel: key.channel, t0: t0,
                dt: ring.t.map { Int($0 - t0) }, v: ring.v, gapBefore: ring.gap))
            rings[key] = Ring()
        }
        let count = dropped
        dropped = 0
        return (out, count)
    }
}
