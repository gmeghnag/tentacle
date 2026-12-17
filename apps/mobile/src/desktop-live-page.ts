/**
 * The live view's receiver page (docs/feat/live-lv1d.md), pure strings: the
 * inline HTML a WebView loads, and the validator for what the page posts back.
 *
 * The page is an UNTRUSTED renderer: it holds no lease id, session id or token.
 * It builds a receive-only H.264 offer, shows the stream, and reports. Only the
 * app calls the RPC; nothing the page says creates authority.
 */
import { DESKTOP_LIVE_SDP_MAX, type DesktopLiveReport } from "@tentacle/protocol";

/** How long the page waits for ICE gathering before it offers what it has. */
export const LIVE_GATHER_MS = 2_000;
/**
 * The gather bound WITH our relay's servers (docs/feat/live-lv4.md): a srflx /
 * relay candidate needs a round trip to the TURN host, so it is longer.
 */
export const LIVE_GATHER_TURN_MS = 4_000;

/** One ICE server the page may use: only ever the ones our relay returned. */
export interface LiveIceServer {
  readonly urls: readonly string[];
  readonly username?: string;
  readonly credential?: string;
}

/**
 * The page's config as an inline script: a JSON literal with `<`, `>`, `&` and
 * the JS line separators escaped, so nothing in a credential can close the
 * `<script>` or break out of the literal.
 */
export function liveConfigScript(iceServers: readonly LiveIceServer[]): string {
  const json = JSON.stringify({ iceServers })
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(new RegExp(String.fromCharCode(0x2028), "g"), "\\u2028")
    .replace(new RegExp(String.fromCharCode(0x2029), "g"), "\\u2029");
  return `window.__liveConfig=${json};`;
}

export const LIVE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; media-src blob: mediastream:; style-src 'unsafe-inline'";

export type LiveIceState =
  | "new"
  | "checking"
  | "connected"
  | "completed"
  | "disconnected"
  | "failed"
  | "closed";
const ICE_STATES: readonly string[] = [
  "new",
  "checking",
  "connected",
  "completed",
  "disconnected",
  "failed",
  "closed",
];

/** What the page may say. */
export type LiveMessage =
  | { readonly t: "offer"; readonly sdp: string }
  | { readonly t: "ice"; readonly state: LiveIceState }
  | { readonly t: "size"; readonly w: number; readonly h: number }
  | { readonly t: "error"; readonly code?: string }
  | { readonly t: "diag"; readonly report: DesktopLiveReport };

/**
 * One page → app message, validated; `null` = drop it. An offer over the SDP
 * cap is not dropped silently: it is an `error`, so the attempt fails visibly.
 */
export function parseLiveMessage(raw: unknown): LiveMessage | null {
  if (typeof raw !== "string" || raw.length > DESKTOP_LIVE_SDP_MAX + 256) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const m = value as Record<string, unknown>;
  switch (m.t) {
    case "offer": {
      if (typeof m.sdp !== "string" || m.sdp.length === 0) return null;
      if (m.sdp.length > DESKTOP_LIVE_SDP_MAX) return { t: "error", code: "oversize" };
      return { t: "offer", sdp: m.sdp };
    }
    case "ice":
      return typeof m.state === "string" && ICE_STATES.includes(m.state)
        ? { t: "ice", state: m.state as LiveIceState }
        : null;
    case "size": {
      const { w, h } = m;
      return typeof w === "number" &&
        typeof h === "number" &&
        Number.isInteger(w) &&
        Number.isInteger(h) &&
        w > 0 &&
        h > 0 &&
        w <= 16_384 &&
        h <= 16_384
        ? { t: "size", w, h }
        : null;
    }
    case "error":
      return typeof m.code === "string" && /^[a-z-]{1,32}$/.test(m.code)
        ? { t: "error", code: m.code }
        : { t: "error" };
    case "diag":
      return diagMessage(m);
    default:
      return null;
  }
}

const PC_STATES: readonly string[] = [
  "new",
  "connecting",
  "connected",
  "disconnected",
  "failed",
  "closed",
];
const count = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const size = (v: unknown): boolean => count(v) && (v as number) <= 16_384;
const DIAG_MEMBERS: Readonly<Record<keyof DesktopLiveReport, (v: unknown) => boolean>> = {
  decoded: count,
  dropped: count,
  received: count,
  bytes: count,
  keyframes: count,
  freezes: count,
  pc: (v) => typeof v === "string" && PC_STATES.includes(v),
  ice: (v) => typeof v === "string" && ICE_STATES.includes(v),
  ready: (v) => count(v) && (v as number) <= 4,
  paused: (v) => typeof v === "boolean",
  vw: size,
  vh: size,
  cw: size,
  ch: size,
  vis: (v) => v === "visible" || v === "hidden",
};

/** A playback report: known members only, and one that does not fit drops the message. */
function diagMessage(m: Record<string, unknown>): LiveMessage | null {
  const report: Record<string, unknown> = {};
  for (const [key, fits] of Object.entries(DIAG_MEMBERS)) {
    const value = m[key];
    if (value === undefined) continue;
    if (!fits(value)) return null;
    report[key] = value;
  }
  return { t: "diag", report: report as DesktopLiveReport };
}

/** The script injected to hand the page the Mac's answer: a JSON literal, never spliced. */
export function answerScript(sdp: string): string {
  return `window.__live&&window.__live.answer(${JSON.stringify(sdp)});true;`;
}

/**
 * The page's script. Free variables (`window`, `document`, `RTCPeerConnection`,
 * `RTCRtpReceiver`, `MediaStream`, `setTimeout`, `setInterval`, `clearInterval`)
 * are what a test substitutes.
 */
export const LIVE_PAGE_SCRIPT = `
var post = function (m) {
  try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch (e) {}
};
var fail = function (code) { post({ t: "error", code: code }); };
var pc = null;
window.__live = {
  answer: function (sdp) {
    if (!pc) return;
    pc.setRemoteDescription({ type: "answer", sdp: sdp }).catch(function () { fail("answer"); });
  }
};
try {
  var video = document.getElementById("v");
  var cfg = window.__liveConfig;
  var servers = cfg && Array.isArray(cfg.iceServers) ? cfg.iceServers : [];
  // Only our relay's servers, never a default: none ⇒ LV1's host-only config.
  pc = new RTCPeerConnection(
    servers.length > 0 ? { iceServers: servers, iceTransportPolicy: "all" } : { iceServers: [] }
  );
  var transceiver = pc.addTransceiver("video", { direction: "recvonly" });
  var codecs = RTCRtpReceiver.getCapabilities("video").codecs;
  var h264 = codecs.filter(function (c) { return /^video\\/h264$/i.test(c.mimeType); });
  if (h264.length === 0) { fail("codec"); } else {
    transceiver.setCodecPreferences(h264);
    var timer = null;
    var element = function () {
      var box = video.getBoundingClientRect();
      var m = {
        t: "diag",
        ready: video.readyState,
        paused: !!video.paused,
        vw: video.videoWidth,
        vh: video.videoHeight,
        cw: Math.round(box.width),
        ch: Math.round(box.height)
      };
      if (pc.connectionState) m.pc = pc.connectionState;
      if (pc.iceConnectionState) m.ice = pc.iceConnectionState;
      var vis = document.visibilityState;
      if (vis === "visible" || vis === "hidden") m.vis = vis;
      return m;
    };
    var fields = {
      decoded: "framesDecoded", dropped: "framesDropped", received: "framesReceived",
      bytes: "bytesReceived", keyframes: "keyFramesDecoded", freezes: "freezeCount"
    };
    var tick = function () {
      if (pc.connectionState === "closed") { clearInterval(timer); return; }
      var send = function (stats) {
        var m = element();
        if (stats) stats.forEach(function (s) {
          if (s.type !== "inbound-rtp" || (s.kind || s.mediaType) !== "video") return;
          for (var k in fields) {
            var v = s[fields[k]];
            if (typeof v === "number" && v >= 0) m[k] = Math.round(v);
          }
        });
        post(m);
      };
      if (!pc.getStats) { send(null); return; }
      pc.getStats().then(send, function () { send(null); });
    };
    pc.ontrack = function (e) {
      if (timer === null) timer = setInterval(tick, 2000);
      video.srcObject = (e.streams && e.streams[0]) || new MediaStream([e.track]);
      var p = video.play(); if (p && p.catch) p.catch(function () {});
    };
    pc.oniceconnectionstatechange = function () { post({ t: "ice", state: pc.iceConnectionState }); };
    video.addEventListener("resize", function () {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        post({ t: "size", w: video.videoWidth, h: video.videoHeight });
      }
    });
    var offered = false;
    var offer = function () {
      if (offered) return;
      offered = true;
      post({ t: "offer", sdp: pc.localDescription.sdp });
    };
    pc.onicegatheringstatechange = function () {
      if (pc.iceGatheringState === "complete") offer();
    };
    pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).then(function () {
      setTimeout(offer, servers.length > 0 ? ${LIVE_GATHER_TURN_MS} : ${LIVE_GATHER_MS});
    }).catch(function () { fail("offer"); });
  }
} catch (e) { fail("page"); }
`;

/** The inline receiver page (CSP, a muted autoplaying inline `<video>`, no other content). */
export function liveReceiverHtml(iceServers: readonly LiveIceServer[] = []): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${LIVE_CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#1c1c1e;overflow:hidden}video{width:100%;height:100%;object-fit:contain}</style>
</head><body><video id="v" muted playsinline autoplay></video><script>${liveConfigScript(iceServers)}${LIVE_PAGE_SCRIPT}</script></body></html>`;
}
