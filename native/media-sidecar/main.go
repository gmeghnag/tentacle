package main

// main is deliberately dumb: fd 3 is the helper, nothing else exists. No flags,
// no environment, no files, no listeners besides the ICE socket. Nothing is ever
// logged: an SDP, candidate or address on stdio would corrupt the helper's own
// protocol wire.
// Design: docs/feat/live-lv1b.md (A, "Lifetime").

import "os"

const frontFD = 3

func main() {
	front := os.NewFile(frontFD, "tentacle-media-front")
	if front == nil {
		os.Exit(2)
	}
	if err := run(front, config{}); err != nil {
		os.Exit(1)
	}
}
