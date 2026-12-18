package main

import (
	"testing"
	"time"
)

// live-video-encoder: negotiating the playout-delay extension must not change how
// many packets the receiver gets for the same access units.
func packetsFor(t *testing.T, playout bool, aus int) int {
	pair := newFrontPair(t)
	pair.startRun(t)
	msgs := pair.collector(t)
	msgs.next(t) // hello
	side := newPhone(t, playout)
	pair.sendCtrl(t, ctrlIn{T: "offer", SDP: side.offer(t)})
	answer := msgs.next(t)
	side.accept(t, answer.SDP)
	side.waitConnected(t)
	msgs.waitFor(t, "keyframe")
	idr := idrAU(t)
	for i := 0; i < aus; i++ {
		pair.sendAU(t, idr)
		time.Sleep(33 * time.Millisecond)
	}
	time.Sleep(500 * time.Millisecond)
	side.mu.Lock()
	defer side.mu.Unlock()
	return len(side.packets)
}

func TestPlayoutDelayDoesNotChangeThePacketCount(t *testing.T) {
	with := packetsFor(t, true, 90)
	without := packetsFor(t, false, 90)
	t.Logf("packets with=%d without=%d", with, without)
	if with*10 < without*9 {
		t.Fatalf("with the extension only %d packets arrived, %d without", with, without)
	}
}
