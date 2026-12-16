import Foundation

/// `--duplex auto|half|full` (fix round 1, from the owner's 16/12 numbers):
/// built-in speakers measured onset->stop 89 ms (over the 60 ms bar) plus false
/// stops, so `auto` is half-duplex there; a Bluetooth headset has the output in
/// the ears (echo leakage p50 -77 dBFS), so `auto` is full-duplex there, behind
/// the speech gate.
public enum DuplexMode: String {
    case auto, half, full

    public init(argument: String) { self = DuplexMode(rawValue: argument) ?? .auto }
}

/// Pure route decisions (no AVFoundation, unit-tested).
public enum RoutePolicy {
    /// Whether the barge-in gate runs (full duplex) on this route right now.
    /// `full` degrades to half when there is neither an acoustic canceller
    /// (`vpActive`) nor a headset: the echo would barge in on itself. Never "no
    /// voice": half-duplex still speaks, the Esc key interrupts.
    public static func fullDuplex(requested: DuplexMode, bluetooth: Bool, vpActive: Bool) -> Bool {
        switch requested {
        case .half: return false
        case .auto: return bluetooth
        case .full: return bluetooth || vpActive
        }
    }

    /// Level floor for the barge-in gate: the AirPods mic is quieter (owner: -55).
    public static func levelFloor(bluetooth: Bool) -> Double {
        bluetooth ? BargeInGate.headsetLevelFloorDbfs : BargeInGate.levelFloorDbfs
    }
}

/// Route change handling (fix round 1, owner's finding 3): wait until the route
/// settles, rebuild the engine, retry, then give a clear error. Not thread-safe
/// on its own: it lives on the audio thread (`Capture` hops there); `schedule`
/// runs `work` after `delay` on that same thread.
public final class RouteRebuilder {
    private let delays: [TimeInterval]
    private let schedule: (TimeInterval, @escaping () -> Void) -> Void
    private let attempt: () throws -> Void
    private let onGaveUp: () -> Void
    private var generation = 0

    public init(
        delays: [TimeInterval] = [0.4, 1.0, 2.0],
        schedule: @escaping (TimeInterval, @escaping () -> Void) -> Void,
        attempt: @escaping () throws -> Void,
        onGaveUp: @escaping () -> Void
    ) {
        self.delays = delays
        self.schedule = schedule
        self.attempt = attempt
        self.onGaveUp = onGaveUp
    }

    /// A configuration change arrived. A later one supersedes an earlier pending
    /// rebuild (the route is still flapping), so a burst is ONE rebuild.
    public func routeChanged() {
        generation += 1
        step(0, generation: generation)
    }

    private func step(_ index: Int, generation: Int) {
        schedule(delays[index]) { [self] in
            guard generation == self.generation else { return }
            do {
                try attempt()
            } catch {
                if index + 1 < delays.count {
                    step(index + 1, generation: generation)
                } else {
                    onGaveUp()
                }
            }
        }
    }
}
