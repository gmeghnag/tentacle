package main

import (
	"bytes"
	"strings"
	"syscall"
	"testing"
	"time"
)

// iceSummaryLines returns the `ice-summary` lines of a diag buffer.
func iceSummaryLines(text string) []string {
	var out []string
	for _, line := range strings.Split(text, "\n") {
		if strings.Contains(line, " ice-summary ") {
			out = append(out, line)
		}
	}
	return out
}

// TestSessionLogsOneIceSummaryPerView (docs/fix/live-video-mobile-data.md): a view
// that connects writes ONE line naming the candidate types each side had and the
// pair ICE selected, so a failed view on mobile data says where it stopped.
func TestSessionLogsOneIceSummaryPerView(t *testing.T) {
	pair := newFrontPair(t)
	var out bytes.Buffer
	diag := newDiagLog(&out, 1)
	sess := newSession(pair.sidecar, config{loopback: true, diag: diag})
	done := make(chan error, 1)
	go func() { done <- sess.run() }()
	t.Cleanup(func() {
		_ = pair.sidecar.Close()
		_ = pair.helper.Close()
	})
	msgs := pair.collector(t)
	if hello := msgs.next(t); hello.T != "hello" {
		t.Fatalf("first message = %q", hello.T)
	}
	side := newPhone(t, true)
	pair.sendCtrl(t, ctrlIn{T: "offer", SDP: side.offer(t)})
	answer := msgs.waitFor(t, "answer")
	side.accept(t, answer.SDP)
	side.waitConnected(t)
	read := func() string { return diag.snapshot(func() string { return out.String() }) }
	waitUntil(t, "an ice-summary line", func() bool { return len(iceSummaryLines(read())) > 0 })

	line := iceSummaryLines(read())[0]
	for _, want := range []string{" gathered=host ", " offered=host ", " pair=local:host/udp,remote:host/udp"} {
		if !strings.Contains(line, want) {
			t.Fatalf("ice-summary %q lacks %q", line, want)
		}
	}

	peer := sess.peer()
	if peer == nil {
		t.Fatal("no peer connection to close")
	}
	_ = peer.Close()
	select {
	case <-done:
	case <-time.After(testTimeout):
		t.Fatal("run did not end after the peer closed")
	}
	text := read()
	if n := len(iceSummaryLines(text)); n != 1 {
		t.Fatalf("got %d ice-summary lines, want exactly 1:\n%s", n, text)
	}
	for _, leak := range []string{"127.0.0.1", "ufrag", "fingerprint"} {
		if strings.Contains(text, leak) {
			t.Fatalf("%q leaked into the log:\n%s", leak, text)
		}
	}
}

// TestSessionWithoutAnOfferLogsNoIceSummary: no offer, no view, no line.
func TestSessionWithoutAnOfferLogsNoIceSummary(t *testing.T) {
	pair := newFrontPair(t)
	var out bytes.Buffer
	diag := newDiagLog(&out, 1)
	sess := newSession(pair.sidecar, config{loopback: true, diag: diag})
	done := make(chan error, 1)
	go func() { done <- sess.run() }()
	msgs := pair.collector(t)
	if hello := msgs.next(t); hello.T != "hello" {
		t.Fatalf("first message = %q", hello.T)
	}
	if err := syscall.Shutdown(int(pair.helper.Fd()), syscall.SHUT_WR); err != nil {
		t.Fatalf("shut down the helper end: %v", err)
	}
	select {
	case <-done:
	case <-time.After(testTimeout):
		t.Fatal("run did not end on EOF")
	}
	text := diag.snapshot(func() string { return out.String() })
	if !strings.Contains(text, " end cause=") {
		t.Fatalf("no end line:\n%s", text)
	}
	if lines := iceSummaryLines(text); len(lines) != 0 {
		t.Fatalf("ice-summary without a view: %v", lines)
	}
}

// TestIceSummaryFieldsWithoutAPair: the failed-view shape — types in a fixed
// order, unknown types dropped, "none" for an empty side and for no pair.
func TestIceSummaryFieldsWithoutAPair(t *testing.T) {
	offer := strings.Join([]string{
		"v=0",
		"a=candidate:1 1 udp 2122260223 192.0.2.10 50000 typ host generation 0",
		"a=candidate:2 1 udp 1686052607 198.51.100.7 40000 typ srflx raddr 192.0.2.10 rport 50000",
		"a=candidate:3 1 udp 41885439 203.0.113.9 49200 typ relay raddr 198.51.100.7 rport 40000",
		"a=candidate:4 1 udp 1 203.0.113.9 1 typ weird",
		"",
	}, "\r\n")
	gathered := iceTypes{"relay": true, "host": true}
	line := logLine(time.Now(), 1, "ice-summary", iceSummaryFields("failed", gathered, candidateTypesInSDP(offer), nil))
	want := " ice-summary ice=failed gathered=host,relay offered=host,srflx,relay pair=none"
	if !strings.HasSuffix(line, want) {
		t.Fatalf("got %q, want suffix %q", line, want)
	}
	for _, leak := range []string{"192.0.2", "198.51", "203.0", "50000", "weird"} {
		if strings.Contains(line, leak) {
			t.Fatalf("%q leaked into %q", leak, line)
		}
	}
	empty := logLine(time.Now(), 1, "ice-summary", iceSummaryFields("unfinished", nil, candidateTypesInSDP("v=0"), nil))
	if !strings.HasSuffix(empty, " ice=unfinished gathered=none offered=none pair=none") {
		t.Fatalf("empty: %q", empty)
	}
}
