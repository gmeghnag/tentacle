package main

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

func TestLogLineFormat(t *testing.T) {
	now := time.Date(2026, 12, 17, 10, 13, 14, 250_000_000, time.UTC)
	got := logLine(now, 42, "stats", []kv{{"aus", "7"}, {"note", "a b\nc=d"}})
	want := "2026-12-17T10:13:14.250Z sidecar[42] stats aus=7 note=a?b?c?d"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	long := logLine(now, 42, "x", []kv{{"v", strings.Repeat("a", 200)}})
	if !strings.HasSuffix(long, " v="+strings.Repeat("a", 64)) {
		t.Fatalf("value not cut to 64: %q", long)
	}
}

func TestOfferFieldsCarryNoSecrets(t *testing.T) {
	servers := []webrtc.ICEServer{{
		URLs:       []string{"stun:secret-host.example:3478", "turn:secret-host.example:3478?transport=udp"},
		Username:   "secret-user",
		Credential: "secret-credential",
	}}
	line := logLine(time.Now(), 1, "offer", offerFields(servers, 12_000_000))
	if !strings.Contains(line, " offer ice=1 schemes=stun,turn/udp maxBps=12000000") {
		t.Fatalf("offer line: %q", line)
	}
	for _, secret := range []string{"secret", "example", "3478"} {
		if strings.Contains(line, secret) {
			t.Fatalf("%q leaked into %q", secret, line)
		}
	}
}

func TestSessionLogExcludesSDP(t *testing.T) {
	var out bytes.Buffer
	s := newSession(nopFront{}, config{diag: newDiagLog(&out, 1)})
	s.beginPeerMax("v=0 a=ice-ufrag:SECRETUFRAG a=fingerprint:SECRETPRINT", []webrtc.ICEServer{{
		URLs: []string{"turn:secret-host:3478"}, Username: "secret-user", Credential: "secret-credential",
	}}, 0)
	deadline := time.Now().Add(5 * time.Second)
	for s.failure() == nil {
		if time.Now().After(deadline) {
			t.Fatal("bad offer never failed")
		}
		time.Sleep(time.Millisecond)
	}
	text := s.cfg.diag.snapshot(func() string { return out.String() })
	if !strings.Contains(text, "state state=failed reason=bad-offer") {
		t.Fatalf("no failure line in %q", text)
	}
	for _, secret := range []string{"SECRET", "secret", "ufrag", "fingerprint"} {
		if strings.Contains(text, secret) {
			t.Fatalf("%q leaked into %q", secret, text)
		}
	}
}

type nopFront struct{}

func (nopFront) Read(p []byte) (int, error)  { select {} }
func (nopFront) Write(p []byte) (int, error) { return len(p), nil }
func (nopFront) Close() error                { return nil }

func TestDiagLogCap(t *testing.T) {
	var out bytes.Buffer
	d := newDiagLog(&out, 1)
	for i := 0; i < 1000; i++ {
		d.log("tick")
	}
	lines := strings.Split(strings.TrimSuffix(out.String(), "\n"), "\n")
	if len(lines) != 401 {
		t.Fatalf("got %d lines, want 400 + log-capped", len(lines))
	}
	if !strings.HasSuffix(lines[399], " tick") || !strings.HasSuffix(lines[400], " log-capped") {
		t.Fatalf("tail: %q / %q", lines[399], lines[400])
	}
}

type brokenWriter struct{ calls int }

func (b *brokenWriter) Write(p []byte) (int, error) {
	b.calls++
	return 0, errFrontClosed
}

func TestDiagLogWriteErrorIsIgnored(t *testing.T) {
	w := &brokenWriter{}
	d := newDiagLog(w, 1)
	d.log("a")
	d.log("b")
	if w.calls != 2 {
		t.Fatalf("writes: %d, want 2", w.calls)
	}
}
