package main

// The WebRTC peer: the phone offers, we answer, and encoded access units become
// RTP. Design: docs/feat/live-lv1b.md (A "session.go", failure modes).
//
// Two rules shape everything here. The fd-3 read loop never waits on pion — the
// answer, the pacer and the samples all have their own goroutine — so an EOF (the
// helper went away) is always seen; and nothing is ever sent to the helper
// except fixed-token control frames: no SDP, candidate or address.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/interceptor"
	"github.com/pion/interceptor/pkg/cc"
	"github.com/pion/interceptor/pkg/gcc"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

const (
	maxOfferBytes = 16 << 10
	// answerGatherTimeout bounds non-trickle gathering: a late candidate is
	// worth less than a slow start.
	answerGatherTimeout = 2 * time.Second
	// closeTimeout bounds our own close at exit (no pacer drain).
	closeTimeout = 200 * time.Millisecond

	firstSampleDuration = 33 * time.Millisecond
	minSampleDuration   = time.Millisecond
	maxSampleDuration   = time.Second

	rtcpReadBufferSize = 1500

	// auQueueDepth bounds the access units waiting for pion. The helper's own
	// backlog is the real bound; this one only has to be deeper than the burst a
	// keyframe arrives in.
	auQueueDepth = 8
)

const h264Fmtp = "packetization-mode=1;profile-level-id=42e01f"

// config is what a test needs to reach the peer over loopback. Production never
// sets it: the phone must reach us over the LAN.
type config struct {
	loopback bool
	// diag is where the diagnostic lines go (main: stderr); nil = none.
	diag *diagLog
}

type front interface {
	io.Reader
	io.Writer
	io.Closer
}

var errFrontClosed = errors.New("front closed")

// bandwidthEstimator is the one method this sidecar needs from pion's GCC
// estimator, so a test can stand in for it.
type bandwidthEstimator interface {
	GetTargetBitrate() int
}

// sampleWriter is the one method this sidecar needs from pion's local track.
type sampleWriter interface {
	WriteSample(media.Sample) error
}

type session struct {
	front front
	cfg   config

	writeMu sync.Mutex
	closed  atomic.Bool

	// offerOnce makes the contract "one offer per stream" hold even though the
	// answer now runs on its own goroutine.
	offerOnce atomic.Bool
	// iceServers are our relay's UDP servers for this stream (docs/feat/live-lv4.md); nil = host only.
	iceServers []webrtc.ICEServer

	// errMu keeps the first error a helper goroutine hit. The read loop has no
	// idea it happened — it is unblocked by teardown — so it asks here before it
	// returns, and a failed offer still ends the process non-zero.
	errMu sync.Mutex
	err   error

	trackMu sync.Mutex
	track   sampleWriter

	// aus is drained by one goroutine; stopAUs is closed by teardown. aus is
	// never closed (a send racing with teardown must not panic); a unit left in
	// it is simply never written, which is what a stopped stream wants.
	aus              chan accessUnit
	stopAUs          chan struct{}
	ausOnce          sync.Once
	awaitingKeyframe atomic.Bool

	playout *playoutDelayState

	pcMu      sync.Mutex
	pc        *webrtc.PeerConnection
	estimator bandwidthEstimator
	sampler   *bitrateSampler

	// maxBps is the session's estimator ceiling (0 = maxTargetBps); written once
	// by beginPeer before the goroutine that reads it. relayed is set when the
	// selected ICE pair goes through a TURN relay: the ceiling then falls back to
	// maxTargetBps (docs/feat/live-video-hd.md decision 4).
	maxBps int
	// guard caps the target from the receiver's loss reports (see lossGuard).
	guard   lossGuard
	relayed atomic.Bool

	stopRTCP chan struct{}
	rtcpOnce sync.Once

	teardownOnce sync.Once

	ptsMu   sync.Mutex
	lastPTS uint64
	havePTS bool

	// Diagnostic counters (diag.go), kept on the write and RTCP paths.
	peerFailed   atomic.Bool
	statsOnce    sync.Once
	statAUs      atomic.Int64
	statKeys     atomic.Int64
	statBytes    atomic.Int64
	statPLI      atomic.Int64
	statNACK     atomic.Int64
	statDropped  atomic.Int64
	statsRunning atomic.Bool

	// ice-summary (docs/fix/live-video-mobile-data.md): ONE line per view, at the
	// first ICE outcome (connected / failed / closed) or at the end of the stream.
	iceMu        sync.Mutex
	iceGathered  iceTypes
	iceOffered   iceTypes
	iceState     string
	icePair      *webrtc.ICECandidatePair
	iceTransport *webrtc.ICETransport
	iceViewing   bool
	iceSummaryOn sync.Once
}

// startStats logs the counters every diagStatsPeriod while the peer is connected.
func (s *session) startStats() {
	if s.cfg.diag == nil {
		return
	}
	s.statsOnce.Do(func() {
		go func() {
			ticker := time.NewTicker(diagStatsPeriod)
			defer ticker.Stop()
			for {
				select {
				case <-s.stopRTCP:
					return
				case <-ticker.C:
					if s.statsRunning.Load() {
						s.logStats()
					}
				}
			}
		}()
	})
}

func (s *session) logStats() {
	n := func(v *atomic.Int64) string { return strconv.FormatInt(v.Load(), 10) }
	s.cfg.diag.log("stats",
		kv{"aus", n(&s.statAUs)}, kv{"keyframes", n(&s.statKeys)}, kv{"bytes", n(&s.statBytes)},
		kv{"pli", n(&s.statPLI)}, kv{"nack", n(&s.statNACK)}, kv{"dropped", n(&s.statDropped)})
}

func h264Codec() webrtc.RTPCodecCapability {
	return webrtc.RTPCodecCapability{
		MimeType:    webrtc.MimeTypeH264,
		ClockRate:   90000,
		SDPFmtpLine: h264Fmtp,
	}
}

// h264SenderCodec is what we register on the peer: the H.264 parameters plus the
// feedback we are prepared to send. `transport-cc` is the feedback send-side GCC
// runs on — a receiver echoes it only when the answer asks for it, so without
// this line the target never moves off the initial 6 Mbit/s and `bitrate` is
// never sent; `ccm fir` is the feedback readRTCP already answers. Both reach the
// answer only when the offer requests them: pion intersects the two lists.
// NACK and NACK-PLI come from ConfigureNack, not from here
// (docs/feat/live-lv1b.md, Review round 2, finding 1).
func h264SenderCodec() webrtc.RTPCodecCapability {
	codec := h264Codec()
	codec.RTCPFeedback = []webrtc.RTCPFeedback{
		{Type: "transport-cc"},
		{Type: "ccm", Parameter: "fir"},
	}
	return codec
}

func newSession(f front, cfg config) *session {
	return &session{
		front:    f,
		cfg:      cfg,
		aus:      make(chan accessUnit, auQueueDepth),
		stopAUs:  make(chan struct{}),
		playout:  &playoutDelayState{},
		stopRTCP: make(chan struct{}),
	}
}

// run is the whole life of the sidecar: hello, then frames until the front
// closes, `stop` arrives, or the peer fails.
func run(f front, cfg config) error {
	return newSession(f, cfg).run()
}

func (s *session) run() (result error) {
	defer s.teardown()
	cause := "eof"
	defer func() {
		if result != nil || s.peerFailed.Load() {
			cause = "failed"
		}
		s.logIceSummary()
		s.cfg.diag.log("end", kv{"cause", cause})
	}()
	s.cfg.diag.log("hello")
	if err := s.sendCtrl(helloMsg{T: "hello", V: helloVersion}); err != nil {
		return err
	}
	s.startSampleWriter()

	for {
		fr, err := readFrame(s.front)
		if err != nil {
			if isFrontEnd(err) {
				// Nothing went wrong on this side, but a peer goroutine may have
				// ended the stream: that error is the process's exit code.
				return s.failure()
			}
			return err // a framing violation ends the stream
		}
		switch fr.kind {
		case frameAU:
			au, perr := parseAU(fr.payload)
			if perr != nil {
				return perr
			}
			s.enqueueAU(au)
		case frameCtrl:
			msg, perr := parseCtrl(fr.payload)
			if perr != nil {
				return perr
			}
			// An unknown "t" is ignored, not a violation.
			switch msg.T {
			case "offer":
				s.beginPeerMax(msg.SDP, iceServersFrom(msg.Ice), msg.MaxBps)
			case "stop":
				cause = "stop"
				return s.failure()
			}
		}
	}
}

func isFrontEnd(err error) bool {
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, os.ErrClosed) || errors.Is(err, errFrontClosed)
}

func (s *session) sendCtrl(msg any) error {
	payload, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.closed.Load() {
		return errFrontClosed
	}
	return writeFrame(s.front, frameCtrl, payload)
}

func (s *session) state(state, reason string) {
	if state == stateFailed {
		s.peerFailed.Store(true)
		s.cfg.diag.log("state", kv{"state", state}, kv{"reason", reason})
	}
	_ = s.sendCtrl(stateMsg{T: "state", State: state, Reason: reason})
}

func (s *session) currentTrack() sampleWriter {
	s.trackMu.Lock()
	defer s.trackMu.Unlock()
	return s.track
}

// enqueueAU hands one access unit to the writer goroutine and never waits: the
// read loop's one job is to see EOF, and pion's pacer can stall for as long as
// the phone's link does. Before the offer there is no track and the units are
// dropped: the helper starts capture on `state connected`.
func (s *session) enqueueAU(au accessUnit) {
	select {
	case <-s.stopAUs:
		return
	default:
	}
	if au.keyframe {
		// The reference chain restarts here, so this unit goes through.
		s.awaitingKeyframe.Store(false)
	} else if s.awaitingKeyframe.Load() {
		// A unit was dropped, so this P-frame references pixels the decoder never
		// got: sending it shows artefacts. Never an orphan P-frame — drop it and
		// ask again on every one, because the helper's KeyframePolicy may coalesce
		// a single request away (docs/feat/live-lv1b.md, Review round 2,
		// finding 2).
		s.statDropped.Add(1)
		_ = s.sendCtrl(keyframeMsg{T: "keyframe"})
		return
	}
	select {
	case s.aus <- au:
		return
	default:
	}
	s.statDropped.Add(1)
	// The queue is full. Drop this unit and ask for a fresh keyframe, so the
	// decoder is out of a broken reference chain at the next IDR instead of
	// silently showing artefacts.
	s.awaitingKeyframe.Store(true)
	_ = s.sendCtrl(keyframeMsg{T: "keyframe"})
}

func (s *session) startSampleWriter() {
	go func() {
		for {
			select {
			case <-s.stopAUs:
				// Everything still queued is dropped: nothing leaves after the
				// window has ended (design, "no pacer drain").
				return
			case au := <-s.aus:
				track := s.currentTrack()
				if track == nil {
					continue
				}
				// A failed write is not this goroutine's business: a closed track
				// at the end of the lease reports one, and the connection-state
				// callback — not a media write — decides when the stream is over.
				if track.WriteSample(media.Sample{Data: au.data, Duration: s.sampleDuration(au.pts)}) == nil {
					s.statAUs.Add(1)
					s.statBytes.Add(int64(len(au.data)))
					if au.keyframe {
						s.statKeys.Add(1)
					}
				}
			}
		}
	}()
}

// sampleDuration is the pts delta to the previous AU, clamped: a hidden-window
// gap must not become a one-second RTP timestamp jump.
func (s *session) sampleDuration(pts uint64) time.Duration {
	s.ptsMu.Lock()
	defer s.ptsMu.Unlock()
	duration := firstSampleDuration
	if s.havePTS {
		duration = clampDuration(time.Duration(int64(pts-s.lastPTS)) * time.Microsecond)
	}
	s.lastPTS = pts
	s.havePTS = true
	return duration
}

func clampDuration(d time.Duration) time.Duration {
	if d < minSampleDuration {
		return minSampleDuration
	}
	if d > maxSampleDuration {
		return maxSampleDuration
	}
	return d
}

func offerHasH264(sdpText string) bool {
	return strings.Contains(sdpText, "H264/90000")
}

// answerHasH264 is the answer-side question: is there an H.264 video section we
// are actually sending?
func answerHasH264(sdpText string) bool {
	for _, line := range strings.Split(sdpText, "\n") {
		line = strings.TrimRight(line, "\r")
		if strings.HasPrefix(line, "a=rtpmap:") && strings.Contains(line, "H264/90000") {
			return true
		}
	}
	return false
}

// beginPeer answers the offer on its own goroutine, so the read loop keeps
// reading while pion sets the peer up: gathering is bounded by
// answerGatherTimeout, and an EOF from the helper must not wait that long.
func (s *session) beginPeer(sdpText string, servers []webrtc.ICEServer) {
	s.beginPeerMax(sdpText, servers, 0)
}

// beginPeerMax is beginPeer with the offer's `maxBps` (0 = today's ceiling).
func (s *session) beginPeerMax(sdpText string, servers []webrtc.ICEServer, maxBps int) {
	if !s.offerOnce.CompareAndSwap(false, true) {
		// The contract is one offer per stream; a second one is ignored.
		return
	}
	// Written once, before the goroutine that reads it (the CAS above admits one offer).
	s.iceServers = servers
	s.maxBps = resolveMaxBps(maxBps)
	s.cfg.diag.log("offer", offerFields(servers, s.sessionMaxBps())...)
	go func() {
		if err := s.startPeer(sdpText); err != nil {
			s.abort(err)
		}
	}()
}

// abort records why the stream ended and wakes the read loop.
func (s *session) abort(err error) {
	s.errMu.Lock()
	if s.err == nil {
		s.err = err
	}
	s.errMu.Unlock()
	s.teardown()
}

// failure is the error the stream ended with: nil when it ended because the
// helper or the phone said so.
func (s *session) failure() error {
	s.errMu.Lock()
	defer s.errMu.Unlock()
	return s.err
}

func (s *session) startPeer(sdpText string) error {
	if len(sdpText) > maxOfferBytes {
		s.state(stateFailed, reasonBadOffer)
		return fmt.Errorf("offer too large: %d bytes", len(sdpText))
	}
	if !strings.Contains(sdpText, "m=") {
		// Not an SDP at all: say so before pion does.
		s.state(stateFailed, reasonBadOffer)
		return errors.New("offer is not an SDP")
	}
	if !offerHasH264(sdpText) {
		s.state(stateFailed, reasonNoH264)
		return errors.New("offer has no H.264 video")
	}

	pc, err := s.newPeerConnection()
	if err != nil {
		s.state(stateFailed, reasonInternal)
		return err
	}
	track, err := webrtc.NewTrackLocalStaticSample(h264Codec(), "video", "tentacle")
	if err != nil {
		s.state(stateFailed, reasonInternal)
		return err
	}
	sender, err := pc.AddTrack(track)
	if err != nil {
		s.state(stateFailed, reasonInternal)
		return err
	}
	s.trackMu.Lock()
	s.track = track
	s.trackMu.Unlock()
	s.pcMu.Lock()
	s.pc = pc
	s.pcMu.Unlock()
	go s.readRTCP(sender)
	// The relay fallback of the HD ceiling: follow the selected ICE pair.
	if transport := sender.Transport(); transport != nil && transport.ICETransport() != nil {
		s.iceMu.Lock()
		s.iceTransport = transport.ICETransport()
		s.iceMu.Unlock()
		transport.ICETransport().OnSelectedCandidatePairChange(func(pair *webrtc.ICECandidatePair) {
			if pair != nil && pair.Local != nil && pair.Remote != nil {
				s.relayed.Store(pairIsRelay(pair.Local.Typ, pair.Remote.Typ))
				s.iceMu.Lock()
				s.icePair = pair
				s.iceMu.Unlock()
				s.cfg.diag.log("selected-pair",
					kv{"local", pair.Local.Typ.String() + "/" + pair.Local.Protocol.String()},
					kv{"remote", pair.Remote.Typ.String() + "/" + pair.Remote.Protocol.String()})
			}
		})
	}

	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: sdpText}); err != nil {
		s.state(stateFailed, reasonBadOffer)
		return fmt.Errorf("bad offer: %w", err) // the text stays here, never on the wire
	}
	s.iceMu.Lock()
	s.iceOffered = candidateTypesInSDP(sdpText)
	s.iceViewing = true
	s.iceMu.Unlock()
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		s.state(stateFailed, reasonBadOffer)
		return err
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(answer); err != nil {
		s.state(stateFailed, reasonInternal)
		return err
	}
	select {
	case <-gathered:
	case <-time.After(answerGatherTimeout):
	}
	local := pc.LocalDescription()
	if local == nil {
		s.state(stateFailed, reasonInternal)
		return errors.New("no local description after gathering")
	}
	// What we agreed to send is the answer, so that is where "no H.264" is a
	// fact rather than a guess about the offer's text.
	if !answerHasH264(local.SDP) {
		s.state(stateFailed, reasonNoH264)
		return errors.New("no H.264 video negotiated")
	}

	sampler := newBitrateSampler(s.targetBitrate, func(bps int) {
		_ = s.sendCtrl(bitrateMsg{T: "bitrate", Bps: bps})
	})
	s.pcMu.Lock()
	s.sampler = sampler
	s.pcMu.Unlock()
	go sampler.run()

	s.cfg.diag.log("answer", kv{"fec", "false"}, kv{"playoutDelay", strconv.FormatBool(offerHasPlayoutDelay(local.SDP))})
	return s.sendCtrl(answerMsg{
		T:   "answer",
		SDP: local.SDP,
		// Step 0 (docs/feat/live-lv1b.md, Execution "Fix round 1"): the pinned
		// modules encode FlexFEC-03 but nothing at the receiver sees the repair
		// stream, so LV1b ships NACK only and says so.
		FEC: false,
		// The answer is what we agreed to, so the answer is where the extension
		// is a fact: answering from the offer claimed one no packet carried
		// (docs/feat/live-lv1b.md, Review 1).
		PlayoutDelay: offerHasPlayoutDelay(local.SDP),
	})
}

func (s *session) newPeerConnection() (*webrtc.PeerConnection, error) {
	me := &webrtc.MediaEngine{}
	if err := me.RegisterCodec(webrtc.RTPCodecParameters{
		RTPCodecCapability: h264SenderCodec(),
		PayloadType:        102,
	}, webrtc.RTPCodecTypeVideo); err != nil {
		return nil, err
	}
	if err := me.RegisterHeaderExtension(
		webrtc.RTPHeaderExtensionCapability{URI: playoutDelayURI}, webrtc.RTPCodecTypeVideo,
	); err != nil {
		return nil, err
	}
	registry := &interceptor.Registry{}
	// GCC, with the same estimator the sampler reads: register the factory's
	// callback before anything else so `targetBitrate` is never the constant on
	// a live connection. Without this registry entry nothing estimates the link
	// and the encoder never backs off (docs/feat/live-lv1b.md, Review 2).
	ccFactory, err := cc.NewInterceptor(func() (cc.BandwidthEstimator, error) {
		return gcc.NewSendSideBWE(
			gcc.SendSideBWEInitialBitrate(initialTargetBps),
			gcc.SendSideBWEMinBitrate(minTargetBps),
			gcc.SendSideBWEMaxBitrate(s.sessionMaxBps()),
		)
	})
	if err != nil {
		return nil, err
	}
	ccFactory.OnNewPeerConnection(func(_ string, estimator cc.BandwidthEstimator) {
		s.pcMu.Lock()
		s.estimator = estimator
		s.pcMu.Unlock()
	})
	registry.Add(ccFactory)
	// The playout-delay interceptor stamps every packet min 0 / max 0 (a live
	// window, not a stream to smooth) — but it has to be registered, or the
	// answer claims an extension no packet ever carries.
	registry.Add(newPlayoutDelayFactory(s.playout))
	// TWCC feedback for the estimator above, and the transport-wide header the
	// receiver echoes. ConfigureTWCCSender would only add this generator: no
	// estimator, no pacer, no target.
	//
	// ORDER MATTERS (live-video-hd E4): interceptors registered LATER are OUTER
	// (they see a packet first). The NACK responder buffers what reaches it and
	// resends that copy. If this stamper sat outside the responder, a
	// retransmission would carry the ORIGINAL transport-wide sequence number and
	// corrupt GCC's per-packet history. Registered here, inside the responder,
	// every retransmission gets a fresh number.
	if err := webrtc.ConfigureTWCCHeaderExtensionSender(me, registry); err != nil {
		return nil, err
	}
	// Resends are limited to a share of the target (rtxlimit.go). It is OUTSIDE
	// the stamper above, so a dropped resend never consumes a TWCC number, and
	// INSIDE the responder, so it sees the resends the responder writes.
	registry.Add(&rtxLimiterFactory{target: s.targetBitrate})
	if err := webrtc.ConfigureNack(me, registry); err != nil {
		return nil, err
	}
	if err := webrtc.ConfigureRTCPReports(registry); err != nil {
		return nil, err
	}
	se := webrtc.SettingEngine{}
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	se.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	if s.cfg.loopback {
		se.SetIncludeLoopbackCandidate(true)
	}
	api := webrtc.NewAPI(
		webrtc.WithMediaEngine(me),
		webrtc.WithInterceptorRegistry(registry),
		webrtc.WithSettingEngine(se),
	)
	// Only our relay's UDP servers (docs/feat/live-lv4.md), or none: never a default.
	pc, err := api.NewPeerConnection(webrtc.Configuration{ICEServers: s.iceServers})
	if err != nil {
		return nil, err
	}
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil {
			return
		}
		s.iceMu.Lock()
		if s.iceGathered == nil {
			s.iceGathered = iceTypes{}
		}
		s.iceGathered[c.Typ.String()] = true
		s.iceMu.Unlock()
	})
	pc.OnICEConnectionStateChange(func(state webrtc.ICEConnectionState) {
		s.cfg.diag.log("ice", kv{"state", state.String()})
		switch state {
		case webrtc.ICEConnectionStateConnected, webrtc.ICEConnectionStateFailed, webrtc.ICEConnectionStateClosed:
			s.iceMu.Lock()
			s.iceState = state.String()
			s.iceMu.Unlock()
			s.logIceSummary()
		}
	})
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		s.cfg.diag.log("pc", kv{"state", state.String()})
		s.statsRunning.Store(state == webrtc.PeerConnectionStateConnected)
		if state == webrtc.PeerConnectionStateConnected {
			s.startStats()
		}
		switch state {
		case webrtc.PeerConnectionStateConnected:
			// A start IDR encoded before DTLS was up is lost: ask for one.
			_ = s.sendCtrl(keyframeMsg{T: "keyframe"})
			s.state(stateConnected, "")
		case webrtc.PeerConnectionStateFailed:
			s.state(stateFailed, reasonICE)
			s.end()
		case webrtc.PeerConnectionStateClosed:
			s.state(stateClosed, "")
			s.end()
		}
	})
	return pc, nil
}

// readRTCP forwards PLI and FIR as `keyframe`. Coalescing is the helper's
// KeyframePolicy, so every request is passed on as it arrives.
func (s *session) readRTCP(sender *webrtc.RTPSender) {
	buf := make([]byte, rtcpReadBufferSize)
	for {
		select {
		case <-s.stopRTCP:
			return
		default:
		}
		n, _, err := sender.Read(buf)
		if err != nil {
			return
		}
		packets, uerr := rtcp.Unmarshal(buf[:n])
		if uerr != nil {
			continue
		}
		for _, packet := range packets {
			switch p := packet.(type) {
			case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
				s.statPLI.Add(1)
				_ = s.sendCtrl(keyframeMsg{T: "keyframe"})
			case *rtcp.TransportLayerNack:
				s.statNACK.Add(1)
			case *rtcp.ReceiverReport:
				for _, r := range p.Reports {
					s.guard.observe(r.FractionLost, time.Now())
				}
			}
		}
	}
}

// end closes the peer and the front, from a pion callback, so the read loop's
// blocked read returns and the process exits.
func (s *session) end() {
	go s.teardown()
}

func (s *session) teardown() {
	s.teardownOnce.Do(func() {
		s.rtcpOnce.Do(func() { close(s.stopRTCP) })
		s.ausOnce.Do(func() { close(s.stopAUs) })
		s.pcMu.Lock()
		sampler := s.sampler
		s.pcMu.Unlock()
		if sampler != nil {
			sampler.close()
		}
		s.closePeer()
		s.closed.Store(true)
		shutdownFront(s.front)
		_ = s.front.Close()
	})
}

// shutdownFront wakes a read blocked in the kernel, before the descriptor goes.
// Closing an fd does NOT interrupt a read already blocked on it (measured: `run`
// kept reading for the full 15 s probe window after Close alone), while
// shutdown(SHUT_RDWR) on a socket makes that read return EOF at once. The front
// is a socketpair in production; a front that is not a socket is left to Close.
func shutdownFront(f front) {
	conn, ok := f.(syscall.Conn)
	if !ok {
		return
	}
	raw, err := conn.SyscallConn()
	if err != nil {
		return
	}
	_ = raw.Control(func(fd uintptr) {
		_ = syscall.Shutdown(int(fd), syscall.SHUT_RDWR)
	})
}

// logIceSummary writes the view's ice-summary once; nothing when no offer arrived.
func (s *session) logIceSummary() {
	s.iceMu.Lock()
	viewing := s.iceViewing
	s.iceMu.Unlock()
	if !viewing {
		return
	}
	s.iceSummaryOn.Do(func() {
		s.iceMu.Lock()
		transport, pair := s.iceTransport, s.icePair
		s.iceMu.Unlock()
		// At "connected" the pair-change callback may not have run yet: ask ICE.
		if pair == nil && transport != nil {
			if selected, err := transport.GetSelectedCandidatePair(); err == nil && selected != nil {
				pair = selected
			}
		}
		s.iceMu.Lock()
		s.icePair = pair
		state := s.iceState
		if state == "" {
			state = "unfinished"
		}
		fields := iceSummaryFields(state, s.iceGathered, s.iceOffered, s.icePair)
		s.iceMu.Unlock()
		s.cfg.diag.log("ice-summary", fields...)
	})
}

func (s *session) closePeer() {
	s.pcMu.Lock()
	pc := s.pc
	s.pcMu.Unlock()
	if pc == nil {
		return
	}
	done := make(chan struct{})
	go func() {
		_ = pc.Close()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(closeTimeout):
	}
}

// peer is the connection the offer built (nil before one): a test closes it to
// reach the peer-failed path.
func (s *session) peer() *webrtc.PeerConnection {
	s.pcMu.Lock()
	defer s.pcMu.Unlock()
	return s.pc
}

// targetBitrate is what the sampler reads: pion's GCC target, clamped to the
// encoder's budget. Without an estimate (no TWCC negotiated, or before the first
// feedback) the offer's initial target stands, so the stream never depends on
// feedback.
func (s *session) targetBitrate() int {
	s.pcMu.Lock()
	estimator := s.estimator
	s.pcMu.Unlock()
	if estimator == nil {
		return initialTargetBps
	}
	bps := estimator.GetTargetBitrate()
	if bps <= 0 {
		return initialTargetBps
	}
	return s.guard.apply(clampTargetMax(bps, s.ceiling()))
}

// sessionMaxBps is the ceiling the offer asked for (maxTargetBps by default).
func (s *session) sessionMaxBps() int {
	if s.maxBps <= 0 {
		return maxTargetBps
	}
	return s.maxBps
}

// ceiling is the encoder-target ceiling in force: the session's, except on a
// relayed (TURN) path, where it falls back to maxTargetBps so HD degrades
// instead of stalling.
func (s *session) ceiling() int {
	if s.relayed.Load() {
		return maxTargetBps
	}
	return s.sessionMaxBps()
}

// pairIsRelay reports whether a selected ICE pair goes through a TURN relay.
func pairIsRelay(local, remote webrtc.ICECandidateType) bool {
	return local == webrtc.ICECandidateTypeRelay || remote == webrtc.ICECandidateTypeRelay
}
