/**
 * The live receiver page (docs/feat/live-lv1d.md): the validator for what the
 * page posts, and the page's script run against a fake RTCPeerConnection.
 */
import { describe, expect, test } from "bun:test";
import { DESKTOP_LIVE_SDP_MAX } from "@tentacle/protocol";
import {
  LIVE_CSP,
  LIVE_GATHER_MS,
  LIVE_PAGE_SCRIPT,
  answerScript,
  liveReceiverHtml,
  parseLiveMessage,
} from "../src/desktop-live-page.ts";

describe("parseLiveMessage", () => {
  test("accepts the four shapes", () => {
    expect(parseLiveMessage('{"t":"offer","sdp":"v=0"}')).toEqual({ t: "offer", sdp: "v=0" });
    expect(parseLiveMessage('{"t":"ice","state":"connected"}')).toEqual({
      t: "ice",
      state: "connected",
    });
    expect(parseLiveMessage('{"t":"size","w":1280,"h":800}')).toEqual({
      t: "size",
      w: 1280,
      h: 800,
    });
    expect(parseLiveMessage('{"t":"error","code":"codec"}')).toEqual({ t: "error", code: "codec" });
  });

  test("drops unknown, malformed and wrongly shaped messages", () => {
    for (const raw of [
      "not json",
      "[]",
      "null",
      '{"t":"lease","id":"L1"}',
      '{"t":"offer"}',
      '{"t":"offer","sdp":""}',
      '{"t":"ice","state":"bogus"}',
      '{"t":"size","w":0,"h":10}',
      '{"t":"size","w":1.5,"h":10}',
      '{"t":"size","w":99999,"h":10}',
      42,
      undefined,
    ]) {
      expect(parseLiveMessage(raw)).toBeNull();
    }
  });

  test("an oversize offer is an error, never an offer", () => {
    const raw = JSON.stringify({ t: "offer", sdp: "x".repeat(DESKTOP_LIVE_SDP_MAX + 1) });
    expect(parseLiveMessage(raw)).toEqual({ t: "error", code: "oversize" });
    expect(parseLiveMessage("x".repeat(DESKTOP_LIVE_SDP_MAX * 2))).toBeNull();
  });

  test("an error code that is not a plain token is dropped to a bare error", () => {
    expect(parseLiveMessage('{"t":"error","code":"<script>"}')).toEqual({ t: "error" });
  });
});

describe("the answer is a JSON literal", () => {
  test("quotes, newlines and script-closers cannot leave the string", () => {
    const sdp = 'v=0\r\n"; alert(1); //</script>';
    const js = answerScript(sdp);
    expect(js).toBe(`window.__live&&window.__live.answer(${JSON.stringify(sdp)});true;`);
    // Evaluated, the argument is exactly the SDP.
    const got: string[] = [];
    new Function("window", js)({ __live: { answer: (s: string) => got.push(s) } });
    expect(got).toEqual([sdp]);
  });
});

describe("the page", () => {
  test("carries the CSP and a muted inline video", () => {
    const html = liveReceiverHtml();
    expect(html).toContain(`content="${LIVE_CSP}"`);
    expect(LIVE_CSP).toContain("default-src 'none'");
    expect(html).toContain("muted playsinline autoplay");
  });

  function rig(codecs: { mimeType: string }[]) {
    const posts: Record<string, unknown>[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    const state = {
      transceiver: null as { init: unknown; prefs: unknown } | null,
      remote: [] as unknown[],
      pc: null as FakePc | null,
    };
    class FakePc {
      iceConnectionState = "new";
      iceGatheringState = "new";
      localDescription: { sdp: string } | null = null;
      onicegatheringstatechange: (() => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      ontrack: unknown = null;
      constructor() {
        state.pc = this;
      }
      addTransceiver(_kind: string, init: unknown) {
        const t = {
          init,
          prefs: null as unknown,
          setCodecPreferences(p: unknown) {
            t.prefs = p;
          },
        };
        state.transceiver = t;
        return t;
      }
      async createOffer() {
        return { type: "offer", sdp: "OFFER" };
      }
      async setLocalDescription(o: { sdp: string }) {
        this.localDescription = o;
      }
      async setRemoteDescription(d: unknown) {
        state.remote.push(d);
      }
    }
    const video = { addEventListener() {}, srcObject: null, play: () => Promise.resolve() };
    const window = {
      ReactNativeWebView: { postMessage: (s: string) => posts.push(JSON.parse(s)) },
    } as Record<string, unknown>;
    const run = (script = LIVE_PAGE_SCRIPT) =>
      new Function(
        "window",
        "document",
        "RTCPeerConnection",
        "RTCRtpReceiver",
        "MediaStream",
        "setTimeout",
        script,
      )(
        window,
        { getElementById: () => video },
        FakePc,
        { getCapabilities: () => ({ codecs }) },
        class {},
        (fn: () => void, ms: number) => timers.push({ fn, ms }),
      );
    return { posts, timers, state, window, run };
  }

  const CODECS = [{ mimeType: "video/VP8" }, { mimeType: "video/H264" }, { mimeType: "video/VP9" }];

  test("receive-only, H.264 only (VP8/VP9 removed)", async () => {
    // Mutation: drop the H.264 filter → red.
    const r = rig(CODECS);
    r.run();
    await Promise.resolve();
    expect(r.state.transceiver?.init).toEqual({ direction: "recvonly" });
    expect(r.state.transceiver?.prefs).toEqual([{ mimeType: "video/H264" }]);
  });

  test("no H.264 in this WebView ⇒ an error, no offer", async () => {
    const r = rig([{ mimeType: "video/VP8" }]);
    r.run();
    await new Promise((x) => setTimeout(x, 0));
    expect(r.posts).toEqual([{ t: "error", code: "codec" }]);
  });

  test("the gather bound posts an offer anyway, once", async () => {
    const r = rig(CODECS);
    r.run();
    await new Promise((x) => setTimeout(x, 0));
    expect(r.posts).toEqual([]);
    const bound = r.timers.find((t) => t.ms === LIVE_GATHER_MS);
    expect(bound).toBeDefined();
    bound?.fn();
    // Gathering completing afterwards must not offer a second time.
    if (r.state.pc !== null) {
      r.state.pc.iceGatheringState = "complete";
      r.state.pc.onicegatheringstatechange?.();
    }
    expect(r.posts).toEqual([{ t: "offer", sdp: "OFFER" }]);
  });

  test("gathering complete offers at once; ICE changes are reported", async () => {
    const r = rig(CODECS);
    r.run();
    await new Promise((x) => setTimeout(x, 0));
    const pc = r.state.pc;
    if (pc === null) throw new Error("no pc");
    pc.iceGatheringState = "complete";
    pc.onicegatheringstatechange?.();
    pc.iceConnectionState = "connected";
    pc.oniceconnectionstatechange?.();
    expect(r.posts).toEqual([
      { t: "offer", sdp: "OFFER" },
      { t: "ice", state: "connected" },
    ]);
  });

  test("the answer is applied once the app hands it over", async () => {
    const r = rig(CODECS);
    r.run();
    await new Promise((x) => setTimeout(x, 0));
    (r.window.__live as { answer(s: string): void }).answer("ANSWER");
    await Promise.resolve();
    expect(r.state.remote).toEqual([{ type: "answer", sdp: "ANSWER" }]);
  });
});
