package main

import (
	"sync"
	"testing"
)

func TestClampTarget(t *testing.T) {
	cases := []struct{ in, want int }{
		{0, minTargetBps},
		{minTargetBps - 1, minTargetBps},
		{minTargetBps, minTargetBps},
		{3_000_000, 3_000_000},
		{maxTargetBps, maxTargetBps},
		{maxTargetBps + 1, maxTargetBps},
		{50_000_000, maxTargetBps},
	}
	for _, c := range cases {
		if got := clampTarget(c.in); got != c.want {
			t.Fatalf("clampTarget(%d) = %d, want %d", c.in, got, c.want)
		}
	}
}

func TestTargetChanged(t *testing.T) {
	cases := []struct {
		prev, next int
		want       bool
	}{
		{6_000_000, 6_000_000, false},
		{6_000_000, 5_700_000, true},  // exactly the 5 % threshold: a change worth sending
		{6_000_000, 5_700_001, false}, // just under 5 %: silent
		{6_000_000, 6_300_000, true},
		{2_000_000, 2_000_001, false},
		{0, 1_000_000, true}, // no previous value ⇒ always send
		{1_000_000, 1_000_000, false},
	}
	for _, c := range cases {
		if got := targetChanged(c.prev, c.next); got != c.want {
			t.Fatalf("targetChanged(%d, %d) = %v, want %v", c.prev, c.next, got, c.want)
		}
	}
}

// TestSamplerFollowsEstimator is the "a GCC target change reaches the front as
// bitrate" test: the estimator is injected, and the sampler must emit exactly the
// clamped value once, and nothing while the estimate stays within 5 %.
func TestSamplerFollowsEstimator(t *testing.T) {
	var mu sync.Mutex
	target := initialTargetBps
	setTarget := func(bps int) {
		mu.Lock()
		target = bps
		mu.Unlock()
	}
	var emitted []int
	var emitMu sync.Mutex
	sampler := newBitrateSampler(func() int {
		mu.Lock()
		defer mu.Unlock()
		return target
	}, func(bps int) {
		emitMu.Lock()
		emitted = append(emitted, bps)
		emitMu.Unlock()
	})
	defer sampler.close()

	// Nothing to say while the estimate is still the initial 6 Mbit/s.
	if got := sampler.sampleOnce(); got != initialTargetBps {
		t.Fatalf("first sample = %d, want %d", got, initialTargetBps)
	}
	assertEmitted(t, &emitMu, func(list []int) bool { return len(list) == 0 }, &emitted, "no bitrate message for an unchanged estimate")

	// A real drop is reported, clamped to the floor.
	setTarget(2_500_000)
	if got := sampler.sampleOnce(); got != 2_500_000 {
		t.Fatalf("sample after the drop = %d, want 2500000", got)
	}
	// Below the floor: clamped, and the clamp is what the helper is told.
	setTarget(200_000)
	if got := sampler.sampleOnce(); got != minTargetBps {
		t.Fatalf("sample below the floor = %d, want %d", got, minTargetBps)
	}
	// Within 5 % of what the helper holds: silent.
	setTarget(minTargetBps + minTargetBps/100)
	sampler.sampleOnce()

	emitMu.Lock()
	got := append([]int(nil), emitted...)
	emitMu.Unlock()
	want := []int{2_500_000, minTargetBps}
	if len(got) != len(want) {
		t.Fatalf("emitted %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("emitted %v, want %v", got, want)
		}
	}
}

// assertEmitted waits for the emitted list to satisfy ok, without a fixed sleep.
func assertEmitted(t *testing.T, mu *sync.Mutex, ok func([]int) bool, list *[]int, what string) {
	t.Helper()
	mu.Lock()
	defer mu.Unlock()
	if !ok(*list) {
		t.Fatalf("%s: emitted %v", what, *list)
	}
}
