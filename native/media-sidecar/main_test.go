package main

// The built BINARY, not `run`: this is where the process's own lifetime lives —
// an exit code and a process that ends, not just a function that returns.
// Design: docs/feat/live-lv1b.md (A "Lifetime", Tests "main_test").

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

var sidecarBinary string

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "tentacle-media-sidecar")
	if err != nil {
		fmt.Fprintf(os.Stderr, "main_test: temp dir: %v\n", err)
		os.Exit(1)
	}
	sidecarBinary = filepath.Join(dir, "tentacle-media-sidecar")
	build := exec.Command("go", "build", "-trimpath", "-o", sidecarBinary, ".")
	build.Stderr = os.Stderr
	if err := build.Run(); err != nil {
		fmt.Fprintf(os.Stderr, "main_test: go build: %v\n", err)
		_ = os.RemoveAll(dir)
		os.Exit(1)
	}
	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

// child is the running binary, with the helper's end of a socketpair as its fd 3.
type child struct {
	helper *os.File
	cmd    *exec.Cmd
	waited chan error
}

func startSidecar(t *testing.T) *child {
	t.Helper()
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err != nil {
		t.Fatalf("socketpair: %v", err)
	}
	helper := os.NewFile(uintptr(fds[0]), "helper")
	theirs := os.NewFile(uintptr(fds[1]), "child")
	cmd := exec.Command(sidecarBinary)
	// ExtraFiles[0] is fd 3 in the child. Stdio stays with the test: the sidecar
	// must never write there.
	cmd.ExtraFiles = []*os.File{theirs}
	c := &child{helper: helper, cmd: cmd, waited: make(chan error, 1)}
	if err := cmd.Start(); err != nil {
		t.Fatalf("start sidecar: %v", err)
	}
	// The parent must not hold the child's end, or its EOF never arrives.
	if err := theirs.Close(); err != nil {
		t.Fatalf("close the child's end: %v", err)
	}
	go func() { c.waited <- cmd.Wait() }()
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = helper.Close()
	})
	return c
}

// hello is the first frame the helper must see, which also proves fd 3 is wired.
func (c *child) hello(t *testing.T) {
	t.Helper()
	// A socketpair fd is blocking, so it takes no read deadline: read it on a
	// goroutine and fail on the timeout instead.
	type result struct {
		fr  frame
		err error
	}
	got := make(chan result, 1)
	go func() {
		fr, err := readFrame(c.helper)
		got <- result{fr: fr, err: err}
	}()
	var fr frame
	select {
	case r := <-got:
		if r.err != nil {
			t.Fatalf("read hello: %v", r.err)
		}
		fr = r.fr
	case <-time.After(testTimeout):
		t.Fatal("the sidecar wrote no hello frame")
	}
	var msg helloMsg
	if err := json.Unmarshal(fr.payload, &msg); err != nil {
		t.Fatalf("hello frame %q: %v", fr.payload, err)
	}
	if msg.T != "hello" || msg.V != helloVersion {
		t.Fatalf("first frame = %+v, want hello v%d", msg, helloVersion)
	}
}

func (c *child) sendCtrl(t *testing.T, msg any) {
	t.Helper()
	payload, err := json.Marshal(msg)
	if err != nil {
		t.Fatal(err)
	}
	if err := writeFrame(c.helper, frameCtrl, payload); err != nil {
		t.Fatalf("write control frame: %v", err)
	}
}

func (c *child) waitExit(t *testing.T) error {
	t.Helper()
	select {
	case err := <-c.waited:
		return err
	case <-time.After(testTimeout):
		t.Fatal("the sidecar process did not exit")
		return nil
	}
}

// TestBinaryExitsOnFrontEOF: the helper goes away ⇒ the process ends, and it ends
// successfully (nothing went wrong on this side).
func TestBinaryExitsOnFrontEOF(t *testing.T) {
	c := startSidecar(t)
	c.hello(t)
	if err := syscall.Shutdown(int(c.helper.Fd()), syscall.SHUT_WR); err != nil {
		t.Fatalf("shut down the helper end: %v", err)
	}
	if err := c.waitExit(t); err != nil {
		t.Fatalf("sidecar exited with %v, want 0", err)
	}
}

// TestBinaryExitsOnStop: `stop` ends the process the same clean way.
func TestBinaryExitsOnStop(t *testing.T) {
	c := startSidecar(t)
	c.hello(t)
	c.sendCtrl(t, ctrlIn{T: "stop"})
	if err := c.waitExit(t); err != nil {
		t.Fatalf("sidecar exited with %v, want 0", err)
	}
}

// TestBinaryExitsOnEOFWhileNegotiating: the helper dies while the answer is being
// built. The process must still end — a peer that is mid-setup may not keep it
// alive, and its exit stays clean.
func TestBinaryExitsOnEOFWhileNegotiating(t *testing.T) {
	c := startSidecar(t)
	c.hello(t)
	// A real offer, so the sidecar really is inside ICE gathering and SETUP.
	c.sendCtrl(t, ctrlIn{T: "offer", SDP: newPhone(t, true).offer(t)})
	if err := syscall.Shutdown(int(c.helper.Fd()), syscall.SHUT_WR); err != nil {
		t.Fatalf("shut down the helper end: %v", err)
	}
	if err := c.waitExit(t); err != nil {
		t.Fatalf("sidecar exited with %v, want 0: an EOF during negotiation is not a failure", err)
	}
}
