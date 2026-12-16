package main

// Framing between the helper and this sidecar, over the single inherited
// descriptor (fd 3): [u8 type][u32 BE length][payload]. Two types:
//
//	AU   = 1: [u64 BE pts µs][u8 flags, bit0 = keyframe][Annex-B]
//	CTRL = 2: JSON
//
// Design: docs/feat/live-lv1b.md (A). Nothing here allocates from a claimed
// length: the size is checked BEFORE the payload is read.

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"strings"

	"github.com/pion/webrtc/v4"
)

const (
	// maxAUPayload bounds one access unit; a 1440 px IDR is far below it.
	maxAUPayload = 4 << 20
	// maxCtrlPayload bounds one control frame (SDP included).
	maxCtrlPayload = 64 << 10

	frameHeaderSize = 5
)

type frameKind byte

const (
	frameAU   frameKind = 1
	frameCtrl frameKind = 2
)

var (
	errUnknownFrameKind = errors.New("unknown frame kind")
	errFrameTooLarge    = errors.New("frame payload too large")
	errShortAU          = errors.New("short access unit")
)

type frame struct {
	kind    frameKind
	payload []byte
}

func (k frameKind) maxPayload() int {
	switch k {
	case frameAU:
		return maxAUPayload
	case frameCtrl:
		return maxCtrlPayload
	default:
		return 0
	}
}

// readFrame reads exactly one frame. A frame whose declared length exceeds the
// kind's cap is refused before any payload byte is read, so a bogus length
// can never make this process allocate.
func readFrame(r io.Reader) (frame, error) {
	var header [frameHeaderSize]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return frame{}, err
	}
	kind := frameKind(header[0])
	limit := kind.maxPayload()
	if limit == 0 {
		return frame{}, errUnknownFrameKind
	}
	length := int(binary.BigEndian.Uint32(header[1:]))
	if length < 0 || length > limit {
		return frame{}, errFrameTooLarge
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(r, payload); err != nil {
		return frame{}, err
	}
	return frame{kind: kind, payload: payload}, nil
}

func writeFrame(w io.Writer, kind frameKind, payload []byte) error {
	if len(payload) > kind.maxPayload() {
		return errFrameTooLarge
	}
	buf := make([]byte, frameHeaderSize+len(payload))
	buf[0] = byte(kind)
	binary.BigEndian.PutUint32(buf[1:frameHeaderSize], uint32(len(payload)))
	copy(buf[frameHeaderSize:], payload)
	_, err := w.Write(buf)
	return err
}

const (
	auPtsSize   = 8
	auFlagsSize = 1
	auFlagIDR   = 1 << 0
)

type accessUnit struct {
	pts      uint64 // microseconds
	keyframe bool
	data     []byte
}

func parseAU(payload []byte) (accessUnit, error) {
	if len(payload) < auPtsSize+auFlagsSize {
		return accessUnit{}, errShortAU
	}
	pts := binary.BigEndian.Uint64(payload[:auPtsSize])
	flags := payload[auPtsSize]
	data := payload[auPtsSize+auFlagsSize:]
	if len(data) == 0 {
		return accessUnit{}, errShortAU
	}
	return accessUnit{pts: pts, keyframe: flags&auFlagIDR != 0, data: data}, nil
}

func encodeAU(au accessUnit) []byte {
	out := make([]byte, auPtsSize+auFlagsSize+len(au.data))
	binary.BigEndian.PutUint64(out[:auPtsSize], au.pts)
	if au.keyframe {
		out[auPtsSize] = auFlagIDR
	}
	copy(out[auPtsSize+auFlagsSize:], au.data)
	return out
}

// ctrlIn is an inbound control message. Unknown members are ignored (a strip
// decode), and an unknown "t" is ignored by the caller.
type ctrlIn struct {
	T   string `json:"t"`
	SDP string `json:"sdp"`
	// Ice is our relay's TURN grant, present only when there is one
	// (docs/feat/live-lv4.md); absent = LV1's host-only peer.
	Ice []iceIn `json:"ice"`
	// MaxBps is the session's estimator ceiling (docs/feat/live-video-hd.md):
	// present only for an HD stream. 0 or absent = today's 6 Mbit/s; a present
	// value is clamped by resolveMaxBps, never trusted as is.
	MaxBps int `json:"maxBps"`
}

// iceIn is one ICE server as the helper forwards it.
type iceIn struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username"`
	Credential string   `json:"credential"`
}

// maxIceServers bounds both the servers and the URLs per server.
const maxIceServers = 4

// iceServersFrom keeps what the Mac's sidecar may use (OD4-6): `stun:` and
// `turn:` URLs without `transport=tcp` (UDP only: the Mac is at home, and the
// peer is UDP4-only), at most 4 URLs per server and 4 servers. Never a default.
func iceServersFrom(in []iceIn) []webrtc.ICEServer {
	var out []webrtc.ICEServer
	for _, server := range in {
		if len(out) == maxIceServers {
			break
		}
		var urls []string
		for _, url := range server.URLs {
			if len(urls) == maxIceServers {
				break
			}
			lower := strings.ToLower(url)
			if !strings.HasPrefix(lower, "stun:") && !strings.HasPrefix(lower, "turn:") {
				continue
			}
			if strings.Contains(lower, "transport=tcp") || strings.ContainsAny(url, " \t\r\n") {
				continue
			}
			urls = append(urls, url)
		}
		if len(urls) == 0 {
			continue
		}
		out = append(out, webrtc.ICEServer{URLs: urls, Username: server.Username, Credential: server.Credential})
	}
	return out
}

func parseCtrl(payload []byte) (ctrlIn, error) {
	var msg ctrlIn
	if err := json.Unmarshal(payload, &msg); err != nil {
		return ctrlIn{}, err
	}
	return msg, nil
}

// The outbound control messages. One type per message so every member it must
// carry is always present (fec:false and playoutDelay:false have to be said).
type helloMsg struct {
	T string `json:"t"`
	V int    `json:"v"`
}

type answerMsg struct {
	T            string `json:"t"`
	SDP          string `json:"sdp"`
	FEC          bool   `json:"fec"`
	PlayoutDelay bool   `json:"playoutDelay"`
}

type keyframeMsg struct {
	T string `json:"t"`
}

type bitrateMsg struct {
	T   string `json:"t"`
	Bps int    `json:"bps"`
}

type stateMsg struct {
	T      string `json:"t"`
	State  string `json:"state"`
	Reason string `json:"reason,omitempty"`
}

// Reason tokens are fixed: no error text and no address ever reaches the helper.
const (
	stateConnected = "connected"
	stateFailed    = "failed"
	stateClosed    = "closed"

	reasonBadOffer = "bad-offer"
	reasonNoH264   = "no-h264"
	reasonICE      = "ice"
	reasonInternal = "internal"
)

const helloVersion = 1
