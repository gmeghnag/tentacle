/**
 * `session/app_unpublish` and the bounded wait of `session/close`
 * (docs/feat/session-apps-publish.md D7/D9), through a real `Connection`.
 */
import { describe, expect, test } from "bun:test";
import { DomainErrorCode, Method } from "@tentacle/protocol";
import { appsRig } from "./support/apps-host.ts";
import { gate, settle } from "./support/apps.ts";

describe("session/app_unpublish", () => {
  test("takes the app offline; an unknown one says so", async () => {
    const r = appsRig();
    const client = await r.connect();
    await client.open();
    const row = await r.publish();
    expect(await client.request(Method.AppUnpublish, { app: row.app })).toEqual({ ok: true });
    await settle();
    expect(client.apps().at(-1)?.apps).toEqual([]);
    expect(r.api.calls).toContain(`remove ${row.app}`);
    expect(await client.request(Method.AppUnpublish, { app: row.app })).toMatchObject({
      ok: false,
    });
  });

  test("needs the session open on THIS connection", async () => {
    const r = appsRig();
    const owner = await r.connect();
    await owner.open();
    const row = await r.publish();
    const other = await r.connect();
    await expect(other.request(Method.AppUnpublish, { app: row.app })).rejects.toMatchObject({
      code: DomainErrorCode.UnknownSession,
    });
    expect(r.api.calls).toEqual(["create"]);
  });

  test("a host without apps answers, never throws", async () => {
    const r = appsRig({ apps: false });
    const client = await r.connect();
    await client.open();
    expect(await client.request(Method.AppUnpublish, { app: "x" })).toEqual({
      ok: false,
      reason: "this session publishes no apps",
    });
  });

  test("a slow DELETE never holds up another request of the connection", async () => {
    const r = appsRig();
    const client = await r.connect();
    await client.open();
    const row = await r.publish();
    const slow = gate<{ ok: true }>();
    r.api.onRemove = () => slow.promise;
    let done = false;
    const stopping = client.request(Method.AppUnpublish, { app: row.app }).then(() => {
      done = true;
    });
    await settle();
    expect((await client.snapshot()).apps).toEqual([]);
    expect(done).toBe(false);
    slow.resolve({ ok: true });
    await stopping;
  });
});

describe("session/app_sync", () => {
  test("stops syncing over the wire; the next list says so", async () => {
    const r = appsRig();
    const client = await r.connect();
    await client.open();
    const row = await r.publish();
    expect(await client.request(Method.AppSync, { app: row.app, sync: false })).toEqual({
      ok: true,
    });
    await expect(client.request(Method.AppSync, { app: row.app, sync: true })).rejects.toThrow();
    const other = await r.connect();
    await expect(
      other.request(Method.AppSync, { app: row.app, sync: false }),
    ).rejects.toMatchObject({ code: DomainErrorCode.UnknownSession });
    const pod = appsRig({ apps: false });
    const bare = await pod.connect();
    await bare.open();
    expect(await bare.request(Method.AppSync, { app: row.app, sync: false })).toMatchObject({
      ok: false,
    });
  });
});

describe("session/apps_offline", () => {
  test("the apps go offline, the session stays, the reply follows the host", async () => {
    const r = appsRig();
    const client = await r.connect();
    await client.open();
    const row = await r.publish();
    const slow = gate<{ ok: true }>();
    r.api.onOffline = () => slow.promise;
    let reply: unknown;
    const request = client.request(Method.AppsOffline).then((result) => {
      reply = result;
    });
    await settle();
    expect(reply).toBeUndefined();
    expect(r.api.calls).toEqual(["create", `offline ${row.app}`]);
    expect(r.host.get("S")).toBeDefined();
    expect(client.apps().at(-1)?.apps[0]?.state).toBe("offline");
    expect((await client.snapshot()).apps?.[0]?.state).toBe("offline");
    slow.resolve({ ok: true });
    await request;
    expect(reply).toEqual({});
    expect(r.clock.timers.size).toBe(0);
  });

  test("a host that never answers: the reply comes at 3 s, a second asker waits too", async () => {
    const r = appsRig();
    const client = await r.connect();
    await client.open();
    await r.publish();
    r.api.onOffline = () => new Promise<never>(() => {});
    let replies = 0;
    const ask = () =>
      client.request(Method.AppsOffline).then(() => {
        replies += 1;
      });
    const first = ask();
    const second = ask();
    await r.clock.advance(2999);
    expect(replies).toBe(0);
    await r.clock.advance(1);
    await Promise.all([first, second]);
    expect(r.api.calls.filter((c) => c.startsWith("offline"))).toHaveLength(1);
  });

  test("needs the session open on THIS connection; a host without apps answers", async () => {
    const r = appsRig();
    const owner = await r.connect();
    await owner.open();
    await r.publish();
    const other = await r.connect();
    await expect(other.request(Method.AppsOffline)).rejects.toMatchObject({
      code: DomainErrorCode.UnknownSession,
    });
    expect(r.api.calls).toEqual(["create"]);
    const pod = appsRig({ apps: false });
    const client = await pod.connect();
    await client.open();
    expect(await client.request(Method.AppsOffline)).toEqual({});
  });
});

describe("the daemon stopping", () => {
  test("stopApps resolves only after the host took the apps offline", async () => {
    const r = appsRig();
    const client = await r.connect();
    await client.open();
    const row = await r.publish();
    const slow = gate<{ ok: true }>();
    r.api.onOffline = () => slow.promise;
    let stopped = false;
    const stopping = Promise.resolve(r.host.stopApps()).then(() => {
      stopped = true;
    });
    await settle();
    expect(r.api.calls).toEqual(["create", `offline ${row.app}`]);
    expect(stopped).toBe(false);
    slow.resolve({ ok: true });
    await stopping;
    expect(client.apps().at(-1)?.apps[0]?.state).toBe("offline");
  });

  test("a host that hangs holds it 3 s, never longer", async () => {
    const r = appsRig();
    const client = await r.connect();
    await client.open();
    await r.publish();
    r.api.onOffline = () => new Promise<never>(() => {});
    let stopped = false;
    void Promise.resolve(r.host.stopApps()).then(() => {
      stopped = true;
    });
    await r.clock.advance(2999);
    expect(stopped).toBe(false);
    await r.clock.advance(1);
    expect(stopped).toBe(true);
  });
});

describe("session/close waits for the apps to go offline, never more than 3 s", () => {
  const closing = async () => {
    const r = appsRig();
    const client = await r.connect();
    await client.open();
    await r.publish();
    const slow = gate<{ ok: true }>();
    r.api.onOffline = () => slow.promise;
    let reply: unknown;
    const request = client.request(Method.Close).then((result) => {
      reply = result;
    });
    await settle();
    return { r, slow, request, reply: () => reply };
  };

  test("the session ends at once, the reply follows the host", async () => {
    const { r, slow, request, reply } = await closing();
    expect(r.host.get("S")).toBeUndefined();
    expect(reply()).toBeUndefined();
    slow.resolve({ ok: true });
    await request;
    expect(reply()).toEqual({ closed: true });
    expect(r.clock.timers.size).toBe(0);
  });

  test("a host that never answers: the reply comes at 3 s", async () => {
    const { r, request, reply } = await closing();
    await r.clock.advance(2999);
    expect(reply()).toBeUndefined();
    await r.clock.advance(1);
    await request;
    expect(reply()).toEqual({ closed: true });
  });

  test("no apps: nothing to wait for", async () => {
    const r = appsRig();
    const client = await r.connect();
    await client.open();
    expect(await client.request(Method.Close)).toEqual({ closed: true });
    expect(r.clock.timers.size).toBe(0);
  });
});
