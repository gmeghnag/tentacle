# eval/desktop-live-video — live video of the computer's screen or one window to the phone, a TV on the LAN, and a TV in another home

> **Status:** context · review round 2 (owner answers of 2026-12-01 folded in: unlocked Mac accepted; most efficient / lowest-latency path, any permission granted)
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
   (the owner's separate TV library (not part of this repo), recommendation (a), measured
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
| The owner's LG C2 (webOS 22): DLNA `http-get` only (MPEG-TS/MP4, no HLS, no RTP), AirPlay 2 receiver present (asks a code), Google Cast built in (corrected after a later probe); a webOS browser page needs SSAP `system.launcher/open` (the `client-key` is already obtained). | the owner's separate TV library (not part of this repo) (probes of 2026-12-01) |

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
list has no such flag, checked below). E1 + E1b show that calling
VideoToolbox directly is what matters (≈ 6 ms native vs 118–234 ms through
ffmpeg). H.264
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
E1b (below) shows the queue is **ffmpeg's wrapper**, not VideoToolbox: the
fix is to call VideoToolbox directly.

**E1b — native VideoToolbox, submit → output-callback latency (round 2,
run).** `vtlat.swift`: `VTCompressionSessionCreate` with
`RequireHardwareAcceleratedVideoEncoder` + `EnableLowLatencyRateControl`,
`RealTime = true`, `AllowFrameReordering = false` (no B-frames), GOP 2 s,
`MaxFrameDelayCount = 0` requested. Same synthetic scrolling-text frames (BGRA
`CVPixelBuffer`s from an IOSurface pool), paced at real time, 300 frames,
first 5 dropped. **Synthetic frames, not ScreenCaptureKit:** this session's
process has no Screen Recording grant. Budget: **p95 ≤ 16 ms**.

| Codec | Size @ fps | Target | p50 | p95 | max | Bitrate out | ≤ 16 ms |
|---|---|---|---|---|---|---|---|
| H.264 low-latency | 1920×1080 @ 60 | 8 Mbit/s | **5.73 ms** | **5.88** | 17.07 | 8.1 Mbit/s | **PASS** |
| H.264 low-latency | 1920×1080 @ 30 | 8 Mbit/s | 5.85 | 6.10 | 17.48 | 6.5 Mbit/s | **PASS** |
| HEVC low-latency | 1920×1080 @ 60 | 8 Mbit/s | 6.07 | 6.27 | 6.60 | 5.9 Mbit/s | **PASS** |
| H.264 low-latency | 2560×1440 @ 60 | 10 Mbit/s | 9.35 | 10.24 | 23.82 | 10.3 Mbit/s | **PASS** |
| H.264 low-latency | 3024×1964 @ 30 (Retina panel) | 12 Mbit/s | 14.23 | 15.31 | 35.32 | 12.0 Mbit/s | PASS (marginal) |
| HEVC low-latency | 3024×1964 @ 30 | 12 Mbit/s | 15.26 | 16.31 | 17.79 | 10.5 Mbit/s | FAIL (marginal) |
| H.264 **default** rate control (control arm) | 1920×1080 @ 60 | 8 Mbit/s | 6.52 | 7.00 | 23.53 | **9.1 Mbit/s** (overshoot) | PASS |

Reading:
- **Native VideoToolbox is one frame in, one frame out in ≈ 6 ms at 1080p**,
  even with default rate control. E1's 118–234 ms is ffmpeg's queue.
- **Low-latency rate control matters for the rate, not the delay here:** it
  holds the target (8.1 vs 9.1 Mbit/s for the default), which is what keeps a
  congested link from building a queue.
- `MaxFrameDelayCount = 0` is **rejected** (`-12900`,
  `kVTPropertyNotSupportedErr`) by the hardware encoder in this mode; it is
  not needed, there is no frame delay to remove.
- **Stream at ≤ 1440p** (10 ms p95); native Retina resolution sits on the
  budget edge and buys nothing on a 1080p/4K TV for UI content.
- Real frames should be no slower: SCStream can deliver `420v` (NV12)
  IOSurface buffers, removing the BGRA→YUV conversion these runs made VT do.
  To confirm with a granted helper (E3).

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

E1b (`vtlat.swift`, run in round 2), the encoder set-up and the timing:

```swift
var spec: [CFString: Any] = [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true]
if !CommandLine.arguments.contains("--no-lowlatency") {
  spec[kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = true
}
VTCompressionSessionCreate(allocator: nil, width: Int32(W), height: Int32(H), codecType: codec,
  encoderSpecification: spec as CFDictionary, imageBufferAttributes: nil, compressedDataAllocator: nil,
  outputCallback: nil, refcon: nil, compressionSessionOut: &session)
VTSessionSetProperty(s, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AverageBitRate, value: kbps * 1000 as CFNumber)
VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: fps * 2 as CFNumber)
VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: fps as CFNumber)
VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxFrameDelayCount, value: 0 as CFNumber) // → -12900
// per frame (BGRA CVPixelBuffer from an IOSurface pool, scrolled text page + moving block), paced at real time:
let t0 = now()
VTCompressionSessionEncodeFrame(s, imageBuffer: buf, presentationTimeStamp: CMTime(value: CMTimeValue(i),
  timescale: CMTimeScale(fps)), duration: .invalid, frameProperties: nil, infoFlagsOut: nil) { status, _, sb in
  lat.append(now() - t0) /* + bytes, keyframe flag */ }
```

```
$ swiftc -O vtlat.swift -o vtlat
$ ./vtlat h264 1920 1080 60 8000
note: MaxFrameDelayCount=0 not accepted (-12900)
h264 1920x1080@60 target 8000 kb/s: n=295 p50=5.73ms p95=5.88ms max=17.07ms actual=8096 kb/s keyframes=3
$ ./vtlat h264 1920 1080 30 8000
h264 1920x1080@30 target 8000 kb/s: n=295 p50=5.85ms p95=6.10ms max=17.48ms actual=6520 kb/s keyframes=5
$ ./vtlat hevc 1920 1080 60 8000
hevc 1920x1080@60 target 8000 kb/s: n=295 p50=6.07ms p95=6.27ms max=6.60ms actual=5891 kb/s keyframes=3
$ ./vtlat h264 1920 1080 60 8000 --no-lowlatency
h264 1920x1080@60 target 8000 kb/s: n=295 p50=6.52ms p95=7.00ms max=23.53ms actual=9119 kb/s keyframes=3
$ ./vtlat h264 2560 1440 60 10000
h264 2560x1440@60 target 10000 kb/s: n=295 p50=9.35ms p95=10.24ms max=23.82ms actual=10269 kb/s keyframes=3
$ ./vtlat h264 3024 1964 30 12000
h264 3024x1964@30 target 12000 kb/s: n=295 p50=14.23ms p95=15.31ms max=35.32ms actual=11998 kb/s keyframes=5
$ ./vtlat hevc 3024 1964 30 12000
hevc 3024x1964@30 target 12000 kb/s: n=295 p50=15.26ms p95=16.31ms max=17.79ms actual=10533 kb/s keyframes=5
```
(every run printed the `-12900` note; shown once.)

</details>

### 6. Latency budget, destination (3), per hop (estimates unless marked)

| Hop | Good network | Lossy Wi-Fi (1–3 % loss) | Note |
|---|---|---|---|
| Capture (SCStream at 60 fps) | 0–17 ms | same | frame interval |
| Encode (native VT low-latency) | **≈ 6 ms** at 1080p, 10 ms at 1440p (E1b, measured, synthetic frames) | same | ffmpeg path ≈ 118–234 ms (E1, measured) |
| Pacing + network one-way, P2P same country | 10–30 ms | + 1 RTT per NACK'd frame | via TURN on our relay: + the detour |
| Jitter buffer (WebRTC adaptive) | 20–50 ms | 50–150 ms | sender-side `playout-delay` extension (§7) pins it low, also on old engines |
| Decode (TV SoC / Chromecast) | 10–30 ms | same | [E4] |
| TV picture processing | 10–20 ms game mode / 50–120 ms otherwise | same | the receiver page cannot switch the TV's mode |
| **Total** | **≈ 100–250 ms** | **≈ 200–450 ms** | today's WS relay: same on a clean line, **seconds** of stall under loss (TCP head-of-line) |

### 7. The WebRTC stack for the Mac sender (round 2)

*— claude-opus-5-5, 2026-12-01*

**The fixed point:** capture stays in the desktop helper, because the Screen
Recording grant is attached to its stable signed identity
(`docs/feat/desktop-control.md:228`). So the question is where the RTP/SRTP
sender lives, and how encoded frames reach it.

| | **libwebrtc in the Swift helper** | **pion** (Go) | **werift** (pure TS, in Bun) | **libdatachannel** (C++; `node-datachannel` in Bun, or linked into the helper) |
|---|---|---|---|---|
| How frames reach it | **in-process, zero-copy**: SCStream `CVPixelBuffer` (IOSurface) → a custom `RTCVideoEncoderFactory` wrapping our own low-latency VT session → libwebrtc's packetizer. No pixel or NAL copy across processes. | **IPC**: the helper encodes (E1b), writes NAL units to a local Unix socket (≈ 10–60 KB/frame; one copy, tens of µs); pion's `TrackLocalStaticSample` packetizes pre-encoded H.264. A back-channel carries bitrate targets and keyframe requests to the helper. | IPC as pion, into the daemon's own event loop | IPC (Bun) or in-process (helper, C API) |
| Pacing + congestion control | **GCC** (delay + loss, transport-cc), pacer, and **encoder rate adaptation and frame dropping** wired together; screencast mode (`contentHint "detail"`/"text", zero-hertz: no frames while nothing changes) | GCC bandwidth estimator + pluggable pacer in `pion/interceptor` (`pkg/gcc`, `pkg/cc`) ([pkg.go.dev](https://pkg.go.dev/github.com/pion/interceptor@v0.1.12/pkg/gcc)); younger than libwebrtc's; we wire the estimate to VT ourselves | no GCC documented in the README ([werift](https://github.com/shinyoshiaki/werift-webrtc)) | **none** built in (packetizers, SR reports, NACK responder, PLI handler, but no bandwidth estimation — from the project README, to verify); we would write CC |
| NACK / FEC / PLI | NACK, RED/ULPFEC, FlexFEC, PLI/FIR → keyframe, all built in | NACK, TWCC, RFC 8888, **FlexFEC** interceptors ([pion/interceptor](https://github.com/pion/interceptor)); PLI → our back-channel → VT `ForceKeyFrame` | NACK, PLI; FEC unclear | NACK responder, PLI handler |
| Receiver jitter-buffer control | sender sets the **`playout-delay` RTP extension** (min = 0) — the documented setting for remote access ([webrtc.org](https://webrtc.googlesource.com/src/+/main/docs/native-code/rtp-hdrext/playout-delay/README.md)); honoured by Chrome and Safari ([Mozilla bug](https://bugzilla.mozilla.org/show_bug.cgi?id=1592988)), so it works on old TV engines that lack `jitterBufferTarget` ([intent to ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/bReU8otUmdk)) | any header extension can be registered → same | possible by hand | possible by hand |
| Simulcast / SVC | both (VP9/AV1 SVC, H.264 simulcast) — not needed 1:1 | simulcast yes; SVC passes through | simulcast send unfinished | manual |
| CPU | hardware encode, native SRTP | hardware encode in helper; Go SRTP (AES-NI/ARMv8 crypto), small | **JS SRTP on the daemon's event loop**: GC pauses land on the render-critical path | native, small |
| Binary size | the prebuilt `WebRTC.xcframework` (unofficial, built from unmodified sources, current M15x: [stasel/WebRTC](https://github.com/stasel/WebRTC)) is the largest option — order of tens of MB per arch, **to measure** (E9) | +several MB on a Go static binary (the owner's Go relay measured 7.2 MB) | npm package, no native | a few MB |
| Maintenance | follow Chrome milestones for security fixes (every ~4 weeks); dynamic framework must be signed with the helper (hardened runtime library validation: same Team ID) | active (v4), pure Go, easy cross-compile | one main maintainer, Node-targeted; Bun `dgram` compatibility unverified | active; `node-datachannel` under Bun N-API and `bun build --compile` with a `.node` addon unverified |

> **Overturned by measurement (2026-12-04, «E9 results (04/12)»):** E9 picks
> **pion** — libwebrtc lost on p95 latency and recovery, also against pion with
> its own GCC/pacer. The reasoning below is kept as the round-2 record.

**Recommendation: libwebrtc inside the Swift helper**, with our own
VideoToolbox low-latency encoder plugged in through a custom encoder factory.
It is the only option with **zero copies and zero hops** from capture to
packet, and the only one where congestion control, pacing, frame dropping and
keyframe requests are already one loop with the encoder — the things that
decide latency on lossy Wi-Fi. Its cost is size and an update cadence, both
paid in a release asset we already ship.

- **pion is the runner-up**, and the right choice only if the sender must be
  a single cross-platform static binary (e.g. a later Linux/Windows sender
  fed by a native encoder). It costs an IPC hop (negligible, tens of µs) and
  a GCC↔encoder loop we would build ourselves. **Not inside the owner's Go TV
  binary:** that binary is a separate, private project; tentacle (public)
  cannot ship a feature whose security-critical sender (the grant, the
  `neverCapture` filter, the stop rules) lives in a repo it does not own. The
  Go binary keeps what it is good at: SSAP/DLNA/Cast control of the LAN TV.
- **werift: rejected** — media crypto and congestion control on the daemon's
  JS event loop, unfinished features, Bun unverified.
- **libdatachannel: rejected** for the sender — light, but no congestion
  control: we would rebuild GCC.

### 8. The LAN TV through its own browser (round 2)

*— claude-opus-5-5, 2026-12-01*

The owner's LG C2 is **already SSAP-paired** (`client-key` obtained,
the owner's separate TV library (not part of this repo) §(d)), so the TV agent's option is open:
SSAP `system.launcher/open` with a URL starts the TV browser on our receiver
page, no prompt.

- **Engine:** webOS TV 22 = **Chromium 87** ([LG webOS TV web engine](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine)).
  `RTCPeerConnection` exists in that engine; whether WebRTC H.264 is
  **hardware-decoded** in the TV browser, and at what frame rate, is not
  documented (forum reports are mixed, §4) → **E5**. Newer receiver knobs
  (`jitterBufferTarget`) are missing at M87, which is why the sender-side
  `playout-delay` extension matters.
- **Where the page comes from:** the daemon serves the receiver page and a
  signalling WebSocket **on the LAN interface only, to the TV's IP only**,
  with a single-use ticket in the URL fragment — the same rules as the Go
  library's DLNA server ("URL with a random token, only the TV's IP, bind on
  the interface that reaches it"). A receive-only `RTCPeerConnection` does
  not need a secure context, so plain `http://` on the LAN works (no
  certificate). Media is host-candidate P2P: no STUN, no TURN, no relay.
- **Expected latency:** capture + encode ≈ 10–25 ms (E1b) + LAN ≈ 5–20 ms +
  jitter buffer 20–50 ms + decode + TV processing → **≈ 100–250 ms**, against
  **1.5–3 s** for DLNA. Fold-in: **LG browser via SSAP is the primary for
  destination (2) on the owner's TV; DLNA stays the no-pairing fallback**
  (any other TV on the LAN, or if E5 fails).
- The Go TV binary does the launch (`system.launcher/open`) when tentacle asks
  it (MCP); tentacle owns the page, the ticket and the stream.

## Implementation

*(empty until promoted — AGENTS §10)*

## Execution

*(empty)*

## Review

### Verdict

*— claude-opus-5-5, 2026-12-01 (round 1; round 2 edits marked "round 2": the stack in §7, E1b measured, the LG browser path in §8, the permission list)*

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
   audio). *Round 2:* the stack is chosen in §7 — libwebrtc in-process with a
   **custom encoder factory around our own low-latency VT session** (E1b:
   ≈ 6 ms at 1080p, zero copies from SCStream's IOSurface to the packetizer),
   the sender setting `playout-delay` min = 0; pion is the runner-up, not in
   the owner's Go TV binary. Stream at ≤ 1440p. Raw pixels never leave the
   process that holds the Screen Recording grant; the helper **enforces** the grant itself: the filter is fixed at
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
   - **(2) TV on the LAN** (*round 2, §8*): on the owner's LG, **the TV's own
     browser opened by SSAP `system.launcher/open`** (already paired, no
     prompt) on a receiver page the **daemon serves on the LAN, to the TV's
     IP only, with a single-use ticket**: host-candidate WebRTC, no relay,
     ≈ 100–250 ms vs DLNA's 1.5–3 s (gated on E5). Cast TVs on the LAN: the
     Cast receiver. **DLNA MPEG-TS stays the no-pairing fallback** in the
     owner's Go library for any other TV.

   | Destination | Primary (lowest latency) | Fallback | Expected glass-to-glass |
   |---|---|---|---|
   | (1) Phone | helper libwebrtc → `react-native-webrtc`, P2P (LAN host candidates at home) | TURN; WS relay; D4 thumbnail | ≈ 60–150 ms LAN, 100–250 ms remote |
   | (2) LAN TV | LG browser via SSAP (E5) / Cast receiver | DLNA MPEG-TS (Go library) | ≈ 100–250 ms; DLNA 1.5–3 s |
   | (3) TV in another home | Cast Web Receiver launched from the phone (E4) | laptop browser on HDMI; phone on HDMI; phone → AirPlay | ≈ 100–250 ms good, 200–450 ms lossy; AirPlay +100–300 ms |

5. **Input back-channel: not in v1.** Remote control of the Mac from the
   phone/TV is a remote-desktop capability, a larger trust step than viewing;
   it gets its own eval (person-only, phone-only, honouring D3b's
   physical-input detection). The TV remote's D-pad is not a pointer.

6. **Battery / bandwidth.** Mac: hardware encode, SCStream delivers frames
   only on change (idle desktop ≈ near-zero bitrate); prevent sleep only while
   a grant is live. Phone receiver: hardware decode; 5 Mbit/s ≈ 2.3 GB/hour on
   cellular — show the rate and cap to 720p on cellular by default.

### The locked-Mac question — decided

- **The Mac must be awake and unlocked**: the helper refuses on a lock screen
  (`Probe.swift:142-143`). **Owner, 2026-12-01: accepted** — the Mac stays
  unlocked while mirroring to another home. Consequences for the design: the
  grant sheet says so; while a grant is live the helper holds a
  prevent-display-sleep power assertion (no permission needed); the stream
  still stops cleanly if the Mac locks (E3 checks what SCStream delivers).

### Every permission and approval the owner must give (round 2)

*— claude-opus-5-5, 2026-12-01*

Exactly what the lowest-latency path needs; nothing here is needed for the
fallbacks that are not listed.

| # | Where | What | Needed for | Notes |
|---|---|---|---|---|
| P1 | home Mac, macOS TCC | **Screen & System Audio Recording** for `tentacle-desktop` (the helper) | every destination: SCStream video **and** app/system audio | already granted for desktop control (D2); the same grant covers audio, so **no BlackHole / loopback driver** is needed. Recent macOS versions may periodically re-confirm screen-recording access — confirm on the installed version (E3) |
| P2 | home Mac, macOS TCC | **Local Network** for the helper (and for `tentacle` serving the LAN receiver page) | (1) at home, (2), and (3) when the receiver is on the same LAN; host-candidate ICE to LAN IPs, the LAN page/signalling, SSAP | macOS prompts on first LAN contact; without it only relay/TURN paths work |
| P3 | home Mac, firewall | allow incoming connections for the helper (UDP, ICE) and `tentacle` (the LAN page) | P2P media | only if the macOS application firewall is on |
| P4 | home Mac, settings | screen lock off / "require password" never while away; no sleep (or "wake for network access") | (3) | owner accepted (above) |
| P5 | home Mac, per stream | the in-app **`screen view` grant** from the phone (window by default; **whole screen = a separate choice**) | every stream | tentacle's own rule, not the OS; time-boxed, Stop anywhere |
| — | home Mac | **not needed:** Accessibility (viewing only; input is out of v1), Microphone, Camera | — | |
| P6 | iPhone (tentacle app) | **Local Network** | Cast discovery, LAN ICE | iOS prompt; the Cast SDK also needs `NSBonjourServices` entries in the app (build-time) |
| P7 | iPhone (tentacle app) | **Camera** | scanning the QR of a laptop/TV-browser receiver | only for that fallback |
| P8 | Google | **Cast developer account, $5 one-time**; register the test Chromecast's serial for E4; then **publish** the receiver (HTTPS URL) so it runs on friends' TVs | (3) primary, (2) on Cast TVs | ([Cast registration](https://developers.google.com/cast/docs/registration)) |
| P9 | tentacle.so web host | host the receiver page over **HTTPS** | (3) Cast + laptop receivers | the LAN page (2) is served by the daemon, no host |
| P10 | relay host | run a **TURN server**: open **UDP 3478**, a UDP relay port range, and **TLS on 443** for hotels that allow only 443 — 443 is Caddy's today, so either a **second IPv4** on the host (small monthly fee) or TURN-TLS on 5349 (fails behind strict hotel firewalls) | (3)/(1) when P2P fails (~15–22 %) | egress ≈ 2.5 GB/hour per relayed stream at 1080p text; check the host's traffic allowance |
| P11 | LG TV | SSAP pairing (**done**); keep "LG Connect Apps" / network wake on | (2) primary | DLNA fallback needs DLNA sharing on (already answers) |
| P12 | AirPlay TVs | allow the device ("require code" once) | (3) AirPlay fallback only | optional |
| — | home router | **nothing** (no port forwarding) | — | UPnP optional; CGNAT at home just means TURN |

### Slices (dependency order; each is a `feat` per AGENTS §10)

| # | Slice | Size · Blast | Suited |
|---|---|---|---|
| LV0 | Run E3, E4, E5, E9 (gates; no product code) | S · contained | Sonnet + owner hardware |
| LV1 | Helper: `stream/start|stop` (SCStream window / display-minus-neverCapture, `420v` IOSurface → custom encoder factory around a low-latency VT session → libwebrtc sender with `playout-delay` min 0, Opus audio), latch + lock + Stop enforcement, power assertion, wire tests with a fake peer. **Superseded 04/12 by E9 + premise A:** leased window only (no display filter); the helper encodes and runs the watchdog; a pion (Go) media sidecar sends; see «E9 results (04/12)» → «What LV1 must build» | L · cross-module (native helper, a Go sidecar in the release asset, signing) | Opus plan + exec, fresh review |
| LV2 | Protocol + daemon: the `screen view` person grant (device-only, time-boxed, indicator), `session/desktop_stream_*` signalling methods, a display-class `desktop_stream` update; refuse from pods and tools | M · **load-bearing** (person grant beside the lease, §7 gating) | Opus, mandatory fresh review |
| LV3 | Phone receiver (`react-native-webrtc`, Expo config plugin), D4 banner → live, full-screen view, cellular cap | M · cross-module | Sonnet/DeepSeek after plan |
| LV4 | TURN beside the relay: relay-minted ephemeral credentials for registered ids, per-id byte budget, TLS 443 | M · cross-module (relay ops + abuse limits) | Opus plan, DeepSeek exec |
| LV5 | Web receiver page (one page: browser + Cast receiver), QR/code ticket flow, Cast sender in the app, Cast console publish | M–L · cross-module | Opus plan, Sonnet exec |
| LV6 | LAN TV: the daemon serves the receiver page + signalling on the LAN (TV IP only, single-use ticket); the owner's Go library gets a "open URL" (SSAP `system.launcher/open`) tool; DLNA stays the fallback | M · cross-module (a LAN listener in the daemon) + S in the other repo | Opus plan (listener exposure), DeepSeek exec |
| LV7 | (later, own eval) person input from the phone | — | — |

### Experiments (E1..E8, pass/fail)

| # | Experiment | Needs | Pass | Status |
|---|---|---|---|---|
| E1 | ffmpeg VideoToolbox vs x264 zerolatency, frame-in → packet-out | this Mac | VT p95 ≤ 40 ms at 1080p60 | **run: FAIL** (VT p50 118–234 ms, a ~7-frame queue; x264 21 ms) |
| E1b | native VT `EnableLowLatencyRateControl` (`vtlat.swift`), synthetic frames | this Mac + `swiftc` | p95 ≤ 16 ms at 1080p30/60 | **run: PASS** (H.264 p95 5.9–6.1 ms, HEVC 6.3 ms at 1080p; 1440p60 10.2 ms; Retina 30 fps 15.3/16.3 ms = edge) |
| E2 | Noise cipher throughput at video rates | this Mac | ≤ 5 % of a core at 20 Mbit/s | **run: PASS** (2.9–3.8 %) |
| E3 | SCStream window stream: occluded / moved / minimised window, Space switch, **locked screen** | Mac + Screen Recording grant | occluded window keeps streaming its own pixels; lock → a clean `locked` stop | **run 02/12:** minimised → 0 frames (seen in two runs); covered / other Space **inconclusive**; cause not attributed; single short runs; lock not run (see «LV0 results») |
| E4 | Custom Cast receiver with `RTCPeerConnection` receiving H.264 from a Chrome tab on the Mac; glass-to-glass by filming a ms clock on both screens | a Chromecast/Google TV + $5 account (unpublished receiver, registered serial) | plays ≥ 30 fps, ≤ 250 ms on LAN | to run — **the load-bearing assumption for (3)** |
| E5 | LG C2 browser (launched via SSAP) on a receive-only WebRTC test page | the owner's LG | `RTCPeerConnection` exists, H.264 1080p30 decodes | to run |
| E6 | Cross-home ICE: phone on 5G/CGNAT ↔ Mac at home; candidate-pair type; Network Link Conditioner 2 % loss → freeze/recovery time | phone + Mac | P2P or TURN connects < 3 s; recovery < 1 s at 2 % loss | to run |
| E7 | TURN on the relay host at 6 Mbit/s for 10 min | relay host | CPU < 5 %, no impact on relay p95 | to run |
| E8 | Phone receiver on HDMI (USB-C adapter), glass-to-glass | iPhone 15+ + adapter | ≤ 200 ms over the internet | after LV3 |
| E9 | Stack spike: a Swift helper prototype (libwebrtc + custom VT factory + SCStream) → Chrome on the LAN, vs the same NALs over a Unix socket into a pion sender; glass-to-glass (filmed ms clock) and recovery after a 2 % loss burst (Network Link Conditioner); measure the `WebRTC.xcframework` size | Mac + Screen Recording grant | libwebrtc ≤ pion on p95 latency and recovery, framework ≤ 40 MB per arch; else revisit §7 | **run 04/12 (synthetic source, loopback, 3 runs × 6 configs): FAIL for (a)** (p95 capture→receive 174.5 ms vs pion 9.6 / pion+GCC 86.4; recovery 9.3 s vs 0.95 / 1.5 s); framework 12.7 / 16.6 MB per arch PASS → **stack (b) pion**; glass-to-glass and real window owner-pending (see «E9 results (04/12)») |

### Owner questions (one at a time, each with a recommendation)

1. **Architecture:** WebRTC media plane for all three destinations, helper as
   sender, signalling over Noise, TURN on the relay host? *Recommend yes.*
2. ~~Locked Mac~~ — **answered 2026-12-01: unlocked accepted.**
   Also answered: the owner wants the most efficient, lowest-latency path and
   grants every permission it needs (listed above, P1–P12).
3. **Cast:** pay the $5 Cast developer account and publish a receiver?
   *Recommend yes, after E4 passes on an unpublished receiver.*
4. **Input from the phone/TV:** out of v1, its own eval later? *Recommend yes.*
5. **TURN on 443 (P10):** a second IPv4 on the relay host (works behind
   hotel firewalls) or TURN-TLS on 5349 (free, fails behind strict
   firewalls)? *Recommend the second IPv4.*

### Owner decisions and the photo test (2026-12-01, 23:55–00:10)

- **E5: PASS.** The LG OLED48C2 browser, launched over SSAP, receives WebRTC H.264 1080p in a `<video>` and plays 25–30 fps. A **canvas** receiver decodes but paints NOTHING (black screen): it is dropped for this TV.
- **Glass-to-glass on the LAN:** the owner took 3 photos of the Mac and TV clocks: 166, ~200 and 150 ms, **median ~166 ms**. Earlier rounds measured 370–430 ms. The sender was the owner's separate TV library, using a native VideoToolbox low-latency encoder and ScreenCaptureKit. The stream's own encoder-to-screen time was 26 ms (p95 44). The rest is capture plus the panel.
- **Q1 (architecture): YES.** One WebRTC media plane for all three destinations, the helper as sender, signalling over Noise, TURN on the relay host.
- **Order: B, the phone first.** LV0 → LV1 → LV2 → LV3, so the leased window is seen live on the phone instead of D4's 3 s thumbnail poll. The LAN TV (LV6) follows and reuses LV1 and LV2.
- **Still binding:** the feature stays behind an experimental flag, off by default. No changelog fragment announces it until the owner has tested it.
- **LV1 premise = A (owner, 2026-12-04).** Stream ONLY while the leased window is visible. When it is minimised, hidden or the screen is locked, the phone shows «window hidden», and the stream resumes by itself when the window is visible again. Never a whole-display capture (premise B is rejected). Rationale: only the window the person granted is ever captured. *— recorded by claude-opus-5-5, 2026-12-04*

### How this eval was done

Reviewed in context only (an eval with no code). Real measurements on this
Mac: E1 (ffmpeg), E1b (native VideoToolbox, round 2, **synthetic frames** —
no Screen Recording grant in this session) and E2 (cipher). Not measured: any
glass-to-glass figure (needs a receiver and a camera), the libwebrtc
framework size, and the TV-side decoders. The Cast-receiver WebRTC support
(E4) and the LG browser's WebRTC decode (E5) are **undocumented** — the
primaries for destinations (3) and (2) stand or fall on them; their fallbacks
(laptop/phone on HDMI; DLNA) do not.

### Live measurements on the owner's LG OLED48C24LA (2026-12-01, 01:30–02:00)

*— claude-opus-5-5, 2026-12-01* (orchestrator, with the owner in front of the TV; stopwatch photos Mac vs TV)

| path | result | glass-to-glass |
|---|---|---|
| DLNA, MPEG-TS over chunked HTTP (no pairing) | works; the LG answers `Play` only after playback starts (> 10 s SOAP timeout, must be non-fatal) | **~4.2 s** |
| LG browser opened via SSAP + WebRTC (pion sender, x264 baseline ultrafast, 1080p30) | works once (a) the page background is transparent (webOS draws hardware video under the page) and (b) the screen is sent at a **constant** frame rate (variable-rate avfoundation frames decode but render black) | **~0.37 s** (TV stats: jitter buffer ~3 ms, decode ~0 ms, 0 lost) |

Notes: the capturing process must hold its own TCC grants (Local Network, Screen Recording); an ad-hoc-signed binary loses the Screen Recording grant at every rebuild — sign with a stable identity. Next: 60 fps, native VideoToolbox low-latency encode (E1b ~6 ms), an automatic capture→render meter.

### LV0 night run → LV1 stack: deferred (2026-12-02, 02:00)

LV0 (`docs/feat/live-lv0.md`, merged 71d50d6e) measured only the synthetic
encoder path: VideoToolbox 1080p30 low-latency encode p50/p95 ≈ 6 / 6.5 ms
(H.264 and HEVC alike), and a static screen still emits 30 frames/s (sending
only changed frames is the sender's job). Bitrates from the synthetic pattern
are not valid. Not measured: E3 (blocked: the prototype `lv0-e3` has no
Screen Recording grant, SCStream -3801), and the three E9 transport arms
(a) libwebrtc-in-Swift, (b) pion, (c) native iOS receiver — they need a
download, an iPhone and a person reading the receiver.

**Decision (orchestrator, night scope):** LV1's stack is NOT picked and LV1–LV3
are NOT queued: there are no comparison numbers to pick from, and guessing
would contradict "pick from the numbers". Next, with the owner: grant Screen
Recording to `.tentacle/tmp/live-lv0/bin/lv0-e3` (no rebuild after), re-run E3,
then the E9 arms; LV1 is chosen from those.

*— claude-opus-5-5, 2026-12-02*

### LV0 results (2026-12-02, day run)

*— claude-sonnet-5-5, 2026-12-02*

**E3: minimised stops the frames (seen in both runs); covered and other-Space
are INCONCLUSIVE; cause not attributed.** Harness: its own 640x320 AppKit
window, SCStream `desktopIndependentWindow`, 1280x640 30 fps `420v`,
whole-plane luma hash. Every row below is a **single run** of 15–30 s; the plan
asks for runs of at least 60 s and at least 3 runs, with median and spread, and
that was not done. Do not pick LV1's premise from this table.

| scenario | first run (outputs not saved) | re-run, frames/s (saved, pasted below) |
|---|---|---|
| visible (baseline) | 28–31 | 29–31 |
| freeze (control) | 1 distinct hash | ~9–12, distinct 1 (2 in one second) |
| minimised (t=5–10) | 0, one `suspended` | 0 at t=6–9, one `suspended` at t=5, recovers |
| moved about half off | 29–31 | 29–32 (last sample 3) |
| `offscreen` (t=5–10) | 30–32 | 1–12 from t=3, before the move, to the end |
| full-display cover (8 s) | 0, no status | 0 at t=5–8 and 11–13, 7–17 between; ~31 again from t=18 |
| ordinary-window cover (8 s) | 0, no status | 0 at t=6–8, 14–16, 20–24; low to the end |
| other Space (`fs`, 8 s) | 0, no status | mostly 0–2 from t=12 to the end |
| screen locked | not run (owner) | not run (owner) |

**Unattributed drops.** First run: the first baseline went to 0 frames from t=9
with no known cause; a second baseline and the freeze run fell to ~10 frames/s
for some seconds. Re-run: `offscreen` dropped before its own move; in the three
cover runs the window log shows the window off screen (`onscreen=no`) at times
the scenario does not explain, and at negative x although the harness never
moved it; in `box` and `fs` it had not come back when the run ended. Someone
using the Mac (switching Spaces) would fit, but that was not observed or
controlled. The window log and the capture were started as separate commands,
so their `w=` and `t=` seconds differ by an unknown offset.

A covered window's `draw()` is still called without capture (`lv0-draw`, 30/s).
Whether a third-party window also stops is unknown: that needs a new capture
binary and its grant (`docs/feat/live-lv0.md`, «Ask»). E3 needs a repeat on an
undisturbed Mac, ≥ 60 s × 3, with a shared clock in both logs.

**E9: not run** (ordered after the E3 premise), so there is no (a)/(b)/(c)
table and **no LV1 stack recommendation**. Encoder-only synthetic numbers are
in the night-run note above. Open owner question if real windows also stop:
stream only visible windows (recommended) or whole display with `neverCapture`.

#### E3 evidence: sources, commands, outputs (re-run, 2026-12-02 ~11:40)

*— claude-sonnet-5-5, 2026-12-02*

Build: `swiftc -O <name>.swift -o bin/<name>` for each source (binaries not
rebuilt for the re-run). `$D` = `.tentacle/tmp/live-lv0` (absolute paths were used).
The first run's `e3-run.sh` did not produce the first-run table and is superseded.

```sh
# baseline 20 s; freeze 20 s; min, move, offscreen 15 s
$D/bin/disclaim-run $D/bin/lv0-e3b <seconds> [mode] > $D/out/e3-<name>.txt
# cover | box | fs: three separate commands, the first two in the background
$D/bin/lv0-winlist 30 > $D/out/e3-<name>-win.txt
$D/bin/lv0-cover 8 <name> 10
$D/bin/disclaim-run $D/bin/lv0-e3b 30 > $D/out/e3-<name>.txt
# draw-box (no capture): cover in the background
$D/bin/lv0-cover 8 box 6
$D/bin/lv0-draw 20 > $D/out/e3-draw-box.txt
```

`disclaim-run.swift`
```swift
// disclaim-run <exe> [args…]: spawn <exe> as its OWN TCC responsible process
// (responsibility_spawnattrs_setdisclaim, as native/desktop-mac Disclaim.swift), wait, return its code.
import Darwin
typealias SetDisclaimFn = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>?, Int32) -> Int32
guard CommandLine.arguments.count >= 2,
      let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") else {
    fputs("disclaim-run: no exe or no SPI\n", stderr); exit(2)
}
let setDisclaim = unsafeBitCast(sym, to: SetDisclaimFn.self)
var attr: posix_spawnattr_t?
posix_spawnattr_init(&attr)
guard setDisclaim(&attr, 1) == 0 else { fputs("disclaim-run: setdisclaim failed\n", stderr); exit(2) }
let args = Array(CommandLine.arguments.dropFirst())
var argv: [UnsafeMutablePointer<CChar>?] = args.map { strdup($0) }; argv.append(nil)
var pid: pid_t = 0
let rc = posix_spawn(&pid, args[0], nil, &attr, &argv, environ)
guard rc == 0 else { fputs("disclaim-run: spawn failed \(rc)\n", stderr); exit(2) }
var status: Int32 = 0
waitpid(pid, &status, 0)
exit((status >> 8) & 0xff)
```

`lv0-e3b.swift`
```swift
// LV0 E3b: fixed E3 harness (whole-plane luma hash; E3's patch missed the digits, hash was constant = vacuous control).
// Usage: lv0-e3b <seconds> [min|move|offscreen] [freeze]
import AppKit
import ScreenCaptureKit
import CoreMedia
import CoreVideo

final class Painter: NSView {
    var counter = 0
    override func draw(_ r: NSRect) {
        NSColor.black.setFill(); r.fill()
        let s = "\(counter)" as NSString
        s.draw(at: NSPoint(x: 20, y: 60), withAttributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 120, weight: .bold), .foregroundColor: NSColor.white])
    }
}

final class Out: NSObject, SCStreamOutput, SCStreamDelegate {
    let lock = NSLock()
    var hist: [String: Int] = [:]
    var seen = Set<UInt64>()
    var frames = 0
    var stopped: String? = nil
    func stream(_ s: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of t: SCStreamOutputType) {
        guard t == .screen else { return }
        var st = "nostatus"
        if let a = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let raw = a.first?[.status] as? Int, let f = SCFrameStatus(rawValue: raw) {
            switch f { case .complete: st = "complete"; case .idle: st = "idle"; case .blank: st = "blank"
            case .suspended: st = "suspended"; case .started: st = "started"; case .stopped: st = "stopped"; @unknown default: st = "?" }
        }
        lock.lock(); hist[st, default: 0] += 1; lock.unlock()
        guard st == "complete", let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        CVPixelBufferLockBaseAddress(pb, .readOnly); defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddressOfPlane(pb, 0) else { return }
        let bpr = CVPixelBufferGetBytesPerRowOfPlane(pb, 0)
        let h = CVPixelBufferGetHeightOfPlane(pb, 0), w = CVPixelBufferGetWidthOfPlane(pb, 0)
        var hash: UInt64 = 1469598103934665603
        for y in stride(from: 0, to: h, by: 3) {
            let row = base.advanced(by: y * bpr).assumingMemoryBound(to: UInt8.self)
            for x in stride(from: 0, to: w, by: 3) { hash = (hash ^ UInt64(row[x])) &* 1099511628211 }
        }
        lock.lock(); seen.insert(hash); frames += 1; lock.unlock()
    }
    func stream(_ s: SCStream, didStopWithError e: Error) {
        lock.lock(); stopped = "\(e)"; lock.unlock()
        FileHandle.standardError.write(Data("STREAM STOPPED: \(e)\n".utf8))
    }
}

let secs = CommandLine.arguments.count > 1 ? Int(CommandLine.arguments[1]) ?? 30 : 30
let mode = CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : ""
let freeze = CommandLine.arguments.contains("freeze")
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let win = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 640, height: 320), styleMask: [.titled, .miniaturizable], backing: .buffered, defer: false)
win.title = "LV0-E3-WINDOW"
let view = Painter(frame: win.contentView!.bounds)
win.contentView = view
win.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)

Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { _ in
    if !freeze { view.counter += 1 }
    view.needsDisplay = true
}

Task {
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let w = content.windows.first(where: { $0.title == "LV0-E3-WINDOW" && $0.owningApplication?.processID == getpid() }) else {
            print("NOWINDOW: windows=\(content.windows.count)")
            exit(3)
        }
        let cfg = SCStreamConfiguration()
        cfg.width = 1280; cfg.height = 640
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        cfg.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        cfg.showsCursor = false
        let out = Out()
        let st = SCStream(filter: SCContentFilter(desktopIndependentWindow: w), configuration: cfg, delegate: out)
        try st.addStreamOutput(out, type: .screen, sampleHandlerQueue: DispatchQueue(label: "cap"))
        try await st.startCapture()
        print("started; window id \(w.windowID) mode=\(mode) freeze=\(freeze)")
        for i in 1...secs {
            DispatchQueue.main.async {
                if mode == "min" { if i == 5 { win.miniaturize(nil) }; if i == 10 { win.deminiaturize(nil) } }
                if mode == "move" { if i == 5 { win.setFrameOrigin(NSPoint(x: -300, y: 200)) }; if i == 10 { win.setFrameOrigin(NSPoint(x: 200, y: 200)) } }
                if mode == "offscreen" { if i == 5 { win.setFrameOrigin(NSPoint(x: 99999, y: 99999)) }; if i == 10 { win.setFrameOrigin(NSPoint(x: 200, y: 200)) } }
            }
            try await Task.sleep(nanoseconds: 1_000_000_000)
            out.lock.lock()
            let line = "t=\(i) frames=\(out.frames) distinct=\(out.seen.count) hist=\(out.hist.sorted { $0.key < $1.key }.map { "\($0.key):\($0.value)" }) counter=\(view.counter) stopped=\(out.stopped ?? "-")"
            out.frames = 0; out.hist = [:]; out.seen = []
            out.lock.unlock()
            print(line); fflush(stdout)
        }
        try await st.stopCapture()
        exit(0)
    } catch {
        print("ERROR: \(error)")
        exit(2)
    }
}
app.run()
```

`lv0-cover.swift`
```swift
// lv0-cover <seconds> <cover|fs> [delaySeconds]: covers the main display with an opaque window
// ("fs": native full-screen = its own Space), after an optional delay.
import AppKit
let args = Array(CommandLine.arguments.dropFirst())
let secs = args.count > 0 ? Int(args[0]) ?? 10 : 10
let mode = args.count > 1 ? args[1] : "cover"
let delay = args.count > 2 ? Int(args[2]) ?? 0 : 0
sleep(UInt32(delay))
let app = NSApplication.shared
app.setActivationPolicy(.regular)
// "box": an ordinary window that only covers the E3 window (200,200,640x320 + title), not the display.
let f = mode == "box" ? NSRect(x: 150, y: 150, width: 760, height: 460) : NSScreen.main!.frame
let w = NSWindow(contentRect: f, styleMask: mode == "fs" ? [.titled, .resizable] : [.borderless], backing: .buffered, defer: false)
w.backgroundColor = .systemBlue
w.level = mode == "fs" ? .normal : .floating
w.collectionBehavior = [.fullScreenPrimary]
w.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
if mode == "fs" { w.toggleFullScreen(nil) }
DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(secs)) { exit(0) }
app.run()
```

`lv0-draw.swift`
```swift
// lv0-draw <seconds>: same window/painter as lv0-e3b but NO capture (no TCC). Counts draw() calls
// per second and the AppKit occlusion state, to tell "app stopped drawing" from "SCStream stopped".
import AppKit
final class Painter: NSView {
    var counter = 0, draws = 0
    override func draw(_ r: NSRect) {
        draws += 1
        NSColor.black.setFill(); r.fill()
        ("\(counter)" as NSString).draw(at: NSPoint(x: 20, y: 60), withAttributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 120, weight: .bold), .foregroundColor: NSColor.white])
    }
}
let secs = Int(CommandLine.arguments.dropFirst().first ?? "18") ?? 18
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let win = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 640, height: 320), styleMask: [.titled, .miniaturizable], backing: .buffered, defer: false)
let view = Painter(frame: NSRect(x: 0, y: 0, width: 640, height: 320))
win.contentView = view
win.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { _ in view.counter += 1; view.needsDisplay = true }
var t = 0
Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { _ in
    t += 1
    print("t=\(t) draws=\(view.draws) counter=\(view.counter) visible=\(win.occlusionState.contains(.visible))")
    fflush(stdout)
    view.draws = 0
    if t >= secs { exit(0) }
}
app.run()
```

`lv0-winlist.swift`
```swift
// lv0-winlist [seconds]: once a second prints lock state, whether the E3 window is on screen,
// and the fraction of it covered by windows above it (grid sample). No TCC needed.
import CoreGraphics
import Foundation
func rect(_ w: [String: Any]) -> CGRect {
    guard let d = w[kCGWindowBounds as String] as? NSDictionary else { return .zero }
    return CGRect(dictionaryRepresentation: d) ?? .zero
}
let secs = Int(CommandLine.arguments.dropFirst().first ?? "1") ?? 1
for t in 1...secs {
    let locked = (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    var line = "w=\(t) locked=\(locked)"
    if let i = list.firstIndex(where: { ($0[kCGWindowOwnerName as String] as? String) == "lv0-e3b" && ($0[kCGWindowLayer as String] as? Int) == 0 }) {
        let me = rect(list[i])
        // The Dock and Window Server keep transparent full-screen windows: they are not occluders.
        let above = list[0..<i].filter {
            let o = $0[kCGWindowOwnerName as String] as? String ?? "?"
            return o != "Dock" && o != "Window Server" && (($0[kCGWindowAlpha as String] as? Double) ?? 1) > 0.9
        }
        var hit = 0
        for gx in 0..<20 { for gy in 0..<20 {
            let p = CGPoint(x: me.minX + me.width * (Double(gx) + 0.5) / 20, y: me.minY + me.height * (Double(gy) + 0.5) / 20)
            if above.contains(where: { rect($0).contains(p) }) { hit += 1 }
        } }
        let by = Set(above.filter { rect($0).intersects(me) }.map { $0[kCGWindowOwnerName as String] as? String ?? "?" })
        line += " onscreen=yes x=\(Int(me.minX)) y=\(Int(me.minY)) covered=\(hit * 100 / 400)% by=\(by.sorted())"
    } else {
        line += " onscreen=no"
    }
    print(line); fflush(stdout)
    if t < secs { sleep(1) }
}
```

`out/e3-baseline.txt`
```text
started; window id 20010 mode= freeze=false
t=1 frames=24 distinct=24 hist=["complete:24", "suspended:7"] counter=33 stopped=-
t=2 frames=31 distinct=31 hist=["complete:31"] counter=65 stopped=-
t=3 frames=31 distinct=31 hist=["complete:31"] counter=96 stopped=-
t=4 frames=30 distinct=30 hist=["complete:30"] counter=127 stopped=-
t=5 frames=30 distinct=30 hist=["complete:30"] counter=157 stopped=-
t=6 frames=29 distinct=29 hist=["complete:29"] counter=188 stopped=-
t=7 frames=31 distinct=31 hist=["complete:31"] counter=219 stopped=-
t=8 frames=31 distinct=31 hist=["complete:31"] counter=251 stopped=-
t=9 frames=31 distinct=31 hist=["complete:31"] counter=282 stopped=-
t=10 frames=30 distinct=30 hist=["complete:30"] counter=313 stopped=-
t=11 frames=31 distinct=31 hist=["complete:31"] counter=345 stopped=-
t=12 frames=30 distinct=30 hist=["complete:30"] counter=376 stopped=-
t=13 frames=30 distinct=30 hist=["complete:30"] counter=406 stopped=-
t=14 frames=30 distinct=30 hist=["complete:30"] counter=436 stopped=-
t=15 frames=31 distinct=31 hist=["complete:31"] counter=468 stopped=-
t=16 frames=31 distinct=31 hist=["complete:31"] counter=500 stopped=-
t=17 frames=31 distinct=31 hist=["complete:31"] counter=532 stopped=-
t=18 frames=31 distinct=31 hist=["complete:31"] counter=564 stopped=-
t=19 frames=30 distinct=30 hist=["complete:30"] counter=594 stopped=-
t=20 frames=31 distinct=31 hist=["complete:31"] counter=626 stopped=-
```

`out/e3-freeze.txt`
```text
started; window id 20020 mode=freeze freeze=true
t=1 frames=19 distinct=1 hist=["complete:19", "idle:5", "suspended:5"] counter=0 stopped=-
t=2 frames=9 distinct=1 hist=["complete:9", "idle:3"] counter=0 stopped=-
t=3 frames=11 distinct=2 hist=["complete:11"] counter=0 stopped=-
t=4 frames=11 distinct=1 hist=["complete:11"] counter=0 stopped=-
t=5 frames=11 distinct=1 hist=["complete:11"] counter=0 stopped=-
t=6 frames=10 distinct=1 hist=["complete:10"] counter=0 stopped=-
t=7 frames=11 distinct=1 hist=["complete:11"] counter=0 stopped=-
t=8 frames=11 distinct=1 hist=["complete:11"] counter=0 stopped=-
t=9 frames=11 distinct=1 hist=["complete:11"] counter=0 stopped=-
t=10 frames=10 distinct=1 hist=["complete:10"] counter=0 stopped=-
t=11 frames=10 distinct=1 hist=["complete:10"] counter=0 stopped=-
t=12 frames=10 distinct=1 hist=["complete:10"] counter=0 stopped=-
t=13 frames=10 distinct=1 hist=["complete:10"] counter=0 stopped=-
t=14 frames=10 distinct=1 hist=["complete:10"] counter=0 stopped=-
t=15 frames=10 distinct=1 hist=["complete:10"] counter=0 stopped=-
t=16 frames=11 distinct=1 hist=["complete:11"] counter=0 stopped=-
t=17 frames=11 distinct=1 hist=["complete:11"] counter=0 stopped=-
t=18 frames=12 distinct=1 hist=["complete:12"] counter=0 stopped=-
t=19 frames=11 distinct=1 hist=["complete:11"] counter=0 stopped=-
t=20 frames=11 distinct=1 hist=["complete:11"] counter=0 stopped=-
```

`out/e3-min.txt`
```text
started; window id 20032 mode=min freeze=false
t=1 frames=23 distinct=23 hist=["complete:23", "suspended:5"] counter=33 stopped=-
t=2 frames=31 distinct=30 hist=["complete:31"] counter=65 stopped=-
t=3 frames=30 distinct=29 hist=["complete:30", "idle:1"] counter=97 stopped=-
t=4 frames=30 distinct=29 hist=["complete:30"] counter=128 stopped=-
t=5 frames=1 distinct=1 hist=["complete:1", "suspended:1"] counter=142 stopped=-
t=6 frames=0 distinct=0 hist=[] counter=174 stopped=-
t=7 frames=0 distinct=0 hist=[] counter=206 stopped=-
t=8 frames=0 distinct=0 hist=[] counter=238 stopped=-
t=9 frames=0 distinct=0 hist=[] counter=270 stopped=-
t=10 frames=15 distinct=15 hist=["complete:15"] counter=286 stopped=-
t=11 frames=30 distinct=29 hist=["complete:30"] counter=317 stopped=-
t=12 frames=31 distinct=29 hist=["complete:31"] counter=349 stopped=-
t=13 frames=29 distinct=27 hist=["complete:29"] counter=379 stopped=-
t=14 frames=31 distinct=31 hist=["complete:31"] counter=411 stopped=-
t=15 frames=31 distinct=31 hist=["complete:31"] counter=442 stopped=-
```

`out/e3-move.txt`
```text
started; window id 20042 mode=move freeze=false
t=1 frames=24 distinct=24 hist=["complete:24", "suspended:5"] counter=33 stopped=-
t=2 frames=31 distinct=31 hist=["complete:31"] counter=65 stopped=-
t=3 frames=30 distinct=30 hist=["complete:30"] counter=95 stopped=-
t=4 frames=30 distinct=30 hist=["complete:30"] counter=126 stopped=-
t=5 frames=29 distinct=29 hist=["complete:29"] counter=156 stopped=-
t=6 frames=30 distinct=30 hist=["complete:30"] counter=187 stopped=-
t=7 frames=31 distinct=31 hist=["complete:31"] counter=219 stopped=-
t=8 frames=31 distinct=31 hist=["complete:31"] counter=250 stopped=-
t=9 frames=30 distinct=30 hist=["complete:30"] counter=282 stopped=-
t=10 frames=30 distinct=30 hist=["complete:30"] counter=312 stopped=-
t=11 frames=30 distinct=30 hist=["complete:30"] counter=343 stopped=-
t=12 frames=32 distinct=32 hist=["complete:32"] counter=375 stopped=-
t=13 frames=31 distinct=31 hist=["complete:31"] counter=407 stopped=-
t=14 frames=31 distinct=31 hist=["complete:31"] counter=439 stopped=-
t=15 frames=3 distinct=3 hist=["complete:3"] counter=470 stopped=-
```

`out/e3-offscreen.txt`
```text
started; window id 20051 mode=offscreen freeze=false
t=1 frames=25 distinct=25 hist=["complete:25", "suspended:6"] counter=34 stopped=-
t=2 frames=29 distinct=29 hist=["complete:29"] counter=65 stopped=-
t=3 frames=2 distinct=2 hist=["complete:2"] counter=96 stopped=-
t=4 frames=2 distinct=2 hist=["complete:2"] counter=127 stopped=-
t=5 frames=1 distinct=1 hist=["complete:1"] counter=157 stopped=-
t=6 frames=4 distinct=4 hist=["complete:4"] counter=188 stopped=-
t=7 frames=5 distinct=5 hist=["complete:5"] counter=218 stopped=-
t=8 frames=8 distinct=8 hist=["complete:8"] counter=249 stopped=-
t=9 frames=8 distinct=8 hist=["complete:8"] counter=281 stopped=-
t=10 frames=7 distinct=7 hist=["complete:7"] counter=312 stopped=-
t=11 frames=5 distinct=5 hist=["complete:5"] counter=344 stopped=-
t=12 frames=3 distinct=3 hist=["complete:3"] counter=376 stopped=-
t=13 frames=6 distinct=6 hist=["complete:6"] counter=408 stopped=-
t=14 frames=8 distinct=8 hist=["complete:8"] counter=440 stopped=-
t=15 frames=12 distinct=12 hist=["complete:12"] counter=471 stopped=-
```

`out/e3-cover.txt`
```text
started; window id 20060 mode= freeze=false
t=1 frames=25 distinct=25 hist=["complete:25", "suspended:5"] counter=33 stopped=-
t=2 frames=29 distinct=28 hist=["complete:29"] counter=63 stopped=-
t=3 frames=26 distinct=26 hist=["complete:26"] counter=94 stopped=-
t=4 frames=1 distinct=1 hist=["complete:1"] counter=124 stopped=-
t=5 frames=0 distinct=0 hist=[] counter=156 stopped=-
t=6 frames=0 distinct=0 hist=[] counter=187 stopped=-
t=7 frames=0 distinct=0 hist=[] counter=217 stopped=-
t=8 frames=0 distinct=0 hist=[] counter=248 stopped=-
t=9 frames=9 distinct=9 hist=["complete:9"] counter=279 stopped=-
t=10 frames=17 distinct=17 hist=["complete:17"] counter=311 stopped=-
t=11 frames=0 distinct=0 hist=[] counter=342 stopped=-
t=12 frames=0 distinct=0 hist=[] counter=374 stopped=-
t=13 frames=0 distinct=0 hist=[] counter=405 stopped=-
t=14 frames=7 distinct=7 hist=["complete:7"] counter=437 stopped=-
t=15 frames=31 distinct=31 hist=["complete:31"] counter=468 stopped=-
t=16 frames=15 distinct=15 hist=["complete:15"] counter=499 stopped=-
t=17 frames=8 distinct=8 hist=["complete:8"] counter=531 stopped=-
t=18 frames=30 distinct=30 hist=["complete:30"] counter=562 stopped=-
t=19 frames=31 distinct=31 hist=["complete:31"] counter=593 stopped=-
t=20 frames=31 distinct=31 hist=["complete:31"] counter=624 stopped=-
t=21 frames=31 distinct=31 hist=["complete:31"] counter=656 stopped=-
t=22 frames=30 distinct=30 hist=["complete:30"] counter=687 stopped=-
t=23 frames=31 distinct=31 hist=["complete:31"] counter=719 stopped=-
t=24 frames=30 distinct=30 hist=["complete:30"] counter=749 stopped=-
t=25 frames=31 distinct=31 hist=["complete:31"] counter=780 stopped=-
t=26 frames=31 distinct=31 hist=["complete:31"] counter=812 stopped=-
t=27 frames=31 distinct=31 hist=["complete:31"] counter=844 stopped=-
t=28 frames=30 distinct=30 hist=["complete:30"] counter=875 stopped=-
t=29 frames=31 distinct=31 hist=["complete:31"] counter=906 stopped=-
t=30 frames=30 distinct=30 hist=["complete:30"] counter=936 stopped=-
```

`out/e3-cover-win.txt`
```text
w=1 locked=false onscreen=no
w=2 locked=false onscreen=no
w=3 locked=false onscreen=yes x=-475 y=436 covered=0% by=[]
w=4 locked=false onscreen=yes x=-643 y=436 covered=0% by=[]
w=5 locked=false onscreen=no
w=6 locked=false onscreen=no
w=7 locked=false onscreen=no
w=8 locked=false onscreen=no
w=9 locked=false onscreen=no
w=10 locked=false onscreen=no
w=11 locked=false onscreen=no
w=12 locked=false onscreen=yes x=-162 y=436 covered=100% by=["lv0-cover"]
w=13 locked=false onscreen=yes x=206 y=436 covered=100% by=["lv0-cover"]
w=14 locked=false onscreen=yes x=206 y=436 covered=100% by=["lv0-cover"]
w=15 locked=false onscreen=yes x=206 y=436 covered=100% by=["lv0-cover"]
w=16 locked=false onscreen=yes x=206 y=436 covered=100% by=["lv0-cover"]
w=17 locked=false onscreen=yes x=206 y=436 covered=100% by=["lv0-cover"]
w=18 locked=false onscreen=yes x=-554 y=436 covered=100% by=["lv0-cover"]
w=19 locked=false onscreen=yes x=206 y=436 covered=100% by=["lv0-cover"]
w=20 locked=false onscreen=yes x=206 y=436 covered=100% by=["lv0-cover"]
w=21 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=22 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=23 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=24 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=25 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=26 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=27 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=28 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=29 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=30 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
```

`out/e3-box.txt`
```text
started; window id 20081 mode= freeze=false
t=1 frames=25 distinct=25 hist=["complete:25", "suspended:6"] counter=34 stopped=-
t=2 frames=31 distinct=31 hist=["complete:31"] counter=65 stopped=-
t=3 frames=31 distinct=27 hist=["complete:31"] counter=97 stopped=-
t=4 frames=9 distinct=9 hist=["complete:9"] counter=129 stopped=-
t=5 frames=2 distinct=2 hist=["complete:2"] counter=159 stopped=-
t=6 frames=0 distinct=0 hist=[] counter=189 stopped=-
t=7 frames=0 distinct=0 hist=[] counter=221 stopped=-
t=8 frames=0 distinct=0 hist=[] counter=253 stopped=-
t=9 frames=13 distinct=13 hist=["complete:13"] counter=283 stopped=-
t=10 frames=13 distinct=13 hist=["complete:13"] counter=315 stopped=-
t=11 frames=17 distinct=17 hist=["complete:17"] counter=347 stopped=-
t=12 frames=31 distinct=31 hist=["complete:31"] counter=378 stopped=-
t=13 frames=11 distinct=11 hist=["complete:11"] counter=410 stopped=-
t=14 frames=0 distinct=0 hist=[] counter=440 stopped=-
t=15 frames=0 distinct=0 hist=[] counter=472 stopped=-
t=16 frames=0 distinct=0 hist=[] counter=503 stopped=-
t=17 frames=10 distinct=10 hist=["complete:10"] counter=534 stopped=-
t=18 frames=3 distinct=3 hist=["complete:3"] counter=566 stopped=-
t=19 frames=1 distinct=1 hist=["complete:1"] counter=597 stopped=-
t=20 frames=0 distinct=0 hist=[] counter=628 stopped=-
t=21 frames=0 distinct=0 hist=[] counter=660 stopped=-
t=22 frames=0 distinct=0 hist=[] counter=691 stopped=-
t=23 frames=0 distinct=0 hist=[] counter=722 stopped=-
t=24 frames=0 distinct=0 hist=[] counter=754 stopped=-
t=25 frames=2 distinct=2 hist=["complete:2"] counter=786 stopped=-
t=26 frames=6 distinct=6 hist=["complete:6"] counter=817 stopped=-
t=27 frames=6 distinct=6 hist=["complete:6"] counter=849 stopped=-
t=28 frames=4 distinct=4 hist=["complete:4"] counter=879 stopped=-
t=29 frames=11 distinct=11 hist=["complete:11"] counter=910 stopped=-
t=30 frames=7 distinct=7 hist=["complete:7"] counter=941 stopped=-
```

`out/e3-box-win.txt`
```text
w=1 locked=false onscreen=no
w=2 locked=false onscreen=no
w=3 locked=false onscreen=yes x=-391 y=436 covered=0% by=[]
w=4 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=5 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=6 locked=false onscreen=yes x=-1367 y=436 covered=0% by=[]
w=7 locked=false onscreen=no
w=8 locked=false onscreen=no
w=9 locked=false onscreen=no
w=10 locked=false onscreen=no
w=11 locked=false onscreen=no
w=12 locked=false onscreen=yes x=-94 y=436 covered=100% by=["lv0-cover"]
w=13 locked=false onscreen=yes x=206 y=436 covered=100% by=["lv0-cover"]
w=14 locked=false onscreen=yes x=-904 y=436 covered=100% by=["lv0-cover"]
w=15 locked=false onscreen=no
w=16 locked=false onscreen=no
w=17 locked=false onscreen=no
w=18 locked=false onscreen=no
w=19 locked=false onscreen=no
w=20 locked=false onscreen=no
w=21 locked=false onscreen=no
w=22 locked=false onscreen=no
w=23 locked=false onscreen=no
w=24 locked=false onscreen=no
w=25 locked=false onscreen=no
w=26 locked=false onscreen=no
w=27 locked=false onscreen=no
w=28 locked=false onscreen=no
w=29 locked=false onscreen=no
w=30 locked=false onscreen=no
```

`out/e3-fs.txt`
```text
started; window id 20102 mode= freeze=false
t=1 frames=26 distinct=26 hist=["complete:26", "suspended:4"] counter=33 stopped=-
t=2 frames=30 distinct=30 hist=["complete:30"] counter=64 stopped=-
t=3 frames=9 distinct=9 hist=["complete:9"] counter=95 stopped=-
t=4 frames=2 distinct=2 hist=["complete:2"] counter=126 stopped=-
t=5 frames=0 distinct=0 hist=[] counter=156 stopped=-
t=6 frames=0 distinct=0 hist=[] counter=186 stopped=-
t=7 frames=0 distinct=0 hist=[] counter=217 stopped=-
t=8 frames=0 distinct=0 hist=[] counter=247 stopped=-
t=9 frames=6 distinct=6 hist=["complete:6"] counter=278 stopped=-
t=10 frames=32 distinct=31 hist=["complete:32"] counter=310 stopped=-
t=11 frames=21 distinct=21 hist=["complete:21"] counter=341 stopped=-
t=12 frames=1 distinct=1 hist=["complete:1"] counter=373 stopped=-
t=13 frames=0 distinct=0 hist=[] counter=404 stopped=-
t=14 frames=0 distinct=0 hist=[] counter=436 stopped=-
t=15 frames=0 distinct=0 hist=[] counter=467 stopped=-
t=16 frames=0 distinct=0 hist=[] counter=498 stopped=-
t=17 frames=2 distinct=2 hist=["complete:2"] counter=530 stopped=-
t=18 frames=0 distinct=0 hist=[] counter=561 stopped=-
t=19 frames=0 distinct=0 hist=[] counter=591 stopped=-
t=20 frames=2 distinct=2 hist=["complete:2"] counter=622 stopped=-
t=21 frames=1 distinct=1 hist=["complete:1"] counter=653 stopped=-
t=22 frames=0 distinct=0 hist=[] counter=684 stopped=-
t=23 frames=0 distinct=0 hist=[] counter=714 stopped=-
t=24 frames=0 distinct=0 hist=[] counter=745 stopped=-
t=25 frames=2 distinct=2 hist=["complete:2"] counter=775 stopped=-
t=26 frames=1 distinct=1 hist=["complete:1"] counter=807 stopped=-
t=27 frames=0 distinct=0 hist=[] counter=839 stopped=-
t=28 frames=0 distinct=0 hist=[] counter=871 stopped=-
t=29 frames=0 distinct=0 hist=[] counter=901 stopped=-
t=30 frames=0 distinct=0 hist=[] counter=932 stopped=-
```

`out/e3-fs-win.txt`
```text
w=1 locked=false onscreen=no
w=2 locked=false onscreen=no
w=3 locked=false onscreen=yes x=71 y=436 covered=0% by=[]
w=4 locked=false onscreen=yes x=206 y=436 covered=0% by=[]
w=5 locked=false onscreen=yes x=-1369 y=436 covered=0% by=[]
w=6 locked=false onscreen=no
w=7 locked=false onscreen=no
w=8 locked=false onscreen=no
w=9 locked=false onscreen=no
w=10 locked=false onscreen=no
w=11 locked=false onscreen=no
w=12 locked=false onscreen=no
w=13 locked=false onscreen=yes x=-1539 y=436 covered=0% by=[]
w=14 locked=false onscreen=no
w=15 locked=false onscreen=no
w=16 locked=false onscreen=no
w=17 locked=false onscreen=no
w=18 locked=false onscreen=no
w=19 locked=false onscreen=no
w=20 locked=false onscreen=no
w=21 locked=false onscreen=no
w=22 locked=false onscreen=no
w=23 locked=false onscreen=no
w=24 locked=false onscreen=no
w=25 locked=false onscreen=no
w=26 locked=false onscreen=no
w=27 locked=false onscreen=no
w=28 locked=false onscreen=no
w=29 locked=false onscreen=no
w=30 locked=false onscreen=no
```

`out/e3-draw-box.txt`
```text
t=1 draws=30 counter=30 visible=true
t=2 draws=30 counter=60 visible=true
t=3 draws=30 counter=90 visible=true
t=4 draws=30 counter=120 visible=true
t=5 draws=30 counter=150 visible=true
t=6 draws=30 counter=180 visible=false
t=7 draws=30 counter=210 visible=false
t=8 draws=30 counter=240 visible=false
t=9 draws=30 counter=270 visible=false
t=10 draws=30 counter=300 visible=false
t=11 draws=30 counter=330 visible=false
t=12 draws=30 counter=360 visible=false
t=13 draws=30 counter=390 visible=false
t=14 draws=30 counter=420 visible=false
t=15 draws=30 counter=450 visible=false
t=16 draws=30 counter=480 visible=false
t=17 draws=30 counter=510 visible=false
t=18 draws=30 counter=540 visible=false
t=19 draws=30 counter=570 visible=false
t=20 draws=30 counter=600 visible=false
```

### E9 results (04/12)

*— claude-opus-5-5, 2026-12-04*

**Verdict: LV1 stack = (b), the helper's own VideoToolbox NALs into a pion
(Go) sender, by the plan's decision rule (`docs/feat/live-lv0.md` Design 9).**
libwebrtc (a) loses on p95 latency and on recovery, also against a pion
sender that has the same kind of congestion control and pacer (b2). Its
framework fits the size gate. Arm (c), the native receiver, passes its own
rule on the proxy metrics. It is still not recommended for LV1, because it is
a second media plane that only a native app can receive. The owner decides
(c). Every number below is from a **synthetic SCStream-like source on
loopback**, not a real window and not a real network. The real-window run,
the lock run and glass-to-glass are owner-pending (checklist below).

#### How it was measured

- **Source, the same for every arm.** `SCStream` could not be used. The new
  prototype binary `bin/e9` is its own TCC subject and got
  `SCStreamErrorDomain -3801` (one probe through `disclaim-run`, output in
  `probe.ts`). Per the two-strike rule, each arm is fed by a synthetic source
  instead: 1920×1080 `420v` IOSurface buffers at a strict 30 fps, holding E1's
  text page scrolled 4 px per frame plus a moving block. A 64-block luma
  barcode at the top left carries the capture wall-clock ms and a frame
  counter. Like SCStream on a minimised window (E3), the source delivers
  **nothing** while its target window (`E9-TARGET`, a real AppKit window of
  the sender) is minimised. The source gates on the window's
  `did(De)miniaturize` notifications. WindowServer's on-screen flag could not
  be used, because **this Mac was locked during every run**: while locked,
  WindowServer reports every window off screen (`LOCKED yes … onscreen=false`
  in every sender log). The real-SCStream code path (`--real <title>`) is
  built, but no TCC grant was available to run it.
- **The page wraps every 9 s,** a hard scene cut (the whole frame changes).
  Keyframes come every 10 s and on request. Encoder: E1b's settings
  (hardware, `EnableLowLatencyRateControl`, `RealTime`, no reordering),
  Constrained Baseline, target 6 Mbit/s.
- **Arms** (one Swift binary `bin/e9 <a|b|c>`, the same front end):
  - (a) libwebrtc M158 in-process: a custom `RTCVideoEncoderFactory` around
    that VT session, frames entered as `RTCCVPixelBuffer`, no copy.
    `videoSource(forScreenCast:)`, maintain-resolution. The answer's fmtp is
    munged to `x-google-start/min/max-bitrate=6000/3000/6000`.
  - (a2) (a) plus `RTCInitFieldTrialDictionary(WebRTC-ForcePlayoutDelay/min_ms:0,max_ms:0/)`.
  - (b) the same NALs, length-prefixed over a Unix socket, into
    `bin/e9b-send` (pion/webrtc v4.1.6, `TrackLocalStaticSample`, default
    interceptors: NACK, RTCP reports, TWCC). A PLI or FIR goes back over the
    socket and forces a VT keyframe. **No congestion control, no pacer.**
  - (b2) (b) plus pion's GCC (`interceptor/pkg/gcc`, its leaky-bucket pacer,
    target bitrate sent to VT) and the `playout-delay` header extension
    (min 0, max 0) on every packet.
  - (c) our own UDP packets (≤ 1200 B) with XOR FEC (1 parity per 4) into a
    native receiver `bin/e9c-recv`: `VTDecompressionSession`, frame
    reassembly, a keyframe request on an unrecoverable frame. (c0) is the
    same without FEC. The receiver is a **macOS stand-in for the iOS app**:
    the same VT API, but no iPhone, no signing.
- **Receiver for (a)/(b):** headless Chrome 158.0.8127.108, receive-only
  `<video>`. Every presented frame (`requestVideoFrameCallback`) reads the
  barcode back. *capture→receive* = `metadata.receiveTime` (last packet) −
  capture. *capture→display* = the rVFC callback − capture.
  `expectedDisplayTime` is not used: with playout-delay 0 it came out earlier
  than the receive time. The earlier (a)/(b) runs were recomputed with
  `redisp.ts`, keeping the old values as `*_expected`. Native (c) receiver:
  frame complete and decoded. The clocks are the same Mac's wall clock: the
  page's measured skew is ≤ 3 ms.
- **Path and loss:** every arm goes through the same UDP proxy, `bin/e9-proxy`
  on `127.0.0.1:8791`. The SDP candidates are rewritten to it. The macOS
  firewall dropped UDP to the unsigned proxy on the LAN address, so loopback
  is used. The 2 % loss is injected in the proxy (sender → receiver media
  packets only, not RTCP/STUN/DTLS, seeded) for 10 s, the plan's allowed
  approximation (`live-lv0.md:55`). Measured drop: 2.2–2.5 % in all 18 bursts.
- **Timeline of each run (95 s):** clean window 15–50 s; loss 50–60 s;
  minimise at 78 s; restore at 84 s. **3 runs per configuration**, interleaved
  a, b, c, c0 × 3, then a2, b2 × 3. Table cells are the **median (min–max)**
  of the 3 runs. CPU is Δ cputime / Δ wall over the clean window, summed over
  the sender processes (for (b): Swift and Go).
- **Controls (§9):** the clean window is the no-loss control for each burst.
  b → b2 isolates the pacer. c → c0 isolates FEC. Timestamp order holds:
  capture→sent ≥ capture→encoded in every arm. The barcode had 0 misreads in
  18 runs.

#### Results (median of 3 runs, min–max)

| metric | (a) libwebrtc | (a2) + playout-delay trial | (b) pion, no CC | (b2) pion + GCC/pacer + playout-delay 0 | (c) native + XOR FEC | (c0) native, no FEC |
|---|---|---|---|---|---|---|
| capture→encoded p95 (ms) | 8.2 (8.1–9.3) | 9.0 (8.1–9.5) | 7.8 (7.5–8.1) | 7.6 (7.5–7.8) | 7.6 (7.5–8.1) | 7.5 (7.4–7.6) |
| **capture→receive p50 / p95 (ms)** | 8.9 / **174.5** (141–176) | 9.6 / 176.2 (175–183) | 7.3 / **9.6** (8.9–9.8) | 10.1 / 86.4 (64–157) | 8.1 / 10.2 (10.0–10.9) | 7.4 / 9.3 (9.2–10.0) |
| capture→receive max (ms) | 1579 | 1578 | 38 (30–860) | 1425 | 43 | 43 |
| capture→display p50 / p95 (ms) | 252 / 435 | 317 / 417 | 40 / 66 | **24** / 88 | **9.3 / 12.1** | 8.2 / 10.7 |
| source frames encoded in the clean window | 69 % (664–821 of ~1050) | 67–82 % | 100 % | 100 % | 100 % | 100 % |
| frames presented (Chrome) / decoded (native) | 92.7 % | 93.2 % | 97.3 % | 81.7 % | 100 % | 100 % |
| receive pacing \|Δt − 33.3\| p95, consecutive frames (ms) | 86.2 | 84.7 | 3.7 | 26.9 | 4.8 | 2.6 |
| encoded bitrate (kbit/s) | 3639 (GCC) | 3637 (GCC) | 4337 | 4336 | 4351 | 4366 |
| sender CPU (% of one core) | 4.9 (4.8–5.5) | 7.1 (4.4–7.6) | 4.1 (3.9–4.6), Swift + Go | 5.3 (4.9–7.9) | 5.2 (4.5–5.4) | 3.9 (3.8–5.5) |
| sender RSS max (MB) | 118 | 115 | 107 (Swift + Go) | 110 | 78 | 79 |
| 2 % burst: frames received | 93 % | 93 % | 93 % | 64 % | 97 % | **18 %** |
| 2 % burst: gaps > 100 ms / longest | 15 / 1100 ms | 16 / 1227 ms | **3 / 166 ms** | 16 / 1035 ms | 7 / 247 ms | (frames lost, see note) |
| 2 % burst: NACK / PLI (Chrome) | 186 / 0 | 192 / 0 | 117 / 0 | 166 / 2 | — | — |
| **recovery after the burst (ms)** | **9261** (9198–9700) | 5328 (598–9150) | **953** (948–1528) | 1506 (11–5489) | **13** (0.4–18) | 1233 (1204–2135) |
| hide: call → watchdog «hidden» (ms) | 851 | 851 | 851 | 850 | 851 | 851 |
| hide: call → «window hidden» on the page (ms) | 858 | 856 | 876 | 877 | — | — |
| resume: call → first frame received (ms) | **1533** (1198–1605) | 1617 | 607 (588–607) | 594 | 594 | 593 |
| resume: call → first frame displayed (ms) | 1538 | 1628 | 614 | 600 | 600 | 598 |

How to read the rows:

- **Recovery** is the time from the burst's end until a whole second of
  frames again has capture→receive ≤ the clean p95 + 10 ms and no gap
  > 70 ms. (a) never settles, because its clean baseline is itself unsettled
  (the 9 s spikes, below).
- **(c0) cannot recover inside the burst.** Without retransmission or FEC,
  a 1080p keyframe of about 900 packets almost never arrives whole at 2 %
  loss (0.98^900 ≈ 0). So (c0) asked for a keyframe 17 times and got 18 % of
  the frames.
- **Hide and resume.** Of the 851 ms from the hide call to the watchdog,
  ~585 ms is the minimise animation and 250 ms is the watchdog's threshold.
  Of the ~600 ms from the restore call to the first frame, 541–550 ms is the
  restore animation. The transport's own share is **~40 ms for (b)/(c)** and
  **~1 s for (a)**.

#### Why (a) loses: evidence, and what it is not

Per-second view of run `a-1` (`series.ts a-1`, abridged):

```
t=17 n=30 recvMax=95   kbit=4112  cc=[4149]
t=18 n=5  recvMax=1134 kbit=8250  cc=[2966]    <- the page wraps: a scene cut
t=27 n=6  recvMax=1555 kbit=10055 cc=[2867]    <- the next wrap, 9 s later
t=36 n=6  recvMax=1343 kbit=8579  cc=[2867]
t=45 n=14 recvMax=616  kbit=5568  cc=[2966]
```

- **Frame sizes the encoder cannot keep in budget.** Keyframes on this
  content are **133–865 KB**. The forced keyframe at resume in `a2-1` was
  765 KB, about 1 s of a 6 Mbit/s link. Scene cuts reach ~75 KB. These are
  the `F … <bytes> 1` lines of `out/*-sender.log`: 803 KB first keyframe,
  then 133–865 KB in every arm.
- **A pacer turns them into seconds of queue.** In (a), GCC drops to its
  floor (~2.9 Mbit/s) and libwebrtc's pacer holds the burst: capture→receive
  reaches 1.1–1.9 s. Its frame dropper then skips 18–37 % of the source
  frames, and Chrome's jitter buffer stays inflated: 217–308 ms per frame
  against 14–15 ms for (b)/(b2), from `jitterBufferDelay/EmittedCount`.
- **The same happens to pion as soon as it gets a pacer.** (b2) has
  capture→receive max 1.4 s, p95 86 ms, and 64 % of the frames in the burst.
  So the tail comes from **an IDR or scene-cut size × any pacer**, not from
  libwebrtc's code. (b) has no pacer and pushes the bursts at loopback speed;
  on a real Wi-Fi link that burst becomes delay or loss.
- **Two fixes tried, neither worked:**
  - (a2) `WebRTC-ForcePlayoutDelay` changed nothing measurable. It is
    evidently not a sender-side switch, and the ObjC SDK exposes no
    per-frame playout delay (`RTCEncodedImage.h` has no such field).
    `playout-delay` from pion works: (b2) display p50 is 24 ms against 40 ms
    for (b).
  - A frame cap through VT `DataRateLimits` ([150 KB, 0.2 s]) was
    **accepted (`status=0`) and not honoured** for keyframes in low-latency
    mode: 748 KB and 543 KB keyframes in the `a3` smoke run. Stopped there
    (two-strike: encoder tuning is LV1 work and hits both stacks the same).
- **What this is not.** It is not a comparison on a real network. Loopback
  has no bandwidth limit, so the unpaced (b) is flattered. **The tie-breaker
  that does not depend on that:** with a pacer on both sides, (b2) still
  beats (a) on p95 (86 vs 175 ms), on display (24 vs 252 ms p50), on resume
  (0.59 vs 1.53 s) and on recovery (1.5 vs 9.3 s).

#### Sizes (stripped binaries; framework = the macOS slice of the prebuilt)

| item | arm64 | x86_64 | notes |
|---|---|---|---|
| `WebRTC.framework` (stasel M158, macOS slice) | **12.68 MB** | **16.62 MB** | fat 29.3 MB; iOS arm64 slice 12.47 MB; zip of all slices 46.2 MB. **≤ 40 MB per arch: PASS** |
| pion sender `e9b-send` (v4.1.6 + GCC, `-ldflags=-s`) | **8.90 MB** | **9.25 MB** | a second signed executable in the release asset |
| Swift sender with / without arm (a) linked | 254 KB / 217 KB | — | (a) links the framework dynamically |
| native receiver `e9c-recv` | 111 KB | — | iOS equivalent not built |

#### Decision rule (`live-lv0.md` Design 9, Design 10)

| condition | measured | result |
|---|---|---|
| (a) ≤ (b) on p95 latency | 174.5 vs 9.6 ms (vs (b2) 86.4) | **FAIL** |
| (a) ≤ (b) on recovery | 9261 vs 953 ms (vs (b2) 1506) | **FAIL** |
| framework ≤ 40 MB per arch | 12.7 / 16.6 MB | PASS |
| ⇒ stack | | **(b) pion** |
| (b) keeps the latch/lock/Stop in one process? | yes. The helper keeps the grant, SCStream, the encoder, the watchdog and the latch. The sidecar only ever receives encoded NALs, so stopping the frames stops the stream. | no penalty |
| (c): ≥ 30 % better p95 glass-to-glass than the better of (a)/(b), and recovery no worse | glass-to-glass **owner-pending**. Proxy: capture→display p95 12.1 vs (b) 65.5 ms (−82 %); recovery 13 vs 953 ms | passes **on the proxy only** → **owner decides** |

Recommendation on (c): **not in LV1.** It would be a second media plane beside
the WebRTC one the owner chose (Q1). It has no ICE/TURN/DTLS and no
congestion control. It reaches only a native app: no browser, no LG page, no
Cast receiver. Most of its display advantage is Chrome's jitter buffer, and
`playout-delay` 0 already removes part of that (b2: 24 ms p50). FEC is the
real lesson: (c) recovered in 13 ms, against 1.2 s for (c0). **LV1 should
enable pion's FlexFEC interceptor beside NACK** for the internet paths.

#### What LV1 must build (stack (b); premise A; flag OFF by default; no changelog fragment)

1. **Helper `native/desktop-mac/Sources/TentacleDesktop/Stream.swift`
   (new).** An `SCStream` on `SCContentFilter(desktopIndependentWindow:)` of
   the leased window only (premise A: never a display filter), at `420v`,
   ≤ 1440p, 30 fps. The VT session with E1b's settings and Constrained
   Baseline. Frames go out at a constant rate, repeating the last one on
   `idle` (the LG rule). The **frame-arrival watchdog**: no frame for 250 ms
   **and** (window not on screen per `CGWindowListCopyWindowInfo`, **or**
   `CGSSessionScreenIsLocked`), **or** a `suspended`/`stopped` frame status →
   `hidden{reason}`; the first frame after that → `visible`, with a forced
   IDR. The prototype logic is in `.tentacle/tmp/live-e9/src/Front.swift`,
   `Pipeline.checkHidden`. Keep it a pure, testable decision function
   (§7 "logic in pure modules").
2. **Keyframe size is the #1 latency item:**
   - no periodic keyframes, only on PLI and on resume;
   - bound the IDR by other means than `DataRateLimits`, which is ignored:
     candidates are a QP floor for IDRs, a lower resolution for the resume
     IDR, or slices. Each must be measured;
   - an LV1 acceptance test: "IDR ≤ 200 ms of link budget".
3. **Media sidecar `native/media-sidecar/` (Go, pion v4).** It is spawned by
   the helper over an inherited socketpair (no filesystem socket) and dies
   with it:
   - the H.264 track;
   - NACK, **FlexFEC**, TWCC + GCC with the pacer; GCC's target goes to VT;
   - the `playout-delay` extension (min 0, max 0);
   - PLI/FIR → a keyframe request to the helper.
   
   It never captures and never sees pixels. Costs:
   - +8.9 MB (arm64) / +9.3 MB (x86_64) in the release asset;
   - Go in the build and CI;
   - signing with the helper's Team ID;
   - one more process to reap.

   Start from `.tentacle/tmp/live-e9/gob/main.go`.
4. **Helper protocol (`Protocol.swift`) and TS wire (`packages/tools/src/desktop-wire.ts`).**
   - Requests `stream/start{token, offer…}` / `stream/stop`.
   - The answer carries the local SDP.
   - New unsolicited events `hidden{reason}` / `visible` / `stopped`, next to
     today's `DesktopEvent` (`Protocol.swift:192-206`, `parseDesktopEvent`
     `desktop-wire.ts:439`).
   - The latch (`Control.swift`) stops the stream on lease expiry and on
     Stop. Lock and hide are `hidden` and resume by themselves (premise A).
5. **Flag:** a `desktop.liveVideo` boolean in the `desktop` config object
   (`packages/config/src/schema.ts:706`), **default off**, file-only. No
   `changelog.d/` fragment until the owner has tested it.
6. **Tests:**
   - a Swift unit test of the watchdog decision (every reason, and the "static
     window, still on screen" case that must NOT be `hidden`);
   - a Go test of the sidecar against a fake front (framing, keyframe
     request, bitrate back-channel);
   - TS wire tests with a fake peer.
   
   LV2 (signalling over Noise, the person grant) is unchanged by this result.

#### Owner-pending (needs a person, the Screen Recording toggle or hardware)

Checklist: `.tentacle/tmp/live-e9/owner-checklist.html` (Italian; it stores
the typed numbers and has a copy button).

1. Grant Screen Recording to `.tentacle/tmp/live-e9/bin/e9` and run
   `probe.ts`.
2. The real-window runs `run.ts a|b|c 1 --real "E9 CLOCK"` on `clock.html`,
   with a manual minimise and restore. They give real SCStream latency,
   pacing and **hide→resume** times. The sender logs WindowServer on-screen
   transitions as the reference point.
3. Optional: a covered window instead of a minimised one. This is E3's open
   question.
4. **Lock** with ctrl-cmd-Q, then unlock.
5. **Glass-to-glass photos** for (a) and (b), 3 each.
6. **Not prepared:** (c) on the iPhone. It needs a signed Xcode project, and
   it is only worth building if the owner wants (c).

Also not measured here: real Wi-Fi or internet loss and bandwidth (E6), and
the LG/Cast receivers.

#### Artefacts (gitignored, `.tentacle/tmp/live-e9/`)

- **Sources:** `src/{Front,ArmA,ArmB,ArmC,main}.swift`,
  `src/recvc/main.swift`, `gob/main.go` (+ `go.mod`/`go.sum`),
  `goproxy/main.go`, `receiver.html`, `clock.html`.
- **Drivers:** `run.ts` (broker, proxy, timeline, analysis), `matrix.ts`,
  `summarize.ts`, `series.ts`, `redisp.ts`, `build.ts` (the exact build
  commands), `probe.ts`.
- **Raw logs:** `out/<cfg>-<run>-{sender,go,recv,proxy,ps}.log`, `-page.jsonl`
  (every presented frame and the getStats samples), `-events.jsonl`, and the
  summary `out/<cfg>-<run>.json`. Matrix logs: `out/matrix.log`,
  `out/matrix2.log`.
- **Downloads:**
  - `https://github.com/stasel/WebRTC/releases/download/158.0.0/WebRTC-M158.xcframework.zip`,
    sha256 `dd26ba28fb9c8dbc82f4be3085e8d112a4e2a4e654e1786a9977a748c24c4912`.
    This equals the digest GitHub publishes for the asset.
  - pion modules through `proxy.golang.org`, pinned by `go.sum` (h1 =
    SHA-256 dirhash):

    | module | h1 |
    |---|---|
    | `pion/webrtc/v4 v4.1.6` | `srHH2HwvCGwPba25EYJgUzgLqCQoXl1VCUnrGQMSzUw=` |
    | `pion/interceptor v0.1.41` | `NpvX3HgWIukTf2yTBVjVGFXtpSpWgXjqz7IIpu7NsOw=` |
    | `pion/rtp v1.8.23` | `kxX3bN4nM97DPrVBGq5I/Xcl332HnTHeP1Swx3/MCnU=` |
    | `pion/rtcp v1.2.15` | `LZQi2JbdipLOj4eBjK4wlVoQWfrZbh3Q6eHtWtJBZBo=` |
    | `pion/srtp/v3 v3.0.8` | `RjRrjcIeQsilPzxvdaElN0CpuQZdMvcl9VZ5UY9suUM=` |
    | `pion/dtls/v3 v3.0.7` | `bItXtTYYhZwkPFk4t1n3Kkf5TDrfj6+4wG+CZR8uI9Q=` |
    | `pion/ice/v4 v4.0.10` | `P59w1iauC/wPk9PdY8Vjl4fOFL5B+USq1+xbDcN6gT4=` |

  - Disclosure: a first `go get …@latest` (v4.2.29 needs Go ≥ 1.24) made the
    Go command fetch the go1.26.11 toolchain into the module cache. That
    attempt was dropped, and everything here builds with the local Go 1.23.12.
- **Rebuild note:** `bin/e9` was rebuilt twice after the base matrix: to add
  `--pd` and the real-mode WindowServer log, then `--cap`. The synthetic code
  path used by a/b/c/c0 did not change. The owner must grant the **current**
  `bin/e9` and must not rebuild it afterwards.
