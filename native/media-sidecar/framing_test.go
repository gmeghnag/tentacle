package main

import (
	"bufio"
	"bytes"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"strings"
	"testing"
)

// goldenFrames reads testdata/frames.hex: one complete frame per non-comment
// line, hex encoded. The Swift SidecarTests read the same file, so the two ends
// cannot drift apart.
func goldenFrames(t *testing.T) [][]byte {
	t.Helper()
	file, err := os.Open("testdata/frames.hex")
	if err != nil {
		t.Fatalf("open fixture: %v", err)
	}
	defer func() { _ = file.Close() }()
	var frames [][]byte
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64<<10), 1<<20)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		raw, derr := hex.DecodeString(line)
		if derr != nil {
			t.Fatalf("bad fixture line %q: %v", line, derr)
		}
		frames = append(frames, raw)
	}
	if err := scanner.Err(); err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	if len(frames) != 4 {
		t.Fatalf("fixture has %d frames, want 4", len(frames))
	}
	return frames
}

func TestFramingGoldenBytes(t *testing.T) {
	frames := goldenFrames(t)
	wantKinds := []frameKind{frameAU, frameAU, frameCtrl, frameCtrl}
	for i, raw := range frames {
		fr, err := readFrame(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("frame %d: readFrame: %v", i, err)
		}
		if fr.kind != wantKinds[i] {
			t.Fatalf("frame %d: kind %d, want %d", i, fr.kind, wantKinds[i])
		}
		// Round trip: what we read re-encodes to the same bytes.
		var buf bytes.Buffer
		if err := writeFrame(&buf, fr.kind, fr.payload); err != nil {
			t.Fatalf("frame %d: writeFrame: %v", i, err)
		}
		if !bytes.Equal(buf.Bytes(), raw) {
			t.Fatalf("frame %d: round trip mismatch:\n got %x\nwant %x", i, buf.Bytes(), raw)
		}
	}

	// The first frame is the IDR: pts and the keyframe bit must survive.
	fr, err := readFrame(bytes.NewReader(frames[0]))
	if err != nil {
		t.Fatal(err)
	}
	au, err := parseAU(fr.payload)
	if err != nil {
		t.Fatal(err)
	}
	if au.pts != 1000000 || !au.keyframe {
		t.Fatalf("au = {pts:%d keyframe:%v}, want {1000000 true}", au.pts, au.keyframe)
	}
	if !bytes.HasPrefix(au.data, []byte{0x00, 0x00, 0x00, 0x01, 0x67}) {
		t.Fatalf("au data does not start with an Annex-B SPS: %x", au.data[:6])
	}
	if !bytes.Equal(encodeAU(au), fr.payload) {
		t.Fatal("encodeAU(parseAU(payload)) != payload")
	}

	second, err := readFrame(bytes.NewReader(frames[1]))
	if err != nil {
		t.Fatal(err)
	}
	au2, err := parseAU(second.payload)
	if err != nil {
		t.Fatal(err)
	}
	if au2.keyframe {
		t.Fatal("second AU reports a keyframe")
	}
	if au2.pts != 1033000 {
		t.Fatalf("second au pts = %d, want 1033000", au2.pts)
	}

	ctrl, err := parseCtrl(frames[2][frameHeaderSize:])
	if err != nil {
		t.Fatal(err)
	}
	if ctrl.T != "hello" {
		t.Fatalf("ctrl t = %q, want hello", ctrl.T)
	}
}

// oneByteReader hands out a single byte per Read: the framing must not depend on
// a message arriving in one piece (a socketpair gives no such promise).
type oneByteReader struct {
	inner io.Reader
}

func (r oneByteReader) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	return r.inner.Read(p[:1])
}

func TestFramingSplitReads(t *testing.T) {
	var stream bytes.Buffer
	for _, raw := range goldenFrames(t) {
		stream.Write(raw)
	}
	reader := oneByteReader{inner: bytes.NewReader(stream.Bytes())}
	for i := 0; i < 4; i++ {
		if _, err := readFrame(reader); err != nil {
			t.Fatalf("frame %d over a 1-byte reader: %v", i, err)
		}
	}
	if _, err := readFrame(reader); !errors.Is(err, io.EOF) {
		t.Fatalf("after the last frame: %v, want EOF", err)
	}
}

func TestFramingSizeCaps(t *testing.T) {
	// Exactly at the cap: accepted.
	payload := make([]byte, maxAUPayload)
	var buf bytes.Buffer
	if err := writeFrame(&buf, frameAU, payload); err != nil {
		t.Fatalf("4 MiB frame refused: %v", err)
	}
	fr, err := readFrame(bytes.NewReader(buf.Bytes()))
	if err != nil {
		t.Fatalf("4 MiB frame not readable: %v", err)
	}
	if len(fr.payload) != maxAUPayload {
		t.Fatalf("payload %d bytes, want %d", len(fr.payload), maxAUPayload)
	}
	if err := writeFrame(io.Discard, frameAU, make([]byte, maxAUPayload+1)); !errors.Is(err, errFrameTooLarge) {
		t.Fatalf("4 MiB + 1 accepted by writeFrame: %v", err)
	}

	// Over the cap: refused from the header alone. Nothing follows the header,
	// so a reader that tried to read the payload would report ErrUnexpectedEOF
	// instead of errFrameTooLarge — this is what proves the check comes first.
	var header bytes.Buffer
	header.WriteByte(byte(frameAU))
	header.Write([]byte{0x00, 0x40, 0x00, 0x01}) // 4 MiB + 1
	if _, err := readFrame(&header); !errors.Is(err, errFrameTooLarge) {
		t.Fatalf("oversize header: %v, want errFrameTooLarge", err)
	}

	// The control cap is its own (smaller) limit.
	var ctrlHeader bytes.Buffer
	ctrlHeader.WriteByte(byte(frameCtrl))
	ctrlHeader.Write([]byte{0x00, 0x01, 0x00, 0x01}) // 64 KiB + 1
	if _, err := readFrame(&ctrlHeader); !errors.Is(err, errFrameTooLarge) {
		t.Fatalf("oversize control header: %v, want errFrameTooLarge", err)
	}
}

func TestFramingViolations(t *testing.T) {
	t.Run("unknown kind", func(t *testing.T) {
		raw := []byte{0x07, 0x00, 0x00, 0x00, 0x00}
		if _, err := readFrame(bytes.NewReader(raw)); !errors.Is(err, errUnknownFrameKind) {
			t.Fatalf("err = %v, want errUnknownFrameKind", err)
		}
	})
	t.Run("short AU", func(t *testing.T) {
		// Fewer than 9 bytes: no room for pts + flags.
		for _, size := range []int{0, 8} {
			if _, err := parseAU(make([]byte, size)); !errors.Is(err, errShortAU) {
				t.Fatalf("parseAU(%d bytes) = %v, want errShortAU", size, err)
			}
		}
		// pts and flags but no Annex-B byte.
		if _, err := parseAU(make([]byte, auPtsSize+auFlagsSize)); !errors.Is(err, errShortAU) {
			t.Fatalf("AU with an empty payload = %v, want errShortAU", err)
		}
	})
	t.Run("bad control JSON", func(t *testing.T) {
		if _, err := parseCtrl([]byte("{not json")); err == nil {
			t.Fatal("bad JSON accepted")
		}
	})
	t.Run("unknown control member and type", func(t *testing.T) {
		msg, err := parseCtrl([]byte(`{"t":"future","extra":{"a":1}}`))
		if err != nil {
			t.Fatalf("unknown members are stripped, not refused: %v", err)
		}
		if msg.T != "future" {
			t.Fatalf("t = %q", msg.T)
		}
	})
}
