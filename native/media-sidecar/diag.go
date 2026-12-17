package main

// Diagnostics on stderr, which the helper passes on to its helper.log
// (docs/fix/live-video-diagnostics.md). Only counts, schemes, candidate types and
// fixed enums are ever formatted: never a host, address, credential or SDP.

import (
	"io"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
)

const (
	diagMaxLines    = 400
	diagMaxValue    = 64
	diagTimeFormat  = "2006-01-02T15:04:05.000Z07:00"
	diagStatsPeriod = 5 * time.Second
)

type kv struct {
	k, v string
}

func safeValue(v string) string {
	if len(v) > diagMaxValue {
		v = v[:diagMaxValue]
	}
	return strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			return r
		case strings.ContainsRune("._:/-,", r):
			return r
		}
		return '?'
	}, v)
}

func logLine(now time.Time, pid int, event string, fields []kv) string {
	var b strings.Builder
	b.WriteString(now.UTC().Format(diagTimeFormat))
	b.WriteString(" sidecar[" + strconv.Itoa(pid) + "] ")
	b.WriteString(event)
	for _, f := range fields {
		b.WriteString(" " + f.k + "=" + safeValue(f.v))
	}
	return b.String()
}

// offerFields describes the ICE servers by count and scheme only.
func offerFields(servers []webrtc.ICEServer, maxBps int) []kv {
	var schemes []string
	seen := map[string]bool{}
	for _, server := range servers {
		for _, url := range server.URLs {
			scheme := "stun"
			if strings.HasPrefix(strings.ToLower(url), "turn:") {
				scheme = "turn/udp"
			}
			if !seen[scheme] {
				seen[scheme] = true
				schemes = append(schemes, scheme)
			}
		}
	}
	if len(schemes) == 0 {
		schemes = []string{"none"}
	}
	return []kv{
		{"ice", strconv.Itoa(len(servers))},
		{"schemes", strings.Join(schemes, ",")},
		{"maxBps", strconv.Itoa(maxBps)},
	}
}

// diagLog is a best-effort, line-capped writer: a write error is ignored and
// never ends the stream. A nil *diagLog logs nothing.
type diagLog struct {
	mu    sync.Mutex
	w     io.Writer
	pid   int
	lines int
}

func newDiagLog(w io.Writer, pid int) *diagLog {
	return &diagLog{w: w, pid: pid}
}

func (d *diagLog) log(event string, fields ...kv) {
	if d == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	switch {
	case d.lines > diagMaxLines:
		return
	case d.lines == diagMaxLines:
		event, fields = "log-capped", nil
	}
	d.lines++
	_, _ = io.WriteString(d.w, logLine(time.Now(), d.pid, event, fields)+"\n")
}

// snapshot runs read while no line is being written (a test reads its buffer).
func (d *diagLog) snapshot(read func() string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return read()
}
