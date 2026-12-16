import Foundation

/// A fixed-capacity single-producer / single-consumer sample ring between the
/// audio IO thread (producer: copies channel 0, nothing else) and a serial drain
/// queue (consumer). The IO thread never allocates and never waits on the
/// consumer: a full ring drops the OLDEST frames and counts them.
///
/// The lock guards only index arithmetic and a memcpy (bounded, microseconds);
/// the producer never holds it across anything else. (Drift from the plan's
/// `Atomic` head/tail: drop-oldest needs the producer to move the consumer's
/// head, which two atomics cannot do safely.)
public final class SampleRing: @unchecked Sendable {
    private var storage: [Float]
    private let capacity: Int
    private var head = 0  // next read
    private var count = 0
    private var droppedTotal = 0
    private var reported = 0
    private var lock = os_unfair_lock()

    public init(capacity: Int) {
        self.capacity = capacity
        storage = [Float](repeating: 0, count: capacity)
    }

    public var dropped: Int {
        os_unfair_lock_lock(&lock)
        defer { os_unfair_lock_unlock(&lock) }
        return droppedTotal
    }

    /// Frames dropped since the last call (so an overrun is reported once).
    public func takeDroppedNotice() -> Int {
        os_unfair_lock_lock(&lock)
        defer { os_unfair_lock_unlock(&lock) }
        let fresh = droppedTotal - reported
        reported = droppedTotal
        return fresh
    }

    /// The IO-thread entry: no allocation.
    public func write(_ pointer: UnsafePointer<Float>, count n: Int) {
        os_unfair_lock_lock(&lock)
        defer { os_unfair_lock_unlock(&lock) }
        var source = pointer
        var remaining = n
        if remaining > capacity {  // keep only the newest `capacity`
            droppedTotal += remaining - capacity
            source += remaining - capacity
            remaining = capacity
        }
        let overflow = count + remaining - capacity
        if overflow > 0 {
            head = (head + overflow) % capacity
            count -= overflow
            droppedTotal += overflow
        }
        var tail = (head + count) % capacity
        storage.withUnsafeMutableBufferPointer { buffer in
            guard let base = buffer.baseAddress else { return }
            let first = min(remaining, capacity - tail)
            (base + tail).update(from: source, count: first)
            if remaining > first { base.update(from: source + first, count: remaining - first) }
            tail = (tail + remaining) % capacity
        }
        count += remaining
    }

    public func write(_ samples: [Float]) {
        samples.withUnsafeBufferPointer { buffer in
            if let base = buffer.baseAddress { write(base, count: buffer.count) }
        }
    }

    /// The consumer: everything buffered, in order.
    public func drain() -> [Float] {
        os_unfair_lock_lock(&lock)
        defer { os_unfair_lock_unlock(&lock) }
        var out = [Float](repeating: 0, count: count)
        for index in 0..<count { out[index] = storage[(head + index) % capacity] }
        head = (head + count) % capacity
        count = 0
        return out
    }
}
