# eval/desktop-live-video — live video of the computer's screen or one window to the phone, a TV on the LAN, and a TV in another home

> **Status:** context · review (pending the owner's verdict)
> **Branch:** none (an `eval`: committed directly to `main`, AGENTS §10)
> Type: eval · **Size:** L if built (split into the slices in §8; no slice is XL) · **Blast:** load-bearing if built (a new person-grant next to the desktop lease, a new media plane beside the session pipe, a TURN service on the relay host) · **Suited:** Opus plans LV1/LV2/LV4 + mandatory fresh-context review red-teaming §7 (identity on the laptop, single broker, pod not trusted, no `neverCapture` leak); Sonnet/DeepSeek may execute LV3/LV5/LV6 after the plan
> **Changelog:** none (an eval carries no code)

## Context

*— claude-opus-5-5, 2026-12-01*

### 1. The question (owner, 2026-11-30 / 12-01)

Live, low-latency video of the computer's **whole screen** or **one window** to:

1. **the phone** — instead of D4's thumbnail of the leased window, pulled at
   ≤ 1 frame / 3 s, ≤ 320 px (`feat/desktop-control-d4:docs/feat/desktop-control-d4.md:157-168`,
   O1/O2; D4 is not merged yet, its review round 1 is `ef531765`);
2. **a TV on the same LAN as the computer**, with no pairing — today the
   owner's Go library streams MPEG-TS over HTTP to the TV's DLNA renderer
   (`home-assistant-mcp/docs/streaming.md`, recommendation (a), measured
   expectation 1.5–3 s because of the TV player's buffer);
3. **above all, a TV in another home** (friends', parents', sometimes a hotel):
   the owner mirrors his home computer to that TV with low latency, the
   computer reached through tentacle's relay; first-time setup at the friend's
   must be minimal (no account on their TV; a QR or a code).

Decide: the transport, the receiver per destination, the encode path, audio,
input, security and cost — **one architecture per destination, or one for all**
— with sized slices and cheap experiments.

### 2. Today, verified against the code (2026-12-01)

| Fact | Where |
|---|---|
| The phone reaches `serve` through the relay (`wss://relay.tentacle.so`) as a WebSocket pair; the relay pairs sockets and **never authenticates anyone** — every stream needs the Noise handshake against the computer's key. | `packages/protocol/src/relay.ts:47`; `apps/relay/src/relay-core.ts:1-17` |
| The E2E channel is `Noise_IK_25519_ChaChaPoly_SHA256` in pure JS (`@noble/*`), **strictly sequential nonces** → it needs an ordered, reliable carrier (TCP/WS). | `packages/transport/src/noise.ts:1-18`; `docs/eval/realtime-media.md:45` |
| The relay is a TCP/WebSocket service with per-IP/per-id abuse limits (dials, streams, hellos, pushes); there is no UDP and no TURN today. | `apps/relay/src/relay-core.ts:38-104` |
| The macOS desktop helper captures ONE window with ScreenCaptureKit (`SCScreenshotManager.captureImage` + `SCContentFilter(desktopIndependentWindow:)`), still images only, no stream, no encoder. | `native/desktop-mac/Sources/TentacleDesktop/Shot.swift:7-50` |
| The helper **refuses when the screen is locked** (`FailureCode.locked`). | `native/desktop-mac/Sources/TentacleDesktop/Probe.swift:132-143` |
| The helper holds a lease **latch** with its own expiry backstop; `neverCapture` is refused before any ask on the TS side and the shot echoes the window so the tool re-checks it. | `Control.swift:6,86-173`; `packages/core/src/desktop-lease.ts:177-179` (cited in D4 doc); `Shot.swift:11-13` |
| The lease is for the **model's** control: ≤ 10 min, one window, extended only by a person (`extendLease` refuses non-person origins); D4 makes extend + thumbnail **device-only** (O3). | `docs/feat/desktop-control.md:262-265`; D4 doc `:75-96,169` |
| `realtime-media` already chose WebRTC for live media at the edge and "live vision: pull by default"; it left video push out of scope. | `docs/eval/realtime-media.md:106-107,426-473` |
| The owner's LG C2 (webOS 22): DLNA `http-get` only (MPEG-TS/MP4, no HLS, no RTP), AirPlay 2 receiver present (asks a code), **no Google Cast**; a webOS browser page needs SSAP `system.launcher/open` (the `client-key` is already obtained). | `home-assistant-mcp/docs/streaming.md` (probes of 2026-12-01) |

### 3. Constraints any answer must keep (AGENTS §7 + desktop-control rules)

- **Identity on the laptop; every effect gated on the laptop by the single
  broker.** A stream is an effect of the computer: it starts only from a
  person's answer, never from the model and never from a pod.
- **The relay must never see plaintext frames** (as with the Noise pairing).
- **Only the granted window, never a `neverCapture` window**; whole screen is
  a **separate explicit grant** that still excludes `neverCapture` apps.
- **One session path.** Video is a new *media plane* beside the session; it
  must not become a second session path. Control (start/stop/extend/status)
  rides the existing JSON-RPC over Noise.
- **Phone/Mac parity**; the owner is colour-blind (indicators by shape + text).

### 4. State of the art (web research, 2026-12-01)

**Transports.**

| Transport | NAT traversal | Loss handling / CC | Latency (sourced) | Receivers we need | Verdict |
|---|---|---|---|---|---|
| **WebRTC** (SRTP over UDP, ICE/STUN/TURN) | ICE; historically **~78–85 % of sessions go P2P, ~15–22 % need TURN**; of relayed calls most use TURN/TCP ([webrtcHacks/callstats](https://webrtchacks.com/usage-stats/), [fippo](https://medium.com/@fippo/what-kind-of-turn-server-is-being-used-d67dbfc2ff5d), 2016 data — no fresher public figure found) | NACK, PLI, FEC, transport-cc/GCC bandwidth estimation, adaptive jitter buffer | **30–40 ms** glass-to-glass on wired LAN/localhost ([discuss-webrtc](https://groups.google.com/g/discuss-webrtc/c/glPKevi1jok), a forum claim); **<200 ms** on Wi-Fi LAN, **100–200 / 150–180 ms** over the internet ([openrobotics](https://discourse.openrobotics.org/t/where-does-latency-in-webrtc-video-streaming-come-from-an-analysis/54566), [W3C list](https://lists.w3.org/Archives/Public/public-webrtc/2018Jun/0207.html)) | every browser, Chrome-based Cast receivers (to verify, E4), Android/Android TV (libwebrtc), iOS/RN (`react-native-webrtc`), TV browsers partly (E5) | **pick** |
| QUIC / **WebTransport** | none — client→server only, so **every byte transits our server** | QUIC CC; datagrams + streams; no media jitter buffer, receiver needs WebCodecs | not measured here; transport RTT-bound | browsers (Safari since 26.4, `realtime-media.md:107`); **no React Native**; Cast/TV unknown | no (no P2P, no RN) |
| **Media over QUIC (MoQ)** | none (pub/sub through relays) | QUIC + priorities/partial reliability | design goal sub-second; no measurement found | browsers via WebTransport; still an **Internet-Draft** (draft-23, Nov 2026; IESG milestone Dec 2026) ([datatracker](https://datatracker.ietf.org/doc/html/draft-ietf-moq-transport-23), [WG](https://datatracker.ietf.org/wg/moq/about/)) | watch; fan-out broadcast, not 1:1 |
| **SRT** | caller/listener/rendezvous, no ICE | ARQ in a fixed latency window: **default 120 ms**, recommended **3–4 × RTT** ([srt-protocol](https://docs.rs/crate/srt-protocol/0.4.4/source/src/options/receiver.rs), [Haivision #2532](https://github.com/Haivision/srt/discussions/2532)) | ≥ 120 ms + RTT-multiple, by design | VLC/ffmpeg native apps only; **no browser, no Cast, no TV** | no |
| Plain **RTP/UDP** (+ own FEC/CC) | do-it-yourself | do-it-yourself | lowest possible — this is what game streamers build | native clients only | no (reinvents WebRTC) |
| **Today's WS relay** (TCP, Noise inside) | always works (outbound 443) | TCP retransmit: **head-of-line blocking**; Noise needs in-order | ≈ RTT to the relay + RTT out on a clean line; seconds-long stalls under Wi-Fi loss | the phone app only | fallback / thumbnails only |

**What the remote-desktop/game-streaming products do.**

- **Moonlight/Sunshine (GameStream protocol):** RTP over UDP, AES-encrypted,
  Reed–Solomon FEC parity packets interleaved (4 data + 2 parity for audio);
  the client pings a negotiated port so the host learns its NAT mapping
  ([Wolf protocol docs](https://games-on-whales.github.io/wolf/stable/protocols/rtp-opus.html)).
  A user measured ~48 ms GameStream / ~100 ms Sunshine to an LG C7 at 4K120
  ([gist](https://gist.github.com/JasSuri/fc14ff76daa0fc788a9754ddc8c8fe3e), anecdotal). LAN-first; across homes it needs port forwarding or a VPN.
- **Parsec:** its own UDP protocol "BUD", DTLS 1.2, custom congestion control;
  they **tried WebRTC and plain UDP and rejected both**; **~7 ms added on LAN
  Ethernet**; NAT traversal quoted at **95–97 %** (75 % in an older post),
  ICE-compatible on the host side; a relay only in the enterprise tier
  ([Parsec blog](https://parsec.app/blog/a-networking-protocol-built-for-the-lowest-latency-interactive-game-streaming-1fd5a03a6007), [support](https://support.parsec.app/hc/en-us/articles/32361354307348-Overview)). Parsec owns native clients on every platform — we do not.
- **Chrome Remote Desktop:** WebRTC (Chromium `remoting/protocol/webrtc_*`,
  VP9/H.264 encoder wrapper with an explicit latency-vs-quality knob)
  ([chromium source](https://chromium.googlesource.com/chromium/src.git/+/main/remoting/protocol/webrtc_video_encoder_wrapper.cc)).
  The closest product to our case: a browser receiver, a relay for signalling,
  P2P media.

Takeaway: the products that beat WebRTC on latency (Parsec, Moonlight) pay
for it with **native clients on every receiver**. Our hardest receiver (3) is
a TV we do not own, where only a web runtime (Cast receiver, TV browser, a
laptop's browser) or the phone exists. That decides for WebRTC.

**Receivers in the other home.**

| Receiver | Can it do our stream? | Setup at the friend's | Added latency | Notes |
|---|---|---|---|---|
| **Chromecast / Google TV / "Chromecast built-in" TVs** with a **custom Cast Web Receiver** (our HTML page) | the receiver is a self-hosted HTML5/JS app on a Chromium runtime ([Cast docs](https://developers.google.com/cast/docs/caf_receiver)); **WebRTC in a Cast receiver is not documented** — community components list Chromecast as a WebRTC H.264 player ([AlexxIT/WebRTC](https://github.com/AlexxIT/WebRTC)) → **E4** | the owner's phone joins their Wi-Fi and taps Cast; **no account, no install on the TV** | decode + TV processing (game mode matters) | **$5 one-time** Cast developer account ([Cast help](https://support.google.com/cast-developer/answer/4512496)); an **unpublished** receiver runs only on registered device serials, so friends' TVs need the receiver **published** (HTTPS-served) ([registration](https://developers.google.com/cast/docs/registration), [CastCameraReceiver](https://github.com/googlecast/CastCameraReceiver)) |
| **The TV's own browser** (webOS / Tizen) | uncertain: LG says its browser supports WebRTC from webOS 3.5 for a partner product, forum posts report Chrome-79-era engines, getUserMedia failures, "partner apps only" ([LG forum](https://forum.webostv.developer.lge.com/t/inquiry-regarding-webrtc-support-on-webos-tv/28059), [LG PDF](https://www.lg.com/us/business/commercial-display/resources-hub/pdfs/CAT_ProCentric_Connect_062055_LR.pdf)); Samsung documents WebRTC for cloud gaming web apps ([Samsung](https://developer.samsung.com/smarttv/develop/guides/cloud_gaming/cg_implement_webapp.html)) → **E5** (receive-only, no camera needed) | type a short URL with the remote; the page shows a QR + code the phone scans | browser decode, often worse than native | no install, but typing a URL with a remote is the worst UX on the list |
| **A tentacle app on Android TV / Fire TV / Tizen / webOS** | yes (native libwebrtc on Android) | install on someone else's TV: store account, their consent | lowest on the TV | not "minimal setup"; **later**, for the owner's own TVs |
| **The owner's phone as receiver → HDMI** (USB-C → HDMI on iPhone 15+, or the Android equivalent) | yes (the phone's WebRTC receiver, slice LV3) | carry an adapter; any TV with HDMI, **hotels included** | ≈ one display frame | the universal fallback, same code as destination (1) |
| **Phone → AirPlay mirroring** to an Apple TV / AirPlay TV | yes | the TV may ask a code once | **+100–300 ms** typical over Wi-Fi ([EZCast](https://ezcast.com/blog/2387/airplay-latency), anecdotal; no Apple figure) + re-encode | acceptable for slides, not for pointing |
| **A laptop on HDMI** (browser receiver page) | yes (any desktop browser) | open a URL, scan the code | ≈ 0 | the hotel answer if a laptop is at hand |

**Encode on the Mac.** ScreenCaptureKit `SCStream` with the same
`SCContentFilter(desktopIndependentWindow:)` the helper already uses (window
mode) or `SCContentFilter(display:excludingApplications:exceptingWindows:)`
(whole-screen mode, `neverCapture` apps excluded by the filter itself), into
VideoToolbox. Apple's low-latency mode
(`kVTVideoEncoderSpecification_EnableLowLatencyRateControl`, WWDC21 "Explore
low-latency video encoding with VideoToolbox") removes the encoder's frame
queue — and **ffmpeg does not expose it** (its `h264_videotoolbox` options
list has no such flag, checked below), which E1 shows is decisive. H.264
(Constrained Baseline/High, no B-frames) is the codec every receiver decodes;
HEVC only phone-side and only if E1b shows a gain on text. Audio: SCStream
captures app audio (`capturesAudio`) → Opus in WebRTC, no loopback driver.

### 5. Experiments run on this Mac (2026-12-01)

Scripts in `.tentacle/tmp/eval-desktop-live-video/` (gitignored, pasted
below). Synthetic "UI-like" frames (light page, dark text runs, scrolling
4 px/frame, a moving block): the worst realistic screen content for an
encoder; no Screen Recording grant needed.

**E1 — VideoToolbox through ffmpeg vs x264 zerolatency: frame-in → packet-out
latency.** Bun writes raw NV12 frames into ffmpeg's stdin at real-time pace
and timestamps each write; ffmpeg writes Annex-B with one AUD per frame and
per-packet flush; AUD *i* arrival − frame *i* write = pipe + demux + encode +
mux (an upper bound on encode latency). 1920×1080, target 8 Mbit/s, GOP 2 s.

| Encoder (ffmpeg) | fps | p50 | p95 | max | last (flushed) frame | bitrate out |
|---|---|---|---|---|---|---|
| `h264_videotoolbox` `-realtime 1 -prio_speed 1 -bf 0` | 60 | **120.9 ms** | 249.9 | 399.0 | — | 5.8 Mbit/s |
| same + `-frames_before 0 -frames_after 0` | 60 | **119.1 ms** | 174.5 | 223.8 | 23 ms | 5.8 Mbit/s |
| same | 30 | **234.3 ms** | 253.9 | 289.8 | 38 ms | 5.4 Mbit/s |
| `hevc_videotoolbox` same flags | 60 | **118.3 ms** | 186.2 | 283.9 | 22 ms | 5.8 Mbit/s |
| `libx264 -preset ultrafast -tune zerolatency` (control) | 30 | 42.2 ms | 95.4 | 134.7 | 44 ms | 6.7 Mbit/s |
| same (control) | 60 | **21.1 ms** | 46.7 | 112.0 | — | 6.8 Mbit/s |

Reading: VideoToolbox-through-ffmpeg holds a **constant ~7 frames** (≈ 118 ms
at 60 fps, ≈ 234 ms at 30 fps: the delay scales with the frame interval, so
it is a frame queue, not compute). The control arm through the **same pipe**
is 21 ms, so the pipe is not the cause; the flushed last frame comes out in
22–38 ms, so the hardware encode itself is fast. **Verdict: FAIL for the
ffmpeg path** (the DLNA prototype in the owner's Go library inherits these
~120–230 ms, small next to the TV's 1.5–3 s buffer, but fatal for (3)).
Native VideoToolbox with `EnableLowLatencyRateControl` is required → **E1b**
(the Swift program `vtlat.swift` is written; compiling it needs `swiftc`,
which this session was not allowed to run).

**E2 — can the Noise cipher carry video?** `@noble/ciphers`
ChaCha20-Poly1305 (the exact function `noise.ts` uses) in Bun on this Mac:

| Record size | noble ChaCha20-Poly1305 | % of one core at 8 / 20 Mbit/s | WebCrypto AES-GCM (native) |
|---|---|---|---|
| 1200 B (RTP-sized) | 65.8 MB/s | 1.5 % / 3.8 % | 48.1 MB/s (per-call overhead) |
| 64 KiB | 85.7 MB/s | 1.2 % / 2.9 % | 500.5 MB/s |

Verdict: on the Mac, the pure-JS Noise cipher is **not** a bottleneck for a
WS-relay fallback at video rates. The phone side (Hermes) is not measured; it
does not matter for the recommendation, because the primary path uses
DTLS-SRTP inside native WebRTC.

<details><summary>E1 script (<code>e1.ts</code>) and commands</summary>

```ts
// bun e1.ts <h264|hevc|x264> W H fps kbps [frames] [--series] [--frames-before0]
const [codec = "h264", w = "1920", h = "1080", f = "60", k = "8000", n = "300"] = Bun.argv.slice(2);
const W = Number(w), H = Number(h), FPS = Number(f), KBPS = Number(k), FRAMES = Number(n);
const pageH = H + 4 * FRAMES + 64;
const page = new Uint8Array(W * pageH).fill(235);
let seed = 1;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed >>> 16; };
for (let y = 0; y < pageH - 14; y += 18) {
  let x = 20;
  while (x < W - 80) {
    const len = (rnd() % 60) + 10;
    for (let yy = y + 4; yy < y + 14; yy++)
      for (let xx = x; xx < Math.min(x + len, W); xx++) if (rnd() % 3 !== 0) page[yy * W + xx] = 30;
    x += len + (rnd() % 12) + 6;
  }
}
const chroma = new Uint8Array((W * H) / 2).fill(128);
const enc = codec === "hevc" ? "hevc_videotoolbox" : codec === "x264" ? "libx264" : "h264_videotoolbox";
const encOpts = codec === "x264" ? ["-preset", "ultrafast", "-tune", "zerolatency"]
  : ["-realtime", "1", "-prio_speed", "1", ...(Bun.argv.includes("--frames-before0") ? ["-frames_before", "0", "-frames_after", "0"] : [])];
const aud = codec === "hevc" ? "hevc_metadata=aud=insert" : "h264_metadata=aud=insert";
const ff = Bun.spawn(["ffmpeg", "-hide_banner", "-loglevel", "error", "-fflags", "nobuffer", "-probesize", "32",
  "-analyzeduration", "0", "-f", "rawvideo", "-pix_fmt", "nv12", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "pipe:0",
  "-c:v", enc, ...encOpts, "-bf", "0", "-g", String(FPS * 2), "-b:v", `${KBPS}k`, "-maxrate", `${KBPS}k`,
  "-bufsize", `${Math.round(KBPS / FPS)}k`, ...(codec !== "hevc" ? ["-profile:v", "high"] : []),
  "-bsf:v", aud, "-flush_packets", "1", "-f", codec === "hevc" ? "hevc" : "h264", "pipe:1"],
  { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
const sent: number[] = [], recv: number[] = [];
let bytes = 0;
const reader = (async () => {
  let tail = new Uint8Array(0);
  for await (const chunk of ff.stdout) {
    const t = performance.now(); bytes += chunk.length;
    const buf = new Uint8Array(tail.length + chunk.length); buf.set(tail); buf.set(chunk, tail.length);
    for (let i = 0; i + 4 < buf.length; i++)
      if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) {
        const b = buf[i + 3];
        const isAud = codec === "hevc" ? b >> 1 === 35 : (b & 0x1f) === 9;
        if (isAud && i >= tail.length - 4) recv.push(t);
      }
    tail = buf.subarray(Math.max(0, buf.length - 5));
  }
})();
const t0 = performance.now();
for (let i = 0; i < FRAMES; i++) {
  const wait = t0 + (i * 1000) / FPS - performance.now();
  if (wait > 0) await Bun.sleep(wait);
  const off = i * 4 * W;
  sent.push(performance.now());
  ff.stdin.write(page.subarray(off, off + W * H)); ff.stdin.write(chroma); await ff.stdin.flush();
}
await ff.stdin.end(); await reader; await ff.exited;
// report p50/p95/max of recv[i]-sent[i] for i>=5, the per-index series, and bytes*8/seconds
```

```
$ bun e1.ts h264 1920 1080 60 8000
h264_videotoolbox 1920x1080@60 8000kb/s: frames sent=300 AUs=299 latency p50=120.9ms p95=249.9ms max=399.0ms bitrate=5781kb/s
$ bun e1.ts h264 1920 1080 30 8000 200 --series
0:468 1:265 2:269 5:281 10:244 30:245 60:235 100:233 150:234 198:38
h264_videotoolbox 1920x1080@30 8000kb/s: frames sent=200 AUs=199 latency p50=234.3ms p95=253.9ms max=289.8ms bitrate=5407kb/s
$ bun e1.ts x264 1920 1080 30 8000 200 --series
0:72 1:14 2:39 5:36 10:58 30:38 60:59 100:23 150:40 198:44
libx264 1920x1080@30 8000kb/s: frames sent=200 AUs=199 latency p50=42.2ms p95=95.4ms max=134.7ms bitrate=6709kb/s
$ bun e1.ts h264 1920 1080 60 8000 300 --frames-before0 --series
0:261 1:215 2:218 5:200 10:137 30:113 60:137 100:82 150:86 200:125 250:118 298:23
h264_videotoolbox 1920x1080@60 8000kb/s: frames sent=300 AUs=299 latency p50=119.1ms p95=174.5ms max=223.8ms bitrate=5781kb/s
$ bun e1.ts hevc 1920 1080 60 8000 300 --series
0:398 1:298 2:300 5:280 10:263 30:142 60:139 100:119 150:103 200:118 250:119 298:22
hevc_videotoolbox 1920x1080@60 8000kb/s: frames sent=300 AUs=299 latency p50=118.3ms p95=186.2ms max=283.9ms bitrate=5818kb/s
$ bun e1.ts x264 1920 1080 60 8000 300
libx264 1920x1080@60 8000kb/s: frames sent=300 AUs=299 latency p50=21.1ms p95=46.7ms max=112.0ms bitrate=6769kb/s
$ ffmpeg -h encoder=h264_videotoolbox   # options: profile level coder a53cc constant_bit_rate max_slice_bytes
                                        # allow_sw require_sw realtime frames_before frames_after prio_speed
                                        # power_efficient spatial_aq max_ref_frames — no low-latency rate control
```

E2 (`e2.ts`): `chacha20poly1305(key, nonce).encrypt(pt)` from
`packages/transport/node_modules/@noble/ciphers/chacha.js` over 50 MB of
1200-B records and 100 MB of 64-KiB records (and `crypto.subtle` AES-GCM for
comparison), printing MB/s; output in the table above.

E1b (`vtlat.swift`, not run): `VTCompressionSessionCreate` with
`EnableLowLatencyRateControl` + `RequireHardwareAcceleratedVideoEncoder`,
`RealTime`, no reordering, same synthetic frames paced at real time,
submit → output-callback latency p50/p95/max for H.264/HEVC at
1080p60, 1440p30, 3024×1964@30. Run: `swiftc -O vtlat.swift -o vtlat && ./vtlat h264 1920 1080 60 8000`.

</details>

### 6. Latency budget, destination (3), per hop (estimates unless marked)

| Hop | Good network | Lossy Wi-Fi (1–3 % loss) | Note |
|---|---|---|---|
| Capture (SCStream at 60 fps) | 0–17 ms | same | frame interval |
| Encode (native VT low-latency) | ≤ 20 ms [E1b] | same | ffmpeg path ≈ 118–234 ms (E1, measured) |
| Pacing + network one-way, P2P same country | 10–30 ms | + 1 RTT per NACK'd frame | via TURN on our relay: + the detour |
| Jitter buffer (WebRTC adaptive) | 20–50 ms | 50–150 ms | `jitterBufferTarget` can pin it low |
| Decode (TV SoC / Chromecast) | 10–30 ms | same | [E4] |
| TV picture processing | 10–20 ms game mode / 50–120 ms otherwise | same | the receiver page cannot switch the TV's mode |
| **Total** | **≈ 100–250 ms** | **≈ 200–450 ms** | today's WS relay: same on a clean line, **seconds** of stall under loss (TCP head-of-line) |

## Implementation

*(empty until promoted — AGENTS §10)*

## Execution

*(empty)*

## Review

### Verdict

*— claude-opus-5-5, 2026-12-01*

**One architecture for all three destinations: "a WebRTC media plane,
signalled over the existing E2E session pipe, granted by a person, encoded in
the desktop helper".**

1. **Media plane = WebRTC, P2P first, TURN on the relay host as fallback.**
   - **Signalling** (SDP offer/answer, ICE candidates) travels as JSON-RPC
     inside the existing Noise channel, so the **DTLS fingerprints are
     authenticated end to end**: neither the relay nor the TURN server can
     MITM or read a frame (DTLS-SRTP keys exist only at the two ends). This
     keeps "the relay never sees plaintext" with no new key system.
   - **TURN** (UDP 3478 + TLS 443 for hotels that block UDP) runs next to the
     relay, with **short-lived credentials the relay mints only for a
     registered relay id**, and a per-id byte budget (a new abuse limit, like
     `pushesPerMinutePerId`). Cost: E1 measured ~5.5–5.8 Mbit/s for scrolling
     text at 1080p (a static desktop is far less) ≈ **2.5 GB/hour** egress
     through TURN when P2P fails; at the usual ~20 % TURN share, negligible on
     a VPS traffic allowance [verify the host's allowance and overage price].
   - **The WS relay stays the fallback** of last resort (frames over Noise,
     sender drops to the latest keyframe on back-pressure; E2 shows the cipher
     is not the limit), and the carrier of D4's thumbnails.
   - Rejected: WebTransport/MoQ (no P2P → every byte through our server; no
     React Native; MoQ is still a draft), SRT (no browser/Cast/TV receiver,
     120 ms floor by design), a custom RTP/UDP (Parsec's path, needs native
     clients everywhere).

2. **Encode + WebRTC sender inside the macOS desktop helper** (Swift, libwebrtc
   `WebRTC.xcframework`, VideoToolbox low-latency H.264, Opus from SCStream
   audio). Raw pixels never leave the process that holds the Screen Recording
   grant; the helper **enforces** the grant itself: the filter is fixed at
   start (one window, or display minus `neverCapture` apps), the stream stops
   on expiry from its own latch (as the lease latch does), on a lock screen
   (the helper already detects it), and on the menu-bar Stop. The daemon only
   brokers signalling and the grant. Rejected: ffmpeg (E1: +118–234 ms), a
   pure-TS WebRTC in Bun (no hardware path, weak congestion control, GC
   jitter on the render-critical path).

3. **A new person grant: `screen view`, not the model's lease.** Watching your
   own computer is a person's act, not the model's:
   - requested **only from a paired device** (device-only, like D4 O3), never
     by a tool and never from a pod; the model cannot start, extend or see it;
   - **window** by default, **whole screen** as a separate explicit choice;
     `neverCapture` applies to both, by the capture filter;
   - time-boxed (e.g. 60 min, extended by the person), an **always-on Mac
     indicator** (menu bar shape + text, colour-blind safe), Stop from the
     Mac, the phone and the receiver;
   - during a model lease, the phone's live view of the **leased window**
     (destination 1) is the D4 banner upgraded from 1 frame / 3 s to live
     video under the same rules (only the leased window).

4. **Receivers.**
   - **(1) Phone:** `react-native-webrtc` in the app; the D4 banner and a
     full-screen view use it when online, the thumbnail when not.
   - **(3) TV in another home: a published custom Cast Web Receiver** (our
     HTTPS page; $5 account), launched from the owner's phone on the friend's
     Wi-Fi; the phone passes the receiver a single-use stream ticket over the
     Cast channel and relays its SDP over Noise. No account and no install on
     the friend's TV. **Fallbacks, in order:** the same page in a laptop
     browser on HDMI (QR + 6-digit code shown by the page, scanned by the
     phone); the **phone itself on HDMI** (hotels; ≈ zero added latency);
     phone → AirPlay (+100–300 ms). TV-browser and a TV app come later, only
     if E5 passes / for the owner's own TVs.
   - **(2) TV on the LAN:** the same receiver page — via Cast where present,
     via the webOS browser launched by SSAP on the owner's LG (paired once at
     home, then no prompt; E5); **DLNA MPEG-TS stays the no-pairing fallback**
     in the owner's Go library (1.5–3 s, fine for showing, not for pointing).
     The LAN path is the same WebRTC session with host candidates: no relay.

5. **Input back-channel: not in v1.** Remote control of the Mac from the
   phone/TV is a remote-desktop capability, a larger trust step than viewing;
   it gets its own eval (person-only, phone-only, honouring D3b's
   physical-input detection). The TV remote's D-pad is not a pointer.

6. **Battery / bandwidth.** Mac: hardware encode, SCStream delivers frames
   only on change (idle desktop ≈ near-zero bitrate); prevent sleep only while
   a grant is live. Phone receiver: hardware decode; 5 Mbit/s ≈ 2.3 GB/hour on
   cellular — show the rate and cap to 720p on cellular by default.

### What blocks destination (3) outright — owner decision needed

- **The Mac must be awake and unlocked**: ScreenCaptureKit gives the helper
  nothing usable on a lock screen (`Probe.swift:142-143`). At a friend's
  home, that means leaving the home Mac unlocked (or with screen lock
  disabled) while away. Options: (a) accept it, recommend a dedicated macOS
  user/space for the session; (b) a "view only while unlocked" rule and the
  owner unlocks through Apple's own Screen Sharing first; (c) drop (3) for
  locked Macs. **Recommendation: (a) with a warning in the grant sheet**, plus
  E3 to see exactly what SCStream delivers when locked.

### Slices (dependency order; each is a `feat` per AGENTS §10)

| # | Slice | Size · Blast | Suited |
|---|---|---|---|
| LV0 | Run E1b, E3, E4 (gates; no product code) | S · contained | Sonnet + owner hardware |
| LV1 | Helper: `stream/start|stop` (SCStream window / display-minus-neverCapture → VT low-latency → libwebrtc sender, Opus audio), latch + lock + Stop enforcement, wire tests with a fake peer | L · cross-module (native helper, release asset size) | Opus plan + exec, fresh review |
| LV2 | Protocol + daemon: the `screen view` person grant (device-only, time-boxed, indicator), `session/desktop_stream_*` signalling methods, a display-class `desktop_stream` update; refuse from pods and tools | M · **load-bearing** (person grant beside the lease, §7 gating) | Opus, mandatory fresh review |
| LV3 | Phone receiver (`react-native-webrtc`, Expo config plugin), D4 banner → live, full-screen view, cellular cap | M · cross-module | Sonnet/DeepSeek after plan |
| LV4 | TURN beside the relay: relay-minted ephemeral credentials for registered ids, per-id byte budget, TLS 443 | M · cross-module (relay ops + abuse limits) | Opus plan, DeepSeek exec |
| LV5 | Web receiver page (one page: browser + Cast receiver), QR/code ticket flow, Cast sender in the app, Cast console publish | M–L · cross-module | Opus plan, Sonnet exec |
| LV6 | LAN TV: webOS browser launch via SSAP in the owner's Go library + ticket; DLNA stays the fallback | S · contained (other repo) | DeepSeek |
| LV7 | (later, own eval) person input from the phone | — | — |

### Experiments (E1..E8, pass/fail)

| # | Experiment | Needs | Pass | Status |
|---|---|---|---|---|
| E1 | ffmpeg VideoToolbox vs x264 zerolatency, frame-in → packet-out | this Mac | VT p95 ≤ 40 ms at 1080p60 | **run: FAIL** (VT p50 118–234 ms, a ~7-frame queue; x264 21 ms) |
| E1b | native VT `EnableLowLatencyRateControl` (`vtlat.swift`) | this Mac + `swiftc` | p95 ≤ 20 ms at 1080p60 and 1440p30, H.264 | written, not run (no `swiftc` permission here) |
| E2 | Noise cipher throughput at video rates | this Mac | ≤ 5 % of a core at 20 Mbit/s | **run: PASS** (2.9–3.8 %) |
| E3 | SCStream window stream: occluded / moved / minimised window, Space switch, **locked screen** | Mac + Screen Recording grant | occluded window keeps streaming its own pixels; lock → a clean `locked` stop | to run (owner grants TCC) |
| E4 | Custom Cast receiver with `RTCPeerConnection` receiving H.264 from a Chrome tab on the Mac; glass-to-glass by filming a ms clock on both screens | a Chromecast/Google TV + $5 account (unpublished receiver, registered serial) | plays ≥ 30 fps, ≤ 250 ms on LAN | to run — **the load-bearing assumption for (3)** |
| E5 | LG C2 browser (launched via SSAP) on a receive-only WebRTC test page | the owner's LG | `RTCPeerConnection` exists, H.264 1080p30 decodes | to run |
| E6 | Cross-home ICE: phone on 5G/CGNAT ↔ Mac at home; candidate-pair type; Network Link Conditioner 2 % loss → freeze/recovery time | phone + Mac | P2P or TURN connects < 3 s; recovery < 1 s at 2 % loss | to run |
| E7 | TURN on the relay host at 6 Mbit/s for 10 min | relay host | CPU < 5 %, no impact on relay p95 | to run |
| E8 | Phone receiver on HDMI (USB-C adapter), glass-to-glass | iPhone 15+ + adapter | ≤ 200 ms over the internet | after LV3 |

### Owner questions (one at a time, each with a recommendation)

1. **Architecture:** WebRTC media plane for all three destinations, helper as
   sender, signalling over Noise, TURN on the relay host? *Recommend yes.*
2. **Locked Mac at a friend's home:** (a) accept unlocked + warning /
   (b) unlock via Apple Screen Sharing first / (c) no (3) when locked?
   *Recommend (a).*
3. **Cast:** pay the $5 Cast developer account and publish a receiver?
   *Recommend yes, after E4 passes on an unpublished receiver.*
4. **Input from the phone/TV:** out of v1, its own eval later? *Recommend yes.*

### How this eval was done

Reviewed in context only (an eval with no code). The two local experiments
are real measurements on this Mac; E1b could not be compiled in this session
(`swiftc` not permitted), so the native-VideoToolbox number is still an
assumption, and the Cast-receiver WebRTC support (E4) is **undocumented** —
the recommendation for destination (3) stands or falls on E4.
