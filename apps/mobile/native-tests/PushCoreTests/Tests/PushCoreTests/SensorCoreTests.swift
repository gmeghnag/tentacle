import Foundation
import SensorCore
import XCTest

/// The sensor module's Foundation-only core (docs/feat/mobile-sensors.md,
/// Implementation — S4): the 0x2A37 / 0x2A19 parsers against the fixture
/// `test/fixtures/hrm-2a37-v1.json`, and the bounded batcher.
final class SensorCoreTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // PushCoreTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // PushCoreTests (package)
            .deletingLastPathComponent() // native-tests
            .deletingLastPathComponent() // mobile
            .appendingPathComponent("test/fixtures/hrm-2a37-v1.json")
        return try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }

    private func bytes(_ row: [String: Any]) throws -> [UInt8] {
        try XCTUnwrap(row["bytes"] as? [Int]).map { UInt8($0) }
    }

    func testHeartRateMeasurementFixture() throws {
        let rows = try XCTUnwrap(try fixture()["hrm"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(rows.count, 11)
        for row in rows {
            let name = try XCTUnwrap(row["name"] as? String)
            let got = SensorCore.parseHRM(try bytes(row))
            guard let want = row["want"] as? [String: Any] else {
                XCTAssertNil(got, name)
                continue
            }
            let m = try XCTUnwrap(got, name)
            XCTAssertEqual(Int(m.flags), want["flags"] as? Int, name)
            XCTAssertEqual(m.hr, want["hr"] as? Int, name)
            XCTAssertEqual(m.contact, want["contact"] as? Bool, name)
            XCTAssertEqual(m.energy, want["energy"] as? Int, name)
            XCTAssertEqual(m.rr1024, want["rr1024"] as? [Int], name)
            XCTAssertEqual(m.rrMs, want["rrMs"] as? [Int], name)
        }
    }

    func testBatteryFixture() throws {
        let rows = try XCTUnwrap(try fixture()["battery"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(rows.count, 5)
        for row in rows {
            let name = try XCTUnwrap(row["name"] as? String)
            XCTAssertEqual(SensorCore.parseBattery(try bytes(row)), row["want"] as? Int, name)
        }
    }

    func testBatchOffsetsAreFromT0AndSamplesOfOneNotificationShareTheirTime() {
        let b = Batcher(capacity: 10)
        b.add(sensor: "hrs:A", channel: "hr", t: 1_000, value: 70)
        b.add(sensor: "hrs:A", channel: "rr", t: 1_000, value: 850)
        b.add(sensor: "hrs:A", channel: "rr", t: 1_000, value: 860)
        b.add(sensor: "hrs:A", channel: "hr", t: 2_010, value: 71)
        let (batches, dropped) = b.flush()
        XCTAssertEqual(dropped, 0)
        XCTAssertEqual(batches, [
            EventBatch(sensor: "hrs:A", channel: "hr", t0: 1_000, dt: [0, 1_010], v: [70, 71], gapBefore: false),
            EventBatch(sensor: "hrs:A", channel: "rr", t0: 1_000, dt: [0, 0], v: [850, 860], gapBefore: false),
        ])
        XCTAssertEqual(b.pending, 0)
        XCTAssertEqual(b.flush().batches, [])
    }

    func testOverflowDropsTheOldestCountsItAndMarksTheNextBatch() {
        let b = Batcher(capacity: 3)
        for i in 0..<5 { b.add(sensor: "hrs:A", channel: "hr", t: Int64(i * 1_000), value: 60 + i) }
        let (batches, dropped) = b.flush()
        XCTAssertEqual(dropped, 2)
        XCTAssertEqual(batches, [
            EventBatch(sensor: "hrs:A", channel: "hr", t0: 2_000, dt: [0, 1_000, 2_000], v: [62, 63, 64], gapBefore: true),
        ])
        // The gap is carried once, not forever.
        b.add(sensor: "hrs:A", channel: "hr", t: 9_000, value: 70)
        XCTAssertEqual(b.flush().batches.first?.gapBefore, false)
    }

    func testAMarkedGapWaitsForTheNextSample() {
        let b = Batcher()
        b.markGap(sensor: "hrs:A", channels: ["hr", "rr"])
        XCTAssertEqual(b.flush().batches, [])
        b.add(sensor: "hrs:A", channel: "hr", t: 5_000, value: 80)
        XCTAssertEqual(b.flush().batches, [
            EventBatch(sensor: "hrs:A", channel: "hr", t0: 5_000, dt: [0], v: [80], gapBefore: true),
        ])
        b.add(sensor: "hrs:A", channel: "rr", t: 6_000, value: 700)
        XCTAssertEqual(b.flush().batches.first?.gapBefore, true)
    }

    func testAClockStepBackNeverMakesANegativeOffset() {
        let b = Batcher()
        b.add(sensor: "hrs:A", channel: "hr", t: 10_000, value: 80)
        b.add(sensor: "hrs:A", channel: "hr", t: 4_000, value: 81)
        XCTAssertEqual(b.flush().batches.first?.dt, [0, 0])
    }

    func testDiscardForgetsOneSensorOnly() {
        let b = Batcher()
        b.add(sensor: "hrs:A", channel: "hr", t: 1, value: 80)
        b.add(sensor: "hrs:B", channel: "hr", t: 1, value: 90)
        b.discard(sensor: "hrs:A")
        XCTAssertEqual(b.flush().batches.map(\.sensor), ["hrs:B"])
    }

    func testFlushCadence() {
        XCTAssertEqual(SensorCore.flushIntervalMs(active: true), 1_000)
        XCTAssertEqual(SensorCore.flushIntervalMs(active: false), 10_000)
    }
}
