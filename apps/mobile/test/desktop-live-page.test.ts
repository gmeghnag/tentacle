/**
 * The live receiver page (docs/feat/live-lv1d.md): the validator for what the
 * page posts, and the page's script run against a fake RTCPeerConnection.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DESKTOP_LIVE_SDP_MAX } from "@tentacle/protocol";
import {
  LIVE_CSP,
  LIVE_GATHER_MS,
  LIVE_GATHER_TURN_MS,
  LIVE_PAGE_SCRIPT,
  answerScript,
  liveConfigScript,
  liveReceiverHtml,
  parseLiveMessage,
} from "../src/desktop-live-page.ts";

describe("no hard-coded ICE server anywhere (docs/feat/live-lv4.md test 8)", () => {
  // Only our relay's runtime list is ever used: no `stun:`/`turn:` literal with a host.
  const ROOT = join(import.meta.dir, "..", "..", "..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (name === "node_modules" || name.endsWith("_test.go") || name === "test") return [];
      return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx|go)$/.test(name) ? [path] : [];
    });

  test("apps/mobile/src, packages/tools/src, native/media-sidecar carry no ICE URL literal", () => {
    const hits: string[] = [];
    for (const dir of ["apps/mobile/src", "packages/tools/src", "native/media-sidecar"]) {
      for (const file of files(join(ROOT, dir))) {
        const text = readFileSync(file, "utf8");
        if (/["'`](stun|turns?):[A-Za-z0-9[]/.test(text)) hits.push(file);
      }
    }
    expect(hits).toEqual([]);
  });
});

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

// docs/fix/live-video-diagnostics.md
describe("parseLiveMessage: the playback report", () => {
  const parse = (members: Record<string, unknown>) =>
    parseLiveMessage(JSON.stringify({ t: "diag", ...members }));

  test("a valid report is typed; every member is optional", () => {
    const report = {
      decoded: 120,
      dropped: 1,
      received: 121,
      bytes: 9_000_000,
      keyframes: 3,
      freezes: 0,
      pc: "connected",
      ice: "completed",
      ready: 4,
      paused: false,
      vw: 1172,
      vh: 976,
      cw: 390,
      ch: 220,
      vis: "visible",
    };
    expect(parse(report) as unknown).toEqual({ t: "diag", report });
    expect(parse({}) as unknown).toEqual({ t: "diag", report: {} });
    expect(parse({ note: "free text", decoded: 1 }) as unknown).toEqual({
      t: "diag",
      report: { decoded: 1 },
    });
  });

  test("out of range, wrong type or an unknown enum member → dropped", () => {
    for (const bad of [
      { decoded: -1 },
      { bytes: 1.5 },
      { dropped: "3" },
      { received: 2 ** 60 },
      { ready: 5 },
      { paused: "no" },
      { vw: 16_385 },
      { ch: -2 },
      { pc: "made-up" },
      { ice: "made-up" },
      { vis: "prerender" },
    ]) {
      expect(parse(bad)).toBeNull();
    }
  });
});

describe("the page's playback report", () => {
  function run(getStats: (() => Promise<unknown>) | undefined) {
    const posts: Record<string, unknown>[] = [];
    const intervals: { fn: () => void; ms: number; live: boolean }[] = [];
    const pcs: Record<string, unknown>[] = [];
    function FakePc(this: Record<string, unknown>) {
      pcs.push(this);
      Object.assign(this, {
        connectionState: "connected",
        iceConnectionState: "completed",
        getStats,
        addTransceiver: () => ({ setCodecPreferences() {} }),
        createOffer: () => new Promise(() => {}),
      });
    }
    const video = {
      addEventListener() {},
      srcObject: null,
      play: () => Promise.resolve(),
      readyState: 4,
      paused: false,
      videoWidth: 1172,
      videoHeight: 976,
      getBoundingClientRect: () => ({ width: 390.4, height: 219.6 }),
    };
    const window = {
      ReactNativeWebView: { postMessage: (s: string) => posts.push(JSON.parse(s)) },
    };
    new Function(
      "window",
      "document",
      "RTCPeerConnection",
      "RTCRtpReceiver",
      "MediaStream",
      "setTimeout",
      "setInterval",
      "clearInterval",
      LIVE_PAGE_SCRIPT,
    )(
      window,
      { getElementById: () => video, visibilityState: "visible" },
      FakePc,
      { getCapabilities: () => ({ codecs: [{ mimeType: "video/H264" }] }) },
      function MediaStream() {},
      () => 0,
      (fn: () => void, ms: number) => intervals.push({ fn, ms, live: true }),
      (id: number) => {
        const t = intervals[id - 1];
        if (t) t.live = false;
      },
    );
    const pc = pcs[0];
    if (pc === undefined) throw new Error("no pc");
    const track = () => (pc.ontrack as (e: unknown) => void)({ streams: [{}] });
    const tick = async () => {
      for (const t of intervals) if (t.live) t.fn();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    return { posts, intervals, pc, track, tick };
  }
  const element = {
    t: "diag",
    pc: "connected",
    ice: "completed",
    ready: 4,
    paused: false,
    vw: 1172,
    vh: 976,
    cw: 390,
    ch: 220,
    vis: "visible",
  };

  test("starts at the track, every 2 s, one diag per tick with the mapped members", async () => {
    const stats = new Map<string, unknown>([
      ["a", { type: "inbound-rtp", kind: "audio", framesDecoded: 999 }],
      [
        "v",
        {
          type: "inbound-rtp",
          kind: "video",
          framesDecoded: 120,
          framesDropped: 1,
          framesReceived: 121,
          bytesReceived: 5000,
          keyFramesDecoded: 3,
          freezeCount: 2,
        },
      ],
    ]);
    const h = run(async () => stats);
    expect(h.intervals).toEqual([]);
    h.track();
    h.track();
    expect(h.intervals.map((t) => t.ms)).toEqual([2000]);
    await h.tick();
    expect(h.posts).toEqual([
      {
        ...element,
        decoded: 120,
        dropped: 1,
        received: 121,
        bytes: 5000,
        keyframes: 3,
        freezes: 2,
      },
    ]);
  });

  test("a stat the WebView lacks is omitted; no getStats or a rejection → the element only", async () => {
    const partial = new Map([["v", { type: "inbound-rtp", kind: "video", framesDecoded: 0 }]]);
    const some = run(async () => partial);
    some.track();
    await some.tick();
    expect(some.posts).toEqual([{ ...element, decoded: 0 }]);
    for (const getStats of [undefined, () => Promise.reject(new Error("no"))]) {
      const h = run(getStats);
      h.track();
      await h.tick();
      expect(h.posts).toEqual([element]);
    }
  });

  test("a closed peer stops the interval", async () => {
    const h = run(async () => new Map());
    h.track();
    h.pc.connectionState = "closed";
    await h.tick();
    expect(h.posts).toEqual([]);
    expect(h.intervals.map((t) => t.live)).toEqual([false]);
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
      config: undefined as unknown,
    };
    class FakePc {
      iceConnectionState = "new";
      iceGatheringState = "new";
      localDescription: { sdp: string } | null = null;
      onicegatheringstatechange: (() => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      ontrack: unknown = null;
      constructor(config?: unknown) {
        state.pc = this;
        state.config = config;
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

  // LV4 (docs/feat/live-lv4.md): the PC uses exactly our relay's servers, never a default.
  const SERVERS = [
    {
      urls: ["stun:t.example.test:3478", "turns:t.example.test:443?transport=tcp"],
      username: "u",
      credential: "c",
    },
  ];
  const configured = (servers: unknown[]) => {
    const r = rig(CODECS);
    // The config script the HTML embeds, evaluated against the same window.
    new Function("window", liveConfigScript(servers as never))(r.window);
    r.run();
    return r;
  };

  test("no servers ⇒ iceServers: [] (LV1) and the 2 s gather bound", async () => {
    const r = rig(CODECS);
    r.run();
    await Promise.resolve();
    expect(r.state.config).toEqual({ iceServers: [] });
    await new Promise((x) => setTimeout(x, 0));
    expect(r.timers.some((t) => t.ms === LIVE_GATHER_MS)).toBe(true);
  });

  test("with servers ⇒ the PC config holds exactly them, and the 4 s gather bound", async () => {
    const r = configured(SERVERS);
    await new Promise((x) => setTimeout(x, 0));
    expect(r.state.config).toEqual({ iceServers: SERVERS, iceTransportPolicy: "all" });
    expect(r.timers.some((t) => t.ms === LIVE_GATHER_TURN_MS)).toBe(true);
    expect(r.timers.some((t) => t.ms === LIVE_GATHER_MS)).toBe(false);
  });

  test("a `</script>` inside a credential is escaped and still round-trips", () => {
    const evil = [{ urls: ["turn:h"], username: "u", credential: "</script><script>x()</script>" }];
    const html = liveReceiverHtml(evil);
    expect(html.match(/<\/script>/g)?.length).toBe(1);
    const r = configured(evil);
    expect(r.state.config).toEqual({ iceServers: evil, iceTransportPolicy: "all" });
  });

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
