package main

// Retransmission limiter (docs/feat/live-video-hd.md, E4). A NACK responder
// resends whatever the receiver asks for, however much that is. On a link that
// just lost most of its capacity the receiver asks for most of the last second,
// and the resends alone exceed what the path takes (measured: the sender kept
// offering ~26 Mbit/s into a 4 Mbit/s link). Media follows the estimate; this
// makes the resends follow it too: they get a token bucket worth a fraction of
// the current target, and a resend that finds it empty is dropped (the receiver
// asks again, or asks for a keyframe).

import (
	"sync"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtp"
)

const (
	// rtxShareNum/rtxShareDen: resends may use at most 1/4 of the target.
	rtxShareNum = 1
	rtxShareDen = 4
	// rtxFloorBps keeps recovery possible on a very low target.
	rtxFloorBps = 200_000
	// rtxBurst is the bucket depth, in time at the current rate (and at least rtxMinBurstBytes).
	rtxBurst         = 100 * time.Millisecond
	rtxMinBurstBytes = 3000
)

// rtxBudgetBps is the resend allowance for a target.
func rtxBudgetBps(targetBps int) int {
	b := targetBps * rtxShareNum / rtxShareDen
	if b < rtxFloorBps {
		return rtxFloorBps
	}
	return b
}

// retransmitLimiter decides, per outgoing RTP packet, whether it may go out.
// Pure but for the clock the caller passes in.
type retransmitLimiter struct {
	mu      sync.Mutex
	started bool
	maxSeq  uint16
	tokens  float64 // bytes
	last    time.Time
	passed  int
	dropped int
}

// allow reports whether a packet may be sent. A packet whose sequence number is
// newer than any sent so far is media (never limited); an older one is a
// retransmission and spends the bucket.
func (l *retransmitLimiter) allow(seq uint16, size int, now time.Time, targetBps int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.started || int16(seq-l.maxSeq) > 0 {
		l.started = true
		l.maxSeq = seq
		return true
	}
	rate := float64(rtxBudgetBps(targetBps)) / 8 // bytes/s
	burst := rate * rtxBurst.Seconds()
	if burst < rtxMinBurstBytes {
		burst = rtxMinBurstBytes
	}
	if l.last.IsZero() {
		l.tokens = burst
	} else if dt := now.Sub(l.last).Seconds(); dt > 0 {
		l.tokens += dt * rate
		if l.tokens > burst {
			l.tokens = burst
		}
	}
	l.last = now
	if l.tokens < float64(size) {
		l.dropped++
		return false
	}
	l.tokens -= float64(size)
	l.passed++
	return true
}

// rtxLimiterFactory installs one limiter per local stream. `target` is read only
// when a retransmission appears.
type rtxLimiterFactory struct {
	target func() int
}

func (f *rtxLimiterFactory) NewInterceptor(string) (interceptor.Interceptor, error) {
	return &rtxLimiterInterceptor{target: f.target}, nil
}

type rtxLimiterInterceptor struct {
	interceptor.NoOp
	target func() int
}

func (i *rtxLimiterInterceptor) BindLocalStream(_ *interceptor.StreamInfo, w interceptor.RTPWriter) interceptor.RTPWriter {
	lim := &retransmitLimiter{}
	return interceptor.RTPWriterFunc(func(h *rtp.Header, payload []byte, a interceptor.Attributes) (int, error) {
		if !lim.allow(h.SequenceNumber, h.MarshalSize()+len(payload), time.Now(), i.target()) {
			return 0, nil
		}
		return w.Write(h, payload, a)
	})
}
