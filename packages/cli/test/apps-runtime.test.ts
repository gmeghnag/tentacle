/**
 * docs/feat/session-apps-publish.md fix round 1: the controller the TUI gets
 * from the WORKER runtime (plain `tentacle`) carries the session's published
 * pages and their Stop — `onApps` / `unpublishApp` — through a real
 * `Connection` and `createLocalRuntime` with the worker's trust bits. The
 * persisting wrapper dropped them, so `/apps`, the status words and the quit
 * warning never saw an app there.
 */
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PermissionBroker } from "@tentacle/core";
import { Connection, LogSessionStore } from "@tentacle/daemon";
import { createChannelPair } from "@tentacle/transport";
import { appsRig } from "../../daemon/test/support/apps-host.ts";
import { WORKER_TRUST, createLocalRuntime } from "../src/local-runtime.ts";
import { SessionSaver } from "../src/session-saver.ts";

async function until(pred: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${String(pred)}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

test("the worker runtime's controller reports the session's apps and stops one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "apps-runtime-"));
  const rig = appsRig();
  const [daemonCh, clientCh] = createChannelPair();
  const connection = new Connection(daemonCh, rig.host);
  const runtime = await createLocalRuntime({
    ...WORKER_TRUST,
    channel: clientCh,
    disposeTransport: () => connection.close(),
    permissions: new PermissionBroker(),
    saver: new SessionSaver(new LogSessionStore(join(dir, "sessions")), () => {}),
    cwd: dir,
    model: "m",
    resume: null,
  });
  try {
    const controller = runtime.createSession();
    for await (const _ of controller.send("go")) {
      // drain
    }
    const seen: string[][] = [];
    if (!controller.onApps) throw new Error("the runtime's controller has no onApps");
    controller.onApps((rows) => seen.push(rows.map((r) => r.app)));
    const id = controller.sessionId;
    if (!id) throw new Error("the session did not open");
    const row = await rig.publish(id);
    await until(() => seen.at(-1)?.[0] === row.app);

    if (!controller.unpublishApp) throw new Error("the runtime's controller has no unpublishApp");
    expect(await controller.unpublishApp(row.app)).toEqual({ ok: true });
    await until(() => seen.at(-1)?.length === 0);
    expect(rig.api.calls).toContain(`remove ${row.app}`);
  } finally {
    runtime.dispose();
    connection.close();
    await rm(dir, { recursive: true, force: true });
  }
});

/** A worker-shaped (or pod-shaped) runtime over a real daemon, one app published. */
async function published(worker: boolean) {
  const dir = await mkdtemp(join(tmpdir(), "apps-exit-runtime-"));
  const rig = appsRig();
  const [daemonCh, clientCh] = createChannelPair();
  const connection = new Connection(daemonCh, rig.host);
  const events: string[] = [];
  const runtime = await createLocalRuntime({
    ...WORKER_TRUST,
    ...(worker ? { appsOnExit: true as const } : {}),
    channel: clientCh,
    disposeTransport: () => {
      events.push("terminated");
      connection.close();
    },
    permissions: new PermissionBroker(),
    saver: new SessionSaver(new LogSessionStore(join(dir, "sessions")), () => {}),
    cwd: dir,
    model: "m",
    resume: null,
  });
  const controller = runtime.createSession();
  for await (const _ of controller.send("go")) {
    // drain
  }
  const id = controller.sessionId;
  if (!id) throw new Error("the session did not open");
  const row = await rig.publish(id);
  /** The host answers `offline` after `ms`: slower than the default close wait. */
  const slow = (ms: number): void => {
    rig.api.onOffline = async () => {
      await new Promise((r) => setTimeout(r, ms));
      events.push("host answered");
      return { ok: true };
    };
  };
  const done = () => rm(dir, { recursive: true, force: true });
  return { rig, runtime, controller, id, row, events, slow, done };
}

test("the worker is terminated only after the host answered the offline (a 2 s host)", async () => {
  const t = await published(true);
  try {
    t.slow(2000);
    await t.runtime.dispose();
    expect(t.events).toEqual(["host answered", "terminated"]);
    expect(t.rig.api.calls).toContain(`offline ${t.row.app}`);
  } finally {
    await t.done();
  }
}, 15_000);

test("a runtime that publishes nothing here keeps the short close bound", async () => {
  const t = await published(false);
  try {
    t.slow(2000);
    await t.runtime.dispose();
    expect(t.events).toEqual(["terminated"]);
    expect(t.runtime.appsOffline).toBeUndefined();
  } finally {
    await t.done();
  }
}, 15_000);

test("appsOffline: the apps go offline, the session stays open", async () => {
  const t = await published(true);
  try {
    t.slow(50);
    await t.runtime.appsOffline?.(3000);
    expect(t.events).toEqual(["host answered"]);
    expect(t.rig.host.get(t.id)).toBeDefined();
    expect(t.rig.host.get(t.id)?.appsLink()?.list()[0]?.state).toBe("offline");
  } finally {
    await t.runtime.dispose();
    await t.done();
  }
}, 15_000);

test("appsOffline never outlasts its bound and never rejects", async () => {
  const t = await published(true);
  try {
    t.rig.api.onOffline = () => new Promise<never>(() => {});
    expect(t.runtime.appsOffline).toBeDefined();
    await t.runtime.appsOffline?.(50);
    // A session the daemon no longer holds is a refusal, swallowed.
    t.rig.host.close(t.id);
    await t.runtime.appsOffline?.(1000);
  } finally {
    void t.runtime.dispose();
    await t.done();
  }
}, 15_000);
