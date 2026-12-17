package main

// The sidecar's ICE servers (docs/feat/live-lv4.md tests §6): the ctrl offer may
// carry our relay's grant, and only its UDP URLs reach pion.

import (
	"reflect"
	"testing"

	"github.com/pion/webrtc/v4"
)

func TestIceServersFromFilter(t *testing.T) {
	cases := []struct {
		name string
		in   []iceIn
		want []webrtc.ICEServer
	}{
		{"none", nil, nil},
		{
			"udp kept; turns, tcp and other schemes dropped",
			[]iceIn{{
				URLs: []string{
					"stun:t.example.test:3478",
					"turn:t.example.test:3478?transport=udp",
					"turns:t.example.test:443?transport=tcp",
					"turn:t.example.test:3478?transport=tcp",
					"https://evil",
				},
				Username:   "u",
				Credential: "c",
			}},
			[]webrtc.ICEServer{{
				URLs:       []string{"stun:t.example.test:3478", "turn:t.example.test:3478?transport=udp"},
				Username:   "u",
				Credential: "c",
			}},
		},
		{
			"a server with no usable URL is dropped",
			[]iceIn{{URLs: []string{"turns:h:443"}}},
			nil,
		},
		{
			"more than 4 URLs truncated",
			[]iceIn{{URLs: []string{"stun:a", "stun:b", "stun:c", "stun:d", "stun:e"}}},
			[]webrtc.ICEServer{{URLs: []string{"stun:a", "stun:b", "stun:c", "stun:d"}, Credential: ""}},
		},
	}
	for _, tc := range cases {
		got := iceServersFrom(tc.in)
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: got %#v, want %#v", tc.name, got, tc.want)
		}
	}
	many := make([]iceIn, 6)
	for i := range many {
		many[i] = iceIn{URLs: []string{"stun:h"}}
	}
	if got := len(iceServersFrom(many)); got != 4 {
		t.Errorf("servers not truncated to 4: %d", got)
	}
}

func TestParseCtrlReadsIce(t *testing.T) {
	msg, err := parseCtrl([]byte(`{"t":"offer","sdp":"v=0","ice":[{"urls":["stun:h:3478"],"username":"u","credential":"c"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	want := []iceIn{{URLs: []string{"stun:h:3478"}, Username: "u", Credential: "c"}}
	if msg.T != "offer" || msg.SDP != "v=0" || !reflect.DeepEqual(msg.Ice, want) {
		t.Fatalf("got %#v", msg)
	}
	// LV1's frame (no ice) still parses, with no servers.
	plain, err := parseCtrl([]byte(`{"t":"offer","sdp":"v=0"}`))
	if err != nil || plain.Ice != nil || iceServersFrom(plain.Ice) != nil {
		t.Fatalf("LV1 offer: %#v %v", plain, err)
	}
}
