package main

// The encoder-target budget the helper applies (bitrate{bps}), sampled from the
// GCC estimate every 100 ms and sent only on a real change.
// Design: docs/feat/live-lv1b.md (A, "Bitrate").

import (
	"math"
	"sync"
	"time"
)

const (
	minTargetBps = 1_000_000
	maxTargetBps = 6_000_000
	// initialTargetBps is what the offer starts at, and what stays in force
	// when the phone never negotiates TWCC (no feedback ⇒ no estimate).
	initialTargetBps = 6_000_000

	bitrateSamplePeriod = 100 * time.Millisecond
	// bitrateChangePermille is the change worth a round trip: 5 %.
	bitrateChangePermille = 50
)

// hardMaxTargetBps bounds what a helper may ask for (docs/feat/live-video-hd.md).
const hardMaxTargetBps = 25_000_000

// resolveMaxBps is the session's estimator ceiling from the offer's `maxBps`:
// 0 (absent, or negative) keeps today's 6 Mbit/s; anything else is clamped to
// [maxTargetBps, hardMaxTargetBps].
func resolveMaxBps(raw int) int {
	if raw <= 0 || raw < maxTargetBps {
		return maxTargetBps
	}
	if raw > hardMaxTargetBps {
		return hardMaxTargetBps
	}
	return raw
}

func clampTarget(bps int) int { return clampTargetMax(bps, maxTargetBps) }

// clampTargetMax clamps to [minTargetBps, ceiling].
func clampTargetMax(bps, ceiling int) int {
	if bps < minTargetBps {
		return minTargetBps
	}
	if bps > ceiling {
		return ceiling
	}
	return bps
}

// targetChanged reports whether next is at least 5 % away from prev.
func targetChanged(prev, next int) bool {
	if prev <= 0 {
		return true
	}
	diff := math.Abs(float64(next - prev))
	return diff*1000 >= float64(prev)*bitrateChangePermille
}

// bitrateSampler turns a polling estimate into `bitrate` messages. Pure in its
// collaborators (a target reader and an emitter), so its rule is testable with
// a fake estimator and a fake front.
type bitrateSampler struct {
	target func() int
	emit   func(int)

	mu   sync.Mutex
	last int
	stop chan struct{}
	once sync.Once
}

func newBitrateSampler(target func() int, emit func(int)) *bitrateSampler {
	return &bitrateSampler{target: target, emit: emit, last: initialTargetBps, stop: make(chan struct{})}
}

// sampleOnce is one 100 ms tick. It returns the value the helper now holds.
func (s *bitrateSampler) sampleOnce() int {
	// `target` already clamps to the SESSION's ceiling (auto 6 Mbit/s, HD up to
	// 25): only the absolute bounds apply here (live-video-hd E3).
	next := clampTargetMax(s.target(), hardMaxTargetBps)
	s.mu.Lock()
	changed := targetChanged(s.last, next)
	if changed {
		s.last = next
	}
	s.mu.Unlock()
	if changed {
		s.emit(next)
	}
	return next
}

func (s *bitrateSampler) run() {
	ticker := time.NewTicker(bitrateSamplePeriod)
	defer ticker.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-ticker.C:
			s.sampleOnce()
		}
	}
}

func (s *bitrateSampler) close() {
	s.once.Do(func() { close(s.stop) })
}

// lossGuard caps the encoder target from the receiver's own loss reports (RTCP
// RR `fraction lost`), independently of pion's GCC. Why (live-video-hd E4,
// second test Mac): with feedback delayed past ~125 ms at HD rates, GCC's
// estimate froze (pion's `FeedbackAdapter` keeps only the last 250 sent
// packets, `newFeedbackHistory(250)`, which is ~125 ms at 20 Mbit/s) and the
// sender kept offering the full rate into a 4 Mbit/s link. Delivered rate is
// sent × (1 − loss), so one report already says where the path is.
type lossGuard struct {
	mu         sync.Mutex
	cap        int // 0 = no cap
	lastTarget int // the last target apply saw (where a first cut starts)
	lastCut    time.Time
	lastRaise  time.Time
}

const (
	lossGuardCutAbove   = 0.10 // fraction lost above which the cap tightens
	lossGuardClearBelow = 0.05 // below which it relaxes
	lossGuardStep       = 200 * time.Millisecond
	lossGuardMargin     = 0.9  // aim a little under the delivered rate
	lossGuardRelease    = 1.25 // per clean report
)

// observe takes one receiver report's `fraction lost` (0-255, 8-bit fixed point).
func (g *lossGuard) observe(fractionLost uint8, now time.Time) {
	loss := float64(fractionLost) / 256
	g.mu.Lock()
	defer g.mu.Unlock()
	switch {
	case loss > lossGuardCutAbove && now.Sub(g.lastCut) >= lossGuardStep:
		base := g.cap
		if base == 0 {
			base = g.lastTarget
		}
		if base == 0 {
			base = initialTargetBps
		}
		g.cap = clampTargetMax(int(float64(base)*(1-loss)*lossGuardMargin), hardMaxTargetBps)
		g.lastCut, g.lastRaise = now, now
	case loss < lossGuardClearBelow && g.cap != 0 && now.Sub(g.lastRaise) >= lossGuardStep:
		g.cap = int(lossGuardRelease * float64(g.cap))
		g.lastRaise = now
		if g.cap >= g.lastTarget {
			g.cap = 0
		}
	}
}

// apply is the target after the cap.
func (g *lossGuard) apply(target int) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.lastTarget = target
	if g.cap != 0 && target > g.cap {
		return g.cap
	}
	return target
}
