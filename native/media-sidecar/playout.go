package main

// The playout-delay header extension: when the phone offers it, every packet we
// send says "min 0, max 0" — keep the receiver's jitter buffer as shallow as it
// can make it, because this is a live window, not a stream to smooth.
// Design: docs/feat/live-lv1b.md (A, "session.go").

import (
	"strings"
	"sync/atomic"

	"github.com/pion/interceptor"
	"github.com/pion/rtp"
)

const playoutDelayURI = "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay"

// playoutDelayState carries what the answer has to say about the negotiation.
type playoutDelayState struct {
	negotiated atomic.Bool
}

// parseExtmap finds the numeric id the SDP maps to uri. Pure, because both the
// offer check (what we report) and BindLocalStream (what we write) rest on it.
func parseExtmap(sdp, uri string) (uint8, bool) {
	for _, line := range strings.Split(sdp, "\n") {
		line = strings.TrimRight(line, "\r")
		rest, ok := strings.CutPrefix(line, "a=extmap:")
		if !ok {
			continue
		}
		// a=extmap:<id>[/<direction>] <uri>
		idPart, target, found := strings.Cut(rest, " ")
		if !found || strings.TrimSpace(target) != uri {
			continue
		}
		idText, _, _ := strings.Cut(idPart, "/")
		id, err := parseUint8(idText)
		if err != nil {
			continue
		}
		return id, true
	}
	return 0, false
}

func parseUint8(text string) (uint8, error) {
	var value uint8
	if text == "" {
		return 0, errShortAU
	}
	for _, c := range text {
		if c < '0' || c > '9' {
			return 0, errShortAU
		}
		next := int(value)*10 + int(c-'0')
		if next > 255 {
			return 0, errShortAU
		}
		value = uint8(next)
	}
	return value, nil
}

func offerHasPlayoutDelay(sdp string) bool {
	_, ok := parseExtmap(sdp, playoutDelayURI)
	return ok
}

type playoutDelayFactory struct {
	state *playoutDelayState
}

func newPlayoutDelayFactory(state *playoutDelayState) *playoutDelayFactory {
	return &playoutDelayFactory{state: state}
}

func (f *playoutDelayFactory) NewInterceptor(_ string) (interceptor.Interceptor, error) {
	return &playoutDelayInterceptor{state: f.state}, nil
}

type playoutDelayInterceptor struct {
	interceptor.NoOp
	state *playoutDelayState
}

func (i *playoutDelayInterceptor) BindLocalStream(
	info *interceptor.StreamInfo, writer interceptor.RTPWriter,
) interceptor.RTPWriter {
	id, ok := headerExtensionID(info.RTPHeaderExtensions, playoutDelayURI)
	if !ok {
		// The phone did not offer it: send untouched packets.
		return writer
	}
	i.state.negotiated.Store(true)
	return interceptor.RTPWriterFunc(func(header *rtp.Header, payload []byte, attributes interceptor.Attributes) (int, error) {
		if err := setPlayoutDelay(header, id); err != nil {
			return 0, err
		}
		return writer.Write(header, payload, attributes)
	})
}

// setPlayoutDelay writes min 0 / max 0. The profile is set here because the
// header we are handed has none yet: rtp refuses a non-zero id outside the RFC
// 8285 one-byte form ("header extension id must be 0 for non-RFC 5285
// extensions"), and the one-byte form is what a browser reads.
func setPlayoutDelay(header *rtp.Header, id uint8) error {
	header.Extension = true
	if header.ExtensionProfile != rtp.ExtensionProfileOneByte && header.ExtensionProfile != rtp.ExtensionProfileTwoByte {
		header.ExtensionProfile = rtp.ExtensionProfileOneByte
	}
	return header.SetExtension(id, []byte{0, 0, 0})
}

func headerExtensionID(extensions []interceptor.RTPHeaderExtension, uri string) (uint8, bool) {
	for _, ext := range extensions {
		if ext.URI == uri {
			return uint8(ext.ID), true
		}
	}
	return 0, false
}
