/**
 * CORE JOURNEY (docs/feat/desktop-live-view-manual.md, AGENTS §8): a person on
 * the paired phone lists the Mac's windows → picks one → opens a VIEW-ONLY live
 * view → ICE + live start with the view id → watches; NO turn runs, NO model
 * call, NO permission ask. The real daemon `Connection` + `SessionHost` + the real
 * desktop toolset; a FAKE HELPER at its real boundary (`windows`, `arm`,
 * `stream_start`, `disarm`, its `stopped` event); the phone a raw peer with its
 * real `initialize` capabilities.
 *
 * Cross-cutting rules it crosses: permission routing / single broker (zero asks),
 * forward compat (`desktop_lease` stays a `display` update; `phoneView` is an
 * optional field an older client strips), device-only methods (a token client is
 * refused).
 *
 * Mutations: arm `kind: "lease"` (the agent's latch) → the arm assertion is red;
 * skip `requireDesktopDevice` on open → the token-client test is red; never end
 * views on the helper's `stopped` → the ⌃⌥⎋ step is red; no expiry sweep → the
 * 30-min step is red.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { DesktopLeaseStateSchema, Method, UPDATE_CLASS } from "@tentacle/protocol";
import { until } from "../../client/test/support/fakes.ts";
import { pausingHelper } from "../../tools/test/support/mac-helper.ts";
import { closeConnections, journey } from "./support/desktop-view-rig.ts";

afterEach(closeConnections);

type Windows = {
  ok: boolean;
  windows?: { id: string; app: string; title: string }[];
  reason?: string;
  notShownCount?: number;
};
type Opened = { ok: boolean; viewId?: string; reason?: string };

describe("journey: a person watches a Mac window from the phone, no model", () => {
  test("list → open → ICE + live start on the view id; the helper got a VIEW arm", async () => {
    const j = await journey();
    const { peer } = await j.connect({ kind: "device", id: "phone-1", name: "iPhone" });
    const list = (await peer.request(Method.DesktopWindows, { sessionId: "S" })) as Windows;
    expect(list.ok).toBe(true);
    expect(list.windows?.map((w) => w.app)).toEqual(["Mail"]);
    expect(list.notShownCount).toBe(1);
    const opened = (await peer.request(Method.DesktopViewOpen, {
      sessionId: "S",
      windowId: "w1",
      app: "Mail",
    })) as Opened;
    expect(opened.ok).toBe(true);
    const viewId = opened.viewId ?? "";
    const arm = j.ops("arm")[0];
    expect(arm).toMatchObject({
      kind: "view",
      window: "w1",
      app: "Mail",
      session: "iPhone · Mail",
    });
    const ice = (await peer.request(Method.DesktopLiveIce, {
      sessionId: "S",
      leaseId: viewId,
    })) as {
      ok: boolean;
    };
    expect(ice.ok).toBe(true);
    const started = (await peer.request(Method.DesktopLiveStart, {
      sessionId: "S",
      leaseId: viewId,
      offer: "v=0 offer",
    })) as { ok: boolean; answer?: string };
    expect(started).toMatchObject({ ok: true, answer: "v=0 answer" });
    expect(j.ops("stream_start")).toEqual([{ token: arm?.token, offer: "v=0 offer" }]);
    await j.settle();
    expect(j.lastPhoneView()).toMatchObject({
      available: true,
      view: { viewId, device: "iPhone", app: "Mail" },
    });
    // Never a title in the state every client of the session receives.
    expect(JSON.stringify(j.updates)).not.toContain("Inbox");
    // No turn, no model call, no permission ask: the single broker never saw it.
    expect(j.asked()).toEqual([]);
    expect(j.modelCalls()).toBe(0);
  });

  test("the Mac's switch off → list and open refused `disabled`, nothing armed", async () => {
    const j = await journey(false);
    const { peer } = await j.connect({ kind: "device", id: "phone-1" });
    expect(await peer.request(Method.DesktopWindows, { sessionId: "S" })).toEqual({
      ok: false,
      reason: "disabled",
    });
    expect(
      await peer.request(Method.DesktopViewOpen, { sessionId: "S", windowId: "w1", app: "Mail" }),
    ).toEqual({ ok: false, reason: "disabled" });
    expect(j.ops("arm")).toEqual([]);
    expect(j.toolset.leaseView("S").phoneView).toEqual({ available: false, why: "off" });
  });

  test("⌃⌥⎋ on the Mac → `ended: hotkey`, the stream stopped, no restart", async () => {
    const j = await journey();
    const { peer } = await j.connect({ kind: "device", id: "phone-1" });
    const opened = (await peer.request(Method.DesktopViewOpen, {
      sessionId: "S",
      windowId: "w1",
      app: "Mail",
    })) as Opened;
    await peer.request(Method.DesktopLiveStart, {
      sessionId: "S",
      leaseId: opened.viewId,
      offer: "v=0",
    });
    const token = j.ops("arm")[0]?.token as string;
    j.toolset.onHelperEvent({ event: "stopped", token, reason: "hotkey" });
    await j.settle();
    expect(j.lastPhoneView()).toEqual({ available: true, ended: "hotkey" });
    expect(j.ops("stream_stop")).toEqual([{ token }]);
    expect(j.ops("stream_start").length).toBe(1);
    // A start on the ended view is `gone`: nothing reopens it.
    expect(
      await peer.request(Method.DesktopLiveStart, {
        sessionId: "S",
        leaseId: opened.viewId,
        offer: "v=0",
      }),
    ).toMatchObject({ ok: false, reason: "gone" });
  });

  // feat/never-capture-origins meets this task (owner 2026-12-18, PROVISIONAL: a
  // page nobody can name is not looked at). The person watches their Mac's browser
  // from the phone, then goes to their password vault on the Mac → the phone's
  // picture stops and says why, and the vault can be neither listed nor opened.
  // Mutations: no page check at open → red; never check a running view → red.
  test("watching a browser that goes to a vault: the picture stops, and cannot reopen", async () => {
    let url: string | undefined;
    const j = await journey(true, undefined, undefined, () => url);
    const { peer } = await j.connect({ kind: "device", id: "phone-1", name: "iPhone" });
    const list = async () =>
      (await peer.request(Method.DesktopWindows, { sessionId: "S" })) as Windows;
    const open = async () =>
      (await peer.request(Method.DesktopViewOpen, {
        sessionId: "S",
        windowId: "w3",
        app: "Google Chrome",
      })) as Opened;

    // Covered: no address. Listed without its title, and not opened.
    expect((await list()).windows?.find((w) => w.id === "w3")?.title).toBe("");
    expect(await open()).toEqual({ ok: false, reason: "page-unknown" });
    expect(j.ops("arm")).toEqual([]);

    // The person brings it to the front: an ordinary page, watched.
    url = "https://example.test/";
    const opened = await open();
    const live = { sessionId: "S", leaseId: opened.viewId ?? "", offer: "v=0" };
    expect(await peer.request(Method.DesktopLiveStart, live)).toMatchObject({ ok: true });

    // They open their vault on the Mac.
    url = "https://vault.bitwarden.com/#/vault";
    j.tick(1_000);
    await until(() => j.lastPhoneView()?.ended === "never-page");
    const token = j.ops("arm")[0]?.token;
    expect(j.ops("stream_stop")).toEqual([{ token }]);
    expect(await peer.request(Method.DesktopLiveStart, live)).toMatchObject({ ok: false });
    expect(await open()).toEqual({ ok: false, reason: "not-shown" });
    const after = await list();
    expect(after.windows?.some((w) => w.id === "w3")).toBe(false);
    expect(after.notShownCount).toBe(2);
    expect(j.ops("stream_start").length).toBe(1);
    expect(JSON.stringify(j.updates)).not.toContain("bitwarden");
    expect(j.asked()).toEqual([]);
  });

  // feat/browser-person-pause meets this task: the same person moves the Mac's
  // mouse (the agent's browser act pauses) and watches from the phone. Two
  // tokens, two rules: neither ends, holds or resumes the other. Mutations: end
  // the views when a pause starts → red; drop `phoneView` from a paused state →
  // red; let a view's Close answer the pause too → red.
  test("a person's pause and an open view live side by side", async () => {
    const j = await journey(true, undefined, pausingHelper);
    const { peer } = await j.connect({ kind: "device", id: "phone-1", name: "iPhone" });
    const opened = (await peer.request(Method.DesktopViewOpen, {
      sessionId: "S",
      windowId: "w1",
      app: "Mail",
    })) as Opened;
    const viewId = opened.viewId ?? "";
    const live = { sessionId: "S", leaseId: viewId, offer: "v=0" };
    expect(await peer.request(Method.DesktopLiveStart, live)).toMatchObject({ ok: true });

    // The view holds nothing: the agent's browser act is not waited on, and its
    // watch window opens.
    const port = j.toolset.browserPause();
    if (port === undefined) throw new Error("no browser pause port");
    expect(await port.awaitPause("S")).toBe("none");
    const watch = await port.watch("S", "turn-1", { app: "Chrome", title: "https://a.test" });
    expect(watch).not.toBeNull();

    // The person moves the mouse: the agent pauses, the picture goes on.
    j.toolset.onHelperEvent({
      event: "stopped",
      token: watch ?? "",
      reason: "user-input",
      input: "pointer",
    });
    const waiting = port.awaitPause("S");
    await j.settle();
    const state = j.updates.at(-1) as { paused?: { pauseId: string; app: string } } | undefined;
    expect(state?.paused?.app).toBe("Chrome");
    expect(j.lastPhoneView()).toMatchObject({ available: true, view: { viewId, app: "Mail" } });
    expect(j.ops("stream_stop")).toEqual([]);
    expect(j.ops("disarm")).toEqual([]);

    // Closing the view is not an answer to the pause, and neither is ⌃⌥⎋ on a
    // second one; a view may even be opened while the agent is paused.
    const close = { sessionId: "S", leaseId: viewId };
    await peer.request(Method.DesktopLeaseStop, close);
    expect(port.pauseView("S")).not.toBeNull();
    const second = (await peer.request(Method.DesktopViewOpen, {
      sessionId: "S",
      windowId: "w1",
      app: "Mail",
    })) as Opened;
    expect(second.ok).toBe(true);
    const token = j.ops("arm").at(-1)?.token as string;
    j.toolset.onHelperEvent({ event: "stopped", token, reason: "hotkey" });
    expect(j.toolset.leaseView("S").phoneView).toEqual({ available: true, ended: "hotkey" });
    expect(port.pauseView("S")).not.toBeNull();
    const third = (await peer.request(Method.DesktopViewOpen, {
      sessionId: "S",
      windowId: "w1",
      app: "Mail",
    })) as Opened;

    // Only the person's Resume ends the pause, and it leaves the view open.
    expect(
      await peer.request(Method.DesktopPauseAnswer, {
        sessionId: "S",
        pauseId: state?.paused?.pauseId ?? "",
        answer: "resume",
      }),
    ).toEqual({ ok: true });
    expect(await waiting).toBe("resumed");
    await j.settle();
    expect(j.updates.at(-1)).not.toHaveProperty("paused");
    expect(j.lastPhoneView()).toMatchObject({ view: { viewId: third.viewId } });
    expect(j.ops("arm").map((arm) => arm.kind)).toEqual(["view", "view", "view"]);
    expect(j.asked()).toEqual([]);
  });

  test("30 minutes later → `expired`, the helper's token disarmed", async () => {
    const j = await journey();
    const { peer } = await j.connect({ kind: "device", id: "phone-1" });
    const opened = (await peer.request(Method.DesktopViewOpen, {
      sessionId: "S",
      windowId: "w1",
      app: "Mail",
    })) as Opened;
    await peer.request(Method.DesktopLiveStart, {
      sessionId: "S",
      leaseId: opened.viewId,
      offer: "v=0",
    });
    j.tick(30 * 60_000);
    await j.settle();
    expect(j.lastPhoneView()).toEqual({ available: true, ended: "expired" });
    expect(j.ops("disarm")).toEqual([{ token: j.ops("arm")[0]?.token }]);
  });

  test("the phone's socket closing ends its view `detached`", async () => {
    const j = await journey();
    const { peer, connection } = await j.connect({ kind: "device", id: "phone-1" });
    await peer.request(Method.DesktopViewOpen, { sessionId: "S", windowId: "w1", app: "Mail" });
    connection.close();
    expect(j.toolset.leaseView("S").phoneView).toEqual({ available: true, ended: "detached" });
    expect(j.ops("disarm").length).toBe(1);
  });

  // O6. Mutation: drop the closed check after the open → the view outlives its socket → red.
  for (const during of ["windows", "arm"]) {
    test(`the socket closing while the helper answers \`${during}\` leaves no view`, async () => {
      const j = await journey();
      const { peer, connection } = await j.connect({ kind: "device", id: "phone-1" });
      const reached = j.holdNext(during);
      // Nobody is left to answer: the closed peer's request never matters here.
      void peer
        .request(Method.DesktopViewOpen, { sessionId: "S", windowId: "w1", app: "Mail" })
        .catch(() => {});
      const release = await reached;
      connection.close();
      release();
      await until(() => j.ops("disarm").length > 0);
      expect(j.toolset.leaseView("S").phoneView).toEqual({ available: true, ended: "detached" });
      const tokens = j.ops("arm").map((arm) => arm.token);
      expect(tokens.length).toBe(1);
      expect(j.ops("disarm").map((d) => d.token)).toEqual(tokens);
    });
  }

  test("a token client is refused list and open (device only)", async () => {
    const j = await journey();
    const { peer } = await j.connect({ kind: "token" });
    await expect(peer.request(Method.DesktopWindows, { sessionId: "S" })).rejects.toThrow(
      /only a paired device/,
    );
    await expect(
      peer.request(Method.DesktopViewOpen, { sessionId: "S", windowId: "w1", app: "Mail" }),
    ).rejects.toThrow(/only a paired device/);
    expect(j.ops("windows")).toEqual([]);
  });

  test("forward compat: `desktop_lease` stays display; an older client strips `phoneView`", () => {
    expect(UPDATE_CLASS.desktop_lease).toBe("display");
    const older = DesktopLeaseStateSchema.omit({ phoneView: true });
    const parsed = older.parse({ ended: "expiry", phoneView: { available: true } });
    expect(parsed).toEqual({ ended: "expiry" });
  });
});
