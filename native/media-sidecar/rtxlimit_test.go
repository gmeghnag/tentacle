package main

import (
	"testing"
	"time"
)

// docs/feat/live-video-hd.md E4: resends follow the estimate.

func TestMediaIsNeverLimited(t *testing.T) {
	var l retransmitLimiter
	now := time.Unix(1000, 0)
	for seq := uint16(65500); seq != 100; seq++ { // across the wrap
		if !l.allow(seq, 1200, now, 1_000_000) {
			t.Fatalf("media packet %d refused", seq)
		}
	}
}

// Mutation: let resends through unconditionally → this goes red.
func TestResendsAreLimitedToAShareOfTheTarget(t *testing.T) {
	var l retransmitLimiter
	now := time.Unix(1000, 0)
	for seq := uint16(0); seq < 2000; seq++ {
		l.allow(seq, 1200, now, 4_000_000)
	}
	// Ask for ALL 2000 packets again, inside one second, at 4 Mbit/s.
	passed := 0
	for seq := uint16(0); seq < 2000; seq++ {
		if l.allow(seq, 1200, now.Add(time.Duration(seq)*time.Second/2000), 4_000_000) {
			passed++
		}
	}
	// 25 % of 4 Mbit/s = 125 kB/s, plus the first burst: ≤ ~140 packets of 1200 B.
	if passed == 0 || passed > 160 {
		t.Fatalf("passed %d resends in 1 s, want a small positive number (≈ 1/4 of the target)", passed)
	}
	if l.dropped == 0 {
		t.Fatal("nothing was dropped")
	}
}

func TestTheBucketRefillsAndAFloorKeepsRecoveryPossible(t *testing.T) {
	var l retransmitLimiter
	now := time.Unix(1000, 0)
	l.allow(500, 1200, now, 1_000_000) // media
	// drain it
	for i := 0; i < 50; i++ {
		l.allow(10, 1200, now, 1_000_000)
	}
	if l.allow(10, 1200, now, 1_000_000) {
		t.Fatal("an empty bucket let a resend through")
	}
	// 200 ms later (floor 200 kbit/s = 25 kB/s ⇒ 5 kB) one more fits.
	if !l.allow(10, 1200, now.Add(200*time.Millisecond), 100_000) {
		t.Fatal("the bucket never refilled / the floor is gone")
	}
}

func TestBudgetFollowsTheTargetWithAFloor(t *testing.T) {
	if got := rtxBudgetBps(20_000_000); got != 5_000_000 {
		t.Fatalf("20M target → %d", got)
	}
	if got := rtxBudgetBps(400_000); got != rtxFloorBps {
		t.Fatalf("floor: %d", got)
	}
}
