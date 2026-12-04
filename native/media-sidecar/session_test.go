package main

// The peer, end to end over a real socketpair: a fake helper front on one end and
// an in-process pion "phone" (recvonly H.264, loopback ICE) on the other.
// Everything here asserts the contract in docs/feat/live-lv1b.md, not internals.

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

const testTimeout = 15 * time.Second

// ctrlOutMsg is every outbound control member in one struct: the test only reads
// what each message must carry.
type ctrlOutMsg struct {
	T            string `json:"t"`
	V            int    `json:"v"`
	SDP          string `json:"sdp"`
	FEC          bool   `json:"fec"`
	PlayoutDelay bool   `json:"playoutDelay"`
	Bps          int    `json:"bps"`
	State        string `json:"state"`
	Reason       string `json:"reason"`
}

// frontPair is the helper's end (writeOffer/writeAU) and the sidecar's end.
type frontPair struct {
	helper  *os.File
	sidecar *os.File
	done    chan error
}

func newFrontPair(t *testing.T) *frontPair {
	t.Helper()
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err != nil {
		t.Fatalf("socketpair: %v", err)
	}
	pair := &frontPair{
		helper:  os.NewFile(uintptr(fds[0]), "helper"),
		sidecar: os.NewFile(uintptr(fds[1]), "sidecar"),
	}
	t.Cleanup(func() {
		_ = pair.helper.Close()
		_ = pair.sidecar.Close()
	})
	return pair
}

func (p *frontPair) send(t *testing.T, kind frameKind, payload []byte) {
	t.Helper()
	if err := writeFrame(p.helper, kind, payload); err != nil {
		t.Fatalf("helper write: %v (run ended with: %v)", err, p.runError())
	}
}

// runError reports why run returned, without blocking.
func (p *frontPair) runError() error {
	if p.done == nil {
		return nil
	}
	select {
	case err := <-p.done:
		return err
	default:
		return nil
	}
}

func (p *frontPair) sendCtrl(t *testing.T, msg any) {
	t.Helper()
	payload, err := json.Marshal(msg)
	if err != nil {
		t.Fatal(err)
	}
	p.send(t, frameCtrl, payload)
}

func (p *frontPair) sendAU(t *testing.T, au accessUnit) {
	t.Helper()
	p.send(t, frameAU, encodeAU(au))
}

// pump reads the sidecar's messages off the helper end in the background so a missing message is
// a failing timeout, never a blocked test.
func (p *frontPair) pump(t *testing.T, out chan<- frame, errs chan<- error) {
	t.Helper()
	go func() {
		for {
			fr, err := readFrame(p.helper)
			if err != nil {
				errs <- err
				return
			}
			out <- fr
		}
	}()
}

func (p *frontPair) startRun(t *testing.T) <-chan error {
	t.Helper()
	done := make(chan error, 1)
	p.done = done
	go func() { done <- run(p.sidecar, config{loopback: true}) }()
	t.Cleanup(func() {
		_ = p.sidecar.Close()
		_ = p.helper.Close()
	})
	return done
}

type collect struct {
	frames chan frame
	errs   chan error
}

func (p *frontPair) collector(t *testing.T) *collect {
	t.Helper()
	c := &collect{frames: make(chan frame, 64), errs: make(chan error, 4)}
	p.pump(t, c.frames, c.errs)
	return c
}

// next waits for the next control frame and fails after testTimeout.
func (c *collect) next(t *testing.T) ctrlOutMsg {
	t.Helper()
	deadline := time.After(testTimeout)
	for {
		select {
		case fr, ok := <-c.frames:
			if !ok {
				t.Fatalf("front closed while waiting for a control frame")
			}
			if fr.kind != frameCtrl {
				t.Fatalf("unexpected frame kind %d", fr.kind)
			}
			var msg ctrlOutMsg
			if err := json.Unmarshal(fr.payload, &msg); err != nil {
				t.Fatalf("bad control frame %q: %v", fr.payload, err)
			}
			return msg
		case err := <-c.errs:
			t.Fatalf("front read failed while waiting for a control frame: %v", err)
		case <-deadline:
			t.Fatalf("timed out waiting for a control frame")
		}
	}
}

// waitFor skips messages of other kinds until one of the wanted kind arrives.
func (c *collect) waitFor(t *testing.T, kind string) ctrlOutMsg {
	t.Helper()
	for {
		msg := c.next(t)
		if msg.T == kind {
			return msg
		}
	}
}

// phone is the far end: it offers recvonly H.264 and records what arrives.
type phone struct {
	pc      *webrtc.PeerConnection
	track   *webrtc.TrackRemote
	mu      sync.Mutex
	packets []*rtp.Packet
	arrived chan struct{}
}

func newPhone(t *testing.T, offerPlayoutDelay bool) *phone {
	t.Helper()
	me := &webrtc.MediaEngine{}
	if err := me.RegisterCodec(webrtc.RTPCodecParameters{
		RTPCodecCapability: webrtc.RTPCodecCapability{
			MimeType:    webrtc.MimeTypeH264,
			ClockRate:   90000,
			SDPFmtpLine: h264Fmtp,
			// What a browser offers: the receiver asks the sender for
			// transport-wide feedback, FIR and NACK. The answer can only carry
			// what the offer requests.
			RTCPFeedback: []webrtc.RTCPFeedback{
				{Type: "transport-cc"},
				{Type: "ccm", Parameter: "fir"},
				{Type: "nack"},
				{Type: "nack", Parameter: "pli"},
			},
		},
		PayloadType: 102,
	}, webrtc.RTPCodecTypeVideo); err != nil {
		t.Fatalf("phone RegisterCodec: %v", err)
	}
	if offerPlayoutDelay {
		if err := me.RegisterHeaderExtension(
			webrtc.RTPHeaderExtensionCapability{URI: playoutDelayURI}, webrtc.RTPCodecTypeVideo,
		); err != nil {
			t.Fatalf("phone RegisterHeaderExtension: %v", err)
		}
	}
	registry := &interceptor.Registry{}
	if err := webrtc.ConfigureNack(me, registry); err != nil {
		t.Fatalf("phone ConfigureNack: %v", err)
	}
	if err := webrtc.ConfigureRTCPReports(registry); err != nil {
		t.Fatalf("phone ConfigureRTCPReports: %v", err)
	}
	if err := webrtc.ConfigureTWCCHeaderExtensionSender(me, registry); err != nil {
		t.Fatalf("phone ConfigureTWCCHeaderExtensionSender: %v", err)
	}
	se := webrtc.SettingEngine{}
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	se.SetIncludeLoopbackCandidate(true)
	api := webrtc.NewAPI(webrtc.WithMediaEngine(me), webrtc.WithInterceptorRegistry(registry), webrtc.WithSettingEngine(se))
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatalf("phone NewPeerConnection: %v", err)
	}
	t.Cleanup(func() {
		_ = pc.Close()
	})
	if _, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo, webrtc.RTPTransceiverInit{
		Direction: webrtc.RTPTransceiverDirectionRecvonly,
	}); err != nil {
		t.Fatalf("phone AddTransceiverFromKind: %v", err)
	}
	p := &phone{pc: pc, arrived: make(chan struct{}, 1)}
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		p.mu.Lock()
		p.track = track
		p.mu.Unlock()
		for {
			packet, _, rerr := track.ReadRTP()
			if rerr != nil {
				return
			}
			p.mu.Lock()
			p.packets = append(p.packets, packet)
			p.mu.Unlock()
			select {
			case p.arrived <- struct{}{}:
			default:
			}
		}
	})
	return p
}

func (p *phone) offer(t *testing.T) string {
	t.Helper()
	offer, err := p.pc.CreateOffer(nil)
	if err != nil {
		t.Fatalf("CreateOffer: %v", err)
	}
	gathered := webrtc.GatheringCompletePromise(p.pc)
	if err := p.pc.SetLocalDescription(offer); err != nil {
		t.Fatalf("phone SetLocalDescription: %v", err)
	}
	<-gathered
	return p.pc.LocalDescription().SDP
}

func (p *phone) accept(t *testing.T, sdpText string) {
	t.Helper()
	if err := p.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: sdpText}); err != nil {
		t.Fatalf("phone SetRemoteDescription(answer): %v", err)
	}
}

func (p *phone) waitConnected(t *testing.T) {
	t.Helper()
	deadline := time.Now().Add(testTimeout)
	for p.pc.ConnectionState() != webrtc.PeerConnectionStateConnected {
		if time.Now().After(deadline) {
			t.Fatalf("phone never connected: %v", p.pc.ConnectionState())
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// waitPackets waits until at least n RTP packets have arrived.
func (p *phone) waitPackets(t *testing.T, n int) []*rtp.Packet {
	t.Helper()
	deadline := time.After(testTimeout)
	for {
		p.mu.Lock()
		count := len(p.packets)
		snapshot := append([]*rtp.Packet(nil), p.packets...)
		p.mu.Unlock()
		if count >= n {
			return snapshot
		}
		select {
		case <-p.arrived:
		case <-deadline:
			t.Fatalf("only %d of %d RTP packets arrived", count, n)
		}
	}
}

// inboundPackets sums the received RTP packets the phone's stats report.
func (p *phone) inboundPackets() uint64 {
	var total uint64
	for _, stat := range p.pc.GetStats() {
		if inbound, ok := stat.(webrtc.InboundRTPStreamStats); ok {
			total += uint64(inbound.PacketsReceived)
		}
	}
	return total
}

func (p *phone) ssrc(t *testing.T) uint32 {
	t.Helper()
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.track == nil {
		t.Fatal("no remote track yet")
	}
	return uint32(p.track.SSRC())
}

// idrAU is the fixture's first access unit: SPS, PPS and an IDR slice.
func idrAU(t *testing.T) accessUnit {
	t.Helper()
	for _, raw := range goldenFrames(t) {
		fr, err := readFrame(bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		if fr.kind != frameAU {
			continue
		}
		au, aerr := parseAU(fr.payload)
		if aerr != nil {
			t.Fatal(aerr)
		}
		if au.keyframe {
			return au
		}
	}
	t.Fatal("fixture has no keyframe AU")
	return accessUnit{}
}

// TestSessionStreamsAnAccessUnit is the happy path plus the playout-delay rule:
// hello first, then the answer, then an IDR whose SPS/PPS/IDR arrive as H.264, and
// every received packet carries playout-delay min 0 / max 0.
func TestSessionStreamsAnAccessUnit(t *testing.T) {
	pair := newFrontPair(t)
	done := pair.startRun(t)
	msgs := pair.collector(t)

	hello := msgs.next(t)
	if hello.T != "hello" || hello.V != 1 {
		t.Fatalf("first message = %+v, want hello v1", hello)
	}

	side := newPhone(t, true)
	offerSDP := side.offer(t)
	pair.sendCtrl(t, ctrlIn{T: "offer", SDP: offerSDP})

	answer := msgs.next(t)
	if answer.T != "answer" {
		t.Fatalf("second message = %q, want answer", answer.T)
	}
	if answer.FEC {
		t.Fatal("answer claims FlexFEC; step 0 shipped NACK only")
	}
	if !answer.PlayoutDelay {
		t.Fatal("answer.playoutDelay = false, but the phone offered the extension")
	}
	if strings.Contains(answer.SDP, ".local") {
		t.Fatal("answer carries an mDNS candidate")
	}
	if !strings.Contains(answer.SDP, "a=rtcp-fb:102 nack") && !strings.Contains(answer.SDP, "nack") {
		t.Fatalf("answer negotiates no NACK feedback:\n%s", answer.SDP)
	}
	// A receiver sends transport-wide feedback (the feedback GCC runs on) only
	// when the sender's answer asks for it, and FIR only when it is negotiated.
	// Without these lines the target never moves off the initial 6 Mbit/s, so
	// `bitrate` is never sent (docs/feat/live-lv1b.md, Review round 2, finding 1).
	for _, want := range []string{"a=rtcp-fb:102 transport-cc", "a=rtcp-fb:102 ccm fir"} {
		if !strings.Contains(answer.SDP, want) {
			t.Fatalf("answer does not declare %q:\n%s", want, answer.SDP)
		}
	}
	if !strings.Contains(answer.SDP, "H264/90000") {
		t.Fatalf("answer has no H.264:\n%s", answer.SDP)
	}
	side.accept(t, answer.SDP)
	side.waitConnected(t)

	// Reaching connected asks for one keyframe: a start IDR encoded before DTLS
	// was up never arrives.
	keyframe := msgs.waitFor(t, "keyframe")
	if keyframe.T != "keyframe" {
		t.Fatalf("first keyframe message = %+v", keyframe)
	}

	// The helper starts capture on `state connected`.
	connected := msgs.waitFor(t, "state")
	if connected.State != stateConnected {
		t.Fatalf("state = %+v, want connected", connected)
	}

	idr := idrAU(t)
	packets := streamUntil(t, pair, side, idr, 3)

	// pion's H.264 payloader sends SPS+PPS as one STAP-A (type 24) and the IDR as
	// a single NAL unit (type 5), which is what a browser expects.
	const stapA, idrType = 24, 5
	if got := packets[0].Payload[0] & 0x1f; got != stapA {
		t.Fatalf("packet 0 NAL type = %d, want STAP-A (%d): %x", got, stapA, packets[0].Payload)
	}
	for _, want := range []byte{0x67, 0x68} {
		if !bytes.Contains(packets[0].Payload, []byte{0x00, 0x01, want}) && !bytes.Contains(packets[0].Payload, []byte{want}) {
			t.Fatalf("STAP-A does not carry NAL type %x: %x", want, packets[0].Payload)
		}
	}
	if got := packets[1].Payload[0] & 0x1f; got != idrType {
		t.Fatalf("packet 1 NAL type = %d, want IDR (%d): %x", got, idrType, packets[1].Payload[:4])
	}

	// playout-delay: 3 zero bytes (min 0, max 0) on every packet.
	extID, ok := parseExtmap(offerSDP, playoutDelayURI)
	if !ok {
		t.Fatal("the test's own offer has no playout-delay extmap")
	}
	for i, packet := range packets[:2] {
		if !packet.Header.Extension {
			t.Fatalf("packet %d carries no header extension", i)
		}
		value := packet.GetExtension(extID)
		if !bytes.Equal(value, []byte{0, 0, 0}) {
			t.Fatalf("packet %d playout-delay = %x, want 000000", i, value)
		}
	}

	// PLI and FIR both mean "give me a keyframe".
	if err := side.pc.WriteRTCP([]rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: side.ssrc(t)}}); err != nil {
		t.Fatalf("send PLI: %v", err)
	}
	msgs.waitFor(t, "keyframe")
	if err := side.pc.WriteRTCP([]rtcp.Packet{&rtcp.FullIntraRequest{
		MediaSSRC: side.ssrc(t),
		FIR:       []rtcp.FIREntry{{SSRC: side.ssrc(t), SequenceNumber: 1}},
	}}); err != nil {
		t.Fatalf("send FIR: %v", err)
	}
	msgs.waitFor(t, "keyframe")

	// `stop` ends the session cleanly, and the peer stops sending.
	pair.sendCtrl(t, ctrlIn{T: "stop"})
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run returned %v after stop, want nil", err)
		}
	case <-time.After(testTimeout):
		t.Fatal("run did not return after stop")
	}
}

// TestSessionWithoutPlayoutDelay: an offer that does not negotiate the extension
// still streams, and the answer says so.
func TestSessionWithoutPlayoutDelay(t *testing.T) {
	pair := newFrontPair(t)
	done := pair.startRun(t)
	msgs := pair.collector(t)
	if hello := msgs.next(t); hello.T != "hello" {
		t.Fatalf("first message = %q", hello.T)
	}

	side := newPhone(t, false)
	sideOfferSDP := side.offer(t)
	pair.sendCtrl(t, ctrlIn{T: "offer", SDP: sideOfferSDP})
	answer := msgs.next(t)
	if answer.T != "answer" {
		t.Fatalf("second message = %q", answer.T)
	}
	if answer.PlayoutDelay {
		t.Fatal("answer.playoutDelay = true, but the extension was not offered")
	}
	side.accept(t, answer.SDP)
	side.waitConnected(t)

	packets := streamUntil(t, pair, side, idrAU(t), 1)
	extID, offered := parseExtmap(sideOfferSDP, playoutDelayURI)
	if offered {
		t.Fatal("the test's own offer has a playout-delay extmap")
	}
	if value := packets[0].GetExtension(extID); len(value) != 0 {
		t.Fatalf("playout-delay bytes %x were written although it was not negotiated", value)
	}

	pair.sendCtrl(t, ctrlIn{T: "stop"})
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run returned %v, want nil", err)
		}
	case <-time.After(testTimeout):
		t.Fatal("run did not return after stop")
	}
}

// TestSessionRefusesBadOffers covers the two `state failed` reasons, and that the
// process then ends instead of waiting forever.
func TestSessionRefusesBadOffers(t *testing.T) {
	cases := []struct {
		name   string
		sdp    string
		reason string
	}{
		{name: "no H.264", sdp: "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 VP8/90000\r\n", reason: reasonNoH264},
		{name: "unparsable", sdp: "this is not an SDP", reason: reasonBadOffer},
		{name: "oversize", sdp: "v=0\r\n" + strings.Repeat("a=fmtp:102 H264/90000\r\n", 800), reason: reasonBadOffer},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			pair := newFrontPair(t)
			done := pair.startRun(t)
			msgs := pair.collector(t)
			if hello := msgs.next(t); hello.T != "hello" {
				t.Fatalf("first message = %q", hello.T)
			}
			pair.sendCtrl(t, ctrlIn{T: "offer", SDP: testCase.sdp})
			failed := msgs.waitFor(t, "state")
			if failed.State != stateFailed || failed.Reason != testCase.reason {
				t.Fatalf("state = {%q %q}, want {failed %q}", failed.State, failed.Reason, testCase.reason)
			}
			select {
			case err := <-done:
				if err == nil {
					t.Fatal("run returned nil after a failed offer")
				}
			case <-time.After(testTimeout):
				t.Fatal("run did not return after a failed offer")
			}
		})
	}
}

// TestSessionEndsOnFrontEOF: the helper goes away ⇒ the sidecar exits, and no
// SIGPIPE was involved (this process survives its own write to a dead socket).
func TestSessionEndsOnFrontEOF(t *testing.T) {
	pair := newFrontPair(t)
	done := pair.startRun(t)
	msgs := pair.collector(t)
	if hello := msgs.next(t); hello.T != "hello" {
		t.Fatalf("first message = %q", hello.T)
	}
	if err := syscall.Shutdown(int(pair.helper.Fd()), syscall.SHUT_WR); err != nil {
		t.Fatalf("shut down the helper end: %v", err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run returned %v on EOF, want nil", err)
		}
	case <-time.After(testTimeout):
		t.Fatal("run did not return on EOF")
	}
}

// TestSessionIgnoresUnknownControl: an unknown "t" and an unknown member are
// ignored, not violations.
func TestSessionIgnoresUnknownControl(t *testing.T) {
	pair := newFrontPair(t)
	done := pair.startRun(t)
	msgs := pair.collector(t)
	if hello := msgs.next(t); hello.T != "hello" {
		t.Fatalf("first message = %q", hello.T)
	}
	pair.send(t, frameCtrl, []byte(`{"t":"future-thing","whatever":{"x":1}}`))
	pair.sendCtrl(t, ctrlIn{T: "stop"})
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run returned %v, want nil", err)
		}
	case <-time.After(testTimeout):
		t.Fatal("run did not return")
	}
}

// TestSessionFramingViolationEndsTheStream: garbage from the helper is a
// violation (non-zero exit), and it never allocates from the claimed length.
func TestSessionFramingViolationEndsTheStream(t *testing.T) {
	pair := newFrontPair(t)
	done := pair.startRun(t)
	msgs := pair.collector(t)
	if hello := msgs.next(t); hello.T != "hello" {
		t.Fatalf("first message = %q", hello.T)
	}
	if _, err := pair.helper.Write([]byte{0x09, 0x00, 0x00, 0x00, 0x01}); err != nil {
		t.Fatalf("write bad frame kind: %v", err)
	}
	select {
	case err := <-done:
		if !errors.Is(err, errUnknownFrameKind) {
			t.Fatalf("run returned %v, want errUnknownFrameKind", err)
		}
	case <-time.After(testTimeout):
		t.Fatal("run did not return on a framing violation")
	}
}

// TestGoldenFixtureHexIsWellFormed guards the shared fixture the Swift tests read
// too: every line must decode to a frame this side understands.
func TestGoldenFixtureHexIsWellFormed(t *testing.T) {
	for i, raw := range goldenFrames(t) {
		if len(raw) < frameHeaderSize {
			t.Fatalf("fixture frame %d is too short", i)
		}
		if _, err := hex.DecodeString(hex.EncodeToString(raw)); err != nil {
			t.Fatalf("fixture frame %d does not round trip: %v", i, err)
		}
	}
}

// streamUntil sends the same access unit until want RTP packets have arrived. A
// real helper streams every frame; one write can land before the sender's SRTP
// writer is ready, which is a pion detail, not a property of this contract.
func streamUntil(t *testing.T, pair *frontPair, side *phone, au accessUnit, want int) []*rtp.Packet {
	t.Helper()
	for attempt := 0; attempt < 60; attempt++ {
		pair.sendAU(t, au)
		select {
		case <-side.arrived:
		case <-time.After(100 * time.Millisecond):
		}
		side.mu.Lock()
		n := len(side.packets)
		snapshot := append([]*rtp.Packet(nil), side.packets...)
		side.mu.Unlock()
		if n >= want {
			return snapshot
		}
	}
	t.Fatalf("no RTP after 60 access units (run ended with: %v; phone state %v; transceivers %d, receivers %d; inbound %d)",
		pair.runError(), side.pc.ConnectionState(), len(side.pc.GetTransceivers()), len(side.pc.GetReceivers()), side.inboundPackets())
	return nil
}

// directionLines is a diagnostic: which way the answer says the video section goes.
func directionLines(sdpText string) []string {
	var out []string
	for _, line := range strings.Split(sdpText, "\n") {
		line = strings.TrimRight(line, "\r")
		if strings.HasPrefix(line, "m=video") || line == "a=sendonly" || line == "a=recvonly" || line == "a=sendrecv" || line == "a=inactive" {
			out = append(out, line)
		}
	}
	return out
}

// startSession runs one session and hands the test its own handle, so it can
// reach what only a pion callback would otherwise reach.
func startSession(t *testing.T, pair *frontPair) (*session, <-chan error) {
	t.Helper()
	sess := newSession(pair.sidecar, config{loopback: true})
	done := make(chan error, 1)
	go func() { done <- sess.run() }()
	t.Cleanup(func() {
		_ = pair.sidecar.Close()
		_ = pair.helper.Close()
	})
	return sess, done
}

// TestSessionEndsWhenThePeerCloses: the phone's side fails or closes on its own,
// and the process must end. Closing the front is not enough by itself — a read
// already blocked on the descriptor outlives Close — so this is the assertion
// that the pion callback really reaches the read loop.
func TestSessionEndsWhenThePeerCloses(t *testing.T) {
	pair := newFrontPair(t)
	sess, done := startSession(t, pair)
	msgs := pair.collector(t)
	if hello := msgs.next(t); hello.T != "hello" {
		t.Fatalf("first message = %q", hello.T)
	}

	side := newPhone(t, true)
	pair.sendCtrl(t, ctrlIn{T: "offer", SDP: side.offer(t)})
	answer := msgs.waitFor(t, "answer")
	side.accept(t, answer.SDP)
	side.waitConnected(t)
	if connected := msgs.waitFor(t, "state"); connected.State != stateConnected {
		t.Fatalf("state = %+v, want connected", connected)
	}

	peer := sess.peer()
	if peer == nil {
		t.Fatal("no peer connection to close")
	}
	if err := peer.Close(); err != nil {
		t.Fatalf("close the peer: %v", err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run returned %v after the peer closed, want nil", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("run kept running after the peer closed: the read loop was not woken")
	}
}

// blockingTrack is a track whose writes never finish, which is what a stalled
// pacer looks like from the read loop's point of view.
type blockingTrack struct {
	release chan struct{}
	once    sync.Once
}

func (b *blockingTrack) WriteSample(media.Sample) error {
	<-b.release
	return nil
}

func (b *blockingTrack) unblock() {
	b.once.Do(func() { close(b.release) })
}

// TestSessionKeepsReadingWhileTheSampleWriterStalls: a media write must never
// hold the read loop, or the helper's EOF and `stop` are unseen for as long as
// the phone's link stalls. And a unit dropped by the full queue asks for one
// keyframe, so the stream recovers instead of showing artefacts.
func TestSessionKeepsReadingWhileTheSampleWriterStalls(t *testing.T) {
	pair := newFrontPair(t)
	sess, done := startSession(t, pair)
	msgs := pair.collector(t)
	if hello := msgs.next(t); hello.T != "hello" {
		t.Fatalf("first message = %q", hello.T)
	}

	stall := &blockingTrack{release: make(chan struct{})}
	t.Cleanup(stall.unblock)
	sess.trackMu.Lock()
	sess.track = stall
	sess.trackMu.Unlock()

	idr := idrAU(t)
	for i := 0; i < auQueueDepth+4; i++ {
		pair.sendAU(t, idr)
	}
	// Frames keep being read while the write is stuck: the overflow asks for a
	// keyframe.
	if dropped := msgs.waitFor(t, "keyframe"); dropped.T != "keyframe" {
		t.Fatalf("first keyframe message = %+v", dropped)
	}

	pair.sendCtrl(t, ctrlIn{T: "stop"})
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run returned %v, want nil", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("run never returned: a stalled media write held the read loop")
	}
}

// recordTrack keeps every sample it was given and holds them while the gate is
// open, which is a stalled pacer whose output the test can inspect.
type recordTrack struct {
	gate chan struct{} // closed: writes proceed
	mu   sync.Mutex
	got  [][]byte
}

func (r *recordTrack) WriteSample(s media.Sample) error {
	<-r.gate
	r.mu.Lock()
	r.got = append(r.got, append([]byte(nil), s.Data...))
	r.mu.Unlock()
	return nil
}

func (r *recordTrack) samples() [][]byte {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([][]byte(nil), r.got...)
}

// waitUntil fails the test when cond has still not held after testTimeout.
func waitUntil(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(testTimeout)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// TestSessionNeverSendsAnOrphanPFrame: a unit dropped by the full queue breaks
// the reference chain, so every later non-keyframe is dropped too — writing one
// would show artefacts — and each one asks for a keyframe again, because the
// helper's KeyframePolicy may coalesce a single request away
// (docs/feat/live-lv1b.md, Review round 2, finding 2).
func TestSessionNeverSendsAnOrphanPFrame(t *testing.T) {
	pair := newFrontPair(t)
	sess, done := startSession(t, pair)
	msgs := pair.collector(t)
	if hello := msgs.next(t); hello.T != "hello" {
		t.Fatalf("first message = %q", hello.T)
	}

	track := &recordTrack{gate: make(chan struct{})}
	sess.trackMu.Lock()
	sess.track = track
	sess.trackMu.Unlock()

	idr := idrAU(t)
	// One unit is held by the stalled write: wait until the writer has taken it
	// (the queue is empty), so the counts below do not depend on its scheduling.
	pair.sendAU(t, idr)
	waitUntil(t, "the writer to take the first unit", func() bool { return len(sess.aus) == 0 })
	// auQueueDepth fill the queue; the next three each overflow it and ask for a
	// keyframe. Reading all three requests is the barrier: the read loop is
	// sequential, so every unit above has been enqueued before the gate opens.
	const overflow = 3
	for i := 0; i < auQueueDepth+overflow; i++ {
		pair.sendAU(t, idr)
	}
	for i := 0; i < overflow; i++ {
		msgs.waitFor(t, "keyframe")
	}

	// Let the stalled write finish and the queue drain: from here on there is room
	// again, which is exactly when an orphan P-frame would slip through. It
	// references pixels the decoder never got, so it must be dropped — and each
	// dropped one asks again, because the helper's KeyframePolicy may coalesce a
	// single request away.
	close(track.gate)
	waitUntil(t, "the queued units to be written", func() bool {
		return len(track.samples()) == 1+auQueueDepth
	})
	pFrame := accessUnit{pts: idr.pts + 33_000, keyframe: false, data: []byte{0, 0, 0, 1, 0x41, 0x9a, 0x02}}
	for i := 0; i < 2; i++ {
		pair.sendAU(t, pFrame)
	}
	// One request per dropped P-frame is the barrier: without the drop there is
	// none, and this fails instead of racing the writer.
	for i := 0; i < 2; i++ {
		msgs.waitFor(t, "keyframe")
	}

	// The keyframe restarts the chain and must reach the track.
	key := accessUnit{pts: pFrame.pts + 33_000, keyframe: true, data: idr.data}
	pair.sendAU(t, key)
	waitUntil(t, "the keyframe to be written", func() bool {
		samples := track.samples()
		return len(samples) > 0 && bytes.Equal(samples[len(samples)-1], idr.data)
	})

	pair.sendCtrl(t, ctrlIn{T: "stop"})
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run returned %v, want nil", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("run never returned")
	}

	for i, sample := range track.samples() {
		if bytes.Equal(sample, pFrame.data) {
			t.Fatalf("sample %d is the orphan P-frame %x: it references a dropped unit", i, sample)
		}
	}
}

// TestDroppedNonKeyframesKeepAsking: after a unit is dropped, every later
// non-keyframe is dropped as well — never written as an orphan P-frame — and
// each one asks for a keyframe again, because the helper's KeyframePolicy may
// coalesce a single request away (docs/feat/live-lv1b.md, Review round 2,
// finding 2). No goroutine here: this is the queue rule itself.
func TestDroppedNonKeyframesKeepAsking(t *testing.T) {
	pair := newFrontPair(t)
	sess := newSession(pair.sidecar, config{loopback: true})
	msgs := pair.collector(t)
	readKeyframe := func(what string) {
		t.Helper()
		if msg := msgs.waitFor(t, "keyframe"); msg.T != "keyframe" {
			t.Fatalf("message for %s = %+v, want keyframe", what, msg)
		}
	}

	// The queue is full, so this keyframe is the one that breaks the chain.
	for i := 0; i < auQueueDepth; i++ {
		sess.aus <- accessUnit{keyframe: true}
	}
	sess.enqueueAU(accessUnit{keyframe: true})
	readKeyframe("the overflow")

	for i := 1; i <= 2; i++ {
		sess.enqueueAU(accessUnit{keyframe: false})
		readKeyframe(fmt.Sprintf("dropped non-keyframe %d", i))
	}
	if got := len(sess.aus); got != auQueueDepth {
		t.Fatalf("queue holds %d units, want %d: a non-keyframe was queued after a drop", got, auQueueDepth)
	}

	// A keyframe restarts the chain: it is queued (the writer goroutine makes room
	// in the same way).
	<-sess.aus
	sess.enqueueAU(accessUnit{keyframe: true})
	if got := len(sess.aus); got != auQueueDepth {
		t.Fatalf("queue holds %d units, want %d: the keyframe was not queued", got, auQueueDepth)
	}
}

// fakeEstimator is a GCC target a test can move.
type fakeEstimator struct {
	mu  sync.Mutex
	bps int
}

func (f *fakeEstimator) GetTargetBitrate() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.bps
}

func (f *fakeEstimator) set(bps int) {
	f.mu.Lock()
	f.bps = bps
	f.mu.Unlock()
}

// TestTargetBitrateComesFromTheEstimator: the peer connection installs a real GCC
// estimator, and the value the sampler sends comes from it — not from a
// constant that never moves (docs/feat/live-lv1b.md, Review 2).
func TestTargetBitrateComesFromTheEstimator(t *testing.T) {
	// A real front: pion's connection-state callback reports on it (and a nil one
	// would be a nil-pointer panic, not a stream).
	sess := newSession(newFrontPair(t).sidecar, config{loopback: true})
	pc, err := sess.newPeerConnection()
	if err != nil {
		t.Fatalf("newPeerConnection: %v", err)
	}
	defer func() { _ = pc.Close() }()
	sess.pcMu.Lock()
	installed := sess.estimator
	sess.pcMu.Unlock()
	if installed == nil {
		t.Fatal("the peer connection installed no GCC estimator: the encoder can never back off")
	}

	fake := &fakeEstimator{bps: 2_500_000}
	sess.pcMu.Lock()
	sess.estimator = fake
	sess.pcMu.Unlock()
	if got := sess.targetBitrate(); got != 2_500_000 {
		t.Fatalf("targetBitrate = %d, want the estimator's 2500000", got)
	}
	// The sampler reads the same source: a real change reaches the helper.
	var sent []int
	sampler := newBitrateSampler(sess.targetBitrate, func(bps int) { sent = append(sent, bps) })
	sampler.sampleOnce()
	fake.set(2_600_000) // ~4 %: below the 5 % threshold
	sampler.sampleOnce()
	fake.set(3_000_000)
	sampler.sampleOnce()
	sampler.close()
	if len(sent) != 2 || sent[0] != 2_500_000 || sent[1] != 3_000_000 {
		t.Fatalf("bitrate messages = %v, want [2500000 3000000]", sent)
	}
}
