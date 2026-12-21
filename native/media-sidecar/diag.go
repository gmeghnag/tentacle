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

// candidateTypeOrder is the fixed order the ice-summary lists types in.
var candidateTypeOrder = []string{"host", "srflx", "prflx", "relay"}

// iceTypes keeps which candidate types one side had (docs/fix/live-video-mobile-data.md).
type iceTypes map[string]bool

// list is the types in a fixed order, unknown ones dropped, "none" when empty.
func (t iceTypes) list() string {
	var out []string
	for _, typ := range candidateTypeOrder {
		if t[typ] {
			out = append(out, typ)
		}
	}
	if len(out) == 0 {
		return "none"
	}
	return strings.Join(out, ",")
}

// candidateTypesInSDP reads the `typ` of every `a=candidate:` line of an SDP: the
// phone gathers before it offers, so its offer lists every candidate it had.
func candidateTypesInSDP(sdpText string) iceTypes {
	types := iceTypes{}
	for _, line := range strings.Split(sdpText, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "a=candidate:") {
			continue
		}
		fields := strings.Fields(line)
		for i := 0; i+1 < len(fields); i++ {
			if fields[i] == "typ" {
				types[fields[i+1]] = true
				break
			}
		}
	}
	return types
}

// iceSummaryFields: the types this side gathered, the types the phone offered,
// and the selected pair as `local:<typ>/<proto>,remote:<typ>/<proto>` or "none".
// Types and protocols only: never an address, port, ufrag or credential.
func iceSummaryFields(state string, gathered, offered iceTypes, pair *webrtc.ICECandidatePair) []kv {
	selected := "none"
	if pair != nil && pair.Local != nil && pair.Remote != nil {
		selected = "local:" + pair.Local.Typ.String() + "/" + pair.Local.Protocol.String() +
			",remote:" + pair.Remote.Typ.String() + "/" + pair.Remote.Protocol.String()
	}
	return []kv{
		{"ice", state},
		{"gathered", gathered.list()},
		{"offered", offered.list()},
		{"pair", selected},
	}
}
