/**
 * CORE JOURNEY, over the real link (docs/fix/live-video-encoder.md, round 3): the phone
 * streams the model's window → the person touches the Mac → the phone goes to another
 * app, which closes its socket → it comes back → the same picture, with no tap and no
 * acting right.
 *
 * Real: the app's client (its re-dial, its re-attach, its snapshot), the daemon's
 * `Connection` with the socket's own principal, the desktop toolset, and the phone's
 * whole session screen model (`createSessionScreen`) with the app-state and link events
 * `App.tsx` gives it.
 * Fake: the helper (honest), the WebView page, and the network, which waits while the
 * app is away as `foreground-gate.ts` does. Run on today's Mac helper and on one that
 * can pause.
 */
import { afterEach, expect, test } from "bun:test";
import { RemoteClient } from "@tentacle/client";
import {
  type DesktopAction,
  type DesktopContext,
  PermissionBroker,
  decideDesktopAction,
} from "@tentacle/core";
import { until } from "../../../packages/client/test/support/fakes.ts";
import {
  closeConnections,
  journey,
} from "../../../packages/daemon/test/support/desktop-view-rig.ts";
import { macHelper, pausingHelper } from "../../../packages/tools/test/support/mac-helper.ts";
import { createSessionController } from "../src/session-controller.ts";
import { type SendableHandle, createSessionScreen } from "../src/session-screen-controller.ts";

const clients: RemoteClient[] = [];
const screens: ReturnType<typeof createSessionScreen>[] = [];
afterEach(async () => {
  for (const screen of screens.splice(0)) {
    await screen.leave().catch(() => {});
    screen.dispose();
  }
  for (const client of clients.splice(0)) client.close();
  closeConnections();
});

async function setup(offer = macHelper) {
  const j = await journey(true, undefined, offer);
  let socket: { close(): void } | null = null;
  /** Dials wait here while the app is away. */
  let gate: Promise<void> = Promise.resolve();
  let open = (): void => {};
  const channel = async () => {
    await gate;
    const { channel: mine, connection } = j.dial({ kind: "device", id: "phone-1" });
    socket = connection;
    return mine;
  };
  const client = new RemoteClient(
    await channel(),
    new PermissionBroker(async () => ({ allowed: false })),
    undefined,
    {
      sharedAutoAccept: true,
      daemonWakes: true,
      hostDesktop: true,
      clientInfo: { name: "tentacle-app", version: "0" },
      channelFactory: channel,
      random: () => 0,
      clock: {
        now: j.now,
        setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
        clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
    },
  );
  clients.push(client);
  await client.initialize();
  await client.openSession("/tmp/p", undefined, "S");
  const resyncs = { start: 0, end: 0 };
  const screen = createSessionScreen({
    sessionId: "S",
    archived: false,
    title: "Alpha",
    project: "p",
    controller: createSessionController<SendableHandle>({
      newSession: () => client.newSession(undefined, "S", undefined, { attach: {} }),
    }),
    broker: new PermissionBroker(undefined, { holdUntilSet: true }),
    now: () => Date.now(),
    onChange: () => {},
    trace: (event) => {
      if (event.kind !== "resync") return;
      if (event.state === "start") resyncs.start += 1;
      else resyncs.end += 1;
    },
  });
  screens.push(screen);
  // As `App.tsx`: `useLinkStatus` → `controller.link`, `AppState` → `controller.appState`.
  client.onLinkStatus((status) => screen.link(status.state === "up"));
  screen.appState("active");
  await screen.open();
  const view = () => screen.state().desktop;

  const action: DesktopAction = { op: "type", window: { app: "Mail", id: "w1", title: "Inbox" } };
  const ctx: DesktopContext = { sessionId: "S", turnId: "t1", now: j.now(), neverCapture: [] };
  const lease = await j.leases.open(decideDesktopAction(null, action, ctx), action, ctx);
  if (lease === null) throw new Error("no lease");

  const live = () => {
    const shown = view();
    return shown !== null && "live" in shown ? shown.live : undefined;
  };
  /** The return's own re-attach is over (its trace says so; the spinner never shows). */
  const settled = () => resyncs.start === resyncs.end;
  return {
    j,
    screen,
    resyncs,
    kind: () => view()?.kind ?? "nothing",
    live,
    /**
     * The WebView page's side: each attempt's page offers once, and its peer connects on
     * the answer. A return may replace the first attempt (the screen re-reads the session).
     */
    async paint() {
      let offered = -1;
      await until(() => {
        const now = live();
        if (now === undefined || !now.mount) return false;
        if (offered !== now.attempt) {
          offered = now.attempt;
          screen.desktop.liveOffer(now.attempt, "v=0 offer");
        }
        if (now.answer !== null && now.status?.text !== "Live") {
          screen.desktop.liveEvent(now.attempt, { t: "ice", state: "connected" });
        }
        return live()?.status?.text === "Live" && settled();
      });
    },
    /** The person opens another app: `inactive`, then the app closes its own socket. */
    leave() {
      gate = new Promise((resolve) => {
        open = resolve;
      });
      screen.appState("inactive");
      screen.appState("background");
      socket?.close();
    },
    /** The network: the app stays in front. */
    dropSocket: () => socket?.close(),
    back() {
      screen.appState("active");
      open();
    },
  };
}

for (const [name, offer] of Object.entries({ macHelper, pausingHelper })) {
  const kind = offer.pause === true ? "paused" : "kept";
  // Red on a7b35d930: `helper idle`, no banner on return.
  test(`touched → another app → back: the picture is on again by itself (${name})`, async () => {
    const s = await setup(offer);
    await until(() => s.kind() === "live");
    s.screen.desktop.toggle();
    await s.paint();
    s.j.helper.input();
    await until(() => s.kind() === kind);
    const token = s.j.helper.stream?.token;
    if (token === undefined) throw new Error("no stream");

    for (let trip = 1; trip <= 2; trip++) {
      s.leave();
      await until(() => s.j.helper.streams.size === 0);
      s.j.tick(30_000);
      expect(s.j.helper.holds.size).toBe(1);
      s.back();
      await s.paint();
      expect(s.kind()).toBe(kind);
      expect(s.j.helper.streams.size).toBe(1);
      expect(s.j.helper.stream?.token).toBe(token);
      expect(s.resyncs.end).toBe(trip);
    }
    expect(s.j.helper.latch.size).toBe(0);
    expect(s.j.leases.tokenOf("S")).toBeNull();
  });

  // No app-state event and no re-read here: only the link says it. Mutation: the screen does
  // not tell the banner → it goes on «Live» over a stream the daemon stopped → red.
  test(`touched → the network drops and returns: the picture is on again (${name})`, async () => {
    const s = await setup(offer);
    await until(() => s.kind() === "live");
    s.screen.desktop.toggle();
    await s.paint();
    s.j.helper.input();
    await until(() => s.kind() === kind);
    const first = s.live()?.attempt ?? 0;
    s.dropSocket();
    await until(() => s.j.helper.streams.size === 0);
    await until(() => s.live()?.mount === true && (s.live()?.attempt ?? 0) > first);
    await s.paint();
    expect(s.kind()).toBe(kind);
    expect(s.j.helper.streams.size).toBe(1);
    expect(s.j.helper.latch.size).toBe(0);
  });

  test(`touched → away for 2 minutes → back: nothing is left, nothing restarts (${name})`, async () => {
    const s = await setup(offer);
    await until(() => s.kind() === "live");
    s.screen.desktop.toggle();
    await s.paint();
    s.j.helper.input();
    await until(() => s.kind() === kind);
    s.leave();
    await until(() => s.j.helper.streams.size === 0);
    s.j.tick(120_000);
    s.j.timers.find((t) => t.ms === 120_000)?.run();
    await until(() => s.j.helper.idle);
    s.back();
    await until(() => ["nothing", "ended"].includes(s.kind()));
    expect(s.j.ops("stream_start").length).toBe(1);
  });
}
