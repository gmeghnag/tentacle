package main

import (
	"testing"
	"time"
)

// E4: GCC froze under delayed feedback; the guard caps from the receiver's own
// loss reports. Mutation: never cut → red.
func TestLossGuardCutsToTheDeliveredRateAndReleases(t *testing.T) {
	var g lossGuard
	t0 := time.Unix(1000, 0)
	if got := g.apply(19_000_000); got != 19_000_000 {
		t.Fatalf("no loss: %d", got)
	}
	g.observe(200, t0) // ~78 % lost: delivered ≈ 22 % of 19M ≈ 4.2M
	got := g.apply(19_000_000)
	if got < 3_000_000 || got > 4_500_000 {
		t.Fatalf("one heavy report: %d, want ≈ the delivered rate (3.0–4.5M)", got)
	}
	g.observe(200, t0.Add(10*time.Millisecond)) // inside one step: counts once
	if g.apply(19_000_000) != got {
		t.Fatal("a second report inside 200 ms cut again")
	}
	now := t0
	for i := 0; i < 40 && g.apply(19_000_000) < 19_000_000; i++ {
		now = now.Add(time.Second)
		g.observe(0, now)
	}
	if g.apply(19_000_000) != 19_000_000 {
		t.Fatal("never released")
	}
	var l lossGuard // 2 % random loss is what NACK is for: no cap
	l.apply(8_000_000)
	l.observe(5, t0) // ~2 %
	if l.apply(8_000_000) != 8_000_000 {
		t.Fatal("light loss capped")
	}
}

func TestTargetBitrateAppliesTheLossGuard(t *testing.T) {
	s := newSession(nil, config{})
	s.maxBps = 20_000_000
	s.estimator = &fakeEstimator{bps: 19_000_000}
	s.guard.observe(200, time.Unix(1000, 0))
	if got := s.targetBitrate(); got >= 19_000_000 {
		t.Fatalf("targetBitrate ignored the guard: %d", got)
	}
}
