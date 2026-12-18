package main

// The mobile e2e's real WebRTC sender (docs/feat/desktop-live-view-phone.md,
// step D): flow 51c's fake desktop helper runs this test binary as its
// "sidecar", so the phone paints a real picture with no screen captured and no
// macOS permission. The REAL `run` over the loopback test seam; production code
// is untouched.
//
// Skipped unless TENTACLE_E2E_SENDER names an H.264 file (Annex-B, with access-unit
// delimiters). One JSON line in on stdin (`{"sdp": offer}`), one out on stdout
// (`{"answer": sdp}`), then access units at 30 fps until stdin closes.

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"testing"
	"time"
)

const (
	e2eSenderEnv = "TENTACLE_E2E_SENDER"
	e2eFrameTime = time.Second / 30

	nalIDR = 5
	nalAUD = 9
)

// splitAccessUnits cuts an Annex-B stream at its access-unit delimiters.
func splitAccessUnits(stream []byte) []accessUnit {
	var out []accessUnit
	start := -1
	keyframe := false
	flush := func(end int) {
		if start >= 0 && end > start {
			out = append(out, accessUnit{keyframe: keyframe, data: stream[start:end]})
		}
		start, keyframe = end, false
	}
	for i := 0; i+3 < len(stream); i++ {
		if stream[i] != 0 || stream[i+1] != 0 || stream[i+2] != 1 {
			continue
		}
		switch stream[i+3] & 0x1f {
		case nalAUD:
			at := i
			if at > 0 && stream[at-1] == 0 {
				at-- // a four-byte start code
			}
			flush(at)
		case nalIDR:
			keyframe = true
		}
		i += 3
	}
	flush(len(stream))
	return out
}

func TestSplitAccessUnits(t *testing.T) {
	stream := []byte{
		0, 0, 0, 1, 9, 0xf0, 0, 0, 0, 1, 0x67, 1, 0, 0, 1, 0x65, 2,
		0, 0, 0, 1, 9, 0xf0, 0, 0, 1, 0x41, 3,
	}
	units := splitAccessUnits(stream)
	if len(units) != 2 {
		t.Fatalf("got %d units, want 2", len(units))
	}
	if !units[0].keyframe || units[1].keyframe {
		t.Fatalf("keyframes: %v, %v; want true, false", units[0].keyframe, units[1].keyframe)
	}
	if got := len(units[0].data) + len(units[1].data); got != len(stream) {
		t.Fatalf("units hold %d bytes of %d", got, len(stream))
	}
}

func TestE2ESender(t *testing.T) {
	path := os.Getenv(e2eSenderEnv)
	if path == "" {
		t.Skipf("%s is not set", e2eSenderEnv)
	}
	stream, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	units := splitAccessUnits(stream)
	if len(units) == 0 || !units[0].keyframe {
		t.Fatalf("%d access units; the first must be a keyframe", len(units))
	}

	stdin := bufio.NewReader(os.Stdin)
	line, err := stdin.ReadBytes('\n')
	if err != nil {
		t.Fatalf("no offer: %v", err)
	}
	var offer struct {
		SDP string `json:"sdp"`
	}
	if err := json.Unmarshal(line, &offer); err != nil {
		t.Fatal(err)
	}

	pair := newFrontPair(t)
	done := pair.startRun(t)
	side := pair.collector(t)
	side.waitFor(t, "hello")
	pair.sendCtrl(t, map[string]string{"t": "offer", "sdp": offer.SDP})
	answer, err := json.Marshal(map[string]string{"answer": side.waitFor(t, "answer").SDP})
	if err != nil {
		t.Fatal(err)
	}
	fmt.Printf("%s\n", answer)

	gone := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, stdin)
		close(gone)
	}()

	ticker := time.NewTicker(e2eFrameTime)
	defer ticker.Stop()
	connected := false
	next := 0
	var pts uint64
	for {
		select {
		case <-gone:
			return
		case <-done:
			return // the phone left: the peer ended by itself
		case <-side.errs:
			return
		case fr := <-side.frames:
			var msg ctrlOutMsg
			if fr.kind != frameCtrl || json.Unmarshal(fr.payload, &msg) != nil {
				continue
			}
			switch msg.T {
			case "state":
				connected = msg.State == stateConnected
			case "keyframe":
				for !units[next].keyframe {
					next = (next + 1) % len(units)
				}
			}
		case <-ticker.C:
			if !connected {
				continue
			}
			unit := units[next]
			unit.pts = pts
			pts += uint64(e2eFrameTime.Microseconds())
			next = (next + 1) % len(units)
			if writeFrame(pair.helper, frameAU, encodeAU(unit)) != nil {
				return
			}
		}
	}
}
