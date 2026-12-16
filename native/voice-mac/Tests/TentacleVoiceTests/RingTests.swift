import XCTest

@testable import tentacle_voice

final class RingTests: XCTestCase {
    func testWrapAroundKeepsOrder() {
        let ring = SampleRing(capacity: 8)
        var seen: [Float] = []
        for round in 0..<10 {
            let base = Float(round * 5)
            ring.write([base, base + 1, base + 2, base + 3, base + 4])
            seen.append(contentsOf: ring.drain())
        }
        XCTAssertEqual(seen, (0..<50).map { Float($0) })
        XCTAssertEqual(ring.dropped, 0)
    }

    func testOverrunDropsOldestAndCounts() {
        let ring = SampleRing(capacity: 4)
        ring.write([1, 2, 3, 4, 5, 6])
        XCTAssertEqual(ring.drain(), [3, 4, 5, 6])
        XCTAssertEqual(ring.dropped, 2)
        XCTAssertEqual(ring.takeDroppedNotice(), 2)
        XCTAssertEqual(ring.takeDroppedNotice(), 0, "reported once")
    }

    func testOverrunAcrossWritesDropsOldest() {
        let ring = SampleRing(capacity: 4)
        ring.write([1, 2, 3])
        ring.write([4, 5, 6])
        XCTAssertEqual(ring.drain(), [3, 4, 5, 6])
        XCTAssertEqual(ring.dropped, 2)
    }

    func testProducerNeverBlocksWithoutAConsumer() {
        let ring = SampleRing(capacity: 1024)
        let chunk = [Float](repeating: 0.1, count: 512)
        let start = Date()
        for _ in 0..<2000 { ring.write(chunk) }
        XCTAssertLessThan(Date().timeIntervalSince(start), 2.0)
        XCTAssertGreaterThan(ring.dropped, 0)
    }

    func testConcurrentProducerAndConsumerLoseNothingWhenKeptUpWith() {
        let ring = SampleRing(capacity: 1 << 16)
        let total = 100_000
        let producer = Thread {
            var next: Float = 0
            for _ in 0..<(total / 100) {
                ring.write((0..<100).map { _ in defer { next += 1 }; return next })
            }
        }
        producer.start()
        var got: [Float] = []
        let deadline = Date().addingTimeInterval(10)
        while got.count < total && Date() < deadline { got.append(contentsOf: ring.drain()) }
        XCTAssertEqual(got.count + Int(ring.dropped), total)
        XCTAssertEqual(got, got.sorted())
    }
}
