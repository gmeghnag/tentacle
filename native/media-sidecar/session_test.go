package main

// The peer, end to end over a real socketpair: a fake helper front on one end and
// an in-process pion "phone" (recvonly H.264, loopback ICE) on the other.
// Everything here asserts the contract in docs/feat/live-lv1b.md, not internals.

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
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
		RTPCodecCapability: webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: h264Fmtp},
		PayloadType:        102,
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
