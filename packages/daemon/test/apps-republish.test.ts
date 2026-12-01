/**
 * Republish and what it needs kept (docs/fix/apps-down-on-exit.md S2): the
 * owner publishes an offline app again — the SAME bytes at the SAME address, or
 * nothing — and a `serve` or a resumed worker still has both.
 */
import { describe, expect, test } from "bun:test";
import { type AppRecord, DomainErrorCode, Method } from "@tentacle/protocol";
import { parseAppRecords } from "../src/apps-records.ts";
import { ArtifactBudget, ArtifactStore } from "../src/artifact-store.ts";
import { currentSegment, lastApps, parseLogFile } from "../src/session-log-file.ts";
import { appsRig } from "./support/apps-host.ts";
import { DOMAIN, appId, gate, leased, refused, settle } from "./support/apps.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

const PAGE = "<p>one</p>";

/** A session with one published app, then taken offline (its process "left"). */
async function offline() {
  const r = appsRig();
  const client = await r.connect();
  await client.open();
  const row = await r.publish("S", 0, PAGE);
  await r.host.get("S")?.appsOffline();
  const hosted = r.host.get("S");
  if (!hosted) throw new Error("no session");
  return { r, client, row, hosted };
}

/** The same state after a restart: only the record, and whatever bytes are seeded. */
async function restored(record: Partial<AppRecord> = {}) {
  const r = appsRig();
  const bytes = new TextEncoder().encode(PAGE);
  const store = new ArtifactStore(new ArtifactBudget());
  const meta = await store.present({
    id: "page",
    bytes,
    mimeType: "text/html",
    kind: "html",
    title: "Demo",
    callId: "c1",
  });
  const full: AppRecord = {
    app: appId(3),
    url: `https://${appId(3)}.${DOMAIN}/`,
    artifactId: "page",
    version: 1,
    sha256: meta.sha256,
    title: "Demo",
    publishedAt: 1,
    ...record,
  };
  const apps = r.service.session("s1", { artifacts: store, onChange: () => {} });
  apps.restore([full]);
  await settle();
  r.api.calls.length = 0;
  return { r, apps, record: full, store };
}

describe("session/app_republish", () => {
  test("after `apps_offline` the session publishes nothing more, republish included", async () => {
    const { r, client, row } = await offline();
    expect(await client.request(Method.AppRepublish, { app: row.app })).toEqual({
      ok: false,
      reason: "the session ended",
    });
    expect(r.api.calls).toEqual(["create", `offline ${row.app}`]);
  });

  test("after a restore: one PUT of the approved bytes, the row up, the lease renewed", async () => {
    const { r, apps, record } = await restored();
    const result = await apps.republish(record.app);
    expect(result).toMatchObject({ ok: true, row: { app: record.app, url: record.url } });
    expect(result.row?.state).toBe("up");
    expect(r.api.calls).toEqual([`update ${record.app}`]);
    expect(new TextDecoder().decode(r.api.uploads[0])).toBe(PAGE);
    await r.clock.advance(60_000);
    expect(r.api.calls).toEqual([`update ${record.app}`, `renew ${record.app}`]);
  });

  test("a new domain: the record takes the address the host answered", async () => {
    const { apps, record } = await restored({ url: `https://${appId(3)}.old.example.so/` });
    await apps.republish(record.app);
    expect(apps.records()[0]?.url).toBe(`https://${appId(3)}.${DOMAIN}/`);
  });

  test("bytes no longer kept, or not the recorded ones: nothing is uploaded", async () => {
    const { r, apps, record } = await restored({ sha256: "ab".repeat(32) });
    const result = await apps.republish(record.app);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("present it again");
    expect(r.api.calls).toEqual([]);
  });

  test("an unknown app, and one already live", async () => {
    const { r, apps, record } = await restored();
    expect(await apps.republish(appId(9))).toMatchObject({ ok: false });
    await apps.republish(record.app);
    const again = await apps.republish(record.app);
    expect(again).toMatchObject({ ok: false });
    expect(again.reason).toContain("already live");
    expect(r.api.calls).toEqual([`update ${record.app}`]);
  });

  for (const [code, words, state] of [
    ["not_found", "the address is gone", "removed"],
    ["deleted", "the address is gone", "removed"],
    ["taken_down", "took this app down: spam", "removed"],
    ["cap_reached", "5 live apps", "offline"],
    ["network", "did not answer", "offline"],
    ["killed", "paused", "offline"],
  ] as const) {
    test(`the host answers ${code}: words, never a create, no retry by itself`, async () => {
      const { r, apps, record } = await restored();
      r.api.onUpdate = () => refused(code, code === "taken_down" ? "spam" : undefined);
      const result = await apps.republish(record.app);
      expect(result.ok).toBe(false);
      expect(result.reason).toContain(words);
      expect(apps.list()[0]?.state).toBe(state);
      await r.clock.advance(600_000);
      expect(r.api.calls).toEqual([`update ${record.app}`]);
    });
  }

  test("two taps at once: one upload, the second hears «already live»", async () => {
    const { r, apps, record } = await restored();
    const slow = gate<ReturnType<typeof leased>>();
    r.api.onUpdate = () => slow.promise;
    const first = apps.republish(record.app);
    const second = apps.republish(record.app);
    await settle();
    slow.resolve(leased(record.app));
    expect((await first).ok).toBe(true);
    expect((await second).reason).toContain("already live");
    expect(r.api.calls).toEqual([`update ${record.app}`]);
  });

  test("the process leaves mid-republish: refused, offline, nothing armed", async () => {
    const { r, apps, record } = await restored();
    const slow = gate<ReturnType<typeof leased>>();
    r.api.onUpdate = () => slow.promise;
    const pending = apps.republish(record.app);
    await settle();
    await apps.takeOffline();
    slow.resolve(leased(record.app));
    expect((await pending).ok).toBe(false);
    expect(apps.list()[0]?.state).toBe("offline");
    expect(r.clock.timers.size).toBe(0);
  });

  test("over the wire: the session must be open here; a host with no apps answers", async () => {
    const r = appsRig();
    const client = await r.connect();
    await client.open();
    const row = await r.publish();
    const other = await r.connect();
    await expect(other.request(Method.AppRepublish, { app: row.app })).rejects.toMatchObject({
      code: DomainErrorCode.UnknownSession,
    });
    expect(await client.request(Method.AppRepublish, { app: row.app })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("already live"),
    });
    const pod = appsRig({ apps: false });
    const bare = await pod.connect();
    await bare.open();
    expect(await bare.request(Method.AppRepublish, { app: row.app })).toEqual({
      ok: false,
      reason: "this session publishes no apps",
    });
  });
});

describe("what is kept", () => {
  const good = {
    app: appId(0),
    url: `https://${appId(0)}.${DOMAIN}/`,
    artifactId: "page",
    version: 1,
    sha256: "ab".repeat(32),
    title: "Demo",
    publishedAt: 1,
    sync: true,
  };

  test("records: the shared rules, a url that names this app, no repeated id", () => {
    expect(parseAppRecords([good])).toEqual([good]);
    expect(parseAppRecords([{ ...good, url: `https://${appId(1)}.${DOMAIN}/` }])).toBeNull();
    expect(parseAppRecords([good, good])).toBeNull();
    expect(parseAppRecords([{ ...good, sha256: "x" }])).toBeNull();
  });

  const logged = async (store: SpyDaemonStore) => {
    const parsed = parseLogFile(store.files.get("S")?.log ?? "", "S");
    if (!parsed.ok) throw new Error(parsed.reason);
    return lastApps(currentSegment(parsed).entries);
  };

  /** A `serve` session that published, its writes landed. */
  async function served(store: SpyDaemonStore) {
    const r = appsRig({ store });
    const client = await r.connect();
    await client.open();
    await client.prompt("t1");
    await settle();
    const row = await r.publish("S", 0, PAGE);
    await r.persister?.flush("S");
    return { r, client, row };
  }

  test("the log carries the full list on every record change, an empty one too", async () => {
    const store = new SpyDaemonStore();
    const { r, client, row } = await served(store);
    expect((await logged(store))?.map((a) => a.app)).toEqual([row.app]);
    await client.request(Method.AppUnpublish, { app: row.app });
    await settle();
    await r.persister?.flush("S");
    expect(await logged(store)).toEqual([]);
    await r.persister?.stop();
  });

  test("a new segment says them again (`/clear`)", async () => {
    const store = new SpyDaemonStore();
    const { r, client, row } = await served(store);
    await client.request("session/clear");
    await settle();
    await r.persister?.flush("S");
    expect((await logged(store))?.map((a) => a.app)).toEqual([row.app]);
    await r.persister?.stop();
  });

  test("`serve` keeps the published bytes, and a restarted one republishes them", async () => {
    const store = new SpyDaemonStore();
    const { r, row } = await served(store);
    expect(store.kept.get("S")?.map((k) => new TextDecoder().decode(k.bytes))).toEqual([PAGE]);
    await r.host.stopApps();
    await r.persister?.stop();
    const record = store.durable.get("S");
    if (!record) throw new Error("not saved");
    const next = appsRig({ store, clock: r.clock, artifactSeed: (id) => store.seed(id) });
    next.host.restore(record);
    const client = await next.connect();
    await client.open({});
    expect(await client.request(Method.AppRepublish, { app: row.app })).toMatchObject({
      ok: true,
      row: { app: row.app, url: row.url, state: "up" },
    });
    expect(next.api.calls).toEqual([`offline ${row.app}`, `update ${row.app}`]);
    expect(new TextDecoder().decode(next.api.uploads[0])).toBe(PAGE);
    await next.persister?.stop();
  });

  test("a failed write of the bytes is reported, never thrown at the publish", async () => {
    const store = new SpyDaemonStore();
    store.putArtifact = async () => {
      throw new Error("disk full");
    };
    const { r, row } = await served(store);
    expect(row.state).toBe("up");
    await r.persister?.stop();
  });

  test("`session/open{apps}` is the worker's: offline rows; every other host ignores it", async () => {
    const record = { ...good, sync: false };
    const worker = appsRig({ acceptsAppsSeed: true });
    const a = await worker.connect();
    await a.open({ create: true, apps: [record] });
    await settle();
    expect((await a.snapshot()).apps).toMatchObject([{ app: record.app, state: "offline" }]);
    expect(worker.api.calls).toEqual([`offline ${record.app}`]);
    const serve = appsRig();
    const b = await serve.connect();
    await b.open({ create: true, apps: [record] });
    await settle();
    expect((await b.snapshot()).apps).toEqual([]);
    expect(serve.api.calls).toEqual([]);
  });

  test("the worker's log says the seeded records, so the laptop keeps them", async () => {
    const worker = appsRig({ acceptsAppsSeed: true });
    const a = await worker.connect();
    await a.open({ create: true, apps: [good] });
    await settle();
    const read = (await a.request("session/log")) as { entries: { type: string }[] };
    expect(read.entries.filter((e) => e.type === "apps")).toMatchObject([{ apps: [good] }]);
  });
});
