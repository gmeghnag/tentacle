package main

// The WebRTC peer: the phone offers, we answer, and encoded access units become
// RTP. Design: docs/feat/live-lv1b.md (A "session.go", failure modes).
//
// Two rules shape everything here. The fd-3 read loop never waits on pion, so an
// EOF (the helper went away) is always seen; and nothing is ever sent to the
// helper except fixed-token control frames — no SDP, candidate or address.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/interceptor"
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
)

const h264Fmtp = "packetization-mode=1;profile-level-id=42e01f"

// config is what a test needs to reach the peer over loopback. Production never
// sets it: the phone must reach us over the LAN.
type config struct {
	loopback bool
}

type front interface {
	io.Reader
	io.Writer
	io.Closer
}

var errFrontClosed = errors.New("front closed")

type session struct {
	front front
	cfg   config

	writeMu sync.Mutex
	closed  atomic.Bool

	track      *webrtc.TrackLocalStaticSample
	playout *playoutDelayState

	pcMu sync.Mutex
	pc   *webrtc.PeerConnection

	sampler *bitrateSampler
	stopRTCP chan struct{}
	rtcpOnce sync.Once

	teardownOnce sync.Once

	ptsMu   sync.Mutex
	lastPTS uint64
	havePTS bool
}

func h264Codec() webrtc.RTPCodecCapability {
	return webrtc.RTPCodecCapability{
		MimeType:    webrtc.MimeTypeH264,
		ClockRate:   90000,
		SDPFmtpLine: h264Fmtp,
	}
}

// run is the whole life of the sidecar: hello, then frames until the front
// closes, `stop` arrives, or the peer fails.
func run(f front, cfg config) error {
	s := &session{front: f, cfg: cfg, playout: &playoutDelayState{}, stopRTCP: make(chan struct{})}
	defer s.teardown()

	if err := s.sendCtrl(helloMsg{T: "hello", V: helloVersion}); err != nil {
		return err
	}

	for {
		fr, err := readFrame(f)
		if err != nil {
			if isFrontEnd(err) {
				return nil
			}
			return err // a framing violation ends the stream
		}
		switch fr.kind {
		case frameAU:
			au, perr := parseAU(fr.payload)
			if perr != nil {
				return perr
			}
			if err := s.writeAU(au); err != nil {
				return err
			}
		case frameCtrl:
			msg, perr := parseCtrl(fr.payload)
			if perr != nil {
				return perr
			}
			// An unknown "t" is ignored, not a violation.
			switch msg.T {
			case "offer":
				if err := s.startPeer(msg.SDP); err != nil {
					return err
				}
			case "stop":
				return nil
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
	_ = s.sendCtrl(stateMsg{T: "state", State: state, Reason: reason})
}

// writeAU hands one access unit to pion. Before the offer there is no track, and
// those AUs are dropped: the helper starts capture on `state connected`.
func (s *session) writeAU(au accessUnit) error {
	if s.track == nil {
		return nil
	}
	return s.track.WriteSample(media.Sample{Data: au.data, Duration: s.sampleDuration(au.pts)})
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

func (s *session) startPeer(sdpText string) error {
	s.pcMu.Lock()
	already := s.pc != nil
	s.pcMu.Unlock()
	if already {
		// The contract is one offer per stream; a second one is ignored.
		return nil
	}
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
	s.track = track
	s.pcMu.Lock()
	s.pc = pc
	s.pcMu.Unlock()
	go s.readRTCP(sender)

	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: sdpText}); err != nil {
		s.state(stateFailed, reasonBadOffer)
		return fmt.Errorf("bad offer: %w", err) // the text stays here, never on the wire
	}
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

	s.sampler = newBitrateSampler(s.targetBitrate, func(bps int) {
		_ = s.sendCtrl(bitrateMsg{T: "bitrate", Bps: bps})
	})
	go s.sampler.run()

	return s.sendCtrl(answerMsg{
		T:            "answer",
		SDP:          local.SDP,
		FEC:          false, // step 0: NACK only (docs/feat/live-lv1b.md, Execution)
		PlayoutDelay: offerHasPlayoutDelay(sdpText),
	})
}

func (s *session) newPeerConnection() (*webrtc.PeerConnection, error) {
	me := &webrtc.MediaEngine{}
	if err := me.RegisterCodec(webrtc.RTPCodecParameters{
		RTPCodecCapability: h264Codec(),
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
	if err := webrtc.ConfigureNack(me, registry); err != nil {
		return nil, err
	}
	if err := webrtc.ConfigureRTCPReports(registry); err != nil {
		return nil, err
	}
	// ConfigureTWCCSender, not ConfigureTWCCHeaderExtensionSender: the extension
	// alone leaves GCC's pacer with no feedback path and NOTHING is ever sent
	// (measured, docs/feat/live-lv1b.md Execution).
	if err := webrtc.ConfigureTWCCSender(me, registry); err != nil {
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
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return nil, err
	}
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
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
			switch packet.(type) {
			case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
				_ = s.sendCtrl(keyframeMsg{T: "keyframe"})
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
		if s.sampler != nil {
			s.sampler.close()
		}
		s.closePeer()
		s.closed.Store(true)
		_ = s.front.Close()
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

// targetBitrate is what the sampler reads. LV1b ships NO GCC estimator: with
// pion's `cc` interceptor registered, no packet ever reached the wire on this
// build (see Execution), and the plan's own rule is that the stream must never
// depend on feedback. The target therefore stays where the helper put it and no
// `bitrate` message is sent. LV1c wires a real estimator here.
func (s *session) targetBitrate() int {
	return initialTargetBps
}
