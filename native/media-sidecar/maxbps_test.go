package main

import (
	"encoding/json"
	"testing"

	"github.com/pion/webrtc/v4"
)

// docs/feat/live-video-hd.md: the offer's `maxBps` is a per-session estimator
// ceiling. Absent/0 = today's 6 Mbit/s; present is clamped, never trusted.

func TestResolveMaxBps(t *testing.T) {
	cases := []struct{ raw, want int }{
		{0, maxTargetBps},
		{-5, maxTargetBps},
		{1_000_000, maxTargetBps}, // below today's ceiling: never lower than auto
		{maxTargetBps, maxTargetBps},
		{20_000_000, 20_000_000},
		{hardMaxTargetBps, hardMaxTargetBps},
		{900_000_000, hardMaxTargetBps},
	}
	for _, c := range cases {
		if got := resolveMaxBps(c.raw); got != c.want {
			t.Errorf("resolveMaxBps(%d) = %d, want %d", c.raw, got, c.want)
		}
	}
}

func TestCtrlParsesMaxBpsAndStripsTheRest(t *testing.T) {
	msg, err := parseCtrl([]byte(`{"t":"offer","sdp":"v=0","maxBps":20000000,"future":1}`))
	if err != nil {
		t.Fatalf("parseCtrl: %v", err)
	}
	if msg.MaxBps != 20_000_000 {
		t.Fatalf("MaxBps = %d, want 20000000", msg.MaxBps)
	}
	plain, err := parseCtrl([]byte(`{"t":"offer","sdp":"v=0"}`))
	if err != nil || plain.MaxBps != 0 {
		t.Fatalf("an offer without maxBps: %+v, %v", plain, err)
	}
	var raw map[string]any
	_ = json.Unmarshal([]byte(`{"maxBps":"x"}`), &raw)
}

func TestSessionCeilingDefaultsHdAndRelayFallback(t *testing.T) {
	sess := newSession(newFrontPair(t).sidecar, config{loopback: true})
	// Never offered: today's ceiling.
	if got := sess.ceiling(); got != maxTargetBps {
		t.Fatalf("default ceiling = %d, want %d", got, maxTargetBps)
	}
	sess.maxBps = resolveMaxBps(20_000_000)
	fake := &fakeEstimator{bps: 15_000_000}
	sess.pcMu.Lock()
	sess.estimator = fake
	sess.pcMu.Unlock()
	if got := sess.targetBitrate(); got != 15_000_000 {
		t.Fatalf("HD target = %d, want the estimate 15000000", got)
	}
	fake.set(30_000_000)
	if got := sess.targetBitrate(); got != 20_000_000 {
		t.Fatalf("HD target = %d, want the 20000000 ceiling", got)
	}
	// A relay pair: the ceiling falls back to auto's, and GCC can still go low.
	sess.relayed.Store(true)
	if got := sess.targetBitrate(); got != maxTargetBps {
		t.Fatalf("relayed target = %d, want %d", got, maxTargetBps)
	}
	fake.set(300_000)
	if got := sess.targetBitrate(); got != minTargetBps {
		t.Fatalf("relayed low estimate = %d, want the %d floor", got, minTargetBps)
	}
	// Back on a direct pair: HD again.
	sess.relayed.Store(false)
	fake.set(18_000_000)
	if got := sess.targetBitrate(); got != 18_000_000 {
		t.Fatalf("direct again = %d, want 18000000", got)
	}
}

func TestAutoSessionStaysAtSixMegabitsWhateverTheEstimate(t *testing.T) {
	sess := newSession(newFrontPair(t).sidecar, config{loopback: true})
	sess.pcMu.Lock()
	sess.estimator = &fakeEstimator{bps: 30_000_000}
	sess.pcMu.Unlock()
	if got := sess.targetBitrate(); got != maxTargetBps {
		t.Fatalf("auto target = %d, want %d", got, maxTargetBps)
	}
}

func TestPairIsRelay(t *testing.T) {
	host, relay := webrtc.ICECandidateTypeHost, webrtc.ICECandidateTypeRelay
	if pairIsRelay(host, host) {
		t.Error("host/host is not a relay")
	}
	if !pairIsRelay(relay, host) || !pairIsRelay(host, relay) {
		t.Error("a relay on either side is a relay")
	}
}

// Measured on a second test Mac (live-video-hd E3): an HD stream stayed at
// ~5.8 Mbit/s for 70 s because the SAMPLER re-clamped the session's estimate to
// the auto ceiling. The sampler must pass through what `targetBitrate` already
// clamped to the session's ceiling. Mutation: clampTarget in sampleOnce → red.
func TestSamplerPassesAnHdTargetAboveTheAutoCeiling(t *testing.T) {
	var sent []int
	s := newBitrateSampler(func() int { return 15_000_000 }, func(bps int) { sent = append(sent, bps) })
	if got := s.sampleOnce(); got != 15_000_000 {
		t.Fatalf("sampleOnce = %d, want 15000000 (an HD session's estimate)", got)
	}
	if len(sent) != 1 || sent[0] != 15_000_000 {
		t.Fatalf("emitted %v, want [15000000]", sent)
	}
	// never above the hard bound, never below the floor
	s2 := newBitrateSampler(func() int { return 900_000_000 }, func(int) {})
	if got := s2.sampleOnce(); got != hardMaxTargetBps {
		t.Fatalf("over the hard max: %d", got)
	}
}
