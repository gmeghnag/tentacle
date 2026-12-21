import XCTest
@testable import tentacle_desktop

final class StreamFollowTests: XCTestCase {
    private let old = CGSize(width: 1100, height: 700)
    private let big = CGSize(width: 1300, height: 800)

    private func run(_ steps: [(Double, CGSize)], applied: CGSize) -> [FollowDecision] {
        var state = FollowState()
        return steps.map { at, wanted in
            let (decision, next) = followDecision(applied: applied, wanted: wanted, state: state, now: at)
            state = next
            return decision
        }
    }

    // Mutation: `.keep` always → red.
    func testAResizeThatHoldsStillIsFollowedOnce() {
        let out = run([(0, big), (0.2, big), (0.5, big), (0.6, big)], applied: old)
        XCTAssertEqual(out, [.keep, .keep, .apply(big), .keep])
    }

    // Mutation: drop the `pending != wanted` reset → a drag is followed mid-way → red.
    func testADragIsNotFollowedUntilItStops() {
        let steps = (0..<20).map { (Double($0) * 0.1, CGSize(width: 1100 + Double($0) * 10, height: 700)) }
        XCTAssertTrue(run(steps, applied: old).allSatisfy { $0 == .keep })
    }

    // Mutation: drop the `minInterval` guard → two re-sizes 0.5 s apart → red.
    func testTwoResizesAreSpacedApart() {
        var state = FollowState()
        var applied = old
        var times: [Double] = []
        let sizes = [big, CGSize(width: 900, height: 600)]
        var t = 0.0
        for size in sizes {
            for _ in 0..<40 {
                t += 0.1
                let (d, next) = followDecision(applied: applied, wanted: size, state: state, now: t)
                state = next
                if case let .apply(s) = d { applied = s; times.append(t); break }
            }
        }
        XCTAssertEqual(times.count, 2)
        XCTAssertGreaterThanOrEqual(times[1] - times[0], FOLLOW_MIN_INTERVAL_SECONDS)
    }

    func testSameSizeOrNoSizeKeeps() {
        XCTAssertTrue(run([(0, old), (9, old)], applied: old).allSatisfy { $0 == .keep })
        XCTAssertTrue(run([(0, .zero), (9, .zero)], applied: old).allSatisfy { $0 == .keep })
    }

    func testAChangeThatRevertsIsForgotten() {
        let out = run([(0, big), (0.3, old), (0.9, old)], applied: old)
        XCTAssertTrue(out.allSatisfy { $0 == .keep })
    }
}
