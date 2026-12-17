package main

// main is deliberately dumb: fd 3 is the helper, nothing else exists. No flags,
// no environment, no files, no listeners besides the ICE socket. Diagnostics go
// to stderr only (diag.go: counts and enums, never an SDP or an address); stdout
// is never written.
// Design: docs/feat/live-lv1b.md (A, "Lifetime"), docs/fix/live-video-diagnostics.md.

import "os"

const frontFD = 3

func main() {
	front := os.NewFile(frontFD, "tentacle-media-front")
	if front == nil {
		os.Exit(2)
	}
	if err := run(front, config{diag: newDiagLog(os.Stderr, os.Getpid())}); err != nil {
		os.Exit(1)
	}
}
