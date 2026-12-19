/**
 * The daemon's desktop toolset + lease store over the HONEST helper fake, on one
 * clock (docs/fix/live-video-encoder.md). `advance` runs what falls due on the way:
 * the store's timers, the views' sweep and the helper's own backstop, every second.
 */
import { type DesktopAction, type DesktopContext, decideDesktopAction } from "@tentacle/core";
import { DesktopLeases } from "../../src/desktop-leases.ts";
import { createDesktopToolset } from "../../src/desktop.ts";
import { FakeDesktopHelper } from "./fake-desktop-helper.ts";
import { type MacOffer, macHelper } from "./mac-helper.ts";

export const PERSON = { kind: "device", deviceId: "phone-1" } as const;

/**
 * `offer`: what the helper can do — today's Mac helper unless the test asks for a pause.
 * `browser`: `w1` is a Chrome window, whose page is `page.url` (and `page.loading`).
 */
export function keptPictureRig(offer: MacOffer = macHelper, browser = false) {
  /** What the browser window shows now. */
  const page: { url: string | undefined; loading: boolean } = {
    url: "https://example.test/",
    loading: false,
  };
  const clock = { t: 10_000 };
  const timers = new Map<number, { readonly run: () => void; readonly at: number }>();
  let timerNo = 0;
  const sweeps = new Set<() => void>();
  const listeners = new Set<(sessionId: string) => void>();
  const fan = (sessionId: string): void => {
    for (const listener of listeners) listener(sessionId);
  };
  const lines: string[] = [];
  /** How many TURN grants the relay was asked for. */
  const mints = { n: 0 };
  const helper: FakeDesktopHelper = new FakeDesktopHelper(
    () => clock.t,
    (event) => set.onHelperEvent(event),
    offer,
  );
  helper.windows = ["w1", "w2"].map((id) => ({
    id,
    app: id === "w1" ? (browser ? "Google Chrome" : "Notes") : "Mail",
    title: "Scratch",
    bounds: { x: 0, y: 0, w: 800, h: 600 },
  }));
  if (browser) {
    helper.pageOf = (window) =>
      window === "w1"
        ? { pages: page.url === undefined ? [] : [page.url], loading: page.loading }
        : undefined;
  }
  const leases = new DesktopLeases({
    now: () => clock.t,
    arm: (arm) => helper.call("arm", { ...arm }),
    disarm: (token) => void helper.call("disarm", { token }),
    schedule: (run, ms) => {
      timerNo += 1;
      timers.set(timerNo, { run, at: clock.t + ms });
      return timerNo;
    },
    unschedule: (no) => timers.delete(no as number),
    labelOf: (sessionId) => `proj · ${sessionId}`,
    // As `desktopToolsetOf` wires it: from the offer, nothing else.
    ...(offer.pause === true
      ? {
          pause: {
            show: (show) => void helper.call("pause_show", { ...show }),
            clear: (pause) => void helper.call("pause_clear", { pause }),
          },
        }
      : {}),
    onChange: fan,
  });
  /** `hold`: the one page answer (the `at`-th) that stays out until it resolves. */
  const wait: { hold: Promise<void> | undefined; at: number; asked: number } = {
    hold: undefined,
    at: 0,
    asked: 0,
  };
  const set = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        // A test may hold ONE answer about the page (`wait.at`-th), to run a look slowly.
        if (op === "page") {
          wait.asked += 1;
          if (wait.asked === wait.at) await wait.hold;
        }
        return helper.call(op, args);
      },
    },
    neverCapture: [],
    leases,
    actions: offer.actions,
    now: () => clock.t,
    // A browser's page is waited for; no real time passes in a test.
    ...(browser ? { sleep: async () => {} } : {}),
    liveVideo: offer.stream === true,
    phoneView: { available: offer.stream === true && offer.view === true },
    viewEvery: (fn) => {
      sweeps.add(fn);
      return () => sweeps.delete(fn);
    },
    turn: async () => {
      mints.n += 1;
      const urls = ["turn:relay.example:3478?transport=udp"];
      return { ok: true, grant: { username: "u", credential: `c${mints.n}`, ttl: 3_600, urls } };
    },
    log: (line) => lines.push(line),
    changed: fan,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  /** Everything in flight (helper events, replies) has landed. */
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const open = async (windowId = "w1", sessionId = "s1") => {
    const app = windowId === "w1" ? (browser ? "Google Chrome" : "Notes") : "Mail";
    const action: DesktopAction = { op: "type", window: { app, id: windowId, title: "Scratch" } };
    const ctx: DesktopContext = { sessionId, turnId: "t1", now: clock.t, neverCapture: [] };
    const record = await leases.open(decideDesktopAction(null, action, ctx), action, ctx);
    if (record === null) throw new Error("no lease");
    return record;
  };
  /**
   * A phone asks for the picture, as the daemon passes it on: `owner` is the connection,
   * `device` the paired device that socket authenticated (a reconnect changes only the first).
   */
  const start = (id: string, owner = "A", device = `dev-${owner}`, sessionId = "s1") =>
    set.liveStart(sessionId, id, "v=0", owner, undefined, device);
  /** What `Connection.close` does for a phone that was streaming `id`. */
  const socketCloses = (id: string, owner = "A") => {
    set.liveStop("s1", id, owner, "detached");
    set.viewClose(owner, "detached");
  };
  const advance = async (ms: number) => {
    const end = clock.t + ms;
    while (clock.t < end) {
      clock.t = Math.min(end, clock.t + 1_000);
      for (const [no, timer] of [...timers]) {
        if (timer.at > clock.t || !timers.delete(no)) continue;
        timer.run();
      }
      helper.tick();
      for (const sweep of [...sweeps]) sweep();
      for (let i = 0; i < 4; i++) await Promise.resolve();
    }
    await settle();
  };
  const pauseId = (sessionId = "s1") => {
    const id = leases.pauseView(sessionId)?.pauseId;
    if (id === undefined) throw new Error("not paused");
    return id;
  };
  /** The person touches the Mac, and the news lands. */
  const touch = async (input = "key") => {
    helper.input(input);
    await settle();
  };
  const state = (sessionId = "s1") => set.leaseView(sessionId);
  return {
    clock,
    wait,
    page,
    mints,
    start,
    socketCloses,
    lines,
    helper,
    leases,
    set,
    open,
    advance,
    settle,
    touch,
    pauseId,
    state,
    listeners,
  };
}
